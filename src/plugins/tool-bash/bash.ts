/**
 * 受控工作区命令执行工具（bash）独立实现。
 *
 * 职责：在绑定工作区内执行 Shell 命令，支持独立进程组超时/取消强杀、敏感环境变量过滤、
 * 受限内存输出缓冲以及按实际命令动态判定并发安全性（Fail-Closed）。
 * 边界与依赖方向：仅通过公开出口依赖 `cordis` 与 `plugins/tool-registry`。
 */

import type { Component, Context } from 'cordis'
import { spawn } from 'node:child_process'
import { stat } from 'node:fs/promises'
import {
  resolveExistingWorkspacePath,
  resolveWorkspaceRoot,
  type ToolSpec,
  type ToolValidationResult,
} from '../tool-registry/index.js'

const MAX_COMMAND_LENGTH = 4096
const MAX_STREAM_BUFFER_BYTES = 128 * 1024
const MIN_TIMEOUT_MS = 100
const MAX_TIMEOUT_MS = 120_000
const DEFAULT_TIMEOUT_MS = 30_000
const KILL_GRACE_MS = 250
const ALLOWED_KEYS = new Set(['command', 'cwd', 'timeoutMs'])

/** 过滤子进程环境变量中的常见敏感键名，避免本机 `.env` 凭证泄露给命令。 */
const SENSITIVE_ENV_KEY =
  /^(?:HARNEVO_.*(?:KEY|SECRET|TOKEN|BASE_URL)|.*(?:API[_-]?KEY|TOKEN|SECRET|PASSWORD|PRIVATE[_-]?KEY|CREDENTIAL).*)$/i

