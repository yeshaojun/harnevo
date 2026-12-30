/**
 * MindMem 心智状态驱动记忆提供者（MindMemMemoryProvider）。
 *
 * 职责：实现 `MemoryProvider` 契约，支持四档运行模式（`off` / `fast` / `auto` / `mind`），
 * 耦合「纯文件脱敏持久化（episodes.jsonl + mind-state.json）→ 异步状态巩固 → 快慢双路径在线召回 →
 * 确定性溯源链路反查 → 证据校准型上下文注入」，并在 Mind 异常/非法输出时 Fail-Safe 降级。
 * 铁律：在线生成的 `thinking` 仅服务当轮回复，绝不写回情节库或状态槽，防止记忆自污染。
 * 边界与依赖方向：仅依赖 `kernel`、`memory-core` 与 Node 文件系统。
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import {
  EpisodicStore,
  HybridBm25Retriever,
  MEMORY_FORMAT_VERSION,
  mergeOptionalUsage,
  type EpisodicRetriever,
  type EpisodicSearchHit,
  type EpisodicTurn,
  type MemoryConsolidationResult,
  type MemoryProvider,
  type MemoryRecallRequest,
  type MemoryRecallResult,
} from '../memory-core/index.js'
import { consolidateMindState } from './consolidator.js'
import { runMindReasoner } from './mind-reasoner.js'
import { resolveMindMemEvidence } from './provenance.js'
import { decideAutoRecallRoute, selectFastSlots } from './router.js'
import {
  AGENT_COLLAB_SCHEMA,
  createEmptyMindState,
  isSlotAccessible,
  type MemoryMode,
  type MemoryRuntimeSnapshot,
  type MindMemoryState,
  type MindMemMemoryOptions,
  type MindSlotEntry,
  type MindSlotSchema,
} from './schema.js'

/** 磁盘恢复统计（隔离损坏文件而不阻断启动）。 */
export interface MindMemDiskLoadResult {
  readonly episodesLoaded: number
  readonly malformedEpisodeLines: number
  readonly stateLoaded: boolean
  readonly stateCorrupted: boolean
}

interface PersistedMindStateFile {
  readonly formatVersion: typeof MEMORY_FORMAT_VERSION
  readonly state: MindMemoryState
}

/**
 * 校验并净化从磁盘反序列化的状态槽快照；不合法则返回 null。
 */
function parsePersistedMindState(raw: unknown): MindMemoryState | null {
  if (!raw || typeof raw !== 'object') return null
  const obj = raw as Partial<PersistedMindStateFile>
  if (obj.formatVersion !== MEMORY_FORMAT_VERSION || !obj.state || typeof obj.state !== 'object') {
    return null
  }
  const st = obj.state as Partial<MindMemoryState>
  if (
    typeof st.schemaName !== 'string' ||
    typeof st.nextSlotSeq !== 'number' ||
    !Number.isSafeInteger(st.nextSlotSeq) ||
    st.nextSlotSeq < 1 ||
    typeof st.lastConsolidatedTurn !== 'number' ||
    !Array.isArray(st.entries)
  ) {
    return null
  }
  const validEntries: MindSlotEntry[] = []
  for (const item of st.entries) {
    if (!item || typeof item !== 'object') continue
    const e = item as Partial<MindSlotEntry>
    if (
      typeof e.id !== 'string' ||
      typeof e.dimension !== 'string' ||
      (e.type !== 'text' && e.type !== 'structured') ||
      typeof e.content !== 'string' ||
      (e.status !== 'active' && e.status !== 'superseded' && e.status !== 'closed') ||
      (e.epistemic !== 'observed' && e.epistemic !== 'inferred') ||
      !Array.isArray(e.sourceEpisodeIds) ||
      typeof e.updatedAtTurn !== 'number'
    ) {
      continue
    }
    validEntries.push({
      id: e.id,
      dimension: e.dimension,
      type: e.type,
      content: e.content,
      ...(typeof e.scope === 'string' && e.scope.trim() ? { scope: e.scope } : {}),
      status: e.status,
      epistemic: e.epistemic,
      sourceEpisodeIds: e.sourceEpisodeIds.filter((x): x is string => typeof x === 'string'),
      updatedAtTurn: e.updatedAtTurn,
      ...(Array.isArray(e.visibleTo)
        ? { visibleTo: e.visibleTo.filter((x): x is string => typeof x === 'string') }
        : {}),
    })
  }
  return {
    schemaName: st.schemaName,
    nextSlotSeq: st.nextSlotSeq,
    entries: validEntries,
    lastConsolidatedTurn: st.lastConsolidatedTurn,
    updatedAt: typeof st.updatedAt === 'string' ? st.updatedAt : new Date(0).toISOString(),
  }
}

