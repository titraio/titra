import assert from 'node:assert/strict'
import { Meteor } from 'meteor/meteor'
import { Globalsettings } from '../../imports/api/globalsettings/globalsettings.js'
import { applyTimerPolicies, isValidTimerHours, recoverUserTimer, startUserTimer } from '../../imports/api/users/server/timerPolicy.js'
import Timecards from '../../imports/api/timecards/timecards.js'
import de from '../../imports/ui/translations/de.json'
import en from '../../imports/ui/translations/en.json'
import es from '../../imports/ui/translations/es.json'
import fr from '../../imports/ui/translations/fr.json'
import ru from '../../imports/ui/translations/ru.json'
import ukr from '../../imports/ui/translations/ukr.json'
import zh from '../../imports/ui/translations/zh.json'

describe('Timer policies (server)', function () {
  const started = new Date('2026-03-01T08:00:00Z')
  const after = (hours) => new Date(started.getTime() + hours * 3600000)
  let userId
  let messages
  let settingIds
  const setting = async (name, value) => {
    settingIds.push(await Globalsettings.insertAsync({ name, value }))
  }
  const sweep = (hours) => applyTimerPolicies({ now: after(hours), sendReminder: async (message) => messages.push(message) })
  beforeEach(async function () {
    messages = []
    settingIds = []
    userId = await Meteor.users.insertAsync({ profile: { name: 'Test' }, emails: [{ address: 'test@example.invalid', verified: true }] })
    await startUserTimer(userId, { timestamp: started, project: 'p', task: 'Review', startTime: '08:00', customFields: [{ name: 'reference', value: 'sample' }] })
  })
  afterEach(async function () {
    await Globalsettings.removeAsync({ _id: { $in: settingIds } })
    await Meteor.users.removeAsync(userId)
  })
  it('supplies timer settings, controls and reminder texts in all seven supported languages', function () {
    for (const [language, catalog] of Object.entries({ de, en, es, fr, ru, ukr, zh })) {
      for (const key of ['timer_reminder_hours', 'timer_auto_stop_hours', 'timer_hours_invalid']) {
        assert.ok(catalog.settings[key]?.trim(), language + ': ' + key)
      }
      for (const key of ['timer_auto_stopped', 'timer_recover', 'timer_stop', 'timer_unavailable', 'timer_reminder_subject', 'timer_reminder_body', 'start_timer']) {
        assert.ok(catalog.tracktime[key]?.trim(), language + ': ' + key)
      }
      assert.match(catalog.tracktime.timer_reminder_body, /\{hours\}/, language)
      assert.match(catalog.tracktime.timer_reminder_body, /\{url\}/, language)
    }
  })

  it('accepts whole nonnegative hours and rejects invalid settings', function () {
    for (const value of [0, 1, 24, 8760]) assert.equal(isValidTimerHours(value), true)
    for (const value of [-1, 1.5, '2', true, Infinity, NaN, 8761]) assert.equal(isValidTimerHours(value), false)
  })
  it('accepts a legacy null timer as idle', async function () {
    await Meteor.users.updateAsync(userId, { $set: { 'profile.timer': null, 'profile.timer_task': 'stale' } })
    assert.equal(await startUserTimer(userId, { timestamp: after(1) }), 1)
    const profile = (await Meteor.users.findOneAsync(userId)).profile
    assert.deepEqual(profile.timer, after(1))
    assert.equal(profile.timer_task, undefined)
  })

  it('does nothing when both policies are disabled', async function () {
    await setting('timerReminderHours', 0)
    await setting('timerAutoStopHours', 0)
    await sweep(12)
    assert.equal(messages.length, 0)
    assert.equal((await Meteor.users.findOneAsync(userId)).profile.timer_end, undefined)
  })
  it('reminds once, at the exact threshold, even with concurrent sweeps', async function () {
    await setting('timerReminderHours', 2)
    await sweep(1.99)
    assert.equal(messages.length, 0)
    await Promise.all([sweep(2), sweep(2), sweep(2)])
    await sweep(3)
    assert.equal(messages.length, 1)
    assert.equal(messages[0].recipient, 'test@example.invalid')
    assert.equal(messages[0].hours, 2)
  })
  it('freezes at the configured duration after downtime, preserves the draft and never books automatically', async function () {
    await setting('timerAutoStopHours', 8)
    await sweep(7.99)
    assert.equal((await Meteor.users.findOneAsync(userId)).profile.timer_end, undefined)
    await Promise.all([sweep(20), sweep(21)])
    const profile = (await Meteor.users.findOneAsync(userId)).profile
    assert.deepEqual(profile.timer_end, after(8))
    assert.equal(profile.timer_task, 'Review')
    assert.equal(await Timecards.find({ userId }).countAsync(), 0)
    assert.equal(await startUserTimer(userId, { timestamp: after(22) }), 0)
    const result = await recoverUserTimer(userId, started)
    assert.equal(result.duration, 8 * 3600000)
    assert.equal(result.project, 'p')
    assert.equal(result.entryStartTime, '08:00')
    assert.deepEqual(result.customFields, [{ name: 'reference', value: 'sample' }])
    assert.equal(await recoverUserTimer(userId, started), null)
    assert.equal(await Timecards.find({ userId }).countAsync(), 0)
  })
  it('does not send a running-timer reminder if the same scan automatically stops it', async function () {
    await setting('timerReminderHours', 8)
    await setting('timerAutoStopHours', 4)
    await sweep(10)
    assert.equal(messages.length, 0)
  })
  it('can stop timers while a reminder delivery is waiting and skips overdue timers in reminder-only scans', async function () {
    await setting('timerReminderHours', 1)
    await setting('timerAutoStopHours', 2)
    let unblock
    let delivered
    let entered
    const startedSending = new Promise(resolve => { entered = resolve })
    const pending = applyTimerPolicies({
      now: after(1), checkStop: false,
      sendReminder: () => { entered(); return new Promise(resolve => { unblock = resolve }) },
    }).then(() => { delivered = true })
    await startedSending
    try {
      await applyTimerPolicies({ now: after(3), checkReminders: false })
      assert.equal(delivered, undefined)
      assert.deepEqual((await Meteor.users.findOneAsync(userId)).profile.timer_end, after(2))
    } finally {
      unblock()
      await pending
    }
    await recoverUserTimer(userId, started)
    await startUserTimer(userId, { timestamp: after(4) })
    let sends = 0
    await applyTimerPolicies({ now: after(7), checkStop: false, sendReminder: async () => { sends += 1 } })
    assert.equal(sends, 0)
  })

  it('clears prior context and reminder marker when a new timer starts', async function () {
    await setting('timerReminderHours', 1)
    await sweep(2)
    assert.equal(messages.length, 1)
    await recoverUserTimer(userId, started)
    await startUserTimer(userId, { timestamp: after(3) })
    await sweep(4)
    assert.equal(messages.length, 2)
    const profile = (await Meteor.users.findOneAsync(userId)).profile
    assert.equal(profile.timer_project, undefined)
    assert.equal(profile.timer_task, undefined)
  })
  it('skips users without email and does not retry an uncertain SMTP failure', async function () {
    await setting('timerReminderHours', 1)
    await Meteor.users.updateAsync(userId, { $unset: { emails: '' } })
    await sweep(2)
    assert.equal(messages.length, 0)
    await Meteor.users.updateAsync(userId, { $set: { emails: [{ address: 'test@example.invalid' }] } })
    let attempts = 0
    await applyTimerPolicies({ now: after(3), sendReminder: async () => { attempts += 1; throw new Error('test failure') } })
    await applyTimerPolicies({ now: after(4), sendReminder: async () => { attempts += 1 } })
    assert.equal(attempts, 1)
  })
})
