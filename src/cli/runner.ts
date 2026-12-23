/**
 * CLI 执行器（支持默认本地网页工作台、终端交互 REPL 与单次命令）。
 *
 * 职责：连接终端 I/O、本地 Web 工作台与只读问答 Recipe，确保每次运行结束后及收到 SIGINT/SIGTERM 时
 * 都完整执行安全停机与 Cordis 级联 `dispose()`，不残留悬挂资源。
 * 边界与依赖方向：仅通过公开出口依赖 `kernel`、`recipes/read-only` 与 `web`。
 */

import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline/promises'
import type { HarnessRuntime, LoopResult } from '../kernel/index.js'
import { createCodingRuntime } from '../recipes/coding/index.js'
import { createReadonlyRuntime, type HarnessMode } from '../recipes/read-only/index.js'
import { startWorkbenchServer, type WorkbenchServer, type WorkbenchServerOptions } from '../web/index.js'
import { formatCliUsage, parseCliArgs } from './args.js'

/** 可注入的 CLI 运行环境（用于行为测试隔离终端、浏览器打开与进程信号）。 */
export interface CliDeps {
  writeOut?: (line: string) => void
  writeErr?: (line: string) => void
  createRuntime?: (onLifecycleLog: (msg: string) => void, mode?: HarnessMode) => Promise<HarnessRuntime>
  startWorkbench?: (options: WorkbenchServerOptions) => Promise<WorkbenchServer>
  openBrowser?: (url: string) => Promise<boolean>
  workspaceRoot?: string
  input?: NodeJS.ReadableStream
  output?: NodeJS.WritableStream
  registerSigint?: (handler: () => void) => () => void
  registerSigterm?: (handler: () => void) => () => void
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

/**
 * 运行 Harnevo CLI 并返回进程退出码（0 表示正常结束，非 0 表示参数或执行错误）。
 */
export async function runCli(rawArgs: readonly string[], deps: CliDeps = {}): Promise<number> {
  const writeOut = deps.writeOut ?? ((line: string) => process.stdout.write(`${line}\n`))
  const writeErr = deps.writeErr ?? ((line: string) => process.stderr.write(`${line}\n`))
  const workspaceRoot = deps.workspaceRoot ?? process.cwd()
  const createRuntime =
    deps.createRuntime ??
    ((_onLifecycleLog: (msg: string) => void, mode: HarnessMode = 'read-only') => {
      const factory = mode === 'coding' ? createCodingRuntime : createReadonlyRuntime
      return factory({
        workspaceRoot,
        onProgress: message => writeOut(`[progress] ${message}`),
        onTracePath: path => writeOut(`[trace] ${path}`),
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

  // 默认模式：启动本地 Web 聊天与轨迹工作台
  if (parsed.mode === 'web') {
    let server: WorkbenchServer
    try {
      server = await startWorkbench({
        mode: parsed.harnessMode,
        workspaceRoot,
        ...(parsed.port !== undefined ? { port: parsed.port } : {}),
      })
    } catch (error) {
      writeErr(`启动本地工作台失败：${error instanceof Error ? error.message : String(error)}`)
      return 1
    }

    const state = await server.getState()
    writeOut('')
    writeOut('  Harnevo Observatory · 本地聊天与白盒轨迹工作台')
    writeOut(`  访问地址:  ${server.url}`)
    writeOut(`  工作目录:  ${state.workspaceRoot}`)
    writeOut(`  运行模式:  ${state.mode}${state.toolNames.length ? `（工具: ${state.toolNames.join(', ')}）` : ''}`)
    writeOut(`  运行状态:  ${state.runtimeReady ? '就绪（已加载工作区模型配置）' : `未就绪（${state.runtimeError ?? '缺少 .env'}）`}`)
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
    runtime = await createRuntime(event => writeOut(`[lifecycle] ${event}`), parsed.harnessMode)
  } catch (error) {
    writeErr(error instanceof Error ? error.message : '运行时初始化失败。')
    return 1
  }

  const showResult = (result: LoopResult) => {
    writeOut(result.output || '本次运行未生成最终回答。')
    writeOut(`[meta] stopReason=${result.stopReason} durationMs=${result.durationMs}${result.detail ? ` detail=${result.detail}` : ''}`)
    if (result.usage) writeOut(`[usage] inputTokens=${result.usage.inputTokens} outputTokens=${result.usage.outputTokens}`)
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
  const activeController = new AbortController()
  const handleInterrupt = () => {
    interrupted = true
    activeController.abort()
    rl.close()
  }

  // Why: readline 在 TTY 模式下会自行拦截 Ctrl+C 并发出 'SIGINT' 事件，同时兜底监听进程 SIGINT。
  rl.on('SIGINT', handleInterrupt)
  const detachSigint = registerSigint(handleInterrupt)

  writeOut('Harnevo 终端只读问答已启动。输入问题运行，输入 /help 查看命令，输入 /exit 或按 Ctrl+C 退出。')

  const showPrompt = () => {
    if (isTty) {
      outputStream.write('harnevo> ')
    }
  }

  try {
    // Why: 使用 `for await (const line of rl)` 而非循环调用 `rl.question()`：
    // 在管道/批量输入或 EOF 场景下，`rl.question()` 容易丢弃同批次后续行或在流提前关闭后
    // 挂起并导致 Node 跳过 finally 清理；异步迭代器能按序消费所有行并保证 EOF 时必走 finally。
    showPrompt()
    for await (const line of rl) {
      if (interrupted) {
        break
      }

      const trimmed = line.trim()
      if (!trimmed) {
        showPrompt()
        continue
      }
      if (trimmed === '/exit' || trimmed === '/quit') {
        break
      }
      if (trimmed === '/help') {
        writeOut('可用交互命令：/help（帮助）、/exit 或 /quit（退出），或输入仓库问题。每次问题独立运行。')
        showPrompt()
        continue
      }

      const result = await runtime.run(trimmed, activeController.signal)
      showResult(result)
      showPrompt()
    }
    return 0
  } finally {
    detachSigint()
    rl.close()
    await runtime.dispose()
    writeOut(interrupted ? '\n已中断并完成资源清理。' : '已安全退出并完成资源清理。')
  }
}
