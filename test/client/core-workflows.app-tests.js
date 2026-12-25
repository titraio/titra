import { expect } from 'chai'
import { FlowRouter } from 'meteor/ostrio:flow-router-extra'
import { Meteor } from 'meteor/meteor'
import { Random } from 'meteor/random'
import { t } from '../../imports/utils/i18n.js'
import {
  createProject, enabled, fill, readyProjectForm, register, visible, waitFor,
} from './browser-helpers.js'
import { projectWorkflowCases } from './project-workflows.js'
import { adminWorkflowCases } from './admin-workflows.js'
import { reportTrackingCases } from './report-tracking-workflows.js'
import { taskPickerCases, timelineCases } from './timeline-task-workflows.js'
import { dashboardCases, importCases } from './import-dashboard-workflows.js'
import { detailActionCases, dialogCases } from './detail-dialog-workflows.js'
import { dailyOverviewCases } from './daily-overview-workflows.js'
import { dailyVariantCases } from './daily-variants-workflows.js'
import { extendedReportCases } from './report-columns-workflows.js'
import { projectConfigurationCases } from './project-configuration-workflows.js'
import { taskSettingsCases } from './task-settings-workflows.js'
import { wekanCases, wekanPickerCases } from './wekan-workflows.js'
import { ticketPickerCases } from './ticket-picker-workflows.js'
import { workspaceSuggestionCases } from './workspace-suggestion-workflows.js'
import { resourceReportCases } from './resource-report-workflows.js'
import { searchPreferenceCases } from './search-preferences-workflows.js'
import { dayAndActivityCases, holidayCalendarCases } from './day-and-activity-workflows.js'
import { weekReportCases, weeklyReadRecoveryCases } from './week-report-filters.js'
import { aggregateReportCases } from './aggregate-report-workflows.js'
import { reportColumnFilterCases } from './report-column-filters.js'
import { reportFormattingCases } from './report-formatting-cases.js'
import { projectOverviewActionCases } from './project-overview-actions.js'
import { overviewChartCases } from './overview-chart-workflows.js'
import { profileAvatarCases, signedOutAccountCases } from './account-workflows.js'
import { verificationPresentationCases } from './verification-presentation-workflows.js'
import { monthCalendarCases } from './month-calendar-workflows.js'

const projectForm = '#editProjectForm'
const mainTrackingForm = 'form:has(.js-toggle-timecards)'
const detailReport = '#datatable-container'
const exportButton = '#detailed .js-export-csv'

function reportRow(task) {
  const rows = [...visible(detailReport).querySelectorAll('.dt-scrollable .dt-row')]
  const row = rows.find(candidate => rowValues(candidate).includes(task))
  expect(row, 'detail report has an entry for ' + task).to.be.an.instanceof(HTMLElement)
  return row
}

function rowValues(row) {
  return [...row.querySelectorAll('.dt-cell__content')].map(cell => cell.textContent.trim())
}

