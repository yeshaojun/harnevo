/**
 * 本地 Web 工作台会话、单任务并发锁与 SSE 事件管理器。
 *
 * 职责：管理进程内聊天会话与已完成问答上下文、强制单任务执行、订阅已落盘脱敏轨迹事件并向 SSE 推送有序状态更新。
 * 边界与依赖方向：依赖 `kernel`、`recipes/read-only` 与 `trace-store`；不依赖具体模型协议，不将原始未脱敏数据暴露给外部。
 */

import { basename, join, resolve } from 'node:path'
import {
  compareEvalRuns,
  listEvalRuns,
  readEvalRun,
  readEvalTrialTrace,
  type EvalComparison,
  type EvalRunListItem,
  type EvalRunSummary,
} from '../eval/index.js'
import { aggregateModelUsage, type LoopTraceRecord, type Message } from '../kernel/index.js'
import type { ContextSnapshotStats, ContextStrategy } from '../plugins/context-managed/index.js'
import type { EpisodicTurn, MemoryConsolidationResult, MemoryRecallResult } from '../plugins/memory-core/index.js'
import {
  AGENT_COLLAB_SCHEMA,
  type MemoryMode,
  type MemoryRuntimeSnapshot,
} from '../plugins/memory-mindmem/index.js'
import type {
  ApprovalDecision,
  ApprovalRequest,
  ApprovalResolution,
  PermissionMode,
} from '../plugins/permission/index.js'
import {
  ProjectRegistryStore,
  browseLocalDirectory,
  deriveProjectId,
  detectGitInfo,
  pickNativeDirectory,
  resolveProjectRunsDirectory,
  type DirectoryBrowseResult,
  type NativeDirectoryPickResult,
  type ProjectInfo,
} from '../plugins/project-registry/index.js'
import { createTextRedactor } from '../plugins/redaction/index.js'
import {
  FileStateStore,
  STATE_STORE_FORMAT_VERSION,
  type PersistedSession,
  type SessionForkOrigin,
} from '../plugins/state-store/index.js'
import {
  createUnifiedRuntime,
  fromLegacyHarnessMode,
  toLegacyHarnessMode,
  type HarnessMode,
  type UnifiedRecipeOptions,
  type UnifiedRuntime,
} from '../recipes/unified/index.js'
import { listDiskTraces, readDiskTrace, summarizeTraceRecords } from './trace-store.js'
import type {
  ActiveRunSnapshot,
  ChatTurn,
  MemoryRecallSummary,
  RunStage,
  SessionDetail,
  SessionSummary,
  TraceRoundDetail,
  TraceRoundSummary,
  WebMemoryPayload,
  WorkbenchStateSnapshot,
  WorkbenchStreamEvent,
} from './types.js'

const MAX_EVENT_HISTORY = 400

interface MutableSession {
  id: string
  title: string
  createdAt: string
  updatedAt: string
  turns: ChatTurn[]
  /** 仅保存已成功完成的 user/assistant 问答对，用于显式传入后续同会话上下文。 */
  contextMessages: Message[]
  lastRoundId?: string
  forkedFrom?: SessionForkOrigin
}

interface LiveTraceBuffer {
  roundId: string
  sessionId?: string
  turnId?: string
  fileName?: string
  records: LoopTraceRecord[]
}

/** 会话管理器构造参数。 */
export interface SessionManagerOptions {
  readonly mode?: HarnessMode
  readonly permissionMode?: PermissionMode
  readonly contextStrategy?: ContextStrategy
  readonly memoryMode?: MemoryMode
  readonly workspaceRoot?: string
  readonly runsDirectory?: string
  readonly projectRegistryFilePath?: string
  readonly homeDir?: string
  readonly pickDirectory?: (initialPath?: string) => Promise<NativeDirectoryPickResult>
  readonly createRuntime?: (options: UnifiedRecipeOptions) => Promise<UnifiedRuntime>
  readonly recipeOptions?: UnifiedRecipeOptions
}

interface PendingApprovalEntry {
  readonly request: ApprovalRequest
  readonly resolve: (resolution: ApprovalResolution) => void
  readonly reject: (error: Error) => void
  readonly cleanup: () => void
}

/** 提取脱敏后的单次工具调用关键目标摘要（仅用于阶段 Loading 展示）。 */
function extractToolTarget(record: Extract<LoopTraceRecord, { type: 'model_response' }>): { name?: string; target?: string } {
  const firstCall = record.response.message.toolCalls[0]
  if (!firstCall) return {}
  const args = firstCall.arguments as Record<string, unknown> | null
  const target =
    args && typeof args.path === 'string'
      ? args.path
      : args && typeof args.pattern === 'string'
        ? args.pattern
        : args && typeof args.command === 'string'
          ? (args.command.length > 40 ? `${args.command.slice(0, 40)}…` : args.command)
          : undefined
  return { name: firstCall.name, ...(target ? { target } : {}) }
}

/** 根据首个问题生成简洁会话标题。 */
function deriveSessionTitle(prompt: string): string {
  const singleLine = prompt.replace(/\s+/g, ' ').trim()
  if (!singleLine) return '未命名会话'
  return singleLine.length > 26 ? `${singleLine.slice(0, 26)}…` : singleLine
}

/** 面向错误码的人性化中文补充建议。 */
function formatTurnHint(stopReason: string, detail?: string): string | undefined {
  if (detail === 'context_too_large' || detail === 'context_length_exceeded') {
    return '当前会话上下文已超过模型上限，请新建会话继续提问。'
  }
  if (detail === 'token_budget') return '本次运行已达到 Token 预算上限，可在右侧轨迹查看已消耗用量。'
  if (detail === 'max_steps') return '已达到最大执行步数上限，请缩小问题范围或查看轨迹详情。'
  if (detail === 'doom_loop_detected') return '检测到连续重复或无进展调用，已触发死循环保护并安全停止。'
  if (detail === 'model_markup_leak') return '模型在无工具收尾阶段输出了异常工具标记，已拦截避免污染对话，请缩小任务范围重试。'
  if (stopReason === 'cancelled') return '任务已按你的要求停止。'
  if (stopReason === 'timeout') return '运行或模型请求超时，可在右侧轨迹定位卡住的步骤。'
  return undefined
}

/**
 * 进程内工作台会话管理器。
 *
 * Why: 所有对话状态、并发锁、SSE 补发缓冲与轨迹观察都收口在此类，
 * 使 HTTP 层只负责鉴权与路由，且行为测试可直接覆盖无网络与含网络两层契约。
 */
export class WorkbenchSessionManager {
  private _workspaceRoot: string
  private _runsDirectory: string
  private readonly _evalsDirectory: string
  private _sessionsDirectory: string
  private _projectId: string
  private _projectStorageMode: 'local' | 'isolated' = 'local'
  private _gitBranch: string | undefined
  private readonly bootstrapWorkspaceRoot: string
  private readonly explicitRunsDirectory: string | undefined
  private readonly projectStore: ProjectRegistryStore
  private readonly secretHints: readonly string[]

  private stateStore: FileStateStore
  private persistChain: Promise<void> = Promise.resolve()
  private recoveredInterruptedTurns = 0
  private corruptedSessionFiles: string[] = []
  private currentPermissionMode: PermissionMode
  private readonly contextStrategy: ContextStrategy
  private currentMemoryMode: MemoryMode | undefined
  private lastMemoryRecall: MemoryRecallSummary | null = null
  private memoryConsolidating = false
  private lastContextStats: ContextSnapshotStats | null = null
  private runtime: UnifiedRuntime | null = null
  private runtimeError: string | undefined
  private readonly sessions = new Map<string, MutableSession>()
  private readonly liveTraces = new Map<string, LiveTraceBuffer>()
  private readonly listeners = new Set<(event: WorkbenchStreamEvent) => void>()
  private readonly eventHistory: WorkbenchStreamEvent[] = []
  private nextEventId = 1

