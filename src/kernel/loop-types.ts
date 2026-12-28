/**
 * 最小 Loop 的领域数据与端口契约（Slice 1B）。
 *
 * 职责：约束上下文、模型、工具与轨迹之间交换的语义；不包含执行策略或供应商协议。
 * 边界：仅依赖 kernel 内部类型；所有插件从 index.ts 引用本契约。
 */

import type { RunResult, StopReason } from './types.js'

/** 模型原生思考模式；省略请求配置时使用模型自身默认，不额外请求规划。 */
export type ThinkingMode = 'enabled' | 'disabled'

/** 模型提出的工具调用；arguments 尚未通过工具参数校验。 */
export interface ToolCall {
  /** 同次运行内唯一的调用标识，结果必须原样关联。 */
  readonly id: string
  /** 已注册的工具名称。 */
  readonly name: string
  /** 适配器解析后的参数；执行端仍必须验证，不能信任类型断言。 */
  readonly arguments: unknown
}

/** 工具结果或中止结算；unknown 表示实际操作结果尚未核实，不能自动重放。 */
export interface ToolResult {
  /** 对应 ToolCall.id。 */
  readonly callId: string
  /** 成功、失败、取消、未派发与结果未知分别保留真实语义。 */
  readonly status: 'success' | 'error' | 'cancelled' | 'not_executed' | 'unknown'
  /** 实际回传模型的受限文本，不冒充未经裁剪的原始输出。 */
  readonly output: string
  /** 仅用于脱敏轨迹的受限原始输出，模型适配器不得将此字段回传。 */
  readonly rawOutput?: string
}

/** 供应商需要原样带回的不透明状态；内核不解释、不将其改写为普通提示词。 */
export interface ModelContinuation {
  /** 产生该状态的适配器标识，禁止默认跨供应商迁移。 */
  readonly provider: string
  /** 签名或继续请求所需状态；持久化前仍须遵循脱敏与保存规则。 */
  readonly data: unknown
}

/** 模型的完整助手消息；思考摘要不能填充为伪造的最终回答。 */
export interface AssistantMessage {
  /** 内部消息角色，由供应商适配器转换。 */
  readonly role: 'assistant'
  /** 对外文本，可以与工具调用同时出现。 */
  readonly content: string
  /** 已完整解析的调用；半截流式参数不得进入此列表。 */
  readonly toolCalls: readonly ToolCall[]
  /** 可选的供应商续接状态。 */
  readonly continuation?: ModelContinuation
}

/** 核心消息 IR；供应商的角色/内容块编码仅存在于适配层。 */
export type Message =
  | { readonly role: 'system' | 'user'; readonly content: string }
  | AssistantMessage
  | { readonly role: 'tool'; readonly result: ToolResult }

/** 暴露给模型的工具定义；输入 Schema 不替代执行时校验或权限检查。 */
export interface ToolDefinition {
  /** 工具的稳定调用名称。 */
  readonly name: string
  /** 面向模型的职责与使用条件说明。 */
  readonly description: string
  /** JSON Schema 对象；支持的子集由协议适配器确认。 */
  readonly inputSchema: Readonly<Record<string, unknown>>
}

/** 模型使用量；outputTokens 已包含供应商计费输出中的推理部分，不重复累加。 */
export interface ModelUsage {
  /** 实际输入用量，包含缓存输入时仍按输入总量归一化。 */
  readonly inputTokens: number
  /** 实际输出用量，包含接口计入输出的推理用量。 */
  readonly outputTokens: number
  /** 可选的 Prompt Cache 命中（读取）输入 Token 数（属于 inputTokens 子集，0 表示明确未命中）。 */
  readonly cachedInputTokens?: number
  /** 可选的 Prompt Cache 写入（创建）输入 Token 数（部分网关/模型支持时返回）。 */
  readonly cacheCreationInputTokens?: number
}

