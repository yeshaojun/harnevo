/**
 * MindMem 在线单步心智推理器（Mind Reasoner）。
 *
 * 职责：复现论文 §3.2 与 Appendix E.1 的 Active Recall 机制——在单次轻量模型调用中读取当前语境、
 * 全部可见状态槽与初筛情节候选，推理当前隐含需求与回应意图（thinking），并输出精确选中的状态槽与候选情节 ID。
 * 边界与依赖方向：仅依赖 `kernel`、`memory-core` 与 `memory-mindmem/schema`。
 */

import type { Message, ModelAdapter, ModelUsage } from '../../kernel/index.js'
import {
  extractJsonObject,
  invokeMemoryModel,
  type EpisodicTurn,
} from '../memory-core/index.js'
import type { MindSlotEntry } from './schema.js'

const MIND_ACTIVE_RECALL_SYSTEM_PROMPT = [
  '你是 MindMem 的在线心智记忆推理器（Mind）。你的任务是结合当前对话、长期状态槽和初筛候选情节，推理本轮用户的真实隐含需求、关键约束与最合适的回应方向，并精选主模型真正需要的记忆。',
  '重要边界：你只负责推理判断和挑选记忆，绝不直接撰写最终给用户的回复，也不编造状态槽与候选中未出现的事实。',
  '',
  '[选择优先级]',
  '1. 硬约束优先：明确请求、历史拒绝/红线边界、承诺、项目/世界规则、时效已更新的最新事实。',
  '2. 隐含需求与情境演变（关键）：注意字面之外的潜台词！即使用户发言没有出现任何关键词（例如只说“今天心情不太好”或“老地方又卡住了”），也要检查状态槽里正在进行的 goal、open_loop、turning_point、support_pattern、gift、emotional_event，优先勾选真正解释当前处境的状态槽——系统会自动沿这些槽位的溯源指针捞出对应的原始对话。',
  '3. 区分情境作用域（scope）：如果某旧偏好与近期新情境冲突（例如平时偏好独处 vs 近期重要面试/高压上线期需要陪伴与复盘），在 thinking 中明确点出当前情境更适用哪一层，避免主模型机械照搬过时偏好。',
  '4. 严格克制与空选集校准：如果用户提出的是一个全新、与历史记忆毫无关联的独立技术/知识问题，请果断返回空数组 selected_slots: [] 和 selected_episodes: []，不要为了凑数强行塞入不相关画像！',
  '',
  '[输出格式（仅输出严格合法 JSON，不要附带任何 Markdown 说明）]',
  '{',
  '  "thinking": "一段简洁连贯的中文回应指导（不超过180字，指出应关注什么隐含需求、遵守什么边界、避免什么误区；若无需记忆则写明无需调用长期记忆）",',
  '  "selected_slots": ["s1", "s3"],',
  '  "selected_episodes": ["ep_id_1"]',
  '}',
].join('\n')

/** Mind 在线推理输入。 */
export interface MindReasonerInput {
  readonly userInput: string
  readonly recentMessages?: readonly Message[]
  readonly scene?: string
  readonly roleSummary?: string
  readonly accessibleSlots: readonly MindSlotEntry[]
  readonly initialCandidates: readonly EpisodicTurn[]
  readonly maxSelectedSlots?: number
  readonly maxSelectedEpisodes: number
}

/** Mind 在线推理输出。 */
export interface MindReasonerOutput {
  /** 是否成功解析出结构化决策三元组。 */
  readonly ok: boolean
  readonly thinking: string
  readonly selectedSlotIds: readonly string[]
  readonly selectedEpisodeIds: readonly string[]
  readonly latencyMs: number
  readonly usage?: ModelUsage
  readonly errorReason?: string
}

function formatRecentDialogue(messages: readonly Message[] | undefined): string {
  if (!messages || messages.length === 0) return '(无近期局部对话)'
  const lines: string[] = []
  for (const msg of messages.slice(-8)) {
    if (msg.role === 'user') {
      lines.push(`[USER] ${msg.content.slice(0, 300)}`)
    } else if (msg.role === 'assistant' && msg.content.trim()) {
      lines.push(`[ASSISTANT] ${msg.content.slice(0, 300)}`)
    }
  }
  return lines.length > 0 ? lines.join('\n') : '(无近期局部对话)'
}

