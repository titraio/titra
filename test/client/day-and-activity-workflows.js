import { expect } from 'chai'
import { Blaze } from 'meteor/blaze'
import { FlowRouter } from 'meteor/ostrio:flow-router-extra'
import { Meteor } from 'meteor/meteor'
import { Random } from 'meteor/random'
import { Globalsettings } from '../../imports/api/globalsettings/globalsettings.js'
import Timecards from '../../imports/api/timecards/timecards.js'
import { createProject, enabled, fill, visible, waitFor } from './browser-helpers.js'

const day = 'form:has(.js-toggle-timecards)'

export function holidayCalendarCases() {
  it('uses the saved Austrian holiday calendar in the actual day and week views', async function () {
    const projectId = await createProject('Holiday calendar ' + Random.id())
    FlowRouter.go('settings')
    const country = await waitFor(() => {
      const field = visible('#holidayCountry')
      expect([...field.options].map(option => option.value)).to.include('AT')
      return field
    })
    country.value = 'AT'
    country.dispatchEvent(new Event('change', { bubbles: true }))
    await waitFor(() => expect(enabled('#holidayState').options.length).to.be.greaterThan(1))
    enabled('.js-save').click()
    await waitFor(() => expect(Meteor.user()?.profile?.holidayCountry).to.equal('AT'))

    try {
      // The holiday service returns the current year's dates.
      const year = new Date().getUTCFullYear()
      const newYear = year + '-01-01'
      FlowRouter.go('tracktime', { projectId }, { view: 'd', date: newYear })
      const form = await waitFor(() => {
        const node = visible(day)
        expect(visible('.js-date', node).value).to.include('01.01.' + year)
        expect(visible('.alert.alert-dark', node).textContent.trim()).to.equal('Neujahr')
        return node
      })
      enabled('button.js-next', form).click()
      await waitFor(() => {
        expect(FlowRouter.getQueryParam('date')).to.equal(year + '-01-02')
        expect(form.querySelector('.alert.alert-dark')).to.equal(null)
      })
      enabled('.js-week').click()
      const week = await waitFor(() => {
        const node = visible('.js-next-week').closest('.tab-borders')
        expect(node.querySelectorAll('thead th')).to.have.length(9)
        let view = Blaze.getView(node)
        while (view && view.name !== 'Template.weektable') view = view.parentView
        // The weekly startup subscription can still initialize the current week
        // after the headers first render. Change the date once it has settled.
        expect(view?.templateInstance().subscriptionsReady()).to.equal(true)
        return node
      })
      FlowRouter.setQueryParams({ date: year + '-01-15' })
      await waitFor(() => expect(week.querySelector('thead').textContent).to.match(/15[. /-]01|01[. /-]15/))
      FlowRouter.setQueryParams({ date: newYear })
      await waitFor(() => {
        const headers = [...week.querySelectorAll('th.holiday')]
        expect(headers.filter(h => h.textContent.includes('Neujahr'))).to.have.length(1)
      })
    } finally {
      await Meteor.callAsync('resetUserSettings')
      await waitFor(() => expect(Meteor.user()?.profile?.holidayCountry).to.equal(undefined))
    }
  })

}

