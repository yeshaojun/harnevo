/**
 * 精准局部编辑工具（edit_file）—— 4 级渐进容错匹配 + 唯一性底线。
 *
 * 职责：吸收大模型常见的换行符、首尾空行与缩进空格幻觉，同时严守唯一性底线（命中 > 1 处且未指定 replaceAll 时严禁盲目替换）；
 * 保留原文件换行风格并返回命中层级与局部上下文预览。
 * 边界与依赖方向：仅通过公开出口依赖 `cordis` 与 `plugins/tool-registry`。
 */

import type { Component, Context } from 'cordis'
import { constants } from 'node:fs'
import { lstat, open, writeFile } from 'node:fs/promises'
import {
  resolveExistingWorkspacePath,
  resolveWorkspaceRoot,
  type ToolSpec,
  type ToolValidationResult,
} from '../tool-registry/index.js'

const MAX_EDIT_FILE_BYTES = 512 * 1024
const ALLOWED_KEYS = new Set(['path', 'oldText', 'newText', 'replaceAll'])

/** `edit_file` 解析后的强类型参数。 */
export interface EditFileArgs {
  readonly path: string
  readonly oldText: string
  readonly newText: string
  /** 是否替换全部命中项（默认 false，要求目标唯一命中）。 */
  readonly replaceAll: boolean
}

/** `edit_file` 工具配置。 */
export interface EditFileToolOptions {
  /** 唯一允许编辑的工作区根目录。 */
  readonly workspaceRoot: string
  /** 允许编辑的单文件最大字节上限（默认 512 KiB）。 */
  readonly maxFileBytes?: number
}

/** 4 级渐进匹配层级定义。 */
export type EditMatchLevel = 1 | 2 | 3 | 4

/** 纯函数编辑结果（供工具与行为单测直接复用）。 */
export type FuzzyEditResult =
  | {
      readonly ok: true
      readonly updatedText: string
      readonly matchLevel: EditMatchLevel
      readonly replacements: number
      readonly firstStartLine: number
      readonly firstEndLine: number
    }
  | {
      readonly ok: false
      readonly code: 'edit_target_not_found' | 'multiple_matches'
      readonly count?: number
      readonly lines?: readonly number[]
    }

interface MatchSpan {
  readonly start: number
  readonly end: number
  readonly startLine: number
  readonly replacement: string
}

/** 查找文本中所有非重叠字面子串的字符区间。 */
function findExactSpans(haystack: string, needle: string, replacement: string): MatchSpan[] {
  if (!needle) return []
  const spans: MatchSpan[] = []
  let from = 0
  while (from <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, from)
    if (idx === -1) break
    const startLine = haystack.slice(0, idx).split('\n').length
    spans.push({ start: idx, end: idx + needle.length, startLine, replacement })
    from = idx + needle.length
  }
  return spans
}

/** 裁剪文本首尾的纯空白行（保留中间行内容与缩进）。 */
function trimEdgeBlankLines(text: string): string {
  const lines = text.split('\n')
  let start = 0
  let end = lines.length
  while (start < end && lines[start]!.trim() === '') start += 1
  while (end > start && lines[end - 1]!.trim() === '') end -= 1
  return lines.slice(start, end).join('\n')
}

/** 提取一行文本的前导空白。 */
function leadingIndent(line: string): string {
  const match = line.match(/^[\t ]*/)
  return match ? match[0] : ''
}

/**
 * 在 Level 4 缩进容错匹配时，按命中块第一行的原始缩进自动对齐 `newText` 的基础缩进，
 * 避免模型少敲一层缩进导致整段替换后缩进错乱。
 */
function alignReplacementIndent(matchedLines: readonly string[], oldLines: readonly string[], newText: string): string {
  const firstMatchedNonEmpty = matchedLines.find(line => line.trim().length > 0)
  const firstOldNonEmpty = oldLines.find(line => line.trim().length > 0)
  if (!firstMatchedNonEmpty || !firstOldNonEmpty) return newText

  const targetIndent = leadingIndent(firstMatchedNonEmpty)
  const sourceIndent = leadingIndent(firstOldNonEmpty)
  if (targetIndent === sourceIndent) return newText

  return newText
    .split('\n')
    .map((line) => {
      if (line.trim() === '') return line
      if (sourceIndent && line.startsWith(sourceIndent)) {
        return targetIndent + line.slice(sourceIndent.length)
      }
      return targetIndent + line.trimStart()
    })
    .join('\n')
}

