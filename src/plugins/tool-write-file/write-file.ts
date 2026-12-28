/**
 * 受控文件写入工具（write_file）独立实现（同目录临时文件 + rename 原子落盘 + 可选分块追加）。
 *
 * 职责：在工作区安全边界内创建新文件、原子整文件覆写或分块追加大文件；自动创建父目录，
 * 严格阻止越界、隐藏/敏感文件、符号链接覆盖及通过符号链接目录逃逸写入。
 * 边界与依赖方向：仅通过公开出口依赖 `cordis` 与 `plugins/tool-registry`。
 */

import type { Component, Context } from 'cordis'
import { randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import { appendFile, lstat, mkdir, open, realpath, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  isPermittedWorkspacePath,
  resolveWorkspaceRoot,
  resolveWritableWorkspacePath,
  type ToolSpec,
  type ToolValidationResult,
} from '../tool-registry/index.js'

const DEFAULT_MAX_WRITE_BYTES = 512 * 1024
const ALLOWED_KEYS = new Set(['path', 'content', 'append'])

/** `write_file` 解析后的强类型参数。 */
export interface WriteFileArgs {
  readonly path: string
  readonly content: string
  /** 是否以追加模式写入文件末尾（默认 false 整文件原子覆写；适用于大文件分块生成）。 */
  readonly append: boolean
}

/** `write_file` 工具配置。 */
export interface WriteFileToolOptions {
  /** 唯一允许写入的工作区根目录。 */
  readonly workspaceRoot: string
  /** 单次写入或追加后目标文件的最大 UTF-8 字节上限（默认 512 KiB）。 */
  readonly maxWriteBytes?: number
}

function validateWriteFileArgs(maxWriteBytes: number) {
  return (rawArgs: unknown): ToolValidationResult<WriteFileArgs> => {
    const args = rawArgs as Record<string, unknown> | null
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      return { ok: false, code: 'invalid_arguments' }
    }
    const keys = Object.keys(args)
    if (keys.length === 0 || keys.some(k => !ALLOWED_KEYS.has(k))) {
      return { ok: false, code: 'invalid_arguments' }
    }
    if (typeof args.path !== 'string' || !args.path || args.path.length > 1024 || args.path.includes('\0')) {
      return { ok: false, code: 'invalid_arguments', message: 'path 必须为合法相对路径' }
    }
    if (typeof args.content !== 'string') {
      return { ok: false, code: 'invalid_arguments', message: 'content 必须为字符串' }
    }
    const append = args.append === undefined ? false : args.append
    if (typeof append !== 'boolean') {
      return { ok: false, code: 'invalid_arguments', message: 'append 必须为布尔值' }
    }
    if (Buffer.byteLength(args.content, 'utf8') > maxWriteBytes) {
      return { ok: false, code: 'content_too_large', message: `写入内容超过 ${maxWriteBytes} 字节上限` }
    }
    return { ok: true, data: { path: args.path, content: args.content, append } }
  }
}

/** 同目录临时文件写入后原子 rename 替换目标文件，防止异常中断留下损坏半截文件。 */
async function atomicWriteUtf8(targetPath: string, content: string): Promise<void> {
  const tempPath = join(dirname(targetPath), `.harnevo-tmp-${process.pid}-${randomBytes(6).toString('hex')}`)
  try {
    await writeFile(tempPath, content, { encoding: 'utf8', flag: 'wx' })
    await rename(tempPath, targetPath)
  } catch (error) {
    await unlink(tempPath).catch(() => {})
    throw error
  }
}

/** 安全读取已有普通文件全部字节（不跟随符号链接），用于 append 边界换行检测与拼接预览。 */
async function readExistingBytesNoFollow(absolutePath: string, signal: AbortSignal): Promise<Buffer> {
  const handle = await open(absolutePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const st = await handle.stat()
    const buf = Buffer.alloc(st.size)
    let read = 0
    while (read < buf.length) {
      signal.throwIfAborted()
      const chunk = await handle.read(buf, read, buf.length - read, read)
      if (!chunk.bytesRead) break
      read += chunk.bytesRead
    }
    return buf.subarray(0, read)
  } finally {
    await handle.close()
  }
}

