import assert from 'node:assert/strict'
import bcrypt from 'bcrypt'
import { Meteor } from 'meteor/meteor'
import { Random } from 'meteor/random'
import { canShareProject, shareTimecardSelector } from '../../imports/api/dashboards/server/sharePolicy.js'
import Projects from '../../imports/api/projects/projects.js'
import { Dashboards } from '../../imports/api/dashboards/dashboards.js'
import {
  addDashboard, checkDashboardSlug, removeDashboard, updateDashboard, reviewDashboard, reauthorizeDashboard,
} from '../../imports/api/dashboards/server/methods.js'

describe('Shared dashboards (server)', function () {
  let owner
  let outsider
  let admin
  let projectId
  let slug

  beforeEach(async function () {
    owner = { userId: Random.id() }
    outsider = { userId: Random.id() }
    admin = { userId: Random.id() }
    slug = `dashboard-${Random.id().toLowerCase()}`
    await Meteor.users.insertAsync({ _id: owner.userId, profile: { timeunit: 'h', hoursToDays: 7 } })
    await Meteor.users.insertAsync({ _id: outsider.userId, profile: {} })
    await Meteor.users.insertAsync({ _id: admin.userId, profile: {}, isAdmin: true })
    projectId = await Projects.insertAsync({ name: 'Dashboard project', userId: owner.userId })
  })

  afterEach(async function () {
    await Dashboards.removeAsync({ projectId })
    await Projects.removeAsync({ _id: projectId })
    await Meteor.users.removeAsync({ _id: { $in: [owner.userId, outsider.userId, admin.userId] } })
  })

  it('copies the user’s units and stores only a hash for a protected share', async function () {
    const password = 'Synthetic dashboard passphrase'
    const id = await addDashboard._execute(owner, { projectId, timePeriod: 'all', password })
    const dashboard = await Dashboards.findOneAsync(id)
    assert.equal(dashboard.sharedBy, owner.userId)
    assert.equal(dashboard.hasPassword, true)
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

  it('allows an admin to explicitly review and restore a legacy share without changing its URL or password', async function () {
    const password = 'Synthetic historic dashboard password'
    const hash = await bcrypt.hash(password, 4)
    const dashboardId = await Dashboards.insertAsync({ projectId, timePeriod: 'all', slug, password: hash })
    const before = await Dashboards.findOneAsync(dashboardId)
    assert.equal(before.sharedBy, undefined)
    const scope = await reviewDashboard._execute(admin, { dashboardId })
    assert.equal(scope.projectId, projectId)
    assert.equal(scope.slug, slug)
    assert.equal(scope.hasPassword, true)
    assert.equal('password' in scope, false)
    await reauthorizeDashboard._execute(admin, { dashboardId, review: scope.review })
    const after = await Dashboards.findOneAsync(dashboardId)
    assert.equal(after._id, dashboardId)
    assert.equal(after.slug, slug)
    assert.equal(after.password, hash)
    assert.equal(after.sharedBy, admin.userId)
    assert.equal(after.hasPassword, true)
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

describe('Dashboard sharing policy (pure)', function () {
  it('distinguishes existing owner, team and admin roles from public visibility', function () {
    const project = { _id: 'p', userId: 'owner', team: ['team'], admins: ['manager'], public: true }
    for (const user of [{ _id: 'owner' }, { _id: 'team' }, { _id: 'manager' }, { _id: 'admin', isAdmin: true }]) {
      assert.equal(canShareProject(user, project), true)
    }
    assert.equal(canShareProject({ _id: 'other' }, project), false)
    assert.equal(canShareProject({ _id: 'owner', inactive: true }, project), false)
    assert.equal(canShareProject({ _id: 'owner' }, null), false)
    const membership = { ...project, team: ['team'] }
    assert.equal(canShareProject({ _id: 'team' }, membership), true)
    membership.team = []
    assert.equal(canShareProject({ _id: 'team' }, membership), false)
  })

  it('restricts a share to its configured customer and resource', function () {
    const project = { _id: 'p', customer: 'Client' }
    assert.deepEqual(shareTimecardSelector({ projectId: 'p', customer: 'Client', resourceId: 'employee' }, project),
      { projectId: 'p', userId: 'employee' })
    assert.deepEqual(shareTimecardSelector({ projectId: 'p', customer: 'all', resourceId: 'all' }, project), { projectId: 'p' })
    assert.equal(shareTimecardSelector({ projectId: 'p', customer: 'Different' }, project), null)
    assert.equal(shareTimecardSelector({ projectId: 'all' }, project), null)
  })
})
