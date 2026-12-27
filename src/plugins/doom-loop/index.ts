/**
 * Doom Loop 守卫插件（plugins/doom-loop）唯一公开出口。
 *
 * 职责：暴露 Canonical 指纹计算与可挂载到内核 `LoopOptions.hooks` 的三阶梯 Doom Loop 守卫。
 * 边界与依赖方向：仅依赖 `kernel` 公开契约；不绑定具体模型 SDK、工具或 UI。
 */

export { canonicalizeValue, computeCallKey, createDoomLoopHook } from './detector.js'
export type {
  DoomLoopDetectionEvent,
  DoomLoopOptions,
  DoomLoopPattern,
  DoomLoopStage,
} from './types.js'
