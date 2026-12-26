/**
 * `state-store` 契约与行为测试：
 * 覆盖原子落盘与脱敏、跨重启完整恢复、中断轮次只读安全恢复 vs 未核实写/执行副作用 Fail-Closed 标记、
 * 损坏与未知版本文件隔离跳过，以及路径穿越防护。
 */

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createTextRedactor } from '../redaction/index.js'
import {
  FileStateStore,
  STATE_STORE_FORMAT_VERSION,
  type PersistedSession,
} from './index.js'

describe('plugins/state-store', () => {
  let runsDir: string
  let sessionsDir: string

  beforeEach(async () => {
    runsDir = await mkdtemp(join(tmpdir(), 'harnevo-store-'))
    sessionsDir = join(runsDir, 'sessions')
  })

  afterEach(async () => {
    await rm(runsDir, { recursive: true, force: true })
  })

  it('persists redacted sessions atomically, restores across restarts, rejects traversal, and isolates corrupted files', async () => {
    const secret = 'sk-state-store-secret-123'
    const store = new FileStateStore({
      directory: sessionsDir,
      redactText: createTextRedactor([secret]),
    })

    const session: PersistedSession = {
      formatVersion: STATE_STORE_FORMAT_VERSION,
      id: 'sess-alpha-01',
      title: `调试 ${secret}`,
      createdAt: '2026-12-27T00:00:00.000Z',
      updatedAt: '2026-12-27T00:01:00.000Z',
      permissionMode: 'ask',
      turns: [
        {
          id: 't1',
          sessionId: 'sess-alpha-01',
          input: `检查 ${secret}`,
          output: '已完成检查',
          status: 'completed',
          stopReason: 'completed',
          includedInContext: true,
          startedAt: '2026-12-27T00:00:00.000Z',
          finishedAt: '2026-12-27T00:00:05.000Z',
        },
      ],
      contextMessages: [
        { role: 'user', content: `检查 ${secret}` },
        {
          role: 'assistant',
          content: '已完成检查',
          toolCalls: [],
          continuation: { provider: 'openai-chat:m', data: { reasoning_content: 'private-cot' } },
        },
      ],
    }

    await store.save(session)

    // 落盘文件绝不含明文密钥与隐藏思维链续接对象
    const rawOnDisk = await readFile(join(sessionsDir, 'sess-alpha-01.json'), 'utf8')
    expect(rawOnDisk).not.toContain(secret)
    expect(rawOnDisk).not.toContain('private-cot')

    // 故意放入损坏 JSON 与未知 formatVersion 文件，不能阻断正常会话加载
    await writeFile(join(sessionsDir, 'broken.json'), '{not-valid-json')
    await writeFile(
      join(sessionsDir, 'future.json'),
      JSON.stringify({ formatVersion: 99, id: 'future', title: 'x', createdAt: 'a', updatedAt: 'b', turns: [], contextMessages: [] }),
    )

    // 模拟进程重启新建 store 实例加载
    const reopened = new FileStateStore({ directory: sessionsDir })
    const loaded = await reopened.loadAndRecover(runsDir)
    expect(loaded.sessions).toHaveLength(1)
    expect(loaded.sessions[0]?.id).toBe('sess-alpha-01')
    expect(loaded.sessions[0]?.turns[0]?.status).toBe('completed')
    expect([...loaded.corruptedFiles].sort()).toEqual(['broken.json', 'future.json'])

    // 路径穿越 ID 严密拦截
    expect(await reopened.get('../escape')).toBeNull()
    await expect(reopened.save({ ...session, id: '../escape' })).rejects.toThrow('invalid_session_id')
    expect(await reopened.delete('../escape')).toBe(false)

    // 正常删除与幂等性
    expect(await reopened.delete('sess-alpha-01')).toBe(true)
    expect(await reopened.delete('sess-alpha-01')).toBe(false)
    expect(await reopened.get('sess-alpha-01')).toBeNull()
  })

  it('recovers interrupted running turns and distinguishes safe read-only interruption from unverified write/exec side effects', async () => {
    const store = new FileStateStore({ directory: sessionsDir })

    // 场景 A：只读工具中断 -> 无未确认写/执行副作用
    const roRoundId = 'round-ro-crash-1'
    await writeFile(
      join(runsDir, `2026-12-27T00-00-00Z-${roRoundId}.jsonl`),
      [
        JSON.stringify({ formatVersion: 1, roundId: roRoundId, seq: 1, at: '2026-12-27T00:00:00Z', type: 'round_started', input: '读 README', modelId: 'm' }),
        JSON.stringify({
          formatVersion: 1,
          roundId: roRoundId,
          seq: 2,
          at: '2026-12-27T00:00:01Z',
          type: 'model_response',
          requestId: `${roRoundId}/request-1`,
          response: {
            finishReason: 'tool_calls',
            message: { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'read_file', arguments: { path: 'README.md' } }] },
          },
        }),
      ].join('\n') + '\n',
    )

    // 场景 B：write_file 尚未落盘 tool_result + bash 为 unknown -> 必须标记 hasUnverifiedSideEffects = true
    const writeRoundId = 'round-write-crash-2'
    await writeFile(
      join(runsDir, `2026-12-27T00-01-00Z-${writeRoundId}.jsonl`),
      [
        JSON.stringify({ formatVersion: 1, roundId: writeRoundId, seq: 1, at: '2026-12-27T00:01:00Z', type: 'round_started', input: '改文件并跑命令', modelId: 'm' }),
        JSON.stringify({
          formatVersion: 1,
          roundId: writeRoundId,
          seq: 2,
          at: '2026-12-27T00:01:01Z',
          type: 'model_response',
          requestId: `${writeRoundId}/request-1`,
          response: {
            finishReason: 'tool_calls',
            message: {
              role: 'assistant',
              content: '',
              toolCalls: [
                { id: 'w1', name: 'write_file', arguments: { path: 'src/app.ts', content: 'x' } },
                { id: 'b1', name: 'bash', arguments: { command: 'npm run migrate' } },
              ],
            },
          },
        }),
        JSON.stringify({
          formatVersion: 1,
          roundId: writeRoundId,
          seq: 3,
          at: '2026-12-27T00:01:02Z',
          type: 'tool_result',
          requestId: `${writeRoundId}/request-1`,
          result: { callId: 'b1', status: 'unknown', output: 'tool_timeout' },
        }),
      ].join('\n') + '\n',
    )

    await store.save({
      formatVersion: STATE_STORE_FORMAT_VERSION,
      id: 'sess-ro-crash',
      title: '只读中断',
      createdAt: '2026-12-27T00:00:00.000Z',
      updatedAt: '2026-12-27T00:00:01.000Z',
      turns: [
        {
          id: 'tr-1',
          sessionId: 'sess-ro-crash',
          input: '读 README',
          output: '',
          status: 'running',
          roundId: roRoundId,
          includedInContext: false,
          startedAt: '2026-12-27T00:00:00.000Z',
        },
      ],
      contextMessages: [],
    })

    await store.save({
      formatVersion: STATE_STORE_FORMAT_VERSION,
      id: 'sess-write-crash',
      title: '写操作中断',
      createdAt: '2026-12-27T00:01:00.000Z',
      updatedAt: '2026-12-27T00:01:02.000Z',
      turns: [
        {
          id: 'tw-1',
          sessionId: 'sess-write-crash',
          input: '改文件并跑命令',
          output: '',
          status: 'running',
          roundId: writeRoundId,
          includedInContext: false,
          startedAt: '2026-12-27T00:01:00.000Z',
        },
      ],
      contextMessages: [],
    })

    const recovered = await store.loadAndRecover(runsDir)
    expect(recovered.recoveredInterruptedTurns).toBe(2)

    const roSess = recovered.sessions.find(s => s.id === 'sess-ro-crash')!
    expect(roSess.turns[0]?.status).toBe('interrupted')
    expect(roSess.turns[0]?.recovery?.hasUnverifiedSideEffects).toBe(false)

    const writeSess = recovered.sessions.find(s => s.id === 'sess-write-crash')!
    expect(writeSess.turns[0]?.status).toBe('interrupted')
    expect(writeSess.turns[0]?.recovery?.hasUnverifiedSideEffects).toBe(true)
    expect(writeSess.turns[0]?.recovery?.unverifiedEffects.map(e => `${e.toolName}:${e.status}`)).toEqual([
      'write_file:unsettled',
      'bash:unknown',
    ])
  })
})
