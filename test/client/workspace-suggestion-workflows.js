import { expect } from 'chai'
import { Popover } from 'bootstrap'
import { FlowRouter } from 'meteor/ostrio:flow-router-extra'
import { Meteor } from 'meteor/meteor'
import { OAuth } from 'meteor/oauth'
import { Random } from 'meteor/random'
import { ServiceConfiguration } from 'meteor/service-configuration'
import { getGlobalSetting } from '../../imports/utils/frontend_helpers.js'
import { t } from '../../imports/utils/i18n.js'
import Timecards from '../../imports/api/timecards/timecards.js'
import { cleanupProjectFixture, createProject, enabled, fill, visible, waitFor } from './browser-helpers.js'
import { resetTimePreferences, setTimePreferences } from './project-configuration-workflows.js'

export function workspaceSuggestionCases() {
  it('reviews local workspace suggestions and saves only the corrected selected booking', async function () {
    const projectId = await createProject('Workspace suggestions ' + Random.id())
    const archivedProjectName = 'Archived workspace target ' + Random.id()
    const archivedProjectId = await createProject(archivedProjectName)
    await Meteor.callAsync('archiveProject', { projectId: archivedProjectId })
    await setTimePreferences('m', 2, 0)
    const calendarTask = 'Calendar review ' + Random.id()
    const mailTask = 'Mail follow-up ' + Random.id()
    const settings = { google_clientid: 'local-suggestion-fixture', google_secret: 'not-a-credential' }
    const previousSettings = Object.fromEntries(Object.keys(settings).map(name => [name, getGlobalSetting(name)]))
    const setSettings = async values => {
      await Meteor.callAsync('updateGlobalSettings', Object.entries(values).map(([name, value]) => ({ name, value })))
      await waitFor(() => {
        for (const [name, value] of Object.entries(values)) expect(getGlobalSetting(name)).to.equal(value)
      })
    }
    const originalUser = Meteor.user
    const originalCall = Meteor.call
    const originalLaunch = OAuth.launchLogin
    const seenRanges = []
    const writes = []
    const date = '2025-03-10'
    let oauthAttempts = 0
    let rejectedWrite
    let rejectionDelivered = false
    let rejectNextWrite = true
    let rejectNextRead = false
    let readRejected = false

    // Isolate only the external suggestion boundary. The booking itself uses the real local server.
    Meteor.user = function fixtureUser(...args) {
      const current = originalUser.apply(this, args)
      return current && { ...current, profile: { ...current.profile, googleAPIexpiresAt: Date.now() + 3600000 } }
    }
    Meteor.call = function localSuggestions(method, ...args) {
      if (method === 'upsertWeek') {
        if (rejectNextWrite) {
          rejectNextWrite = false
          rejectedWrite = structuredClone(args[0])
          queueMicrotask(() => {
            args.at(-1)(new Meteor.Error('local-workspace-write-fixture', 'Local booking write temporarily unavailable'))
            rejectionDelivered = true
          })
          return
        }
        writes.push(args[0])
      }
      if (method !== 'getGoogleWorkspaceData') return originalCall.call(this, method, ...args)
      const [range, callback] = args
      seenRanges.push([range.startDate.toISOString(), range.endDate.toISOString()])
      if (rejectNextRead) {
        rejectNextRead = false
        queueMicrotask(() => {
          callback(new Meteor.Error('local-workspace-read-fixture', 'Local calendar temporarily unavailable'))
          readRejected = true
        })
        return
      }
      queueMicrotask(() => callback(null, {
        returnEvents: [{ date, summary: calendarTask, origin: 'Synthetic calendar event', duration: 0.5 }],
        returnMessages: [{ date: '2025-03-11', summary: mailTask, origin: 'Synthetic email', duration: 0.25, projectID: projectId }],
      }))
    }
    OAuth.launchLogin = () => {
      oauthAttempts += 1
      throw new Error('The local workspace fixture must not start OAuth')
    }
    try {
      await setSettings(settings)
      FlowRouter.go('tracktime', { projectId }, { view: 'd', date })
      await waitFor(() => enabled('.js-magic')).then(button => button.click())
      const popup = await waitFor(() => visible('#magicModal.show'))
      const rows = await waitFor(() => {
        const rendered = [...popup.querySelectorAll('tbody tr')]
        expect(rendered.map(row => row.querySelector('.js-magic-task').value)).to.deep.equal([calendarTask, mailTask])
        return rendered
      })
      expect(seenRanges).to.deep.equal([['2025-03-10T00:00:00.000Z', '2025-03-11T00:00:00.000Z']])
      expect(popup.querySelectorAll('.js-origin-icon.fa-calendar')).to.have.length(1)
      expect(popup.querySelectorAll('.js-origin-icon.fa-envelope')).to.have.length(1)
      for (const [selector, expectedOrigin] of [
        ['.js-origin-icon.fa-calendar', 'Synthetic calendar event'],
        ['.js-origin-icon.fa-envelope', 'Synthetic email'],
      ]) {
        const icon = visible(selector, popup)
        icon.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
        const popover = Popover.getInstance(icon)
        expect(popover, 'origin popover was created by hover').to.be.an.instanceof(Popover)
        try {
          // Blaze creates the real Bootstrap instance on hover. Open that
          // instance through its public API to check the rendered content;
          // two synthetic pointer-enter events can race Bootstrap transitions.
          expect(icon.getAttribute('data-bs-content')).to.equal(expectedOrigin)
          popover.show()
          await waitFor(() => {
            const id = icon.getAttribute('aria-describedby')
            expect(document.getElementById(id)?.querySelector('.popover-body')?.textContent).to.equal(expectedOrigin)
          })
        } finally {
          icon.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }))
          popover.dispose()
        }
      }
      enabled('.js-select-all', popup).click()
      expect(rows.every(row => row.querySelector('.js-magic-select').checked)).to.equal(true)
      enabled('.js-magic-select', rows[1]).click()
      enabled('.js-save', popup).click()
      expect(visible('.js-magic-project', rows[0]).classList.contains('is-invalid')).to.equal(true)
      const project = visible('.js-magic-project', rows[0])
      expect([...project.options].some(option => option.value === projectId)).to.equal(true)
      expect([...project.options].map(option => option.value)).not.to.include(archivedProjectId)
      expect([...project.options].map(option => option.textContent.trim())).not.to.include(archivedProjectName)
      project.value = projectId
      project.dispatchEvent(new Event('change', { bubbles: true }))
      fill('.js-magic-task', '', rows[0])
      enabled('.js-save', popup).click()
      expect(visible('.js-magic-task', rows[0]).classList.contains('is-invalid')).to.equal(true)
      fill('.js-magic-task', calendarTask, rows[0])
      fill('.js-magic-hours', '', rows[0])
      enabled('.js-save', popup).click()
      expect(visible('.js-magic-hours', rows[0]).classList.contains('is-invalid')).to.equal(true)
      fill('.js-magic-hours', '45', rows[0])
      // A missing date in the second selected row must reject the entire batch.
      enabled('.js-magic-select', rows[1]).click()
      fill('.js-magic-date', '', rows[1])
      enabled('.js-save', popup).click()
      expect(visible('.js-magic-date', rows[1]).classList.contains('is-invalid')).to.equal(true)
      expect(popup.classList.contains('show')).to.equal(true)
      expect(writes).to.deep.equal([])
      enabled('.js-magic-select', rows[1]).click()
      enabled('.js-save', popup).click()
      await waitFor(() => expect(rejectionDelivered).to.equal(true))
      expect(rejectedWrite).to.deep.equal([{ projectId, task: calendarTask, hours: 0.75, date: new Date(date + 'T00:00:00Z') }])
      expect(writes).to.deep.equal([])
      expect(popup.classList.contains('show')).to.equal(true)
      expect(visible('.js-magic-select', rows[0]).checked).to.equal(true)
      expect(visible('.js-magic-task', rows[0]).value).to.equal(calendarTask)
      expect(visible('.js-magic-hours', rows[0]).value).to.equal('45')
      expect(visible('.js-magic-select', rows[1]).checked).to.equal(false)
      enabled('.js-save', popup).click()
      await waitFor(() => expect(popup.classList.contains('show')).to.equal(false))
      expect(writes).to.deep.equal([rejectedWrite])
      expect(oauthAttempts).to.equal(0)

      FlowRouter.go('timecards', { projectId }, { activeTab: 'detailed-tab', period: 'all' })
      await waitFor(() => {
        const rows = [...visible('#datatable-container .dt-scrollable').querySelectorAll('.dt-row')]
        expect(rows).to.have.length(1)
        expect(rows[0].textContent).to.include(calendarTask)
        expect(rows[0].textContent).not.to.include(mailTask)
        const cells = [...rows[0].querySelectorAll('.dt-cell__content')].map(cell => cell.textContent.trim())
        expect(cells.some(value => /^45(?:[.,]0+)?$/.test(value))).to.equal(true)
      })

      // The weekly entry point uses the configured week boundary. Canceling a
      // second preview must not create another booking.
      FlowRouter.go('tracktimewithoutparam', {}, { view: 'w' })
      await waitFor(() => {
        expect(FlowRouter.getQueryParam('view')).to.equal('w')
        visible('.js-next-week')
        return enabled('.js-magic')
      }).then(button => button.click())
      const weeklyPopup = await waitFor(() => {
        const node = visible('#magicModal.show')
        expect(seenRanges).to.have.length(2)
        expect(node.querySelectorAll('tbody tr')).to.have.length(2)
        return node
      })
      const [start, end] = seenRanges[1].map(value => new Date(value))
      expect(start.getUTCDay()).to.equal(1)
      expect(start.getUTCHours()).to.equal(0)
      expect(end.getTime() - start.getTime()).to.equal(7 * 86400000 - 1)
      expect(weeklyPopup.querySelectorAll('.js-magic-select:checked')).to.have.length(0)
      enabled('.js-save', weeklyPopup).click()
      expect(weeklyPopup.classList.contains('show')).to.equal(true)
      await waitFor(() => {
        expect(visible('.toast.show').textContent.trim()).to.include(t('notifications.no_entry_selected'))
      })
      let weeklyPopupHidden = false
      weeklyPopup.addEventListener('hidden.bs.modal', () => { weeklyPopupHidden = true }, { once: true })
      enabled('.btn-close', weeklyPopup).click()
      await waitFor(() => expect(weeklyPopupHidden).to.equal(true))
      // An ordinary read failure in a manually selected week must not
      // retain the previous preview or accidentally write any entries.
      const beforeNavigation = new Date(seenRanges[1][0])
      enabled('.js-previous-week').click()
      const chosenMonday = new Date(beforeNavigation.getTime() - 7 * 86400000).toISOString().slice(0, 10)
      await waitFor(() => expect(FlowRouter.getQueryParam('date')).to.equal(chosenMonday))
      rejectNextRead = true
      await waitFor(() => enabled('.js-magic')).then(button => button.click())
      const failedPopup = await waitFor(() => {
        const node = visible('#magicModal.show')
        expect(readRejected).to.equal(true)
        expect(seenRanges).to.have.length(3)
        visible('.robot', node)
        expect(node.querySelector('.js-save')).to.equal(null)
        expect(node.querySelectorAll('tbody tr')).to.have.length(0)
        return node
      })
      expect(seenRanges[2][0]).to.equal(chosenMonday + 'T00:00:00.000Z')
      expect(writes).to.have.length(1)
      let failedPopupHidden = false
      failedPopup.addEventListener('hidden.bs.modal', () => { failedPopupHidden = true }, { once: true })
      enabled('.btn-close', failedPopup).click()
      await waitFor(() => expect(failedPopupHidden).to.equal(true))
      await waitFor(() => enabled('.js-magic')).then(button => button.click())
      const recoveredPopup = await waitFor(() => {
        expect(seenRanges).to.have.length(4)
        const node = visible('#magicModal.show')
        expect([...node.querySelectorAll('.js-magic-task')].map(input => input.value)).to.deep.equal([calendarTask, mailTask])
        return node
      })
      expect(seenRanges[3]).to.deep.equal(seenRanges[2])
      expect(recoveredPopup.querySelectorAll('.js-magic-select:checked')).to.have.length(0)
      let recoveredPopupHidden = false
      recoveredPopup.addEventListener('hidden.bs.modal', () => { recoveredPopupHidden = true }, { once: true })
      enabled('.btn-close', recoveredPopup).click()
      await waitFor(() => expect(recoveredPopupHidden).to.equal(true))
      expect(writes).to.have.length(1)
      expect(oauthAttempts).to.equal(0)
      FlowRouter.go('timecards', { projectId }, { activeTab: 'detailed-tab', period: 'all' })
      await waitFor(() => {
        const finalRows = [...visible('#datatable-container .dt-scrollable').querySelectorAll('.dt-row')]
        expect(finalRows).to.have.length(1)
        expect(finalRows[0].textContent).to.include(calendarTask)
        expect(finalRows[0].textContent).not.to.include(mailTask)
      })

      await setTimePreferences('d', 2, 0)
      FlowRouter.go('tracktime', { projectId }, { view: 'd', date: '2025-03-11' })
      await waitFor(() => enabled('.js-magic')).then(button => button.click())
      const dayPopup = await waitFor(() => {
        const node = visible('#magicModal.show')
        expect(seenRanges).to.have.length(5)
        expect(node.querySelectorAll('tbody tr')).to.have.length(2)
        return node
      })
      expect(seenRanges[4]).to.deep.equal(['2025-03-11T00:00:00.000Z', '2025-03-12T00:00:00.000Z'])
      const dayRow = [...dayPopup.querySelectorAll('tbody tr')]
        .find(row => row.querySelector('.js-magic-task').value === mailTask)
      expect(dayRow).to.be.an.instanceof(HTMLTableRowElement)
      expect(visible('.js-magic-project', dayRow).value).to.equal(projectId)
      fill('.js-magic-hours', '0.5', dayRow)
      enabled('.js-magic-select', dayRow).click()
      enabled('.js-save', dayPopup).click()
      await waitFor(() => expect(dayPopup.classList.contains('show')).to.equal(false))
      expect(writes).to.have.length(2)
      expect(writes[1]).to.deep.equal([{ projectId, task: mailTask, hours: 3.75, date: new Date('2025-03-11T00:00:00Z') }])
      expect(oauthAttempts).to.equal(0)
      FlowRouter.go('timecards', { projectId }, { activeTab: 'detailed-tab', period: 'all' })
      await waitFor(() => {
        const cards = Timecards.find({ projectId }).fetch()
        expect(cards.map(({ task, hours }) => [task, hours])).to.have.deep.members([[calendarTask, 0.75], [mailTask, 3.75]])
      })
    } finally {
      try {
        const dialog = document.querySelector('#magicModal.show')
        if (dialog) {
          dialog.querySelector('.btn-close').click()
          await waitFor(() => expect(dialog.classList.contains('show')).to.equal(false))
        }
      } finally {
        Meteor.user = originalUser
        Meteor.call = originalCall
        OAuth.launchLogin = originalLaunch
        try {
          await setSettings(previousSettings)
        } finally {
          await resetTimePreferences()
          await cleanupProjectFixture(projectId)
          await cleanupProjectFixture(archivedProjectId)
        }
      }
    }
  })

  it('requests Google Workspace read access only after the user clicks authorize', async function () {
    const settings = { google_clientid: 'workspace-browser-fixture', google_secret: 'not-a-credential' }
    const before = Object.fromEntries(Object.keys(settings).map(name => [name, getGlobalSetting(name)]))
    const setSettings = async values => {
      await Meteor.callAsync('updateGlobalSettings', Object.entries(values).map(([name, value]) => ({ name, value })))
      await waitFor(() => {
        for (const [name, value] of Object.entries(values)) expect(getGlobalSetting(name)).to.equal(value)
      })
    }
    const config = {
      service: 'googleapi', clientId: settings.google_clientid, loginStyle: 'popup',
      loginUrlParameters: { include_granted_scopes: 'true' },
    }
    const { configurations } = ServiceConfiguration
    const originalFindOne = configurations.findOne
    const originalLaunch = OAuth.launchLogin
    const originalCall = Meteor.call
    const requests = []
    const fetched = []
    let dialog
    configurations.findOne = function (selector, ...options) {
      if (selector?.service === 'googleapi') return config
      return originalFindOne.call(this, selector, ...options)
    }
    // Stop at the launch boundary: no popup, provider connection, or credential exchange.
    OAuth.launchLogin = options => { requests.push(options) }
    Meteor.call = function localSuggestions(method, ...args) {
      if (method !== 'getGoogleWorkspaceData') return originalCall.call(this, method, ...args)
      const [range, callback] = args
      fetched.push([range.startDate.toISOString(), range.endDate.toISOString()])
      const result = {
        returnEvents: [{ date: '2025-03-10', summary: 'Synthetic workspace event', origin: 'Local calendar fixture', duration: 0.5 }],
        returnMessages: [],
      }
      queueMicrotask(() => callback(null, result))
    }
    try {
      expect(Meteor.user()?.profile?.googleAPIexpiresAt).to.equal(undefined)
      await setSettings(settings)
      FlowRouter.go('tracktimewithoutparam', {}, { view: 'd', date: '2025-03-10' })
      const launch = await waitFor(() => enabled('.js-magic'))
      dialog = document.querySelector('#magicModal')
      expect(dialog, 'workspace dialog inserted').to.be.an.instanceof(HTMLElement)
      let shown = false
      dialog.addEventListener('shown.bs.modal', () => { shown = true }, { once: true })
      launch.click()
      await waitFor(() => expect(shown, 'workspace dialog finished opening').to.equal(true))
      expect(requests).to.deep.equal([])
      expect(fetched).to.deep.equal([])
      enabled('.js-authorize-google', dialog).click()
      await waitFor(() => expect(requests).to.have.length(1))
      const [request] = requests
      const url = new URL(request.loginUrl)
      expect(url.origin + url.pathname).to.equal('https://accounts.google.com/o/oauth2/auth')
      expect(url.searchParams.get('client_id')).to.equal(config.clientId)
      expect(url.searchParams.get('include_granted_scopes')).to.equal('true')
      expect(url.searchParams.get('response_type')).to.equal('code')
      expect(url.searchParams.get('scope').split(' ')).to.have.members([
        'https://www.googleapis.com/auth/calendar.events.readonly',
        'https://www.googleapis.com/auth/gmail.readonly',
      ])
      expect(new URL(url.searchParams.get('redirect_uri')).pathname).to.equal('/_oauth/googleapi')
      expect(url.searchParams.get('state')).to.be.a('string').and.not.to.equal('')
      expect(request.loginStyle).to.equal('popup')
      expect(request.loginService).to.equal('googleapi')
      expect(fetched, 'no calendar or mail request before authorization completes').to.deep.equal([])
      request.credentialRequestCompleteCallback(request.credentialToken)
      await waitFor(() => {
        expect(fetched).to.deep.equal([['2025-03-10T00:00:00.000Z', '2025-03-11T00:00:00.000Z']])
        expect(visible('.js-magic-task', dialog).value).to.equal('Synthetic workspace event')
      })
    } finally {
      try {
        if (dialog?.classList.contains('show')) {
          await waitFor(() => enabled('.btn-close', dialog)).then(button => button.click())
          await waitFor(() => expect(dialog.classList.contains('show'), 'workspace dialog closes').to.equal(false))
        }
      } finally {
        OAuth.launchLogin = originalLaunch
        Meteor.call = originalCall
        configurations.findOne = originalFindOne
        await setSettings(before)
      }
    }
  })

}
