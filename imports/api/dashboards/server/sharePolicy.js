import Projects from '../../projects/projects.js'
import { Dashboards } from '../dashboards.js'

// Match the existing dashboard management roles. Public visibility alone does
// not grant the right to publish a project's time entries outside titra.
export function canShareProject(user, project) {
  return Boolean(user?._id && !user.inactive && project?._id
    && (user.isAdmin || project.userId === user._id
      || (Array.isArray(project.team) && project.team.includes(user._id))
      || (Array.isArray(project.admins) && project.admins.includes(user._id))))
}

export async function assertDashboardAdministrator(userId) {
  const user = userId ? await Meteor.users.findOneAsync(userId, { fields: { isAdmin: 1, inactive: 1 } }) : null
  if (!user?.isAdmin || user.inactive) throw new Meteor.Error('notifications.auth_error_method')
}

export async function assertCanShareProject(userId, projectId) {
  if (!userId) throw new Meteor.Error('not-authorized', 'Authentication required')
  const [user, project] = await Promise.all([
    Meteor.users.findOneAsync(userId),
    projectId && projectId !== 'all' ? Projects.findOneAsync(projectId) : undefined,
  ])
  if (!canShareProject(user, project)) {
    throw new Meteor.Error('not-authorized', 'You do not have permission to share this project')
  }
  return { user, project }
}

// Legacy shares have no recorded author. Keep the records intact for review,
// but do not assume that the original creator had permission.
export async function authorizedShareContext(dashboard) {
  if (!dashboard?.sharedBy || !dashboard.projectId || dashboard.projectId === 'all') return false
  const [user, project] = await Promise.all([
    Meteor.users.findOneAsync(dashboard.sharedBy),
    Projects.findOneAsync(dashboard.projectId),
  ])
  return canShareProject(user, project) && shareTimecardSelector(dashboard, project) ? { user, project } : null
}

export async function isAuthorizedShare(dashboard) {
  return Boolean(await authorizedShareContext(dashboard))
}

// Close the subscription if the approved share, author or project changes.
// Watching selector membership avoids returning rows based on stale authorization.
// Clients may of course retain information they legitimately received earlier.
export async function observeShareAuthorization(subscription, dashboard, context) {
  const { user, project } = context
  const shareSelector = {
    _id: dashboard._id, projectId: dashboard.projectId, sharedBy: dashboard.sharedBy,
    password: dashboard.password ?? null, timePeriod: dashboard.timePeriod,
    customer: dashboard.customer ?? null, resourceId: dashboard.resourceId ?? null,
    startDate: dashboard.startDate ?? null, endDate: dashboard.endDate ?? null,
  }
  const userSelector = { _id: user._id, inactive: { $ne: true } }
  if (user.isAdmin) userSelector.isAdmin = true
  const projectSelector = { _id: project._id, customer: project.customer ?? null }
  if (!user.isAdmin) {
    projectSelector.$or = [{ userId: user._id }, { team: user._id }, { admins: user._id }]
  }
  const sources = [
    Dashboards.find(shareSelector, { fields: { _id: 1 } }),
    Meteor.users.find(userSelector, { fields: { _id: 1 } }),
    Projects.find(projectSelector, { fields: { _id: 1 } }),
  ]
  let stopped = false
  const handles = []
  subscription.onStop(() => {
    stopped = true
    for (const handle of handles) handle.stop()
  })
  function close() {
    if (!stopped) {
      stopped = true
      subscription.stop()
    }
  }
  for (const source of sources) {
    if (stopped) return false
    let present = false
    const handle = await source.observeChangesAsync({
      added() { present = true },
      removed() { close() },
    })
    if (stopped) {
      await handle.stop()
      return false
    }
    handles.push(handle)
    if (!present) {
      close()
      return false
    }
  }
  return !stopped
}

export function shareTimecardSelector(dashboard, project) {
  if (!project?._id || project._id !== dashboard.projectId) return null
  if (dashboard.customer && dashboard.customer !== 'all'
      && dashboard.customer !== project.customer) return null
  const selector = { projectId: project._id }
  if (dashboard.resourceId && dashboard.resourceId !== 'all') selector.userId = dashboard.resourceId
  return selector
}

export const sharedTimecardFields = { date: 1, task: 1, hours: 1 }
export const dashboardDisplayFields = {
  projectId: 1, timePeriod: 1, customer: 1, resourceId: 1,
  startDate: 1, endDate: 1, timeunit: 1, hoursToDays: 1, slug: 1, hasPassword: 1,
}
