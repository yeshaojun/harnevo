/**
 * `permission` 插件模块唯一公开出口：四档权限策略控制器、归一化工具与 Cordis 治理插件。
 *
 * 职责：向统一 Recipe、CLI、Web 工作台与 Eval 评测框架提供一致的权限模型与人工审批协议。
 * 边界与依赖方向：仅依赖 `cordis` 与 `plugins/tool-registry` 公开出口，严禁反向依赖上层 Recipe 或 UI。
 */

export {
  PermissionController,
  createPermissionPlugin,
  evaluatePermission,
  formatPermissionModeLabel,
  normalizePermissionMode,
} from './controller.js'
export {
  PERMISSION_MODES,
  type ApprovalDecision,
  type ApprovalHandler,
  type ApprovalRequest,
  type ApprovalResolution,
  type PermissionCheckResult,
  type PermissionControllerOptions,
  type PermissionDecision,
  type PermissionMode,
} from './types.js'
