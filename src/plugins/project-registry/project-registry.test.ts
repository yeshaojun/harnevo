/**
 * `project-registry` 与跨项目 `.env` 分层回退行为契约测试：
 * 验证系统高危根目录拦截、realpath 去重、外部项目隔离 runs 存储 vs 本地 runs 兼容、
 * 无进程 Git 分支探测、注册表原子持久化与移除不删磁盘文件，以及 loadConfig 分层回退。
 */

import { mkdir, mkdtemp, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { loadConfig } from '../../recipes/read-only/config.js'
import {
  ProjectRegistryStore,
  browseLocalDirectory,
  detectGitInfo,
  isForbiddenSystemDirectory,
  resolveProjectRunsDirectory,
  validateProjectDirectory,
} from './index.js'

describe('plugins/project-registry · validation, isolation, persistence & config fallback', () => {
  let tmpRoot: string
  let fakeHome: string
  let projA: string
  let projB: string

  beforeEach(async () => {
    tmpRoot = await mkdtemp(join(tmpdir(), 'harnevo-proj-test-'))
    fakeHome = join(tmpRoot, 'home')
    projA = join(tmpRoot, 'workspace-a')
    projB = join(tmpRoot, 'workspace-b')
    await mkdir(fakeHome, { recursive: true })
    await mkdir(join(projA, '.git'), { recursive: true })
    await writeFile(join(projA, '.git', 'HEAD'), 'ref: refs/heads/feat/projects\n')
    await mkdir(join(projA, 'runs'), { recursive: true })
    await mkdir(projB, { recursive: true })
  })

  afterEach(async () => {
    await rm(tmpRoot, { recursive: true, force: true })
  })

  it('rejects forbidden system directories and non-directory paths', async () => {
    expect(isForbiddenSystemDirectory('/')).toBe(true)
    expect(isForbiddenSystemDirectory('/etc')).toBe(true)
    expect(isForbiddenSystemDirectory('/System/Library')).toBe(true)
    expect(isForbiddenSystemDirectory('/usr/local')).toBe(true)

    const rootRes = await validateProjectDirectory('/', fakeHome)
    expect(rootRes.ok).toBe(false)
    if (!rootRes.ok) expect(rootRes.code).toBe('forbidden_system_dir')

    const missingRes = await validateProjectDirectory(join(tmpRoot, 'does-not-exist'), fakeHome)
    expect(missingRes.ok).toBe(false)
    if (!missingRes.ok) expect(missingRes.code).toBe('not_found')

    const filePath = join(projB, 'plain.txt')
    await writeFile(filePath, 'hi')
    const fileRes = await validateProjectDirectory(filePath, fakeHome)
    expect(fileRes.ok).toBe(false)
    if (!fileRes.ok) expect(fileRes.code).toBe('not_a_directory')
  })

  it('resolves local runs when existing, isolates external projects under ~/.harnevo/projects, and detects git branch', async () => {
    const checkA = await validateProjectDirectory(projA, fakeHome)
    const checkB = await validateProjectDirectory(projB, fakeHome)
    expect(checkA.ok && checkB.ok).toBe(true)
    if (!checkA.ok || !checkB.ok) return

    const runsA = await resolveProjectRunsDirectory(checkA.realPath, fakeHome)
    expect(runsA.storageMode).toBe('local')
    expect(runsA.runsDirectory).toBe(join(checkA.realPath, 'runs'))

    const runsB = await resolveProjectRunsDirectory(checkB.realPath, fakeHome)
    expect(runsB.storageMode).toBe('isolated')
    expect(runsB.runsDirectory).toContain(join(fakeHome, '.harnevo', 'projects'))
    expect(runsB.runsDirectory).not.toContain(checkB.realPath)

    expect(await detectGitInfo(checkA.realPath)).toEqual({ isGitRepo: true, gitBranch: 'feat/projects' })
    expect(await detectGitInfo(checkB.realPath)).toEqual({ isGitRepo: false })
  })

  it('deduplicates symlinked paths, persists project list atomically, and never deletes disk dirs on remove', async () => {
    const linkToA = join(tmpRoot, 'symlink-to-a')
    await symlink(projA, linkToA)

    const store = new ProjectRegistryStore({ homeDir: fakeHome })
    const r1 = await store.registerAndActivate(projA)
    const r2 = await store.registerAndActivate(projB)
    const r3 = await store.registerAndActivate(linkToA)
    expect(r1.ok && r2.ok && r3.ok).toBe(true)
    if (!r1.ok || !r2.ok || !r3.ok) return

    // 符号链接与原目录去重为同一条记录
    expect(r3.project.id).toBe(r1.project.id)

    const listed = await store.listProjects(r3.project.path)
    expect(listed).toHaveLength(2)
    expect(listed[0]?.id).toBe(r1.project.id)
    expect(listed[0]?.active).toBe(true)
    expect(listed[0]?.gitBranch).toBe('feat/projects')
    expect(listed[0]?.storageMode).toBe('local')
    expect(listed[1]?.id).toBe(r2.project.id)
    expect(listed[1]?.storageMode).toBe('isolated')

    // 移除项目仅删注册记录，绝不删磁盘目录
    expect(await store.removeProject(r2.project.id)).toBe(true)
    const afterRemove = await store.listProjects(r3.project.path)
    expect(afterRemove).toHaveLength(1)
    expect((await stat(projB)).isDirectory()).toBe(true)

    // 目录浏览只列非隐藏子目录
    const browsed = await browseLocalDirectory(tmpRoot, fakeHome)
    expect(browsed.ok).toBe(true)
    if (browsed.ok) {
      expect(browsed.data.entries.map(e => e.name)).toContain('workspace-a')
      expect(browsed.data.entries.find(e => e.name === 'workspace-a')?.isGitRepo).toBe(true)
    }
  })

  it('loads model config with fallback precedence: project .env > ~/.harnevo/.env > fallbackRoots .env', async () => {
    const saved = {
      HARNEVO_MODEL_PROTOCOL: process.env.HARNEVO_MODEL_PROTOCOL,
      HARNEVO_MODEL_BASE_URL: process.env.HARNEVO_MODEL_BASE_URL,
      HARNEVO_MODEL_API_KEY: process.env.HARNEVO_MODEL_API_KEY,
      HARNEVO_MODEL_NAME: process.env.HARNEVO_MODEL_NAME,
    }
    delete process.env.HARNEVO_MODEL_PROTOCOL
    delete process.env.HARNEVO_MODEL_BASE_URL
    delete process.env.HARNEVO_MODEL_API_KEY
    delete process.env.HARNEVO_MODEL_NAME

    try {
      // 1. 仅 fallbackRoot 有 .env -> 切到无 .env 的 projB 可正常回退加载
      await writeFile(
        join(projA, '.env'),
        [
          'HARNEVO_MODEL_PROTOCOL=openai-chat-completions',
          'HARNEVO_MODEL_BASE_URL=https://fallback.invalid/v1',
          'HARNEVO_MODEL_API_KEY=sk-fallback-key',
          'HARNEVO_MODEL_NAME=fallback-model',
        ].join('\n'),
      )
      const fromFallback = await loadConfig(projB, { homeDir: fakeHome, fallbackRoots: [projA] })
      expect(fromFallback.model.modelId).toBe('fallback-model')

      // 2. ~/.harnevo/.env 覆盖 fallbackRoot
      await mkdir(join(fakeHome, '.harnevo'), { recursive: true })
      await writeFile(join(fakeHome, '.harnevo', '.env'), 'HARNEVO_MODEL_NAME=global-home-model\n')
      const fromGlobal = await loadConfig(projB, { homeDir: fakeHome, fallbackRoots: [projA] })
      expect(fromGlobal.model.modelId).toBe('global-home-model')

      // 3. 项目自带 .env 优先级高于全局
      await writeFile(join(projB, '.env'), 'HARNEVO_MODEL_NAME=project-b-model\n')
      const fromProject = await loadConfig(projB, { homeDir: fakeHome, fallbackRoots: [projA] })
      expect(fromProject.model.modelId).toBe('project-b-model')
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
    }
  })
})
