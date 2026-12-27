/**
 * 完整上下文管理插件（plugins/context-managed）核心契约定义。
 *
 * 职责：定义上下文策略标识、阶梯压缩档位（L1 微压缩 / L2 语义摘要 / 失败降级滑窗）、
 * 摘要器回调协议以及面向轨迹与 Web 面板的白盒压缩观测快照。
 * 边界与依赖方向：仅依赖 `kernel` 公开类型出口，严禁依赖具体模型 SDK、工具或交互层。
 */

import type { Message } from '../../kernel/index.js'

/** 可选上下文策略：managed（阶梯压缩完整管理，默认）与 basic（原始无损对照基线）。 */
export type ContextStrategy = 'managed' | 'basic'

/** 单次入模组装实际触发的上下文压缩档位。 */
export type CompactionStage = 'none' | 'l1_micro' | 'l2_summary' | 'l2_fallback_trim'

/** 单次 `assemble()` 的白盒可观测统计快照（不含任何敏感原文）。 */
export interface ContextSnapshotStats {
  /** 当前策略标识。 */
  readonly strategy: ContextStrategy
  /** 本次组装触发的最高压缩档位。 */
  readonly stage: CompactionStage
  /** 压缩前完整入模 JSON 的 UTF-8 字节数。 */
  readonly rawBytes: number
  /** 压缩后实际入模 JSON 的 UTF-8 字节数。 */
  readonly finalBytes: number
  /** 本次节省的 UTF-8 字节数（>= 0）。 */
  readonly savedBytes: number
  /** 当前配置的上下文硬字节上限。 */
  readonly maxBytes: number
  /** 压缩前消息条数（含 system）。 */
  readonly messageCountBefore: number
  /** 压缩后消息条数（含 system）。 */
  readonly messageCountAfter: number
  /** L1 微压缩折叠的历史 tool_result 条数。 */
  readonly compactedToolResults: number
  /** L2 语义摘要或降级滑窗归并的早期消息条数。 */
  readonly summarizedMessages: number
  /** 本次 L2 摘要是否命中前缀缓存（避免重复调用摘要模型）。 */
  readonly cacheHit: boolean
  /** L2 摘要失败或超时后是否自动降级为确定性滑窗裁剪。 */
  readonly summaryFallback: boolean
  /** 统计生成时间（ISO 8601）。 */
  readonly updatedAt: string
}

/**
 * L2 语义摘要回调函数：接收待压缩的早期有序消息与已有历史摘要，返回结构化紧凑摘要文本。
 * 必须响应 AbortSignal；若抛出异常或超时，调用方将自动 Fail-Safe 降级为确定性滑窗裁剪。
 */
export type ContextSummarizer = (
  messagesToSummarize: readonly Message[],
  existingSummary: string | undefined,
  signal: AbortSignal,
) => Promise<string>

/** `ManagedContext` 服务构造配置旋钮。 */
export interface ManagedContextOptions {
  /** 完整入模消息 JSON 的 UTF-8 硬上限，默认 3.5 MiB（适配百万上下文窗口）。 */
  readonly maxBytes?: number
  /** 启动 L1 微压缩的上下文字节阈值，默认 1 MiB（避免在短任务中过早折叠击穿 KV Cache）。 */
  readonly l1TriggerBytes?: number
  /** L1 保留最近多少组噪声探索/命令工具（grep/bash/list_dir/glob）的完整原文，默认 2。 */
  readonly l1KeepRecentNoiseTurns?: number
  /** L1 保留最近多少组 `read_file` 文件读取工具的完整原文，默认 4。 */
  readonly l1KeepRecentToolTurns?: number
  /** L1 仅折叠字节数不小于该阈值的旧 tool_result，默认 600 字节。 */
  readonly l1MinFoldBytes?: number
  /** L1 后仍超过该字节阈值时启动 L2 语义摘要/滑窗压缩，默认 2 MiB。 */
  readonly l2TriggerBytes?: number
  /** L2 压缩时尾部保留的最近语义单元数（同时始终保留当前轮原始 user 提问锚点），默认 2。 */
  readonly l2KeepRecentUnits?: number
  /** L2 摘要模型调用的独立超时上限（毫秒），默认 15,000ms。 */
  readonly summaryTimeoutMs?: number
  /** 可选 L2 语义摘要器；省略时在触发 L2 自动使用确定性结构化提要 + 滑窗裁剪。 */
  readonly summarizer?: ContextSummarizer
  /** 统一文本脱敏函数；所有压缩存根与摘要正文均须经过脱敏。 */
  readonly redactText?: (text: string) => string
  /** 每次组装完成后的白盒观测回调。 */
  readonly onSnapshot?: (stats: ContextSnapshotStats) => void
}
