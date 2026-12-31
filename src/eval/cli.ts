/**
 * Harnevo 评测命令行入口（`pnpm eval`）。
 *
 * 职责：支持列出任务、校验全部参考解（零费用）、按 suite/tag/task 筛选运行真实模型评测、
 * 打印预算提醒、落盘 `runs/evals/<runId>/` 产物，并支持与历史基线对比输出 Markdown 报告。
 * 边界与依赖方向：仅依赖 `src/eval/` 公开导出与 Node 标准库；不修改内核或用户态 `harnevo` CLI。
 */

import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import type { ContextStrategy } from '../plugins/context-managed/index.js'
import { normalizeMemoryMode, type MemoryMode } from '../plugins/memory-mindmem/index.js'
import { loadReadonlyConfig } from '../recipes/read-only/index.js'
import {
  ALL_SEED_TASKS,
  compareEvalRuns,
  filterEvalTasks,
  formatEvalReportMarkdown,
  listEvalRuns,
  readEvalRun,
  resolveDefaultFixturesRoot,
  runEvalSuite,
  verifyTaskReference,
  type EvalSuiteKind,
} from './index.js'

interface CliArgs {
  readonly help: boolean
  readonly list: boolean
  readonly verifyRefs: boolean
  readonly dryRun: boolean
  readonly keepFailed: boolean
  readonly suite?: EvalSuiteKind
  readonly tags: string[]
  readonly taskIds: string[]
  readonly label?: string
  readonly recipeName: string
  readonly contextStrategy?: ContextStrategy
  readonly memoryMode?: MemoryMode
  readonly trials: number
  readonly compare?: string
  readonly workspaceRoot: string
  readonly outputRoot?: string
}

function printHelp(): void {
  console.log(`Harnevo 评测命令行（pnpm eval）

用法：
  pnpm eval --list                                   列出全部内置种子任务
  pnpm eval --verify-refs                            在隔离沙盒中运行全部参考解校验 Grader（零模型费用）
  pnpm eval --dry-run [筛选参数]                     预览即将运行的任务数、Trial 数与费用提示
  pnpm eval --label baseline-v1 --trials 1           执行真实模型评测并写入 runs/evals/<runId>/
  pnpm eval --tag context --label ctx-exp --compare <baselineRunId>
                                                     仅跑 context 标签并与基线运行生成差异对比

参数：
  --suite <regression|capability>   按套件分层筛选
  --tag <tag>                       按标签筛选（可重复传入）
  --task <taskId>                   按任务 ID 筛选（可重复传入）
  --label <name>                    本次运行的人类可读版本/实验标签（在 Web 评测中心醒目展示）
  --recipe <name>                   记录在元信息中的 Recipe 名称（默认 default）
  --context <managed|basic>         指定被测上下文策略（默认 managed；设为 basic 可做 A/B 对照）
  --memory <off|fast|auto|mind>     指定被测长期记忆模式（覆盖任务默认档位，便于 off/fast/auto/mind A/B 对照）
  --trials <n>                      每题运行次数 k（默认 1）
  --compare <runId>                 与 runs/evals/<runId> 做跨版本对比
  --keep-failed                     保留失败 Trial 的隔离沙盒目录以便排障
  --workspace <dir>                 工作区根目录（默认当前目录）
  --output <dir>                    评测产物目录（默认 <workspace>/runs/evals）
  --help                            显示帮助`)
}

