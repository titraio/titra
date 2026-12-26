const assert = require('node:assert/strict')
const { test } = require('node:test')
const { validateMinimum, meetsMinimum } = require('./client-line-gate.cjs')

test('validates the configured client line threshold', () => {
  for (const invalid of ['', ' ', '-1', '101', 'NaN', 'Infinity']) {
    assert.throws(() => validateMinimum(invalid), /between 0 and 100/)
  }
  for (const value of ['0', '90', ' 90.5 ', '100']) {
    assert.equal(validateMinimum(value), Number(value))
  }
})

test('uses the exact covered/total ratio rather than rounded coverage', () => {
  assert.equal(meetsMinimum({ covered: 4957, total: 5508 }, 90), false)
  assert.equal(meetsMinimum({ covered: 4958, total: 5508 }, 90), true)
  assert.equal(meetsMinimum({ covered: 9, total: 10 }, 90), true)
  assert.equal(meetsMinimum({ covered: 89999, total: 100000 }, 90), false)
  assert.equal(meetsMinimum({ covered: 0, total: 0 }, 0), false)
  assert.equal(meetsMinimum({ covered: 11, total: 10 }, 90), false)
})
