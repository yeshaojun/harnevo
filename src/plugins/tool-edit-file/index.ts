/**
 * `tool-edit-file` 模块唯一公开出口：4 级渐进容错局部编辑工具插件。
 *
 * 职责：暴露 `createEditFileTool`、`createEditFilePlugin` 与纯函数 `applyFuzzyEdit`。
 * 边界与依赖方向：仅通过公开出口依赖 `cordis` 与 `plugins/tool-registry`。
 */

export {
  applyFuzzyEdit,
  createEditFilePlugin,
  createEditFileTool,
  type EditFileArgs,
  type EditFileToolOptions,
  type EditMatchLevel,
  type FuzzyEditResult,
} from './edit-file.js'
