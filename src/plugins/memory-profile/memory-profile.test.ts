/**
 * memory-profile（传统分层画像方案）行为与契约测试。
 */

import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { ModelAdapter, ModelRequest } from '../../kernel/index.js'
import type { EpisodicTurn } from '../memory-core/index.js'
import { LayeredProfileMemoryProvider } from './index.js'

function createFakeModel(responses: string[]): { model: ModelAdapter; requests: ModelRequest[] } {
  const requests: ModelRequest[] = []
  let idx = 0
  const model: ModelAdapter = {
    modelId: 'fake-profile-model',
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
            usage: { inputTokens: 100, outputTokens: 50 },
          }
        },
      }
    },
  }
  return { model, requests }
}

const SAMPLE_TURNS: EpisodicTurn[] = [
  {
    id: 's01_t01',
    sessionId: 's01',
    turnIndex: 1,
    timestamp: '2026-11-01T10:00:00Z',
    speaker: 'user',
    content: '我是后端架构师，平时心情不好时喜欢自己静静待着，不要一直追问。',
  },
  {
    id: 's02_t02',
    sessionId: 's02',
    turnIndex: 2,
    timestamp: '2026-11-10T21:00:00Z',
    speaker: 'user',
    content: '下周三有一场架构师终面，正在准备高并发系统设计题。',
  },
]

describe('memory-profile', () => {
  it('周期巩固能更新四层画像并自动关闭 thinking，在线召回零额外模型调用', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'harnevo-mem-profile-'))
    try {
      const profileFilePath = join(dir, 'profile.json')
      const { model, requests } = createFakeModel([
        JSON.stringify({
          background: ['用户是后端架构师'],
          preferences: ['心情不好时偏好独处，不喜欢被追问'],
          feedback: ['不要在情绪低落时反复追问'],
          facts: ['下周三有架构师终面，准备高并发系统设计'],
        }),
      ])

      const provider = new LayeredProfileMemoryProvider({
        model,
        profileFilePath,
      })

      await provider.ingest(SAMPLE_TURNS)
      const consolidated = await provider.consolidate(new AbortController().signal)

      expect(consolidated.updated).toBe(true)
      expect(consolidated.processedTurns).toBe(2)
      expect(consolidated.usage).toEqual({ inputTokens: 100, outputTokens: 50 })
      expect(requests).toHaveLength(1)
      expect(requests[0]?.thinking).toBe('disabled')

      // 落盘快照校验
      const disk = JSON.parse(await readFile(profileFilePath, 'utf8')) as { formatVersion: number; markdown: string }
      expect(disk.formatVersion).toBe(1)
      expect(disk.markdown).toContain('后端架构师')

      // 在线召回：输入“今天心情不好”被动匹配 s01_t01，不消耗额外模型调用
      const recalled = await provider.recall(
        { userInput: '今天心情不好', maxEvidenceRecords: 4 },
        new AbortController().signal,
      )
      expect(requests).toHaveLength(1) // 零额外在线 LLM 调用
      expect(recalled.strategy).toBe('profile')
      expect(recalled.recalledEpisodes.map((e) => e.id)).toEqual(['s01_t01'])
      expect(recalled.contextBlock).toContain('长期用户画像')
      expect(recalled.contextBlock).toContain('s01_t01')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('巩固模型输出非法 JSON 时安全保留已有画像不崩溃', async () => {
    const { model } = createFakeModel(['这不是合法JSON输出'])
    const provider = new LayeredProfileMemoryProvider({ model })
    await provider.ingest(SAMPLE_TURNS)
    const res = await provider.consolidate(new AbortController().signal)
    expect(res.updated).toBe(false)
    expect(provider.getProfile().background).toEqual([])
  })
})
