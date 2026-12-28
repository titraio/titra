import assert from 'node:assert/strict'
import { Meteor } from 'meteor/meteor'
import bcrypt from 'bcrypt'
import { Random } from 'meteor/random'
import { setTimeout as delay } from 'node:timers/promises'
import { asUser } from './imports/method-context.js'
import dayjs from 'dayjs'
import utc from 'dayjs/plugin/utc'
import Projects from '../../imports/api/projects/projects.js'
import Timecards from '../../imports/api/timecards/timecards.js'
import Tasks from '../../imports/api/tasks/tasks.js'
import CustomFields from '../../imports/api/customfields/customfields.js'
import { Dashboards } from '../../imports/api/dashboards/dashboards.js'
import { Globalsettings } from '../../imports/api/globalsettings/globalsettings.js'
import InboundInterfaces from '../../imports/api/inboundinterfaces/inboundinterfaces.js'
import OutboundInterfaces from '../../imports/api/outboundinterfaces/outboundinterfaces.js'
import Notifications from '../../imports/api/notifications/notifications.js'
import WebhookVerification from '../../imports/api/webhookverification/webhookverification.js'
import Transactions from '../../imports/api/transactions/transactions.js'
import '../../imports/api/projects/server/publications.js'
import '../../imports/api/timecards/server/publications.js'
import '../../imports/api/tasks/server/publications.js'
import '../../imports/api/customfields/server/publications.js'
import '../../imports/api/customers/server/publications.js'
import '../../imports/api/dashboards/server/publications.js'
import '../../imports/api/globalsettings/server/publications.js'
import '../../imports/api/inboundinterfaces/server/publications.js'
import '../../imports/api/outboundinterfaces/server/publications.js'
import '../../imports/api/notifications/server/publications.js'
import '../../imports/api/users/server/publications.js'
import '../../imports/api/transactions/server/publications.js'
import '../../imports/api/webhookverification/server/publications.js'

dayjs.extend(utc)

