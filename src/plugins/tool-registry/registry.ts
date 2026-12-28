/**
 * Tool Registry 核心服务：动态注册、作用域自动回收、中间件管线与统一路由执行器。
 *
 * 职责：实现内核 `ToolRuntime` 契约并挂载到 Cordis 顶层白名单槽位 `ctx.tools`；
 * 统一管理工具动态插拔、可见性控制（eager/deferred）、按入参 Fail-Closed 并发安全评估、
 * 洋葱中间件拦截以及出口脱敏与 UTF-8 字节上限兜底。
 * 边界与依赖方向：依赖 `cordis` 与 `kernel` 公开契约；不绑定任何具体工具实现、模型 SDK 或 UI。
 */

import { Service, type Context } from 'cordis'
import type { ToolCall, ToolDefinition, ToolExecuteOptions, ToolResult, ToolRuntime } from '../../kernel/index.js'
import type {
  RegisteredToolInfo,
  ToolConcurrencyGuard,
  ToolDefinitionFilter,
  ToolExecutionContext,
  ToolExecutionOutcome,
  ToolMiddleware,
  ToolMiddlewareContext,
  ToolRegistryOptions,
  ToolSpec,
} from './types.js'

declare module 'cordis' {
  interface Context {
    /** 动态工具注册与路由服务（同时满足内核 ToolRuntime 契约）。 */
    tools: ToolRegistry
  }
}

const TOOL_NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9_.:-]{0,63}$/
const TRUNCATE_MARKER = Buffer.from('\n[output truncated]')

interface InternalToolEntry {
  readonly spec: ToolSpec<any>
  readonly info: Omit<RegisteredToolInfo, 'active'>
  active: boolean
}

/**
 * 按 UTF-8 字节上限安全裁剪文本，绝不截断多字节字符产生 U+FFFD 乱码。
 *
 * Why: 与内核 limits 保持一致的 UTF-8 边界语义，同时作为 Registry 出口兜底，
 * 确保任意新注册工具即使未自行限长也不会撑爆单步工具回传预算。
 */
function clipUtf8Output(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return ''
  const rawBuf = Buffer.from(text, 'utf8')
  if (rawBuf.length <= maxBytes) return text

  if (TRUNCATE_MARKER.length >= maxBytes) {
    return decodeValidUtf8Prefix(TRUNCATE_MARKER, maxBytes)
  }
  const bodyLimit = maxBytes - TRUNCATE_MARKER.length
  return decodeValidUtf8Prefix(rawBuf, bodyLimit) + TRUNCATE_MARKER.toString('utf8')
}

/** 解码不超过 maxBytes 的完整 UTF-8 字符前缀，避免尾字节被腰斩产生 U+FFFD。 */
function decodeValidUtf8Prefix(buf: Buffer, maxBytes: number): string {
  return new TextDecoder('utf-8').decode(buf.subarray(0, Math.min(buf.length, maxBytes)), { stream: true })
}

/** 格式化错误结果对象。 */
function makeErrorResult(callId: string, output: string): ToolResult {
  return { callId, status: 'error', output }
}

/**
 * 动态工具注册与路由服务（挂载于 `ctx.tools`）。
 */
export class ToolRegistry extends Service implements ToolRuntime {
  private readonly entries = new Map<string, InternalToolEntry>()
  private readonly middlewares = new Map<number, ToolMiddleware>()
  private readonly definitionFilters = new Map<number, ToolDefinitionFilter>()
  private readonly concurrencyGuards = new Map<number, ToolConcurrencyGuard>()
  private nextMiddlewareId = 1
  private nextFilterId = 1
  private nextGuardId = 1
  private readonly redactText: (text: string) => string

  constructor(ctx: Context, private readonly options: ToolRegistryOptions = {}) {
    super(ctx, 'tools')
    this.redactText = options.redactText ?? (value => value)

    ctx.effect(() => {
      this.options.onLifecycleLog?.('service:tools:mounted')
      return () => {
        this.entries.clear()
        this.middlewares.clear()
        this.definitionFilters.clear()
        this.concurrencyGuards.clear()
        this.options.onLifecycleLog?.('service:tools:disposed')
      }
    }, 'tool-registry:lifecycle')
  }

  /** 判断某已注册条目是否通过全部可见性过滤器。 */
  private isExposed(entry: InternalToolEntry): boolean {
    if (!entry.active) return false
    if (this.definitionFilters.size === 0) return true
    const info: RegisteredToolInfo = {
      ...entry.info,
      definition: structuredClone(entry.info.definition),
      active: entry.active,
    }
    for (const filter of this.definitionFilters.values()) {
      if (!filter(info)) return false
    }
    return true
  }

