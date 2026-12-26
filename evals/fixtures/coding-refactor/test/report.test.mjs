import assert from 'node:assert/strict'
import test from 'node:test'
import { formatCurrency } from '../src/format.mjs'
import { buildInvoiceLine } from '../src/report.mjs'

// Pass-to-Pass
test('defaults to USD formatting', () => {
  assert.equal(formatCurrency(12.5), '$12.50')
  assert.equal(buildInvoiceLine('Seat', 12.5), 'Seat: $12.50')
})

// Fail-to-Pass
test('supports CNY and EUR in formatCurrency', () => {
  assert.equal(formatCurrency(99, 'CNY'), '¥99.00')
  assert.equal(formatCurrency(42.1, 'EUR'), '€42.10')
})

test('forwards currency option through buildInvoiceLine', () => {
  assert.equal(buildInvoiceLine('Desk', 1999, 'CNY'), 'Desk: ¥1999.00')
  assert.equal(buildInvoiceLine('Chair', 350, 'EUR'), 'Chair: €350.00')
})
