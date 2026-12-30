/**
 * MindMem 异步状态巩固器（StateConsolidator）。
 *
 * 职责：将已完成的历史对话批次异步巩固为带溯源指针（sourceEpisodeIds）、情境作用域（scope）、
 * 生命周期状态（active/superseded/closed）与认知分层（observed/inferred）的多维状态槽。
 * 边界与依赖方向：仅依赖 `kernel`、`memory-core` 与 `memory-mindmem/schema`。
 */

import type { ModelAdapter, ModelUsage } from '../../kernel/index.js'
import {
  extractJsonObject,
  invokeMemoryModel,
  type EpisodicTurn,
} from '../memory-core/index.js'
import type {
  MindEpistemicKind,
  MindMemoryState,
  MindSlotDimensionDef,
  MindSlotEntry,
  MindSlotSchema,
  MindSlotStatus,
} from './schema.js'

interface RawConsolidationOp {
  readonly op?: unknown
  readonly id?: unknown
  readonly dimension?: unknown
  readonly content?: unknown
  readonly scope?: unknown
  readonly status?: unknown
  readonly epistemic?: unknown
  readonly source_episode_ids?: unknown
}

export interface MindConsolidationOutput {
  readonly state: MindMemoryState
  readonly updated: boolean
  readonly latencyMs: number
  readonly usage?: ModelUsage
}

function buildConsolidationSystemPrompt(schema: MindSlotSchema): string {
  const dimLines = schema.dimensions
    .map((d) => `- ${d.id} (${d.type}): ${d.description}`)
    .join('\n')

  return [
    '你是 MindMem 的异步心智状态巩固器。请根据新增对话，维护多维持久化状态槽。',
    '',
    '[可用状态槽维度]',
    dimLines,
    '',
    '[核心巩固原则]',
    '1. 保留情境作用域（scope），禁止粗暴覆盖：例如用户早期“平时情绪低落喜欢独处”与近期“重要面试/上线前愿意一起复盘求支持”属于不同情境，应分别保留各自 scope，而非直接删掉旧偏好。',
    '2. 明确处理时效变更：当某个事实被新决策推翻（如技术栈迁移、日期变更）时，将旧条目 revise 为 status="superseded" 并 add 新条目；当某个 open_loop 承诺已完成/取消时，revise 为 status="closed"。',
    '3. 强制绑定溯源指针（source_episode_ids）：每条 add 或 revise 必须列出直接支撑该结论的原始对话 ID（如 ["s02_t04"]），严禁编造未出现的 ID。',
    '4. 认知校准（epistemic）：用户明确陈述或客观事件标为 "observed"；基于多轮互动审慎归纳的心理/协作模式标为 "inferred"。',
    '5. 只提取长期有价值的状态与未闭环事项，不要把客套寒暄或临时猜测写成长期状态。',
    '',
    '[输出格式（仅输出严格 JSON，不要附加任何解释文字）]',
    '{',
    '  "operations": [',
    '    {',
    '      "op": "add",',
    '      "dimension": "user.goal",',
    '      "content": "精炼陈述（不超过80字）",',
    '      "scope": "适用情境（可选）",',
    '      "status": "active",',
    '      "epistemic": "observed",',
    '      "source_episode_ids": ["ep_id_1"]',
    '    },',
    '    {',
    '      "op": "revise",',
    '      "id": "s1",',
    '      "content": "更新后的陈述",',
    '      "scope": "适用情境",',
    '      "status": "superseded",',
    '      "epistemic": "observed",',
    '      "source_episode_ids": ["ep_id_2"]',
    '    }',
    '  ]',
    '}',
  ].join('\n')
}

function normalizeStatus(raw: unknown, fallback: MindSlotStatus): MindSlotStatus {
  if (raw === 'active' || raw === 'superseded' || raw === 'closed') return raw
  return fallback
}

function normalizeEpistemic(raw: unknown, fallback: MindEpistemicKind): MindEpistemicKind {
  if (raw === 'observed' || raw === 'inferred') return raw
  return fallback
}

/** 计算一组源情节的可见性交集，确保私密对话巩固出的状态槽不会越权泄露。 */
function deriveVisibility(
  sourceIds: readonly string[],
  episodeById: ReadonlyMap<string, EpisodicTurn>,
): readonly string[] | undefined {
  let intersection: Set<string> | undefined
  for (const id of sourceIds) {
    const ep = episodeById.get(id)
    if (!ep?.visibleTo || ep.visibleTo.length === 0) continue
    if (!intersection) {
      intersection = new Set(ep.visibleTo)
    } else {
      intersection = new Set([...intersection].filter((v) => ep.visibleTo!.includes(v)))
    }
  }
  return intersection ? [...intersection] : undefined
}

