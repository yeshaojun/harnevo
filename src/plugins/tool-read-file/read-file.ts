/**
 * 只读文件读取工具（read_file）独立实现（流式按行分页、支持超大文件任意行号偏移与单行防爆截断）。
 *
 * 职责：向 `ToolRegistry` 提供自描述的 `read_file` 工具规格与 Cordis 插件封装；
 * 强制复用共享工作区路径守卫，禁止读取工作区外、符号链接逃逸、隐藏目录、凭证与二进制文件；
 * 通过分块流式扫描突破旧 64 KiB 偏移死上限，同时对单页返回窗口与超长单行实施安全保护。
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

const DEFAULT_MAX_WINDOW_BYTES = 64 * 1024
const MAX_SCAN_FILE_BYTES = 32 * 1024 * 1024
const READ_CHUNK_BYTES = 16 * 1024
const MAX_SINGLE_LINE_CHARS = 1000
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
  /** 单次分页窗口允许收集的最大 UTF-8 字节数（默认 64 KiB）。 */
  readonly maxRawReadBytes?: number
  /** 允许流式扫描的最大文件总字节数（默认 32 MiB）。 */
  readonly maxScanFileBytes?: number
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

/** 对单行超长内容执行安全截断，防止压缩后的单行巨型 JSON/JS 瞬间占满整页上下文。 */
function formatSingleLine(rawLine: string, redactText: (text: string) => string): string {
  const clean = redactText(rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine)
  if (clean.length <= MAX_SINGLE_LINE_CHARS) return clean
  return `${clean.slice(0, MAX_SINGLE_LINE_CHARS)}… [line truncated: ${clean.length} chars]`
}

/**
 * 构造标准的 `read_file` 工具规格（可单独测试，也可挂载进任意 ToolRegistry）。
 */
export function createReadFileTool(options: ReadFileToolOptions): ToolSpec<ReadFileArgs> {
  const root = resolveWorkspaceRoot(options.workspaceRoot)
  const maxWindowBytes = options.maxRawReadBytes ?? DEFAULT_MAX_WINDOW_BYTES
  const maxScanBytes = options.maxScanFileBytes ?? MAX_SCAN_FILE_BYTES

  return {
    definition: {
      name: 'read_file',
      description: '流式读取工作区中的普通文本文件并附带行号，支持大文件任意行号分页。支持可选 offset（1-based 起始行）与 limit（行数，默认 200）；不允许读取隐藏目录、凭证或工作区外文件。',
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
          if (stat.size === 0) return { status: 'success', output: '[empty file]' }
          if (stat.size > maxScanBytes) return fail('file_too_large')

          const chunkBuf = Buffer.allocUnsafe(Math.min(READ_CHUNK_BYTES, stat.size))
          const decoder = new TextDecoder('utf-8')
          let fileOffset = 0
          let checkedBinary = false
          let carry = ''
          let currentLine = 0
          const endLineTarget = args.offset + args.limit - 1

          const collected: Array<{ lineNo: number; text: string }> = []
          let windowBytes = 0
          let hitWindowCap = false
          let hasMoreLines = false

          const pushLine = (line: string): boolean => {
            currentLine += 1
            if (currentLine < args.offset) return true
            if (currentLine > endLineTarget) {
              hasMoreLines = true
              return false
            }
            const formatted = formatSingleLine(line, context.redactText)
            const lineBytes = Buffer.byteLength(formatted, 'utf8') + 12
            if (collected.length > 0 && windowBytes + lineBytes > maxWindowBytes) {
              hitWindowCap = true
              hasMoreLines = true
              return false
            }
            collected.push({ lineNo: currentLine, text: formatted })
            windowBytes += lineBytes
            return true
          }

          let stopScanning = false
          while (fileOffset < stat.size && !stopScanning) {
            context.signal.throwIfAborted()
            const toRead = Math.min(chunkBuf.length, stat.size - fileOffset)
            const { bytesRead } = await file.read(chunkBuf, 0, toRead, fileOffset)
            if (bytesRead <= 0) break
            const slice = chunkBuf.subarray(0, bytesRead)

            // 仅需在前 8 KiB 检测二进制 NUL 字节，避免对超大文本做重复字节扫描
            if (!checkedBinary) {
              const probeLen = Math.min(slice.length, 8192)
              if (slice.subarray(0, probeLen).includes(0)) return fail('binary_file_denied')
              if (fileOffset + bytesRead >= 8192 || fileOffset + bytesRead >= stat.size) {
                checkedBinary = true
              }
            }

            fileOffset += bytesRead
            const isLastChunk = fileOffset >= stat.size
            carry += decoder.decode(slice, { stream: !isLastChunk })

            let newlineIdx = carry.indexOf('\n')
            while (newlineIdx !== -1) {
              const rawLine = carry.slice(0, newlineIdx)
              carry = carry.slice(newlineIdx + 1)
              if (!pushLine(rawLine)) {
                stopScanning = true
                break
              }
              newlineIdx = carry.indexOf('\n')
            }
          }

          // 文件末尾非空残余行（尾随单个换行符不额外渲染为空白尾行）
          if (!stopScanning && carry.length > 0) {
            pushLine(carry)
          } else if (stopScanning && fileOffset < stat.size) {
            hasMoreLines = true
          }

          if (collected.length === 0) {
            return {
              status: 'success',
              output: `[EOF: file has ${currentLine} lines, requested offset=${args.offset}]`,
            }
          }

          const lastLineNo = collected.at(-1)!.lineNo
          const width = String(lastLineNo).length
          const body = collected
            .map(item => `${String(item.lineNo).padStart(width, ' ')} | ${item.text}`)
            .join('\n')

          const notes: string[] = []
          if (hasMoreLines) {
            const totalHint = fileOffset >= stat.size ? ` of ${currentLine}` : '+'
            notes.push(`[showing lines ${args.offset}-${lastLineNo}${totalHint}; pass offset=${lastLineNo + 1} to continue]`)
          }
          if (hitWindowCap) {
            notes.push(`[page capped at ${Math.round(maxWindowBytes / 1024)} KiB window]`)
          }
          return {
            status: 'success',
            output: notes.length > 0 ? `${body}\n${notes.join('\n')}` : body,
          }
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
