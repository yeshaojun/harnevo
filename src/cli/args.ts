/**
 * CLI 参数解析器（零外部依赖）。
 *
 * 职责：解析默认网页工作台模式（无参数或 `web`）、终端交互模式（`chat` / `repl`）、
 * 单次执行模式（`run "<prompt>"`）以及统一四档权限模式（`--permission read-only | ask | auto-edit | full-auto`，
 * 并向下兼容 `--mode read-only | coding`）与帮助信息。
 */

import type { ContextStrategy } from '../plugins/context-managed/index.js'
import {
  normalizeMemoryMode,
  type MemoryMode,
} from '../plugins/memory-mindmem/index.js'
import {
  normalizePermissionMode,
  type PermissionMode,
} from '../plugins/permission/index.js'
import { toLegacyHarnessMode, type HarnessMode } from '../recipes/unified/index.js'

/** 解析后的 CLI 执行模式。 */
export type ParsedCliCommand =
  | {
      mode: 'web'
      harnessMode: HarnessMode
      permissionMode: PermissionMode
      contextStrategy?: ContextStrategy
      memoryMode?: MemoryMode
      workspace?: string
      port?: number
      open: boolean
    }
  | {
      mode: 'repl'
      harnessMode: HarnessMode
      permissionMode: PermissionMode
      contextStrategy?: ContextStrategy
      memoryMode?: MemoryMode
      workspace?: string
      resume?: string
    }
  | {
      mode: 'run'
      harnessMode: HarnessMode
      permissionMode: PermissionMode
      contextStrategy?: ContextStrategy
      memoryMode?: MemoryMode
      workspace?: string
      prompt: string
    }
  | { mode: 'help' }
  | { mode: 'error'; message: string }

function parseContextStrategy(raw: string): ContextStrategy | null {
  if (raw === 'managed' || raw === 'basic') return raw
  return null
}

const PERMISSION_USAGE_ERROR =
  '仅支持 ask、auto-edit、full-auto（兼容别名 read-only -> ask、coding -> full-auto）。'
const MEMORY_USAGE_ERROR = '仅支持 off、fast、auto、mind。'

/** 返回清晰简洁的 CLI 用法说明。 */
export function formatCliUsage(): string {
  return [
    'Harnevo CLI · 统一本地工作台与终端交互入口',
    '',
    '用法:',
    '  harnevo [选项]                          启动本地网页工作台并自动打开浏览器（默认 ask，支持顶栏切换项目与权限）',
    '  harnevo web [选项]                      同上，支持 --workspace/-C <目录>、--port/-p <端口>、--no-open、--permission/-P、--memory',
    '  harnevo chat [--workspace/-C <目录>] [--permission <权限>] [--memory <档位>] [--resume [id|latest]]  进入终端交互式 REPL',
    '  harnevo run [--workspace/-C <目录>] [--permission <权限>] [--memory <档位>] "<prompt>"  在终端执行单次问答并退出',
    '  harnevo --help                          显示此帮助信息',
    '',
    '权限模式 (--permission / -P，向下兼容 --mode / -m):',
    '  ask (默认，兼容别名: read-only)         只读自动放行；写文件与执行命令前均需人工审批（无交互时安全拒绝）',
    '  auto-edit                               只读与工作区内写文件自动放行；执行命令前需人工审批',
    '  full-auto (兼容别名: coding)            工作区内读写与受控命令全自动放行（高危拦截底线始终开启）',
    '',
    '上下文策略 (--context):',
    '  managed (默认)                          L1 工具输出微压缩 + L2 摘要 + 优雅收尾',
    '  basic                                   原始无损拼接对照基线（用于 A/B 实验）',
    '',
    '长期记忆模式 (--memory，按项目隔离存放在 runs/memory/):',
    '  auto (默认)                             日常走 2ms 快路径，长程高噪或隐式触发时自动升档 Mind 推理与溯源反查',
    '  fast                                    仅走 2ms 零额外 Token 快路径（结构化状态槽 + 词法检索）',
    '  mind                                    每轮强制执行单步 Mind 推理与溯源反查（高隐式兑现精度）',
    '  off                                     关闭长期记忆读写',
  ].join('\n')
}

