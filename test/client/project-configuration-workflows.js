import { expect } from 'chai'
import { Meteor } from 'meteor/meteor'
import { FlowRouter } from 'meteor/ostrio:flow-router-extra'
import { Random } from 'meteor/random'
import dayjs from 'dayjs'
import Projects from '../../imports/api/projects/projects.js'
import CustomFields from '../../imports/api/customfields/customfields.js'
import Timecards from '../../imports/api/timecards/timecards.js'
import { projectResources } from '../../imports/api/users/users.js'
import {
  dailyTimecardMapper, getGlobalSetting, getUserSetting, getUserTimeUnitAbbreviated,
  getUserTimeUnitVerbose, getWeekDays, numberWithUserPrecision, timeInUserUnit,
  totalHoursForPeriodMapper,
} from '../../imports/utils/frontend_helpers.js'
import { periodToDates, periodToString, timeInUserUnit as formatForProfile } from '../../imports/utils/periodHelpers.js'
import { i18nReady, t } from '../../imports/utils/i18n.js'
import { cleanupProjectFixture, createProject, enabled, fill, readyProjectForm, visible, waitFor } from './browser-helpers.js'

const projectForm = '#editProjectForm'
const trackForm = 'form:has(.js-toggle-timecards)'

function selectValue(selector, value, root = document) {
  const select = visible(selector, root)
  expect([...select.options].map(option => option.value)).to.include(value)
  select.value = value
  select.dispatchEvent(new Event('change', { bubbles: true }))
}

export async function setTimePreferences(unit, precision, rounding, hoursPerDay = 7.5) {
  FlowRouter.go('settings')
  await waitFor(() => {
    expect(visible('#holidayCountry').options.length).to.be.greaterThan(1)
    visible('#timeunit')
  })
  selectValue('#timeunit', unit)
  if (unit === 'd') {
    await waitFor(() => visible('#hoursToDays'))
    fill('#hoursToDays', String(hoursPerDay))
  }
  fill('#precision', String(precision))
  fill('#rounding', String(rounding))
  // The profile subscription can update before the save callback reaches the page.
  // Wait for this save's own visible acknowledgement before navigating away.
  const toast = document.querySelector('.toast')
  expect(toast, 'settings acknowledgement container').to.be.an.instanceof(HTMLElement)
  await waitFor(() => expect(toast.matches('.show, .showing')).to.equal(false))
  let message
  const onShow = () => { message = toast.querySelector('.toast-body')?.textContent.trim() }
  toast.addEventListener('show.bs.toast', onShow)
  try {
    enabled('.js-save').click()
    await waitFor(() => {
      expect(message).to.equal(t('notifications.settings_saved_success'))
      expect(Meteor.user()?.profile?.timeunit).to.equal(unit)
      expect(Meteor.user()?.profile?.precision).to.equal(precision)
      expect(Meteor.user()?.profile?.rounding).to.equal(rounding)
      if (unit === 'd') expect(Meteor.user()?.profile?.hoursToDays).to.equal(hoursPerDay)
    })
  } finally {
    toast.removeEventListener('show.bs.toast', onShow)
  }
}


export async function resetTimePreferences() {
  await Meteor.callAsync('resetUserSettings')
  await waitFor(() => expect(Meteor.user()?.profile?.timeunit).to.equal(undefined))
}

async function openProject(projectId) {
  FlowRouter.go('editproject', { id: projectId })
  return waitFor(() => {
    expect(FlowRouter.getParam('id')).to.equal(projectId)
    readyProjectForm()
    return visible(projectForm)
  })
}

async function saveProject(form) {
  const toast = document.querySelector('.toast-body')
  expect(toast).to.be.an.instanceof(HTMLElement)
  let acknowledged = false
  const observer = new MutationObserver(() => {
    acknowledged = toast.textContent === t('notifications.project_update_success')
  })
  observer.observe(toast, { childList: true, characterData: true, subtree: true })
  try {
    enabled('#save', form).click()
    await waitFor(() => expect(acknowledged, 'project save acknowledged').to.equal(true))
  } finally {
    observer.disconnect()
  }
}

async function rejectProjectWrite(methodName, matches, click, delayMs = 0) {
  const priorCall = Meteor.call
  let rejected = false
  let called
  Meteor.call = function rejectProjectFixture(method, ...args) {
    if (method === methodName && matches(args[0]) && !called) {
      called = args[0]
      const reject = () => {
        args.at(-1)(new Meteor.Error('local-project-write-fixture', 'Simulated project write failure'))
        rejected = true
      }
      if (delayMs) setTimeout(reject, delayMs)
      else queueMicrotask(reject)
      return
    }
    return priorCall.call(this, method, ...args)
  }
  try {
    await click()
    await waitFor(() => expect(rejected, 'write failure returned to the editor').to.equal(true))
    return called
  } finally {
    Meteor.call = priorCall
  }
}

