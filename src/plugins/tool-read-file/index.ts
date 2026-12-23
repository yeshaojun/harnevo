/**
 * `tool-read-file` 模块唯一公开出口：只读工作区文件读取工具插件。
 *
 * 职责：暴露 `createReadFileTool` 与 Cordis 插件工厂 `createReadFilePlugin`，按需挂载至 `ToolRegistry`。
 * 边界与依赖方向：仅通过公开出口依赖 `cordis` 与 `plugins/tool-registry`。
 */

export {
  createReadFilePlugin,
  createReadFileTool,
  type ReadFileArgs,
  type ReadFileToolOptions,
} from './read-file.js'
