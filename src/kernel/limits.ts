/** 内核内部的等待与资源底线；不依赖 Cordis、SDK 或存储。 */
import type { StopReason } from './types.js'
import type { Message, ModelUsage, TokenUsageSummary } from './loop-types.js'

/** 运行内部控制异常，不向模型或终端泄露供应商原始错误。 */
export class LoopFault extends Error {
  constructor(readonly stopReason: StopReason, readonly detail: string) {
    super(detail)
  }
}

export function abortFault(signal: AbortSignal): LoopFault {
  return signal.reason instanceof LoopFault ? signal.reason : new LoopFault('cancelled', 'cancelled')
}

/** 独立作用域在退出时清理计时器与父信号订阅，避免每轮积累监听器。 */
export function deadline(parent: AbortSignal | undefined, ms: number, detail: string): { signal: AbortSignal; dispose(): void } {
  const controller = new AbortController()
  const cancel = () => controller.abort(parent ? abortFault(parent) : undefined)
  parent?.addEventListener('abort', cancel, { once: true })
  const timer = setTimeout(() => controller.abort(new LoopFault('timeout', detail)), ms)
  if (parent?.aborted) cancel()
  return {
    signal: controller.signal,
    dispose() { clearTimeout(timer); parent?.removeEventListener('abort', cancel) },
  }
}

/**
 * 可暂停的超时作用域：允许在等待外部人工确认（如权限审批）期间暂停单步执行倒计时，
 * 同时始终保持对父取消信号（run.signal）的即时响应，绝不绕过运行级取消或总时长底线。
 */
export function pausableDeadline(
  parent: AbortSignal | undefined,
  ms: number,
  detail: string,
): { signal: AbortSignal; pause(): void; resume(): void; dispose(): void } {
  const controller = new AbortController()
  const cancel = () => controller.abort(parent ? abortFault(parent) : undefined)
  parent?.addEventListener('abort', cancel, { once: true })

  let remainingMs = ms
  let startedAt = performance.now()
  let pauseDepth = 0
  let disposed = false
  let timer: ReturnType<typeof setTimeout> | undefined

  const arm = () => {
    if (disposed || controller.signal.aborted) return
    if (remainingMs <= 0) {
      controller.abort(new LoopFault('timeout', detail))
      return
    }
    startedAt = performance.now()
    timer = setTimeout(() => {
      timer = undefined
      remainingMs = 0
      controller.abort(new LoopFault('timeout', detail))
    }, Math.ceil(remainingMs))
  }

  if (parent?.aborted) {
    cancel()
  } else {
    arm()
  }

  return {
    signal: controller.signal,
    pause() {
      if (disposed || controller.signal.aborted) return
      if (pauseDepth === 0 && timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
        remainingMs = Math.max(0, remainingMs - (performance.now() - startedAt))
      }
      pauseDepth += 1
    },
    resume() {
      if (pauseDepth === 0) return
      pauseDepth -= 1
      if (pauseDepth === 0 && !disposed && !controller.signal.aborted) {
        if (parent?.aborted) {
          cancel()
        } else {
          arm()
        }
      }
    },
    dispose() {
      disposed = true
      if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
      }
      parent?.removeEventListener('abort', cancel)
    },
  }
}

/** Why: AbortSignal 只是取消请求；即使端口不响应，也必须有界停止等待并处理晚到拒绝。 */
export function interruptible<T>(work: () => Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(abortFault(signal))
  return new Promise<T>((resolve, reject) => {
    const cleanup = () => signal.removeEventListener('abort', cancel)
    const cancel = () => { cleanup(); reject(abortFault(signal)) }
    signal.addEventListener('abort', cancel, { once: true })
    Promise.resolve().then(() => {
      if (signal.aborted) throw abortFault(signal)
      return work()
    }).then(
      value => { cleanup(); signal.aborted ? reject(abortFault(signal)) : resolve(value) },
      error => { cleanup(); reject(signal.aborted ? abortFault(signal) : error) },
    )
  })
}

/** UTF-8 字节限制；尾部不产生截断多字节字符，标记本身也计入额度。 */
export function limitText(text: string, maxBytes: number): string {
  const encoder = new TextEncoder()
  const bytes = encoder.encode(text)
  if (bytes.length <= maxBytes) return text
  const suffix = '\n[output truncated]'
  const marker = encoder.encode(suffix)
  const decoder = new TextDecoder()
  if (marker.length >= maxBytes) return decoder.decode(marker.subarray(0, maxBytes), { stream: true })
  // Why: 前缀解码器可能保留半个字符，不能复用它解码标记，否则会补出越界的替换字符。
  return decoder.decode(bytes.subarray(0, maxBytes - marker.length), { stream: true }) + suffix
}

