/**
 * `tool-bash` 模块唯一公开出口：受控工作区命令执行插件与高危命令拦截中间件。
 *
 * 职责：暴露 `createBashTool`、`createBashPlugin`、`buildSafeSubprocessEnv`、`isReadOnlyBashCommand`，
 * 以及 `createBashSafetyMiddleware`、`createBashSafetyPlugin`、`matchHighRiskCommand`。
 * 边界与依赖方向：仅通过公开出口依赖 `cordis` 与 `plugins/tool-registry`。
 */

export {
  buildSafeSubprocessEnv,
  createBashPlugin,
  createBashTool,
  isReadOnlyBashCommand,
  type BashArgs,
  type BashToolOptions,
} from './bash.js'
export {
  createBashSafetyMiddleware,
  createBashSafetyPlugin,
  matchHighRiskCommand,
} from './safety-middleware.js'