  private activeRun: ActiveRunSnapshot | null = null
  private activeController: AbortController | null = null
  private activeRunPromise: Promise<void> | null = null
  private activeTraceFileName: string | undefined
  private pendingApproval: PendingApprovalEntry | null = null
  private switchingProject = false
  private disposed = false

  get workspaceRoot(): string {
    return this._workspaceRoot
  }
  get runsDirectory(): string {
    return this._runsDirectory
  }
  get evalsDirectory(): string {
    return this._evalsDirectory
  }
  get sessionsDirectory(): string {
    return this._sessionsDirectory
  }

  constructor(private readonly options: SessionManagerOptions = {}) {
    this.currentPermissionMode =
      options.permissionMode ?? (options.mode ? fromLegacyHarnessMode(options.mode) : 'ask')
    this.contextStrategy = options.contextStrategy ?? options.recipeOptions?.contextStrategy ?? 'managed'
    this.currentMemoryMode = options.memoryMode ?? options.recipeOptions?.memory?.mode ?? options.recipeOptions?.memoryMode
    this._workspaceRoot = resolve(options.workspaceRoot ?? process.cwd())
    this.bootstrapWorkspaceRoot = this._workspaceRoot
    this._projectId = deriveProjectId(this._workspaceRoot)
    this.explicitRunsDirectory = options.runsDirectory ? resolve(options.runsDirectory) : undefined
    this._runsDirectory = this.explicitRunsDirectory ?? join(this._workspaceRoot, 'runs')
    this._evalsDirectory = join(this._runsDirectory, 'evals')
    this._sessionsDirectory = join(this._runsDirectory, 'sessions')
    this.secretHints = [
      options.recipeOptions?.model?.apiKey,
      process.env.HARNEVO_MODEL_API_KEY,
    ].filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    // Why: 若测试注入了显式 runsDirectory 或 model 替身且未指定 registryFilePath，将项目注册表隔离到工作区 runs 旁，绝不污染宿主机 ~/.harnevo/projects.json。
    const isolatedTestRegistry =
      !options.projectRegistryFilePath && (Boolean(options.runsDirectory) || Boolean(options.recipeOptions?.model))
        ? join(this._runsDirectory, '.harnevo-projects.test.json')
        : undefined
    this.projectStore = new ProjectRegistryStore({
      ...(options.projectRegistryFilePath
        ? { registryFilePath: options.projectRegistryFilePath }
        : isolatedTestRegistry
          ? { registryFilePath: isolatedTestRegistry }
          : {}),
      ...(options.homeDir ? { homeDir: options.homeDir } : {}),
    })
    this.stateStore = new FileStateStore({
      directory: this._sessionsDirectory,
      redactText: createTextRedactor(this.secretHints),
    })
  }

  get mode(): HarnessMode {
    return toLegacyHarnessMode(this.permissionMode)
  }

  get permissionMode(): PermissionMode {
    return this.runtime?.permissionMode ?? this.currentPermissionMode
  }

  /** 根据当前 `_workspaceRoot` 与 `_runsDirectory` 挂载 Runtime 并恢复磁盘持久化会话。 */
  private async mountActiveWorkspace(): Promise<void> {
    // Why: 评测中心展示的是 Harnevo Harness 自身的能力演进记录（bootstrap 工作区的 runs/evals/），
    // 不应随用户切换到外部业务项目而被置空为 0。
    this._sessionsDirectory = join(this._runsDirectory, 'sessions')
    this.stateStore = new FileStateStore({
      directory: this._sessionsDirectory,
      redactText: createTextRedactor(this.secretHints),
    })

    const git = await detectGitInfo(this._workspaceRoot)
    this._gitBranch = git.gitBranch

    const factory = this.options.createRuntime ?? createUnifiedRuntime
    const fallbackConfigRoots = [
      ...(this.options.recipeOptions?.fallbackConfigRoots ?? []),
      this.bootstrapWorkspaceRoot,
    ]
    try {
      const baseMemoryOptions = this.options.recipeOptions?.memory
      this.runtime = await factory({
        ...this.options.recipeOptions,
        fallbackConfigRoots,
        permissionMode: this.currentPermissionMode,
        contextStrategy: this.contextStrategy,
        ...(this.currentMemoryMode ? { memoryMode: this.currentMemoryMode } : {}),
        ...(baseMemoryOptions || this.currentMemoryMode !== undefined || !this.options.recipeOptions?.model
          ? {
              memory: {
                ...baseMemoryOptions,
                ...(this.currentMemoryMode ? { mode: this.currentMemoryMode } : {}),
                onRecall: (recallResult) => {
                  this.handleMemoryRecall(recallResult)
                  baseMemoryOptions?.onRecall?.(recallResult)
                },
                onConsolidate: (consolResult) => {
                  this.handleMemoryConsolidate(consolResult)
                  baseMemoryOptions?.onConsolidate?.(consolResult)
                },
              },
            }
          : {}),
        workspaceRoot: this._workspaceRoot,
        runsDirectory: this._runsDirectory,
        approvalHandler: (request, signal) => this.handleApprovalRequest(request, signal),
        onContextSnapshot: (stats) => {
          this.lastContextStats = stats
          this.publish({ type: 'context_stats', stats })
          this.options.recipeOptions?.onContextSnapshot?.(stats)
        },
        onTextDelta: (delta) => {
          this.handleTextDelta(delta)
          this.options.recipeOptions?.onTextDelta?.(delta)
        },
        onTracePath: (filePath) => {
          this.activeTraceFileName = basename(filePath)
          this.options.recipeOptions?.onTracePath?.(filePath)
        },
        onRedactedRecord: (record) => {
          this.handleRedactedRecord(record)
          this.options.recipeOptions?.onRedactedRecord?.(record)
        },
      })
      this.runtimeError = undefined
    } catch (error) {
      this.runtime = null
      this.runtimeError = error instanceof Error ? error.message : '运行时初始化失败，请检查项目 .env 或全局 ~/.harnevo/.env 配置。'
    }

    // 从磁盘恢复目标项目的历史持久化会话并对崩溃遗留的 running 轮次执行副作用核对
    const loaded = await this.stateStore.loadAndRecover(this._runsDirectory)
    this.recoveredInterruptedTurns = loaded.recoveredInterruptedTurns
    this.corruptedSessionFiles = [...loaded.corruptedFiles]
    for (const persisted of loaded.sessions) {
      this.sessions.set(persisted.id, {
        id: persisted.id,
        title: persisted.title,
        createdAt: persisted.createdAt,
        updatedAt: persisted.updatedAt,
        turns: persisted.turns.map(t => ({ ...t })),
        contextMessages: structuredClone([...persisted.contextMessages]),
        ...(persisted.lastRoundId ? { lastRoundId: persisted.lastRoundId } : {}),
        ...(persisted.forkedFrom ? { forkedFrom: { ...persisted.forkedFrom } } : {}),
      })
    }
    // 仅在无任何历史持久化会话时创建初始空白对话（有历史时默认载入最近一次会话）。
    if (this.sessions.size === 0) {
      this.createSession()
      await this.flushPersistence()
    }
  }

