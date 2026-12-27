/**
 * Doom Loop 守卫插件（plugins/doom-loop）类型契约。
 *
 * 职责：定义检测模式类型、三阶梯处置等级（Nudge → Block → WrapUp & Stop）与可调阈值。
 * 边界与依赖方向：仅依赖 `kernel` 公开契约，不依赖具体工具或模型实现。
 */

/** 识别到的死循环/无进展模式分类。 */
export type DoomLoopPattern =
  | 'repeat_error'
  | 'repeat_edit_failure'
  | 'repeat_observation'
  | 'ping_pong'

/** 三阶梯处置阶段。 */
export type DoomLoopStage = 'nudge' | 'block' | 'wrap_up'

/** Doom Loop 触发观测事件（用于测试断言与外部日志）。 */
export interface DoomLoopDetectionEvent {
  readonly roundId: string
  readonly step: number
  readonly pattern: DoomLoopPattern
  readonly stage: DoomLoopStage
  readonly toolName: string
  readonly detail: string
}

/** `createDoomLoopHook` 配置旋钮。 */
export interface DoomLoopOptions {
  /** 滑动窗口最大保留的工具调用记录数（默认 20）。 */
  readonly windowSize?: number
  /** 同一工具+相同参数连续报错触发阈值（默认 3）。 */
  readonly errorRepeatThreshold?: number
  /** `edit_file` 针对同一文件路径连续失败触发阈值（默认 4）。 */
  readonly editFailureThreshold?: number
  /** 同一工具+相同参数连续产生相同输出触发阈值（默认 3）。 */
  readonly sameObservationThreshold?: number
  /** A-B-A-B 乒乓震荡触发周期数（默认 3 个完整周期即 6 次调用）。 */
  readonly pingPongCycles?: number
  /** 可选观测回调。 */
  readonly onDetect?: (event: DoomLoopDetectionEvent) => void
}
