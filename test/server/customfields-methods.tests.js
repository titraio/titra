import assert from 'node:assert/strict'
import { Meteor } from 'meteor/meteor'
import { Random } from 'meteor/random'
import CustomFields from '../../imports/api/customfields/customfields.js'
import { Globalsettings } from '../../imports/api/globalsettings/globalsettings.js'
import { addCustomField, removeCustomField, updateCustomField } from '../../imports/api/customfields/server/methods.js'

describe('Custom field administration (server)', function () {
  let admin
  let member
  let name

  beforeEach(async function () {
    admin = { userId: Random.id() }
    member = { userId: Random.id() }
    name = `testField${Random.id()}`
    await Meteor.users.insertAsync({ _id: admin.userId, isAdmin: true })
    await Meteor.users.insertAsync({ _id: member.userId, isAdmin: false })
  })

  afterEach(async function () {
    await CustomFields.removeAsync({ name })
    await Globalsettings.removeAsync({ name })
    await Meteor.users.removeAsync({ _id: { $in: [admin.userId, member.userId] } })
  })

  it('creates a project field without a global setting and rejects duplicate names', async function () {
    const field = { name, classname: 'project', type: 'text', desc: 'Extra project label' }
    await addCustomField._execute(admin, field)
    await assert.rejects(() => addCustomField._execute(admin, field), { error: 'error-custom-field-exists' })
    assert.equal(await CustomFields.find({ name }).countAsync(), 1)
    assert.equal(await Globalsettings.find({ name }).countAsync(), 0)
  })

  it('synchronizes a global custom field through creation, update and removal', async function () {
    await addCustomField._execute(admin, {
      name, classname: 'global_setting', type: 'text', desc: 'Original label', category: 'test',
    })
    const { _id } = await CustomFields.findOneAsync({ name })
    assert.equal((await Globalsettings.findOneAsync({ name })).description, 'Original label')
    await updateCustomField._execute(admin, { _id, type: 'number', desc: 'Edited label', category: 'test2' })
    assert.equal((await CustomFields.findOneAsync(_id)).desc, 'Edited label')
    const setting = await Globalsettings.findOneAsync({ name })
    assert.equal(setting.description, 'Edited label')
    assert.equal(setting.type, 'number')
    await removeCustomField._execute(admin, { _id })
    assert.equal(await CustomFields.findOneAsync(_id), undefined)
    assert.equal(await Globalsettings.findOneAsync({ name }), undefined)
  })

  it('rejects a name already used by a setting and handles deleted field identifiers', async function () {
    const settingId = await Globalsettings.insertAsync({ name, value: 'original' })
    await assert.rejects(() => addCustomField._execute(admin, {
      name, classname: 'global_setting', type: 'text', desc: 'Duplicate',
    }), { error: 'error-global-setting-exists' })
    assert.equal((await Globalsettings.findOneAsync(settingId)).value, 'original')
    assert.equal(await CustomFields.find({ name }).countAsync(), 0)
    const _id = Random.id()
    await assert.rejects(() => removeCustomField._execute(admin, { _id }), { error: 'error-custom-field-not-found' })
    await assert.rejects(() => updateCustomField._execute(admin, { _id, type: 'text', desc: 'Missing' }), {
      error: 'error-custom-field-not-found',
    })
  })

  it('rejects changes from a non-admin and leaves both collections untouched', async function () {
    await assert.rejects(() => addCustomField._execute(member, {
      name, classname: 'global_setting', type: 'text', desc: 'Restricted setting',
    }), { error: 'notifications.auth_error_method' })
    assert.equal(await CustomFields.find({ name }).countAsync(), 0)
    assert.equal(await Globalsettings.find({ name }).countAsync(), 0)
  })
})
