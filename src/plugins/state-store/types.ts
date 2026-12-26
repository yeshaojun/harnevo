/**
 * 持久化会话与断点恢复插件（plugins/state-store）核心领域契约（formatVersion: 1）。
 *
 * 职责：定义可落盘脱敏会话、轮次中断恢复元数据、未核实副作用清单与顶层 Cordis 槽位 `ctx.store` 接口。
 * 边界与依赖方向：仅依赖 `kernel` 与 `plugins/permission` 的公开类型出口，严禁反向依赖 Web / CLI / Recipe。
 */

import type { LoopResult, Message, ModelUsage, StopReason } from '../../kernel/index.js'
import type { PermissionMode } from '../permission/index.js'

/** 会话持久化 Schema 版本号。 */
export const STATE_STORE_FORMAT_VERSION = 1 as const

/** 持久化问答轮次的生命周期状态（含进程崩溃重启检测出的 interrupted）。 */
export type PersistedTurnStatus = 'running' | 'completed' | 'stopped' | 'error' | 'interrupted'

/** 中断检测发现的单条未确认副作用工具调用记录。 */
export interface UnverifiedSideEffect {
  /** 模型分配的原始工具调用标识。 */
  readonly callId: string
  /** 触发副作用的工具名称（如 write_file / edit_file / bash）。 */
  readonly toolName: string
  /** 可选脱敏目标摘要（相对路径或命令片段）。 */
  readonly target?: string
  /** unknown 表示已派发但状态未知，unsettled 表示轨迹中断前未记录对应结果。 */
  readonly status: 'unknown' | 'unsettled'
}

/** 针对进程异常中断轮次的恢复诊断报告（严格遵循 AGENTS.md §5 & §6）。 */
export interface TurnRecoveryInfo {
  /** 检测到异常中断的时间（ISO 8601）。 */
  readonly detectedAt: string
  /** 是否存在未核实的写/执行副作用；为 true 时禁止不经人工确认直接重试。 */
  readonly hasUnverifiedSideEffects: boolean
  /** 未确认副作用明细列表。 */
  readonly unverifiedEffects: readonly UnverifiedSideEffect[]
  /** 面向用户的中文恢复说明。 */
  readonly summary: string
}

/** 单轮问答的持久化结构（与 Web `ChatTurn` 保持字段同构）。 */
export interface PersistedTurn {
  readonly id: string
  readonly sessionId: string
  readonly input: string
  readonly output: string
  readonly status: PersistedTurnStatus
  readonly roundId?: string
  readonly stopReason?: StopReason
  readonly detail?: string
  readonly durationMs?: number
  readonly usage?: ModelUsage
  readonly includedInContext: boolean
  readonly startedAt: string
  readonly finishedAt?: string
  /** 当 status === 'interrupted' 时附带副作用核查与恢复建议。 */
  readonly recovery?: TurnRecoveryInfo
}

/** 分叉来源溯源信息。 */
export interface SessionForkOrigin {
  /** 源会话 ID。 */
  readonly sessionId: string
  /** 分叉截止轮次 ID（若按全量分叉可省略）。 */
  readonly upToTurnId?: string
}

/** 落盘至 `runs/sessions/<id>.json` 的完整脱敏会话快照（formatVersion: 1）。 */
export interface PersistedSession {
  readonly formatVersion: typeof STATE_STORE_FORMAT_VERSION
  readonly id: string
  readonly title: string
  readonly createdAt: string
  readonly updatedAt: string
  readonly permissionMode?: PermissionMode
  readonly lastRoundId?: string
  readonly forkedFrom?: SessionForkOrigin
  readonly turns: readonly PersistedTurn[]
  /** 仅保存已完成轮次的脱敏对话历史，重启后无缝续接多轮上下文。 */
  readonly contextMessages: readonly Message[]
}

/** 加载磁盘全部会话的返回结果（隔离损坏文件而不阻断启动）。 */
export interface StateStoreLoadResult {
  /** 按 updatedAt 倒序排列的合法会话列表。 */
  readonly sessions: readonly PersistedSession[]
  /** 启动时自动检测并标记为 interrupted 的轮次数量。 */
  readonly recoveredInterruptedTurns: number
  /** 无法解析或版本不兼容而被隔离跳过的损坏文件名（仅 basename）。 */
  readonly corruptedFiles: readonly string[]
}

/** 顶层 Cordis `ctx.store` 槽位契约。 */
export interface StateStore {
  /** 扫描并加载全部持久化会话，同时对遗留 `running` 轮次执行副作用核对与中断标记。 */
  loadAndRecover(runsDirectory: string): Promise<StateStoreLoadResult>
  /** 按安全 ID 读取单个持久化会话；不存在或非法 ID 返回 null。 */
  get(sessionId: string): Promise<PersistedSession | null>
  /** 脱敏后原子落盘单个会话快照。 */
  save(session: PersistedSession): Promise<void>
  /** 删除指定持久化会话文件（幂等，不存在返回 false）。 */
  delete(sessionId: string): Promise<boolean>
}

/** 供测试和外层使用的辅助类型：避免未使用导入告警。 */
export type _StateStoreLoopResultRef = LoopResult
