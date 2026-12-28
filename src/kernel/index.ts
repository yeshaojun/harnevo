/**
 * `kernel` 模块唯一公开出口。
 *
 * 职责：暴露极薄内核领域 IR 与有界线性执行循环，供 Recipe 与插件装配。
 * 边界与依赖方向：本模块处于依赖图最底层，不得反向依赖 `plugins/`、`recipes/` 或 `cli/`。
 */

export type { HarnessRuntime, RunResult, RuntimeStatus, StopReason } from './types.js'
export type {
  AfterToolHookContext,
  AfterToolHookResult,
  AssistantMessage,
  BeforeModelHookContext,
  BeforeModelHookResult,
  BeforeToolHookContext,
  BeforeToolHookResult,
  ContextInput,
  ContextPolicy,
  LoopBudget,
  LoopHooks,
  LoopOptions,
  LoopPorts,
  LoopResult,
  LoopTraceRecord,
  Message,
  ModelAdapter,
  ModelContinuation,
  ModelErrorKind,
  ModelErrorOptions,
  ModelRequest,
  ModelResponse,
  ModelStreamDelta,
  ModelUsage,
  PreparedModelCall,
  ThinkingMode,
  TokenUsageSummary,
  ToolCall,
  ToolDefinition,
  ToolExecuteOptions,
  ToolResult,
  ToolRuntime,
  TrajectoryObserver,
} from './loop-types.js'
export { ModelError } from './loop-types.js'
export { aggregateModelUsage, assertPairedHistory, summarizeTokenUsage } from './limits.js'
export { runLoop } from './loop.js'
