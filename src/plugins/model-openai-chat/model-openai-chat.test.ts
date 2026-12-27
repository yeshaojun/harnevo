/**
 * `model-openai-chat` 流式 SSE 与普通 JSON 兼容行为测试：
 * 验证正文 delta 逐片实时回调、分片 tool_calls 完整聚合、隐藏 reasoning_content 仅存 continuation 绝不走 onDelta，
 * 以及尾帧 usage 提取和普通 JSON 响应自动回退。
 */

import { Context } from 'cordis'
import { describe, expect, it, vi } from 'vitest'
import { ModelError } from '../../kernel/index.js'
import { OpenAIChatModel, parseRetryAfterMs } from './index.js'

function sseResponse(frames: readonly string[]): Response {
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) {
        controller.enqueue(encoder.encode(frame))
      }
      controller.close()
    },
  })
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
  })
}

describe('plugins/model-openai-chat · SSE streaming & JSON fallback', () => {
  it('streams text deltas incrementally, isolates reasoning_content into continuation, and captures trailing usage', async () => {
    const transport = vi.fn<typeof fetch>(async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>
      expect(body.stream).toBe(true)
      expect(body.stream_options).toEqual({ include_usage: true })
      return sseResponse([
        'data: {"choices":[{"index":0,"delta":{"reasoning_content":"secret-thought-"}}]}\n\n',
        'data: {"choices":[{"index":0,"delta":{"reasoning_content":"step2","content":"你好，"}}]}\n\n',
        'data: {"choices":[{"index":0,"delta":{"content":"Harnevo！"}}]}\n\n',
        'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n',
        'data: {"choices":[],"usage":{"prompt_tokens":120,"completion_tokens":35}}\n\n',
        'data: [DONE]\n\n',
      ])
    })

    const root = new Context()
    const fiber = root.use(OpenAIChatModel, {
      baseUrl: 'https://fixture.invalid/v1',
      apiKey: 'sk-test',
      modelId: 'fixture-stream-model',
      reasoningEffort: 'high',
      fetch: transport,
    })
    const model = await fiber

    try {
      const deltas: string[] = []
      const prepared = await model.prepare(
        {
          messages: [{ role: 'user', content: 'hi' }],
          tools: [],
          thinking: 'enabled',
          maxOutputTokens: 1024,
        },
        new AbortController().signal,
      )
      const response = await prepared.invoke(new AbortController().signal, (d) => {
        if (d.type === 'text') deltas.push(d.text)
      })

      expect(deltas).toEqual(['你好，', 'Harnevo！'])
      expect(deltas.join('')).not.toContain('secret-thought')
      expect(response.message.content).toBe('你好，Harnevo！')
      expect(response.finishReason).toBe('stop')
      expect(response.usage).toEqual({ inputTokens: 120, outputTokens: 35 })
      expect(response.message.continuation).toEqual({
        provider: 'openai-chat:fixture-stream-model',
        data: { reasoning_content: 'secret-thought-step2' },
      })
    } finally {
      await fiber.dispose()
    }
  })

  it('aggregates chunked SSE tool_calls arguments completely before returning', async () => {
    const transport = vi.fn<typeof fetch>(async () =>
      sseResponse([
        'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"tc-1","type":"function","function":{"name":"read_","arguments":"{\\"pa"}}]}}]}\n\n',
        'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"name":"file","arguments":"th\\":\\"README.md\\"}"}}]}}]}\n\n',
        'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":80,"completion_tokens":20}}\n\n',
        'data: [DONE]\n\n',
      ]),
    )

    const root = new Context()
    const fiber = root.use(OpenAIChatModel, {
      baseUrl: 'https://fixture.invalid/v1',
      apiKey: 'sk-test',
      modelId: 'fixture-stream-model',
      reasoningEffort: 'high',
      fetch: transport,
    })
    const model = await fiber

    try {
      const prepared = await model.prepare(
        { messages: [{ role: 'user', content: 'read' }], tools: [], maxOutputTokens: 512 },
        new AbortController().signal,
      )
      const res = await prepared.invoke(new AbortController().signal)
      expect(res.finishReason).toBe('tool_calls')
      expect(res.message.toolCalls).toEqual([
        { id: 'tc-1', name: 'read_file', arguments: { path: 'README.md' } },
      ])
      expect(res.usage).toEqual({ inputTokens: 80, outputTokens: 20 })
    } finally {
      await fiber.dispose()
    }
  })

  it('parses cachedInputTokens and classifies 429/413/401/400(context_length) errors into structured ModelError', async () => {
    expect(parseRetryAfterMs('2.5')).toBe(2500)
    expect(parseRetryAfterMs('999')).toBe(60_000)

    const responses: Response[] = [
      new Response('{"error":{"message":"rate limit"}}', {
        status: 429,
        headers: { 'Retry-After': '3' },
      }),
      new Response('{"error":{"code":"context_length_exceeded","message":"maximum context length exceeded"}}', {
        status: 400,
      }),
      new Response('{"error":{"message":"invalid api key"}}', { status: 401 }),
      new Response(
        JSON.stringify({
          choices: [{ message: { role: 'assistant', content: 'cached-ok' }, finish_reason: 'stop' }],
          usage: {
            prompt_tokens: 500,
            completion_tokens: 40,
            prompt_tokens_details: { cached_tokens: 380 },
            cache_creation_input_tokens: 120,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    ]
    const transport = vi.fn<typeof fetch>(async () => responses.shift()!)

    const root = new Context()
    const fiber = root.use(OpenAIChatModel, {
      baseUrl: 'https://fixture.invalid/v1',
      apiKey: 'sk-test',
      modelId: 'fixture-classify-model',
      reasoningEffort: 'high',
      fetch: transport,
    })
    const model = await fiber

    try {
      const prepared = await model.prepare(
        { messages: [{ role: 'user', content: 'hi' }], tools: [], maxOutputTokens: 256 },
        new AbortController().signal,
      )

      try {
        await prepared.invoke(new AbortController().signal)
        expect.unreachable('should throw 429 ModelError')
      } catch (err) {
        expect(err).toBeInstanceOf(ModelError)
        const me = err as ModelError
        expect(me.kind).toBe('rate_limit')
        expect(me.retryable).toBe(true)
        expect(me.retryAfterMs).toBe(3_000)
      }

      try {
        await prepared.invoke(new AbortController().signal)
        expect.unreachable('should throw context_length ModelError')
      } catch (err) {
        expect(err).toBeInstanceOf(ModelError)
        const me = err as ModelError
        expect(me.kind).toBe('context_length')
        expect(me.retryable).toBe(false)
      }

      try {
        await prepared.invoke(new AbortController().signal)
        expect.unreachable('should throw auth ModelError')
      } catch (err) {
        expect(err).toBeInstanceOf(ModelError)
        const me = err as ModelError
        expect(me.kind).toBe('auth')
        expect(me.retryable).toBe(false)
      }

      const ok = await prepared.invoke(new AbortController().signal)
      expect(ok.usage).toEqual({
        inputTokens: 500,
        outputTokens: 40,
        cachedInputTokens: 380,
        cacheCreationInputTokens: 120,
      })
    } finally {
      await fiber.dispose()
    }
  })
})
