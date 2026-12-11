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

// Editing planned tasks follows the same project roles as editing the project.
export function findWritableTaskProject(projectId, userId) {
  return findTaskProject(projectId, userId, [])
}

export function findReadableTaskProject(projectId, userId) {
  return findTaskProject(projectId, userId, [{ team: userId }, { public: true }])
}
