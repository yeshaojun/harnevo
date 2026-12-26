/**
 * `tool-edit-file` 行为测试：覆盖 4 级渐进容错匹配、保留原文件 CRLF 风格、唯一性底线、replaceAll 及安全拦截。
 */

import { Context } from 'cordis'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ToolRegistry } from '../tool-registry/index.js'
import { applyFuzzyEdit, createEditFilePlugin } from './index.js'

describe('plugins/tool-edit-file · 4-level fuzzy matching engine', () => {
  it('matches Level 1 (exact), Level 2 (CRLF/LF), Level 3 (edge blank lines), and Level 4 (indent tolerance)', () => {
    // Level 1: 精确匹配
    const l1 = applyFuzzyEdit('const a = 1\nconst b = 2\n', 'const a = 1', 'const a = 42')
    expect(l1).toMatchObject({ ok: true, matchLevel: 1, replacements: 1 })
    if (l1.ok) expect(l1.updatedText).toBe('const a = 42\nconst b = 2\n')

    // Level 2: 原文件为 CRLF，模型传入 LF，匹配成功且保留原文件 CRLF 风格
    const l2 = applyFuzzyEdit('line1\r\nline2\r\nline3\r\n', 'line1\nline2', 'line1\nline2_edited')
    expect(l2).toMatchObject({ ok: true, matchLevel: 2, replacements: 1 })
    if (l2.ok) expect(l2.updatedText).toBe('line1\r\nline2_edited\r\nline3\r\n')

    // Level 3: 模型在 oldText 首尾多传空行
    const l3 = applyFuzzyEdit('alpha\nbeta\ngamma\n', '\n\nbeta\n\n', 'BETA')
    expect(l3).toMatchObject({ ok: true, matchLevel: 3, replacements: 1 })
    if (l3.ok) expect(l3.updatedText).toBe('alpha\nBETA\ngamma\n')

    // Level 4: 模型少敲缩进空格，逐行去空白容错命中并自动对齐原始缩进，且保留内部嵌套缩进层次！
    const indentedSource = 'function demo() {\n    if (ok) {\n      const x = 1\n      return x\n    }\n}\n'
    const l4 = applyFuzzyEdit(
      indentedSource,
      'if (ok) {\n  const x = 1\n  return x\n}',
      'if (ok) {\n  const x = 99\n  return x + 1\n}',
    )
    expect(l4).toMatchObject({ ok: true, matchLevel: 4, replacements: 1 })
    if (l4.ok) {
      expect(l4.updatedText).toBe('function demo() {\n    if (ok) {\n      const x = 99\n      return x + 1\n    }\n}\n')
    }

    // 行号前缀幻觉吸收：模型误抄 `read_file` 的 `2 | ` 前缀也能精准命中并替换
    const lineNoRes = applyFuzzyEdit(
      'const a = 1\nconst b = 2\nconst c = 3\n',
      ' 2 | const b = 2\n 3 | const c = 3',
      ' 2 | const b = 20\n 3 | const c = 30',
    )
    expect(lineNoRes).toMatchObject({ ok: true, strippedLineNumbers: true, replacements: 1 })
    if (lineNoRes.ok) {
      expect(lineNoRes.updatedText).toBe('const a = 1\nconst b = 20\nconst c = 30\n')
    }
  })

  it('enforces uniqueness floor by rejecting ambiguous multiple matches unless replaceAll is explicitly true', () => {
    const src = 'const a = foo()\nconst b = foo()\n'
    const rejected = applyFuzzyEdit(src, 'foo()', 'bar()', false)
    expect(rejected).toEqual({ ok: false, code: 'multiple_matches', count: 2, lines: [1, 2] })

    const all = applyFuzzyEdit(src, 'foo()', 'bar()', true)
    expect(all).toMatchObject({ ok: true, matchLevel: 1, replacements: 2 })
    if (all.ok) expect(all.updatedText).toBe('const a = bar()\nconst b = bar()\n')
  })
})

