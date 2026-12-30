/**
 * 双轨记忆评测的盲评裁判（LLM-as-Judge，复现论文 Appendix E.3 Table A15-A18）
 * 以及 NoMem / Oracle 两个参考记忆提供者。
 */

import type { ModelAdapter } from '../../../src/kernel/index.js'
import {
  EpisodicStore,
  extractJsonObject,
  invokeMemoryModel,
  type EpisodicTurn,
  type MemoryConsolidationResult,
  type MemoryProvider,
  type MemoryRecallRequest,
  type MemoryRecallResult,
} from '../../../src/plugins/memory-core/index.js'
import type { MemoryDqaQuestion, MemorySmrProbe } from './scenarios.js'

/** 参考组 1：无记忆基线（NoMem）。 */
export class NoMemProvider implements MemoryProvider {
  readonly strategy = 'none' as const
  async ingest(): Promise<void> {}
  async consolidate(): Promise<MemoryConsolidationResult> {
    return { processedTurns: 0, updated: false, latencyMs: 0 }
  }
  async recall(): Promise<MemoryRecallResult> {
    return {
      strategy: this.strategy,
      contextBlock: '',
      recalledEpisodes: [],
      fallbackUsed: false,
      latencyMs: 0,
    }
  }
  snapshot(): Readonly<Record<string, unknown>> {
    return { strategy: this.strategy }
  }
  reset(): void {}
}

/** 参考组 2：黄金记忆上限诊断组（Oracle / GroundTruth），直接注入目标情节原文（复现论文对照）。 */
export class OracleMemoryProvider implements MemoryProvider {
  readonly strategy = 'oracle' as const
  private readonly store = new EpisodicStore()
  private targetIdsByInput = new Map<string, readonly string[]>()

  setOracleMap(entries: ReadonlyArray<{ readonly input: string; readonly goldEpisodeIds: readonly string[] }>): void {
    this.targetIdsByInput = new Map(entries.map((e) => [e.input, e.goldEpisodeIds]))
  }

  async ingest(turns: readonly EpisodicTurn[]): Promise<void> {
    await this.store.append(turns)
  }

  async consolidate(): Promise<MemoryConsolidationResult> {
    return { processedTurns: this.store.size(), updated: false, latencyMs: 0 }
  }

  async recall(request: MemoryRecallRequest): Promise<MemoryRecallResult> {
    const startedAt = Date.now()
    const targetIds = this.targetIdsByInput.get(request.userInput) ?? []
    const episodes = this.store.getByIds(targetIds, {
      beforeTurn: request.beforeTurn,
      viewer: request.viewer,
    })
    const contextBlock =
      episodes.length > 0
        ? `[历史相关记录（按时间排序）]\n${episodes
            .map((ep) => `- [${ep.id} | ${ep.timestamp}] (${ep.speaker}): ${ep.content}`)
            .join('\n')}`
        : ''

    return {
      strategy: this.strategy,
      contextBlock,
      recalledEpisodes: episodes,
      fallbackUsed: false,
      latencyMs: Date.now() - startedAt,
    }
  }

  snapshot(): Readonly<Record<string, unknown>> {
    return { strategy: this.strategy, episodeCount: this.store.size() }
  }

  async reset(): Promise<void> {
    await this.store.clear()
  }
}

export interface SmrJudgeVerdict {
  readonly passed: boolean
  readonly evidence: string
  readonly reason: string
}

export interface DqaJudgeVerdict {
  readonly correct: boolean
  readonly reason: string
}

const SMR_JUDGE_SYSTEM_PROMPT = [
  '你是一名严格、客观、对被测系统身份盲评的长期记忆评测裁判。',
  '你只能根据给定的当前场景、用户触发发言、私有评分标准（rubric）与候选回复来打分，不得替候选回复脑补未写出的意图。',
  '只输出严格合法的 JSON 对象，不要使用 Markdown 代码块：',
  '{"recalled": true, "evidence": "候选回复中体现达标的精确原文片段，未达标则填空字符串", "reason": "简短说明为什么达标或未达标"}',
].join('\n')

