/**
 * CLI 执行器（支持单次命令与交互式 REPL）
 *
 * 职责：连接终端 I/O 与只读问答 Recipe，确保每次运行结束后及收到 SIGINT 时
 * 都完整执行 Cordis 级联 `dispose()`，不残留悬挂资源。
 * 边界与依赖方向：仅通过公开出口依赖 `kernel` 与 `recipes/read-only`。
 */

import { createInterface } from 'node:readline/promises'
import type { HarnessRuntime, LoopResult } from '../kernel/index.js'
import { createReadonlyRuntime } from '../recipes/read-only/index.js'
import { formatCliUsage, parseCliArgs } from './args.js'

/** 可注入的 CLI 运行环境（用于行为测试隔离终端与进程信号） */
export interface CliDeps {
  writeOut?: (line: string) => void
  writeErr?: (line: string) => void
  createRuntime?: (onLifecycleLog: (msg: string) => void) => Promise<HarnessRuntime>
  input?: NodeJS.ReadableStream
  output?: NodeJS.WritableStream
  registerSigint?: (handler: () => void) => () => void
}

/**
 * 运行 Harnevo CLI 并返回进程退出码（0 表示正常结束，非 0 表示参数或执行错误）。
 */
export async function runCli(rawArgs: readonly string[], deps: CliDeps = {}): Promise<number> {
  const writeOut = deps.writeOut ?? ((line: string) => process.stdout.write(`${line}\n`))
  const writeErr = deps.writeErr ?? ((line: string) => process.stderr.write(`${line}\n`))
  const createRuntime =
    deps.createRuntime ??
    (() => createReadonlyRuntime({ onProgress: message => writeOut(`[progress] ${message}`), onTracePath: path => writeOut(`[trace] ${path}`) }))
  const registerSigint =
    deps.registerSigint ??
    ((handler: () => void) => {
      process.once('SIGINT', handler)
      return () => {
        process.off('SIGINT', handler)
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

  let runtime: HarnessRuntime
  try { runtime = await createRuntime(event => writeOut(`[lifecycle] ${event}`)) }
  catch (error) { writeErr(error instanceof Error ? error.message : '运行时初始化失败。'); return 1 }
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

  // 交互式 REPL 模式（基于 Node 内置 readline，零外部依赖）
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

  writeOut('Harnevo 只读问答已启动。输入问题运行，输入 /help 查看命令，输入 /exit 或按 Ctrl+C 退出。')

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
