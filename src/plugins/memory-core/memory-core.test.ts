/**
 * memory-core 契约与行为测试。
 *
 * 覆盖：情节库时间截断/可见性隔离/脱敏落盘、中英文 BM25 检索与零词法重叠边界、
 * 鲁棒 JSON 解析以及 MemoryContextBridge 的透明注入与 Fail-Safe 降级。
 */

import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { ContextInput, ContextPolicy, Message } from '../../kernel/index.js'
import {
  EpisodicStore,
  HybridBm25Retriever,
  MemoryContextBridge,
  extractJsonObject,
  tokenizeForMemory,
  type EpisodicTurn,
  type MemoryProvider,
  type MemoryRecallResult,
} from './index.js'

function makeSampleEpisodes(): EpisodicTurn[] {
  return [
    {
      id: 's01_t01',
      sessionId: 's01',
      turnIndex: 1,
      timestamp: '2026-11-01T09:00:00Z',
      speaker: 'user',
      content: '我平时心情低落或者压力大的时候更喜欢独处，不要追问细节。',
    },
    {
      id: 's02_t02',
      sessionId: 's02',
      turnIndex: 2,
      timestamp: '2026-11-10T20:00:00Z',
      speaker: 'user',
      content: '下周三有一场很关键的架构师终面，这几天一直在复盘分布式事务方案，晚上睡不好。',
    },
    {
      id: 's03_t03',
      sessionId: 's03',
      turnIndex: 3,
      timestamp: '2026-11-15T14:00:00Z',
      speaker: 'user',
      content: '只有角色 B 知道的秘密：密钥是 secret-token-999。',
      visibleTo: ['role-b'],
    },
    {
      id: 's04_t04',
      sessionId: 's04',
      turnIndex: 4,
      timestamp: '2026-11-20T18:00:00Z',
      speaker: 'user',
      content: '未来轮次的新事件：决定把项目迁移到 Rust。',
    },
  ]
}

