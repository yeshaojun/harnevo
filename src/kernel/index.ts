/**
 * `kernel` 模块唯一公开出口。
 *
 * 职责：暴露极薄内核领域 IR 与有界线性执行循环，供 Recipe 与插件装配。
 * 边界与依赖方向：本模块处于依赖图最底层，不得反向依赖 `plugins/`、`recipes/` 或 `cli/`。
 */

export type { HarnessRuntime, RunResult, RuntimeStatus, StopReason } from './types.js'
export type {
  AssistantMessage,
  ContextInput,
  ContextPolicy,
  LoopBudget,
  LoopOptions,
  LoopPorts,
  LoopResult,
  LoopTraceRecord,
  Message,
  ModelAdapter,
  ModelContinuation,
  ModelRequest,
  ModelResponse,
  ModelStreamDelta,
  ModelUsage,
  PreparedModelCall,
  ThinkingMode,
  ToolCall,
  ToolDefinition,
  ToolResult,
  ToolRuntime,
  TrajectoryObserver,
} from './loop-types.js'
export { assertPairedHistory } from './limits.js'
export { runLoop } from './loop.js'
