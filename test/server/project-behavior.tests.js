import assert from 'node:assert/strict'
import { Meteor } from 'meteor/meteor'
import dayjs from 'dayjs'
import utc from 'dayjs/plugin/utc'
import Notifications from '../../imports/api/notifications/notifications.js'
import { Random } from 'meteor/random'
import Projects from '../../imports/api/projects/projects.js'
import CustomFields from '../../imports/api/customfields/customfields.js'
import Tasks from '../../imports/api/tasks/tasks.js'
import Timecards from '../../imports/api/timecards/timecards.js'
import {
  addTeamMember, archiveProject, changeProjectRole, createProject, deleteProject, getAllProjectStats,
  getProjectDistribution, getProjectUsers, getTopTasks, removeTeamMember, searchForProject,
  setDefaultTaskForProject, setRateForUser, updatePriority, updateProject,
} from '../../imports/api/projects/server/methods.js'

dayjs.extend(utc)

describe('Project administration and reporting (server)', function () {
  let ownerId
  let adminId
  let memberId
  let projectId

  beforeEach(async function () {
    ownerId = Random.id()
    adminId = Random.id()
    memberId = Random.id()
    for (const id of [ownerId, adminId, memberId]) {
      await Meteor.users.insertAsync({ _id: id, profile: { name: id } })
    }
    projectId = await Projects.insertAsync({
      userId: ownerId, name: 'Core project', public: false, admins: [adminId], team: [adminId, memberId],
    })
  })

  afterEach(async function () {
    const projects = await Projects.find({ userId: ownerId }).fetchAsync()
    await Timecards.removeAsync({ projectId: { $in: projects.map(x => x._id) } })
    await Notifications.removeAsync({ userId: memberId })
    await Tasks.removeAsync({ projectId })
    await Projects.removeAsync({ userId: ownerId })
    await Meteor.users.removeAsync({ _id: { $in: [ownerId, adminId, memberId] } })
  })

  it('lets a project administrator edit a project but leaves it unchanged for a team member', async function () {
    const update = name => ({ projectId, projectArray: [{ name: 'name', value: name }] })
    await updateProject._execute({ userId: adminId }, update('Updated by admin'))
    assert.equal((await Projects.findOneAsync(projectId)).name, 'Updated by admin')
    await updateProject._execute({ userId: memberId }, update('Attempted team edit'))
    assert.equal((await Projects.findOneAsync(projectId)).name, 'Updated by admin')
  })

  it('preserves a project when a team member attempts to archive or delete it', async function () {
    await archiveProject._execute({ userId: memberId }, { projectId })
    assert.notEqual((await Projects.findOneAsync(projectId)).archived, true)
    await deleteProject._execute({ userId: memberId }, { projectId })
    assert.ok(await Projects.findOneAsync(projectId))
    await deleteProject._execute({ userId: ownerId }, { projectId })
    assert.equal(await Projects.findOneAsync(projectId), undefined)
  })

  it('removes a collaborator from both the team and administrator lists', async function () {
    await assert.rejects(() => removeTeamMember._execute({ userId: memberId }, {
      projectId, userId: adminId,
    }), { error: 'notifications.only_owner_can_remove_team_members' })
    assert.deepEqual((await Projects.findOneAsync(projectId)).admins, [adminId])
    await removeTeamMember._execute({ userId: ownerId }, { projectId, userId: adminId })
    const project = await Projects.findOneAsync(projectId)
    assert.deepEqual(project.admins, [])
    assert.deepEqual(project.team, [memberId])
  })

  it('switches the default task and clears it when selected again', async function () {
    const first = await Tasks.insertAsync({ projectId, name: 'Design', isDefaultTask: true })
    const second = await Tasks.insertAsync({ projectId, name: 'Build', isDefaultTask: false })
    const toggle = () => setDefaultTaskForProject._execute({ userId: ownerId }, {
      projectId, taskId: second,
    })
    await toggle()
    assert.equal((await Projects.findOneAsync(projectId)).defaultTask, 'Build')
    assert.equal((await Tasks.findOneAsync(first)).isDefaultTask, false)
    assert.equal((await Tasks.findOneAsync(second)).isDefaultTask, true)
    await toggle()
    assert.equal((await Projects.findOneAsync(projectId)).defaultTask, undefined)
    assert.equal((await Tasks.findOneAsync(second)).isDefaultTask, false)
  })

  it('sets and clears a project rate for one member', async function () {
    const set = rate => setRateForUser._execute({ userId: adminId }, { projectId, userId: memberId, rate })
    await set(120)
    assert.equal((await Projects.findOneAsync(projectId)).rates[memberId], 120)
    await set(0)
    assert.equal((await Projects.findOneAsync(projectId)).rates[memberId], undefined)
  })

  it('ranks tasks by summed hours and returns the project total', async function () {
    const date = new Date('2026-02-10T00:00:00.000Z')
    for (const [task, hours] of [['Design', 1], ['Build', 2], ['Design', 3], ['Plan', 1]]) {
      await Timecards.insertAsync({ projectId, userId: ownerId, date, task, hours })
    }
    const ctx = { userId: ownerId }
    const tasks = await getTopTasks._execute(ctx, { projectId })
    assert.equal(tasks.length, 3)
    assert.deepEqual(tasks[0], { _id: 'Design', count: 4 })
    assert.deepEqual(tasks[1], { _id: 'Build', count: 2 })
    assert.deepEqual(await getProjectDistribution._execute(ctx, { projectId }), [{ _id: projectId, count: 7 }])
  })

  it('invites a registered user, notifies them, and supports promoting and demoting them', async function () {
    const eMail = 'member-fixture@example.invalid'
    await Meteor.users.updateAsync(memberId, { $set: { emails: [{ address: eMail }] } })
    await Projects.updateAsync(projectId, { $set: { team: [adminId] } })
    const invite = email => addTeamMember._execute({ userId: ownerId }, { projectId, eMail: email })
    await assert.rejects(() => invite('not-found@example.invalid'), { error: 'notifications.user_not_found' })
    assert.equal(await invite(eMail), 'notifications.team_member_added_success')
    assert.ok((await Projects.findOneAsync(projectId)).team.includes(memberId))
    assert.equal(await Notifications.find({ userId: memberId }).countAsync(), 1)
    const role = administrator => changeProjectRole._execute({ userId: adminId }, { projectId, userId: memberId, administrator })
    await role(true)
    assert.ok((await Projects.findOneAsync(projectId)).admins.includes(memberId))
    await role(false)
    assert.ok(!(await Projects.findOneAsync(projectId)).admins.includes(memberId))
  })

  it('lists private project users once and omits inactive team members', async function () {
    await Meteor.users.updateAsync(memberId, { $set: { inactive: true } })
    const users = await getProjectUsers._execute({ userId: ownerId }, { projectId })
    assert.deepEqual(users.map(x => x._id).sort(), [ownerId, adminId].sort())
  })

  it('stores configured custom project fields and public billing preferences', async function () {
    const field = await CustomFields.insertAsync({ name: 'External reference', classname: 'project', type: 'text' })
    try {
      const caller = { userId: ownerId }
      const start = '2026-02-01T00:00:00.000Z'
      const end = '2026-02-28T00:00:00.000Z'
      const projectArray = [
        { name: 'name', value: 'Shared project' }, { name: 'External_reference', value: 'sample-101' },
        { name: 'public', value: true }, { name: 'startDate', value: start }, { name: 'endDate', value: end },
      ]
      const id = await createProject._execute(caller, { projectArray })
      const shared = await Projects.findOneAsync(id)
      assert.equal(shared.public, true)
      assert.deepEqual(shared.startDate, new Date(start))
      assert.deepEqual(shared.endDate, new Date(end))
      assert.equal(shared.External_reference, 'sample-101')
      await updateProject._execute(caller, { projectId: id, projectArray: [...projectArray, { name: 'notbillable', value: true }] })
      assert.equal((await Projects.findOneAsync(id)).notbillable, true)
      await assert.rejects(() => updateProject._execute(caller, { projectId: id, projectArray: [] }), {
        error: 'error-project-name-required',
      })
      assert.equal((await Projects.findOneAsync(id)).name, 'Shared project')
    } finally {
      await CustomFields.removeAsync(field)
    }
  })

  it('rejects a project task or rate change when the target is invalid or unavailable', async function () {
    await assert.rejects(() => setDefaultTaskForProject._execute({ userId: ownerId }, { projectId, taskId: 'missing' }), {
      error: 'notifications.task_not_found',
    })
    await assert.rejects(() => setDefaultTaskForProject._execute({ userId: memberId }, { projectId, taskId: 'missing' }), {
      error: 'notifications.project_not_found',
    })
    await assert.rejects(() => setRateForUser._execute({ userId: memberId }, { projectId, userId: memberId, rate: 100 }), {
      error: 'notifications.project_not_found',
    })
    const unchanged = await Projects.findOneAsync(projectId)
    assert.equal(unchanged.defaultTask, undefined)
    assert.equal(unchanged.rates, undefined)
  })

  it('updates project priority and excludes archived results from project search', async function () {
    await updatePriority._execute({ userId: adminId }, { projectId, priority: 2 })
    assert.equal((await Projects.findOneAsync(projectId)).priority, 2)
    assert.equal(await searchForProject._execute({ userId: ownerId }, { query: 'Core project' }), projectId)
    await archiveProject._execute({ userId: ownerId }, { projectId })
    assert.equal(await searchForProject._execute({ userId: ownerId }, { query: 'Core project' }), null)
  })

  it('totals the three monthly buckets and applies archive, billing and period filters', async function () {
    const caller = { userId: ownerId }
    const now = dayjs.utc()
    const months = [0, 1, 2].map(n => now.subtract(n, 'month').startOf('month').toDate())
    const archived = await Projects.insertAsync({ userId: ownerId, archived: true })
    const nonbillable = await Projects.insertAsync({ userId: ownerId, notbillable: true })
    for (const [id, date, hours] of [
      [projectId, months[0], 2], [projectId, months[1], 3], [projectId, months[2], 4],
      [archived, months[0], 8], [nonbillable, months[0], 16],
    ]) {
      await Timecards.insertAsync({ projectId: id, date, hours, userId: ownerId, task: 'Review' })
    }
    const summary = await getAllProjectStats._execute(caller, { includeNotBillableTime: false })
    assert.deepEqual([summary.totalHours, summary.currentMonthHours, summary.previousMonthHours, summary.beforePreviousMonthHours], [9, 2, 3, 4])
    const filtered = await getAllProjectStats._execute(caller, {
      includeNotBillableTime: true, showArchived: true, period: 'currentMonth',
    })
    assert.equal(filtered.totalHours, 26)
    const visible = await getProjectDistribution._execute(caller, { projectId: 'all', period: 'currentMonth', includeNotBillableTime: false })
    assert.deepEqual(visible, [{ _id: projectId, count: 2 }])
    const specific = await getProjectDistribution._execute(caller, { projectId, period: 'lastMonth' })
    assert.deepEqual(specific, [{ _id: projectId, count: 3 }])
    assert.deepEqual(await getTopTasks._execute(caller, { projectId: 'all', includeNotBillableTime: false }), [{ _id: 'Review', count: 9 }])
  })

  it('lists active names for a public project', async function () {
    await Projects.updateAsync(projectId, { $set: { public: true } })
    await Meteor.users.updateAsync(memberId, { $set: { inactive: true } })
    const users = await getProjectUsers._execute({ userId: ownerId }, { projectId })
    const byId = Object.fromEntries(users.map(({ _id, profile }) => [_id, profile.name]))
    assert.deepEqual(byId, { [ownerId]: ownerId, [adminId]: adminId })
  })

  it('denies team administration to a regular project member', async function () {
    const ctx = { userId: memberId }
    const before = await Projects.findOneAsync(projectId)
    await assert.rejects(() => addTeamMember._execute(ctx, { projectId, eMail: 'new@example.invalid' }), {
      error: 'notifications.only_owner_can_add_team_members',
    })
    await assert.rejects(() => changeProjectRole._execute(ctx, { projectId, userId: memberId, administrator: true }), {
      error: 'notifications.only_owner_can_remove_team_members',
    })
    const after = await Projects.findOneAsync(projectId)
    assert.deepEqual([after.team, after.admins], [before.team, before.admins])
  })
})
