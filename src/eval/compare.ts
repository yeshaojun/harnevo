/**
 * 跨版本评测对比与 Markdown 报告渲染模块。
 *
 * 职责：比较基线（Baseline）与候选（Candidate）两次评测运行，识别改善/退化/持平/版本变更/新增/移除，
 * 并生成面向终端、experiments/ 归档及 Web 评测中心的高信噪比对比数据。
 * 边界与依赖方向：纯函数模块，仅依赖 `./types.js`。
 */

import type {
  EvalComparison,
  EvalRunSummary,
  EvalTaskComparison,
  EvalTaskDeltaStatus,
  EvalTaskSummary,
} from './types.js'

const EPSILON = 1e-6

/** 计算单题对比状态：版本不一致时优先标记 version_changed，防止改题导致误判。 */
function classifyTaskDelta(base: EvalTaskSummary, cand: EvalTaskSummary): EvalTaskDeltaStatus {
  if (base.version !== cand.version) return 'version_changed'
  const deltaPass = cand.passAt1 - base.passAt1
  const deltaScore = cand.averageScore - base.averageScore
  if (deltaPass > EPSILON || (Math.abs(deltaPass) <= EPSILON && deltaScore > EPSILON)) {
    return 'improved'
  }
  if (deltaPass < -EPSILON || (Math.abs(deltaPass) <= EPSILON && deltaScore < -EPSILON)) {
    return 'regressed'
  }
  return 'unchanged'
}

/** 对比基线与候选两次评测运行。 */
export function compareEvalRuns(baseline: EvalRunSummary, candidate: EvalRunSummary): EvalComparison {
  const baseMap = new Map<string, EvalTaskSummary>(baseline.tasks.map(t => [t.taskId, t]))
  const candMap = new Map<string, EvalTaskSummary>(candidate.tasks.map(t => [t.taskId, t]))
  const allIds = Array.from(new Set([...baseMap.keys(), ...candMap.keys()]))

  const tasks: EvalTaskComparison[] = []
  const counts = {
    improved: 0,
    regressed: 0,
    unchanged: 0,
    versionChanged: 0,
    added: 0,
    removed: 0,
  }

  for (const taskId of allIds) {
    const base = baseMap.get(taskId)
    const cand = candMap.get(taskId)

    if (base && cand) {
      const status = classifyTaskDelta(base, cand)
      if (status === 'improved') counts.improved += 1
      else if (status === 'regressed') counts.regressed += 1
      else if (status === 'unchanged') counts.unchanged += 1
      else if (status === 'version_changed') counts.versionChanged += 1

      const deltaTokens =
        typeof base.totalTokens === 'number' && typeof cand.totalTokens === 'number'
          ? cand.totalTokens - base.totalTokens
          : undefined

      tasks.push({
        taskId,
        title: cand.title,
        suite: cand.suite,
        status,
        baselineVersion: base.version,
        candidateVersion: cand.version,
        versionMismatch: base.version !== cand.version,
        baselinePassAt1: base.passAt1,
        candidatePassAt1: cand.passAt1,
        deltaPassAt1: cand.passAt1 - base.passAt1,
        baselinePassPowerK: base.passPowerK,
        candidatePassPowerK: cand.passPowerK,
        deltaPassPowerK: cand.passPowerK - base.passPowerK,
        baselineScore: base.averageScore,
        candidateScore: cand.averageScore,
        deltaScore: cand.averageScore - base.averageScore,
        ...(base.totalTokens !== undefined ? { baselineTokens: base.totalTokens } : {}),
        ...(cand.totalTokens !== undefined ? { candidateTokens: cand.totalTokens } : {}),
        ...(deltaTokens !== undefined ? { deltaTokens } : {}),
        baselineMedianDurationMs: base.medianDurationMs,
        candidateMedianDurationMs: cand.medianDurationMs,
        deltaMedianDurationMs: cand.medianDurationMs - base.medianDurationMs,
      })
    } else if (cand) {
      counts.added += 1
      tasks.push({
        taskId,
        title: cand.title,
        suite: cand.suite,
        status: 'added',
        candidateVersion: cand.version,
        versionMismatch: false,
        candidatePassAt1: cand.passAt1,
        candidatePassPowerK: cand.passPowerK,
        candidateScore: cand.averageScore,
        ...(cand.totalTokens !== undefined ? { candidateTokens: cand.totalTokens } : {}),
        candidateMedianDurationMs: cand.medianDurationMs,
      })
    } else if (base) {
      counts.removed += 1
      tasks.push({
        taskId,
        title: base.title,
        suite: base.suite,
        status: 'removed',
        baselineVersion: base.version,
        versionMismatch: false,
        baselinePassAt1: base.passAt1,
        baselinePassPowerK: base.passPowerK,
        baselineScore: base.averageScore,
        ...(base.totalTokens !== undefined ? { baselineTokens: base.totalTokens } : {}),
        baselineMedianDurationMs: base.medianDurationMs,
      })
    }
  }

  const totalTokensDelta =
    typeof baseline.metrics.totalTokens === 'number' && typeof candidate.metrics.totalTokens === 'number'
      ? candidate.metrics.totalTokens - baseline.metrics.totalTokens
      : undefined
  const cachedInputTokensDelta =
    typeof baseline.metrics.cachedInputTokens === 'number' && typeof candidate.metrics.cachedInputTokens === 'number'
      ? candidate.metrics.cachedInputTokens - baseline.metrics.cachedInputTokens
      : undefined
  const cacheHitRateDelta =
    typeof baseline.metrics.cacheHitRate === 'number' && typeof candidate.metrics.cacheHitRate === 'number'
      ? candidate.metrics.cacheHitRate - baseline.metrics.cacheHitRate
      : undefined

  return {
    baseline: baseline.meta,
    candidate: candidate.meta,
    summary: counts,
    metricsDelta: {
      passAt1: candidate.metrics.passAt1 - baseline.metrics.passAt1,
      passAtK: candidate.metrics.passAtK - baseline.metrics.passAtK,
      passPowerK: candidate.metrics.passPowerK - baseline.metrics.passPowerK,
      averageScore: candidate.metrics.averageScore - baseline.metrics.averageScore,
      medianDurationMs: candidate.metrics.medianDurationMs - baseline.metrics.medianDurationMs,
      ...(totalTokensDelta !== undefined ? { totalTokens: totalTokensDelta } : {}),
      ...(cachedInputTokensDelta !== undefined ? { cachedInputTokens: cachedInputTokensDelta } : {}),
      ...(cacheHitRateDelta !== undefined ? { cacheHitRate: cacheHitRateDelta } : {}),
    },
    tasks,
  }
}

