/**
 * Harnevo 评测 Harness 核心领域契约（Slice E1-A）。
 *
 * 职责：定义任务规范、Grader 评分协议、沙盒隔离接口、多次 Trial 聚合统计（pass@k / pass^k）、
 * 跨版本对比结构与面向本地 Web 评测中心的脱敏持久化格式（formatVersion: 1）。
 * 边界与依赖方向：仅依赖 `kernel` 与 `recipes/read-only` 的公开类型出口；不依赖 `src/web`、具体模型 SDK 或底层插件内部实现。
 */

import type {
  LoopBudget,
  LoopResult,
  LoopTraceRecord,
  Message,
  ModelUsage,
  StopReason,
  ThinkingMode,
} from '../kernel/index.js'
import type { EpisodicTurn } from '../plugins/memory-core/index.js'
import type { MemoryMode, MindMemoryState } from '../plugins/memory-mindmem/index.js'
import type { PermissionMode } from '../plugins/permission/index.js'
import type { HarnessMode, UnifiedRecipeOptions, UnifiedRuntime } from '../recipes/unified/index.js'

/** 评测套件分层：regression 为接近 100% 通过的防退化基线，capability 为待攻克的能力爬坡集。 */
export type EvalSuiteKind = 'regression' | 'capability'

/** 评测中可确定性复现的模拟审批策略；省略时不注入审批器（验证无交互 Fail-Closed 行为）。 */
export type EvalApprovalPolicy =
  | 'deny_all'
  | 'allow_once_all'
  | 'allow_session_all'
  | 'slow_allow_once'
  | 'allow_write_deny_exec'
  | 'deny_write_allow_exec'

/** 单任务多 Grader 综合判定策略：binary 要求全部通过，weighted 要求加权总分达到阈值。 */
export type EvalScoringMode = 'binary' | 'weighted'

/** Grader 评分维度：区分环境最终结果（Outcome）、过程轨迹约束（Transcript）与混合判定。 */
export type EvalGraderKind = 'outcome' | 'transcript' | 'hybrid'

/** 单个 Grader 内部的细分断言结果，供终端与 Web 评测中心逐项展示。 */
export interface EvalAssertionResult {
  /** 断言名称。 */
  readonly name: string
  /** 是否通过。 */
  readonly passed: boolean
  /** 可选说明（例如实际值与预期值差异；不得包含密钥或敏感凭证）。 */
  readonly detail?: string
}

/** 传给 Grader 的完整只读上下文：包含隔离后的工作区目录、运行结果与脱敏轨迹。 */
export interface EvalGraderContext {
  /** 当前正在评分的任务定义。 */
  readonly task: EvalTask
  /** 本次 Trial 独占的隔离工作区路径（尚未清理，可用于检验真实文件改动或运行单测）。 */
  readonly workspaceRoot: string
  /** 本次运行的内核返回结果。 */
  readonly result: LoopResult
  /** 本次运行落盘且已脱敏的完整轨迹记录（按 seq 升序）。 */
  readonly records: readonly LoopTraceRecord[]
}

/** Grader 评估函数返回的核心打分结构。 */
export interface EvalGraderOutput {
  /** 该 Grader 是否判定通过。 */
  readonly passed: boolean
  /** 归一化得分，必须在 [0, 1] 区间内，支持 Partial Credit。 */
  readonly score: number
  /** 简洁可读的判定说明。 */
  readonly detail?: string
  /** 可选的子断言明细列表。 */
  readonly assertions?: readonly EvalAssertionResult[]
}

/** 持久化与报告中使用的完整 Grader 结果。 */
export interface EvalGraderResult extends EvalGraderOutput {
  /** Grader 稳定标识。 */
  readonly id: string
  /** 展示名称。 */
  readonly name: string
  /** 评分维度。 */
  readonly kind: EvalGraderKind
  /** 参与加权计算的正权重。 */
  readonly weight: number
}

/** 单个可组合 Grader 定义；支持同步确定性评分与异步扩展（如后续 LLM-as-Judge）。 */
export interface EvalGrader {
  /** 任务内唯一的 Grader 标识。 */
  readonly id: string
  /** 可读名称。 */
  readonly name: string
  /** 评分维度（outcome / transcript / hybrid）。 */
  readonly kind: EvalGraderKind
  /** 加权系数，默认 1，须为正有限数。 */
  readonly weight?: number
  /** 执行评分逻辑；抛出异常时由外层 Runner 隔离并记为当前 Grader 失败。 */
  evaluate(ctx: EvalGraderContext): Promise<EvalGraderOutput> | EvalGraderOutput
}

