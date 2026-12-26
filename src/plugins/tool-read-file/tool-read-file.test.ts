/**
 * `tool-read-file` 独立插件行为测试：验证挂载至 ToolRegistry 后的正常读取、安全边界拦截与卸载自动回收。
 */

import { Context } from 'cordis'
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createTextRedactor } from '../redaction/index.js'
import { ToolRegistry } from '../tool-registry/index.js'
import { createReadFilePlugin } from './index.js'

describe('plugins/tool-read-file', () => {
  let rootDir: string

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'harnevo-read-file-'))
    await writeFile(join(rootDir, 'README.md'), 'Hello Harnevo\nAPI_KEY="top-secret"\n')
    await writeFile(join(rootDir, '.env'), 'SECRET=never')
    await writeFile(join(rootDir, 'binary.bin'), Buffer.from([0x41, 0x00, 0x42]))
    await mkdir(join(rootDir, 'subdir'))
  })

  afterEach(async () => {
    await rm(rootDir, { recursive: true, force: true })
  })

  it('registers into ToolRegistry, enforces path/binary/argument guards, and unregisters on dispose', async () => {
    const ctx = new Context()
    const registryFiber = ctx.use(ToolRegistry, { redactText: createTextRedactor(['top-secret']) })
    const registry = await registryFiber
    const pluginFiber = ctx.use(createReadFilePlugin({ workspaceRoot: rootDir }))
    await pluginFiber

    expect(registry.definitions.map(d => d.name)).toEqual(['read_file'])
    expect(registry.get('read_file')).toMatchObject({
      name: 'read_file',
      source: 'builtin',
      sideEffect: 'read_only',
      idempotent: true,
      active: true,
    })
    expect(registry.isConcurrencySafe({ id: 'c0', name: 'read_file', arguments: { path: 'README.md' } })).toBe(true)

    // 正常读取（带行号）+ 脱敏
    const ok = await registry.execute({ id: 'c1', name: 'read_file', arguments: { path: 'README.md' } }, new AbortController().signal, 4096)
    expect(ok.status).toBe('success')
    expect(ok.output).toContain('1 | Hello Harnevo')
    expect(ok.output).not.toContain('top-secret')

    // 支持 offset / limit 分页读取与续读提示、越界 EOF 与空文件
    await writeFile(join(rootDir, 'multi.txt'), ['L1', 'L2', 'L3', 'L4', 'L5'].join('\n') + '\n')
    await writeFile(join(rootDir, 'empty.txt'), '')
    const page1 = await registry.execute({ id: 'p1', name: 'read_file', arguments: { path: 'multi.txt', offset: 2, limit: 2 } }, new AbortController().signal, 4096)
    expect(page1.status).toBe('success')
    expect(page1.output).toContain('2 | L2\n3 | L3')
    expect(page1.output).toContain('pass offset=4 to continue')

    const pastEof = await registry.execute({ id: 'p2', name: 'read_file', arguments: { path: 'multi.txt', offset: 99 } }, new AbortController().signal, 4096)
    expect(pastEof.status).toBe('success')
    expect(pastEof.output).toContain('EOF: file has 5 lines')

    const emptyRes = await registry.execute({ id: 'p3', name: 'read_file', arguments: { path: 'empty.txt' } }, new AbortController().signal, 4096)
    expect(emptyRes).toEqual({ callId: 'p3', status: 'success', output: '[empty file]' })

    // 校验参数非法（多余字段）
    const badArgs = await registry.execute({ id: 'c2', name: 'read_file', arguments: { path: 'README.md', extra: 1 } }, new AbortController().signal, 4096)
    expect(badArgs).toEqual({ callId: 'c2', status: 'error', output: 'invalid_arguments' })

    // 禁止敏感路径、越界、目录与二进制文件
    for (const denied of ['.env', '../outside.txt', '/etc/passwd', 'id_rsa']) {
      const res = await registry.execute({ id: 'deny', name: 'read_file', arguments: { path: denied } }, new AbortController().signal, 4096)
      expect(res.status).toBe('error')
      expect(res.output).toBe('path_denied')
    }

    const dirRes = await registry.execute({ id: 'c3', name: 'read_file', arguments: { path: 'subdir' } }, new AbortController().signal, 4096)
    expect(dirRes).toEqual({ callId: 'c3', status: 'error', output: 'not_regular_file' })

    const binRes = await registry.execute({ id: 'c4', name: 'read_file', arguments: { path: 'binary.bin' } }, new AbortController().signal, 4096)
    expect(binRes).toEqual({ callId: 'c4', status: 'error', output: 'binary_file_denied' })

    // 符号链接防逃逸
    const outsideDir = await mkdtemp(join(tmpdir(), 'harnevo-outside-'))
    try {
      await writeFile(join(outsideDir, 'leak.txt'), 'secret-outside')
      await symlink(join(outsideDir, 'leak.txt'), join(rootDir, 'escape.txt'))
      const symRes = await registry.execute({ id: 'c5', name: 'read_file', arguments: { path: 'escape.txt' } }, new AbortController().signal, 4096)
      expect(symRes).toEqual({ callId: 'c5', status: 'error', output: 'path_denied' })
    } finally {
      await rm(outsideDir, { recursive: true, force: true })
    }

    // 卸载插件后自动反注册
    await pluginFiber.dispose()
    expect(registry.definitions).toEqual([])
    const afterDispose = await registry.execute({ id: 'c6', name: 'read_file', arguments: { path: 'README.md' } }, new AbortController().signal, 4096)
    expect(afterDispose).toEqual({ callId: 'c6', status: 'error', output: 'unknown_tool' })

    await registryFiber.dispose()
  })

  it('streams past the old 64 KiB boundary to read deep offsets in large files and truncates ultra-long single lines', async () => {
    const ctx = new Context()
    const registryFiber = ctx.use(ToolRegistry)
    const registry = await registryFiber
    const pluginFiber = ctx.use(createReadFilePlugin({ workspaceRoot: rootDir }))
    await pluginFiber

    try {
      // 构造 >150 KiB 的 2500 行大文件，验证能够准确读取第 2400 行（远超 64 KiB 字节偏移）
      const bigLines = Array.from({ length: 2500 }, (_, i) => `LINE_${String(i + 1).padStart(4, '0')}_PAYLOAD_${'x'.repeat(55)}`)
      await writeFile(join(rootDir, 'large.ts'), bigLines.join('\n') + '\n')

      const deep = await registry.execute(
        { id: 'big-1', name: 'read_file', arguments: { path: 'large.ts', offset: 2400, limit: 5 } },
        new AbortController().signal,
        8192,
      )
      expect(deep.status).toBe('success')
      expect(deep.output).toContain('2400 | LINE_2400_PAYLOAD_')
      expect(deep.output).toContain('2404 | LINE_2404_PAYLOAD_')
      expect(deep.output).toContain('pass offset=2405 to continue')

      // 超长单行应被单行截断，不挤掉后续正常行
      await writeFile(join(rootDir, 'minified.js'), `${'a'.repeat(3000)}\nSECOND_LINE_VISIBLE\n`)
      const minRes = await registry.execute(
        { id: 'min-1', name: 'read_file', arguments: { path: 'minified.js', offset: 1, limit: 10 } },
        new AbortController().signal,
        4096,
      )
      expect(minRes.status).toBe('success')
      expect(minRes.output).toContain('[line truncated:')
      expect(minRes.output).toContain('2 | SECOND_LINE_VISIBLE')
    } finally {
      await registryFiber.dispose()
    }
  })
})