describe('memory-core', () => {
  it('EpisodicStore 强制执行因果截断、可见性过滤与脱敏 JSONL 持久化', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'harnevo-mem-core-'))
    try {
      const filePath = join(dir, 'episodes.jsonl')
      const store = new EpisodicStore({
        filePath,
        redactText: (text) => text.replace(/secret-token-999/g, '[REDACTED]'),
      })

      const episodes = makeSampleEpisodes()
      await store.append(episodes)
      // 重复写入应自动按 ID 去重
      const dupAdded = await store.append([episodes[0]!])
      expect(dupAdded).toHaveLength(0)
      expect(store.size()).toBe(4)

      // 因果截断 beforeTurn=4 应隐藏 turnIndex=4，viewer=role-a 应隐藏仅 role-b 可见的 s03_t03
      const visible = store.list({ beforeTurn: 4, viewer: 'role-a' })
      expect(visible.map((e) => e.id)).toEqual(['s01_t01', 's02_t02'])

      // getByIds 溯源反查同样受因果与可见性边界保护
      const byIds = store.getByIds(['s02_t02', 's03_t03', 's04_t04'], {
        beforeTurn: 4,
        viewer: 'role-a',
      })
      expect(byIds.map((e) => e.id)).toEqual(['s02_t02'])

      // 验证落盘已脱敏且可无损重载
      const diskText = await readFile(filePath, 'utf8')
      expect(diskText).not.toContain('secret-token-999')
      expect(diskText).toContain('[REDACTED]')

      const reloaded = new EpisodicStore({ filePath })
      const loadStats = await reloaded.loadFromDisk()
      expect(loadStats).toEqual({ loaded: 4, malformedLines: 0 })
      expect(reloaded.get('s03_t03', { viewer: 'role-b' })?.content).toContain('[REDACTED]')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('HybridBm25Retriever 复现字面匹配与零字面重叠边界', () => {
    const retriever = new HybridBm25Retriever()
    const episodes = makeSampleEpisodes()

    // 查询“心情低落”会命中 s01_t01，而不会命中零字面重叠的面试情节 s02_t02
    const hits = retriever.search(episodes, {
      query: '今天感觉心情有点低落',
      topK: 5,
      beforeTurn: 4,
      viewer: 'role-a',
    })
    expect(hits.map((h) => h.episode.id)).toEqual(['s01_t01'])

    // 查询英文/中文混合架构词应命中 s02_t02
    const archHits = retriever.search(episodes, {
      query: '架构师终面 分布式事务',
      topK: 5,
      beforeTurn: 4,
      viewer: 'role-a',
    })
    expect(archHits[0]?.episode.id).toBe('s02_t02')

    // 完全无关的新主题应返回空列表，不强行塞入噪声
    const emptyHits = retriever.search(episodes, {
      query: '量子力学与黑洞热力学公式',
      topK: 5,
      beforeTurn: 4,
      viewer: 'role-a',
    })
    expect(emptyHits).toHaveLength(0)

    expect(tokenizeForMemory('AUDIT-KEY-9042 分布式事务')).toContain('audit-key-9042')
  })

  it('extractJsonObject 支持裸 JSON、代码围栏与前后说明文字包裹', () => {
    expect(extractJsonObject('{"thinking":"ok","selected_slots":[]}')).toEqual({
      thinking: 'ok',
      selected_slots: [],
    })
    expect(extractJsonObject('分析如下：\n```json\n{"a": 1, "b": {"c": true}}\n```\n完毕')).toEqual({
      a: 1,
      b: { c: true },
    })
    expect(extractJsonObject('Prefix text {"thinking": "hi {nested}", "ids": [1,2]} suffix')).toEqual({
      thinking: 'hi {nested}',
      ids: [1, 2],
    })
    expect(extractJsonObject('not valid json at all')).toBeNull()
  })

  it('MemoryContextBridge 透明注入记忆到 systemPrompt，且在召回异常时 Fail-Safe 降级', async () => {
    const capturedInputs: ContextInput[] = []
    const inner: ContextPolicy = {
      async assemble(input) {
        capturedInputs.push(input)
        return [{ role: 'system', content: input.systemPrompt }, ...input.messages]
      },
    }

    let recallCount = 0
    const mockMemory: MemoryProvider = {
      strategy: 'mindmem',
      async ingest() {},
      async consolidate() {
        return { processedTurns: 0, updated: false, latencyMs: 0 }
      },
      async recall(req) {
        recallCount += 1
        if (req.userInput.includes('trigger-error')) {
          throw new Error('simulated_recall_timeout')
        }
        return {
          strategy: 'mindmem',
          contextBlock: '已召回：用户下周三有架构师终面。',
          recalledEpisodes: [],
          fallbackUsed: false,
          latencyMs: 12,
        }
      },
      snapshot() {
        return {}
      },
      reset() {},
    }

    const observed: MemoryRecallResult[] = []
    const bridge = new MemoryContextBridge({
      inner,
      memory: mockMemory,
      onRecall: (res) => observed.push(res),
    })

    const controller = new AbortController()
    const baseMessages: Message[] = [{ role: 'user', content: '今天状态有点紧绷' }]

    // 同轮多次调用（例如工具循环多步）应命中单轮缓存，不重复召回
    const assembled1 = await bridge.assemble(
      { systemPrompt: 'BASE_SYSTEM', messages: baseMessages },
      controller.signal,
    )
    const assembled2 = await bridge.assemble(
      {
        systemPrompt: 'BASE_SYSTEM',
        messages: [
          ...baseMessages,
          { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'read_file', arguments: {} }] },
          { role: 'tool', result: { callId: 'c1', status: 'success', output: 'ok' } },
        ],
      },
      controller.signal,
    )

    expect(recallCount).toBe(1)
    expect(assembled1[0]).toEqual({
      role: 'system',
      content: expect.stringContaining('<memory_context strategy="mindmem">'),
    })
    expect(assembled2).toHaveLength(4) // 保持工具配对完整
    expect(capturedInputs[0]?.systemPrompt).toContain('用户下周三有架构师终面')

    // 模拟召回报错时应 Fail-Safe 降级，不中断 assemble
    const degraded = await bridge.assemble(
      { systemPrompt: 'BASE_SYSTEM', messages: [{ role: 'user', content: 'trigger-error' }] },
      controller.signal,
    )
    expect(degraded[0]).toEqual({ role: 'system', content: 'BASE_SYSTEM' })
    expect(observed.at(-1)?.fallbackUsed).toBe(true)
    expect(observed.at(-1)?.fallbackReason).toBe('simulated_recall_timeout')
  })
})
