import assert from 'node:assert/strict'
import test from 'node:test'
import { formatTag, joinLines } from '../src/formatter.mjs'

test('formatTag normalizes and brackets tag names', () => {
  assert.equal(formatTag('  release '), '[RELEASE]')
  assert.equal(formatTag('alpha'), '[ALPHA]')
})

test('joinLines joins non-empty trimmed items with newline', () => {
  assert.equal(joinLines(['a', '  ', 'b', 'c']), 'a\nb\nc')
  assert.equal(joinLines([]), '')
})
