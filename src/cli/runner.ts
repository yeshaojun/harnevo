/**
 * CLI 执行器（支持统一本地网页工作台、终端交互 REPL 含动态权限切换与审批、以及单次命令）。
 *
 * 职责：连接终端 I/O、本地 Web 工作台与统一运行时 Recipe，确保每次运行结束后及收到 SIGINT/SIGTERM 时
 * 都完整执行安全停机与 Cordis 级联 `dispose()`，不残留悬挂资源。
 * 边界与依赖方向：仅通过公开出口依赖 `kernel`、`plugins/permission`、`recipes/unified` 与 `web`。
 */

import { spawn } from 'node:child_process'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import {
  aggregateModelUsage,
  summarizeTokenUsage,
  type HarnessRuntime,
  type LoopResult,
  type Message,
  type ModelUsage,
} from '../kernel/index.js'
import type { ContextStrategy } from '../plugins/context-managed/index.js'
import {
  formatMemoryModeLabel,
  normalizeMemoryMode,
  type MemoryMode,
} from '../plugins/memory-mindmem/index.js'
import {
  formatPermissionModeLabel,
  normalizePermissionMode,
  type ApprovalRequest,
  type ApprovalResolution,
  type PermissionMode,
} from '../plugins/permission/index.js'
import {
  ProjectRegistryStore,
  expandHomePath,
  resolveProjectRunsDirectory,
  validateProjectDirectory,
} from '../plugins/project-registry/index.js'
import {
  FileStateStore,
  STATE_STORE_FORMAT_VERSION,
  type PersistedSession,
  type PersistedTurn,
} from '../plugins/state-store/index.js'
import {
  createUnifiedRuntime,
  type HarnessMode,
  type UnifiedRuntime,
} from '../recipes/unified/index.js'
import { startWorkbenchServer, type WorkbenchServer, type WorkbenchServerOptions } from '../web/index.js'
import { formatCliUsage, parseCliArgs } from './args.js'

/** 可注入的 CLI 运行环境（用于行为测试隔离终端、浏览器打开与进程信号）。 */
export interface CliDeps {
  writeOut?: (line: string) => void
  writeErr?: (line: string) => void
  createRuntime?: (
    onLifecycleLog: (msg: string) => void,
    mode?: HarnessMode,
    permissionMode?: PermissionMode,
    contextStrategy?: ContextStrategy,
    memoryMode?: MemoryMode,
  ) => Promise<HarnessRuntime>
  startWorkbench?: (options: WorkbenchServerOptions) => Promise<WorkbenchServer>
  openBrowser?: (url: string) => Promise<boolean>
  workspaceRoot?: string
  input?: NodeJS.ReadableStream
  output?: NodeJS.WritableStream
  registerSigint?: (handler: () => void) => () => void
  registerSigterm?: (handler: () => void) => () => void
}

/** 运行时类型守卫：判断是否具备统一运行时的动态权限控制能力（便于兼容探针替身）。 */
function isUnifiedRuntime(runtime: HarnessRuntime): runtime is UnifiedRuntime {
  return (
    typeof (runtime as Partial<UnifiedRuntime>).setPermissionMode === 'function' &&
    typeof (runtime as Partial<UnifiedRuntime>).setApprovalHandler === 'function'
  )
}

/** 跨平台尝试使用系统默认浏览器打开本地 URL；失败时返回 false 交由终端提示手动访问。 */
function defaultOpenBrowser(url: string): Promise<boolean> {
  return new Promise((resolveOpen) => {
    try {
      const cmd =
        process.platform === 'darwin'
          ? { bin: 'open', args: [url] }
          : process.platform === 'win32'
            ? { bin: 'cmd', args: ['/c', 'start', '', url] }
            : { bin: 'xdg-open', args: [url] }
      const child = spawn(cmd.bin, cmd.args, { detached: true, stdio: 'ignore' })
      child.once('error', () => resolveOpen(false))
      child.unref()
      resolveOpen(true)
    } catch {
      resolveOpen(false)
    }
  })
}

/** 解析 REPL 审批回复（y=允许一次 / a=本会话放行 / n=拒绝）。 */
function parseReplApprovalInput(raw: string): ApprovalResolution {
  const normalized = raw.trim().toLowerCase()
  if (normalized === 'y' || normalized === 'yes') {
    return { decision: 'allow_once' }
  }
  if (normalized === 'a' || normalized === 'all' || normalized === 'always') {
    return { decision: 'allow_session' }
  }
  return { decision: 'deny', reason: normalized && normalized !== 'n' && normalized !== 'no' ? normalized : '终端用户拒绝' }
}

