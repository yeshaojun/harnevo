/**
 * 记忆-上下文无侵入桥接器（MemoryContextBridge）。
 *
 * 职责：实现内核 `ContextPolicy` 契约，在不改动极薄内核 `src/kernel/` 与现有压缩插件的前提下，
 * 在每轮上下文组装前执行记忆召回，并将召回结果透明拼接到系统提示词中，
 * 确保实际注入模型的记忆原文完整进入 `model_request` 轨迹快照（“模型可见 = 已记录”）。
 * 边界与依赖方向：仅依赖 `kernel` 公开出口与 `memory-core/types`。
 */

import type { ContextInput, ContextPolicy, Message } from '../../kernel/index.js'
import type { MemoryProvider, MemoryRecallResult } from './types.js'

/** MemoryContextBridge 构造配置。 */
export interface MemoryContextBridgeOptions {
  /** 被包装的底层上下文策略（如 BasicContext 或 ManagedContext）。 */
  readonly inner: ContextPolicy
  /** 负责执行在线召回的记忆提供者。 */
  readonly memory: MemoryProvider
  /** 可选因果截止轮次（评测时锁定历史边界）。 */
  readonly beforeTurn?: number
  /** 可选当前响应者可见性标识。 */
  readonly viewer?: string
  /** 可选当前场景描述。 */
  readonly scene?: string
  /** 可选角色简介。 */
  readonly roleSummary?: string
  /** 限制单轮注入的原始情节证据上限。 */
  readonly maxEvidenceRecords?: number
  /** 仅在每轮首次组装时召回还是每次模型步调用都召回，默认仅每轮针对最新 user 消息缓存一次避免工具循环内重复召回。 */
  readonly cachePerUserTurn?: boolean
  /** 可选白盒召回观测回调。 */
  readonly onRecall?: (result: MemoryRecallResult) => void
}

/** 从消息列表中提取最后一条用户发言。 */
function findLastUserContent(messages: readonly Message[]): string | undefined {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i]!
    if (msg.role === 'user' && msg.content.trim()) {
      return msg.content
    }
  }
  return undefined
}

/**
 * 将 `MemoryProvider` 无侵入接入 `ContextPolicy` 槽位的装饰器。
 */
export class MemoryContextBridge implements ContextPolicy {
  private lastUserKey: string | undefined
  private lastRecallResult: MemoryRecallResult | undefined

  constructor(private readonly options: MemoryContextBridgeOptions) {}

  /** 读取最近一次记忆召回的白盒结果。 */
  getLastRecallResult(): MemoryRecallResult | undefined {
    return this.lastRecallResult
  }

  /** 清空单轮召回缓存（例如新会话或切换实验探针时）。 */
  clearCache(): void {
    this.lastUserKey = undefined
    this.lastRecallResult = undefined
  }

  async assemble(input: ContextInput, signal: AbortSignal): Promise<readonly Message[]> {
    const latestUser = findLastUserContent(input.messages)
    if (!latestUser) {
      return this.options.inner.assemble(input, signal)
    }

    const cachePerUserTurn = this.options.cachePerUserTurn ?? true
    const turnKey = `${this.options.beforeTurn ?? 'live'}::${latestUser}`

    let recallResult: MemoryRecallResult
    if (cachePerUserTurn && this.lastUserKey === turnKey && this.lastRecallResult) {
      recallResult = this.lastRecallResult
    } else {
      const startedAt = Date.now()
      try {
        recallResult = await this.options.memory.recall(
          {
            userInput: latestUser,
            recentMessages: input.messages.slice(-10),
            ...(this.options.beforeTurn !== undefined ? { beforeTurn: this.options.beforeTurn } : {}),
            ...(this.options.viewer !== undefined ? { viewer: this.options.viewer } : {}),
            ...(this.options.scene !== undefined ? { scene: this.options.scene } : {}),
            ...(this.options.roleSummary !== undefined ? { roleSummary: this.options.roleSummary } : {}),
            ...(this.options.maxEvidenceRecords !== undefined
              ? { maxEvidenceRecords: this.options.maxEvidenceRecords }
              : {}),
          },
          signal,
        )
      } catch (error) {
        if (signal.aborted) {
          throw error
        }
        // Fail-Safe：记忆召回故障绝不阻断主循环，降级为无记忆并在观测结果留痕
        recallResult = {
          strategy: this.options.memory.strategy,
          contextBlock: '',
          recalledEpisodes: [],
          fallbackUsed: true,
          fallbackReason: error instanceof Error ? error.message : 'memory_recall_failed',
          latencyMs: Date.now() - startedAt,
        }
      }

      this.lastUserKey = turnKey
      this.lastRecallResult = recallResult
      this.options.onRecall?.(recallResult)
    }

    const augmentedSystemPrompt = recallResult.contextBlock.trim()
      ? `${input.systemPrompt}\n\n<memory_context strategy="${recallResult.strategy}">\n${recallResult.contextBlock.trim()}\n</memory_context>`
      : input.systemPrompt

    return this.options.inner.assemble(
      {
        ...input,
        systemPrompt: augmentedSystemPrompt,
      },
      signal,
    )
  }
}