export function dayAndActivityCases() {
  it('opens a booking from the day list, changes it and shows the new duration in the project report', async function () {
    const projectId = await createProject('Day list project ' + Random.id())
    const task = 'Original work ' + Random.id()
    const edited = task + ' corrected'
    const date = '2025-03-10'
    await Meteor.callAsync('insertTimeCard', {
      projectId, task, hours: 2, date: new Date(date + 'T00:00:00Z'), user: Meteor.userId(),
    })
    FlowRouter.go('tracktime', { projectId }, { view: 'd', date })
    const form = await waitFor(() => {
      const node = visible(day)
      expect(visible('.js-date', node).value).to.contain('10.03.2025')
      return node
    })
    const entryFor = name => [...form.querySelectorAll('.js-time-row')].find(row =>
      row.textContent.includes(name) && row.getClientRects().length > 0)
    if (!form.querySelector('.js-show-timecards')?.getClientRects().length) {
      enabled('.js-toggle-timecards', form).click()
    }
    const row = await waitFor(() => {
      const result = entryFor(task)
      expect(result).to.be.an.instanceof(HTMLElement)
      return result
    })
    row.click()
    const edit = await waitFor(() => enabled('.popover.show .js-edit-time-entry', form))
    const modal = form.querySelector('#edit-tc-entry-modal') ?? document.querySelector('#edit-tc-entry-modal')
    let open = false
    modal.addEventListener('shown.bs.modal', () => { open = true }, { once: true })
    edit.click()
    await waitFor(() => {
      expect(open).to.equal(true)
      expect(visible('.js-tasksearch-input', modal).value).to.equal(task)
      expect(visible('#hours', modal).value).to.match(/^2(?:[.,]0+)?$/)
    })
    fill('.js-tasksearch-input', edited, modal)
    fill('#hours', '2.75', modal)
    enabled('.js-save', modal).click()
    await waitFor(() => {
      expect(modal.classList.contains('show')).to.equal(false)
      expect(Timecards.findOne({ projectId, task })).to.equal(undefined)
      expect(entryFor(edited)?.querySelector('.text-centered')?.textContent.trim()).to.match(/^2[.,]750*$/)
    })
    FlowRouter.go('timecards', { projectId }, { activeTab: 'detailed-tab', period: 'all' })
    await waitFor(() => {
      const rows = [...visible('#datatable-container').querySelectorAll('.dt-scrollable .dt-row')]
      expect(rows).to.have.length(1)
      const values = [...rows[0].querySelectorAll('.dt-cell__content')].map(cell => cell.textContent.trim())
      expect(values).to.include(edited)
      expect(values.some(cell => /^2[.,]750*$/.test(cell))).to.equal(true)
    })
  })

  it('records ordinary project changes in the opt-in activity log and filters by project name', async function () {
    expect(Meteor.isAppTest).to.equal(true)
    expect(location.origin).to.equal('http://127.0.0.1:3110')
    FlowRouter.go('administration')
    const settings = await waitFor(() => {
      const tab = visible('#globalsettings.active.show')
      expect(visible('#enableTransactions', tab).checked).to.equal(false)
      return tab
    })
    const label = visible('#enableTransactions', settings).getAttribute('aria-label')
      .replace(/[^\p{L}\p{N}]+$/u, '')
    fill('.js-globalsetting-search', label, settings)
    await waitFor(() => {
      visible('#enableTransactions', settings)
      expect(settings.querySelectorAll('.js-setting-input')).to.have.length(1)
    })
    enabled('#enableTransactions', settings).click()
    enabled('.js-save', settings).click()
    await waitFor(() => expect(Globalsettings.findOne({ name: 'enableTransactions' })?.value).to.equal(true))

    try {
      const first = 'ActivityFirst' + Random.id()
      const second = 'ActivitySecond' + Random.id()
      await createProject(first)
      await createProject(second)
      FlowRouter.go('administration', {}, { activeTab: 'transactions-tab' })
      const tab = await waitFor(() => visible('#transactions.active.show'))
      const shown = () => [...visible('.datatable', tab).querySelectorAll('.dt-scrollable .dt-row')]
        .map(row => row.textContent)
      await waitFor(() => {
        expect(shown().some(row => row.includes(first))).to.equal(true)
        expect(shown().some(row => row.includes(second))).to.equal(true)
      })
      // A regular page-size change applies to the actual audit-log subscription.
      const limit = visible('#limitpicker', tab)
      expect([...limit.options].map(option => option.value)).to.include('10')
      limit.value = '10'
      limit.dispatchEvent(new Event('change', { bubbles: true }))
      await waitFor(() => {
        expect(FlowRouter.getQueryParam('limit')).to.equal('10')
        expect(visible('#limitpicker', tab).value).to.equal('10')
        expect(shown().length).to.be.at.most(10)
        expect(shown().some(row => row.includes(second))).to.equal(true)
      })
      limit.value = '25'
      limit.dispatchEvent(new Event('change', { bubbles: true }))
      await waitFor(() => {
        expect(visible('#limitpicker', tab).value).to.equal('25')
        expect(shown().some(row => row.includes(first))).to.equal(true)
      })
      fill('.js-transaction-search', first, tab)
      await waitFor(() => {
        expect(shown().some(row => row.includes(first))).to.equal(true)
        expect(shown().every(row => !row.includes(second))).to.equal(true)
      })
      fill('.js-transaction-search', '', tab)
      await waitFor(() => expect(shown().some(row => row.includes(second))).to.equal(true))
    } finally {
      FlowRouter.go('administration')
      await waitFor(() => enabled('.js-reset[data-setting-name="enableTransactions"]', visible('#globalsettings.active.show'))).then(button => button.click())
      await waitFor(() => {
        expect(Globalsettings.findOne({ name: 'enableTransactions' })?.value).to.equal(false)
        expect(document.querySelector('#transactions-tab')).to.equal(null)
      })
    }
  })
}
