/**
 * `tool-list-dir` 行为测试：验证一级目录/文件清晰列举、空路径归一化、构建产物默认省略、
 * 隐藏/敏感/符号链接跳过与越界拦截。
 */

import { Context } from 'cordis'
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ToolRegistry } from '../tool-registry/index.js'
import { createListDirPlugin } from './index.js'

describe('plugins/tool-list-dir', () => {
  let rootDir: string
  let outsideDir: string

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'harnevo-listdir-'))
    outsideDir = await mkdtemp(join(tmpdir(), 'harnevo-listdir-out-'))
    await mkdir(join(rootDir, 'src'))
    await mkdir(join(rootDir, 'docs'))
    await mkdir(join(rootDir, 'dist'))
    await mkdir(join(rootDir, '.git'))
    await mkdir(join(rootDir, 'node_modules'))
    await writeFile(join(rootDir, 'README.md'), 'hello world')
    await writeFile(join(rootDir, '.env'), 'SECRET=1')
    await writeFile(join(rootDir, 'secret.pem'), 'private')
    await symlink(outsideDir, join(rootDir, 'escape-link'))
  })

  afterEach(async () => {
    await rm(rootDir, { recursive: true, force: true })
    await rm(outsideDir, { recursive: true, force: true })
  })

  it('lists dirs and files cleanly in one step while omitting dist, hidden, sensitive and symlink entries', async () => {
    const ctx = new Context()
    const registryFiber = ctx.use(ToolRegistry)
    const registry = await registryFiber
    const listFiber = ctx.use(createListDirPlugin({ workspaceRoot: rootDir }))
    await listFiber

    try {
      expect(registry.isConcurrencySafe({ id: 'l0', name: 'list_dir', arguments: {} })).toBe(true)

      // 省略 path 与 path: "" 均列出根目录
      const res = await registry.execute({ id: 'l1', name: 'list_dir', arguments: {} }, new AbortController().signal, 4096)
      expect(res.status).toBe('success')
      expect(res.output).toContain('docs/')
      expect(res.output).toContain('src/')
      expect(res.output).toContain('README.md')
      expect(res.output).toContain('1 build/cache dir(s)')
      expect(res.output).not.toContain('.git')
      expect(res.output).not.toContain('.env')
      expect(res.output).not.toContain('secret.pem')
      expect(res.output).not.toContain('node_modules')
      expect(res.output).not.toContain('escape-link')

      const emptyPathRes = await registry.execute({ id: 'l2', name: 'list_dir', arguments: { path: '' } }, new AbortController().signal, 4096)
      expect(emptyPathRes.status).toBe('success')
      expect(emptyPathRes.output).toContain('src/')

      // 禁止越界与读取文件作为目录
      const denied = await registry.execute({ id: 'l3', name: 'list_dir', arguments: { path: '../' } }, new AbortController().signal, 4096)
      expect(denied).toEqual({ callId: 'l3', status: 'error', output: 'path_denied' })

      const notDir = await registry.execute({ id: 'l4', name: 'list_dir', arguments: { path: 'README.md' } }, new AbortController().signal, 4096)
      expect(notDir).toEqual({ callId: 'l4', status: 'error', output: 'not_a_directory' })
    } finally {
      await registryFiber.dispose()
    }
  })
})