  /** 初始化底层统一 Runtime；配置缺失时记录可读错误但不阻止查看历史轨迹。 */
  async initialize(): Promise<void> {
    const reg = await this.projectStore.registerAndActivate(this._workspaceRoot)
    if (reg.ok) {
      this._workspaceRoot = reg.project.path
      this._projectId = reg.project.id
      this._projectStorageMode = this.explicitRunsDirectory ? 'local' : reg.project.storageMode
      if (!this.explicitRunsDirectory && !this.options.recipeOptions?.model) {
        this._runsDirectory = reg.runsDirectory
      }
    } else if (!this.explicitRunsDirectory && !this.options.recipeOptions?.model) {
      const resolved = await resolveProjectRunsDirectory(this._workspaceRoot, this.options.homeDir)
      this._runsDirectory = resolved.runsDirectory
      this._projectStorageMode = resolved.storageMode
    }
    await this.mountActiveWorkspace()
  }

  /** 列出全部已登记项目摘要（含当前活跃标识与 Git 分支）。 */
  async listProjects(): Promise<readonly ProjectInfo[]> {
    return this.projectStore.listProjects(this._workspaceRoot)
  }

  /**
   * 热切换当前活跃项目工作目录（顶级 Agent 严格隔离边界）：
   * 1. 运行中或有挂起审批时严格拒绝（409）；
   * 2. 校验目录合法性并拦截系统高危根目录；
   * 3. 排空旧项目持久化并完整 dispose() 旧 Runtime；
   * 4. 强制清空全部免审批授权并将权限模式回落至安全默认 ask；
   * 5. 重建目标项目 Runtime、加载其独立会话/轨迹并向 SSE 广播 `project_switched`。
   */
  async switchProject(rawPath: string): Promise<
    | { readonly ok: true; readonly project: ProjectInfo; readonly state: WorkbenchStateSnapshot; readonly projects: readonly ProjectInfo[] }
    | { readonly ok: false; readonly statusCode: number; readonly code: string; readonly message: string }
  > {
    if (this.disposed) {
      return { ok: false, statusCode: 410, code: 'workbench_disposed', message: '工作台已关闭。' }
    }
    if (this.activeRun || this.pendingApproval || this.switchingProject) {
      return {
        ok: false,
        statusCode: 409,
        code: 'cannot_switch_project_while_running',
        message: '任务运行中或存在待处理审批，禁止切换项目；请等待完成或先停止当前任务。',
      }
    }

    const reg = await this.projectStore.registerAndActivate(rawPath)
    if (!reg.ok) {
      const statusCode = reg.code === 'forbidden_system_dir' ? 403 : 400
      return { ok: false, statusCode, code: reg.code, message: reg.message }
    }

    // 目标已是当前项目时，只需刷新注册表活跃时间并返回最新状态
    if (reg.project.path === this._workspaceRoot) {
      const [state, projects] = await Promise.all([this.getState(), this.listProjects()])
      return { ok: true, project: reg.project, state, projects }
    }

    this.switchingProject = true
    try {
      await this.flushPersistence()
      const oldRuntime = this.runtime
      this.runtime = null
      if (oldRuntime) {
        await oldRuntime.dispose()
      }

      // 彻底清空上一项目的内存状态、授权与历史事件缓冲，杜绝跨项目串味
      this.sessions.clear()
      this.liveTraces.clear()
      this.lastContextStats = null
      this.lastMemoryRecall = null
      this.memoryConsolidating = false
      this.activeTraceFileName = undefined
      this.eventHistory.length = 0
      // 强制安全降权：切换项目后自动回落至 ask 且清空一切会话授权
      this.currentPermissionMode = 'ask'

      this._workspaceRoot = reg.project.path
      this._projectId = reg.project.id
      this._projectStorageMode = reg.project.storageMode
      this._runsDirectory = reg.runsDirectory

      await this.mountActiveWorkspace()

      const [state, projects] = await Promise.all([this.getState(), this.listProjects()])
      this.publish({
        type: 'project_switched',
        project: reg.project,
        state,
      })
      return { ok: true, project: reg.project, state, projects }
    } finally {
      this.switchingProject = false
    }
  }

  /** 仅从注册表移除指定项目记录（禁止移除当前活跃项目，绝不删除磁盘文件）。 */
  async removeProject(projectId: string): Promise<
    | { readonly ok: true; readonly projects: readonly ProjectInfo[] }
    | { readonly ok: false; readonly statusCode: number; readonly code: string; readonly message: string }
  > {
    if (projectId === this._projectId) {
      return {
        ok: false,
        statusCode: 409,
        code: 'cannot_remove_active_project',
        message: '无法移除当前正在使用的项目，请先切换到其他项目。',
      }
    }
    const removed = await this.projectStore.removeProject(projectId)
    if (!removed) {
      return { ok: false, statusCode: 404, code: 'project_not_found', message: '目标项目记录不存在。' }
    }
    const projects = await this.listProjects()
    return { ok: true, projects }
  }

  /** 受控浏览本地目录（仅列子目录，不读文件内容）。 */
  async browseDirectory(rawPath?: string): Promise<
    { readonly ok: true; readonly data: DirectoryBrowseResult } | { readonly ok: false; readonly message: string }
  > {
    return browseLocalDirectory(rawPath || this._workspaceRoot, this.options.homeDir)
  }

  /** 调起操作系统原生文件夹选择器（macOS）或返回降级提示。 */
  async pickDirectory(): Promise<NativeDirectoryPickResult> {
    const picker = this.options.pickDirectory ?? pickNativeDirectory
    return picker(this._workspaceRoot)
  }

  /** 读取当前工作台状态快照。 */
  async getState(): Promise<WorkbenchStateSnapshot> {
    const [traces, evals] = await Promise.all([
      this.listTraces(),
      this.listEvals(),
    ])
    const permissionMode = this.permissionMode
    const memSnap = this.runtime?.getMemorySnapshot()
    return {
      mode: toLegacyHarnessMode(permissionMode),
      permissionMode,
      contextStrategy: this.runtime?.contextStrategy ?? this.contextStrategy,
      ...(memSnap
        ? {
            memoryMode: memSnap.mode,
            memorySlotCount: memSnap.activeSlotCount,
            memoryPendingCount: memSnap.pendingEpisodeCount,
          }
        : this.currentMemoryMode
          ? { memoryMode: this.currentMemoryMode, memorySlotCount: 0, memoryPendingCount: 0 }
          : { memorySlotCount: 0, memoryPendingCount: 0 }),
      lastMemoryRecall: this.lastMemoryRecall ? { ...this.lastMemoryRecall } : null,
      contextStats: this.lastContextStats ? { ...this.lastContextStats } : null,
      sessionGrants: this.runtime ? [...this.runtime.listSessionGrants()] : [],
      pendingApproval: this.pendingApproval ? { ...this.pendingApproval.request } : null,
      toolNames: this.runtime ? [...this.runtime.toolNames] : [],
      skills: this.runtime ? [...this.runtime.skills] : [],
      workspaceName: basename(this.workspaceRoot) || this.workspaceRoot,
      workspaceRoot: this.workspaceRoot,
      projectId: this._projectId,
      projectStorageMode: this._projectStorageMode,
      ...(this._gitBranch ? { gitBranch: this._gitBranch } : {}),
      nativePickerSupported: Boolean(this.options.pickDirectory) || process.platform === 'darwin',
      runsDirectoryName: basename(this.runsDirectory),
      runtimeReady: Boolean(this.runtime && !this.disposed),
      ...(this.runtimeError ? { runtimeError: this.runtimeError } : {}),
      ...(this.runtime?.thinking ? { thinking: this.runtime.thinking } : {}),
      ...(this.runtime?.budget ? { budget: this.runtime.budget } : {}),
      activeRun: this.activeRun ? { ...this.activeRun } : null,
      traceCount: traces.length,
      evalCount: evals.length,
      recoveredInterruptedTurns: this.recoveredInterruptedTurns,
      corruptedSessionFiles: [...this.corruptedSessionFiles],
    }
  }

