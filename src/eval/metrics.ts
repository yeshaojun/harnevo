/**
 * 评测统计指标模块：实现无偏 pass@k、稳定性 pass^k、分位数与任务/运行级聚合。
 *
 * 职责：将原始 Trial 列表汇总为稳定、可复现、面向对比与可视化展示的指标对象。
 * 边界与依赖方向：纯函数模块，仅依赖 `./types.js` 与 `kernel` 公开类型，不触碰文件系统或网络。
 */

import { aggregateModelUsage, summarizeTokenUsage, type StopReason } from '../kernel/index.js'
import { fromLegacyHarnessMode } from '../recipes/unified/index.js'
import type {
  EvalRunMetrics,
  EvalTask,
  EvalTaskSummary,
  EvalTrialResult,
} from './types.js'

/** 校验 pass@k / pass^k 输入参数，非法时抛出带稳定前缀的 RangeError。 */
function assertMetricArgs(totalTrials: number, passCount: number, k: number, requireKLeN: boolean): void {
  if (!Number.isSafeInteger(totalTrials) || totalTrials < 1) {
    throw new RangeError(`invalid_eval_metric: totalTrials must be a positive integer, got ${totalTrials}`)
  }
  if (!Number.isSafeInteger(passCount) || passCount < 0 || passCount > totalTrials) {
    throw new RangeError(`invalid_eval_metric: passCount must be in [0, ${totalTrials}], got ${passCount}`)
  }
  if (!Number.isSafeInteger(k) || k < 1 || (requireKLeN && k > totalTrials)) {
    throw new RangeError(
      `invalid_eval_metric: k must be in [1, ${requireKLeN ? totalTrials : 'Infinity'}], got ${k}`,
    )
  }
}

/**
 * 计算无偏 pass@k：在 totalTrials 次独立尝试中有 passCount 次通过时，任取 k 次至少通过 1 次的概率。
 * Why: 使用递推乘积 `1 - Π((n - c - i) / (n - i))` 替代直接算阶乘，避免大样本溢出并保持数值稳定。
 */
export function computePassAtK(totalTrials: number, passCount: number, k: number): number {
  assertMetricArgs(totalTrials, passCount, k, true)
  const failures = totalTrials - passCount
  if (failures < k) return 1
  if (passCount === 0) return 0
  let probAllFail = 1
  for (let i = 0; i < k; i += 1) {
    probAllFail *= (failures - i) / (totalTrials - i)
  }
  return Math.max(0, Math.min(1, 1 - probAllFail))
}

/**
 * 计算 pass^k：按单次成功率 `(passCount / totalTrials)` 推算连续 k 次全部成功的概率。
 * Why: 对面向用户的稳定性任务，pass^k 能诚实暴露单次波动在连续使用中的衰减。
 */
export function computePassPowerK(totalTrials: number, passCount: number, k: number): number {
  assertMetricArgs(totalTrials, passCount, k, false)
  const p = passCount / totalTrials
  return Math.max(0, Math.min(1, p ** k))
}

/** 计算非空数字数组的分位数（线性插值法）；空数组返回 0。 */
export function computePercentile(values: readonly number[], percentile: number): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  if (sorted.length === 1) return sorted[0]!
  const rank = (percentile / 100) * (sorted.length - 1)
  const low = Math.floor(rank)
  const high = Math.ceil(rank)
  if (low === high) return sorted[low]!
  const weight = rank - low
  return Math.round(sorted[low]! * (1 - weight) + sorted[high]! * weight)
}

/** 计算算术平均值；空数组返回 0。 */
function mean(values: readonly number[]): number {
  if (values.length === 0) return 0
  return values.reduce((acc, v) => acc + v, 0) / values.length
}

