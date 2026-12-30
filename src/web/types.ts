/**
 * 本地 Web 聊天与轨迹工作台对外契约（DTO、SSE 事件与服务控制句柄）。
 *
 * 职责：定义服务端与前端之间交换的脱敏数据结构与接口协议，不暴露模型密钥、私有连接地址或原始推理正文。
 * 边界与依赖方向：仅依赖 `kernel` 与 `recipes/read-only` 的公开类型出口。
 */

import type { LoopBudget, LoopTraceRecord, ModelUsage, StopReason, ThinkingMode } from '../kernel/index.js'
import type { ContextSnapshotStats, ContextStrategy } from '../plugins/context-managed/index.js'
import type { EpisodicTurn, MemoryConsolidationResult, MemoryStrategy } from '../plugins/memory-core/index.js'
import type { MemoryMode, MemoryRuntimeSnapshot } from '../plugins/memory-mindmem/index.js'
import type { ApprovalDecision, ApprovalRequest, PermissionMode } from '../plugins/permission/index.js'
import type { NativeDirectoryPickResult, ProjectInfo } from '../plugins/project-registry/index.js'
import type { SkillSummary } from '../plugins/skills/index.js'
import type { SessionForkOrigin, TurnRecoveryInfo } from '../plugins/state-store/index.js'
import type { HarnessMode, UnifiedRecipeOptions, UnifiedRuntime } from '../recipes/unified/index.js'

/** 运行中的实时阶段（非逐字流式，真实反映 Loop 所处执行节点）。 */
export type RunStage =
  | 'preparing'
  | 'model_request'
  | 'awaiting_approval'
  | 'tool_executing'
  | 'finalizing'
  | 'stopping'

/** 单个问答轮次的运行状态（含重启检测到的 interrupted 中断态）。 */
export type ChatTurnStatus = 'running' | 'completed' | 'stopped' | 'error' | 'interrupted'

/** 聊天区展示的单轮问答记录；仅 completed 轮次会进入同会话后续上下文。 */
export interface ChatTurn {
  /** 单轮唯一标识。 */
  readonly id: string
  /** 所属会话标识。 */
  readonly sessionId: string
  /** 用户输入的原始问题。 */
  readonly input: string
  /** 最终助手回答文本（未完成或失败时可能为空）。 */
  readonly output: string
  /** 本轮展示状态。 */
  readonly status: ChatTurnStatus
  /** 关联的内核 Round 标识；未落盘前可能为空。 */
  readonly roundId?: string
  /** 明确的内核终止原因。 */
  readonly stopReason?: StopReason
  /** 稳定错误细分（例如 context_too_large、token_budget、cancelled）。 */
  readonly detail?: string
  /** 总耗时（毫秒）。 */
  readonly durationMs?: number
  /** 模型累计用量；未知时省略。 */
  readonly usage?: ModelUsage
  /** 是否已被计入当前会话的后续上下文。 */
  readonly includedInContext: boolean
  /** 开始时间（ISO 8601）。 */
  readonly startedAt: string
  /** 结束时间（ISO 8601）。 */
  readonly finishedAt?: string
  /** 进程异常中断轮次的副作用核查与恢复建议。 */
  readonly recovery?: TurnRecoveryInfo
}

/** 左侧边栏展示的会话摘要。 */
export interface SessionSummary {
  /** 会话唯一标识。 */
  readonly id: string
  /** 自动提取或默认生成的会话标题。 */
  readonly title: string
  /** 会话创建时间（ISO 8601）。 */
  readonly createdAt: string
  /** 最近更新时间（ISO 8601）。 */
  readonly updatedAt: string
  /** 总问答轮次数（含进行中/失败/取消/中断）。 */
  readonly turnCount: number
  /** 已进入多轮上下文的有效完成轮次数。 */
  readonly contextTurnCount: number
  /** 最近一次关联的 Round 标识。 */
  readonly lastRoundId?: string
  /** 是否包含待处理的异常中断轮次。 */
  readonly hasInterruptedTurn?: boolean
  /** 若该会话通过分叉产生，记录来源会话与轮次。 */
  readonly forkedFrom?: SessionForkOrigin
  /** 本会话全部已记录轮次的累计 Token 与 Prompt Cache 用量（无记录时省略）。 */
  readonly usage?: ModelUsage
}

