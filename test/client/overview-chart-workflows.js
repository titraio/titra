import { expect } from 'chai'
import { FlowRouter } from 'meteor/ostrio:flow-router-extra'
import { Meteor } from 'meteor/meteor'
import { Random } from 'meteor/random'
import Projects from '../../imports/api/projects/projects.js'
import { getUserTimeUnitVerbose } from '../../imports/utils/frontend_helpers.js'
import { t } from '../../imports/utils/i18n.js'
import { cleanupProjectFixture, createProject, enabled, fill, visible, waitFor } from './browser-helpers.js'
import { resetTimePreferences, setTimePreferences } from './project-configuration-workflows.js'

const chart = '.js-chart-container'

function checkOverview(total, monthly) {
  const format = (value) => value.replace(/\s+/g, ' ').trim()
  const summary = visible('.all-projects-bg .card-body h6').parentElement
  const unit = getUserTimeUnitVerbose()
  const label = format(t('overview.total_time'))
  expect(format(summary.textContent)).to.include(label + ' ' + total + ' (' + unit + ')')
  const line = visible(chart + ' svg')
  const point = visible(chart + ' svg circle[data-point-index="2"]')
  const pointBounds = point.getBoundingClientRect()
  const chartBounds = line.getBoundingClientRect()
  point.dispatchEvent(new MouseEvent('mousemove', {
    bubbles: true,
    clientX: pointBounds.x + pointBounds.width / 2,
    clientY: chartBounds.y + 55,
  }))
  const tooltip = visible(chart + ' .graph-svg-tip')
  expect(tooltip.style.opacity).not.to.equal('0')
  expect(format(tooltip.querySelector('.data-point-list').textContent)).to.include(monthly + ' ' + unit)
  visible('.js-pie-chart-container svg')
}