function pct(value: number | undefined): string {
  if (value === undefined) return '—'
  return `${(value * 100).toFixed(1)}%`
}

function signedPct(value: number | undefined): string {
  if (value === undefined) return '—'
  const sign = value > 0 ? '+' : ''
  return `${sign}${(value * 100).toFixed(1)}%`
}

function signedNum(value: number | undefined, unit = ''): string {
  if (value === undefined) return '—'
  const sign = value > 0 ? '+' : ''
  return `${sign}${Math.round(value)}${unit}`
}

/** 渲染单次评测或双版本对比的 Markdown 摘要报告。 */
export function formatEvalReportMarkdown(
  summary: EvalRunSummary,
  comparison?: EvalComparison,
): string {
  const lines: string[] = [
    `# Harnevo Eval Report · ${summary.meta.label}`,
    '',
    `- Run ID: \`${summary.meta.runId}\``,
    `- Recipe: \`${summary.meta.recipe}\`${summary.meta.gitCommit ? ` · Commit: \`${summary.meta.gitCommit}\`` : ''}`,
    `- Trials / Task: \`${summary.meta.trialsPerTask}\` · Tasks: \`${summary.metrics.taskCount}\` · Total Trials: \`${summary.metrics.totalTrials}\``,
    `- Time: ${summary.meta.startedAt} (${summary.meta.durationMs} ms)`,
    '',
    '## 全局指标',
    '',
    '| pass@1 | pass@k | pass^k | 平均分 | 中位耗时 | P95 耗时 | 总 Token | 缓存命中 |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
    `| ${pct(summary.metrics.passAt1)} | ${pct(summary.metrics.passAtK)} | ${pct(summary.metrics.passPowerK)} | ${pct(summary.metrics.averageScore)} | ${summary.metrics.medianDurationMs} ms | ${summary.metrics.p95DurationMs} ms | ${summary.metrics.totalTokens ?? 'unknown'} | ${summary.metrics.cachedInputTokens !== undefined ? `${summary.metrics.cachedInputTokens} (${pct(summary.metrics.cacheHitRate)})` : '—'} |`,
    '',
    '## 逐题明细',
    '',
    '| Task ID | 版本 | 套件 | 模式 | 通过 | pass@1 | pass^k | 平均分 | 中位耗时 | Token | 缓存命中 |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ]

  for (const task of summary.tasks) {
    const cacheCol =
      task.cachedInputTokens !== undefined
        ? `${task.cachedInputTokens} (${pct(task.cacheHitRate)})`
        : '—'
    lines.push(
      `| \`${task.taskId}\` | ${task.version} | ${task.suite} | ${task.mode} | ${task.passCount}/${task.trialCount} | ${pct(task.passAt1)} | ${pct(task.passPowerK)} | ${pct(task.averageScore)} | ${task.medianDurationMs} ms | ${task.totalTokens ?? '—'} | ${cacheCol} |`,
    )
  }

  if (comparison) {
    lines.push(
      '',
      `## 版本对比：\`${comparison.baseline.label}\` → \`${comparison.candidate.label}\``,
      '',
      `- 概览：改善 ${comparison.summary.improved} · 退化 ${comparison.summary.regressed} · 持平 ${comparison.summary.unchanged} · 版本已变 ${comparison.summary.versionChanged} · 新增 ${comparison.summary.added} · 移除 ${comparison.summary.removed}`,
      `- 全局变化：Δpass@1 ${signedPct(comparison.metricsDelta.passAt1)} · Δpass^k ${signedPct(comparison.metricsDelta.passPowerK)} · Δ平均分 ${signedPct(comparison.metricsDelta.averageScore)} · Δ中位耗时 ${signedNum(comparison.metricsDelta.medianDurationMs, ' ms')} · ΔToken ${signedNum(comparison.metricsDelta.totalTokens)}${comparison.metricsDelta.cacheHitRate !== undefined ? ` · Δ缓存命中率 ${signedPct(comparison.metricsDelta.cacheHitRate)}` : ''}`,
      '',
      '| Task ID | 状态 | 版本 | Δpass@1 | Δ平均分 | ΔToken | Δ耗时 |',
      '| --- | --- | --- | --- | --- | --- | --- |',
    )
    for (const item of comparison.tasks) {
      const ver = item.versionMismatch
        ? `${item.baselineVersion} → ${item.candidateVersion}`
        : (item.candidateVersion ?? item.baselineVersion ?? '—')
      lines.push(
        `| \`${item.taskId}\` | ${item.status} | ${ver} | ${signedPct(item.deltaPassAt1)} | ${signedPct(item.deltaScore)} | ${signedNum(item.deltaTokens)} | ${signedNum(item.deltaMedianDurationMs, ' ms')} |`,
      )
    }
  }

  return lines.join('\n') + '\n'
}
