/**
 * Doom Loop 死循环与无进展检测器（借鉴 OpenHands StuckDetector + 三阶梯处置）。
 *
 * 职责：
 * 1. 基于 Canonical JSON 参数指纹与输出签名在滑动窗口内识别重复报错、同文件连续编辑失败、
 *    重复无进展与 A-B 乒乓震荡；
 * 2. 合法翻页（参数不同）与发生实质写进度后自动重置只读重复计数，降低误报；
 * 3. 按 Nudge（纠偏提醒）→ Block（拦截重复调用）→ Force Wrap-Up（无工具收尾并终止）三阶梯平滑处置。
 */

import { createHash } from 'node:crypto'
import type {
  AfterToolHookContext,
  AfterToolHookResult,
  BeforeToolHookContext,
  BeforeToolHookResult,
  LoopHooks,
  ToolCall,
} from '../../kernel/index.js'
import type { DoomLoopOptions, DoomLoopPattern } from './types.js'

const DEFAULT_WINDOW_SIZE = 20
const DEFAULT_ERROR_REPEAT_THRESHOLD = 3
const DEFAULT_EDIT_FAILURE_THRESHOLD = 4
const DEFAULT_SAME_OBSERVATION_THRESHOLD = 3
const DEFAULT_PING_PONG_CYCLES = 3

interface ToolHistoryEntry {
  readonly callKey: string
  readonly toolName: string
  readonly status: string
  readonly obsSig: string
  readonly editPath?: string
  readonly blockedByGuard?: boolean
}

interface RoundGuardState {
  readonly history: ToolHistoryEntry[]
  /** 已经发出 Nudge 警告、后续再命中将升级为 Block 的调用指纹集合。 */
  readonly nudgedCallKeys: Set<string>
  /** 已经发出 Nudge 警告的连续编辑失败路径集合。 */
  readonly nudgedEditPaths: Set<string>
  /** 是否已处于乒乓 Nudge 状态（附带最近乒乓对指纹）。 */
  pingPongNudgePair?: string
  /** 已被 Block 拦截的总次数；达到升级阈值后转入第 3 阶强制收尾。 */
  blockCount: number
  /** 已下发第 3 阶强制收尾标记，避免重复触发。 */
  wrapUpIssued: boolean
}

/** 将任意 JSON 值做键排序的确定性 Canonical 序列化（对循环引用安全）。 */
export function canonicalizeValue(value: unknown, seen = new WeakSet<object>()): string {
  if (value === null) return 'null'
  const kind = typeof value
  if (kind === 'string' || kind === 'number' || kind === 'boolean') return JSON.stringify(value)
  if (kind === 'undefined') return 'undefined'
  if (kind !== 'object') return String(value)

  const obj = value as object
  if (seen.has(obj)) return '"[Circular]"'
  seen.add(obj)

  if (Array.isArray(value)) {
    return `[${value.map(item => canonicalizeValue(item, seen)).join(',')}]`
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b))
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalizeValue(v, seen)}`).join(',')}}`
}

/** 计算单次工具调用的稳定 Canonical 指纹。 */
export function computeCallKey(call: Pick<ToolCall, 'name' | 'arguments'>): string {
  const canonicalArgs = canonicalizeValue(call.arguments)
  const hash = createHash('sha256').update(canonicalArgs).digest('hex').slice(0, 16)
  return `${call.name}:${hash}`
}

/** 提取 `edit_file` 目标路径（用于识别同文件微调 oldText 反复失败循环）。 */
function extractEditFilePath(call: Pick<ToolCall, 'name' | 'arguments'>): string | undefined {
  if (call.name !== 'edit_file') return undefined
  if (!call.arguments || typeof call.arguments !== 'object' || Array.isArray(call.arguments)) return undefined
  const pathVal = (call.arguments as Record<string, unknown>).path
  return typeof pathVal === 'string' && pathVal.trim() ? pathVal.trim() : undefined
}

/** 对工具输出生成稳定的短签名，便于比对两次观察是否毫无进展。 */
function computeObservationSignature(status: string, output: string): string {
  const normalized = output.trim().replace(/\s+/g, ' ').slice(0, 2048)
  const hash = createHash('sha256').update(`${status}:${normalized}`).digest('hex').slice(0, 16)
  return `${status}:${hash}`
}