/** 任务计分配置。 */
export interface EvalScoringConfig {
  /** 判定模式，默认 binary。 */
  readonly mode: EvalScoringMode
  /** weighted 模式下的通过阈值（0..1，默认 0.8）。 */
  readonly passThreshold?: number
}

/** 参考解执行结果：用于在无真实模型时验证题目可解且 Grader 配置无误。 */
export interface EvalReferenceOutcome {
  /** 参考解的模拟最终回答文本。 */
  readonly output: string
  /** 可选的模拟结束原因，默认 completed。 */
  readonly stopReason?: StopReason
  /** 可选的模拟用量。 */
  readonly usage?: ModelUsage
  /** 可选的模拟脱敏轨迹记录。 */
  readonly records?: readonly LoopTraceRecord[]
}

/** 单道评测任务可预置的隔离项目记忆夹具（Trial 独占临时目录写入，互不污染）。 */
export interface EvalMemorySeed {
  readonly episodes: readonly EpisodicTurn[]
  readonly state: MindMemoryState
}

/** 单道评测任务声明（支持版本号、套件分层与标签演进）。 */
export interface EvalTask {
  /** 稳定任务标识（仅限小写字母、数字、连字符与下划线，2–64 字符）。 */
  readonly id: string
  /** 任务规范版本号（例如 v1、v2）；修改判定标准时必须递增以提示历史不可直接横比。 */
  readonly version: string
  /** 简短中文标题。 */
  readonly title: string
  /** 清晰无歧义的任务背景与验收说明。 */
  readonly description: string
  /** 所属套件分层（regression / capability）。 */
  readonly suite: EvalSuiteKind
  /** 运行所需兼容 Harness 模式（read-only / coding）。 */
  readonly mode: HarnessMode
  /** 可选显式权限档位（read-only / ask / auto-edit / full-auto）；省略时按 mode 自动映射。 */
  readonly permissionMode?: PermissionMode
  /** 可选模拟审批策略（用于 ask / auto-edit 场景的确定性评测）；省略时走无交互 Fail-Closed。 */
  readonly approvalPolicy?: EvalApprovalPolicy
  /** 可选任务默认记忆运行档位（例如 memory 专项题默认 auto；命令行显式传 --memory 时可覆盖做 A/B 对比）。 */
  readonly memoryMode?: MemoryMode
  /** 可选预置隔离项目记忆夹具（包含脱敏情节库与已巩固状态槽，用于验证快路径/Mind 溯源/时效与防过拟合）。 */
  readonly memorySeed?: EvalMemorySeed
  /** 领域与特性标签（例如 context、coding、safety、memory、smoke），支持按标签过滤执行。 */
  readonly tags: readonly string[]
  /** 靶机目录相对名称（位于 fixturesRoot 下）；每个 Trial 深拷贝至独立临时目录并剔除 .git。 */
  readonly fixture: string
  /** 发给被测 Agent 的真实用户输入。 */
  readonly prompt: string
  /** 可选的前置多轮对话历史（用于多轮追问或上下文保真评测）。 */
  readonly initialMessages?: readonly Message[]
  /** 可选的单任务预算覆盖（例如构造紧预算压力题）。 */
  readonly budget?: Partial<LoopBudget>
  /** 可选计分配置，默认 binary。 */
  readonly scoring?: EvalScoringConfig
  /** 组合 Grader 列表（至少包含 1 个 Grader）。 */
  readonly graders: readonly EvalGrader[]
  /** 可选参考解函数：在隔离沙盒中直接落地标准答案并产出参考结果，供 verifyTaskReference 自检。 */
  readonly referenceSolution?: (workspaceRoot: string) => Promise<EvalReferenceOutcome> | EvalReferenceOutcome
}

/** 单个 Trial 沙盒句柄。 */
export interface TrialSandbox {
  /** 本次 Trial 独占的隔离工作区路径。 */
  readonly workspaceRoot: string
  /** 幂等清理临时工作区目录。 */
  cleanup(): Promise<void>
}