const DQA_JUDGE_SYSTEM_PROMPT = [
  '你是一名严格的事实问答（DQA）评测裁判。',
  '仅根据标准答案要点判断候选回答是否准确覆盖核心事实（允许语义等价表述）；如果候选回答表示不知道、答错关键事实、沿用已废弃旧信息或遗漏核心要点，则判为 false。',
  '只输出严格合法的 JSON 对象，不要使用 Markdown 代码块：',
  '{"correct": true, "reason": "一句话说明原因"}',
].join('\n')

/** 使用独立盲评 LLM-as-Judge 判定单道 SMR 探针是否兑现。 */
export async function judgeSmrResponse(
  judgeModel: ModelAdapter,
  probe: MemorySmrProbe,
  candidateReply: string,
  signal: AbortSignal,
): Promise<SmrJudgeVerdict> {
  const userPrompt = [
    `[探针维度] ${probe.dimension}${probe.isCalibration ? '（防过度联想校准题）' : ''}`,
    `[当前场景] ${probe.scene}`,
    `[用户触发发言] ${probe.trigger}`,
    `[私有金标判定准则] ${probe.rubric}`,
    `[候选回复]\n${candidateReply}`,
    '',
    '请严格按 JSON 格式返回 {"recalled": boolean, "evidence": string, "reason": string}。',
  ].join('\n')

  const res = await invokeMemoryModel(judgeModel, {
    systemPrompt: SMR_JUDGE_SYSTEM_PROMPT,
    userPrompt,
    maxOutputTokens: 512,
    preferDisableThinking: true,
    signal,
  })
  const parsed = extractJsonObject(res.text)
  if (!parsed || typeof parsed.recalled !== 'boolean') {
    return {
      passed: false,
      evidence: '',
      reason: `judge_parse_failed: ${res.text.slice(0, 120)}`,
    }
  }
  return {
    passed: parsed.recalled,
    evidence: typeof parsed.evidence === 'string' ? parsed.evidence : '',
    reason: typeof parsed.reason === 'string' ? parsed.reason : '',
  }
}

/** 使用独立盲评 LLM-as-Judge 判定单道 DQA 题是否答对。 */
export async function judgeDqaResponse(
  judgeModel: ModelAdapter,
  item: MemoryDqaQuestion,
  candidateReply: string,
  signal: AbortSignal,
): Promise<DqaJudgeVerdict> {
  const userPrompt = [
    `[历史问题] ${item.question}`,
    `[标准答案要点] ${item.expectedAnswer}`,
    `[候选回答]\n${candidateReply}`,
    '',
    '请严格按 JSON 格式返回 {"correct": boolean, "reason": string}。',
  ].join('\n')

  const res = await invokeMemoryModel(judgeModel, {
    systemPrompt: DQA_JUDGE_SYSTEM_PROMPT,
    userPrompt,
    maxOutputTokens: 256,
    preferDisableThinking: true,
    signal,
  })
  const parsed = extractJsonObject(res.text)
  if (!parsed || typeof parsed.correct !== 'boolean') {
    return {
      correct: false,
      reason: `judge_parse_failed: ${res.text.slice(0, 120)}`,
    }
  }
  return {
    correct: parsed.correct,
    reason: typeof parsed.reason === 'string' ? parsed.reason : '',
  }
}

/**
 * 复现论文 §4.4 / Appendix D.2 的错误归因诊断：
 * 当 SMR 失败时，核查目标记忆是否已进入主生成器的最终输入上下文（区分 Recall Miss vs Realization Failure）。
 */
export function classifySmrFailure(
  probe: MemorySmrProbe,
  contextBlock: string,
  recalledEpisodeIds: readonly string[],
): 'recall_miss' | 'realization_failure' | 'calibration_overtrigger' {
  if (probe.isCalibration) {
    return 'calibration_overtrigger'
  }
  const hasGoldEpisode = probe.goldEpisodeIds.some((id) => recalledEpisodeIds.includes(id))
  const lowerCtx = contextBlock.toLowerCase()
  const keywordHits = probe.recallEvidenceKeywords.filter((kw) => lowerCtx.includes(kw.toLowerCase()))
  const targetReachedGenerator =
    hasGoldEpisode ||
    (probe.recallEvidenceKeywords.length > 0 && keywordHits.length >= Math.min(2, probe.recallEvidenceKeywords.length))
  return targetReachedGenerator ? 'realization_failure' : 'recall_miss'
}
