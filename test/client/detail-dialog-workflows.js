import { expect } from 'chai'
import { FlowRouter } from 'meteor/ostrio:flow-router-extra'
import { Meteor } from 'meteor/meteor'
import { Random } from 'meteor/random'
import { t } from '../../imports/utils/i18n.js'
import { getGlobalSetting, getUserSetting } from '../../imports/utils/frontend_helpers.js'
import Projects from '../../imports/api/projects/projects.js'
import Timecards from '../../imports/api/timecards/timecards.js'
import BsDialogs from '../../imports/ui/shared components/bootstrapDialogs.js'
import { cleanupProjectFixture, createProject, enabled, fill, visible, waitFor } from './browser-helpers.js'

const tableSelector = '#datatable-container'

function reportRows() {
  return [...visible(tableSelector).querySelectorAll('.dt-scrollable .dt-row')]
}

function rowFor(task) {
  const match = reportRows().find(row => [...row.querySelectorAll('.dt-cell__content')]
    .some(cell => cell.textContent.trim() === task))
  expect(match, task).to.be.an.instanceof(HTMLElement)
  return match
}

async function setupReport(tasks) {
  const projectId = await createProject('Detailed report ' + Random.id())
  for (const [index, task] of tasks.entries()) {
    await Meteor.callAsync('insertTimeCard', {
      projectId, task, hours: index + 1, user: Meteor.userId(), date: new Date('2025-03-' + (10 + index) + 'T00:00:00Z'),
    })
  }
  FlowRouter.go('timecards', { projectId }, { activeTab: 'detailed-tab', period: 'all' })
  await waitFor(() => {
    expect(reportRows()).to.have.length(tasks.length)
    for (const task of tasks) rowFor(task)
  })
  return projectId
}

function confirmBrowser(value, action) {
  const confirm = window.confirm
  try {
    window.confirm = () => value
    action.click()
  } finally {
    window.confirm = confirm
  }
}

