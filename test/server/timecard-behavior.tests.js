import assert from 'node:assert/strict'
import { Meteor } from 'meteor/meteor'
import { Random } from 'meteor/random'
import { Globalsettings } from '../../imports/api/globalsettings/globalsettings.js'
import Projects from '../../imports/api/projects/projects.js'
import Tasks from '../../imports/api/tasks/tasks.js'
import Timecards from '../../imports/api/timecards/timecards.js'
import {
  bulkInsertTimecards, deleteTimeCard, getTotalForWeekPerDay, getWeekTotal, updateTimeCard,
} from '../../imports/api/timecards/server/methods.js'

describe('Time entry writes and weekly reports (server)', function () {
  const startDate = new Date('2026-02-09T00:00:00.000Z')
  const endDate = new Date('2026-02-15T23:59:59.999Z')
  let userId
  let otherId
  let projectId
  let ruleId

  beforeEach(async function () {
    userId = Random.id()
    otherId = Random.id()
    for (const id of [userId, otherId]) {
      await Meteor.users.insertAsync({ _id: id, profile: { name: id } })
    }
    projectId = await Projects.insertAsync({ userId, name: 'Core project', public: false })
    ruleId = await Globalsettings.insertAsync({ name: 'timeEntryRule', value: 'return true' })
  })

  afterEach(async function () {
    await Globalsettings.removeAsync({ _id: ruleId })
    await Timecards.removeAsync({ projectId })
    await Tasks.removeAsync({ userId: { $in: [userId, otherId] } })
    await Projects.removeAsync({ _id: projectId })
    await Meteor.users.removeAsync({ _id: { $in: [userId, otherId] } })
  })

  it('imports valid rows and records the same task only once in the task list', async function () {
    const original = { projectId, task: 'Review', date: startDate, hours: 1.25 }
    const result = await bulkInsertTimecards._execute({ userId }, {
      timecards: [original, { ...original, date: endDate, hours: 1.5 }],
    })
    assert.equal(result.success, true)
    const entries = await Timecards.find({ projectId, userId }, { sort: { date: 1 } }).fetchAsync()
    assert.deepEqual(entries.map(({ date, hours, task }) => ({ date, hours, task })), [
      { date: startDate, hours: 1.25, task: 'Review' },
      { date: endDate, hours: 1.5, task: 'Review' },
    ])
    assert.equal(await Tasks.find({ userId, name: 'Review' }).countAsync(), 1)
  })

  it('rejects a time entry when the configured rule denies it', async function () {
    await Globalsettings.updateAsync(ruleId, { $set: { value: 'return false' } })
    await assert.rejects(() => bulkInsertTimecards._execute({ userId }, {
      timecards: [{ projectId, task: 'Review', date: startDate, hours: 1 }],
    }))
    assert.equal(await Timecards.find({ projectId }).countAsync(), 0)
    assert.equal(await Tasks.find({ userId }).countAsync(), 0)
  })

  it('updates the owner’s time entry and clears an omitted task rate', async function () {
    const _id = await Timecards.insertAsync({
      projectId, userId, task: 'Review', date: startDate, hours: 2, taskRate: 42,
    })
    await updateTimeCard._execute({ userId }, {
      _id, projectId, task: 'Planning', date: endDate, hours: 3.5, user: userId,
    })
    const updated = await Timecards.findOneAsync(_id)
    assert.equal(updated.task, 'Planning')
    assert.deepEqual(updated.date, endDate)
    assert.equal(updated.hours, 3.5)
    assert.equal(updated.taskRate, undefined)
  })

  it('does not delete another user’s time entry', async function () {
    const timecardId = await Timecards.insertAsync({
      projectId, userId, task: 'Review', date: startDate, hours: 2,
    })
    assert.equal(await deleteTimeCard._execute({ userId: otherId }, { timecardId }), 0)
    assert.equal((await Timecards.findOneAsync(timecardId)).hours, 2)
    assert.equal(await deleteTimeCard._execute({ userId }, { timecardId }), 1)
    assert.equal(await Timecards.findOneAsync(timecardId), undefined)
  })

  it('sums the user’s timecards at both weekly boundaries and excludes outside entries', async function () {
    for (const [id, date, hours] of [
      [userId, startDate, 1.25], [userId, startDate, 0.75], [userId, endDate, 2.5],
      [userId, new Date(+startDate - 1), 5], [userId, new Date(+endDate + 1), 6],
      [otherId, startDate, 9],
    ]) {
      await Timecards.insertAsync({ projectId, userId: id, task: 'Review', date, hours })
    }
    assert.equal(await getWeekTotal._execute({ userId }, { startDate, endDate }), 4.5)
    const byDay = await getTotalForWeekPerDay._execute({ userId }, { startDate, endDate })
    assert.deepEqual(byDay.sort((a, b) => a._id.date - b._id.date), [
      { _id: { date: startDate }, totalForDate: 2 },
      { _id: { date: endDate }, totalForDate: 2.5 },
    ])
  })
})
