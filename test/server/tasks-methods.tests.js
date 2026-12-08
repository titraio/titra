import assert from 'node:assert/strict'
import { Meteor } from 'meteor/meteor'
import { Random } from 'meteor/random'
import Projects from '../../imports/api/projects/projects.js'
import Tasks from '../../imports/api/tasks/tasks.js'
import { insertProjectTask, removeProjectTask, updateTask } from '../../imports/api/tasks/server/methods.js'

describe('Project tasks (server)', function () {
  const start = new Date('2026-02-10T00:00:00.000Z')
  const end = new Date('2026-02-13T00:00:00.000Z')
  let ctx
  let projectId

  beforeEach(async function () {
    ctx = { userId: Random.id() }
    await Meteor.users.insertAsync({ _id: ctx.userId, profile: { name: 'Task owner' } })
    projectId = await Projects.insertAsync({ userId: ctx.userId, name: 'Task project' })
  })

  afterEach(async function () {
    await Tasks.removeAsync({ projectId })
    await Projects.removeAsync({ _id: projectId })
    await Meteor.users.removeAsync({ _id: ctx.userId })
  })

  it('creates a task with the start date as its default end date', async function () {
    await insertProjectTask._execute(ctx, { projectId, name: 'Plan', start, estimatedHours: 3 })
    const planned = await Tasks.findOneAsync({ projectId, name: 'Plan' })
    assert.deepEqual(planned.start, start)
    assert.deepEqual(planned.end, start)
    assert.equal(planned.estimatedHours, 3)
  })

  it('updates dates and dependencies and removes only the chosen task', async function () {
    const prerequisite = await Tasks.insertAsync({ projectId, name: 'Plan' })
    const taskId = await Tasks.insertAsync({ projectId, name: 'Build' })
    await updateTask._execute(ctx, {
      taskId, name: 'Build prototype', start, end, estimatedHours: 6, dependencies: [prerequisite],
    })
    const updated = await Tasks.findOneAsync(taskId)
    assert.equal(updated.name, 'Build prototype')
    assert.deepEqual(updated.end, end)
    assert.deepEqual(updated.dependencies, [prerequisite])
    await removeProjectTask._execute(ctx, { taskId })
    assert.equal(await Tasks.findOneAsync(taskId), undefined)
    assert.ok(await Tasks.findOneAsync(prerequisite))
  })
})
