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
