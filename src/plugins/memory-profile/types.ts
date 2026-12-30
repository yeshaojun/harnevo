/**
 * 传统分层画像记忆插件（plugins/memory-profile）核心领域契约。
 *
 * 职责：定义经典的四层用户画像结构（背景 / 偏好 / 反馈 / 长期事实）、周期性巩固策略与可持久化快照。
 * 边界与依赖方向：仅依赖 `memory-core` 与 `kernel` 公开出口，不依赖 MindMem 或 UI。
 */

import type { ModelAdapter } from '../../kernel/index.js'
import type { EpisodicRetriever } from '../memory-core/index.js'

/** 传统分层画像的四类语义层（对标常规用户画像与 MEMORY.md 文件式分层组织）。 */
export type ProfileLayerKey = 'background' | 'preferences' | 'feedback' | 'facts'

/** 持久化分层画像数据结构（与静态记忆文件同构，支持渲染为可读 Markdown）。 */
export interface LayeredUserProfile {
  /** 用户背景、身份、技术栈与长期场景。 */
  readonly background: readonly string[]
  /** 用户偏好、交互习惯与表达风格。 */
  readonly preferences: readonly string[]
  /** 用户历史反馈、纠偏要求与明确约束。 */
  readonly feedback: readonly string[]
  /** 长期重要事实、项目约定与历史结论。 */
  readonly facts: readonly string[]
  /** 最近一次巩固覆盖到的最大轮次号。 */
  readonly lastConsolidatedTurn: number
  /** 最近一次巩固时间戳（ISO 8601）。 */
  readonly updatedAt: string
}

/** 传统分层画像提供者配置旋钮。 */
export interface LayeredProfileMemoryOptions {
  /** 用于周期性提取与合并画像的模型适配器（复用主模型并自动关闭 thinking）。 */
  readonly model: ModelAdapter
  /** 共享初筛检索器（与 MindMem 共用同一实例以严格控制变量）。 */
  readonly retriever?: EpisodicRetriever
  /** 每层画像允许保留的最大条目数，默认 12（防止画像无限膨胀）。 */
  readonly maxItemsPerLayer?: number
  /** 每次巩固批处理的最大新轮次数，默认 20。 */
  readonly consolidationBatchSize?: number
  /** 默认在线被动检索返回的情节条数上限，默认 8。 */
  readonly defaultMaxEvidenceRecords?: number
  /** 可选画像落盘路径（JSON 快照）；省略时仅驻留内存。 */
  readonly profileFilePath?: string
  /** 可选脱敏函数。 */
  readonly redactText?: (text: string) => string
}

/** 创建空的分层画像。 */
export function createEmptyLayeredProfile(): LayeredUserProfile {
  return {
    background: [],
    preferences: [],
    feedback: [],
    facts: [],
    lastConsolidatedTurn: 0,
    updatedAt: new Date(0).toISOString(),
  }
}

/**
 * 将分层画像渲染为人类可读的 Markdown 记忆块（风格类似静态 MEMORY.md 记忆文件）。
 */
export function formatLayeredProfileMarkdown(profile: LayeredUserProfile): string {
  const sections: Array<{ title: string; items: readonly string[] }> = [
    { title: '用户背景（Background）', items: profile.background },
    { title: '用户偏好（Preferences）', items: profile.preferences },
    { title: '用户反馈与约束（Feedback）', items: profile.feedback },
    { title: '长期事实（Facts）', items: profile.facts },
  ]
  const blocks: string[] = []
  for (const sec of sections) {
    if (sec.items.length === 0) continue
    blocks.push(`### ${sec.title}\n${sec.items.map((item) => `- ${item}`).join('\n')}`)
  }
  return blocks.join('\n\n')
}
