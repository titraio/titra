import assert from 'node:assert/strict'
import { Meteor } from 'meteor/meteor'
import { Random } from 'meteor/random'
import Projects from '../../imports/api/projects/projects.js'
import InboundInterfaces from '../../imports/api/inboundinterfaces/inboundinterfaces.js'
import OutboundInterfaces from '../../imports/api/outboundinterfaces/outboundinterfaces.js'
import WebhookVerification from '../../imports/api/webhookverification/webhookverification.js'
import {
  getInboundInterfaces, getTasksFromInboundInterface,
  inboundinterfacesinsert, inboundinterfacesremove, inboundinterfacesupdate,
} from '../../imports/api/inboundinterfaces/server/methods.js'
import {
  getOutboundInterfaces, outboundinterfacesinsert, outboundinterfacesremove,
  outboundinterfacesrun, outboundinterfacesupdate,
} from '../../imports/api/outboundinterfaces/server/methods.js'
import {
  getDefaultVerificationType, getWebhookVerification, processWebhookVerification,
  webhookverificationinsert, webhookverificationremove, webhookverificationupdate,
} from '../../imports/api/webhookverification/server/methods.js'

describe('Integration configuration and local processing (server)', function () {
  let admin
  let member
  let projectId
  let name

  beforeEach(async function () {
    admin = { userId: await Meteor.users.insertAsync({ isAdmin: true, profile: { name: 'Admin' } }) }
    member = { userId: await Meteor.users.insertAsync({ profile: { name: 'Member' } }) }
    name = Random.id()
    projectId = await Projects.insertAsync({ userId: member.userId, name })
  })

  afterEach(async function () {
    for (const collection of [InboundInterfaces, OutboundInterfaces, WebhookVerification]) {
      await collection.removeAsync({ name })
    }
    await Projects.removeAsync(projectId)
    await Meteor.users.removeAsync({ _id: { $in: [admin.userId, member.userId] } })
  })

  it('manages inbound integrations and omits their script from the public listing', async function () {
    const input = { name, description: 'Fixture', active: true, processData: 'return null' }
    await assert.rejects(() => inboundinterfacesinsert._execute(member, input), {
      error: 'notifications.auth_error_method',
    })
    await inboundinterfacesinsert._execute(admin, input)
    const { _id } = await InboundInterfaces.findOneAsync({ name })
    const [listed] = await getInboundInterfaces._execute(member)
    assert.equal(listed._id, _id)
    assert.equal(listed.processData, undefined)
    await assert.rejects(() => getTasksFromInboundInterface._execute(member, { _id, projectId }), /inboundInterfaceError/)
    await inboundinterfacesupdate._execute(admin, { ...input, _id, active: false })
    assert.deepEqual(await getInboundInterfaces._execute(member), [])
    await inboundinterfacesremove._execute(admin, { _id })
    assert.equal(await InboundInterfaces.findOneAsync(_id), undefined)
  })

  it('rejects a stale inbound update after deletion without rejecting an unchanged save', async function () {
    const input = {
      name, description: 'Fixture', active: false, processData: 'return []',
    }
    await inboundinterfacesinsert._execute(admin, input)
    const { _id } = await InboundInterfaces.findOneAsync({ name })
    assert.equal(await inboundinterfacesupdate._execute(admin, { ...input, _id }), 'notifications.success')
    const other = await InboundInterfaces.insertAsync({ ...input })
    await inboundinterfacesremove._execute(admin, { _id })

    await assert.rejects(() => inboundinterfacesupdate._execute(admin, {
      ...input, _id, description: 'Unsaved revision',
    }), { error: 'notifications.interface_not_found' })
    assert.equal(await InboundInterfaces.findOneAsync(_id), undefined)
    assert.equal((await InboundInterfaces.findOneAsync(other)).description, input.description)
  })

  it('rejects a stale outbound update after deletion without rejecting an unchanged save', async function () {
    const input = {
      name, description: 'Fixture', active: false, processData: '', faIcon: 'test',
    }
    await outboundinterfacesinsert._execute(admin, input)
    const { _id } = await OutboundInterfaces.findOneAsync({ name })
    assert.equal(await outboundinterfacesupdate._execute(admin, { ...input, _id }), 'notifications.success')
    const other = await OutboundInterfaces.insertAsync({ ...input })
    await outboundinterfacesremove._execute(admin, { _id })

    await assert.rejects(() => outboundinterfacesupdate._execute(admin, {
      ...input, _id, description: 'Unsaved revision',
    }), { error: 'notifications.interface_not_found' })
    assert.equal(await OutboundInterfaces.findOneAsync(_id), undefined)
    assert.equal((await OutboundInterfaces.findOneAsync(other)).description, input.description)
  })

  it('returns an incoming integration’s task suggestions', async function () {
    const _id = await InboundInterfaces.insertAsync({
      name, active: true, processData: 'return [{ name: project.name + " review" }]',
    })
    const tasks = await getTasksFromInboundInterface._execute(member, { _id, projectId })
    assert.ok(Array.isArray(tasks))
    assert.deepEqual(Array.from(tasks, task => task.name), [name + ' review'])
  })

  it('manages and runs an outbound script on local data without an external transport', async function () {
    const input = {
      name, description: 'Fixture', active: true, faIcon: 'test',
      processData: 'if (this.data[0].hours !== 2) throw new Error("unexpected input")',
    }
    await outboundinterfacesinsert._execute(admin, input)
    const { _id } = await OutboundInterfaces.findOneAsync({ name })
    const [listed] = await getOutboundInterfaces._execute(member)
    assert.equal(listed._id, _id)
    assert.equal(listed.processData, undefined)
    assert.equal(await outboundinterfacesrun._execute(member, { _id, data: [{ hours: 2 }] }), 'notifications.success')
    await assert.rejects(() => outboundinterfacesrun._execute(member, { _id, data: [{ hours: 3 }] }), /unexpected input/)
    await outboundinterfacesupdate._execute(admin, { ...input, _id, faIcon: 'changed' })
    assert.equal((await OutboundInterfaces.findOneAsync(_id)).faIcon, 'changed')
    await outboundinterfacesremove._execute(admin, { _id })
    assert.equal(await outboundinterfacesrun._execute(member, { _id, data: [] }), false)
  })

  it('manages webhook configuration and associates a pending user with the active interface', async function () {
    const definition = {
      name, description: 'Fixture', allowedDomains: 'example.invalid', active: true,
      processData: 'return { action: "complete", userId: this.webhookData.userId }',
    }
    await webhookverificationinsert._execute(admin, definition)
    const { _id, verificationPeriod } = await WebhookVerification.findOneAsync({ name })
    assert.equal(verificationPeriod, 30)
    await webhookverificationupdate._execute(admin, { ...definition, _id, verificationType: 'Fixture verification' })
    const [listed] = await getWebhookVerification._execute(member)
    assert.equal(listed.processData, undefined)
    await Meteor.users.updateAsync(member.userId, { $set: { actionVerification: { required: true } } })
    assert.equal(await getDefaultVerificationType._execute(member), 'Fixture verification')
    assert.equal((await Meteor.users.findOneAsync(member.userId)).actionVerification.webhookInterfaceId, _id)
    const args = { _id, senderDomain: 'example.invalid', webhookData: { userId: member.userId } }
    await assert.rejects(() => processWebhookVerification._execute({ connection: {} }, args), { error: 'not-authorized' })
    const result = await processWebhookVerification._execute({}, args)
    assert.equal(result.userId, member.userId)
    assert.equal(result.action, 'complete')
    await webhookverificationremove._execute(admin, { _id })
    assert.deepEqual(await getWebhookVerification._execute(member), [])
  })

  it('reports the default type even for users without an outstanding verification', async function () {
    const _id = await WebhookVerification.insertAsync({
      name, active: true, verificationType: 'Fixture default',
    })
    assert.equal(await getDefaultVerificationType._execute(member), 'Fixture default')
    await WebhookVerification.updateAsync(_id, { $set: { active: false } })
    assert.equal(await getDefaultVerificationType._execute(member), '')
  })
  it('handles a configured verification sender and reports unusable integration output', async function () {
    const _id = await WebhookVerification.insertAsync({
      name, active: true, allowedDomains: '*.example.invalid',
      processData: 'return { action: "complete", userId: this.webhookData.userId }',
    })
    const args = { _id, senderDomain: 'verify.example.invalid', webhookData: { userId: member.userId } }
    const result = await processWebhookVerification._execute({}, args)
    assert.equal(result.action, 'complete')
    assert.equal(result.userId, member.userId)

    await WebhookVerification.updateAsync(_id, { $set: { processData: 'return null' } })
    assert.equal(await processWebhookVerification._execute({}, args), null)
    for (const processData of ['return 42', 'return undefined']) {
      await WebhookVerification.updateAsync(_id, { $set: { processData } })
      await assert.rejects(() => processWebhookVerification._execute({}, args), /must return an object/)
    }
    await WebhookVerification.updateAsync(_id, { $set: { active: false } })
    await assert.rejects(() => processWebhookVerification._execute({}, args), /not found or inactive/)
  })
})
