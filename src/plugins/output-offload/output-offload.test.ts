/**
 * `output-offload` 行为契约测试：
 * 验证头 35% + 尾 65% UTF-8 安全截断保住尾部错误堆栈、脱敏落盘 runs/artifacts、
 * 首次大输出后自动激活 deferred 工具 `read_artifact` 并支持分页/关键词检索，以及路径穿越防护。
 */

import { Context } from 'cordis'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createTextRedactor } from '../redaction/index.js'
import { ToolRegistry } from '../tool-registry/index.js'
import {
  createOutputOffloadPlugin,
  truncateHeadTailUtf8,
  type OutputOffloadEvent,
} from './index.js'

describe('plugins/output-offload · head-tail truncation & deferred artifact retrieval', () => {
  let tmpRoot: string

  beforeEach(async () => {
    tmpRoot = await mkdtemp(join(tmpdir(), 'harnevo-offload-'))
  })

  afterEach(async () => {
    await rm(tmpRoot, { recursive: true, force: true })
  })

  it('preserves head context and tail stack trace within strict UTF-8 byte budget without replacement chars', () => {
    const header = 'START_HEADER: vitest run started\n'
    const middle = Array.from({ length: 400 }, (_, i) => `日志行-${i + 1}: 常规调试输出 padding-data-中文测试内容`).join('\n')
    const tail = '\nFAIL src/billing.test.ts\nAssertionError: expected 42 to equal 99\nFATAL_TAIL_MARKER_XYZ'
    const full = `${header}${middle}${tail}`

    const maxBytes = 1200
    const res = truncateHeadTailUtf8(full, maxBytes, { artifactId: 'bash-abc12345' })

    expect(res.truncated).toBe(true)
    expect(Buffer.byteLength(res.output, 'utf8')).toBeLessThanOrEqual(maxBytes)
    expect(res.output).not.toContain('\uFFFD')
    expect(res.output).toContain('START_HEADER')
    expect(res.output).toContain('FATAL_TAIL_MARKER_XYZ')
    expect(res.output).toContain('read_artifact(artifactId="bash-abc12345"')
  })

  it('keeps read_artifact deferred until large output occurs, redacts persisted artifact, and supports paginated + query lookup', async () => {
    const artifactsDir = join(tmpRoot, 'runs', 'artifacts')
    const events: OutputOffloadEvent[] = []
    const secret = 'sk-offload-secret-token-99999'

    const root = new Context()
    const registryFiber = root.use(ToolRegistry, { redactText: createTextRedactor([secret]) })
    const offloadFiber = root.use(createOutputOffloadPlugin({
      artifactsDirectory: artifactsDir,
      onOffload: (ev) => events.push(ev),
    }))
    const registry = await registryFiber
    await offloadFiber

    try {
      // 1. 注册一个会吐出大日志的工具
      const bigLogLines = [
        'LINE_1: boot sequence ok',
        ...Array.from({ length: 260 }, (_, idx) => `LINE_${idx + 2}: verbose progress item=${idx} ${'x'.repeat(60)}`),
        `LINE_262: leaked secret=${secret}`,
        'LINE_263: CRITICAL_NEEDLE_LINE_999 failed at module payments',
        ...Array.from({ length: 120 }, (_, idx) => `LINE_${idx + 264}: trailing log ${'y'.repeat(50)}`),
        'FINAL_TAIL_ERROR: Exit code 1 (3 tests failed)',
      ]
      registry.register({
        definition: { name: 'noisy_cmd', description: 'emit big output', inputSchema: { type: 'object' } },
        sideEffect: 'read_only',
        idempotent: true,
        async execute() {
          return { status: 'error', output: bigLogLines.join('\n') }
        },
      })

      // 平时 read_artifact 为 deferred，不进入 definitions（0 Token 占用）
      expect(registry.definitions.map(d => d.name)).toEqual(['noisy_cmd'])

      // 2. 触发一次超限输出（maxOutputBytes = 2048）
      const result = await registry.execute(
        { id: 'call-1', name: 'noisy_cmd', arguments: {} },
        new AbortController().signal,
        2048,
      )

      expect(result.status).toBe('error')
      expect(Buffer.byteLength(result.output, 'utf8')).toBeLessThanOrEqual(2048)
      expect(result.output).toContain('LINE_1: boot sequence ok')
      expect(result.output).toContain('FINAL_TAIL_ERROR: Exit code 1')
      expect(result.output).not.toContain(secret)
      expect(events).toHaveLength(1)
      expect(events[0]?.persisted).toBe(true)
      const artifactId = events[0]!.artifactId!

      // 首次卸载后自动激活 read_artifact
      expect(registry.definitions.map(d => d.name)).toContain('read_artifact')

      // 落盘内容必须已脱敏
      const onDisk = await readFile(join(artifactsDir, `${artifactId}.txt`), 'utf8')
      expect(onDisk).not.toContain(secret)
      expect(onDisk).toContain('[REDACTED]')

      // 3. 通过 read_artifact 关键词检索中间被省略的关键行
      const queryRes = await registry.execute(
        { id: 'call-2', name: 'read_artifact', arguments: { artifactId, query: 'CRITICAL_NEEDLE_LINE_999' } },
        new AbortController().signal,
        4096,
      )
      expect(queryRes.status).toBe('success')
      expect(queryRes.output).toContain('matchedLines=1')
      expect(queryRes.output).toContain('CRITICAL_NEEDLE_LINE_999')

      // 4. 分页读取校验
      const pageRes = await registry.execute(
        { id: 'call-3', name: 'read_artifact', arguments: { artifactId, offset: 262, limit: 3 } },
        new AbortController().signal,
        4096,
      )
      expect(pageRes.status).toBe('success')
      expect(pageRes.output).toContain('262 | LINE_262: leaked secret=[REDACTED]')
      expect(pageRes.output).toContain('263 | LINE_263: CRITICAL_NEEDLE_LINE_999')

      // 5. 严防路径穿越读取 runs/ 下其他文件
      await writeFile(join(tmpRoot, 'runs', 'secret-trace.jsonl'), '{"secret":true}\n')
      const traversalRes = await registry.execute(
        { id: 'call-4', name: 'read_artifact', arguments: { artifactId: '../secret-trace.jsonl' } },
        new AbortController().signal,
        4096,
      )
      expect(traversalRes.status).toBe('error')
      expect(traversalRes.output).toContain('invalid_arguments')
    } finally {
      await offloadFiber.dispose()
      await registryFiber.dispose()
    }
  })
})
