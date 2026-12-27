/**
 * 模型弹性重试插件（plugins/model-resilience）唯一公开出口。
 *
 * 职责：暴露分类错误重试判定、Full-Jitter 退避计算与 `ResilientModelAdapter` 包装器。
 * 边界与依赖方向：仅依赖 `kernel` 公开契约；不绑定具体供应商协议或 UI。
 */

export {
  DEFAULT_BASE_DELAY_MS,
  DEFAULT_MAX_DELAY_MS,
  DEFAULT_MAX_RETRIES,
  computeBackoffDelayMs,
  isRetryableModelError,
  sleepInterruptible,
} from './retry.js'
export { ResilientModelAdapter, wrapResilientModel } from './service.js'
export type { ModelResilienceOptions, ModelRetryEvent } from './types.js'
