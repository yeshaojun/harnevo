/** 价格与折扣工具函数 */
export interface PricingInput {
  readonly subtotal: number
  readonly memberTier: 'standard' | 'pro' | 'enterprise'
}

const TIER_RATE = {
  standard: 0,
  pro: 0.1,
  enterprise: 0.2,
} as const

export function computeDiscount(input: PricingInput): number {
  if (input.subtotal <= 0) return 0
  const rate = TIER_RATE[input.memberTier]
  return Math.round(input.subtotal * rate * 100) / 100
}
