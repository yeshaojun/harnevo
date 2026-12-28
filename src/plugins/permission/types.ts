/**
 * 权限治理插件（plugins/permission）核心契约定义。
 *
 * 职责：定义统一运行时的四档权限模式（PermissionMode）、权限判定结果、人工审批请求与裁决接口；
 * 作为统一 Recipe、CLI、Web 工作台与 Eval 评测体系共享的权限协议。
 * 边界与依赖方向：仅依赖 `plugins/tool-registry` 公开类型出口，严禁依赖内核内部实现、具体工具或交互层。
 */

import type { ToolSideEffect } from '../tool-registry/index.js'

/**
 * 统一三档权限模式（从 `ask` 起步，无独立只读档；非交互 `ask` 天然 Fail-Closed 禁写）：
 * - `ask`（默认）：只读探索自动放行；写文件与命令执行均须人工审批（无审批器时安全拒绝）。
 * - `auto-edit`：只读与工作区内写文件自动放行；命令执行（exec）须人工审批。
 * - `full-auto`：工作区内读写与受控命令全自动放行（高危命令拦截与路径边界仍不可关闭）。
 */
export type PermissionMode = 'ask' | 'auto-edit' | 'full-auto'

/** 全部受支持的权限模式常量列表（按权限由低到高排列）。 */
export const PERMISSION_MODES: readonly PermissionMode[] = [
  'ask',
  'auto-edit',
  'full-auto',
] as const

/** 权限策略对单次工具调用的静态判定结论。 */
export type PermissionDecision = 'allow' | 'ask' | 'deny'

/** 静态策略评估结果（含稳定机器码与中文可读说明）。 */
export interface PermissionCheckResult {
  /** 判定动作：直接放行 / 需要人工审批 / 直接拒绝。 */
  readonly decision: PermissionDecision
  /** 稳定机器码（用于轨迹审计、评测断言与错误展示）。 */
  readonly code: string
  /** 可读中文原因说明。 */
  readonly reason: string
}

/** 人工审批裁决动作：仅放行本次 / 本会话放行同类工具 / 拒绝本次调用。 */
export type ApprovalDecision = 'allow_once' | 'allow_session' | 'deny'

/** 发送给交互端（Web 弹窗 / CLI REPL / 评测模拟审批器）的脱敏审批请求。 */
export interface ApprovalRequest {
  /** 单次审批唯一标识。 */
  readonly id: string
  /** 对应的模型工具调用 ID。 */
  readonly callId: string
  /** 请求执行的工具名称（如 write_file / edit_file / bash）。 */
  readonly toolName: string
  /** 工具副作用分类（write / exec）。 */
  readonly sideEffect: ToolSideEffect
  /** 触发审批时的当前权限模式。 */
  readonly mode: PermissionMode
  /** 面向人类的一句话脱敏操作摘要（如目标相对路径或命令片段）。 */
  readonly summary: string
  /** 脱敏且受限长度的参数预览文本（绝不含密钥原文）。 */
  readonly argsPreview: string
  /** 创建时间（ISO 8601）。 */
  readonly createdAt: string
}

/** 审批器返回的裁决结果。 */
export interface ApprovalResolution {
  /** 裁决动作。 */
  readonly decision: ApprovalDecision
  /** 可选补充原因（如拒绝说明，将安全回传模型用于收敛）。 */
  readonly reason?: string
}

/** 异步人工审批回调接口；必须响应 AbortSignal 及时中止，避免悬挂 Promise。 */
export type ApprovalHandler = (
  request: ApprovalRequest,
  signal: AbortSignal,
) => Promise<ApprovalResolution>

/** 权限控制器初始化选项。 */
export interface PermissionControllerOptions {
  /** 初始权限模式，默认 ask（只读放行、写与命令需人工审批）。 */
  readonly initialMode?: PermissionMode
  /** 可选人工审批处理器；省略时在需要审批的档位严格 Fail-Closed 拒绝。 */
  readonly approvalHandler?: ApprovalHandler
  /**
   * 可选人工审批独立等待上限（毫秒）；默认不设短超时，由用户手动点击或外层运行取消信号控制。
   * 显式设置为正整数时，超时后将安全拒绝本次调用并向模型明确汇报工具尚未执行。
   */
  readonly approvalTimeoutMs?: number
  /** 权限切换时的可选观察回调。 */
  readonly onModeChange?: (mode: PermissionMode) => void
}
