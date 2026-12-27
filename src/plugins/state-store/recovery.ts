/**
 * 中断轮次副作用核查器（plugins/state-store/recovery.ts）。
 *
 * 职责：在服务重启发现遗留 `running` 轮次时，结合对应 `runs/*-<roundId>.jsonl` 脱敏轨迹，
 * 核对是否存在未结算或状态为 `unknown` 的写/执行工具调用（Fail-Closed），产出可审计的 `TurnRecoveryInfo`。
 * 边界与依赖方向：仅依赖 Node 标准库、`kernel` 公开类型与 `./types.js`。
 */

import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { LoopTraceRecord, ToolCall } from '../../kernel/index.js'
import type { TurnRecoveryInfo, UnverifiedSideEffect } from './types.js'

/** 明确零副作用的只读工具白名单；凡不在此列的未结算/unknown 调用一律保守视作存在未核实副作用（Fail-Closed）。 */
const READ_ONLY_TOOL_NAMES = new Set(['read_file', 'list_dir', 'glob', 'grep', 'read_artifact', 'read_skill'])

/** 从工具入参提取脱敏简短目标提示。 */
function extractCallTarget(call: ToolCall): string | undefined {
  const args = call.arguments && typeof call.arguments === 'object' ? (call.arguments as Record<string, unknown>) : null
  if (!args) return undefined
  if (typeof args.path === 'string' && args.path.trim()) return args.path.trim()
  if (typeof args.command === 'string' && args.command.trim()) {
    const cmd = args.command.trim().replace(/\s+/g, ' ')
    return cmd.length > 64 ? `${cmd.slice(0, 64)}…` : cmd
  }
  return undefined
}

/** 在 runsDirectory 中定位与 roundId 对应的 JSONL 轨迹文件。 */
async function findRoundTraceFile(runsDirectory: string, roundId: string): Promise<string | null> {
  if (!roundId || /[\\/]|\.\./.test(roundId)) return null
  let entries: string[]
  try {
    entries = await readdir(runsDirectory)
  } catch {
    return null
  }
  const suffix = `-${roundId}.jsonl`
  const exact = `${roundId}.jsonl`
  const matched = entries.find(name => name === exact || name.endsWith(suffix))
  return matched ? join(runsDirectory, matched) : null
}

/**
 * 扫描某次中断轮次的脱敏轨迹，核查是否存在未确认的写/执行副作用。
 */
export async function inspectInterruptedRound(
  runsDirectory: string,
  roundId: string | undefined,
  redactText: (text: string) => string = value => value,
): Promise<TurnRecoveryInfo> {
  const detectedAt = new Date().toISOString()

  if (!roundId) {
    return {
      detectedAt,
      hasUnverifiedSideEffects: false,
      unverifiedEffects: [],
      summary: '上次运行在尚未派发工具调用前中断，工作区无未确认写入副作用，可直接安全重试。',
    }
  }

  const tracePath = await findRoundTraceFile(runsDirectory, roundId)
  if (!tracePath) {
    return {
      detectedAt,
      hasUnverifiedSideEffects: false,
      unverifiedEffects: [],
      summary: '上次运行在落盘轨迹前已中断，未观测到已派发的写/执行操作，可重试或继续新对话。',
    }
  }

  let raw = ''
  try {
    raw = await readFile(tracePath, 'utf8')
  } catch {
    return {
      detectedAt,
      hasUnverifiedSideEffects: true,
      unverifiedEffects: [
        {
          callId: 'trace-unreadable',
          toolName: 'unknown',
          status: 'unknown',
        },
      ],
      summary: '无法读取中断轮次对应的轨迹日志，保守判定可能存在未核实副作用，请先检查工作区状态再决定是否重试。',
    }
  }

  const requestedCalls = new Map<string, ToolCall>()
  const resultStatusById = new Map<string, string>()

  for (const line of raw.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    let record: LoopTraceRecord
    try {
      record = JSON.parse(trimmed) as LoopTraceRecord
    } catch {
      continue
    }
    if (record.type === 'model_response') {
      for (const call of record.response.message.toolCalls) {
        requestedCalls.set(call.id, call)
      }
    } else if (record.type === 'tool_result') {
      resultStatusById.set(record.result.callId, record.result.status)
    }
  }

  const unverifiedEffects: UnverifiedSideEffect[] = []
  for (const [callId, call] of requestedCalls.entries()) {
    if (READ_ONLY_TOOL_NAMES.has(call.name)) continue
    const status = resultStatusById.get(callId)
    if (status === undefined) {
      const target = extractCallTarget(call)
      unverifiedEffects.push({
        callId,
        toolName: call.name,
        ...(target ? { target: redactText(target) } : {}),
        status: 'unsettled',
      })
    } else if (status === 'unknown') {
      const target = extractCallTarget(call)
      unverifiedEffects.push({
        callId,
        toolName: call.name,
        ...(target ? { target: redactText(target) } : {}),
        status: 'unknown',
      })
    }
  }

  if (unverifiedEffects.length > 0) {
    const listText = unverifiedEffects
      .map(item => `${item.toolName}${item.target ? `(${item.target})` : ''}[${item.status}]`)
      .join('、')
    return {
      detectedAt,
      hasUnverifiedSideEffects: true,
      unverifiedEffects,
      summary: `检测到 ${unverifiedEffects.length} 项未核实的写/执行操作（${listText}），请先核查工作区文件与变更，确认无误后再重试或继续。`,
    }
  }

  return {
    detectedAt,
    hasUnverifiedSideEffects: false,
    unverifiedEffects: [],
    summary: '上次运行异常中断；经核对轨迹，无未确认的写/执行副作用，可直接安全重试或继续提问。',
  }
}
