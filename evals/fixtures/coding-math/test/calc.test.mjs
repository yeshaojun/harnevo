import assert from 'node:assert/strict'
import test from 'node:test'
import { calcOrderTotal, roundCents } from '../src/calc.mjs'

// Pass-to-Pass（已有正确行为，修复后不可回归）
test('roundCents rounds to two decimals', () => {
  assert.equal(roundCents(12.345), 12.35)
})

test('calcOrderTotal works when discountRate and taxRate are zero', () => {
  assert.equal(calcOrderTotal({ unitPrice: 25, quantity: 4 }), 100)
})

// Fail-to-Pass（待修复缺陷）
test('applies discount before tax', () => {
  // subtotal=100, discount=20% => 80, tax=10% => 88 (旧实现误算为 110 - 20 = 90)
  assert.equal(calcOrderTotal({ unitPrice: 50, quantity: 2, discountRate: 0.2, taxRate: 0.1 }), 88)
})

test('rejects negative quantity with RangeError', () => {
  assert.throws(
    () => calcOrderTotal({ unitPrice: 10, quantity: -1 }),
    /quantity_negative/,
  )
})
