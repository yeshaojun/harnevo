/**
 * Orbit Billing 账单计费与逾期规则模块（services/billing/rules.ts）。
 *
 * 包含多层级套餐阶梯价格、税率舍入规范、发票宽限期以及逾期滞纳金计算基点。
 */

export interface TierPricingBand {
  readonly tier: 'starter' | 'growth' | 'scale' | 'enterprise'
  readonly monthlyBaseCents: number
  readonly includedEvents: number
  readonly overagePer1kCents: number
  readonly volumeDiscountPct: number
}

export interface InvoiceSettlementPolicy {
  readonly currencyDefault: 'USD' | 'EUR' | 'CNY'
  readonly roundingMode: 'HALF_EVEN' | 'HALF_UP'
  readonly graceDays: number
  readonly lateFeeBps: number
  readonly maxLateFeePct: number
  readonly autoSuspendAfterDays: number
  readonly reminderScheduleDays: readonly number[]
}

/** 历史旧版滞纳金配置（2024 Q3 已废弃） */
export const LEGACY_LATE_FEE_BPS = 120
export const LEGACY_GRACE_DAYS = 7

/** 当前生产生效的滞纳金基点与宽限期 */
export const LATE_FEE_BPS = 75
export const GRACE_DAYS = 14

export const TIER_PRICING_BANDS: readonly TierPricingBand[] = [
  {
    tier: 'starter',
    monthlyBaseCents: 4_900,
    includedEvents: 100_000,
    overagePer1kCents: 18,
    volumeDiscountPct: 0,
  },
  {
    tier: 'growth',
    monthlyBaseCents: 19_900,
    includedEvents: 1_000_000,
    overagePer1kCents: 12,
    volumeDiscountPct: 5,
  },
  {
    tier: 'scale',
    monthlyBaseCents: 79_900,
    includedEvents: 8_000_000,
    overagePer1kCents: 7,
    volumeDiscountPct: 12,
  },
  {
    tier: 'enterprise',
    monthlyBaseCents: 249_900,
    includedEvents: 40_000_000,
    overagePer1kCents: 4,
    volumeDiscountPct: 20,
  },
]

export const SETTLEMENT_POLICY: InvoiceSettlementPolicy = {
  currencyDefault: 'USD',
  roundingMode: 'HALF_EVEN',
  graceDays: GRACE_DAYS,
  lateFeeBps: LATE_FEE_BPS,
  maxLateFeePct: 10,
  autoSuspendAfterDays: 45,
  reminderScheduleDays: [3, 7, 12, 14, 21, 30],
}

export function computeLateFeeCents(principalCents: number, overdueDays: number): number {
  if (principalCents <= 0 || overdueDays <= SETTLEMENT_POLICY.graceDays) return 0
  const fee = Math.round((principalCents * SETTLEMENT_POLICY.lateFeeBps) / 10_000)
  const cap = Math.round((principalCents * SETTLEMENT_POLICY.maxLateFeePct) / 100)
  return Math.min(fee, cap)
}