/** Level 4：逐行去首尾空白滑动窗口匹配（要求至少包含 1 个非空行，防止纯空行误匹配）。 */
function findTrimmedLineSpans(normalizedSource: string, normalizedOld: string, normalizedNew: string): MatchSpan[] {
  const oldLines = trimEdgeBlankLines(normalizedOld).split('\n')
  if (oldLines.length === 0 || oldLines.every(line => line.trim() === '')) return []

  const sourceLines = normalizedSource.split('\n')
  if (oldLines.length > sourceLines.length) return []

  // 预计算每行在 normalizedSource 中的起始字符偏移
  const lineOffsets: number[] = []
  let offset = 0
  for (const line of sourceLines) {
    lineOffsets.push(offset)
    offset += line.length + 1
  }

  const targetTrimmed = oldLines.map(line => line.trim())
  const spans: MatchSpan[] = []

  for (let i = 0; i <= sourceLines.length - oldLines.length; i++) {
    let matched = true
    for (let j = 0; j < oldLines.length; j++) {
      if (sourceLines[i + j]!.trim() !== targetTrimmed[j]) {
        matched = false
        break
      }
    }
    if (!matched) continue

    const start = lineOffsets[i]!
    const lastIdx = i + oldLines.length - 1
    const end = lineOffsets[lastIdx]! + sourceLines[lastIdx]!.length
    const matchedSlice = sourceLines.slice(i, i + oldLines.length)
    const alignedNew = alignReplacementIndent(matchedSlice, oldLines, trimEdgeBlankLines(normalizedNew))
    spans.push({ start, end, startLine: i + 1, replacement: alignedNew })
    // 跳过已匹配窗口，避免重叠
    i += oldLines.length - 1
  }
  return spans
}

/**
 * 纯函数 4 级渐进容错匹配与替换引擎（保留原文件 LF/CRLF 风格 + 唯一性底线）。
 */
export function applyFuzzyEdit(
  rawSource: string,
  oldText: string,
  newText: string,
  replaceAll = false,
): FuzzyEditResult {
  const usesCrlf = rawSource.includes('\r\n')

  // Level 1：原样精确匹配（最快最严格）
  let level: EditMatchLevel = 1
  let workingSource = rawSource
  let workingNew = newText
  let spans = findExactSpans(rawSource, oldText, newText)
  let normalizedMode = false

  if (spans.length === 0) {
    const normSource = rawSource.replace(/\r\n/g, '\n')
    const normOld = oldText.replace(/\r\n/g, '\n')
    const normNew = newText.replace(/\r\n/g, '\n')
    workingSource = normSource
    workingNew = normNew
    normalizedMode = true

    // Level 2：LF/CRLF 换行符归一化匹配
    spans = findExactSpans(normSource, normOld, normNew)
    if (spans.length > 0) {
      level = 2
    } else {
      // Level 3：裁剪首尾空行匹配
      const trimmedOld = trimEdgeBlankLines(normOld)
      if (trimmedOld && trimmedOld !== normOld) {
        const trimmedNew = trimEdgeBlankLines(normNew)
        spans = findExactSpans(normSource, trimmedOld, trimmedNew)
        if (spans.length > 0) level = 3
      }
      // Level 4：逐行去首尾空白容错缩进匹配
      if (spans.length === 0) {
        spans = findTrimmedLineSpans(normSource, normOld, normNew)
        if (spans.length > 0) level = 4
      }
    }
  }

  if (spans.length === 0) {
    return { ok: false, code: 'edit_target_not_found' }
  }
  if (spans.length > 1 && !replaceAll) {
    return {
      ok: false,
      code: 'multiple_matches',
      count: spans.length,
      lines: spans.map(s => s.startLine),
    }
  }

  // 从后向前替换，确保所有偏移量稳定无漂移
  let updated = workingSource
  for (let i = spans.length - 1; i >= 0; i--) {
    const span = spans[i]!
    updated = updated.slice(0, span.start) + span.replacement + updated.slice(span.end)
  }

  const first = spans[0]!
  const firstStartLine = first.startLine
  const replacedLineCount = Math.max(1, first.replacement.split('\n').length)
  const firstEndLine = firstStartLine + replacedLineCount - 1

  if (normalizedMode && usesCrlf) {
    updated = updated.replace(/\n/g, '\r\n')
  } else if (!normalizedMode && workingNew !== newText) {
    // 保持逻辑一致，无额外变换
  }

  return {
    ok: true,
    updatedText: updated,
    matchLevel: level,
    replacements: spans.length,
    firstStartLine,
    firstEndLine,
  }
}

function validateEditFileArgs(rawArgs: unknown): ToolValidationResult<EditFileArgs> {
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
  if (typeof args.oldText !== 'string' || args.oldText.length === 0) {
    return { ok: false, code: 'invalid_arguments', message: 'oldText 必须为非空字符串' }
  }
  if (typeof args.newText !== 'string') {
    return { ok: false, code: 'invalid_arguments', message: 'newText 必须为字符串' }
  }
  if (args.oldText === args.newText) {
    return { ok: false, code: 'invalid_arguments', message: 'newText 不能与 oldText 完全相同' }
  }
  const replaceAll = args.replaceAll === undefined ? false : args.replaceAll
  if (typeof replaceAll !== 'boolean') {
    return { ok: false, code: 'invalid_arguments', message: 'replaceAll 必须为布尔值' }
  }
  return {
    ok: true,
    data: {
      path: args.path,
      oldText: args.oldText,
      newText: args.newText,
      replaceAll,
    },
  }
}

