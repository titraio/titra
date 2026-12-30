import { expect } from 'chai'
import { FlowRouter } from 'meteor/ostrio:flow-router-extra'
import { Meteor } from 'meteor/meteor'
import { Random } from 'meteor/random'
import { getGlobalSetting, getUserTimeUnitVerbose } from '../../imports/utils/frontend_helpers.js'
import { t } from '../../imports/utils/i18n.js'
import { cleanupProjectFixture, createProject, enabled, fill, visible, waitFor } from './browser-helpers.js'
import { captureExport, worksheetRows } from './export-helpers.js'
import { resetTimePreferences, setTimePreferences } from './project-configuration-workflows.js'

async function configureResourceColumn(value) {
  await Meteor.callAsync('updateGlobalSettings', [{ name: 'showResourceInDetails', value }])
  await waitFor(() => expect(getGlobalSetting('showResourceInDetails')).to.equal(value))
}

async function fixture() {
  const name = 'Aggregate ' + Random.id()
  const projectId = await createProject(name)
  for (const [day, task, hours] of [[10, 'Work A', 1.25], [10, 'Work B', 2.5], [12, 'Work C', 7.5], [15, 'Outside range', 4]]) {
    await Meteor.callAsync('insertTimeCard', {
      projectId, task, hours, date: new Date(Date.UTC(2025, 2, day, 12)), user: Meteor.userId(),
    })
  }
  await Meteor.callAsync('setCustomPeriodDates', {
    customStartDate: new Date('2025-03-10T00:00:00Z'), customEndDate: new Date('2025-03-13T00:00:00Z'),
  })
  return { name, projectId }
}

function reportRows(pane, projectName) {
  return [...visible(pane + ' .dt-scrollable').querySelectorAll('.dt-row')]
    .map(row => [...row.querySelectorAll('.dt-cell__content')].map(cell => cell.textContent.trim()))
    .filter(cells => cells.includes(projectName))
}