export function overviewChartCases() {
  it('converts the overview summary and chart tooltip and can include non-billable time', async function () {
    const suffix = Random.id()
    const ids = []
    const now = new Date()
    const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 12))
    try {
      ids.push(await createProject('Billable chart ' + suffix))
      ids.push(await createProject('Internal chart ' + suffix))
      const [billable, internal] = ids
      const form = visible('#editProjectForm')
      enabled('#notbillable', form).click()
      enabled('#save', form).click()
      await waitFor(() => expect(Projects.findOne(internal)?.notbillable).to.equal(true))
      for (const [projectId, task] of [[billable, 'Delivery'], [internal, 'Internal']]) {
        await Meteor.callAsync('insertTimeCard', {
          projectId, task: task + ' ' + suffix, hours: 7.5, date, user: Meteor.userId(),
        })
      }

      for (const [unit, expected, monthly] of [
        ['h', '7.50', '7.5'], ['d', '1.00', '1.00'], ['m', '450.00', '450.00'],
      ]) {
        await setTimePreferences(unit, 2, 0)
        FlowRouter.go('projectlist')
        await waitFor(() => checkOverview(expected, monthly))
      }

      enabled('[data-bs-target=".js-allproject-filter"]').click()
      const internalToggle = await waitFor(() => enabled('.js-allproject-filter.show #showNotBillableTime'))
      expect(internalToggle.checked).to.equal(false)
      internalToggle.click()
      await waitFor(() => checkOverview('900.00', '900.00'))
      internalToggle.click()
      await waitFor(() => checkOverview('450.00', '450.00'))
      // A failed refresh must retain the last successful numbers. A new
      // deliberate selection must recover both the line and pie chart.
      const originalCall = Meteor.call
      const rejected = new Set()
      try {
        Meteor.call = function chartFixture(method, ...args) {
          if (['getAllProjectStats', 'getProjectDistribution'].includes(method)
            && args[0]?.includeNotBillableTime === true && !rejected.has(method)) {
            rejected.add(method)
            queueMicrotask(() => args.at(-1)(new Meteor.Error('local-overview-chart-fixture', 'Simulated chart read failure')))
            return
          }
          return originalCall.call(this, method, ...args)
        }
        internalToggle.click()
        await waitFor(() => {
          expect(rejected.size).to.equal(2)
          checkOverview('450.00', '450.00')
        })
      } finally {
        Meteor.call = originalCall
      }
      internalToggle.click()
      await waitFor(() => checkOverview('450.00', '450.00'))
      internalToggle.click()
      await waitFor(() => checkOverview('900.00', '900.00'))
      internalToggle.click()
      await waitFor(() => checkOverview('450.00', '450.00'))

      FlowRouter.go('profile')
      await waitFor(() => visible('#avatarColor'))
      const cardForBillable = () => visible('.js-project-list [id="' + billable + '"]').closest('.card')
      let taskReadFailed = false
      try {
        Meteor.call = function projectTaskChartFixture(method, ...args) {
          if (method === 'getTopTasks' && args[0]?.projectId === billable && !taskReadFailed) {
            queueMicrotask(() => {
              args.at(-1)(new Meteor.Error('local-top-tasks-fixture', 'Simulated top tasks read failure'))
              taskReadFailed = true
            })
            return
          }
          return originalCall.call(this, method, ...args)
        }
        FlowRouter.go('projectlist', {}, { limit: '100' })
        const card = await waitFor(cardForBillable)
        card.scrollIntoView()
        await waitFor(() => {
          expect(taskReadFailed).to.equal(true)
          visible('.js-hours-chart-container svg', cardForBillable())
          expect(cardForBillable().querySelector('.js-pie-chart-container svg')).to.equal(null)
        })
      } finally {
        Meteor.call = originalCall
      }
      FlowRouter.go('profile')
      await waitFor(() => visible('#avatarColor'))
      FlowRouter.go('projectlist', {}, { limit: '100' })
      const restored = await waitFor(cardForBillable)
      restored.scrollIntoView()
      await waitFor(() => {
        visible('.js-hours-chart-container svg', cardForBillable())
        visible('.js-pie-chart-container svg', cardForBillable())
      })
    } finally {
      await resetTimePreferences()
      for (const projectId of ids) await cleanupProjectFixture(projectId)
    }
  })

  it('filters dated project cards by month and archive status and restores them on reset', async function () {
    const ids = []
    const now = new Date()
    const isoDay = (month, day) => new Date(Date.UTC(now.getUTCFullYear(), month, day)).toISOString().slice(0, 10)
    const fixtures = [
      ['Current window', isoDay(now.getUTCMonth(), 2), isoDay(now.getUTCMonth(), 6)],
      ['Previous window', isoDay(now.getUTCMonth() - 1, 2), isoDay(now.getUTCMonth() - 1, 6)],
      ['Archived window', isoDay(now.getUTCMonth(), 3), isoDay(now.getUTCMonth(), 7)],
    ]
    try {
      for (const [label, start, end] of fixtures) {
        const id = await createProject(label + ' ' + Random.id())
        ids.push(id)
        const form = visible('#editProjectForm')
        fill('#startDate', start, form)
        fill('#endDate', end, form)
        enabled('#save', form).click()
        await waitFor(() => {
          expect(Projects.findOne(id)?.startDate?.toISOString().slice(0, 10)).to.equal(start)
          expect(Projects.findOne(id)?.endDate?.toISOString().slice(0, 10)).to.equal(end)
        })
      }
      await Meteor.callAsync('archiveProject', { projectId: ids[2] })
      await waitFor(() => expect(Projects.findOne(ids[2])?.archived).to.equal(true))
      const card = id => '.js-project-list [id="' + id + '"]'
      FlowRouter.go('projectlist', {}, { limit: '100' })
      await waitFor(() => {
        visible(card(ids[0]))
        visible(card(ids[1]))
        expect(document.querySelector(card(ids[2]))).to.equal(null)
      })
      enabled('[data-bs-target=".js-allproject-filter"]').click()
      const period = await waitFor(() => enabled('.js-allproject-filter.show #period'))
      const archived = enabled('.js-allproject-filter.show #showArchived')
      const select = value => {
        period.value = value
        period.dispatchEvent(new Event('change', { bubbles: true }))
      }
      select('currentMonth')
      await waitFor(() => {
        expect(FlowRouter.getQueryParam('period')).to.equal('currentMonth')
        visible(card(ids[0]))
        expect(document.querySelector(card(ids[1])), 'last month project is hidden').to.equal(null)
        expect(document.querySelector(card(ids[2])), 'archived last card stays hidden').to.equal(null)
      })
      archived.click()
      await waitFor(() => {
        expect(FlowRouter.getQueryParam('showArchived')).to.equal('true')
        visible(card(ids[0]))
        visible(card(ids[2]))
        expect(document.querySelector(card(ids[1]))).to.equal(null)
      })
      archived.click()
      select('lastMonth')
      await waitFor(() => {
        expect(FlowRouter.getQueryParam('period')).to.equal('lastMonth')
        visible(card(ids[1]))
        expect(document.querySelector(card(ids[0]))).to.equal(null)
        expect(document.querySelector(card(ids[2]))).to.equal(null)
      })
      select('all')
      await waitFor(() => {
        expect(FlowRouter.getQueryParam('period')).to.equal('all')
        visible(card(ids[0]))
        visible(card(ids[1]))
        expect(document.querySelector(card(ids[2]))).to.equal(null)
      })
    } finally {
      if (FlowRouter.getRouteName() === 'projectlist') FlowRouter.setQueryParams({ period: 'all', showArchived: 'false' })
      FlowRouter.go('profile')
      await waitFor(() => visible('#avatarColor'))
      for (const projectId of ids) await cleanupProjectFixture(projectId)
    }
  })
}