  /** 空闲时切换权限模式（无需重启进程，同时清空旧会话授权并广播 SSE）。 */
  setPermissionMode(nextMode: PermissionMode):
    | {
        ok: true
        mode: HarnessMode
        permissionMode: PermissionMode
        toolNames: readonly string[]
        budget?: WorkbenchStateSnapshot['budget']
        sessionGrants: readonly string[]
      }
    | { ok: false; statusCode: number; code: string; message: string } {
    if (this.disposed) {
      return { ok: false, statusCode: 503, code: 'server_closing', message: '服务正在关闭，无法切换权限模式。' }
    }
    if (this.activeRun || this.activeController) {
      return {
        ok: false,
        statusCode: 409,
        code: 'run_in_progress',
        message: '任务执行期间禁止切换权限模式，请等待完成或先点击停止。',
      }
    }
    this.currentPermissionMode = nextMode
    if (this.runtime) {
      this.runtime.setPermissionMode(nextMode)
    }
    const mode = toLegacyHarnessMode(nextMode)
    const toolNames = this.runtime ? [...this.runtime.toolNames] : []
    const budget = this.runtime?.budget
    const sessionGrants = this.runtime ? [...this.runtime.listSessionGrants()] : []
    this.publish({
      type: 'permission_changed',
      mode,
      permissionMode: nextMode,
      toolNames,
      ...(budget ? { budget } : {}),
      sessionGrants,
    })
    return { ok: true, mode, permissionMode: nextMode, toolNames, ...(budget ? { budget } : {}), sessionGrants }
  }

  private createFallbackMemorySnapshot(): MemoryRuntimeSnapshot {
    return {
      mode: this.currentMemoryMode ?? 'off',
      schemaName: AGENT_COLLAB_SCHEMA.name,
      episodeCount: 0,
      pendingEpisodeCount: 0,
      activeSlotCount: 0,
      totalSlotCount: 0,
      lastConsolidatedTurn: 0,
      updatedAt: new Date(0).toISOString(),
      entries: [],
    }
  }

  private handleMemoryRecall(result: MemoryRecallResult): void {
    const route = typeof result.debugMetadata?.route === 'string' ? result.debugMetadata.route : result.strategy
    const routeReason =
      typeof result.debugMetadata?.routeReason === 'string' ? result.debugMetadata.routeReason : undefined
    const provenanceAddedIds = Array.isArray(result.debugMetadata?.provenanceAddedIds)
      ? result.debugMetadata!.provenanceAddedIds.filter((x): x is string => typeof x === 'string')
      : []

    const summary: MemoryRecallSummary = {
      strategy: result.strategy,
      route,
      ...(routeReason ? { routeReason } : {}),
      selectedSlotIds: [...(result.selectedSlotIds ?? [])],
      recalledEpisodeIds: result.recalledEpisodes.map((e) => e.id),
      provenanceAddedIds,
      ...(result.thinking ? { thinking: result.thinking } : {}),
      latencyMs: result.latencyMs,
      fallbackUsed: result.fallbackUsed,
      ...(result.fallbackReason ? { fallbackReason: result.fallbackReason } : {}),
      updatedAt: new Date().toISOString(),
    }
    this.lastMemoryRecall = summary
    this.publish({ type: 'memory_recall', recall: summary })
  }

  private handleMemoryConsolidate(_result: MemoryConsolidationResult): void {
    if (!this.runtime) return
    this.publish({ type: 'memory_changed', snapshot: this.runtime.getMemorySnapshot() })
  }

  /** 读取当前项目隔离的完整记忆白盒快照（含最近一次召回记录与巩固状态）。 */
  getMemoryState(): WebMemoryPayload {
    return {
      snapshot: this.runtime ? this.runtime.getMemorySnapshot() : this.createFallbackMemorySnapshot(),
      lastRecall: this.lastMemoryRecall ? { ...this.lastMemoryRecall } : null,
      consolidating: this.memoryConsolidating,
    }
  }

  /** 按稳定 ID 列表反查脱敏后的原始对话片段（供记忆面板点击溯源查看）。 */
  getMemoryEpisodes(ids: readonly string[]): readonly EpisodicTurn[] {
    if (!this.runtime) return []
    const cleaned = ids
      .map((id) => id.trim())
      .filter((id) => id.length > 0 && id.length <= 128)
      .slice(0, 32)
    if (cleaned.length === 0) return []
    return this.runtime.getMemoryEpisodes(cleaned)
  }

  /** 空闲时切换长期记忆运行模式（off / fast / auto / mind）并广播 SSE。 */
  setMemoryMode(nextMode: MemoryMode):
    | { readonly ok: true; readonly mode: MemoryMode; readonly snapshot: MemoryRuntimeSnapshot }
    | { readonly ok: false; readonly statusCode: number; readonly code: string; readonly message: string } {
    if (this.disposed) {
      return { ok: false, statusCode: 503, code: 'server_closing', message: '服务正在关闭，无法切换记忆模式。' }
    }
    if (this.activeRun || this.activeController || this.switchingProject) {
      return {
        ok: false,
        statusCode: 409,
        code: 'run_in_progress',
        message: '任务执行期间禁止切换记忆模式，请等待完成或先点击停止。',
      }
    }
    this.currentMemoryMode = nextMode
    if (this.runtime) {
      this.runtime.setMemoryMode(nextMode)
    }
    const snapshot = this.runtime ? this.runtime.getMemorySnapshot() : this.createFallbackMemorySnapshot()
    this.publish({ type: 'memory_changed', snapshot })
    return { ok: true, mode: nextMode, snapshot }
  }

  /** 手动立即触发一次长期记忆整理巩固（单飞互斥，不干扰主对话）。 */
  async consolidateMemory(): Promise<
    | { readonly ok: true; readonly result: MemoryConsolidationResult; readonly snapshot: MemoryRuntimeSnapshot }
    | { readonly ok: false; readonly statusCode: number; readonly code: string; readonly message: string }
  > {
    if (this.disposed || !this.runtime) {
      return {
        ok: false,
        statusCode: 503,
        code: 'runtime_unavailable',
        message: this.runtimeError ?? '运行时未就绪，无法执行记忆整理。',
      }
    }
    if (this.switchingProject) {
      return { ok: false, statusCode: 409, code: 'switching_project', message: '正在切换项目，请稍后重试。' }
    }
    if (this.memoryConsolidating) {
      return { ok: false, statusCode: 409, code: 'consolidation_in_progress', message: '记忆正在整理中，请稍候。' }
    }
    this.memoryConsolidating = true
    try {
      const result = await this.runtime.consolidateMemory()
      const snapshot = this.runtime.getMemorySnapshot()
      this.publish({ type: 'memory_changed', snapshot })
      return { ok: true, result, snapshot }
    } catch (error) {
      return {
        ok: false,
        statusCode: 500,
        code: 'consolidation_failed',
        message: error instanceof Error ? error.message : '记忆整理失败。',
      }
    } finally {
      this.memoryConsolidating = false
    }
  }

