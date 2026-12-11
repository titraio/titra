import assert from 'node:assert/strict'
import { Meteor } from 'meteor/meteor'
import { Match } from 'meteor/check'
import { Random } from 'meteor/random'
import Projects from '../../imports/api/projects/projects.js'
import Tasks from '../../imports/api/tasks/tasks.js'
import Timecards from '../../imports/api/timecards/timecards.js'
import { bulkInsertTimecards, insertTimeCardMethod, upsertTimecard } from '../../imports/api/timecards/server/methods.js'

describe('Timecards (server)', function () {
  const date = new Date('2026-02-10T00:00:00.000Z')
  const task = 'Fixture task'
  let userId
  let projectId
  let key

  beforeEach(async function () {
    userId = Random.id()
    projectId = Random.id()
    key = { userId, projectId, date, task }
    await Meteor.users.insertAsync({ _id: userId, profile: { name: 'Timecard test owner' } })
    await Projects.insertAsync({ _id: projectId, userId, name: 'Fixture project', public: false })
  })

  afterEach(async function () {
    await Timecards.removeAsync({ userId })
    await Tasks.removeAsync({ userId })
    await Projects.removeAsync({ _id: projectId })
    await Meteor.users.removeAsync({ _id: userId })
  })

  it('replaces the hours of an existing entry instead of adding a duplicate', async function () {
    await upsertTimecard(projectId, task, date, 1.5, userId)
    const original = await Timecards.findOneAsync(key)
    assert.equal(original.hours, 1.5)

    await upsertTimecard(projectId, task, date, 2.75, userId)
    const entries = await Timecards.find(key).fetchAsync()
    assert.equal(entries.length, 1)
    assert.equal(entries[0]._id, original._id)
    assert.equal(entries[0].hours, 2.75)
  })

  it('removes only the matching entry when hours are set to zero', async function () {
    await upsertTimecard(projectId, task, date, 1.5, userId)
    const differentTask = await Timecards.insertAsync({ ...key, task: 'Different task', hours: 2 })
    const differentDay = await Timecards.insertAsync({
      ...key, date: new Date('2026-02-11T00:00:00.000Z'), hours: 3,
    })

    await upsertTimecard(projectId, task, date, 0, userId)

    assert.equal(await Timecards.find(key).countAsync(), 0)
    assert.equal((await Timecards.findOneAsync(differentTask)).hours, 2)
    assert.equal((await Timecards.findOneAsync(differentDay)).hours, 3)
    assert.equal(await Timecards.find({ userId }).countAsync(), 2)
  })

  it('rejects a string in hours before writing a timecard or task', async function () {
    await assert.rejects(
      async () => insertTimeCardMethod._execute({ userId }, {
        projectId, task, date, hours: '1.5', user: userId,
      }),
      (error) => error instanceof Match.Error,
    )
    assert.equal(await Timecards.find({ userId }).countAsync(), 0)
    assert.equal(await Tasks.find({ userId }).countAsync(), 0)
  })

  it('consolidates multiple entries for the same day and task into the supplied total', async function () {
    await Timecards.insertAsync({ ...key, hours: 1.25 })
    await Timecards.insertAsync({ ...key, hours: 2 })
    const differentTask = await Timecards.insertAsync({ ...key, task: 'Different task', hours: 4 })

    await upsertTimecard(projectId, task, date, 3.25, userId)

    const entries = await Timecards.find(key).fetchAsync()
    assert.equal(entries.length, 1)
    assert.equal(entries[0].hours, 3.25)
    assert.equal((await Timecards.findOneAsync(differentTask)).hours, 4)
  })

  it('rejects a bulk import with a malformed row before inserting any timecards', async function () {
    await assert.rejects(
      async () => bulkInsertTimecards._execute({ userId }, {
        timecards: [
          { projectId, task, date, hours: 1.5 },
          { projectId, task: 'Invalid input', date, hours: '2' },
        ],
      }),
      (error) => error instanceof Match.Error,
    )
    assert.equal(await Timecards.find({ userId }).countAsync(), 0)
    assert.equal(await Tasks.find({ userId }).countAsync(), 0)
  })
})
