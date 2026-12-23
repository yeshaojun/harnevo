/**
 * 受控文件写入工具（write_file）独立实现。
 *
 * 职责：在工作区安全边界内创建新文件或整文件覆写；自动创建父目录，严格阻止越界、隐藏/敏感文件、
 * 符号链接覆盖及通过符号链接目录逃逸写入。
 * 边界与依赖方向：仅通过公开出口依赖 `cordis` 与 `plugins/tool-registry`。
 */

import type { Component, Context } from 'cordis'
import { lstat, mkdir, realpath, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import {
  isPermittedWorkspacePath,
  resolveWorkspaceRoot,
  resolveWritableWorkspacePath,
  type ToolSpec,
  type ToolValidationResult,
} from '../tool-registry/index.js'

const DEFAULT_MAX_WRITE_BYTES = 512 * 1024
const ALLOWED_KEYS = new Set(['path', 'content'])

/** `write_file` 解析后的强类型参数。 */
export interface WriteFileArgs {
  readonly path: string
  readonly content: string
}

/** `write_file` 工具配置。 */
export interface WriteFileToolOptions {
  /** 唯一允许写入的工作区根目录。 */
  readonly workspaceRoot: string
  /** 单次写入最大 UTF-8 字节上限（默认 512 KiB）。 */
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
    if (Buffer.byteLength(args.content, 'utf8') > maxWriteBytes) {
      return { ok: false, code: 'content_too_large', message: `写入内容超过 ${maxWriteBytes} 字节上限` }
    }
    return { ok: true, data: { path: args.path, content: args.content } }
  }
}

/** 构造标准 `write_file` 工具规格。 */
export function createWriteFileTool(options: WriteFileToolOptions): ToolSpec<WriteFileArgs> {
  const root = resolveWorkspaceRoot(options.workspaceRoot)
  const maxWriteBytes = options.maxWriteBytes ?? DEFAULT_MAX_WRITE_BYTES

  return {
    definition: {
      name: 'write_file',
      description: '在工作区内创建新文件或覆写已有普通文本文件（自动创建父目录）。局部修改已有代码请优先使用 edit_file；禁止写入隐藏目录、工作区外或凭证文件。',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '工作区相对文件路径，例如 src/utils/math.ts。' },
          content: { type: 'string', description: '完整的 UTF-8 文本文件内容。' },
        },
        required: ['path', 'content'],
        additionalProperties: false,
      },
    },
    source: 'builtin',
    sideEffect: 'write',
    idempotent: true,
    visibility: 'eager',
    validate: validateWriteFileArgs(maxWriteBytes),
    isConcurrencySafe: () => false,
    async execute(args, context) {
      const fail = (code: string) => ({ status: 'error' as const, output: code })
      context.signal.throwIfAborted()

      const checked = await resolveWritableWorkspacePath(root, args.path)
      if (!checked.ok) return fail(checked.code)

      let existed = false
      try {
        const existingStat = await lstat(checked.absolutePath)
        if (existingStat.isSymbolicLink()) return fail('path_denied')
        if (existingStat.isDirectory()) return fail('is_a_directory')
        if (!existingStat.isFile()) return fail('not_regular_file')
        existed = true
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          return fail('file_write_failed')
        }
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

        await writeFile(checked.absolutePath, args.content, 'utf8')
        const bytes = Buffer.byteLength(args.content, 'utf8')
        const lines = args.content.length === 0 ? 0 : args.content.replace(/\r\n/g, '\n').split('\n').length
        return {
          status: 'success',
          output: `wrote ${checked.relativePath} (${bytes} bytes, ${lines} lines, ${existed ? 'overwritten' : 'created'})`,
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
