/**
 * 只读文件内容检索工具（grep）独立实现。
 *
 * 职责：在工作区内按字面或正则搜索文本文件，输出 `path:line: content` 精确定位结果；
 * 自动跳过隐藏目录、敏感文件、符号链接、二进制文件与超 512 KiB 巨型文件，响应取消信号并受条数上限保护。
 * 边界与依赖方向：仅通过公开出口依赖 `cordis`、`plugins/tool-registry` 与 `plugins/tool-glob`。
 */

import type { Component, Context } from 'cordis'
import { constants } from 'node:fs'
import { open, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { compileGlobMatcher } from '../tool-glob/index.js'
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

const DEFAULT_LIMIT = 50
const MAX_LIMIT = 200
const MAX_FILE_BYTES = 512 * 1024
const MAX_LINE_PREVIEW_CHARS = 200
const MAX_MATCHES_PER_FILE_IN_DIR = 12
const REGEX_META_HINT_PATTERN = /[|.*+?^$()[\]\\]/
const ALLOWED_KEYS = new Set(['pattern', 'path', 'glob', 'regex', 'caseSensitive', 'limit'])

/** `grep` 解析后的强类型参数。 */
export interface GrepArgs {
  readonly pattern: string
  /** 可选检索起点（工作区相对文件或目录路径，默认 `.`）。 */
  readonly path: string
  /** 可选文件名通配符过滤（例如 `*.ts` 或 `**\/*.md`）。 */
  readonly glob?: string
  /** 是否将 pattern 按正则表达式解析（默认 false 字面搜索）。 */
  readonly regex: boolean
  /** 是否区分大小写（默认 true）。 */
  readonly caseSensitive: boolean
  /** 最大命中行数（默认 50，上限 200）。 */
  readonly limit: number
}

/** `grep` 工具配置。 */
export interface GrepToolOptions {
  /** 工作区根目录。 */
  readonly workspaceRoot: string
}

function validateGrepArgs(rawArgs: unknown): ToolValidationResult<GrepArgs> {
  const args = rawArgs as Record<string, unknown> | null
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    return { ok: false, code: 'invalid_arguments' }
  }
  const keys = Object.keys(args)
  if (keys.length === 0 || keys.some(k => !ALLOWED_KEYS.has(k))) {
    return { ok: false, code: 'invalid_arguments' }
  }
  if (typeof args.pattern !== 'string' || !args.pattern || args.pattern.length > 256 || args.pattern.includes('\0')) {
    return { ok: false, code: 'invalid_arguments', message: 'pattern 必须为非空字符串' }
  }

  let targetPath = '.'
  if (args.path !== undefined) {
    if (typeof args.path !== 'string' || args.path.length > 512 || args.path.includes('\0')) {
      return { ok: false, code: 'invalid_arguments', message: 'path 必须为合法相对路径' }
    }
    const trimmed = args.path.trim()
    targetPath = trimmed === '' ? '.' : trimmed
  }

  let globFilter: string | undefined
  if (args.glob !== undefined) {
    if (typeof args.glob !== 'string' || !args.glob.trim() || args.glob.length > 256 || args.glob.includes('\0')) {
      return { ok: false, code: 'invalid_arguments', message: 'glob 必须为非空字符串' }
    }
    globFilter = args.glob.trim()
  }

  const regex = args.regex === undefined ? false : args.regex
  if (typeof regex !== 'boolean') {
    return { ok: false, code: 'invalid_arguments', message: 'regex 必须为布尔值' }
  }

  const caseSensitive = args.caseSensitive === undefined ? true : args.caseSensitive
  if (typeof caseSensitive !== 'boolean') {
    return { ok: false, code: 'invalid_arguments', message: 'caseSensitive 必须为布尔值' }
  }

  let limit = DEFAULT_LIMIT
  if (args.limit !== undefined) {
    if (typeof args.limit !== 'number' || !Number.isSafeInteger(args.limit) || args.limit < 1 || args.limit > MAX_LIMIT) {
      return { ok: false, code: 'invalid_arguments', message: `limit 必须为 1–${MAX_LIMIT} 的整数` }
    }
    limit = args.limit
  }

  return {
    ok: true,
    data: {
      pattern: args.pattern,
      path: targetPath,
      ...(globFilter ? { glob: globFilter } : {}),
      regex,
      caseSensitive,
      limit,
    },
  }
}