/** 归一化聚合后的 Token 与 Prompt Cache 统计摘要（跨内核、CLI、Web 与 Eval 统一口径）。 */
export interface TokenUsageSummary {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly totalTokens: number
  /** 已知缓存读取命中 Token 总数（缺失表示模型/网关未提供缓存明细）。 */
  readonly cachedInputTokens?: number
  /** 未命中缓存的输入 Token 总数（仅在 cachedInputTokens 已知时计算）。 */
  readonly uncachedInputTokens?: number
  /** 已知缓存写入 Token 总数。 */
  readonly cacheCreationInputTokens?: number
  /** 缓存命中率（cachedInputTokens / inputTokens，范围 0..1；仅在 cachedInputTokens 已知时计算）。 */
  readonly cacheHitRate?: number
}

/** 结构化模型调用错误分类（用于弹性重试、溢出自救与轨迹归因）。 */
export type ModelErrorKind =
  | 'rate_limit'
  | 'server_error'
  | 'network'
  | 'stream_interrupted'
  | 'context_length'
  | 'auth'
  | 'bad_request'
  | 'unknown'

/** 结构化模型错误选项。 */
export interface ModelErrorOptions {
  /** 可选 HTTP 状态码（例如 429 / 503 / 413）。 */
  readonly statusCode?: number
  /** 该错误是否属于可安全重试的幂等瞬态故障。 */
  readonly retryable?: boolean
  /** 服务端通过 Retry-After 建议的退避毫秒数（已校验并封顶）。 */
  readonly retryAfterMs?: number
  /** 是否已在本次流式请求中向外推送过部分正文增量（为 true 时禁止静默重试避免重复吐字）。 */
  readonly partialStreamEmitted?: boolean
  /** 可选底层错误原因（绝不携带凭证原文）。 */
  readonly cause?: unknown
}

/**
 * 供应商无关的结构化模型异常：由模型适配器抛出，供弹性重试层与极薄内核精准决策。
 */
export class ModelError extends Error {
  readonly kind: ModelErrorKind
  readonly statusCode?: number
  readonly retryable: boolean
  readonly retryAfterMs?: number
  readonly partialStreamEmitted: boolean

  constructor(kind: ModelErrorKind, message: string, options: ModelErrorOptions = {}) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined)
    this.name = 'ModelError'
    this.kind = kind
    this.statusCode = options.statusCode
    this.partialStreamEmitted = Boolean(options.partialStreamEmitted)
    this.retryable = this.partialStreamEmitted
      ? false
      : Boolean(options.retryable ?? (kind === 'rate_limit' || kind === 'server_error' || kind === 'network'))
    this.retryAfterMs = options.retryAfterMs
  }
}

/** 统一模型请求；首版没有任务规划路由或自动模型切换。 */
export interface ModelRequest {
  /** 本次实际入模的完整有序消息快照。 */
  readonly messages: readonly Message[]
  /** 本次允许模型请求的工具定义。 */
  readonly tools: readonly ToolDefinition[]
  /** 显式指定但模型不支持时必须失败，不能静默忽略。 */
  readonly thinking?: ThinkingMode
  /** 单次输出上限，由具体适配器映射到模型协议。 */
  readonly maxOutputTokens: number
}

/** 一次模型请求的结束语义，区别于整次运行的 StopReason。 */
export interface ModelResponse {
  /** 本次生成的完整助手消息。 */
  readonly message: AssistantMessage
  /** stop 只有在无工具且有非空最终文本时才能正常结束运行。 */
  readonly finishReason: 'stop' | 'tool_calls' | 'length' | 'refusal' | 'unknown'
  /** 缺失表示 unknown，不能当作零用量。 */
  readonly usage?: ModelUsage
  /** 仅 API 实际提供的可保存摘要，不能替代最终回答或要求隐藏思维链。 */
  readonly reasoningSummary?: string
  /** 接口原始响应，仅供脱敏记录；不作为下一轮提示词自动拼接。 */
  readonly rawResponse?: Readonly<Record<string, unknown>>
}

/** 模型流式增量片段（仅透传面向用户的正文文本，绝不将隐藏思维链原文当作正文流式暴露）。 */
export type ModelStreamDelta = { readonly type: 'text'; readonly text: string }

