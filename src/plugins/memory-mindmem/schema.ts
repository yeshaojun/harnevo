/**
 * MindMem 心智状态槽 Schema 与核心领域契约（plugins/memory-mindmem）。
 *
 * 职责：复现并工程适配 arXiv:2611.16223v1 的可配置多维状态槽模型（含 text 叙事槽与 structured 结构化槽）、
 * 溯源指针（provenance）、情境作用域（scope）、时效状态（active/superseded/closed）与认知层级（observed/inferred）。
 * 边界与依赖方向：仅依赖 `kernel` 与 `memory-core` 公开出口，不依赖 `memory-profile` 或 UI。
 */

import type { ModelAdapter } from '../../kernel/index.js'
import type { EpisodicRetriever } from '../memory-core/index.js'

/** 状态槽表示类型：text 为连贯叙事综合，structured 为离散键值条目。 */
export type MindSlotType = 'text' | 'structured'

/** 单条状态槽的时效生命周期状态。 */
export type MindSlotStatus = 'active' | 'superseded' | 'closed'

/** 认知来源分层：区分用户明确陈述/客观观察（observed）与模型审慎推断（inferred）。 */
export type MindEpistemicKind = 'observed' | 'inferred'

/** 状态槽维度定义（支持跨领域自定义 Schema）。 */
export interface MindSlotDimensionDef {
  /** 稳定维度标识（如 user.goal / relationship.boundaries）。 */
  readonly id: string
  /** 所属语义家族（user / role / relationship / shared 等）。 */
  readonly family: string
  /** 槽位类型。 */
  readonly type: MindSlotType
  /** 面向巩固器与 Mind 推理器的中文语义说明。 */
  readonly description: string
}

/** 一套完整的可配置 MindMem 状态槽 Schema。 */
export interface MindSlotSchema {
  readonly name: string
  readonly description: string
  readonly dimensions: readonly MindSlotDimensionDef[]
}

/** 持久化存储的单条状态槽记录（强绑定原始情节溯源指针）。 */
export interface MindSlotEntry {
  /** 简短稳定条目 ID（例如 s1、s2），便于 Mind 在 JSON 中精确引用。 */
  readonly id: string
  /** 所属维度 ID。 */
  readonly dimension: string
  /** 槽位类型（继承自维度定义）。 */
  readonly type: MindSlotType
  /** 精炼的状态描述文本。 */
  readonly content: string
  /** 适用情境作用域（例如“平时常规沟通”与“上线高压排障期”共存，防止粗暴覆盖）。 */
  readonly scope?: string
  /** 生命周期状态：active 有效，superseded 已被新事实取代，closed 未闭环事项已结案。 */
  readonly status: MindSlotStatus
  /** 认知来源：observed 为客观观测，inferred 为审慎推断。 */
  readonly epistemic: MindEpistemicKind
  /** 指向 EpisodicStore 中支撑本状态的原始对话轮次 ID（溯源反查核心指针）。 */
  readonly sourceEpisodeIds: readonly string[]
  /** 最近一次修订对应的对话轮次序号。 */
  readonly updatedAtTurn: number
  /** 可选可见性约束（从源情节继承，防止跨角色私密信息泄露）。 */
  readonly visibleTo?: readonly string[]
}

/** MindMem 完整持久化状态快照。 */
export interface MindMemoryState {
  readonly schemaName: string
  readonly nextSlotSeq: number
  readonly entries: readonly MindSlotEntry[]
  readonly lastConsolidatedTurn: number
  readonly updatedAt: string
}

/** 记忆运行档位：off 关闭、fast 零延迟快路径、auto 快慢智能路由、mind 每轮全量 Mind 推理。 */
export type MemoryMode = 'off' | 'fast' | 'auto' | 'mind'

/** 将外部输入字符串归一化为合法 MemoryMode，非法时返回 null。 */
export function normalizeMemoryMode(raw: string): MemoryMode | null {
  const normalized = raw.trim().toLowerCase()
  if (normalized === 'off' || normalized === 'fast' || normalized === 'auto' || normalized === 'mind') {
    return normalized
  }
  return null
}

/** 面向 CLI / Web 展示的简洁记忆模式标签。 */
export function formatMemoryModeLabel(mode: MemoryMode): string {
  switch (mode) {
    case 'off':
      return 'off（已关闭）'
    case 'fast':
      return 'fast（2ms 快路径）'
    case 'auto':
      return 'auto（快慢双路径）'
    case 'mind':
      return 'mind（全量心智推理）'
  }
}