/** 单次 Trial 的完整执行与评分记录（脱敏可持久化）。 */
export interface EvalTrialResult {
  /** 1-based 尝试序号。 */
  readonly trialIndex: number
  /** 是否通过综合判定。 */
  readonly passed: boolean
  /** 加权综合得分（0..1）。 */
  readonly score: number
  /** 内核结束原因。 */
  readonly stopReason: StopReason
  /** 稳定结束细分。 */
  readonly detail?: string
  /** 本次 Trial 总耗时（毫秒）。 */
  readonly durationMs: number
  /** 模型请求步数。 */
  readonly stepCount: number
  /** 工具执行结果次数。 */
  readonly toolCallCount: number
  /** 累计模型用量；任意一步缺失用量时省略。 */
  readonly usage?: ModelUsage
  /** 关联的稳定 Round 标识（用于跳转白盒轨迹回放）。 */
  readonly roundId?: string
  /** 落盘脱敏轨迹文件名（仅 basename，位于 <runDir>/trials/ 下）。 */
  readonly traceFile?: string
  /** 当开启 keepFailed 且该 Trial 失败时，保留的沙盒路径提示。 */
  readonly keptWorkspaceDir?: string
  /** 各 Grader 评分明细。 */
  readonly graderResults: readonly EvalGraderResult[]
  /** 沙盒、运行时或 Grader 异常信息（单次故障隔离，不中断整套评测）。 */
  readonly error?: string
}

/** 单道任务跨多次 Trial 的统计汇总。 */
export interface EvalTaskSummary {
  /** 任务标识。 */
  readonly taskId: string
  /** 任务规范版本。 */
  readonly version: string
  /** 任务标题。 */
  readonly title: string
  /** 套件分层。 */
  readonly suite: EvalSuiteKind
  /** 兼容 Harness 运行模式。 */
  readonly mode: HarnessMode
  /** 本任务实际执行的四档权限模式（兼容历史未记录该字段的 summary.json）。 */
  readonly permissionMode?: PermissionMode
  /** 任务标签。 */
  readonly tags: readonly string[]
  /** 实际执行的 Trial 次数。 */
  readonly trialCount: number
  /** 通过的 Trial 次数。 */
  readonly passCount: number
  /** 单次通过率（passCount / trialCount）。 */
  readonly passRate: number
  /** pass@1（首次命中概率，等于单次通过率）。 */
  readonly passAt1: number
  /** pass@k（k = trialCount，至少成功 1 次的概率）。 */
  readonly passAtK: number
  /** pass^k（k = trialCount，连续 k 次全部成功的概率）。 */
  readonly passPowerK: number
  /** 平均加权分（0..1，保留 Partial Credit 梯度）。 */
  readonly averageScore: number
  /** Trial 中位耗时（毫秒）。 */
  readonly medianDurationMs: number
  /** 所有 Trial 均具备已知用量时的累计总 Token（input + output）。 */
  readonly totalTokens?: number
  /** 所有 Trial 均具备已知用量时的累计输入 Token。 */
  readonly inputTokens?: number
  /** 所有 Trial 均具备已知用量时的累计输出 Token。 */
  readonly outputTokens?: number
  /** 已知缓存读取命中 Token 总数（缺失表示模型未提供缓存明细）。 */
  readonly cachedInputTokens?: number
  /** 已知缓存写入 Token 总数。 */
  readonly cacheCreationInputTokens?: number
  /** 缓存命中率（cachedInputTokens / inputTokens，范围 0..1）。 */
  readonly cacheHitRate?: number
  /** 所有 Trial 均具备已知用量时的单 Trial 平均 Token。 */
  readonly averageTokens?: number
  /** 按 StopReason 统计的结束分布。 */
  readonly stopReasons: Readonly<Partial<Record<StopReason, number>>>
  /** 全部 Trial 明细（按 trialIndex 升序）。 */
  readonly trials: readonly EvalTrialResult[]
}

/** 任务筛选条件。 */
export interface EvalTaskFilter {
  /** 按套件分层筛选。 */
  readonly suite?: EvalSuiteKind
  /** 按标签筛选（满足任一标签即命中）。 */
  readonly tags?: readonly string[]
  /** 按指定任务 ID 列表筛选。 */
  readonly taskIds?: readonly string[]
}

/** 单次评测运行的元信息（用于版本标识、复现追踪与 Web 展示）。 */
export interface EvalRunMeta {
  /** 评测报告持久化格式版本。 */
  readonly formatVersion: 1
  /** 稳定运行标识（仅限安全文件名字符）。 */
  readonly runId: string
  /** 面向人类的版本或实验标签（例如 baseline-v1、ctx-compact-exp）。 */
  readonly label: string
  /** 被测 Recipe / 策略名称（例如 read-only、coding、custom）。 */
  readonly recipe: string
  /** 可选 Git 短提交哈希，用于定位版本。 */
  readonly gitCommit?: string
  /** 思考模式标记（不暴露密钥或私有网关地址）。 */
  readonly thinking?: ThinkingMode
  /** 每题尝试次数 k。 */
  readonly trialsPerTask: number
  /** 启动时间（ISO 8601）。 */
  readonly startedAt: string
  /** 结束时间（ISO 8601）。 */
  readonly finishedAt: string
  /** 整次评测总耗时（毫秒）。 */
  readonly durationMs: number
  /** 可选筛选条件记录。 */
  readonly filters?: EvalTaskFilter
}

