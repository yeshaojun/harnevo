/**
 * `tool-registry` 模块唯一公开出口：动态工具注册表、洋葱中间件与统一路由服务。
 *
 * 职责：暴露 `ToolRegistry` Cordis 服务与全部工具规格/中间件契约类型，作为 `ctx.tools` 顶层白名单槽位实现。
 * 边界与依赖方向：仅依赖 `cordis` 与 `kernel` 公开出口，严禁反向依赖具体工具插件、Recipe、CLI 或 Web。
 */

export { ToolRegistry } from './registry.js'
export {
  isBlockedDirectoryName,
  isPermittedWorkspacePath,
  isSafeRelativeInput,
  isSearchIgnoredDirectoryName,
  resolveExistingWorkspacePath,
  resolveWorkspaceRoot,
  resolveWritableWorkspacePath,
  toPosixRelative,
  type WorkspacePathCheck,
} from './workspace-guard.js'
export type {
  RegisteredToolInfo,
  ToolConcurrencyGuard,
  ToolDefinitionFilter,
  ToolExecutionContext,
  ToolExecutionOutcome,
  ToolMiddleware,
  ToolMiddlewareContext,
  ToolRegistryOptions,
  ToolSideEffect,
  ToolSource,
  ToolSpec,
  ToolValidationResult,
  ToolVisibility,
} from './types.js'
