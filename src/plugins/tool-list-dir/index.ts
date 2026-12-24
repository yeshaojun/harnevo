/**
 * `tool-list-dir` 模块唯一公开出口：只读目录列表工具插件。
 *
 * 职责：暴露 `createListDirTool` 与 `createListDirPlugin`。
 * 边界与依赖方向：仅通过公开出口依赖 `cordis` 与 `plugins/tool-registry`。
 */

export {
  createListDirPlugin,
  createListDirTool,
  type ListDirArgs,
  type ListDirToolOptions,
} from './list-dir.js'
