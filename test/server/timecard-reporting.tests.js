import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { Meteor } from 'meteor/meteor'
import { asUser } from './imports/method-context.js'
import { Globalsettings } from '../../imports/api/globalsettings/globalsettings.js'
import Projects from '../../imports/api/projects/projects.js'
import Tasks from '../../imports/api/tasks/tasks.js'
import Timecards from '../../imports/api/timecards/timecards.js'
import {
  deleteTimeCardsForWeek, getDailyTimecards, getTotalHoursForPeriod, getWorkingHoursForPeriod,
  insertTimeCardMethod, sendToSiwapp, setTimeEntriesState, updateTimeCard, upsertWeek,
  userTimeCardsForPeriodByProjectByTaskMethod, timecardMutationScope,
} from '../../imports/api/timecards/server/methods.js'

describe('Time entry reporting and export (server)', function () {
  const startDate = new Date('2026-02-01T00:00:00.000Z')
  const endDate = new Date('2026-02-28T23:59:59.999Z')
  let userId
  let colleagueId
  let projectId
  let ruleId
  let ctx

  const call = (method, args) => asUser(userId, () => method._execute(ctx, args))
  const card = (extra = {}) => ({ projectId, userId, task: 'Review', date: startDate, hours: 2, ...extra })
  const period = () => ({
    projectId, userId, period: 'custom', dates: { startDate, endDate }, customer: 'all', limit: 0,
  })
  async function eventually(check) {
    for (let i = 0; i < 80; i += 1) {
      if (await check()) return
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    assert.fail('Expected time entry was not persisted')
  }

  beforeEach(async function () {
    userId = await Meteor.users.insertAsync({
      profile: {
        name: 'Reporter', dailyStartTime: '09:00', breakStartTime: '12:00', breakDuration: 0.5,
        regularWorkingTime: 8, timeunit: 'h', precision: 2,
      },
    })
    colleagueId = await Meteor.users.insertAsync({ profile: { name: 'Colleague' } })
    projectId = await Projects.insertAsync({ userId, name: 'Project' })
    ruleId = await Globalsettings.insertAsync({ name: 'timeEntryRule', value: 'return true' })
    ctx = { userId }
  })

  afterEach(async function () {
    await Globalsettings.removeAsync(ruleId)
    await Timecards.removeAsync({ projectId })
    await Tasks.removeAsync({ userId: { $in: [userId, colleagueId] } })
    await Projects.removeAsync(projectId)
    await Meteor.users.removeAsync({ _id: { $in: [userId, colleagueId] } })
  })

  it('stores a valid time entry through the server method and persists a weekly grid entry', async function () {
    await call(insertTimeCardMethod, { projectId, task: 'Meeting', date: startDate, hours: 1.25, user: userId })
    await eventually(() => Timecards.findOneAsync({ projectId, task: 'Meeting' }))
    const inserted = await Timecards.findOneAsync({ projectId, task: 'Meeting' })
    assert.deepEqual([inserted.userId, inserted.hours], [userId, 1.25])
    await call(upsertWeek, [{ projectId, task: 'Planning', date: endDate, hours: 2.5 }])
    await eventually(() => Timecards.findOneAsync({ projectId, task: 'Planning' }))
    assert.equal((await Timecards.findOneAsync({ projectId, task: 'Planning' })).hours, 2.5)
  })

  it('resolves weekly saving only when the database write completes', async function () {
    let signalWrite, releaseWrite
    const started = new Promise(resolve => { signalWrite = resolve })
    const barrier = new Promise(resolve => { releaseWrite = resolve })
    const original = Timecards.updateAsync
    const descriptor = Object.getOwnPropertyDescriptor(Timecards, 'updateAsync')
    Timecards.updateAsync = async function (...args) {
      signalWrite()
      await barrier
      return original.apply(this, args)
    }

    let acknowledged = false
    const finish = call(upsertWeek, [{ projectId, task: 'Blocked write', date: startDate, hours: 2 }])
      .then(() => { acknowledged = true })
    try {
      await started
      assert.equal(await Timecards.find({ projectId }).countAsync(), 0)
      assert.equal(acknowledged, false)
    } finally {
      releaseWrite()
      try {
        await finish
      } finally {
        if (descriptor) Object.defineProperty(Timecards, 'updateAsync', descriptor)
        else delete Timecards.updateAsync
      }
    }
    assert.equal((await Timecards.findOneAsync({ projectId })).hours, 2)
  })

  it('does not write any weekly rows when a later row is invalid or fails the entry rule', async function () {
    const first = { projectId, task: 'Planning', date: startDate, hours: 2 }
    assert.throws(() => call(upsertWeek, [first, { ...first, hours: 'two' }]), /Expected number/)
    assert.equal(await Timecards.find({ projectId }).countAsync(), 0)

    await Globalsettings.updateAsync(ruleId, { $set: { value: 'return timecard.hours < 4' } })
    await assert.rejects(() => call(upsertWeek, [first, { ...first, task: 'Rejected', hours: 4 }]), /time_entry_rule_failed/)
    assert.equal(await Timecards.find({ projectId }).countAsync(), 0)
    assert.equal(await Tasks.find({ userId }).countAsync(), 0)
  })

  it('allows authorized project administrators to record and edit a teammate’s time including a rate', async function () {
    await Projects.updateAsync(projectId, { $set: { admins: [], team: [colleagueId] } })
    const args = { projectId, task: 'Review', date: startDate, hours: 2, taskRate: 45, user: 'Colleague' }
    await call(insertTimeCardMethod, args)
    const lookup = () => Timecards.findOneAsync({ projectId, userId: colleagueId })
    await eventually(lookup)
    const entry = await lookup()
    assert.equal(entry.taskRate, 45)
    assert.equal(entry.hours, 2)
    await call(updateTimeCard, { ...args, _id: entry._id, hours: 3, taskRate: 55 })
    const after = await lookup()
    assert.deepEqual([after.userId, after.hours, after.taskRate], [colleagueId, 3, 55])
  })

  it('refuses delegated bookings from non-administrators or for people outside a private project', async function () {
    await Projects.updateAsync(projectId, { $set: { admins: [], team: [], public: false } })
    const args = { projectId, task: 'Review', date: startDate, hours: 2 }
    await assert.rejects(() => insertTimeCardMethod._execute({ userId: colleagueId }, { ...args, user: 'Reporter' }), {
      error: 'notifications.only_administrator_can_register_time',
    })
    await assert.rejects(() => call(insertTimeCardMethod, { ...args, user: 'No matching user' }), {
      error: 'notifications.user_not_found',
    })
    await assert.rejects(() => call(insertTimeCardMethod, { ...args, user: 'Colleague' }), {
      error: 'notifications.user_not_found_in_project',
    })
    await assert.rejects(() => call(updateTimeCard, { ...args, user: userId, _id: 'missing-entry' }), {
      error: 'globals.not_found',
    })
    assert.equal(await Timecards.find({ projectId }).countAsync(), 0)
  })

  it('aggregates custom-period hours per day and for the selected user', async function () {
    for (const extra of [{ hours: 1.25 }, { hours: 0.5 }, { date: endDate, hours: 2 },
      { date: new Date(+endDate + 1), hours: 20 }, { userId: colleagueId, hours: 10 }]) {
      await Timecards.insertAsync(card(extra))
    }
    const query = period()
    const { dailyHours, totalEntries } = await call(getDailyTimecards, query)
    assert.equal(totalEntries, 2)
    assert.deepEqual(dailyHours.map(x => x.totalHours).sort(), [1.75, 2])
    const totals = await call(getTotalHoursForPeriod, query)
    assert.equal(totals.totalEntries, 1)
    assert.equal(totals.totalHours[0].totalHours, 3.75)
    const groups = await call(userTimeCardsForPeriodByProjectByTaskMethod, { projectId, startDate, endDate })
    assert.equal(groups.length, 1)
    assert.equal(groups[0].entries.length, 3)
  })

  it('calculates recorded working hours and the difference from regular hours', async function () {
    await Timecards.insertAsync(card({ hours: 7 }))
    const { workingHours, totalEntries } = await call(getWorkingHoursForPeriod, {
      projectId, userId, period: 'custom', dates: { startDate, endDate }, limit: 0,
    })
    assert.equal(totalEntries, 1)
    const [day] = workingHours
    assert.deepEqual([day.startTime, day.endTime, day.totalTime, day.regularWorkingTimeDifference], ['09:00', '16:00', 7, -1])
  })

  it('changes export state and deletes only the selected task/date range', async function () {
    const chosen = await Timecards.insertAsync(card())
    const differentTask = await Timecards.insertAsync(card({ task: 'Build' }))
    const outside = await Timecards.insertAsync(card({ date: new Date(+endDate + 1) }))
    const colleagueEntry = await Timecards.insertAsync(card({ userId: colleagueId }))
    for (const state of ['exported', 'billed', 'new', 'notBillable']) {
      await call(setTimeEntriesState, { timeEntries: [chosen], state })
      assert.equal((await Timecards.findOneAsync(chosen)).state, state)
    }
    await call(deleteTimeCardsForWeek, { projectId, task: 'Review', startDate, endDate })
    assert.equal(await Timecards.findOneAsync(chosen), undefined)
    assert.ok(await Timecards.findOneAsync(differentTask))
    assert.ok(await Timecards.findOneAsync(outside))
    assert.ok(await Timecards.findOneAsync(colleagueEntry))
  })

  it('allows ordinary report export to mark own rows and a project administrator to mark team rows', async function () {
    await Projects.updateAsync(projectId, { $set: { team: [colleagueId] } })
    const own = await Timecards.insertAsync(card())
    const colleagueEntry = await Timecards.insertAsync(card({ userId: colleagueId }))
    // An ordinary team member can export a report containing both visible rows;
    // only their own row changes status, without altering the exported report.
    await asUser(colleagueId, () => setTimeEntriesState._execute({ userId: colleagueId },
      { timeEntries: [own, colleagueEntry], state: 'exported' }))
    assert.equal((await Timecards.findOneAsync(own)).state, undefined)
    assert.equal((await Timecards.findOneAsync(colleagueEntry)).state, 'exported')
    await call(setTimeEntriesState, { timeEntries: [own, colleagueEntry], state: 'billed' })
    assert.equal((await Timecards.findOneAsync(own)).state, 'billed')
    assert.equal((await Timecards.findOneAsync(colleagueEntry)).state, 'billed')
  })

  it('builds the status mutation scope from ownership and the administered projects only', function () {
    assert.deepEqual(timecardMutationScope('caller', ['managed']),
      { $or: [{ userId: 'caller' }, { projectId: { $in: ['managed'] } }] })
    assert.deepEqual(timecardMutationScope('caller', []),
      { $or: [{ userId: 'caller' }, { projectId: { $in: [] } }] })
  })

  it('bills only after a successful invoice response from a local Siwapp fixture', async function () {
    let payload
    let responseStatus = 422
    const server = createServer(async (req, res) => {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      payload = { path: req.url, body: JSON.parse(Buffer.concat(chunks).toString()) }
      if (responseStatus === null) {
        res.destroy()
        return
      }
      res.writeHead(responseStatus)
      res.end()
    })
    server.listen(0, '127.0.0.1')
    try {
      await once(server, 'listening')
      const url = `http://127.0.0.1:${server.address().port}`
      await Meteor.users.updateAsync(userId, { $set: { 'profile.siwappurl': url, 'profile.siwapptoken': 'fixture-only' } })
      const first = await Timecards.insertAsync(card({ hours: 2 }))
      await Timecards.insertAsync(card({ hours: 1.5 }))
      const billed = await Timecards.insertAsync(card({ hours: 8, state: 'billed' }))
      const nonBillable = await Timecards.insertAsync(card({ hours: 9, state: 'notBillable' }))
      const args = { projectId, timePeriod: 'custom', userId, customer: 'all', dates: { startDate, endDate } }
      await call(sendToSiwapp, args)
      assert.equal((await Timecards.findOneAsync(first)).state, undefined)
      responseStatus = null
      await assert.rejects(() => call(sendToSiwapp, args), /fetch failed|socket/i)
      assert.equal((await Timecards.findOneAsync(first)).state, undefined)
      responseStatus = 201
      assert.equal(await call(sendToSiwapp, args), 'notifications.siwapp_success')
      assert.equal(payload.path, '/api/v1/invoices')
      assert.equal(payload.body.data.attributes.draft, true)
      assert.equal(Number(payload.body.data.relationships.items.data[0].attributes.quantity), 3.5)
      assert.equal((await Timecards.findOneAsync(first)).state, 'billed')
      assert.equal((await Timecards.findOneAsync(billed)).state, 'billed')
      assert.equal((await Timecards.findOneAsync(nonBillable)).state, 'notBillable')
    } finally {
      await new Promise(resolve => server.close(resolve))
    }
  })

  it('leaves time unbilled when Siwapp is not configured', async function () {
    const id = await Timecards.insertAsync(card())
    await assert.rejects(() => call(sendToSiwapp, {
      projectId, timePeriod: 'custom', userId, customer: 'all', dates: { startDate, endDate },
    }))
    assert.equal((await Timecards.findOneAsync(id)).state, undefined)
  })

  it('moves a teammate’s booking between two projects managed by the caller', async function () {
    await Projects.updateAsync(projectId, { $set: { team: [colleagueId] } })
    const destination = await Projects.insertAsync({ userId, name: 'Destination', team: [colleagueId] })
    try {
      const entry = await Timecards.insertAsync(card({ userId: colleagueId }))
      await call(updateTimeCard, {
        _id: entry, projectId: destination, task: 'Review', date: startDate, hours: 2, user: 'Colleague',
      })
      const moved = await Timecards.findOneAsync(entry)
      assert.deepEqual([moved.projectId, moved.userId, moved.hours], [destination, colleagueId, 2])
    } finally {
      await Timecards.removeAsync({ projectId: destination })
      await Projects.removeAsync(destination)
    }
  })
})
