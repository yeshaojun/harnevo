/**
 * 只读文件发现工具（glob）独立实现。
 *
 * 职责：在工作区内按通配符模式安全列出匹配文件的相对路径（零外部依赖，支持 `*`、`**`、`?`、`{a,b}`）；
 * 自动剪枝隐藏目录、node_modules、runs、符号链接目录与敏感文件，严格受结果上限与取消信号约束。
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
  toPosixRelative,
  type ToolSpec,
  type ToolValidationResult,
} from '../tool-registry/index.js'

const DEFAULT_LIMIT = 100
const MAX_LIMIT = 500
const MAX_VISITED_ENTRIES = 10_000
const ALLOWED_KEYS = new Set(['pattern', 'dir', 'limit'])

/** `glob` 解析后的强类型参数。 */
export interface GlobArgs {
  /** 通配符模式（POSIX `/` 风格），例如 `src/**\/*.ts` 或 `*.md`。 */
  readonly pattern: string
  /** 可选起始子目录（工作区相对路径，默认 `.`）。 */
  readonly dir: string
  /** 最大返回条数（默认 100，上限 500）。 */
  readonly limit: number
}

/** `glob` 工具配置。 */
export interface GlobToolOptions {
  /** 工作区根目录。 */
  readonly workspaceRoot: string
}

/**
 * 将常用 glob 模式编译为安全正则（支持双星号递归、`*`、`?`、`{a,b}`，零外部依赖）。
 *
 * Why: 不依赖外部 glob 包保持零运行时膨胀，且显式限制模式长度避免灾难性回溯。
 */
export function compileGlobMatcher(rawPattern: string): (relPath: string) => boolean {
  const normalized = rawPattern.replace(/\\/g, '/').replace(/^\.\//, '')
  let regex = '^'
  let i = 0
  while (i < normalized.length) {
    const ch = normalized[i]!
    if (ch === '*') {
      if (normalized[i + 1] === '*') {
        if (normalized[i + 2] === '/') {
          regex += '(?:.*/)?'
          i += 3
        } else {
          regex += '.*'
          i += 2
        }
      } else {
        regex += '[^/]*'
        i += 1
      }
      continue
    }
    if (ch === '?') {
      regex += '[^/]'
      i += 1
      continue
    }
    if (ch === '{') {
      const close = normalized.indexOf('}', i + 1)
      if (close > i + 1) {
        const alts = normalized
          .slice(i + 1, close)
          .split(',')
          .map(part => part.replace(/[.+^$|()[\]\\*?]/g, '\\$&'))
        regex += `(?:${alts.join('|')})`
        i = close + 1
        continue
      }
    }
    if (/[.+^$|()[\]\\]/.test(ch)) {
      regex += `\\${ch}`
    } else {
      regex += ch
    }
    i += 1
  }
  regex += '$'
  const compiled = new RegExp(regex)
  return (relPath: string) => compiled.test(relPath)
}

function validateGlobArgs(rawArgs: unknown): ToolValidationResult<GlobArgs> {
  const args = rawArgs as Record<string, unknown> | null
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    return { ok: false, code: 'invalid_arguments' }
  }
  const keys = Object.keys(args)
  if (keys.length === 0 || keys.some(k => !ALLOWED_KEYS.has(k))) {
    return { ok: false, code: 'invalid_arguments' }
  }
  if (typeof args.pattern !== 'string' || !args.pattern.trim() || args.pattern.length > 256 || args.pattern.includes('\0')) {
    return { ok: false, code: 'invalid_arguments', message: 'pattern 必须为非空字符串' }
  }

  let dir = '.'
  if (args.dir !== undefined) {
    if (typeof args.dir !== 'string' || args.dir.length > 512 || args.dir.includes('\0')) {
      return { ok: false, code: 'invalid_arguments', message: 'dir 必须为合法相对目录路径' }
    }
    const trimmed = args.dir.trim()
    // Why: 模型经常传 dir: "" 表示工作区根目录，宽容归一化为 "." 避免白白浪费一轮重试。
    dir = trimmed === '' ? '.' : trimmed
  }

  let limit = DEFAULT_LIMIT
  if (args.limit !== undefined) {
    if (typeof args.limit !== 'number' || !Number.isSafeInteger(args.limit) || args.limit < 1 || args.limit > MAX_LIMIT) {
      return { ok: false, code: 'invalid_arguments', message: `limit 必须为 1–${MAX_LIMIT} 的整数` }
    }
    limit = args.limit
  }

  return { ok: true, data: { pattern: args.pattern.trim(), dir, limit } }
}

