import { globSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { createInstrumenter } = require('istanbul-lib-instrument')
const { createCoverageMap } = require('istanbul-lib-coverage')
const { createContext } = require('istanbul-lib-report')
const reports = require('istanbul-reports')
const { roots, isClientSource } = require('./client-coverage-scope.cjs')

const [raw, output = 'test/coverage/client', workerRaw] = process.argv.slice(2)
if (!raw) throw new Error('Usage: node test/tooling/client-coverage-report.mjs <raw.json> [report directory]')
const sources = globSync(roots).filter(isClientSource).sort()
if (!sources.length) throw new Error('No application client source files found')

const counts = JSON.parse(readFileSync(raw, 'utf8'))
for (const path of Object.keys(counts)) {
  if (!sources.includes(path)) throw new Error(`Unexpected client coverage source: ${path}`)
}
const startupPath = 'imports/startup/client/routes.js'
if (!Object.values(counts[startupPath]?.s ?? {}).some(hits => hits > 0)) {
  throw new Error(`No browser coverage collected for ${startupPath}`)
}
if (workerRaw) {
  const worker = 'public/sw.js'
  const workerCounts = JSON.parse(readFileSync(workerRaw, 'utf8'))
  if (!sources.includes(worker) || Object.keys(workerCounts).length !== 1 || !workerCounts[worker] || counts[worker]) {
    throw new Error('Expected only the separate service worker coverage.')
  }
  const instrumenter = createInstrumenter({ esModules: true })
  instrumenter.instrumentSync(readFileSync(worker, 'utf8'), worker)
  const expected = instrumenter.lastFileCoverage()
  for (const key of ['statementMap', 'fnMap', 'branchMap']) {
    if (JSON.stringify(workerCounts[worker][key]) !== JSON.stringify(expected[key])) {
      throw new Error('Service worker coverage does not match the current source.')
    }
  }
  if (!Object.values(workerCounts[worker].s).some(hits => hits > 0)) {
    throw new Error('No executed service worker source was collected.')
  }
  counts[worker] = workerCounts[worker]
}

for (const path of sources) {
  if (counts[path]) continue
  const instrumenter = createInstrumenter({ esModules: true })
  instrumenter.instrumentSync(readFileSync(path, 'utf8'), path)
  counts[path] = instrumenter.lastFileCoverage()
}

const map = createCoverageMap(counts)
console.log(`\nClient application (${map.files().length} files; unloaded files counted as zero)`)
const context = createContext({ dir: output, coverageMap: map })
for (const format of ['text-summary', 'json-summary', 'html', 'lcovonly']) reports.create(format).execute(context)

if (process.env.TITRA_CLIENT_MIN_LINES !== undefined) {
  const { validateMinimum, meetsMinimum } = require('./client-line-gate.cjs')
  const minimum = validateMinimum(process.env.TITRA_CLIENT_MIN_LINES)
  const lines = map.getCoverageSummary().lines
  if (!meetsMinimum(lines, minimum)) {
    console.error(`Client line coverage ${lines.pct}% is below the required ${minimum}%`)
    process.exitCode = 1
  }
}