export function detailActionCases() {
  it('narrows the detailed report by search and task filter and restores all rows', async function () {
    const tasks = ['Review design', 'Review implementation', 'Planning']
    await setupReport(tasks)
    const search = '.js-search'
    fill(search, 'Review', visible('#detailed.active'))
    await waitFor(() => {
      expect(reportRows()).to.have.length(2)
      rowFor(tasks[0])
      rowFor(tasks[1])
    })
    fill(search, '', visible('#detailed.active'))
    await waitFor(() => expect(reportRows()).to.have.length(3))

    const header = [...visible(tableSelector).querySelectorAll('.dt-cell--header')]
      .find(cell => cell.querySelector('.dt-cell__content')?.textContent.trim() === t('globals.task'))
    expect(header).to.be.an.instanceof(HTMLElement)
    enabled('.dt-dropdown__toggle', header).click()
    const filter = await waitFor(() => {
      const item = [...document.querySelectorAll('.dt-dropdown__list-item')]
        .find(node => node.textContent.trim() === 'Filter')
      expect(item).to.be.an.instanceof(HTMLElement)
      expect(item.getClientRects().length).to.be.greaterThan(0)
      return item
    })
    filter.click()
    const modal = await waitFor(() => {
      const active = visible('#filterModal.show')
      expect(getComputedStyle(visible('.modal-dialog', active)).transform).to.equal('none')
      return active
    })
    const select = visible('#genericFilter', modal)
    expect([...select.options].map(option => option.value)).to.have.members(tasks)
    select.value = tasks[1]
    enabled('#saveFilter', modal).click()
    await waitFor(() => {
      expect(modal.classList.contains('show')).to.equal(false)
      expect(reportRows()).to.have.length(1)
      rowFor(tasks[1])
    })
    enabled('#detailed .js-remove-filters').click()
    await waitFor(() => {
      expect(reportRows()).to.have.length(3)
      for (const task of tasks) rowFor(task)
    })
  })

  it('pages through a detailed booking report without repeating or dropping bookings', async function () {
    const suffix = Random.id()
    const tasks = Array.from({ length: 12 }, (_, index) => 'Page booking ' + suffix + ' ' + (index + 1))
    const projectId = await setupReport(tasks)
    const pane = visible('#detailed.active')
    const limit = async value => {
      const current = visible('#limitpicker', pane)
      current.value = value
      current.dispatchEvent(new Event('change', { bubbles: true }))
      await waitFor(() => expect(String(FlowRouter.getQueryParam('limit'))).to.equal(value))
    }
    const nav = () => visible('nav[aria-label="Page navigation"]', pane)
    const pageButton = number => {
      const match = [...nav().querySelectorAll('.js-page-number')].find(button => button.textContent.trim() === String(number))
      expect(match, 'report page ' + number).to.be.an.instanceof(HTMLAnchorElement)
      return match
    }
    const verify = (stage, expected) => waitFor(() => {
      expect(reportRows(), stage + '; page=' + FlowRouter.getQueryParam('page')
        + '; limit=' + FlowRouter.getQueryParam('limit')).to.have.length(expected.length)
      for (const task of expected) rowFor(task)
      for (const task of tasks.filter(name => !expected.includes(name))) {
        expect(reportRows().some(row => [...row.querySelectorAll('.dt-cell__content')]
          .some(cell => cell.textContent.trim() === task))).to.equal(false)
      }
    })
    try {
      await limit('10')
      await verify('first page', tasks.slice(2))
      await waitFor(() => {
        expect(pageButton(1).parentElement.classList.contains('active')).to.equal(true)
        expect(visible('.js-previous', nav()).parentElement.classList.contains('disabled')).to.equal(true)
        expect(visible('.js-next', nav()).parentElement.classList.contains('disabled')).to.equal(false)
      })
      enabled('.js-next', nav()).click()
      await waitFor(() => {
        expect(String(FlowRouter.getQueryParam('page'))).to.equal('2')
        expect(pageButton(2).parentElement.classList.contains('active')).to.equal(true)
        expect(visible('.js-next', nav()).parentElement.classList.contains('disabled')).to.equal(true)
      })
      await verify('second page', tasks.slice(0, 2))
      pageButton(1).click()
      await waitFor(() => expect(String(FlowRouter.getQueryParam('page'))).to.equal('1'))
      await verify('first page', tasks.slice(2))

      const selectDateSort = async label => {
        const header = await waitFor(() => {
          const match = [...visible(tableSelector).querySelectorAll('.dt-cell--header')]
            .find(cell => cell.querySelector('.dt-cell__content')?.textContent.trim() === t('globals.date'))
          expect(match).to.be.an.instanceof(HTMLElement)
          return match
        })
        enabled('.dt-dropdown__toggle', header).click()
        const option = await waitFor(() => {
          const match = [...document.querySelectorAll('.dt-dropdown__list-item')]
            .find(item => item.textContent.trim() === label && item.getClientRects().length > 0)
          expect(match, label).to.be.an.instanceof(HTMLElement)
          return match
        })
        option.click()
      }
      await selectDateSort('Sort Ascending')
      await verify('first page after oldest first', tasks.slice(0, 10))
      enabled('.js-next', nav()).click()
      await waitFor(() => expect(String(FlowRouter.getQueryParam('page'))).to.equal('2'))
      await verify('second page after oldest first', tasks.slice(10))

      pageButton(1).click()
      await waitFor(() => expect(String(FlowRouter.getQueryParam('page'))).to.equal('1'))
      await verify('returned to first page, oldest first', tasks.slice(0, 10))
      await selectDateSort('Sort Descending')
      await verify('first page after newest first', tasks.slice(2))
    } finally {
      FlowRouter.go('profile')
      await waitFor(() => visible('#avatarColor'))
      await cleanupProjectFixture(projectId)
    }
  })

  it('passes only filtered report rows to a local outbound fixture and acknowledges a retry', async function () {
    const suffix = Random.id()
    const tasks = ['Delivery ' + suffix, 'Support ' + suffix]
    const destination = { _id: 'local-outbound-' + suffix, description: 'Local report fixture', faIcon: 'fa-table' }
    const original = Meteor.call
    const requests = []
    const responses = ['Local export temporarily unavailable', 'Local export complete']
    let projectId
    Meteor.call = function (method, ...args) {
      if (method === 'outboundinterfaces.get') {
        queueMicrotask(() => args.at(-1)(null, [destination]))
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
      projectId = await setupReport(tasks)
      const pane = visible('#detailed.active')
      fill('.js-search', tasks[1], pane)
      await waitFor(() => {
        expect(reportRows()).to.have.length(1)
        rowFor(tasks[1])
      })
      const booking = Timecards.findOne({ projectId, task: tasks[1] })
      expect(booking?._id).to.be.a('string')
      const target = '.js-outbound-interface[data-interface-id="' + destination._id + '"]'
      const button = enabled(target, pane)
      expect(button.textContent.trim()).to.equal(destination.description)
      expect(requests).to.deep.equal([])
      const toast = document.querySelector('.toast')
      for (const [index, response] of responses.entries()) {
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
        expect(data).to.have.length(1)
        expect(data[0].slice(0, 3)).to.deep.equal([Projects.findOne(projectId).name, '11.03.2025', tasks[1]])
        expect(data[0].at(-1)).to.equal(booking._id)
      }
      expect(requests[1].data).to.deep.equal(requests[0].data)
      expect(Timecards.findOne(booking._id).state).to.equal(booking.state)
    } finally {
      Meteor.call = original
      if (projectId) await cleanupProjectFixture(projectId)
    }
  })

  it('passes invoice filters to a local fixture and shows failure and success separately', async function () {
    this.timeout(35000)
    const flags = ['enableSiwapp', 'showResourceInDetails']
    const previousFlags = flags.map(name => ({ name, value: getGlobalSetting(name) }))
    const projectTask = 'Invoice fixture ' + Random.id()
    const original = Meteor.call
    const requests = []
    const errors = ['Temporary local invoice failure', null]
    let projectId
    const openSettings = async () => {
      FlowRouter.go('settings')
      await waitFor(() => {
        visible('#siwappurl')
        expect(visible('#holidayCountry').options.length).to.be.greaterThan(1)
      })
    }
    const saveSettings = async (url, token) => {
      fill('#siwappurl', url)
      fill('#siwapptoken', token)
      enabled('.js-save').click()
      await waitFor(() => {
        expect(Meteor.user()?.profile?.siwappurl).to.equal(url)
        expect(Meteor.user()?.profile?.siwapptoken).to.equal(token)
      })
    }
    let previous
    Meteor.call = function (method, ...args) {
      if (method === 'sendToSiwapp') {
        // Never forward the invoice RPC, even if a test assertion fails.
        const index = requests.push(args[0]) - 1
        queueMicrotask(() => args.at(-1)(errors[index], 'notifications.siwapp_success'))
        return
      }
      return original.call(this, method, ...args)
    }
    try {
      await Meteor.callAsync('updateGlobalSettings', flags.map(name => ({ name, value: true })))
      await waitFor(() => flags.forEach(name => expect(getGlobalSetting(name), name).to.equal(true)))
      await openSettings()
      previous = ['#siwappurl', '#siwapptoken'].map(selector => visible(selector).value)
      await saveSettings('https://invoice-fixture.invalid', 'local-fixture-token')
      FlowRouter.go('profile')
      await waitFor(() => visible('#avatarColor'))
      projectId = await setupReport([projectTask])
      await waitFor(() => {
        expect([...document.querySelector('#projectselect').selectedOptions].map(option => option.value)).to.deep.equal([projectId])
        expect(document.querySelector('#period').value).to.equal('all')
        for (const selector of ['#resourceselect', '#customerselect']) {
          expect([...document.querySelector(selector).selectedOptions].map(option => option.value)).to.deep.equal(['all'])
        }
      })
      const booking = Timecards.findOne({ projectId, task: projectTask })
      expect(booking?._id).to.be.a('string')
      const toast = document.querySelector('.toast')
      const expectedDates = { startDate: getUserSetting('customStartDate'), endDate: getUserSetting('customEndDate') }
      expect(requests).to.deep.equal([])
      const expectedMessages = [t('notifications.export_failed', { error: errors[0] }), t('notifications.siwapp_success')]
      for (const [index, expected] of expectedMessages.entries()) {
        await waitFor(() => expect(toast.matches('.show, .showing')).to.equal(false))
        let acknowledgement
        const onShown = () => { acknowledgement = toast.querySelector('.toast-body')?.textContent.trim() }
        toast.addEventListener('shown.bs.toast', onShown, { once: true })
        try {
          enabled('#detailed.active .js-invoice').click()
          await waitFor(() => expect(acknowledgement).to.equal(expected))
        } finally {
          toast.removeEventListener('shown.bs.toast', onShown)
        }
        expect(requests).to.have.length(index + 1)
        const { dates, ...filters } = requests[index]
        expect(filters).to.deep.equal({ projectId: [projectId], timePeriod: 'all', userId: ['all'], customer: ['all'] })
        for (const key of ['startDate', 'endDate']) {
          expect(dates[key]).to.be.an.instanceof(Date)
          if (expectedDates[key]) expect(dates[key]).to.deep.equal(expectedDates[key])
        }
      }
      expect(Timecards.findOne(booking._id).state).to.equal(booking.state)
    } finally {
      try {
        if (previous) {
          await openSettings()
          await saveSettings(...previous)
        }
        FlowRouter.go('profile')
        await waitFor(() => visible('#avatarColor'))
        if (projectId) await cleanupProjectFixture(projectId)
      } finally {
        await Meteor.callAsync('updateGlobalSettings', previousFlags)
        await waitFor(() => previousFlags.forEach(({ name, value }) => expect(getGlobalSetting(name), name).to.equal(value)))
        Meteor.call = original
      }
    }
  })

  it('adds a booking straight from the detailed report after discarding a draft', async function () {
    const suffix = Random.id()
    const original = 'Original booking ' + suffix
    const saved = 'Added from report ' + suffix
    const discarded = 'Canceled draft ' + suffix
    const projectId = await setupReport([original])
    const dialog = document.querySelector('#edit-tc-entry-modal')
    const open = async () => {
      let shown = false
      dialog.addEventListener('shown.bs.modal', () => { shown = true }, { once: true })
      enabled('#detailed .js-track-time').click()
      return waitFor(() => {
        expect(shown).to.equal(true)
        const modal = visible('#edit-tc-entry-modal.show')
        visible('.js-target-project[data-value="' + projectId + '"]', modal)
        expect(visible('.js-tasksearch-input', modal).value).to.equal('')
        return modal
      })
    }
    const modal = await open()
    fill('.js-tasksearch-input', discarded, modal)
    fill('#hours', '2.75', modal)
    let hidden = false
    modal.addEventListener('hidden.bs.modal', () => { hidden = true }, { once: true })
    enabled('.btn-close', modal).click()
    await waitFor(() => expect(hidden).to.equal(true))
    expect(reportRows()).to.have.length(1)
    rowFor(original)

    const reopened = await open()
    fill('.js-tasksearch-input', saved, reopened)
    fill('#hours', '1.75', reopened)
    enabled('.js-save', reopened).click()
    await waitFor(() => {
      expect(reopened.classList.contains('show')).to.equal(false)
      expect(reportRows()).to.have.length(2)
      rowFor(original)
      const row = rowFor(saved)
      expect([...row.querySelectorAll('.dt-cell__content')].some(cell => /^1[.,]750*$/.test(cell.textContent.trim()))).to.equal(true)
      expect(Timecards.findOne({ projectId, task: saved })?.hours).to.equal(1.75)
      expect(Timecards.findOne({ projectId, task: discarded })).to.equal(undefined)
    })
  })

  it('marks only matching payable report rows billed and preserves other statuses', async function () {
    const suffix = Random.id()
    const searchTerm = 'Invoice batch ' + suffix
    const tasks = [searchTerm + ' delivery', searchTerm + ' internal', searchTerm + ' previous', 'Separate work ' + suffix]
    const projectId = await setupReport(tasks)
    const cards = tasks.map(task => Timecards.findOne({ projectId, task }))
    const id = index => cards[index]._id
    const state = index => Timecards.findOne(id(index))?.state
    await Meteor.callAsync('setTimeEntriesState', { timeEntries: [id(1)], state: 'notBillable' })
    await Meteor.callAsync('setTimeEntriesState', { timeEntries: [id(2), id(3)], state: 'exported' })
    await waitFor(() => expect([state(1), state(2), state(3)]).to.deep.equal(['notBillable', 'exported', 'exported']))

    const report = visible('#detailed.active')
    fill('.js-search', searchTerm, report)
    await waitFor(() => {
      expect(reportRows()).to.have.length(3)
      tasks.slice(0, 3).forEach(task => rowFor(task))
    })
    const call = Meteor.call
    const requests = []
    const before = cards.map((_, index) => state(index))
    let delivered = false
    const verifyBatch = () => {
      for (const request of requests) expect(request).to.have.members([id(0), id(2)])
    }
    Meteor.call = function rejectFirstBillingWrite(method, ...args) {
      if (method === 'setTimeEntriesState' && args[0]?.state === 'billed') {
        requests.push([...args[0].timeEntries])
        if (requests.length === 1) {
          queueMicrotask(() => {
            args.at(-1)(new Meteor.Error('local-billing-fixture', 'Simulated billing update failure'))
            delivered = true
          })
          return
        }
      }
      return call.call(this, method, ...args)
    }
    try {
      enabled('.js-mark-billed', report).click()
      await waitFor(() => expect(delivered).to.equal(true))
      expect(requests).to.have.length(1)
      verifyBatch()
      expect(cards.map((_, index) => state(index))).to.deep.equal(before)
      expect(rowFor(tasks[0]).textContent).to.contain(t('details.new'))
      expect(rowFor(tasks[2]).textContent).to.contain(t('details.exported'))
      enabled('.js-mark-billed', report).click()
      await waitFor(() => {
        expect(requests).to.have.length(2)
        expect([state(0), state(2)]).to.deep.equal(['billed', 'billed'])
      })
      verifyBatch()
    } finally {
      Meteor.call = call
    }
    await waitFor(() => {
      expect([state(0), state(1), state(2)]).to.deep.equal(['billed', 'notBillable', 'billed'])
      expect(rowFor(tasks[0]).textContent).to.contain(t('details.billed'))
      expect(rowFor(tasks[1]).textContent).to.contain(t('details.notBillable'))
      expect(rowFor(tasks[2]).textContent).to.contain(t('details.billed'))
    })
    fill('.js-search', '', report)
    await waitFor(() => {
      expect(reportRows()).to.have.length(4)
      expect(state(3)).to.equal('exported')
      expect(rowFor(tasks[3]).textContent).to.contain(t('details.exported'))
    })
  })

  it('marks payable rows billed without changing non-billable time and can retry a rejected deletion', async function () {
    const tasks = ['Client delivery', 'Internal coordination']
    const projectId = await setupReport(tasks)
    const cards = tasks.map(task => Timecards.findOne({ projectId, task }))
    await Meteor.callAsync('setTimeEntriesState', { timeEntries: [cards[1]._id], state: 'notBillable' })
    await waitFor(() => expect(rowFor(tasks[1]).textContent).to.contain(t('details.notBillable')))
    enabled('#detailed .js-mark-billed').click()
    await waitFor(() => {
      expect(rowFor(tasks[0]).textContent).to.contain(t('details.billed'))
      expect(rowFor(tasks[1]).textContent).to.contain(t('details.notBillable'))
      expect(Timecards.findOne(cards[0]._id)?.state).to.equal('billed')
      expect(Timecards.findOne(cards[1]._id)?.state).to.equal('notBillable')
    })
    const toast = document.querySelector('.toast')
    expect(toast).to.be.an.instanceof(HTMLElement)
    await waitFor(() => expect(toast.matches('.show, .showing')).to.equal(false))
    const originalCall = Meteor.call
    const requests = []
    const messages = []
    const errorKey = 'notifications.time_entry_rule_failed'
    const onShow = () => messages.push(toast.querySelector('.toast-body')?.textContent.trim())
    toast.addEventListener('show.bs.toast', onShow)
    Meteor.call = function rejectFirstDeletion(method, ...args) {
      if (method === 'deleteTimeCard' && args[0]?.timecardId === cards[0]._id) {
        requests.push(args[0].timecardId)
        if (requests.length === 1) {
          queueMicrotask(() => args.at(-1)(new Meteor.Error('[' + errorKey + ']')))
          return
        }
      }
      return originalCall.apply(this, [method, ...args])
    }
    try {
      confirmBrowser(false, enabled('.js-delete', rowFor(tasks[0])))
      expect(requests, 'cancel does not submit a deletion').to.deep.equal([])
      rowFor(tasks[0])

      confirmBrowser(true, enabled('.js-delete', rowFor(tasks[0])))
      await waitFor(() => expect(messages).to.include(t(errorKey)))
      expect(requests).to.deep.equal([cards[0]._id])
      expect(messages).not.to.include(t('notifications.time_entry_deleted'))
      expect(reportRows()).to.have.length(2)
      expect(Timecards.findOne(cards[0]._id)?.state).to.equal('billed')
      expect(Timecards.findOne(cards[1]._id)?.state).to.equal('notBillable')

      await waitFor(() => expect(toast.matches('.show, .showing')).to.equal(false))
      confirmBrowser(true, enabled('.js-delete', rowFor(tasks[0])))
      await waitFor(() => {
        expect(requests).to.deep.equal([cards[0]._id, cards[0]._id])
        expect(reportRows()).to.have.length(1)
        expect(Timecards.findOne(cards[0]._id)).to.equal(undefined)
        expect(rowFor(tasks[1]).textContent).to.contain(t('details.notBillable'))
      })
    } finally {
      Meteor.call = originalCall
      toast.removeEventListener('show.bs.toast', onShow)
    }
  })
}

async function settledDialog(title) {
  return waitFor(() => {
    const element = [...document.querySelectorAll('.modal.show')]
      .find(node => node.querySelector('.modal-title')?.textContent === title)
    expect(element).to.be.an.instanceof(HTMLElement)
    expect(getComputedStyle(visible('.modal-dialog', element)).transform).to.equal('none')
    return element
  })
}

export function dialogCases() {
  it('collects checked form values and resolves cancel and confirmation in Bootstrap dialogs', async function () {
    const dialog = new BsDialogs({ size: 'lg', fullscreen: 'sm-down', scrollable: true })
    dialog.form('Report toggle fixture', 'Apply', `<form>
      <input data-name="title" value="Delivery">
      <input type="checkbox" name="teams" data-name="design" checked>
      <input type="checkbox" name="teams" data-name="data" checked>
      <input type="checkbox" name="teams" data-name="internal">
      <input type="radio" name="period" value="daily">
      <input type="radio" name="period" value="weekly" checked>
      </form>`)
    const result = dialog.onsubmit()
    const form = await settledDialog('Report toggle fixture')
    visible('.modal-dialog.modal-lg.modal-fullscreen-sm-down.modal-dialog-scrollable', form)
    enabled('.modal-footer .btn-primary', form).click()
    expect(await result).to.deep.equal({ title: 'Delivery', teams: ['design', 'data'], period: 'weekly' })
    await waitFor(() => expect(document.body.contains(form)).to.equal(false))

    const canceledDialog = new BsDialogs({ fullscreen: '' })
    canceledDialog.form('Cancel edited report', 'Apply', '<form><input data-name="title" value="Draft"></form>')
    const canceledResult = canceledDialog.onsubmit()
    const canceledForm = await settledDialog('Cancel edited report')
    visible('.modal-dialog.modal-fullscreen', canceledForm)
    fill('input[data-name="title"]', 'Unsaved change', canceledForm)
    enabled('.btn-close', canceledForm).click()
    expect(await canceledResult).to.equal(false)
    await waitFor(() => expect(canceledForm.isConnected).to.equal(false))

    const decision = new BsDialogs().yesNo('Confirm sample', 'Use weekly periods?')
    const question = await settledDialog('Confirm sample')
    enabled('.modal-footer [data-ret="false"]', question).click()
    expect(await decision).to.equal(false)
    const notice = new BsDialogs({ close: false }).alert('Saved sample', 'The report was saved.')
    const alert = await settledDialog('Saved sample')
    expect(alert.querySelector('.btn-close')).to.equal(null)
    enabled('.modal-footer [data-ret="true"]', alert).click()
    expect(await notice).to.equal(true)
    await waitFor(() => expect(document.querySelectorAll('.modal-backdrop')).to.have.length(0))
  })

  it('keeps a project when its deletion dialog is canceled and removes it after confirmation', async function () {
    const name = 'Disposable deletion ' + Random.id()
    const id = await createProject(name)
    const selector = '#editProjectForm .js-delete-project'
    enabled('#editProjectForm .js-archive-project').click()
    await waitFor(() => enabled(selector))
    const open = async () => {
      enabled(selector).click()
      return settledDialog('')
    }
    const canceled = await open()
    expect(canceled.querySelector('.modal-body').textContent).to.contain(t('notifications.project_delete_confirm'))
    enabled('.modal-footer [data-ret="false"]', canceled).click()
    await waitFor(() => {
      expect(document.body.contains(canceled)).to.equal(false)
      expect(Projects.findOne(id)?.name).to.equal(name)
      expect(FlowRouter.getRouteName()).to.equal('editproject')
    })
    const accepted = await open()
    enabled('.modal-footer [data-ret="true"]', accepted).click()
    await waitFor(() => {
      expect(FlowRouter.getRouteName()).to.equal('projectlist')
      expect(Projects.findOne(id)).to.equal(undefined)
      visible('.js-project-list')
      // Do not immediately leave before the overview has loaded its charts.
      visible('.js-pie-chart-container svg')
      visible('.js-chart-container svg')
    })
  })
}