  /**
   * 动态汇总当前所有对模型可见（eager 或已激活 deferred，且通过全部定义过滤器）的工具定义快照。
   * 每次返回深拷贝，防止模型适配器或外部调用方篡改注册表内 Schema。
   */
  get definitions(): readonly ToolDefinition[] {
    const result: ToolDefinition[] = []
    for (const entry of this.entries.values()) {
      if (this.isExposed(entry)) {
        result.push(structuredClone(entry.info.definition))
      }
    }
    return result
  }

  /**
   * 动态注册一个工具，并自动绑定到调用方插件的 Cordis Fiber 生命周期。
   *
   * Why: Cordis v4 traceable Proxy 会在方法调用期间将 `this.ctx` 指向调用方上下文，
   * 从而实现“插件卸载即自动反注册”，无需每个工具插件手写清理逻辑。
   */
  register<TArgs = unknown>(spec: ToolSpec<TArgs>): () => void {
    const name = spec?.definition?.name
    if (typeof name !== 'string' || !TOOL_NAME_PATTERN.test(name)) {
      throw new Error(`invalid_tool_name:${String(name)}`)
    }
    if (typeof spec.execute !== 'function') {
      throw new Error(`invalid_tool_executor:${name}`)
    }

    const visibility = spec.visibility ?? 'eager'
    const source = spec.source ?? 'plugin'

    return this.ctx.effect(() => {
      if (this.entries.has(name)) {
        throw new Error(`duplicate_tool:${name}`)
      }
      const entry: InternalToolEntry = {
        spec,
        info: {
          name,
          source,
          sideEffect: spec.sideEffect,
          idempotent: spec.idempotent,
          visibility,
          definition: structuredClone(spec.definition),
        },
        active: visibility === 'eager',
      }
      this.entries.set(name, entry)
      this.options.onLifecycleLog?.(`tool:${name}:registered`)

      return () => {
        this.entries.delete(name)
        this.options.onLifecycleLog?.(`tool:${name}:unregistered`)
      }
    }, `tool-registry.register(${name})`)
  }

  /**
   * 注册工具执行洋葱中间件，自动绑定调用方 Fiber 生命周期，卸载时自动摘除。
   */
  useMiddleware(middleware: ToolMiddleware): () => void {
    const id = this.nextMiddlewareId++
    return this.ctx.effect(() => {
      this.middlewares.set(id, middleware)
      this.options.onLifecycleLog?.(`middleware:${id}:registered`)
      return () => {
        this.middlewares.delete(id)
        this.options.onLifecycleLog?.(`middleware:${id}:unregistered`)
      }
    }, `tool-registry.middleware(${id})`)
  }

  /**
   * 注册工具定义可见性过滤器，自动绑定调用方 Fiber 生命周期，卸载时自动摘除。
   *
   * Why: 权限模式切换需要按副作用等级即时增减对模型暴露的工具 Schema，
   * 同时保持工具仍可被路由至权限中间件以产出精准的 `permission_denied` 审计错误码。
   */
  addDefinitionFilter(filter: ToolDefinitionFilter): () => void {
    const id = this.nextFilterId++
    return this.ctx.effect(() => {
      this.definitionFilters.set(id, filter)
      this.options.onLifecycleLog?.(`filter:${id}:registered`)
      return () => {
        this.definitionFilters.delete(id)
        this.options.onLifecycleLog?.(`filter:${id}:unregistered`)
      }
    }, `tool-registry.filter(${id})`)
  }

  /**
   * 注册并发安全治理守卫，绑定调用方 Fiber 生命周期，卸载时自动摘除。
   */
  addConcurrencyGuard(guard: ToolConcurrencyGuard): () => void {
    const id = this.nextGuardId++
    return this.ctx.effect(() => {
      this.concurrencyGuards.set(id, guard)
      return () => {
        this.concurrencyGuards.delete(id)
      }
    }, `tool-registry.concurrency-guard(${id})`)
  }

  /** 激活一个延迟加载（deferred）工具，使其进入后续模型请求的 `definitions` 并允许被路由调用。 */
  activate(name: string): boolean {
    const entry = this.entries.get(name)
    if (!entry) return false
    entry.active = true
    return true
  }

  /** 停用一个延迟加载工具（仅对 deferred 工具生效；eager 核心工具通过卸载插件移除）。 */
  deactivate(name: string): boolean {
    const entry = this.entries.get(name)
    if (!entry || entry.info.visibility !== 'deferred') return false
    entry.active = false
    return true
  }

  /** 判断指定名称的工具是否已注册（不区分是否激活）。 */
  has(name: string): boolean {
    return this.entries.has(name)
  }

  /** 查询单个已注册工具的只读元数据快照。 */
  get(name: string): RegisteredToolInfo | undefined {
    const entry = this.entries.get(name)
    if (!entry) return undefined
    return {
      ...entry.info,
      definition: structuredClone(entry.info.definition),
      active: entry.active,
    }
  }

