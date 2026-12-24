/**
 * 只读目录列表工具（list_dir）独立实现。
 *
 * 职责：单层列出工作区指定目录下的子目录（带 `/` 后缀）与普通文件（带紧凑体积），
 * 让模型 1 步即可看清项目顶层结构而无需用 `glob` 盲猜目录名；自动跳过隐藏、敏感、符号链接及默认构建产物目录。
 * 边界与依赖方向：仅通过公开出口依赖 `cordis` 与 `plugins/tool-registry`。
 */

import type { Component, Context } from 'cordis'
import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  isBlockedDirectoryName,
  isPermittedWorkspacePath,
  isSearchIgnoredDirectoryName,
  resolveExistingWorkspacePath,
  resolveWorkspaceRoot,
  type ToolSpec,
  type ToolValidationResult,
} from '../tool-registry/index.js'

const DEFAULT_LIMIT = 200
const MAX_LIMIT = 500
const ALLOWED_KEYS = new Set(['path', 'limit'])

/** `list_dir` 解析后的强类型参数。 */
export interface ListDirArgs {
  /** 工作区相对目录路径，省略、空字符串或 `.` 均代表工作区根目录。 */
  readonly path: string
  /** 最大返回条目数（默认 200，上限 500）。 */
  readonly limit: number
}

/** `list_dir` 工具配置。 */
export interface ListDirToolOptions {
  /** 工作区根目录。 */
  readonly workspaceRoot: string
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`
}

function validateListDirArgs(rawArgs: unknown): ToolValidationResult<ListDirArgs> {
  const args = (rawArgs ?? {}) as Record<string, unknown>
  if (typeof args !== 'object' || Array.isArray(args)) {
    return { ok: false, code: 'invalid_arguments' }
  }
  const keys = Object.keys(args)
  if (keys.some(k => !ALLOWED_KEYS.has(k))) {
    return { ok: false, code: 'invalid_arguments' }
  }

  let path = '.'
  if (args.path !== undefined) {
    if (typeof args.path !== 'string' || args.path.length > 512 || args.path.includes('\0')) {
      return { ok: false, code: 'invalid_arguments', message: 'path 必须为合法相对目录路径' }
    }
    const trimmed = args.path.trim()
    path = trimmed === '' ? '.' : trimmed
  }

  let limit = DEFAULT_LIMIT
  if (args.limit !== undefined) {
    if (typeof args.limit !== 'number' || !Number.isSafeInteger(args.limit) || args.limit < 1 || args.limit > MAX_LIMIT) {
      return { ok: false, code: 'invalid_arguments', message: `limit 必须为 1–${MAX_LIMIT} 的整数` }
    }
    limit = args.limit
  }

  return { ok: true, data: { path, limit } }
}

/** 构造标准 `list_dir` 工具规格。 */
export function createListDirTool(options: ListDirToolOptions): ToolSpec<ListDirArgs> {
  const root = resolveWorkspaceRoot(options.workspaceRoot)

  return {
    definition: {
      name: 'list_dir',
      description: '列出工作区指定目录下一级的子目录（以 / 结尾）与普通文件。了解项目顶层或某目录结构时应优先调用此工具；默认省略隐藏、敏感及构建产物目录。',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '可选，工作区相对目录路径；省略或 "." 表示工作区根目录。' },
          limit: { type: 'integer', minimum: 1, maximum: MAX_LIMIT, description: '可选，最大返回条目数，默认 200。' },
        },
        required: [],
        additionalProperties: false,
      },
    },
    source: 'builtin',
    sideEffect: 'read_only',
    idempotent: true,
    visibility: 'eager',
    validate: validateListDirArgs,
    isConcurrencySafe: () => true,
    async execute(args, context) {
      const fail = (code: string) => ({ status: 'error' as const, output: code })
      context.signal.throwIfAborted()

      const checked = await resolveExistingWorkspacePath(root, args.path, { allowRoot: true })
      if (!checked.ok) return fail(checked.code)

      try {
        const dirStat = await stat(checked.absolutePath)
        if (!dirStat.isDirectory()) return fail('not_a_directory')
      } catch {
        return fail('file_not_found')
      }

      let entries
      try {
        entries = await readdir(checked.absolutePath, { withFileTypes: true })
      } catch {
        return fail('dir_read_failed')
      }

      const dirs: string[] = []
      const files: string[] = []
      let omittedBuildDirs = 0

      for (const entry of entries) {
        context.signal.throwIfAborted()
        if (entry.isSymbolicLink() || isBlockedDirectoryName(entry.name)) continue
        const fullAbs = join(checked.absolutePath, entry.name)
        if (!isPermittedWorkspacePath(root, fullAbs, false)) continue

        if (entry.isDirectory()) {
          if (isSearchIgnoredDirectoryName(entry.name)) {
            omittedBuildDirs += 1
            continue
          }
          dirs.push(`${entry.name}/`)
        } else if (entry.isFile()) {
          try {
            const st = await stat(fullAbs)
            files.push(`${entry.name} (${formatSize(st.size)})`)
          } catch {
            files.push(entry.name)
          }
        }
      }

      dirs.sort((a, b) => a.localeCompare(b))
      files.sort((a, b) => a.localeCompare(b))
      const all = [...dirs, ...files]
      if (all.length === 0) {
        return { status: 'success', output: `[empty directory: ${checked.relativePath}]` }
      }

      const shown = all.slice(0, args.limit)
      const lines = [
        `[${checked.relativePath}] (${dirs.length} dirs, ${files.length} files)`,
        ...shown,
      ]
      if (all.length > args.limit) {
        lines.push(`[truncated: showing ${args.limit} of ${all.length} entries]`)
      }
      if (omittedBuildDirs > 0) {
        lines.push(`[note: ${omittedBuildDirs} build/cache dir(s) such as dist/ omitted by default]`)
      }
      return { status: 'success', output: lines.join('\n') }
    },
  }
}

/** 创建 `list_dir` Cordis 插件：依赖 `ctx.tools`，挂载自动注册、卸载自动回收。 */
export function createListDirPlugin(options: ListDirToolOptions): Component.Object<void> {
  return {
    name: 'tool-list-dir',
    inject: ['tools'],
    apply(ctx: Context) {
      ctx.tools.register(createListDirTool(options))
    },
  }
}
