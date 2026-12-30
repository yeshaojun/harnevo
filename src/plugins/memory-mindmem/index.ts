/**
 * MindMem 心智状态驱动记忆插件（plugins/memory-mindmem）唯一公开出口。
 *
 * 职责：对外暴露基于 arXiv:2611.16223v1 的可配置状态槽 Schema、异步状态巩固器、
 * 在线 Mind 主动推理器、确定性溯源链路解析器与 MindMemMemoryProvider。
 * 边界与依赖方向：仅依赖 `kernel`、`memory-core` 公开出口与 Node 标准库。
 */

export {
  AGENT_COLLAB_SCHEMA,
  COMPANION_DIALOGUE_SCHEMA,
  createEmptyMindState,
  formatMemoryModeLabel,
  isSlotAccessible,
  normalizeMemoryMode,
  type MemoryMode,
  type MemoryRuntimeSnapshot,
  type MindEpistemicKind,
  type MindMemoryState,
  type MindMemMemoryOptions,
  type MindSlotDimensionDef,
  type MindSlotEntry,
  type MindSlotSchema,
  type MindSlotStatus,
  type MindSlotType,
} from './schema.js'
export {
  consolidateMindState,
  type MindConsolidationOutput,
} from './consolidator.js'
export {
  resolveMindMemEvidence,
  type ProvenanceResolutionInput,
  type ProvenanceResolutionOutput,
} from './provenance.js'
export {
  runMindReasoner,
  type MindReasonerInput,
  type MindReasonerOutput,
} from './mind-reasoner.js'
export {
  decideAutoRecallRoute,
  selectFastSlots,
  type AutoRouteDecision,
} from './router.js'
export {
  MindMemMemoryProvider,
  type MindMemDiskLoadResult,
} from './provider.js'
