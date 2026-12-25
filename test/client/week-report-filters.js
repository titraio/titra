import { expect } from 'chai'
import { FlowRouter } from 'meteor/ostrio:flow-router-extra'
import { Meteor } from 'meteor/meteor'
import { Random } from 'meteor/random'
import Projects from '../../imports/api/projects/projects.js'
import { t } from '../../imports/utils/i18n.js'
import { cleanupProjectFixture, createProject, enabled, fill, visible, waitFor } from './browser-helpers.js'
import { resetTimePreferences, setTimePreferences } from './project-configuration-workflows.js'

const table = '#datatable-container'

function reportContains(known, expected) {
  const values = [...visible(table).querySelectorAll('.dt-scrollable .dt-row')]
    .map(row => [...row.querySelectorAll('.dt-cell__content')].map(cell => cell.textContent.trim()))
  expect(known.filter(task => values.some(row => row.includes(task)))).to.deep.equal(expected)
}

function choose(id, ...values) {
  const field = document.getElementById(id)
  expect(field).to.be.an.instanceof(HTMLSelectElement)
  for (const value of values) expect([...field.options].map(option => option.value)).to.include(value)
  for (const option of field.options) option.selected = values.includes(option.value)
  field.dispatchEvent(new Event('change', { bubbles: true }))
}

async function makeCustomerProject(name, customer) {
  const projectId = await createProject(name)
  const form = visible('#editProjectForm')
  fill('#customer', customer, form)
  enabled('#save', form).click()
  await waitFor(() => expect(Projects.findOne(projectId)?.customer).to.equal(customer))
  return projectId
}

async function book(projectId, task, day, hours) {
  await Meteor.callAsync('insertTimeCard', {
    projectId, task, hours, user: Meteor.userId(), date: new Date(day + 'T00:00:00Z'),
  })
}