/** 汇总单道任务跨多次 Trial 的指标与结束原因分布。 */
export function summarizeTaskTrials(task: EvalTask, trials: readonly EvalTrialResult[]): EvalTaskSummary {
  const ordered = [...trials].sort((a, b) => a.trialIndex - b.trialIndex)
  const trialCount = ordered.length
  const passCount = ordered.filter(t => t.passed).length
  const passRate = trialCount > 0 ? passCount / trialCount : 0
  const passAt1 = trialCount > 0 ? computePassAtK(trialCount, passCount, 1) : 0
  const passAtK = trialCount > 0 ? computePassAtK(trialCount, passCount, trialCount) : 0
  const passPowerK = trialCount > 0 ? computePassPowerK(trialCount, passCount, trialCount) : 0
  const averageScore = mean(ordered.map(t => t.score))
  const medianDurationMs = computePercentile(ordered.map(t => t.durationMs), 50)

  const stopReasons: Partial<Record<StopReason, number>> = {}
  let allUsageKnown = trialCount > 0
  for (const trial of ordered) {
    stopReasons[trial.stopReason] = (stopReasons[trial.stopReason] ?? 0) + 1
    if (!trial.usage) {
      allUsageKnown = false
    }
  }
  const usageSummary = allUsageKnown
    ? summarizeTokenUsage(aggregateModelUsage(ordered.map(t => t.usage)))
    : undefined

  return {
    taskId: task.id,
    version: task.version,
    title: task.title,
    suite: task.suite,
    mode: task.mode,
    permissionMode: task.permissionMode ?? fromLegacyHarnessMode(task.mode),
    tags: [...task.tags],
    trialCount,
    passCount,
    passRate,
    passAt1,
    passAtK,
    passPowerK,
    averageScore,
    medianDurationMs,
    ...(usageSummary
      ? {
          totalTokens: usageSummary.totalTokens,
          inputTokens: usageSummary.inputTokens,
          outputTokens: usageSummary.outputTokens,
          averageTokens: usageSummary.totalTokens / trialCount,
          ...(usageSummary.cachedInputTokens !== undefined ? { cachedInputTokens: usageSummary.cachedInputTokens } : {}),
          ...(usageSummary.cacheCreationInputTokens !== undefined
            ? { cacheCreationInputTokens: usageSummary.cacheCreationInputTokens }
            : {}),
          ...(usageSummary.cacheHitRate !== undefined ? { cacheHitRate: usageSummary.cacheHitRate } : {}),
        }
      : {}),
    stopReasons,
    trials: ordered,
  }
}

/** 汇总整次评测运行的全局指标（宏平均各任务成功率，保留所有 Trial 的耗时分布）。 */
export function summarizeRunMetrics(tasks: readonly EvalTaskSummary[]): EvalRunMetrics {
  const allTrials = tasks.flatMap(t => t.trials)
  const stopReasons: Partial<Record<StopReason, number>> = {}
  for (const trial of allTrials) {
    stopReasons[trial.stopReason] = (stopReasons[trial.stopReason] ?? 0) + 1
  }

  const allTokensKnown = tasks.length > 0 && tasks.every(t => typeof t.totalTokens === 'number')
  const totalTokens = allTokensKnown
    ? tasks.reduce((acc, t) => acc + (t.totalTokens ?? 0), 0)
    : undefined
  const allSplitKnown =
    allTokensKnown && tasks.every(t => typeof t.inputTokens === 'number' && typeof t.outputTokens === 'number')
  const inputTokens = allSplitKnown
    ? tasks.reduce((acc, t) => acc + (t.inputTokens ?? 0), 0)
    : undefined
  const outputTokens = allSplitKnown
    ? tasks.reduce((acc, t) => acc + (t.outputTokens ?? 0), 0)
    : undefined
  const hasCached = tasks.some(t => typeof t.cachedInputTokens === 'number')
  const cachedInputTokens = hasCached
    ? tasks.reduce((acc, t) => acc + (t.cachedInputTokens ?? 0), 0)
    : undefined
  const hasCacheWrite = tasks.some(t => typeof t.cacheCreationInputTokens === 'number')
  const cacheCreationInputTokens = hasCacheWrite
    ? tasks.reduce((acc, t) => acc + (t.cacheCreationInputTokens ?? 0), 0)
    : undefined
  const cacheHitRate =
    cachedInputTokens !== undefined && inputTokens !== undefined
      ? (inputTokens > 0 ? Math.min(1, cachedInputTokens / inputTokens) : 0)
      : undefined

  return {
    taskCount: tasks.length,
    totalTrials: allTrials.length,
    passAt1: mean(tasks.map(t => t.passAt1)),
    passAtK: mean(tasks.map(t => t.passAtK)),
    passPowerK: mean(tasks.map(t => t.passPowerK)),
    averageScore: mean(tasks.map(t => t.averageScore)),
    medianDurationMs: computePercentile(allTrials.map(t => t.durationMs), 50),
    p95DurationMs: computePercentile(allTrials.map(t => t.durationMs), 95),
    ...(totalTokens !== undefined ? { totalTokens } : {}),
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
    ...(cacheCreationInputTokens !== undefined ? { cacheCreationInputTokens } : {}),
    ...(cacheHitRate !== undefined ? { cacheHitRate } : {}),
    stopReasons,
  }
}