function isWriteProgress(toolName: string, status: string): boolean {
  return status === 'success' && (toolName === 'write_file' || toolName === 'edit_file')
}

function createEmptyState(): RoundGuardState {
  return {
    history: [],
    nudgedCallKeys: new Set(),
    nudgedEditPaths: new Set(),
    blockCount: 0,
    wrapUpIssued: false,
  }
}

/**
 * 创建可挂载到 `LoopOptions.hooks` 的 Doom Loop 三阶梯守卫。
 * 按 `roundId` 自动隔离状态，多轮会话互不干扰。
 */
export function createDoomLoopHook(options: DoomLoopOptions = {}): LoopHooks {
  const windowSize = Math.max(6, Math.floor(options.windowSize ?? DEFAULT_WINDOW_SIZE))
  const errorRepeatThreshold = Math.max(2, Math.floor(options.errorRepeatThreshold ?? DEFAULT_ERROR_REPEAT_THRESHOLD))
  const editFailureThreshold = Math.max(2, Math.floor(options.editFailureThreshold ?? DEFAULT_EDIT_FAILURE_THRESHOLD))
  const sameObservationThreshold = Math.max(
    2,
    Math.floor(options.sameObservationThreshold ?? DEFAULT_SAME_OBSERVATION_THRESHOLD),
  )
  const pingPongCycles = Math.max(2, Math.floor(options.pingPongCycles ?? DEFAULT_PING_PONG_CYCLES))

  let activeRoundId = ''
  let state = createEmptyState()

  const ensureRound = (roundId: string): RoundGuardState => {
    if (roundId !== activeRoundId) {
      activeRoundId = roundId
      state = createEmptyState()
    }
    return state
  }

  /** 检查滑动窗口末尾是否存在 A-B-A-B 乒乓震荡。 */
  const detectPingPong = (history: readonly ToolHistoryEntry[]): string | undefined => {
    const needed = pingPongCycles * 2
    if (history.length < needed) return undefined
    const slice = history.slice(-needed)
    const a = slice[0]!
    const b = slice[1]!
    if (a.callKey === b.callKey) return undefined
    for (let i = 0; i < needed; i += 1) {
      const expected = i % 2 === 0 ? a : b
      const cur = slice[i]!
      if (cur.callKey !== expected.callKey || cur.obsSig !== expected.obsSig) {
        return undefined
      }
    }
    return [a.callKey, b.callKey].sort().join('<->')
  }

  const buildWrapUpResult = (
    roundId: string,
    step: number,
    pattern: DoomLoopPattern,
    toolName: string,
    detail: string,
  ): AfterToolHookResult => {
    state.wrapUpIssued = true
    options.onDetect?.({ roundId, step, pattern, stage: 'wrap_up', toolName, detail })
    return {
      action: 'force_wrap_up',
      reason: 'doom_loop_detected',
      reminder: [
        `[死循环保护已触发 · ${pattern}] 检测到你持续重复相同或无进展的操作（${detail}）。`,
        '本轮已关闭工具调用，请立即基于目前已经核实的真实信息给出简洁总结，并明确说明卡住或未完成的原因，不要编造未验证结果。',
      ].join('\n'),
    }
  }

  return {
    name: 'doom-loop',

    beforeTool(ctx: BeforeToolHookContext): BeforeToolHookResult {
      const s = ensureRound(ctx.roundId)
      if (s.wrapUpIssued) {
        return {
          action: 'block',
          reason: 'doom_loop_block:wrap_up_pending',
          output: 'doom_loop_blocked[wrap_up_pending]: 死循环保护已激活，请停止重复调用并总结当前进展。',
        }
      }

      const callKey = computeCallKey(ctx.call)
      const editPath = extractEditFilePath(ctx.call)
      const last = s.history.at(-1)

      let blockedPattern: DoomLoopPattern | undefined
      let reasonDetail = ''

      if (s.nudgedCallKeys.has(callKey)) {
        blockedPattern = last?.status === 'error' ? 'repeat_error' : 'repeat_observation'
        reasonDetail = `重复调用 ${ctx.call.name}`
      } else if (editPath && s.nudgedEditPaths.has(editPath)) {
        blockedPattern = 'repeat_edit_failure'
        reasonDetail = `连续编辑失败 ${editPath}`
      } else if (s.pingPongNudgePair && s.pingPongNudgePair.includes(callKey) && last && last.callKey !== callKey) {
        blockedPattern = 'ping_pong'
        reasonDetail = `乒乓交替调用 ${ctx.call.name}`
      }

      if (!blockedPattern) return { action: 'allow' }

      s.blockCount += 1
      options.onDetect?.({
        roundId: ctx.roundId,
        step: ctx.step,
        pattern: blockedPattern,
        stage: 'block',
        toolName: ctx.call.name,
        detail: reasonDetail,
      })
      return {
        action: 'block',
        reason: `doom_loop_block:${blockedPattern}`,
        output: `doom_loop_blocked[${blockedPattern}]: 已拦截重复的无效调用（${reasonDetail}）。请更换排查或修改策略（例如先重新读取最新上下文、修正参数或向用户诚实说明阻塞），不要再次发起相同调用。`,
      }
    },

    afterTool(ctx: AfterToolHookContext): AfterToolHookResult {
      const s = ensureRound(ctx.roundId)
      const callKey = computeCallKey(ctx.call)
      const editPath = extractEditFilePath(ctx.call)
      const obsSig = computeObservationSignature(ctx.result.status, ctx.result.output)
      const blockedByGuard = ctx.result.output.startsWith('doom_loop_blocked[')

      // 成功修改文件属于实质状态推进：清理只读/同文件旧告警，防止“修改后重新验证”被误杀
      if (isWriteProgress(ctx.call.name, ctx.result.status)) {
        s.nudgedCallKeys.clear()
        s.pingPongNudgePair = undefined
        if (editPath) s.nudgedEditPaths.delete(editPath)
      }

      s.history.push({
        callKey,
        toolName: ctx.call.name,
        status: ctx.result.status,
        obsSig,
        ...(editPath ? { editPath } : {}),
        ...(blockedByGuard ? { blockedByGuard: true } : {}),
      })
      if (s.history.length > windowSize) {
        s.history.splice(0, s.history.length - windowSize)
      }

      if (s.wrapUpIssued) return { action: 'continue' }

      // 若模型在被 Block 拦截后依然执意撞墙（累计被拦 ≥ 2 次），升级至第 3 阶无工具优雅收尾并终止
      if (blockedByGuard && s.blockCount >= 2) {
        return buildWrapUpResult(
          ctx.roundId,
          ctx.step,
          'repeat_error',
          ctx.call.name,
          `被拦截后仍连续重复调用 ${ctx.call.name}`,
        )
      }
      if (blockedByGuard) {
        return { action: 'continue' }
      }

      // 1. 同一调用连续报错（repeat_error）
      if (ctx.result.status === 'error') {
        let consecutiveErr = 0
        for (let i = s.history.length - 1; i >= 0; i -= 1) {
          const item = s.history[i]!
          if (item.callKey === callKey && item.status === 'error' && !item.blockedByGuard) {
            consecutiveErr += 1
          } else {
            break
          }
        }
        if (consecutiveErr >= errorRepeatThreshold) {
          if (s.nudgedCallKeys.has(callKey)) {
            return buildWrapUpResult(ctx.roundId, ctx.step, 'repeat_error', ctx.call.name, `${ctx.call.name} 连续报错 ${consecutiveErr} 次`)
          }
          s.nudgedCallKeys.add(callKey)
          options.onDetect?.({
            roundId: ctx.roundId,
            step: ctx.step,
            pattern: 'repeat_error',
            stage: 'nudge',
            toolName: ctx.call.name,
            detail: `${ctx.call.name} 相同参数连续报错 ${consecutiveErr} 次`,
          })
          return {
            action: 'inject_reminder',
            reason: 'doom_loop_nudge:repeat_error',
            reminder: `[纠偏提醒] 你已使用完全相同的参数连续调用 ${ctx.call.name} 并失败 ${consecutiveErr} 次。请不要重复同样调用；请分析报错根因、更换策略，或直接如实向用户说明阻塞。`,
          }
        }
      }

      // 2. edit_file 对同一文件连续失败（即使微调了 oldText）
      if (editPath && ctx.result.status === 'error') {
        let consecutiveEditErr = 0
        for (let i = s.history.length - 1; i >= 0; i -= 1) {
          const item = s.history[i]!
          if (item.editPath === editPath && item.status === 'error' && !item.blockedByGuard) {
            consecutiveEditErr += 1
          } else if (item.toolName === 'edit_file' || item.toolName === 'write_file') {
            break
          }
        }
        if (consecutiveEditErr >= editFailureThreshold) {
          if (s.nudgedEditPaths.has(editPath)) {
            return buildWrapUpResult(
              ctx.roundId,
              ctx.step,
              'repeat_edit_failure',
              ctx.call.name,
              `edit_file(${editPath}) 连续失败 ${consecutiveEditErr} 次`,
            )
          }
          s.nudgedEditPaths.add(editPath)
          options.onDetect?.({
            roundId: ctx.roundId,
            step: ctx.step,
            pattern: 'repeat_edit_failure',
            stage: 'nudge',
            toolName: ctx.call.name,
            detail: `edit_file(${editPath}) 连续失败 ${consecutiveEditErr} 次`,
          })
          return {
            action: 'inject_reminder',
            reason: 'doom_loop_nudge:repeat_edit_failure',
            reminder: `[纠偏提醒] 你对 ${editPath} 的 edit_file 已连续失败 ${consecutiveEditErr} 次。请先用 read_file 重新核对目标行上下文，或检查编辑范围，不要继续盲试。`,
          }
        }
      }

      // 3. 同一调用连续产生完全相同的观察（repeat_observation）
      let consecutiveSameObs = 0
      for (let i = s.history.length - 1; i >= 0; i -= 1) {
        const item = s.history[i]!
        if (item.callKey === callKey && item.obsSig === obsSig && !item.blockedByGuard) {
          consecutiveSameObs += 1
        } else {
          break
        }
      }
      if (consecutiveSameObs >= sameObservationThreshold) {
        if (s.nudgedCallKeys.has(callKey)) {
          return buildWrapUpResult(
            ctx.roundId,
            ctx.step,
            'repeat_observation',
            ctx.call.name,
            `${ctx.call.name} 连续 ${consecutiveSameObs} 次返回无变化结果`,
          )
        }
        s.nudgedCallKeys.add(callKey)
        options.onDetect?.({
          roundId: ctx.roundId,
          step: ctx.step,
          pattern: 'repeat_observation',
          stage: 'nudge',
          toolName: ctx.call.name,
          detail: `${ctx.call.name} 连续 ${consecutiveSameObs} 次返回完全相同结果`,
        })
        return {
          action: 'inject_reminder',
          reason: 'doom_loop_nudge:repeat_observation',
          reminder: `[纠偏提醒] 你已连续 ${consecutiveSameObs} 次以相同参数调用 ${ctx.call.name} 并获得完全一致的输出。请停止重复查询，基于已有信息推进下一步或直接给出结论。`,
        }
      }

      // 4. A-B-A-B 乒乓震荡（ping_pong）
      const pingPongPair = detectPingPong(s.history)
      if (pingPongPair) {
        if (s.pingPongNudgePair === pingPongPair) {
          return buildWrapUpResult(ctx.roundId, ctx.step, 'ping_pong', ctx.call.name, `交替重复调用 ${pingPongPair}`)
        }
        s.pingPongNudgePair = pingPongPair
        options.onDetect?.({
          roundId: ctx.roundId,
          step: ctx.step,
          pattern: 'ping_pong',
          stage: 'nudge',
          toolName: ctx.call.name,
          detail: `检测到 A-B 乒乓循环 (${pingPongPair})`,
        })
        return {
          action: 'inject_reminder',
          reason: 'doom_loop_nudge:ping_pong',
          reminder: '[纠偏提醒] 检测到你在两个完全相同的工具调用之间反复交替且输出毫无变化。请跳出循环、尝试新思路，或基于当前证据总结结果。',
        }
      }

      return { action: 'continue' }
    },
  }
}