/** 上下文插件可选择材料，但不得留下孤立结果、重复 ID 或未配对的调用。 */
export function assertPairedHistory(messages: readonly Message[]): void {
  if (!Array.isArray(messages)) throw new LoopFault('error', 'invalid_context')
  const pending = new Set<string>()
  const seen = new Set<string>()
  for (const message of messages) {
    if (message.role === 'tool') {
      if (!pending.delete(message.result.callId)) throw new LoopFault('error', 'invalid_context')
    } else {
      if (pending.size) throw new LoopFault('error', 'invalid_context')
      if (message.role === 'assistant') {
        for (const call of message.toolCalls) {
          if (!call.id || seen.has(call.id)) throw new LoopFault('error', 'invalid_context')
          seen.add(call.id); pending.add(call.id)
        }
      }
    }
  }
  if (pending.size) throw new LoopFault('error', 'invalid_context')
}

/**
 * 合并多条 `ModelUsage` 为一份统一口径的累计 `ModelUsage`（忽略 undefined 条目）。
 * 无任何合法条目时返回 undefined。
 */
export function aggregateModelUsage(usages: readonly (ModelUsage | undefined)[]): ModelUsage | undefined {
  let count = 0
  let inputTokens = 0
  let outputTokens = 0
  let cachedInputTokens = 0
  let hasCached = false
  let cacheCreationInputTokens = 0
  let hasCacheCreation = false

  for (const u of usages) {
    if (!u) continue
    if (
      !Number.isSafeInteger(u.inputTokens) ||
      u.inputTokens < 0 ||
      !Number.isSafeInteger(u.outputTokens) ||
      u.outputTokens < 0
    ) {
      continue
    }
    count += 1
    inputTokens += u.inputTokens
    outputTokens += u.outputTokens
    if (
      typeof u.cachedInputTokens === 'number' &&
      Number.isSafeInteger(u.cachedInputTokens) &&
      u.cachedInputTokens >= 0 &&
      u.cachedInputTokens <= u.inputTokens
    ) {
      cachedInputTokens += u.cachedInputTokens
      hasCached = true
    }
    if (
      typeof u.cacheCreationInputTokens === 'number' &&
      Number.isSafeInteger(u.cacheCreationInputTokens) &&
      u.cacheCreationInputTokens >= 0
    ) {
      cacheCreationInputTokens += u.cacheCreationInputTokens
      hasCacheCreation = true
    }
  }

  if (count === 0) return undefined
  return {
    inputTokens,
    outputTokens,
    ...(hasCached ? { cachedInputTokens } : {}),
    ...(hasCacheCreation ? { cacheCreationInputTokens } : {}),
  }
}

/** 将累计 `ModelUsage` 展开为含未缓存输入与缓存命中率的完整统计摘要。 */
export function summarizeTokenUsage(usage: ModelUsage | undefined): TokenUsageSummary | undefined {
  if (!usage) return undefined
  const totalTokens = usage.inputTokens + usage.outputTokens
  const hasCached =
    typeof usage.cachedInputTokens === 'number' &&
    Number.isSafeInteger(usage.cachedInputTokens) &&
    usage.cachedInputTokens >= 0
  const cachedInputTokens = hasCached ? Math.min(usage.inputTokens, usage.cachedInputTokens!) : undefined
  const uncachedInputTokens =
    cachedInputTokens !== undefined ? Math.max(0, usage.inputTokens - cachedInputTokens) : undefined
  const cacheHitRate =
    cachedInputTokens !== undefined
      ? (usage.inputTokens > 0 ? cachedInputTokens / usage.inputTokens : 0)
      : undefined
  const cacheCreationInputTokens =
    typeof usage.cacheCreationInputTokens === 'number' &&
    Number.isSafeInteger(usage.cacheCreationInputTokens) &&
    usage.cacheCreationInputTokens >= 0
      ? usage.cacheCreationInputTokens
      : undefined

  return {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    totalTokens,
    ...(cachedInputTokens !== undefined ? { cachedInputTokens, uncachedInputTokens, cacheHitRate } : {}),
    ...(cacheCreationInputTokens !== undefined ? { cacheCreationInputTokens } : {}),
  }
}