/** 构造 append 拼接处前后各 2 行的带行号预览，便于模型立即确认行边界是否粘连。 */
function formatAppendBoundaryPreview(
  existingText: string,
  appendedPayload: string,
  autoNewline: boolean,
): { readonly joinLine: number; readonly preview: string } {
  const existingNorm = existingText.replace(/\r\n/g, '\n')
  const payloadNorm = appendedPayload.replace(/\r\n/g, '\n')
  const combinedNorm = existingNorm + payloadNorm

  let joinLine = 1
  if (existingNorm.length > 0) {
    const existingLineSlots = existingNorm.split('\n').length
    if (existingNorm.endsWith('\n')) {
      joinLine = existingLineSlots
    } else if (autoNewline || payloadNorm.startsWith('\n')) {
      joinLine = existingLineSlots + 1
    } else {
      joinLine = existingLineSlots
    }
  }

  const rawLines = combinedNorm.split('\n')
  // 若全文以单个换行符结尾，去掉末尾空槽以免行号预览多出一条空白尾行
  const displayLines = rawLines.length > 1 && rawLines[rawLines.length - 1] === '' ? rawLines.slice(0, -1) : rawLines
  const clampedJoin = Math.max(1, Math.min(displayLines.length, joinLine))
  const startLine = Math.max(1, clampedJoin - 2)
  const endLine = Math.min(displayLines.length, clampedJoin + 2)
  const width = String(endLine).length
  const preview = displayLines
    .slice(startLine - 1, endLine)
    .map((line, idx) => `${String(startLine + idx).padStart(width, ' ')} | ${line}`)
    .join('\n')

  return { joinLine: clampedJoin, preview }
}

