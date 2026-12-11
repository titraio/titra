import { globSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { createInstrumenter } = require('istanbul-lib-instrument')
const { createCoverageMap } = require('istanbul-lib-coverage')
const { createContext } = require('istanbul-lib-report')
const reports = require('istanbul-reports')

const { roots, isServerApiSource } = require('./coverage-scope.cjs')

const [raw, output = 'test/coverage/server'] = process.argv.slice(2)
if (!raw) throw new Error('Usage: node test/tooling/coverage-report.mjs <raw.json> [report directory]')
const sources = globSync(roots).filter(isServerApiSource).sort()
if (!sources.length) throw new Error('No server API source files found')
const counts = JSON.parse(readFileSync(raw, 'utf8'))
for (const path of Object.keys(counts)) {
  if (!sources.includes(path)) throw new Error(`Unexpected coverage source: ${path}`)
}
for (const path of sources) {
  if (counts[path]) continue
  const instrumenter = createInstrumenter({ esModules: true })
  instrumenter.instrumentSync(readFileSync(path, 'utf8'), path)
  counts[path] = instrumenter.lastFileCoverage()
}
const all = createCoverageMap(counts)
const core = createCoverageMap(counts)
core.filter(path => /^imports\/api\/(projects|timecards)\/server\//.test(path))
for (const [label, map, dir] of [['Server API', all, output], ['Projects and timecards server API', core, resolve(output, 'core')]]) {
  console.log(`\n${label} (${map.files().length} files; unloaded files counted as zero)`)
  const context = createContext({ dir, coverageMap: map })
  for (const format of ['text-summary', 'json-summary', 'html', 'lcovonly']) reports.create(format).execute(context)
}

if (process.env.TITRA_SERVER_API_MIN_LINES !== undefined) {
  const value = process.env.TITRA_SERVER_API_MIN_LINES.trim()
  const minimum = Number(value)
  if (!value || !Number.isFinite(minimum) || minimum < 0 || minimum > 100) {
    throw new Error('TITRA_SERVER_API_MIN_LINES must be between 0 and 100')
  }
  const { covered, total, pct } = all.getCoverageSummary().lines
  if (!total || covered * 100 < minimum * total) {
    console.error(`Server API line coverage ${pct}% is below the required ${minimum}%`)
    process.exitCode = 1
  }
}
