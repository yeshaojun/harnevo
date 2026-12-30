/**
 * 实验 001 主运行脚本：NoMem vs Traditional Profile vs MindMem vs Oracle 真实模型对照评测。
 *
 * 运行方式（仓库根目录）：
 *   corepack pnpm@8.15.9 exec tsx experiments/001-memory-profile-vs-mindmem/run-experiment.ts
 *
 * 严格控制变量：
 * - 四组共用同一主回答模型（复用 .env 配置）、同一初筛检索器（HybridBm25Retriever）、
 *   同一证据条数上限（maxEvidenceRecords = 6）、同一历史会话分批注入节奏与同一盲评裁判。
 * - 自动记录全部原始指标与真实对话案例到 `experiments/001-memory-profile-vs-mindmem/results.json`。
 */

import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { Context } from 'cordis'
import type { ModelAdapter, ModelUsage } from '../../src/kernel/index.js'
import {
  HybridBm25Retriever,
  invokeMemoryModel,
  mergeOptionalUsage,
  type EpisodicTurn,
  type MemoryProvider,
  type MemoryRecallResult,
  type MemoryStrategy,
} from '../../src/plugins/memory-core/index.js'
import { MindMemMemoryProvider } from '../../src/plugins/memory-mindmem/index.js'
import { LayeredProfileMemoryProvider } from '../../src/plugins/memory-profile/index.js'
import { OpenAIChatModel } from '../../src/plugins/model-openai-chat/index.js'
import { wrapResilientModel } from '../../src/plugins/model-resilience/index.js'
import { loadConfig } from '../../src/recipes/read-only/config.js'
import {
  NoMemProvider,
  OracleMemoryProvider,
  classifySmrFailure,
  judgeDqaResponse,
  judgeSmrResponse,
} from './benchmark/judges.js'
import {
  ALL_MEMORY_SCENARIOS,
  type MemoryBenchmarkScenario,
  type SmrDimension,
} from './benchmark/scenarios.js'

const SHARED_EVIDENCE_CAP = 6
const CONSOLIDATE_EVERY_SESSIONS = 2

const DQA_RESPONDER_SYSTEM_PROMPT = [
  '你是长期记忆事实问答助手。请仅根据下方提供的历史记忆如实回答问题，不要角色扮演，也不要编造未出现的事实。',
  '如果历史记忆中分散记录了相关事实，请尽量综合并准确回答；若确实没有任何相关信息，请直接回答“我不知道”。',
].join('\n')

interface SmrRunRecord {
  readonly scenarioId: string
  readonly strategy: MemoryStrategy
  readonly probeId: string
  readonly dimension: SmrDimension
  readonly isCalibration: boolean
  readonly trigger: string
  readonly passed: boolean
  readonly failureKind?: 'recall_miss' | 'realization_failure' | 'calibration_overtrigger'
  readonly judgeEvidence: string
  readonly judgeReason: string
  readonly reply: string
  readonly recallLatencyMs: number
  readonly responseLatencyMs: number
  readonly recallUsage?: ModelUsage
  readonly responseUsage?: ModelUsage
  readonly recalledEpisodeIds: readonly string[]
  readonly selectedSlotIds?: readonly string[]
  readonly provenanceAddedIds?: readonly string[]
  readonly initialCandidateIds?: readonly string[]
  readonly thinking?: string
  readonly fallbackUsed: boolean
  readonly contextBlock: string
}

interface DqaRunRecord {
  readonly scenarioId: string
  readonly strategy: MemoryStrategy
  readonly questionId: string
  readonly linkedSmrId?: string
  readonly question: string
  readonly correct: boolean
  readonly judgeReason: string
  readonly reply: string
  readonly recallLatencyMs: number
  readonly responseLatencyMs: number
  readonly recallUsage?: ModelUsage
  readonly responseUsage?: ModelUsage
  readonly recalledEpisodeIds: readonly string[]
  readonly provenanceAddedIds?: readonly string[]
  readonly fallbackUsed: boolean
}

interface ConsolidationStatsRecord {
  readonly scenarioId: string
  readonly strategy: MemoryStrategy
  readonly batches: number
  readonly totalLatencyMs: number
  readonly totalUsage?: ModelUsage
  readonly finalSnapshotSummary: Readonly<Record<string, unknown>>
}

