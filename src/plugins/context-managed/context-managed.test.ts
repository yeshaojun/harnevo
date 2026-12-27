/**
 * `context-managed` 完整上下文管理行为测试：
 * 覆盖 L1 Micro-Compaction 折叠早期大工具输出、保留最近 K 步原文与 continuation、
 * 内核 `assertPairedHistory` 强校验、L2 语义摘要与前缀缓存命中、
 * 摘要失败/超时 Fail-Safe 降级滑窗裁剪、多轮长对话防爆与全链路脱敏。
 */

import { Context } from 'cordis'
import { describe, expect, it, vi } from 'vitest'
import { assertPairedHistory, type Message, type ModelAdapter } from '../../kernel/index.js'
import { createTextRedactor } from '../redaction/index.js'
import { ManagedContext, createModelContextSummarizer, type ContextSnapshotStats } from './index.js'

function makeToolTurn(callId: string, toolName: string, path: string, output: string, withContinuation = false): Message[] {
  return [
    {
      role: 'assistant',
      content: '',
      toolCalls: [{ id: callId, name: toolName, arguments: { path } }],
      ...(withContinuation ? { continuation: { provider: 'openai-chat', data: { reasoning: `r-${callId}` } } } : {}),
    },
    {
      role: 'tool',
      result: { callId, status: 'success', output },
    },
  ]
}