export function projectConfigurationCases() {
  it('toggles project billing fields in the editor and persists the nonbillable choice', async function () {
    const id = await createProject('Billing toggle ' + Random.id())
    try {
      const field = visible('#editProjectForm #notbillable')
      expect(field.checked).to.equal(false)
      visible('#editProjectForm #rate')
      visible('#editProjectForm #target')
      field.click()
      await waitFor(() => {
        expect(visible('#editProjectForm #notbillable').checked).to.equal(true)
        expect(document.querySelector('#editProjectForm #rate')).to.equal(null)
        expect(document.querySelector('#editProjectForm #target')).to.equal(null)
      })
      enabled('#editProjectForm #save').click()
      await waitFor(() => {
        expect(Projects.findOne(id)?.notbillable).to.equal(true)
        expect(visible('#editProjectForm #notbillable').checked).to.equal(true)
      })
      FlowRouter.go('profile')
      await waitFor(() => visible('#avatarColor'))
      FlowRouter.go('editproject', { id })
      await waitFor(() => {
        expect(visible('#editProjectForm #notbillable').checked).to.equal(true)
        readyProjectForm()
      })
      enabled('#editProjectForm #notbillable').click()
      await waitFor(() => {
        visible('#editProjectForm #rate')
        visible('#editProjectForm #target')
        expect(visible('#editProjectForm #notbillable').checked).to.equal(false)
      })
      enabled('#editProjectForm #save').click()
      await waitFor(() => expect(Projects.findOne(id)?.notbillable).to.equal(false))
    } finally {
      FlowRouter.go('profile')
      await waitFor(() => visible('#avatarColor'))
      await cleanupProjectFixture(id)
    }
  })

  it('retains the new project form after a failed creation and creates exactly one project on retry', async function () {
    const name = 'Creation retry ' + Random.id()
    const customer = 'Creation customer ' + Random.id()
    let projectId
    try {
      FlowRouter.go('createProject')
      const form = await waitFor(() => {
        visible('#editProjectForm #richDesc [contenteditable="true"]')
        return visible('#editProjectForm')
      })
      fill('#name', name, form)
      fill('#customer', customer, form)
      const rejected = await rejectProjectWrite('createProject',
        payload => payload?.projectArray?.some(field => field.name === 'name' && field.value === name),
        () => enabled('#save', form).click())
      expect(rejected.projectArray).to.deep.include({ name: 'customer', value: customer })
      expect(FlowRouter.getRouteName()).to.equal('createProject')
      expect(visible('#name', form).value).to.equal(name)
      expect(visible('#customer', form).value).to.equal(customer)
      expect(Projects.find({ name }).count()).to.equal(0)
      enabled('#save', form).click()
      projectId = await waitFor(() => {
        expect(FlowRouter.getRouteName()).to.equal('editproject')
        const id = FlowRouter.getParam('id')
        expect(id).to.be.a('string')
        expect(Projects.findOne(id)?.name).to.equal(name)
        expect(Projects.findOne(id)?.customer).to.equal(customer)
        expect(Projects.find({ name }).count()).to.equal(1)
        return id
      })
    } finally {
      FlowRouter.go('profile')
      await waitFor(() => visible('#avatarColor'))
      if (projectId) await cleanupProjectFixture(projectId)
    }
  })
  it('saves a manually entered customer while lookup is unavailable and offers it when reopening', async function () {
    const suffix = Random.id()
    const customer = 'Manual customer ' + suffix
    const projectId = await createProject('Manual customer project ' + suffix)
    const call = Meteor.call
    const leaveEditor = async () => {
      FlowRouter.go('profile')
      await waitFor(() => visible('#avatarColor'))
    }
    let errorsDelivered = 0
    try {
      await leaveEditor()
      Meteor.call = function localCustomerFailure(method, ...args) {
        if (method === 'getAllCustomers') {
          const callback = args.at(-1)
          Meteor.defer(() => {
            errorsDelivered++
            callback(new Meteor.Error('fixture-customer-lookup', 'Simulated customer lookup failure'))
          })
          return
        }
        return call.call(this, method, ...args)
      }
      const form = await openProject(projectId)
      await waitFor(() => expect(errorsDelivered).to.equal(1))
      const input = visible('#customer', form)
      input.focus()
      fill('#customer', customer, form)
      input.dispatchEvent(new KeyboardEvent('keyup', { key: 'r', bubbles: true }))
      expect(form.querySelectorAll('.js-customer-result')).to.have.length(0)
      await saveProject(form)
      await waitFor(() => expect(Projects.findOne(projectId)?.customer).to.equal(customer))

      Meteor.call = call
      await leaveEditor()
      const reopened = await openProject(projectId)
      await waitFor(() => expect(visible('#customer', reopened).value).to.equal(customer))
      const target = visible('#customer', reopened)
      target.focus()
      fill('#customer', customer.slice(0, -2), reopened)
      target.dispatchEvent(new KeyboardEvent('keyup', { key: 'r', bubbles: true }))
      const suggestion = await waitFor(() => {
        const match = [...reopened.querySelectorAll('.js-customer-result')].find(
          item => item.querySelector('.js-customer-name').textContent.trim() === customer,
        )
        expect(match?.getClientRects().length, 'restored customer suggestion').to.be.greaterThan(0)
        return match
      })
      suggestion.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
      expect(target.value).to.equal(customer)
      expect(Projects.findOne(projectId)?.customer).to.equal(customer)
    } finally {
      Meteor.call = call
      await leaveEditor()
      await cleanupProjectFixture(projectId)
    }
  })

  it('saves customer, project dates, color, rate and a project selection field', async function () {
    const field = 'Stage' + Random.id()
    await Meteor.callAsync('addCustomField', {
      classname: 'project', name: field, desc: 'Delivery stage', type: 'text',
      possibleValues: ['Discovery', 'Delivery'],
    })
    const projectId = await createProject('Configured project ' + Random.id())
    const form = visible(projectForm)
    const name = visible('#name', form).value
    const customer = 'Customer ' + Random.id()
    fill('#name', '', form)
    enabled('#save', form).click()
    expect(visible('#name', form).classList.contains('is-invalid')).to.equal(true)
    fill('#name', name, form)
    fill('#customer', customer, form)
    fill('#color', '#304878', form)
    fill('#startDate', '2025-03-10', form)
    fill('#endDate', '2025-04-04', form)
    fill('#rate', '123.5', form)
    fill('#target', '15', form)
    await waitFor(() => visible('#' + field, form))
    selectValue('#' + field, 'Delivery', form)
    const priorCustomer = Projects.findOne(projectId)?.customer
    const rejected = await rejectProjectWrite('updateProject', payload => payload?.projectId === projectId,
      () => enabled('#save', form).click())
    expect(rejected.projectArray).to.deep.include({ name: 'customer', value: customer })
    expect(Projects.findOne(projectId)?.customer).to.equal(priorCustomer)
    expect(visible('#customer', form).value).to.equal(customer)
    expect(visible('#' + field, form).value).to.equal('Delivery')
    await saveProject(form)
    await waitFor(() => {
      const project = Projects.findOne(projectId)
      expect(project).to.include({ customer, color: '#304878', [field]: 'Delivery' })
      expect(Number(project.rate)).to.equal(123.5)
      expect(Number(project.target)).to.equal(15)
      expect(project.startDate.toISOString().slice(0, 10)).to.equal('2025-03-10')
      expect(project.endDate.toISOString().slice(0, 10)).to.equal('2025-04-04')
      expect(visible('#name', form).classList.contains('is-invalid')).to.equal(false)
    })
    FlowRouter.go('profile')
    await waitFor(() => visible('#avatarColor'))
    const reopened = await openProject(projectId)
    await waitFor(() => {
      expect(visible('#customer', reopened).value).to.equal(customer)
      expect(visible('#' + field, reopened).value).to.equal('Delivery')
      expect(visible('#rate', reopened).value).to.equal('123.5')
      expect(Number(visible('#target', reopened).value)).to.equal(15)
    })
    enabled('#notbillable', reopened).click()
    await waitFor(() => {
      expect(reopened.querySelector('#rate')).to.equal(null)
      expect(reopened.querySelector('#target')).to.equal(null)
    })
    await saveProject(reopened)
    await waitFor(() => expect(Projects.findOne(projectId)?.notbillable).to.equal(true))
    enabled('#notbillable', reopened).click()
    await waitFor(() => {
      expect(visible('#rate', reopened).value).to.equal('123.5')
      expect(Number(visible('#target', reopened).value)).to.equal(15)
    })
    await saveProject(reopened)
    await waitFor(() => expect(Projects.findOne(projectId)?.notbillable).to.equal(false))
    const customField = await waitFor(() => {
      const result = CustomFields.findOne({ name: field })
      expect(result?._id).to.be.a('string')
      return result
    })
    await Meteor.callAsync('removeCustomField', { _id: customField._id })
  })

  it('opens a legacy formatted project description and saves it without losing emphasis', async function () {
    const suffix = Random.id()
    const heading = 'Legacy milestone ' + suffix
    const details = ' - keep these details'
    const name = 'Existing project ' + suffix
    const desc = { ops: [
      { insert: heading, attributes: { bold: true } },
      { insert: details + '\n' },
    ] }
    // Seed an existing owned project through the normal server method, then exercise the editor.
    const projectId = await Meteor.callAsync('createProject', {
      projectArray: [{ name: 'name', value: name }, { name: 'desc', value: desc }],
    })
    try {
      const verifyEditor = form => {
        const editor = visible('#richDesc [contenteditable=true]', form)
        expect(editor.textContent).to.include(heading + details)
        expect([...editor.querySelectorAll('strong, b')].map(node => node.textContent)).to.include(heading)
        return editor
      }
      const form = await openProject(projectId)
      await waitFor(() => {
        expect(Projects.findOne(projectId)?.desc).to.deep.equal(desc)
        return verifyEditor(form)
      })
      fill('#name', name + ' updated', form)
      await saveProject(form)
      await waitFor(() => {
        const saved = Projects.findOne(projectId)
        expect(saved?.name).to.equal(name + ' updated')
        expect(saved?.desc).to.be.a('string').and.to.include(heading)
      })
      FlowRouter.go('profile')
      await waitFor(() => visible('#avatarColor'))
      const reopened = await openProject(projectId)
      await waitFor(() => verifyEditor(reopened))
    } finally {
      FlowRouter.go('profile')
      await waitFor(() => visible('#avatarColor'))
      await cleanupProjectFixture(projectId)
    }
  })

  it('saves a formatted project description and reuses a saved customer suggestion', async function () {
    const customer = 'Copy customer ' + Random.id()
    const sourceId = await createProject('Customer source ' + Random.id())
    const sourceForm = await openProject(sourceId)
    fill('#customer', customer, sourceForm)
    await saveProject(sourceForm)
    await waitFor(() => expect(Projects.findOne(sourceId)?.customer).to.equal(customer))
    FlowRouter.go('profile')
    await waitFor(() => visible('#avatarColor'))

    const alternateCustomer = customer.slice(0, -2) + '-other'
    const alternateId = await createProject('Alternate customer source ' + Random.id())
    const alternateForm = await openProject(alternateId)
    fill('#customer', alternateCustomer, alternateForm)
    await saveProject(alternateForm)
    await waitFor(() => expect(Projects.findOne(alternateId)?.customer).to.equal(alternateCustomer))
    FlowRouter.go('profile')
    await waitFor(() => visible('#avatarColor'))

    const projectId = await createProject('Documented project ' + Random.id())
    const form = await openProject(projectId)
    const input = visible('#customer', form)
    input.focus()
    fill('#customer', customer.slice(0, -2), form)
    input.dispatchEvent(new KeyboardEvent('keyup', { key: 'r', bubbles: true }))
    const result = () => {
      const match = [...document.querySelectorAll('.js-customer-result')].find(
        item => item.querySelector('.js-customer-name').textContent.trim() === customer,
      )
      expect(match?.getClientRects().length, 'matching customer suggestion').to.be.greaterThan(0)
      return match
    }
    await waitFor(result)
    input.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape', keyCode: 27, bubbles: true }))
    expect(document.querySelector('.js-customer-results').classList.contains('d-none')).to.equal(true)
    input.dispatchEvent(new KeyboardEvent('keyup', { key: 'r', bubbles: true }))
    await waitFor(result)
    const typed = input.value
    const enter = new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true })
    input.dispatchEvent(enter)
    expect(enter.defaultPrevented).to.equal(true)
    expect(input.value).to.equal(typed)
    expect(document.querySelector('.js-customer-results').classList.contains('d-none')).to.equal(true)
    input.dispatchEvent(new KeyboardEvent('keyup', { key: 'r', bubbles: true }))
    const suggestions = await waitFor(() => {
      const rows = [...form.querySelectorAll('.js-customer-result')].filter(row => row.getClientRects().length > 0)
      expect(rows.map(row => row.querySelector('.js-customer-name').textContent.trim())).to.have.members([customer, alternateCustomer])
      return rows
    })
    const releaseKey = (target, key, keyCode) => target.dispatchEvent(
      new KeyboardEvent('keyup', { key, keyCode, bubbles: true, cancelable: true }),
    )
    releaseKey(input, 'ArrowDown', 40)
    expect(document.activeElement).to.equal(suggestions[0])
    releaseKey(suggestions[0], 'Escape', 27)
    expect(document.activeElement).to.equal(input)
    expect(input.value).to.equal(typed)
    expect(form.querySelector('.js-customer-results').classList.contains('d-none')).to.equal(true)
    releaseKey(input, 'ArrowDown', 40)
    expect(document.activeElement).to.equal(suggestions[0])
    releaseKey(suggestions[0], 'ArrowDown', 40)
    expect(document.activeElement).to.equal(suggestions[1])
    releaseKey(suggestions[1], 'ArrowUp', 38)
    expect(document.activeElement).to.equal(suggestions[0])
    const selected = suggestions.find(row => row.querySelector('.js-customer-name').textContent.trim() === customer)
    if (selected !== suggestions[0]) releaseKey(suggestions[0], 'ArrowDown', 40)
    expect(document.activeElement).to.equal(selected)
    releaseKey(selected, 'Enter', 13)
    expect(input.value).to.equal(customer)
    expect(Projects.findOne(projectId)?.customer).not.to.equal(customer)

    input.focus()
    input.dispatchEvent(new KeyboardEvent('keyup', { key: 'r', bubbles: true }))
    const suggestion = await waitFor(result)
    suggestion.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
    expect(input.value).to.equal(customer)
    visible('#name', form).focus()
    expect(document.querySelector('.js-customer-results').classList.contains('d-none')).to.equal(true)

    const editor = visible('#richDesc [contenteditable=true]', form)
    const note = 'Delivery notes ' + Random.id()
    const paragraph = document.createElement('p')
    const emphasis = document.createElement('strong')
    emphasis.textContent = note
    paragraph.append(emphasis)
    editor.replaceChildren(paragraph)
    editor.dispatchEvent(new Event('input', { bubbles: true }))
    await saveProject(form)
    await waitFor(() => {
      const project = Projects.findOne(projectId)
      expect(project?.customer).to.equal(customer)
      expect(project?.desc).to.include(note)
    })

    enabled('.js-backbutton', form).click()
    await waitFor(() => {
      expect(FlowRouter.getRouteName()).to.equal('projectlist')
      visible('.js-pie-chart-container svg')
      visible('.js-chart-container svg')
    })
    const reopened = await openProject(projectId)
    await waitFor(() => {
      expect(visible('#customer', reopened).value).to.equal(customer)
      expect(visible('#richDesc [contenteditable=true] strong', reopened).textContent).to.equal(note)
    })
    await cleanupProjectFixture(alternateId)
  })

  it('renders a legacy formatted project description and saves the revised text in the current editor', async function () {
    const suffix = Random.id()
    const projectId = await createProject('Legacy description ' + suffix)
    const heading = 'Legacy scope ' + suffix
    const details = 'Delivery notes'
    const revised = 'Updated acceptance criteria'
    const delta = { ops: [
      { insert: heading, attributes: { bold: true } },
      { insert: ' ' },
      { insert: details, attributes: { italic: true } },
      { insert: '\n' },
    ] }
    await Meteor.callAsync('updateProject', { projectId, projectArray: [{ name: 'name', value: 'Legacy description ' + suffix }, { name: 'desc', value: delta }] })
    await waitFor(() => expect(Projects.findOne(projectId)?.desc).to.deep.equal(delta))
    await Meteor.callAsync('insertTimeCard', { projectId, date: new Date(), hours: 2, task: 'Legacy fixture', user: Meteor.userId() })
    FlowRouter.go('/list/projects', {}, { limit: '100' })
    await waitFor(() => {
      visible('.all-projects-bg .js-chart-container svg')
      visible('.all-projects-bg .js-pie-chart-container svg')
      const row = visible('.js-project-list [id="' + projectId + '"]')
      const card = row.closest('.card')
      expect(visible('strong', card).textContent).to.equal(heading)
      expect(visible('em', card).textContent).to.equal(details)
    })
    const form = await openProject(projectId)
    const editor = await waitFor(() => {
      const field = visible('#richDesc [contenteditable=true]', form)
      expect(visible('strong', field).textContent).to.equal(heading)
      expect(visible('em', field).textContent).to.equal(details)
      return field
    })
    editor.querySelector('em').textContent = revised
    editor.dispatchEvent(new Event('input', { bubbles: true }))
    await saveProject(form)
    await waitFor(() => {
      const stored = Projects.findOne(projectId)?.desc
      expect(stored).to.be.a('string')
      expect(stored).to.include(heading)
      expect(stored).to.include(revised)
      expect(stored).not.to.include(details)
    })
    FlowRouter.go('profile')
    await waitFor(() => visible('#avatarColor'))
    const reopened = await openProject(projectId)
    await waitFor(() => {
      const field = visible('#richDesc [contenteditable=true]', reopened)
      expect(visible('strong', field).textContent).to.equal(heading)
      expect(visible('em', field).textContent).to.equal(revised)
    })
  })

  it('archives and restores a project from its editor before deleting it', async function () {
    const projectId = await createProject('Editor lifecycle ' + Random.id())
    const form = await openProject(projectId)
    const forThisProject = args => args.projectId === projectId
    const archiveFromEditor = () => enabled('.js-archive-project', form).click()
    await rejectProjectWrite('archiveProject', forThisProject, archiveFromEditor)
    expect(Projects.findOne(projectId)?.archived).not.to.equal(true)
    expect(FlowRouter.getParam('id')).to.equal(projectId)
    archiveFromEditor()
    const restore = await waitFor(() => {
      expect(Projects.findOne(projectId)?.archived).to.equal(true)
      return enabled('.js-restore-project', form)
    })
    await rejectProjectWrite('restoreProject', forThisProject, () => restore.click())
    expect(Projects.findOne(projectId)?.archived).to.equal(true)
    expect(FlowRouter.getParam('id')).to.equal(projectId)
    enabled('.js-restore-project', form).click()
    const archive = await waitFor(() => {
      expect(Projects.findOne(projectId)?.archived).not.to.equal(true)
      return enabled('.js-archive-project', form)
    })
    archive.click()
    const remove = await waitFor(() => enabled('.js-delete-project', form))
    const confirmation = () => {
      const dialog = visible('.modal.show:has(button[data-ret="true"])')
      expect(visible('.modal-body', dialog).textContent).to.equal(t('notifications.project_delete_confirm'))
      expect(getComputedStyle(visible('.modal-dialog', dialog)).transform).to.equal('none')
      return dialog
    }
    remove.click()
    const first = await waitFor(confirmation)
    enabled('button[data-ret="false"]', first).click()
    await waitFor(() => {
      expect(first.isConnected).to.equal(false)
      expect(Projects.findOne(projectId)?.archived).to.equal(true)
    })
    let second
    await rejectProjectWrite('deleteProject', forThisProject, async () => {
      enabled('.js-delete-project', form).click()
      second = await waitFor(confirmation)
      enabled('button[data-ret="true"]', second).click()
    }, 120)
    await waitFor(() => {
      expect(second.isConnected).to.equal(false)
      expect(Projects.findOne(projectId)?.archived).to.equal(true)
      expect(FlowRouter.getParam('id')).to.equal(projectId)
      enabled('.js-delete-project', form)
      readyProjectForm()
    })
    enabled('.js-delete-project', form).click()
    const third = await waitFor(confirmation)
    enabled('button[data-ret="true"]', third).click()
    await waitFor(() => {
      expect(FlowRouter.getRouteName()).to.equal('projectlist')
      expect(document.querySelector('.js-project-list [id="' + projectId + '"]')).to.equal(null)
      visible('.js-pie-chart-container svg')
      visible('.js-chart-container svg')
    })
  })

  it('stores project targets in hours and displays them in the chosen unit after reopening', async function () {
    const projectId = await createProject('Target conversions ' + Random.id())
    for (const [unit, input, hours] of [['d', 2, 15], ['m', 150, 2.5]]) {
      await setTimePreferences(unit, 2, 0)
      const form = await openProject(projectId)
      fill('#target', String(input), form)
      await saveProject(form)
      await waitFor(() => expect(Number(Projects.findOne(projectId)?.target)).to.equal(hours))
      FlowRouter.go('profile')
      await waitFor(() => visible('#avatarColor'))
      const reopened = await openProject(projectId)
      expect(Number(visible('#target', reopened).value)).to.equal(input)
    }
    await resetTimePreferences()
  })

  it('rounds a daily entry to the configured quarter hour before saving it', async function () {
    await setTimePreferences('h', 2, 0.25)
    const id = await createProject('Rounded tracking ' + Random.id())
    const task = 'Quarter-hour fixture ' + Random.id()
    FlowRouter.go('tracktime', { projectId: id }, { view: 'd', date: '2025-03-10' })
    const form = await waitFor(() => {
      const current = visible(trackForm)
      visible('.js-target-project[data-value="' + id + '"]', current)
      visible('#hours', current)
      return current
    })
    fill('.js-tasksearch-input', task, form)
    const amount = visible('#hours', form)
    amount.focus()
    expect(document.activeElement).to.equal(amount)
    fill('#hours', '1.37', form)
    amount.blur()
    expect(Number(amount.value)).to.equal(1.25)
    enabled('.js-save', form).click()
    await waitFor(() => expect(Timecards.findOne({ projectId: id, task })?.hours).to.equal(1.25))
    await resetTimePreferences()
  })

  it('rounds entered minutes and project days in their displayed unit and reports the stored duration', async function () {
    const id = await createProject('Converted rounding ' + Random.id())
    const scenarios = [
      { unit: 'm', value: '36.87', displayed: 36.75, hours: 0.6125, rounding: 0.25 },
      { unit: 'm', value: '76', displayed: 75, hours: 1.25, rounding: 15 },
      { unit: 'm', value: '136', displayed: 135, hours: 2.25, rounding: 15 },
      { unit: 'm', value: '62', displayed: 60, hours: 1, rounding: 15 },
      { unit: 'd', value: '0.36', displayed: 0.25, hours: 1.875, rounding: 0.25 },
      { unit: 'd', value: '2.2', displayed: 2.25, hours: 4.5, rounding: 0.25, hoursPerDay: 2 },
    ]
    try {
      for (const { unit, value, displayed, hours, rounding, hoursPerDay } of scenarios) {
        const task = 'Converted rounding ' + unit + ' ' + Random.id()
        await setTimePreferences(unit, 2, rounding, hoursPerDay)
        FlowRouter.go('tracktime', { projectId: id }, { view: 'd', date: '2025-03-10' })
        const form = await waitFor(() => {
          const current = visible(trackForm)
          visible('.js-target-project[data-value="' + id + '"]', current)
          visible('#hours', current)
          return current
        })
        fill('.js-tasksearch-input', task, form)
        const amount = visible('#hours', form)
        amount.focus()
        expect(document.activeElement).to.equal(amount)
        fill('#hours', value, form)
        amount.blur()
        expect(Number(amount.value)).to.equal(displayed)
        enabled('.js-save', form).click()
        await waitFor(() => {
          const card = Timecards.findOne({ projectId: id, task })
          expect(card?.hours).to.be.closeTo(hours, 1e-10)
        })
        FlowRouter.go('timecards', { projectId: id }, { activeTab: 'detailed-tab', period: 'all' })
        await waitFor(() => {
          const table = visible('#detailed.active.show #datatable-container')
          const rows = [...table.querySelectorAll('.dt-scrollable .dt-row')]
            .map(row => [...row.querySelectorAll('.dt-cell__content')].map(cell => cell.textContent.trim()))
          const row = rows.find(cells => cells.includes(task))
          expect(row, task).to.be.an('array')
          expect(row.some(value => Number(value.replace(',', '.')) === displayed)).to.equal(true)
        })
      }
    } finally {
      await resetTimePreferences()
    }
  })


  it('formats reports in days and minutes and omits the resource when disabled', async function () {
    const name = 'Reporting units ' + Random.id()
    const id = await createProject(name)
    const entry = {
      _id: { date: '2025-03-10', projectId: id, userId: Meteor.userId() },
      totalHours: 3.75,
    }
    await Meteor.callAsync('insertTimeCard', {
      projectId: id, date: new Date('2025-03-10T00:00:00Z'),
      hours: 3.75, task: 'Report mapping fixture', user: Meteor.userId(),
    })
    const subscriptions = [
      Meteor.subscribe('singleProject', id),
      Meteor.subscribe('projectResources', { projectId: id }),
    ]
    const person = Meteor.user().profile.name
    const showResourceInDetails = getGlobalSetting('showResourceInDetails')
    async function setResourceVisibility(value) {
      await Meteor.callAsync('updateGlobalSettings', [{ name: 'showResourceInDetails', value }])
      await waitFor(() => expect(getGlobalSetting('showResourceInDetails')).to.equal(value))
    }
    try {
      await setResourceVisibility(true)
      await setTimePreferences('d', 2, 0)
      await waitFor(() => {
        expect(subscriptions.every(subscription => subscription.ready())).to.equal(true)
        expect(projectResources.findOne(Meteor.userId())?.name).to.equal(person)
      })
      await waitFor(() => expect(i18nReady.get()).to.equal(true))
      expect(timeInUserUnit(3.75)).to.equal('0.50')
      expect(timeInUserUnit(0.001)).to.equal(undefined)
      expect(timeInUserUnit(0)).to.equal(false)
      expect(numberWithUserPrecision(1.236)).to.equal('1.24')
      expect(formatForProfile(3.75, Meteor.user())).to.equal('0.50')
      expect(getUserTimeUnitVerbose()).to.equal(t('globals.day_plural'))
      expect(getUserTimeUnitAbbreviated()).to.equal(t('globals.unit_day_short'))
      expect(dailyTimecardMapper(entry)).to.include({ date: entry._id.date, projectId: name, totalHours: 0.5 })
      expect(totalHoursForPeriodMapper(entry)).to.include({ projectId: name, totalHours: 0.5 })
      expect(dailyTimecardMapper(entry)).to.have.property('userId', person)
      expect(totalHoursForPeriodMapper(entry)).to.have.property('userId', person)
      await setTimePreferences('m', 2, 0)
      await setResourceVisibility(false)
      expect(timeInUserUnit(3.75)).to.equal('225.00')
      expect(timeInUserUnit(0.00001)).to.equal(undefined)
      expect(formatForProfile(3.75, Meteor.user())).to.equal('225.00')
      expect(getUserTimeUnitVerbose()).to.equal(t('globals.minute_plural'))
      expect(getUserTimeUnitAbbreviated()).to.equal(t('globals.unit_minute_short'))
      expect(dailyTimecardMapper(entry)).to.deep.equal({
        date: entry._id.date, projectId: name, totalHours: 225,
      })
      expect(totalHoursForPeriodMapper(entry)).to.deep.equal({ projectId: name, totalHours: 225 })
    } finally {
      subscriptions.forEach(subscription => subscription.stop())
      await setResourceVisibility(showResourceInDetails)
      await resetTimePreferences()
    }
  })

  it('labels every reporting period and formats the week without mutating its anchor', async function () {
    const periods = [
      'currentMonth', 'currentWeek', 'currentYear', 'lastMonth',
      'last3months', 'lastWeek', 'lastYear', 'custom', 'all',
    ]
    await waitFor(() => expect(i18nReady.get()).to.equal(true))
    for (const period of periods) {
      expect(periodToString(period), period).to.equal(t('period.' + period))
    }
    expect(periodToString('unknown')).to.equal('N/A')
    expect(await getWeekDays(null)).to.equal(false)
    const date = dayjs('2025-03-12')
    expect(getUserSetting('startOfWeek')).to.equal(1)
    const format = getGlobalSetting('weekviewDateFormat')
    const expected = Array.from({ length: 7 }, (_, index) => dayjs('2025-03-10').add(index, 'day').format(format))
    expect(await getWeekDays(date)).to.deep.equal(expected)
    expect(date.format('YYYY-MM-DD')).to.equal('2025-03-12')
  })
  it('uses full UTC weeks in reporting and falls back to default hour precision', async function () {
    const weekStart = getUserSetting('startOfWeek')
    expect(weekStart).to.equal(1)
    // Take bounds before and after the async calls so a run starting at UTC
    // midnight can compare against either actual UTC day without a fake clock.
    const expectedWeeks = anchor => {
      const utcDay = new Date(Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth(), anchor.getUTCDate()))
      const daysSinceMonday = (utcDay.getUTCDay() + 6) % 7
      const monday = utcDay.getTime() - daysSinceMonday * 86400000
      return [monday - 7 * 86400000, monday]
    }
    const before = new Date()
    const previous = await periodToDates('lastWeek')
    const current = await periodToDates('currentWeek')
    const after = new Date()
    for (const [index, period] of [previous, current].entries()) {
      expect([expectedWeeks(before)[index], expectedWeeks(after)[index]]).to.include(period.startDate.getTime())
      expect(period.endDate.getTime() - period.startDate.getTime()).to.equal(7 * 86400000 - 1)
    }
    const allBefore = new Date()
    const all = await periodToDates('all')
    const allAfter = new Date()
    const firstOfRange = anchor => Date.UTC(anchor.getUTCFullYear() - 20, anchor.getUTCMonth(), 1)
    expect([firstOfRange(allBefore), firstOfRange(allAfter)]).to.include(all.startDate.getTime())
    const endOfRange = anchor => {
      const end = new Date(anchor)
      const month = end.getUTCMonth()
      end.setUTCFullYear(end.getUTCFullYear() + 20)
      if (end.getUTCMonth() !== month) end.setUTCDate(0)
      return end.getTime()
    }
    expect(all.endDate.getTime()).to.be.within(endOfRange(allBefore), endOfRange(allAfter))
    expect(formatForProfile(1.125, { profile: { timeunit: 'h', precision: 2 } })).to.equal('1.13')
    expect(formatForProfile(0, undefined)).to.equal(Number(0).toFixed(getGlobalSetting('precision')))
  })

}
