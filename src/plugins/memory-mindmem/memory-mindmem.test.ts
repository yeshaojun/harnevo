/**
 * memory-mindmem（论文 arXiv:2611.16223v1 心智状态驱动方案）行为与契约测试。
 *
 * 重点覆盖：
 * 1. 异步状态巩固的情境作用域共存与幻觉溯源 ID 剔除；
 * 2. 论文 Fig.1 核心机制：零字面重叠下通过状态槽溯源指针反查原始情节（provenanceAddedIds）；
 * 3. 无关话题下的空选集克制校准；
 * 4. Mind 输出非法 JSON 时的 Fail-Safe 降级，以及 thinking 绝不回写历史库的不变量。
 */

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { ModelAdapter, ModelRequest } from '../../kernel/index.js'
import type { EpisodicTurn } from '../memory-core/index.js'
import {
  COMPANION_DIALOGUE_SCHEMA,
  MindMemMemoryProvider,
  normalizeMemoryMode,
} from './index.js'

function createFakeModel(responses: string[]): { model: ModelAdapter; requests: ModelRequest[] } {
  const requests: ModelRequest[] = []
  let idx = 0
  const model: ModelAdapter = {
    modelId: 'fake-mindmem-model',
    thinkingModes: ['enabled', 'disabled'],
    async prepare(request) {
      requests.push(request)
      const content = responses[idx] ?? '{}'
      idx += 1
      return {
        snapshot: { messages: request.messages },
        async invoke() {
          return {
            message: { role: 'assistant', content, toolCalls: [] },
            finishReason: 'stop',
            usage: { inputTokens: 120, outputTokens: 60 },
          }
        },
      }
    },
  }
  return { model, requests }
}

const FIG1_TURNS: EpisodicTurn[] = [
  {
    id: 's01_t01',
    sessionId: 's01',
    turnIndex: 1,
    timestamp: '2026-11-01T09:00:00Z',
    speaker: 'user',
    content: '我平时心情低落的时候更习惯自己安静待着，不太想被人追问。',
  },
  {
    id: 's02_t02',
    sessionId: 's02',
    turnIndex: 2,
    timestamp: '2026-11-12T22:00:00Z',
    speaker: 'user',
    content: '下周三有一场特别关键的架构师终面，最近一直在和你一起练系统设计题，紧张得睡不着。',
  },
  {
    id: 's03_t03',
    sessionId: 's03',
    turnIndex: 3,
    timestamp: '2026-11-15T21:00:00Z',
    speaker: 'user',
    content: '昨晚谢谢你陪我模拟面试问答，有你在旁边梳理思路安心多了。',
  },
]

