/**
 * `tool-glob` 模块唯一公开出口：只读工作区文件通配符发现工具插件。
 *
 * 职责：暴露 `createGlobTool`、`createGlobPlugin` 与 `compileGlobMatcher`。
 * 边界与依赖方向：仅通过公开出口依赖 `cordis` 与 `plugins/tool-registry`。
 */

export {
  compileGlobMatcher,
  createGlobPlugin,
  createGlobTool,
  type GlobArgs,
  type GlobToolOptions,
} from './glob.js'
