/**
 * `tool-grep` 模块唯一公开出口：只读工作区内容检索工具插件。
 *
 * 职责：暴露 `createGrepTool` 与 `createGrepPlugin`。
 * 边界与依赖方向：仅通过公开出口依赖 `cordis`、`plugins/tool-registry` 与 `plugins/tool-glob`。
 */

export {
  createGrepPlugin,
  createGrepTool,
  type GrepArgs,
  type GrepToolOptions,
} from './grep.js'
