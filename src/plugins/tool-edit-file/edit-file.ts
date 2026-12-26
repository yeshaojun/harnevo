/**
 * 精准局部编辑工具（edit_file）—— 4 级渐进容错匹配 + 行号幻觉吸收 + 多处原子编辑 + 唯一性底线。
 *
 * 职责：吸收大模型常见的换行符、首尾空行、相对缩进偏移与误抄 `read_file` 行号前缀幻觉，
 * 同时严守唯一性底线（命中 > 1 处且未指定 replaceAll 时严禁盲目替换）；
 * 支持单处替换与 `edits` 数组多处全有或全无原子落盘（临时文件 + rename）。
 * 边界与依赖方向：仅通过公开出口依赖 `cordis` 与 `plugins/tool-registry`。
 */

import type { Component, Context } from 'cordis'
import { randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  resolveExistingWorkspacePath,
  resolveWorkspaceRoot,
  type ToolSpec,
  type ToolValidationResult,
} from '../tool-registry/index.js'

const MAX_EDIT_FILE_BYTES = 1024 * 1024
const MAX_BATCH_EDITS = 20
const ALLOWED_KEYS = new Set(['path', 'oldText', 'newText', 'replaceAll', 'edits'])
const LINE_NUMBER_PREFIX_RE = /^\s*\d+\s*\|\s?/

/** 单条局部编辑操作。 */
export interface SingleEditOp {
  readonly oldText: string
  readonly newText: string
  readonly replaceAll: boolean
}

/** `edit_file` 解析后的强类型参数（兼容单处编辑与 `edits` 多处原子编辑）。 */
export interface EditFileArgs {
  readonly path: string
  readonly edits: readonly SingleEditOp[]
}

/** `edit_file` 工具配置。 */
export interface EditFileToolOptions {
  /** 唯一允许编辑的工作区根目录。 */
  readonly workspaceRoot: string
  /** 允许编辑的单文件最大字节上限（默认 1 MiB）。 */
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
      readonly strippedLineNumbers?: boolean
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
 * 在 Level 4 缩进容错匹配时，按命中块第一行的原始缩进相对平移 `newText` 的基础缩进。
 * Why: 必须保留 `newText` 内部的嵌套相对缩进层次——当 `sourceIndent` 为空时直接前插 `targetIndent`，
 * 绝不能调用 `trimStart()` 抹平子代码块缩进。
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
      if (sourceIndent.length === 0) {
        return targetIndent + line
      }
      if (line.startsWith(sourceIndent)) {
        return targetIndent + line.slice(sourceIndent.length)
      }
      // 模型局部行缩进少于首行参考缩进时，仅扣减共同前导长度并保留其余缩进
      const currentIndent = leadingIndent(line)
      const trimCount = Math.min(currentIndent.length, sourceIndent.length)
      return targetIndent + line.slice(trimCount)
    })
    .join('\n')
}

/** 检测并剥离模型从 `read_file` 误抄的 `12 | ` 行号前缀（仅在全部非空行均符合行号前缀格式时生效）。 */
function stripCopiedLineNumbers(text: string): string | null {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  const nonEmpty = lines.filter(line => line.trim().length > 0)
  if (nonEmpty.length === 0 || !nonEmpty.every(line => LINE_NUMBER_PREFIX_RE.test(line))) {
    return null
  }
  return lines.map(line => (line.trim().length === 0 ? line : line.replace(LINE_NUMBER_PREFIX_RE, ''))).join('\n')
}

/** Level 4：逐行去首尾空白滑动窗口匹配（要求至少包含 1 个非空行，防止纯空行误匹配）。 */
function findTrimmedLineSpans(normalizedSource: string, normalizedOld: string, normalizedNew: string): MatchSpan[] {
  const oldLines = trimEdgeBlankLines(normalizedOld).split('\n')
  if (oldLines.length === 0 || oldLines.every(line => line.trim() === '')) return []

  const sourceLines = normalizedSource.split('\n')
  if (oldLines.length > sourceLines.length) return []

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
    i += oldLines.length - 1
  }
  return spans
}

