import { expect } from 'chai'
import { FlowRouter } from 'meteor/ostrio:flow-router-extra'
import { Meteor } from 'meteor/meteor'
import { Random } from 'meteor/random'
import dayjs from 'dayjs'
import Tasks from '../../imports/api/tasks/tasks.js'
import Projects from '../../imports/api/projects/projects.js'
import Timecards from '../../imports/api/timecards/timecards.js'
import { getGlobalSetting } from '../../imports/utils/frontend_helpers.js'
import { cleanupProjectFixture, createProject, enabled, fill, visible, waitFor } from './browser-helpers.js'

const trackingForm = 'form:has(.js-toggle-timecards)'

function addEntry(projectId, task, date, hours) {
  return Meteor.callAsync('insertTimeCard', { projectId, task, date, hours, user: Meteor.userId() })
}

export function taskPickerCases() {
  it('filters inline task suggestions literally, clears the input and saves the chosen suggestion', async function () {
    const suffix = Random.id()
    const projectId = await createProject('Inline task suggestions ' + suffix)
    const matchingTask = 'Design (QA)+ ' + suffix
    const similarTask = 'Design QA ' + suffix
    const date = new Date(Date.now() - 86400000)
    await addEntry(projectId, matchingTask, date, 1)
    await addEntry(projectId, similarTask, date, 2)

    FlowRouter.go('tracktime', { projectId }, { view: 'd' })
    const form = await waitFor(() => {
      const current = visible(trackingForm)
      visible('.js-target-project[data-value="' + projectId + '"]', current)
      visible('.js-tasksearch-input.dropdown-toggle', current)
      return current
    })
    const field = visible('.js-tasksearch-input', form)
    const choose = () => [...field.parentElement.querySelectorAll('.dropdown-menu.show button.dropdown-item')]
    const labels = () => choose().map(button => button.dataset.label)
    const type = value => {
      fill('.js-tasksearch-input', value, form)
      field.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'a' }))
    }

    const waitForResults = async (value, expected) => {
      type(value)
      await waitFor(() => {
        const tasks = Tasks.find({ userId: Meteor.userId(), name: { $in: expected } }).fetch()
        expect(tasks.map(task => task.name)).to.have.members(expected)
        field.dispatchEvent(new Event('input', { bubbles: true }))
        expect(labels()).to.have.members(expected)
      })
    }

    field.focus()
    // An empty query may be capped by tasks from other projects. Search for
    // this fixture's unique suffix instead of assuming it is in the top ten.
    await waitForResults(suffix, [matchingTask, similarTask])
    await waitForResults('(qa)+ ' + suffix, [matchingTask])
    field.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape', keyCode: 27 }))
    expect(labels()).to.deep.equal([])
    type('')
    expect(field.value).to.equal('')

    await waitForResults('(qa)+ ' + suffix, [matchingTask])
    choose()[0].click()
    expect(field.value).to.equal(matchingTask)
    expect(labels()).to.deep.equal([])
    fill('#hours', '0.5', form)
    enabled('.js-save', form).click()
    await waitFor(() => {
      enabled('.js-save', form)
      expect(visible('#hours', form).value).to.equal('')
      visible('#tracktime-time_tracked', form)
    })
    FlowRouter.go('timecards', { projectId }, { activeTab: 'detailed-tab', period: 'all' })
    await waitFor(() => {
      const rows = [...visible('#datatable-container').querySelectorAll('.dt-scrollable .dt-row')]
        .map(row => [...row.querySelectorAll('.dt-cell__content')].map(cell => cell.textContent.trim()))
      expect(rows.filter(cells => cells.includes(matchingTask))).to.have.length(2)
      expect(rows.filter(cells => cells.includes(similarTask))).to.have.length(1)
      expect(rows.some(cells => cells.includes(matchingTask) && cells.some(value => /^0[.,]50*$/.test(value)))).to.equal(true)
    })
  })

  it('changes the task picker result limit and treats search punctuation literally', async function () {
    const suffix = Random.id()
    const projectId = await createProject('Task picker limits ' + suffix)
    const prefix = 'Picker (Review)+ ' + suffix
    const names = Array.from({ length: 12 }, (_, index) => prefix + ' ' + String(index).padStart(2, '0'))
    const differentName = 'Picker Review ' + suffix
    const date = new Date(Date.now() - 2 * 86400000)
    for (const name of [...names, differentName]) {
      await addEntry(projectId, name, date, 1)
    }

    FlowRouter.go('tracktime', { projectId }, { view: 'd' })
    const form = await waitFor(() => {
      const current = visible(trackingForm)
      visible('.js-target-project[data-value="' + projectId + '"]', current)
      enabled('.js-show-task-select-popup', current)
      return current
    })
    enabled('.js-show-task-select-popup', form).click()
    const popup = await waitFor(() => visible('#taskSelectPopup.show'))
    const tab = enabled('#local-tab', popup)
    if (!tab.classList.contains('active')) tab.click()
    const currentNames = () => [...visible('#local.active.show', popup).querySelectorAll('.js-select-task')]
      .map(button => button.dataset.task)
    const search = (value) => {
      fill('#taskSelectSearch', value, popup)
      visible('#taskSelectSearch', popup).dispatchEvent(new KeyboardEvent('keyup', { bubbles: true }))
    }
    const changeLimit = (value) => {
      const field = visible('#limitSelection', popup)
      field.value = value
      field.dispatchEvent(new Event('change', { bubbles: true }))
    }

    changeLimit('10')
    search(prefix.toLowerCase())
    await waitFor(() => {
      const results = currentNames()
      expect(results).to.have.length(10)
      expect(names).to.include.members(results)
    })
    changeLimit('25')
    await waitFor(() => expect(currentNames()).to.have.members(names))
    search(prefix + ' no match')
    await waitFor(() => expect(currentNames()).to.deep.equal([]))
    search(prefix + ' 11')
    const match = await waitFor(() => {
      expect(currentNames()).to.deep.equal([names.at(-1)])
      return enabled('#local .js-select-task', popup)
    })
    match.click()
    await waitFor(() => {
      expect(popup.classList.contains('show')).to.equal(false)
      expect(visible('.js-tasksearch-input', form).value).to.equal(names.at(-1))
    })
  })

  it('finds saved tasks by name and can reuse one in a new booking', async function () {
    const id = Random.id()
    const projectId = await createProject('Task picker ' + id)
    const matchingTask = 'Design review ' + id
    const differentTask = 'Customer meeting ' + id
    const date = new Date(Date.now() - 86400000)
    await addEntry(projectId, matchingTask, date, 1)
    await addEntry(projectId, differentTask, date, 2)
    FlowRouter.go('tracktime', { projectId }, { view: 'd' })
    const form = await waitFor(() => {
      const current = visible(trackingForm)
      visible('.js-target-project[data-value="' + projectId + '"]', current)
      enabled('.js-show-task-select-popup', current)
      return current
    })
    enabled('.js-show-task-select-popup', form).click()
    const popup = await waitFor(() => visible('#taskSelectPopup.show'))
    const localTab = enabled('#local-tab', popup)
    if (!localTab.classList.contains('active')) localTab.click()
    // The popup preserves the previous search between openings.
    fill('#taskSelectSearch', '', popup)
    visible('#taskSelectSearch', popup).dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'Backspace' }))
    const limit = visible('#limitSelection', popup)
    limit.value = '25'
    limit.dispatchEvent(new Event('change', { bubbles: true }))
    await waitFor(() => {
      const panel = visible('#local.active.show', popup)
      enabled('[data-task="' + matchingTask + '"]', panel)
      enabled('[data-task="' + differentTask + '"]', panel)
    })
    fill('#taskSelectSearch', 'Design review ' + id, popup)
    visible('#taskSelectSearch', popup).dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'w' }))
    const match = await waitFor(() => {
      expect([...popup.querySelectorAll('#local .js-select-task')].map(button => button.dataset.task))
        .to.deep.equal([matchingTask])
      return enabled('[data-task="' + matchingTask + '"]', popup)
    })
    match.click()
    await waitFor(() => {
      expect(popup.classList.contains('show')).to.equal(false)
      expect(visible('.js-tasksearch-input', form).value).to.equal(matchingTask)
    })
    fill('#hours', '0.75', form)
    enabled('.js-save', form).click()
    await waitFor(() => {
      enabled('.js-save', form)
      expect(visible('#hours', form).value).to.equal('')
      visible('#tracktime-time_tracked', form)
    })
    FlowRouter.go('timecards', { projectId }, { activeTab: 'detailed-tab', period: 'all' })
    await waitFor(() => {
      const rows = [...visible('#datatable-container').querySelectorAll('.dt-scrollable .dt-row')]
        .map(row => [...row.querySelectorAll('.dt-cell__content')].map(cell => cell.textContent.trim()))
        .filter(cells => cells.includes(matchingTask))
      expect(rows).to.have.length(2)
      expect(rows.some(cells => cells.some(value => /^0[.,]750*$/.test(value)))).to.equal(true)
    })
  })
}