/**
 * 方案 B（主干融合版）：MindMem 结构化状态槽 + 快慢双路径召回 + 纯文件持久化实现。
 */
export class MindMemMemoryProvider implements MemoryProvider {
  readonly strategy = 'mindmem' as const
  private readonly schema: MindSlotSchema
  private readonly store: EpisodicStore
  private readonly retriever: EpisodicRetriever
  private readonly initialCandidateK: number
  private readonly defaultMaxEvidenceRecords: number
  private readonly autoMindSlotThreshold: number
  private readonly maxFastSlots: number
  private readonly consolidationBatchSize: number
  private readonly maxTotalEntries: number
  private readonly redactText: (text: string) => string
  private mode: MemoryMode
  private state: MindMemoryState

  constructor(private readonly options: MindMemMemoryOptions) {
    this.schema = options.schema ?? AGENT_COLLAB_SCHEMA
    this.redactText = options.redactText ?? ((text: string) => text)
    this.store = new EpisodicStore({
      ...(options.episodesFilePath ? { filePath: options.episodesFilePath } : {}),
      redactText: this.redactText,
    })
    this.retriever = options.retriever ?? new HybridBm25Retriever()
    this.mode = options.initialMode ?? 'mind'
    this.initialCandidateK = options.initialCandidateK ?? 12
    this.defaultMaxEvidenceRecords = options.defaultMaxEvidenceRecords ?? 8
    this.autoMindSlotThreshold = options.autoMindSlotThreshold ?? 12
    this.maxFastSlots = options.maxFastSlots ?? 10
    this.consolidationBatchSize = options.consolidationBatchSize ?? 16
    this.maxTotalEntries = options.maxTotalEntries ?? 80
    this.state = createEmptyMindState(this.schema)
  }

  /** 读取当前激活的记忆运行档位。 */
  getMode(): MemoryMode {
    return this.mode
  }

  /** 切换记忆运行档位（调用方应在空闲态切换以防单轮语义漂移）。 */
  setMode(nextMode: MemoryMode): void {
    this.mode = nextMode
  }

  /** 读取当前 MindMem 状态槽只读快照。 */
  getState(): MindMemoryState {
    return this.state
  }

  /** 返回当前激活的状态槽 Schema 定义。 */
  getSchema(): MindSlotSchema {
    return this.schema
  }

  /** 计算下一次写入原始情节应分配的全局递增轮次序号。 */
  getNextTurnIndex(): number {
    const all = this.store.list()
    const maxEpTurn = all.length > 0 ? all[all.length - 1]!.turnIndex : 0
    return Math.max(maxEpTurn, this.state.lastConsolidatedTurn) + 1
  }

  /** 返回尚未经过状态巩固的新增原始情节条数。 */
  getPendingConsolidationCount(): number {
    return this.store.list().filter((t) => t.turnIndex > this.state.lastConsolidatedTurn).length
  }

  /** 按 ID 列表反查脱敏后的原始对话片段（供 CLI / Web 溯源查看）。 */
  getEpisodesByIds(ids: readonly string[]): readonly EpisodicTurn[] {
    return this.store.getByIds(ids)
  }

