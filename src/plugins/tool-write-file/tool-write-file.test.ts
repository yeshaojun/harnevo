/**
 * `tool-write-file` 行为测试：覆盖创建/覆写、自动建父目录、防越界/敏感文件及封堵符号链接目录写入逃逸。
 */

import { Context } from 'cordis'
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ToolRegistry } from '../tool-registry/index.js'
import { createWriteFilePlugin } from './index.js'

describe('plugins/tool-write-file', () => {
  let rootDir: string
  let outsideDir: string

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'harnevo-write-'))
    outsideDir = await mkdtemp(join(tmpdir(), 'harnevo-write-out-'))
    await mkdir(join(rootDir, 'existing-dir'))
    await symlink(outsideDir, join(rootDir, 'escape-dir'))
  })

  afterEach(async () => {
    await rm(rootDir, { recursive: true, force: true })
    await rm(outsideDir, { recursive: true, force: true })
  })

  it('creates and overwrites files safely while blocking traversal, sensitive paths, and symlink-dir escapes', async () => {
    const ctx = new Context()
    const registryFiber = ctx.use(ToolRegistry)
    const registry = await registryFiber
    const writeFiber = ctx.use(createWriteFilePlugin({ workspaceRoot: rootDir, maxWriteBytes: 128 }))
    await writeFiber

    try {
      expect(registry.isConcurrencySafe({ id: 'w0', name: 'write_file', arguments: { path: 'a.txt', content: 'hi' } })).toBe(false)

      // 自动创建嵌套父目录并写入
      const created = await registry.execute(
        { id: 'w1', name: 'write_file', arguments: { path: 'nested/sub/note.txt', content: 'line1\nline2' } },
        new AbortController().signal,
        4096,
      )
      expect(created.status).toBe('success')
      expect(created.output).toContain('created')
      expect(await readFile(join(rootDir, 'nested/sub/note.txt'), 'utf8')).toBe('line1\nline2')

      // 覆写已有文件（原子 rename）
      const overwritten = await registry.execute(
        { id: 'w2', name: 'write_file', arguments: { path: 'nested/sub/note.txt', content: 'updated' } },
        new AbortController().signal,
        4096,
      )
      expect(overwritten.status).toBe('success')
      expect(overwritten.output).toContain('overwritten')
      expect(await readFile(join(rootDir, 'nested/sub/note.txt'), 'utf8')).toBe('updated')

      // 分块追加（append: true）与追加后总大小超限保护
      const appended = await registry.execute(
        { id: 'w2b', name: 'write_file', arguments: { path: 'nested/sub/note.txt', content: '\npart2', append: true } },
        new AbortController().signal,
        4096,
      )
      expect(appended.status).toBe('success')
      expect(appended.output).toContain('appended')
      expect(await readFile(join(rootDir, 'nested/sub/note.txt'), 'utf8')).toBe('updated\npart2')

      const appendOverflow = await registry.execute(
        { id: 'w2c', name: 'write_file', arguments: { path: 'nested/sub/note.txt', content: 'z'.repeat(120), append: true } },
        new AbortController().signal,
        4096,
      )
      expect(appendOverflow.status).toBe('error')
      expect(appendOverflow.output).toContain('content_too_large')

      // 严防通过符号链接目录写入尚不存在的新文件（关键安全边界）
      const symEscape = await registry.execute(
        { id: 'w3', name: 'write_file', arguments: { path: 'escape-dir/sub/pwn.txt', content: 'nope' } },
        new AbortController().signal,
        4096,
      )
      expect(symEscape).toEqual({ callId: 'w3', status: 'error', output: 'path_denied' })

      // 禁止写入敏感路径、目录、绝对路径和超限内容
      for (const badPath of ['.env', '.git/config', '../outside.txt', '/tmp/abs.txt', 'keys/id_rsa', 'cert.pem']) {
        const res = await registry.execute(
          { id: 'w4', name: 'write_file', arguments: { path: badPath, content: 'x' } },
          new AbortController().signal,
          4096,
        )
        expect(res).toEqual({ callId: 'w4', status: 'error', output: 'path_denied' })
      }

      const dirWrite = await registry.execute(
        { id: 'w5', name: 'write_file', arguments: { path: 'existing-dir', content: 'x' } },
        new AbortController().signal,
        4096,
      )
      expect(dirWrite).toEqual({ callId: 'w5', status: 'error', output: 'is_a_directory' })

      const tooLarge = await registry.execute(
        { id: 'w6', name: 'write_file', arguments: { path: 'big.txt', content: 'a'.repeat(200) } },
        new AbortController().signal,
        4096,
      )
      expect(tooLarge.status).toBe('error')
      expect(tooLarge.output).toContain('content_too_large')
    } finally {
      await registryFiber.dispose()
    }
  })
})