/** 执行单次核心 4 级匹配。 */
function applyCoreFuzzyEdit(
  rawSource: string,
  oldText: string,
  newText: string,
  replaceAll: boolean,
): FuzzyEditResult {
  const usesCrlf = rawSource.includes('\r\n')

  // Level 1：原样精确匹配
  let level: EditMatchLevel = 1
  let workingSource = rawSource
  let spans = findExactSpans(rawSource, oldText, newText)
  let normalizedMode = false

  if (spans.length === 0) {
    const normSource = rawSource.replace(/\r\n/g, '\n')
    const normOld = oldText.replace(/\r\n/g, '\n')
    const normNew = newText.replace(/\r\n/g, '\n')
    workingSource = normSource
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

/**
 * 纯函数 4 级渐进容错匹配与替换引擎（保留原文件 LF/CRLF 风格 + 行号幻觉吸收 + 唯一性底线）。
 */
export function applyFuzzyEdit(
  rawSource: string,
  oldText: string,
  newText: string,
  replaceAll = false,
): FuzzyEditResult {
  const direct = applyCoreFuzzyEdit(rawSource, oldText, newText, replaceAll)
  if (direct.ok || direct.code === 'multiple_matches') return direct

  // 兜底吸收：模型误把 `read_file` 输出的 `12 | ` 行号前缀抄进了 oldText（及可选 newText）
  const strippedOld = stripCopiedLineNumbers(oldText)
  if (strippedOld && strippedOld !== oldText) {
    const strippedNew = stripCopiedLineNumbers(newText) ?? newText
    const retry = applyCoreFuzzyEdit(rawSource, strippedOld, strippedNew, replaceAll)
    if (retry.ok) {
      return { ...retry, strippedLineNumbers: true }
    }
    return retry
  }

  return direct
}

/** 同目录临时文件 + rename 原子落盘，避免中途取消留下半截文件。 */
async function atomicWriteUtf8(targetPath: string, content: string): Promise<void> {
  const tempPath = join(dirname(targetPath), `.harnevo-edit-${process.pid}-${randomBytes(6).toString('hex')}`)
  try {
    await writeFile(tempPath, content, { encoding: 'utf8', flag: 'wx' })
    await rename(tempPath, targetPath)
  } catch (error) {
    await unlink(tempPath).catch(() => {})
    throw error
  }
}

function validateSingleOp(raw: unknown): ToolValidationResult<SingleEditOp> {
  const obj = raw as Record<string, unknown> | null
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return { ok: false, code: 'invalid_arguments' }
  }
  const keys = Object.keys(obj)
  if (keys.some(k => k !== 'oldText' && k !== 'newText' && k !== 'replaceAll')) {
    return { ok: false, code: 'invalid_arguments' }
  }
  if (typeof obj.oldText !== 'string' || obj.oldText.length === 0) {
    return { ok: false, code: 'invalid_arguments', message: 'oldText 必须为非空字符串' }
  }
  if (typeof obj.newText !== 'string') {
    return { ok: false, code: 'invalid_arguments', message: 'newText 必须为字符串' }
  }
  if (obj.oldText === obj.newText) {
    return { ok: false, code: 'invalid_arguments', message: 'newText 不能与 oldText 完全相同' }
  }
  const replaceAll = obj.replaceAll === undefined ? false : obj.replaceAll
  if (typeof replaceAll !== 'boolean') {
    return { ok: false, code: 'invalid_arguments', message: 'replaceAll 必须为布尔值' }
  }
  return { ok: true, data: { oldText: obj.oldText, newText: obj.newText, replaceAll } }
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

  // 模式 A：多处原子编辑（edits 数组）
  if (args.edits !== undefined) {
    if (args.oldText !== undefined || args.newText !== undefined || args.replaceAll !== undefined) {
      return { ok: false, code: 'invalid_arguments', message: 'edits 不能与单处 oldText/newText 同时混用' }
    }
    if (!Array.isArray(args.edits) || args.edits.length === 0 || args.edits.length > MAX_BATCH_EDITS) {
      return { ok: false, code: 'invalid_arguments', message: `edits 必须为 1–${MAX_BATCH_EDITS} 项的非空数组` }
    }
    const parsedOps: SingleEditOp[] = []
    for (const item of args.edits) {
      const check = validateSingleOp(item)
      if (!check.ok) return check
      parsedOps.push(check.data)
    }
    return { ok: true, data: { path: args.path, edits: parsedOps } }
  }

  // 模式 B：单处替换（向下兼容）
  const single = validateSingleOp({
    oldText: args.oldText,
    newText: args.newText,
    ...(args.replaceAll !== undefined ? { replaceAll: args.replaceAll } : {}),
  })
  if (!single.ok) return single
  return { ok: true, data: { path: args.path, edits: [single.data] } }
}

/** 构造标准 `edit_file` 工具规格。 */
export function createEditFileTool(options: EditFileToolOptions): ToolSpec<EditFileArgs> {
  const root = resolveWorkspaceRoot(options.workspaceRoot)
  const maxFileBytes = options.maxFileBytes ?? MAX_EDIT_FILE_BYTES

  return {
    definition: {
      name: 'edit_file',
      description: '对工作区内已有普通文本文件执行精准局部替换（内置 4 级容错匹配、行号前缀容错与唯一性校验），支持单处替换（oldText/newText）或单次多处原子替换（edits 数组）。所有替换全部校验通过后一次性原子落盘。',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '工作区相对文件路径。' },
          oldText: { type: 'string', description: '单处替换：待替换原始文本片段（建议附带 1–3 行上下文）。' },
          newText: { type: 'string', description: '单处替换：替换后的新文本片段。' },
          replaceAll: { type: 'boolean', description: '可选，是否替换全部命中处，默认 false。' },
          edits: {
            type: 'array',
            description: '多处原子替换数组（与 oldText/newText 二选一）：全部成功才原子落盘，任意一处失败整文件零改动。',
            items: {
              type: 'object',
              properties: {
                oldText: { type: 'string' },
                newText: { type: 'string' },
                replaceAll: { type: 'boolean' },
              },
              required: ['oldText', 'newText'],
              additionalProperties: false,
            },
          },
        },
        required: ['path'],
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

      // 在内存中按序应用全部 edits；任意一条失败立即中止且磁盘零修改
      let working = rawSource
      let maxLevel: EditMatchLevel = 1
      let totalReplacements = 0
      let firstStartLine = 1
      let firstEndLine = 1
      let strippedAnyLineNumbers = false

      for (let idx = 0; idx < args.edits.length; idx += 1) {
        const op = args.edits[idx]!
        const res = applyFuzzyEdit(working, op.oldText, op.newText, op.replaceAll)
        if (!res.ok) {
          const prefix = args.edits.length > 1 ? `edit[${idx}] ` : ''
          if (res.code === 'multiple_matches') {
            return fail(
              `${prefix}multiple_matches: matched ${res.count} occurrences at lines ${res.lines?.join(', ')}; provide more context lines or set replaceAll=true`,
            )
          }
          return fail(
            `${prefix}edit_target_not_found: oldText did not match file content; call read_file to verify exact lines`,
          )
        }
        working = res.updatedText
        if (res.matchLevel > maxLevel) maxLevel = res.matchLevel
        totalReplacements += res.replacements
        if (idx === 0) {
          firstStartLine = res.firstStartLine
          firstEndLine = res.firstEndLine
        }
        if (res.strippedLineNumbers) strippedAnyLineNumbers = true
      }

      context.signal.throwIfAborted()
      try {
        await atomicWriteUtf8(checked.absolutePath, working)
      } catch {
        context.signal.throwIfAborted()
        return fail('file_write_failed')
      }

      const lines = working.replace(/\r\n/g, '\n').split('\n')
      const previewStart = Math.max(1, firstStartLine - 2)
      const previewEnd = Math.min(lines.length, firstEndLine + 2)
      const width = String(previewEnd).length
      const preview = lines
        .slice(previewStart - 1, previewEnd)
        .map((line, idx) => `${String(previewStart + idx).padStart(width, ' ')} | ${line}`)
        .join('\n')

      const batchNote = args.edits.length > 1 ? `, edits=${args.edits.length}` : ''
      const lineNoNote = strippedAnyLineNumbers ? ', strippedLineNumbers=true' : ''
      return {
        status: 'success',
        output: `edited ${checked.relativePath} (matchLevel=L${maxLevel}, replacements=${totalReplacements}${batchNote}${lineNoNote}, lines ${firstStartLine}-${firstEndLine})\n${preview}`,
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
