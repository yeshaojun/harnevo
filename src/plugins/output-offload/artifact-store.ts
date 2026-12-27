/**
 * 脱敏 Artifact 原子落盘与受控分页/检索读取器。
 *
 * 职责：将超长工具输出经脱敏后原子写入 `<runsDirectory>/artifacts/<artifactId>.txt`（0o700 / 0o600），
 * 并提供严格校验 ID 的只读分页与关键词过滤读取，绝不允许路径穿越访问其他 runs 文件。
 */

import { randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { countLines } from './truncator.js'
import type { OffloadedArtifactMeta } from './types.js'

export const ARTIFACT_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{3,63}$/
const DEFAULT_MAX_ARTIFACT_BYTES = 2 * 1024 * 1024
const MAX_LINE_CHARS = 1_000

/** 读取单个 Artifact 窗口的结果。 */
export interface ReadArtifactWindowResult {
  readonly ok: true
  readonly artifactId: string
  readonly totalLines: number
  readonly totalBytes: number
  readonly matchedLines?: number
  readonly offset: number
  readonly returnedLines: number
  readonly truncatedByBytes: boolean
  readonly content: string
}

/** 截断超长单行，避免单行压缩日志再次撑爆上下文。 */
function clipLine(line: string): string {
  if (line.length <= MAX_LINE_CHARS) return line
  return `${line.slice(0, MAX_LINE_CHARS)}…[line truncated: ${line.length} chars]`
}

/** 生成文件安全的 Artifact ID（包含工具名前缀与随机后缀）。 */
function generateArtifactId(toolName: string): string {
  const prefix = toolName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 16) || 'tool'
  const stamp = Date.now().toString(36)
  const rand = randomBytes(4).toString('hex')
  return `${prefix}-${stamp}-${rand}`
}

/** 原子持久化脱敏大输出并提供隔离读取的存储实现。 */
export class OutputArtifactStore {
  private readonly dir: string
  private readonly maxArtifactBytes: number

  constructor(artifactsDirectory: string, maxArtifactBytes = DEFAULT_MAX_ARTIFACT_BYTES) {
    this.dir = resolve(artifactsDirectory)
    this.maxArtifactBytes = Math.max(4 * 1024, maxArtifactBytes)
  }

  /** 将已脱敏的完整工具输出原子落盘，返回元信息。 */
  async save(params: {
    readonly toolName: string
    readonly callId: string
    readonly redactedContent: string
  }): Promise<OffloadedArtifactMeta> {
    await mkdir(this.dir, { recursive: true, mode: 0o700 })
    const artifactId = generateArtifactId(params.toolName)
    const targetPath = join(this.dir, `${artifactId}.txt`)
    const tempPath = join(this.dir, `.${artifactId}.${randomBytes(4).toString('hex')}.tmp`)

    let body = params.redactedContent
    const rawBytes = Buffer.byteLength(body, 'utf8')
    if (rawBytes > this.maxArtifactBytes) {
      const buf = Buffer.from(body, 'utf8')
      const suffix = `\n[artifact storage capped at ${this.maxArtifactBytes} bytes; original ${rawBytes} bytes]\n`
      const keep = Math.max(0, this.maxArtifactBytes - Buffer.byteLength(suffix, 'utf8'))
      body = new TextDecoder('utf-8').decode(buf.subarray(0, keep), { stream: true }) + suffix
    }

    try {
      await writeFile(tempPath, body, { encoding: 'utf8', mode: 0o600 })
      await rename(tempPath, targetPath)
    } catch (error) {
      await unlink(tempPath).catch(() => {})
      throw error
    }

    return {
      artifactId,
      toolName: params.toolName,
      callId: params.callId,
      totalBytes: Buffer.byteLength(body, 'utf8'),
      totalLines: countLines(body),
      createdAt: new Date().toISOString(),
    }
  }

  /** 严格按白名单 ID 读取已卸载 Artifact 的指定行窗口或关键词匹配行。 */
  async readWindow(params: {
    readonly artifactId: string
    readonly offset: number
    readonly limit: number
    readonly query?: string
    readonly maxOutputBytes: number
  }): Promise<ReadArtifactWindowResult | { readonly ok: false; readonly code: 'invalid_artifact_id' | 'artifact_not_found' }> {
    if (!ARTIFACT_ID_PATTERN.test(params.artifactId)) {
      return { ok: false, code: 'invalid_artifact_id' }
    }

    const filePath = join(this.dir, `${params.artifactId}.txt`)
    let raw: string
    try {
      raw = await readFile(filePath, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return { ok: false, code: 'artifact_not_found' }
      }
      throw error
    }

    const totalBytes = Buffer.byteLength(raw, 'utf8')
    const allLines = raw.split(/\r?\n/)
    const totalLines = allLines.length

    let candidates: Array<{ readonly lineNo: number; readonly text: string }>
    let matchedLines: number | undefined

    if (params.query) {
      const needle = params.query.toLowerCase()
      candidates = []
      for (let i = 0; i < allLines.length; i += 1) {
        const line = allLines[i]!
        if (line.toLowerCase().includes(needle)) {
          candidates.push({ lineNo: i + 1, text: line })
        }
      }
      matchedLines = candidates.length
    } else {
      candidates = allLines.map((text, idx) => ({ lineNo: idx + 1, text }))
    }

    const startIdx = Math.max(0, params.offset - 1)
    const windowSlice = candidates.slice(startIdx, startIdx + params.limit)
    const budget = Math.max(512, params.maxOutputBytes - 512)
    const formatted: string[] = []
    let accBytes = 0
    let truncatedByBytes = false

    for (const item of windowSlice) {
      const rendered = `${item.lineNo} | ${clipLine(item.text)}`
      const lineBytes = Buffer.byteLength(rendered, 'utf8') + 1
      if (accBytes + lineBytes > budget && formatted.length > 0) {
        truncatedByBytes = true
        break
      }
      formatted.push(rendered)
      accBytes += lineBytes
    }

    return {
      ok: true,
      artifactId: params.artifactId,
      totalLines,
      totalBytes,
      ...(matchedLines !== undefined ? { matchedLines } : {}),
      offset: params.offset,
      returnedLines: formatted.length,
      truncatedByBytes,
      content: formatted.join('\n'),
    }
  }
}