/** 构造标准 `write_file` 工具规格。 */
export function createWriteFileTool(options: WriteFileToolOptions): ToolSpec<WriteFileArgs> {
  const root = resolveWorkspaceRoot(options.workspaceRoot)
  const maxWriteBytes = options.maxWriteBytes ?? DEFAULT_MAX_WRITE_BYTES
  const maxWriteKiB = Math.max(1, Math.round(maxWriteBytes / 1024))

  return {
    definition: {
      name: 'write_file',
      description: `在工作区内创建新文件、原子覆写已有普通文本文件，或通过 append=true 分块追加大文件（自动创建父目录）。单次支持最大 ${maxWriteKiB} KiB，常规源码/测试文件请一次性整文件写入，仅单次输出超长时再使用 append=true；局部修改已有代码请优先使用 edit_file；禁止写入隐藏目录、工作区外或凭证文件。`,
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '工作区相对文件路径，例如 src/utils/math.ts。' },
          content: { type: 'string', description: 'UTF-8 文本内容（覆写时为完整文件，append=true 时为追加片段）。' },
          append: {
            type: 'boolean',
            description:
              '可选，是否追加至文件末尾（默认 false）；仅写超大文件时分块使用。已有文件末尾与新片段开头均无换行时会自动补一个换行以防行粘连，并返回拼接边界预览。',
          },
        },
        required: ['path', 'content'],
        additionalProperties: false,
      },
    },
    source: 'builtin',
    sideEffect: 'write',
    idempotent: false,
    visibility: 'eager',
    validate: validateWriteFileArgs(maxWriteBytes),
    isConcurrencySafe: () => false,
    async execute(args, context) {
      const fail = (code: string) => ({ status: 'error' as const, output: code })
      context.signal.throwIfAborted()

      const checked = await resolveWritableWorkspacePath(root, args.path)
      if (!checked.ok) return fail(checked.code)

      let existed = false
      let existingSize = 0
      try {
        const existingStat = await lstat(checked.absolutePath)
        if (existingStat.isSymbolicLink()) return fail('path_denied')
        if (existingStat.isDirectory()) return fail('is_a_directory')
        if (!existingStat.isFile()) return fail('not_regular_file')
        existed = true
        existingSize = existingStat.size
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          return fail('file_write_failed')
        }
      }

      const incomingBytes = Buffer.byteLength(args.content, 'utf8')
      if (args.append && existingSize + incomingBytes > maxWriteBytes) {
        return fail(`content_too_large: 追加后总大小将超过 ${maxWriteBytes} 字节上限`)
      }

      let existingText: string | undefined
      let isBinaryExisting = false
      let payload = args.content
      let autoNewline = false

      if (args.append && existed) {
        try {
          const existingBuf = await readExistingBytesNoFollow(checked.absolutePath, context.signal)
          isBinaryExisting = existingBuf.subarray(0, Math.min(existingBuf.length, 8192)).includes(0)
          if (!isBinaryExisting) {
            existingText = existingBuf.toString('utf8')
            // Why: 实测轨迹 #7f9e9f12 中模型/代理多次发出首尾无换行的 append 片段，
            // 直接字节拼接会导致代码行粘连（如 `import xdef test_()`）；非空文本边界默认补换行兜底。
            const existingEndsWithNl = existingText.endsWith('\n') || existingText.endsWith('\r')
            const incomingStartsWithNl = args.content.startsWith('\n') || args.content.startsWith('\r')
            if (existingText.length > 0 && args.content.length > 0 && !existingEndsWithNl && !incomingStartsWithNl) {
              const newlineSeq = existingText.includes('\r\n') ? '\r\n' : '\n'
              payload = newlineSeq + args.content
              autoNewline = true
            }
          }
        } catch {
          context.signal.throwIfAborted()
          return fail('file_write_failed')
        }
      }

      const writeBytes = Buffer.byteLength(payload, 'utf8')
      if (args.append && existingSize + writeBytes > maxWriteBytes) {
        return fail(`content_too_large: 追加后总大小将超过 ${maxWriteBytes} 字节上限`)
      }

      context.signal.throwIfAborted()
      try {
        const parentDir = dirname(checked.absolutePath)
        await mkdir(parentDir, { recursive: true })
        // Why: 建目录后再次复核父目录真实物理路径仍在工作区内，防止并发软链替换。
        const realParent = await realpath(parentDir)
        if (!isPermittedWorkspacePath(root, realParent, true)) {
          return fail('path_denied')
        }
        context.signal.throwIfAborted()

        if (args.append && existed) {
          await appendFile(checked.absolutePath, payload, 'utf8')
        } else {
          await atomicWriteUtf8(checked.absolutePath, payload)
        }

        const lines = args.content.length === 0 ? 0 : args.content.replace(/\r\n/g, '\n').split('\n').length
        const action = args.append && existed ? 'appended' : existed ? 'overwritten' : 'created'
        if (args.append && existed && existingText !== undefined && !isBinaryExisting) {
          const autoNote = autoNewline ? ', autoNewline=true' : ''
          const { joinLine, preview } = formatAppendBoundaryPreview(existingText, payload, autoNewline)
          return {
            status: 'success',
            output: `wrote ${checked.relativePath} (${writeBytes} bytes, ${lines} lines, ${action}${autoNote}, join around line ${joinLine})\n${preview}`,
          }
        }
        return {
          status: 'success',
          output: `wrote ${checked.relativePath} (${writeBytes} bytes, ${lines} lines, ${action})`,
        }
      } catch {
        context.signal.throwIfAborted()
        return fail('file_write_failed')
      }
    },
  }
}

/** 创建 `write_file` Cordis 插件：依赖 `ctx.tools`，挂载自动注册、卸载自动回收。 */
export function createWriteFilePlugin(options: WriteFileToolOptions): Component.Object<void> {
  return {
    name: 'tool-write-file',
    inject: ['tools'],
    apply(ctx: Context) {
      ctx.tools.register(createWriteFileTool(options))
    },
  }
}
