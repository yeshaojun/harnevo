/**
 * 记忆模块共享领域契约（plugins/memory-core）。
 *
 * 职责：定义与具体记忆流派无关的核心端口（MemoryProvider、EpisodicRetriever）、
 * 情节记录 IR（EpisodicTurn，支持时间截断与可见性边界）、召回/巩固观测指标与持久化版本。
 * 边界与依赖方向：仅依赖 `kernel` 公开类型出口；不依赖具体模型 SDK、工具、UI 或任何特定记忆实现。
 */

import type { Message, ModelUsage } from '../../kernel/index.js'

/** 记忆数据落盘 Schema 版本号。 */
export const MEMORY_FORMAT_VERSION = 1 as const

/** 记忆策略标识：覆盖无记忆对照、传统分层画像、论文 MindMem 与 Oracle 参考上限。 */
export type MemoryStrategy = 'none' | 'profile' | 'mindmem' | 'oracle'

/**
 * 原始情节库中的单条交互记录（不可变事实原子）。
 * Why: 所有长期状态（无论是画像还是心智状态槽）都必须可追溯回带时间坐标与可见性边界的原始情节。
 */
export interface EpisodicTurn {
  /** 全局唯一稳定标识（例如 s01_t03）。 */
  readonly id: string
  /** 所属会话标识（例如 session-01）。 */
  readonly sessionId: string
  /** 跨会话严格递增的全局轮次序号，用于执行因果截断（beforeTurn）。 */
  readonly turnIndex: number
  /** 交互发生时间（ISO 8601 或可读逻辑日期，如 2026-11-01T10:00:00Z）。 */
  readonly timestamp: string
  /** 发言者标识（user / assistant 或具体角色名）。 */
  readonly speaker: string
  /** 已脱敏的发言正文。 */
  readonly content: string
  /** 可选场景或主题描述（用于多场景/群聊区分）。 */
  readonly scene?: string
  /** 可选可见性白名单；省略表示对所有角色可见。 */
  readonly visibleTo?: readonly string[]
}

/** 情节库初筛检索参数。 */
export interface EpisodicSearchQuery {
  /** 当前查询文本（通常为当前用户发言或结合近期对话的检索词）。 */
  readonly query: string
  /** 最多返回的候选条数。 */
  readonly topK: number
  /** 严格因果截止轮次：仅允许访问 turnIndex < beforeTurn 的历史情节。 */
  readonly beforeTurn?: number
  /** 当前响应者标识：仅允许访问对其可见的历史情节。 */
  readonly viewer?: string
  /** 时间新鲜度辅助加权（0..1，默认 0.12）。 */
  readonly recencyWeight?: number
}

/** 单条情节初筛命中结果。 */
export interface EpisodicSearchHit {
  readonly episode: EpisodicTurn
  /** 综合相关性得分（越大越靠前）。 */
  readonly score: number
  /** 词法/BM25 相关性得分。 */
  readonly lexicalScore: number
  /** 归一化时间新鲜度得分（0..1）。 */
  readonly recencyScore: number
}

/**
 * 可插拔情节初筛检索器端口。
 * Why: 传统画像与 MindMem 共用同一初筛器实例即可严格控制变量；未来需要接入向量 Embedding 时可无痛替换。
 */
export interface EpisodicRetriever {
  search(
    episodes: readonly EpisodicTurn[],
    query: EpisodicSearchQuery,
  ): Promise<readonly EpisodicSearchHit[]> | readonly EpisodicSearchHit[]
}

/** 单轮在线记忆召回请求。 */
export interface MemoryRecallRequest {
  /** 当前轮用户的输入发言。 */
  readonly userInput: string
  /** 当前会话内尚未归档的近期本地对话消息。 */
  readonly recentMessages?: readonly Message[]
  /** 严格因果截止轮次（评测时防未来信息泄露）。 */
  readonly beforeTurn?: number
  /** 当前响应者可见性标识。 */
  readonly viewer?: string
  /** 当前场景简要描述。 */
  readonly scene?: string
  /** 当前角色/助手职责简介。 */
  readonly roleSummary?: string
  /** 注入主生成器的最大原始情节证据条数上限（用于跨方案公平对照）。 */
  readonly maxEvidenceRecords?: number
}

/** 单轮在线记忆召回结果（白盒可观测，可直接记入轨迹与评测归因）。 */
export interface MemoryRecallResult {
  /** 产生本次召回结果的记忆策略。 */
  readonly strategy: MemoryStrategy
  /** 准备注入模型上下文的格式化记忆块；为空字符串表示本轮无相关记忆。 */
  readonly contextBlock: string
  /** 实际提供给主生成器的原始情节证据列表（受 maxEvidenceRecords 约束）。 */
  readonly recalledEpisodes: readonly EpisodicTurn[]
  /** 被激活/选中的状态槽或画像条目 ID（用于定位召回路径）。 */
  readonly selectedSlotIds?: readonly string[]
  /** 仅 MindMem 使用的在线心智推理建议（绝不回写为历史事实）。 */
  readonly thinking?: string
  /** 本次召回是否触发了异常/格式错误降级。 */
  readonly fallbackUsed: boolean
  /** 降级原因说明（脱敏）。 */
  readonly fallbackReason?: string
  /** 本次在线召回额外耗时（毫秒）。 */
  readonly latencyMs: number
  /** 本次在线召回消耗的额外模型 Token（如有）。 */
  readonly usage?: ModelUsage
  /** 面向评测诊断的扩展白盒信息（例如初筛 ID vs 溯源补回 ID）。 */
  readonly debugMetadata?: Readonly<Record<string, unknown>>
}

/** 一次记忆巩固/更新执行的统计结果。 */
export interface MemoryConsolidationResult {
  /** 本次新消化处理的情节条数。 */
  readonly processedTurns: number
  /** 长期记忆状态是否发生实质更新。 */
  readonly updated: boolean
  /** 巩固耗时（毫秒）。 */
  readonly latencyMs: number
  /** 本次巩固消耗的模型 Token（如有）。 */
  readonly usage?: ModelUsage
  /** 简短状态摘要（脱敏）。 */
  readonly summary?: string
}

/**
 * 统一记忆提供者端口：不同记忆流派（传统分层画像 / MindMem / NoMem / Oracle）均实现同一契约。
 */
export interface MemoryProvider {
  readonly strategy: MemoryStrategy
  /** 将已完成的历史交互轮次写入情节库。 */
  ingest(turns: readonly EpisodicTurn[], signal?: AbortSignal): Promise<void>
  /** 执行周期性或异步的长期记忆巩固（提取/修订画像或状态槽）。 */
  consolidate(signal: AbortSignal): Promise<MemoryConsolidationResult>
  /** 根据当前用户输入与上下文执行在线记忆召回。 */
  recall(request: MemoryRecallRequest, signal: AbortSignal): Promise<MemoryRecallResult>
  /** 导出当前长期记忆的可读只读快照，供白盒观测与测试断言。 */
  snapshot(): Readonly<Record<string, unknown>>
  /** 重置内部记忆状态（用于多场景隔离评测）。 */
  reset(): Promise<void> | void
}
