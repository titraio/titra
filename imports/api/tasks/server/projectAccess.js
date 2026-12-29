import Projects from '../../projects/projects.js'

function findTaskProject(projectId, userId, permissions) {
  if (!projectId || !userId) return undefined

  return Projects.findOneAsync(
    {
      _id: projectId,
      $or: [{ userId }, { admins: userId }, ...permissions],
    },
    { fields: { _id: 1 } },
  )
}

export function readableProjectSelector(userId) {
  return { $or: [{ userId }, { admins: userId }, { team: userId }, { public: true }] }
}

// Editing planned tasks follows the same project roles as editing the project.
export function findWritableTaskProject(projectId, userId) {
  return findTaskProject(projectId, userId, [])
}

export function findReadableTaskProject(projectId, userId) {
  if (!projectId || !userId) return undefined
  return Projects.findOneAsync({ _id: projectId, ...readableProjectSelector(userId) }, { fields: { _id: 1 } })
}
