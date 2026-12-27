/**
 * 完整上下文管理 Cordis 服务（ManagedContext）与主模型复用摘要器工厂。
 *
 * 职责：实现内核 `ContextPolicy` 契约并挂载到 `ctx.context` 顶层白名单槽位；
 * 维护内存级 L2 前缀摘要缓存与最近一次压缩统计快照，并支持零额外配置复用当前 `ModelAdapter` 生成结构化摘要。
 * 边界与依赖方向：依赖 `cordis` 与 `kernel` 公开出口，不依赖具体模型 SDK、工具或 UI。
 */

import { Service, type Context } from 'cordis'
import type { ContextInput, ContextPolicy, Message, ModelAdapter } from '../../kernel/index.js'
import { assembleManagedContext, type StickyCompactionState, type StickyL1State } from './compactor.js'
import type { ContextSnapshotStats, ContextSummarizer, ManagedContextOptions } from './types.js'

declare module 'cordis' {
  interface Context {
    context: ContextPolicy
  }
}

const SUMMARY_SYSTEM_PROMPT = [
  '你是 Harnevo 的上下文压缩器。请将以下早期对话与工具探索记录浓缩为简洁、高保真的中文工作记忆摘要。',
  '必须按以下 4 点结构化输出（严禁编造未出现的事实，保留精确相对路径、符号名、行号与错误码）：',
  '1. 任务目标与用户约束',
  '2. 已确认的关键事实与证据（含文件路径/行号）',
  '3. 已完成的文件修改或被拒绝的权限操作',
  '4. 尚未完成的下一步事项',
  '控制在 600 字以内，不要输出寒暄。',
].join('\n')

/** 将待摘要的消息序列化为紧凑可读文本，防止嵌套角色触发网关校验限制。 */
function serializeMessagesForSummary(messages: readonly Message[]): string {
  const parts: string[] = []
  for (const msg of messages) {
    if (msg.role === 'user') {
      parts.push(`[USER] ${msg.content}`)
    } else if (msg.role === 'assistant') {
      const calls = msg.toolCalls.map(c => `${c.name}(${JSON.stringify(c.arguments).slice(0, 120)})`).join(', ')
      const body = [msg.content.trim(), calls ? `ToolCalls: ${calls}` : ''].filter(Boolean).join(' | ')
      parts.push(`[ASSISTANT] ${body}`)
    } else if (msg.role === 'tool') {
      const preview = msg.result.output.length > 600
        ? `${msg.result.output.slice(0, 600)}…`
        : msg.result.output
      parts.push(`[TOOL:${msg.result.status}] ${preview}`)
    }
  }
  return parts.join('\n')
}

/**
 * 复用当前主模型 `ModelAdapter` 构造 L2 语义摘要器（零额外 `.env` 配置）。
 * Why: 发送空 tools 列表并在模型支持时关闭原生思考，以最快速度、最低输出 Token 生成结构化工作记忆。
 */
export function createModelContextSummarizer(
  getModel: () => ModelAdapter | undefined,
  options: { readonly maxOutputTokens?: number } = {},
): ContextSummarizer {
  const maxOutputTokens = options.maxOutputTokens ?? 1024
  return async (messagesToSummarize, existingSummary, signal) => {
    const model = getModel()
    if (!model) {
      throw new Error('summary_model_unavailable')
    }
    const serialized = serializeMessagesForSummary(messagesToSummarize)
    const userBody = existingSummary
      ? `已有前序摘要：\n${existingSummary}\n\n新增待归并记录：\n${serialized}`
      : `待归并记录：\n${serialized}`

    const disableThinking = model.thinkingModes.includes('disabled')
    const prepared = await model.prepare(
      {
        messages: [
          { role: 'system', content: SUMMARY_SYSTEM_PROMPT },
          { role: 'user', content: userBody },
        ],
        tools: [],
        ...(disableThinking ? { thinking: 'disabled' as const } : {}),
        maxOutputTokens,
      },
      signal,
    )
    const response = await prepared.invoke(signal)
    const text = response.message.content.trim()
    if (!text) {
      throw new Error('summary_empty_response')
    }
    return text
  }
}

/**
 * 完整上下文管理服务（挂载于 `ctx.context`，可与 `BasicContext` 互换对照）。
 */
export class ManagedContext extends Service implements ContextPolicy {
  private readonly summaryCache = new Map<string, string>()
  private readonly stickyRef: { current?: StickyCompactionState } = {}
  private readonly stickyL1Ref: { current?: StickyL1State } = {}
  private lastStats: ContextSnapshotStats | undefined

  constructor(ctx: Context, private readonly options: ManagedContextOptions = {}) {
    super(ctx, 'context')
    ctx.effect(() => () => {
      this.summaryCache.clear()
      this.stickyRef.current = undefined
      this.stickyL1Ref.current = undefined
      this.lastStats = undefined
    }, 'context-managed:cleanup')
  }

  /** 读取最近一次上下文组装的脱敏压缩观测统计。 */
  getLastStats(): ContextSnapshotStats | undefined {
    return this.lastStats ? { ...this.lastStats } : undefined
  }

  /** 清空内存摘要缓存与粘性压缩边界（例如切换会话或重置实验时）。 */
  clearCache(): void {
    this.summaryCache.clear()
    this.stickyRef.current = undefined
    this.stickyL1Ref.current = undefined
  }

  /** 组装本次入模上下文：按分工具粘性 L1 微压缩 → 粘性 L2 语义摘要/降级 → 硬上限兜底顺序执行。 */
  async assemble(input: ContextInput, signal: AbortSignal): Promise<readonly Message[]> {
    const { messages, stats } = await assembleManagedContext(
      input,
      signal,
      this.options,
      this.summaryCache,
      this.stickyRef,
      this.stickyL1Ref,
    )
    this.lastStats = stats
    this.options.onSnapshot?.(stats)
    return messages
  }
}
