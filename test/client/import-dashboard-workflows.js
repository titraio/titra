import { expect } from 'chai'
import { FlowRouter } from 'meteor/ostrio:flow-router-extra'
import { Meteor } from 'meteor/meteor'
import { Random } from 'meteor/random'
import Projects from '../../imports/api/projects/projects.js'
import { t } from '../../imports/utils/i18n.js'
import { resetTimePreferences, setTimePreferences } from './project-configuration-workflows.js'
import { cleanupProjectFixture, createProject, enabled, fill, visible, waitFor } from './browser-helpers.js'

function uploadCsv(tab, name, content) {
  const input = tab.querySelector('#file-input')
  expect(input).to.be.an.instanceof(HTMLInputElement)
  const files = new DataTransfer()
  files.items.add(new File([content], name, { type: 'text/csv' }))
  input.files = files.files
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

export function importCases() {
  // Regression: a render frame can be delayed until after normal route navigation.
  it('does not initialize an old report table after leaving the report', async function () {
    const projectId = await createProject('Report lifecycle ' + Random.id())
    const originalFrame = window.requestAnimationFrame
    const pending = []
    const errors = []
    const record = event => errors.push(event.message)
    window.addEventListener('error', record)
    try {
      // Defer only the report's actual DataTable constructor callback; other
      // requestAnimationFrame callbacks continue normally. No errors are suppressed.
      window.requestAnimationFrame = function (callback) {
        const source = Function.prototype.toString.call(callback)
        if (source.includes('datatableConfig') && source.includes('templateInstance.datatable') && source.includes('new DataTable')) {
          pending.push(callback)
          return originalFrame.call(window, () => {})
        }
        return originalFrame.call(window, callback)
      }
      FlowRouter.go('timecards', { projectId }, { activeTab: 'detailed-tab', period: 'all' })
      const reportWrapper = await waitFor(() => {
        expect(pending.length).to.be.greaterThan(0)
        return visible('#detailed.active.show #datatable-container')
      })
      expect(reportWrapper.querySelector('.datatable')).to.equal(null)
      FlowRouter.go('editproject', { id: projectId })
      await waitFor(() => {
        visible('#editProjectForm #name')
        expect(reportWrapper.isConnected).to.equal(false)
        expect(document.querySelector('#datatable-container')).to.equal(null)
      })
      window.requestAnimationFrame = originalFrame
      const callbacks = pending.splice(0)
      for (const callback of callbacks) originalFrame.call(window, callback)
      await new Promise(resolve => originalFrame.call(window, () => originalFrame.call(window, resolve)))
      expect(errors).to.deep.equal([])
      await waitFor(() => visible('#project-access-rights-table .datatable'))
      const task = 'Report reopened ' + Random.id()
      await Meteor.callAsync('insertTimeCard', {
        projectId, task, hours: 1.25, date: new Date('2025-03-10T00:00:00Z'), user: Meteor.userId(),
      })
      FlowRouter.go('timecards', { projectId }, { activeTab: 'detailed-tab', period: 'all' })
      await waitFor(() => {
        const wrapper = visible('#detailed.active.show #datatable-container')
        expect(wrapper.querySelectorAll('.datatable')).to.have.length(1)
        const rows = [...wrapper.querySelectorAll('.dt-scrollable .dt-row')]
        expect(rows).to.have.length(1)
        const values = [...rows[0].querySelectorAll('.dt-cell__content')].map(cell => cell.textContent.trim())
        expect(values).to.include(task)
        expect(values.some(value => /^1[.,]250*$/.test(value))).to.equal(true)
      })
    } finally {
      window.requestAnimationFrame = originalFrame
      window.removeEventListener('error', record)
      FlowRouter.go('profile')
      await waitFor(() => visible('#avatarColor'))
      await cleanupProjectFixture(projectId)
    }
  })

  it('reports an empty CSV file selection and does not import an unsubmitted preview', async function () {
    const projectId = await createProject('Unsubmitted CSV ' + Random.id())
    enabled('#importCSV-tab').click()
    const tab = await waitFor(() => visible('#importCSV.active.show'))
    try {
      const file = tab.querySelector('#file-input')
      file.dispatchEvent(new Event('change', { bubbles: true }))
      await waitFor(() => {
        expect(visible('.alert-danger', tab).textContent).to.include(t('project.importCSV.noFileSelected'))
        expect(tab.querySelector('#import-data-button')).to.equal(null)
      })
      uploadCsv(tab, 'headers-only.csv', 'task,date,hours\n')
      await waitFor(() => {
        expect(tab.textContent).to.include('headers-only.csv')
        expect(tab.querySelector('#import-data-button')).to.equal(null)
        expect(tab.querySelector('#data-table-container')).to.equal(null)
      })
      // Header-only input has no importable rows; leaving it must not write.
      // The next visit can accept a real CSV.
      FlowRouter.go('timecards', { projectId }, { activeTab: 'detailed-tab', period: 'all' })
      await waitFor(() => {
        expect(visible('#detailed .js-export-csv').disabled).to.equal(true)
        expect(document.querySelectorAll('#datatable-container .dt-scrollable .dt-row')).to.have.length(0)
      })
      FlowRouter.go('editproject', { id: projectId })
      await waitFor(() => enabled('#importCSV-tab')).then(button => button.click())
      const reopened = await waitFor(() => visible('#importCSV.active.show'))
      expect(reopened.querySelector('#import-data-button')).to.equal(null)
      const task = 'Preview only ' + Random.id()
      uploadCsv(reopened, 'unsubmitted.csv', 'task,date,hours\n' + task + ',2025-03-10,2.25')
      await waitFor(() => {
        expect(visible('#data-table-container .datatable', reopened).textContent).to.include(task)
        expect(reopened.querySelector('.alert-danger')).to.equal(null)
      })
      FlowRouter.go('timecards', { projectId }, { activeTab: 'detailed-tab', period: 'all' })
      await waitFor(() => {
        expect(visible('#detailed .js-export-csv').disabled).to.equal(true)
        expect(document.querySelectorAll('#datatable-container .dt-scrollable .dt-row')).to.have.length(0)
      })
    } finally {
      FlowRouter.go('profile')
      await waitFor(() => visible('#avatarColor'))
    }
  })

  it('recovers from a browser CSV read error without silently importing any rows', async function () {
    const suffix = Random.id()
    const projectId = await createProject('CSV read recovery ' + suffix)
    const unreadable = 'unreadable-' + suffix + '.csv'
    const rejectedTask = 'Unreadable row ' + suffix
    const acceptedTask = 'Replacement row ' + suffix
    const originalRead = FileReader.prototype.readAsText
    let simulatedReads = 0
    FileReader.prototype.readAsText = function (file, ...options) {
      if (file.name === unreadable) {
        simulatedReads += 1
        queueMicrotask(() => this.dispatchEvent(new ProgressEvent('error')))
        return
      }
      return originalRead.call(this, file, ...options)
    }
    try {
      enabled('#importCSV-tab').click()
      const tab = await waitFor(() => visible('#importCSV.active.show'))
      uploadCsv(tab, unreadable, 'task,date,hours\n' + rejectedTask + ',2025-03-10,9')
      await waitFor(() => {
        expect(visible('.alert-danger', tab).textContent).to.include(t('project.importCSV.fileReadFailed'))
        expect(tab.querySelector('#data-table-container')).to.equal(null)
        expect(tab.querySelector('#import-data-button')).to.equal(null)
      })
      expect(simulatedReads).to.equal(1)
      enabled('#remove-file-button', tab).click()
      await waitFor(() => expect(tab.querySelector('.alert-danger')).to.equal(null))

      uploadCsv(tab, 'replacement.csv', 'task,date,hours\n' + acceptedTask + ',2025-03-10,1.25')
      await waitFor(() => {
        const preview = visible('#data-table-container .datatable', tab)
        expect(preview.textContent).to.include(acceptedTask)
        expect(preview.textContent).not.to.include(rejectedTask)
        enabled('#import-data-button', tab)
      })
      enabled('#import-data-button', tab).click()
      await waitFor(() => visible('.alert-success', tab))
      FlowRouter.go('timecards', { projectId }, { activeTab: 'detailed-tab', period: 'all' })
      await waitFor(() => {
        const rows = [...visible('#datatable-container').querySelectorAll('.dt-scrollable .dt-row')]
        expect(rows).to.have.length(1)
        const columns = [...rows[0].querySelectorAll('.dt-cell__content')].map(cell => cell.textContent.trim())
        expect(columns).to.include(acceptedTask)
        expect(columns.some(value => /^1[.,]250*$/.test(value))).to.equal(true)
      })
    } finally {
      FileReader.prototype.readAsText = originalRead
      FlowRouter.go('profile')
      await waitFor(() => visible('#avatarColor'))
      await cleanupProjectFixture(projectId)
    }
  })

  it('rejects invalid CSV rows, previews a valid file and records its entries in the report', async function () {
    const projectId = await createProject('CSV import ' + Random.id())
    enabled('#importCSV-tab').click()
    const tab = await waitFor(() => visible('#importCSV.active.show'))
    const header = 'task,date,hours\n'
    const invalidFiles = [
      ['name,date,hours\nPlanning,2025-03-10,1', 'invalidHeader'],
      [header + 'Planning,2025-03-10', 'invalidDataFormat'],
      [header + 'Planning,10.03.2025,1', 'invalidDateFormat'],
      [header + 'Planning,2025-03-10,-1', 'invalidHours'],
    ]
    for (const [content, error] of invalidFiles) {
      uploadCsv(tab, 'invalid-' + error + '.csv', content)
      await waitFor(() => {
        expect(visible('.alert-danger', tab).textContent).to.contain(t('project.importCSV.' + error))
        expect(tab.querySelector('#import-data-button')).to.equal(null)
      })
      enabled('#remove-file-button', tab).click()
      await waitFor(() => expect(tab.querySelector('.alert-danger')).to.equal(null))
    }

    uploadCsv(tab, 'bookings.csv', ' Task , Date , Hours \r\nAnalysis,2025-03-10,1.25\r\n' +
      'Implementation,2025-03-11T00:00:00.000Z,2.5\r\n')
    await waitFor(() => {
      const rows = [...visible('#data-table-container .datatable', tab).querySelectorAll('.dt-scrollable .dt-row')]
      expect(rows).to.have.length(2)
      expect(rows[0].textContent).to.contain('2025-03-10')
      expect(rows[0].textContent).to.contain('1.25')
      expect(rows[1].textContent).to.contain('Implementation')
      expect(rows[1].textContent).to.contain('2.5')
    })
    enabled('#import-data-button', tab).click()
    await waitFor(() => visible('.alert-success', tab))

    FlowRouter.go('timecards', { projectId }, { activeTab: 'detailed-tab', period: 'all' })
    await waitFor(() => {
      const rows = [...visible('#datatable-container').querySelectorAll('.dt-scrollable .dt-row')]
        .map(row => [...row.querySelectorAll('.dt-cell__content')].map(cell => cell.textContent.trim()))
      expect(rows).to.have.length(2)
      expect(rows.find(row => row.includes('Analysis')).some(value => /^1[.,]250*$/.test(value))).to.equal(true)
      expect(rows.find(row => row.includes('Implementation')).some(value => /^2[.,]50*$/.test(value))).to.equal(true)
    })
  })
  it('keeps a valid CSV preview after a temporary import failure and saves exactly once on retry', async function () {
    const suffix = Random.id()
    const projectId = await createProject('CSV retry ' + suffix)
    const task = 'Retry booking ' + suffix
    const temporaryError = 'Temporary import failure ' + suffix
    const original = Meteor.call
    const attempts = []
    let fail
    Meteor.call = function (method, ...args) {
      if (method === 'bulkInsertTimecards' && args[0]?.timecards?.some(entry => entry.task === task)) {
        attempts.push(args[0].timecards)
        if (attempts.length === 1) {
          fail = () => args.at(-1)(new Error(temporaryError))
          return
        }
      }
      return original.call(this, method, ...args)
    }
    try {
      enabled('#importCSV-tab').click()
      const tab = await waitFor(() => visible('#importCSV.active.show'))
      uploadCsv(tab, 'retry-booking.csv', 'task,date,hours\n' + task + ',2025-03-10,1.75')
      await waitFor(() => expect(visible('#data-table-container .datatable', tab).textContent).to.include(task))
      enabled('#import-data-button', tab).click()
      await waitFor(() => {
        expect(attempts).to.have.length(1)
        expect(tab.querySelector('#import-data-button')).to.equal(null)
        expect(tab.textContent).to.include(t('project.importCSV.importing'))
      })
      expect(attempts[0]).to.deep.equal([{
        task, projectId, date: new Date('2025-03-10T00:00:00Z'), hours: 1.75,
      }])
      fail()
      await waitFor(() => {
        expect(visible('.alert-danger', tab).textContent).to.include(temporaryError)
        expect(visible('#data-table-container .datatable', tab).textContent).to.include(task)
        enabled('#import-data-button', tab)
      })
      expect(tab.querySelector('.alert-success')).to.equal(null)

      enabled('#import-data-button', tab).click()
      await waitFor(() => visible('.alert-success', tab))
      expect(attempts).to.have.length(2)
      expect(attempts[1]).to.deep.equal(attempts[0])
      expect(tab.querySelector('.alert-danger')).to.equal(null)
      FlowRouter.go('timecards', { projectId }, { activeTab: 'detailed-tab', period: 'all' })
      await waitFor(() => {
        const rows = [...visible('#datatable-container').querySelectorAll('.dt-scrollable .dt-row')]
        expect(rows).to.have.length(1)
        const columns = [...rows[0].querySelectorAll('.dt-cell__content')].map(cell => cell.textContent.trim())
        expect(columns).to.include(task)
        expect(columns.some(value => /^1[.,]750*$/.test(value))).to.equal(true)
      })
    } finally {
      Meteor.call = original
      FlowRouter.go('profile')
      await waitFor(() => visible('#avatarColor'))
      await cleanupProjectFixture(projectId)
    }
  })

}

async function projectForCustomer(name, customer) {
  const projectId = await createProject(name)
  fill('#editProjectForm #customer', customer)
  // Wait for this customer save's own acknowledgement, not any visible toast.
  const toast = document.querySelector('.toast')
  expect(toast, 'project acknowledgement container').to.be.an.instanceof(HTMLElement)
  await waitFor(() => expect(toast.matches('.show, .showing')).to.equal(false))
  let message
  const onShow = () => { message = toast.querySelector('.toast-body')?.textContent.trim() }
  toast.addEventListener('show.bs.toast', onShow)
  try {
    enabled('#editProjectForm #save').click()
    await waitFor(() => {
      expect(message).to.equal(t('notifications.project_update_success'))
      expect(Projects.findOne(projectId)?.customer).to.equal(customer)
    })
  } finally {
    toast.removeEventListener('show.bs.toast', onShow)
  }
  return projectId
}

function createDashboard(projectId, slug, options) {
  return Meteor.callAsync('addDashboard', { projectId, timePeriod: 'all', slug, ...options })
}

function toggleFilter(tab, checkClass, value) {
  const input = tab.querySelector('.' + checkClass + '[value="' + value + '"]')
  expect(input).to.be.an.instanceof(HTMLInputElement)
  const dropdown = input.closest('.dropdown')
  if (!dropdown.querySelector('.dropdown-menu.show')) enabled('.dropdown-toggle', dropdown).click()
  enabled('.' + checkClass + '[value="' + value + '"]', dropdown).click()
}

export function dashboardCases() {

  it('keeps the saved dashboard units and shows converted entries, totals and chart tooltips', async function () {
    const id = Random.id().toLowerCase()
    const today = new Date()
    const when = monthOffset => new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + monthOffset, 1))
    const project = 'Dashboard units ' + id
    const projectId = await createProject(project)
    const shown = 'Selected working time ' + id
    const other = 'Other month ' + id
    const daysSlug = 'days-' + id
    const minutesSlug = 'minutes-' + id
    const hoursSlug = 'hours-' + id
    const sameDay = 'Second task that day ' + id
    try {
      await Meteor.callAsync('insertTimeCard', {
        projectId, task: shown, hours: 3.75, user: Meteor.userId(), date: when(-1),
      })
      await Meteor.callAsync('insertTimeCard', {
        projectId, task: other, hours: 1.25, user: Meteor.userId(), date: when(0),
      })
      await Meteor.callAsync('insertTimeCard', {
        projectId, task: sameDay, hours: 0.5, user: Meteor.userId(), date: when(0),
      })
      await setTimePreferences('d', 2, 0)
      await createDashboard(projectId, daysSlug, { timePeriod: 'lastMonth' })
      await setTimePreferences('m', 2, 0)
      await createDashboard(projectId, minutesSlug, { timePeriod: 'currentMonth' })
      await setTimePreferences('h', 2, 0)

      await createDashboard(projectId, hoursSlug, { timePeriod: 'lastMonth' })

      for (const [slug, unit, period, entries, amount] of [
        [daysSlug, 'day', 'lastMonth', [[shown, 0.5]], 0.5],
        [minutesSlug, 'minute', 'currentMonth', [[other, 75], [sameDay, 30]], 105],
        [hoursSlug, 'hour', 'lastMonth', [[shown, 3.75]], 3.75],
      ]) {
        // Enter each share from a fresh dashboard view, as when opening a customer link.
        FlowRouter.go('settings')
        await waitFor(() => {
          visible('#timeunit')
          expect(document.querySelector('.js-linechart-container')).to.equal(null)
        })
        FlowRouter.go('dashboard', { _id: slug })
        await waitFor(() => {
          expect([...document.querySelectorAll('h4')].some(title => title.textContent.trim() === project)).to.equal(true)
          const header = [...document.querySelectorAll('h5')].find(item => item.textContent.startsWith('Period :'))
          expect(header?.textContent.trim()).to.equal('Period : ' + t('period.' + period))
          const rows = [...visible('.list-group:has(.list-group-item)').querySelectorAll('.list-group-item')]
          expect(rows).to.have.length(2 + entries.length)
          const unitLabel = t('globals.' + unit + '_plural')
          const value = row => row.lastElementChild.lastElementChild.textContent.trim()
          expect(value(rows[0])).to.equal(unitLabel)
          for (const [task, hours] of entries) {
            const row = rows.slice(1, -1).find(item => item.textContent.includes(task))
            expect(row, task).to.be.an.instanceof(HTMLElement)
            expect(Number(value(row).replace(',', '.'))).to.equal(hours)
          }
          expect(Number(value(rows.at(-1)).replace(',', '.'))).to.equal(amount)

          const chart = visible('.js-linechart-container')
          const line = visible('svg', chart)
          const bars = [...line.querySelectorAll('rect[data-point-index], path.bar[data-point-index]')]
          expect(bars, 'one bar groups entries on the same day').to.have.length(1)
          const bounds = bars[0].getBoundingClientRect()
          bars[0].dispatchEvent(new MouseEvent('mousemove', {
            bubbles: true,
            clientX: bounds.x + bounds.width / 2,
            clientY: line.getBoundingClientRect().y + 55,
          }))
          const tooltip = visible('.graph-svg-tip', chart)
          expect(tooltip.style.opacity).not.to.equal('0')
          expect(tooltip.textContent.replace(/\s+/g, ' ')).to.include(amount.toFixed(2) + ' ' + unitLabel)
        })
      }
    } finally {
      await resetTimePreferences()
    }
  })

  it('filters the administration dashboard list by customer and project and clears filters', async function () {
    expect(Meteor.isAppTest).to.equal(true)
    expect(location.origin).to.equal('http://127.0.0.1:3110')
    const id = Random.id().toLowerCase()
    const customer = 'Partner ' + id
    const otherCustomer = 'Client ' + id
    const first = await projectForCustomer('Delivery ' + id, customer)
    const second = await projectForCustomer('Support ' + id, customer)
    const third = await projectForCustomer('Consulting ' + id, otherCustomer)
    const slugs = ['delivery-' + id, 'support-' + id, 'consulting-' + id]
    for (const [index, projectId] of [first, second, third].entries()) {
      await createDashboard(projectId, slugs[index], { timePeriod: 'currentWeek' })
    }
    FlowRouter.go('administration', {}, { activeTab: 'dashboards-tab' })
    const tab = await waitFor(() => visible('#customerdashboards.active.show'))
    const link = slug => tab.querySelector('tbody a[href$="/dashboard/' + slug + '"]')
    const matches = slugsPresent => {
      expect(slugs.filter(slug => link(slug))).to.deep.equal(slugsPresent)
    }
    await waitFor(() => {
      matches(slugs)
      expect(link(slugs[2]).closest('tr').cells[3].textContent.trim()).to.equal(otherCustomer)
    })
    toggleFilter(tab, 'js-customer-checkbox', customer)
    await waitFor(() => matches(slugs.slice(0, 2)))
    toggleFilter(tab, 'js-project-checkbox', second)
    await waitFor(() => matches([slugs[1]]))
    toggleFilter(tab, 'js-customer-checkbox', customer)
    await waitFor(() => matches(slugs))
    toggleFilter(tab, 'js-customer-checkbox', otherCustomer)
    await waitFor(() => matches([slugs[2]]))
    enabled('.js-clear-filters', tab).click()
    await waitFor(() => matches(slugs))
  })

  it('keeps the admin dashboard list usable for historical dashboards without a period', async function () {
    expect(Meteor.isAppTest).to.equal(true)
    expect(location.origin).to.equal('http://127.0.0.1:3110')
    const projectId = await createProject('Historical dashboard ' + Random.id())
    const legacy = await createDashboard(projectId, undefined, { timePeriod: 'currentMonth' })
    const current = await createDashboard(projectId, undefined, { timePeriod: 'currentMonth' })
    try {
      expect(await Meteor.callAsync('titra-test:legacyDashboardPeriod', { projectId, dashboardId: legacy })).to.equal(1)
      FlowRouter.go('administration', {}, { activeTab: 'dashboards-tab' })
      const tab = await waitFor(() => visible('#customerdashboards.active.show'))
      const link = id => 'tbody a[href$="/dashboard/' + id + '"]'
      await waitFor(() => {
        expect(visible(link(legacy), tab).closest('tr').cells[4].textContent.trim()).to.equal('N/A')
        expect(visible(link(current), tab).closest('tr').cells[4].textContent.trim()).to.equal(t('period.currentMonth'))
      })
      // Repair through the actual production method and check the rendered row.
      await Meteor.callAsync('updateDashboard', { dashboardId: legacy, timePeriod: 'lastMonth' })
      await waitFor(() => {
        expect(visible(link(legacy), tab).closest('tr').cells[4].textContent.trim()).to.equal(t('period.lastMonth'))
      })
    } finally {
      await Meteor.callAsync('removeDashboard', { dashboardId: legacy })
      await Meteor.callAsync('removeDashboard', { dashboardId: current })
      await cleanupProjectFixture(projectId)
    }
  })

  it('uses the generated dashboard link and shows an empty list for a project without dashboards', async function () {
    const id = Random.id()
    const withDashboard = await createProject('Generated link ' + id)
    const withoutDashboard = await createProject('No dashboards ' + id)
    const dashboardId = await createDashboard(withDashboard, undefined, { timePeriod: 'lastMonth' })
    try {
      FlowRouter.go('administration', {}, { activeTab: 'dashboards-tab' })
      const tab = await waitFor(() => visible('#customerdashboards.active.show'))
      const link = 'tbody a[href$="/dashboard/' + dashboardId + '"]'
      await waitFor(() => {
        const anchor = visible(link, tab)
        expect(anchor.textContent.trim()).to.equal(dashboardId)
        expect(new URL(anchor.href).origin).to.equal(location.origin)
        expect(anchor.closest('tr').cells[4].textContent.trim()).to.equal(t('period.lastMonth'))
      })
      toggleFilter(tab, 'js-project-checkbox', withoutDashboard)
      await waitFor(() => {
        expect(tab.textContent).to.include(t('dashboard.noDashboardsAvailable'))
        expect(tab.querySelector('tbody')).to.equal(null)
      })
      toggleFilter(tab, 'js-project-checkbox', withoutDashboard)
      await waitFor(() => visible(link, tab))
    } finally {
      await Meteor.callAsync('removeDashboard', { dashboardId })
      for (const projectId of [withoutDashboard, withDashboard]) {
        await cleanupProjectFixture(projectId)
      }
    }
  })

  it('keeps a customer dashboard intact when editing or removal fails and can retry', async function () {
    const id = Random.id().toLowerCase()
    const project = 'Dashboard maintenance ' + id
    const projectId = await createProject(project)
    const previousSlug = 'original-' + id
    const newSlug = 'revised-' + id
    const dashboardId = await createDashboard(projectId, previousSlug, { timePeriod: 'currentWeek' })
    FlowRouter.go('administration', {}, { activeTab: 'dashboards-tab' })
    const tab = await waitFor(() => visible('#customerdashboards.active.show'))
    const link = slug => tab.querySelector('tbody a[href$="/dashboard/' + slug + '"]')
    const row = await waitFor(() => {
      expect(link(previousSlug)).to.be.an.instanceof(HTMLAnchorElement)
      return link(previousSlug).closest('tr')
    })
    const modal = tab.querySelector('.js-dashboard-modal')
    let open = false
    modal.addEventListener('shown.bs.modal', () => { open = true }, { once: true })
    enabled('.js-edit-dashboard', row).click()
    await waitFor(() => {
      expect(open).to.equal(true)
      expect(visible('#selectedProject', modal).value).to.equal(project)
      expect(visible('#dashboard-period', modal).value).to.equal('currentWeek')
      expect(visible('#dashboard-slug', modal).value).to.equal(previousSlug)
    })
    const password = 'DashboardFixture-' + id
    const input = visible('#dashboard-password', modal)
    expect(input.type).to.equal('password')
    fill('#dashboard-password', ' ' + password + ' ', modal)
    enabled('#togglePassword', modal).click()
    expect(input.type).to.equal('text')
    expect(input.value).to.equal(' ' + password + ' ')
    expect(visible('#eyeIcon', modal).classList.contains('fa-eye-slash')).to.equal(true)
    enabled('#togglePassword', modal).click()
    expect(input.type).to.equal('password')
    expect(visible('#eyeIcon', modal).classList.contains('fa-eye')).to.equal(true)
    const period = visible('#dashboard-period', modal)
    period.value = 'custom'
    period.dispatchEvent(new Event('change', { bubbles: true }))
    await waitFor(() => visible('#customStartDate', modal))
    fill('#customStartDate', '2025-03-10', modal)
    fill('#customEndDate', '2025-03-15', modal)
    fill('#dashboard-slug', newSlug, modal)
    const updateFailure = 'Simulated dashboard update failure ' + id
    const removeFailure = 'Simulated dashboard removal failure ' + id
    const realCall = Meteor.call
    const attempts = { updateDashboard: 0, removeDashboard: 0 }
    const savedPasswordMatches = []
    Meteor.call = function (method, ...args) {
      if (Object.hasOwn(attempts, method) && args[0]?.dashboardId === dashboardId) {
        attempts[method] += 1
        if (method === 'updateDashboard') savedPasswordMatches.push(args[0].password === password)
        if (attempts[method] === 1) {
          const reason = method === 'updateDashboard' ? updateFailure : removeFailure
          queueMicrotask(() => args.at(-1)(new Meteor.Error('local-dashboard-fixture', reason)))
          return undefined
        }
      }
      return realCall.call(this, method, ...args)
    }
    const errorMessages = []
    const observeToast = event => {
      if (event.target?.matches('.toast.bg-danger')) errorMessages.push(event.target.querySelector('.toast-body')?.textContent || '')
    }
    document.addEventListener('show.bs.toast', observeToast, true)
    const errorToast = reason => expect(errorMessages.some(message => message.includes(reason)), 'the browser displayed the operation error').to.equal(true)
    const confirm = window.confirm
    try {
      enabled('.js-save-dashboard', modal).click()
      await waitFor(() => {
        errorToast(updateFailure)
        expect(attempts.updateDashboard).to.equal(1)
        expect(link(previousSlug)).to.be.an.instanceof(HTMLAnchorElement)
        expect(link(newSlug)).to.equal(null)
        expect(visible('#dashboard-slug', modal).value).to.equal(newSlug)
        expect(visible('#customStartDate', modal).value).to.equal('2025-03-10')
        expect(visible('#customEndDate', modal).value).to.equal('2025-03-15')
      })

      let hidden = false
      modal.addEventListener('hidden.bs.modal', () => { hidden = true }, { once: true })
      enabled('.js-save-dashboard', modal).click()
      const updated = await waitFor(() => {
        expect(hidden).to.equal(true)
        expect(attempts.updateDashboard).to.equal(2)
        expect(savedPasswordMatches).to.deep.equal([true, true])
        expect(link(previousSlug)).to.equal(null)
        expect(link(newSlug)).to.be.an.instanceof(HTMLAnchorElement)
        return link(newSlug).closest('tr')
      })
      open = false
      modal.addEventListener('shown.bs.modal', () => { open = true }, { once: true })
      enabled('.js-edit-dashboard', updated).click()
      await waitFor(() => {
        expect(open).to.equal(true)
        expect(visible('#dashboard-password', modal).value).to.equal('******')
        expect(visible('#dashboard-period', modal).value).to.equal('custom')
        expect(visible('#customStartDate', modal).value).to.equal('2025-03-10')
        expect(visible('#customEndDate', modal).value).to.equal('2025-03-15')
      })
      hidden = false
      modal.addEventListener('hidden.bs.modal', () => { hidden = true }, { once: true })
      enabled('.btn-close', modal).click()
      await waitFor(() => expect(hidden).to.equal(true))
      window.confirm = () => false
      enabled('.js-remove-dashboard', updated).click()
      expect(link(newSlug)).not.to.equal(null)
      expect(attempts.removeDashboard).to.equal(0)
      window.confirm = () => true
      enabled('.js-remove-dashboard', updated).click()
      await waitFor(() => {
        errorToast(removeFailure)
        expect(attempts.removeDashboard).to.equal(1)
        expect(link(newSlug)).to.be.an.instanceof(HTMLAnchorElement)
      })
      enabled('.js-remove-dashboard', updated).click()
      await waitFor(() => {
        expect(attempts.removeDashboard).to.equal(2)
        expect(link(newSlug)).to.equal(null)
      })
    } finally {
      document.removeEventListener('show.bs.toast', observeToast, true)
      window.confirm = confirm
      Meteor.call = realCall
    }
  })

  it('normalizes an edited dashboard link and saves a changed password', async function () {
    const id = Random.id().toLowerCase()
    const project = 'Dashboard link settings ' + id
    const projectId = await createProject(project)
    const previousSlug = 'private-' + id
    const newSlug = 'client-ready-' + id
    const password = 'DisposableDashboard-' + id
    const task = 'Prepared figures ' + id
    await Meteor.callAsync('insertTimeCard', {
      projectId, task, hours: 2.25, user: Meteor.userId(), date: new Date('2025-03-10T00:00:00Z'),
    })
    await createDashboard(projectId, previousSlug, { password: 'LocalPrevious-' + id })
    enabled('#dashboards-tab').click()
    const tab = await waitFor(() => visible('#dashboards.active.show'))
    const link = slug => tab.querySelector('tbody a[href$="/dashboard/' + slug + '"]')
    const row = await waitFor(() => {
      expect(link(previousSlug)).to.be.an.instanceof(HTMLAnchorElement)
      return link(previousSlug).closest('tr')
    })
    let shownModal
    tab.addEventListener('shown.bs.modal', event => { shownModal = event.target }, { once: true })
    enabled('.js-edit-dashboard', row).click()
    const modal = await waitFor(() => {
      expect(shownModal).to.equal(visible('.js-dashboard-modal.show', tab))
      return shownModal
    })
    const passwordField = visible('#dashboard-password', modal)
    expect(passwordField.type).to.equal('password')
    expect(passwordField.value).to.equal('******')
    fill('#dashboard-password', password, modal)
    enabled('#togglePassword', modal).click()
    expect(passwordField.type).to.equal('text')
    expect(passwordField.value).to.equal(password)
    enabled('#togglePassword', modal).click()
    expect(passwordField.type).to.equal('password')
    const slug = visible('#dashboard-slug', modal)
    fill('#dashboard-slug', 'Client   Ready! ' + id, modal)
    slug.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'a' }))
    await waitFor(() => {
      expect(slug.value).to.equal(newSlug)
      visible('#dashboard-slug ~ .text-success', modal)
    })
    fill('#dashboard-slug', '', modal)
    slug.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'Backspace' }))
    await waitFor(() => expect(modal.querySelector('#dashboard-slug ~ .text-success')).to.equal(null))
    fill('#dashboard-slug', newSlug, modal)
    slug.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'a' }))
    await waitFor(() => visible('#dashboard-slug ~ .text-success', modal))
    let hidden = false
    modal.addEventListener('hidden.bs.modal', () => { hidden = true }, { once: true })
    enabled('.js-save-dashboard', modal).click()
    await waitFor(() => {
      expect(hidden).to.equal(true)
      expect(link(previousSlug)).to.equal(null)
      expect(link(newSlug)).to.be.an.instanceof(HTMLAnchorElement)
    })
    FlowRouter.go('dashboard', { _id: newSlug })
    await waitFor(() => visible('#pwInput'))
    fill('#pwInput', password)
    enabled('#pwSubmit').click()
    await waitFor(() => {
      expect(document.querySelector('#pwInput')).to.equal(null)
      expect([...document.querySelectorAll('h4')].some(title => title.textContent.trim() === project)).to.equal(true)
      const entry = [...document.querySelectorAll('.list-group-item')].find(row => row.textContent.includes(task))
      expect(entry?.lastElementChild?.lastElementChild?.textContent.trim()).to.match(/^2[.,]250*$/)
    })
  })

  it('unlocks a shared dashboard with its configured password and shows the selected period totals', async function () {
    const id = Random.id()
    const project = 'Shared reports ' + id
    const projectId = await createProject(project)
    const slug = 'period-' + id.toLowerCase()
    const password = 'OnlyForDisposableBrowser' + id
    for (const [task, day, hours] of [
      ['Analysis ' + id, '2025-03-10', 1.25],
      ['Delivery ' + id, '2025-03-11', 2.5],
      ['Outside period ' + id, '2025-03-20', 9],
    ]) {
      await Meteor.callAsync('insertTimeCard', {
        projectId, task, hours, user: Meteor.userId(), date: new Date(day + 'T00:00:00Z'),
      })
    }
    await createDashboard(projectId, slug, {
      password, timePeriod: 'custom', startDate: '2025-03-09', endDate: '2025-03-12',
    })
    FlowRouter.go('dashboard', { _id: slug })
    await waitFor(() => visible('#pwInput'))
    expect(document.querySelector('.js-linechart-container')).to.equal(null)
    fill('#pwInput', password)
    enabled('#pwSubmit').click()
    await waitFor(() => {
      expect(document.querySelector('#pwInput')).to.equal(null)
      expect([...document.querySelectorAll('h4')].some(title => title.textContent.trim() === project)).to.equal(true)
      const rows = [...document.querySelectorAll('.list-group-item')]
      const analysis = rows.find(row => row.textContent.includes('Analysis ' + id))
      const delivery = rows.find(row => row.textContent.includes('Delivery ' + id))
      expect(analysis?.lastElementChild?.lastElementChild?.textContent.trim()).to.match(/^1[.,]250*$/)
      expect(delivery?.lastElementChild?.lastElementChild?.textContent.trim()).to.match(/^2[.,]50*$/)
      expect(rows.some(row => row.textContent.includes('Outside period ' + id))).to.equal(false)
      expect(rows.at(-1)?.lastElementChild?.lastElementChild?.textContent.trim()).to.match(/^3[.,]750*$/)
      visible('.js-linechart-container svg')
      visible('.js-piechart-container svg')
    })
    const form = await waitFor(() => visible('.js-dashboard-date-range'))
    const start = '.js-dashboard-date-start'
    const end = '.js-dashboard-date-end'
    function applyRange(from, to) {
      fill(start, from, form)
      fill(end, to, form)
      enabled('[type="submit"]', form).click()
    }
    function checkRows(names, total) {
      const rows = [...document.querySelectorAll('.list-group-item')]
      expect(rows).to.have.length(names.length + 2)
      names.forEach(name => expect(rows.some(row => row.textContent.includes(name + id))).to.equal(true))
      expect(rows.some(row => row.textContent.includes('Outside period ' + id))).to.equal(false)
      const actual = rows.at(-1)?.lastElementChild?.lastElementChild?.textContent.trim()
      expect(Number(actual.replace(',', '.'))).to.equal(total)
      expect(document.querySelectorAll('.js-linechart-container svg .bar[data-point-index]')).to.have.length(names.length)
      expect(document.querySelectorAll('.js-piechart-container svg .pie-path')).to.have.length(names.length)
    }
    applyRange('2025-03-11', '2025-03-11')
    await waitFor(() => checkRows(['Delivery '], 2.5))

    applyRange('2025-03-11', '')
    await waitFor(() => checkRows(['Delivery '], 2.5))

    applyRange('', '2025-03-10')
    await waitFor(() => checkRows(['Analysis '], 1.25))

    applyRange('2025-03-12', '2025-03-10')
    await waitFor(() => {
      expect(visible(end, form).validity.customError).to.equal(true)
      checkRows(['Analysis '], 1.25)
    })

    applyRange('2025-03-12', '2025-03-12')
    await waitFor(() => {
      expect(visible(end, form).validity.customError).to.equal(false)
      expect(visible('[role="status"]').textContent.trim()).to.equal(t('tabular.sZeroRecords'))
      expect(document.querySelectorAll('.list-group-item')).to.have.length(0)
      expect(document.querySelector('.js-linechart-container svg')).to.equal(null)
      expect(document.querySelector('.js-piechart-container svg')).to.equal(null)
    })

    enabled('[type="reset"]', form).click()
    await waitFor(() => {
      expect(visible(start, form).value).to.equal('')
      expect(visible(end, form).value).to.equal('')
      checkRows(['Analysis ', 'Delivery '], 3.75)
    })
  })
}
