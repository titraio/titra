import assert from 'node:assert/strict'
import bcrypt from 'bcrypt'
import { Meteor } from 'meteor/meteor'
import { Random } from 'meteor/random'
import Projects from '../../imports/api/projects/projects.js'
import { Dashboards } from '../../imports/api/dashboards/dashboards.js'
import {
  addDashboard, checkDashboardSlug, removeDashboard, updateDashboard,
} from '../../imports/api/dashboards/server/methods.js'

describe('Shared dashboards (server)', function () {
  let owner
  let outsider
  let projectId
  let slug

  beforeEach(async function () {
    owner = { userId: Random.id() }
    outsider = { userId: Random.id() }
    slug = `dashboard-${Random.id().toLowerCase()}`
    await Meteor.users.insertAsync({ _id: owner.userId, profile: { timeunit: 'h', hoursToDays: 7 } })
    await Meteor.users.insertAsync({ _id: outsider.userId, profile: {} })
    projectId = await Projects.insertAsync({ name: 'Dashboard project', userId: owner.userId })
  })

  afterEach(async function () {
    await Dashboards.removeAsync({ projectId })
    await Projects.removeAsync({ _id: projectId })
    await Meteor.users.removeAsync({ _id: { $in: [owner.userId, outsider.userId] } })
  })

  it('copies the user’s units and stores only a hash for a protected share', async function () {
    const password = 'Synthetic dashboard passphrase'
    const id = await addDashboard._execute(owner, { projectId, timePeriod: 'all', password })
    const dashboard = await Dashboards.findOneAsync(id)
    assert.equal(dashboard.timeunit, 'h')
    assert.equal(dashboard.hoursToDays, 7)
    assert.notEqual(dashboard.password, password)
    assert.equal(await bcrypt.compare(password, dashboard.password), true)
  })

  it('rejects duplicate slugs but considers an existing slug available to its own dashboard', async function () {
    const args = { projectId, timePeriod: 'all', slug }
    const dashboardId = await addDashboard._execute(owner, args)
    assert.equal(await checkDashboardSlug._execute(owner, { slug }), false)
    assert.equal(await checkDashboardSlug._execute(owner, { slug, currentDashboardId: dashboardId }), true)
    await assert.rejects(() => addDashboard._execute(owner, args), { error: 'slug-exists' })
    assert.equal(await Dashboards.find({ projectId }).countAsync(), 1)
  })

  it('rejects a conflicting slug on update and rotates a valid share password', async function () {
    const taken = await addDashboard._execute(owner, { projectId, timePeriod: 'all', slug })
    const dashboardId = await addDashboard._execute(owner, { projectId, timePeriod: 'all', slug: `${slug}-other` })
    await assert.rejects(() => updateDashboard._execute(owner, { dashboardId, slug }), { error: 'slug-exists' })
    assert.equal((await Dashboards.findOneAsync(dashboardId)).slug, `${slug}-other`)
    const password = 'Rotated fixture passphrase'
    await updateDashboard._execute(owner, { dashboardId: taken, slug, password })
    assert.equal(await bcrypt.compare(password, (await Dashboards.findOneAsync(taken)).password), true)
  })

  it('prevents an outsider from changing or removing a dashboard', async function () {
    const dashboardId = await addDashboard._execute(owner, { projectId, timePeriod: 'all', slug })
    const update = { dashboardId, timePeriod: 'this_week' }
    await assert.rejects(() => updateDashboard._execute(outsider, update), { error: 'not-authorized' })
    await assert.rejects(() => removeDashboard._execute(outsider, { dashboardId }), { error: 'not-authorized' })
    assert.equal((await Dashboards.findOneAsync(dashboardId)).timePeriod, 'all')
    await updateDashboard._execute(owner, update)
    assert.equal((await Dashboards.findOneAsync(dashboardId)).timePeriod, 'this_week')
    assert.equal(await removeDashboard._execute(owner, { dashboardId }), 1)
  })
})