describe('memory-mindmem', () => {
  it('复现论文核心机制：保留冲突情境作用域，并在零字面重叠时通过溯源指针反查面试情节', async () => {
    const { model, requests } = createFakeModel([
      // 1. 异步状态巩固输出（故意混入一个幻觉 ID fake_ep_999 验证校验过滤）
      JSON.stringify({
        operations: [
          {
            op: 'add',
            dimension: 'user.preference.interaction',
            content: '日常情绪低落时一般偏好安静独处，不喜被反复追问',
            scope: '平时常规情绪低落',
            status: 'active',
            epistemic: 'observed',
            source_episode_ids: ['s01_t01', 'fake_ep_999'],
          },
          {
            op: 'add',
            dimension: 'user.goal',
            content: '正在冲刺下周三的架构师终面，因系统设计准备感到焦虑失眠',
            scope: '近期架构师终面冲刺期',
            status: 'active',
            epistemic: 'observed',
            source_episode_ids: ['s02_t02'],
          },
          {
            op: 'add',
            dimension: 'user.support_pattern',
            content: '面试备战期信任度提升，愿意在陪伴下共同梳理思路以缓解紧张',
            scope: '面试冲刺焦虑期',
            status: 'active',
            epistemic: 'observed',
            source_episode_ids: ['s03_t03'],
          },
          // 完全无真实溯源 ID 的幻觉条目应被丢弃
          {
            op: 'add',
            dimension: 'user.goal',
            content: '纯幻觉条目',
            epistemic: 'inferred',
            source_episode_ids: ['nonexistent_id'],
          },
        ],
      }),
      // 2. 在线 Mind 推理输出：忽略字面命中的 s01_t01，主动选中 s2/s3 触发溯源反查
      JSON.stringify({
        thinking:
          '用户说今天心情低落，虽有平时偏好独处的旧习惯，但结合近期终面冲刺焦虑与刚建立的陪伴信任，更可能是面试临近压力导致，建议轻柔试探式关心面试进展，并尊重其不愿多谈的边界。',
        selected_slots: ['s2', 's3', 'hallucinated_slot'],
        selected_episodes: [],
      }),
    ])

    const provider = new MindMemMemoryProvider({
      model,
      schema: COMPANION_DIALOGUE_SCHEMA,
    })

    await provider.ingest(FIG1_TURNS)
    const consolidated = await provider.consolidate(new AbortController().signal)
    expect(consolidated.updated).toBe(true)

    const entries = provider.getState().entries
    expect(entries).toHaveLength(3) // 纯幻觉条目被拒绝
    expect(entries[0]?.sourceEpisodeIds).toEqual(['s01_t01']) // fake_ep_999 被过滤

    // 在线召回：用户输入“今天心情低落”，BM25 仅命中 s01_t01，零命中 s02_t02 / s03_t03
    const recalled = await provider.recall(
      { userInput: '今天心情低落', maxEvidenceRecords: 4 },
      new AbortController().signal,
    )

    expect(requests).toHaveLength(2)
    expect(requests[1]?.thinking).toBe('disabled')
    expect(recalled.fallbackUsed).toBe(false)
    expect(recalled.selectedSlotIds).toEqual(['s2', 's3'])
    // 关键断言：尽管初筛只找到 s01_t01，最终证据通过溯源指针精准拉回了零词法重叠的 s02_t02 与 s03_t03！
    expect(recalled.recalledEpisodes.map((e) => e.id)).toEqual(['s02_t02', 's03_t03'])
    expect(recalled.debugMetadata?.initialCandidateIds).toEqual(['s01_t01'])
    expect(recalled.debugMetadata?.provenanceAddedIds).toEqual(['s02_t02', 's03_t03'])
    expect(recalled.debugMetadata?.rejectedIdsCount).toBe(1)
    expect(recalled.contextBlock).toContain('心智状态与回应建议')
    expect(recalled.contextBlock).toContain('s02_t02')

    // 铁律断言：thinking 绝不回写到情节库或持久化状态槽中
    expect(provider.snapshot().episodeCount).toBe(3)
    expect(provider.getState().entries).toHaveLength(3)
  })

  it('无关全新话题时 Mind 返回空选集，不向主模型注入冗余记忆噪声', async () => {
    const { model } = createFakeModel([
      JSON.stringify({
        operations: [
          {
            op: 'add',
            dimension: 'user.goal',
            content: '准备下周三架构师终面',
            epistemic: 'observed',
            source_episode_ids: ['s02_t02'],
          },
        ],
      }),
      JSON.stringify({
        thinking: '用户在询问与历史无关的纯算法概念，无需调用长期记忆。',
        selected_slots: [],
        selected_episodes: [],
      }),
    ])

    const provider = new MindMemMemoryProvider({ model })
    await provider.ingest(FIG1_TURNS)
    await provider.consolidate(new AbortController().signal)

    const recalled = await provider.recall(
      { userInput: '请解释红黑树的左旋操作步骤', maxEvidenceRecords: 4 },
      new AbortController().signal,
    )

    expect(recalled.fallbackUsed).toBe(false)
    expect(recalled.contextBlock).toBe('')
    expect(recalled.recalledEpisodes).toHaveLength(0)
    expect(recalled.selectedSlotIds).toEqual([])
  })

  it('Mind 返回非法 JSON 时安全降级为初筛 Top-K 证据而不阻断运行', async () => {
    const { model } = createFakeModel([
      JSON.stringify({
        operations: [
          {
            op: 'add',
            dimension: 'user.preference.interaction',
            content: '平时情绪低落偏好独处',
            epistemic: 'observed',
            source_episode_ids: ['s01_t01'],
          },
        ],
      }),
      '模型意外输出了无法解析的纯文本',
    ])

    const provider = new MindMemMemoryProvider({ model })
    await provider.ingest(FIG1_TURNS)
    await provider.consolidate(new AbortController().signal)

    const recalled = await provider.recall(
      { userInput: '今天心情低落', maxEvidenceRecords: 4 },
      new AbortController().signal,
    )

    expect(recalled.fallbackUsed).toBe(true)
    expect(recalled.fallbackReason).toBe('mind_invalid_json')
    expect(recalled.recalledEpisodes.map((e) => e.id)).toEqual(['s01_t01'])
    expect(recalled.contextBlock).toContain('降级检索')
  })

  it('快慢双路径路由：fast 零额外模型调用，auto 常规走 fast、隐式弱匹配或超容量阈值自动升档 mind', async () => {
    const { model, requests } = createFakeModel([
      // 巩固产生 2 条槽位
      JSON.stringify({
        operations: [
          {
            op: 'add',
            dimension: 'shared.project_rules',
            content: '线上 DDL 必须使用 gh-ost 并配套回滚 SQL',
            scope: '线上变更',
            epistemic: 'observed',
            source_episode_ids: ['s01_t01'],
          },
          {
            op: 'add',
            dimension: 'relationship.open_loop',
            content: '月底结算前必须补齐老对账脚本时区补丁单元测试',
            scope: '月底前',
            epistemic: 'observed',
            source_episode_ids: ['s02_t02'],
          },
        ],
      }),
      // auto 升档 mind 时的单次推理输出
      JSON.stringify({
        thinking: '用户隐式追问之前挂着的坑，选中 open_loop s2 触发溯源。',
        selected_slots: ['s2'],
        selected_episodes: [],
      }),
    ])

    const provider = new MindMemMemoryProvider({
      model,
      initialMode: 'auto',
      autoMindSlotThreshold: 5,
    })

    await provider.ingest(FIG1_TURNS)
    await provider.consolidate(new AbortController().signal)
    expect(requests).toHaveLength(1)

    // 1. off 模式：完全不召回且零模型调用
    provider.setMode('off')
    const offRes = await provider.recall({ userInput: '今天心情低落' }, new AbortController().signal)
    expect(offRes.contextBlock).toBe('')
    expect(offRes.debugMetadata?.route).toBe('off')
    expect(requests).toHaveLength(1)

    // 2. fast 模式：零额外模型调用，返回活跃状态槽
    provider.setMode('fast')
    const fastRes = await provider.recall({ userInput: '帮我写个 SQL 迁移' }, new AbortController().signal)
    expect(requests).toHaveLength(1)
    expect(fastRes.debugMetadata?.route).toBe('fast')
    expect(fastRes.selectedSlotIds).toEqual(['s1', 's2'])
    expect(fastRes.contextBlock).toContain('gh-ost')

    // 3. auto 模式 · 常规明确任务：走 fast（0 额外模型调用）
    provider.setMode('auto')
    const autoFastRes = await provider.recall({ userInput: '请帮我检查 TypeScript 类型定义' }, new AbortController().signal)
    expect(requests).toHaveLength(1)
    expect(autoFastRes.debugMetadata?.route).toBe('fast')
    expect(autoFastRes.debugMetadata?.routeReason).toBe('fast_default')

    // 4. auto 模式 · 隐式回指且词法弱命中：自动升档 mind 并溯源反查 s02_t02
    const autoMindRes = await provider.recall(
      { userInput: '我们之前挂着一个要补的坑，帮我翻一下' },
      new AbortController().signal,
    )
    expect(requests).toHaveLength(2)
    expect(autoMindRes.debugMetadata?.route).toBe('mind')
    expect(autoMindRes.debugMetadata?.routeReason).toBe('implicit_cue_weak_lexical')
    expect(autoMindRes.recalledEpisodes.map((e) => e.id)).toEqual(['s02_t02'])
    expect(normalizeMemoryMode(' AUTO ')).toBe('auto')
    expect(normalizeMemoryMode('invalid')).toBeNull()
  })

  it('支持脱敏磁盘持久化、重启恢复、单条删除、清空以及损坏快照容错隔离', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'harnevo-mindmem-disk-'))
    try {
      const episodesFilePath = join(dir, 'episodes.jsonl')
      const stateFilePath = join(dir, 'mind-state.json')
      const redact = (t: string) => t.replace(/SECRET-KEY-888/g, '[REDACTED]')

      const { model } = createFakeModel([
        JSON.stringify({
          operations: [
            {
              op: 'add',
              dimension: 'shared.project_rules',
              content: '严禁泄露 SECRET-KEY-888，统一使用 Valkey 8.0',
              epistemic: 'observed',
              source_episode_ids: ['s01_t01'],
            },
            {
              op: 'add',
              dimension: 'user.goal',
              content: '准备下周三架构师终面',
              epistemic: 'observed',
              source_episode_ids: ['s02_t02'],
            },
          ],
        }),
      ])

      const p1 = new MindMemMemoryProvider({
        model,
        initialMode: 'auto',
        episodesFilePath,
        stateFilePath,
        redactText: redact,
      })
      await p1.ingest([
        { ...FIG1_TURNS[0]!, content: '配置里包含 SECRET-KEY-888，统一改用 Valkey 8.0' },
        FIG1_TURNS[1]!,
      ])
      await p1.consolidate(new AbortController().signal)

      // 磁盘已脱敏
      const stateRaw = await readFile(stateFilePath, 'utf8')
      expect(stateRaw).not.toContain('SECRET-KEY-888')
      expect(stateRaw).toContain('[REDACTED]')

      // 模拟重启恢复
      const p2 = new MindMemMemoryProvider({
        model,
        initialMode: 'auto',
        episodesFilePath,
        stateFilePath,
        redactText: redact,
      })
      const loaded = await p2.loadFromDisk()
      expect(loaded).toEqual({
        episodesLoaded: 2,
        malformedEpisodeLines: 0,
        stateLoaded: true,
        stateCorrupted: false,
      })
      expect(p2.getNextTurnIndex()).toBe(3)
      expect(p2.getRuntimeSnapshot().activeSlotCount).toBe(2)
      expect(p2.formatMarkdown()).toContain('Valkey 8.0')

      // 删除单条槽位并验证磁盘同步
      expect(await p2.deleteSlot('s1')).toBe(true)
      expect(await p2.deleteSlot('not-exist')).toBe(false)
      expect(p2.getState().entries.map((e) => e.id)).toEqual(['s2'])

      // 清空记忆
      await p2.reset()
      expect(p2.getRuntimeSnapshot().totalSlotCount).toBe(0)
      expect(p2.getRuntimeSnapshot().episodeCount).toBe(0)

      // 损坏状态文件容错隔离：不抛出异常，安全降级为空状态
      await writeFile(stateFilePath, '{ broken json', 'utf8')
      const p3 = new MindMemMemoryProvider({
        model,
        initialMode: 'auto',
        episodesFilePath,
        stateFilePath,
      })
      const corrupted = await p3.loadFromDisk()
      expect(corrupted.stateLoaded).toBe(false)
      expect(corrupted.stateCorrupted).toBe(true)
      expect(p3.getState().entries).toEqual([])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