/** 面向 CLI / Web / 轨迹观测的脱敏结构化记忆运行快照。 */
export interface MemoryRuntimeSnapshot {
  readonly mode: MemoryMode
  readonly schemaName: string
  readonly episodeCount: number
  readonly pendingEpisodeCount: number
  readonly activeSlotCount: number
  readonly totalSlotCount: number
  readonly lastConsolidatedTurn: number
  readonly updatedAt: string
  readonly entries: readonly MindSlotEntry[]
}

/** MindMem 提供者配置旋钮。 */
export interface MindMemMemoryOptions {
  /** 复用主模型适配器（用于异步状态巩固与在线单步 Mind 推理）。 */
  readonly model: ModelAdapter
  /** 可选专用 Mind 推理模型；省略时复用 model。 */
  readonly mindModel?: ModelAdapter
  /** 初始记忆运行模式；默认 `'mind'` 保持实验向后兼容，主干运行时按需传 `'auto'`。 */
  readonly initialMode?: MemoryMode
  /** 可选状态槽 Schema；默认使用面向工程与个人协作的 AGENT_COLLAB_SCHEMA。 */
  readonly schema?: MindSlotSchema
  /** 共享初筛检索器（与传统 Profile 共用同一实例以严格控制变量）。 */
  readonly retriever?: EpisodicRetriever
  /** 初筛送入 Mind 的候选情节数量，默认 12。 */
  readonly initialCandidateK?: number
  /** 最终提供给主生成器的原始情节证据条数上限，默认 8（与对照方案保持一致）。 */
  readonly defaultMaxEvidenceRecords?: number
  /** auto 模式下活跃状态槽超过该数量时自动升档 Mind 推理，默认 12。 */
  readonly autoMindSlotThreshold?: number
  /** fast 快路径单轮最多拼装的活跃状态槽条数，默认 10。 */
  readonly maxFastSlots?: number
  /** 每次异步巩固批处理的最大新轮次数，默认 16。 */
  readonly consolidationBatchSize?: number
  /** 状态库保留的活跃/历史总条目上限，默认 80。 */
  readonly maxTotalEntries?: number
  /** 可选情节库 JSONL 落盘路径（`<runsDirectory>/memory/episodes.jsonl`）。 */
  readonly episodesFilePath?: string
  /** 可选状态快照落盘路径（`<runsDirectory>/memory/mind-state.json`）。 */
  readonly stateFilePath?: string
  /** 可选脱敏函数。 */
  readonly redactText?: (text: string) => string
}

/**
 * 预设 Schema 1：面向 Harnevo 工程/个人协作 Agent 的精简 14 维状态模型。
 * 覆盖用户状态、助手原则、协作关系动态（边界/未闭环事项/转折点）与项目共享规则。
 */
export const AGENT_COLLAB_SCHEMA: MindSlotSchema = {
  name: 'agent-collab-14',
  description: '面向编码与个人协作 Agent 的 14 维心智状态模型',
  dimensions: [
    // User (5)
    { id: 'user.background', family: 'user', type: 'text', description: '用户真实身份、岗位背景、负责系统与长期工作语境' },
    { id: 'user.preference.interaction', family: 'user', type: 'structured', description: '用户沟通风格与回复粒度偏好（须标明适用情境 scope）' },
    { id: 'user.preference.technical', family: 'user', type: 'structured', description: '用户的技术栈、代码风格、工具偏好与质量习惯' },
    { id: 'user.goal', family: 'user', type: 'structured', description: '用户正在推进的长期目标、截止节点、上线/面试等核心事项及进展' },
    { id: 'user.support_pattern', family: 'user', type: 'structured', description: '用户处于高压、疲惫、卡壳或焦虑时的有效协助方式（与平时习惯区分）' },
    // Role (2)
    { id: 'role.principles', family: 'role', type: 'structured', description: '助手在协作中既定的工作原则、核验纪律与不可妥协底线' },
    { id: 'role.persona_style', family: 'role', type: 'text', description: '助手的定位、协作语气与角色边界' },
    // Relationship (4)
    { id: 'relationship.state', family: 'relationship', type: 'text', description: '双方当前协作阶段、信任默契度与互动氛围演变' },
    { id: 'relationship.boundaries', family: 'relationship', type: 'structured', description: '用户明确提出的红线、拒绝做法、权限限制与沟通禁区' },
    { id: 'relationship.open_loop', family: 'relationship', type: 'structured', description: '双方约定但尚未闭环的待办、承诺、暂缓事项或待回访问题' },
    { id: 'relationship.turning_point', family: 'relationship', type: 'structured', description: '改变协作方式或建立深度信任的关键共同经历（如共同排障/复盘）' },
    // Shared Context (3)
    { id: 'shared.project_rules', family: 'shared', type: 'structured', description: '项目既定架构规则、环境约束、发布窗口与硬性约定' },
    { id: 'shared.key_events', family: 'shared', type: 'structured', description: '具有决策或情绪分量的重要历史事件（线上事故、评审结果等）' },
    { id: 'shared.history_changes', family: 'shared', type: 'structured', description: '推翻旧方案或替代旧事实的关键技术/计划变更记录' },
  ],
}

