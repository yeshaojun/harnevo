/**
 * 传统分层画像记忆提供者（LayeredProfileMemoryProvider）。
 *
 * 职责：实现 `MemoryProvider` 契约，采用经典的「定期提取更新四层用户画像 + 被动 Top-K 相似度检索」架构，
 * 在线召回零额外 LLM 调用（低延迟），直接将分层画像与 Top-K 原始片段注入主模型上下文。
 * 边界与依赖方向：仅依赖 `kernel`、`memory-core` 与 Node 文件系统。
 */

import { mkdir, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import {
  EpisodicStore,
  HybridBm25Retriever,
  MEMORY_FORMAT_VERSION,
  mergeOptionalUsage,
  type EpisodicRetriever,
  type EpisodicTurn,
  type MemoryConsolidationResult,
  type MemoryProvider,
  type MemoryRecallRequest,
  type MemoryRecallResult,
} from '../memory-core/index.js'
import { consolidateLayeredProfile } from './consolidator.js'
import {
  createEmptyLayeredProfile,
  formatLayeredProfileMarkdown,
  type LayeredProfileMemoryOptions,
  type LayeredUserProfile,
} from './types.js'

/**
 * 方案 A：传统分层画像 + 被动检索记忆实现。
 */
export class LayeredProfileMemoryProvider implements MemoryProvider {
  readonly strategy = 'profile' as const
  private readonly store: EpisodicStore
  private readonly retriever: EpisodicRetriever
  private readonly maxItemsPerLayer: number
  private readonly consolidationBatchSize: number
  private readonly defaultMaxEvidenceRecords: number
  private readonly redactText: (text: string) => string
  private profile: LayeredUserProfile = createEmptyLayeredProfile()

  constructor(private readonly options: LayeredProfileMemoryOptions) {
    this.redactText = options.redactText ?? ((text: string) => text)
    this.store = new EpisodicStore({ redactText: this.redactText })
    this.retriever = options.retriever ?? new HybridBm25Retriever()
    this.maxItemsPerLayer = options.maxItemsPerLayer ?? 12
    this.consolidationBatchSize = options.consolidationBatchSize ?? 20
    this.defaultMaxEvidenceRecords = options.defaultMaxEvidenceRecords ?? 8
  }

  /** 读取当前分层用户画像快照。 */
  getProfile(): LayeredUserProfile {
    return this.profile
  }

  async ingest(turns: readonly EpisodicTurn[]): Promise<void> {
    await this.store.append(turns)
  }

  async consolidate(signal: AbortSignal): Promise<MemoryConsolidationResult> {
    const allTurns = this.store.list()
    const pending = allTurns.filter((t) => t.turnIndex > this.profile.lastConsolidatedTurn)
    if (pending.length === 0) {
      return { processedTurns: 0, updated: false, latencyMs: 0, summary: 'no_new_turns' }
    }

    let totalLatencyMs = 0
    let totalUsage = undefined
    let anyUpdated = false
    let processedTurns = 0

    for (let offset = 0; offset < pending.length; offset += this.consolidationBatchSize) {
      if (signal.aborted) {
        throw new Error('profile_consolidation_aborted')
      }
      const batch = pending.slice(offset, offset + this.consolidationBatchSize)
      const outcome = await consolidateLayeredProfile(this.options.model, this.profile, batch, {
        maxItemsPerLayer: this.maxItemsPerLayer,
        redactText: this.redactText,
        signal,
      })
      totalLatencyMs += outcome.latencyMs
      totalUsage = mergeOptionalUsage(totalUsage, outcome.usage)
      if (outcome.updated) {
        this.profile = outcome.profile
        anyUpdated = true
        processedTurns += batch.length
      }
    }

    if (anyUpdated && this.options.profileFilePath) {
      await this.persistProfile(this.options.profileFilePath)
    }

    const totalItems =
      this.profile.background.length +
      this.profile.preferences.length +
      this.profile.feedback.length +
      this.profile.facts.length

    return {
      processedTurns,
      updated: anyUpdated,
      latencyMs: totalLatencyMs,
      ...(totalUsage ? { usage: totalUsage } : {}),
      summary: `layers_total_items=${totalItems}`,
    }
  }

  async recall(request: MemoryRecallRequest, _signal: AbortSignal): Promise<MemoryRecallResult> {
    const startedAt = Date.now()
    const cap = request.maxEvidenceRecords ?? this.defaultMaxEvidenceRecords

    // 传统方案：直接使用当前输入做被动 Top-K 相似度检索（不经过心智推理与溯源反查）
    const allEpisodes = this.store.list({
      beforeTurn: request.beforeTurn,
      viewer: request.viewer,
    })
    const hits = await this.retriever.search(allEpisodes, {
      query: request.userInput,
      topK: cap,
      beforeTurn: request.beforeTurn,
      viewer: request.viewer,
    })

    // 按时间顺序排列召回的原始片段，便于主模型阅读
    const recalledEpisodes = hits
      .map((h) => h.episode)
      .sort((a, b) => a.turnIndex - b.turnIndex)

    const profileMarkdown = formatLayeredProfileMarkdown(this.profile)
    const parts: string[] = []
    if (profileMarkdown) {
      parts.push(`[长期用户画像（定期提取维护）]\n${profileMarkdown}`)
    }
    if (recalledEpisodes.length > 0) {
      const epLines = recalledEpisodes.map(
        (ep) => `- [${ep.id} | ${ep.timestamp}] (${ep.speaker}): ${ep.content}`,
      )
      parts.push(`[检索到的相关历史片段（按时间排序）]\n${epLines.join('\n')}`)
    }

    return {
      strategy: this.strategy,
      contextBlock: parts.join('\n\n'),
      recalledEpisodes,
      fallbackUsed: false,
      latencyMs: Date.now() - startedAt,
      debugMetadata: {
        profileItemCount:
          this.profile.background.length +
          this.profile.preferences.length +
          this.profile.feedback.length +
          this.profile.facts.length,
        retrievedIds: recalledEpisodes.map((e) => e.id),
      },
    }
  }

  snapshot(): Readonly<Record<string, unknown>> {
    return {
      strategy: this.strategy,
      episodeCount: this.store.size(),
      profile: this.profile,
    }
  }

  async reset(): Promise<void> {
    await this.store.clear()
    this.profile = createEmptyLayeredProfile()
  }

  private async persistProfile(filePath: string): Promise<void> {
    await mkdir(dirname(filePath), { recursive: true })
    const tmpPath = `${filePath}.tmp`
    const payload = JSON.stringify(
      {
        formatVersion: MEMORY_FORMAT_VERSION,
        profile: this.profile,
        markdown: formatLayeredProfileMarkdown(this.profile),
      },
      null,
      2,
    )
    await writeFile(tmpPath, payload, 'utf8')
    await rename(tmpPath, filePath)
  }
}
