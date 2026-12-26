/**
 * 评测产物只读磁盘存储读取器（面向 CLI 对比与 Web 评测中心）。
 *
 * 职责：安全扫描 `runs/evals/` 下的 `summary.json` 与 `trials/*.jsonl`，
 * 严格校验 ID 字符集防范路径穿越，容忍损坏/截断文件且绝不写盘或修改历史结果。
 * 边界与依赖方向：仅依赖 Node 文件 API、`kernel` 公开类型与 `./types.js`。
 */

import { readdir, readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { LoopTraceRecord } from '../kernel/index.js'
import type { EvalRunListItem, EvalRunSummary, EvalTrialTracePayload } from './types.js'

const SAFE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/
const ROUND_ID_PATTERN = /^[A-Za-z0-9-]{1,80}$/

/** 校验反序列化的对象是否为合法的 formatVersion=1 EvalRunSummary。 */
function isEvalRunSummary(value: unknown): value is EvalRunSummary {
  if (!value || typeof value !== 'object') return false
  const obj = value as Record<string, unknown>
  if (!obj.meta || typeof obj.meta !== 'object') return false
  if (!obj.metrics || typeof obj.metrics !== 'object') return false
  if (!Array.isArray(obj.tasks)) return false
  const meta = obj.meta as Record<string, unknown>
  return (
    meta.formatVersion === 1 &&
    typeof meta.runId === 'string' &&
    SAFE_ID_PATTERN.test(meta.runId) &&
    typeof meta.label === 'string' &&
    typeof meta.startedAt === 'string'
  )
}

/** 校验单行 JSONL 是否为合法的脱敏 LoopTraceRecord 基础信封。 */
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

/** 只读扫描 evalsRoot 下全部合法运行摘要，按开始时间倒序返回。 */
export async function listEvalRuns(evalsRoot: string): Promise<EvalRunListItem[]> {
  let entries: string[]
  try {
    entries = await readdir(evalsRoot)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }

  const items: EvalRunListItem[] = []
  for (const name of entries) {
    if (!SAFE_ID_PATTERN.test(name)) continue
    try {
      const raw = await readFile(join(evalsRoot, name, 'summary.json'), 'utf8')
      const parsed: unknown = JSON.parse(raw)
      if (isEvalRunSummary(parsed) && parsed.meta.runId === name) {
        items.push({ meta: parsed.meta, metrics: parsed.metrics })
      }
    } catch {
      // 忽略损坏、未完成或非评测目录，避免单条坏数据拖垮整个评测中心列表。
    }
  }

  return items.sort((a, b) => b.meta.startedAt.localeCompare(a.meta.startedAt))
}

/** 按安全 runId 读取单次评测完整汇总；非法 ID 或不存在时返回 null。 */
export async function readEvalRun(evalsRoot: string, runId: string): Promise<EvalRunSummary | null> {
  if (!SAFE_ID_PATTERN.test(runId)) return null
  try {
    const raw = await readFile(join(evalsRoot, runId, 'summary.json'), 'utf8')
    const parsed: unknown = JSON.parse(raw)
    if (!isEvalRunSummary(parsed) || parsed.meta.runId !== runId) return null
    return parsed
  } catch {
    return null
  }
}

/** 按安全 runId 与 roundId 从 `<evalsRoot>/<runId>/trials/` 读取单条 Trial 脱敏轨迹。 */
export async function readEvalTrialTrace(
  evalsRoot: string,
  runId: string,
  roundId: string,
): Promise<EvalTrialTracePayload | null> {
  if (!SAFE_ID_PATTERN.test(runId) || !ROUND_ID_PATTERN.test(roundId)) return null
  const trialsDir = join(evalsRoot, runId, 'trials')
  let entries: string[]
  try {
    entries = await readdir(trialsDir)
  } catch {
    return null
  }

  const suffix = `-${roundId}.jsonl`
  const exact = entries.find(name => name.endsWith(suffix))
  const candidates = exact ? [exact] : entries.filter(name => name.endsWith('.jsonl'))

  for (const fileName of candidates) {
    try {
      const raw = await readFile(join(trialsDir, fileName), 'utf8')
      const lines = raw.split(/\r?\n/).filter(line => line.trim().length > 0)
      const records: LoopTraceRecord[] = []
      let malformedLines = 0
      let matchedRoundId = ''

      for (const line of lines) {
        try {
          const parsed: unknown = JSON.parse(line)
          if (!isTraceRecord(parsed)) {
            malformedLines += 1
            continue
          }
          if (!matchedRoundId) matchedRoundId = parsed.roundId
          if (parsed.roundId !== matchedRoundId) {
            malformedLines += 1
            continue
          }
          records.push(parsed)
        } catch {
          malformedLines += 1
        }
      }

      if (matchedRoundId === roundId) {
        return {
          roundId,
          fileName: basename(fileName),
          records: records.sort((a, b) => a.seq - b.seq),
          malformedLines,
        }
      }
    } catch {
      // 继续检查下一个候选文件。
    }
  }

  return null
}