/** 完整会话详情。 */
export interface SessionDetail extends SessionSummary {
  /** 按时间排序的全部问答轮次。 */
  readonly turns: readonly ChatTurn[]
}

/** 轨迹列表展示的单次 Round 摘要（来自落盘 JSONL 或当前活跃运行）。 */
export interface TraceRoundSummary {
  /** 稳定 Round 标识。 */
  readonly roundId: string
  /** 来源：live 表示当前进程运行产生，disk 表示扫描自 runs/*.jsonl。 */
  readonly source: 'live' | 'disk'
  /** 开始时间（ISO 8601）。 */
  readonly startedAt: string
  /** 脱敏后的用户输入摘要。 */
  readonly input: string
  /** 明确终止原因；未结束或日志截断时为空。 */
  readonly stopReason?: StopReason
  /** 稳定终止细分。 */
  readonly detail?: string
  /** 总耗时（毫秒）。 */
  readonly durationMs?: number
  /** 模型请求次数。 */
  readonly stepCount: number
  /** 工具执行结果条数。 */
  readonly toolCallCount: number
  /** 脱敏后的事件总条数。 */
  readonly recordCount: number
  /** 思考模式标记（不暴露私有模型名或原始推理正文）。 */
  readonly thinking?: ThinkingMode
  /** 累计模型用量；任意一步缺失用量时省略。 */
  readonly usage?: ModelUsage
  /** 日志是否未正常结束或包含无法解析的截断行。 */
  readonly incomplete: boolean
  /** 无法解析的损坏行数量。 */
  readonly malformedLines: number
  /** 关联的会话标识（若为本进程内创建）。 */
  readonly sessionId?: string
  /** 关联的轮次标识（若为本进程内创建）。 */
  readonly turnId?: string
  /** 轨迹文件名（仅 basename，不泄露宿主机前缀路径）。 */
  readonly fileName?: string
}

/** 完整脱敏轨迹详情。 */
export interface TraceRoundDetail {
  /** Round 摘要。 */
  readonly summary: TraceRoundSummary
  /** 按 seq 升序排列的已脱敏轨迹记录。 */
  readonly records: readonly LoopTraceRecord[]
}

/** 当前正在执行的活跃任务快照（用于多标签页共享忙碌状态与刷新恢复）。 */
export interface ActiveRunSnapshot {
  /** 所属会话标识。 */
  readonly sessionId: string
  /** 当前轮次标识。 */
  readonly turnId: string
  /** 已分配的 Round 标识（首个事件落盘后填充）。 */
  readonly roundId?: string
  /** 当前所处执行阶段。 */
  readonly stage: RunStage
  /** 当前阶段的简洁中文说明。 */
  readonly stageLabel: string
  /** 当前步骤计数（从 1 开始）。 */
  readonly stepCount: number
  /** 最近一次触发的工具名称。 */
  readonly activeToolName?: string
  /** 最近一次触发的工具路径摘要（仅相对路径）。 */
  readonly activeToolPath?: string
  /** 启动时间戳（ISO 8601）。 */
  readonly startedAt: string
  /** 用户是否已发起停止请求。 */
  readonly stopping: boolean
  /** 当前步骤正在流式输出的正文缓冲（仅脱敏正文，不含思维链）。 */
  readonly streamingText?: string
}

/** 面向 Web 工作台与轨迹面板的脱敏在线记忆召回摘要。 */
export interface MemoryRecallSummary {
  readonly strategy: MemoryStrategy
  readonly route: string
  readonly routeReason?: string
  readonly selectedSlotIds: readonly string[]
  readonly recalledEpisodeIds: readonly string[]
  readonly provenanceAddedIds: readonly string[]
  readonly thinking?: string
  readonly latencyMs: number
  readonly fallbackUsed: boolean
  readonly fallbackReason?: string
  readonly updatedAt: string
}

/** GET /api/memory 响应载荷。 */
export interface WebMemoryPayload {
  readonly snapshot: MemoryRuntimeSnapshot
  readonly lastRecall: MemoryRecallSummary | null
  readonly consolidating: boolean
}

/** 供外部引用保留的记忆类型再导出辅助。 */
export type _WebMemoryTypeRefs = EpisodicTurn | MemoryConsolidationResult