/** 构造标准 `grep` 工具规格。 */
export function createGrepTool(options: GrepToolOptions): ToolSpec<GrepArgs> {
  const root = resolveWorkspaceRoot(options.workspaceRoot)

  return {
    definition: {
      name: 'grep',
      description: '在工作区文本文件中搜索指定关键词或正则表达式，返回 `path:line: content` 定位结果。自动跳过隐藏目录、敏感文件与二进制文件。',
      inputSchema: {
        type: 'object',
        properties: {
          pattern: { type: 'string', description: '待检索的关键词或正则表达式。' },
          path: { type: 'string', description: '可选，限定检索的相对文件或目录路径，默认整个工作区。' },
          glob: { type: 'string', description: '可选，按文件名模式过滤（如 *.ts 或 src/**/*.ts）。' },
          regex: { type: 'boolean', description: '可选，是否启用正则模式，默认 false（字面匹配）。' },
          caseSensitive: { type: 'boolean', description: '可选，是否区分大小写，默认 true。' },
          limit: { type: 'integer', minimum: 1, maximum: MAX_LIMIT, description: '可选最大命中条数，默认 50。' },
        },
        required: ['pattern'],
        additionalProperties: false,
      },
    },
    source: 'builtin',
    sideEffect: 'read_only',
    idempotent: true,
    visibility: 'eager',
    validate: validateGrepArgs,
    isConcurrencySafe: () => true,
    async execute(args, context) {
      const fail = (code: string) => ({ status: 'error' as const, output: code })
      context.signal.throwIfAborted()

      let lineMatcher: (line: string) => boolean
      if (args.regex) {
        try {
          const re = new RegExp(args.pattern, args.caseSensitive ? '' : 'i')
          lineMatcher = line => re.test(line)
        } catch {
          return fail('invalid_regex')
        }
      } else {
        const needle = args.caseSensitive ? args.pattern : args.pattern.toLowerCase()
        lineMatcher = args.caseSensitive
          ? line => line.includes(needle)
          : line => line.toLowerCase().includes(needle)
      }

      const startCheck = await resolveExistingWorkspacePath(root, args.path, { allowRoot: true })
      if (!startCheck.ok) return fail(startCheck.code)

      const globMatcher = args.glob ? compileGlobMatcher(args.glob) : undefined
      const hits: string[] = []
      let truncated = false
      let perFileCappedCount = 0

      async function searchFile(fileAbs: string, perFileLimit: number | undefined): Promise<void> {
        context.signal.throwIfAborted()
        const rel = toPosixRelative(root, fileAbs)
        if (globMatcher && !globMatcher(rel) && !globMatcher(rel.split('/').at(-1) ?? rel)) {
          return
        }

        let handle
        try {
          handle = await open(fileAbs, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
        } catch {
          return
        }
        try {
          const st = await handle.stat()
          if (!st.isFile() || st.size === 0 || st.size > MAX_FILE_BYTES) return
          const buf = Buffer.alloc(st.size)
          let offset = 0
          while (offset < buf.length) {
            context.signal.throwIfAborted()
            const chunk = await handle.read(buf, offset, buf.length - offset, offset)
            if (!chunk.bytesRead) break
            offset += chunk.bytesRead
          }
          const slice = buf.subarray(0, offset)
          // 跳过二进制文件（前 8 KiB 包含 NUL 字节）
          if (slice.subarray(0, Math.min(slice.length, 8192)).includes(0)) return

          const text = context.redactText(slice.toString('utf8')).replace(/\r\n/g, '\n')
          const lines = text.split('\n')
          let fileHits = 0
          for (let i = 0; i < lines.length; i++) {
            const line = lines[i]!
            if (lineMatcher(line)) {
              if (hits.length >= args.limit) {
                truncated = true
                return
              }
              if (perFileLimit !== undefined && fileHits >= perFileLimit) {
                perFileCappedCount += 1
                hits.push(`${rel}: ... [more matches in this file omitted; pass path="${rel}" to inspect all]`)
                return
              }
              const preview = line.length > MAX_LINE_PREVIEW_CHARS
                ? `${line.slice(0, MAX_LINE_PREVIEW_CHARS)}…`
                : line
              hits.push(`${rel}:${i + 1}: ${preview}`)
              fileHits += 1
            }
          }
        } finally {
          await handle.close()
        }
      }

      async function walk(dirAbs: string): Promise<void> {
        context.signal.throwIfAborted()
        let entries
        try {
          entries = await readdir(dirAbs, { withFileTypes: true })
        } catch {
          return
        }
        entries.sort((a, b) => a.name.localeCompare(b.name))
        for (const entry of entries) {
          context.signal.throwIfAborted()
          if (truncated) return
          if (entry.isSymbolicLink() || isBlockedDirectoryName(entry.name)) continue
          if (entry.isDirectory() && isSearchIgnoredDirectoryName(entry.name)) continue
          const full = join(dirAbs, entry.name)
          if (!isPermittedWorkspacePath(root, full, false)) continue
          if (entry.isDirectory()) {
            await walk(full)
          } else if (entry.isFile()) {
            await searchFile(full, MAX_MATCHES_PER_FILE_IN_DIR)
          }
        }
      }

      const startStat = await stat(startCheck.absolutePath)
      if (startStat.isFile()) {
        await searchFile(startCheck.absolutePath, undefined)
      } else if (startStat.isDirectory()) {
        await walk(startCheck.absolutePath)
      } else {
        return fail('not_regular_file')
      }

      if (hits.length === 0) {
        if (!args.regex && REGEX_META_HINT_PATTERN.test(args.pattern)) {
          return {
            status: 'success',
            output: `[no matches for "${args.pattern}" (literal mode); hint: pattern contains regex characters—set regex=true if you intended regex/alternation]`,
          }
        }
        return { status: 'success', output: `[no matches for "${args.pattern}"]` }
      }
      if (truncated || perFileCappedCount > 0) {
        hits.push(`[truncated: showing compact matches; narrow path or glob to inspect further]`)
      }
      return { status: 'success', output: hits.join('\n') }
    },
  }
}

/** 创建 `grep` Cordis 插件：依赖 `ctx.tools`，挂载自动注册、卸载自动回收。 */
export function createGrepPlugin(options: GrepToolOptions): Component.Object<void> {
  return {
    name: 'tool-grep',
    inject: ['tools'],
    apply(ctx: Context) {
      ctx.tools.register(createGrepTool(options))
    },
  }
}
