/** 货币格式化：当前仅支持 USD，需扩展支持 CNY(¥) 与 EUR(€) 并默认保持 USD($) */
export function formatCurrency(amount, currency = 'USD') {
  void currency
  return `$${Number(amount).toFixed(2)}`
}
