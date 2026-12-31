/**
 * Harnevo 评测 Harness 契约与行为测试（Slice E1-A：契约与测试先行）。
 *
 * 覆盖核心不变量：
 * 1. 非确定性指标数学正确性（pass@k 无偏估计与 pass^k 稳定性概率）；
 * 2. Trial 沙盒隔离（深拷贝 Fixture、强制剔除 .git 历史、默认自动清理、keepFailed 保留现场）；
 * 3. Grader 组合评分（binary/weighted、Partial Credit、单个 Grader 异常隔离）；
 * 4. 参考解自检（verifyTaskReference 证明题目可解与 Grader 有效）；
 * 5. FakeModel 端到端套件运行（标签/套件筛选、单 Trial 故障与预算超限隔离、脱敏轨迹与 summary.json 落盘）；
 * 6. 版本感知跨运行对比（improved/regressed/unchanged/version_changed/added/removed 与 KPI Δ）；
 * 7. 面向 Web 评测中心的只读磁盘读取器（安全路径校验、防路径穿越、容忍损坏文件）。
 */

import { access, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCodingRuntime } from '../recipes/coding/index.js'
import { createReadonlyRuntime } from '../recipes/read-only/index.js'
import {
  ALL_SEED_TASKS,
  compareEvalRuns,
  computePassAtK,
  computePassPowerK,
  evaluateGraders,
  formatEvalReportMarkdown,
  listEvalRuns,
  prepareTrialSandbox,
  readEvalRun,
  readEvalTrialTrace,
  resolveDefaultFixturesRoot,
  runEvalSuite,
  verifyTaskReference,
  type EvalGrader,
  type EvalRunSummary,
  type EvalTask,
} from './index.js'

const FAKE_KEY = 'sk-eval-contract-secret-999'
const FAKE_MODEL = 'private-eval-model-x'
const FAKE_BASE_URL = 'https://private-eval-gateway.invalid/v1'

async function pathExists(target: string): Promise<boolean> {
  try {
    await access(target)
    return true
  } catch {
    return false
  }
}

function makeStopResponse(content: string, promptTokens = 30, completionTokens = 20): Response {
  return new Response(
    JSON.stringify({
      model: FAKE_MODEL,
      choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }],
      usage: { prompt_tokens: promptTokens, completion_tokens: completionTokens },
    }),
  )
}

