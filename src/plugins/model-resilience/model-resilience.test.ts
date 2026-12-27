/**
 * `model-resilience` 行为契约测试：
 * 验证 429 + Retry-After 重试、5xx Full-Jitter 退避、401/403/400 不重试、
 * 首字节前流中断重试、已吐字流中断绝不重试，以及退避期间 AbortSignal 立即中断。
 */

import { describe, expect, it, vi } from 'vitest'
import {
  ModelError,
  type ModelAdapter,
  type ModelRequest,
  type ModelResponse,
  type ModelStreamDelta,
} from '../../kernel/index.js'
import {
  computeBackoffDelayMs,
  isRetryableModelError,
  sleepInterruptible,
  wrapResilientModel,
  type ModelRetryEvent,
} from './index.js'

const sampleRequest: ModelRequest = {
  messages: [{ role: 'user', content: 'ping' }],
  tools: [],
  maxOutputTokens: 256,
}

const okResponse: ModelResponse = {
  message: { role: 'assistant', content: 'pong', toolCalls: [] },
  finishReason: 'stop',
  usage: { inputTokens: 100, outputTokens: 10, cachedInputTokens: 60 },
}

function makeAdapter(
  invokeImpl: (signal: AbortSignal, onDelta?: (delta: ModelStreamDelta) => void) => Promise<ModelResponse>,
): ModelAdapter {
  return {
    modelId: 'fixture-model',
    thinkingModes: ['enabled', 'disabled'],
    async prepare() {
      return {
        snapshot: { model: 'fixture-model' },
        invoke: invokeImpl,
      }
    },
  }
}