export function weeklyReadRecoveryCases() {
  it('recovers weekly totals and task rows after temporary read failures without creating bookings', async function () {
    const suffix = Random.id()
    const projectId = await createProject('Week read recovery ' + suffix)
    const task = 'Existing weekly activity ' + suffix
    const target = '[data-project-id="' + projectId + '"]'
    const toggle = `.js-collapse[data-bs-target='${target}']`
    // Use the current year so this read-retry case is independent of the
    // separate historical-week date parsing problem.
    const monday = new Date(Date.UTC(new Date().getUTCFullYear(), 2, 8))
    monday.setUTCDate(monday.getUTCDate() + (8 - monday.getUTCDay()) % 7)
    const shifted = days => new Date(monday.getTime() + days * 86400000).toISOString().slice(0, 10)
    const selectedWeek = shifted(0)
    const precedingWeek = shifted(-7)
    const label = iso => iso.slice(8, 10) + '.' + iso.slice(5, 7)
    await book(projectId, task, selectedWeek, 1.25)
    await book(projectId, task, shifted(2), 2)
    FlowRouter.go('tracktime', { projectId }, { view: 'd' })
    await waitFor(() => enabled('.js-week')).then(button => button.click())
    const week = await waitFor(() => {
      const current = visible(toggle).closest('.tab-borders')
      expect(current.querySelectorAll('thead th')).to.have.length(9)
      return current
    })
    FlowRouter.setQueryParams({ date: precedingWeek })
    await waitFor(() => expect(week.querySelector('thead').textContent).to.include(label(precedingWeek)))
    const originalCall = Meteor.call
    const originalAsync = Meteor.callAsync
    const aggregateFailures = new Set()
    const rowFailures = []
    let phase = 'initial load'
    let rejectAggregate = true
    let rejectRow = true
    const isSelectedWeek = args => args[0]?.startDate instanceof Date
      && args[0].startDate.toISOString().slice(0, 10) === selectedWeek
    const temporary = new Meteor.Error('local-week-read-fixture', 'Simulated temporary weekly read failure')
    Meteor.callAsync = function rejectSelectedWeekTotal(method, ...args) {
      if (rejectAggregate && ['getWeekTotal', 'getTotalForWeekPerDay'].includes(method) && isSelectedWeek(args)) {
        aggregateFailures.add(method)
        return Promise.reject(temporary)
      }
      return originalAsync.call(this, method, ...args)
    }
    Meteor.call = function rejectSelectedWeekRows(method, ...args) {
      if (rejectRow && method === 'userTimeCardsForPeriodByProjectByTask'
          && args[0]?.projectId === projectId && isSelectedWeek(args) && typeof args.at(-1) === 'function') {
        const requestedPhase = phase
        queueMicrotask(() => {
          args.at(-1)(temporary)
          rowFailures.push(requestedPhase)
        })
        return
      }
      return originalCall.call(this, method, ...args)
    }
    try {
      FlowRouter.setQueryParams({ date: selectedWeek })
      await waitFor(() => {
        expect(week.querySelector('thead').textContent).to.include(label(selectedWeek))
        expect([...aggregateFailures].sort()).to.deep.equal(['getTotalForWeekPerDay', 'getWeekTotal'])
        expect(rowFailures).to.include('initial load')
      })
      rejectAggregate = false
      phase = 'expand project'
      enabled(toggle, week).click()
      const body = await waitFor(() => {
        expect(rowFailures).to.include('expand project')
        return visible('tbody.show' + target, week)
      })
      expect(body.textContent).not.to.include(task)
      phase = 'new unsaved row'
      enabled('.js-newline', body).click()
      await waitFor(() => {
        expect(rowFailures).to.include('new unsaved row')
        expect(visible('.js-tasksearch-input', body).value).to.equal('')
      })
      rejectRow = false
      // A normal week change retries all reads. Only persisted hours should appear.
      FlowRouter.setQueryParams({ date: precedingWeek })
      await waitFor(() => expect(week.querySelector('thead').textContent).to.include(label(precedingWeek)))
      await new Promise(resolve => setTimeout(resolve, 1100))
      FlowRouter.setQueryParams({ date: selectedWeek })
      await waitFor(() => {
        expect(week.querySelector('thead').textContent).to.include(label(selectedWeek))
        const row = body.querySelector('.js-delete-task[data-task="' + task + '"]')?.closest('tr')
        expect(row).to.be.an.instanceof(HTMLTableRowElement)
        const hours = [...row.querySelectorAll('.js-hours')].map(input => Number(input.value))
        expect(hours[0]).to.equal(1.25)
        expect(hours[2]).to.equal(2)
        expect(hours.reduce((sum, value) => sum + value, 0)).to.equal(3.25)
        expect(week.querySelector('tfoot').textContent).to.match(/3[.,]25/)
      })
      const ids = await originalAsync.call(Meteor, 'titra-test:fixtureTimecardIds', projectId)
      expect(ids).to.have.length(2)
    } finally {
      Meteor.call = originalCall
      Meteor.callAsync = originalAsync
      FlowRouter.go('timecards', { projectId }, { activeTab: 'detailed-tab', period: 'all' })
    }
    await waitFor(() => {
      const rows = [...visible(table).querySelectorAll('.dt-scrollable .dt-row')]
      expect(rows).to.have.length(2)
      expect(rows.every(row => row.textContent.includes(task))).to.equal(true)
    })
    await cleanupProjectFixture(projectId)
  })

}