  /** 删除指定 ID 的单条记忆状态槽并原子落盘。 */
  async deleteMemorySlot(slotId: string): Promise<
    | { readonly ok: true; readonly deletedId: string; readonly snapshot: MemoryRuntimeSnapshot }
    | { readonly ok: false; readonly statusCode: number; readonly code: string; readonly message: string }
  > {
    if (this.disposed || !this.runtime) {
      return { ok: false, statusCode: 503, code: 'runtime_unavailable', message: '运行时未就绪。' }
    }
    if (this.activeRun || this.switchingProject) {
      return { ok: false, statusCode: 409, code: 'run_in_progress', message: '任务运行期间请勿修改记忆状态槽。' }
    }
    const deleted = await this.runtime.deleteMemorySlot(slotId)
    if (!deleted) {
      return { ok: false, statusCode: 404, code: 'memory_slot_not_found', message: `未找到记忆状态槽 "${slotId}"。` }
    }
    const snapshot = this.runtime.getMemorySnapshot()
    this.publish({ type: 'memory_changed', snapshot })
    return { ok: true, deletedId: slotId, snapshot }
  }

  /** 清空当前项目的全部记忆状态槽与原始情节库。 */
  async clearMemory(): Promise<
    | { readonly ok: true; readonly snapshot: MemoryRuntimeSnapshot }
    | { readonly ok: false; readonly statusCode: number; readonly code: string; readonly message: string }
  > {
    if (this.disposed || !this.runtime) {
      return { ok: false, statusCode: 503, code: 'runtime_unavailable', message: '运行时未就绪。' }
    }
    if (this.activeRun || this.switchingProject) {
      return { ok: false, statusCode: 409, code: 'run_in_progress', message: '任务运行期间禁止清空记忆。' }
    }
    await this.runtime.clearMemory()
    this.lastMemoryRecall = null
    const snapshot = this.runtime.getMemorySnapshot()
    this.publish({ type: 'memory_changed', snapshot })
    return { ok: true, snapshot }
  }

  /** 清空全部本会话免审批授权。 */
  clearSessionGrants(): { sessionGrants: readonly string[] } {
    this.runtime?.clearSessionGrants()
    const permissionMode = this.permissionMode
    const mode = toLegacyHarnessMode(permissionMode)
    const toolNames = this.runtime ? [...this.runtime.toolNames] : []
    const budget = this.runtime?.budget
    this.publish({
      type: 'permission_changed',
      mode,
      permissionMode,
      toolNames,
      ...(budget ? { budget } : {}),
      sessionGrants: [],
    })
    return { sessionGrants: [] }
  }

  /** 提交人工审批裁决，唤醒挂起的工具中间件继续执行或安全拒绝。 */
  resolveApproval(
    requestId: string,
    decision: ApprovalDecision,
    reason?: string,
  ):
    | { ok: true; requestId: string; decision: ApprovalDecision }
    | { ok: false; statusCode: number; code: string; message: string } {
    const entry = this.pendingApproval
    if (!entry || entry.request.id !== requestId) {
      return { ok: false, statusCode: 404, code: 'approval_not_found', message: '待审批请求不存在或已过期。' }
    }
    this.pendingApproval = null
    entry.cleanup()

    if (this.activeRun && !this.activeRun.stopping) {
      this.activeRun = {
        ...this.activeRun,
        stage: 'tool_executing',
        stageLabel:
          decision === 'deny'
            ? `已拒绝 ${entry.request.toolName}，正在通知模型…`
            : `已放行 ${entry.request.toolName}，正在执行工具…`,
      }
    }

    // 预估更新后的会话授权列表（allow_session 会在中间件恢复后写入，此处立即同步给 UI）
    const currentGrants = new Set(this.runtime ? this.runtime.listSessionGrants() : [])
    if (decision === 'allow_session') {
      currentGrants.add(entry.request.toolName)
    }

    this.publish({
      type: 'approval_resolved',
      requestId,
      decision,
      sessionGrants: [...currentGrants],
      activeRun: this.activeRun ? { ...this.activeRun } : null,
    })

    entry.resolve({ decision, ...(reason ? { reason } : {}) })
    return { ok: true, requestId, decision }
  }

  /** 挂起等待前端用户的人工审批裁决，严格响应 AbortSignal 取消与服务销毁。 */
  private handleApprovalRequest(request: ApprovalRequest, signal: AbortSignal): Promise<ApprovalResolution> {
    if (signal.aborted || this.disposed) {
      return Promise.reject(new Error('approval_aborted'))
    }
    return new Promise<ApprovalResolution>((resolveApproval, rejectApproval) => {
      const onAbort = () => {
        if (this.pendingApproval?.request.id === request.id) {
          this.pendingApproval = null
        }
        this.publish({
          type: 'approval_resolved',
          requestId: request.id,
          decision: 'cancelled',
          sessionGrants: this.runtime ? [...this.runtime.listSessionGrants()] : [],
          activeRun: this.activeRun ? { ...this.activeRun } : null,
        })
        rejectApproval(new Error('approval_aborted'))
      }
      signal.addEventListener('abort', onAbort, { once: true })
      const cleanup = () => {
        signal.removeEventListener('abort', onAbort)
      }

      this.pendingApproval = {
        request,
        resolve: resolveApproval,
        reject: rejectApproval,
        cleanup,
      }

      if (this.activeRun && !this.activeRun.stopping) {
        this.activeRun = {
          ...this.activeRun,
          stage: 'awaiting_approval',
          stageLabel: `等待人工审批 · ${request.toolName}`,
          activeToolName: request.toolName,
        }
      }

      this.publish({
        type: 'approval_required',
        request: { ...request },
        activeRun: this.activeRun ? { ...this.activeRun } : null,
      })
    })
  }

  /** 新建一个空白会话并异步原子落盘。 */
  createSession(title?: string): SessionDetail {
    const now = new Date().toISOString()
    const session: MutableSession = {
      id: crypto.randomUUID(),
      title: title?.trim() || '新对话',
      createdAt: now,
      updatedAt: now,
      turns: [],
      contextMessages: [],
    }
    this.sessions.set(session.id, session)
    this.schedulePersist(session)
    return this.toSessionDetail(session)
  }

  /**
   * 从现有会话分叉出一条全新独立会话（可精确指定截止轮次 `upToTurnId`）。
   * 仅复制截止轮次及之前的轮次与对应已完成多轮上下文，不修改原会话。
   */
  forkSession(
    sourceSessionId: string,
    options: { readonly upToTurnId?: string; readonly title?: string } = {},
  ):
    | { ok: true; session: SessionDetail }
    | { ok: false; statusCode: number; code: string; message: string } {
    const source = this.sessions.get(sourceSessionId)
    if (!source) {
      return { ok: false, statusCode: 404, code: 'session_not_found', message: '源会话不存在。' }
    }
    let sliceEnd = source.turns.length
    if (options.upToTurnId) {
      const idx = source.turns.findIndex(t => t.id === options.upToTurnId)
      if (idx < 0) {
        return { ok: false, statusCode: 404, code: 'turn_not_found', message: '指定的分叉轮次不存在。' }
      }
      sliceEnd = idx + 1
    }

    const now = new Date().toISOString()
    const newId = crypto.randomUUID()
    const slicedTurns = source.turns.slice(0, sliceEnd).map(t => ({ ...t, sessionId: newId }))
    const contextMessages: Message[] = []
    for (const turn of slicedTurns) {
      if (turn.includedInContext && turn.status === 'completed' && turn.output.trim()) {
        contextMessages.push(
          { role: 'user', content: turn.input },
          { role: 'assistant', content: turn.output, toolCalls: [] },
        )
      }
    }
    const lastRoundId = [...slicedTurns].reverse().find(t => Boolean(t.roundId))?.roundId
    const forked: MutableSession = {
      id: newId,
      title: options.title?.trim() || `${source.title} (分支)`,
      createdAt: now,
      updatedAt: now,
      turns: slicedTurns,
      contextMessages,
      ...(lastRoundId ? { lastRoundId } : {}),
      forkedFrom: {
        sessionId: source.id,
        ...(options.upToTurnId ? { upToTurnId: options.upToTurnId } : {}),
      },
    }
    this.sessions.set(forked.id, forked)
    this.schedulePersist(forked)
    return { ok: true, session: this.toSessionDetail(forked) }
  }

