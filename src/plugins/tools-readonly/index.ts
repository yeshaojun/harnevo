/**
 * 只读文件工具公开出口：校验一个 read_file 调用并限制读取范围/内容大小。
 * 边界：依赖 kernel/Cordis 与 Node 文件 API；禁止命令、写入、工作区外及敏感路径。
 */
import { Service, type Context } from 'cordis'
import { constants, realpathSync } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import type { ToolCall, ToolResult, ToolRuntime } from '../../kernel/index.js'

declare module 'cordis' { interface Context { tools: ToolRuntime } }

/** 文件工具配置；单次最多读取 64 KiB，输出受内核预算进一步限制。 */
export interface ReadonlyToolsOptions {
  /** 唯一允许访问的工作区根目录。 */
  workspaceRoot: string
  /** 回传前脱敏已知凭证。 */
  redactText?: (text: string) => string
}

/** 无写入和命令执行能力的最小工具运行时。 */
export class ReadonlyTools extends Service implements ToolRuntime {
  readonly definitions = [{
    name: 'read_file', description: '读取工作区中的普通文本文件。输入相对路径；不允许读取隐藏目录、凭证或工作区外文件。大文件仅返回受限前缀。',
    inputSchema: { type: 'object', properties: { path: { type: 'string', description: '工作区相对文件路径，例如 README.md。' } }, required: ['path'], additionalProperties: false },
  }]
  private readonly root: string
  constructor(ctx: Context, private readonly options: ReadonlyToolsOptions) {
    super(ctx, 'tools')
    this.root = realpathSync(options.workspaceRoot)
  }

  /** 参数校验及权限检查后才打开文件；所有句柄在 finally 关闭，不自动重试。 */
  async execute(call: ToolCall, signal: AbortSignal, maxOutputBytes: number): Promise<ToolResult> {
    const fail = (code: string): ToolResult => ({ callId: call.id, status: 'error', output: code })
    signal.throwIfAborted()
    if (call.name !== 'read_file') return fail('unknown_tool')
    const args = call.arguments as Record<string, unknown> | null
    if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).length !== 1 || typeof args.path !== 'string' || !args.path || args.path.length > 1024 || args.path.includes('\0')) return fail('invalid_arguments')
    if (isAbsolute(args.path)) return fail('path_denied')
    const permitted = (path: string) => {
      const rel = relative(this.root, path)
      return rel !== '' && !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)
        && !rel.split(/[\\/]/).some(part => part.startsWith('.') || ['node_modules', 'runs', 'logs', 'work'].includes(part))
        && !/(?:^|[\\/])(?:credentials?|secrets?|id_rsa|id_ed25519)(?:[.\/\\]|$)|\.(?:pem|key|p12|pfx|log)$/i.test(rel)
    }
    const lexical = resolve(this.root, args.path)
    if (!permitted(lexical)) return fail('path_denied')
    let target: string
    try { target = await realpath(lexical) } catch { return fail('file_not_found') }
    if (!permitted(target)) return fail('path_denied')
    signal.throwIfAborted()
    try {
      const file = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      try {
        const stat = await file.stat()
        if (!stat.isFile()) return fail('not_regular_file')
        const bytes = Buffer.alloc(Math.min(stat.size, 64 * 1024))
        let bytesRead = 0
        while (bytesRead < bytes.length) {
          signal.throwIfAborted()
          const chunk = await file.read(bytes, bytesRead, bytes.length - bytesRead, bytesRead)
          if (!chunk.bytesRead) break
          bytesRead += chunk.bytesRead
        }
        signal.throwIfAborted()
        if (bytes.subarray(0, bytesRead).includes(0)) return fail('binary_file_denied')
        const raw = (this.options.redactText ?? (value => value))(new TextDecoder().decode(bytes.subarray(0, bytesRead), { stream: true }))
          + (stat.size > bytesRead ? '\n[file truncated at 64 KiB read limit]' : '')
        // Why: 工具先限制原始读取量，内核再强制执行精确 UTF-8 回传上限。
        const marker = Buffer.from('\n[output truncated]')
        const preview = Buffer.from(raw).subarray(0, Math.max(0, maxOutputBytes - marker.length))
        const clipped = marker.length >= maxOutputBytes
          ? new TextDecoder().decode(marker.subarray(0, maxOutputBytes), { stream: true })
          : new TextDecoder().decode(preview, { stream: true }) + marker.toString()
        const output = Buffer.byteLength(raw) <= maxOutputBytes ? raw : clipped
        return { callId: call.id, status: 'success', output, ...(output !== raw ? { rawOutput: raw } : {}) }
      } finally { await file.close() }
    } catch { signal.throwIfAborted(); return fail('file_read_failed') }
  }
}
