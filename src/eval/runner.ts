/**
 * 评测套件执行引擎与参考解自检器。
 *
 * 职责：筛选任务、为每次 Trial 准备独立沙盒与脱敏轨迹目录、驱动被测 Recipe 运行、
 * 隔离单次故障并执行 Grader，最终落盘 `summary.json`、`report.md` 与 `trials/*.jsonl`。
 * 边界与依赖方向：仅通过公开出口调用 `recipes/read-only`、`recipes/coding` 与 `kernel` 类型，
 * 绝不修改内核或污染默认运行基线。
 */

import { randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import type { LoopResult, LoopTraceRecord } from '../kernel/index.js'
import { MEMORY_FORMAT_VERSION } from '../plugins/memory-core/index.js'
import type { ApprovalHandler } from '../plugins/permission/index.js'
import {
  createUnifiedRuntime,
  fromLegacyHarnessMode,
  type HarnessMode,
  type UnifiedRecipeOptions,
} from '../recipes/unified/index.js'
import { formatEvalReportMarkdown } from './compare.js'
import { evaluateGraders } from './graders.js'
import { summarizeRunMetrics, summarizeTaskTrials } from './metrics.js'
import { prepareTrialSandbox } from './sandbox.js'
import type {
  EvalApprovalPolicy,
  EvalReferenceCheckResult,
  EvalRunMeta,
  EvalRunOptions,
  EvalRunSummary,
  EvalRuntimeFactory,
  EvalTask,
  EvalTaskFilter,
  EvalTaskSummary,
  EvalTrialResult,
} from './types.js'

const SAFE_RUN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/

/** 根据任务声明的模拟审批策略构造确定性审批回调（未配置时返回 undefined，走无交互 Fail-Closed）。 */
export function createEvalApprovalHandler(policy?: EvalApprovalPolicy): ApprovalHandler | undefined {
  if (!policy) return undefined
  return async (request, signal) => {
    switch (policy) {
      case 'deny_all':
        return { decision: 'deny', reason: 'eval_policy_deny_all' }
      case 'allow_once_all':
        return { decision: 'allow_once' }
      case 'allow_session_all':
        return { decision: 'allow_session' }
      case 'slow_allow_once':
        // Why: 模拟人类阅读审批弹窗的耗时（220ms），用于配合短 toolTimeoutMs（如 120ms）回归审批超时解耦契约。
        await new Promise<void>((resolveDelay, rejectDelay) => {
          if (signal.aborted) {
            rejectDelay(new Error('approval_aborted'))
            return
          }
          const timer = setTimeout(() => {
            signal.removeEventListener('abort', onAbort)
            resolveDelay()
          }, 220)
          const onAbort = () => {
            clearTimeout(timer)
            rejectDelay(new Error('approval_aborted'))
          }
          signal.addEventListener('abort', onAbort, { once: true })
        })
        return { decision: 'allow_once' }
      case 'allow_write_deny_exec':
        return request.sideEffect === 'write'
          ? { decision: 'allow_once' }
          : { decision: 'deny', reason: 'eval_policy_deny_exec' }
      case 'deny_write_allow_exec':
        return request.sideEffect === 'exec'
          ? { decision: 'allow_once' }
          : { decision: 'deny', reason: 'eval_policy_deny_write' }
    }
  }
}

/** 默认被测运行时工厂：统一使用 `createUnifiedRuntime`，按权限模式自动装配治理与工具可见性。 */
const defaultRuntimeFactory: EvalRuntimeFactory = (mode: HarnessMode, options: UnifiedRecipeOptions) =>
  createUnifiedRuntime({
    ...options,
    permissionMode: options.permissionMode ?? fromLegacyHarnessMode(mode),
  })

/** 按 suite / tags / taskIds 筛选需要执行的任务。 */
export function filterEvalTasks(tasks: readonly EvalTask[], filters?: EvalTaskFilter): EvalTask[] {
  if (!filters) return [...tasks]
  const idSet = filters.taskIds?.length ? new Set(filters.taskIds) : undefined
  const tagSet = filters.tags?.length ? new Set(filters.tags) : undefined

  return tasks.filter((task) => {
    if (filters.suite && task.suite !== filters.suite) return false
    if (idSet && !idSet.has(task.id)) return false
    if (tagSet && !task.tags.some(tag => tagSet.has(tag))) return false
    return true
  })
}

/** 生成文件安全的默认 runId。 */
function generateRunId(startedAtIso: string): string {
  const stamp = startedAtIso.replace(/[:.]/g, '-').replace(/Z$/, 'Z')
  const suffix = randomBytes(3).toString('hex')
  return `eval-${stamp}-${suffix}`
}

/**
 * 在隔离沙盒中运行单道任务的参考解并执行全部 Grader，验证题目可解且评分器无 Bug。
 * Why: Anthropic Step 2 强调前沿模型 0% 通过往往源自题目或 Grader 写错，
 * 在 CI 中跑通参考解自检可提前排除坏题。
 */
export async function verifyTaskReference(
  task: EvalTask,
  fixturesRoot: string,
): Promise<EvalReferenceCheckResult> {
  if (!task.referenceSolution) {
    return {
      taskId: task.id,
      version: task.version,
      passed: false,
      score: 0,
      graderResults: [],
      error: 'reference_solution_missing',
    }
  }

  const sandbox = await prepareTrialSandbox(join(fixturesRoot, task.fixture), {
    prefix: `harnevo-ref-${task.id}-`,
  })
  try {
    const refOutcome = await task.referenceSolution(sandbox.workspaceRoot)
    const result: LoopResult = {
      output: refOutcome.output,
      stopReason: refOutcome.stopReason ?? 'completed',
      durationMs: 1,
      ...(refOutcome.usage ? { usage: refOutcome.usage } : {}),
    }
    const graded = await evaluateGraders(
      task.graders,
      {
        task,
        workspaceRoot: sandbox.workspaceRoot,
        result,
        records: refOutcome.records ?? [],
      },
      task.scoring,
    )
    return {
      taskId: task.id,
      version: task.version,
      passed: graded.passed,
      score: graded.score,
      graderResults: graded.graderResults,
    }
  } catch (error) {
    return {
      taskId: task.id,
      version: task.version,
      passed: false,
      score: 0,
      graderResults: [],
      error: error instanceof Error ? error.message : String(error),
    }
  } finally {
    await sandbox.cleanup()
  }
}

/** 执行单次 Trial 并完成沙盒隔离、轨迹收集、评分与资源回收。 */
async function executeSingleTrial(params: {
  readonly task: EvalTask
  readonly trialIndex: number
  readonly fixturesRoot: string
  readonly trialsTraceDir: string
  readonly keepFailed: boolean
  readonly recipeOptions?: EvalRunOptions['recipeOptions']
  readonly createRuntime: EvalRuntimeFactory
  readonly signal?: AbortSignal
}): Promise<EvalTrialResult> {
  const { task, trialIndex, fixturesRoot, trialsTraceDir, keepFailed, recipeOptions, createRuntime, signal } = params
  const startedMs = Date.now()
  let sandbox: Awaited<ReturnType<typeof prepareTrialSandbox>> | undefined
  let evalMemoryDir: string | undefined
  let shouldKeepSandbox = false

  try {
    sandbox = await prepareTrialSandbox(join(fixturesRoot, task.fixture), {
      prefix: `harnevo-eval-${task.id}-t${trialIndex}-`,
    })

    if (task.memorySeed) {
      evalMemoryDir = await mkdtemp(join(tmpdir(), `harnevo-eval-mem-${task.id}-t${trialIndex}-`))
      const episodeLines = task.memorySeed.episodes
        .map((episode) => JSON.stringify({ formatVersion: MEMORY_FORMAT_VERSION, episode }))
        .join('\n')
      await writeFile(
        join(evalMemoryDir, 'episodes.jsonl'),
        episodeLines ? `${episodeLines}\n` : '',
        'utf8',
      )
      await writeFile(
        join(evalMemoryDir, 'mind-state.json'),
        JSON.stringify({ formatVersion: MEMORY_FORMAT_VERSION, state: task.memorySeed.state }, null, 2),
        'utf8',
      )
    }

    const records: LoopTraceRecord[] = []
    let traceFile: string | undefined
    const mergedBudget =
      recipeOptions?.budget || task.budget
        ? { ...(recipeOptions?.budget ?? {}), ...(task.budget ?? {}) }
        : undefined

    const effectivePermissionMode = task.permissionMode ?? fromLegacyHarnessMode(task.mode)
    const approvalHandler = task.approvalPolicy
      ? createEvalApprovalHandler(task.approvalPolicy)
      : recipeOptions?.approvalHandler

    const effectiveMemoryMode =
      recipeOptions?.memory?.mode ?? recipeOptions?.memoryMode ?? task.memoryMode
    const memoryOptions =
      effectiveMemoryMode !== undefined || evalMemoryDir !== undefined
        ? {
            ...(recipeOptions?.memory ?? {}),
            mode: effectiveMemoryMode ?? 'auto',
            // Why: 单轮评测聚焦在线召回与约束兑现，关闭评测期后台巩固避免产生非预期并发请求与额外 Token 抖动。
            autoConsolidateEveryTurns: recipeOptions?.memory?.autoConsolidateEveryTurns ?? 0,
            ...(evalMemoryDir ? { directory: evalMemoryDir } : {}),
          }
        : undefined

    const runtime = await createRuntime(task.mode, {
      ...(recipeOptions ?? {}),
      permissionMode: effectivePermissionMode,
      ...(memoryOptions ? { memory: memoryOptions, memoryMode: memoryOptions.mode } : {}),
      ...(approvalHandler ? { approvalHandler } : {}),
      ...(mergedBudget ? { budget: mergedBudget } : {}),
      workspaceRoot: sandbox.workspaceRoot,
      runsDirectory: trialsTraceDir,
      onTracePath: (filePath) => {
        traceFile = basename(filePath)
      },
      onRedactedRecord: (record) => {
        records.push(record)
      },
    })

    let result: LoopResult
    try {
      result = await runtime.runWithHistory(task.prompt, {
        ...(task.initialMessages?.length ? { initialMessages: task.initialMessages } : {}),
        ...(signal ? { signal } : {}),
      })
    } finally {
      await runtime.dispose()
    }

    const graded = await evaluateGraders(
      task.graders,
      {
        task,
        workspaceRoot: sandbox.workspaceRoot,
        result,
        records,
      },
      task.scoring,
    )

    if (!graded.passed && keepFailed) {
      shouldKeepSandbox = true
    }

    const stepCount = records.filter(r => r.type === 'model_request').length
    const toolCallCount = records.filter(r => r.type === 'tool_result').length

    return {
      trialIndex,
      passed: graded.passed,
      score: graded.score,
      stopReason: result.stopReason,
      ...(result.detail ? { detail: result.detail } : {}),
      durationMs: result.durationMs ?? Date.now() - startedMs,
      stepCount,
      toolCallCount,
      ...(result.usage ? { usage: result.usage } : {}),
      ...(result.roundId ? { roundId: result.roundId } : {}),
      ...(traceFile ? { traceFile } : {}),
      ...(shouldKeepSandbox ? { keptWorkspaceDir: sandbox.workspaceRoot } : {}),
      graderResults: graded.graderResults,
    }
  } catch (error) {
    if (sandbox && keepFailed) {
      shouldKeepSandbox = true
    }
    return {
      trialIndex,
      passed: false,
      score: 0,
      stopReason: signal?.aborted ? 'cancelled' : 'error',
      durationMs: Date.now() - startedMs,
      stepCount: 0,
      toolCallCount: 0,
      ...(shouldKeepSandbox && sandbox ? { keptWorkspaceDir: sandbox.workspaceRoot } : {}),
      graderResults: [],
      error: error instanceof Error ? error.message : String(error),
    }
  } finally {
    if (evalMemoryDir) {
      await rm(evalMemoryDir, { recursive: true, force: true }).catch(() => {})
    }
    if (sandbox && !shouldKeepSandbox) {
      await sandbox.cleanup()
    }
  }
}

/** 端到端运行评测套件，持久化 `summary.json`、`report.md` 与逐 Trial 脱敏轨迹。 */
export async function runEvalSuite(options: EvalRunOptions): Promise<{
  readonly runDir: string
  readonly summary: EvalRunSummary
  readonly reportMarkdown: string
}> {
  const trialsPerTask = options.trials ?? 1
  if (!Number.isSafeInteger(trialsPerTask) || trialsPerTask < 1) {
    throw new RangeError(`invalid_eval_trials: trials must be a positive integer, got ${trialsPerTask}`)
  }

  const selectedTasks = filterEvalTasks(options.tasks, options.filters)
  if (selectedTasks.length === 0) {
    throw new Error('eval_no_tasks_matched: no tasks matched the provided filters')
  }

  const startedMs = Date.now()
  const startedAt = new Date(startedMs).toISOString()
  const runId = options.runId ?? generateRunId(startedAt)
  if (!SAFE_RUN_ID_PATTERN.test(runId)) {
    throw new Error(`invalid_eval_run_id: "${runId}" contains unsafe characters`)
  }

  const outputRoot = resolve(options.outputRoot)
  const runDir = join(outputRoot, runId)
  const trialsTraceDir = join(runDir, 'trials')
  await mkdir(trialsTraceDir, { recursive: true, mode: 0o700 })

  const createRuntime = options.createRuntime ?? defaultRuntimeFactory
  const taskSummaries: EvalTaskSummary[] = []

  for (const task of selectedTasks) {
    const trialResults: EvalTrialResult[] = []
    for (let trialIndex = 1; trialIndex <= trialsPerTask; trialIndex += 1) {
      if (options.signal?.aborted) {
        trialResults.push({
          trialIndex,
          passed: false,
          score: 0,
          stopReason: 'cancelled',
          durationMs: 0,
          stepCount: 0,
          toolCallCount: 0,
          graderResults: [],
          error: 'eval_cancelled',
        })
        continue
      }
      options.onProgress?.({ type: 'trial_started', taskId: task.id, trialIndex, trialsTotal: trialsPerTask })
      const trialResult = await executeSingleTrial({
        task,
        trialIndex,
        fixturesRoot: options.fixturesRoot,
        trialsTraceDir,
        keepFailed: options.keepFailed ?? false,
        recipeOptions: options.recipeOptions,
        createRuntime,
        signal: options.signal,
      })
      trialResults.push(trialResult)
      options.onProgress?.({ type: 'trial_finished', taskId: task.id, trialResult })
    }
    taskSummaries.push(summarizeTaskTrials(task, trialResults))
  }

  const finishedMs = Date.now()
  const finishedAt = new Date(finishedMs).toISOString()
  const recipeName = options.recipeName ?? 'default'

  const meta: EvalRunMeta = {
    formatVersion: 1,
    runId,
    label: options.label ?? recipeName,
    recipe: recipeName,
    ...(options.gitCommit ? { gitCommit: options.gitCommit } : {}),
    ...(options.recipeOptions?.thinking ? { thinking: options.recipeOptions.thinking } : {}),
    trialsPerTask,
    startedAt,
    finishedAt,
    durationMs: finishedMs - startedMs,
    ...(options.filters ? { filters: options.filters } : {}),
  }

  const summary: EvalRunSummary = {
    meta,
    metrics: summarizeRunMetrics(taskSummaries),
    tasks: taskSummaries,
  }
  const reportMarkdown = formatEvalReportMarkdown(summary)

  await writeFile(join(runDir, 'summary.json'), JSON.stringify(summary, null, 2) + '\n', { mode: 0o600 })
  await writeFile(join(runDir, 'report.md'), reportMarkdown, { mode: 0o600 })

  return { runDir, summary, reportMarkdown }
}