  /** 安全删除会话（内存 + 磁盘文件）；运行中的会话禁止删除。 */
  async deleteSession(
    sessionId: string,
  ): Promise<
    | { ok: true; deletedId: string; remainingCount: number }
    | { ok: false; statusCode: number; code: string; message: string }
  > {
    if (!this.sessions.has(sessionId)) {
      return { ok: false, statusCode: 404, code: 'session_not_found', message: '目标会话不存在。' }
    }
    if (this.activeRun?.sessionId === sessionId) {
      return { ok: false, statusCode: 409, code: 'run_in_progress', message: '当前会话有任务正在执行，请先停止后再删除。' }
    }
    this.sessions.delete(sessionId)
    await this.flushPersistence()
    await this.stateStore.delete(sessionId)
    if (this.sessions.size === 0) {
      this.createSession()
      await this.flushPersistence()
    }
    return { ok: true, deletedId: sessionId, remainingCount: this.sessions.size }
  }

  /**
   * 显式恢复/重试某个中断（或已停止/失败）的轮次。
   * 安全底线（AGENTS.md §5 & §6）：若该轮存在未核实的写/执行副作用且未传 `confirmSideEffectsChecked: true`，
   * 强制拒绝并返回 `409 side_effects_unverified`，绝不静默重放有副作用的操作。
   */
  resumeTurn(
    sessionId: string,
    turnId: string,
    options: { readonly confirmSideEffectsChecked?: boolean } = {},
  ):
    | { ok: true; turn: ChatTurn; activeRun: ActiveRunSnapshot }
    | { ok: false; statusCode: number; code: string; message: string } {
    const session = this.sessions.get(sessionId)
    if (!session) {
      return { ok: false, statusCode: 404, code: 'session_not_found', message: '目标会话不存在。' }
    }
    const target = session.turns.find(t => t.id === turnId)
    if (!target) {
      return { ok: false, statusCode: 404, code: 'turn_not_found', message: '目标轮次不存在。' }
    }
    if (target.status === 'running') {
      return { ok: false, statusCode: 409, code: 'turn_already_running', message: '该轮次正在执行中。' }
    }
    if (target.recovery?.hasUnverifiedSideEffects && !options.confirmSideEffectsChecked) {
      return {
        ok: false,
        statusCode: 409,
        code: 'side_effects_unverified',
        message: '检测到该中断轮次存在未核实的写/执行副作用，请先核对工作区状态并显式确认后再重试。',
      }
    }
    return this.submitPrompt(sessionId, target.input)
  }

  /** 列出全部进程内会话（按最近更新时间倒序）。 */
  listSessions(): SessionSummary[] {
    return [...this.sessions.values()]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map(session => this.toSessionSummary(session))
  }

  /** 读取指定会话详情。 */
  getSession(sessionId: string): SessionDetail | null {
    const session = this.sessions.get(sessionId)
    return session ? this.toSessionDetail(session) : null
  }