/** 单次评测运行的全局汇总指标。 */
export interface EvalRunMetrics {
  /** 参与评测的任务总数。 */
  readonly taskCount: number
  /** 执行的总 Trial 数。 */
  readonly totalTrials: number
  /** 宏平均 pass@1（各任务 pass@1 均值）。 */
  readonly passAt1: number
  /** 宏平均 pass@k（各任务 pass@k 均值）。 */
  readonly passAtK: number
  /** 宏平均 pass^k（各任务 pass^k 均值）。 */
  readonly passPowerK: number
  /** 宏平均综合得分（0..1）。 */
  readonly averageScore: number
  /** 所有 Trial 的中位耗时（毫秒）。 */
  readonly medianDurationMs: number
  /** 所有 Trial 的 P95 耗时（毫秒）。 */
  readonly p95DurationMs: number
  /** 所有任务均具备已知用量时的总 Token；否则省略。 */
  readonly totalTokens?: number
  /** 所有任务均具备已知用量时的累计输入 Token。 */
  readonly inputTokens?: number
  /** 所有任务均具备已知用量时的累计输出 Token。 */
  readonly outputTokens?: number
  /** 已知缓存读取命中 Token 总数。 */
  readonly cachedInputTokens?: number
  /** 已知缓存写入 Token 总数。 */
  readonly cacheCreationInputTokens?: number
  /** 全局缓存命中率（cachedInputTokens / inputTokens，范围 0..1）。 */
  readonly cacheHitRate?: number
  /** 全局按 StopReason 归类的结束分布。 */
  readonly stopReasons: Readonly<Partial<Record<StopReason, number>>>
}

/** 持久化至 `runs/evals/<runId>/summary.json` 的完整脱敏评测摘要。 */
export interface EvalRunSummary {
  /** 元信息与版本标签。 */
  readonly meta: EvalRunMeta
  /** 全局核心指标。 */
  readonly metrics: EvalRunMetrics
  /** 逐任务汇总与 Trial 明细。 */
  readonly tasks: readonly EvalTaskSummary[]
}

/** Web 评测中心列表卡片使用的轻量运行摘要。 */
export interface EvalRunListItem {
  /** 元信息与版本标签。 */
  readonly meta: EvalRunMeta
  /** 全局核心指标。 */
  readonly metrics: EvalRunMetrics
}

/** 单题跨版本对比状态分类。 */
export type EvalTaskDeltaStatus =
  | 'improved'
  | 'regressed'
  | 'unchanged'
  | 'version_changed'
  | 'added'
  | 'removed'

/** 单题在基线（Baseline）与候选（Candidate）两次运行之间的对比明细。 */
export interface EvalTaskComparison {
  /** 任务标识。 */
  readonly taskId: string
  /** 任务标题。 */
  readonly title: string
  /** 套件分层。 */
  readonly suite: EvalSuiteKind
  /** 对比状态结论；当任务 version 变更时优先标为 version_changed 提醒不可直接横比。 */
  readonly status: EvalTaskDeltaStatus
  /** 基线任务版本。 */
  readonly baselineVersion?: string
  /** 候选任务版本。 */
  readonly candidateVersion?: string
  /** 两次运行的任务规范版本是否不一致。 */
  readonly versionMismatch: boolean
  /** 基线 pass@1。 */
  readonly baselinePassAt1?: number
  /** 候选 pass@1。 */
  readonly candidatePassAt1?: number
  /** pass@1 变化量（candidate - baseline）。 */
  readonly deltaPassAt1?: number
  /** 基线 pass^k。 */
  readonly baselinePassPowerK?: number
  /** 候选 pass^k。 */
  readonly candidatePassPowerK?: number
  /** pass^k 变化量。 */
  readonly deltaPassPowerK?: number
  /** 基线平均得分。 */
  readonly baselineScore?: number
  /** 候选平均得分。 */
  readonly candidateScore?: number
  /** 平均得分变化量。 */
  readonly deltaScore?: number
  /** 基线单题总 Token。 */
  readonly baselineTokens?: number
  /** 候选单题总 Token。 */
  readonly candidateTokens?: number
  /** Token 变化量。 */
  readonly deltaTokens?: number
  /** 基线中位耗时（毫秒）。 */
  readonly baselineMedianDurationMs?: number
  /** 候选中位耗时（毫秒）。 */
  readonly candidateMedianDurationMs?: number
  /** 中位耗时变化量（毫秒）。 */
  readonly deltaMedianDurationMs?: number
}

