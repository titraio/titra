import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const externalMongoVariables = ['MONGO_URL', 'MONGO_OPLOG_URL']
if (externalMongoVariables.some((name) => process.env[name])) {
  console.error('Unset MONGO_URL and MONGO_OPLOG_URL to run tests with a disposable local database.')
  process.exit(1)
}

const coverage = process.argv.includes('--coverage')
const localDir = mkdtempSync(join(tmpdir(), 'titra-meteor-server-tests-'))
try {
  const rawCoverage = join(localDir, 'server-coverage.json')
  const env = {
    ...process.env,
    METEOR_LOCAL_DIR: localDir,
    ROOT_URL: 'http://127.0.0.1:3100',
    TEST_CLIENT: '0',
    TEST_SERVER: '1',
  }
  delete env.TITRA_COVERAGE_RAW
  if (coverage) env.TITRA_COVERAGE_RAW = rawCoverage
  const result = spawnSync('meteor', [
    'test',
    '--once',
    '--driver-package', 'meteortesting:mocha',
    '--extra-packages', 'meteortesting:mocha@=3.4.0',
    '--port', '127.0.0.1:3100',
  ], {
    env,
    stdio: 'inherit',
  })
  if (result.error) {
    console.error(`Could not run Meteor: ${result.error.message}`)
  }
  process.exitCode = result.status ?? 1
  if (coverage && process.exitCode === 0) {
    const report = spawnSync(process.execPath, ['test/tooling/coverage-report.mjs', rawCoverage], {
      stdio: 'inherit',
    })
    if (report.error) console.error(`Could not generate coverage report: ${report.error.message}`)
    process.exitCode = report.status ?? 1
  }
} finally {
  rmSync(localDir, { recursive: true, force: true })
}
