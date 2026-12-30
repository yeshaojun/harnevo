/**
 * MindMem 确定性溯源链路解析与证据装配（Provenance Resolver）。
 *
 * 职责：复现论文 §3.2 的 E_t = Assemble(Resolve(S_t), V_t) 确定性检索管线：
 * 校验 Mind 选中的槽位 ID 与候选情节 ID 是否合法，沿选中槽位的 sourceEpisodeIds 反查原始情节，
 * 在相同因果/可见性边界与证据条目上限（maxEvidenceRecords）下去重并按时间排序，
 * 同时记录哪些情节是仅靠溯源指针跨越词法鸿沟找回的（provenanceAddedIds）。
 * 边界与依赖方向：纯确定性模块，仅依赖 `memory-core` 与 `memory-mindmem/schema`。
 */

import type { EpisodicAccessScope, EpisodicStore, EpisodicTurn } from '../memory-core/index.js'
import type { MindSlotEntry } from './schema.js'

/** 溯源装配输入。 */
export interface ProvenanceResolutionInput {
  readonly requestedSlotIds: readonly string[]
  readonly requestedEpisodeIds: readonly string[]
  readonly accessibleSlots: readonly MindSlotEntry[]
  readonly initialCandidates: readonly EpisodicTurn[]
  readonly store: EpisodicStore
  readonly accessScope: EpisodicAccessScope
  readonly maxEvidenceRecords: number
}

/** 溯源装配输出（含详细诊断归因字段）。 */
export interface ProvenanceResolutionOutput {
  /** 通过合法性校验的选中状态槽。 */
  readonly selectedSlots: readonly MindSlotEntry[]
  /** 最终送入主生成器的去重有序原始情节（严格 <= maxEvidenceRecords）。 */
  readonly finalEpisodes: readonly EpisodicTurn[]
  /** 初筛候选的原始 ID 列表。 */
  readonly initialCandidateIds: readonly string[]
  /** 通过合法性校验的 Mind 选中初筛情节 ID。 */
  readonly validCandidateEpisodeIds: readonly string[]
  /** 仅通过状态槽溯源指针补回、原本不在初筛候选中的情节 ID（核心差异化证据）。 */
  readonly provenanceAddedIds: readonly string[]
  /** 被剔除的非法/越界 ID 计数。 */
  readonly rejectedIdsCount: number
}

/**
 * 确定性执行 E_t = Assemble(Resolve(S_t), V_t)：
 * 优先保证状态槽溯源证据入列，再补充 Mind 选中的初筛候选，严格遵守共享条目上限与因果/可见性边界。
 */
export function resolveMindMemEvidence(input: ProvenanceResolutionInput): ProvenanceResolutionOutput {
  const slotById = new Map<string, MindSlotEntry>(input.accessibleSlots.map((s) => [s.id, s]))
  const candidateById = new Map<string, EpisodicTurn>(input.initialCandidates.map((e) => [e.id, e]))
  const initialCandidateIds = input.initialCandidates.map((e) => e.id)
  const initialCandidateSet = new Set(initialCandidateIds)

  const selectedSlots: MindSlotEntry[] = []
  const seenSlotIds = new Set<string>()
  let rejectedIdsCount = 0

  for (const rawId of input.requestedSlotIds) {
    if (seenSlotIds.has(rawId)) continue
    const slot = slotById.get(rawId)
    if (!slot) {
      rejectedIdsCount += 1
      continue
    }
    seenSlotIds.add(rawId)
    selectedSlots.push(slot)
  }

  const validCandidateEpisodes: EpisodicTurn[] = []
  const seenCandidateIds = new Set<string>()
  for (const rawId of input.requestedEpisodeIds) {
    if (seenCandidateIds.has(rawId)) continue
    const candidate = candidateById.get(rawId)
    if (!candidate) {
      rejectedIdsCount += 1
      continue
    }
    seenCandidateIds.add(rawId)
    validCandidateEpisodes.push(candidate)
  }

  // 1. 沿选中状态槽的溯源指针反查原始情节（严格施加与初筛相同的因果和可见性截断）
  const linkedIds: string[] = []
  for (const slot of selectedSlots) {
    for (const epId of slot.sourceEpisodeIds) {
      linkedIds.push(epId)
    }
  }
  const resolvedLinkedEpisodes = input.store.getByIds(linkedIds, input.accessScope)

  // 2. 合并去重：优先保留溯源补回的证据（特别是最新轮次的槽位证据），再合并 Mind 选中的初筛候选
  // Why: 这样即使初筛命中了很多词法相似但无关的旧记录，关键溯源证据也不会被挤出 maxEvidenceRecords 预算。
  const cap = Math.max(0, input.maxEvidenceRecords)
  const chosenMap = new Map<string, EpisodicTurn>()

  // 溯源证据按时间倒序优先装填（避免过旧条目挤掉最新演变状态），装满后最终再按时间升序呈现
  const linkedPriority = [...resolvedLinkedEpisodes].sort((a, b) => b.turnIndex - a.turnIndex)
  for (const ep of linkedPriority) {
    if (chosenMap.size >= cap) break
    if (!chosenMap.has(ep.id)) {
      chosenMap.set(ep.id, ep)
    }
  }

  for (const ep of validCandidateEpisodes) {
    if (chosenMap.size >= cap) break
    if (!chosenMap.has(ep.id)) {
      chosenMap.set(ep.id, ep)
    }
  }

  const finalEpisodes = [...chosenMap.values()].sort((a, b) => a.turnIndex - b.turnIndex)
  const provenanceAddedIds = finalEpisodes
    .map((e) => e.id)
    .filter((id) => !initialCandidateSet.has(id))

  return {
    selectedSlots,
    finalEpisodes,
    initialCandidateIds,
    validCandidateEpisodeIds: validCandidateEpisodes.map((e) => e.id),
    provenanceAddedIds,
    rejectedIdsCount,
  }
}
