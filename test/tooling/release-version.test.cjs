const assert = require('node:assert/strict')
const test = require('node:test')
const { isNewVersion } = require('../../.github/release-version.cjs')

test('a patch, minor or major bump with no equal or newer tag is eligible', () => {
  for (const version of ['1.2.2', '1.3.0', '2.0.0']) {
    assert.equal(isNewVersion(version, '1.2.1', ['v1.2.1', 'v1.2.2-rc.1']), true)
  }
})

test('an unchanged version is ineligible even if its tag does not exist', () => {
  assert.equal(isNewVersion('1.2.2', '1.2.2', ['v1.2.1']), false)
})

test('published, already tagged and out of order versions are ineligible', () => {
  assert.equal(isNewVersion('1.2.2', '1.2.1', ['v1.2.2']), false)
  assert.equal(isNewVersion('1.2.2', '1.2.1', ['1.2.2']), false)
  assert.equal(isNewVersion('1.2.9', '1.2.1', ['v1.2.10']), false)
})

test('rejects invalid stable versions and downgrades', () => {
  assert.throws(() => isNewVersion('1.02.3', '1.2.1', []), /stable version/)
  assert.throws(() => isNewVersion('1.2.1-rc.1', '1.2.1', []), /stable version/)
  assert.throws(() => isNewVersion('1.2.0', '1.2.1', []), /cannot decrease/)
})

test('the gate handles real commits, release tags and superseded releases', () => {
  const { execFileSync, spawnSync } = require('node:child_process')
  const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs')
  const { tmpdir } = require('node:os')
  const { join, resolve } = require('node:path')
  const directory = mkdtempSync(join(tmpdir(), 'titra-version-test-'))
  const upstream = join(directory, 'origin.git')
  const work = join(directory, 'work')
  const output = join(directory, 'output')
  const script = resolve(__dirname, '../../.github/release-version.cjs')
  const git = (...args) => execFileSync('git', args, { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' }).trim()
  const run = (base, recheck = false, releaseCommit = '') => {
    writeFileSync(output, '')
    return spawnSync(process.execPath, [script], {
      cwd: work, encoding: 'utf8',
      env: { ...process.env, BASE_SHA: base, GITHUB_OUTPUT: output, RELEASE_RECHECK: String(recheck), RELEASE_COMMIT: releaseCommit },
    })
  }
  const outputs = () => Object.fromEntries(readFileSync(output, 'utf8').trim().split('\n').map(line => line.split('=')))
  const commit = (version, summary) => {
    writeFileSync(join(work, 'package.json'), JSON.stringify({ version }))
    git('-C', work, 'add', 'package.json')
    git('-C', work, 'commit', '--allow-empty', '-m', summary)
    return git('-C', work, 'rev-parse', 'HEAD')
  }
  try {
    git('init', '--bare', '--initial-branch=master', upstream)
    git('init', '--initial-branch=master', work)
    git('-C', work, 'config', 'user.name', 'Local test')
    git('-C', work, 'config', 'user.email', 'local-test@example.invalid')
    git('-C', work, 'remote', 'add', 'origin', upstream)
    const previous = commit('1.2.1', 'Installed version')
    git('-C', work, 'tag', 'v1.2.1')
    git('-C', work, 'push', '--tags', 'origin', 'master')

    const unchanged = commit('1.2.1', 'No release')
    assert.equal(run(previous).status, 0)
    assert.deepEqual(outputs(), { version: '1.2.1', new_version: 'false', base_sha: previous, notes_sha: unchanged })
    assert.equal(readFileSync(join(work, 'package.json'), 'utf8'), '{"version":"1.2.1"}')

    const candidate = commit('1.2.2', 'Next patch')
    assert.equal(run(unchanged).status, 0)
    assert.deepEqual(outputs(), { version: '1.2.2', new_version: 'true', base_sha: unchanged, notes_sha: candidate })
    git('-C', work, 'push', 'origin', 'master')
    assert.equal(run(unchanged, true).status, 0)
    const fix = commit('1.2.2', 'Release workflow repair without version bump')
    git('-C', work, 'push', 'origin', 'master')
    assert.equal(run(candidate).status, 0)
    assert.equal(outputs().new_version, 'false')
    assert.equal(run('', false, candidate).status, 0)
    assert.deepEqual(outputs(), { version: '1.2.2', new_version: 'true', base_sha: unchanged, notes_sha: candidate })
    assert.equal(run(unchanged, true).status, 0)
    assert.match(run('', false, fix).stderr, /must introduce/)
    assert.match(run('', false, 'master').stderr, /must be an ancestor/)
    git('-C', work, 'tag', 'v1.2.2', candidate)
    git('-C', work, 'push', 'origin', 'v1.2.2')
    const duplicate = run(unchanged)
    assert.equal(duplicate.status, 0)
    assert.deepEqual(outputs(), { version: '1.2.2', new_version: 'false', base_sha: unchanged, notes_sha: fix })
    assert.equal(run('', false, candidate).status, 0)
    assert.equal(outputs().new_version, 'false')

    const next = commit('1.2.3', 'Another patch')
    git('-C', work, 'push', 'origin', 'master')
    git('-C', work, 'checkout', '--detach', candidate)
    const superseded = run(unchanged, true)
    assert.notEqual(superseded.status, 0)
    assert.match(superseded.stderr, /superseded on master/)
    assert.notEqual(candidate, next)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
