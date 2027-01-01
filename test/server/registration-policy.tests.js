import assert from 'node:assert/strict'
import { mayCreateAccount, registrationOrigin, runTrustedProvisioning, asEnabled } from '../../imports/utils/registrationPolicy.server.js'

describe('Server account creation policy', function () {
  const localOnly = { disableUserRegistration: false, enableAnonymousLogins: false, enableLDAP: false, enableOpenIDConnect: false }
  it('distinguishes password, anonymous and configured external registration', function () {
    assert.equal(registrationOrigin({}, { emails: [{ address: 'fixture@example.invalid' }], services: {} }), 'password')
    assert.equal(registrationOrigin({ anonymous: true }, {}), 'anonymous')
    assert.equal(registrationOrigin({}, { services: { oidc: { id: 'fixture' } } }), 'oidc')
    assert.equal(mayCreateAccount('password', localOnly), true)
    assert.equal(mayCreateAccount('anonymous', localOnly), false)
    assert.equal(mayCreateAccount('ldap', localOnly), false)
    assert.equal(mayCreateAccount('oidc', localOnly), false)
    assert.equal(mayCreateAccount('password', { ...localOnly, disableUserRegistration: true }), false)
    assert.equal(mayCreateAccount('anonymous', { ...localOnly, enableAnonymousLogins: true }), true)
  })
  it('keeps administrator and configured provider provisioning independent of password signup', async function () {
    const closed = { ...localOnly, disableUserRegistration: true, enableLDAP: true, enableOpenIDConnect: true }
    await Promise.all(['admin', 'ldap'].map(origin => runTrustedProvisioning(origin, async () => {
      await Promise.resolve()
      assert.equal(registrationOrigin({}, { services: {} }), origin)
      assert.equal(mayCreateAccount(origin, closed), true)
    })))
    assert.equal(registrationOrigin({}, { services: {} }), 'password')
    assert.equal(mayCreateAccount('oidc', closed), true)
    assert.equal(mayCreateAccount('password', closed), false)
  })
  it('handles boolean and legacy environment values consistently', function () {
    assert.equal(asEnabled(true), true)
    assert.equal(asEnabled('true'), true)
    assert.equal(asEnabled(false), false)
    assert.equal(asEnabled('false'), false)
    assert.equal(mayCreateAccount('password', { disableUserRegistration: 'false' }), true)
    assert.equal(mayCreateAccount('password', { disableUserRegistration: 'true' }), false)
    assert.equal(mayCreateAccount('password', { disableUserRegistration: undefined }), false)
  })
})
