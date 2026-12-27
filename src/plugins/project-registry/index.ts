/**
 * Project（项目 / 工作目录）管理插件（plugins/project-registry）唯一公开出口。
 *
 * 职责：暴露项目注册表持久化、目录安全校验、隔离 runs 目录推导、无进程 Git 探测、
 * 受控目录浏览与 macOS 原生文件夹选择弹窗。
 */

export { browseLocalDirectory, pickNativeDirectory } from './picker.js'
export { ProjectRegistryStore } from './store.js'
export {
  deriveProjectId,
  detectGitInfo,
  expandHomePath,
  isForbiddenSystemDirectory,
  resolveProjectRunsDirectory,
  validateProjectDirectory,
} from './validator.js'
export type {
  DirectoryBrowseEntry,
  DirectoryBrowseResult,
  NativeDirectoryPickResult,
  PersistedProjectEntry,
  PersistedProjectRegistryFile,
  ProjectInfo,
  ProjectRegistryStoreOptions,
  ProjectValidationResult,
} from './types.js'