/** 编码完成但尚未发送的模型调用，确保记录实际载荷后才触发网络操作。 */
export interface PreparedModelCall {
  /** 无鉴权信息的实际请求载荷；轨迹实现还须按保存策略脱敏。 */
  readonly snapshot: Readonly<Record<string, unknown>>
  /** 执行一次请求，不内置自动重试；支持可选流式正文增量回调，取消不能证明服务端已停止计费。 */
  invoke(signal: AbortSignal, onDelta?: (delta: ModelStreamDelta) => void): Promise<ModelResponse>
}

/** 模型端口；不依赖 SDK，不执行工具，不拥有主循环控制权。 */
export interface ModelAdapter {
  /** 固定模型标识，用于运行记录。 */
  readonly modelId: string
  /** 该具体模型/协议支持的显式模式；空列表表示仅支持默认行为。 */
  readonly thinkingModes: readonly ThinkingMode[]
  /** 编码并冻结待发载荷，不发送生成请求；支持必要的取消传播。 */
  prepare(request: ModelRequest, signal: AbortSignal): Promise<PreparedModelCall>
}

/** 基础上下文输入；messages 包含当前问题与按顺序追加的完整交互。 */
export interface ContextInput {
  /** 可信运行配置中的基础指令。 */
  readonly systemPrompt: string
  /** 已追加的用户问题与完整模型/工具交互，不含隐式规划阶段。 */
  readonly messages: readonly Message[]
  /** 可选强制压缩标记：当模型返回 context_length 错误触发响应式自救时由内核显式传入。 */
  readonly forceCompact?: boolean
}

/** 上下文端口；首版只做组装与窗口校验，不做有损压缩或规划调用。 */
export interface ContextPolicy {
  /** 返回本次入模消息快照，不得破坏工具配对或改写历史事实。 */
  assemble(input: ContextInput, signal: AbortSignal): Promise<readonly Message[]>
}

/** 内核传给工具执行层的可选治理回调（向后兼容，忽略时退化为单信号计时）。 */
export interface ToolExecuteOptions {
  /**
   * 暂停当前调用的单工具执行超时计时器（例如等待人类点击权限审批期间不计入 `toolTimeoutMs`）。
   * 暂停期间仍严格受外层运行取消信号（用户停止 / 整轮 `maxDurationMs`）约束，绝不绕过取消底线。
   */
  readonly runWithoutToolTimeout?: <T>(work: (runSignal: AbortSignal) => Promise<T>) => Promise<T>
}

/** 工具端口；负责参数/权限校验、读取范围、动态并发安全判定与原始输出限制。 */
export interface ToolRuntime {
  /** 当前可用工具集，执行权限仍须在 execute 中核实。 */
  readonly definitions: readonly ToolDefinition[]
  /** 可选动态并发安全判定（Fail-Closed）；省略时内核保守按纯串行调度。 */
  isConcurrencySafe?(call: ToolCall): boolean
  /** 执行单个调用；取消与超时必须传递至执行端。 */
  execute(
    call: ToolCall,
    signal: AbortSignal,
    maxOutputBytes: number,
    options?: ToolExecuteOptions,
  ): Promise<ToolResult>
}

/** 显式配置的运行限制；均须为正有限整数，首版不写入隐式默认阈值。 */
export interface LoopBudget {
  /** 模型调用尝试上限；第 N 次返回最终答案允许完成，不发起第 N+1 次。 */
  readonly maxSteps: number
  /** 包括上下文、记录、模型与工具在内的整次运行等待上限。 */
  readonly maxDurationMs: number
  /** 单次模型 prepare/invoke 的合计等待上限。 */
  readonly modelTimeoutMs: number
  /** 单个工具调用等待上限；超时不等于底层操作确定停止。 */
  readonly toolTimeoutMs: number
  /** 单次模型生成的输出限制。 */
  readonly maxOutputTokens: number
  /** 基于供应商真实 usage 的运行累计限制，不承诺精确费用硬封顶。 */
  readonly maxTotalTokens: number
  /** 单次工具回传正文 UTF-8 字节上限。 */
  readonly maxToolOutputBytes: number
}