/** 解析 web 模式可选参数（--port / -p / --no-open / --permission / -P / --mode / -m / --context / --memory）。 */
function parseWebFlags(flagArgs: readonly string[]): ParsedCliCommand {
  let port: number | undefined
  let open = true
  let permissionMode: PermissionMode = 'ask'
  let contextStrategy: ContextStrategy | undefined
  let memoryMode: MemoryMode | undefined
  let workspace: string | undefined

  for (let i = 0; i < flagArgs.length; i++) {
    const arg = flagArgs[i]!
    if (arg === '--no-open') {
      open = false
      continue
    }
    if (arg === '--workspace' || arg === '-C') {
      const next = flagArgs[i + 1]
      if (!next || !next.trim()) {
        return { mode: 'error', message: `参数 ${arg} 需要提供项目目录路径。` }
      }
      workspace = next.trim()
      i += 1
      continue
    }
    if (arg.startsWith('--workspace=')) {
      const raw = arg.slice('--workspace='.length).trim()
      if (!raw) return { mode: 'error', message: '参数 --workspace 需要提供项目目录路径。' }
      workspace = raw
      continue
    }
    if (arg === '--context') {
      const next = flagArgs[i + 1]
      const parsed = next ? parseContextStrategy(next) : null
      if (!parsed) {
        return { mode: 'error', message: '参数 --context 仅支持 managed 或 basic。' }
      }
      contextStrategy = parsed
      i += 1
      continue
    }
    if (arg.startsWith('--context=')) {
      const parsed = parseContextStrategy(arg.slice('--context='.length))
      if (!parsed) {
        return { mode: 'error', message: '参数 --context 仅支持 managed 或 basic。' }
      }
      contextStrategy = parsed
      continue
    }
    if (arg === '--memory') {
      const next = flagArgs[i + 1]
      const parsed = next ? normalizeMemoryMode(next) : null
      if (!parsed) {
        return { mode: 'error', message: `参数 --memory ${MEMORY_USAGE_ERROR}` }
      }
      memoryMode = parsed
      i += 1
      continue
    }
    if (arg.startsWith('--memory=')) {
      const parsed = normalizeMemoryMode(arg.slice('--memory='.length))
      if (!parsed) {
        return { mode: 'error', message: `参数 --memory ${MEMORY_USAGE_ERROR}` }
      }
      memoryMode = parsed
      continue
    }
    if (arg === '--permission' || arg === '-P' || arg === '--mode' || arg === '-m') {
      const next = flagArgs[i + 1]
      const parsed = next ? normalizePermissionMode(next) : null
      if (!parsed) {
        return { mode: 'error', message: `参数 ${arg} ${PERMISSION_USAGE_ERROR}` }
      }
      permissionMode = parsed
      i += 1
      continue
    }
    if (arg.startsWith('--permission=') || arg.startsWith('--mode=')) {
      const rawValue = arg.slice(arg.indexOf('=') + 1)
      const parsed = normalizePermissionMode(rawValue)
      if (!parsed) {
        return { mode: 'error', message: `参数 ${arg.slice(0, arg.indexOf('='))} ${PERMISSION_USAGE_ERROR}` }
      }
      permissionMode = parsed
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
        return { mode: 'error', message: '参数 --port 需要提供 0–65535 的整数端口号。' }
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
      message: `未知选项 "${arg}"。web 模式仅支持 --port / -p、--no-open 与 --permission / -P（兼容 --mode / -m）。`,
    }
  }

  return {
    mode: 'web',
    harnessMode: toLegacyHarnessMode(permissionMode),
    permissionMode,
    ...(contextStrategy ? { contextStrategy } : {}),
    ...(memoryMode ? { memoryMode } : {}),
    ...(workspace ? { workspace } : {}),
    ...(port !== undefined ? { port } : {}),
    open,
  }
}