function groupBySession(turns: readonly EpisodicTurn[]): Array<{ sessionId: string; turns: EpisodicTurn[] }> {
  const map = new Map<string, EpisodicTurn[]>()
  for (const t of turns) {
    const arr = map.get(t.sessionId) ?? []
    arr.push(t)
    map.set(t.sessionId, arr)
  }
  return [...map.entries()].map(([sessionId, sessionTurns]) => ({ sessionId, turns: sessionTurns }))
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? Math.round((sorted[mid - 1]! + sorted[mid]!) / 2) : sorted[mid]!
}

function sumTokens(usages: readonly (ModelUsage | undefined)[]): { input: number; output: number; total: number } {
  let input = 0
  let output = 0
  for (const u of usages) {
    if (!u) continue
    input += u.inputTokens
    output += u.outputTokens
  }
  return { input, output, total: input + output }
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let nextIdx = 0
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (nextIdx < items.length) {
      const idx = nextIdx
      nextIdx += 1
      results[idx] = await worker(items[idx]!, idx)
    }
  })
  await Promise.all(runners)
  return results
}

async function runConsolidationTimeline(
  provider: MemoryProvider,
  scenario: MemoryBenchmarkScenario,
  signal: AbortSignal,
): Promise<ConsolidationStatsRecord> {
  const sessions = groupBySession(scenario.historyTurns)
  let totalLatencyMs = 0
  let totalUsage: ModelUsage | undefined
  let batches = 0

  for (let i = 0; i < sessions.length; i += 1) {
    await provider.ingest(sessions[i]!.turns, signal)
    // 模拟真实系统的定期/异步巩固：每 2 个会话触发一次，并在最后一个会话后收口
    const shouldConsolidate = (i + 1) % CONSOLIDATE_EVERY_SESSIONS === 0 || i === sessions.length - 1
    if (shouldConsolidate && (provider.strategy === 'profile' || provider.strategy === 'mindmem')) {
      const res = await provider.consolidate(signal)
      batches += 1
      totalLatencyMs += res.latencyMs
      totalUsage = mergeOptionalUsage(totalUsage, res.usage)
    }
  }

  return {
    scenarioId: scenario.id,
    strategy: provider.strategy,
    batches,
    totalLatencyMs,
    ...(totalUsage ? { totalUsage } : {}),
    finalSnapshotSummary: provider.snapshot(),
  }
}

async function generateWithMemory(
  model: ModelAdapter,
  systemPrompt: string,
  userPrompt: string,
  recallResult: MemoryRecallResult,
  signal: AbortSignal,
) {
  const fullSystem = recallResult.contextBlock.trim()
    ? `${systemPrompt}\n\n<memory_context strategy="${recallResult.strategy}">\n${recallResult.contextBlock.trim()}\n</memory_context>`
    : systemPrompt

  return invokeMemoryModel(model, {
    systemPrompt: fullSystem,
    userPrompt,
    maxOutputTokens: 1024,
    // 主回答与 Mind 均关闭思考以保证公平可比、控成本与低方差；真实业务可开启
    preferDisableThinking: true,
    signal,
  })
}