/** 构造标准 `edit_file` 工具规格。 */
export function createEditFileTool(options: EditFileToolOptions): ToolSpec<EditFileArgs> {
  const root = resolveWorkspaceRoot(options.workspaceRoot)
  const maxFileBytes = options.maxFileBytes ?? MAX_EDIT_FILE_BYTES

  return {
    definition: {
      name: 'edit_file',
      description: '对工作区内已有普通文本文件执行精准局部替换（内置 4 级容错匹配与唯一性校验）。若 oldText 命中多处，必须补充更多上下文行或显式设置 replaceAll=true。',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '工作区相对文件路径。' },
          oldText: { type: 'string', description: '待替换的原始文本片段（建议附带 1–3 行上下文确保唯一命中）。' },
          newText: { type: 'string', description: '替换后的新文本片段。' },
          replaceAll: { type: 'boolean', description: '可选，是否替换全部命中处，默认 false（强制唯一命中）。' },
        },
        required: ['path', 'oldText', 'newText'],
        additionalProperties: false,
      },
    },
    source: 'builtin',
    sideEffect: 'write',
    idempotent: false,
    visibility: 'eager',
    validate: validateEditFileArgs,
    isConcurrencySafe: () => false,
    async execute(args, context) {
      const fail = (code: string) => ({ status: 'error' as const, output: code })
      context.signal.throwIfAborted()

      const checked = await resolveExistingWorkspacePath(root, args.path)
      if (!checked.ok) return fail(checked.code)

      try {
        const st = await lstat(checked.absolutePath)
        if (st.isSymbolicLink()) return fail('path_denied')
        if (!st.isFile()) return fail('not_regular_file')
        if (st.size > maxFileBytes) return fail('file_too_large')
      } catch {
        return fail('file_not_found')
      }

      let rawSource: string
      try {
        const handle = await open(checked.absolutePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
        try {
          const st = await handle.stat()
          const buf = Buffer.alloc(st.size)
          let read = 0
          while (read < buf.length) {
            context.signal.throwIfAborted()
            const chunk = await handle.read(buf, read, buf.length - read, read)
            if (!chunk.bytesRead) break
            read += chunk.bytesRead
          }
          const slice = buf.subarray(0, read)
          if (slice.subarray(0, Math.min(slice.length, 8192)).includes(0)) {
            return fail('binary_file_denied')
          }
          rawSource = slice.toString('utf8')
        } finally {
          await handle.close()
        }
      } catch {
        context.signal.throwIfAborted()
        return fail('file_read_failed')
      }

      const editResult = applyFuzzyEdit(rawSource, args.oldText, args.newText, args.replaceAll)
      if (!editResult.ok) {
        if (editResult.code === 'multiple_matches') {
          return fail(
            `multiple_matches: matched ${editResult.count} occurrences at lines ${editResult.lines?.join(', ')}; provide more context lines or set replaceAll=true`,
          )
        }
        return fail('edit_target_not_found: oldText did not match file content; call read_file to verify exact lines')
      }

      context.signal.throwIfAborted()
      try {
        await writeFile(checked.absolutePath, editResult.updatedText, 'utf8')
      } catch {
        context.signal.throwIfAborted()
        return fail('file_write_failed')
      }

      // 生成精简的改动区域上下文预览，便于模型与轨迹确认修改结果
      const lines = editResult.updatedText.replace(/\r\n/g, '\n').split('\n')
      const previewStart = Math.max(1, editResult.firstStartLine - 2)
      const previewEnd = Math.min(lines.length, editResult.firstEndLine + 2)
      const width = String(previewEnd).length
      const preview = lines
        .slice(previewStart - 1, previewEnd)
        .map((line, idx) => `${String(previewStart + idx).padStart(width, ' ')} | ${line}`)
        .join('\n')

      return {
        status: 'success',
        output: `edited ${checked.relativePath} (matchLevel=L${editResult.matchLevel}, replacements=${editResult.replacements}, lines ${editResult.firstStartLine}-${editResult.firstEndLine})\n${preview}`,
      }
    },
  }
}

/** 创建 `edit_file` Cordis 插件：依赖 `ctx.tools`，挂载自动注册、卸载自动回收。 */
export function createEditFilePlugin(options: EditFileToolOptions): Component.Object<void> {
  return {
    name: 'tool-edit-file',
    inject: ['tools'],
    apply(ctx: Context) {
      ctx.tools.register(createEditFileTool(options))
    },
  }
}
