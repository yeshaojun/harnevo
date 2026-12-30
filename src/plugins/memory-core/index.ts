/**
 * 记忆模块共享契约与底座插件（plugins/memory-core）唯一公开出口。
 *
 * 职责：对外暴露统一记忆端口、脱敏情节库、零依赖 BM25 检索器、辅助模型调用与 ContextPolicy 桥接器。
 * 边界与依赖方向：仅依赖 `kernel` 公开出口与 Node 标准库。
 */

export {
  MEMORY_FORMAT_VERSION,
  type EpisodicRetriever,
  type EpisodicSearchHit,
  type EpisodicSearchQuery,
  type EpisodicTurn,
  type MemoryConsolidationResult,
  type MemoryProvider,
  type MemoryRecallRequest,
  type MemoryRecallResult,
  type MemoryStrategy,
} from './types.js'
export {
  EpisodicStore,
  isEpisodeAccessible,
  type EpisodicAccessScope,
  type EpisodicStoreOptions,
} from './episodic-store.js'
export {
  HybridBm25Retriever,
  tokenizeForMemory,
  type HybridBm25RetrieverOptions,
} from './retriever.js'
export {
  extractJsonObject,
  invokeMemoryModel,
  mergeOptionalUsage,
  type MemoryModelCallOptions,
  type MemoryModelCallResult,
} from './llm-helper.js'
export {
  MemoryContextBridge,
  type MemoryContextBridgeOptions,
} from './context-bridge.js'
