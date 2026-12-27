/**
 * Project（项目 / 工作目录）注册表与目录选择插件（plugins/project-registry）类型契约。
 *
 * 职责：定义持久化项目记录、带实时 Git/存在性状态的展示摘要、目录浏览与原生文件夹选择结果。
 * 边界与依赖方向：零外部依赖，内核零依赖。
 */

/** 持久化在 `~/.harnevo/projects.json` 中的单条项目记录。 */
export interface PersistedProjectEntry {
  /** 由规范真实路径派生的稳定唯一标识（12 位 hex）。 */
  readonly id: string
  /** 展示名称（默认取目录 basename）。 */
  readonly name: string
  /** 规范化后的物理绝对路径（realpath）。 */
  readonly path: string
  /** 首次添加时间（ISO 8601）。 */
  readonly addedAt: string
  /** 最近打开/切换时间（ISO 8601）。 */
  readonly lastOpenedAt: string
}

/** 磁盘持久化文件结构（formatVersion = 1）。 */
export interface PersistedProjectRegistryFile {
  readonly formatVersion: 1
  readonly lastActiveProjectId?: string
  readonly projects: readonly PersistedProjectEntry[]
}

/** 面向 Web UI / CLI 展示的项目完整摘要（含实时存在性、Git 分支与数据存放模式）。 */
export interface ProjectInfo extends PersistedProjectEntry {
  /** 目录当前在磁盘上是否存在且可访问。 */
  readonly exists: boolean
  /** 是否为 Git 仓库（含 worktree）。 */
  readonly isGitRepo: boolean
  /** 当前 Git 分支名或短提交标识（非 Git 仓库时省略）。 */
  readonly gitBranch?: string
  /** 该项目的会话/轨迹存放模式：local 表示兼容沿用 `<project>/runs`，isolated 表示 `~/.harnevo/projects/<id>/runs`。 */
  readonly storageMode: 'local' | 'isolated'
  /** 是否为当前活跃项目。 */
  readonly active: boolean
}

/** 目录合法性校验结果。 */
export type ProjectValidationResult =
  | { readonly ok: true; readonly id: string; readonly name: string; readonly realPath: string }
  | { readonly ok: false; readonly code: 'invalid_path' | 'not_found' | 'not_a_directory' | 'forbidden_system_dir'; readonly message: string }

/** 受控本地目录浏览器返回的子目录项。 */
export interface DirectoryBrowseEntry {
  readonly name: string
  readonly path: string
  readonly isGitRepo: boolean
}

/** 受控本地目录浏览结果。 */
export interface DirectoryBrowseResult {
  readonly currentPath: string
  readonly parentPath: string | null
  readonly isGitRepo: boolean
  readonly canSelectCurrent: boolean
  readonly entries: readonly DirectoryBrowseEntry[]
}

/** 原生文件夹选择弹窗结果。 */
export type NativeDirectoryPickResult =
  | { readonly status: 'selected'; readonly path: string }
  | { readonly status: 'cancelled' }
  | { readonly status: 'unsupported'; readonly message: string }
  | { readonly status: 'error'; readonly message: string }

/** `ProjectRegistryStore` 配置选项。 */
export interface ProjectRegistryStoreOptions {
  /** 可覆盖注册表文件路径（默认 `~/.harnevo/projects.json`），便于单元测试隔离。 */
  readonly registryFilePath?: string
  /** 可覆盖用户家目录（默认 `os.homedir()`），用于推导隔离 runs 目录。 */
  readonly homeDir?: string
}
