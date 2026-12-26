/**
 * `state-store` 模块唯一公开出口：持久化会话存储（formatVersion: 1）、中断副作用核查与 `ctx.store` Cordis 服务。
 *
 * 职责：实现 `docs/ARCHITECTURE.md` 顶层 `ctx.store` 槽位契约，保障跨重启会话恢复、
 * 脱敏原子落盘与 Fail-Closed 副作用核对。
 * 边界与依赖方向：仅依赖 `cordis`、`kernel`、`plugins/permission` 与 Node 标准库。
 */

export { FileStateStore, StateStoreService, isSafeSessionId, type FileStateStoreOptions } from './file-store.js'
export { inspectInterruptedRound } from './recovery.js'
export {
  STATE_STORE_FORMAT_VERSION,
  type PersistedSession,
  type PersistedTurn,
  type PersistedTurnStatus,
  type SessionForkOrigin,
  type StateStore,
  type StateStoreLoadResult,
  type TurnRecoveryInfo,
  type UnverifiedSideEffect,
} from './types.js'
