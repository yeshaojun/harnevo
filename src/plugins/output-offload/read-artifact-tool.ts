/**
 * 延迟加载的只读 Artifact 检索工具（`read_artifact`）。
 *
 * 职责：以 `visibility: 'deferred'` 注册至 ToolRegistry，平时 0 Token 占用；
 * 仅在有工具大输出触发卸载时由中间件自动 `activate('read_artifact')`，允许模型按行号或关键词查阅完整脱敏日志。
 */

import type { ToolSpec, ToolValidationResult } from '../tool-registry/index.js'
import { ARTIFACT_ID_PATTERN, type OutputArtifactStore } from './artifact-store.js'

const DEFAULT_LIMIT = 80
const MAX_LIMIT = 200
const MAX_QUERY_LENGTH = 128
const ALLOWED_KEYS = new Set(['artifactId', 'offset', 'limit', 'query'])

export interface ReadArtifactArgs {
  readonly artifactId: string
  readonly offset: number
  readonly limit: number
  readonly query?: string
}

function validateReadArtifactArgs(rawArgs: unknown): ToolValidationResult<ReadArtifactArgs> {
  const args = rawArgs as Record<string, unknown> | null
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    return { ok: false, code: 'invalid_arguments' }
  }
  const keys = Object.keys(args)
  if (keys.length === 0 || keys.some(k => !ALLOWED_KEYS.has(k))) {
    return { ok: false, code: 'invalid_arguments' }
  }
  if (typeof args.artifactId !== 'string' || !ARTIFACT_ID_PATTERN.test(args.artifactId.trim())) {
    return { ok: false, code: 'invalid_arguments', message: 'artifactId 格式非法' }
  }

  let offset = 1
  if (args.offset !== undefined) {
    if (typeof args.offset !== 'number' || !Number.isSafeInteger(args.offset) || args.offset < 1) {
      return { ok: false, code: 'invalid_arguments', message: 'offset 必须为正整数' }
    }
    offset = args.offset
  }

  let limit = DEFAULT_LIMIT
  if (args.limit !== undefined) {
    if (typeof args.limit !== 'number' || !Number.isSafeInteger(args.limit) || args.limit < 1 || args.limit > MAX_LIMIT) {
      return { ok: false, code: 'invalid_arguments', message: `limit 必须为 1–${MAX_LIMIT} 的整数` }
    }
    limit = args.limit
  }

  let query: string | undefined
  if (args.query !== undefined) {
    if (typeof args.query !== 'string' || args.query.length > MAX_QUERY_LENGTH || args.query.includes('\0')) {
      return { ok: false, code: 'invalid_arguments', message: `query 长度不能超过 ${MAX_QUERY_LENGTH}` }
    }
    const trimmed = args.query.trim()
    if (trimmed) query = trimmed
  }

  return {
    ok: true,
    data: {
      artifactId: args.artifactId.trim(),
      offset,
      limit,
      ...(query ? { query } : {}),
    },
  }
}

/** 构造延迟激活的 `read_artifact` 只读工具规格。 */
export function createReadArtifactTool(store: OutputArtifactStore): ToolSpec<ReadArtifactArgs> {
  return {
    definition: {
      name: 'read_artifact',
      description: '按行分页或关键词检索已卸载的大工具输出 artifact（仅限本运行产出的 artifactId）。',
      inputSchema: {
        type: 'object',
        properties: {
          artifactId: { type: 'string', description: '大输出截断提示中返回的 artifactId。' },
          offset: { type: 'integer', minimum: 1, description: '起始行号（默认 1；配合 query 时表示第几条匹配结果）。' },
          limit: { type: 'integer', minimum: 1, maximum: MAX_LIMIT, description: `返回行数上限（默认 ${DEFAULT_LIMIT}，最大 ${MAX_LIMIT}）。` },
          query: { type: 'string', description: '可选，大小写不敏感关键词过滤，快速定位错误堆栈或关键符号。' },
        },
        required: ['artifactId'],
        additionalProperties: false,
      },
    },
    source: 'builtin',
    sideEffect: 'read_only',
    idempotent: true,
    visibility: 'deferred',
    validate: validateReadArtifactArgs,
    isConcurrencySafe: () => true,
    async execute(args, context) {
      context.signal.throwIfAborted()
      const res = await store.readWindow({
        artifactId: args.artifactId,
        offset: args.offset,
        limit: args.limit,
        query: args.query,
        maxOutputBytes: context.maxOutputBytes,
      })
      if (!res.ok) {
        return { status: 'error', output: res.code }
      }
      const headerParts = [
        `[artifact=${res.artifactId} | totalLines=${res.totalLines} | totalBytes=${res.totalBytes}`,
      ]
      if (res.matchedLines !== undefined) {
        headerParts.push(`matchedLines=${res.matchedLines}`)
      }
      headerParts.push(`offset=${res.offset} | returned=${res.returnedLines}${res.truncatedByBytes ? ' | byte_capped' : ''}]`)
      const header = headerParts.join(' | ')
      const body = res.content || '(no matching lines in this window)'
      return {
        status: 'success',
        output: `${header}\n${body}`,
      }
    },
  }
}
