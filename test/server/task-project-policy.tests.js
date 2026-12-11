import assert from 'node:assert/strict'
import { Meteor } from 'meteor/meteor'
import { Random } from 'meteor/random'
import { Globalsettings } from '../../imports/api/globalsettings/globalsettings.js'
import Projects from '../../imports/api/projects/projects.js'
import Tasks from '../../imports/api/tasks/tasks.js'
import { findReadableTaskProject, findWritableTaskProject } from '../../imports/api/tasks/server/projectAccess.js'
import { insertProjectTask, updateTask, removeProjectTask } from '../../imports/api/tasks/server/methods.js'
import '../../imports/api/tasks/server/publications.js'
import '../../server/APIroutes.js'

describe('Project-task writing policy', function () {
  const start = new Date('2026-02-10T00:00:00Z')
  const end = new Date('2026-02-12T00:00:00Z')
  const actors = {}
  let projectId
  let privateProjectId
  let searchSetting

  before(async function () {
    if (!await Globalsettings.findOneAsync({ name: 'taskSearchNumResults' })) {
      searchSetting = await Globalsettings.insertAsync({ name: 'taskSearchNumResults', value: 10 })
    }
    for (const role of ['owner', 'admin', 'member', 'other']) {
      const _id = Random.id()
      const token = Random.id()
      await Meteor.users.insertAsync({ _id, profile: { APItoken: token } })
      actors[role] = { userId: _id, token }
    }
    projectId = await Projects.insertAsync({
      name: 'Local authorized project',
      userId: actors.owner.userId,
      admins: [actors.admin.userId],
      team: [actors.admin.userId, actors.member.userId],
      public: true,
    })
    privateProjectId = await Projects.insertAsync({
      name: 'Local shared project', userId: actors.owner.userId,
      admins: [actors.admin.userId], team: [actors.member.userId], public: false,
    })
  })

  after(async function () {
    if (searchSetting) await Globalsettings.removeAsync(searchSetting)
    await Tasks.removeAsync({ projectId: { $in: [projectId, privateProjectId] } })
    await Projects.removeAsync({ _id: { $in: [projectId, privateProjectId] } })
    await Meteor.users.removeAsync({ _id: { $in: Object.values(actors).map(({ userId }) => userId) } })
  })

  it('resolves edit permission for project owner and assigned project admin only', async function () {
    for (const role of ['owner', 'admin']) {
      assert.equal((await findWritableTaskProject(projectId, actors[role].userId))?._id, projectId)
    }
    for (const role of ['member', 'other']) {
      assert.equal(await findWritableTaskProject(projectId, actors[role].userId), undefined)
    }
    assert.equal(await findWritableTaskProject(projectId, undefined), undefined)
    assert.equal(await findWritableTaskProject(undefined, actors.owner.userId), undefined)
  })

  it('distinguishes project visibility from edit permission', async function () {
    for (const role of ['owner', 'admin', 'member']) {
      const project = await findReadableTaskProject(privateProjectId, actors[role].userId)
      assert.equal(project?._id, privateProjectId, role)
    }
    assert.equal(await findReadableTaskProject(privateProjectId, actors.other.userId), undefined)
    assert.equal((await findReadableTaskProject(projectId, actors.other.userId))?._id, projectId)
    assert.equal(await findReadableTaskProject(projectId, undefined), undefined)
  })

  it('keeps task lists and autocomplete working for permitted team readers', async function () {
    const _id = await Tasks.insertAsync({ projectId: privateProjectId, name: 'Planned review' })
    const context = { userId: actors.member.userId }
    const list = await Meteor.server.publish_handlers.projectTasks.call(context, {
      projectId: privateProjectId,
    })
    const suggestions = await Meteor.server.publish_handlers.mytasks.call(context, {
      projectId: privateProjectId, filter: 'Planned',
    })
    assert.deepEqual((await list.fetchAsync()).map((row) => row._id), [_id])
    assert.deepEqual((await suggestions.fetchAsync()).map((row) => row._id), [_id])
  })

  for (const role of ['owner', 'admin']) {
    it(`keeps regular task creation, editing and deletion for the ${role}`, async function () {
      const ctx = { userId: actors[role].userId }
      const name = `Task by ${role}`
      await insertProjectTask._execute(ctx, { projectId, name, start, estimatedHours: 3 })
      const task = await Tasks.findOneAsync({ projectId, name })
      assert.deepEqual(task.end, start)
      await updateTask._execute(ctx, { taskId: task._id, name: name + ' edited', start, end, estimatedHours: 4 })
      const edited = await Tasks.findOneAsync(task._id)
      assert.equal(edited.name, name + ' edited')
      assert.deepEqual(edited.end, end)
      assert.equal(edited.estimatedHours, 4)
      await removeProjectTask._execute(ctx, { taskId: task._id })
      assert.equal(await Tasks.findOneAsync(task._id), undefined)
    })

    it(`keeps the normal REST task-create workflow for the ${role}`, async function () {
      const name = `REST task by ${role}`
      const response = await fetch('http://127.0.0.1:3100/project/task/create/', {
        method: 'POST',
        headers: { authorization: `Bearer ${actors[role].token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ projectId, name, start, end }),
        redirect: 'error',
        signal: AbortSignal.timeout(6000),
      })
      assert.equal(response.status, 200)
      const { payload } = await response.json()
      const task = await Tasks.findOneAsync(payload.taskId)
      assert.equal(task.name, name)
      assert.equal(task.projectId, projectId)
    })
  }
})
