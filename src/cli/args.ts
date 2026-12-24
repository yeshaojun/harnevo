/**
 * CLI 参数解析器（零外部依赖）。
 *
 * 职责：解析默认网页工作台模式（无参数或 `web`）、终端交互模式（`chat` / `repl`）、
 * 单次执行模式（`run "<prompt>"`）以及显式权限模式（`--mode read-only | coding`）与帮助信息。
 */

import type { HarnessMode } from '../recipes/read-only/index.js'

/** 解析后的 CLI 执行模式。 */
export type ParsedCliCommand =
  | { mode: 'web'; harnessMode: HarnessMode; port?: number; open: boolean }
  | { mode: 'repl'; harnessMode: HarnessMode }
  | { mode: 'run'; harnessMode: HarnessMode; prompt: string }
  | { mode: 'help' }
  | { mode: 'error'; message: string }

/** 返回清晰简洁的 CLI 用法说明。 */
export function formatCliUsage(): string {
  return [
    'Harnevo CLI · 本地聊天与白盒轨迹工作台',
    '',
    '用法:',
    '  harnevo [选项]                启动本地网页工作台并自动打开浏览器（默认 read-only）',
    '  harnevo web [选项]            同上，支持 --port <端口> / -p <端口>、--no-open、--mode <模式>',
    '  harnevo chat [--mode <模式>]  进入终端交互式 REPL 模式（别名: repl）',
    '  harnevo run [--mode <模式>] "<prompt>"  在终端执行单次问答并退出',
    '  harnevo --help                显示此帮助信息',
    '',
    '运行模式 (--mode / -m):',
    '  read-only (默认)              只读探索工具（read_file / list_dir / glob / grep），零磁盘写入',
    '  coding                        编码模式（read_file / list_dir / glob / grep / write_file / edit_file / bash + 高危拦截）',
  ].join('\n')
}

function parseHarnessMode(raw: string): HarnessMode | null {
  if (raw === 'read-only' || raw === 'coding') return raw
  return null
}

/** 解析 web 模式可选参数（--port / -p / --no-open / --mode / -m）。 */
function parseWebFlags(flagArgs: readonly string[]): ParsedCliCommand {
  let port: number | undefined
  let open = true
  let harnessMode: HarnessMode = 'read-only'

  for (let i = 0; i < flagArgs.length; i++) {
    const arg = flagArgs[i]!
    if (arg === '--no-open') {
      open = false
      continue
    }
    if (arg === '--mode' || arg === '-m') {
      const next = flagArgs[i + 1]
      const parsed = next ? parseHarnessMode(next) : null
      if (!parsed) {
        return { mode: 'error', message: `参数 ${arg} 仅支持 read-only 或 coding。` }
      }
      harnessMode = parsed
      i += 1
      continue
    }
    if (arg.startsWith('--mode=')) {
      const parsed = parseHarnessMode(arg.slice('--mode='.length))
      if (!parsed) {
        return { mode: 'error', message: '参数 --mode 仅支持 read-only 或 coding。' }
      }
      harnessMode = parsed
      continue
    }
    if (arg === '--port' || arg === '-p') {
      const next = flagArgs[i + 1]
      if (!next || !/^\d+$/.test(next)) {
        return { mode: 'error', message: `参数 ${arg} 需要提供 0–65535 的整数端口号。` }
      }
      const parsedPort = Number(next)
      if (!Number.isSafeInteger(parsedPort) || parsedPort < 0 || parsedPort > 65535) {
        return { mode: 'error', message: `端口号 "${next}" 超出合法范围（0–65535）。` }
      }
      port = parsedPort
      i += 1
      continue
    }
    if (arg.startsWith('--port=')) {
      const raw = arg.slice('--port='.length)
      if (!/^\d+$/.test(raw)) {
        return { mode: 'error', message: `参数 --port 需要提供 0–65535 的整数端口号。` }
      }
      const parsedPort = Number(raw)
      if (!Number.isSafeInteger(parsedPort) || parsedPort < 0 || parsedPort > 65535) {
        return { mode: 'error', message: `端口号 "${raw}" 超出合法范围（0–65535）。` }
      }
      port = parsedPort
      continue
    }
    if (arg === '-h' || arg === '--help') {
      return { mode: 'help' }
    }
    return {
      mode: 'error',
      message: `未知选项 "${arg}"。web 模式仅支持 --port / -p、--no-open 与 --mode / -m。`,
    }
  }

  return {
    mode: 'web',
    harnessMode,
    ...(port !== undefined ? { port } : {}),
    open,
  }
}

/** 提取 `chat`/`run` 前置的 `--mode` 选项，返回剩余位置参数。 */
function extractLeadingMode(args: readonly string[]): { ok: true; harnessMode: HarnessMode; rest: string[] } | { ok: false; message: string } {
  let harnessMode: HarnessMode = 'read-only'
  const rest: string[] = []
  let i = 0
  while (i < args.length) {
    const arg = args[i]!
    if (arg === '--mode' || arg === '-m') {
      const next = args[i + 1]
      const parsed = next ? parseHarnessMode(next) : null
      if (!parsed) return { ok: false, message: `参数 ${arg} 仅支持 read-only 或 coding。` }
      harnessMode = parsed
      i += 2
      continue
    }
    if (arg.startsWith('--mode=')) {
      const parsed = parseHarnessMode(arg.slice('--mode='.length))
      if (!parsed) return { ok: false, message: '参数 --mode 仅支持 read-only 或 coding。' }
      harnessMode = parsed
      i += 1
      continue
    }
    rest.push(...args.slice(i))
    break
  }
  return { ok: true, harnessMode, rest }
}

/**
 * 解析命令行参数。
 *
 * Why: 不同版本 pnpm / shell 在执行 `pnpm dev -- run "ping"` 时可能保留前置 `--`，
 * 因此在解析前主动剥离单个前置 `--`，避免用户因分隔符差异触发未知命令报错。
 */
export function parseCliArgs(rawArgs: readonly string[]): ParsedCliCommand {
  const args = rawArgs[0] === '--' ? rawArgs.slice(1) : [...rawArgs]

  if (args.length === 0) {
    return { mode: 'web', harnessMode: 'read-only', open: true }
  }

  const [command, ...rest] = args
  if (command === '-h' || command === '--help' || command === 'help') {
    return { mode: 'help' }
  }

  if (command === 'web') {
    return parseWebFlags(rest)
  }

  if (command!.startsWith('-')) {
    return parseWebFlags(args)
  }

  if (command === 'chat' || command === 'repl') {
    const extracted = extractLeadingMode(rest)
    if (!extracted.ok) return { mode: 'error', message: extracted.message }
    if (extracted.rest.length > 0) {
      return { mode: 'error', message: `命令 "${command}" 不接受额外参数：${extracted.rest.join(' ')}。` }
    }
    return { mode: 'repl', harnessMode: extracted.harnessMode }
  }

  if (command === 'run') {
    const extracted = extractLeadingMode(rest)
    if (!extracted.ok) return { mode: 'error', message: extracted.message }
    const prompt = extracted.rest.join(' ').trim()
    if (!prompt) {
      return { mode: 'error', message: '缺少输入内容：请提供要执行的文本，例如 run "ping"。' }
    }
    return { mode: 'run', harnessMode: extracted.harnessMode, prompt }
  }

  return {
    mode: 'error',
    message: `未知命令 "${command}"。支持无参数（启动网页）、web、chat / repl、run "<prompt>" 或 --help。`,
  }
}
