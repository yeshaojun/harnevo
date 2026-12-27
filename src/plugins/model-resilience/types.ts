/**
 * 模型弹性重试插件（plugins/model-resilience）类型契约。
 *
 * 职责：定义分类重试参数、退避策略与观测事件结构。
 * 边界与依赖方向：仅依赖 `kernel` 公开类型，不依赖具体模型供应商实现或 UI。
 */

import type { ModelErrorKind } from '../../kernel/index.js'

/** 单次触发重试时的观测事件（不含任何密钥或消息原文）。 */
export interface ModelRetryEvent {
  /** 当前重试序号（1..maxRetries）。 */
  readonly attempt: number
  /** 最大允许重试次数。 */
  readonly maxRetries: number
  /** 触发重试的结构化错误分类。 */
  readonly kind: ModelErrorKind
  /** 可选 HTTP 状态码。 */
  readonly statusCode?: number
  /** 本次退避等待毫秒数。 */
  readonly delayMs: number
  /** 是否采用了服务端返回的 Retry-After 延迟。 */
  readonly usedRetryAfter: boolean
}

/** `ResilientModelAdapter` 配置旋钮。 */
export interface ModelResilienceOptions {
  /** 单次请求最大重试次数（默认 3，0 表示关闭重试）。 */
  readonly maxRetries?: number
  /** Full-Jitter 指数退避基准延迟毫秒数（默认 500）。 */
  readonly baseDelayMs?: number
  /** 指数退避与 Retry-After 封顶延迟毫秒数（默认 8,000）。 */
  readonly maxDelayMs?: number
  /** 可选重试观测回调，供轨迹与终端进度记录。 */
  readonly onRetry?: (event: ModelRetryEvent) => void
  /** 可注入随机数发生器（0..1），仅用于确定性测试。 */
  readonly random?: () => number
  /** 可注入可取消等待函数，仅用于确定性测试。 */
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>
}