async function verifyExports(pane, header, rows) {
  const order = values => values.map(row => row.join('|')).sort()
  const csv = await captureExport(pane + ' .js-export-csv', file => file.type.startsWith('text/csv'))
  const [csvHeader, ...csvRows] = (await csv.text()).replace(/^\uFEFF/, '').trim().split(/\r?\n/).map(line => line.split(','))
  expect(csvHeader).to.deep.equal(header)
  expect(order(csvRows)).to.deep.equal(order(rows))
  const xlsx = await captureExport(pane + ' .js-export-xlsx', file => file.type === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  const [xlsxHeader, ...xlsxRows] = await worksheetRows(xlsx)
  expect(xlsxHeader).to.deep.equal(header)
  expect(order(xlsxRows)).to.deep.equal(order(rows))
}

// A failed first load must not enable an empty download or create data.
// Retry via the same normal navigation a user can take after a network failure.
async function reopenAfterReportFailure(projectId, activeTab, period, method, pane) {
  const prior = Meteor.call
  let failed = 0
  let requests = 0
  try {
    Meteor.call = function reportReadFixture(name, ...args) {
      const projectIds = args[0]?.projectId
      if (name === method && (projectIds === projectId || Array.isArray(projectIds) && projectIds.includes(projectId))) {
        requests++
        queueMicrotask(() => {
          args.at(-1)(new Meteor.Error('local-report-read-fixture', 'Simulated report read failure'))
          failed++
        })
        return
      }
      return prior.call(this, name, ...args)
    }
    FlowRouter.go('timecards', { projectId }, { activeTab, period })
    await waitFor(() => {
      expect(failed, 'matching report result rejected').to.be.greaterThan(0)
      expect(failed).to.equal(requests)
      const content = visible(pane + '.active.show')
      expect(visible('.js-export-csv', content).disabled).to.equal(true)
      expect(visible('.js-export-xlsx', content).disabled).to.equal(true)
      expect(content.querySelectorAll('.dt-scrollable .dt-row')).to.have.length(0)
      visible('#datatable-container .datatable', content)
    })
    FlowRouter.go('profile')
    await waitFor(() => visible('#avatarColor'))
  } finally {
    Meteor.call = prior
  }
  FlowRouter.go('timecards', { projectId }, { activeTab, period })
}

export function aggregateReportCases() {
  it('uses the saved work schedule for break columns and differences in both working-time exports', async function () {
    const previous = getGlobalSetting('addBreakToWorkingTime')
    const projectId = await createProject('Working schedule ' + Random.id())
    const person = Meteor.user().profile.name
    try {
      await Meteor.callAsync('updateGlobalSettings', [{ name: 'addBreakToWorkingTime', value: false }])
      await waitFor(() => expect(getGlobalSetting('addBreakToWorkingTime')).to.equal(false))
      await setTimePreferences('h', 2, 0)
      fill('#dailyStartTime', '07:30')
      fill('#breakStartTime', '12:00')
      fill('#breakDuration', '0.5')
      fill('#regularWorkingTime', '7.5')
      enabled('.js-save').click()
      await waitFor(() => expect(Meteor.user()?.profile).to.include({
        dailyStartTime: '07:30', breakStartTime: '12:00', breakDuration: '0.5', regularWorkingTime: '7.5',
      }))
      for (const [day, task, hours] of [[10, 'Morning only', 2], [12, 'Through lunch', 8]]) {
        await Meteor.callAsync('insertTimeCard', {
          projectId, task, hours, date: new Date(Date.UTC(2025, 2, day)), user: Meteor.userId(),
        })
      }
      await reopenAfterReportFailure(projectId, 'working-time-tab', 'all', 'getWorkingHoursForPeriod', '#working-time')
      const expected = [
        ['10.03.2025', person, '07:30', '', '', '09:30', '2', '7.5', '-5.5'],
        ['12.03.2025', person, '07:30', '12:00', '12:30', '15:30', '8', '7.5', '0.5'],
      ]
      await waitFor(() => {
        const node = visible('#working-time.active.show .dt-scrollable')
        const screen = [...node.querySelectorAll('.dt-row')]
          .map(row => [...row.querySelectorAll('.dt-cell__content')].map(cell => cell.textContent.trim()))
        expect(screen).to.have.length(2)
        expect(screen.map(row => [...row.slice(0, 6), ...row.slice(6).map(value => String(Number(value.replace(',', '.'))))]))
          .to.deep.equal(expected)
      })
      const header = ['globals.date', 'globals.resource', 'details.startTime', 'details.breakStartTime',
        'details.breakEndTime', 'details.endTime', 'details.totalTime', 'details.regularWorkingTime',
        'details.regularWorkingTimeDifference'].map(key => t(key))
      await verifyExports('#working-time', header, expected)
    } finally {
      await Meteor.callAsync('updateGlobalSettings', [{ name: 'addBreakToWorkingTime', value: previous }])
      await waitFor(() => expect(getGlobalSetting('addBreakToWorkingTime')).to.equal(previous))
      await resetTimePreferences()
    }
  })

  it('applies a saved custom period to working-time rows and both downloads', async function () {
    const previousBreakSetting = getGlobalSetting('addBreakToWorkingTime')
    const projectId = await createProject('Working report period ' + Random.id())
    const person = Meteor.user().profile.name
    const scope = '#working-time.active.show'
    try {
      await Meteor.callAsync('updateGlobalSettings', [{ name: 'addBreakToWorkingTime', value: true }])
      await waitFor(() => expect(getGlobalSetting('addBreakToWorkingTime')).to.equal(true))
      await setTimePreferences('h', 2, 0)
      fill('#dailyStartTime', '08:00')
      fill('#breakStartTime', '12:00')
      fill('#breakDuration', '0.5')
      fill('#regularWorkingTime', '7.5')
      enabled('.js-save').click()
      await waitFor(() => expect(Meteor.user()?.profile).to.include({
        dailyStartTime: '08:00', breakStartTime: '12:00', breakDuration: '0.5', regularWorkingTime: '7.5',
      }))
      for (const [day, hours] of [[9, 1], [11, 3.25], [14, 2]]) {
        await Meteor.callAsync('insertTimeCard', {
          projectId, task: 'Working period ' + day, hours, user: Meteor.userId(),
          date: new Date(Date.UTC(2025, 2, day, 9)),
        })
      }
      FlowRouter.go('timecards', { projectId }, { activeTab: 'working-time-tab', period: 'all' })
      const rows = () => [...visible(scope + ' .dt-scrollable').querySelectorAll('.dt-row')]
        .map(row => [...row.querySelectorAll('.dt-cell__content')].map(cell => cell.textContent.trim()))
      await waitFor(() => expect(rows().map(row => row[0])).to.deep.equal(['09.03.2025', '11.03.2025', '14.03.2025']))

      const period = visible('#period')
      const modal = document.querySelector('.js-custom-period-modal')
      let shown = false
      modal.addEventListener('shown.bs.modal', () => { shown = true }, { once: true })
      period.value = 'custom'
      period.dispatchEvent(new Event('change', { bubbles: true }))
      await waitFor(() => expect(shown, 'custom range dialog shown').to.equal(true))
      const previousDates = {
        customStartDate: Meteor.user()?.profile?.customStartDate,
        customEndDate: Meteor.user()?.profile?.customEndDate,
      }
      fill('#customStartDate', '2025-03-13', modal)
      fill('#customEndDate', '2025-03-10', modal)
      enabled('.js-save', modal).click()
      await waitFor(() => {
        visible('#customStartDate.is-invalid', modal)
        visible('#customEndDate.is-invalid', modal)
        expect(Meteor.user()?.profile?.customStartDate).to.deep.equal(previousDates.customStartDate)
        expect(Meteor.user()?.profile?.customEndDate).to.deep.equal(previousDates.customEndDate)
      })
      fill('#customStartDate', '2025-03-10', modal)
      fill('#customEndDate', '2025-03-13', modal)
      const originalCall = Meteor.call
      let rejected = false
      try {
        Meteor.call = function customPeriodFixture(method, ...args) {
          if (method === 'setCustomPeriodDates' && !rejected) {
            queueMicrotask(() => {
              args.at(-1)(new Meteor.Error('local-custom-period-fixture', 'Simulated period write failure'))
              rejected = true
            })
            return
          }
          return originalCall.call(this, method, ...args)
        }
        enabled('.js-save', modal).click()
        await waitFor(() => {
          expect(rejected).to.equal(true)
          expect(visible('#customStartDate', modal).value).to.equal('2025-03-10')
          expect(visible('#customEndDate', modal).value).to.equal('2025-03-13')
          expect(Meteor.user()?.profile?.customStartDate).to.deep.equal(previousDates.customStartDate)
          expect(Meteor.user()?.profile?.customEndDate).to.deep.equal(previousDates.customEndDate)
        })
      } finally {
        Meteor.call = originalCall
      }
      enabled('.js-save', modal).click()
      const expected = ['11.03.2025', person, '08:00', '', '', '11:45', '3.25', '7.5', '-4.25']
      await waitFor(() => {
        expect(modal.getClientRects().length).to.equal(0)
        expect(FlowRouter.getQueryParam('period')).to.equal('custom')
        const screen = rows()
        expect(screen).to.have.length(1)
        expect([...screen[0].slice(0, 6), ...screen[0].slice(6).map(value => String(Number(value.replace(',', '.'))))])
          .to.deep.equal(expected)
      })
      const header = ['globals.date', 'globals.resource', 'details.startTime', 'details.breakStartTime',
        'details.breakEndTime', 'details.endTime', 'details.totalTime', 'details.regularWorkingTime',
        'details.regularWorkingTimeDifference'].map(key => t(key))
      await verifyExports(scope, header, [expected])
      // A user returning to the custom range can select it again and inspect
      // the persisted dates without creating a different report.
      const currentPeriod = visible('#period')
      expect(currentPeriod.value).to.equal('custom')
      currentPeriod.focus()
      await waitFor(() => {
        expect(currentPeriod.selectedIndex).to.equal(0)
        expect(FlowRouter.getQueryParam('period')).to.equal('custom')
      })
      let reopened = false
      modal.addEventListener('shown.bs.modal', () => { reopened = true }, { once: true })
      currentPeriod.value = 'custom'
      currentPeriod.dispatchEvent(new Event('change', { bubbles: true }))
      await waitFor(() => {
        expect(reopened).to.equal(true)
        expect(visible('#customStartDate', modal).value).to.equal('2025-03-10')
        expect(visible('#customEndDate', modal).value).to.equal('2025-03-13')
      })
      enabled('.btn-close', modal).click()
      await waitFor(() => {
        expect(modal.getClientRects().length).to.equal(0)
        expect(rows().map(row => row[0])).to.deep.equal(['11.03.2025'])
      })
      const selectPeriod = (value) => {
        const input = visible('#period')
        input.value = value
        input.dispatchEvent(new Event('change', { bubbles: true }))
      }
      selectPeriod('currentWeek')
      await waitFor(() => {
        expect(FlowRouter.getQueryParam('period')).to.equal('currentWeek')
        expect(rows()).to.deep.equal([])
        expect(visible(scope + ' #datatable-container').textContent).to.include(t('tabular.sZeroRecords'))
        expect(visible(scope + ' .js-export-csv').disabled).to.equal(true)
        expect(visible(scope + ' .js-export-xlsx').disabled).to.equal(true)
      })
      selectPeriod('all')
      await waitFor(() => {
        expect(rows().map(row => row[0])).to.deep.equal(['09.03.2025', '11.03.2025', '14.03.2025'])
        enabled(scope + ' .js-export-csv')
        enabled(scope + ' .js-export-xlsx')
      })
    } finally {
      FlowRouter.go('profile')
      await waitFor(() => visible('#avatarColor'))
      await cleanupProjectFixture(projectId)
      await Meteor.callAsync('updateGlobalSettings', [{ name: 'addBreakToWorkingTime', value: previousBreakSetting }])
      await waitFor(() => expect(getGlobalSetting('addBreakToWorkingTime')).to.equal(previousBreakSetting))
      await resetTimePreferences()
    }
  })

  it('exports the same in-range daily aggregates as the report in minutes with a resource column', async function () {
    const previous = getGlobalSetting('showResourceInDetails')
    try {
      await setTimePreferences('m', 2, 0)
      await configureResourceColumn(true)
      const { name, projectId } = await fixture()
      const person = Meteor.user().profile.name
      await reopenAfterReportFailure(projectId, 'daily-tab', 'custom', 'getDailyTimecards', '#daily')
      await waitFor(() => {
        const rows = reportRows('#daily.active.show', name)
        expect(rows).to.have.length(2)
        for (const [date, minutes] of [['10.03.2025', 225], ['12.03.2025', 450]]) {
          const values = rows.find(row => row.includes(date))
          expect(values, date).to.include(person)
          expect(Number(values.at(-1).replace(',', '.'))).to.equal(minutes)
        }
      })
      await verifyExports('#daily', [t('globals.date'), t('globals.project'), t('globals.resource'), getUserTimeUnitVerbose()], [
        ['10.03.2025', name, person, '225'], ['12.03.2025', name, person, '450'],
      ])
    } finally {
      await configureResourceColumn(previous)
      await resetTimePreferences()
    }
  })

  it('keeps report downloads available when the local outbound destination list fails and recovers on reopening', async function () {
    expect(Meteor.isAppTest).to.equal(true)
    expect(location.origin).to.equal('http://127.0.0.1:3110')
    const previous = getGlobalSetting('showResourceInDetails')
    const destination = { _id: 'local-list-' + Random.id(), description: 'Local recovered export', faIcon: 'fa-table' }
    const original = Meteor.call
    const observed = []
    const requests = []
    let failure
    let projectId
    const toast = document.querySelector('.toast')
    const onShown = event => {
      if (event.target === toast) observed.push(toast.querySelector('.toast-body')?.textContent.trim())
    }
    const leave = async () => {
      FlowRouter.go('profile')
      await waitFor(() => visible('#avatarColor'))
    }
    try {
      await setTimePreferences('h', 2, 0)
      await configureResourceColumn(false)
      const fixtureProject = await fixture()
      projectId = fixtureProject.projectId
      const name = fixtureProject.name
      Meteor.call = function (method, ...args) {
        if (method === 'outboundinterfaces.get') {
          const message = failure
          requests.push(message || 'ready')
          queueMicrotask(() => args.at(-1)(message || null, message ? undefined : [destination]))
          return
        }
        // The list is entirely local. No destination is actually invoked.
        if (method === 'outboundinterfaces.run') throw new Error('Unexpected outbound call')
        return original.call(this, method, ...args)
      }
      toast.addEventListener('show.bs.toast', onShown)
      for (const [tab, pane, count] of [['detailed-tab', '#detailed', 3], ['daily-tab', '#daily', 2], ['time-period-tab', '#time-period', 1]]) {
        const open = async () => {
          FlowRouter.go('timecards', { projectId }, { activeTab: tab, period: 'custom' })
          return waitFor(() => {
            const node = visible(pane + '.active.show')
            expect(reportRows(pane, name)).to.have.length(count)
            enabled('.js-export-csv', node)
            return node
          })
        }
        failure = 'Local destination list unavailable: ' + tab
        const failed = await open()
        await waitFor(() => {
          expect(requests).to.include(failure)
          expect(observed).to.include(failure)
          expect(failed.querySelector('.js-outbound-interface')).to.equal(null)
        })
        const csv = await captureExport(pane + ' .js-export-csv', file => file.type.startsWith('text/csv'))
        expect((await csv.text()).split(/\r?\n/).filter(line => line.includes(name))).to.have.length(count)
        await leave()
        failure = undefined
        const restored = await open()
        await waitFor(() => {
          const button = enabled('.js-outbound-interface[data-interface-id="' + destination._id + '"]', restored)
          expect(button.textContent.trim()).to.equal(destination.description)
          expect(reportRows(pane, name)).to.have.length(count)
        })
        await leave()
      }
    } finally {
      toast.removeEventListener('show.bs.toast', onShown)
      Meteor.call = original
      await leave()
      if (projectId) await cleanupProjectFixture(projectId)
      await configureResourceColumn(previous)
      await resetTimePreferences()
    }
  })

  it('sends only the visible daily aggregates in days to a local destination and confirms retry', async function () {
    expect(Meteor.isAppTest).to.equal(true)
    expect(location.origin).to.equal('http://127.0.0.1:3110')
    const previous = getGlobalSetting('showResourceInDetails')
    const destination = { _id: 'local-daily-' + Random.id(), description: 'Local daily totals', faIcon: 'fa-table' }
    const original = Meteor.call
    const requests = []
    const feedback = ['Local handoff unavailable', 'Local handoff complete']
    let projectId
    try {
      await setTimePreferences('d', 2, 0)
      await configureResourceColumn(false)
      const fixtureProject = await fixture()
      projectId = fixtureProject.projectId
      const { name } = fixtureProject
      Meteor.call = function (method, ...args) {
        if (method === 'outboundinterfaces.get') {
          queueMicrotask(() => args.at(-1)(null, [destination]))
          return
        }
        if (method === 'outboundinterfaces.run') {
          const index = requests.push(args[0]) - 1
          queueMicrotask(() => args.at(-1)(index === 0 ? feedback[0] : null, index === 1 ? feedback[1] : undefined))
          return
        }
        return original.call(this, method, ...args)
      }
      FlowRouter.go('timecards', { projectId }, { activeTab: 'daily-tab', period: 'custom' })
      const pane = await waitFor(() => {
        const selector = '#daily.active.show'
        const rows = reportRows(selector, name)
        expect(rows).to.have.length(2)
        expect(rows.map(row => [row[0], row[1], Number(row[2].replace(',', '.'))]))
          .to.have.deep.members([['10.03.2025', name, 0.5], ['12.03.2025', name, 1]])
        return visible(selector)
      })
      const target = '.js-outbound-interface[data-interface-id="' + destination._id + '"]'
      expect(enabled(target, pane).textContent.trim()).to.equal(destination.description)
      expect(requests).to.deep.equal([])
      const toast = document.querySelector('.toast')
      for (const [index, response] of feedback.entries()) {
        await waitFor(() => expect(toast.matches('.show, .showing')).to.equal(false))
        let acknowledgement
        const onShown = () => { acknowledgement = toast.querySelector('.toast-body')?.textContent.trim() }
        toast.addEventListener('shown.bs.toast', onShown, { once: true })
        try {
          enabled(target, pane).click()
          await waitFor(() => expect(acknowledgement).to.equal(response))
        } finally {
          toast.removeEventListener('shown.bs.toast', onShown)
        }
        expect(requests).to.have.length(index + 1)
        const { _id, data } = requests[index]
        expect(_id).to.equal(destination._id)
        expect(data).to.have.length(2)
        for (const row of data) expect(row).to.have.all.keys('date', 'projectId', 'totalHours')
        expect(data.map(row => [row.date.toISOString().slice(0, 10), row.projectId, row.totalHours]))
          .to.have.deep.members([['2025-03-10', name, 0.5], ['2025-03-12', name, 1]])
      }
      expect(requests[1]).to.deep.equal(requests[0])
    } finally {
      Meteor.call = original
      if (projectId) await cleanupProjectFixture(projectId)
      await configureResourceColumn(previous)
      await resetTimePreferences()
    }
  })

  it('reflects hidden and visible resource columns in daily and period downloads', async function () {
    const previous = getGlobalSetting('showResourceInDetails')
    try {
      await setTimePreferences('h', 2, 0)
      await configureResourceColumn(false)
      const { name, projectId } = await fixture()
      FlowRouter.go('timecards', { projectId }, { activeTab: 'daily-tab', period: 'custom' })
      await waitFor(() => {
        const rows = reportRows('#daily.active.show', name)
        expect(rows).to.have.length(2)
        expect(rows.every(row => row.length === 3)).to.equal(true)
      })
      await verifyExports('#daily', [t('globals.date'), t('globals.project'), getUserTimeUnitVerbose()], [
        ['10.03.2025', name, '3.75'], ['12.03.2025', name, '7.5'],
      ])

      await configureResourceColumn(true)
      FlowRouter.go('profile')
      await waitFor(() => visible('#avatarColor'))
      await reopenAfterReportFailure(projectId, 'time-period-tab', 'custom', 'getTotalHoursForPeriod', '#time-period')
      const person = Meteor.user().profile.name
      await waitFor(() => {
        const rows = reportRows('#time-period.active.show', name)
        expect(rows).to.have.length(1)
        expect(rows[0]).to.have.length(3)
        expect(rows[0]).to.include(person)
        expect(Number(rows[0].at(-1).replace(',', '.'))).to.equal(11.25)
      })
      await verifyExports('#time-period', [t('globals.project'), t('globals.resource'), getUserTimeUnitVerbose()], [
        [name, person, '11.25'],
      ])
      await waitFor(() => enabled('#detailed-tab')).then(tab => tab.click())
      await waitFor(() => visible('#detailed.active.show .datatable'))
    } finally {
      await configureResourceColumn(previous)
      await resetTimePreferences()
    }
  })

  it('exports only the custom period total in days without a resource column', async function () {
    expect(Meteor.isAppTest).to.equal(true)
    expect(location.origin).to.equal('http://127.0.0.1:3110')
    const previous = getGlobalSetting('showResourceInDetails')
    const original = Meteor.call
    const target = { _id: 'local-period-' + Random.id(), description: 'Local period total', faIcon: 'fa-table' }
    const responses = ['Local period handoff unavailable', 'Local period handoff complete']
    const requests = []
    Meteor.call = function (method, ...args) {
      if (method === 'outboundinterfaces.get') {
        queueMicrotask(() => args.at(-1)(null, [target]))
        return
      }
      if (method === 'outboundinterfaces.run') {
        const index = requests.push(args[0]) - 1
        queueMicrotask(() => args.at(-1)(index === 0 ? responses[0] : null, index === 1 ? responses[1] : undefined))
        return
      }
      return original.call(this, method, ...args)
    }
    try {
      await setTimePreferences('d', 2, 0)
      await configureResourceColumn(false)
      const { name, projectId } = await fixture()
      FlowRouter.go('timecards', { projectId }, { activeTab: 'time-period-tab', period: 'custom' })
      await waitFor(() => {
        const rows = reportRows('#time-period.active.show', name)
        expect(rows).to.have.length(1)
        expect(rows[0]).to.have.length(2)
        expect(Number(rows[0][1].replace(',', '.'))).to.equal(1.5)
      })
      await verifyExports('#time-period', [t('globals.project'), getUserTimeUnitVerbose()], [[name, '1.5']])
      const selector = '#time-period .js-outbound-interface[data-interface-id="' + target._id + '"]'
      await waitFor(() => expect(enabled(selector).textContent.trim()).to.equal(target.description))
      expect(requests).to.deep.equal([])
      const toast = document.querySelector('.toast')
      for (const [index, response] of responses.entries()) {
        await waitFor(() => expect(toast.matches('.show, .showing')).to.equal(false))
        let feedback
        const onShown = () => { feedback = toast.querySelector('.toast-body')?.textContent.trim() }
        toast.addEventListener('shown.bs.toast', onShown, { once: true })
        try {
          enabled(selector).click()
          await waitFor(() => expect(feedback).to.equal(response))
        } finally {
          toast.removeEventListener('shown.bs.toast', onShown)
        }
        expect(requests).to.have.length(index + 1)
        expect(requests[index]).to.deep.equal({
          _id: target._id, data: [{ projectId: name, totalHours: 1.5 }],
        })
      }
      await waitFor(() => enabled('#detailed-tab')).then(tab => tab.click())
      await waitFor(() => visible('#detailed.active.show .datatable'))
    } finally {
      Meteor.call = original
      await configureResourceColumn(previous)
      await resetTimePreferences()
    }
  })
}
