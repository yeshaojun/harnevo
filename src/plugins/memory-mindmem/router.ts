/**
 * MindMem 快慢双路径路由器与快路径槽位精选器（router.ts）。
 *
 * 职责：将实验 001 验证出的规模/隐式触发拐点固化为透明、确定性、可测试的纯函数路由规则：
 * - `fast` 路径：零额外模型调用（~2ms），优先保留活跃硬约束/未闭环槽位 + 词法命中槽位；
 * - `auto` 路由：常规任务走 `fast`，在活跃槽位超阈值或出现隐式回指/模糊求助/高压情绪且词法弱命中时自动升档 `mind`。
 * 边界与依赖方向：纯函数模块，仅依赖 `memory-core` 与 `memory-mindmem/schema`。
 */

import {
  tokenizeForMemory,
  type EpisodicSearchHit,
} from '../memory-core/index.js'
import type { MindSlotEntry } from './schema.js'

/** 快路径优先保留的硬约束与高价值维度集合（防止日常任务静默违反团队红线或忘记挂起待办）。 */
const HIGH_PRIORITY_FAST_DIMENSIONS = new Set<string>([
  'relationship.boundaries',
  'shared.project_rules',
  'role.principles',
  'role.values_principles',
  'relationship.open_loop',
  'relationship.framework',
  'user.support_pattern',
])

/** 隐式回指、模糊历史追问、高压情绪或约定触发特征（零字面关键词时容易被 BM25 漏掉的信号）。 */
const IMPLICIT_CUE_PATTERN =
  /(?:之前那个|上次那个|上次说|之前答应|之前约定|前几天|那个东西|小东西|老地方|挂着|欠着|忘带|还记得|帮我翻|翻一下|脑子.*懵|发懵|卡壳|慌|报警|心情.*低落|心里闷|状态.*差|难受|焦虑|压力大|老规矩|按咱们|怎么搞|怎么办)/

/** 自动路由判定结果（用于白盒观测与轨迹记录）。 */
export interface AutoRouteDecision {
  readonly route: 'fast' | 'mind'
  readonly reason: 'no_slots' | 'slot_capacity_exceeded' | 'implicit_cue_weak_lexical' | 'fast_default'
  readonly activeSlotCount: number
  readonly implicitCueMatched: boolean
  readonly topLexicalScore: number
}

/**
 * 为 `fast` 快路径确定性挑选活跃状态槽（0 模型调用）。
 * 策略：仅考虑 `status === 'active'` 的槽位；先按词法相关度与硬约束优先级打分，
 * 确保关键红线/未闭环事项与当前主题相关状态优先进入上下文，同时严格受 `maxFastSlots` 上限约束。
 */
export function selectFastSlots(
  accessibleSlots: readonly MindSlotEntry[],
  userInput: string,
  maxFastSlots = 10,
): readonly MindSlotEntry[] {
  if (maxFastSlots <= 0) return []
  const activeSlots = accessibleSlots.filter((s) => s.status === 'active')
  if (activeSlots.length === 0) return []

  const queryTokens = new Set(tokenizeForMemory(userInput))
  const scored = activeSlots.map((slot) => {
    const isHighPriority = HIGH_PRIORITY_FAST_DIMENSIONS.has(slot.dimension)
    const slotText = [slot.dimension, slot.scope ?? '', slot.content].join(' ')
    const slotTokens = new Set(tokenizeForMemory(slotText))
    let overlap = 0
    for (const tok of queryTokens) {
      if (slotTokens.has(tok)) overlap += tok.length >= 2 ? 2 : 1
    }
    // 优先级：词法强相关 > 硬约束/open_loop > 其余最近更新槽位
    const priorityScore = overlap * 3 + (isHighPriority ? 4 : 0)
    return { slot, overlap, isHighPriority, priorityScore }
  })

  // 如果活跃槽位不多且总条数在上限内，直接保留全部活跃槽位（模拟短周期高性价比静态画像），按优先级与时间排序
  if (scored.length <= maxFastSlots) {
    return scored
      .sort((a, b) => b.priorityScore - a.priorityScore || b.slot.updatedAtTurn - a.slot.updatedAtTurn)
      .map((item) => item.slot)
  }

  // 超过容量上限时，只保留硬约束槽位与词法命中槽位，按分数截断
  const relevant = scored.filter((item) => item.isHighPriority || item.overlap > 0)
  const pool = relevant.length > 0 ? relevant : scored
  pool.sort((a, b) => b.priorityScore - a.priorityScore || b.slot.updatedAtTurn - a.slot.updatedAtTurn)
  return pool.slice(0, maxFastSlots).map((item) => item.slot)
}

/**
 * `auto` 模式的快慢双路径路由判定（纯确定性，无模型调用）。
 */
export function decideAutoRecallRoute(input: {
  readonly userInput: string
  readonly accessibleSlots: readonly MindSlotEntry[]
  readonly initialHits: readonly EpisodicSearchHit[]
  readonly autoMindSlotThreshold: number
}): AutoRouteDecision {
  const activeSlots = input.accessibleSlots.filter((s) => s.status === 'active')
  const activeSlotCount = activeSlots.length
  const topLexicalScore = input.initialHits[0]?.lexicalScore ?? 0
  const implicitCueMatched = IMPLICIT_CUE_PATTERN.test(input.userInput)

  if (activeSlotCount === 0) {
    return {
      route: 'fast',
      reason: 'no_slots',
      activeSlotCount,
      implicitCueMatched,
      topLexicalScore,
    }
  }

  // 拐点 1：活跃状态槽规模超过容量阈值，静态拼装开始出现挤压噪声，升级 Mind 精准过滤与溯源
  if (activeSlotCount > input.autoMindSlotThreshold) {
    return {
      route: 'mind',
      reason: 'slot_capacity_exceeded',
      activeSlotCount,
      implicitCueMatched,
      topLexicalScore,
    }
  }

  // 拐点 2：当前发言包含隐式回指/模糊求助/高压情绪信号，且 BM25 词法初筛命中偏弱，升级 Mind 走溯源反查
  if (implicitCueMatched && (input.initialHits.length === 0 || topLexicalScore < 1.5)) {
    return {
      route: 'mind',
      reason: 'implicit_cue_weak_lexical',
      activeSlotCount,
      implicitCueMatched,
      topLexicalScore,
    }
  }

  return {
    route: 'fast',
    reason: 'fast_default',
    activeSlotCount,
    implicitCueMatched,
    topLexicalScore,
  }
}
