/**
 * `tool-write-file` 模块唯一公开出口：受控工作区文件写入工具插件。
 *
 * 职责：暴露 `createWriteFileTool` 与 `createWriteFilePlugin`。
 * 边界与依赖方向：仅通过公开出口依赖 `cordis` 与 `plugins/tool-registry`。
 */

export {
  createWriteFilePlugin,
  createWriteFileTool,
  type WriteFileArgs,
  type WriteFileToolOptions,
} from './write-file.js'
