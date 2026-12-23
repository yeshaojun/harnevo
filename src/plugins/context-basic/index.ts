/**
 * 基础上下文服务公开出口：稳定系统指令 + 当前运行的有序消息。
 * 依赖方向：Cordis 装配与 kernel 契约；不调用模型、不规划、不压缩历史。
 */
import { Service, type Context } from 'cordis'
import type { ContextInput, ContextPolicy, Message } from '../../kernel/index.js'

declare module 'cordis' { interface Context { context: ContextPolicy } }

/** 基础上下文配置；字节限制是资源底线，不冒充模型精确 Token 窗口。 */
export interface BasicContextOptions {
  /** 完整消息 JSON 的 UTF-8 上限，默认 128 KiB。 */
  maxBytes?: number
  /** 发送前清理已知秘密；供应商不透明续接状态不经普通文本改写。 */
  redactText?: (text: string) => string
}

/** 无隐藏状态的上下文组装服务。 */
export class BasicContext extends Service implements ContextPolicy {
  constructor(ctx: Context, private readonly options: BasicContextOptions = {}) { super(ctx, 'context') }

  /** 逐次生成快照；过大时明确失败，保留原历史，不自动裁掉工具结果。 */
  async assemble(input: ContextInput, signal: AbortSignal): Promise<readonly Message[]> {
    signal.throwIfAborted()
    const redact = this.options.redactText ?? (value => value)
    const messages: Message[] = [{ role: 'system', content: redact(input.systemPrompt) }, ...structuredClone(input.messages)]
    for (const message of messages) {
      if (message.role === 'tool') {
        Object.assign(message, { result: { ...message.result, output: redact(message.result.output), rawOutput: undefined } })
      } else Object.assign(message, { content: redact(message.content) })
    }
    if (Buffer.byteLength(JSON.stringify(messages)) > (this.options.maxBytes ?? 128 * 1024)) throw new Error('context_too_large')
    return messages
  }
}