  /** 从磁盘恢复已持久化的情节库与心智状态槽（损坏时安全隔离，绝不阻断启动）。 */
  async loadFromDisk(): Promise<MindMemDiskLoadResult> {
    const epStats = await this.store.loadFromDisk()
    let stateLoaded = false
    let stateCorrupted = false

    if (this.options.stateFilePath) {
      try {
        const raw = await readFile(this.options.stateFilePath, 'utf8')
        const parsed = parsePersistedMindState(JSON.parse(raw))
        if (parsed) {
          this.state = parsed
          stateLoaded = true
        } else {
          stateCorrupted = true
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          stateCorrupted = true
        }
      }
    }

    return {
      episodesLoaded: epStats.loaded,
      malformedEpisodeLines: epStats.malformedLines,
      stateLoaded,
      stateCorrupted,
    }
  }

  /** 手动删除指定 ID 的单条状态槽并立即原子落盘（遵循可纠错与隐私删除边界）。 */
  async deleteSlot(slotId: string): Promise<boolean> {
    const trimmed = slotId.trim()
    const nextEntries = this.state.entries.filter((e) => e.id !== trimmed)
    if (nextEntries.length === this.state.entries.length) {
      return false
    }
    this.state = {
      ...this.state,
      entries: nextEntries,
      updatedAt: new Date().toISOString(),
    }
    if (this.options.stateFilePath) {
      await this.persistState(this.options.stateFilePath)
    }
    return true
  }

  /** 导出人类可读的按语义家族分组 Markdown 记忆视图。 */
  formatMarkdown(): string {
    if (this.state.entries.length === 0) {
      return '（当前尚无已巩固的长期记忆状态槽）'
    }
    const dimMap = new Map(this.schema.dimensions.map((d) => [d.id, d]))
    const byFamily = new Map<string, MindSlotEntry[]>()
    for (const entry of this.state.entries) {
      const family = dimMap.get(entry.dimension)?.family ?? 'other'
      const list = byFamily.get(family) ?? []
      list.push(entry)
      byFamily.set(family, list)
    }
    const sections: string[] = []
    for (const [family, entries] of byFamily.entries()) {
      const lines = entries.map(
        (e) =>
          `- [${e.id}] \`${e.dimension}\` (${e.status}/${e.epistemic}${e.scope ? ` · 情境: ${e.scope}` : ''}, 溯源: ${e.sourceEpisodeIds.join(',')}): ${e.content}`,
      )
      sections.push(`### ${family}\n${lines.join('\n')}`)
    }
    return sections.join('\n\n')
  }

  /** 返回面向 CLI / Web 展示的脱敏结构化记忆运行快照。 */
  getRuntimeSnapshot(): MemoryRuntimeSnapshot {
    const activeSlotCount = this.state.entries.filter((e) => e.status === 'active').length
    return {
      mode: this.mode,
      schemaName: this.schema.name,
      episodeCount: this.store.size(),
      pendingEpisodeCount: this.getPendingConsolidationCount(),
      activeSlotCount,
      totalSlotCount: this.state.entries.length,
      lastConsolidatedTurn: this.state.lastConsolidatedTurn,
      updatedAt: this.state.updatedAt,
      entries: this.state.entries.map((e) => ({ ...e, sourceEpisodeIds: [...e.sourceEpisodeIds] })),
    }
  }

  async ingest(turns: readonly EpisodicTurn[]): Promise<void> {
    await this.store.append(turns)
  }

