import assert from 'node:assert/strict'
import { Meteor } from 'meteor/meteor'
import { Random } from 'meteor/random'
import Timecards from '../../imports/api/timecards/timecards.js'
import Projects from '../../imports/api/projects/projects.js'
import {
  archiveProject, createProject, deleteProject, restoreProject, updateProject,
} from '../../imports/api/projects/server/methods.js'

describe('createProject (server)', function () {
  let userId

  beforeEach(async function () {
    userId = Random.id()
    await Meteor.users.insertAsync({ _id: userId, profile: { name: 'Project test owner' } })
  })

  afterEach(async function () {
    await Projects.removeAsync({ userId })
    await Meteor.users.removeAsync({ _id: userId })
  })

  it('requires a project name and writes nothing when it is missing', async function () {
    await assert.rejects(
      async () => createProject._execute({ userId }, { projectArray: [] }),
      { error: 'error-project-name-required' },
    )
    assert.equal(await Projects.find({ userId }).countAsync(), 0)
  })

  it('stores the supplied name and owner and defaults to private', async function () {
    const name = 'Test project'
    const projectId = await createProject._execute({ userId }, {
      projectArray: [{ name: 'name', value: name }],
    })
    const project = await Projects.findOneAsync(projectId, {
      fields: { _id: 0, name: 1, userId: 1, public: 1 },
    })
    assert.deepEqual(project, { name, userId, public: false })
  })
})

describe('Project lifecycle (server)', function () {
  let userId
  let projectId

  beforeEach(async function () {
    userId = Random.id()
    await Meteor.users.insertAsync({ _id: userId, profile: { name: 'Project lifecycle owner' } })
    projectId = await Projects.insertAsync({ userId, name: 'Original project', public: false })
  })

  afterEach(async function () {
    await Timecards.removeAsync({ projectId })
    await Projects.removeAsync({ userId })
    await Meteor.users.removeAsync({ _id: userId })
  })

  it('updates the project name and stores date inputs as dates', async function () {
    const startDate = '2026-02-10T00:00:00.000Z'
    const endDate = '2026-02-28T00:00:00.000Z'
    await updateProject._execute({ userId }, {
      projectId,
      projectArray: [
        { name: 'name', value: 'Renamed project' },
        { name: 'startDate', value: startDate },
        { name: 'endDate', value: endDate },
      ],
    })
    const project = await Projects.findOneAsync(projectId)
    assert.equal(project.name, 'Renamed project')
    assert.deepEqual(project.startDate, new Date(startDate))
    assert.deepEqual(project.endDate, new Date(endDate))
  })

  it('archives and restores a project without removing it', async function () {
    await archiveProject._execute({ userId }, { projectId })
    assert.equal((await Projects.findOneAsync(projectId)).archived, true)

    await restoreProject._execute({ userId }, { projectId })
    const restored = await Projects.findOneAsync(projectId)
    assert.equal(restored.archived, false)
    assert.equal(restored.name, 'Original project')
  })

  it('still deletes an empty project', async function () {
    assert.equal(await deleteProject._execute({ userId }, { projectId }), true)
    assert.equal(await Projects.findOneAsync(projectId), undefined)
  })

  it('preserves active and archived projects with time entries from any project member', async function () {
    const memberId = Random.id()
    await Projects.updateAsync(projectId, { $set: { team: [memberId] } })
    const timecardId = await Timecards.insertAsync({
      projectId, userId: memberId, date: new Date('2025-03-10T12:00:00Z'), hours: 3.25, task: 'Member booking',
    })
    for (const archived of [false, true]) {
      if (archived) await archiveProject._execute({ userId }, { projectId })
      await assert.rejects(() => deleteProject._execute({ userId }, { projectId }), { error: 'project-has-time-entries' })
      const project = await Projects.findOneAsync(projectId)
      assert.ok(project)
      assert.equal(Boolean(project.archived), archived)
      assert.equal((await Timecards.findOneAsync(timecardId))?.hours, 3.25)
    }
    await restoreProject._execute({ userId }, { projectId })
    assert.equal((await Projects.findOneAsync(projectId))?.archived, false)
    assert.equal((await Timecards.findOneAsync(timecardId))?.projectId, projectId)
  })

  it('applies the same guard to a project admin without changing existing no-op semantics', async function () {
    const adminId = Random.id()
    const otherId = Random.id()
    await Projects.updateAsync(projectId, { $set: { admins: [adminId], archived: true } })
    const timecardId = await Timecards.insertAsync({ projectId, userId, date: new Date(), hours: 1, task: 'Owner booking' })
    assert.equal(await deleteProject._execute({ userId: otherId }, { projectId }), true)
    await assert.rejects(() => deleteProject._execute({ userId: adminId }, { projectId }), { error: 'project-has-time-entries' })
    assert.ok(await Projects.findOneAsync(projectId))
    assert.ok(await Timecards.findOneAsync(timecardId))
    await Timecards.removeAsync(timecardId)
    assert.equal(await deleteProject._execute({ userId: adminId }, { projectId }), true)
    assert.equal(await Projects.findOneAsync(projectId), undefined)
  })
})
