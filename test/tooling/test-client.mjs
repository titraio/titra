import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { testServiceWorker } from './test-service-worker.mjs'

if (['MONGO_URL', 'MONGO_OPLOG_URL'].some(name => process.env[name])) {
  console.error('Unset MONGO_URL and MONGO_OPLOG_URL to run tests with a disposable local database.')
  process.exit(1)
}

const coverage = process.argv.includes('--coverage')
const localDir = mkdtempSync(join(tmpdir(), 'titra-meteor-client-tests-'))
try {
  const rawCoverage = join(localDir, 'client-coverage.json')
  const env = {
    ...process.env,
    DO_NOT_TRACK: '1',
    METEOR_LOCAL_DIR: localDir,
    ROOT_URL: 'http://127.0.0.1:3110',
    TEST_CLIENT: '1',
    TITRA_CLIENT_TEST_FIXTURES: '1',
    TEST_SERVER: '0',
    TEST_BROWSER_DRIVER: 'playwright',
    CLIENT_TEST_REPORTER: 'xunit',
    PLAYWRIGHT_BROWSER: 'chromium',
  }
  delete env.CLIENT_MOCHA_OUTPUT
  delete env.TITRA_COVERAGE_RAW
  delete env.TITRA_CLIENT_COVERAGE_RAW
  if (coverage) env.TITRA_CLIENT_COVERAGE_RAW = rawCoverage
  const meteor = spawn('meteor', [
    'test', '--full-app', '--once',
    '--driver-package', 'meteortesting:mocha',
    '--extra-packages', 'meteortesting:mocha@=3.4.0',
    '--port', '127.0.0.1:3110',
  ], {
    env,
    stdio: ['ignore', 'pipe', 'inherit'],
    timeout: 10 * 60 * 1000,
  })
  let suite
  const runtimeErrors = []
  createInterface({ input: meteor.stdout }).on('line', line => {
    console.log(line)
    if (line.startsWith('<testsuite ')) suite = line
    if (/TITRA_LOCAL_(?:BROWSER|TIMER) |ERROR: Uncaught/.test(line)) runtimeErrors.push(line)
  })
  process.exitCode = await new Promise(resolve => {
    meteor.once('error', error => {
      console.error(`Could not run Meteor: ${error.message}`)
      resolve(1)
    })
    meteor.once('close', code => resolve(code ?? 1))
  })
  // The driver can exit successfully even if its browser discovered no cases.
  try {
    const count = key => Number(suite?.match(new RegExp(`\\b${key}="([0-9]+)"`))?.[1])
    const passed = count('tests') - count('failures') - count('errors') - count('skipped')
    if (!Number.isSafeInteger(passed) || passed < 1) {
      throw new Error('No passing tests found in the browser report.')
    }
    console.log(`Browser tests passed: ${passed}`)
    if (count('failures') + count('errors') + count('skipped') > 0) {
      throw new Error('The browser report contains failures, errors or unexpected skipped tests.')
    }
  } catch (error) {
    console.error(`Could not verify the browser test count: ${error.message}`)
    process.exitCode = 1
  }
  if (runtimeErrors.length) {
    console.error(`Unexpected browser or Tracker exceptions: ${runtimeErrors.length}`)
    process.exitCode = 1
  }
  const workerCoverage = join(localDir, 'worker-coverage.json')
  if (process.exitCode === 0) {
    await testServiceWorker(coverage ? workerCoverage : undefined)
  }
  if (coverage && process.exitCode === 0) {
    const report = spawnSync(process.execPath, ['test/tooling/client-coverage-report.mjs', rawCoverage, 'test/coverage/client', workerCoverage], {
      stdio: 'inherit',
    })
    if (report.error) console.error(`Could not generate client coverage report: ${report.error.message}`)
    process.exitCode = report.status ?? 1
  }
} finally {
  rmSync(localDir, { recursive: true, force: true })
}
