const { deepEqual, equal, throws } = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { test } = require('node:test')
const { coverageBadge } = require('./coverage-badge.cjs')

test('uses the full Server API line percentage, not statements or a core subset', () => {
  const summary = {
    total: { lines: { covered: 1595, total: 1660, pct: 96.08 }, statements: { pct: 95.5 } },
    'imports/api/projects/server/methods.js': { lines: { pct: 100 } },
  }
  deepEqual(coverageBadge(summary), {
    schemaVersion: 1,
    label: 'Server API coverage',
    message: '96.08% lines',
    color: 'brightgreen',
  })
})

test('rejects missing, empty and out-of-range line measurements', () => {
  for (const lines of [
    undefined,
    { covered: 0, total: 0, pct: 'Unknown' },
    { covered: 11, total: 10, pct: 100 },
    { covered: 9, total: 10, pct: '90' },
    { covered: 9, total: 10, pct: 120 },
  ]) {
    throws(() => coverageBadge({ total: { lines } }), /non-empty Server API/)
  }
})

test('CLI emits one GitHub Actions output and emits none for invalid input', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'titra-coverage-badge-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'coverage-summary.json')
  const run = () => spawnSync(process.execPath, [join(__dirname, 'coverage-badge.cjs'), file], { encoding: 'utf8' })

  writeFileSync(file, JSON.stringify({ total: { lines: { covered: 9, total: 10, pct: 90 } } }))
  const valid = run()
  equal(valid.status, 0)
  const [output, remainder] = valid.stdout.split('\n')
  equal(remainder, '')
  equal(output.startsWith('coverage_badge='), true)
  equal(JSON.parse(output.slice('coverage_badge='.length)).message, '90% lines')

  writeFileSync(file, '{}')
  const invalid = run()
  equal(invalid.status, 1)
  equal(invalid.stdout, '')
})