/** 轨迹共同字段；只追加，seq 在同次运行严格递增，at 为 ISO 时间。 */
interface TraceEnvelope {
  /** 轨迹 Schema 版本。 */
  readonly formatVersion: 1
  /** 关联一次输入到终止的稳定运行标识。 */
  readonly roundId: string
  /** 同一次运行内追加事件的顺序，从 1 起递增。 */
  readonly seq: number
  /** 事件发生时间（ISO 8601）。 */
  readonly at: string
}

/** Round → Request → Record 的最小事件联合，含受控 Hook 与容错治理可观测记录。 */
export type LoopTraceRecord = TraceEnvelope & (
  | { readonly type: 'round_started'; readonly input: string; readonly modelId: string; readonly budget?: LoopBudget; readonly thinking?: ThinkingMode }
  | { readonly type: 'model_request'; readonly requestId: string; readonly snapshot: Readonly<Record<string, unknown>> }
  | { readonly type: 'model_response'; readonly requestId: string; readonly response: ModelResponse; readonly durationMs?: number }
  | { readonly type: 'tool_result'; readonly requestId: string; readonly result: ToolResult; readonly durationMs?: number }
  | { readonly type: 'hook_event'; readonly hook: string; readonly phase: 'before_model' | 'before_tool' | 'after_tool' | 'model_retry' | 'reactive_compaction' | 'truncation_recovery'; readonly action: string; readonly detail?: string }
  | { readonly type: 'round_finished'; readonly stopReason: StopReason; readonly detail?: string; readonly durationMs?: number }
)

/** 模型请求前受控 Hook 上下文。 */
export interface BeforeModelHookContext {
  readonly roundId: string
  readonly step: number
  readonly maxSteps: number
  readonly messages: readonly Message[]
}

/** 模型请求前 Hook 返回的受控指令（不能修改预算或绕过安全底线）。 */
export type BeforeModelHookResult =
  | void
  | { readonly action: 'continue' }
  | { readonly action: 'inject_reminder'; readonly reminder: string; readonly reason?: string }
  | { readonly action: 'force_wrap_up'; readonly reminder: string; readonly reason: string }
  | { readonly action: 'abort'; readonly stopReason?: StopReason; readonly detail: string }

/** 工具执行前受控 Hook 上下文。 */
export interface BeforeToolHookContext {
  readonly roundId: string
  readonly step: number
  readonly call: ToolCall
}

/** 工具执行前 Hook 返回的受控指令：可放行或短路返回错误文本强制模型换路。 */
export type BeforeToolHookResult =
  | void
  | { readonly action: 'allow' }
  | { readonly action: 'block'; readonly output: string; readonly reason: string }

/** 工具执行后受控 Hook 上下文。 */
export interface AfterToolHookContext {
  readonly roundId: string
  readonly step: number
  readonly call: ToolCall
  readonly result: ToolResult
  readonly durationMs: number
}

/** 工具执行后 Hook 返回的受控指令。 */
export type AfterToolHookResult =
  | void
  | { readonly action: 'continue' }
  | { readonly action: 'inject_reminder'; readonly reminder: string; readonly reason?: string }
  | { readonly action: 'force_wrap_up'; readonly reminder: string; readonly reason: string }
  | { readonly action: 'abort'; readonly stopReason?: StopReason; readonly detail: string }

/**
 * 受控主循环横切钩子契约（LoopHooks）。
 * 边界：仅在有限生命周期点介入，不能放宽预算、跳过取消信号或破坏工具调用配对不变量。
 */
export interface LoopHooks {
  /** 用于轨迹与日志归因的稳定 Hook 标识。 */
  readonly name: string
  /** 每次组装上下文并调用模型前触发。 */
  beforeModel?(ctx: BeforeModelHookContext): BeforeModelHookResult | Promise<BeforeModelHookResult>
  /** 每个工具调用派发到 ToolRuntime 前触发；返回 block 时绝不执行底层工具。 */
  beforeTool?(ctx: BeforeToolHookContext): BeforeToolHookResult | Promise<BeforeToolHookResult>
  /** 每个工具结果落盘后按原序触发。 */
  afterTool?(ctx: AfterToolHookContext): AfterToolHookResult | Promise<AfterToolHookResult>
}