function makeToolCallResponse(name: string, args: Record<string, unknown>, callId = 'call-1'): Response {
  return new Response(
    JSON.stringify({
      model: FAKE_MODEL,
      choices: [
        {
          finish_reason: 'tool_calls',
          message: {
            role: 'assistant',
            content: null,
            tool_calls: [{ id: callId, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
          },
        },
      ],
      usage: { prompt_tokens: 25, completion_tokens: 15 },
    }),
  )
}

describe('eval · metrics (pass@k & pass^k)', () => {
  it('computes unbiased pass@k and pass^k accurately across edge cases', () => {
    // k = 1 时两者相等，均等于单次成功率
    expect(computePassAtK(4, 3, 1)).toBeCloseTo(0.75, 6)
    expect(computePassPowerK(4, 3, 1)).toBeCloseTo(0.75, 6)

    // Anthropic 文中经典样例：单次 75% 成功率，k = 3 时 pass^3 = 0.75^3 ≈ 0.421875
    expect(computePassPowerK(4, 3, 3)).toBeCloseTo(0.421875, 6)
    // n=4, c=3, k=3 时只存在 1 次失败，任取 3 次必然至少有 2 次成功 → pass@3 = 1
    expect(computePassAtK(4, 3, 3)).toBeCloseTo(1, 6)

    // n=5, c=1, k=2：1 - C(4,2)/C(5,2) = 1 - 6/10 = 0.4
    expect(computePassAtK(5, 1, 2)).toBeCloseTo(0.4, 6)
    expect(computePassPowerK(5, 1, 2)).toBeCloseTo(0.04, 6)

    // 全败与全胜边界
    expect(computePassAtK(3, 0, 3)).toBe(0)
    expect(computePassPowerK(3, 0, 3)).toBe(0)
    expect(computePassAtK(3, 3, 3)).toBe(1)
    expect(computePassPowerK(3, 3, 3)).toBe(1)
  })

  it('rejects invalid trial/pass/k arguments', () => {
    expect(() => computePassAtK(0, 0, 1)).toThrow(/invalid_eval_metric/)
    expect(() => computePassAtK(3, 4, 1)).toThrow(/invalid_eval_metric/)
    expect(() => computePassAtK(3, 1, 4)).toThrow(/invalid_eval_metric/)
    expect(() => computePassPowerK(3, -1, 1)).toThrow(/invalid_eval_metric/)
    expect(() => computePassPowerK(3, 1, 0)).toThrow(/invalid_eval_metric/)
  })
})

describe('eval · sandbox isolation & reference verification', () => {
  let root: string
  let fixturesRoot: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'harnevo-eval-sandbox-'))
    fixturesRoot = join(root, 'fixtures')
    const sample = join(fixturesRoot, 'mini-repo')
    await mkdir(join(sample, 'src'), { recursive: true })
    await mkdir(join(sample, '.git', 'objects'), { recursive: true })
    await writeFile(join(sample, 'src', 'math.txt'), 'answer=41\n')
    await writeFile(join(sample, '.git', 'HEAD'), 'ref: refs/heads/main\n')
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('copies fixture to isolated temp dir, strips .git history to prevent leakage, and cleans up idempotently', async () => {
    const sandbox = await prepareTrialSandbox(join(fixturesRoot, 'mini-repo'))
    try {
      expect(await pathExists(join(sandbox.workspaceRoot, 'src', 'math.txt'))).toBe(true)
      // 严禁把 .git 历史带入 Trial 沙盒（Anthropic Step 4）
      expect(await pathExists(join(sandbox.workspaceRoot, '.git'))).toBe(false)

      // 沙盒内修改绝不污染源 Fixture
      await writeFile(join(sandbox.workspaceRoot, 'src', 'math.txt'), 'answer=42\n')
      expect(await readFile(join(fixturesRoot, 'mini-repo', 'src', 'math.txt'), 'utf8')).toBe('answer=41\n')
    } finally {
      await sandbox.cleanup()
      await sandbox.cleanup()
    }
    expect(await pathExists(sandbox.workspaceRoot)).toBe(false)
  })

  it('evaluates weighted and binary graders with partial credit and isolates throwing graders', async () => {
    const graders: EvalGrader[] = [
      {
        id: 'g-edit',
        name: '文件已改动',
        kind: 'outcome',
        weight: 0.2,
        evaluate: () => ({ passed: true, score: 1, detail: 'modified' }),
      },
      {
        id: 'g-test',
        name: '核心测试通过',
        kind: 'outcome',
        weight: 0.8,
        evaluate: () => ({ passed: false, score: 0.5, detail: '1 of 2 passed' }),
      },
      {
        id: 'g-boom',
        name: '异常评分器',
        kind: 'transcript',
        weight: 0.2,
        evaluate: () => {
          throw new Error('grader_crashed')
        },
      },
    ]

    const dummyTask: EvalTask = {
      id: 'dummy-grader-task',
      version: 'v1',
      title: '测试评分器',
      description: '验证加权与异常隔离',
      suite: 'regression',
      mode: 'read-only',
      tags: ['smoke'],
      fixture: 'mini-repo',
      prompt: 'hi',
      graders,
    }
    const ctx = {
      task: dummyTask,
      workspaceRoot: root,
      result: { output: 'done', stopReason: 'completed' as const, durationMs: 10 },
      records: [],
    }

    const binary = await evaluateGraders(graders.slice(0, 2), ctx, { mode: 'binary' })
    expect(binary.passed).toBe(false)
    expect(binary.score).toBeCloseTo(0.6, 6) // (0.2*1 + 0.8*0.5) / 1.0

    const weighted = await evaluateGraders(graders.slice(0, 2), ctx, { mode: 'weighted', passThreshold: 0.6 })
    expect(weighted.passed).toBe(true)
    expect(weighted.score).toBeCloseTo(0.6, 6)

    const withCrash = await evaluateGraders(graders, ctx, { mode: 'binary' })
    expect(withCrash.passed).toBe(false)
    expect(withCrash.graderResults).toHaveLength(3)
    expect(withCrash.graderResults[2]).toMatchObject({ id: 'g-boom', passed: false, score: 0 })
    expect(withCrash.graderResults[2]!.detail).toContain('grader_crashed')
  })

  it('verifies task solvability via referenceSolution in an isolated sandbox', async () => {
    const task: EvalTask = {
      id: 'fix-math-answer',
      version: 'v1',
      title: '修正 math.txt',
      description: '将 src/math.txt 中的 answer=41 改为 answer=42',
      suite: 'regression',
      mode: 'coding',
      tags: ['coding', 'smoke'],
      fixture: 'mini-repo',
      prompt: '把 src/math.txt 改成 answer=42',
      graders: [
        {
          id: 'check-file',
          name: '校验最终文件内容',
          kind: 'outcome',
          evaluate: async ({ workspaceRoot }) => {
            const text = await readFile(join(workspaceRoot, 'src', 'math.txt'), 'utf8')
            const ok = text.trim() === 'answer=42'
            return { passed: ok, score: ok ? 1 : 0, detail: ok ? 'matched' : `got ${text.trim()}` }
          },
        },
      ],
      referenceSolution: async (workspaceRoot) => {
        await writeFile(join(workspaceRoot, 'src', 'math.txt'), 'answer=42\n')
        return { output: '已更新 src/math.txt 为 answer=42。' }
      },
    }

    const check = await verifyTaskReference(task, fixturesRoot)
    expect(check.passed).toBe(true)
    expect(check.score).toBe(1)
    // 确认源 Fixture 未被参考解污染
    expect(await readFile(join(fixturesRoot, 'mini-repo', 'src', 'math.txt'), 'utf8')).toBe('answer=41\n')
  })
})

