import { expect } from 'chai'
import { FlowRouter } from 'meteor/ostrio:flow-router-extra'
import { Meteor } from 'meteor/meteor'
import { Random } from 'meteor/random'
import Projects from '../../imports/api/projects/projects.js'
import Timecards from '../../imports/api/timecards/timecards.js'
import { getGlobalSetting, getUserSetting } from '../../imports/utils/frontend_helpers.js'
import { t } from '../../imports/utils/i18n.js'
import { createProject, enabled, fill, visible, waitFor } from './browser-helpers.js'

const table = '#datatable-container'
const dayForm = 'form:has(.js-toggle-timecards)'

function entries() {
  return [...visible(table).querySelectorAll('.dt-scrollable .dt-row')]
}

function values(row) {
  return [...row.querySelectorAll('.dt-cell__content')].map(cell => cell.textContent.trim())
}

function entry(task) {
  const match = entries().find(row => values(row).includes(task))
  expect(match, task).to.be.an.instanceof(HTMLElement)
  return match
}

async function applySettings(settings) {
  await Meteor.callAsync('updateGlobalSettings', Object.entries(settings).map(([name, value]) => ({ name, value })))
  await waitFor(() => {
    for (const [name, value] of Object.entries(settings)) expect(getGlobalSetting(name), name).to.equal(value)
  })
}

function selectResources(...ids) {
  const select = document.querySelector('#resourceselect')
  expect(select).to.be.an.instanceof(HTMLSelectElement)
  for (const id of ids) {
    expect([...select.options].some(option => option.value === id), 'resource ' + id).to.equal(true)
  }
  for (const option of select.options) option.selected = ids.includes(option.value)
  select.dispatchEvent(new Event('change', { bubbles: true }))
}