export function weekReportCases() {
  it('rejects a weekly row with no task and retries deletion only in the selected week', async function () {
    const suffix = Random.id()
    const projectId = await createProject('Week validation ' + suffix)
    const validTask = 'Weekly reserved ' + suffix
    await book(projectId, validTask, '2025-03-10', 1.25)
    await book(projectId, validTask, '2025-03-12', 2)
    await book(projectId, validTask, '2025-03-17', 3)
    FlowRouter.go('tracktime', { projectId }, { view: 'd' })
    await waitFor(() => enabled('.js-week')).then(button => button.click())
    const target = '[data-project-id="' + projectId + '"]'
    const toggle = `.js-collapse[data-bs-target='${target}']`
    const week = await waitFor(() => {
      const current = visible(toggle).closest('.tab-borders')
      expect(current.querySelectorAll('thead th')).to.have.length(9)
      return current
    })
    FlowRouter.setQueryParams({ date: '2025-03-03' })
    await waitFor(() => expect(week.querySelector('thead').textContent).to.match(/03\.03/))
    FlowRouter.setQueryParams({ date: '2025-03-10' })
    await waitFor(() => expect(week.querySelector('thead').textContent).to.match(/10\.03/))
    enabled(toggle, week).click()
    const body = await waitFor(() => visible('tbody.show' + target, week))
    const action = () => enabled('.js-delete-task[data-task="' + validTask + '"]', body)
    await waitFor(() => action())
    enabled('.js-newline', body).click()
    const row = await waitFor(() => {
      const current = visible('.js-tasksearch-input', body).closest('tr')
      visible('.js-hours[data-week-day="1"]', current)
      return current
    })
    fill('.js-hours[data-week-day="1"]', '4.5', row)
    const toast = document.querySelector('.toast')
    expect(toast).to.be.an.instanceof(HTMLElement)
    await waitFor(() => expect(toast.matches('.show, .showing')).to.equal(false))
    let acknowledgement
    const onShow = () => { acknowledgement = toast.querySelector('.toast-body')?.textContent.trim() }
    toast.addEventListener('show.bs.toast', onShow)
    try {
      enabled('.js-save', week).click()
      await waitFor(() => {
        expect(acknowledgement).to.equal(t('notifications.enter_task'))
        expect(visible('.js-hours[data-week-day="1"]', row).value).to.equal('4.5')
      })
    } finally {
      toast.removeEventListener('show.bs.toast', onShow)
    }
    const confirm = window.confirm
    const originalCall = Meteor.call
    const attempted = []
    let rejectionReceived = false
    const persistedHours = async () => {
      const groups = await Meteor.callAsync('userTimeCardsForPeriodByProjectByTask', {
        projectId, startDate: new Date('2025-03-10T00:00:00Z'), endDate: new Date('2025-03-16T23:59:59Z'),
      })
      return groups.flatMap(group => group.entries).filter(entry => entry.task === validTask)
        .map(entry => entry.hours).sort((a, b) => a - b)
    }
    Meteor.call = function rejectFirstWeekDeletion(method, ...args) {
      if (method === 'deleteTimeCardsForWeek' && args[0]?.projectId === projectId && args[0]?.task === validTask) {
        attempted.push(args[0])
        if (attempted.length === 1) {
          queueMicrotask(() => {
            args.at(-1)(new Meteor.Error('local-week-delete-fixture', 'Simulated weekly deletion failure'))
            rejectionReceived = true
          })
          return
        }
      }
      return originalCall.call(this, method, ...args)
    }
    try {
      expect(await persistedHours()).to.deep.equal([1.25, 2])
      window.confirm = () => false
      action().click()
      expect(attempted).to.have.length(0)
      expect(await persistedHours()).to.deep.equal([1.25, 2])
      window.confirm = () => true
      action().click()
      await waitFor(() => {
        expect(rejectionReceived).to.equal(true)
        expect(attempted).to.have.length(1)
        action()
      })
      expect(await persistedHours()).to.deep.equal([1.25, 2])
      action().click()
      expect(attempted).to.have.length(2)
      expect(attempted[1]).to.deep.equal(attempted[0])
      await waitFor(() => {
        expect(visible('.toast.show .toast-body').textContent.trim()).to.equal(t('notifications.time_entry_deleted'))
      })
    } finally {
      window.confirm = confirm
      Meteor.call = originalCall
    }
    FlowRouter.go('timecards', { projectId }, { activeTab: 'detailed-tab', period: 'all' })
    await waitFor(() => {
      const rows = [...visible(table).querySelectorAll('.dt-scrollable .dt-row')]
      expect(rows).to.have.length(1)
      const values = [...rows[0].querySelectorAll('.dt-cell__content')].map(cell => cell.textContent.trim())
      expect(values).to.include(validTask)
      expect(values).to.include('17.03.2025')
      expect(values.some(cell => /^3(?:[.,]0+)?$/.test(cell))).to.equal(true)
    })
  })


  it('returns to the current week and retries weekly minutes and days without duplicate bookings', async function () {
    const suffix = Random.id()
    const projectId = await createProject('Week units ' + suffix)
    const minuteTask = 'Weekly minutes ' + suffix
    const dayTask = 'Weekly days ' + suffix
    const target = '[data-project-id="' + projectId + '"]'
    const toggle = `.js-collapse[data-bs-target='${target}']`
    const toast = document.querySelector('.toast')
    expect(toast, 'weekly acknowledgement container').to.be.an.instanceof(HTMLElement)

    try {
      for (const [unit, task, day, value] of [
        ['m', minuteTask, 0, '90'],
        ['d', dayTask, 2, '0.5'],
      ]) {
        await setTimePreferences(unit, 2, 0)
        FlowRouter.go('tracktime', { projectId }, { view: 'd' })
        await waitFor(() => enabled('.js-week')).then(button => button.click())
        const week = await waitFor(() => {
          const panel = visible(toggle).closest('.tab-borders')
          expect(panel.querySelectorAll('thead th')).to.have.length(9)
          return panel
        })
        FlowRouter.setQueryParams({ date: '2025-03-03' })
        await waitFor(() => expect(week.querySelector('thead').textContent).to.match(/03\.03/))
        if (unit === 'm') {
          const [, month, date] = new Date().toISOString().slice(0, 10).split('-')
          enabled('.js-today', week).click()
          await waitFor(() => {
            expect(FlowRouter.getQueryParam('date')).not.to.equal('2025-03-03')
            expect(visible('thead th.text-primary', week).textContent).to.include(date + '.' + month)
          })
        }
        FlowRouter.setQueryParams({ date: '2025-03-10' })
        await waitFor(() => expect(week.querySelector('thead').textContent).to.match(/10\.03/))
        if (!week.querySelector('tbody.show' + target)) enabled(toggle, week).click()
        const body = await waitFor(() => visible('tbody.show' + target, week))
        enabled('.js-newline', body).click()
        const row = await waitFor(() => visible('.js-tasksearch-input', body).closest('tr'))
        fill('.js-tasksearch-input', task, row)
        const selector = '.js-hours[data-week-day="' + day + '"]'
        await waitFor(() => visible(selector, row))
        fill(selector, value, row)
        const input = visible(selector, row)
        input.focus()
        await waitFor(() => expect(toast.matches('.show, .showing')).to.equal(false))
        let acknowledgement
        const onShown = () => { acknowledgement = toast.querySelector('.toast-body')?.textContent.trim() }
        toast.addEventListener('shown.bs.toast', onShown, { once: true })
        try {
          const submit = () => input.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', keyCode: 13, bubbles: true }))
          if (unit === 'm') {
            const originalCall = Meteor.call
            const refused = []
            Meteor.call = function (method, ...args) {
              if (method === 'upsertWeek' && args[0]?.some(entry => entry.projectId === projectId && entry.task === task)) {
                queueMicrotask(() => {
                  args.at(-1)(new Meteor.Error('fixture-temporary-failure', 'Temporary weekly booking failure'))
                  refused.push(args[0].find(entry => entry.task === task))
                })
                return
              }
              return originalCall.apply(this, [method, ...args])
            }
            try {
              submit()
              await waitFor(() => expect(refused).to.have.length(1))
              expect(refused[0].hours).to.equal(1.5)
              expect(refused[0].date.toISOString()).to.equal('2025-03-10T00:00:00.000Z')
              expect(visible('.js-tasksearch-input', row).value).to.equal(task)
              expect(visible(selector, row).value).to.equal(value)
              expect(acknowledgement).to.equal(undefined)
            } finally {
              Meteor.call = originalCall
            }
          }
          submit()
          await waitFor(() => expect(acknowledgement).to.equal(t('notifications.time_entry_updated')))
        } finally {
          toast.removeEventListener('shown.bs.toast', onShown)
        }
      }

      await resetTimePreferences()
      FlowRouter.go('timecards', { projectId }, { activeTab: 'detailed-tab', period: 'all' })
      await waitFor(() => {
        const rows = [...visible(table).querySelectorAll('.dt-scrollable .dt-row')]
          .map(row => [...row.querySelectorAll('.dt-cell__content')].map(cell => cell.textContent.trim()))
        expect(rows).to.have.length(2)
        for (const [task, date, hours] of [[minuteTask, '10.03.2025', /^1[.,]50*$/], [dayTask, '12.03.2025', /^3[.,]750*$/]]) {
          const row = rows.find(values => values.includes(task))
          expect(row, task).to.be.an('array')
          expect(row).to.include(date)
          expect(row.some(value => hours.test(value))).to.equal(true)
        }
      })
    } finally {
      if (Meteor.user()?.profile?.timeunit) await resetTimePreferences()
      await cleanupProjectFixture(projectId)
    }
  })

  it('selects and clears project filters through the visible multiple-selection controls', async function () {
    const suffix = Random.id()
    const firstName = 'Delivery ' + suffix
    const secondName = 'Support ' + suffix
    const tasks = ['First assignment ' + suffix, 'Second assignment ' + suffix]
    const allLabel = t('overview.all_projects')
    const previous = Meteor.user()?.profile
    const first = await createProject(firstName)
    let second
    const selected = () => [...document.querySelector('#projectselect').selectedOptions].map(option => option.value)
    const control = () => document.querySelector('#projectselect').closest('.form-floating')
    const chooseLabel = async label => {
      const current = await waitFor(() => {
        const parent = control()
        const choice = [...parent.querySelectorAll('.dropdown-menu label')].find(node => node.textContent.trim() === label)
        expect(choice, label + ' is an available option').to.be.an.instanceof(HTMLElement)
        return { parent, choice }
      })
      const menu = current.choice.closest('.dropdown-menu')
      if (!menu.getClientRects().length) visible('ul.form-control', current.parent).click()
      await waitFor(() => expect(current.choice.getClientRects().length).to.be.greaterThan(0))
      current.choice.closest('li').click()
    }

    try {
      second = await createProject(secondName)
      await book(first, tasks[0], '2024-02-13', 1.25)
      await book(second, tasks[1], '2024-02-13', 2.5)
      await Meteor.callAsync('setCustomPeriodDates', {
        customStartDate: new Date('2024-02-12T00:00:00Z'),
        customEndDate: new Date('2024-02-15T00:00:00Z'),
      })
      FlowRouter.go('timecards', { projectId: 'all' }, { activeTab: 'detailed-tab', period: 'custom' })
      const verify = async (projectIds, expectedTasks) => {
        await waitFor(() => {
          expect(selected()).to.have.members(projectIds)
          expect(FlowRouter.getParam('projectId').split(',')).to.have.members(projectIds)
          reportContains(tasks, expectedTasks)
        })
      }
      await verify(['all'], tasks)
      await chooseLabel(firstName)
      await verify([first], [tasks[0]])
      await chooseLabel(secondName)
      await verify([first, second], tasks)
      await chooseLabel(allLabel)
      await verify(['all'], tasks)
      // Exercise the last-chip reset separately with a report opened in a
      // single-project view, not a second immediate selection on the same table.
      FlowRouter.go('profile')
      await waitFor(() => visible('#avatarColor'))
      FlowRouter.go('timecards', { projectId: second }, { activeTab: 'detailed-tab', period: 'custom' })
      await verify([second], [tasks[1]])
      await waitFor(() => enabled('ul.form-control li .btn-close', control())).then(button => button.click())
      await verify(['all'], tasks)
    } finally {
      if (previous?.customStartDate instanceof Date && previous?.customEndDate instanceof Date) {
        const { customStartDate, customEndDate } = previous
        await Meteor.callAsync('setCustomPeriodDates', { customStartDate, customEndDate })
      }
      if (second) await cleanupProjectFixture(second)
      await cleanupProjectFixture(first)
    }
  })

  it('combines a customer and project filter and switches reporting years without mixing rows', async function () {
    const id = Random.id()
    const customer = 'Northern ' + id
    const otherCustomer = 'Southern ' + id
    const north = await makeCustomerProject('Delivery ' + id, customer)
    const south = await makeCustomerProject('Support ' + id, otherCustomer)
    const year = new Date().getUTCFullYear()
    const tasks = ['Prior work ' + id, 'Delivery work ' + id, 'Support work ' + id]
    await book(north, tasks[0], (year - 1) + '-06-10', 1)
    await book(north, tasks[1], year + '-01-10', 2)
    await book(south, tasks[2], year + '-01-10', 3)
    FlowRouter.go('timecards', { projectId: north + ',' + south }, { activeTab: 'detailed-tab', period: 'all' })
    await waitFor(() => reportContains(tasks, tasks))
    await waitFor(() => choose('projectselect', north))
    await waitFor(() => {
      expect(FlowRouter.getParam('projectId')).to.equal(north)
      reportContains(tasks, tasks.slice(0, 2))
    })
    await waitFor(() => choose('projectselect', 'all'))
    await waitFor(() => reportContains(tasks, tasks))
    await waitFor(() => choose('customerselect', customer))
    await waitFor(() => {
      expect(FlowRouter.getQueryParam('customer')).to.equal(customer)
      expect([...document.getElementById('projectselect').options].map(option => option.value))
        .to.include(north).and.not.include(south)
      reportContains(tasks, tasks.slice(0, 2))
    })
    const period = visible('#period')
    period.value = 'lastYear'
    period.dispatchEvent(new Event('change', { bubbles: true }))
    await waitFor(() => {
      expect(FlowRouter.getQueryParam('period')).to.equal('lastYear')
      reportContains(tasks, [tasks[0]])
    })
    period.value = 'currentYear'
    period.dispatchEvent(new Event('change', { bubbles: true }))
    await waitFor(() => {
      expect(FlowRouter.getQueryParam('period')).to.equal('currentYear')
      reportContains(tasks, [tasks[1]])
    })
    choose('customerselect', 'all')
    await waitFor(() => reportContains(tasks, tasks.slice(1)))
  })
}
