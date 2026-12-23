/**
 * `web` 模块唯一公开出口：本地 Web 聊天与轨迹可视化工作台。
 *
 * 职责：向 CLI 与行为测试暴露本地工作台服务启动函数、会话管理器及安全 Markdown 渲染器。
 * 边界与依赖方向：外层交互模块，仅通过公开出口依赖 `kernel` 与 `recipes/read-only`；严禁被内核反向依赖。
 */

export { startWorkbenchServer } from './server.js'
export { WorkbenchSessionManager, type SessionManagerOptions } from './session-manager.js'
export { listDiskTraces, parseTraceJsonl, readDiskTrace, summarizeTraceRecords } from './trace-store.js'
export { escapeHtml, renderSafeMarkdown } from './ui/markdown.js'
export { workbenchClientScript } from './ui/client.js'
export type {
  ActiveRunSnapshot,
  ChatTurn,
  ChatTurnStatus,
  RunStage,
  SessionDetail,
  SessionSummary,
  TraceRoundDetail,
  TraceRoundSummary,
  WorkbenchServer,
  WorkbenchServerOptions,
  WorkbenchStateSnapshot,
  WorkbenchStreamEvent,
} from './types.js'