/** 顶部状态栏与前端引导所需的工作区脱敏元信息。 */
export interface WorkbenchStateSnapshot {
  /** 兼容历史双态摘要（read-only / coding），随 permissionMode 实时映射。 */
  readonly mode: HarnessMode
  /** 当前生效的统一四档权限模式（read-only / ask / auto-edit / full-auto）。 */
  readonly permissionMode: PermissionMode
  /** 当前生效的上下文管理策略（managed / basic）。 */
  readonly contextStrategy?: ContextStrategy
  /** 当前生效的长期记忆模式（off / fast / auto / mind）。 */
  readonly memoryMode?: MemoryMode
  /** 当前项目已巩固的活跃记忆状态槽数量。 */
  readonly memorySlotCount?: number
  /** 当前项目待巩固的原始情节记录条数。 */
  readonly memoryPendingCount?: number
  /** 最近一次在线记忆召回的白盒摘要（尚未触发或已关闭时为 null）。 */
  readonly lastMemoryRecall?: MemoryRecallSummary | null
  /** 最近一次上下文组装的白盒压缩统计快照（未运行或 basic 模式为 null）。 */
  readonly contextStats?: ContextSnapshotStats | null
  /** 当前已授予本会话免审批的工具名称列表。 */
  readonly sessionGrants: readonly string[]
  /** 当前等待人工裁决的脱敏审批请求（无审批挂起时为 null）。 */
  readonly pendingApproval: ApprovalRequest | null
  /** 当前已激活暴露给模型的工具名称列表。 */
  readonly toolNames: readonly string[]
  /** 当前已发现并加载的脱敏 Skills 元数据摘要（不含宿主机绝对路径）。 */
  readonly skills?: readonly SkillSummary[]
  /** 工作区目录名（仅 basename）。 */
  readonly workspaceName: string
  /** 工作区绝对路径（仅用于本机开发者识别当前启动目录）。 */
  readonly workspaceRoot: string
  /** 当前活跃项目稳定 ID（由真实路径哈希派生）。 */
  readonly projectId?: string
  /** 当前活跃项目的数据存储模式（local 兼容本地 runs/，isolated 隔离在 ~/.harnevo/projects/）。 */
  readonly projectStorageMode?: 'local' | 'isolated'
  /** 当前活跃项目的 Git 分支名（非 Git 仓库时省略）。 */
  readonly gitBranch?: string
  /** 本机操作系统是否支持原生文件夹选择弹窗（macOS 为 true）。 */
  readonly nativePickerSupported?: boolean
  /** 轨迹目录相对说明。 */
  readonly runsDirectoryName: string
  /** 运行时是否已就绪；配置缺失时为 false 并给出可操作提示。 */
  readonly runtimeReady: boolean
  /** 配置或初始化失败时的可操作错误说明（不含任何敏感值）。 */
  readonly runtimeError?: string
  /** 思考模式配置状态。 */
  readonly thinking?: ThinkingMode
  /** 当前生效的运行预算。 */
  readonly budget?: LoopBudget
  /** 当前活跃任务（空闲时为 null）。 */
  readonly activeRun: ActiveRunSnapshot | null
  /** 当前工作区可查看的轨迹总数。 */
  readonly traceCount: number
  /** 当前工作区可查看的历史评测运行总数（位于 runs/evals/）。 */
  readonly evalCount?: number
  /** 本次启动从磁盘检测并标记为中断的轮次数。 */
  readonly recoveredInterruptedTurns?: number
  /** 启动时因损坏或版本不兼容而被隔离跳过的会话文件名。 */
  readonly corruptedSessionFiles?: readonly string[]
}

