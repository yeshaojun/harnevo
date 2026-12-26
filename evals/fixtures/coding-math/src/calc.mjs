// 订单金额计算模块（含待修复 Bug）
export function roundCents(value) {
  return Math.round(value * 100) / 100
}

/**
 * 计算订单应付总额：
 * 业务规则：
 * 1. quantity 必须 >= 0，否则抛出 RangeError('quantity_negative')；
 * 2. 先计算小计 subtotal = unitPrice * quantity；
 * 3. 先扣减折扣（discounted = subtotal * (1 - discountRate)），再按税率加税（total = discounted * (1 + taxRate)）。
 */
export function calcOrderTotal({ unitPrice, quantity, discountRate = 0, taxRate = 0 }) {
  const subtotal = unitPrice * quantity
  // BUG: 错误地先加税再扣减折扣，且未拦截负数 quantity
  const taxed = subtotal * (1 + taxRate)
  return roundCents(taxed - subtotal * discountRate)
}