  /** 订阅实时脱敏事件流，可选提供 lastEventId 按序补发断线期间遗漏事件（不重跑任何任务）。 */
  subscribe(
    listener: (event: WorkbenchStreamEvent) => void,
    lastEventId?: number,
  ): () => void {
    if (typeof lastEventId === 'number' && Number.isSafeInteger(lastEventId) && lastEventId >= 0) {
      for (const event of this.eventHistory) {
        if (event.id > lastEventId) {
          listener(event)
        }
      }
    }
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /**
   * 在指定会话中提交一条新问题并异步启动运行。
   * 强制单任务并发锁：已有任务运行时拒绝并返回冲突错误。
   */
  submitPrompt(sessionId: string, rawInput: string): {
    ok: true
    turn: ChatTurn
    activeRun: ActiveRunSnapshot
  } | {
    ok: false
    statusCode: number
    code: string
    message: string
  } {
    if (this.disposed) {
      return { ok: false, statusCode: 503, code: 'server_closing', message: '服务正在关闭，无法发起新任务。' }
    }
    if (!this.runtime) {
      return {
        ok: false,
        statusCode: 503,
        code: 'runtime_unavailable',
        message: this.runtimeError ?? '模型运行时未就绪，请检查工作区 .env 配置后重启服务。',
      }
    }
    const session = this.sessions.get(sessionId)
    if (!session) {
      return { ok: false, statusCode: 404, code: 'session_not_found', message: '目标会话不存在，请新建会话后重试。' }
    }
    const input = rawInput.trim()
    if (!input) {
      return { ok: false, statusCode: 400, code: 'empty_input', message: '请输入问题后再发送。' }
    }
    if (this.activeRun || this.activeController) {
      return {
        ok: false,
        statusCode: 409,
        code: 'run_in_progress',
        message: '当前已有任务正在执行，请等待完成或先点击停止。',
      }
    }

    const now = new Date().toISOString()
    if (session.turns.length === 0 && session.title === '新对话') {
      session.title = deriveSessionTitle(input)
    }
    session.updatedAt = now

    const turn: ChatTurn = {
      id: crypto.randomUUID(),
      sessionId: session.id,
      input,
      output: '',
      status: 'running',
      includedInContext: false,
      startedAt: now,
    }
    session.turns.push(turn)
    this.schedulePersist(session)

    const controller = new AbortController()
    this.activeController = controller
    this.activeTraceFileName = undefined
    const activeRun: ActiveRunSnapshot = {
      sessionId: session.id,
      turnId: turn.id,
      stage: 'preparing',
      stageLabel: '正在组装上下文与初始化运行…',
      stepCount: 0,
      startedAt: now,
      stopping: false,
    }
    this.activeRun = activeRun

    this.publish({
      type: 'run_started',
      sessionId: session.id,
      turn: { ...turn },
      activeRun: { ...activeRun },
    })

    // 显式快照当前会话的已完成历史消息，避免并发修改。
    const priorMessages = structuredClone(session.contextMessages)
    const runtime = this.runtime

    this.activeRunPromise = (async () => {
      try {
        const result = await runtime.runWithHistory(input, {
          signal: controller.signal,
          initialMessages: priorMessages,
          sessionId: session.id,
        })
        const finishedAt = new Date().toISOString()
        const succeeded = result.stopReason === 'completed' && result.output.trim().length > 0
        const finalStatus: ChatTurn['status'] = succeeded
          ? 'completed'
          : result.stopReason === 'cancelled'
            ? 'stopped'
            : 'error'
        const hint = !succeeded ? formatTurnHint(result.stopReason, result.detail) : undefined

        const updatedTurn: ChatTurn = {
          ...turn,
          output: result.output || hint || '',
          status: finalStatus,
          ...(result.roundId ? { roundId: result.roundId } : this.activeRun?.roundId ? { roundId: this.activeRun.roundId } : {}),
          stopReason: result.stopReason,
          ...(result.detail ? { detail: result.detail } : {}),
          durationMs: result.durationMs,
          ...(result.usage ? { usage: result.usage } : {}),
          includedInContext: succeeded,
          finishedAt,
        }

        const idx = session.turns.findIndex(item => item.id === turn.id)
        if (idx >= 0) session.turns[idx] = updatedTurn
        session.updatedAt = finishedAt
        if (updatedTurn.roundId) session.lastRoundId = updatedTurn.roundId

        // Why: 仅成功完成的问答进入后续多轮上下文；失败/取消轮次保留在 UI 与轨迹中，不污染下一轮模型输入。
        if (succeeded) {
          session.contextMessages.push(
            { role: 'user', content: input },
            { role: 'assistant', content: result.output, toolCalls: [] },
          )
        }

        const live = updatedTurn.roundId ? this.liveTraces.get(updatedTurn.roundId) : undefined
        const summary = live ? this.summarizeLive(live) : undefined

        this.activeRun = null
        this.activeController = null
        this.schedulePersist(session)

        this.publish({
          type: 'run_finished',
          sessionId: session.id,
          turn: { ...updatedTurn },
          ...(summary ? { summary } : {}),
          activeRun: null,
        })
        if (succeeded && this.runtime) {
          this.publish({ type: 'memory_changed', snapshot: this.runtime.getMemorySnapshot() })
        }
      } catch (error) {
        const finishedAt = new Date().toISOString()
        const message = error instanceof Error ? error.message : '执行过程中出现未知错误。'
        const updatedTurn: ChatTurn = {
          ...turn,
          output: message,
          status: 'error',
          ...(this.activeRun?.roundId ? { roundId: this.activeRun.roundId } : {}),
          stopReason: 'error',
          detail: 'internal_error',
          finishedAt,
        }
        const idx = session.turns.findIndex(item => item.id === turn.id)
        if (idx >= 0) session.turns[idx] = updatedTurn
        session.updatedAt = finishedAt
        this.activeRun = null
        this.activeController = null
        this.schedulePersist(session)

        this.publish({
          type: 'run_finished',
          sessionId: session.id,
          turn: { ...updatedTurn },
          activeRun: null,
        })
      } finally {
        this.activeRunPromise = null
      }
    })()

    return { ok: true, turn: { ...turn }, activeRun: { ...activeRun } }
  }

  /** 请求停止当前正在执行的任务（幂等）。 */
  stopActiveRun(): { stopped: boolean; activeRun: ActiveRunSnapshot | null } {
    if (!this.activeRun || !this.activeController) {
      return { stopped: false, activeRun: null }
    }
    this.activeRun = {
      ...this.activeRun,
      stage: 'stopping',
      stageLabel: '正在取消模型/工具请求并结算轨迹…',
      stopping: true,
    }
    this.publish({
      type: 'run_stage',
      activeRun: { ...this.activeRun },
    })
    this.activeController.abort()
    return { stopped: true, activeRun: { ...this.activeRun } }
  }

  /** 列出全部可查看轨迹（合并当前进程 live 轨迹与磁盘历史 runs/*.jsonl）。 */
  async listTraces(): Promise<TraceRoundSummary[]> {
    const diskSummaries = await listDiskTraces(this.runsDirectory)
    const merged = new Map<string, TraceRoundSummary>()
    for (const item of diskSummaries) {
      merged.set(item.roundId, item)
    }
    for (const live of this.liveTraces.values()) {
      merged.set(live.roundId, this.summarizeLive(live))
    }
    return [...merged.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt))
  }

  /** 读取单条 Round 的完整脱敏轨迹详情（优先读内存最新实时缓冲，回退磁盘只读文件）。 */
  async getTrace(roundId: string): Promise<TraceRoundDetail | null> {
    const live = this.liveTraces.get(roundId)
    if (live) {
      return {
        summary: this.summarizeLive(live),
        records: structuredClone(live.records),
      }
    }
    return readDiskTrace(this.runsDirectory, roundId)
  }

  /** 只读列出 runs/evals/ 下的全部历史评测运行摘要。 */
  async listEvals(): Promise<EvalRunListItem[]> {
    return listEvalRuns(this.evalsDirectory)
  }

  /** 只读获取单次评测完整详情（防路径穿越）。 */
  async getEvalRun(runId: string): Promise<EvalRunSummary | null> {
    return readEvalRun(this.evalsDirectory, runId)
  }

  /** 只读对比两次评测运行（Baseline vs Candidate）。 */
  async compareEvals(baselineRunId: string, candidateRunId: string): Promise<EvalComparison | null> {
    const [baseline, candidate] = await Promise.all([
      readEvalRun(this.evalsDirectory, baselineRunId),
      readEvalRun(this.evalsDirectory, candidateRunId),
    ])
    if (!baseline || !candidate) return null
    return compareEvalRuns(baseline, candidate)
  }

  /** 只读加载某次评测中单条 Trial 的脱敏轨迹，复用白盒轨迹面板展示格式。 */
  async getEvalTrialTrace(runId: string, roundId: string): Promise<TraceRoundDetail | null> {
    const payload = await readEvalTrialTrace(this.evalsDirectory, runId, roundId)
    if (!payload) return null
    const summary = summarizeTraceRecords(payload.roundId, payload.records, {
      source: 'disk',
      malformedLines: payload.malformedLines,
      fileName: payload.fileName,
    })
    return { summary, records: payload.records }
  }

