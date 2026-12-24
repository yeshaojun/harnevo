/**
 * 工作区文件安全边界守卫（供所有文件系统工具插件共享）。
 *
 * 职责：统一校验相对路径合法性、禁止绝对路径与 `..` 逃逸、拒绝隐藏目录/凭证/运行时产物目录，
 * 并通过 `realpath` 阻止符号链接逃逸（写模式对尚不存在的新路径沿父目录向上校验最近已存在祖先）。
 * 边界与依赖方向：无第三方依赖，仅依赖 Node 文件/路径 API；经 `tool-registry/index.ts` 统一暴露。
 */

import { realpathSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'

const IGNORED_SEGMENTS = new Set(['node_modules', 'runs', 'logs', 'work'])
/** 搜索/列举类工具默认剪枝的构建与缓存目录（不阻止显式路径读取，避免编译产物刷爆上下文）。 */
const SEARCH_IGNORED_SEGMENTS = new Set(['dist', 'build', 'coverage', 'out', 'target', '__pycache__'])
const SENSITIVE_FILE_PATTERN =
  /(?:^|[\\/])(?:credentials?|secrets?|id_rsa|id_ed25519)(?:[./\\]|$)|\.(?:pem|key|p12|pfx|log)$/i

/** 路径解析校验结果。 */
export type WorkspacePathCheck =
  | { readonly ok: true; readonly absolutePath: string; readonly relativePath: string }
  | { readonly ok: false; readonly code: 'path_denied' | 'file_not_found' }

/** 规范化工作区根目录的真实物理路径（消除宿主机软链前缀差异，例如 macOS `/var` -> `/private/var`）。 */
export function resolveWorkspaceRoot(workspaceRoot: string): string {
  return realpathSync(workspaceRoot)
}

/**
 * 判断某个路径段（目录名或文件名）是否属于默认忽略或禁止访问的隐藏/敏感目录。
 * 供 `glob`/`grep` 遍历剪枝复用，避免深入 `.git` / `node_modules` / `runs`。
 */
export function isBlockedDirectoryName(segment: string): boolean {
  return segment.startsWith('.') || IGNORED_SEGMENTS.has(segment)
}

/**
 * 判断目录名是否属于搜索工具默认跳过的高噪音构建/缓存产物目录（如 `dist` / `build` / `coverage`）。
 *
 * Why: 实测轨迹显示 `dist/` 下海量编译产物会撑爆 `glob` 截断线并在多轮中反复消耗数千 Token；
 * 将其与安全禁区分离，既默认剪枝保护上下文，又不影响显式指定 `dir: "dist"` 或 `read_file` 查看。
 */
export function isSearchIgnoredDirectoryName(segment: string): boolean {
  return SEARCH_IGNORED_SEGMENTS.has(segment)
}

/** 判断绝对路径（词法或物理）是否落在允许访问的工作区安全范围内。 */
export function isPermittedWorkspacePath(workspaceRealRoot: string, candidateAbs: string, allowRoot = false): boolean {
  const rel = relative(workspaceRealRoot, candidateAbs)
  if (rel === '') return allowRoot
  if (isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep)) return false
  const parts = rel.split(/[\\/]/).filter(Boolean)
  if (parts.some(part => isBlockedDirectoryName(part))) return false
  if (SENSITIVE_FILE_PATTERN.test(rel)) return false
  return true
}

/** 校验用户传入的相对路径字符串基础合法性（不含 NUL、不过长、非绝对路径）。 */
export function isSafeRelativeInput(rawPath: string): boolean {
  return Boolean(rawPath) && rawPath.length <= 1024 && !rawPath.includes('\0') && !isAbsolute(rawPath)
}

/** 将相对路径统一为 POSIX `/` 分隔形式，保证跨平台模型输出稳定一致。 */
export function toPosixRelative(workspaceRealRoot: string, absolutePath: string): string {
  return relative(workspaceRealRoot, absolutePath).split(sep).join('/')
}

/**
 * 校验并解析「读取/编辑已存在路径」的物理位置（含防符号链接逃逸）。
 */
export async function resolveExistingWorkspacePath(
  workspaceRealRoot: string,
  relativeInput: string,
  options: { allowRoot?: boolean } = {},
): Promise<WorkspacePathCheck> {
  if (relativeInput === '.' && options.allowRoot) {
    return { ok: true, absolutePath: workspaceRealRoot, relativePath: '.' }
  }
  if (!isSafeRelativeInput(relativeInput)) return { ok: false, code: 'path_denied' }

  const lexical = resolve(workspaceRealRoot, relativeInput)
  if (!isPermittedWorkspacePath(workspaceRealRoot, lexical, options.allowRoot)) {
    return { ok: false, code: 'path_denied' }
  }

  let physical: string
  try {
    physical = await realpath(lexical)
  } catch {
    return { ok: false, code: 'file_not_found' }
  }
  if (!isPermittedWorkspacePath(workspaceRealRoot, physical, options.allowRoot)) {
    return { ok: false, code: 'path_denied' }
  }

  return {
    ok: true,
    absolutePath: physical,
    relativePath: physical === workspaceRealRoot ? '.' : toPosixRelative(workspaceRealRoot, physical),
  }
}

/**
 * 校验并解析「写入路径」（目标文件或其父目录可能尚不存在）。
 *
 * Why: 对尚不存在的新路径，必须沿父目录逐级向上找到最近的已存在祖先并做 `realpath` 校验，
 * 防止攻击者或模型通过工作区内的符号链接目录（如 `symlink_dir/new.txt`）越界写入宿主机文件。
 */
export async function resolveWritableWorkspacePath(
  workspaceRealRoot: string,
  relativeInput: string,
): Promise<WorkspacePathCheck> {
  if (!isSafeRelativeInput(relativeInput)) return { ok: false, code: 'path_denied' }

  const lexical = resolve(workspaceRealRoot, relativeInput)
  if (!isPermittedWorkspacePath(workspaceRealRoot, lexical, false)) {
    return { ok: false, code: 'path_denied' }
  }

  // 逐级向上寻找最近的已存在祖先，解析其真实路径后再拼接剩余相对子路径重新检查
  let cursor = lexical
  const missingParts: string[] = []
  while (true) {
    try {
      const realAncestor = await realpath(cursor)
      if (!isPermittedWorkspacePath(workspaceRealRoot, realAncestor, true)) {
        return { ok: false, code: 'path_denied' }
      }
      const reconstructed = missingParts.length > 0
        ? resolve(realAncestor, ...missingParts.reverse())
        : realAncestor
      if (!isPermittedWorkspacePath(workspaceRealRoot, reconstructed, false)) {
        return { ok: false, code: 'path_denied' }
      }
      return {
        ok: true,
        absolutePath: reconstructed,
        relativePath: toPosixRelative(workspaceRealRoot, reconstructed),
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        return { ok: false, code: 'path_denied' }
      }
      const parent = dirname(cursor)
      if (parent === cursor) return { ok: false, code: 'path_denied' }
      missingParts.push(relative(parent, cursor))
      cursor = parent
    }
  }
}
