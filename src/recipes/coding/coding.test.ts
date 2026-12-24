/**
 * `recipes/coding` 端到端闭环行为测试（隔离 HTTP 替身，绝不访问本机 .env 或真实模型）。
 * 验证黄金 6 原语协同：glob 发现 -> read_file 读取 -> edit_file 局部修改 -> bash 验证 -> 最终回答，
 * 以及高危命令拦截中间件生效。
 */

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReadonlyRuntime } from '../read-only/index.js'
import { createCodingRuntime } from './index.js'

const FAKE_KEY = 'sk-coding-fixture-secret'

function toolCallResponse(id: string, name: string, args: Record<string, unknown>) {
  return new Response(
    JSON.stringify({
      model: 'fixture-coding-model',
      choices: [
        {
          finish_reason: 'tool_calls',
          message: {
            role: 'assistant',
            content: null,
            tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
          },
        },
      ],
      usage: { prompt_tokens: 40, completion_tokens: 20 },
    }),
  )
}

function finalReply(content: string) {
  return new Response(
    JSON.stringify({
      model: 'fixture-coding-model',
      choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }],
      usage: { prompt_tokens: 50, completion_tokens: 25 },
    }),
  )
}

describe('recipes/coding · 6 core tools + safety middleware loop', () => {
  let root: string
  const runtimes: ReadonlyRuntime[] = []

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'harnevo-coding-'))
    await writeFile(join(root, 'calc.mjs'), 'export function double(n) {\n  return n * 3\n}\n')
  })

  afterEach(async () => {
    await Promise.all(runtimes.splice(0).map(r => r.dispose()))
    await rm(root, { recursive: true, force: true })
  })

  it('completes a full glob -> read_file -> edit_file -> bash verify loop and blocks dangerous bash commands', async () => {
    let step = 0
    const seenToolMessages: string[] = []
    const transport = vi.fn<typeof fetch>(async (_url, init) => {
      step += 1
      const body = JSON.parse(String(init?.body)) as {
        tools: Array<{ function: { name: string } }>
        messages: Array<{ role: string; content?: string }>
      }
      if (step === 1) {
        const names = body.tools.map(t => t.function.name)
        expect(names).toEqual(['read_file', 'list_dir', 'glob', 'grep', 'write_file', 'edit_file', 'bash'])
        return toolCallResponse('t1', 'glob', { pattern: '*.mjs' })
      }
      const lastTool = body.messages.at(-1)?.content ?? ''
      seenToolMessages.push(lastTool)

      if (step === 2) {
        expect(lastTool).toContain('calc.mjs')
        return toolCallResponse('t2', 'read_file', { path: 'calc.mjs' })
      }
      if (step === 3) {
        expect(lastTool).toContain('return n * 3')
        return toolCallResponse('t3', 'edit_file', { path: 'calc.mjs', oldText: 'return n * 3', newText: 'return n * 2' })
      }
      if (step === 4) {
        expect(lastTool).toContain('edited calc.mjs')
        // 顺手测试高危命令必须被中间件拦截
        return toolCallResponse('t4', 'bash', { command: 'rm -rf /' })
      }
      if (step === 5) {
        expect(lastTool).toContain('command_blocked[destructive_rm]')
        // 执行合法验证命令确认修复生效
        return toolCallResponse('t5', 'bash', { command: 'node -e "import(\'./calc.mjs\').then(m=>console.log(m.double(21)))"' })
      }
      expect(lastTool).toContain('42')
      return finalReply('已修复 calc.mjs 中的 double 函数并通过 Node 验证输出 42。')
    })

    const app = await createCodingRuntime({
      workspaceRoot: root,
      model: {
        baseUrl: 'https://fixture.invalid/v1',
        apiKey: FAKE_KEY,
        modelId: 'fixture-coding-model',
        reasoningEffort: 'high',
        fetch: transport,
      },
    })
    runtimes.push(app)

    expect(app.mode).toBe('coding')
    expect(app.toolNames).toEqual(['read_file', 'list_dir', 'glob', 'grep', 'write_file', 'edit_file', 'bash'])

    const result = await app.run('修复 calc.mjs 里的 double 函数并验证')
    expect(result.stopReason).toBe('completed')
    expect(result.output).toContain('42')
    expect(await readFile(join(root, 'calc.mjs'), 'utf8')).toContain('return n * 2')
    expect(seenToolMessages).toHaveLength(5)
  })
})