/**
 * 预设 Schema 2：面向论文同款长期陪伴/角色对话场景的 14 维核心模型（提炼自 arXiv:2611.16223v1 Tables A1-A2）。
 */
export const COMPANION_DIALOGUE_SCHEMA: MindSlotSchema = {
  name: 'companion-dialogue-14',
  description: '提炼自 MindMem 论文七大家族的 14 维长期对话与关系演化模型',
  dimensions: [
    // User (6)
    { id: 'user.reality_context', family: 'user', type: 'text', description: '真实用户的生活与工作现实背景' },
    { id: 'user.preference.life', family: 'user', type: 'structured', description: '用户的生活偏好、禁忌与日常习惯' },
    { id: 'user.preference.interaction', family: 'user', type: 'structured', description: '用户的互动风格与表达偏好（区分常规与特殊情境）' },
    { id: 'user.goal', family: 'user', type: 'structured', description: '用户的近期/长期个人目标、重要考核或面试进展' },
    { id: 'user.psychology_pattern', family: 'user', type: 'structured', description: '用户的心理触发模式、焦虑来源与压力反应' },
    { id: 'user.support_pattern', family: 'user', type: 'structured', description: '用户在不同情绪与关系阶段真正受用的支持方式' },
    // Role (2)
    { id: 'role.identity', family: 'role', type: 'text', description: '角色身份、定位与一贯表达风格' },
    { id: 'role.values_principles', family: 'role', type: 'structured', description: '角色坚持的核心原则与行事底线' },
    // Relationship (4)
    { id: 'relationship.stage', family: 'relationship', type: 'text', description: '双方当前关系阶段、亲疏距离与信任演化轨迹' },
    { id: 'relationship.framework', family: 'relationship', type: 'structured', description: '双方共同确立的相处规则、边界与承诺' },
    { id: 'relationship.gift', family: 'relationship', type: 'structured', description: '互相赠予、出借、留存或托付的物品与信物记录' },
    { id: 'relationship.open_loop', family: 'relationship', type: 'structured', description: '双方尚未兑现的约定、悬而未决的心事或共同计划' },
    // Shared Context (2)
    { id: 'memory.emotional_event', family: 'shared', type: 'structured', description: '具有强烈情感分量或关系转折意义的共同经历' },
    { id: 'storyworld.state', family: 'shared', type: 'structured', description: '既定世界观规则、环境限制与重要客观事实' },
  ],
}

/** 创建空的 MindMem 状态快照。 */
export function createEmptyMindState(schema: MindSlotSchema): MindMemoryState {
  return {
    schemaName: schema.name,
    nextSlotSeq: 1,
    entries: [],
    lastConsolidatedTurn: 0,
    updatedAt: new Date(0).toISOString(),
  }
}

/** 判断某条状态槽在指定因果/可见性边界下是否可读。 */
export function isSlotAccessible(
  entry: MindSlotEntry,
  scope: { readonly beforeTurn?: number; readonly viewer?: string },
): boolean {
  if (scope.beforeTurn !== undefined && entry.updatedAtTurn >= scope.beforeTurn) {
    return false
  }
  if (scope.viewer !== undefined && entry.visibleTo && entry.visibleTo.length > 0) {
    return entry.visibleTo.includes(scope.viewer)
  }
  return true
}
