import dayjs from 'dayjs'
import utc from 'dayjs/plugin/utc'
import { check } from 'meteor/check'
import Projects from '../projects'
import Timecards from '../../timecards/timecards.js'
import { checkAuthentication, getGlobalSettingAsync } from '../../../utils/server_method_helpers.js'

/**
 * Publishes all projects for the current user.
 * @param {Number} projectLimit - The number of projects to return.
 * @returns {Array} - The list of projects for the current user.
 */
Meteor.publish('myprojects', async function myProjects({ projectLimit } = {}) {
  if(this.userId) {
    await checkAuthentication(this)
  } else {
    return this.ready()
  }
  check(projectLimit, Match.Maybe(Number))
  return projectLimit ? Projects.find({
    $or: [{ userId: this.userId }, { public: true }, { team: this.userId }],
  }, { limit: projectLimit }) : Projects.find({
    $or: [{ userId: this.userId }, { public: true }, { team: this.userId }],
  })
})
/**
 * Publishes a single project based on a provided projectId.
 * @param {String} projectId - The project ID to filter projects by.
 * @returns {Object} - The project that matches the projectId.
 */
Meteor.publish('singleProject', async function singleProject(projectId) {
  check(projectId, String)
  await checkAuthentication(this)
  return Projects.find({
    $or: [{ userId: this.userId },
      { public: true },
      { team: this.userId }],
    _id: projectId,
  })
})
/**
 * Publishes the calculated statistics for a project.
 * @param {String} projectId - The project ID to filter statistics by.
 * @returns {Object} - The statistics object for the project.
 */
Meteor.publish('projectStats', async function projectStats(projectId) {
  check(projectId, String)
  await checkAuthentication(this)
  dayjs.extend(utc)
  const project = await Projects.findOneAsync({
    _id: projectId,
    $or: [{ userId: this.userId }, { public: true }, { team: this.userId }],
  })
  if (!project) return this.ready()

  const now = dayjs.utc()
  const months = [
    { name: 'currentMonth', month: now },
    { name: 'previousMonth', month: now.subtract(1, 'month') },
    { name: 'beforePreviousMonth', month: now.subtract(2, 'month') },
  ].map(({ name, month }) => ({
    name, title: month.format('MMM'), start: +month.startOf('month'), end: +month.endOf('month'),
  }))
  const allowTaskRates = await getGlobalSettingAsync('allowIndividualTaskRates')
  const rows = new Map()
  const totals = { totalHours: 0, totalRevenue: 0 }
  for (const month of months) {
    totals[`${month.name}Name`] = month.title
    totals[`${month.name}Hours`] = 0
  }
  let initializing = true

  function apply(row, direction) {
    const hours = Number.parseFloat(row.hours)
    if (!Number.isFinite(hours)) return
    const rate = Number.parseFloat(
      (allowTaskRates && row.taskRate) || project.rates?.[row.userId] || project.rate,
    )
    totals.totalHours += direction * hours
    totals.totalRevenue += direction * hours * (Number.isFinite(rate) ? rate : 0)
    const date = +new Date(row.date)
    const month = months.find(({ start, end }) => date >= start && date <= end)
    if (month) totals[`${month.name}Hours`] += direction * hours
  }

  const publishChange = () => {
    if (!initializing) this.changed('projectStats', projectId, { ...totals })
  }

  // Observe the entire project: older entries still count towards lifetime totals.
  // Initial added callbacks seed the same totals that later callbacks update.
  const handle = await Timecards.find({ projectId }, {
    fields: { date: 1, hours: 1, userId: 1, taskRate: 1 },
  }).observeChangesAsync({
    added(id, fields) {
      rows.set(id, fields)
      apply(fields, 1)
      publishChange()
    },
    changed(id, fields) {
      const previous = rows.get(id)
      if (!previous) return
      const next = { ...previous, ...fields }
      apply(previous, -1)
      rows.set(id, next)
      apply(next, 1)
      publishChange()
    },
    removed(id) {
      const previous = rows.get(id)
      if (!previous) return
      rows.delete(id)
      apply(previous, -1)
      publishChange()
    },
  })
  initializing = false
  this.added('projectStats', projectId, { ...totals })
  this.onStop(() => handle.stop())
  return this.ready()
})
/**
 * Publishes the project name based on the provided projectId.
 * @param {String} _id - The project ID to filter projects by.
 * @returns {String} - The name of the project that matches the projectId.
 */
Meteor.publish('publicProjectName', async function (_id) {
  check(_id, String)
  await checkAuthentication(this)
  const ownBooking = await Timecards.findOneAsync({ projectId: _id, userId: this.userId }, { fields: { _id: 1 } })
  return Projects.find({
    _id,
    ...(ownBooking ? {} : { $or: [{ userId: this.userId }, { public: true }, { team: this.userId }, { admins: this.userId }] }),
  }, { fields: { name: 1 } })
})
