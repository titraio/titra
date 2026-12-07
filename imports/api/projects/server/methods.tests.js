import assert from 'node:assert/strict'
import { Meteor } from 'meteor/meteor'
import { Random } from 'meteor/random'
import Projects from '../projects.js'
import { createProject } from './methods.js'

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