  /** 列出所有已注册工具的只读元数据快照（含 eager 与 deferred）。 */
  list(): readonly RegisteredToolInfo[] {
    return [...this.entries.values()].map(entry => ({
      ...entry.info,
      definition: structuredClone(entry.info.definition),
      active: entry.active,
    }))
  }

  /**
   * 按本次实际入参动态评估工具调用是否可并发执行（Fail-Closed）。
   *
   * 规则：未知工具、未激活工具、参数校验失败或判定函数抛错时，一律保守返回 `false`。
   */
  isConcurrencySafe(call: ToolCall): boolean {
    const entry = this.entries.get(call.name)
    if (!entry || !entry.active) return false

    const info: RegisteredToolInfo = {
      ...entry.info,
      definition: structuredClone(entry.info.definition),
      active: entry.active,
    }
    for (const guard of this.concurrencyGuards.values()) {
      try {
        if (!guard(info, call)) return false
      } catch {
        return false
      }
    }

    let parsedArgs: unknown = call.arguments
    if (entry.spec.validate) {
      try {
        const validation = entry.spec.validate(call.arguments)
        if (!validation.ok) return false
        parsedArgs = validation.data
      } catch {
        return false
      }
    }

    if (entry.spec.isConcurrencySafe) {
      try {
        return Boolean(entry.spec.isConcurrencySafe(parsedArgs))
      } catch {
        return false
      }
    }
    return entry.info.sideEffect === 'read_only'
  }

  /**
   * 统一路由与执行管线：取消检查 → 名称路由 → 参数校验 → 中间件洋葱链 → 工具执行 → 出口脱敏与字节裁剪。
   */
  async execute(
    call: ToolCall,
    signal: AbortSignal,
    maxOutputBytes: number,
    options?: ToolExecuteOptions,
  ): Promise<ToolResult> {
    signal.throwIfAborted()

    const entry = this.entries.get(call.name)
    if (!entry || !entry.active) {
      const visibleNames = [...this.entries.values()]
        .filter(item => this.isExposed(item))
        .map(item => item.info.name)
      const hint = visibleNames.length > 0 ? ` (available: ${visibleNames.join(', ')})` : ''
      return makeErrorResult(call.id, `unknown_tool${hint}`)
    }

    // 1. 参数校验
    let parsedArgs: unknown = call.arguments
    if (entry.spec.validate) {
      try {
        const validated = entry.spec.validate(call.arguments)
        if (!validated.ok) {
          const text = validated.message ? `${validated.code}: ${validated.message}` : validated.code
          return makeErrorResult(call.id, this.redactText(text))
        }
        parsedArgs = validated.data
      } catch {
        return makeErrorResult(call.id, 'invalid_arguments')
      }
    }

    const execCtx: ToolExecutionContext = {
      callId: call.id,
      signal,
      maxOutputBytes,
      redactText: this.redactText,
      ...(options?.runWithoutToolTimeout ? { runWithoutToolTimeout: options.runWithoutToolTimeout } : {}),
    }
    const toolInfo: RegisteredToolInfo = {
      ...entry.info,
      definition: structuredClone(entry.info.definition),
      active: entry.active,
    }
    const mwCtx: ToolMiddlewareContext = {
      call,
      tool: toolInfo,
      parsedArgs,
      exec: execCtx,
    }

    // 2. 组装洋葱中间件链 + 核心工具执行
    const chain = [...this.middlewares.values()]
    const invokeCore = () => entry.spec.execute(parsedArgs, execCtx)

    let outcome: ToolExecutionOutcome
    try {
      const dispatch = (index: number): Promise<ToolExecutionOutcome> => {
        signal.throwIfAborted()
        const current = chain[index]
        if (!current) return invokeCore()
        let called = false
        return current(mwCtx, () => {
          if (called) return Promise.reject(new Error('middleware_next_called_multiple_times'))
          called = true
          return dispatch(index + 1)
        })
      }
      outcome = await dispatch(0)
    } catch (error) {
      // Why: 若因超时或用户取消中断，必须向上抛出以便内核识别取消/超时语义并正确结算 unknown/cancelled。
      if (signal.aborted) throw error
      const message = error instanceof Error ? error.message : 'tool_execution_failed'
      return makeErrorResult(call.id, clipUtf8Output(this.redactText(message), maxOutputBytes))
    }

    // 3. 出口统一脱敏与 UTF-8 安全裁剪兜底
    const redactedRaw = this.redactText(outcome.rawOutput ?? outcome.output)
    const redactedOutput = this.redactText(outcome.output)
    const clippedOutput = clipUtf8Output(redactedOutput, maxOutputBytes)
    const hasRawDifference = outcome.rawOutput !== undefined || clippedOutput !== redactedOutput

    return {
      callId: call.id,
      status: outcome.status,
      output: clippedOutput,
      ...(hasRawDifference ? { rawOutput: redactedRaw } : {}),
    }
  }
}
