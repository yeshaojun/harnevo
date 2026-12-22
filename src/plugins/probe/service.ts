/**
 * Slice 0 探针服务（ProbeService）
 *
 * 职责：在尚未引入真实模型与工具的阶段 0，验证 Cordis v4 的 Service 注册、
 * 响应式依赖门控（inject）与可撤销副作用（this.ctx.effect）机制是否按预期闭环工作。
 * 边界：仅用于脚手架冒烟与生命周期演示，后续 Slice 1 将由真实核心槽位服务接管主能力。
 */

import { Context, Service } from 'cordis'

declare module 'cordis' {
  interface Context {
    /** Slice 0 生命周期探针服务 */
    probe: ProbeService
  }
}

/** 探针处理器函数签名 */
export type ProbeHandler = (input: string) => string

/** 探针服务构造配置 */
export interface ProbeServiceConfig {
  /** 可选生命周期事件回调，便于 CLI 或测试实时观察挂载与清理轨迹 */
  onLifecycleLog?: (message: string) => void
}

/**
 * Cordis 探针服务。
 * 演示如何用 `this.ctx.effect()` 将“子插件注册的资源”自动绑定到调用方 Fiber 生命周期。
 */
export class ProbeService extends Service {
  private readonly handlers = new Map<string, ProbeHandler>()
  private readonly lifecycleLog: string[] = []
  private readonly onLifecycleLog?: (message: string) => void

  constructor(ctx: Context, config: ProbeServiceConfig = {}) {
    super(ctx, 'probe')
    this.onLifecycleLog = config.onLifecycleLog
    this.record('service:probe:mounted')

    // Why: 在服务自身作用域注册 disposer，确保服务卸载时可观察到完整清理轨迹。
    ctx.effect(() => {
      return () => {
        this.record('service:probe:disposed')
      }
    }, 'probe:service-lifecycle')
  }

  /**
   * 注册一个命名探针处理器。
   *
   * Why: Cordis v4 通过 traceable Proxy 在方法调用时把 `this.ctx` 自动指向调用方插件的上下文，
   * 因此在此调用 `this.ctx.effect()` 注册的清理函数会在“调用方插件”卸载时自动触发，无需调用方手动反注册。
   */
  registerHandler(name: string, handler: ProbeHandler): () => void {
    return this.ctx.effect(() => {
      if (this.handlers.has(name)) {
        throw new Error(`Probe handler "${name}" is already registered`)
      }
      this.handlers.set(name, handler)
      this.record(`handler:${name}:registered`)

      return () => {
        this.handlers.delete(name)
        this.record(`handler:${name}:cleaned`)
      }
    }, `probe.registerHandler(${name})`)
  }

  /** 列出当前已激活的所有探针处理器名称 */
  listHandlers(): string[] {
    return [...this.handlers.keys()]
  }

  /** 执行首个已注册的处理器，并返回结果文本 */
  handle(input: string): string {
    const first = this.handlers.entries().next()
    if (first.done) {
      throw new Error('No probe handler registered')
    }
    const [name, fn] = first.value
    return `[probe:${name}] ${fn(input)}`
  }

  /** 返回当前服务记录的生命周期事件快照（只读拷贝） */
  getLifecycleLog(): readonly string[] {
    return [...this.lifecycleLog]
  }

  private record(event: string): void {
    this.lifecycleLog.push(event)
    this.onLifecycleLog?.(event)
  }
}