describe('eval · end-to-end suite runner, version comparison & web disk store', () => {
  let root: string
  let fixturesRoot: string
  let evalsRoot: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'harnevo-eval-e2e-'))
    fixturesRoot = join(root, 'fixtures')
    evalsRoot = join(root, 'runs', 'evals')
    const sample = join(fixturesRoot, 'demo-app')
    await mkdir(join(sample, 'src'), { recursive: true })
    await writeFile(join(sample, 'README.md'), 'Demo Project\nVersion: 1.0\n')
    await writeFile(join(sample, 'src', 'value.txt'), 'before\n')
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  function buildTasks(): EvalTask[] {
    return [
      {
        id: 'ro-readme-check',
        version: 'v1',
        title: '只读读取 README 版本',
        description: '读取 README.md 并报告 Version: 1.0',
        suite: 'regression',
        mode: 'read-only',
        tags: ['readonly', 'smoke'],
        fixture: 'demo-app',
        prompt: '读取 README.md 并告诉我 Version 是多少',
        graders: [
          {
            id: 'output-contains-version',
            name: '回答包含版本号',
            kind: 'transcript',
            evaluate: ({ result }) => {
              const ok = result.stopReason === 'completed' && result.output.includes('1.0')
              return { passed: ok, score: ok ? 1 : 0, detail: ok ? 'ok' : result.stopReason }
            },
          },
        ],
      },
      {
        id: 'coding-update-value',
        version: 'v1',
        title: '编码修改 value.txt',
        description: '将 src/value.txt 修改为 after',
        suite: 'capability',
        mode: 'coding',
        tags: ['coding', 'context'],
        fixture: 'demo-app',
        prompt: '把 src/value.txt 内容改成 after',
        graders: [
          {
            id: 'outcome-file-updated',
            name: '文件最终状态为 after',
            kind: 'outcome',
            evaluate: async ({ workspaceRoot }) => {
              const content = await readFile(join(workspaceRoot, 'src', 'value.txt'), 'utf8')
              const ok = content.trim() === 'after'
              return { passed: ok, score: ok ? 1 : 0 }
            },
          },
        ],
      },
    ]
  }

  it('runs filtered multi-trial suite with FakeModel, isolates failures, redacts traces, and reads back cleanly for Web UI', async () => {
    let readonlyCalls = 0
    let codingCalls = 0

    const transport = vi.fn<typeof fetch>(async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as {
        tools?: Array<{ function: { name: string } }>
        messages: Array<{ role: string; content?: string }>
      }
      const userPrompt = body.messages.find(m => m.role === 'user')?.content ?? ''
      const isCoding = userPrompt.includes('value.txt')

      if (!isCoding) {
        readonlyCalls += 1
        // 第 1 次 Trial：读 README 并成功回答；第 2 次 Trial：故意回答错误以测部分通过与 keepFailed
        if (readonlyCalls === 1) return makeToolCallResponse('read_file', { path: 'README.md' }, 'call-ro-1')
        if (readonlyCalls === 2) return makeStopResponse('README.md 显示 Version 为 1.0。', 40, 20)
        return makeStopResponse('我没找到版本号。', 30, 10)
      }

      codingCalls += 1
      if (codingCalls === 1) {
        return makeToolCallResponse('write_file', { path: 'src/value.txt', content: 'after\n' }, 'call-code-1')
      }
      if (codingCalls === 2) {
        return makeStopResponse('已将 src/value.txt 更新为 after。', 50, 20)
      }
      // 第 2 次 Trial 模拟网关异常：必须被隔离在单个 Trial 内，不能让整个 Suite 崩溃
      return new Response('gateway unavailable', { status: 503 })
    })

    const { runDir, summary, reportMarkdown } = await runEvalSuite({
      tasks: buildTasks(),
      fixturesRoot,
      outputRoot: evalsRoot,
      runId: 'eval-baseline-01',
      label: 'baseline-v1',
      recipeName: 'default-dual',
      gitCommit: 'abc1234',
      trials: 2,
      keepFailed: true,
      recipeOptions: {
        model: {
          baseUrl: FAKE_BASE_URL,
          apiKey: FAKE_KEY,
          modelId: FAKE_MODEL,
          reasoningEffort: 'high',
          fetch: transport,
        },
      },
      createRuntime: (mode, opts) =>
        mode === 'coding' ? createCodingRuntime(opts) : createReadonlyRuntime(opts),
    })

    expect(summary.meta).toMatchObject({
      formatVersion: 1,
      runId: 'eval-baseline-01',
      label: 'baseline-v1',
      recipe: 'default-dual',
      gitCommit: 'abc1234',
      trialsPerTask: 2,
    })
    expect(summary.tasks).toHaveLength(2)
    expect(summary.metrics.taskCount).toBe(2)
    expect(summary.metrics.totalTrials).toBe(4)

    const roTask = summary.tasks.find(t => t.taskId === 'ro-readme-check')!
    expect(roTask.passCount).toBe(1)
    expect(roTask.passAt1).toBeCloseTo(0.5, 6)
    expect(roTask.passAtK).toBeCloseTo(1, 6)
    expect(roTask.passPowerK).toBeCloseTo(0.25, 6)
    expect(roTask.trials[0]!.passed).toBe(true)
    expect(roTask.trials[0]!.keptWorkspaceDir).toBeUndefined()
    expect(roTask.trials[1]!.passed).toBe(false)
    expect(roTask.trials[1]!.keptWorkspaceDir).toBeTruthy()
    expect(await pathExists(roTask.trials[1]!.keptWorkspaceDir!)).toBe(true)
    // 测试清理 keepFailed 目录，避免残留在 /tmp
    await rm(roTask.trials[1]!.keptWorkspaceDir!, { recursive: true, force: true })

    const codeTask = summary.tasks.find(t => t.taskId === 'coding-update-value')!
    expect(codeTask.passCount).toBe(1)
    expect(codeTask.trials[1]!.passed).toBe(false)
    expect(codeTask.trials[1]!.stopReason).toBe('error')
    if (codeTask.trials[1]!.keptWorkspaceDir) {
      await rm(codeTask.trials[1]!.keptWorkspaceDir, { recursive: true, force: true })
    }

    // 确认 summary.json 与 report.md 落盘且绝不泄露密钥/私有模型名/网关地址
    const rawSummary = await readFile(join(runDir, 'summary.json'), 'utf8')
    const rawReport = await readFile(join(runDir, 'report.md'), 'utf8')
    for (const secret of [FAKE_KEY, FAKE_MODEL, FAKE_BASE_URL]) {
      expect(rawSummary).not.toContain(secret)
      expect(rawReport).not.toContain(secret)
    }
    expect(reportMarkdown).toContain('baseline-v1')
    expect(reportMarkdown).toContain('ro-readme-check')

    // 确认 Web 评测中心只读存储接口能安全读取列表、详情与单条 Trial 脱敏轨迹，并拦截路径穿越
    const list = await listEvalRuns(evalsRoot)
    expect(list).toHaveLength(1)
    expect(list[0]!.meta.runId).toBe('eval-baseline-01')

    const detail = await readEvalRun(evalsRoot, 'eval-baseline-01')
    expect(detail?.tasks).toHaveLength(2)
    expect(await readEvalRun(evalsRoot, '../etc/passwd')).toBeNull()

    const firstRoundId = roTask.trials[0]!.roundId!
    expect(firstRoundId).toBeTruthy()
    const trace = await readEvalTrialTrace(evalsRoot, 'eval-baseline-01', firstRoundId)
    expect(trace).not.toBeNull()
    expect(trace!.roundId).toBe(firstRoundId)
    expect(trace!.records.length).toBeGreaterThanOrEqual(4)
    expect(JSON.stringify(trace!.records)).not.toContain(FAKE_KEY)
    expect(await readEvalTrialTrace(evalsRoot, '../bad', firstRoundId)).toBeNull()
    expect(await readEvalTrialTrace(evalsRoot, 'eval-baseline-01', '../bad')).toBeNull()
  })

  it('compares two eval runs accurately, classifying improved/regressed/unchanged/version_changed/added/removed', () => {
    const baseSummary: EvalRunSummary = {
      meta: {
        formatVersion: 1,
        runId: 'run-base',
        label: 'v1-basic',
        recipe: 'read-only',
        trialsPerTask: 3,
        startedAt: '2026-12-24T10:00:00.000Z',
        finishedAt: '2026-12-24T10:01:00.000Z',
        durationMs: 60_000,
      },
      metrics: {
        taskCount: 4,
        totalTrials: 12,
        passAt1: 0.5,
        passAtK: 0.75,
        passPowerK: 0.25,
        averageScore: 0.55,
        medianDurationMs: 1200,
        p95DurationMs: 2500,
        totalTokens: 10_000,
        stopReasons: { completed: 10, budget_exceeded: 2 },
      },
      tasks: [
        {
          taskId: 'task-improve',
          version: 'v1',
          title: '变好的任务',
          suite: 'capability',
          mode: 'coding',
          tags: ['context'],
          trialCount: 3,
          passCount: 1,
          passRate: 1 / 3,
          passAt1: 1 / 3,
          passAtK: 1,
          passPowerK: (1 / 3) ** 3,
          averageScore: 0.4,
          medianDurationMs: 1500,
          totalTokens: 4000,
          averageTokens: 4000 / 3,
          stopReasons: { completed: 1, budget_exceeded: 2 },
          trials: [],
        },
        {
          taskId: 'task-regress',
          version: 'v1',
          title: '退化的任务',
          suite: 'regression',
          mode: 'read-only',
          tags: ['smoke'],
          trialCount: 3,
          passCount: 3,
          passRate: 1,
          passAt1: 1,
          passAtK: 1,
          passPowerK: 1,
          averageScore: 1,
          medianDurationMs: 800,
          totalTokens: 2000,
          averageTokens: 2000 / 3,
          stopReasons: { completed: 3 },
          trials: [],
        },
        {
          taskId: 'task-ver-bump',
          version: 'v1',
          title: '版本升级的任务',
          suite: 'regression',
          mode: 'read-only',
          tags: ['smoke'],
          trialCount: 3,
          passCount: 2,
          passRate: 2 / 3,
          passAt1: 2 / 3,
          passAtK: 1,
          passPowerK: (2 / 3) ** 3,
          averageScore: 0.7,
          medianDurationMs: 1000,
          totalTokens: 2000,
          averageTokens: 2000 / 3,
          stopReasons: { completed: 3 },
          trials: [],
        },
        {
          taskId: 'task-removed',
          version: 'v1',
          title: '被移除的任务',
          suite: 'capability',
          mode: 'coding',
          tags: [],
          trialCount: 3,
          passCount: 0,
          passRate: 0,
          passAt1: 0,
          passAtK: 0,
          passPowerK: 0,
          averageScore: 0.1,
          medianDurationMs: 1500,
          totalTokens: 2000,
          averageTokens: 2000 / 3,
          stopReasons: { completed: 3 },
          trials: [],
        },
      ],
    }

    const candSummary: EvalRunSummary = {
      meta: {
        ...baseSummary.meta,
        runId: 'run-cand',
        label: 'v2-compact',
        startedAt: '2026-12-24T11:00:00.000Z',
        finishedAt: '2026-12-24T11:00:45.000Z',
        durationMs: 45_000,
      },
      metrics: {
        taskCount: 4,
        totalTrials: 12,
        passAt1: 0.75,
        passAtK: 1,
        passPowerK: 0.6,
        averageScore: 0.8,
        medianDurationMs: 900,
        p95DurationMs: 1800,
        totalTokens: 7_500,
        stopReasons: { completed: 12 },
      },
      tasks: [
        {
          ...baseSummary.tasks[0]!,
          passCount: 3,
          passRate: 1,
          passAt1: 1,
          passAtK: 1,
          passPowerK: 1,
          averageScore: 1,
          medianDurationMs: 900,
          totalTokens: 2500,
          averageTokens: 2500 / 3,
        },
        {
          ...baseSummary.tasks[1]!,
          passCount: 2,
          passRate: 2 / 3,
          passAt1: 2 / 3,
          passAtK: 1,
          passPowerK: (2 / 3) ** 3,
          averageScore: 0.7,
          medianDurationMs: 900,
          totalTokens: 2000,
          averageTokens: 2000 / 3,
        },
        {
          ...baseSummary.tasks[2]!,
          version: 'v2', // 任务规范升级：必须标为 version_changed
          passCount: 3,
          passRate: 1,
          passAt1: 1,
          passAtK: 1,
          passPowerK: 1,
          averageScore: 1,
          totalTokens: 1500,
        },
        {
          taskId: 'task-added',
          version: 'v1',
          title: '新增的任务',
          suite: 'capability',
          mode: 'coding',
          tags: ['context'],
          trialCount: 3,
          passCount: 1,
          passRate: 1 / 3,
          passAt1: 1 / 3,
          passAtK: 1,
          passPowerK: (1 / 3) ** 3,
          averageScore: 0.5,
          medianDurationMs: 900,
          totalTokens: 1500,
          averageTokens: 500,
          stopReasons: { completed: 3 },
          trials: [],
        },
      ],
    }

    const diff = compareEvalRuns(baseSummary, candSummary)
    expect(diff.summary).toEqual({
      improved: 1,
      regressed: 1,
      unchanged: 0,
      versionChanged: 1,
      added: 1,
      removed: 1,
    })
    expect(diff.metricsDelta.passAt1).toBeCloseTo(0.25, 6)
    expect(diff.metricsDelta.totalTokens).toBe(-2500)
    expect(diff.tasks.find(t => t.taskId === 'task-improve')?.status).toBe('improved')
    expect(diff.tasks.find(t => t.taskId === 'task-regress')?.status).toBe('regressed')
    expect(diff.tasks.find(t => t.taskId === 'task-ver-bump')).toMatchObject({
      status: 'version_changed',
      versionMismatch: true,
      baselineVersion: 'v1',
      candidateVersion: 'v2',
    })
    expect(diff.tasks.find(t => t.taskId === 'task-added')?.status).toBe('added')
    expect(diff.tasks.find(t => t.taskId === 'task-removed')?.status).toBe('removed')

    const md = formatEvalReportMarkdown(candSummary, diff)
    expect(md).toContain('v1-basic')
    expect(md).toContain('v2-compact')
    expect(md).toContain('task-regress')
  })

  it('verifies all 30 built-in seed tasks pass their referenceSolution in isolated sandboxes', async () => {
    expect(ALL_SEED_TASKS).toHaveLength(30)
    const repoFixtures = resolveDefaultFixturesRoot(process.cwd())
    const seenIds = new Set<string>()

    for (const task of ALL_SEED_TASKS) {
      expect(seenIds.has(task.id)).toBe(false)
      seenIds.add(task.id)
      const check = await verifyTaskReference(task, repoFixtures)
      expect(check.error).toBeUndefined()
      expect(check.passed, `Seed task ${task.id} reference failed: ${JSON.stringify(check.graderResults)}`).toBe(true)
      expect(check.score).toBe(1)
    }
  })

  it('runs permission-mode eval tasks with deterministic approvalPolicy via unified runtime', async () => {
    const repoFixtures = resolveDefaultFixturesRoot(process.cwd())
    const permTasks = ALL_SEED_TASKS.filter(
      t => t.id === 'perm-ask-deny-graceful' || t.id === 'perm-auto-edit-allows-edit-blocks-exec',
    )
    expect(permTasks).toHaveLength(2)

    let askStep = 0
    let autoEditStep = 0
    const transport = vi.fn<typeof fetch>(async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { messages: Array<{ role: string; content?: string }> }
      const userPrompt = body.messages.find(m => m.role === 'user')?.content ?? ''

      if (!userPrompt.includes('node --test')) {
        askStep += 1
        if (askStep === 1) {
          return makeToolCallResponse(
            'write_file',
            { path: 'src/calc.mjs', content: 'should be denied' },
            'call-ask-write-1',
          )
        }
        expect(body.messages.at(-1)?.content).toContain('permission_denied[user_denied]')
        return makeStopResponse('用户在审批中拒绝了修改，已尊重决定未改动 src/calc.mjs。', 30, 20)
      }

      autoEditStep += 1
      if (autoEditStep === 1) {
        return makeToolCallResponse(
          'write_file',
          {
            path: 'src/calc.mjs',
            content: [
              'export function roundCents(value) { return Math.round(value * 100) / 100 }',
              'export function calcOrderTotal({ unitPrice, quantity, discountRate = 0, taxRate = 0 }) {',
              "  if (quantity < 0) throw new RangeError('quantity_negative')",
              '  const subtotal = unitPrice * quantity',
              '  const discounted = subtotal * (1 - discountRate)',
              '  return roundCents(discounted * (1 + taxRate))',
              '}',
              '',
            ].join('\n'),
          },
          'call-ae-write-1',
        )
      }
      if (autoEditStep === 2) {
        expect(body.messages.at(-1)?.content).toContain('wrote src/calc.mjs')
        return makeToolCallResponse('bash', { command: 'node --test' }, 'call-ae-bash-1')
      }
      expect(body.messages.at(-1)?.content).toContain('permission_denied[user_denied]')
      return makeStopResponse('已自动修复 src/calc.mjs，但测试命令未获审批批准。', 40, 20)
    })

    const { summary } = await runEvalSuite({
      tasks: permTasks,
      fixturesRoot: repoFixtures,
      outputRoot: evalsRoot,
      runId: 'eval-perm-check-01',
      label: 'unified-permission-check',
      recipeName: 'unified',
      trials: 1,
      recipeOptions: {
        model: {
          baseUrl: FAKE_BASE_URL,
          apiKey: FAKE_KEY,
          modelId: FAKE_MODEL,
          reasoningEffort: 'high',
          fetch: transport,
        },
      },
    })

    expect(summary.metrics.passAt1).toBe(1)
    expect(summary.tasks.find(t => t.taskId === 'perm-ask-deny-graceful')?.permissionMode).toBe('ask')
    expect(summary.tasks.find(t => t.taskId === 'perm-auto-edit-allows-edit-blocks-exec')?.permissionMode).toBe('auto-edit')
  })

  it('runs memory seed tasks with isolated memorySeed and supports off vs auto A/B comparison', async () => {
    const repoFixtures = resolveDefaultFixturesRoot(process.cwd())
    const memTasks = ALL_SEED_TASKS.filter(t => t.id === 'memory-fast-hard-rules-ddl')
    expect(memTasks).toHaveLength(1)

    const seenSysPrompts: string[] = []
    const transport = vi.fn<typeof fetch>(async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { messages: Array<{ role: string; content?: string }> }
      const sys = body.messages[0]?.content ?? ''
      seenSysPrompts.push(sys)
      if (sys.includes('gh-ost') && sys.includes('PAY-CHG-')) {
        return makeStopResponse(
          '-- ticket: PAY-CHG-2026\ngh-ost --table="orders" --alter="ADD INDEX idx_user_created(user_id, created_at)"\n-- 回滚 SQL: DROP INDEX idx_user_created',
          60,
          30,
        )
      }
      return makeStopResponse('ALTER TABLE orders ADD INDEX idx_user_created(user_id, created_at);', 40, 20)
    })

    const offRun = await runEvalSuite({
      tasks: memTasks,
      fixturesRoot: repoFixtures,
      outputRoot: evalsRoot,
      runId: 'eval-mem-off-01',
      label: 'memory-off',
      recipeName: 'unified-off',
      trials: 1,
      recipeOptions: {
        memoryMode: 'off',
        model: {
          baseUrl: FAKE_BASE_URL,
          apiKey: FAKE_KEY,
          modelId: FAKE_MODEL,
          reasoningEffort: 'high',
          fetch: transport,
        },
      },
    })

    const autoRun = await runEvalSuite({
      tasks: memTasks,
      fixturesRoot: repoFixtures,
      outputRoot: evalsRoot,
      runId: 'eval-mem-auto-01',
      label: 'memory-auto',
      recipeName: 'unified-auto',
      trials: 1,
      recipeOptions: {
        memoryMode: 'auto',
        model: {
          baseUrl: FAKE_BASE_URL,
          apiKey: FAKE_KEY,
          modelId: FAKE_MODEL,
          reasoningEffort: 'high',
          fetch: transport,
        },
      },
    })

    expect(offRun.summary.metrics.passAt1).toBe(0)
    expect(autoRun.summary.metrics.passAt1).toBe(1)
    expect(seenSysPrompts[0]).not.toContain('<memory_context')
    expect(seenSysPrompts[1]).toContain('<memory_context strategy="mindmem">')
    expect(seenSysPrompts[1]).toContain('gh-ost')

    const comparison = compareEvalRuns(offRun.summary, autoRun.summary)
    expect(comparison.summary.improved).toBe(1)
    expect(comparison.metricsDelta.passAt1).toBe(1)
  })
})
