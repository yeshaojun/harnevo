/**
 * Harnevo 评测 Harness 唯一公开出口（Slice E1-B 实现）。
 *
 * 职责：暴露评测领域类型、非确定性指标计算（pass@k / pass^k）、隔离沙盒准备、
 * Grader 组合评分与常用确定性评分器工厂、参考解自检、套件运行、跨版本对比、
 * 以及面向本地 Web 评测中心的只读磁盘读取接口。
 * 边界与依赖方向：严禁修改内核与默认 Recipe 行为；仅依赖 `kernel`、`recipes/*` 公开出口与 Node 标准库。
 */

export type {
  EvalApprovalPolicy,
  EvalAssertionResult,
  EvalComparison,
  EvalGrader,
  EvalGraderContext,
  EvalGraderKind,
  EvalGraderOutput,
  EvalGraderResult,
  EvalProgressEvent,
  EvalReferenceCheckResult,
  EvalReferenceOutcome,
  EvalRunListItem,
  EvalRunMeta,
  EvalRunMetrics,
  EvalRunOptions,
  EvalRunSummary,
  EvalRuntimeFactory,
  EvalScoringConfig,
  EvalScoringMode,
  EvalSuiteKind,
  EvalTask,
  EvalTaskComparison,
  EvalTaskDeltaStatus,
  EvalTaskFilter,
  EvalTaskSummary,
  EvalTrialResult,
  EvalTrialTracePayload,
  TrialSandbox,
} from './types.js'

export { compareEvalRuns, formatEvalReportMarkdown } from './compare.js'
export {
  createCommandGrader,
  createEfficiencyGrader,
  createFileContentGrader,
  createNoLeakGrader,
  createOutputMatchGrader,
  createStopReasonGrader,
  createToolPolicyGrader,
  createUnchangedFilesGrader,
  evaluateGraders,
} from './graders.js'
export { computePassAtK, computePassPowerK, computePercentile, summarizeRunMetrics, summarizeTaskTrials } from './metrics.js'
export { createEvalApprovalHandler, filterEvalTasks, runEvalSuite, verifyTaskReference } from './runner.js'
export { prepareTrialSandbox } from './sandbox.js'
export { listEvalRuns, readEvalRun, readEvalTrialTrace } from './store.js'
export { ALL_SEED_TASKS, resolveDefaultFixturesRoot } from './tasks/index.js'