function extractStringArray(raw: unknown, maxLen: number): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
    if (out.length >= maxLen) break
  }
  return out
}

/**
 * 执行单次 Mind 在线心智推理（复用主模型并默认关闭原生 thinking 以压低首字延迟）。
 */
export async function runMindReasoner(
  model: ModelAdapter,
  input: MindReasonerInput,
  signal: AbortSignal,
): Promise<MindReasonerOutput> {
  const maxSelectedSlots = input.maxSelectedSlots ?? 8

  const slotsText =
    input.accessibleSlots.length === 0
      ? '(无可用长期状态槽)'
      : input.accessibleSlots
          .map(
            (s) =>
              `- [${s.id}] ${s.dimension} (${s.status}, ${s.epistemic}${s.scope ? `, scope=${s.scope}` : ''}): ${s.content}`,
          )
          .join('\n')

  const candidatesText =
    input.initialCandidates.length === 0
      ? '(初筛未命中字面相关情节)'
      : input.initialCandidates
          .map((ep) => `- [${ep.id} | ${ep.timestamp}] (${ep.speaker}): ${ep.content}`)
          .join('\n')

  const userPrompt = [
    input.roleSummary ? `[当前助手/角色设定]\n${input.roleSummary}\n` : '',
    input.scene ? `[当前场景]\n${input.scene}\n` : '',
    '[近期局部对话]',
    formatRecentDialogue(input.recentMessages),
    '',
    '[当前用户发言]',
    input.userInput,
    '',
    `[选择配额] 最多选 ${maxSelectedSlots} 个状态槽、最多选 ${input.maxSelectedEpisodes} 条候选情节；不相关时允许返回空数组。`,
    '',
    '[可用长期状态槽（selected_slots 只能填下方方括号内的 ID）]',
    slotsText,
    '',
    '[初筛候选情节（selected_episodes 只能填下方方括号内的 ID）]',
    candidatesText,
    '',
    '请输出严格合法的 JSON 对象。',
  ]
    .filter((section) => section !== '')
    .join('\n')

  const callResult = await invokeMemoryModel(model, {
    systemPrompt: MIND_ACTIVE_RECALL_SYSTEM_PROMPT,
    userPrompt,
    maxOutputTokens: 1024,
    preferDisableThinking: true,
    signal,
  })

  const parsed = extractJsonObject(callResult.text)
  if (!parsed) {
    return {
      ok: false,
      thinking: '',
      selectedSlotIds: [],
      selectedEpisodeIds: [],
      latencyMs: callResult.latencyMs,
      ...(callResult.usage ? { usage: callResult.usage } : {}),
      errorReason: 'mind_invalid_json',
    }
  }

  const hasValidSlotField = parsed.selected_slots === undefined || Array.isArray(parsed.selected_slots)
  const hasValidEpField = parsed.selected_episodes === undefined || Array.isArray(parsed.selected_episodes)
  if (!hasValidSlotField || !hasValidEpField) {
    return {
      ok: false,
      thinking: '',
      selectedSlotIds: [],
      selectedEpisodeIds: [],
      latencyMs: callResult.latencyMs,
      ...(callResult.usage ? { usage: callResult.usage } : {}),
      errorReason: 'mind_malformed_selection_fields',
    }
  }

  const thinking = typeof parsed.thinking === 'string' ? parsed.thinking.trim() : ''
  const selectedSlotIds = extractStringArray(parsed.selected_slots, maxSelectedSlots)
  const selectedEpisodeIds = extractStringArray(parsed.selected_episodes, input.maxSelectedEpisodes)

  return {
    ok: true,
    thinking,
    selectedSlotIds,
    selectedEpisodeIds,
    latencyMs: callResult.latencyMs,
    ...(callResult.usage ? { usage: callResult.usage } : {}),
  }
}
