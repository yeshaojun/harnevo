/**
 * `context-managed` 模块唯一公开出口：四层阶梯上下文管理服务、压缩引擎与主模型摘要器工厂。
 *
 * 职责：作为 `ctx.context` 顶层白名单槽位的进阶实现，与 `context-basic` 共享统一 `ContextPolicy` 契约，
 * 支持无损对照切换与 Eval A/B 指标量化评估。
 */

export {
  applyL1MicroCompaction,
  assembleManagedContext,
  buildDeterministicFallbackSummary,
  measureMessagesBytes,
  partitionSemanticUnits,
  type SemanticUnit,
} from './compactor.js'
export { ManagedContext, createModelContextSummarizer } from './service.js'
export type {
  CompactionStage,
  ContextSnapshotStats,
  ContextStrategy,
  ContextSummarizer,
  ManagedContextOptions,
} from './types.js'