export function resourceReportCases() {
  it('books and edits teammate time, then filters the report by resource', async function () {
    expect(Meteor.isAppTest).to.equal(true)
    expect(location.origin).to.equal('http://127.0.0.1:3110')
    const suffix = Random.id()
    const member = 'Resource ' + suffix
    const eMail = 'titra-resource-' + suffix + '@example.invalid'
    const projectId = await createProject('Resource report ' + suffix)
    const delegatedTask = 'Delegated work ' + suffix
    const ownTask = 'Own work ' + suffix
    const day = new Date().toISOString().slice(0, 10)
    const owner = Meteor.userId()
    const config = { enableLogForOtherUsers: true, showResourceInDetails: true }
    const previous = Object.fromEntries(Object.keys(config).map(key => [key, getGlobalSetting(key)]))
    const memberId = await Meteor.callAsync('adminCreateUser', {
      name: member, email: eMail, password: 'LocalTestOnly!' + suffix, isAdmin: false,
      currentLanguageProject: 'Fixture', currentLanguageProjectDesc: 'Disposable test project',
    })
    try {
      await Meteor.callAsync('addTeamMember', { projectId, eMail })
      await waitFor(() => expect(Projects.findOne(projectId)?.team).to.include(memberId))
      await applySettings(config)
      await Meteor.callAsync('insertTimeCard', {
        projectId, user: owner, task: ownTask, hours: 2, date: new Date(day),
      })
      FlowRouter.go('tracktime', { projectId }, { view: 'd', date: day })
      const form = await waitFor(() => {
        const node = visible(dayForm)
        visible('.js-target-project[data-value="' + projectId + '"]', node)
        visible('.js-usersearch-input[data-bs-toggle="dropdown"]', node)
        return node
      })
      const resource = visible('.js-usersearch-input', form)
      expect(resource.value).to.equal(Meteor.user().profile.name)
      const clearResource = () => {
        const icon = resource.parentElement.querySelector('.js-remove-value')
        icon.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
        expect(resource.value).to.equal('')
      }
      clearResource()
      resource.focus()
      fill('.js-usersearch-input', member, form)
      const suggestion = await waitFor(() => {
        resource.dispatchEvent(new KeyboardEvent('keydown', {
          key: 'ArrowDown', keyCode: 40, bubbles: true, cancelable: true,
        }))
        const option = document.activeElement
        expect(option.dataset.value, 'focused teammate suggestion').to.equal(memberId)
        return option
      })
      suggestion.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Enter', keyCode: 13, bubbles: true, cancelable: true,
      }))
      expect(resource.value).to.equal(member)
      fill('.js-tasksearch-input', delegatedTask, form)
      fill('#hours', '1.25', form)
      enabled('.js-save', form).click()
      await waitFor(() => {
        expect(visible('#hours', form).value).to.equal('')
        enabled('.js-save', form)
      })

      FlowRouter.go('timecards', { projectId }, { activeTab: 'detailed-tab', period: 'all' })
      const delegated = await waitFor(() => {
        const row = entry(delegatedTask)
        entry(ownTask)
        expect(values(row)).to.include(member)
        expect(Timecards.findOne({ projectId, task: delegatedTask })?.userId).to.equal(memberId)
        return row
      })
      const modal = document.querySelector('#edit-tc-entry-modal')
      let shown = false
      modal.addEventListener('shown.bs.modal', () => { shown = true }, { once: true })
      enabled('.js-edit', delegated).click()
      await waitFor(() => {
        expect(shown).to.equal(true)
        expect(visible('.js-usersearch-input', modal).value).to.equal(member)
        expect(visible('#hours', modal).value).to.match(/^1[.,]250*$/)
      })
      fill('#hours', '1.75', modal)
      enabled('.js-save', modal).click()
      await waitFor(() => {
        expect(modal.classList.contains('show')).to.equal(false)
        expect(values(entry(delegatedTask))).to.include(member)
        expect(values(entry(delegatedTask)).some(value => /^1[.,]750*$/.test(value))).to.equal(true)
      })
      await waitFor(() => selectResources(memberId))
      await waitFor(() => {
        expect(FlowRouter.getQueryParam('resource')).to.equal(memberId)
        expect(entries().map(values).some(row => row.includes(ownTask))).to.equal(false)
        expect(values(entry(delegatedTask))).to.include(member)
      })
      selectResources(memberId, owner)
      await waitFor(() => {
        expect(FlowRouter.getQueryParam('resource')?.split(',')).to.have.members([memberId, owner])
        entry(ownTask)
        entry(delegatedTask)
      })
      selectResources('all')
      await waitFor(() => {
        expect(FlowRouter.getQueryParam('resource')).to.equal('all')
        entry(ownTask)
        entry(delegatedTask)
      })
    } finally {
      await applySettings(previous)
      await Meteor.callAsync('adminDeleteUser', { userId: memberId })
    }
  })

  it('updates day and task chart groups when the report period changes', async function () {
    const suffix = Random.id()
    const projectId = await createProject('Report chart ' + suffix)
    const previousYear = new Date().getUTCFullYear() - 1
    const tasks = ['Review ' + suffix, 'Delivery ' + suffix]
    for (const [task, hours, day, year] of [
      [tasks[0], 1, 10, previousYear], [tasks[0], 2, 11, previousYear], [tasks[1], 3, 11, previousYear],
      ['Current ' + suffix, 4, 1, previousYear + 1],
    ]) {
      await Meteor.callAsync('insertTimeCard', {
        projectId, user: Meteor.userId(), date: new Date(Date.UTC(year, year === previousYear ? 2 : 0, day)), task, hours,
      })
    }
    FlowRouter.go('timecards', { projectId }, { activeTab: 'charts-tab', period: 'lastYear' })
    const chart = () => visible('#charts.active.show')
    const line = '.js-linechart-container svg'
    const pie = '.js-piechart-container svg'
    const checkGroups = count => {
      const byDay = visible(line, chart())
      const byTask = visible(pie, chart())
      expect(byDay.querySelectorAll('.bar')).to.have.length(count)
      expect(byTask.querySelectorAll('path.pie-path')).to.have.length(count)
    }
    function period(value) {
      const picker = visible('#period')
      picker.value = value
      picker.dispatchEvent(new Event('change', { bubbles: true }))
    }
    await waitFor(() => checkGroups(2))
    period('currentYear')
    await waitFor(() => {
      expect(FlowRouter.getQueryParam('period')).to.equal('currentYear')
      checkGroups(1)
    })
    period('lastYear')
    await waitFor(() => {
      expect(FlowRouter.getQueryParam('period')).to.equal('lastYear')
      checkGroups(2)
    })

    const previousDates = {
      customStartDate: getUserSetting('customStartDate'),
      customEndDate: getUserSetting('customEndDate'),
    }
    const modal = document.querySelector('.js-custom-period-modal')
    const selectRange = async (start, end) => {
      let shown = false
      modal.addEventListener('shown.bs.modal', () => { shown = true }, { once: true })
      period('custom')
      await waitFor(() => expect(shown).to.equal(true))
      fill('#customStartDate', start, modal)
      fill('#customEndDate', end, modal)
      enabled('.js-save', modal).click()
      await waitFor(() => {
        expect(modal.classList.contains('show')).to.equal(false)
        expect(getUserSetting('customStartDate')?.toISOString().slice(0, 10)).to.equal(start)
        expect(getUserSetting('customEndDate')?.toISOString().slice(0, 10)).to.equal(end)
      })
    }
    try {
      await selectRange(previousYear + '-03-09', previousYear + '-03-10')
      await waitFor(() => {
        expect(FlowRouter.getQueryParam('period')).to.equal('custom')
        checkGroups(1)
        const plot = visible(line, chart())
        const bar = visible('.bar', plot)
        const bounds = bar.getBoundingClientRect()
        bar.dispatchEvent(new MouseEvent('mousemove', {
          bubbles: true, clientX: bounds.x + bounds.width / 2,
          clientY: plot.getBoundingClientRect().y + 55,
        }))
        const tip = visible('.graph-svg-tip', chart())
        const tooltip = tip.textContent.replace(/\s+/g, ' ')
        expect(tooltip).to.include('10.03.' + previousYear)
        expect(tooltip).to.include((1).toFixed(getUserSetting('precision')) + ' ' + t('globals.hour_plural'))
      })
      // A period containing no bookings clears both old charts.
      period('lastYear')
      await waitFor(() => checkGroups(2))
      await selectRange(previousYear + '-04-01', previousYear + '-04-03')
      await waitFor(() => {
        expect(chart().textContent).to.include(t('tabular.sZeroRecords'))
        expect(chart().querySelector(line)).to.equal(null)
        expect(chart().querySelector(pie)).to.equal(null)
      })
    } finally {
      period('lastYear')
      await waitFor(() => checkGroups(2))
      if (previousDates.customStartDate instanceof Date && previousDates.customEndDate instanceof Date) {
        await Meteor.callAsync('setCustomPeriodDates', previousDates)
      }
    }
  })
}
