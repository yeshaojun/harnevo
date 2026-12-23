/**
 * 只读文件读取工具（read_file）独立实现（支持按行分页与行号前缀）。
 *
 * 职责：向 `ToolRegistry` 提供自描述的 `read_file` 工具规格与 Cordis 插件封装；
 * 强制复用共享工作区路径守卫，禁止读取工作区外、符号链接逃逸、隐藏目录、凭证与二进制文件，单次原始读取最多 64 KiB。
 * 边界与依赖方向：仅通过公开出口依赖 `cordis` 与 `plugins/tool-registry`，不独占 `ctx.tools` 槽位。
 */

import type { Component, Context } from 'cordis'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import {
  resolveExistingWorkspacePath,
  resolveWorkspaceRoot,
  type ToolSpec,
  type ToolValidationResult,
} from '../tool-registry/index.js'

const MAX_RAW_READ_BYTES = 64 * 1024
const DEFAULT_LINE_LIMIT = 200
const MAX_LINE_LIMIT = 1000
const ALLOWED_KEYS = new Set(['path', 'offset', 'limit'])

/** `read_file` 工具解析后的强类型参数。 */
export interface ReadFileArgs {
  readonly path: string
  /** 1-based 起始行号（默认 1）。 */
  readonly offset: number
  /** 最大返回行数（默认 200，上限 1000）。 */
  readonly limit: number
}

/** `read_file` 工具与插件配置。 */
export interface ReadFileToolOptions {
  /** 唯一允许读取的工作区根目录。 */
  readonly workspaceRoot: string
  /** 可选最大原始读取字节数（默认 64 KiB）。 */
  readonly maxRawReadBytes?: number
}

/** 校验原始工具参数，拒绝多余未知字段、非法行号或含 NUL 的路径。 */
function validateReadFileArgs(rawArgs: unknown): ToolValidationResult<ReadFileArgs> {
  const args = rawArgs as Record<string, unknown> | null
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    return { ok: false, code: 'invalid_arguments' }
  }
  const keys = Object.keys(args)
  if (keys.length === 0 || keys.some(key => !ALLOWED_KEYS.has(key))) {
    return { ok: false, code: 'invalid_arguments' }
  }
  if (typeof args.path !== 'string' || !args.path || args.path.length > 1024 || args.path.includes('\0')) {
    return { ok: false, code: 'invalid_arguments' }
  }

  let offset = 1
  if (args.offset !== undefined) {
    if (typeof args.offset !== 'number' || !Number.isSafeInteger(args.offset) || args.offset < 1) {
      return { ok: false, code: 'invalid_arguments', message: 'offset 必须为 >= 1 的整数' }
    }
    offset = args.offset
  }

  let limit = DEFAULT_LINE_LIMIT
  if (args.limit !== undefined) {
    if (typeof args.limit !== 'number' || !Number.isSafeInteger(args.limit) || args.limit < 1 || args.limit > MAX_LINE_LIMIT) {
      return { ok: false, code: 'invalid_arguments', message: `limit 必须为 1–${MAX_LINE_LIMIT} 的整数` }
    }
    limit = args.limit
  }

  return { ok: true, data: { path: args.path, offset, limit } }
}

/** 将文本按行分页并附加清晰行号前缀，方便模型精确定位与配合 edit_file 使用。 */
function formatNumberedLines(
  text: string,
  offset: number,
  limit: number,
  truncatedByRawCap: boolean,
): string {
  if (text.length === 0) return '[empty file]'

  const normalized = text.replace(/\r\n/g, '\n')
  const rawLines = normalized.split('\n')
  // 文件末尾单个换行不额外渲染为空白尾行，避免误导行号总数
  if (rawLines.length > 1 && rawLines.at(-1) === '') {
    rawLines.pop()
  }

  const total = rawLines.length
  if (offset > total) {
    return `[EOF: file has ${total} lines, requested offset=${offset}${truncatedByRawCap ? ' (within 64 KiB read cap)' : ''}]`
  }

  const startIdx = offset - 1
  const endIdx = Math.min(total, startIdx + limit)
  const width = String(endIdx).length
  const body = rawLines
    .slice(startIdx, endIdx)
    .map((line, idx) => `${String(offset + idx).padStart(width, ' ')} | ${line}`)
    .join('\n')

  const notes: string[] = []
  if (endIdx < total) {
    notes.push(`[showing lines ${offset}-${endIdx} of ${total}; pass offset=${endIdx + 1} to continue]`)
  }
  if (truncatedByRawCap) {
    notes.push('[file truncated at 64 KiB read limit]')
  }
  return notes.length > 0 ? `${body}\n${notes.join('\n')}` : body
}

/**
 * 构造标准的 `read_file` 工具规格（可单独测试，也可挂载进任意 ToolRegistry）。
 */
export function createReadFileTool(options: ReadFileToolOptions): ToolSpec<ReadFileArgs> {
  const root = resolveWorkspaceRoot(options.workspaceRoot)
  const maxRawBytes = options.maxRawReadBytes ?? MAX_RAW_READ_BYTES

  return {
    definition: {
      name: 'read_file',
      description: '读取工作区中的普通文本文件并附带行号。支持可选 offset（1-based 起始行）与 limit（行数，默认 200）；不允许读取隐藏目录、凭证或工作区外文件。',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '工作区相对文件路径，例如 README.md。' },
          offset: { type: 'integer', minimum: 1, description: '可选，1-based 起始行号，默认 1。' },
          limit: { type: 'integer', minimum: 1, maximum: MAX_LINE_LIMIT, description: '可选，最大返回行数，默认 200。' },
        },
        required: ['path'],
        additionalProperties: false,
      },
    },
    source: 'builtin',
    sideEffect: 'read_only',
    idempotent: true,
    visibility: 'eager',
    validate: validateReadFileArgs,
    isConcurrencySafe: () => true,
    async execute(args, context) {
      const fail = (code: string) => ({ status: 'error' as const, output: code })
      context.signal.throwIfAborted()

      const checked = await resolveExistingWorkspacePath(root, args.path)
      if (!checked.ok) return fail(checked.code)
      context.signal.throwIfAborted()

      try {
        const file = await open(checked.absolutePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
        try {
          const stat = await file.stat()
          if (!stat.isFile()) return fail('not_regular_file')

          const bytes = Buffer.alloc(Math.min(stat.size, maxRawBytes))
          let bytesRead = 0
          while (bytesRead < bytes.length) {
            context.signal.throwIfAborted()
            const chunk = await file.read(bytes, bytesRead, bytes.length - bytesRead, bytesRead)
            if (!chunk.bytesRead) break
            bytesRead += chunk.bytesRead
          }
          context.signal.throwIfAborted()
          if (bytes.subarray(0, bytesRead).includes(0)) return fail('binary_file_denied')

          const decoded = context.redactText(new TextDecoder('utf-8').decode(bytes.subarray(0, bytesRead), { stream: true }))
          const formatted = formatNumberedLines(decoded, args.offset, args.limit, stat.size > bytesRead)
          return { status: 'success', output: formatted }
        } finally {
          await file.close()
        }
      } catch {
        context.signal.throwIfAborted()
        return fail('file_read_failed')
      }
    },
  }
}

/**
 * 创建 `read_file` Cordis 插件：依赖 `ctx.tools`（ToolRegistry），挂载自动注册，Fiber 卸载自动回收。
 */
export function createReadFilePlugin(options: ReadFileToolOptions): Component.Object<void> {
  return {
    name: 'tool-read-file',
    inject: ['tools'],
    apply(ctx: Context) {
      ctx.tools.register(createReadFileTool(options))
    },
  }
}
