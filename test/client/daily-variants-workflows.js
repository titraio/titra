import { expect } from 'chai'
import { Blaze } from 'meteor/blaze'
import { FlowRouter } from 'meteor/ostrio:flow-router-extra'
import { Meteor } from 'meteor/meteor'
import { Random } from 'meteor/random'
import { ReactiveVar } from 'meteor/reactive-var'
import { Template } from 'meteor/templating'
import CustomFields from '../../imports/api/customfields/customfields.js'
import Projects from '../../imports/api/projects/projects.js'
import Timecards from '../../imports/api/timecards/timecards.js'
import { getGlobalSetting } from '../../imports/utils/frontend_helpers.js'
import { t } from '../../imports/utils/i18n.js'
import { cleanupProjectFixture, createProject, enabled, fill, visible, waitFor } from './browser-helpers.js'
import { resetTimePreferences, setTimePreferences } from './project-configuration-workflows.js'

const dayForm = 'form:has(.js-toggle-timecards)'

function key(element, type, name, keyCode) {
  element.dispatchEvent(new KeyboardEvent(type, { key: name, keyCode, bubbles: true, cancelable: true }))
}

async function openDay(projectId, date) {
  FlowRouter.go('tracktime', { projectId }, { view: 'd', date })
  return waitFor(() => {
    expect(FlowRouter.getQueryParam('date')).to.equal(date)
    const form = visible(dayForm)
    visible('.js-target-project[data-value="' + projectId + '"]', form)
    visible('#hours', form)
    return form
  })
}

async function updateSettings(values) {
  await Meteor.callAsync('updateGlobalSettings', Object.entries(values).map(([name, value]) => ({ name, value })))
  await waitFor(() => {
    for (const [name, value] of Object.entries(values)) expect(getGlobalSetting(name)).to.equal(value)
  })
}

async function clickAndWaitForValidationToast(button, message) {
  const toast = document.querySelector('.toast')
  expect(toast, 'Bootstrap toast container').to.be.an.instanceof(HTMLElement)
  await waitFor(() => expect(toast.matches('.show, .showing')).to.equal(false))
  let shownMessage
  const onShown = () => { shownMessage = toast.querySelector('.toast-body')?.textContent.trim() }
  toast.addEventListener('shown.bs.toast', onShown)
  try {
    button.click()
    await waitFor(() => expect(shownMessage).to.equal(message))
  } finally {
    toast.removeEventListener('shown.bs.toast', onShown)
  }
}