  async consolidate(signal: AbortSignal): Promise<MemoryConsolidationResult> {
    const allTurns = this.store.list()
    const pending = allTurns.filter((t) => t.turnIndex > this.state.lastConsolidatedTurn)
    if (pending.length === 0) {
      return { processedTurns: 0, updated: false, latencyMs: 0, summary: 'no_new_turns' }
    }

    const episodeById = new Map<string, EpisodicTurn>(allTurns.map((t) => [t.id, t]))
    let totalLatencyMs = 0
    let totalUsage = undefined
    let anyUpdated = false
    let processedTurns = 0

    for (let offset = 0; offset < pending.length; offset += this.consolidationBatchSize) {
      if (signal.aborted) {
        throw new Error('mindmem_consolidation_aborted')
      }
      const batch = pending.slice(offset, offset + this.consolidationBatchSize)
      const outcome = await consolidateMindState(
        this.options.model,
        this.schema,
        this.state,
        batch,
        episodeById,
        {
          maxTotalEntries: this.maxTotalEntries,
          redactText: this.redactText,
          signal,
        },
      )
      totalLatencyMs += outcome.latencyMs
      totalUsage = mergeOptionalUsage(totalUsage, outcome.usage)
      if (outcome.updated) {
        this.state = outcome.state
        anyUpdated = true
        processedTurns += batch.length
      }
    }

    if (anyUpdated && this.options.stateFilePath) {
      await this.persistState(this.options.stateFilePath)
    }

    const activeCount = this.state.entries.filter((e) => e.status === 'active').length
    return {
      processedTurns,
      updated: anyUpdated,
      latencyMs: totalLatencyMs,
      ...(totalUsage ? { usage: totalUsage } : {}),
      summary: `total_slots=${this.state.entries.length}, active=${activeCount}`,
    }
  }

