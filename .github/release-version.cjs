const { execFileSync } = require('node:child_process')
const { appendFileSync } = require('node:fs')

const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
const sha = /^[a-f0-9]{40}$/

function components(version) {
  if (typeof version !== 'string' || !stable.test(version)) {
    throw new Error('Expected a stable version MAJOR.MINOR.PATCH')
  }
  return version.split('.').map(BigInt)
}

function compare(a, b) {
  const x = components(a)
  const y = components(b)
  for (let i = 0; i < x.length; i += 1) {
    if (x[i] > y[i]) return 1
    if (x[i] < y[i]) return -1
  }
  return 0
}

function isNewVersion(version, previous, tags) {
  const movement = compare(version, previous)
  if (movement < 0) throw new Error('Release version cannot decrease')
  return movement > 0 && !tags.some((tag) => {
    const value = tag.replace(/^v/, '')
    return stable.test(value) && compare(version, value) <= 0
  })
}

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8' }).trim()
}

function versionAt(commit) {
  if (!sha.test(commit)) throw new Error('Cannot identify the comparison commit')
  return JSON.parse(git('show', `${commit}:package.json`)).version
}

function run() {
  const { BASE_SHA, GITHUB_OUTPUT, RELEASE_RECHECK, RELEASE_COMMIT } = process.env
  const head = git('rev-parse', 'HEAD')
  const version = versionAt(head)
  let base = BASE_SHA
  const notesCommit = RELEASE_COMMIT || head
  if (RELEASE_COMMIT) {
    if (!sha.test(RELEASE_COMMIT) || git('merge-base', head, RELEASE_COMMIT) !== RELEASE_COMMIT) {
      throw new Error('Release commit must be an ancestor of the selected master commit')
    }
    base = git('rev-parse', RELEASE_COMMIT + '^1')
    if (versionAt(RELEASE_COMMIT) !== version || compare(version, versionAt(base)) <= 0) {
      throw new Error('Release commit must introduce the current package version')
    }
  }
  const previous = versionAt(base)
  // Recheck the latest branch version before publication, not its SHA: subsequent
  // non-release commits with the same version must not cancel an in-flight release.
  if (RELEASE_RECHECK === 'true') {
    git('fetch', '--no-tags', 'origin', 'refs/heads/master')
    const latest = git('rev-parse', 'FETCH_HEAD')
    if (versionAt(latest) !== version || git('merge-base', head, latest) !== head) {
      throw new Error('This release candidate has been superseded on master')
    }
  }
  const tags = git('ls-remote', '--tags', '--refs', 'origin').split('\n')
    .map((line) => line.split('\trefs/tags/')[1]).filter(Boolean)
  const shouldRelease = isNewVersion(version, previous, tags)
  if (RELEASE_RECHECK === 'true' && !shouldRelease) {
    throw new Error('The version is no longer new')
  }
  appendFileSync(GITHUB_OUTPUT, `version=${version}\nnew_version=${shouldRelease}\nbase_sha=${base}\nnotes_sha=${notesCommit}\n`)
}

if (require.main === module) run()
module.exports = { isNewVersion }
