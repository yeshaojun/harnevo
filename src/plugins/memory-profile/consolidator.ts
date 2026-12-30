/**
 * 传统分层画像周期巩固器（ProfileConsolidator）。
 *
 * 职责：将未处理的新对话批次喂给 LLM，按「背景 / 偏好 / 反馈 / 长期事实」四层提取并合并覆盖更新用户画像，
 * 复现主流工程中周期性维护用户画像 / MEMORY 文件的标准做法。
 * 边界与依赖方向：仅依赖 `kernel` 与 `memory-core` 公开出口。
 */

import type { ModelAdapter, ModelUsage } from '../../kernel/index.js'
import {
  extractJsonObject,
  invokeMemoryModel,
  type EpisodicTurn,
} from '../memory-core/index.js'
import type { LayeredUserProfile, ProfileLayerKey } from './types.js'

const PROFILE_CONSOLIDATION_SYSTEM_PROMPT = [
  '你是一个长期记忆画像维护器。请阅读已有用户画像与新增对话记录，更新四层用户画像。',
  '四个分层定义：',
  '- background：用户的背景、身份、角色、所处项目或环境信息。',
  '- preferences：用户的偏好、沟通风格、习惯或技术/生活倾向。',
  '- feedback：用户明确提出的反馈、纠偏、拒绝事项或行为边界。',
  '- facts：对话中确认的重要事实、承诺、事件或时间节点。',
  '更新规则：',
  '1. 保留仍然有效的旧条目，去除重复项，将明显已过时或被新陈述推翻的条目更新为最新状态。',
  '2. 每条尽量精炼为一句完整中文陈述（不超过 60 字），禁止编造对话中未出现的事实。',
  '3. 只输出严格合法的 JSON 对象，不要包含额外说明文字：',
  '{"background":["..."],"preferences":["..."],"feedback":["..."],"facts":["..."]}',
].join('\n')

function sanitizeStringArray(raw: unknown, maxItems: number, redactText: (t: string) => string): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const cleaned = redactText(item.trim())
    if (!cleaned || seen.has(cleaned)) continue
    seen.add(cleaned)
    result.push(cleaned)
    if (result.length >= maxItems) break
  }
  return result
}

export interface ProfileConsolidationOutput {
  readonly profile: LayeredUserProfile
  readonly updated: boolean
  readonly latencyMs: number
  readonly usage?: ModelUsage
}

/**
 * 执行一次分层画像增量巩固；若模型输出非合法 JSON，安全保留旧画像并推进已扫描游标避免死循环。
 */
export async function consolidateLayeredProfile(
  model: ModelAdapter,
  currentProfile: LayeredUserProfile,
  newTurns: readonly EpisodicTurn[],
  options: {
    readonly maxItemsPerLayer: number
    readonly redactText: (text: string) => string
    readonly signal: AbortSignal
  },
): Promise<ProfileConsolidationOutput> {
  if (newTurns.length === 0) {
    return { profile: currentProfile, updated: false, latencyMs: 0 }
  }

  const maxTurn = newTurns.reduce((max, t) => Math.max(max, t.turnIndex), currentProfile.lastConsolidatedTurn)
  const dialogueBlock = newTurns
    .map((t) => `[${t.timestamp}] (${t.speaker}${t.scene ? ` @ ${t.scene}` : ''}): ${t.content}`)
    .join('\n')

  const userPrompt = [
    '[当前已有用户画像]',
    JSON.stringify(
      {
        background: currentProfile.background,
        preferences: currentProfile.preferences,
        feedback: currentProfile.feedback,
        facts: currentProfile.facts,
      },
      null,
      2,
    ),
    '',
    '[新增对话记录]',
    dialogueBlock,
    '',
    `每个分层最多保留 ${options.maxItemsPerLayer} 条，请输出更新后的完整 JSON。`,
  ].join('\n')

  const callResult = await invokeMemoryModel(model, {
    systemPrompt: PROFILE_CONSOLIDATION_SYSTEM_PROMPT,
    userPrompt,
    maxOutputTokens: 1536,
    preferDisableThinking: true,
    signal: options.signal,
  })

  const parsed = extractJsonObject(callResult.text)
  if (!parsed) {
    // Fail-Safe：解析失败保留原画像，不丢已有记忆
    return {
      profile: currentProfile,
      updated: false,
      latencyMs: callResult.latencyMs,
      ...(callResult.usage ? { usage: callResult.usage } : {}),
    }
  }

  const layers: ProfileLayerKey[] = ['background', 'preferences', 'feedback', 'facts']
  const hasAnyValidArray = layers.some((key) => Array.isArray(parsed[key]))
  if (!hasAnyValidArray) {
    return {
      profile: currentProfile,
      updated: false,
      latencyMs: callResult.latencyMs,
      ...(callResult.usage ? { usage: callResult.usage } : {}),
    }
  }

  const nextProfile: LayeredUserProfile = {
    background: Array.isArray(parsed.background)
      ? sanitizeStringArray(parsed.background, options.maxItemsPerLayer, options.redactText)
      : currentProfile.background,
    preferences: Array.isArray(parsed.preferences)
      ? sanitizeStringArray(parsed.preferences, options.maxItemsPerLayer, options.redactText)
      : currentProfile.preferences,
    feedback: Array.isArray(parsed.feedback)
      ? sanitizeStringArray(parsed.feedback, options.maxItemsPerLayer, options.redactText)
      : currentProfile.feedback,
    facts: Array.isArray(parsed.facts)
      ? sanitizeStringArray(parsed.facts, options.maxItemsPerLayer, options.redactText)
      : currentProfile.facts,
    lastConsolidatedTurn: maxTurn,
    updatedAt: new Date().toISOString(),
  }

  return {
    profile: nextProfile,
    updated: true,
    latencyMs: callResult.latencyMs,
    ...(callResult.usage ? { usage: callResult.usage } : {}),
  }
}