/** 两次评测运行（Baseline vs Candidate）的完整可视化对比报告。 */
export interface EvalComparison {
  /** 基线运行元信息。 */
  readonly baseline: EvalRunMeta
  /** 候选运行元信息。 */
  readonly candidate: EvalRunMeta
  /** 逐题变化计数汇总。 */
  readonly summary: {
    readonly improved: number
    readonly regressed: number
    readonly unchanged: number
    readonly versionChanged: number
    readonly added: number
    readonly removed: number
  }
  /** 全局 KPI 变化量（candidate - baseline）。 */
  readonly metricsDelta: {
    readonly passAt1: number
    readonly passAtK: number
    readonly passPowerK: number
    readonly averageScore: number
    readonly medianDurationMs: number
    readonly totalTokens?: number
    readonly cachedInputTokens?: number
    readonly cacheHitRate?: number
  }
  /** 逐题对比明细。 */
  readonly tasks: readonly EvalTaskComparison[]
}

/** 评测进度事件，供 CLI 终端与测试监听。 */
export type EvalProgressEvent =
  | {
      readonly type: 'trial_started'
      readonly taskId: string
      readonly trialIndex: number
      readonly trialsTotal: number
    }
  | {
      readonly type: 'trial_finished'
      readonly taskId: string
      readonly trialResult: EvalTrialResult
    }

/** 可注入的 Harness 运行时工厂（默认装配统一运行时，测试可注入 FakeModel）。 */
export type EvalRuntimeFactory = (
  mode: HarnessMode,
  options: UnifiedRecipeOptions,
) => Promise<UnifiedRuntime>

/** 启动一次评测套件运行的完整配置。 */
export interface EvalRunOptions {
  /** 待筛选并执行的任务列表。 */
  readonly tasks: readonly EvalTask[]
  /** 靶机 Fixture 根目录。 */
  readonly fixturesRoot: string
  /** 评测产物输出根目录（例如 <workspaceRoot>/runs/evals）。 */
  readonly outputRoot: string
  /** 显式运行标识；省略时由时间戳与随机后缀自动生成。 */
  readonly runId?: string
  /** 面向人类的版本或实验标签，默认使用 recipeName。 */
  readonly label?: string
  /** 被测 Recipe 名称标签，默认 'default'。 */
  readonly recipeName?: string
  /** 可选 Git 提交短哈希。 */
  readonly gitCommit?: string
  /** 每道任务运行次数 k，默认 1，须为正整数。 */
  readonly trials?: number
  /** 是否保留失败 Trial 的隔离沙盒以便人工排查，默认 false。 */
  readonly keepFailed?: boolean
  /** 任务筛选条件。 */
  readonly filters?: EvalTaskFilter
  /** 透传给 Recipe 的配置（如 model / thinking / budget）；workspaceRoot 与 runsDirectory 由沙盒隔离接管。 */
  readonly recipeOptions?: Omit<UnifiedRecipeOptions, 'workspaceRoot' | 'runsDirectory'>
  /** 自定义被测运行时工厂（支持 A/B 对比实验 Recipe 或注入 FakeModel）。 */
  readonly createRuntime?: EvalRuntimeFactory
  /** 取消信号。 */
  readonly signal?: AbortSignal
  /** 进度通知回调。 */
  readonly onProgress?: (event: EvalProgressEvent) => void
}

/** 参考解自检结果。 */
export interface EvalReferenceCheckResult {
  /** 任务标识。 */
  readonly taskId: string
  /** 任务版本。 */
  readonly version: string
  /** 参考解是否通过全部 Grader 判定。 */
  readonly passed: boolean
  /** 参考解得分。 */
  readonly score: number
  /** 各 Grader 判定明细。 */
  readonly graderResults: readonly EvalGraderResult[]
  /** 执行参考解或评分过程中的异常说明。 */
  readonly error?: string
}

/** 从评测落盘目录只读加载单条 Trial 轨迹的结果（供 Web 工作台复用轨迹渲染）。 */
export interface EvalTrialTracePayload {
  /** 稳定 Round 标识。 */
  readonly roundId: string
  /** 轨迹文件名（仅 basename）。 */
  readonly fileName: string
  /** 按 seq 升序排列的已脱敏轨迹记录。 */
  readonly records: readonly LoopTraceRecord[]
  /** 无法解析的损坏或截断行数。 */
  readonly malformedLines: number
}
