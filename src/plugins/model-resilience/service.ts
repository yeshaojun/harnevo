/**
 * 弹性模型适配器包装器（ResilientModelAdapter）。
 *
 * 职责：以零侵入装饰器模式包装任意 `ModelAdapter`，在 `PreparedModelCall.invoke()` 阶段
 * 对幂等瞬态故障执行有限次 Full-Jitter 指数退避重试，并严格服从外层超时与取消信号。
 * 边界与依赖方向：仅依赖 `kernel` 公开契约；绝不修改请求快照内容，也不吞掉非重试错误。
 */

import type { ModelAdapter, ModelRequest, ModelResponse, ModelStreamDelta, PreparedModelCall } from '../../kernel/index.js'
import {
  DEFAULT_BASE_DELAY_MS,
  DEFAULT_MAX_DELAY_MS,
  DEFAULT_MAX_RETRIES,
  computeBackoffDelayMs,
  isRetryableModelError,
  sleepInterruptible,
} from './retry.js'
import type { ModelResilienceOptions } from './types.js'

/**
 * 装饰任意 `ModelAdapter`，赋予分类重试、Retry-After 遵守与重试观测能力。
 */
export class ResilientModelAdapter implements ModelAdapter {
  readonly modelId: string
  readonly thinkingModes: ModelAdapter['thinkingModes']
  private readonly maxRetries: number
  private readonly baseDelayMs: number
  private readonly maxDelayMs: number
  private readonly sleepFn: (ms: number, signal: AbortSignal) => Promise<void>

  constructor(
    private readonly inner: ModelAdapter,
    private readonly options: ModelResilienceOptions = {},
  ) {
    this.modelId = inner.modelId
    this.thinkingModes = inner.thinkingModes
    this.maxRetries = Math.max(0, Math.floor(options.maxRetries ?? DEFAULT_MAX_RETRIES))
    this.baseDelayMs = options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS
    this.maxDelayMs = options.maxDelayMs ?? DEFAULT_MAX_DELAY_MS
    this.sleepFn = options.sleep ?? sleepInterruptible
  }

  async prepare(request: ModelRequest, signal: AbortSignal): Promise<PreparedModelCall> {
    const prepared = await this.inner.prepare(request, signal)
    return {
      snapshot: prepared.snapshot,
      invoke: async (invokeSignal: AbortSignal, onDelta?: (delta: ModelStreamDelta) => void): Promise<ModelResponse> => {
        let attempt = 0
        while (true) {
          invokeSignal.throwIfAborted()
          let emittedInThisAttempt = false
          const trackedOnDelta = onDelta
            ? (delta: ModelStreamDelta) => {
                if (delta.type === 'text' && delta.text.length > 0) {
                  emittedInThisAttempt = true
                }
                onDelta(delta)
              }
            : undefined

          try {
            return await prepared.invoke(invokeSignal, trackedOnDelta)
          } catch (error) {
            // Why: 双重防线——即便底层适配器未标记 partialStreamEmitted，只要本尝试已向外吐字，也绝不静默重试。
            if (emittedInThisAttempt || attempt >= this.maxRetries || !isRetryableModelError(error, invokeSignal)) {
              throw error
            }
            attempt += 1
            const { delayMs, usedRetryAfter } = computeBackoffDelayMs(attempt, error, {
              baseDelayMs: this.baseDelayMs,
              maxDelayMs: this.maxDelayMs,
              random: this.options.random,
            })
            this.options.onRetry?.({
              attempt,
              maxRetries: this.maxRetries,
              kind: error.kind,
              ...(error.statusCode !== undefined ? { statusCode: error.statusCode } : {}),
              delayMs,
              usedRetryAfter,
            })
            await this.sleepFn(delayMs, invokeSignal)
          }
        }
      },
    }
  }
}

/** 便捷包装函数：将任意 `ModelAdapter` 装饰为具备分类退避重试能力的弹性适配器。 */
export function wrapResilientModel(
  adapter: ModelAdapter,
  options?: ModelResilienceOptions,
): ModelAdapter {
  return new ResilientModelAdapter(adapter, options)
}
