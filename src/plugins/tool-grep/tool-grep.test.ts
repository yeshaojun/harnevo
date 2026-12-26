/**
 * `tool-grep` 行为测试：覆盖字面/正则搜索、大小写、glob 过滤、非法正则、二进制/敏感文件跳过与脱敏。
 */

import { Context } from 'cordis'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createTextRedactor } from '../redaction/index.js'
import { ToolRegistry } from '../tool-registry/index.js'
import { createGrepPlugin } from './index.js'

describe('plugins/tool-grep', () => {
  let rootDir: string

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'harnevo-grep-'))
    await mkdir(join(rootDir, 'src'), { recursive: true })
    await mkdir(join(rootDir, 'dist'), { recursive: true })
    await writeFile(join(rootDir, 'README.md'), 'Harnevo Agent Harness\nsecret=sk-grep-hidden-token-999\n')
    await writeFile(join(rootDir, 'src', 'app.ts'), 'export function runLoop() {\n  return "HARNEVO_READY"\n}\n')
    await writeFile(join(rootDir, 'dist', 'app.js'), 'HARNEVO_READY compiled artifact\n')
    await writeFile(join(rootDir, '.env'), 'HARNEVO_READY=from-env\n')
    await writeFile(join(rootDir, 'binary.dat'), Buffer.from([0x48, 0x41, 0x00, 0x52]))
  })

  afterEach(async () => {
    await rm(rootDir, { recursive: true, force: true })
  })

  it('searches literal and regex matches safely with glob filtering and redaction', async () => {
    const ctx = new Context()
    const registryFiber = ctx.use(ToolRegistry, { redactText: createTextRedactor(['sk-grep-hidden-token-999']) })
    const registry = await registryFiber
    const grepFiber = ctx.use(createGrepPlugin({ workspaceRoot: rootDir }))
    await grepFiber

    try {
      expect(registry.isConcurrencySafe({ id: 'q0', name: 'grep', arguments: { pattern: 'runLoop' } })).toBe(true)

      // 字面不区分大小写检索，跳过 .env 与默认构建产物 dist/，且 path: "" 归一化为根目录
      const lit = await registry.execute(
        { id: 'q1', name: 'grep', arguments: { pattern: 'harnevo', path: '', caseSensitive: false } },
        new AbortController().signal,
        4096,
      )
      expect(lit.status).toBe('success')
      expect(lit.output).toContain('README.md:1: Harnevo Agent Harness')
      expect(lit.output).toContain('src/app.ts:2:   return "HARNEVO_READY"')
      expect(lit.output).not.toContain('.env')
      expect(lit.output).not.toContain('dist/app.js')

      // glob 过滤只看 *.ts + 正则模式
      const reg = await registry.execute(
        { id: 'q2', name: 'grep', arguments: { pattern: 'function\\s+\\w+\\(', regex: true, glob: '*.ts' } },
        new AbortController().signal,
        4096,
      )
      expect(reg.status).toBe('success')
      expect(reg.output).toBe('src/app.ts:1: export function runLoop() {')

      // 非法正则返回明确错误码
      const badRe = await registry.execute(
        { id: 'q3', name: 'grep', arguments: { pattern: '[unclosed', regex: true } },
        new AbortController().signal,
        4096,
      )
      expect(badRe).toEqual({ callId: 'q3', status: 'error', output: 'invalid_regex' })

      // 命中行含敏感凭证时由脱敏器隐藏
      const secretHit = await registry.execute(
        { id: 'q4', name: 'grep', arguments: { pattern: 'secret=' } },
        new AbortController().signal,
        4096,
      )
      expect(secretHit.status).toBe('success')
      expect(secretHit.output).not.toContain('sk-grep-hidden-token-999')
      expect(secretHit.output).toContain('[REDACTED]')

      // 字面模式下包含正则元字符且 0 命中时，返回可操作的纠偏提示
      const regexHint = await registry.execute(
        { id: 'q5', name: 'grep', arguments: { pattern: 'Harnevo|runLoop' } },
        new AbortController().signal,
        4096,
      )
      expect(regexHint.status).toBe('success')
      expect(regexHint.output).toContain('regex=true')
    } finally {
      await registryFiber.dispose()
    }
  })
})
