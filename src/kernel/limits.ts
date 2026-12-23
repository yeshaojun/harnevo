/** 内核内部的等待与资源底线；不依赖 Cordis、SDK 或存储。 */
import type { StopReason } from './types.js'
import type { Message } from './loop-types.js'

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
