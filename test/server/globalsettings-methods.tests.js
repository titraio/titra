import assert from 'node:assert/strict'
import { Meteor } from 'meteor/meteor'
import { ServiceConfiguration } from 'meteor/service-configuration'
import { defaultSettings, Globalsettings } from '../../imports/api/globalsettings/globalsettings.js'
import {
  getGlobalsettingCategories, resetGlobalsetting, resetSettings, updateGlobalSettings, updateOidcSettings,
} from '../../imports/api/globalsettings/server/methods.js'

describe('Site settings (server)', function () {
  let admin
  let member
  let beforeSettings
  let beforeOidc

  beforeEach(async function () {
    admin = { userId: await Meteor.users.insertAsync({ isAdmin: true }) }
    member = { userId: await Meteor.users.insertAsync({ isAdmin: false }) }
    beforeSettings = await Globalsettings.find().fetchAsync()
    beforeOidc = await ServiceConfiguration.configurations.findOneAsync({ service: 'oidc' })
  })

  afterEach(async function () {
    // The full reset intentionally touches every built-in name in the isolated test database.
    const names = [...defaultSettings.map(x => x.name), 'fixtureSetting']
    await Globalsettings.removeAsync({ name: { $in: names } })
    for (const setting of beforeSettings.filter(x => names.includes(x.name))) {
      await Globalsettings.insertAsync(setting)
    }
    await ServiceConfiguration.configurations.removeAsync({ service: 'oidc' })
    if (beforeOidc) await ServiceConfiguration.configurations.insertAsync(beforeOidc)
    await Meteor.users.removeAsync({ _id: { $in: [admin.userId, member.userId] } })
  })

  it('updates authorized settings without accepting an update from a non-admin', async function () {
    const name = 'timeEntryRule'
    await Globalsettings.insertAsync({ name, value: 'return true' })
    await assert.rejects(() => updateGlobalSettings._execute(member, [{ name, value: 'return false' }]), {
      error: 'notifications.auth_error_method',
    })
    assert.equal((await Globalsettings.findOneAsync({ name })).value, 'return true')
    await updateGlobalSettings._execute(admin, [{ name, value: 'return false' }])
    assert.equal((await Globalsettings.findOneAsync({ name })).value, 'return false')
  })

  it('restores a single default and resets the complete preset without deleting unrelated settings', async function () {
    await Globalsettings.insertAsync({ name: 'fixtureSetting', value: true, category: 'fixture' })
    await Globalsettings.insertAsync({ name: 'hoursToDays', value: 3 })
    await resetGlobalsetting._execute(admin, { name: 'hoursToDays' })
    assert.equal((await Globalsettings.findOneAsync({ name: 'hoursToDays' })).value, 8)
    await resetSettings._execute(admin)
    assert.equal(await Globalsettings.find({ name: { $in: defaultSettings.map(x => x.name) } }).countAsync(), defaultSettings.length)
    assert.equal((await Globalsettings.findOneAsync({ name: 'fixtureSetting' })).value, true)
    assert.ok((await getGlobalsettingCategories._execute(admin)).some(x => x._id === 'fixture'))
  })

  it('only allows administrators to store valid additional CSP sources and restores the empty default', async function () {
    const name = 'cspAllowedOrigins'
    await Globalsettings.upsertAsync({ name }, { $set: { value: '' } })
    const value = 'script https://analytics.example.test\nimage https://*.analytics.example.test'
    await assert.rejects(() => updateGlobalSettings._execute(member, [{ name, value }]), {
      error: 'notifications.auth_error_method',
    })
    assert.equal((await Globalsettings.findOneAsync({ name })).value, '')
    await updateGlobalSettings._execute(admin, [{ name, value }])
    assert.equal((await Globalsettings.findOneAsync({ name })).value, value)
    await assert.rejects(() => updateGlobalSettings._execute(admin, [{ name, value: 'script *' }]), {
      error: 'notifications.invalid_csp_origins',
    })
    assert.equal((await Globalsettings.findOneAsync({ name })).value, value)
    await resetGlobalsetting._execute(admin, { name })
    assert.equal((await Globalsettings.findOneAsync({ name })).value, '')
  })

  it('stores OIDC fields without adding a secret when none was provided', async function () {
    await ServiceConfiguration.configurations.removeAsync({ service: 'oidc' })
    await updateOidcSettings._execute(admin, { configuration: { clientId: 'fixture-oidc', secret: '' } })
    const setting = await ServiceConfiguration.configurations.findOneAsync({ service: 'oidc' })
    assert.equal(setting.clientId, 'fixture-oidc')
    assert.equal(setting.secret, undefined)
  })

  it('keeps the existing OIDC secret when an admin updates only the client ID', async function () {
    const configs = ServiceConfiguration.configurations
    await configs.insertAsync({ service: 'oidc', clientId: 'old-fixture', secret: 'fixture-only' })
    await updateOidcSettings._execute(admin, { configuration: { clientId: 'new-fixture' } })
    const saved = await configs.findOneAsync({ service: 'oidc' })
    assert.equal(saved.clientId, 'new-fixture')
    assert.equal(saved.secret, 'fixture-only')
  })
})
