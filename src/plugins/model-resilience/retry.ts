/**
 * 模型调用分类重试与 Full-Jitter 指数退避算法模块。
 *
 * 职责：判定错误是否满足幂等瞬态重试条件、计算尊重 Retry-After 的有界抖动延迟、
 * 以及提供严格响应 AbortSignal 且无定时器泄漏的等待原语。
 */

import { ModelError } from '../../kernel/index.js'
import type { ModelResilienceOptions } from './types.js'

export const DEFAULT_MAX_RETRIES = 3
export const DEFAULT_BASE_DELAY_MS = 500
export const DEFAULT_MAX_DELAY_MS = 8_000

/**
 * 严格判定某次模型异常是否可安全重试（Fail-Closed）：
 * - 必须是结构化 `ModelError` 且 `retryable === true`；
 * - 一旦已向用户推送部分流式正文（`partialStreamEmitted === true`），绝不静默重试避免重复吐字；
 * - 信号已取消或已超时时绝不重试。
 */
export function isRetryableModelError(error: unknown, signal: AbortSignal): error is ModelError {
  if (signal.aborted) return false
  if (!(error instanceof ModelError)) return false
  if (error.partialStreamEmitted) return false
  return error.retryable
}

/**
 * 计算下一次重试等待毫秒数（AWS/Codex 风格 Full-Jitter 指数退避 + Retry-After 优先）。
 */
export function computeBackoffDelayMs(
  attempt: number,
  error: ModelError,
  options: Pick<ModelResilienceOptions, 'baseDelayMs' | 'maxDelayMs' | 'random'> = {},
): { readonly delayMs: number; readonly usedRetryAfter: boolean } {
  const baseDelayMs = Math.max(1, options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS)
  const maxDelayMs = Math.max(baseDelayMs, options.maxDelayMs ?? DEFAULT_MAX_DELAY_MS)

  if (typeof error.retryAfterMs === 'number' && Number.isFinite(error.retryAfterMs) && error.retryAfterMs >= 0) {
    return {
      delayMs: Math.min(maxDelayMs, Math.round(error.retryAfterMs)),
      usedRetryAfter: true,
    }
  }

  const ceiling = Math.min(maxDelayMs, baseDelayMs * 2 ** Math.max(0, attempt - 1))
  const rnd = options.random ? options.random() : Math.random()
  const clampedRnd = Number.isFinite(rnd) ? Math.min(1, Math.max(0, rnd)) : 0.5
  return {
    delayMs: Math.round(ceiling * clampedRnd),
    usedRetryAfter: false,
  }
}

/** 可立即响应 AbortSignal 中断的轻量延迟函数，退出时自动清理监听器和定时器。 */
export function sleepInterruptible(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(signal.reason ?? new DOMException('aborted', 'AbortError'))
  if (ms <= 0) return Promise.resolve()

  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal.reason ?? new DOMException('aborted', 'AbortError'))
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    timer.unref?.()
    signal.addEventListener('abort', onAbort, { once: true })
  })
}