describe('Meteor publications (server)', function () {
  let fixtures
  let subscriptions
  let owner
  let admin
  let other
  let inactive
  let project
  let hidden
  const day = new Date('2026-02-10T00:00:00.000Z')

  async function insert(collection, data) {
    const id = await collection.insertAsync(data)
    fixtures.push([collection, id])
    return id
  }

  async function publish(name, userId, ...args) {
    const state = { ready: false, messages: [], stop: [] }
    subscriptions.push(state)
    const handler = Meteor.server.publish_handlers[name]
    assert.equal(typeof handler, 'function', `registered publication: ${name}`)
    const context = {
      userId,
      ready() { state.ready = true },
      stop() { state.stopped = true },
      onStop(fn) { state.stop.push(fn) },
      added: (...message) => state.messages.push(['added', ...message]),
      changed: (...message) => state.messages.push(['changed', ...message]),
      removed: (...message) => state.messages.push(['removed', ...message]),
    }
    const cursor = await asUser(userId, () => handler.apply(context, args))
    state.rows = cursor ? await cursor.fetchAsync() : []
    return state
  }

  async function until(predicate) {
    for (let i = 0; i < 80; i += 1) {
      if (predicate()) return
      await delay(20)
    }
    assert.fail('Expected a publication update')
  }

  beforeEach(async function () {
    fixtures = []
    subscriptions = []
    owner = await insert(Meteor.users, { profile: { name: `Owner ${Random.id()}`, APItoken: 'fixture' } })
    admin = await insert(Meteor.users, { isAdmin: true, profile: { name: 'Admin' } })
    other = await insert(Meteor.users, { profile: { name: 'Colleague' } })
    inactive = await insert(Meteor.users, { inactive: true, profile: { name: 'Inactive' } })
    project = await insert(Projects, { userId: owner, name: 'Current project', rate: 100, customer: 'Client A' })
    hidden = await insert(Projects, { userId: other, name: 'Private project', customer: 'Client B' })
  })

  afterEach(async function () {
    for (const subscription of subscriptions) {
      for (const stop of subscription.stop) await stop()
    }
    for (const [collection, id] of fixtures.reverse()) await collection.removeAsync(id)
  })

  it('lists only visible projects and respects a requested limit', async function () {
    await insert(Projects, { userId: other, name: 'Public', public: true })
    await insert(Projects, { userId: other, name: 'Shared', team: [owner] })
    assert.equal((await publish('myprojects', null)).ready, true)
    const full = await publish('myprojects', owner)
    assert.deepEqual(full.rows.map(x => x.name).sort(), ['Current project', 'Public', 'Shared'])
    assert.equal((await publish('myprojects', owner, { projectLimit: 1 })).rows.length, 1)
    assert.deepEqual((await publish('singleProject', owner, hidden)).rows, [])
    assert.deepEqual((await publish('singleProject', owner, project)).rows.map(x => x._id), [project])
    assert.equal((await publish('publicProjectName', owner, project)).rows[0].name, 'Current project')
  })

  it('publishes the project’s current hours and cost and streams an added timecard', async function () {
    const today = dayjs.utc().startOf('month').toDate()
    await insert(Timecards, { projectId: project, userId: owner, date: today, hours: 2 })
    assert.equal((await publish('projectStats', owner, hidden)).ready, true)
    const sub = await publish('projectStats', owner, project)
    assert.equal(sub.messages[0][3].totalHours, 2)
    assert.equal(sub.messages[0][3].totalRevenue, 200)
    await insert(Timecards, { projectId: project, userId: owner, date: today, hours: 1 })
    await until(() => sub.messages.some(x => x[0] === 'changed' && x[3].totalHours === 3))
    assert.ok(sub.messages.some(x => x[0] === 'changed' && x[3].totalRevenue === 300))
  })

  it('keeps hours and revenue accurate when an existing booking is moved, edited and deleted', async function () {
    await insert(Globalsettings, { name: 'allowIndividualTaskRates', value: true })
    await Projects.updateAsync(project, { $set: { rates: { [other]: 70 } } })
    const now = dayjs.utc()
    const timecard = await insert(Timecards, {
      projectId: project, userId: other, date: now.startOf('month').toDate(), hours: 2, taskRate: 45,
    })
    const sub = await publish('projectStats', owner, project)
    const snapshot = () => {
      const row = sub.messages.at(-1)[3]
      return [row.totalHours, row.totalRevenue, row.currentMonthHours, row.previousMonthHours]
    }
    assert.deepEqual(snapshot(), [2, 90, 2, 0])
    await Timecards.updateAsync(timecard, {
      $set: { hours: 3, date: now.subtract(1, 'month').startOf('month').toDate() },
      $unset: { taskRate: '' },
    })
    await until(() => sub.messages.length === 2)
    assert.deepEqual(snapshot(), [3, 210, 0, 3])
    await Timecards.removeAsync(timecard)
    await until(() => sub.messages.length === 3)
    assert.deepEqual(snapshot(), [0, 0, 0, 0])
  })

  it('updates lifetime totals even when an edited booking is outside the three monthly columns', async function () {
    const date = dayjs.utc().subtract(6, 'months').startOf('month').toDate()
    const old = await insert(Timecards, { projectId: project, userId: owner, hours: 2, date })
    const sub = await publish('projectStats', owner, project)
    assert.equal(sub.messages[0][3].totalHours, 2)
    await Timecards.updateAsync(old, { $set: { hours: 4 } })
    await until(() => sub.messages.length > 1)
    const { totalHours, totalRevenue, currentMonthHours } = sub.messages.at(-1)[3]
    assert.deepEqual([totalHours, totalRevenue, currentMonthHours], [4, 400, 0])
  })

  it('publishes period timecards by date, member and visible non-archived projects', async function () {
    const timecard = (projectId, userId, date = day) => ({ projectId, userId, date, hours: 2 })
    const userEntry = await insert(Timecards, timecard(project, owner))
    const teamEntry = await insert(Timecards, timecard(project, other))
    await insert(Timecards, timecard(hidden, other))
    await insert(Timecards, timecard(project, owner, new Date(+day + 86400000)))
    const archived = await insert(Projects, { userId: owner, archived: true })
    await insert(Timecards, timecard(archived, owner))
    const dates = { startDate: day, endDate: day }
    assert.deepEqual((await publish('periodTimecards', owner, { ...dates, userId: 'all' })).rows
      .map(x => x._id).sort(), [userEntry, teamEntry].sort())
    assert.deepEqual((await publish('periodTimecards', owner, { ...dates, userId: owner })).rows
      .map(x => x._id), [userEntry])
    assert.equal((await publish('singleTimecard', owner, userEntry)).rows[0]._id, userEntry)
    assert.equal((await publish('singleTimecard', owner, teamEntry)).rows[0]._id, teamEntry)
  })

  it('filters, sorts and counts detailed report entries and observes count changes', async function () {
    const one = await insert(Timecards, { projectId: project, userId: owner, hours: 2, date: day, task: 'Review draft' })
    const two = await insert(Timecards, { projectId: project, userId: owner, hours: 1, date: day, task: 'Review edits' })
    await insert(Timecards, { projectId: hidden, userId: other, hours: 3, date: day, task: 'Review private' })
    const args = {
      projectId: project, userId: owner, customer: 'all', period: 'custom',
      dates: { startDate: day, endDate: day }, search: 'Review',
    }
    const entries = await publish('getDetailedTimeEntriesForPeriod', owner, {
      ...args, limit: 1, page: 1, sort: { column: 4, order: 'asc' }, filters: { state: 'new' },
    })
    assert.deepEqual(entries.rows.map(x => x._id), [two])
    const count = await publish('getDetailedTimeEntriesForPeriodCount', owner, args)
    assert.equal(count.messages[0][3].count, 2)
    await Timecards.removeAsync(one)
    await until(() => count.messages.some(x => x[0] === 'changed' && x[3].count === 1))
    await insert(Timecards, { projectId: project, userId: owner, hours: 3, date: day, task: 'Review final' })
    await until(() => count.messages.some(x => x[0] === 'changed' && x[3].count === 2))
  })

  it('publishes the users who booked time without inactive profiles', async function () {
    for (const userId of [owner, owner, inactive]) {
      await insert(Timecards, { projectId: project, date: day, userId, hours: 1 })
    }
    for (const id of [project, 'all']) {
      const result = await publish('projectUsers', owner, { projectId: id })
      assert.equal(result.ready, true)
      assert.deepEqual(result.messages[0][3].users.map(x => x._id), [owner])
    }
  })

  it('filters task names literally and combines personal and project tasks', async function () {
    await insert(Globalsettings, { name: 'taskSearchNumResults', value: 10 })
    await insert(Tasks, { userId: owner, name: 'Review [draft]' })
    await insert(Tasks, { projectId: project, name: 'Project draft' })
    await insert(Tasks, { userId: other, name: 'Other draft' })
    const filtered = await publish('mytasks', owner, { projectId: project, filter: '[draft]' })
    assert.deepEqual(filtered.rows.map(x => x.name), ['Review [draft]'])
    const unfiltered = await publish('mytasks', owner, { projectId: project })
    assert.deepEqual(unfiltered.rows.map(x => x.name).sort(), ['Project draft', 'Review [draft]'])
    assert.deepEqual((await publish('allmytasks', owner, { limit: 3 })).rows.map(x => x.name), ['Review [draft]'])
    assert.deepEqual((await publish('allmytasks', owner, { filter: 'absent', limit: 3 })).rows, [])
    assert.deepEqual((await publish('projectTasks', owner, { projectId: project })).rows.map(x => x.name), ['Project draft'])
  })

  it('limits restricted settings and interface configuration to administrators', async function () {
    const setting = await insert(Globalsettings, { name: 'fixturePrivateSetting', restricted: true })
    const publicSetting = await insert(Globalsettings, { name: 'fixturePublicSetting' })
    const normal = (await publish('globalsettings', owner)).rows.map(x => x._id)
    assert.ok(normal.includes(publicSetting))
    assert.ok(!normal.includes(setting))
    assert.ok((await publish('globalsettings', admin)).rows.some(x => x._id === setting))
    for (const [name, collection] of [
      ['inboundinterfaces', InboundInterfaces],
      ['outboundinterfaces', OutboundInterfaces],
      ['webhookverification', WebhookVerification],
    ]) {
      const id = await insert(collection, { name: 'Fixture interface' })
      assert.equal((await publish(name, null)).ready, true)
      assert.ok((await publish(name, admin)).rows.some(x => x._id === id))
    }
  })

  it('filters transaction history by text, sort and limit, only for admins', async function () {
    await insert(Transactions, { user: 'Fixture', method: 'projectUpdate', timestamp: day })
    const newest = await insert(Transactions, {
      user: 'Fixture', method: 'projectCreate', timestamp: new Date(+day + 100),
    })
    await insert(Transactions, { user: 'Fixture', method: 'dashboardCreate', timestamp: new Date(+day + 200) })
    await assert.rejects(() => publish('allTransactions', owner, { limit: 1 }), {
      error: 'notifications.auth_error_method',
    })
    const result = await publish('allTransactions', admin, { limit: 1, filter: 'PROJECT' })
    assert.deepEqual(result.rows.map(x => x._id), [newest])
  })

  it('filters custom fields by class and notifications by recipient', async function () {
    const field = await insert(CustomFields, { name: 'Fixture project field', classname: 'project' })
    await insert(CustomFields, { name: 'Fixture other field', classname: 'user' })
    assert.equal((await publish('customfields')).rows.length, 2)
    assert.deepEqual((await publish('customfieldsForClass', owner, { classname: 'project' })).rows
      .map(x => x._id), [field])
    const notification = await insert(Notifications, { userId: owner, message: 'Fixture' })
    await insert(Notifications, { userId: other, message: 'Unrelated' })
    assert.equal((await publish('mynotifications')).ready, true)
    assert.deepEqual((await publish('mynotifications', owner)).rows.map(x => x._id), [notification])
  })

  it('publishes the selected project’s customer', async function () {
    const result = await publish('projectCustomers', owner, { projectId: project })
    assert.equal(result.ready, true)
    assert.deepEqual(result.messages, [['added', 'customers', 'Client A', { name: 'Client A' }]])
  })

  it('returns only public dashboard metadata, including a missing-share placeholder', async function () {
    const slug = `fixture-${Random.id()}`
    const id = await insert(Dashboards, { projectId: project, sharedBy: owner, slug, password: 'stored-value', hasPassword: true })
    const actual = await publish('dashboardPublicMeta', null, slug)
    const missing = await publish('dashboardPublicMeta', null, 'nonexistent-fixture')
    assert.deepEqual(actual.messages, [['added', 'dashboards', id, { slug, hasPassword: true, exists: true }]])
    assert.deepEqual(missing.messages, [['added', 'dashboards', 'nonexistent-fixture', { exists: false, hasPassword: false }]])
  })

  it('returns an open dashboard’s timecards within its configured period', async function () {
    const id = await insert(Dashboards, {
      projectId: project, sharedBy: owner, timePeriod: 'custom', startDate: day.toISOString(), endDate: day.toISOString(),
    })
    const match = await insert(Timecards, { projectId: project, userId: owner, hours: 2, date: day })
    await insert(Timecards, { projectId: hidden, userId: other, hours: 3, date: day })
    await insert(Timecards, { projectId: project, userId: owner, hours: 4, date: new Date(+day + 86400000) })
    const sub = await publish('dashboardTimecardsById', null, id)
    assert.deepEqual(sub.rows.map(x => x._id), [match])
    assert.deepEqual(Object.keys(sub.rows[0]).sort(), ['_id', 'date', 'hours'])
    assert.deepEqual((await publish('dashboardProjectName', null, id)).rows, [{ _id: project, name: 'Current project' }])
    assert.equal((await publish('dashboardTimecardsById', null, Random.id())).ready, true)
    assert.equal((await publish('dashboardDetailsById', null, id)).rows[0]._id, id)
    assert.equal((await publish('myDashboards', null)).ready, true)
    assert.deepEqual((await publish('myDashboards', owner)).rows.map(x => x._id), [id])
    assert.deepEqual((await publish('allDashboardsDetails', admin)).rows.map(x => x._id), [id])
  })

  it('requires the correct dashboard password and returns only matching-project timecards', async function () {
    const password = 'Synthetic dashboard passphrase'
    const id = await insert(Dashboards, {
      projectId: project, sharedBy: owner, timePeriod: 'all', password: await bcrypt.hash(password, 4), hasPassword: true,
    })
    const match = await insert(Timecards, { projectId: project, userId: owner, hours: 2, date: day })
    await insert(Timecards, { projectId: hidden, userId: other, hours: 3, date: day })
    assert.deepEqual((await publish('dashboardTimecardsById', null, id, password)).rows.map(x => x._id), [match])
    assert.equal((await publish('dashboardDetailsById', null, id, password)).rows[0]._id, id)
    for (const [name, user, args] of [['dashboardDetailsById', null, [id, password]], ['myDashboards', owner, []], ['allDashboardsDetails', admin, []]]) {
      const [row] = (await publish(name, user, ...args)).rows
      assert.equal(row.hasPassword, true)
      assert.equal('password' in row, false)
      assert.equal('sharedBy' in row, false)
    }
    for (const name of ['dashboardTimecardsById', 'dashboardDetailsById']) {
      await assert.rejects(() => publish(name, null, id, 'incorrect fixture password'), { error: 'Wrong password' })
    }
    await assert.rejects(() => publish('myDashboards', inactive), { error: 'notifications.auth_error_method' })
  })

  it('ends a legitimate share subscription after the sharing member leaves the project', async function () {
    await Projects.updateAsync(project, { $set: { team: [other] } })
    const id = await insert(Dashboards, { projectId: project, timePeriod: 'all', sharedBy: other })
    await insert(Timecards, { projectId: project, userId: owner, hours: 2, date: day })
    const subscription = await publish('dashboardTimecardsById', null, id)
    assert.equal(subscription.rows.length, 1)
    // An ordinary administrator updates project membership. Check lifecycle only.
    await Projects.updateAsync(project, { $set: { team: [] } })
    await until(() => subscription.stopped)
    assert.equal(subscription.stopped, true)
  })

  it('uses the dashboard’s calendar period and supports an empty dashboard list', async function () {
    const newbie = await insert(Meteor.users, { profile: { name: 'No projects' } })
    assert.equal((await publish('myDashboards', newbie)).ready, true)
    const id = await insert(Dashboards, { projectId: project, sharedBy: owner, timePeriod: 'lastMonth' })
    const lastMonth = dayjs.utc().subtract(1, 'month').startOf('month').toDate()
    const match = await insert(Timecards, { projectId: project, userId: owner, hours: 2, date: lastMonth })
    await insert(Timecards, { projectId: project, userId: owner, hours: 3, date: dayjs.utc().startOf('month').toDate() })
    assert.deepEqual((await publish('dashboardTimecardsById', null, id)).rows.map(x => x._id), [match])
  })

  it('limits the daily timecard publication to the signed-in user and date', async function () {
    const match = await insert(Timecards, { projectId: project, userId: owner, hours: 2, date: day })
    await insert(Timecards, { projectId: project, userId: other, hours: 3, date: day })
    await insert(Timecards, { projectId: project, userId: owner, hours: 4, date: new Date(+day + 86400000) })
    const result = await publish('myTimecardsForDate', owner, { date: '2026-02-10T00:00:00' })
    assert.deepEqual(result.rows.map(x => x._id), [match])
    await assert.rejects(() => publish('myTimecardsForDate', null, { date: '2026-02-10' }), { error: 'notifications.auth_error_method' })
  })

  it('limits team profiles to active users and admin search to matching records', async function () {
    await Projects.updateAsync(project, { $set: { team: [inactive] } })
    const members = await publish('projectTeam', owner, { projectId: project, userIds: [owner, inactive] })
    assert.deepEqual(members.rows.map(x => x._id), [owner])
    assert.equal(members.rows[0].profile.APItoken, undefined)
    const mine = await publish('userRoles', owner)
    assert.deepEqual(mine.rows.map(x => x._id), [owner])
    const dashboard = await insert(Dashboards, { projectId: project, resourceId: owner })
    assert.deepEqual((await publish('dashboardUser', owner, { _id: dashboard })).rows.map(x => x._id), [owner])
    const search = await publish('adminUserList', admin, { search: 'Colleague', limit: 1 })
    assert.deepEqual(search.rows.map(x => x._id), [other])
    await assert.rejects(() => publish('adminUserList', owner, {}), { error: 'notifications.auth_error_method' })
  })

  it('publishes active project resources and updates the list as their timecards change', async function () {
    const entry = async userId => insert(Timecards, { projectId: project, date: day, userId, hours: 1 })
    const first = await entry(owner)
    await entry(inactive)
    const sub = await publish('projectResources', owner, { projectId: ['all'] })
    assert.deepEqual(sub.messages.map(x => [x[0], x[2]]), [['added', owner]])
    await entry(other)
    await until(() => sub.messages.some(x => x[0] === 'added' && x[2] === other))
    await Timecards.removeAsync(first)
    await until(() => sub.messages.some(x => x[0] === 'removed' && x[2] === owner))
  })

  it('publishes the distinct customers for selected visible projects only', async function () {
    const shared = await insert(Projects, { userId: other, team: [owner], customer: 'Client C' })
    const duplicate = await insert(Projects, { userId: owner, customer: 'Client A' })
    await insert(Projects, { userId: owner, customer: 'Unselected customer' })
    const { ready, messages } = await publish('projectCustomers', owner, {
      projectId: [project, shared, duplicate, hidden],
    })
    assert.equal(ready, true)
    assert.deepEqual(messages.map(x => x[3].name).sort(), ['Client A', 'Client C'])
  })

  it('deduplicates customers across all visible projects', async function () {
    await insert(Projects, { userId: other, team: [owner], customer: 'Client A' })
    await insert(Projects, { userId: other, public: true, customer: 'Client C' })
    await insert(Projects, { userId: owner })
    const result = await publish('projectCustomers', owner, { projectId: 'all' })
    assert.equal(result.ready, true)
    assert.deepEqual(result.messages.map(x => x[3].name).sort(), ['Client A', 'Client C'])
  })

  it('calculates task-rate revenue and falls back to member and project rates', async function () {
    await insert(Globalsettings, { name: 'allowIndividualTaskRates', value: true })
    await Projects.updateAsync(project, { $set: { rates: { [other]: 70 } } })
    for (const [monthsAgo, userId, hours, taskRate] of [
      [0, owner, 2, 45], [1, other, 3, undefined], [2, owner, 1, undefined],
    ]) {
      const date = dayjs.utc().subtract(monthsAgo, 'months').startOf('month').toDate()
      await insert(Timecards, { projectId: project, userId, date, hours, ...(taskRate ? { taskRate } : {}) })
    }
    const sub = await publish('projectStats', owner, project)
    const { totalHours, totalRevenue, currentMonthHours, previousMonthHours, beforePreviousMonthHours } = sub.messages[0][3]
    assert.deepEqual([totalHours, totalRevenue, currentMonthHours, previousMonthHours, beforePreviousMonthHours],
      [6, 400, 2, 3, 1])
  })

  it('streams new bookings across all three reporting months using the member rate', async function () {
    await Projects.updateAsync(project, { $set: { rates: { [other]: 70 } } })
    const dateFor = monthsAgo => dayjs.utc().subtract(monthsAgo, 'months').startOf('month').toDate()
    for (const monthsAgo of [0, 1, 2]) {
      await insert(Timecards, { projectId: project, userId: owner, hours: 1, date: dateFor(monthsAgo) })
    }
    const sub = await publish('projectStats', owner, project)
    for (const monthsAgo of [0, 1, 2]) {
      await insert(Timecards, { projectId: project, userId: other, hours: 2, date: dateFor(monthsAgo) })
      await until(() => sub.messages.length === monthsAgo + 2)
    }
    const { totalHours, totalRevenue, currentMonthHours, previousMonthHours, beforePreviousMonthHours } = sub.messages.at(-1)[3]
    assert.deepEqual([totalHours, totalRevenue, currentMonthHours, previousMonthHours, beforePreviousMonthHours],
      [9, 720, 3, 3, 3])
  })

  it('publishes the allowed profile fields for a legitimate project member', async function () {
    await Projects.updateAsync(project, { $set: { team: [other], admins: [admin] } })
    await insert(Timecards, { projectId: project, userId: owner, hours: 2, date: day })
    const roster = await publish('projectTeam', other, { projectId: project, userIds: [owner, other, admin] })
    assert.deepEqual(roster.rows.map(x => x._id).sort(), [owner, other, admin].sort())
    for (const row of roster.rows) assert.deepEqual(Object.keys(row.profile), ['name'])
    const booked = await publish('projectUsers', other, { projectId: project })
    assert.deepEqual(booked.messages[0][3].users.map(x => x._id), [owner])
    const resources = await publish('projectResources', admin, { projectId: [project] })
    assert.deepEqual(resources.messages.map(x => x[2]), [owner])
  })

  it('reports an empty resource list and resolves both a project and a selected project list', async function () {
    const empty = await publish('projectUsers', owner, { projectId: 'all' })
    assert.equal(empty.ready, true)
    assert.deepEqual(empty.messages, [])
    const extra = await insert(Projects, { userId: owner, name: 'Extra project' })
    await insert(Timecards, { projectId: project, userId: owner, date: day, hours: 1 })
    await insert(Timecards, { projectId: extra, userId: other, date: day, hours: 1 })
    const names = state => state.messages.map(x => x[2]).sort()
    assert.deepEqual(names(await publish('projectResources', owner, { projectId: project })), [owner])
    assert.deepEqual(names(await publish('projectResources', owner, { projectId: [project, extra] })), [other, owner].sort())
  })
})