  async recall(request: MemoryRecallRequest, signal: AbortSignal): Promise<MemoryRecallResult> {
    const startedAt = Date.now()
    if (this.mode === 'off') {
      return {
        strategy: 'none',
        contextBlock: '',
        recalledEpisodes: [],
        selectedSlotIds: [],
        fallbackUsed: false,
        latencyMs: 0,
        debugMetadata: { route: 'off', mode: this.mode },
      }
    }

    const evidenceCap = request.maxEvidenceRecords ?? this.defaultMaxEvidenceRecords
    const accessScope = {
      beforeTurn: request.beforeTurn,
      viewer: request.viewer,
    }

    // 1. 共享初筛：使用零依赖 BM25 + 时间衰减获取候选情节
    const accessibleEpisodes = this.store.list(accessScope)
    const initialHits = await this.retriever.search(accessibleEpisodes, {
      query: request.userInput,
      topK: Math.max(this.initialCandidateK, evidenceCap),
      beforeTurn: request.beforeTurn,
      viewer: request.viewer,
    })
    const initialCandidates = initialHits.map((h) => h.episode)

    // 2. 过滤当前因果与可见性边界下的持久化状态槽
    const accessibleSlots = this.state.entries.filter((slot) => isSlotAccessible(slot, accessScope))

    if (accessibleSlots.length === 0 && initialCandidates.length === 0) {
      return {
        strategy: this.strategy,
        contextBlock: '',
        recalledEpisodes: [],
        selectedSlotIds: [],
        fallbackUsed: false,
        latencyMs: Date.now() - startedAt,
        debugMetadata: { route: 'empty', mode: this.mode },
      }
    }

    // 3. 按当前模式决定走快路径还是 Mind 慢路径
    let effectiveRoute: 'fast' | 'mind' = this.mode === 'fast' ? 'fast' : 'mind'
    let routeReason = this.mode === 'fast' ? 'explicit_fast' : 'explicit_mind'

    if (this.mode === 'auto') {
      const decision = decideAutoRecallRoute({
        userInput: request.userInput,
        accessibleSlots,
        initialHits,
        autoMindSlotThreshold: this.autoMindSlotThreshold,
      })
      effectiveRoute = decision.route
      routeReason = decision.reason
    }

    if (effectiveRoute === 'fast') {
      return this.buildFastRecallResult(
        request.userInput,
        accessibleSlots,
        initialHits,
        evidenceCap,
        startedAt,
        routeReason,
      )
    }

    // 4. 慢路径：单步在线 Mind 推理
    const mindModel = this.options.mindModel ?? this.options.model
    let mindResult
    try {
      mindResult = await runMindReasoner(
        mindModel,
        {
          userInput: request.userInput,
          recentMessages: request.recentMessages,
          scene: request.scene,
          roleSummary: request.roleSummary,
          accessibleSlots,
          initialCandidates,
          maxSelectedEpisodes: evidenceCap,
        },
        signal,
      )
    } catch (error) {
      if (signal.aborted) throw error
      return this.buildFallbackResult(
        initialCandidates.slice(0, evidenceCap),
        startedAt,
        error instanceof Error ? error.message : 'mind_model_error',
      )
    }

    if (!mindResult.ok) {
      return this.buildFallbackResult(
        initialCandidates.slice(0, evidenceCap),
        startedAt,
        mindResult.errorReason ?? 'mind_invalid_output',
        mindResult.usage,
      )
    }

    // 5. 确定性溯源链路解析（E_t = Assemble(Resolve(S_t), V_t)）
    const resolved = resolveMindMemEvidence({
      requestedSlotIds: mindResult.selectedSlotIds,
      requestedEpisodeIds: mindResult.selectedEpisodeIds,
      accessibleSlots,
      initialCandidates,
      store: this.store,
      accessScope,
      maxEvidenceRecords: evidenceCap,
    })

    // 6. 空选集克制返回：无关话题零冗余注入
    if (resolved.selectedSlots.length === 0 && resolved.finalEpisodes.length === 0) {
      return {
        strategy: this.strategy,
        contextBlock: '',
        recalledEpisodes: [],
        selectedSlotIds: [],
        thinking: mindResult.thinking,
        fallbackUsed: false,
        latencyMs: Date.now() - startedAt,
        ...(mindResult.usage ? { usage: mindResult.usage } : {}),
        debugMetadata: {
          mode: this.mode,
          route: 'mind',
          routeReason,
          initialCandidateIds: resolved.initialCandidateIds,
          validCandidateEpisodeIds: resolved.validCandidateEpisodeIds,
          provenanceAddedIds: resolved.provenanceAddedIds,
          rejectedIdsCount: resolved.rejectedIdsCount,
          intentionallyEmpty: true,
        },
      }
    }

    // 7. 组装面向主生成器的上下文块：意图引导（需证据校准）+ 激活状态槽 + 溯源原始证据
    const sections: string[] = []
    if (mindResult.thinking) {
      sections.push(
        `[心智状态与回应建议（仅供参考：须结合下方原始证据与用户当前明确请求校准，若证据不足请如实说明，切勿脑补）]\n${this.redactText(mindResult.thinking)}`,
      )
    }
    if (resolved.selectedSlots.length > 0) {
      const slotLines = resolved.selectedSlots.map(
        (s) =>
          `- [${s.id}] ${s.dimension} (${s.status}, ${s.epistemic}${s.scope ? `, 情境=${s.scope}` : ''}, 溯源=${s.sourceEpisodeIds.join(',')}): ${s.content}`,
      )
      sections.push(`[激活的长期心智状态槽]\n${slotLines.join('\n')}`)
    }
    if (resolved.finalEpisodes.length > 0) {
      const epLines = resolved.finalEpisodes.map(
        (ep) => `- [${ep.id} | ${ep.timestamp}] (${ep.speaker}): ${ep.content}`,
      )
      sections.push(`[溯源与精选的原始对话证据（按时间排序）]\n${epLines.join('\n')}`)
    }

    return {
      strategy: this.strategy,
      contextBlock: sections.join('\n\n'),
      recalledEpisodes: resolved.finalEpisodes,
      selectedSlotIds: resolved.selectedSlots.map((s) => s.id),
      thinking: mindResult.thinking,
      fallbackUsed: false,
      latencyMs: Date.now() - startedAt,
      ...(mindResult.usage ? { usage: mindResult.usage } : {}),
      debugMetadata: {
        mode: this.mode,
        route: 'mind',
        routeReason,
        initialCandidateIds: resolved.initialCandidateIds,
        validCandidateEpisodeIds: resolved.validCandidateEpisodeIds,
        provenanceAddedIds: resolved.provenanceAddedIds,
        rejectedIdsCount: resolved.rejectedIdsCount,
        intentionallyEmpty: false,
      },
    }
  }

