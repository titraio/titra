import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { Meteor } from 'meteor/meteor'
import { Random } from 'meteor/random'
import Projects from '../../imports/api/projects/projects.js'
import Tasks from '../../imports/api/tasks/tasks.js'
import Timecards from '../../imports/api/timecards/timecards.js'
import { Globalsettings } from '../../imports/api/globalsettings/globalsettings.js'
import WebhookVerification from '../../imports/api/webhookverification/webhookverification.js'
import '../../server/APIroutes.js'

describe('Project and time entry HTTP API (server)', function () {
  const base = 'http://127.0.0.1:3100'
  let userId
  let otherId
  let token
  let ownProject
  let otherProject

  async function request(path, { auth = token, body, rawBody, extraHeaders = {} } = {}) {
    const headers = { ...extraHeaders }
    if (auth) headers.authorization = `Bearer ${auth}`
    if (body !== undefined || rawBody !== undefined) headers['content-type'] = 'application/json'
    const response = await fetch(new URL(path, base), {
      method: body === undefined && rawBody === undefined ? 'GET' : 'POST',
      headers,
      body: rawBody ?? (body === undefined ? undefined : JSON.stringify(body)),
      redirect: 'error',
      signal: AbortSignal.timeout(3000),
    })
    return { status: response.status, headers: response.headers, ...(await response.json()) }
  }

  beforeEach(async function () {
    userId = Random.id()
    otherId = Random.id()
    token = Random.id()
    await Meteor.users.insertAsync({ _id: userId, profile: { APItoken: token } })
    await Meteor.users.insertAsync({ _id: otherId, profile: { APItoken: Random.id() } })
    ownProject = await Projects.insertAsync({ userId, name: 'Own project', public: false })
    otherProject = await Projects.insertAsync({ userId: otherId, name: 'Other project', public: false })
  })

  afterEach(async function () {
    const ids = { $in: [userId, otherId] }
    await Timecards.removeAsync({ userId: ids })
    await Tasks.removeAsync({ $or: [{ userId: ids }, { projectId: { $in: [ownProject, otherProject] } }] })
    await Projects.removeAsync({ userId: ids })
    await Meteor.users.removeAsync({ _id: ids })
  })

  it('requires an API token to list projects and omits another user’s private project', async function () {
    const unauthenticated = await request('/project/list/', { auth: null })
    assert.equal(unauthenticated.status, 401)
    const result = await request('/project/list/')
    assert.equal(result.status, 200)
    assert.equal(result.headers.get('cache-control'), 'no-store')
    assert.deepEqual(result.payload.map(({ _id }) => _id), [ownProject])
  })

  it('requires an API token consistently across project, timer and time-entry routes', async function () {
    for (const [path, body] of [
      ['/timeentry/create/', {}], ['/timeentry/list/2026-02-10'], ['/timeentry/daterange/2026-02-10/2026-02-11'],
      [`/project/timeentries/${ownProject}`], [`/project/timeentriesfordaterange/${ownProject}/2026-02-10/2026-02-11`],
      ['/project/create/', {}], ['/timer/start/', {}], ['/timer/get/'], ['/timer/stop/', {}],
      ['/project/task/create/', {}], [`/project/tasks/${ownProject}`], [`/project/task/stats/${ownProject}`],
    ]) {
      const result = await request(path, { auth: null, body })
      assert.equal(result.status, 401, path)
      assert.equal(result.payload, undefined, path)
    }
  })

  it('rejects invalid write arguments before creating any records', async function () {
    for (const [path, body] of [
      ['/timeentry/create/', { projectId: ownProject, task: 'Review', date: '2026-02-10', hours: 'two' }],
      ['/project/create/', { name: 7 }],
      ['/project/task/create/', { projectId: ownProject, name: 7 }],
    ]) {
      const result = await request(path, { body })
      assert.equal(result.status, 500, path)
      assert.match(result.message, /Invalid parameters/, path)
    }
    assert.equal(await Timecards.find({ projectId: ownProject }).countAsync(), 0)
    assert.equal(await Tasks.find({ projectId: ownProject }).countAsync(), 0)
    assert.equal(await Projects.find({ userId }).countAsync(), 1)
  })

  it('denies access to the private project’s date range, tasks and task statistics', async function () {
    for (const path of [
      `/project/timeentriesfordaterange/${otherProject}/2026-02-10/2026-02-11`,
      `/project/tasks/${otherProject}`, `/project/task/stats/${otherProject}`,
    ]) {
      const result = await request(path)
      assert.equal(result.status, 403, path)
      assert.equal(result.payload, undefined, path)
    }
    assert.equal((await request('/project/task/create/', {
      body: { projectId: otherProject, name: 'Review', start: '2026-02-10', end: '2026-02-11' },
    })).status, 403)
    assert.equal(await Tasks.find({ projectId: otherProject }).countAsync(), 0)
  })

  it('creates a project owned by the authenticated user', async function () {
    const result = await request('/project/create/', { body: { name: 'New project', rate: 100 } })
    assert.equal(result.status, 200)
    const created = await Projects.findOneAsync(result.payload.projectId)
    assert.equal(created.name, 'New project')
    assert.equal(created.rate, 100)
    assert.equal(created.userId, userId)
  })

  it('creates a time entry and lists it for the recorded date and range', async function () {
    const create = await request('/timeentry/create/', {
      body: { projectId: ownProject, task: 'Review', date: '2026-02-10', hours: 2.5 },
    })
    assert.equal(create.status, 200)
    await Timecards.insertAsync({
      projectId: ownProject, userId: otherId, task: 'Other entry',
      date: new Date('2026-02-10T00:00:00.000Z'), hours: 4,
    })
    for (const path of ['/timeentry/list/2026-02-10', '/timeentry/daterange/2026-02-09/2026-02-10']) {
      const result = await request(path)
      assert.equal(result.status, 200)
      assert.deepEqual(result.payload.map(({ _id }) => _id), [create.payload.timecardId])
      assert.equal(result.payload[0].hours, 2.5)
    }
  })

  it('rejects recording time on another user’s private project without inserting a record', async function () {
    const result = await request('/timeentry/create/', {
      body: { projectId: otherProject, task: 'Review', date: '2026-02-10', hours: 2.5 },
    })
    assert.equal(result.status, 403)
    assert.equal(await Timecards.find({ projectId: otherProject }).countAsync(), 0)
  })

  it('starts, reads and stops the running timer', async function () {
    const call = (action, write = false) => request(`/timer/${action}/`, write ? { body: {} } : {})
    assert.equal((await call('get')).status, 500)
    assert.equal((await call('start', true)).status, 200)
    assert.equal((await call('start', true)).status, 500)
    const current = await call('get')
    const stopped = await call('stop', true)
    assert.equal(current.status, 200)
    assert.equal(stopped.status, 200)
    assert.equal(stopped.payload.startTime, current.payload.startTime)
    assert.ok(stopped.payload.duration >= current.payload.duration)
    assert.equal((await call('stop', true)).status, 500)
  })

  it('reports an automatically stopped timer and recovers its capped duration once', async function () {
    const started = new Date(Date.now() - 3 * 3600000)
    const end = new Date(started.getTime() + 2 * 3600000)
    await Meteor.users.updateAsync(userId, { $set: { 'profile.timer': started, 'profile.timer_end': end, 'profile.timer_task': 'Fixture' } })
    const current = await request('/timer/get/')
    assert.equal(current.status, 500)
    assert.match(current.message, /stopped automatically/)
    assert.equal(current.payload.duration, 2 * 3600000)
    assert.equal((await request('/timer/start/', { body: {} })).status, 500)
    const stopped = await request('/timer/stop/', { body: {} })
    assert.equal(stopped.status, 200)
    assert.deepEqual(stopped.payload, { startTime: started.toISOString(), duration: 2 * 3600000 })
    assert.equal((await request('/timer/stop/', { body: {} })).status, 500)
    const fresh = await request('/timer/start/', { body: {} })
    assert.equal(fresh.status, 200)
    assert.ok(fresh.payload.startTime)
    assert.equal((await Meteor.users.findOneAsync(userId)).profile.timer_task, undefined)
  })

  it('does not expose a recoverable duration when an overdue timer with complete context is auto-booked', async function () {
    const rule = await Globalsettings.insertAsync({ name: 'timeEntryRule', value: 'return true' })
    const limit = await Globalsettings.insertAsync({ name: 'timerAutoStopHours', value: 2 })
    try {
      const started = new Date(Date.now() - 3 * 3600000)
      await Meteor.users.updateAsync(userId, { $set: {
        'profile.timer': started, 'profile.timer_project': ownProject, 'profile.timer_task': 'Auto fixture',
        'profile.timer_entry_date': new Date('2026-02-10T00:00:00Z'), 'profile.timer_entry_day': '2026-02-10',
      } })
      const current = await request('/timer/get/')
      assert.equal(current.status, 500)
      assert.equal(current.payload, undefined)
      const stopped = await request('/timer/stop/', { body: {} })
      assert.equal(stopped.status, 500)
      assert.match(stopped.message, /automatically booked/)
      assert.equal(stopped.payload, undefined)
      assert.equal((await request('/timer/stop/', { body: {} })).status, 500)
      const cards = await Timecards.find({ userId, projectId: ownProject }).fetchAsync()
      assert.equal(cards.length, 1)
      assert.equal(cards[0].hours, 2)
      assert.equal(cards[0].task, 'Auto fixture')
    } finally {
      await Globalsettings.removeAsync({ _id: { $in: [rule, limit] } })
    }
  })

  it('creates a project task and reports planned time versus actuals', async function () {
    const day = '2026-02-10T00:00:00.000Z'
    const result = await request('/project/task/create/', {
      body: { projectId: ownProject, name: 'Design', start: day, end: day, estimatedHours: 5 },
    })
    assert.equal(result.status, 200)
    const taskId = result.payload.taskId
    await Timecards.insertAsync({ projectId: ownProject, userId, task: 'Design', date: new Date(day), hours: 2 })
    const list = await request(`/project/tasks/${ownProject}`)
    assert.equal(list.status, 200)
    assert.deepEqual(list.payload.map(x => x._id), [taskId])
    const stats = await request(`/project/task/stats/${ownProject}`)
    assert.equal(stats.status, 200)
    assert.equal(stats.payload.totalEstimatedHours, 5)
    assert.equal(stats.payload.totalActualHours, 2)
    assert.equal(stats.payload.tasks[0].variance, -3)
  })

  it('lists project time only in the selected date range', async function () {
    const entries = []
    for (const date of ['2026-02-10', '2026-02-11']) {
      entries.push(await Timecards.insertAsync({
        projectId: ownProject, userId, task: 'Review', date: new Date(date), hours: 1,
      }))
    }
    const all = await request(`/project/timeentries/${ownProject}`)
    assert.deepEqual(all.payload.map(x => x._id).sort(), [...entries].sort())
    const range = await request(`/project/timeentriesfordaterange/${ownProject}/2026-02-10/2026-02-10`)
    assert.equal(range.status, 200)
    assert.deepEqual(range.payload.map(x => x.date), ['2026-02-10T00:00:00.000Z'])
    assert.equal((await request(`/project/timeentries/${otherProject}`)).status, 403)
  })

  it('requires configured webhook authentication and handles a valid bearer delivery', async function () {
    const webhook = '/user/action-verification/webhook/'
    const oldToken = process.env.TITRA_WEBHOOK_TOKEN
    const oldStripe = process.env.TITRA_WEBHOOK_STRIPE_SIGNING_SECRET
    const fixtureToken = 'fixture-token-0123456789-abcdefghijk'
    delete process.env.TITRA_WEBHOOK_TOKEN
    delete process.env.TITRA_WEBHOOK_STRIPE_SIGNING_SECRET
    assert.equal((await request(webhook, { auth: null, body: {} })).status, 404)
    const settingId = await Globalsettings.insertAsync({ name: 'enableUserActionVerification', value: true })
    let interfaceId
    try {
      assert.equal((await request(webhook, { auth: null, body: {} })).status, 404)
      interfaceId = await WebhookVerification.insertAsync({
        active: true,
        allowedDomains: 'example.invalid',
        verificationPeriod: 2,
        processData: 'return { action: this.webhookData.action, userId: this.webhookData.userId }',
      })
      assert.equal((await request(webhook, { auth: null, body: {} })).status, 503)
      process.env.TITRA_WEBHOOK_TOKEN = fixtureToken
      const call = (action, id = userId) => request(webhook, { auth: fixtureToken, body: { userId: id, action } })
      assert.equal((await call('')).status, 200)
      assert.equal((await call('complete')).status, 404)
      await Meteor.users.updateAsync(userId, { $set: { actionVerification: { required: true } } })
      assert.equal((await request(webhook, { auth: null, body: {} })).status, 401)
      assert.equal((await call('complete')).status, 200)
      const completed = (await Meteor.users.findOneAsync(userId)).actionVerification
      assert.equal(completed.completed, true)
      assert.ok(completed.completedAt instanceof Date)
      assert.equal((await call('revoke')).status, 200)
      const revoked = (await Meteor.users.findOneAsync(userId)).actionVerification
      assert.equal(revoked.completed, false)
      assert.equal(revoked.completedAt, undefined)
      assert.ok(revoked.deadline > completed.completedAt)
      assert.equal((await call('not-a-configured-action')).status, 400)
      // An independently configured verification uses a separate interface; preserve its state.
      await Meteor.users.updateAsync(otherId, { $set: { actionVerification: { required: true, webhookInterfaceId: Random.id(), completed: false } } })
      assert.equal((await call('complete', otherId)).status, 404)
      assert.equal((await Meteor.users.findOneAsync(otherId)).actionVerification.completed, false)
      assert.equal((await request(webhook, { auth: fixtureToken })).status, 405)
    } finally {
      if (oldToken === undefined) delete process.env.TITRA_WEBHOOK_TOKEN
      else process.env.TITRA_WEBHOOK_TOKEN = oldToken
      if (oldStripe === undefined) delete process.env.TITRA_WEBHOOK_STRIPE_SIGNING_SECRET
      else process.env.TITRA_WEBHOOK_STRIPE_SIGNING_SECRET = oldStripe
      if (interfaceId) await WebhookVerification.removeAsync(interfaceId)
      await Globalsettings.removeAsync(settingId)
    }
  })

  it('processes a normal Stripe-signed delivery over its exact UTF-8 bytes', async function () {
    const webhook = '/user/action-verification/webhook/'
    const oldToken = process.env.TITRA_WEBHOOK_TOKEN
    const oldStripe = process.env.TITRA_WEBHOOK_STRIPE_SIGNING_SECRET
    const secret = 'whsec_syntheticfixtureforlocaltesting'
    delete process.env.TITRA_WEBHOOK_TOKEN
    process.env.TITRA_WEBHOOK_STRIPE_SIGNING_SECRET = secret
    const settingId = await Globalsettings.insertAsync({ name: 'enableUserActionVerification', value: true })
    let interfaceId
    try {
      interfaceId = await WebhookVerification.insertAsync({
        active: true,
        allowedDomains: '',
        processData: 'return { action: this.webhookData.action, userId: this.webhookData.userId }',
      })
      await Meteor.users.updateAsync(userId, { $set: { actionVerification: { required: true, webhookInterfaceId: interfaceId } } })
      // Whitespace and multibyte characters are preserved in both the sent and signed body.
      const rawBody = JSON.stringify({ userId, action: 'complete', description: 'Überprüfung' }, null, 2) + '\n'
      const timestamp = Math.floor(Date.now() / 1000)
      const signature = createHmac('sha256', secret).update(`${timestamp}.`, 'utf8').update(rawBody, 'utf8').digest('hex')
      const result = await request(webhook, { auth: null, rawBody, extraHeaders: { 'stripe-signature': `t=${timestamp},v1=${signature}` } })
      assert.equal(result.status, 200)
      assert.equal((await Meteor.users.findOneAsync(userId)).actionVerification.completed, true)
    } finally {
      if (oldToken === undefined) delete process.env.TITRA_WEBHOOK_TOKEN
      else process.env.TITRA_WEBHOOK_TOKEN = oldToken
      if (oldStripe === undefined) delete process.env.TITRA_WEBHOOK_STRIPE_SIGNING_SECRET
      else process.env.TITRA_WEBHOOK_STRIPE_SIGNING_SECRET = oldStripe
      if (interfaceId) await WebhookVerification.removeAsync(interfaceId)
      await Globalsettings.removeAsync(settingId)
    }
  })

  it('returns an error without writing data for a JSON null create request', async function () {
    for (const path of ['/timeentry/create/', '/project/task/create/']) {
      const result = await request(path, { body: null })
      assert.equal(result.status, 500, path)
      assert.match(result.message, /Missing mandatory parameters/, path)
    }
    assert.equal(await Timecards.find({ projectId: ownProject }).countAsync(), 0)
    assert.equal(await Tasks.find({ projectId: ownProject }).countAsync(), 0)
  })
})