/** 包含 Shell 控制/管道/重定向/子命令替换字符时，一律不可判定为只读并发安全。 */
const UNSAFE_SHELL_META = /[|><;&`$\n\r()]/

/** 极保守的纯只读命令白名单前缀（仅在无任何 Shell 元字符时生效）。 */
const READONLY_COMMAND_PATTERNS = [
  /^pwd$/,
  /^ls(?:\s+-[a-zA-Z0-9]+)*(?:\s+[^\s]+)?$/,
  /^git\s+(?:status|diff|log|branch|rev-parse|show)(?:\s|$)/,
  /^(?:node|npm|pnpm|python3?|go|rustc|cargo)\s+(?:-v|--version)$/,
  /^which\s+[a-zA-Z0-9._-]+$/,
]

/** `bash` 解析后的强类型参数。 */
export interface BashArgs {
  readonly command: string
  /** 可选执行子目录（工作区相对路径，默认 `.`）。 */
  readonly cwd: string
  /** 可选单命令超时（毫秒，100–120000，默认 30000）。 */
  readonly timeoutMs: number
}

/** `bash` 工具配置。 */
export interface BashToolOptions {
  /** 唯一允许作为执行边界的工作区根目录。 */
  readonly workspaceRoot: string
  /** 默认单次命令超时（毫秒，默认 30000）。 */
  readonly defaultTimeoutMs?: number
}

/** 构造已剥离敏感凭证键的子进程环境变量字典。 */
export function buildSafeSubprocessEnv(sourceEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(sourceEnv)) {
    if (value === undefined) continue
    if (SENSITIVE_ENV_KEY.test(key)) continue
    clean[key] = value
  }
  return clean
}

/**
 * 动态判定单条 Shell 命令是否可并发执行（Fail-Closed）。
 * 任何管道、重定向、复合语句或未命中极保守只读白名单的命令一律返回 `false`。
 */
export function isReadOnlyBashCommand(command: string): boolean {
  const trimmed = command.trim()
  if (!trimmed || UNSAFE_SHELL_META.test(trimmed)) return false
  return READONLY_COMMAND_PATTERNS.some(pattern => pattern.test(trimmed))
}

function validateBashArgs(defaultTimeoutMs: number) {
  return (rawArgs: unknown): ToolValidationResult<BashArgs> => {
    const args = rawArgs as Record<string, unknown> | null
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      return { ok: false, code: 'invalid_arguments' }
    }
    const keys = Object.keys(args)
    if (keys.length === 0 || keys.some(k => !ALLOWED_KEYS.has(k))) {
      return { ok: false, code: 'invalid_arguments' }
    }
    if (
      typeof args.command !== 'string' ||
      !args.command.trim() ||
      args.command.length > MAX_COMMAND_LENGTH ||
      args.command.includes('\0')
    ) {
      return { ok: false, code: 'invalid_arguments', message: 'command 必须为非空字符串' }
    }

    let cwd = '.'
    if (args.cwd !== undefined) {
      if (typeof args.cwd !== 'string' || !args.cwd.trim() || args.cwd.length > 512 || args.cwd.includes('\0')) {
        return { ok: false, code: 'invalid_arguments', message: 'cwd 必须为合法工作区相对目录' }
      }
      cwd = args.cwd.trim()
    }

    let timeoutMs = defaultTimeoutMs
    if (args.timeoutMs !== undefined) {
      if (
        typeof args.timeoutMs !== 'number' ||
        !Number.isSafeInteger(args.timeoutMs) ||
        args.timeoutMs < MIN_TIMEOUT_MS ||
        args.timeoutMs > 3_600_000
      ) {
        return { ok: false, code: 'invalid_arguments', message: `timeoutMs 必须为 ${MIN_TIMEOUT_MS}–${MAX_TIMEOUT_MS} 的整数` }
      }
      // Why: 模型运行大型测试/构建时常传入 180000/300000ms；自动钳制到安全上限避免白烧一整步重调。
      timeoutMs = Math.min(args.timeoutMs, MAX_TIMEOUT_MS)
    }

    return { ok: true, data: { command: args.command.trim(), cwd, timeoutMs } }
  }
}

/** 强制终止整个进程组（Unix 负 PID）并在宽限后升级 SIGKILL，防止子进程孤儿残留。 */
function terminateProcessGroup(pid: number | undefined): () => void {
  if (!pid) return () => {}
  const signalGroup = (sig: NodeJS.Signals) => {
    try {
      if (process.platform !== 'win32') process.kill(-pid, sig)
      else process.kill(pid, sig)
    } catch {
      try { process.kill(pid, sig) } catch { /* 进程已退出 */ }
    }
  }
  signalGroup('SIGTERM')
  const timer = setTimeout(() => signalGroup('SIGKILL'), KILL_GRACE_MS)
  timer.unref?.()
  return () => clearTimeout(timer)
}

/** 构造标准 `bash` 工具规格。 */
export function createBashTool(options: BashToolOptions): ToolSpec<BashArgs> {
  const root = resolveWorkspaceRoot(options.workspaceRoot)
  const defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS

  return {
    definition: {
      name: 'bash',
      description: '在当前工作区内执行 Shell 命令（用于运行测试、构建、类型检查或 Git 操作）。读/搜/改文件请优先使用 read_file、glob、grep、edit_file 与 write_file。',
      inputSchema: {
        type: 'object',
        properties: {
          command: { type: 'string', description: '待执行的单条或复合 Shell 命令。' },
          cwd: { type: 'string', description: '可选，工作区内的相对子目录，默认工作区根目录。' },
          timeoutMs: { type: 'integer', minimum: MIN_TIMEOUT_MS, maximum: MAX_TIMEOUT_MS, description: '可选，命令超时毫秒数（默认 30000，最大 120000，超出上限将自动钳制）。' },
        },
        required: ['command'],
        additionalProperties: false,
      },
    },
    source: 'builtin',
    sideEffect: 'exec',
    idempotent: false,
    visibility: 'eager',
    validate: validateBashArgs(defaultTimeoutMs),
    isConcurrencySafe: args => isReadOnlyBashCommand(args.command),
    async execute(args, context) {
      const fail = (code: string) => ({ status: 'error' as const, output: code })
      context.signal.throwIfAborted()

      const cwdCheck = await resolveExistingWorkspacePath(root, args.cwd, { allowRoot: true })
      if (!cwdCheck.ok) return fail(cwdCheck.code)
      try {
        const st = await stat(cwdCheck.absolutePath)
        if (!st.isDirectory()) return fail('not_a_directory')
      } catch {
        return fail('file_not_found')
      }

      const env = buildSafeSubprocessEnv(process.env)
      const shellBin = process.platform === 'win32' ? 'cmd.exe' : '/bin/sh'
      const shellArgs = process.platform === 'win32' ? ['/d', '/s', '/c', args.command] : ['-c', args.command]

      return new Promise((resolveOutcome, rejectOutcome) => {
        const child = spawn(shellBin, shellArgs, {
          cwd: cwdCheck.absolutePath,
          env,
          detached: process.platform !== 'win32',
          stdio: ['ignore', 'pipe', 'pipe'],
        })

        const stdoutChunks: Buffer[] = []
        const stderrChunks: Buffer[] = []
        let stdoutBytes = 0
        let stderrBytes = 0
        let stdoutOverflow = false
        let stderrOverflow = false
        let timedOut = false
        let aborted = false
        let cancelKillTimer: (() => void) | undefined

        const collect = (
          chunk: Buffer,
          target: Buffer[],
          getBytes: () => number,
          setBytes: (n: number) => void,
          markOverflow: () => void,
        ) => {
          const current = getBytes()
          if (current >= MAX_STREAM_BUFFER_BYTES) {
            markOverflow()
            return
          }
          const remain = MAX_STREAM_BUFFER_BYTES - current
          if (chunk.length > remain) {
            target.push(chunk.subarray(0, remain))
            setBytes(MAX_STREAM_BUFFER_BYTES)
            markOverflow()
          } else {
            target.push(chunk)
            setBytes(current + chunk.length)
          }
        }

        child.stdout?.on('data', (chunk: Buffer) => {
          collect(chunk, stdoutChunks, () => stdoutBytes, n => { stdoutBytes = n }, () => { stdoutOverflow = true })
        })
        child.stderr?.on('data', (chunk: Buffer) => {
          collect(chunk, stderrChunks, () => stderrBytes, n => { stderrBytes = n }, () => { stderrOverflow = true })
        })

        const cleanupListeners = () => {
          clearTimeout(timeoutHandle)
          cancelKillTimer?.()
          context.signal.removeEventListener('abort', onAbort)
        }

        const onAbort = () => {
          aborted = true
          cancelKillTimer = terminateProcessGroup(child.pid)
        }

        const timeoutHandle = setTimeout(() => {
          timedOut = true
          cancelKillTimer = terminateProcessGroup(child.pid)
        }, args.timeoutMs)
        timeoutHandle.unref?.()

        context.signal.addEventListener('abort', onAbort, { once: true })
        if (context.signal.aborted) {
          onAbort()
        }

        child.once('error', (err) => {
          cleanupListeners()
          if (aborted || context.signal.aborted) {
            rejectOutcome(context.signal.reason ?? new DOMException('aborted', 'AbortError'))
            return
          }
          resolveOutcome({ status: 'error', output: `command_spawn_failed: ${err.message}` })
        })

        child.once('close', (code, signalName) => {
          cleanupListeners()
          if (aborted || context.signal.aborted) {
            rejectOutcome(context.signal.reason ?? new DOMException('aborted', 'AbortError'))
            return
          }

          const stdoutText = Buffer.concat(stdoutChunks).toString('utf8') + (stdoutOverflow ? '\n[stdout buffer truncated at 128 KiB]' : '')
          const stderrText = Buffer.concat(stderrChunks).toString('utf8') + (stderrOverflow ? '\n[stderr buffer truncated at 128 KiB]' : '')
          const sections: string[] = []
          if (stdoutText.trim()) sections.push(`[stdout]\n${stdoutText.trimEnd()}`)
          if (stderrText.trim()) sections.push(`[stderr]\n${stderrText.trimEnd()}`)
          const body = sections.length > 0 ? `\n${sections.join('\n')}` : ''

          if (timedOut) {
            // Why: 超时强杀不等于外部副作用未发生，遵循 AGENTS.md §5 标记为 unknown。
            resolveOutcome({
              status: 'unknown',
              output: `command_timeout: exceeded ${args.timeoutMs}ms${body}`,
            })
            return
          }

          if (code === 0) {
            resolveOutcome({
              status: 'success',
              output: `exitCode=0${body || '\n(no output)'}`,
            })
          } else {
            const exitDesc = code !== null ? `exitCode=${code}` : `terminatedBy=${signalName ?? 'unknown'}`
            resolveOutcome({
              status: 'error',
              output: `${exitDesc}${body}`,
            })
          }
        })
      })
    },
  }
}

/** 创建 `bash` Cordis 插件：依赖 `ctx.tools`，挂载自动注册、卸载自动回收。 */
export function createBashPlugin(options: BashToolOptions): Component.Object<void> {
  return {
    name: 'tool-bash',
    inject: ['tools'],
    apply(ctx: Context) {
      ctx.tools.register(createBashTool(options))
    },
  }
}
