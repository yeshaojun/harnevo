/**
 * 项目路径安全校验、稳定 ID 派生、隔离 runs 目录解析与无进程 Git 分支探测。
 *
 * 职责：拦截系统敏感根目录（`/`、`/etc`、`/System`、`/usr` 等）被误选为 Agent 工作区，
 * 实现「已有本地 `runs/` 兼容沿用、外部项目隔离存 `~/.harnevo/projects/<id>/runs`」策略。
 */

import { createHash } from 'node:crypto'
import { readFile, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import type { ProjectValidationResult } from './types.js'

/** 禁止作为 Agent 编码工作区的高危系统根路径集合（POSIX 与 Windows 常见系统目录）。 */
const FORBIDDEN_SYSTEM_ROOTS = new Set([
  '/',
  '/bin',
  '/boot',
  '/dev',
  '/etc',
  '/lib',
  '/lib64',
  '/proc',
  '/root',
  '/run',
  '/sbin',
  '/sys',
  '/usr',
  '/var',
  '/System',
  '/Library',
  '/Applications',
  '/Volumes',
  '/private',
  '/private/etc',
  '/private/var',
  '/private/tmp',
])

const FORBIDDEN_PREFIXES = ['/System/', '/etc/', '/private/etc/', '/bin/', '/sbin/', '/usr/', '/proc/', '/sys/', '/dev/']

/** 展开开头的 `~` 为指定家目录。 */
export function expandHomePath(rawPath: string, homeDir = homedir()): string {
  const trimmed = rawPath.trim()
  if (trimmed === '~') return homeDir
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return join(homeDir, trimmed.slice(2))
  }
  return trimmed
}

/** 判断规范化物理路径是否命中系统高危禁区。 */
export function isForbiddenSystemDirectory(realPath: string): boolean {
  const normalized = realPath.replace(/\/+$/, '') || '/'
  if (FORBIDDEN_SYSTEM_ROOTS.has(normalized)) return true
  if (FORBIDDEN_PREFIXES.some(prefix => normalized.startsWith(prefix))) return true
  // Windows 盘符根或系统目录
  if (/^[a-zA-Z]:[\\/]?$/.test(normalized)) return true
  if (/^[a-zA-Z]:[\\/](?:Windows|Program Files|Program Files \(x86\))(?:[\\/]|$)/i.test(normalized)) return true
  return false
}

/** 由规范物理路径派生稳定的 12 位 hex 项目 ID。 */
export function deriveProjectId(realPath: string): string {
  return createHash('sha256').update(realPath).digest('hex').slice(0, 12)
}

/** 校验用户输入的目录路径是否存在、为目录且非系统高危目录，返回规范化结果。 */
export async function validateProjectDirectory(
  rawPath: string,
  homeDir = homedir(),
): Promise<ProjectValidationResult> {
  if (typeof rawPath !== 'string' || !rawPath.trim() || rawPath.includes('\0') || rawPath.length > 1024) {
    return { ok: false, code: 'invalid_path', message: '请输入有效的本地目录路径。' }
  }
  const expanded = expandHomePath(rawPath, homeDir)
  const lexical = resolve(expanded)

  let physical: string
  try {
    physical = await realpath(lexical)
  } catch {
    return { ok: false, code: 'not_found', message: `目录不存在或无权限访问：${lexical}` }
  }

  try {
    const st = await stat(physical)
    if (!st.isDirectory()) {
      return { ok: false, code: 'not_a_directory', message: `目标路径不是目录：${physical}` }
    }
  } catch {
    return { ok: false, code: 'not_found', message: `无法读取目录状态：${physical}` }
  }

  if (isForbiddenSystemDirectory(physical)) {
    return {
      ok: false,
      code: 'forbidden_system_dir',
      message: `安全限制：不允许将系统敏感目录（${physical}）设为项目工作区，请选择具体代码项目目录。`,
    }
  }

  return {
    ok: true,
    id: deriveProjectId(physical),
    name: basename(physical) || physical,
    realPath: physical,
  }
}

/**
 * 解析项目的会话/轨迹/评测存放目录：
 * - 若目标项目根目录下已存在 `runs/` 目录，兼容沿用本地 `<project>/runs`（保留已有历史轨迹）；
 * - 否则自动隔离存放在 `~/.harnevo/projects/<projectId>/runs`，零污染外部业务仓库的 Git 工作区。
 */
export async function resolveProjectRunsDirectory(
  projectRealPath: string,
  homeDir = homedir(),
): Promise<{ readonly runsDirectory: string; readonly storageMode: 'local' | 'isolated' }> {
  const localRuns = join(projectRealPath, 'runs')
  try {
    const st = await stat(localRuns)
    if (st.isDirectory()) {
      return { runsDirectory: localRuns, storageMode: 'local' }
    }
  } catch {
    // 无本地 runs 目录，走隔离全局存储
  }
  const id = deriveProjectId(projectRealPath)
  return {
    runsDirectory: join(resolve(homeDir), '.harnevo', 'projects', id, 'runs'),
    storageMode: 'isolated',
  }
}

/** 轻量探测目录是否为 Git 仓库并读取当前分支名（纯文件读取，不派生子进程）。 */
export async function detectGitInfo(projectRealPath: string): Promise<{
  readonly isGitRepo: boolean
  readonly gitBranch?: string
}> {
  const dotGit = join(projectRealPath, '.git')
  try {
    const st = await stat(dotGit)
    let gitDir = dotGit
    if (st.isFile()) {
      // git worktree / submodule: `.git` 为文本文件 `gitdir: ...`
      const pointer = (await readFile(dotGit, 'utf8')).trim()
      const match = pointer.match(/^gitdir:\s*(.+)$/i)
      if (!match?.[1]) return { isGitRepo: true }
      gitDir = resolve(projectRealPath, match[1].trim())
    } else if (!st.isDirectory()) {
      return { isGitRepo: false }
    }

    const head = (await readFile(join(gitDir, 'HEAD'), 'utf8')).trim()
    const refMatch = head.match(/^ref:\s*refs\/heads\/(.+)$/)
    if (refMatch?.[1]) {
      return { isGitRepo: true, gitBranch: refMatch[1].trim() }
    }
    if (/^[0-9a-f]{7,40}$/i.test(head)) {
      return { isGitRepo: true, gitBranch: head.slice(0, 7) }
    }
    return { isGitRepo: true }
  } catch {
    return { isGitRepo: false }
  }
}