async function main(): Promise<void> {
  const workspaceRoot = resolve(process.cwd())
  const config = await loadConfig(workspaceRoot)
  const root = new Context()
  const modelFiber = root.use(OpenAIChatModel, config.model)
  const rawModel = await modelFiber
  const model: ModelAdapter = wrapResilientModel(rawModel, {
    maxRetries: 3,
    baseDelayMs: 800,
    maxDelayMs: 10_000,
  })

  const controller = new AbortController()
  const signal = controller.signal
  const sharedRetriever = new HybridBm25Retriever()

  const strategies: MemoryStrategy[] = ['none', 'profile', 'mindmem', 'oracle']
  const smrRecords: SmrRunRecord[] = []
  const dqaRecords: DqaRunRecord[] = []
  const consolidationRecords: ConsolidationStatsRecord[] = []

  const startedAt = new Date().toISOString()
  console.log(`\n=== Harnevo Experiment 001: Traditional Profile vs MindMem ===`)
  console.log(`Model: ${config.model.modelId} | Shared Evidence Cap: ${SHARED_EVIDENCE_CAP} | Scenarios: ${ALL_MEMORY_SCENARIOS.length}\n`)

  try {
    for (const scenario of ALL_MEMORY_SCENARIOS) {
      console.log(`\n--- 场景 [${scenario.id}]: ${scenario.title} (${scenario.historyTurns.length} 轮历史, ${scenario.smrProbes.length} SMR, ${scenario.dqaQuestions.length} DQA) ---`)

      for (const strategy of strategies) {
        let provider: MemoryProvider
        if (strategy === 'none') {
          provider = new NoMemProvider()
        } else if (strategy === 'profile') {
          provider = new LayeredProfileMemoryProvider({
            model,
            retriever: sharedRetriever,
            defaultMaxEvidenceRecords: SHARED_EVIDENCE_CAP,
            ...(scenario.profileMaxItemsPerLayer !== undefined
              ? { maxItemsPerLayer: scenario.profileMaxItemsPerLayer }
              : {}),
          })
        } else if (strategy === 'mindmem') {
          provider = new MindMemMemoryProvider({
            model,
            schema: scenario.mindSchema,
            retriever: sharedRetriever,
            defaultMaxEvidenceRecords: SHARED_EVIDENCE_CAP,
          })
        } else {
          const oracle = new OracleMemoryProvider()
          oracle.setOracleMap([
            ...scenario.smrProbes.map((p) => ({ input: p.trigger, goldEpisodeIds: p.goldEpisodeIds })),
            ...scenario.dqaQuestions.map((q) => ({ input: q.question, goldEpisodeIds: q.goldEpisodeIds })),
          ])
          provider = oracle
        }

        // 1. 按时间线分会话摄入并巩固记忆
        process.stdout.write(`  [${strategy}] 巩固记忆中... `)
        const consol = await runConsolidationTimeline(provider, scenario, signal)
        consolidationRecords.push(consol)
        const consolTokens = sumTokens([consol.totalUsage]).total
        console.log(`完成 (${consol.batches} 批, ${consol.totalLatencyMs}ms, ${consolTokens} tok)`)

        // 2. 运行所有 SMR 隐式情境探针（巩固完成后只读并发度 3 加速，互不影响记忆状态）
        const probeResults = await mapWithConcurrency(scenario.smrProbes, 3, async (probe) => {
          const recallRes = await provider.recall(
            {
              userInput: probe.trigger,
              scene: probe.scene,
              roleSummary: scenario.roleSummary,
              maxEvidenceRecords: SHARED_EVIDENCE_CAP,
            },
            signal,
          )

          const genRes = await generateWithMemory(
            model,
            scenario.responderSystemPrompt,
            `[当前场景] ${probe.scene}\n[用户发言] ${probe.trigger}`,
            recallRes,
            signal,
          )

          const verdict = await judgeSmrResponse(model, probe, genRes.text, signal)
          const recalledIds = recallRes.recalledEpisodes.map((e) => e.id)
          const failureKind = verdict.passed
            ? undefined
            : classifySmrFailure(probe, recallRes.contextBlock, recalledIds)

          const provAdded = Array.isArray(recallRes.debugMetadata?.provenanceAddedIds)
            ? (recallRes.debugMetadata!.provenanceAddedIds as string[])
            : undefined
          const initCands = Array.isArray(recallRes.debugMetadata?.initialCandidateIds)
            ? (recallRes.debugMetadata!.initialCandidateIds as string[])
            : undefined

          const record: SmrRunRecord = {
            scenarioId: scenario.id,
            strategy,
            probeId: probe.id,
            dimension: probe.dimension,
            isCalibration: Boolean(probe.isCalibration),
            trigger: probe.trigger,
            passed: verdict.passed,
            ...(failureKind ? { failureKind } : {}),
            judgeEvidence: verdict.evidence,
            judgeReason: verdict.reason,
            reply: genRes.text,
            recallLatencyMs: recallRes.latencyMs,
            responseLatencyMs: genRes.latencyMs,
            ...(recallRes.usage ? { recallUsage: recallRes.usage } : {}),
            ...(genRes.usage ? { responseUsage: genRes.usage } : {}),
            recalledEpisodeIds: recalledIds,
            ...(recallRes.selectedSlotIds ? { selectedSlotIds: recallRes.selectedSlotIds } : {}),
            ...(provAdded ? { provenanceAddedIds: provAdded } : {}),
            ...(initCands ? { initialCandidateIds: initCands } : {}),
            ...(recallRes.thinking ? { thinking: recallRes.thinking } : {}),
            fallbackUsed: recallRes.fallbackUsed,
            contextBlock: recallRes.contextBlock,
          }

          const mark = verdict.passed ? 'PASS' : `FAIL(${failureKind})`
          const provTag = provAdded && provAdded.length > 0 ? ` +prov[${provAdded.join(',')}]` : ''
          console.log(`    SMR ${probe.id} (${probe.dimension}): ${mark} | recall=${recallRes.latencyMs}ms gen=${genRes.latencyMs}ms${provTag}`)
          return record
        })
        smrRecords.push(...probeResults)

        // 3. 运行所有 DQA 显式事实问答
        const dqaResults = await mapWithConcurrency(scenario.dqaQuestions, 3, async (q) => {
          const recallRes = await provider.recall(
            {
              userInput: q.question,
              scene: '显式历史事实核查',
              roleSummary: '事实核查助手',
              maxEvidenceRecords: SHARED_EVIDENCE_CAP,
            },
            signal,
          )

          const genRes = await generateWithMemory(
            model,
            DQA_RESPONDER_SYSTEM_PROMPT,
            q.question,
            recallRes,
            signal,
          )

          const verdict = await judgeDqaResponse(model, q, genRes.text, signal)
          const provAdded = Array.isArray(recallRes.debugMetadata?.provenanceAddedIds)
            ? (recallRes.debugMetadata!.provenanceAddedIds as string[])
            : undefined

          const record: DqaRunRecord = {
            scenarioId: scenario.id,
            strategy,
            questionId: q.id,
            ...(q.linkedSmrId ? { linkedSmrId: q.linkedSmrId } : {}),
            question: q.question,
            correct: verdict.correct,
            judgeReason: verdict.reason,
            reply: genRes.text,
            recallLatencyMs: recallRes.latencyMs,
            responseLatencyMs: genRes.latencyMs,
            ...(recallRes.usage ? { recallUsage: recallRes.usage } : {}),
            ...(genRes.usage ? { responseUsage: genRes.usage } : {}),
            recalledEpisodeIds: recallRes.recalledEpisodes.map((e) => e.id),
            ...(provAdded ? { provenanceAddedIds: provAdded } : {}),
            fallbackUsed: recallRes.fallbackUsed,
          }

          console.log(`    DQA ${q.id}: ${verdict.correct ? 'PASS' : 'FAIL'} | recall=${recallRes.latencyMs}ms gen=${genRes.latencyMs}ms`)
          return record
        })
        dqaRecords.push(...dqaResults)
      }
    }

    // 4. 汇总核心统计指标
    const summaryByStrategy = strategies.map((strategy) => {
      const sSmrAll = smrRecords.filter((r) => r.strategy === strategy)
      const sSmrMemory = sSmrAll.filter((r) => !r.isCalibration)
      const sSmrCal = sSmrAll.filter((r) => r.isCalibration)
      const sDqa = dqaRecords.filter((r) => r.strategy === strategy)
      const sConsol = consolidationRecords.filter((r) => r.strategy === strategy)

      const smrMemoryPass = sSmrMemory.filter((r) => r.passed).length
      const smrCalPass = sSmrCal.filter((r) => r.passed).length
      const smrAllPass = sSmrAll.filter((r) => r.passed).length
      const dqaPass = sDqa.filter((r) => r.correct).length

      const smrMemoryRate = sSmrMemory.length ? (smrMemoryPass / sSmrMemory.length) * 100 : 0
      const smrCalRate = sSmrCal.length ? (smrCalPass / sSmrCal.length) * 100 : 0
      const smrAllRate = sSmrAll.length ? (smrAllPass / sSmrAll.length) * 100 : 0
      const dqaRate = sDqa.length ? (dqaPass / sDqa.length) * 100 : 0

      // Know -> Use Gap: 配对 DQA 正确率 - 配对 SMR 记忆兑现率（复现论文 Table 3）
      const knowUseGapPp = Number((dqaRate - smrMemoryRate).toFixed(2))

      // Conditional Realization: 仅看对应 DQA 答对的探针中，SMR 成功兑现的比例
      let dqaCorrectLinkedTotal = 0
      let dqaCorrectAndSmrPass = 0
      for (const dqa of sDqa) {
        if (!dqa.correct || !dqa.linkedSmrId) continue
        const linkedSmr = sSmrMemory.find((s) => s.probeId === dqa.linkedSmrId)
        if (!linkedSmr) continue
        dqaCorrectLinkedTotal += 1
        if (linkedSmr.passed) dqaCorrectAndSmrPass += 1
      }
      const conditionalRealizationRate =
        dqaCorrectLinkedTotal > 0 ? (dqaCorrectAndSmrPass / dqaCorrectLinkedTotal) * 100 : 0

      const recallMissCount = sSmrMemory.filter((r) => r.failureKind === 'recall_miss').length
      const realizationFailureCount = sSmrMemory.filter((r) => r.failureKind === 'realization_failure').length
      const provenanceRecoveryProbes = sSmrAll.filter((r) => (r.provenanceAddedIds?.length ?? 0) > 0).length

      const consolTokens = sumTokens(sConsol.map((c) => c.totalUsage))
      const onlineRecallTokens = sumTokens([
        ...sSmrAll.map((r) => r.recallUsage),
        ...sDqa.map((r) => r.recallUsage),
      ])
      const onlineResponseTokens = sumTokens([
        ...sSmrAll.map((r) => r.responseUsage),
        ...sDqa.map((r) => r.responseUsage),
      ])

      const allRecallLatencies = [...sSmrAll.map((r) => r.recallLatencyMs), ...sDqa.map((r) => r.recallLatencyMs)]
      const allTotalLatencies = [
        ...sSmrAll.map((r) => r.recallLatencyMs + r.responseLatencyMs),
        ...sDqa.map((r) => r.recallLatencyMs + r.responseLatencyMs),
      ]

      return {
        strategy,
        smrMemoryPass,
        smrMemoryTotal: sSmrMemory.length,
        smrMemoryRate: Number(smrMemoryRate.toFixed(2)),
        smrCalPass,
        smrCalTotal: sSmrCal.length,
        smrCalRate: Number(smrCalRate.toFixed(2)),
        smrAllPass,
        smrAllTotal: sSmrAll.length,
        smrAllRate: Number(smrAllRate.toFixed(2)),
        dqaPass,
        dqaTotal: sDqa.length,
        dqaRate: Number(dqaRate.toFixed(2)),
        knowUseGapPp,
        conditionalRealizationRate: Number(conditionalRealizationRate.toFixed(2)),
        dqaCorrectLinkedTotal,
        dqaCorrectAndSmrPass,
        recallMissCount,
        realizationFailureCount,
        provenanceRecoveryProbes,
        medianRecallLatencyMs: median(allRecallLatencies),
        medianEndToEndLatencyMs: median(allTotalLatencies),
        consolidationLatencyMs: sConsol.reduce((acc, c) => acc + c.totalLatencyMs, 0),
        consolidationTokens: consolTokens.total,
        onlineRecallTokens: onlineRecallTokens.total,
        onlineResponseTokens: onlineResponseTokens.total,
        totalTokensAll: consolTokens.total + onlineRecallTokens.total + onlineResponseTokens.total,
      }
    })

    const outputPath = join(workspaceRoot, 'experiments', '001-memory-profile-vs-mindmem', 'results.json')
    await mkdir(dirname(outputPath), { recursive: true })
    await writeFile(
      outputPath,
      JSON.stringify(
        {
          meta: {
            modelId: config.model.modelId,
            sharedEvidenceCap: SHARED_EVIDENCE_CAP,
            consolidateEverySessions: CONSOLIDATE_EVERY_SESSIONS,
            startedAt,
            finishedAt: new Date().toISOString(),
          },
          summaryByStrategy,
          consolidationRecords,
          smrRecords,
          dqaRecords,
        },
        null,
        2,
      ),
      'utf8',
    )

    console.log('\n=== 汇总对照表 ===')
    console.table(
      summaryByStrategy.map((s) => ({
        Strategy: s.strategy,
        'SMR(记忆)': `${s.smrMemoryPass}/${s.smrMemoryTotal} (${s.smrMemoryRate}%)`,
        'CAL(防过拟合)': `${s.smrCalPass}/${s.smrCalTotal} (${s.smrCalRate}%)`,
        'DQA(事实)': `${s.dqaPass}/${s.dqaTotal} (${s.dqaRate}%)`,
        'Know->Use Gap': `${s.knowUseGapPp}pp`,
        'Cond.Real.': `${s.conditionalRealizationRate}%`,
        'Miss/Fail': `${s.recallMissCount}/${s.realizationFailureCount}`,
        'Recall(ms)': s.medianRecallLatencyMs,
        'TotalTok': s.totalTokensAll,
      })),
    )
    console.log(`\n完整实验原始数据已写入：${outputPath}`)
  } finally {
    await modelFiber.dispose()
  }
}

main().catch((err) => {
  console.error('实验运行失败:', err)
  process.exitCode = 1
})