describe('plugins/context-managed', () => {
  it('applies L1 micro-compaction to older large tool results while keeping recent turns, pairing, and continuation intact', async () => {
    const snapshots: ContextSnapshotStats[] = []
    const root = new Context()
    const fiber = root.use(ManagedContext, {
      l1TriggerBytes: 1_000,
      l1KeepRecentToolTurns: 2,
      l1MinFoldBytes: 400,
      l2TriggerBytes: 100_000,
      redactText: createTextRedactor(['SECRET_TOKEN_XYZ']),
      onSnapshot: s => snapshots.push(s),
    })
    const service = await fiber

    try {
      const messages: Message[] = [
        { role: 'user', content: '分析仓库权限与架构' },
        ...makeToolTurn('c1', 'grep', 'docs', `HIT_OLD_SECRET=SECRET_TOKEN_XYZ\n${'x'.repeat(2_000)}`),
        ...makeToolTurn('c2', 'read_file', 'README.md', `README_MID\n${'y'.repeat(1_500)}`),
        ...makeToolTurn('c3', 'read_file', 'src/a.ts', `RECENT_ONE\n${'z'.repeat(1_000)}`),
        ...makeToolTurn('c4', 'read_file', 'src/b.ts', `RECENT_TWO\n${'w'.repeat(1_000)}`, true),
      ]

      const assembled = await service.assemble(
        { systemPrompt: 'system prompt', messages },
        new AbortController().signal,
      )

      // 严格通过内核工具配对不变量校验
      expect(() => assertPairedHistory(assembled)).not.toThrow()

      const toolMsgs = assembled.filter((m): m is Extract<Message, { role: 'tool' }> => m.role === 'tool')
      expect(toolMsgs).toHaveLength(4)
      // 前两条早期大结果被 L1 折叠且脱敏，绝不含原始密钥
      expect(toolMsgs[0]!.result.output).toContain('[L1 compacted grep(docs)')
      expect(toolMsgs[0]!.result.output).not.toContain('SECRET_TOKEN_XYZ')
      expect(toolMsgs[1]!.result.output).toContain('[L1 compacted read_file(README.md)')
      // 最近 2 条完整保留原文与 continuation
      expect(toolMsgs[2]!.result.output).toContain('RECENT_ONE')
      expect(toolMsgs[3]!.result.output).toContain('RECENT_TWO')

      const lastAssistant = assembled.filter(m => m.role === 'assistant').at(-1)
      expect(lastAssistant && lastAssistant.role === 'assistant' ? lastAssistant.continuation : undefined).toEqual({
        provider: 'openai-chat',
        data: { reasoning: 'r-c4' },
      })

      const stats = service.getLastStats()!
      expect(stats.stage).toBe('l1_micro')
      expect(stats.compactedToolResults).toBe(2)
      expect(stats.savedBytes).toBeGreaterThan(2_500)
      expect(snapshots).toHaveLength(1)
    } finally {
      await fiber.dispose()
    }
  })

  it('triggers L2 semantic summarization with prefix caching and avoids re-calling summarizer on identical prefix', async () => {
    const summarizer = vi.fn(async () => '1. 目标：排查权限与上下文\n2. 事实：已定位 src/plugins/permission/index.ts\n3. 修改：无\n4. 下一步：汇总')
    const root = new Context()
    const fiber = root.use(ManagedContext, {
      l1TriggerBytes: 500,
      l2TriggerBytes: 2_500,
      l2KeepRecentUnits: 2,
      maxBytes: 16_000,
      summarizer,
    })
    const service = await fiber

    try {
      const longTurnMessages: Message[] = [
        { role: 'user', content: `第一轮问题 ${'a'.repeat(900)}` },
        { role: 'assistant', content: `第一轮回答 ${'b'.repeat(900)}`, toolCalls: [] },
        { role: 'user', content: `第二轮问题 ${'c'.repeat(900)}` },
        { role: 'assistant', content: `第二轮回答 ${'d'.repeat(900)}`, toolCalls: [] },
        { role: 'user', content: '第三轮最新问题：请给出总结' },
      ]

      const first = await service.assemble(
        { systemPrompt: 'BASE_SYS', messages: longTurnMessages },
        new AbortController().signal,
      )
      expect(() => assertPairedHistory(first)).not.toThrow()
      expect(first[0]?.role === 'system' ? first[0].content : '').toContain('<context_summary>')
      expect(first[0]?.role === 'system' ? first[0].content : '').toContain('src/plugins/permission/index.ts')
      expect(summarizer).toHaveBeenCalledTimes(1)
      expect(service.getLastStats()).toMatchObject({
        stage: 'l2_summary',
        cacheHit: false,
        summaryFallback: false,
      })

      // 尾部增加一条新消息，但被压缩的早期前缀完全相同 -> 命中前缀缓存，不重复调摘要模型
      const second = await service.assemble(
        {
          systemPrompt: 'BASE_SYS',
          messages: [...longTurnMessages, { role: 'assistant', content: '补充回答', toolCalls: [] }],
        },
        new AbortController().signal,
      )
      expect(() => assertPairedHistory(second)).not.toThrow()
      expect(summarizer).toHaveBeenCalledTimes(1)
      expect(service.getLastStats()?.cacheHit).toBe(true)
    } finally {
      await fiber.dispose()
    }
  })

  it('falls back safely to deterministic sliding trim when L2 summarizer fails or times out', async () => {
    const failingSummarizer = vi.fn(async () => {
      throw new Error('upstream_503')
    })
    const root = new Context()
    const fiber = root.use(ManagedContext, {
      l1TriggerBytes: 500,
      l2TriggerBytes: 1_800,
      l2KeepRecentUnits: 2,
      maxBytes: 8_000,
      summarizer: failingSummarizer,
    })
    const service = await fiber

    try {
      const messages: Message[] = [
        { role: 'user', content: `历史提问一 ${'p'.repeat(1_000)}` },
        { role: 'assistant', content: `历史回答一 ${'q'.repeat(1_000)}`, toolCalls: [] },
        { role: 'user', content: '当前问题：告诉我最新结论' },
      ]

      const assembled = await service.assemble(
        { systemPrompt: 'BASE_SYS', messages },
        new AbortController().signal,
      )
      expect(() => assertPairedHistory(assembled)).not.toThrow()
      expect(assembled[0]?.role === 'system' ? assembled[0].content : '').toContain('确定性摘要')
      expect(service.getLastStats()).toMatchObject({
        stage: 'l2_fallback_trim',
        summaryFallback: true,
      })
    } finally {
      await fiber.dispose()
    }
  })

  it('creates a zero-config summarizer reusing the active ModelAdapter with empty tools and thinking disabled', async () => {
    const prepareSpy = vi.fn<ModelAdapter['prepare']>(async (request) => {
      expect(request.tools).toEqual([])
      expect(request.thinking).toBe('disabled')
      return {
        snapshot: {},
        invoke: async () => ({
          message: { role: 'assistant', content: '结构化摘要：已完成验证。', toolCalls: [] },
          finishReason: 'stop',
        }),
      }
    })
    const fakeModel: ModelAdapter = {
      modelId: 'fake-model',
      thinkingModes: ['enabled', 'disabled'],
      prepare: prepareSpy,
    }

    const summarizer = createModelContextSummarizer(() => fakeModel)
    const result = await summarizer(
      [{ role: 'user', content: '请检查 README.md' }],
      undefined,
      new AbortController().signal,
    )
    expect(result).toBe('结构化摘要：已完成验证。')
    expect(prepareSpy).toHaveBeenCalledTimes(1)
  })

  it('folds noisy grep/bash outputs first while preserving earlier read_file content when pass-1 drops below trigger threshold', async () => {
    const root = new Context()
    const fiber = root.use(ManagedContext, {
      l1TriggerBytes: 5_000,
      l1KeepRecentToolTurns: 1,
      l1MinFoldBytes: 400,
      l2TriggerBytes: 100_000,
    })
    const service = await fiber

    try {
      const messages: Message[] = [
        { role: 'user', content: '编辑 README.md' },
        ...makeToolTurn('c1', 'read_file', 'README.md', `KEEP_README_BODY\n${'r'.repeat(1_200)}`),
        ...makeToolTurn('c2', 'grep', 'docs', `NOISY_GREP\n${'g'.repeat(4_500)}`),
        ...makeToolTurn('c3', 'list_dir', 'src', 'src/index.ts'),
      ]

      const assembled = await service.assemble(
        { systemPrompt: 'SYS', messages },
        new AbortController().signal,
      )
      expect(() => assertPairedHistory(assembled)).not.toThrow()
      const toolMsgs = assembled.filter((m): m is Extract<Message, { role: 'tool' }> => m.role === 'tool')
      // 噪声 grep 被优先折叠，而早期已读的 README.md 正文得以保留，避免模型反复重读！
      expect(toolMsgs[1]!.result.output).toContain('[L1 compacted grep(docs)')
      expect(toolMsgs[0]!.result.output).toContain('KEEP_README_BODY')
    } finally {
      await fiber.dispose()
    }
  })

  it('reuses sticky L2 compaction boundary across growing tool steps without re-calling summarizer and preserves current user anchor', async () => {
    const summarizer = vi.fn(async () => '粘性摘要：已完成早期探索，目标为重构权限模式。')
    const root = new Context()
    const fiber = root.use(ManagedContext, {
      l1TriggerBytes: 50_000,
      l2TriggerBytes: 4_000,
      l2KeepRecentUnits: 1,
      maxBytes: 32_000,
      summarizer,
    })
    const service = await fiber

    try {
      const step4Messages: Message[] = [
        { role: 'user', content: '当前轮核心指令：精简权限为三档' },
        ...makeToolTurn('s1', 'bash', 'grep1', 'a'.repeat(1_800)),
        ...makeToolTurn('s2', 'bash', 'grep2', 'b'.repeat(1_800)),
        ...makeToolTurn('s3', 'read_file', 'src/a.ts', 'c'.repeat(1_200)),
      ]

      // 首次突破 l2TriggerBytes：触发 1 次 L2 摘要，且尾部最前端必须保留当前轮原始 user 消息锚点
      const out1 = await service.assemble({ systemPrompt: 'SYS', messages: step4Messages }, new AbortController().signal)
      expect(() => assertPairedHistory(out1)).not.toThrow()
      expect(summarizer).toHaveBeenCalledTimes(1)
      expect(out1[0]?.role).toBe('system')
      expect(out1[1]).toEqual({ role: 'user', content: '当前轮核心指令：精简权限为三档' })
      expect(service.getLastStats()?.cacheHit).toBe(false)

      // 紧接着前进 1 步（新增一条小型工具步）：未再次突破 4_000 阈值 -> 100% 命中粘性边界，零额外摘要调用！
      const step5Messages: Message[] = [
        ...step4Messages,
        ...makeToolTurn('s4', 'list_dir', 'src', 'src/index.ts'),
      ]
      const out2 = await service.assemble({ systemPrompt: 'SYS', messages: step5Messages }, new AbortController().signal)
      expect(() => assertPairedHistory(out2)).not.toThrow()
      expect(summarizer).toHaveBeenCalledTimes(1)
      expect(out2[1]).toEqual({ role: 'user', content: '当前轮核心指令：精简权限为三档' })
      expect(service.getLastStats()?.cacheHit).toBe(true)
    } finally {
      await fiber.dispose()
    }
  })

  it('aggressively shrinks context when forceCompact is true (reactive compaction after 413/context_length)', async () => {
    const root = new Context()
    const fiber = root.use(ManagedContext, {
      l1TriggerBytes: 100_000,
      l2TriggerBytes: 100_000,
      maxBytes: 128_000,
    })
    const service = await fiber

    try {
      const messages: Message[] = [
        { role: 'user', content: '请修复支付模块报错' },
        ...makeToolTurn('fc1', 'read_file', 'src/pay.ts', 'p'.repeat(4_000)),
        ...makeToolTurn('fc2', 'bash', 'pnpm test', 'e'.repeat(4_000)),
        ...makeToolTurn('fc3', 'read_file', 'src/err.ts', 't'.repeat(2_000)),
      ]

      const normal = await service.assemble({ systemPrompt: 'SYS', messages }, new AbortController().signal)
      const normalBytes = Buffer.byteLength(JSON.stringify(normal), 'utf8')
      expect(service.getLastStats()?.stage).toBe('none')

      const forced = await service.assemble(
        { systemPrompt: 'SYS', messages, forceCompact: true },
        new AbortController().signal,
      )
      expect(() => assertPairedHistory(forced)).not.toThrow()
      const forcedBytes = Buffer.byteLength(JSON.stringify(forced), 'utf8')
      expect(forcedBytes).toBeLessThan(normalBytes)
      expect(forced[1]).toEqual({ role: 'user', content: '请修复支付模块报错' })
      expect(service.getLastStats()?.stage).not.toBe('none')
    } finally {
      await fiber.dispose()
    }
  })

  it('freezes L1 compacted prefix via sticky batching so subsequent steps below triggerBytes preserve exact prefix bytes for KV cache', async () => {
    const root = new Context()
    const fiber = root.use(ManagedContext, {
      l1TriggerBytes: 5_000,
      l1KeepRecentNoiseTurns: 2,
      l1KeepRecentToolTurns: 4,
      l1MinFoldBytes: 600,
      l2TriggerBytes: 60_000,
      maxBytes: 128_000,
    })
    const service = await fiber

    try {
      const step3: Message[] = [
        { role: 'user', content: '排查构建问题' },
        ...makeToolTurn('b1', 'bash', 'cmd1', `OLD_NOISE_1_${'a'.repeat(3_200)}`),
        ...makeToolTurn('b2', 'bash', 'cmd2', `RECENT_NOISE_2_${'b'.repeat(1_200)}`),
        ...makeToolTurn('b3', 'bash', 'cmd3', `RECENT_NOISE_3_${'c'.repeat(1_200)}`),
      ]

      // 首次突破 5_000B：批量 L1 折叠 b1，压回 ~3.5 KiB 并冻结边界
      const out1 = await service.assemble({ systemPrompt: 'SYS', messages: step3 }, new AbortController().signal)
      expect(() => assertPairedHistory(out1)).not.toThrow()
      expect(service.getLastStats()?.compactedToolResults).toBe(1)

      // 新增第 4 步小型输出：应用已冻结 L1 后总字节仍 < 5_000B -> 严禁再折 b2，前面所有消息必须 100% 字节级一致（保 KV Cache！）
      const step4: Message[] = [
        ...step3,
        ...makeToolTurn('b4', 'list_dir', 'src', 'src/index.ts'),
      ]
      const out2 = await service.assemble({ systemPrompt: 'SYS', messages: step4 }, new AbortController().signal)
      expect(() => assertPairedHistory(out2)).not.toThrow()
      expect(service.getLastStats()?.compactedToolResults).toBe(1)
      expect(JSON.stringify(out2.slice(0, out1.length))).toBe(JSON.stringify(out1))
    } finally {
      await fiber.dispose()
    }
  })

  it('exempts read_skill workflow instructions from L1 micro-compaction so loaded skills are never forgotten', async () => {
    const root = new Context()
    const fiber = root.use(ManagedContext, {
      l1TriggerBytes: 3_000,
      l1KeepRecentNoiseTurns: 1,
      l1KeepRecentToolTurns: 1,
      l1MinFoldBytes: 400,
      l2TriggerBytes: 60_000,
      maxBytes: 128_000,
    })
    const service = await fiber

    try {
      const messages: Message[] = [
        { role: 'user', content: '使用 loctek-commit 提交' },
        ...makeToolTurn('sk1', 'read_skill', 'loctek-commit', `KEEP_SKILL_WORKFLOW\n${'s'.repeat(2_000)}`),
        ...makeToolTurn('b1', 'bash', 'git status', `NOISY_BASH_OUTPUT\n${'b'.repeat(2_000)}`),
        ...makeToolTurn('b2', 'list_dir', '.changes', 'intents/'),
      ]

      const assembled = await service.assemble({ systemPrompt: 'SYS', messages }, new AbortController().signal)
      expect(() => assertPairedHistory(assembled)).not.toThrow()
      const toolMsgs = assembled.filter((m): m is Extract<Message, { role: 'tool' }> => m.role === 'tool')
      // bash 旧噪声被折叠，但 read_skill 工作流说明必须完整保留
      expect(toolMsgs[0]!.result.output).toContain('KEEP_SKILL_WORKFLOW')
      expect(toolMsgs[0]!.result.output).not.toContain('[L1 compacted')
      expect(toolMsgs[1]!.result.output).toContain('[L1 compacted bash')
    } finally {
      await fiber.dispose()
    }
  })
})