  snapshot(): Readonly<Record<string, unknown>> {
    return {
      strategy: this.strategy,
      mode: this.mode,
      schemaName: this.schema.name,
      episodeCount: this.store.size(),
      pendingEpisodeCount: this.getPendingConsolidationCount(),
      state: this.state,
    }
  }

  async reset(): Promise<void> {
    await this.store.clear()
    this.state = createEmptyMindState(this.schema)
    if (this.options.stateFilePath) {
      await this.persistState(this.options.stateFilePath)
    }
  }

  private buildFastRecallResult(
    userInput: string,
    accessibleSlots: readonly MindSlotEntry[],
    initialHits: readonly EpisodicSearchHit[],
    evidenceCap: number,
    startedAt: number,
    routeReason: string,
  ): MemoryRecallResult {
    const selectedSlots = selectFastSlots(accessibleSlots, userInput, this.maxFastSlots)
    const recalledEpisodes = initialHits
      .slice(0, evidenceCap)
      .map((h) => h.episode)
      .sort((a, b) => a.turnIndex - b.turnIndex)

    const sections: string[] = []
    if (selectedSlots.length > 0) {
      const slotLines = selectedSlots.map(
        (s) =>
          `- [${s.id}] ${s.dimension} (${s.epistemic}${s.scope ? `, 情境=${s.scope}` : ''}, 溯源=${s.sourceEpisodeIds.join(',')}): ${s.content}`,
      )
      sections.push(`[长期结构化记忆状态槽（快路径：若与当前问题无关请忽略，严禁生搬硬套）]\n${slotLines.join('\n')}`)
    }
    if (recalledEpisodes.length > 0) {
      const epLines = recalledEpisodes.map(
        (ep) => `- [${ep.id} | ${ep.timestamp}] (${ep.speaker}): ${ep.content}`,
      )
      sections.push(`[检索到的相关历史片段（按时间排序）]\n${epLines.join('\n')}`)
    }

    return {
      strategy: this.strategy,
      contextBlock: sections.join('\n\n'),
      recalledEpisodes,
      selectedSlotIds: selectedSlots.map((s) => s.id),
      fallbackUsed: false,
      latencyMs: Date.now() - startedAt,
      debugMetadata: {
        mode: this.mode,
        route: 'fast',
        routeReason,
        initialCandidateIds: recalledEpisodes.map((e) => e.id),
        provenanceAddedIds: [],
      },
    }
  }

  private buildFallbackResult(
    fallbackEpisodes: readonly EpisodicTurn[],
    startedAt: number,
    reason: string,
    usage?: MemoryRecallResult['usage'],
  ): MemoryRecallResult {
    const ordered = [...fallbackEpisodes].sort((a, b) => a.turnIndex - b.turnIndex)
    const contextBlock =
      ordered.length > 0
        ? `[降级检索到的相关历史片段（按时间排序）]\n${ordered
            .map((ep) => `- [${ep.id} | ${ep.timestamp}] (${ep.speaker}): ${ep.content}`)
            .join('\n')}`
        : ''
    return {
      strategy: this.strategy,
      contextBlock,
      recalledEpisodes: ordered,
      selectedSlotIds: [],
      fallbackUsed: true,
      fallbackReason: reason,
      latencyMs: Date.now() - startedAt,
      ...(usage ? { usage } : {}),
      debugMetadata: {
        mode: this.mode,
        route: 'fallback',
        fallbackReason: reason,
      },
    }
  }

  private async persistState(filePath: string): Promise<void> {
    await mkdir(dirname(filePath), { recursive: true })
    const tmpPath = `${filePath}.tmp`
    const payload = JSON.stringify(
      {
        formatVersion: MEMORY_FORMAT_VERSION,
        state: this.state,
      } satisfies PersistedMindStateFile,
      null,
      2,
    )
    await writeFile(tmpPath, payload, 'utf8')
    await rename(tmpPath, filePath)
  }
}