/**
 * 运行 Harnevo CLI 并返回进程退出码（0 表示正常结束，非 0 表示参数或执行错误）。
 */
export async function runCli(rawArgs: readonly string[], deps: CliDeps = {}): Promise<number> {
  const writeOut = deps.writeOut ?? ((line: string) => process.stdout.write(`${line}\n`))
  const writeErr = deps.writeErr ?? ((line: string) => process.stderr.write(`${line}\n`))
  const bootstrapWorkspaceRoot = resolve(deps.workspaceRoot ?? process.cwd())
  let workspaceRoot = bootstrapWorkspaceRoot
  const projectRegistry = new ProjectRegistryStore()
  let streamedInCurrentRun = false
  const createRuntime =
    deps.createRuntime ??
    (async (
      _onLifecycleLog: (msg: string) => void,
      _mode: HarnessMode = 'coding',
      permissionMode: PermissionMode = 'ask',
      contextStrategy: ContextStrategy = 'managed',
      memoryMode?: MemoryMode,
    ) => {
      const runsInfo = await resolveProjectRunsDirectory(workspaceRoot)
      return createUnifiedRuntime({
        permissionMode,
        contextStrategy,
        ...(memoryMode ? { memoryMode } : {}),
        workspaceRoot,
        runsDirectory: runsInfo.runsDirectory,
        fallbackConfigRoots: [bootstrapWorkspaceRoot],
        onProgress: message => writeOut(`[progress] ${message}`),
        onTracePath: path => writeOut(`[trace] ${path}`),
        onTextDelta: (delta) => {
          streamedInCurrentRun = true
          ;(deps.output ?? process.stdout).write(delta)
        },
      })
    })
  const startWorkbench = deps.startWorkbench ?? startWorkbenchServer
  const openBrowser = deps.openBrowser ?? defaultOpenBrowser
  const registerSigint =
    deps.registerSigint ??
    ((handler: () => void) => {
      process.once('SIGINT', handler)
      return () => {
        process.off('SIGINT', handler)
      }
    })
  const registerSigterm =
    deps.registerSigterm ??
    ((handler: () => void) => {
      process.once('SIGTERM', handler)
      return () => {
        process.off('SIGTERM', handler)
      }
    })

  const parsed = parseCliArgs(rawArgs)
  if (parsed.mode === 'help') {
    writeOut(formatCliUsage())
    return 0
  }
  if (parsed.mode === 'error') {
    writeErr(`错误：${parsed.message}`)
    writeErr('')
    writeErr(formatCliUsage())
    return 1
  }

  if (parsed.workspace) {
    const check = await validateProjectDirectory(expandHomePath(parsed.workspace))
    if (!check.ok) {
      writeErr(`错误：${check.message}`)
      return 1
    }
    workspaceRoot = check.realPath
  }

  // 默认模式：启动统一本地 Web 聊天、权限治理与轨迹工作台
  if (parsed.mode === 'web') {
    let server: WorkbenchServer
    try {
      server = await startWorkbench({
        mode: parsed.harnessMode,
        permissionMode: parsed.permissionMode,
        ...(parsed.contextStrategy ? { contextStrategy: parsed.contextStrategy } : {}),
        ...(parsed.memoryMode ? { memoryMode: parsed.memoryMode } : {}),
        workspaceRoot,
        ...(parsed.port !== undefined ? { port: parsed.port } : {}),
      })
    } catch (error) {
      writeErr(`启动本地工作台失败：${error instanceof Error ? error.message : String(error)}`)
      return 1
    }

    const state = await server.getState()
    const effectivePermission = state.permissionMode ?? parsed.permissionMode
    writeOut('')
    writeOut('  Harnevo Observatory · 统一本地聊天、权限治理与白盒轨迹工作台')
    writeOut(`  访问地址:  ${server.url}`)
    writeOut(`  工作目录:  ${state.workspaceRoot}`)
    writeOut(`  权限模式:  ${formatPermissionModeLabel(effectivePermission)}${state.toolNames.length ? `（当前可见工具: ${state.toolNames.join(', ')}）` : ''}`)
    writeOut(`  上下文策:  ${state.contextStrategy ?? parsed.contextStrategy ?? 'managed'}（L1 微压缩 + L2 摘要 + 优雅收尾）`)
    const effectiveMemoryMode = state.memoryMode ?? parsed.memoryMode ?? 'auto'
    writeOut(`  长期记忆:  ${formatMemoryModeLabel(effectiveMemoryMode)}（按项目隔离于 runs/memory/）`)
    if (state.skills && state.skills.length > 0) {
      const preview = state.skills.slice(0, 8).map(s => s.name).join(', ')
      writeOut(`  已载技能:  ${state.skills.length} 个（${preview}${state.skills.length > 8 ? ` 等` : ''}）`)
    }
    writeOut(`  运行状态:  ${state.runtimeReady ? '就绪（已加载工作区模型配置，可在页面顶部实时切换权限）' : `未就绪（${state.runtimeError ?? '缺少 .env'}）`}`)
    if (state.thinking) {
      writeOut(`  原生思考:  ${state.thinking}`)
    }
    writeOut('  退出方式:  按 Ctrl+C 安全取消在途任务并排空轨迹')
    writeOut('')

    if (parsed.open) {
      const opened = await openBrowser(server.url)
      if (!opened) {
        writeOut(`提示：未能自动拉起浏览器，请手动打开 ${server.url}`)
      }
    }

    let detachSigint = () => {}
    let detachSigterm = () => {}
    try {
      await new Promise<void>((resolveWait) => {
        let settled = false
        const shutdown = () => {
          if (settled) return
          settled = true
          resolveWait()
        }
        detachSigint = registerSigint(shutdown)
        detachSigterm = registerSigterm(shutdown)
      })
    } finally {
      detachSigint()
      detachSigterm()
    }

    writeOut('\n正在取消在途任务并安全关闭 Harnevo 工作台…')
    await server.close()
    writeOut('Harnevo 工作台已安全关闭。')
    return 0
  }

  let runtime: HarnessRuntime
  try {
    runtime = await createRuntime(
      event => writeOut(`[lifecycle] ${event}`),
      parsed.harnessMode,
      parsed.permissionMode,
      parsed.contextStrategy,
      parsed.memoryMode,
    )
  } catch (error) {
    writeErr(error instanceof Error ? error.message : '运行时初始化失败。')
    return 1
  }

  const formatUsageLine = (usage: ModelUsage): string => {
    const s = summarizeTokenUsage(usage)!
    const parts = [
      `total=${s.totalTokens}`,
      `input=${s.inputTokens}`,
      `output=${s.outputTokens}`,
    ]
    if (s.cachedInputTokens !== undefined && s.uncachedInputTokens !== undefined && s.cacheHitRate !== undefined) {
      parts.push(
        `cached=${s.cachedInputTokens}`,
        `uncached=${s.uncachedInputTokens}`,
        `cacheHit=${(s.cacheHitRate * 100).toFixed(1)}%`,
      )
    }
    if (s.cacheCreationInputTokens !== undefined) {
      parts.push(`cacheWrite=${s.cacheCreationInputTokens}`)
    }
    return `[usage] ${parts.join(' ')}`
  }

  const showResult = (result: LoopResult) => {
    if (streamedInCurrentRun) {
      ;(deps.output ?? process.stdout).write('\n')
      streamedInCurrentRun = false
    } else {
      writeOut(result.output || '本次运行未生成最终回答。')
    }
    writeOut(`[meta] stopReason=${result.stopReason} durationMs=${result.durationMs}${result.detail ? ` detail=${result.detail}` : ''}`)
    if (result.usage) writeOut(formatUsageLine(result.usage))
  }

  if (parsed.mode === 'run') {
    const controller = new AbortController()
    const detachSigint = registerSigint(() => {
      controller.abort()
    })

    try {
      const result = await runtime.run(parsed.prompt, controller.signal)
      showResult(result)
      return result.stopReason === 'completed' ? 0 : 1
    } finally {
      detachSigint()
      await runtime.dispose()
    }
  }

  // 终端交互式 REPL 模式（harnevo chat / harnevo repl）
  const inputStream = deps.input ?? process.stdin
  const outputStream = deps.output ?? process.stdout
  const isTty = Boolean(inputStream === process.stdin && process.stdin.isTTY)
  const rl = createInterface({
    input: inputStream,
    output: outputStream,
    terminal: isTty,
  })

  let interrupted = false
  let exitRequested = false
  let closed = false
  const activeController = new AbortController()
  const queuedLines: string[] = []
  let pendingApproval:
    | {
        resolve: (res: ApprovalResolution) => void
        reject: (err: Error) => void
      }
    | null = null

  const bindReplApprovalHandler = (targetRuntime: HarnessRuntime) => {
    if (!isUnifiedRuntime(targetRuntime)) return
    targetRuntime.setApprovalHandler((request: ApprovalRequest, signal: AbortSignal) => {
      if (signal.aborted) {
        return Promise.reject(new Error('approval_aborted'))
      }
      if (closed || interrupted) {
        return Promise.resolve({ decision: 'deny', reason: '终端会话已关闭' })
      }
      writeOut('')
      writeOut(`[approval] 请求执行 ${request.toolName} (${request.sideEffect}) · ${request.summary}`)
      writeOut(`[approval] 参数预览: ${request.argsPreview.replace(/\n/g, ' ')}`)
      writeOut('[approval] 是否放行？输入 y（允许一次）/ a（本会话放行）/ n（拒绝）并回车：')
      if (isTty) {
        outputStream.write('approve [y/a/n]> ')
      }

      return new Promise<ApprovalResolution>((resolveApproval, rejectApproval) => {
        const onAbort = () => {
          if (pendingApproval?.resolve === wrappedResolve) {
            pendingApproval = null
          }
          rejectApproval(new Error('approval_aborted'))
        }
        const wrappedResolve = (resolution: ApprovalResolution) => {
          signal.removeEventListener('abort', onAbort)
          resolveApproval(resolution)
        }
        const wrappedReject = (err: Error) => {
          signal.removeEventListener('abort', onAbort)
          rejectApproval(err)
        }
        signal.addEventListener('abort', onAbort, { once: true })
        pendingApproval = { resolve: wrappedResolve, reject: wrappedReject }
      })
    })
  }
  bindReplApprovalHandler(runtime)

  const handleInterrupt = () => {
    interrupted = true
    if (pendingApproval) {
      const pending = pendingApproval
      pendingApproval = null
      pending.reject(new Error('approval_aborted'))
    }
    activeController.abort()
    rl.close()
  }

  // Why: readline 在 TTY 模式下会自行拦截 Ctrl+C 并发出 'SIGINT' 事件，同时兜底监听进程 SIGINT。
  rl.on('SIGINT', handleInterrupt)
  const detachSigint = registerSigint(handleInterrupt)

  const currentPermLabel = isUnifiedRuntime(runtime)
    ? formatPermissionModeLabel(runtime.permissionMode)
    : formatPermissionModeLabel(parsed.permissionMode)

  // 统一运行时在 REPL 下接入持久化会话存储，支持跨重启 --resume 续聊与 /sessions 管理
  let stateStore = isUnifiedRuntime(runtime)
    ? new FileStateStore({ directory: join(runtime.runsDirectory, 'sessions') })
    : null
  let currentSession: {
    id: string
    title: string
    createdAt: string
    updatedAt: string
    turns: PersistedTurn[]
    contextMessages: Message[]
    lastRoundId?: string
  } | null = null

  const replMemoryUsages: ModelUsage[] = []

  const createFreshReplSession = () => {
    const now = new Date().toISOString()
    replMemoryUsages.length = 0
    currentSession = {
      id: crypto.randomUUID(),
      title: '终端会话',
      createdAt: now,
      updatedAt: now,
      turns: [],
      contextMessages: [],
    }
  }

  const persistReplSession = async () => {
    if (!stateStore || !currentSession) return
    const snapshot: PersistedSession = {
      formatVersion: STATE_STORE_FORMAT_VERSION,
      id: currentSession.id,
      title: currentSession.title,
      createdAt: currentSession.createdAt,
      updatedAt: currentSession.updatedAt,
      ...(isUnifiedRuntime(runtime) ? { permissionMode: runtime.permissionMode } : {}),
      ...(currentSession.lastRoundId ? { lastRoundId: currentSession.lastRoundId } : {}),
      turns: currentSession.turns,
      contextMessages: currentSession.contextMessages,
    }
    await stateStore.save(snapshot)
  }

  const loadReplSessionByTarget = async (target: string): Promise<boolean> => {
    if (!stateStore || !isUnifiedRuntime(runtime)) return false
    const loaded = await stateStore.loadAndRecover(runtime.runsDirectory)
    const found =
      target === 'latest'
        ? loaded.sessions[0]
        : loaded.sessions.find(s => s.id === target || s.id.startsWith(target))
    if (!found) return false
    currentSession = {
      id: found.id,
      title: found.title,
      createdAt: found.createdAt,
      updatedAt: found.updatedAt,
      turns: [...found.turns],
      contextMessages: structuredClone([...found.contextMessages]),
      ...(found.lastRoundId ? { lastRoundId: found.lastRoundId } : {}),
    }
    const ctxCount = Math.floor(found.contextMessages.length / 2)
    writeOut(`已恢复会话 [${found.id.slice(0, 8)}] "${found.title}"（已完成上下文 ${ctxCount} 轮）。`)
    const interrupted = found.turns.filter(t => t.status === 'interrupted')
    for (const item of interrupted) {
      writeOut(`[recovery] 上次中断轮次："${item.input.slice(0, 40)}" — ${item.recovery?.summary ?? '请核对状态后继续'}`)
    }
    return true
  }

  if (stateStore) {
    if (parsed.resume) {
      const ok = await loadReplSessionByTarget(parsed.resume)
      if (!ok) {
        writeOut(`未找到可恢复的会话 "${parsed.resume}"，已新建空白会话。`)
        createFreshReplSession()
      }
    } else {
      createFreshReplSession()
    }
  }

  const currentMemoryLabel = isUnifiedRuntime(runtime)
    ? formatMemoryModeLabel(runtime.memoryMode)
    : formatMemoryModeLabel(parsed.memoryMode ?? 'auto')

  writeOut(`Harnevo 终端交互模式已启动（项目：${workspaceRoot} · 权限：${currentPermLabel} · 记忆：${currentMemoryLabel}）。输入问题运行，/memory 管理长期记忆，/project 切换项目，/skills 查看技能，/usage 查看用量，/permission 切换权限，/sessions 续聊，/help 查看命令，/exit 或 Ctrl+C 退出。`)

  const showPrompt = () => {
    if (isTty && !closed && !exitRequested && !interrupted) {
      outputStream.write('harnevo> ')
    }
  }

  let processing = false
  let doneResolve!: () => void
  const donePromise = new Promise<void>(r => { doneResolve = r })

  const maybeFinish = () => {
    if (!processing && (exitRequested || interrupted || (closed && queuedLines.length === 0))) {
      doneResolve()
    }
  }

  const handleReplLine = async (line: string): Promise<void> => {
    const trimmed = line.trim()
    if (!trimmed) {
      showPrompt()
      return
    }
    if (trimmed === '/exit' || trimmed === '/quit') {
      exitRequested = true
      rl.close()
      return
    }
    if (trimmed === '/help') {
      writeOut(
        '可用交互命令：/help（帮助）、/memory [mode <off|fast|auto|mind>|consolidate|delete <id>|clear]（长期记忆管理）、/project [目录路径]（查看或切换项目目录）、/skills（列出已加载技能）、/usage（查看当前会话 Token 与缓存统计）、/permission [ask|auto-edit|full-auto]（切换权限）、/grants [clear]（会话授权）、/sessions（列出历史会话）、/resume <id|latest>（恢复续聊）、/new（新建会话）、/exit 或 /quit（退出）。',
      )
      showPrompt()
      return
    }
    if (trimmed === '/memory' || trimmed.startsWith('/memory ')) {
      if (!isUnifiedRuntime(runtime)) {
        writeOut('当前运行时未启用长期记忆模块。')
        showPrompt()
        return
      }
      const subArgs = trimmed.slice('/memory'.length).trim()
      if (!subArgs || subArgs === 'status') {
        const snap = runtime.getMemorySnapshot()
        const lastRecall = runtime.getLastMemoryRecall()
        writeOut(
          `长期记忆状态：模式=${formatMemoryModeLabel(snap.mode)} | 活跃状态槽=${snap.activeSlotCount}/${snap.totalSlotCount} | 情节记录=${snap.episodeCount}（待巩固 ${snap.pendingEpisodeCount} 条）`,
        )
        if (lastRecall) {
          const route = typeof lastRecall.debugMetadata?.route === 'string' ? lastRecall.debugMetadata.route : lastRecall.strategy
          const prov = Array.isArray(lastRecall.debugMetadata?.provenanceAddedIds)
            ? (lastRecall.debugMetadata!.provenanceAddedIds as string[])
            : []
          writeOut(
            `最近召回：route=${route} slots=${lastRecall.selectedSlotIds?.length ?? 0} episodes=${lastRecall.recalledEpisodes.length}${prov.length ? ` provenance=+${prov.length}` : ''} latency=${lastRecall.latencyMs}ms`,
          )
        }
        if (snap.entries.length === 0) {
          writeOut('（当前尚无已巩固的状态槽；每轮对话完成后会自动后台提取，也可输入 /memory consolidate 手动重试）')
        } else {
          writeOut('已存储状态槽（可用 /memory delete <id> 删除单条）：')
          for (const e of snap.entries.slice(0, 20)) {
            writeOut(
              `  - [${e.id}] ${e.dimension} (${e.status}/${e.epistemic}${e.scope ? ` · 情境:${e.scope}` : ''}): ${e.content}`,
            )
          }
          if (snap.entries.length > 20) {
            writeOut(`  … 共 ${snap.entries.length} 条，仅展示前 20 条`)
          }
        }
        showPrompt()
        return
      }

      if (subArgs.startsWith('mode ')) {
        const rawMode = subArgs.slice('mode '.length).trim()
        const nextMode = normalizeMemoryMode(rawMode)
        if (!nextMode) {
          writeOut('无效记忆模式，仅支持 off、fast、auto、mind。')
        } else {
          runtime.setMemoryMode(nextMode)
          writeOut(`已切换长期记忆模式为：${formatMemoryModeLabel(runtime.memoryMode)}`)
        }
        showPrompt()
        return
      }

      if (subArgs === 'consolidate') {
        writeOut('正在整理并巩固当前项目的未处理对话情节…')
        try {
          const res = await runtime.consolidateMemory(activeController.signal)
          if (res.processedTurns === 0) {
            writeOut('暂无新增待巩固的对话记录。')
          } else {
            writeOut(
              `记忆巩固完成：处理 ${res.processedTurns} 条情节，耗时 ${res.latencyMs}ms${res.summary ? `（${res.summary}）` : ''}。`,
            )
          }
        } catch (error) {
          writeOut(`记忆巩固失败：${error instanceof Error ? error.message : String(error)}`)
        }
        showPrompt()
        return
      }

      if (subArgs.startsWith('delete ')) {
        const slotId = subArgs.slice('delete '.length).trim()
        if (!slotId) {
          writeOut('请指定要删除的状态槽 ID，例如 /memory delete s1。')
        } else {
          const deleted = await runtime.deleteMemorySlot(slotId)
          writeOut(deleted ? `已删除记忆状态槽 [${slotId}]。` : `未找到记忆状态槽 "${slotId}"。`)
        }
        showPrompt()
        return
      }

      if (subArgs === 'clear') {
        await runtime.clearMemory()
        writeOut('已清空当前项目的全部记忆状态槽与原始情节库。')
        showPrompt()
        return
      }

      writeOut('用法：/memory [status | mode <off|fast|auto|mind> | consolidate | delete <id> | clear]')
      showPrompt()
      return
    }
    if (trimmed === '/project' || trimmed.startsWith('/project ')) {
      const targetDir = trimmed.slice('/project'.length).trim()
      if (!targetDir) {
        writeOut(`当前项目目录：${workspaceRoot}`)
        const recent = await projectRegistry.listProjects(workspaceRoot)
        if (recent.length > 0) {
          writeOut('最近项目（可用 /project <路径> 切换）：')
          for (const p of recent.slice(0, 8)) {
            writeOut(`  ${p.active ? '* ' : '  '}${p.name}${p.gitBranch ? ` (${p.gitBranch})` : ''} — ${p.path}`)
          }
        }
        showPrompt()
        return
      }
      if (!isUnifiedRuntime(runtime) || deps.createRuntime) {
        writeOut('当前注入运行时不支持在线切换项目，请通过 harnevo chat -C <目录> 启动。')
        showPrompt()
        return
      }
      const reg = await projectRegistry.registerAndActivate(targetDir)
      if (!reg.ok) {
        writeOut(`切换项目失败：${reg.message}`)
        showPrompt()
        return
      }
      const previousMemoryMode = isUnifiedRuntime(runtime) ? runtime.memoryMode : parsed.memoryMode
      await runtime.dispose()
      workspaceRoot = reg.project.path
      try {
        runtime = await createRuntime(
          event => writeOut(`[lifecycle] ${event}`),
          'coding',
          'ask',
          parsed.contextStrategy,
          previousMemoryMode,
        )
        bindReplApprovalHandler(runtime)
        if (isUnifiedRuntime(runtime)) {
          stateStore = new FileStateStore({ directory: join(runtime.runsDirectory, 'sessions') })
          createFreshReplSession()
        }
        writeOut(`已切换项目至：${reg.project.name}（${reg.project.path}），权限已安全回落为 ask，已开启新会话。`)
      } catch (error) {
        writeErr(`切换项目初始化失败：${error instanceof Error ? error.message : String(error)}`)
      }
      showPrompt()
      return
    }
    if (trimmed === '/skills') {
      if (!isUnifiedRuntime(runtime)) {
        writeOut('当前运行时未启用 Skills 发现插件。')
        showPrompt()
        return
      }
      const list = runtime.skills
      if (list.length === 0) {
        writeOut('当前环境未发现可用 Skill（可放置于 .harnevo/skills、.agents/skills 或 ~/.agents/skills）。')
      } else {
        writeOut(`已发现 ${list.length} 个技能（模型可通过 read_skill 按需加载完整 SKILL.md）：`)
        for (const s of list) {
          writeOut(`  - ${s.name} [${s.source}]: ${s.description}`)
        }
      }
      showPrompt()
      return
    }
    if (trimmed === '/usage') {
      const usages = currentSession
        ? currentSession.turns.map(t => t.usage)
        : replMemoryUsages
      const total = aggregateModelUsage(usages)
      if (!total) {
        writeOut('当前会话暂无可用 Token 用量统计。')
      } else {
        const s = summarizeTokenUsage(total)!
        const roundCount = usages.filter(Boolean).length
        const cacheSummary =
          s.cachedInputTokens !== undefined && s.uncachedInputTokens !== undefined && s.cacheHitRate !== undefined
            ? ` | 缓存命中: ${s.cachedInputTokens.toLocaleString()} (${(s.cacheHitRate * 100).toFixed(1)}%) · 未命中输入: ${s.uncachedInputTokens.toLocaleString()}`
            : ' | 缓存明细: 当前网关未返回'
        const cacheWriteSummary =
          s.cacheCreationInputTokens !== undefined
            ? ` · 缓存写入: ${s.cacheCreationInputTokens.toLocaleString()}`
            : ''
        writeOut(
          `当前会话累计用量（${roundCount} 轮）：总计 ${s.totalTokens.toLocaleString()} tok（输入 ${s.inputTokens.toLocaleString()} / 输出 ${s.outputTokens.toLocaleString()}）${cacheSummary}${cacheWriteSummary}`,
        )
      }
      showPrompt()
      return
    }
    if (trimmed === '/new') {
      if (stateStore) {
        createFreshReplSession()
        writeOut(`已创建新会话 [${currentSession!.id.slice(0, 8)}]。`)
      } else {
        writeOut('当前运行时未启用持久化会话。')
      }
      showPrompt()
      return
    }
    if (trimmed === '/sessions') {
      if (!stateStore || !isUnifiedRuntime(runtime)) {
        writeOut('当前运行时未启用持久化会话。')
        showPrompt()
        return
      }
      const loaded = await stateStore.loadAndRecover(runtime.runsDirectory)
      if (loaded.sessions.length === 0) {
        writeOut('暂无历史持久化会话。')
      } else {
        writeOut(`本地历史会话（共 ${loaded.sessions.length} 条，可用 /resume <id前缀|latest> 恢复）：`)
        for (const s of loaded.sessions.slice(0, 10)) {
          const ctxCount = Math.floor(s.contextMessages.length / 2)
          const mark = s.id === currentSession?.id ? '* ' : '  '
          writeOut(`${mark}${s.id.slice(0, 8)} | ${s.title} | ${s.turns.length} 轮 (上下文 ${ctxCount})`)
        }
      }
      showPrompt()
      return
    }
    if (trimmed === '/resume' || trimmed.startsWith('/resume ')) {
      const target = trimmed.slice('/resume'.length).trim() || 'latest'
      const ok = await loadReplSessionByTarget(target)
      if (!ok) writeOut(`未找到匹配的会话 "${target}"。`)
      showPrompt()
      return
    }
    if (trimmed === '/permission' || trimmed.startsWith('/permission ')) {
      if (!isUnifiedRuntime(runtime)) {
        writeOut('当前运行时不支持动态权限切换。')
        showPrompt()
        return
      }
      const target = trimmed.slice('/permission'.length).trim()
      if (!target) {
        writeOut(`当前权限模式：${formatPermissionModeLabel(runtime.permissionMode)}（可见工具：${runtime.toolNames.join(', ')}）`)
        showPrompt()
        return
      }
      const nextMode = normalizePermissionMode(target)
      if (!nextMode) {
        writeOut('无效权限模式，仅支持 ask、auto-edit、full-auto（兼容别名 read-only / coding）。')
        showPrompt()
        return
      }
      runtime.setPermissionMode(nextMode)
      writeOut(`已切换权限模式为：${formatPermissionModeLabel(runtime.permissionMode)}（可见工具：${runtime.toolNames.join(', ')}）`)
      showPrompt()
      return
    }
    if (trimmed === '/grants' || trimmed === '/grants clear') {
      if (!isUnifiedRuntime(runtime)) {
        writeOut('当前运行时不支持会话授权管理。')
        showPrompt()
        return
      }
      if (trimmed === '/grants clear') {
        runtime.clearSessionGrants()
        writeOut('已清空全部本会话免审批授权。')
      } else {
        const grants = runtime.listSessionGrants()
        writeOut(grants.length ? `当前本会话已授权免审批工具：${grants.join(', ')}` : '当前暂无本会话免审批授权。')
      }
      showPrompt()
      return
    }

    let result: LoopResult
    if (isUnifiedRuntime(runtime) && currentSession) {
      const startedAt = new Date().toISOString()
      if (currentSession.turns.length === 0) {
        currentSession.title = trimmed.length > 26 ? `${trimmed.slice(0, 26)}…` : trimmed
      }
      const turn: PersistedTurn = {
        id: crypto.randomUUID(),
        sessionId: currentSession.id,
        input: trimmed,
        output: '',
        status: 'running',
        includedInContext: false,
        startedAt,
      }
      currentSession.turns.push(turn)
      currentSession.updatedAt = startedAt
      await persistReplSession()

      result = await runtime.runWithHistory(trimmed, {
        initialMessages: currentSession.contextMessages,
        sessionId: currentSession.id,
        signal: activeController.signal,
      })
      const finishedAt = new Date().toISOString()
      const succeeded = result.stopReason === 'completed' && result.output.trim().length > 0
      const updatedTurn: PersistedTurn = {
        ...turn,
        output: result.output,
        status: succeeded ? 'completed' : result.stopReason === 'cancelled' ? 'stopped' : 'error',
        ...(result.roundId ? { roundId: result.roundId } : {}),
        stopReason: result.stopReason,
        ...(result.detail ? { detail: result.detail } : {}),
        durationMs: result.durationMs,
        ...(result.usage ? { usage: result.usage } : {}),
        includedInContext: succeeded,
        finishedAt,
      }
      currentSession.turns[currentSession.turns.length - 1] = updatedTurn
      currentSession.updatedAt = finishedAt
      if (result.roundId) currentSession.lastRoundId = result.roundId
      if (succeeded) {
        currentSession.contextMessages.push(
          { role: 'user', content: trimmed },
          { role: 'assistant', content: result.output, toolCalls: [] },
        )
      }
      await persistReplSession()
    } else {
      result = await runtime.run(trimmed, activeController.signal)
      if (result.usage) replMemoryUsages.push(result.usage)
    }
    showResult(result)
    showPrompt()
  }

  const drainQueue = async (): Promise<void> => {
    if (processing) return
    processing = true
    try {
      while (queuedLines.length > 0 && !interrupted && !exitRequested) {
        const nextLine = queuedLines.shift()!
        await handleReplLine(nextLine)
      }
    } finally {
      processing = false
      maybeFinish()
    }
  }

  // Why: 使用事件路由 + 串行队列，在等待人工审批期间能将后续输入行实时交由审批 Resolver，
  // 同时在管道批量输入达到 EOF 时等待队列排空并确保必走 finally 资源回收。
  rl.on('line', (line) => {
    if (interrupted || exitRequested) return
    if (pendingApproval) {
      const pending = pendingApproval
      pendingApproval = null
      pending.resolve(parseReplApprovalInput(line))
      return
    }
    queuedLines.push(line)
    void drainQueue()
  })

  rl.on('close', () => {
    closed = true
    if (pendingApproval) {
      const pending = pendingApproval
      pendingApproval = null
      pending.resolve({ decision: 'deny', reason: '输入流已结束' })
    }
    maybeFinish()
  })

  try {
    showPrompt()
    await donePromise
    return 0
  } finally {
    detachSigint()
    if (isUnifiedRuntime(runtime)) {
      runtime.setApprovalHandler(undefined)
    }
    rl.close()
    await runtime.dispose()
    writeOut(interrupted ? '\n已中断并完成资源清理。' : '已安全退出并完成资源清理。')
  }
}