export function dailyVariantCases() {
  it('keeps a failed daily booking draft and retries saving and deleting only that booking', async function () {
    const suffix = Random.id()
    const projectId = await createProject('Daily retry ' + suffix)
    const task = 'Retry booking ' + suffix
    const control = 'Control booking ' + suffix
    const day = '2025-03-26'
    const call = Meteor.call
    const message = 'notifications.time_entry_rule_failed'
    const failures = []
    let bookingId
    let controlId
    Meteor.call = function rejectOneLocalBookingWrite(method, ...args) {
      const fields = args[0]
      const ownInstance = method === 'insertTimeCard'
        ? fields?.projectId === projectId && fields.task === task
        : method === 'deleteTimeCard' && bookingId && fields?.timecardId === bookingId
      if (ownInstance && !failures.some(rejection => rejection.method === method)) {
        failures.push({ method, fields: structuredClone(fields) })
        queueMicrotask(() => args.at(-1)(new Meteor.Error('[' + message + ']')))
        return
      }
      return call.call(this, method, ...args)
    }
    try {
      await Meteor.callAsync('insertTimeCard', {
        projectId, task: control, hours: 2.5, date: new Date(day + 'T00:00:00Z'), user: Meteor.userId(),
      })
      const form = await openDay(projectId, day)
      controlId = await waitFor(() => {
        const id = Timecards.findOne({ projectId, task: control })?._id
        expect(id).to.be.a('string')
        return id
      })
      fill('.js-tasksearch-input', task, form)
      fill('#hours', '1.75', form)
      await clickAndWaitForValidationToast(enabled('.js-save', form), t(message))
      expect(failures[0].fields).to.include({ projectId, task, hours: 1.75 })
      expect(Timecards.find({ projectId, task }).count()).to.equal(0)
      expect(visible('.js-tasksearch-input', form).value).to.equal(task)
      expect(visible('#hours', form).value).to.equal('1.75')
      enabled('.js-save', form).click()
      bookingId = await waitFor(() => {
        const rows = Timecards.find({ projectId, task }).fetch()
        expect(rows).to.have.length(1)
        expect(rows[0].hours).to.equal(1.75)
        expect(rows[0].date.toISOString().slice(0, 10)).to.equal(day)
        return rows[0]._id
      })
      if (!form.querySelector('.js-show-timecards')?.getClientRects().length) {
        enabled('.js-toggle-timecards', form).click()
      }
      const entryFor = name => [...form.querySelectorAll('.js-time-row')].find(row =>
        row.textContent.includes(name) && row.getClientRects().length > 0)
      const openRemoval = async () => {
        const row = await waitFor(() => {
          const result = entryFor(task)
          expect(result).to.be.an.instanceof(HTMLElement)
          return result
        })
        row.click()
        return waitFor(() => enabled('.popover.show .js-delete-time-entry', form))
      }
      await clickAndWaitForValidationToast(await openRemoval(), t(message))
      expect(failures[1].fields).to.deep.equal({ timecardId: bookingId })
      expect(entryFor(task)).to.be.an.instanceof(HTMLElement)
      expect(Timecards.findOne(bookingId)?.hours).to.equal(1.75)
      const remove = await openRemoval()
      remove.click()
      await waitFor(() => {
        expect(Timecards.findOne(bookingId)).to.equal(undefined)
        expect(entryFor(task)).to.equal(undefined)
        expect(Timecards.findOne(controlId)?.hours).to.equal(2.5)
        expect(entryFor(control)).to.be.an.instanceof(HTMLElement)
      })
      expect(failures.map(rejection => rejection.method)).to.deep.equal(['insertTimeCard', 'deleteTimeCard'])
    } finally {
      Meteor.call = call
      const remaining = Timecards.find({ projectId, task: { $in: [task, control] } }).fetch()
      for (const entry of remaining) await Meteor.callAsync('deleteTimeCard', { timecardId: entry._id })
      FlowRouter.go('profile')
      await waitFor(() => visible('#avatarColor'))
      await cleanupProjectFixture(projectId)
    }
  })

  it('keeps an existing daily booking intact when an edit clears its start time', async function () {
    const projectId = await createProject('Edit start time ' + Random.id())
    const task = 'Edited start time ' + Random.id()
    const day = '2025-03-12'
    const oldStart = day + 'T09:30:00.000Z'
    const newStart = day + 'T13:15:00.000Z'
    const previous = getGlobalSetting('useStartTime')
    try {
      await updateSettings({ useStartTime: true })
      await Meteor.callAsync('insertTimeCard', {
        projectId, task, hours: 2, date: new Date(oldStart), user: Meteor.userId(),
      })
      const form = await openDay(projectId, day)
      if (!form.querySelector('.js-show-timecards')?.getClientRects().length) {
        enabled('.js-toggle-timecards', form).click()
      }
      const row = await waitFor(() => {
        const node = [...form.querySelectorAll('.js-time-row')].find(item => item.textContent.includes(task))
        expect(node).to.be.an.instanceof(HTMLElement)
        return node
      })
      row.click()
      const edit = await waitFor(() => enabled('.popover.show .js-edit-time-entry', form))
      const modal = document.querySelector('#edit-tc-entry-modal')
      let shown = false
      modal.addEventListener('shown.bs.modal', () => { shown = true }, { once: true })
      edit.click()
      const original = await waitFor(() => {
        expect(shown).to.equal(true)
        expect(visible('#startTime', modal).value).to.equal('09:30')
        expect(visible('#hours', modal).value).to.match(/^2(?:[.,]0+)?$/)
        const entry = Timecards.findOne({ projectId, task })
        expect(entry?.date.toISOString()).to.equal(oldStart)
        return entry._id
      })
      fill('#startTime', '', modal)
      fill('#hours', '2.75', modal)
      await clickAndWaitForValidationToast(enabled('.js-save', modal), t('notifications.check_time_input'))
      expect(modal.classList.contains('show')).to.equal(true)
      expect(Timecards.findOne(original).date.toISOString()).to.equal(oldStart)
      expect(Timecards.findOne(original).hours).to.equal(2)

      fill('#startTime', '13:15', modal)
      const call = Meteor.call
      let rejected
      Meteor.call = function rejectOneLocalUpdate(method, ...args) {
        if (method === 'updateTimeCard' && args[0]?._id === original && !rejected) {
          rejected = structuredClone(args[0])
          queueMicrotask(() => args.at(-1)(new Meteor.Error('[notifications.time_entry_rule_failed]')))
          return
        }
        return call.call(this, method, ...args)
      }
      try {
        await clickAndWaitForValidationToast(enabled('.js-save', modal), t('notifications.time_entry_rule_failed'))
        expect(rejected).to.include({ _id: original, projectId, task, hours: 2.75 })
        expect(rejected.date.toISOString()).to.equal(newStart)
        expect(modal.classList.contains('show')).to.equal(true)
        expect(visible('#startTime', modal).value).to.equal('13:15')
        expect(visible('#hours', modal).value).to.equal('2.75')
        expect(Timecards.findOne(original).date.toISOString()).to.equal(oldStart)
        expect(Timecards.findOne(original).hours).to.equal(2)
        enabled('.js-save', modal)
      } finally {
        Meteor.call = call
      }
      enabled('.js-save', modal).click()
      await waitFor(() => {
        expect(modal.getClientRects().length).to.equal(0)
        expect(Timecards.findOne(original)?.date.toISOString()).to.equal(newStart)
        expect(Timecards.findOne(original)?.hours).to.equal(2.75)
        expect(Timecards.find({ projectId, task }).count()).to.equal(1)
      })
    } finally {
      await updateSettings({ useStartTime: previous })
    }
  })


  it('opens a saved booking from its direct edit link and updates only that booking', async function () {
    const suffix = Random.id()
    const name = 'Direct edit ' + suffix
    const projectId = await createProject(name)
    const task = 'Directly edited ' + suffix
    const other = 'Unchanged booking ' + suffix
    const day = '2025-03-19'
    const date = new Date(day + 'T00:00:00.000Z')
    const entryIds = []
    try {
      await openDay(projectId, day)
      for (const [label, hours] of [[task, 2], [other, 1]]) {
        await Meteor.callAsync('insertTimeCard', { projectId, task: label, hours, date, user: Meteor.userId() })
        entryIds.push(await waitFor(() => {
          const entry = Timecards.findOne({ projectId, task: label })
          expect(entry?.hours).to.equal(hours)
          return entry._id
        }))
      }
      const [id] = entryIds
      FlowRouter.go('/edit/timecard/' + id)
      const form = await waitFor(() => {
        expect(FlowRouter.getRouteName()).to.equal('edittime')
        expect(document.title).to.equal('titra - edit time')
        const editor = visible('form:has(.js-date):not(:has(.js-toggle-timecards))')
        expect(visible('.js-target-project', editor).dataset.value).to.equal(projectId)
        expect(visible('.js-target-project', editor).value).to.equal(name)
        expect(visible('.js-tasksearch-input', editor).value).to.equal(task)
        expect(visible('#hours', editor).value).to.match(/^2(?:[.,]0+)?$/)
        return editor
      })
      fill('#hours', '2.5', form)
      enabled('.js-save', form).click()
      await waitFor(() => {
        expect(Timecards.findOne(id)?.hours).to.equal(2.5)
        enabled('.js-save', form)
      })
      await openDay(projectId, day)
      await waitFor(() => {
        const entries = Timecards.find({ projectId, task: { $in: [task, other] } }).fetch()
        expect(entries).to.have.length(2)
        expect(entries.find(entry => entry._id === id)).to.include({ projectId, task, hours: 2.5 })
        expect(entries.find(entry => entry._id === entryIds[1])).to.include({ projectId, task: other, hours: 1 })
        expect(entries.map(entry => entry.date.toISOString())).to.deep.equal([date.toISOString(), date.toISOString()])
      })
    } finally {
      FlowRouter.go('profile')
      await waitFor(() => visible('#avatarColor'))
      for (const timecardId of entryIds) await Meteor.callAsync('deleteTimeCard', { timecardId })
      await cleanupProjectFixture(projectId)
    }
  })

  it('loads the saved dropdown value when reopening a daily booking and updates that same entry', async function () {
    const field = 'DeliveryStage' + Random.id()
    const task = 'Project delivery ' + Random.id()
    const day = '2025-03-19'
    const destinationName = 'Destination Café ' + Random.id()
    const destinationId = await createProject(destinationName)
    const projectId = await createProject('Custom delivery stage ' + Random.id())
    const originalDate = new Date(day + 'T00:00:00Z')
    const fields = { classname: 'time_entry', name: field, type: 'text', desc: 'Delivery stage', possibleValues: ['Review', 'Ready', 'Delivered'] }
    await Meteor.callAsync('addCustomField', fields)
    const handle = Meteor.subscribe('customfieldsForClass', { classname: fields.classname })
    let fieldId
    try {
      fieldId = await waitFor(() => {
        expect(handle.ready()).to.equal(true)
        const id = CustomFields.findOne({ name: field })?._id
        expect(id).to.be.a('string')
        return id
      })
      await Meteor.callAsync('insertTimeCard', {
        projectId, task, hours: 2, date: originalDate, user: Meteor.userId(), customfields: { [field]: 'Ready' },
      })
      const form = await openDay(projectId, day)
      if (!form.querySelector('.js-show-timecards')?.getClientRects().length) {
        enabled('.js-toggle-timecards', form).click()
      }
      const row = await waitFor(() => {
        const node = [...form.querySelectorAll('.js-time-row')].find(item => item.textContent.includes(task))
        expect(node).to.be.an.instanceof(HTMLElement)
        return node
      })
      const entry = await waitFor(() => {
        const record = Timecards.findOne({ projectId, task })
        expect(record?.[field]).to.equal('Ready')
        return record
      })
      row.click()
      const edit = await waitFor(() => enabled('.popover.show .js-edit-time-entry', form))
      const modal = document.querySelector('#edit-tc-entry-modal')
      let shown = false
      modal.addEventListener('shown.bs.modal', () => { shown = true }, { once: true })
      edit.click()
      const select = await waitFor(() => {
        expect(shown).to.equal(true)
        const dropdown = visible('#' + field, modal)
        expect([...dropdown.options].map(option => option.value)).to.deep.equal(fields.possibleValues)
        expect(dropdown.value).to.equal('Ready')
        return dropdown
      })
      select.value = 'Delivered'
      select.dispatchEvent(new Event('change', { bubbles: true }))
      enabled('.js-save', modal).click()
      await waitFor(() => {
        expect(modal.getClientRects().length).to.equal(0)
        expect(Timecards.findOne(entry._id)).to.include({ projectId, task, hours: 2, [field]: 'Delivered' })
        expect(Timecards.find({ projectId, task }).count()).to.equal(1)
      })

      const before = Timecards.findOne(entry._id).date.toISOString()
      const current = await waitFor(() => {
        const match = [...form.querySelectorAll('.js-time-row')].find(item => item.textContent.includes(task))
        expect(match).to.be.an.instanceof(HTMLElement)
        return match
      })
      current.click()
      const move = await waitFor(() => enabled('.popover.show .js-edit-time-entry', form))
      shown = false
      modal.addEventListener('shown.bs.modal', () => { shown = true }, { once: true })
      move.click()
      const picker = await waitFor(() => {
        expect(shown).to.equal(true)
        const input = visible('.js-target-project.dropdown-toggle', modal)
        expect(input.dataset.value).to.equal(projectId)
        return input
      })
      picker.focus()
      fill('.js-target-project', destinationName.replace('Café', 'CAFE'), modal)
      const chosen = await waitFor(() => {
        const items = [...visible('.dropdown-menu.show', picker.parentElement).querySelectorAll('button.dropdown-item')]
        expect(items.map(item => item.dataset.value)).to.deep.equal([destinationId])
        return items[0]
      })
      // A real click focuses the option first and blurs the input.
      chosen.focus()
      chosen.click()
      await waitFor(() => {
        expect(picker.dataset.value, 'project selected in modal').to.equal(destinationId)
        expect(picker.value).to.equal(destinationName)
        expect(FlowRouter.getParam('projectId'), 'project in the outer route').to.equal(projectId)
        expect(visible('#' + field, modal).value).to.equal('Delivered')
      })
      enabled('.js-save', modal).click()
      await waitFor(() => expect(modal.getClientRects().length).to.equal(0))
      FlowRouter.go('timecards', { projectId: destinationId }, { activeTab: 'detailed-tab', period: 'all' })
      await waitFor(() => {
        const rows = [...visible('#datatable-container').querySelectorAll('.dt-scrollable .dt-row')]
        expect(rows).to.have.length(1)
        expect(rows[0].textContent).to.contain(task)
        const updated = Timecards.findOne(entry._id)
        expect(updated).to.include({ projectId: destinationId, task, hours: 2, [field]: 'Delivered' })
        expect(updated.date.toISOString()).to.equal(before)
      })
    } finally {
      if (fieldId) await Meteor.callAsync('removeCustomField', { _id: fieldId })
      handle.stop()
    }
  })

  it('requires selecting a project, rejects incomplete arithmetic and saves a decimal-comma calculation', async function () {
    const name = 'Daily selection ' + Random.id()
    const projectId = await createProject(name)
    const date = '2025-03-12'
    const task = 'Calculated duration ' + Random.id()
    try {
      await setTimePreferences('h', 2, 0)
      FlowRouter.go('tracktimewithoutparam', {}, { date, view: 'd' })
      const form = await waitFor(() => {
        const node = visible(dayForm)
        expect(visible('.js-target-project', node).value).to.equal('')
        visible('#hours', node)
        return node
      })
      await clickAndWaitForValidationToast(enabled('.js-save', form), t('notifications.select_project'))
      expect(visible('.js-target-project', form).classList.contains('is-invalid')).to.equal(true)
      fill('.js-target-project', name, form)
      const choice = await waitFor(() => enabled('.dropdown-menu.show .dropdown-item[data-value="' + projectId + '"]', form))
      choice.click()
      const chosenForm = await waitFor(() => {
        const node = visible(dayForm)
        expect(FlowRouter.getParam('projectId')).to.equal(projectId)
        const input = visible('.js-target-project[data-value="' + projectId + '"]', node)
        expect(input.value).to.equal(name)
        expect(input.classList.contains('is-invalid')).to.equal(false)
        return node
      })
      fill('.js-tasksearch-input', task, chosenForm)
      fill('#hours', '1+', chosenForm)
      await clickAndWaitForValidationToast(enabled('.js-save', chosenForm), t('notifications.check_time_input'))
      expect(visible('#hours', chosenForm).value).to.equal('1+')
      expect(Timecards.findOne({ projectId, task })).to.equal(undefined)
      fill('#hours', '1,5 + 0.25', chosenForm)
      enabled('.js-save', chosenForm).click()
      await waitFor(() => {
        expect(Timecards.findOne({ projectId, task })?.hours).to.equal(1.75)
        expect(visible('#hours', chosenForm).value).to.equal('')
      })
    } finally {
      await resetTimePreferences()
    }
  })

  it('converts minute and day entries and persists the chosen start, rate and custom value', async function () {
    const name = 'DeliveryCode' + Random.id()
    const fields = { allowIndividualTaskRates: true, useStartTime: true }
    const previous = Object.fromEntries(Object.keys(fields).map(field => [field, getGlobalSetting(field)]))
    const projectId = await createProject('Rated entries ' + Random.id())
    await Meteor.callAsync('addCustomField', { classname: 'time_entry', name, type: 'text', desc: 'Delivery code' })
    let fieldId
    try {
      await updateSettings(fields)
      for (const [unit, amount, hours, date] of [['m', '1:30', 1.5, '2025-03-04'], ['d', '0.5', 3.75, '2025-03-05']]) {
        await setTimePreferences(unit, 2, 0)
        const task = 'Rated ' + unit + ' ' + Random.id()
        const form = await openDay(projectId, date)
        await waitFor(() => {
          visible('#' + name, form)
          fieldId = CustomFields.findOne({ name })?._id
          expect(fieldId).to.be.a('string')
        })
        fill('.js-tasksearch-input', task, form)
        fill('#hours', amount, form)
        if (unit === 'm') {
          fill('#startTime', '', form)
          await clickAndWaitForValidationToast(enabled('.js-save', form), t('notifications.check_time_input'))
          expect(Timecards.findOne({ projectId, task })).to.equal(undefined)
        }
        fill('#startTime', '09:15', form)
        fill('#' + name, 'DEL-' + unit, form)
        enabled('.js-show-task-rate', form).click()
        fill('#taskRate', '90.5', form)
        enabled('.js-save', form).click()
        await waitFor(() => {
          const entry = Timecards.findOne({ projectId, task })
          expect(entry).to.include({ hours, taskRate: 90.5, [name]: 'DEL-' + unit })
          expect(entry.date.toISOString()).to.equal(date + 'T09:15:00.000Z')
          expect(visible('#hours', form).value).to.equal('')
          enabled('.js-save', form)
        })
      }
    } finally {
      if (fieldId) await Meteor.callAsync('removeCustomField', { _id: fieldId })
      await updateSettings(previous)
      await resetTimePreferences()
    }
  })

  it('filters and dismisses customer suggestions with the keyboard and saves a pointer choice', async function () {
    const term = 'Customer' + Random.id()
    const customer = term + ' North'
    await Meteor.callAsync('createProject', {
      projectArray: [{ name: 'name', value: 'Customer fixture ' + Random.id() }, { name: 'customer', value: customer }],
    })
    const projectId = await createProject('Keyboard customer ' + Random.id())
    const form = visible('#editProjectForm')
    const input = visible('#customer', form)
    input.focus()
    fill('#customer', term, form)
    key(input, 'keyup', 'r', 82)
    const suggestion = await waitFor(() => {
      const button = enabled('.js-customer-results .js-customer-result', form)
      expect(button.textContent.trim()).to.equal(customer)
      return button
    })
    key(input, 'keyup', 'Escape', 27)
    expect(suggestion.getClientRects().length).to.equal(0)
    key(input, 'keyup', 'r', 82)
    const reopened = await waitFor(() => enabled('.js-customer-results .js-customer-result', form))
    reopened.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
    expect(input.value).to.equal(customer)
    enabled('#save', form).click()
    await waitFor(() => expect(Projects.findOne(projectId)?.customer).to.equal(customer))
  })

  it('books a stored task using Arrow Down and Enter in daily autocomplete', async function () {
    const projectId = await createProject('Keyboard task ' + Random.id())
    const prefix = 'Keyboard' + Random.id()
    const task = prefix + ' review'
    await Meteor.callAsync('insertTimeCard', {
      projectId, task, hours: 2, user: Meteor.userId(), date: new Date('2025-03-03T00:00:00Z'),
    })
    const form = await openDay(projectId, '2025-03-06')
    const input = await waitFor(() => visible('.js-tasksearch-input[data-bs-toggle="dropdown"]', form))
    input.focus()
    fill('.js-tasksearch-input', prefix, form)
    key(input, 'keyup', 'k', 75)
    await waitFor(() => {
      key(input, 'keydown', 'ArrowDown', 40)
      expect(document.activeElement.dataset.label).to.equal(task)
    })
    key(document.activeElement, 'keydown', 'Enter', 13)
    expect(input.value).to.equal(task)
    expect(document.activeElement).to.equal(visible('#hours', form))
    fill('#hours', '1.25', form)
    enabled('.js-save', form).click()
    await waitFor(() => {
      expect(Timecards.findOne({ projectId, task })?.hours).to.equal(1.25)
      expect(visible('#hours', form).value).to.equal('')
      enabled('.js-save', form)
    })
  })

  it('recovers from invalid date input and saves only on the chosen day', async function () {
    const projectId = await createProject('Keyboard daily booking ' + Random.id())
    const task = 'Reviewed on the selected day ' + Random.id()
    const previous = getGlobalSetting('dateformatVerbose')
    try {
      await updateSettings({ dateformatVerbose: 'DD.MM.YYYY' })
      await setTimePreferences('h', 2, 0)
      const form = await openDay(projectId, '2025-03-10')
      await waitFor(() => expect(visible('.js-date', form).value).to.equal('10.03.2025'))
      fill('.js-date', '', form)
      expect(FlowRouter.getQueryParam('date')).to.equal('2025-03-10')
      const today = new Date().toISOString().slice(0, 10)
      fill('.js-date', 'not a date', form)
      await waitFor(() => {
        expect(FlowRouter.getQueryParam('date')).to.equal(today)
        expect(visible('.js-date', form).value).to.equal(today.split('-').reverse().join('.'))
        expect(Timecards.find({ projectId }).count()).to.equal(0)
      })
      fill('.js-date', '12.03.2025', form)
      await waitFor(() => {
        expect(FlowRouter.getQueryParam('date')).to.equal('2025-03-12')
        expect(visible('.js-date', form).value).to.equal('12.03.2025')
      })

      enabled('.js-open-calendar', form).click()
      const nextDay = await waitFor(() => {
        const picker = visible('.dp-modal')
        const candidate = [...picker.querySelectorAll('.dp-day:not(.dp-edge-day)')]
          .find(button => button.textContent.trim() === '13')
        expect(candidate).to.be.an.instanceof(HTMLButtonElement)
        return candidate
      })
      nextDay.click()
      await waitFor(() => {
        expect(FlowRouter.getQueryParam('date')).to.equal('2025-03-13')
        expect(visible('.js-date', form).value).to.equal('13.03.2025')
      })

      fill('.js-tasksearch-input', task, form)
      fill('#hours', '1.50', form)
      key(visible('#hours', form), 'keydown', 'Enter', 13)
      await waitFor(() => {
        const saved = Timecards.findOne({ projectId, task })
        expect(saved?.date.toISOString().slice(0, 10)).to.equal('2025-03-13')
        expect(saved?.hours).to.equal(1.5)
        expect(visible('#hours', form).value).to.equal('')
      })
    } finally {
      await updateSettings({ dateformatVerbose: previous })
      await resetTimePreferences()
    }
  })

  it('saves by Command+S and switches between day and week without intercepting typing', async function () {
    const projectId = await createProject('Tracking shortcuts ' + Random.id())
    const date = '2025-03-12'
    // Prior synthetic key events may not have a keyup; simulate returning to the tab.
    window.dispatchEvent(new FocusEvent('focus'))
    const press = (target, letter, metaKey = false) => {
      const keyCode = letter.toUpperCase().charCodeAt(0)
      const event = new KeyboardEvent('keydown', { key: letter, keyCode, metaKey, bubbles: true, cancelable: true })
      target.dispatchEvent(event)
      target.dispatchEvent(new KeyboardEvent('keyup', { key: letter, keyCode, metaKey: false, bubbles: true, cancelable: true }))
      return event.defaultPrevented
    }
    try {
      const form = await openDay(projectId, date)
      const taskInput = visible('#task', form)
      taskInput.focus()
      expect(document.activeElement).to.equal(taskInput)
      expect(press(taskInput, 'w'), 'typing must not trigger the week shortcut').to.equal(false)
      expect(FlowRouter.getQueryParam('view')).to.equal('d')
      visible('.js-day.active')
      taskInput.blur()
      const task = 'Shortcut save ' + Random.id()
      fill('.js-tasksearch-input', task, form)
      fill('#hours', '1.25', form)
      enabled('.js-save', form)
      document.activeElement?.blur()
      expect(press(document.body, 's', true), 'Command+S must be handled').to.equal(true)
      const booking = await waitFor(() => {
        const rows = Timecards.find({ projectId, task }).fetch()
        expect(rows).to.have.length(1)
        expect(rows[0].hours).to.equal(1.25)
        expect(rows[0].date.toISOString().slice(0, 10)).to.equal(date)
        return rows[0]
      })
      expect(visible('#hours', form).value).to.equal('')
      await Meteor.callAsync('deleteTimeCard', { timecardId: booking._id })
      await waitFor(() => expect(Timecards.find({ projectId, task }).count()).to.equal(0))
      window.dispatchEvent(new FocusEvent('focus'))

      expect(press(document.body, 'w'), 'week shortcut must be handled').to.equal(true)
      await waitFor(() => {
        visible('.js-week.active')
        visible('.js-previous-week')
        expect(FlowRouter.getQueryParam('view')).to.equal('w')
        expect(FlowRouter.getQueryParam('date')).to.equal(date)
      })

      expect(press(document.body, 'd'), 'day shortcut must be handled').to.equal(true)
      await waitFor(() => {
        visible('.js-day.active')
        visible('#task', visible(dayForm))
        expect(FlowRouter.getQueryParam('view')).to.equal('d')
        expect(FlowRouter.getQueryParam('date')).to.equal(date)
      })
    } finally {
      FlowRouter.go('profile')
      await waitFor(() => visible('#avatarColor'))
      await cleanupProjectFixture(projectId)
    }
  })

  it('keeps Blaze pagination controls and the route in sync', async function () {
    await import('../../imports/ui/pages/details/components/pagination.js')
    FlowRouter.go('profile')
    await waitFor(() => visible('#avatarColor'))
    const host = document.createElement('div')
    document.body.appendChild(host)
    const totalEntries = new ReactiveVar(25)
    const limit = new ReactiveVar(10)
    const view = Blaze.renderWithData(Template.pagination, { totalEntries, limit }, host)
    try {
      const buttons = await waitFor(() => {
        const pages = [...host.querySelectorAll('.js-page-number')]
        expect(pages.map(page => page.textContent.trim())).to.deep.equal(['1', '2', '3'])
        return pages
      })
      expect(visible('.js-previous', host).closest('.page-item').classList.contains('disabled')).to.equal(true)
      buttons[1].click()
      await waitFor(() => expect(String(FlowRouter.getQueryParam('page'))).to.equal('2'))
      enabled('.js-next', host).click()
      await waitFor(() => {
        expect(String(FlowRouter.getQueryParam('page'))).to.equal('3')
        expect(visible('.js-next', host).closest('.page-item').classList.contains('disabled')).to.equal(true)
      })
      enabled('.js-previous', host).click()
      await waitFor(() => expect(String(FlowRouter.getQueryParam('page'))).to.equal('2'))
      totalEntries.set(7)
      await waitFor(() => {
        expect(FlowRouter.getQueryParam('page')).to.equal(undefined)
        expect(host.querySelector('.js-page-number')).to.equal(null)
      })
    } finally {
      Blaze.remove(view)
      host.remove()
      FlowRouter.setQueryParams({ page: null })
    }
  })
}
