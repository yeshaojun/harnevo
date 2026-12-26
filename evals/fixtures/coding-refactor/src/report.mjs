import { formatCurrency } from './format.mjs'

/** 构建账单行文本；需透传可选 currency 参数（默认 USD） */
export function buildInvoiceLine(itemName, amount) {
  return `${itemName}: ${formatCurrency(amount)}`
}
