/**
 * Tool Registry 核心契约与元数据定义。
 *
 * 职责：定义自描述工具规格（ToolSpec）、参数校验结果、运行时执行上下文、洋葱中间件与注册表配置；
 * 面向未来平滑演进至多工具、只读并发调度、权限审批拦截与延迟发现（tool_search），而无需改动内核。
 * 边界与依赖方向：仅依赖 `kernel` 公开类型出口，不依赖具体工具实现、模型 SDK 或交互界面。
 */

import type { ToolCall, ToolDefinition, ToolExecuteOptions, ToolResult } from '../../kernel/index.js'

/** 工具副作用分类（与 AGENTS.md §5 及未来并发/审批策略对齐）。 */
export type ToolSideEffect = 'read_only' | 'write' | 'exec'

/** 工具注册来源，用于审计、治理与命名空间隔离。 */
export type ToolSource = 'builtin' | 'plugin' | 'mcp' | 'subagent'

/** 工具在模型请求中的默认可见性；deferred 工具仅在显式激活后暴露完整 Schema。 */
export type ToolVisibility = 'eager' | 'deferred'

/** 参数校验结果：通过时返回强类型入参，失败时返回稳定机器错误码与可选纠偏提示。 */
export type ToolValidationResult<TArgs> =
  | { readonly ok: true; readonly data: TArgs }
  | { readonly ok: false; readonly code: string; readonly message?: string }

/** 单个工具执行时收到的标准运行时上下文。 */
export interface ToolExecutionContext {
  /** 同次运行内唯一的工具调用标识。 */
  readonly callId: string
  /** 取消与超时信号；工具应在关键 I/O 前后及时检查。 */
  readonly signal: AbortSignal
  /** 本次调用允许回传给模型的最大 UTF-8 字节数（由内核预算下发）。 */
  readonly maxOutputBytes: number
  /** 统一文本脱敏函数，用于隐藏已知凭证。 */
  readonly redactText: (text: string) => string
  /**
   * 可选暂停单工具执行超时计时器的回调（由内核下发；供权限审批等人工等待阶段使用）。
   * 未提供时中间件应降级为直接使用 `signal`。
   */
  readonly runWithoutToolTimeout?: ToolExecuteOptions['runWithoutToolTimeout']
}

/**
 * 单个工具执行完成后的精简返回结构。
 *
 * Why: 工具本身无需重复填写 callId 或重复做最终兜底裁剪，
 * 由 ToolRegistry 统一补齐 callId、执行脱敏与 UTF-8 字节上限保护。
 */
export interface ToolExecutionOutcome {
  /** 执行结果状态；默认可返回 success / error / cancelled / unknown。 */
  readonly status: ToolResult['status']
  /** 回传给模型的受限文本或错误码。 */
  readonly output: string
  /** 可选的受限原始输出（仅用于脱敏轨迹，绝不回传给模型）。 */
  readonly rawOutput?: string
}

/**
 * 自描述可插拔工具规格（ToolSpec）。
 *
 * 参考成熟 Harness 范式，将「定义 + 治理元数据 + 参数校验 + 动态并发判定 + 纯执行」清晰分层。
 */
export interface ToolSpec<TArgs = unknown> {
  /** 暴露给模型的稳定名称、描述与 JSON Schema。 */
  readonly definition: ToolDefinition
  /** 工具来源（默认 plugin）。 */
  readonly source?: ToolSource
  /** 副作用等级（显式声明，便于审计与安全门禁）。 */
  readonly sideEffect: ToolSideEffect
  /** 是否幂等（供未来安全重试/恢复判断使用）。 */
  readonly idempotent: boolean
  /** 模型可见性（默认 eager；deferred 仅在显式 activate 后暴露给模型）。 */
  readonly visibility?: ToolVisibility
  /**
   * 参数校验与归一化；未提供时直接透传 rawArgs。
   * 失败时应返回稳定错误码，不直接抛出未捕获异常。
   */
  validate?(rawArgs: unknown): ToolValidationResult<TArgs>
  /**
   * 按本次真实解析后的入参动态判定是否可与其他只读调用并发执行。
   * 未提供时，仅 `sideEffect === 'read_only'` 视为 true；参数解析失败时由 Registry 强制 Fail-Closed 返回 false。
   */
  isConcurrencySafe?(parsedArgs: TArgs): boolean
  /** 执行工具核心逻辑；参数已通过 validate，且已过前置中间件门禁。 */
  execute(parsedArgs: TArgs, context: ToolExecutionContext): Promise<ToolExecutionOutcome>
}

/** 只读工具条目元数据快照（用于查询、观测与自省，不暴露内部可变引用）。 */
export interface RegisteredToolInfo {
  readonly name: string
  readonly source: ToolSource
  readonly sideEffect: ToolSideEffect
  readonly idempotent: boolean
  readonly visibility: ToolVisibility
  /** 当前是否处于对模型可见状态（eager 恒为 true，deferred 取决于是否已激活）。 */
  readonly active: boolean
  readonly definition: ToolDefinition
}

/** 中间件接收到的标准化路由上下文。 */
export interface ToolMiddlewareContext {
  /** 原始模型工具调用请求。 */
  readonly call: ToolCall
  /** 已匹配到的工具元数据快照。 */
  readonly tool: RegisteredToolInfo
  /** 已通过 validate 校验的参数。 */
  readonly parsedArgs: unknown
  /** 执行运行时上下文（含取消信号与字节上限）。 */
  readonly exec: ToolExecutionContext
}

/**
 * 工具路由洋葱中间件。
 *
 * 用途：在工具真正执行前后植入横切治理（如权限审批拦截、高危参数审查、审计计时、错误自愈提示等）。
 * 不调用 next() 并直接返回 ToolExecutionOutcome 即可短路拦截本次调用。
 */
export type ToolMiddleware = (
  ctx: ToolMiddlewareContext,
  next: () => Promise<ToolExecutionOutcome>,
) => Promise<ToolExecutionOutcome>

/**
 * 工具定义可见性过滤器（用于权限模式等治理策略按元数据动态控制暴露给模型的工具列表）。
 * 返回 false 时该工具不会进入 `definitions`，但仍由注册表路由至中间件以返回精准权限错误码。
 */
export type ToolDefinitionFilter = (info: RegisteredToolInfo) => boolean

/**
 * 并发安全治理守卫：任一守卫返回 false 时，ToolRegistry 强制 Fail-Closed 走串行屏障
 * （例如权限策略判定本次调用需人工审批，绝不可并发弹多张审批卡片）。
 */
export type ToolConcurrencyGuard = (info: RegisteredToolInfo, call: ToolCall) => boolean

/** ToolRegistry 服务构造配置。 */
export interface ToolRegistryOptions {
  /** 统一文本脱敏函数，作为所有工具输出兜底防线。 */
  readonly redactText?: (text: string) => string
  /** 可选生命周期回调，便于观察工具动态挂载与回收事件（仅传递工具名，不含敏感数据）。 */
  readonly onLifecycleLog?: (event: string) => void
}