describe('plugins/tool-edit-file · ToolRegistry integration', () => {
  let rootDir: string

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'harnevo-edit-'))
    await writeFile(join(rootDir, 'demo.ts'), 'export function add(a: number, b: number) {\n  return a + b\n}\n')
    await writeFile(join(rootDir, 'dup.ts'), 'log("x")\nlog("x")\n')
    await writeFile(join(rootDir, 'bin.dat'), Buffer.from([0x01, 0x00, 0x02]))
  })

  afterEach(async () => {
    await rm(rootDir, { recursive: true, force: true })
  })

  it('applies edits through ToolRegistry, blocks ambiguous edits, and enforces workspace guards', async () => {
    const ctx = new Context()
    const registryFiber = ctx.use(ToolRegistry)
    const registry = await registryFiber
    const editFiber = ctx.use(createEditFilePlugin({ workspaceRoot: rootDir }))
    await editFiber

    try {
      expect(registry.isConcurrencySafe({
        id: 'e0', name: 'edit_file', arguments: { path: 'demo.ts', oldText: 'a + b', newText: 'a - b' },
      })).toBe(false)

      // 容错编辑（省略缩进）成功并输出预览
      const edited = await registry.execute(
        { id: 'e1', name: 'edit_file', arguments: { path: 'demo.ts', oldText: 'return a + b', newText: 'return a + b + 1' } },
        new AbortController().signal,
        4096,
      )
      expect(edited.status).toBe('success')
      expect(edited.output).toContain('matchLevel=L1')
      expect(await readFile(join(rootDir, 'demo.ts'), 'utf8')).toContain('  return a + b + 1')

      // 多处命中且未开 replaceAll 必须报错且不修改磁盘文件
      const ambiguous = await registry.execute(
        { id: 'e2', name: 'edit_file', arguments: { path: 'dup.ts', oldText: 'log("x")', newText: 'log("y")' } },
        new AbortController().signal,
        4096,
      )
      expect(ambiguous.status).toBe('error')
      expect(ambiguous.output).toContain('multiple_matches')
      expect(await readFile(join(rootDir, 'dup.ts'), 'utf8')).toBe('log("x")\nlog("x")\n')

      // 未命中返回明确自愈提示
      const missing = await registry.execute(
        { id: 'e3', name: 'edit_file', arguments: { path: 'demo.ts', oldText: 'nonexistent', newText: 'x' } },
        new AbortController().signal,
        4096,
      )
      expect(missing.status).toBe('error')
      expect(missing.output).toContain('edit_target_not_found')

      // 二进制文件与敏感路径拦截
      const binRes = await registry.execute(
        { id: 'e4', name: 'edit_file', arguments: { path: 'bin.dat', oldText: 'a', newText: 'b' } },
        new AbortController().signal,
        4096,
      )
      expect(binRes).toEqual({ callId: 'e4', status: 'error', output: 'binary_file_denied' })

      const envRes = await registry.execute(
        { id: 'e5', name: 'edit_file', arguments: { path: '.env', oldText: 'a', newText: 'b' } },
        new AbortController().signal,
        4096,
      )
      expect(envRes).toEqual({ callId: 'e5', status: 'error', output: 'path_denied' })

      // 多处原子编辑（edits 数组）：全部成功一次原子落盘；任意一处失败整文件零改动
      await writeFile(join(rootDir, 'multi.ts'), 'const a = 1\nconst b = 2\nconst c = 3\n')
      const batchFail = await registry.execute(
        {
          id: 'e6',
          name: 'edit_file',
          arguments: {
            path: 'multi.ts',
            edits: [
              { oldText: 'const a = 1', newText: 'const a = 10' },
              { oldText: 'const missing = 999', newText: 'const missing = 0' },
            ],
          },
        },
        new AbortController().signal,
        4096,
      )
      expect(batchFail.status).toBe('error')
      expect(batchFail.output).toContain('edit[1] edit_target_not_found')
      expect(await readFile(join(rootDir, 'multi.ts'), 'utf8')).toBe('const a = 1\nconst b = 2\nconst c = 3\n')

      const batchOk = await registry.execute(
        {
          id: 'e7',
          name: 'edit_file',
          arguments: {
            path: 'multi.ts',
            edits: [
              { oldText: 'const a = 1', newText: 'const a = 10' },
              { oldText: 'const c = 3', newText: 'const c = 30' },
            ],
          },
        },
        new AbortController().signal,
        4096,
      )
      expect(batchOk.status).toBe('success')
      expect(batchOk.output).toContain('edits=2')
      expect(await readFile(join(rootDir, 'multi.ts'), 'utf8')).toBe('const a = 10\nconst b = 2\nconst c = 30\n')
    } finally {
      await registryFiber.dispose()
    }
  })
})