export function timelineCases() {
  before(async function () {
    // All preceding cases have finished. The shared synthetic account has
    // accumulated many projects; the weekly table would issue a read for
    // every active project simultaneously. Archive old owned test fixtures,
    // preserving their bookings and the product's ordinary rate limits.
    expect(Meteor.isAppTest).to.equal(true)
    expect(location.origin).to.equal('http://127.0.0.1:3110')
    expect(Meteor.user()?.emails?.[0]?.address).to.match(/^titra-client-[A-Za-z0-9]+@example\.invalid$/)
    FlowRouter.go('profile')
    await waitFor(() => visible('#avatarColor'))
    const handle = Meteor.subscribe('myprojects', {})
    try {
      await waitFor(() => expect(handle.ready()).to.equal(true))
      const selector = { userId: Meteor.userId(), archived: { $ne: true } }
      const fixtures = Projects.find(selector).fetch().map(project => project._id)
      for (let i = 0; i < fixtures.length; i++) {
        await Meteor.callAsync('archiveProject', { projectId: fixtures[i] })
        if ((i + 1) % 20 === 0) await new Promise(resolve => setTimeout(resolve, 350))
      }
      await waitFor(() => expect(Projects.find(selector).count()).to.equal(0))
    } finally {
      handle.stop()
    }
  })
  it('keeps a booking visible across day, week and timeline without saving a draft', async function () {
    const suffix = Random.id()
    const name = 'Switch tracking views ' + suffix
    const task = 'Existing booking ' + suffix
    const draft = 'Unsaved booking ' + suffix
    const projectId = await createProject(name)
    const today = dayjs.utc().startOf('day')
    const date = today.format('YYYY-MM-DD')
    const day = () => visible(trackingForm)
    const activeTab = (name, view) => waitFor(() => {
      visible('.nav-tabs .' + name + '.active')
      expect(FlowRouter.getQueryParam('view')).to.equal(view)
      expect(FlowRouter.getQueryParam('date')).to.equal(date)
    })
    const verifyDailyRow = async () => {
      const form = await waitFor(day)
      if (!form.querySelector('.js-show-timecards')?.getClientRects().length) {
        enabled('.js-toggle-timecards', form).click()
      }
      await waitFor(() => {
        const rows = [...visible('.js-show-timecards', form).querySelectorAll('.js-time-row')]
        const matches = rows.filter(node => [...node.querySelectorAll('[title]')].some(item => item.title === task))
        expect(matches).to.have.length(1)
        expect(matches[0].textContent).to.include(name)
        expect(matches[0].textContent).to.match(/1[.,]25/)
        expect(rows.some(node => node.textContent.includes(draft))).to.equal(false)
      })
    }
    try {
      await addEntry(projectId, task, today.toDate(), 1.25)
      FlowRouter.go('tracktimewithoutparam', {}, { view: 'd', date })
      await activeTab('js-day', 'd')
      await verifyDailyRow()
      fill('.js-tasksearch-input', draft, day())
      fill('#hours', '2', day())

      enabled('.nav-tabs .js-week').click()
      await activeTab('js-week', 'w')
      visible('.js-next-week')
      await waitFor(() => {
        const nameLink = [...document.querySelectorAll('.js-collapse')]
          .find(link => link.querySelector('[title]')?.title === name)
        expect(nameLink).to.be.an.instanceof(HTMLAnchorElement)
        const row = nameLink.closest('tr')
        expect([...row.querySelectorAll('td')].map(cell => cell.textContent.trim()).filter(value => /^1[.,]250*$/.test(value)))
          .to.have.length(1)
      })

      enabled('.nav-tabs .js-timeline').click()
      await activeTab('js-timeline', 'T')
      await waitFor(() => {
        const table = visible('table:has(tbody .js-add-time-entry-date)')
        const headers = [...table.querySelectorAll('thead th')].map(cell => cell.textContent.trim())
        const column = headers.indexOf(name) - 1
        expect(column).to.be.at.least(0)
        const row = visible('tbody tr[data-date="' + today.format(getGlobalSetting('weekviewDateFormat')) + '"]', table)
        const cell = row.querySelectorAll('td')[column]
        expect([...cell.querySelectorAll('.js-edit-time-entry')].map(node => node.textContent.trim())).to.deep.equal([task + ' (1.25)'])
      })

      enabled('.nav-tabs .js-day').click()
      await activeTab('js-day', 'd')
      await verifyDailyRow()
      expect(visible('#hours', day()).value).to.equal('')
      expect(visible('.js-tasksearch-input', day()).value).to.equal('')
      FlowRouter.go('timecards', { projectId }, { activeTab: 'detailed-tab', period: 'all' })
      await waitFor(() => {
        const entries = Timecards.find({ projectId }).fetch()
        expect(entries.map(({ task, hours, date }) => [task, hours, date.toISOString()])).to.deep.equal([[task, 1.25, today.toISOString()]])
      })
    } finally {
      FlowRouter.go('profile')
      await waitFor(() => visible('#avatarColor'))
      await cleanupProjectFixture(projectId)
    }
  })

  it('separates projects in the timeline and reflects an edited booking', async function () {
    const id = Random.id()
    const first = 'Timeline delivery ' + id
    const second = 'Timeline planning ' + id
    const firstProject = await createProject(first)
    const secondProject = await createProject(second)
    const date = new Date()
    date.setUTCHours(0, 0, 0, 0)
    await addEntry(firstProject, 'Deliver work ' + id, date, 1.25)
    await addEntry(secondProject, 'Plan work ' + id, date, 2.5)
    FlowRouter.go('tracktime', { projectId: '' }, { view: 'T' })

    const badge = (name, task, hours) => {
      const table = visible('table:has(tbody .js-add-time-entry-date)')
      const headers = [...table.querySelectorAll('thead th')].map(cell => cell.textContent.trim())
      const column = headers.indexOf(name) - 1
      expect(column).to.be.at.least(0)
      const row = visible('tbody tr.bg-primary', table)
      const projectCell = row.querySelectorAll('td')[column]
      expect(projectCell).to.be.an.instanceof(HTMLTableCellElement)
      const entry = [...projectCell.querySelectorAll('.js-edit-time-entry')]
        .find(node => node.textContent.trim() === task + ' (' + hours + ')')
      expect(entry, 'entry in the correct project column and date row').to.be.an.instanceof(HTMLElement)
      return entry
    }
    const firstBadge = await waitFor(() => {
      badge(second, 'Plan work ' + id, 2.5)
      return badge(first, 'Deliver work ' + id, 1.25)
    })
    const modal = document.querySelector('#edit-tc-entry-modal')
    let modalShown = false
    modal.addEventListener('shown.bs.modal', () => { modalShown = true }, { once: true })
    firstBadge.click()
    await waitFor(() => {
      expect(modalShown).to.equal(true)
      visible('.js-target-project[data-value="' + firstProject + '"]', modal)
      expect(visible('.js-tasksearch-input', modal).value).to.equal('Deliver work ' + id)
      expect(visible('#hours', modal).value).to.match(/^1[.,]250*$/)
    })
    fill('#hours', '1.75', modal)
    enabled('.js-save', modal).click()
    await waitFor(() => {
      expect(modal.classList.contains('show')).to.equal(false)
      badge(first, 'Deliver work ' + id, 1.75)
      badge(second, 'Plan work ' + id, 2.5)
    })
  })

  it('creates a booking in the selected timeline cell and discards a date-only draft', async function () {
    const suffix = Random.id()
    const name = 'Timeline cell project ' + suffix
    const saved = 'Timeline cell booking ' + suffix
    const discarded = 'Timeline abandoned draft ' + suffix
    const projectId = await createProject(name)
    const today = dayjs.utc().startOf('day')
    const bookingDay = today.subtract(1, 'day')
    await addEntry(projectId, 'Timeline seed ' + suffix, today.toDate(), 0.5)
    FlowRouter.go('tracktime', { projectId: '' }, { view: 'T' })

    const row = () => visible('tbody tr[data-date="' + bookingDay.format(getGlobalSetting('weekviewDateFormat')) + '"]')
    const projectButton = '.js-add-time-entry-project[data-projectid="' + projectId + '"]'
    await waitFor(() => enabled(projectButton, row()))
    const modal = document.querySelector('#edit-tc-entry-modal')
    const open = async (selector) => {
      let shown = false
      modal.addEventListener('shown.bs.modal', () => { shown = true }, { once: true })
      enabled(selector, row()).click()
      return waitFor(() => {
        expect(shown).to.equal(true)
        const active = visible('#edit-tc-entry-modal.show')
        expect(visible('.js-date', active).value).to.equal(bookingDay.format(getGlobalSetting('dateformatVerbose')))
        expect(visible('.js-tasksearch-input', active).value).to.equal('')
        return active
      })
    }
    const projectDraft = await open(projectButton)
    expect(visible('.js-target-project[data-value="' + projectId + '"]', projectDraft).value).to.equal(name)
    fill('.js-tasksearch-input', saved, projectDraft)
    fill('#hours', '1.75', projectDraft)
    let hidden = false
    modal.addEventListener('hidden.bs.modal', () => { hidden = true }, { once: true })
    enabled('.js-save', projectDraft).click()
    await waitFor(() => {
      expect(hidden).to.equal(true)
      const booking = Timecards.findOne({ projectId, task: saved })
      expect(booking?.hours).to.equal(1.75)
      expect(booking.date.toISOString()).to.equal(bookingDay.toISOString())
      const cell = enabled(projectButton, row()).closest('td')
      expect(visible('.js-edit-time-entry[data-tcid="' + booking._id + '"]', cell).textContent.trim()).to.equal(saved + ' (1.75)')
    })

    const dateDraft = await open('.js-add-time-entry-date')
    expect(visible('.js-target-project', dateDraft).value).to.equal('')
    fill('.js-tasksearch-input', discarded, dateDraft)
    fill('#hours', '3', dateDraft)
    hidden = false
    modal.addEventListener('hidden.bs.modal', () => { hidden = true }, { once: true })
    enabled('.btn-close', dateDraft).click()
    await waitFor(() => {
      expect(hidden).to.equal(true)
      expect(Timecards.findOne({ task: discarded })).to.equal(undefined)
      expect(Timecards.find({ projectId }).count()).to.equal(2)
      expect(enabled(projectButton, row()).closest('td').textContent).to.contain(saved)
    })
  })

  it('extends the timeline in both scroll directions and loads bookings for the newly visible days', async function () {
    const suffix = Random.id()
    const name = 'Timeline scroll ' + suffix
    const projectId = await createProject(name)
    const today = dayjs.utc().startOf('day')
    const fmt = getGlobalSetting('weekviewDateFormat')
    const currentTask = 'Current ' + suffix
    const pastTask = 'Earlier ' + suffix
    const futureTask = 'Later ' + suffix
    await addEntry(projectId, currentTask, today.toDate(), 1)
    try {
      FlowRouter.go('tracktime', { projectId: '' }, { view: 'T' })
      const table = () => visible('table:has(tbody .js-add-time-entry-date)')
      const rows = () => [...table().querySelectorAll('tbody tr[data-date]')]
      const row = when => rows().find(element => element.dataset.date === when.format(fmt))
      const booking = (when, task, hours) => {
        const node = row(when)
        expect(node, 'timeline date ' + when.format(fmt)).to.be.an.instanceof(HTMLElement)
        const button = node.querySelector('.js-add-time-entry-project[data-projectid="' + projectId + '"]')
        expect(button).to.be.an.instanceof(HTMLElement)
        const cell = button.closest('td')
        expect([...cell.querySelectorAll('.js-edit-time-entry')].map(entry => entry.textContent.trim()))
          .to.include(task + ' (' + hours + ')')
      }
      await waitFor(() => booking(today, currentTask, 1))
      const edgeDate = node => dayjs.utc(new Date(node.querySelector('.js-add-time-entry-date').dataset.date)).startOf('day')
      const firstDate = edgeDate(rows()[0])
      const lastDate = edgeDate(rows().at(-1))
      expect(firstDate.isValid()).to.equal(true)
      expect(lastDate.isValid()).to.equal(true)
      const past = firstDate.subtract(3, 'day')
      const future = lastDate.add(3, 'day')
      await addEntry(projectId, pastTask, past.toDate(), 2.25)
      await addEntry(projectId, futureTask, future.toDate(), 3.5)
      expect(row(past)).to.equal(undefined)
      expect(row(future)).to.equal(undefined)

      rows().at(-1).scrollIntoView({ block: 'center', behavior: 'instant' })
      await waitFor(() => {
        expect(edgeDate(rows().at(-1)).isAfter(lastDate)).to.equal(true)
        booking(future, futureTask, 3.5)
        booking(today, currentTask, 1)
      })
      rows()[0].scrollIntoView({ block: 'center', behavior: 'instant' })
      await waitFor(() => {
        expect(edgeDate(rows()[0]).isBefore(firstDate)).to.equal(true)
        booking(past, pastTask, 2.25)
        booking(today, currentTask, 1)
        booking(future, futureTask, 3.5)
      })
    } finally {
      FlowRouter.go('profile')
      await waitFor(() => visible('#avatarColor'))
      window.scrollTo(0, 0)
      await cleanupProjectFixture(projectId)
    }
  })

}