describe('plugins/model-resilience · retry & backoff contracts', () => {
  it('retries 429 rate_limit honoring Retry-After and succeeds with cachedInputTokens preserved', async () => {
    let calls = 0
    const sleeps: number[] = []
    const events: ModelRetryEvent[] = []
    const inner = makeAdapter(async () => {
      calls += 1
      if (calls === 1) {
        throw new ModelError('rate_limit', 'model_http_429', {
          statusCode: 429,
          retryable: true,
          retryAfterMs: 1_250,
        })
      }
      return okResponse
    })

    const resilient = wrapResilientModel(inner, {
      maxRetries: 3,
      sleep: async (ms) => {
        sleeps.push(ms)
      },
      onRetry: (event) => events.push(event),
    })

    const prepared = await resilient.prepare(sampleRequest, new AbortController().signal)
    const result = await prepared.invoke(new AbortController().signal)

    expect(calls).toBe(2)
    expect(sleeps).toEqual([1_250])
    expect(events).toEqual([
      {
        attempt: 1,
        maxRetries: 3,
        kind: 'rate_limit',
        statusCode: 429,
        delayMs: 1_250,
        usedRetryAfter: true,
      },
    ])
    expect(result.usage).toEqual({ inputTokens: 100, outputTokens: 10, cachedInputTokens: 60 })
  })

  it('applies full-jitter exponential backoff for 503 server_error and stops after maxRetries', async () => {
    let calls = 0
    const sleeps: number[] = []
    const inner = makeAdapter(async () => {
      calls += 1
      throw new ModelError('server_error', 'model_http_503', { statusCode: 503, retryable: true })
    })

    const resilient = wrapResilientModel(inner, {
      maxRetries: 2,
      baseDelayMs: 500,
      maxDelayMs: 4_000,
      random: () => 0.5,
      sleep: async (ms) => {
        sleeps.push(ms)
      },
    })

    const prepared = await resilient.prepare(sampleRequest, new AbortController().signal)
    await expect(prepared.invoke(new AbortController().signal)).rejects.toThrow('model_http_503')
    expect(calls).toBe(3)
    expect(sleeps).toEqual([250, 500])
  })

  it('never retries non-retryable auth (401), context_length (413), or bad_request (400)', async () => {
    for (const err of [
      new ModelError('auth', 'model_http_401', { statusCode: 401, retryable: false }),
      new ModelError('context_length', 'model_context_length_413', { statusCode: 413, retryable: false }),
      new ModelError('bad_request', 'model_http_400', { statusCode: 400, retryable: false }),
    ]) {
      const invoke = vi.fn(async () => {
        throw err
      })
      const resilient = wrapResilientModel(makeAdapter(invoke), {
        maxRetries: 3,
        sleep: async () => {},
      })
      const prepared = await resilient.prepare(sampleRequest, new AbortController().signal)
      await expect(prepared.invoke(new AbortController().signal)).rejects.toBe(err)
      expect(invoke).toHaveBeenCalledTimes(1)
    }
  })

  it('retries stream_interrupted before any text delta, but NEVER retries after partial text delta emitted', async () => {
    let preDeltaCalls = 0
    const preDeltaAdapter = wrapResilientModel(
      makeAdapter(async () => {
        preDeltaCalls += 1
        if (preDeltaCalls === 1) {
          throw new ModelError('stream_interrupted', 'model_stream_interrupted', {
            retryable: true,
            partialStreamEmitted: false,
          })
        }
        return okResponse
      }),
      { maxRetries: 2, sleep: async () => {} },
    )
    const p1 = await preDeltaAdapter.prepare(sampleRequest, new AbortController().signal)
    const r1 = await p1.invoke(new AbortController().signal)
    expect(preDeltaCalls).toBe(2)
    expect(r1.message.content).toBe('pong')

    let postDeltaCalls = 0
    const received: string[] = []
    const postDeltaAdapter = wrapResilientModel(
      makeAdapter(async (_sig, onDelta) => {
        postDeltaCalls += 1
        onDelta?.({ type: 'text', text: 'partial-' })
        throw new ModelError('stream_interrupted', 'model_stream_interrupted', {
          retryable: true,
          partialStreamEmitted: false,
        })
      }),
      { maxRetries: 2, sleep: async () => {} },
    )
    const p2 = await postDeltaAdapter.prepare(sampleRequest, new AbortController().signal)
    await expect(
      p2.invoke(new AbortController().signal, (d) => received.push(d.text)),
    ).rejects.toThrow('model_stream_interrupted')
    expect(postDeltaCalls).toBe(1)
    expect(received).toEqual(['partial-'])
  })

  it('cancels immediately during retry backoff when AbortSignal fires', async () => {
    const controller = new AbortController()
    let calls = 0
    const inner = makeAdapter(async () => {
      calls += 1
      throw new ModelError('rate_limit', 'model_http_429', {
        statusCode: 429,
        retryable: true,
        retryAfterMs: 10_000,
      })
    })
    const resilient = wrapResilientModel(inner, {
      maxRetries: 3,
      maxDelayMs: 10_000,
    })

    const prepared = await resilient.prepare(sampleRequest, controller.signal)
    const start = Date.now()
    setTimeout(() => controller.abort(new Error('user_abort')), 25)
    await expect(prepared.invoke(controller.signal)).rejects.toThrow('user_abort')
    expect(calls).toBe(1)
    expect(Date.now() - start).toBeLessThan(500)
  })

  it('computes capped Retry-After and validates retry predicate helpers', async () => {
    const err = new ModelError('rate_limit', 'model_http_429', {
      statusCode: 429,
      retryable: true,
      retryAfterMs: 30_000,
    })
    expect(computeBackoffDelayMs(1, err, { maxDelayMs: 5_000 })).toEqual({
      delayMs: 5_000,
      usedRetryAfter: true,
    })
    expect(isRetryableModelError(err, new AbortController().signal)).toBe(true)

    const aborted = new AbortController()
    aborted.abort()
    expect(isRetryableModelError(err, aborted.signal)).toBe(false)
    await expect(sleepInterruptible(100, aborted.signal)).rejects.toBeDefined()
  })
})
