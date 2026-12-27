/**
 * 项目注册表原子持久化存储（`~/.harnevo/projects.json`）。
 *
 * 职责：记录用户最近打开/添加的项目工作目录，支持跨重启保留清单、按 `realpath` 去重、
 * 实时探测目录存在性与 Git 分支；移除操作仅清理注册表记录，绝不删除磁盘上的任何项目文件。
 */

import { randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import type {
  PersistedProjectEntry,
  PersistedProjectRegistryFile,
  ProjectInfo,
  ProjectRegistryStoreOptions,
} from './types.js'
import {
  deriveProjectId,
  detectGitInfo,
  resolveProjectRunsDirectory,
  validateProjectDirectory,
} from './validator.js'

const MAX_PROJECTS = 50

function isValidEntry(value: unknown): value is PersistedProjectEntry {
  if (!value || typeof value !== 'object') return false
  const e = value as Record<string, unknown>
  return (
    typeof e.id === 'string' &&
    e.id.length > 0 &&
    typeof e.name === 'string' &&
    e.name.length > 0 &&
    typeof e.path === 'string' &&
    e.path.length > 0 &&
    typeof e.addedAt === 'string' &&
    typeof e.lastOpenedAt === 'string'
  )
}

/** 原子持久化管理本机已登记项目清单。 */
export class ProjectRegistryStore {
  readonly homeDir: string
  readonly registryFilePath: string
  private writeChain: Promise<void> = Promise.resolve()

  constructor(options: ProjectRegistryStoreOptions = {}) {
    this.homeDir = resolve(options.homeDir ?? homedir())
    this.registryFilePath = resolve(
      options.registryFilePath ?? join(this.homeDir, '.harnevo', 'projects.json'),
    )
  }

  /** 读取注册表文件；缺失或损坏时安全回退为空清单。 */
  private async readFileSafe(): Promise<PersistedProjectRegistryFile> {
    try {
      const raw = await readFile(this.registryFilePath, 'utf8')
      const parsed = JSON.parse(raw) as Partial<PersistedProjectRegistryFile> | null
      if (!parsed || parsed.formatVersion !== 1 || !Array.isArray(parsed.projects)) {
        return { formatVersion: 1, projects: [] }
      }
      const dedup = new Map<string, PersistedProjectEntry>()
      for (const item of parsed.projects) {
        if (isValidEntry(item) && !dedup.has(item.id)) {
          dedup.set(item.id, item)
        }
      }
      return {
        formatVersion: 1,
        ...(typeof parsed.lastActiveProjectId === 'string' ? { lastActiveProjectId: parsed.lastActiveProjectId } : {}),
        projects: [...dedup.values()],
      }
    } catch {
      return { formatVersion: 1, projects: [] }
    }
  }

  /** 同目录临时文件 + rename 原子落盘（0o700 / 0o600）。 */
  private writeFileAtomic(data: PersistedProjectRegistryFile): Promise<void> {
    const task = this.writeChain.then(async () => {
      const parent = dirname(this.registryFilePath)
      await mkdir(parent, { recursive: true, mode: 0o700 })
      const tempPath = join(parent, `.projects.${randomBytes(4).toString('hex')}.tmp`)
      try {
        await writeFile(tempPath, JSON.stringify(data, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 })
        await rename(tempPath, this.registryFilePath)
      } catch (error) {
        await unlink(tempPath).catch(() => {})
        throw error
      }
    })
    this.writeChain = task.catch(() => {})
    return task
  }

  /** 登记或刷新一个已校验目录为最近活跃项目，返回项目记录与隔离/本地 runs 目录。 */
  async registerAndActivate(rawPath: string): Promise<
    | {
        readonly ok: true
        readonly project: ProjectInfo
        readonly runsDirectory: string
      }
    | {
        readonly ok: false
        readonly code: 'invalid_path' | 'not_found' | 'not_a_directory' | 'forbidden_system_dir'
        readonly message: string
      }
  > {
    const check = await validateProjectDirectory(rawPath, this.homeDir)
    if (!check.ok) return check

    const now = new Date().toISOString()
    const current = await this.readFileSafe()
    const existing = current.projects.find(p => p.id === check.id)
    const entry: PersistedProjectEntry = {
      id: check.id,
      name: check.name,
      path: check.realPath,
      addedAt: existing?.addedAt ?? now,
      lastOpenedAt: now,
    }

    const others = current.projects.filter(p => p.id !== check.id)
    const nextProjects = [entry, ...others].slice(0, MAX_PROJECTS)
    await this.writeFileAtomic({
      formatVersion: 1,
      lastActiveProjectId: entry.id,
      projects: nextProjects,
    })

    const [git, runsInfo] = await Promise.all([
      detectGitInfo(entry.path),
      resolveProjectRunsDirectory(entry.path, this.homeDir),
    ])

    return {
      ok: true,
      project: {
        ...entry,
        exists: true,
        isGitRepo: git.isGitRepo,
        ...(git.gitBranch ? { gitBranch: git.gitBranch } : {}),
        storageMode: runsInfo.storageMode,
        active: true,
      },
      runsDirectory: runsInfo.runsDirectory,
    }
  }

  /** 列出全部已登记项目（按最近打开倒序），附实时存在性、Git 分支与存储模式。 */
  async listProjects(activeRealPath?: string): Promise<readonly ProjectInfo[]> {
    const activeId = activeRealPath ? deriveProjectId(activeRealPath) : undefined
    const data = await this.readFileSafe()
    const sorted = [...data.projects].sort((a, b) => b.lastOpenedAt.localeCompare(a.lastOpenedAt))

    const enriched = await Promise.all(
      sorted.map(async (entry): Promise<ProjectInfo> => {
        let exists = false
        try {
          const st = await stat(entry.path)
          exists = st.isDirectory()
        } catch {
          exists = false
        }
        const git = exists ? await detectGitInfo(entry.path) : { isGitRepo: false }
        const runsInfo = exists
          ? await resolveProjectRunsDirectory(entry.path, this.homeDir)
          : { storageMode: 'isolated' as const }
        return {
          ...entry,
          exists,
          isGitRepo: git.isGitRepo,
          ...(git.gitBranch ? { gitBranch: git.gitBranch } : {}),
          storageMode: runsInfo.storageMode,
          active: activeId !== undefined ? entry.id === activeId : false,
        }
      }),
    )
    return enriched
  }

  /** 仅从注册表中移除指定项目记录，绝不删除磁盘上的任何项目文件或目录。 */
  async removeProject(projectId: string): Promise<boolean> {
    const data = await this.readFileSafe()
    const next = data.projects.filter(p => p.id !== projectId)
    if (next.length === data.projects.length) return false
    await this.writeFileAtomic({
      formatVersion: 1,
      ...(data.lastActiveProjectId && data.lastActiveProjectId !== projectId
        ? { lastActiveProjectId: data.lastActiveProjectId }
        : {}),
      projects: next,
    })
    return true
  }
}