function parseCliArgs(argv: readonly string[]): CliArgs {
  let help = false
  let list = false
  let verifyRefs = false
  let dryRun = false
  let keepFailed = false
  let suite: EvalSuiteKind | undefined
  const tags: string[] = []
  const taskIds: string[] = []
  let label: string | undefined
  let recipeName = 'default'
  let contextStrategy: ContextStrategy | undefined
  let memoryMode: MemoryMode | undefined
  let trials = 1
  let compare: string | undefined
  let workspaceRoot = process.cwd()
  let outputRoot: string | undefined

  const takeValue = (flag: string, idx: number): string => {
    const val = argv[idx + 1]
    if (!val || val.startsWith('--')) throw new Error(`参数 ${flag} 缺少取值`)
    return val
  }

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!
    if (arg === '--') continue
    if (arg === '--help' || arg === '-h') help = true
    else if (arg === '--list') list = true
    else if (arg === '--verify-refs') verifyRefs = true
    else if (arg === '--dry-run') dryRun = true
    else if (arg === '--keep-failed') keepFailed = true
    else if (arg === '--suite') {
      const val = takeValue(arg, i)
      i += 1
      if (val !== 'regression' && val !== 'capability') {
        throw new Error(`非法 --suite 值 "${val}"，仅支持 regression 或 capability`)
      }
      suite = val
    } else if (arg === '--tag') {
      tags.push(takeValue(arg, i))
      i += 1
    } else if (arg === '--task') {
      taskIds.push(takeValue(arg, i))
      i += 1
    } else if (arg === '--label') {
      label = takeValue(arg, i)
      i += 1
    } else if (arg === '--recipe') {
      recipeName = takeValue(arg, i)
      i += 1
    } else if (arg === '--context') {
      const val = takeValue(arg, i)
      i += 1
      if (val !== 'managed' && val !== 'basic') {
        throw new Error(`非法 --context 值 "${val}"，仅支持 managed 或 basic`)
      }
      contextStrategy = val
    } else if (arg === '--memory') {
      const val = takeValue(arg, i)
      i += 1
      const parsed = normalizeMemoryMode(val)
      if (!parsed) {
        throw new Error(`非法 --memory 值 "${val}"，仅支持 off、fast、auto 或 mind`)
      }
      memoryMode = parsed
    } else if (arg === '--trials') {
      const raw = takeValue(arg, i)
      i += 1
      const parsed = Number(raw)
      if (!Number.isSafeInteger(parsed) || parsed < 1) {
        throw new Error(`非法 --trials 值 "${raw}"，必须为正整数`)
      }
      trials = parsed
    } else if (arg === '--compare') {
      compare = takeValue(arg, i)
      i += 1
    } else if (arg === '--workspace') {
      workspaceRoot = takeValue(arg, i)
      i += 1
    } else if (arg === '--output') {
      outputRoot = takeValue(arg, i)
      i += 1
    } else {
      throw new Error(`未知参数：${arg}（使用 --help 查看用法）`)
    }
  }

  return {
    help,
    list,
    verifyRefs,
    dryRun,
    keepFailed,
    ...(suite ? { suite } : {}),
    tags,
    taskIds,
    ...(label ? { label } : {}),
    recipeName,
    ...(contextStrategy ? { contextStrategy } : {}),
    ...(memoryMode ? { memoryMode } : {}),
    trials,
    ...(compare ? { compare } : {}),
    workspaceRoot: resolve(workspaceRoot),
    ...(outputRoot ? { outputRoot: resolve(outputRoot) } : {}),
  }
}

function readGitShortCommit(cwd: string): string | undefined {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || undefined
  } catch {
    return undefined
  }
}

