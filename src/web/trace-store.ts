/**
 * 只读 JSONL 轨迹读取与摘要汇总器。
 *
 * 职责：从工作区 `runs/` 目录安全读取已落盘的脱敏轨迹文件，容忍未结束或截断日志并明确标记为不完整。
 * 边界与依赖方向：仅使用 Node 文件 API 与 `kernel`/`web/types` 类型；不写日志，不触发模型或工具恢复。
 */

import { readdir, readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { LoopTraceRecord, ModelUsage, StopReason, ThinkingMode } from '../kernel/index.js'
import type { TraceRoundDetail, TraceRoundSummary } from './types.js'

const ROUND_ID_PATTERN = /^[A-Za-z0-9-]{1,80}$/

/** 判断对象是否为合法的轨迹记录基础信封。 */
function isTraceRecord(value: unknown): value is LoopTraceRecord {
  if (!value || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  return (
    record.formatVersion === 1 &&
    typeof record.roundId === 'string' &&
    ROUND_ID_PATTERN.test(record.roundId) &&
    typeof record.seq === 'number' &&
    typeof record.at === 'string' &&
    typeof record.type === 'string'
  )
}

/** 根据脱敏记录列表计算稳定 Round 摘要；不捏造缺失用量或完成态。 */
export function summarizeTraceRecords(
  roundId: string,
  records: readonly LoopTraceRecord[],
  meta: {
    source: 'live' | 'disk'
    malformedLines?: number
    sessionId?: string
    turnId?: string
    fileName?: string
  },
): TraceRoundSummary {
  const sorted = [...records].sort((a, b) => a.seq - b.seq)
  let startedAt = sorted[0]?.at ?? new Date(0).toISOString()
  let input = ''
  let stopReason: StopReason | undefined
  let detail: string | undefined
  let durationMs: number | undefined
  let thinking: ThinkingMode | undefined
  let stepCount = 0
  let toolCallCount = 0
  let hasFinished = false
  let hasModelResponse = false
  let usageKnown = true
  let inputTokens = 0
  let outputTokens = 0
  let cachedInputTokens = 0
  let hasCachedTokens = false
  let cacheCreationInputTokens = 0
  let hasCacheCreationTokens = false

  for (const record of sorted) {
    if (record.type === 'round_started') {
      startedAt = record.at
      input = record.input
      thinking = record.thinking
    } else if (record.type === 'model_request') {
      stepCount += 1
    } else if (record.type === 'model_response') {
      hasModelResponse = true
      const measured = record.response?.usage
      if (
        measured &&
        Number.isSafeInteger(measured.inputTokens) &&
        measured.inputTokens >= 0 &&
        Number.isSafeInteger(measured.outputTokens) &&
        measured.outputTokens >= 0
      ) {
        inputTokens += measured.inputTokens
        outputTokens += measured.outputTokens
        if (
          typeof measured.cachedInputTokens === 'number' &&
          Number.isSafeInteger(measured.cachedInputTokens) &&
          measured.cachedInputTokens >= 0 &&
          measured.cachedInputTokens <= measured.inputTokens
        ) {
          cachedInputTokens += measured.cachedInputTokens
          hasCachedTokens = true
        }
        if (
          typeof measured.cacheCreationInputTokens === 'number' &&
          Number.isSafeInteger(measured.cacheCreationInputTokens) &&
          measured.cacheCreationInputTokens >= 0
        ) {
          cacheCreationInputTokens += measured.cacheCreationInputTokens
          hasCacheCreationTokens = true
        }
      } else {
        usageKnown = false
      }
    } else if (record.type === 'tool_result') {
      toolCallCount += 1
    } else if (record.type === 'round_finished') {
      hasFinished = true
      stopReason = record.stopReason
      detail = record.detail
      if (typeof record.durationMs === 'number' && Number.isFinite(record.durationMs)) {
        durationMs = record.durationMs
      } else {
        const startMs = Date.parse(startedAt)
        const endMs = Date.parse(record.at)
        if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs) {
          durationMs = endMs - startMs
        }
      }
    }
  }

  const usage: ModelUsage | undefined =
    hasModelResponse && usageKnown
      ? {
          inputTokens,
          outputTokens,
          ...(hasCachedTokens ? { cachedInputTokens } : {}),
          ...(hasCacheCreationTokens ? { cacheCreationInputTokens } : {}),
        }
      : undefined
  const malformedLines = meta.malformedLines ?? 0

  return {
    roundId,
    source: meta.source,
    startedAt,
    input,
    ...(stopReason ? { stopReason } : {}),
    ...(detail ? { detail } : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
    stepCount,
    toolCallCount,
    recordCount: sorted.length,
    ...(thinking ? { thinking } : {}),
    ...(usage ? { usage } : {}),
    incomplete: !hasFinished || malformedLines > 0,
    malformedLines,
    ...(meta.sessionId ? { sessionId: meta.sessionId } : {}),
    ...(meta.turnId ? { turnId: meta.turnId } : {}),
    ...(meta.fileName ? { fileName: meta.fileName } : {}),
  }
}

/** 解析单个 JSONL 文本内容，遇到截断/未知格式行时计数而非抛出未捕获异常。 */
export function parseTraceJsonl(
  rawText: string,
  fileName: string,
): TraceRoundDetail | null {
  const lines = rawText.split(/\r?\n/).filter(line => line.trim().length > 0)
  const records: LoopTraceRecord[] = []
  let malformedLines = 0
  let roundId = ''

  for (const line of lines) {
    try {
      const parsed: unknown = JSON.parse(line)
      if (!isTraceRecord(parsed)) {
        malformedLines += 1
        continue
      }
      if (!roundId) roundId = parsed.roundId
      if (parsed.roundId !== roundId) {
        malformedLines += 1
        continue
      }
      records.push(parsed)
    } catch {
      malformedLines += 1
    }
  }

  if (!roundId) {
    // 尝试从文件名回退提取 roundId（格式：<timestamp>-<uuid>.jsonl），使完全损坏日志仍可被标注为不完整。
    const match = fileName.match(/Z-([A-Za-z0-9-]{1,80})\.jsonl$/)
    if (!match?.[1]) return null
    roundId = match[1]
  }

  const sorted = [...records].sort((a, b) => a.seq - b.seq)
  const summary = summarizeTraceRecords(roundId, sorted, {
    source: 'disk',
    malformedLines,
    fileName: basename(fileName),
  })
  return { summary, records: sorted }
}

/** 从指定目录列出所有可识别的 JSONL 轨迹文件摘要，按开始时间倒序排列。 */
export async function listDiskTraces(runsDirectory: string): Promise<TraceRoundSummary[]> {
  let entries: string[]
  try {
    entries = await readdir(runsDirectory)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }

  const jsonlFiles = entries.filter(name => name.endsWith('.jsonl') && !name.includes('/') && !name.includes('\\'))
  const results: TraceRoundSummary[] = []

  for (const fileName of jsonlFiles) {
    try {
      const content = await readFile(join(runsDirectory, fileName), 'utf8')
      const detail = parseTraceJsonl(content, fileName)
      if (detail) results.push(detail.summary)
    } catch {
      // 忽略单文件临时读取失败，避免拖垮整个历史轨迹列表。
    }
  }

  return results.sort((a, b) => b.startedAt.localeCompare(a.startedAt))
}

/** 按稳定 roundId 从 runsDirectory 读取完整脱敏轨迹详情（防路径穿越）。 */
export async function readDiskTrace(
  runsDirectory: string,
  roundId: string,
): Promise<TraceRoundDetail | null> {
  if (!ROUND_ID_PATTERN.test(roundId)) return null
  let entries: string[]
  try {
    entries = await readdir(runsDirectory)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }

  // 优先匹配标准后缀 `-<roundId>.jsonl`，若无则扫描确认记录内 roundId。
  const suffix = `-${roundId}.jsonl`
  const exact = entries.find(name => name.endsWith(suffix))
  const candidates = exact
    ? [exact]
    : entries.filter(name => name.endsWith('.jsonl'))

  for (const fileName of candidates) {
    try {
      const content = await readFile(join(runsDirectory, fileName), 'utf8')
      const detail = parseTraceJsonl(content, fileName)
      if (detail && detail.summary.roundId === roundId) return detail
    } catch {
      // 继续尝试其它候选文件。
    }
  }

  return null
}