  /** 安全销毁：先取消在途运行与挂起审批并等待轨迹排空，再关闭底层 Cordis Runtime。 */
  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    if (this.pendingApproval) {
      const pending = this.pendingApproval
      this.pendingApproval = null
      pending.cleanup()
      pending.reject(new Error('server_disposed'))
    }
    if (this.activeController) {
      this.activeController.abort()
    }
    if (this.activeRunPromise) {
      await this.activeRunPromise.catch(() => {})
    }
    await this.flushPersistence()
    if (this.runtime) {
      await this.runtime.dispose()
      this.runtime = null
    }
    this.listeners.clear()
  }

  /** 将当前会话快照排入串行原子落盘队列，防止并发写同一会话文件。 */
  private schedulePersist(session: MutableSession): void {
    const snapshot: PersistedSession = {
      formatVersion: STATE_STORE_FORMAT_VERSION,
      id: session.id,
      title: session.title,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      permissionMode: this.permissionMode,
      ...(session.lastRoundId ? { lastRoundId: session.lastRoundId } : {}),
      ...(session.forkedFrom ? { forkedFrom: { ...session.forkedFrom } } : {}),
      turns: session.turns.map(t => ({ ...t })),
      contextMessages: structuredClone(session.contextMessages),
    }
    this.persistChain = this.persistChain
      .then(() => this.stateStore.save(snapshot))
      .catch(() => {
        // 持久化异常不撕裂主执行循环；下次保存或重启时按原子快照自愈
      })
  }

  /** 等待所有待落盘的会话快照全部安全写入磁盘。 */
  async flushPersistence(): Promise<void> {
    await this.persistChain.catch(() => {})
  }

  /** 处理脱敏后的模型流式正文增量并实时推送给前端。 */
  private handleTextDelta(delta: string): void {
    if (!delta || !this.activeRun || this.activeRun.stopping) return
    const nextStreaming = `${this.activeRun.streamingText ?? ''}${delta}`
    this.activeRun = {
      ...this.activeRun,
      streamingText: nextStreaming,
    }
    const session = this.sessions.get(this.activeRun.sessionId)
    if (session) {
      const idx = session.turns.findIndex(item => item.id === this.activeRun!.turnId)
      if (idx >= 0) {
        session.turns[idx] = { ...session.turns[idx]!, output: nextStreaming }
      }
    }
    this.publish({
      type: 'text_delta',
      sessionId: this.activeRun.sessionId,
      turnId: this.activeRun.turnId,
      delta,
    })
  }

  /** 处理来自 JsonlTrace 的已落盘、已脱敏轨迹事件并实时推进阶段展示。 */
  private handleRedactedRecord(record: LoopTraceRecord): void {
    let buffer = this.liveTraces.get(record.roundId)
    if (!buffer) {
      buffer = {
        roundId: record.roundId,
        sessionId: this.activeRun?.sessionId,
        turnId: this.activeRun?.turnId,
        fileName: this.activeTraceFileName,
        records: [],
      }
      this.liveTraces.set(record.roundId, buffer)
    } else if (!buffer.fileName && this.activeTraceFileName) {
      buffer.fileName = this.activeTraceFileName
    }
    buffer.records.push(structuredClone(record))

    if (this.activeRun) {
      const next: ActiveRunSnapshot = {
        ...this.activeRun,
        roundId: record.roundId,
      }
      const session = this.sessions.get(next.sessionId)
      if (session) {
        const turn = session.turns.find(item => item.id === next.turnId)
        if (turn && !turn.roundId) {
          const idx = session.turns.indexOf(turn)
          session.turns[idx] = { ...turn, roundId: record.roundId }
          session.lastRoundId = record.roundId
          this.schedulePersist(session)
        }
      }

      if (!next.stopping) {
        const update = this.deriveStageFromRecord(next, record)
        this.activeRun = update
      } else {
        this.activeRun = next
      }
    }

    const summary = this.summarizeLive(buffer)
    this.publish({
      type: 'trace_record',
      ...(buffer.sessionId ? { sessionId: buffer.sessionId } : {}),
      ...(buffer.turnId ? { turnId: buffer.turnId } : {}),
      roundId: record.roundId,
      record: structuredClone(record),
      summary,
      activeRun: this.activeRun ? { ...this.activeRun } : null,
    })
  }

  private deriveStageFromRecord(current: ActiveRunSnapshot, record: LoopTraceRecord): ActiveRunSnapshot {
    if (record.type === 'round_started') {
      return { ...current, stage: 'preparing', stageLabel: '已建立 Round，正在准备模型请求…' }
    }
    if (record.type === 'model_request') {
      const stepCount = current.stepCount + 1
      return {
        ...current,
        stepCount,
        stage: 'model_request',
        stageLabel: `第 ${stepCount} 步 · 模型推理中${this.runtime?.thinking === 'enabled' ? '（已启用原生思考）' : ''}…`,
        activeToolName: undefined,
        activeToolPath: undefined,
        streamingText: '',
      }
    }
    if (record.type === 'model_response') {
      if (record.response.message.toolCalls.length > 0) {
        const toolInfo = extractToolTarget(record)
        return {
          ...current,
          stage: 'tool_executing',
          stageLabel: toolInfo.target
            ? `正在执行 ${toolInfo.name ?? '工具'} · ${toolInfo.target}`
            : `正在执行工具 ${toolInfo.name ?? ''}…`,
          ...(toolInfo.name ? { activeToolName: toolInfo.name } : {}),
          ...(toolInfo.target ? { activeToolPath: toolInfo.target } : {}),
        }
      }
      return {
        ...current,
        stage: 'finalizing',
        stageLabel: '正在整理最终回答并收尾轨迹…',
        activeToolName: undefined,
        activeToolPath: undefined,
      }
    }
    if (record.type === 'tool_result') {
      const stage: RunStage = 'model_request'
      return {
        ...current,
        stage,
        stageLabel: `工具返回 (${record.result.status})，正在组织下一步推理…`,
      }
    }
    return current
  }

  private summarizeLive(buffer: LiveTraceBuffer): TraceRoundSummary {
    return summarizeTraceRecords(buffer.roundId, buffer.records, {
      source: 'live',
      sessionId: buffer.sessionId,
      turnId: buffer.turnId,
      fileName: buffer.fileName,
    })
  }

  private publish(
    payload:
      | Omit<Extract<WorkbenchStreamEvent, { type: 'run_started' }>, 'id' | 'at'>
      | Omit<Extract<WorkbenchStreamEvent, { type: 'run_stage' }>, 'id' | 'at'>
      | Omit<Extract<WorkbenchStreamEvent, { type: 'trace_record' }>, 'id' | 'at'>
      | Omit<Extract<WorkbenchStreamEvent, { type: 'run_finished' }>, 'id' | 'at'>
      | Omit<Extract<WorkbenchStreamEvent, { type: 'permission_changed' }>, 'id' | 'at'>
      | Omit<Extract<WorkbenchStreamEvent, { type: 'approval_required' }>, 'id' | 'at'>
      | Omit<Extract<WorkbenchStreamEvent, { type: 'approval_resolved' }>, 'id' | 'at'>
      | Omit<Extract<WorkbenchStreamEvent, { type: 'context_stats' }>, 'id' | 'at'>
      | Omit<Extract<WorkbenchStreamEvent, { type: 'memory_changed' }>, 'id' | 'at'>
      | Omit<Extract<WorkbenchStreamEvent, { type: 'memory_recall' }>, 'id' | 'at'>
      | Omit<Extract<WorkbenchStreamEvent, { type: 'text_delta' }>, 'id' | 'at'>
      | Omit<Extract<WorkbenchStreamEvent, { type: 'project_switched' }>, 'id' | 'at'>,
  ): void {
    const event = {
      ...payload,
      id: this.nextEventId++,
      at: new Date().toISOString(),
    } as WorkbenchStreamEvent
    this.eventHistory.push(event)
    if (this.eventHistory.length > MAX_EVENT_HISTORY) {
      this.eventHistory.splice(0, this.eventHistory.length - MAX_EVENT_HISTORY)
    }
    for (const listener of this.listeners) {
      try {
        listener(event)
      } catch {
        // 单个客户端断开或异常不能影响其他订阅者与主执行循环。
      }
    }
  }

  private toSessionSummary(session: MutableSession): SessionSummary {
    const hasInterruptedTurn = session.turns.some(t => t.status === 'interrupted')
    const usage = aggregateModelUsage(session.turns.map(t => t.usage))
    return {
      id: session.id,
      title: session.title,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      turnCount: session.turns.length,
      contextTurnCount: Math.floor(session.contextMessages.length / 2),
      ...(session.lastRoundId ? { lastRoundId: session.lastRoundId } : {}),
      ...(hasInterruptedTurn ? { hasInterruptedTurn: true } : {}),
      ...(session.forkedFrom ? { forkedFrom: { ...session.forkedFrom } } : {}),
      ...(usage ? { usage } : {}),
    }
  }

  private toSessionDetail(session: MutableSession): SessionDetail {
    return {
      ...this.toSessionSummary(session),
      turns: session.turns.map(turn => ({ ...turn })),
    }
  }
}
