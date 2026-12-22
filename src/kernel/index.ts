/**
 * `kernel` 模块唯一公开出口。
 *
 * 职责：暴露 Harnevo 极薄内核的领域 IR 与核心运行接口（Slice 0 仅含最小契约，Main Loop 将在 Slice 1 引入）。
 * 边界与依赖方向：本模块处于依赖图最底层，不得反向依赖 `plugins/`、`recipes/` 或 `cli/`。
 */

export type { HarnessRuntime, RunResult, RuntimeStatus, StopReason } from './types.js'