describe('Client core workflows', function () {
  this.timeout(35000)

  // Private diagnostics; keep the original Meteor error logger and test behavior.
  let runningCase
  const originalDebug = Meteor._debug
  const recordWrapperError = event => {
    console.info('TITRA_LOCAL_BROWSER ' + JSON.stringify({
      test: runningCase,
      route: FlowRouter.getRouteName(),
      message: event.message,
      stack: event.error?.stack?.split('\n').slice(0, 20),
    }))
  }
  before(() => {
    window.addEventListener('error', recordWrapperError)
    Meteor._debug = function captureTimerError(first, ...rest) {
      if (typeof first === 'string' && /Exception in setTimeout callback:|Exception from Tracker/.test(first)) {
        const error = rest[0]
        console.info('TITRA_LOCAL_TIMER ' + JSON.stringify({
          test: runningCase,
          route: FlowRouter.getRouteName(),
          name: error?.name,
          message: error?.message,
          stack: typeof error?.stack === 'string' ? error.stack.split('\n').slice(0, 14) : [],
        }))
      }
      return originalDebug.call(this, first, ...rest)
    }
  })
  beforeEach(function () { runningCase = this.currentTest.fullTitle() })
  after(() => {
    window.removeEventListener('error', recordWrapperError)
    Meteor._debug = originalDebug
  })


  describe('Signed-out navigation', function () {
    it('sends an unauthenticated project overview visitor to the real sign-in screen', async function () {
      await waitFor(() => expect(Meteor.status().connected).to.equal(true))
      expect(Meteor.userId()).to.equal(null)
      FlowRouter.go('/')
      await waitFor(() => {
        expect(FlowRouter.getRouteName()).to.equal('signIn')
        visible('#at-field-email')
        visible('#signIn')
      })
    })

    it('marks a malformed email on the sign-in form without authenticating', async function () {
      FlowRouter.go('/signIn')
      await waitFor(() => visible('#at-field-email'))
      fill('#at-field-email', 'invalid')
      enabled('#signIn').click()
      expect(visible('#at-field-email').classList.contains('is-invalid')).to.equal(true)
      expect(Meteor.userId()).to.equal(null)
    })

    signedOutAccountCases()

    it('lets a signed-out visitor open the registration form', async function () {
      FlowRouter.go('/join')
      await waitFor(() => {
        visible('#at-field-password-again')
        visible('#register')
      })
    })
  })

  describe('Signed-in workflows', function () {
    // The app intentionally reloads its page on logout. Keep this single
    // browser session and give each scenario its own newly created project.
    before(register)
    weeklyReadRecoveryCases()
    monthCalendarCases()
    profileAvatarCases()
    verificationPresentationCases()
    overviewChartCases()

    wekanPickerCases()
    ticketPickerCases()
    workspaceSuggestionCases()
    holidayCalendarCases()
    projectOverviewActionCases()
    weekReportCases()

    it('persists edited project names and can archive and restore a project', async function () {
      const name = 'Project ' + Random.id()
      const projectId = await createProject(name)
      const renamed = name + ' renamed'
      fill(projectForm + ' #name', renamed)
      enabled(projectForm + ' #save').click()
      await waitFor(() => expect(visible('.toast.show').textContent.trim()).not.to.equal(''))
      enabled(projectForm + ' .js-archive-project').click()
      await waitFor(() => visible(projectForm + ' .js-restore-project'))

      FlowRouter.go('/list/projects')
      await waitFor(() => {
        visible('.js-project-list')
        visible('.js-pie-chart-container svg')
        visible('.js-chart-container svg')
      })
      FlowRouter.go('editproject', { id: projectId })
      await waitFor(() => {
        expect(visible(projectForm + ' #name').value).to.equal(renamed)
        visible(projectForm + ' .js-restore-project')
        readyProjectForm()
      })
      enabled(projectForm + ' .js-restore-project').click()
      await waitFor(() => visible(projectForm + ' .js-archive-project'))

      FlowRouter.go('/list/projects')
      await waitFor(() => {
        const row = visible('.js-project-list a[href$="/tracktime/' + projectId + '"]').closest('.card')
        expect(row.querySelector('.card-header').firstChild.textContent.trim()).to.equal(renamed)
        visible('.js-pie-chart-container svg')
        visible('.js-chart-container svg')
      })
    })

    it('records and edits time, then exports the revised detailed report as CSV', async function () {
      const name = 'Export project ' + Random.id()
      const projectId = await createProject(name)
      const task = 'Manual entry ' + Random.id()
      const revised = task + ' revised'
      const date = new Date().toISOString().slice(0, 10)
      FlowRouter.go('tracktime', { projectId }, { date })
      const form = await waitFor(() => {
        const element = visible(mainTrackingForm)
        visible('.js-tracktime-projectselect .js-target-project[data-value="' + projectId + '"]', element)
        visible('#hours', element)
        return element
      })
      fill('.js-tasksearch-input', task, form)
      fill('#hours', '1.5', form)
      enabled('.js-save', form).click()
      await waitFor(() => {
        visible('#tracktime-time_tracked', form)
        expect(visible('#hours', form).value).to.equal('')
        enabled('.js-save', form)
      })

      FlowRouter.go('timecards', { projectId }, { activeTab: 'detailed-tab' })
      const row = await waitFor(() => reportRow(task))
      expect(rowValues(row).join(' | ')).to.match(/(?:^| \| )1[.,]50*(?:$| \| )/)
      const editDialog = document.querySelector('#edit-tc-entry-modal')
      let fullyShown = false
      editDialog.addEventListener('shown.bs.modal', () => { fullyShown = true }, { once: true })
      enabled('.js-edit', row).click()
      const modal = await waitFor(() => {
        // Bootstrap ignores a hide request during the opening transition.
        expect(fullyShown, 'edit dialog finished opening').to.equal(true)
        const element = visible('#edit-tc-entry-modal.show')
        visible('.js-tracktime-projectselect .js-target-project[data-value="' + projectId + '"]', element)
        expect(visible('.js-tasksearch-input', element).value).to.equal(task)
        expect(visible('#hours', element).value).to.match(/^1[.,]50*$/)
        return element
      })
      fill('.js-tasksearch-input', revised, modal)
      fill('#hours', '2.5', modal)
      enabled('.js-save', modal).click()
      await waitFor(() => {
        expect(modal.classList.contains('show'), 'modal closes after saving (' +
          (document.querySelector('.toast-body')?.textContent ?? '') + ')').to.equal(false)
        const revisedValues = rowValues(reportRow(revised)).join(' | ')
        expect(revisedValues).to.match(/(?:^| \| )2[.,]50*(?:$| \| )/)
      })

      const originalCreateObjectURL = URL.createObjectURL
      let csv
      URL.createObjectURL = function captureCSV(blob) {
        if (blob.type.startsWith('text/csv')) csv = blob
        return originalCreateObjectURL.call(this, blob)
      }
      try {
        enabled(exportButton).click()
        await waitFor(() => expect(csv).to.be.an.instanceof(Blob))
        const report = await csv.text()
        expect(report).to.contain(name)
        const exportedRow = report.split(/\r?\n/).find(line => line.includes(revised))
        expect(exportedRow).to.match(/(?:^|,|")2[.,]50*(?:$|,|")/)
      } finally {
        URL.createObjectURL = originalCreateObjectURL
      }
    })

    it('saves two days from a weekly row and retrieves their date-filtered report', async function () {
      const projectId = await createProject('Week project ' + Random.id())
      const task = 'Two-day week ' + Random.id()
      // Use a known week away from the month/year boundary. The report below
      // verifies the real saved totals, not the contents of the untouched inputs.
      FlowRouter.go('tracktime', { projectId })
      await waitFor(() => enabled('.js-week')).then(button => button.click())
      const target = '[data-project-id="' + projectId + '"]'
      const toggle = `.js-collapse[data-bs-target='${target}']`
      const week = await waitFor(() => visible(toggle).closest('.tab-borders'))
      const headers = () => [...week.querySelectorAll('thead th')].map(cell => cell.textContent.trim())
      // Wait until the weekly subscription has rendered its default dates before
      // navigating to the test week; its startup otherwise resets the dates.
      await waitFor(() => expect(headers()).to.have.length(9))
      FlowRouter.setQueryParams({ date: '2025-03-03' })
      await waitFor(() => expect(headers().join(' ')).to.match(/(?:03[. /-]0?3|0?3[. /-]03)/))
      FlowRouter.setQueryParams({ date: '2025-03-10' })
      const initialDays = await waitFor(() => {
        expect(headers().join(' ')).to.match(/(?:10[. /-]0?3|0?3[. /-]10)/)
        return headers()
      })
      enabled('.js-next-week', week).click()
      await waitFor(() => expect(FlowRouter.getQueryParam('date')).to.equal('2025-03-17'))
      enabled('.js-previous-week', week).click()
      await waitFor(() => {
        expect(FlowRouter.getQueryParam('date')).to.equal('2025-03-10')
        expect([...week.querySelectorAll('thead th')].map(cell => cell.textContent.trim())).to.deep.equal(initialDays)
      })
      enabled(toggle).click()
      const projectRows = await waitFor(() => visible('tbody.show' + target))
      enabled('.js-newline', projectRows).click()
      const newRow = await waitFor(() => {
        const row = visible('.js-tasksearch-input', projectRows).closest('tr')
        visible('.js-hours[data-week-day="0"]', row)
        visible('.js-hours[data-week-day="2"]', row)
        return row
      })
      visible('.js-tasksearch-input', newRow).focus()
      fill('.js-tasksearch-input', task, newRow)
      visible('.js-hours[data-week-day="0"]', newRow).focus()
      fill('.js-hours[data-week-day="0"]', '1.25', newRow)
      fill('.js-hours[data-week-day="2"]', '2.5', newRow)
      const save = enabled('.js-save', week)
      save.focus()
      const toast = document.querySelector('.toast')
      expect(toast).to.be.an.instanceof(HTMLElement)
      await waitFor(() => expect(toast.matches('.show, .showing')).to.equal(false))
      let acknowledgement
      const onShow = () => { acknowledgement = toast.querySelector('.toast-body')?.textContent.trim() }
      toast.addEventListener('show.bs.toast', onShow)
      try {
        save.click()
        await waitFor(() => expect(acknowledgement).to.equal(t('notifications.time_entry_updated')))
      } finally {
        toast.removeEventListener('show.bs.toast', onShow)
      }

      FlowRouter.go('timecards', { projectId }, { activeTab: 'detailed-tab', period: 'all' })
      await waitFor(() => {
        const rows = [...visible(detailReport).querySelectorAll('.dt-scrollable .dt-row')]
          .map(rowValues).filter(values => values.includes(task))
        expect(rows).to.have.length(2)
        const amounts = rows.map(values => values.find(value => /^(?:1[.,]250*|2[.,]50*)$/.test(value)))
        expect(amounts.some(value => /^1[.,]250*$/.test(value))).to.equal(true)
        expect(amounts.some(value => /^2[.,]50*$/.test(value))).to.equal(true)
      })
      const period = visible('#period')
      const custom = document.querySelector('.js-custom-period-modal')
      let customShown = false
      custom.addEventListener('shown.bs.modal', () => { customShown = true }, { once: true })
      period.value = 'custom'
      period.dispatchEvent(new Event('change', { bubbles: true }))
      await waitFor(() => {
        expect(customShown).to.equal(true)
        visible('.js-custom-period-modal.show')
      })
      fill('#customStartDate', '2025-03-11', custom)
      fill('#customEndDate', '2025-03-11', custom)
      enabled('.js-save', custom).click()
      expect(visible('#customEndDate', custom).classList.contains('is-invalid')).to.equal(true)
      fill('#customEndDate', '2025-03-13', custom)
      enabled('.js-save', custom).click()
      await waitFor(() => {
        expect(custom.classList.contains('show')).to.equal(false)
        const rows = [...visible(detailReport).querySelectorAll('.dt-scrollable .dt-row')]
          .map(rowValues).filter(values => values.includes(task))
        expect(rows).to.have.length(1)
        expect(rows[0].some(value => /^2[.,]50*$/.test(value))).to.equal(true)
      })
    })

    it('saves a profile name and avatar color and shows them after reopening the page', async function () {
      const newName = 'Updated profile ' + Random.id()
      const newColor = '#126780'
      FlowRouter.go('profile')
      const profile = await waitFor(() => {
        const input = visible('form:has(#avatarColor) #name')
        expect(input.value).not.to.equal('')
        return input.closest('form')
      })
      fill('#name', newName, profile)
      fill('#avatarColor', newColor, profile)
      const previousToast = document.querySelector('.toast-body')?.textContent
      enabled('.js-save', profile).click()
      await waitFor(() => {
        expect(visible('.toast.show .toast-body').textContent).not.to.equal(previousToast)
        expect(Meteor.user()?.profile?.name).to.equal(newName)
        expect(Meteor.user()?.profile?.avatarColor).to.equal(newColor)
      })

      FlowRouter.go('projectlist')
      await waitFor(() => visible('.js-project-list'))
      FlowRouter.go('profile')
      await waitFor(() => {
        expect(visible('form:has(#avatarColor) #name').value).to.equal(newName)
        expect(visible('#avatarColor').value).to.equal(newColor)
      })
    })

    reportTrackingCases()
    aggregateReportCases()
    reportColumnFilterCases()
    reportFormattingCases()
    projectWorkflowCases()
    adminWorkflowCases()
    taskPickerCases()
    importCases()
    detailActionCases()
    dailyOverviewCases()
    projectConfigurationCases()
    dailyVariantCases()
    extendedReportCases()
    taskSettingsCases()
    wekanCases()
    resourceReportCases()
    searchPreferenceCases()
    dayAndActivityCases()
    describe('Bootstrap dialogs', dialogCases)
    describe('Dashboard workflows', dashboardCases)
    // Keep this suite last while the timeline's initial scroll observer is active.
    describe('Project timeline', timelineCases)
  })
})