/** 强制轨迹端口；记录失败须停止新模型/工具调用，不能静默转成无日志运行。 */
export interface TrajectoryObserver {
  /** 追加并等待成功；实现应负责脱敏，不能写入鉴权头、密钥或敏感原文。 */
  append(record: LoopTraceRecord): Promise<void>
}

/** Loop 使用的显式依赖，由 Recipe/Cordis 装配；内核不依赖具体实现。 */
export interface LoopPorts {
  /** 上下文组装端口。 */
  readonly context: ContextPolicy
  /** 单一固定模型端口。 */
  readonly model: ModelAdapter
  /** 工具执行端口。 */
  readonly tools: ToolRuntime
  /** 必须等待追加成功的轨迹端口。 */
  readonly trace: TrajectoryObserver
}

/** 单次运行配置；不引入 plan/recover 阶段、策略路由或自动重规划。 */
export interface LoopOptions {
  /** 基础系统指令。 */
  readonly systemPrompt: string
  /** 可选的同会话前置已完成历史消息（仅由外层会话显式传入，不改变单 Round 边界）。 */
  readonly initialMessages?: readonly Message[]
  /** 显式思考模式；省略表示模型默认。 */
  readonly thinking?: ThinkingMode
  /** 不允许默默放宽或重置的运行限制。 */
  readonly budget: LoopBudget
  /** 来自交互入口的取消信号。 */
  readonly signal?: AbortSignal
  /** 是否在步数最后一步或 Token 逼近预算预警线时进入无工具优雅收尾模式（默认 false，保留硬熔断基线）。 */
  readonly gracefulWrapUp?: boolean
  /** 开启优雅收尾时触发 Token 预警的比例阈值（0..1，默认 0.85）。 */
  readonly wrapUpTokenRatio?: number
  /** 连续只读工具批次的最大并发数（默认 6）；写/执行/需审批调用始终按串行屏障执行。 */
  readonly maxToolConcurrency?: number
  /** 可选正文流式增量回调（仅用于实时渲染，最终结果与轨迹仍以完整 ModelResponse 为准）。 */
  readonly onTextDelta?: (text: string) => void
  /** 可选受控横切钩子列表（如 Doom Loop 守卫），按注册顺序依次执行且具备异常隔离。 */
  readonly hooks?: readonly LoopHooks[]
  /** 遇模型 context_length 超长错误时是否允许自动触发 1 次强制压缩再重试（默认 false，保留基线契约）。 */
  readonly reactiveCompaction?: boolean
  /** 整次运行内允许触发响应式压缩重试的最大次数（默认 1，防无限重试循环）。 */
  readonly maxReactiveCompactions?: number
  /** 遇模型单步输出截断（finishReason=length）时是否允许自动注入拆分提醒并提档输出上限重试（默认 false，保留基线契约）。 */
  readonly recoverOnTruncation?: boolean
  /** 整次运行内允许触发截断自愈的最大次数（默认 1）。 */
  readonly maxTruncationRecoveries?: number
  /**
   * 预算判定时对 Prompt Cache 命中输入 Token（cachedInputTokens）的折算权重（0..1，默认 1 保持名义全额计费基线；
   * 设为 0.1 时与主流供应商缓存读取 10% 计费对齐，避免高命中缓存提前触发 token_budget 熔断；名义 usage 仍如实记录）。
   */
  readonly cacheTokenBudgetWeight?: number
}

/** Loop 返回结果；completed 只表示交互结束，不表示外部任务验收通过。 */
export interface LoopResult extends RunResult {
  /** 本次运行分配的稳定 Round 标识，用于关联脱敏轨迹记录。 */
  readonly roundId?: string
  /** 稳定错误细分，例如 unsupported_thinking、model_truncated、trace_failed。 */
  readonly detail?: string
  /** 所有请求均提供 usage 时才给出累计值，否则整体保持 unknown。 */
  readonly usage?: ModelUsage
}