/** 通过 SSE 推送给浏览器的有序安全事件（仅包含脱敏数据）。 */
export type WorkbenchStreamEvent =
  | {
      readonly id: number
      readonly type: 'run_started'
      readonly at: string
      readonly sessionId: string
      readonly turn: ChatTurn
      readonly activeRun: ActiveRunSnapshot
    }
  | {
      readonly id: number
      readonly type: 'run_stage'
      readonly at: string
      readonly activeRun: ActiveRunSnapshot
    }
  | {
      readonly id: number
      readonly type: 'trace_record'
      readonly at: string
      readonly sessionId?: string
      readonly turnId?: string
      readonly roundId: string
      readonly record: LoopTraceRecord
      readonly summary: TraceRoundSummary
      readonly activeRun: ActiveRunSnapshot | null
    }
  | {
      readonly id: number
      readonly type: 'run_finished'
      readonly at: string
      readonly sessionId: string
      readonly turn: ChatTurn
      readonly summary?: TraceRoundSummary
      readonly activeRun: null
    }
  | {
      readonly id: number
      readonly type: 'permission_changed'
      readonly at: string
      readonly mode: HarnessMode
      readonly permissionMode: PermissionMode
      readonly toolNames: readonly string[]
      readonly budget?: LoopBudget
      readonly sessionGrants: readonly string[]
    }
  | {
      readonly id: number
      readonly type: 'approval_required'
      readonly at: string
      readonly request: ApprovalRequest
      readonly activeRun: ActiveRunSnapshot | null
    }
  | {
      readonly id: number
      readonly type: 'approval_resolved'
      readonly at: string
      readonly requestId: string
      readonly decision: ApprovalDecision | 'cancelled'
      readonly sessionGrants: readonly string[]
      readonly activeRun: ActiveRunSnapshot | null
    }
  | {
      readonly id: number
      readonly type: 'context_stats'
      readonly at: string
      readonly stats: ContextSnapshotStats
    }
  | {
      readonly id: number
      readonly type: 'memory_changed'
      readonly at: string
      readonly snapshot: MemoryRuntimeSnapshot
    }
  | {
      readonly id: number
      readonly type: 'memory_recall'
      readonly at: string
      readonly recall: MemoryRecallSummary
    }
  | {
      readonly id: number
      readonly type: 'text_delta'
      readonly at: string
      readonly sessionId: string
      readonly turnId: string
      readonly delta: string
    }
  | {
      readonly id: number
      readonly type: 'project_switched'
      readonly at: string
      readonly project: ProjectInfo
      readonly state: WorkbenchStateSnapshot
    }

/** 启动本地 Web 工作台服务的配置选项。 */
export interface WorkbenchServerOptions {
  /** 兼容旧运行模式参数（coding 映射到 full-auto，read-only 映射到 read-only）。 */
  readonly mode?: HarnessMode
  /** 统一四档权限模式（优先于 mode），默认 read-only。 */
  readonly permissionMode?: PermissionMode
  /** 上下文管理策略（默认 managed，可选 basic 对照）。 */
  readonly contextStrategy?: ContextStrategy
  /** 长期记忆运行模式（off / fast / auto / mind）。 */
  readonly memoryMode?: MemoryMode
  /** 绑定的工作区根目录，默认 process.cwd()。 */
  readonly workspaceRoot?: string
  /** 轨迹存储目录，默认自动按项目解析（已有本地 runs/ 沿用，否则隔离存 ~/.harnevo/projects/）。 */
  readonly runsDirectory?: string
  /** 可覆盖项目注册表文件路径（默认 ~/.harnevo/projects.json，用于隔离测试）。 */
  readonly projectRegistryFilePath?: string
  /** 可覆盖用户家目录（用于隔离测试）。 */
  readonly homeDir?: string
  /** 可注入原生文件夹选择实现（用于隔离测试）。 */
  readonly pickDirectory?: (initialPath?: string) => Promise<NativeDirectoryPickResult>
  /** 监听地址，默认强制 127.0.0.1（不向外部网络暴露）。 */
  readonly host?: string
  /** 监听端口，默认 0（自动分配空闲端口）。 */
  readonly port?: number
  /** 自定义运行时工厂（供行为测试注入隔离 HTTP 替身，避免访问真实模型）。 */
  readonly createRuntime?: (options: UnifiedRecipeOptions) => Promise<UnifiedRuntime>
  /** 自定义统一 Recipe 配置透传（例如测试中注入 model / budget）。 */
  readonly recipeOptions?: UnifiedRecipeOptions
}

/** 运行中的本地 Web 工作台控制句柄。 */
export interface WorkbenchServer {
  /** 本地可访问的完整 URL（例如 http://127.0.0.1:51234）。 */
  readonly url: string
  /** 实际绑定的监听地址。 */
  readonly host: string
  /** 实际监听的端口号。 */
  readonly port: number
  /** 本次服务启动生成的写请求会话凭据（仅用于前端同源写接口与测试）。 */
  readonly sessionToken: string
  /** 读取当前工作台状态快照。 */
  getState(): Promise<WorkbenchStateSnapshot>
  /** 安全关闭服务：取消在途任务、排空轨迹、关闭 SSE 与 HTTP 连接并释放 Cordis 资源。 */
  close(): Promise<void>
}