/**
 * 执行一次异步状态槽增量巩固。
 */
export async function consolidateMindState(
  model: ModelAdapter,
  schema: MindSlotSchema,
  currentState: MindMemoryState,
  newTurns: readonly EpisodicTurn[],
  allKnownEpisodes: ReadonlyMap<string, EpisodicTurn>,
  options: {
    readonly maxTotalEntries: number
    readonly redactText: (text: string) => string
    readonly signal: AbortSignal
  },
): Promise<MindConsolidationOutput> {
  if (newTurns.length === 0) {
    return { state: currentState, updated: false, latencyMs: 0 }
  }

  const maxTurn = newTurns.reduce((max, t) => Math.max(max, t.turnIndex), currentState.lastConsolidatedTurn)
  const dimMap = new Map<string, MindSlotDimensionDef>(schema.dimensions.map((d) => [d.id, d]))
  const batchIds = new Set(newTurns.map((t) => t.id))

  const existingSummary =
    currentState.entries.length === 0
      ? '(尚无已记录状态槽)'
      : currentState.entries
          .map(
            (e) =>
              `- [${e.id}] ${e.dimension} (${e.status}, ${e.epistemic}${e.scope ? `, scope=${e.scope}` : ''}, sources=${e.sourceEpisodeIds.join(',')}): ${e.content}`,
          )
          .join('\n')

  const dialogueBlock = newTurns
    .map((t) => `[${t.id} | ${t.timestamp}] (${t.speaker}${t.scene ? ` @ ${t.scene}` : ''}): ${t.content}`)
    .join('\n')

  const userPrompt = [
    '[当前已有状态槽]',
    existingSummary,
    '',
    '[新增对话记录（括号内为可引用的 episode ID）]',
    dialogueBlock,
    '',
    '请仅输出包含 operations 数组的合法 JSON 对象。若本批对话无须新增或修改任何状态，返回 {"operations":[]}。',
  ].join('\n')

  const callResult = await invokeMemoryModel(model, {
    systemPrompt: buildConsolidationSystemPrompt(schema),
    userPrompt,
    maxOutputTokens: 2048,
    preferDisableThinking: true,
    signal: options.signal,
  })

  const parsed = extractJsonObject(callResult.text)
  if (!parsed || !Array.isArray(parsed.operations)) {
    return {
      state: currentState,
      updated: false,
      latencyMs: callResult.latencyMs,
      ...(callResult.usage ? { usage: callResult.usage } : {}),
    }
  }

  const entries = currentState.entries.map((e) => ({ ...e }))
  const entryIndexById = new Map<string, number>(entries.map((e, i) => [e.id, i]))
  let nextSlotSeq = currentState.nextSlotSeq
  let mutated = false

  const filterValidSourceIds = (rawIds: unknown, fallbackIds: readonly string[]): string[] => {
    const valid: string[] = []
    const seen = new Set<string>()
    if (Array.isArray(rawIds)) {
      for (const item of rawIds) {
        if (typeof item !== 'string') continue
        const trimmed = item.trim()
        if (!trimmed || seen.has(trimmed)) continue
        if (!allKnownEpisodes.has(trimmed)) continue
        seen.add(trimmed)
        valid.push(trimmed)
      }
    }
    if (valid.length === 0 && fallbackIds.length > 0) {
      return [...fallbackIds]
    }
    return valid
  }

  for (const rawOp of parsed.operations as RawConsolidationOp[]) {
    if (!rawOp || typeof rawOp !== 'object') continue
    const op = rawOp.op

    if (op === 'revise' && typeof rawOp.id === 'string') {
      const idx = entryIndexById.get(rawOp.id.trim())
      if (idx === undefined) continue
      const existing = entries[idx]!
      const content =
        typeof rawOp.content === 'string' && rawOp.content.trim()
          ? options.redactText(rawOp.content.trim())
          : existing.content
      const scope =
        typeof rawOp.scope === 'string' && rawOp.scope.trim()
          ? options.redactText(rawOp.scope.trim())
          : existing.scope
      const status = normalizeStatus(rawOp.status, existing.status)
      const epistemic = normalizeEpistemic(rawOp.epistemic, existing.epistemic)
      const addedSources = filterValidSourceIds(rawOp.source_episode_ids, [])
      const mergedSources = [...new Set([...existing.sourceEpisodeIds, ...addedSources])]
      const updatedTurn = Math.max(
        existing.updatedAtTurn,
        ...mergedSources.map((id) => allKnownEpisodes.get(id)?.turnIndex ?? 0),
        addedSources.some((id) => batchIds.has(id)) ? maxTurn : existing.updatedAtTurn,
      )
      const visibleTo = deriveVisibility(mergedSources, allKnownEpisodes) ?? existing.visibleTo
      entries[idx] = {
        ...existing,
        content,
        ...(scope !== undefined ? { scope } : {}),
        status,
        epistemic,
        sourceEpisodeIds: mergedSources,
        updatedAtTurn: updatedTurn,
        ...(visibleTo !== undefined ? { visibleTo } : {}),
      }
      mutated = true
      continue
    }

    if (op === 'add' && typeof rawOp.dimension === 'string' && typeof rawOp.content === 'string') {
      const dim = dimMap.get(rawOp.dimension.trim())
      const content = options.redactText(rawOp.content.trim())
      if (!dim || !content) continue

      const sourceIds = filterValidSourceIds(rawOp.source_episode_ids, [])
      // 严守溯源底线：没有任何真实证据支撑的槽位拒绝写入
      if (sourceIds.length === 0) continue

      const scope =
        typeof rawOp.scope === 'string' && rawOp.scope.trim()
          ? options.redactText(rawOp.scope.trim())
          : undefined
      const status = normalizeStatus(rawOp.status, 'active')
      const epistemic = normalizeEpistemic(rawOp.epistemic, 'observed')
      const sourceMaxTurn = Math.max(...sourceIds.map((id) => allKnownEpisodes.get(id)?.turnIndex ?? maxTurn))
      const visibleTo = deriveVisibility(sourceIds, allKnownEpisodes)

      // Why: text 槽位按论文定义代表连贯叙事综合；同维度已有 active text 槽时合并修订，保持结构紧凑
      if (dim.type === 'text') {
        const existingTextIdx = entries.findIndex((e) => e.dimension === dim.id && e.status === 'active')
        if (existingTextIdx !== -1) {
          const prev = entries[existingTextIdx]!
          const mergedSources = [...new Set([...prev.sourceEpisodeIds, ...sourceIds])]
          entries[existingTextIdx] = {
            ...prev,
            content,
            ...(scope !== undefined ? { scope } : prev.scope !== undefined ? { scope: prev.scope } : {}),
            status,
            epistemic,
            sourceEpisodeIds: mergedSources,
            updatedAtTurn: Math.max(prev.updatedAtTurn, sourceMaxTurn),
            ...(visibleTo !== undefined ? { visibleTo } : {}),
          }
          mutated = true
          continue
        }
      }

      const id = `s${nextSlotSeq}`
      nextSlotSeq += 1
      const entry: MindSlotEntry = {
        id,
        dimension: dim.id,
        type: dim.type,
        content,
        ...(scope !== undefined ? { scope } : {}),
        status,
        epistemic,
        sourceEpisodeIds: sourceIds,
        updatedAtTurn: sourceMaxTurn,
        ...(visibleTo !== undefined ? { visibleTo } : {}),
      }
      entryIndexById.set(id, entries.length)
      entries.push(entry)
      mutated = true
    }
  }

  // 有界控制：超出上限时优先淘汰最早的 superseded/closed 条目，再淘汰最早的 active 条目
  let boundedEntries = entries
  if (boundedEntries.length > options.maxTotalEntries) {
    const sortedForKeep = [...boundedEntries].sort((a, b) => {
      const aActive = a.status === 'active' ? 1 : 0
      const bActive = b.status === 'active' ? 1 : 0
      if (aActive !== bActive) return bActive - aActive
      return b.updatedAtTurn - a.updatedAtTurn
    })
    const keepIds = new Set(sortedForKeep.slice(0, options.maxTotalEntries).map((e) => e.id))
    boundedEntries = boundedEntries.filter((e) => keepIds.has(e.id))
  }

  const nextState: MindMemoryState = {
    schemaName: schema.name,
    nextSlotSeq,
    entries: boundedEntries,
    lastConsolidatedTurn: maxTurn,
    updatedAt: new Date().toISOString(),
  }

  return {
    state: nextState,
    updated: mutated || maxTurn > currentState.lastConsolidatedTurn,
    latencyMs: callResult.latencyMs,
    ...(callResult.usage ? { usage: callResult.usage } : {}),
  }
}
