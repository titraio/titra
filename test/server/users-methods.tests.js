import assert from 'node:assert/strict'
import { Meteor } from 'meteor/meteor'
import { Random } from 'meteor/random'
import { Globalsettings } from '../../imports/api/globalsettings/globalsettings.js'
import WebhookVerification from '../../imports/api/webhookverification/webhookverification.js'
import {
  adminCreateUser, adminDeleteUser, adminToggleUserAdmin, adminToggleUserState, adminUserStats,
  claimAdmin, getUserVerificationStatus, getUserVerificationUrl, resetUserSettings,
  setCustomPeriodDates, setTimer, updateProfile, updateSettings, updateTimeUnit,
} from '../../imports/api/users/server/methods.js'

describe('User accounts and preferences (server)', function () {
  let caller
  let other
  let extra
  let setting
  let webhook
  const start = new Date('2026-02-10T09:00:00.000Z')
  const end = new Date('2026-02-12T09:00:00.000Z')

  beforeEach(async function () {
    extra = setting = webhook = undefined
    caller = { userId: await Meteor.users.insertAsync({ profile: { name: 'Caller' } }) }
    other = { userId: await Meteor.users.insertAsync({ profile: { name: 'Other' } }) }
  })

  afterEach(async function () {
    if (extra) await Meteor.users.removeAsync(extra)
    if (setting) await Globalsettings.removeAsync(setting)
    if (webhook) await WebhookVerification.removeAsync(webhook)
    await Meteor.users.removeAsync({ _id: { $in: [caller.userId, other.userId] } })
  })

  it('updates and resets time preferences without replacing the user profile', async function () {
    await updateSettings._execute(caller, {
      unit: 'EUR', startOfWeek: 1, timeunit: 'h', timetrackview: 'd', enableWekan: false,
      hoursToDays: 7, precision: 2, dailyStartTime: '09:00', breakStartTime: '12:00',
      breakDuration: '0.5', regularWorkingTime: '7', theme: 'dark', language: 'de',
    })
    let profile = (await Meteor.users.findOneAsync(caller.userId)).profile
    assert.equal(profile.hoursToDays, 7)
    assert.equal(profile.name, 'Caller')
    assert.equal(profile.language, 'de')
    await resetUserSettings._execute(caller)
    profile = (await Meteor.users.findOneAsync(caller.userId)).profile
    assert.equal(profile.hoursToDays, undefined)
    assert.equal(profile.name, 'Caller')
  })

  it('changes only the current user time unit to one of the three supported choices', async function () {
    for (const timeunit of ['m', 'd', 'h']) {
      await updateTimeUnit._execute(caller, { timeunit })
      assert.deepEqual((await Meteor.users.findOneAsync(caller.userId)).profile, { name: 'Caller', timeunit })
      assert.deepEqual((await Meteor.users.findOneAsync(other.userId)).profile, { name: 'Other' })
    }
    assert.throws(() => updateTimeUnit._execute(caller, { timeunit: 'invalid' }), /Match error/)
    assert.deepEqual((await Meteor.users.findOneAsync(caller.userId)).profile, { name: 'Caller', timeunit: 'h' })
  })

  it('stores the custom period and clears timer data when the timer is reset', async function () {
    await setCustomPeriodDates._execute(caller, { customStartDate: start, customEndDate: end })
    await setTimer._execute(caller, {
      timestamp: start, project: 'fixture-project', task: 'Review', startTime: '09:00',
      customFields: [{ name: 'reference', value: 'sample' }],
    })
    let profile = (await Meteor.users.findOneAsync(caller.userId)).profile
    assert.deepEqual(profile.customStartDate, start)
    assert.deepEqual(profile.customEndDate, end)
    assert.deepEqual(profile.timer, start)
    assert.equal(profile.timer_task, 'Review')
    await setTimer._execute(caller, {})
    profile = (await Meteor.users.findOneAsync(caller.userId)).profile
    for (const field of ['timer', 'timer_project', 'timer_task', 'timer_custom_fields', 'timer_start_time']) {
      assert.equal(profile[field], undefined)
    }
  })

  it('allows the first admin claim but prevents a second user from claiming admin', async function () {
    assert.match(await claimAdmin._execute(caller), /Caller/)
    assert.equal((await Meteor.users.findOneAsync(caller.userId)).isAdmin, true)
    await assert.rejects(() => claimAdmin._execute(other), /Unable to claim admin rights/)
    assert.notEqual((await Meteor.users.findOneAsync(other.userId)).isAdmin, true)
  })

  it('lets an admin create, manage and remove a user, but denies non-admin removal', async function () {
    await Meteor.users.updateAsync(caller.userId, { $set: { isAdmin: true } })
    const email = `fixture-${Random.id()}@example.invalid`
    extra = await adminCreateUser._execute(caller, {
      name: 'Created user', email, password: Random.id(), isAdmin: false,
      currentLanguageProject: 'Project', currentLanguageProjectDesc: 'Description',
    })
    assert.equal((await Meteor.users.findOneAsync(extra)).emails[0].address, email)
    await assert.rejects(() => adminDeleteUser._execute(other, { userId: extra }), {
      error: 'notifications.auth_error_method',
    })
    await adminToggleUserAdmin._execute(caller, { userId: extra, isAdmin: true })
    await adminToggleUserState._execute(caller, { userId: extra, inactive: true })
    assert.equal((await Meteor.users.findOneAsync(extra)).inactive, true)
    const stats = await adminUserStats._execute(caller)
    assert.equal(stats.adminUsers, 2)
    assert.equal(stats.inactiveUsers, 1)
    await adminDeleteUser._execute(caller, { userId: extra })
    assert.equal(await Meteor.users.findOneAsync(extra), undefined)
  })

  it('starts action verification when an anonymous profile becomes named', async function () {
    setting = await Globalsettings.insertAsync({ name: 'enableUserActionVerification', value: true })
    webhook = await WebhookVerification.insertAsync({
      active: true, verificationPeriod: 2, serviceUrl: 'https://verification.example.invalid/form?keep=1',
      urlParam: 'person',
    })
    await updateProfile._execute(caller, { name: 'Renamed' })
    const user = await Meteor.users.findOneAsync(caller.userId)
    assert.equal(user.profile.name, 'Renamed')
    assert.equal(user.actionVerification.webhookInterfaceId, webhook)
    assert.equal(user.actionVerification.completed, false)
    const url = new URL(await getUserVerificationUrl._execute(caller))
    assert.equal(url.searchParams.get('person'), caller.userId)
    assert.equal(url.searchParams.get('keep'), '1')
    const status = await getUserVerificationStatus._execute(caller)
    assert.equal(status.required, true)
    assert.equal(status.overdue, false)
    assert.deepEqual(await getUserVerificationStatus._execute(other), { required: false })
  })

  it('reports overdue verification and does not invent a URL when no interface is configured', async function () {
    await Meteor.users.updateAsync(caller.userId, {
      $set: { actionVerification: { required: true, completed: false, deadline: start } },
    })
    const status = await getUserVerificationStatus._execute(caller)
    assert.equal(status.overdue, true)
    assert.equal(status.daysRemaining, 0)
    await assert.rejects(() => getUserVerificationUrl._execute(caller), { error: 'no-webhook-configured' })
    await assert.rejects(() => getUserVerificationUrl._execute(other), { error: 'verification-not-required' })
  })

  it('assigns the default verification interface to a pending legacy user and detects configuration errors', async function () {
    await Meteor.users.updateAsync(caller.userId, { $set: { actionVerification: { required: true } } })
    webhook = await WebhookVerification.insertAsync({ active: true })
    await assert.rejects(() => getUserVerificationUrl._execute(caller), { error: 'service-url-not-configured' })
    assert.equal((await Meteor.users.findOneAsync(caller.userId)).actionVerification.webhookInterfaceId, webhook)
    await WebhookVerification.updateAsync(webhook, { $set: { serviceUrl: 'https://verification.example.invalid/' } })
    const url = new URL(await getUserVerificationUrl._execute(caller))
    assert.equal(url.searchParams.get('client_reference_id'), caller.userId)
    await WebhookVerification.updateAsync(webhook, { $set: { active: false } })
    await assert.rejects(() => getUserVerificationUrl._execute(caller), { error: 'webhook-not-found' })
  })
})
