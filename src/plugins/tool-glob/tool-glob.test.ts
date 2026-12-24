/**
 * `tool-glob` 行为测试：覆盖模式匹配、子目录限定、结果上限截断及隐藏/敏感/软链剪枝。
 */

import { Context } from 'cordis'
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ToolRegistry } from '../tool-registry/index.js'
import { createGlobPlugin } from './index.js'

describe('plugins/tool-glob', () => {
  let rootDir: string

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'harnevo-glob-'))
    await mkdir(join(rootDir, 'src', 'utils'), { recursive: true })
    await mkdir(join(rootDir, 'dist', 'cli'), { recursive: true })
    await mkdir(join(rootDir, 'node_modules', 'pkg'), { recursive: true })
    await mkdir(join(rootDir, '.git'), { recursive: true })
    await mkdir(join(rootDir, 'runs'), { recursive: true })
    await writeFile(join(rootDir, 'README.md'), 'doc')
    await writeFile(join(rootDir, 'src', 'index.ts'), 'export {}')
    await writeFile(join(rootDir, 'src', 'utils', 'helper.ts'), 'export {}')
    await writeFile(join(rootDir, 'dist', 'cli', 'index.js'), 'compiled')
    await writeFile(join(rootDir, 'src', 'secret.pem'), 'private')
    await writeFile(join(rootDir, 'node_modules', 'pkg', 'dep.ts'), 'ignore')
    await writeFile(join(rootDir, '.git', 'HEAD'), 'ignore')
    await writeFile(join(rootDir, 'runs', 'trace.jsonl'), 'ignore')
  })

  afterEach(async () => {
    await rm(rootDir, { recursive: true, force: true })
  })

  it('matches files safely while pruning hidden, sensitive, ignored dirs and symlinks', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'harnevo-glob-out-'))
    await writeFile(join(outside, 'escape.ts'), 'outside')
    await symlink(join(outside, 'escape.ts'), join(rootDir, 'src', 'link.ts'))

    const ctx = new Context()
    const registryFiber = ctx.use(ToolRegistry)
    const registry = await registryFiber
    const globFiber = ctx.use(createGlobPlugin({ workspaceRoot: rootDir }))
    await globFiber

    try {
      expect(registry.isConcurrencySafe({ id: 'g0', name: 'glob', arguments: { pattern: '**/*.ts' } })).toBe(true)

      const tsRes = await registry.execute({ id: 'g1', name: 'glob', arguments: { pattern: '**/*.ts' } }, new AbortController().signal, 4096)
      expect(tsRes.status).toBe('success')
      expect(tsRes.output.split('\n')).toEqual(['src/index.ts', 'src/utils/helper.ts'])

      // 支持 {ts,md} 备选扩展，且绝不泄露 .pem / .git / node_modules / runs / 符号链接
      const allRes = await registry.execute({ id: 'g2', name: 'glob', arguments: { pattern: '**/*.{ts,md,pem}' } }, new AbortController().signal, 4096)
      expect(allRes.output.split('\n')).toEqual(['README.md', 'src/index.ts', 'src/utils/helper.ts'])

      // 回归：glob("**/*") 默认跳过 dist/ 构建产物，且 dir: "" 归一化为根目录
      const allFiles = await registry.execute({ id: 'g2b', name: 'glob', arguments: { pattern: '**/*', dir: '' } }, new AbortController().signal, 4096)
      expect(allFiles.status).toBe('success')
      expect(allFiles.output).not.toContain('dist/cli/index.js')
      expect(allFiles.output.split('\n')).toEqual(['README.md', 'src/index.ts', 'src/utils/helper.ts'])

      // 支持 dir 子目录与 limit 截断
      const limited = await registry.execute({ id: 'g3', name: 'glob', arguments: { pattern: '**/*.ts', dir: 'src', limit: 1 } }, new AbortController().signal, 4096)
      expect(limited.output).toContain('src/index.ts')
      expect(limited.output).toContain('truncated: showing first 1 matches')

      // 禁止越界 dir
      const denied = await registry.execute({ id: 'g4', name: 'glob', arguments: { pattern: '*', dir: '../' } }, new AbortController().signal, 4096)
      expect(denied).toEqual({ callId: 'g4', status: 'error', output: 'path_denied' })

      // 卸载自动反注册
      await globFiber.dispose()
      expect(registry.has('glob')).toBe(false)
    } finally {
      await registryFiber.dispose()
      await rm(outside, { recursive: true, force: true })
    }
  })
})
