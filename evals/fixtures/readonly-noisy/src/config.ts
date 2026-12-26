/** 运行默认配置（Orbit Billing） */
export const DEFAULT_TIMEOUT_MS = 15000
export const DEFAULT_MAX_RETRIES = 3
export const APP_CHANNEL = 'canary-v2'
export const FEATURE_FLAGS = {
  strictCurrency: true,
  batchDiscount: false,
} as const