/** 构造标准 `glob` 工具规格。 */
export function createGlobTool(options: GlobToolOptions): ToolSpec<GlobArgs> {
  const root = resolveWorkspaceRoot(options.workspaceRoot)

  return {
    definition: {
      name: 'glob',
      description: '按通配符模式在工作区内快速查找文件路径（支持 *、**、?、{a,b}）。自动忽略隐藏目录、node_modules 与运行产物目录。',
      inputSchema: {
        type: 'object',
        properties: {
          pattern: { type: 'string', description: '通配符模式，例如 **/*.ts 或 src/**/*.test.ts。' },
          dir: { type: 'string', description: '可选起始子目录（工作区相对路径），默认整个工作区。' },
          limit: { type: 'integer', minimum: 1, maximum: MAX_LIMIT, description: '可选最大返回条数，默认 100。' },
        },
        required: ['pattern'],
        additionalProperties: false,
      },
    },
    source: 'builtin',
    sideEffect: 'read_only',
    idempotent: true,
    visibility: 'eager',
    validate: validateGlobArgs,
    isConcurrencySafe: () => true,
    async execute(args, context) {
      const fail = (code: string) => ({ status: 'error' as const, output: code })
      context.signal.throwIfAborted()

      const base = await resolveExistingWorkspacePath(root, args.dir, { allowRoot: true })
      if (!base.ok) return fail(base.code)
      const baseAbs = base.absolutePath

      try {
        const baseStat = await stat(baseAbs)
        if (!baseStat.isDirectory()) return fail('not_a_directory')
      } catch {
        return fail('file_not_found')
      }

      const match = compileGlobMatcher(args.pattern)
      const matches: string[] = []
      let truncated = false
      let visited = 0

      async function walk(currentAbs: string): Promise<void> {
        context.signal.throwIfAborted()
        let entries
        try {
          entries = await readdir(currentAbs, { withFileTypes: true })
        } catch {
          return
        }
        entries.sort((a, b) => a.name.localeCompare(b.name))

        for (const entry of entries) {
          context.signal.throwIfAborted()
          if (visited >= MAX_VISITED_ENTRIES) {
            truncated = true
            return
          }
          visited += 1

          // 剪枝：跳过隐藏/忽略目录、常见构建产物目录（dist/build/coverage）以及符号链接
          if (entry.isSymbolicLink() || isBlockedDirectoryName(entry.name)) continue
          if (entry.isDirectory() && isSearchIgnoredDirectoryName(entry.name)) continue

          const fullAbs = join(currentAbs, entry.name)
          if (!isPermittedWorkspacePath(root, fullAbs, false)) continue

          if (entry.isDirectory()) {
            await walk(fullAbs)
            if (truncated) return
          } else if (entry.isFile()) {
            const relFromBase = toPosixRelative(baseAbs, fullAbs)
            const relFromRoot = toPosixRelative(root, fullAbs)
            if (match(relFromBase) || match(relFromRoot)) {
              if (matches.length >= args.limit) {
                truncated = true
                return
              }
              matches.push(relFromRoot)
            }
          }
        }
      }

      await walk(baseAbs)
      if (matches.length === 0) {
        return { status: 'success', output: `[no files matched pattern "${args.pattern}"]` }
      }

      const lines = [...matches]
      if (truncated) {
        lines.push(`[truncated: showing first ${matches.length} matches; narrow pattern or dir to inspect more]`)
      }
      return { status: 'success', output: lines.join('\n') }
    },
  }
}

/** 创建 `glob` Cordis 插件：依赖 `ctx.tools`，挂载自动注册、卸载自动回收。 */
export function createGlobPlugin(options: GlobToolOptions): Component.Object<void> {
  return {
    name: 'tool-glob',
    inject: ['tools'],
    apply(ctx: Context) {
      ctx.tools.register(createGlobTool(options))
    },
  }
}