async function main(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2))
  if (args.help) {
    printHelp()
    return
  }

  const filters =
    args.suite || args.tags.length || args.taskIds.length
      ? {
          ...(args.suite ? { suite: args.suite } : {}),
          ...(args.tags.length ? { tags: args.tags } : {}),
          ...(args.taskIds.length ? { taskIds: args.taskIds } : {}),
        }
      : undefined

  const selected = filterEvalTasks(ALL_SEED_TASKS, filters)
  const fixturesRoot = resolveDefaultFixturesRoot(args.workspaceRoot)
  const outputRoot = args.outputRoot ?? join(args.workspaceRoot, 'runs', 'evals')

  if (args.list) {
    console.log(`共匹配 ${selected.length} 道评测任务：\n`)
    for (const task of selected) {
      const permLabel = task.permissionMode ?? (task.mode === 'coding' ? 'full-auto' : 'ask')
      console.log(
        `- ${task.id} (${task.version}) [${task.suite}/${permLabel}] tags=${task.tags.join(',')} — ${task.title}`,
      )
    }
    const existing = await listEvalRuns(outputRoot)
    if (existing.length > 0) {
      console.log(`\n本地已有 ${existing.length} 次历史评测记录（可在 Web 工作台「评测中心」查看）：`)
      for (const item of existing.slice(0, 5)) {
        console.log(
          `  · ${item.meta.runId} | label=${item.meta.label} | pass@1=${(item.metrics.passAt1 * 100).toFixed(1)}% | score=${(item.metrics.averageScore * 100).toFixed(1)}%`,
        )
      }
    }
    return
  }

  if (args.verifyRefs) {
    console.log(`正在隔离沙盒中校验 ${selected.length} 道任务的参考解与 Grader（零模型费用）…\n`)
    let failures = 0
    for (const task of selected) {
      const res = await verifyTaskReference(task, fixturesRoot)
      const icon = res.passed ? 'PASS' : 'FAIL'
      console.log(`[${icon}] ${task.id} (${task.version}) score=${(res.score * 100).toFixed(1)}%${res.error ? ` error=${res.error}` : ''}`)
      if (!res.passed) {
        failures += 1
        for (const g of res.graderResults.filter(item => !item.passed)) {
          console.log(`       - ${g.id}: ${g.detail ?? 'failed'}`)
        }
      }
    }
    if (failures > 0) {
      process.exitCode = 1
      console.error(`\n参考解校验失败：${failures}/${selected.length} 道任务未通过。`)
    } else {
      console.log(`\n全部 ${selected.length} 道任务参考解与 Grader 校验通过。`)
    }
    return
  }

  if (selected.length === 0) {
    console.error('没有任务匹配当前筛选条件，请使用 --list 查看可用任务。')
    process.exitCode = 1
    return
  }

  const totalTrials = selected.length * args.trials
  console.log(
    `[Harnevo Eval] 计划执行 ${selected.length} 道任务 × ${args.trials} trials = ${totalTrials} 次真实模型运行（将消耗本机 .env 配置的模型用量）`,
  )
  console.log(`  Label: ${args.label ?? args.recipeName} · Recipe: ${args.recipeName} · Output: ${outputRoot}`)
  if (args.dryRun) {
    for (const task of selected) {
      console.log(`  - ${task.id} (${task.version}) [${task.suite}/${task.mode}]`)
    }
    console.log('\n(--dry-run 模式：未发起真实模型请求)')
    return
  }

  const baselineSummary = args.compare ? await readEvalRun(outputRoot, args.compare) : null
  if (args.compare && !baselineSummary) {
    throw new Error(`未找到基线评测记录 "${args.compare}"（目录：${outputRoot}）`)
  }

  // Why: 每个 Trial 在临时隔离沙盒目录运行，沙盒内严禁拷贝真实 .env；
  // 因此在评测启动前从真实工作区加载模型配置并仅在内存中注入，避免各 Trial 去临时目录找 .env 失败。
  const workspaceConfig = await loadReadonlyConfig(args.workspaceRoot)

  const controller = new AbortController()
  const onSigInt = () => {
    console.error('\n收到中断信号，正在停止剩余 Trial…')
    controller.abort()
  }
  process.once('SIGINT', onSigInt)

  try {
    const gitCommit = readGitShortCommit(args.workspaceRoot)
    const { runDir, summary } = await runEvalSuite({
      tasks: selected,
      fixturesRoot,
      outputRoot,
      label: args.label ?? args.recipeName,
      recipeName: args.recipeName,
      ...(gitCommit ? { gitCommit } : {}),
      trials: args.trials,
      keepFailed: args.keepFailed,
      ...(filters ? { filters } : {}),
      recipeOptions: {
        model: workspaceConfig.model,
        ...(args.contextStrategy ? { contextStrategy: args.contextStrategy } : {}),
        ...(args.memoryMode ? { memoryMode: args.memoryMode } : {}),
        ...(workspaceConfig.thinking ? { thinking: workspaceConfig.thinking } : {}),
      },
      signal: controller.signal,
      onProgress: (ev) => {
        if (ev.type === 'trial_started') {
          console.log(`→ [${ev.taskId}] trial ${ev.trialIndex}/${ev.trialsTotal} ...`)
        } else {
          const r = ev.trialResult
          const status = r.passed ? 'PASS' : 'FAIL'
          console.log(
            `  [${status}] ${ev.taskId}#${r.trialIndex} score=${(r.score * 100).toFixed(0)}% stop=${r.stopReason} ${r.durationMs}ms${r.error ? ` err=${r.error}` : ''}`,
          )
        }
      },
    })

    const comparison = baselineSummary ? compareEvalRuns(baselineSummary, summary) : undefined
    const md = formatEvalReportMarkdown(summary, comparison)
    console.log('\n' + md)
    console.log(`产物已保存至：${runDir}`)
    console.log('提示：启动 `harnevo` 后可在本地网页顶部菜单「评测中心」可视化查看结果、对比版本与回放轨迹。')
  } finally {
    process.off('SIGINT', onSigInt)
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
