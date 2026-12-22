/**
 * Harnevo 极薄内核领域契约占位（Slice 0）
 *
 * 职责：定义跨模块共享的最小运行状态与结果类型，作为 CLI、Recipe 与后续执行循环的稳定边界。
 * 边界：仅包含纯 TypeScript 类型与不可变核心语义，严禁依赖 Cordis、具体模型 SDK、工具实现或 CLI。
 */

/** 运行结束原因枚举（与 AGENTS.md §4 契约对齐） */
export type StopReason =
  | 'completed'
  | 'cancelled'
  | 'max_steps'
  | 'budget_exceeded'
  | 'timeout'
  | 'error'

/** 运行时实例的生命周期状态 */
export type RuntimeStatus = 'idle' | 'running' | 'disposing' | 'disposed'

/** 单次运行返回给交互层的最小结果契约 */
export interface RunResult {
  /** 本次运行生成的最终文本输出 */
  output: string
  /** 明确的终止原因，禁止返回模糊的成功/失败布尔值 */
  stopReason: StopReason
  /** 本次执行耗时（毫秒） */
  durationMs: number
}

/**
 * 已装配 Harness 实例向外部入口（CLI / 评测器）暴露的最小运行接口。
 * Recipe 负责组装 Cordis 上下文与插件，并通过此接口屏蔽底层装配细节。
 */
export interface HarnessRuntime {
  /** 执行单次输入并等待结果，支持通过 AbortSignal 传递取消意图 */
  run(input: string, signal?: AbortSignal): Promise<RunResult>
  /** 触发完整资源回收（含 Cordis 级联 dispose），可幂等调用 */
  dispose(): Promise<void>
  /** 查询当前运行时生命周期状态 */
  getStatus(): RuntimeStatus
}