/** 提取 `chat`/`run` 前置的 `--workspace` / `--permission` / `--mode` / `--context` / `--memory` 选项，返回剩余位置参数。 */
function extractLeadingPermission(
  args: readonly string[],
  allowResume = false,
):
  | {
      ok: true
      permissionMode: PermissionMode
      contextStrategy?: ContextStrategy
      memoryMode?: MemoryMode
      workspace?: string
      resume?: string
      rest: string[]
    }
  | { ok: false; message: string } {
  let permissionMode: PermissionMode = 'ask'
  let contextStrategy: ContextStrategy | undefined
  let memoryMode: MemoryMode | undefined
  let workspace: string | undefined
  let resume: string | undefined
  const rest: string[] = []
  let i = 0
  while (i < args.length) {
    const arg = args[i]!
    if (arg === '--workspace' || arg === '-C') {
      const next = args[i + 1]
      if (!next || !next.trim()) return { ok: false, message: `参数 ${arg} 需要提供项目目录路径。` }
      workspace = next.trim()
      i += 2
      continue
    }
    if (arg.startsWith('--workspace=')) {
      const val = arg.slice('--workspace='.length).trim()
      if (!val) return { ok: false, message: '参数 --workspace 需要提供项目目录路径。' }
      workspace = val
      i += 1
      continue
    }
    if (allowResume && (arg === '--resume' || arg === '-r')) {
      const next = args[i + 1]
      if (next && !next.startsWith('-')) {
        resume = next
        i += 2
      } else {
        resume = 'latest'
        i += 1
      }
      continue
    }
    if (allowResume && arg.startsWith('--resume=')) {
      const val = arg.slice('--resume='.length).trim()
      resume = val || 'latest'
      i += 1
      continue
    }
    if (arg === '--context') {
      const next = args[i + 1]
      const parsed = next ? parseContextStrategy(next) : null
      if (!parsed) return { ok: false, message: '参数 --context 仅支持 managed 或 basic。' }
      contextStrategy = parsed
      i += 2
      continue
    }
    if (arg.startsWith('--context=')) {
      const parsed = parseContextStrategy(arg.slice('--context='.length))
      if (!parsed) return { ok: false, message: '参数 --context 仅支持 managed 或 basic。' }
      contextStrategy = parsed
      i += 1
      continue
    }
    if (arg === '--memory') {
      const next = args[i + 1]
      const parsed = next ? normalizeMemoryMode(next) : null
      if (!parsed) return { ok: false, message: `参数 --memory ${MEMORY_USAGE_ERROR}` }
      memoryMode = parsed
      i += 2
      continue
    }
    if (arg.startsWith('--memory=')) {
      const parsed = normalizeMemoryMode(arg.slice('--memory='.length))
      if (!parsed) return { ok: false, message: `参数 --memory ${MEMORY_USAGE_ERROR}` }
      memoryMode = parsed
      i += 1
      continue
    }
    if (arg === '--permission' || arg === '-P' || arg === '--mode' || arg === '-m') {
      const next = args[i + 1]
      const parsed = next ? normalizePermissionMode(next) : null
      if (!parsed) return { ok: false, message: `参数 ${arg} ${PERMISSION_USAGE_ERROR}` }
      permissionMode = parsed
      i += 2
      continue
    }
    if (arg.startsWith('--permission=') || arg.startsWith('--mode=')) {
      const rawValue = arg.slice(arg.indexOf('=') + 1)
      const parsed = normalizePermissionMode(rawValue)
      if (!parsed) {
        return { ok: false, message: `参数 ${arg.slice(0, arg.indexOf('='))} ${PERMISSION_USAGE_ERROR}` }
      }
      permissionMode = parsed
      i += 1
      continue
    }
    rest.push(...args.slice(i))
    break
  }
  return {
    ok: true,
    permissionMode,
    ...(contextStrategy ? { contextStrategy } : {}),
    ...(memoryMode ? { memoryMode } : {}),
    ...(workspace ? { workspace } : {}),
    ...(resume ? { resume } : {}),
    rest,
  }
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
    return { mode: 'web', harnessMode: 'coding', permissionMode: 'ask', open: true }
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
    const extracted = extractLeadingPermission(rest, true)
    if (!extracted.ok) return { mode: 'error', message: extracted.message }
    if (extracted.rest.length > 0) {
      return { mode: 'error', message: `命令 "${command}" 不接受额外参数：${extracted.rest.join(' ')}。` }
    }
    return {
      mode: 'repl',
      harnessMode: toLegacyHarnessMode(extracted.permissionMode),
      permissionMode: extracted.permissionMode,
      ...(extracted.contextStrategy ? { contextStrategy: extracted.contextStrategy } : {}),
      ...(extracted.memoryMode ? { memoryMode: extracted.memoryMode } : {}),
      ...(extracted.workspace ? { workspace: extracted.workspace } : {}),
      ...(extracted.resume ? { resume: extracted.resume } : {}),
    }
  }

  if (command === 'run') {
    const extracted = extractLeadingPermission(rest)
    if (!extracted.ok) return { mode: 'error', message: extracted.message }
    const prompt = extracted.rest.join(' ').trim()
    if (!prompt) {
      return { mode: 'error', message: '缺少输入内容：请提供要执行的文本，例如 run "ping"。' }
    }
    return {
      mode: 'run',
      harnessMode: toLegacyHarnessMode(extracted.permissionMode),
      permissionMode: extracted.permissionMode,
      ...(extracted.contextStrategy ? { contextStrategy: extracted.contextStrategy } : {}),
      ...(extracted.memoryMode ? { memoryMode: extracted.memoryMode } : {}),
      ...(extracted.workspace ? { workspace: extracted.workspace } : {}),
      prompt,
    }
  }

  return {
    mode: 'error',
    message: `未知命令 "${command}"。支持无参数（启动网页）、web、chat / repl、run "<prompt>" 或 --help。`,
  }
}
