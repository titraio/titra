import { expect } from 'chai'
import { Meteor } from 'meteor/meteor'
import { t } from '../../imports/utils/i18n.js'
import Projects from '../../imports/api/projects/projects.js'
import Tasks from '../../imports/api/tasks/tasks.js'
import { FlowRouter } from 'meteor/ostrio:flow-router-extra'
import { Random } from 'meteor/random'
import { createProject, enabled, fill, visible, waitFor } from './browser-helpers.js'

async function openTab(name) {
  enabled('#' + name + '-tab').click()
  return waitFor(() => visible('#' + name + '.active.show'))
}

function choose(selector, value, root) {
  const select = visible(selector, root)
  expect([...select.options].some(option => option.value === value)).to.equal(true)
  select.value = value
  select.dispatchEvent(new Event('change', { bubbles: true }))
}

export function projectWorkflowCases() {
  it('creates, reschedules and persists a project task as the default', async function () {
    const projectId = await createProject('Task planning ' + Random.id())
    const name = 'Delivery ' + Random.id()
    const tasks = await openTab('tasks')
    enabled('.js-open-task-modal', tasks).click()
    const modal = await waitFor(() => visible('#task-modal.show', tasks))
    enabled('.js-save-task', modal).click()
    expect(visible('#name', modal).classList.contains('is-invalid')).to.equal(true)
    fill('#name', name, modal)
    fill('#start', '2025-03-10', modal)
    fill('#end', '2025-03-13', modal)
    enabled('.js-save-task', modal).click()
    const checkbox = await waitFor(() => {
      expect(modal.classList.contains('show')).to.equal(false)
      const row = [...tasks.querySelectorAll('#projectTasks .dt-scrollable .dt-row')]
        .find(candidate => candidate.textContent.includes(name))
      expect(row).to.be.an.instanceof(HTMLElement)
      visible('#projectGantt svg.gantt .bar-wrapper', tasks)
      return enabled('input[type="checkbox"][data-id]', row)
    })
    expect(checkbox.checked).to.equal(false)
    const taskId = checkbox.dataset.id
    const container = visible('#projectGantt .gantt-container', tasks)
    const bar = visible('.bar-wrapper[data-id="' + taskId + '"] .bar', container)
    // The Gantt's own task popup must disappear when focus leaves the chart.
    const todayButton = enabled('.today-button', container)
    todayButton.focus()
    const positionForPopup = bar.getBoundingClientRect()
    bar.dispatchEvent(new MouseEvent('mouseup', {
      bubbles: true, cancelable: true, view: window,
      clientX: positionForPopup.left + 5, clientY: positionForPopup.top + 5,
    }))
    const popup = await waitFor(() => {
      const current = visible('.popup-wrapper:not(.hide)', container)
      expect(current.textContent).to.include(name)
      return current
    })
    enabled('.js-open-task-modal', tasks).focus()
    await waitFor(() => expect(popup.classList.contains('hide')).to.equal(true))
    const dayWidth = Number.parseFloat(getComputedStyle(container).getPropertyValue('--gv-column-width'))
    expect(dayWidth).to.be.greaterThan(0)
    const position = bar.getBoundingClientRect()
    const x = position.left + 5
    const y = position.top + 5
    for (const [type, shift, buttons] of [['mousedown', 0, 1], ['mousemove', dayWidth, 1], ['mouseup', dayWidth, 0]]) {
      bar.dispatchEvent(new MouseEvent(type, {
        bubbles: true, cancelable: true, view: window, clientX: x + shift, clientY: y, buttons,
      }))
    }
    await waitFor(() => {
      const current = Tasks.findOne(taskId)
      expect(current?.name).to.equal(name)
      expect(current?.start?.toISOString().slice(0, 10)).to.equal('2025-03-11')
      expect(current?.end?.toISOString().slice(0, 10)).to.equal('2025-03-14')
    })
    const checkboxSelector = 'input[data-id="' + taskId + '"]'
    enabled(checkboxSelector, tasks).click()
    await waitFor(() => {
      expect(Projects.findOne(projectId)?.defaultTask).to.equal(name)
      // The DOM checked attribute is written by the task table's reactive
      // refresh, unlike the checked property changed immediately by click.
      expect(visible(checkboxSelector, tasks).hasAttribute('checked')).to.equal(true)
    })
    FlowRouter.go('tracktime', { projectId })
    await waitFor(() => {
      const form = visible('form:has(.js-toggle-timecards)')
      expect(visible('.js-tasksearch-input', form).value).to.equal(name)
    })
  })

  it('recovers from a dashboard creation failure and uses its generated URL without a custom slug', async function () {
    const suffix = Random.id().toLowerCase()
    const name = 'Generated dashboard ' + suffix
    const projectId = await createProject(name)
    const task = 'Generated dashboard entry ' + suffix
    const now = new Date()
    const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 10))
    await Meteor.callAsync('insertTimeCard', { projectId, task, hours: 2.25, date, user: Meteor.userId() })
    const outsideTask = 'Outside the configured period ' + suffix
    const outsideDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 20))
    await Meteor.callAsync('insertTimeCard', { projectId, task: outsideTask, hours: 9, date: outsideDate, user: Meteor.userId() })
    const tab = await openTab('dashboards')
    const originalCall = Meteor.call
    const slug = 'temporary-' + suffix
    const password = 'LocalGenerated-' + suffix
    const reason = 'Simulated dashboard creation failure ' + suffix
    const messages = []
    const observeToast = event => {
      if (event.target?.matches('.toast.bg-danger')) messages.push(event.target.querySelector('.toast-body')?.textContent.trim())
    }
    let lookups = 0
    let writes = 0
    let dashboardId
    document.addEventListener('show.bs.toast', observeToast, true)
    try {
      Meteor.call = function dashboardFixture(method, ...args) {
        if (method === 'checkDashboardSlug' && args[0]?.slug === slug) {
          lookups += 1
          if (lookups === 1) {
            queueMicrotask(() => args.at(-1)(new Meteor.Error('local-slug-unavailable', 'Simulated lookup failure')))
            return
          }
        }
        if (method === 'addDashboard' && args[0]?.projectId === projectId) {
          writes += 1
          if (writes === 1) {
            queueMicrotask(() => args.at(-1)(new Meteor.Error('local-dashboard-create', reason)))
            return
          }
        }
        return originalCall.call(this, method, ...args)
      }
      let shownModal
      tab.addEventListener('shown.bs.modal', event => { shownModal = event.target }, { once: true })
      enabled('.js-create-dashboard', tab).click()
      const modal = await waitFor(() => {
        const element = visible('.js-dashboard-modal.show', tab)
        expect(shownModal, 'modal opening transition completed').to.equal(element)
        expect(visible('#selectedProject', element).value).to.equal(name)
        return element
      })
      const slugInput = visible('#dashboard-slug', modal)
      const keyup = () => slugInput.dispatchEvent(new KeyboardEvent('keyup', { key: 'a', bubbles: true }))
      fill('#dashboard-slug', slug, modal)
      keyup()
      await waitFor(() => {
        expect(lookups).to.equal(1)
        expect(modal.querySelector('#dashboard-slug ~ .text-success')).to.equal(null)
        expect(slugInput.value).to.equal(slug)
      })
      keyup()
      await waitFor(() => {
        expect(lookups).to.equal(2)
        visible('#dashboard-slug ~ .text-success', modal)
      })
      fill('#dashboard-slug', '', modal)
      keyup()
      await waitFor(() => expect(modal.querySelector('#dashboard-slug ~ .text-success')).to.equal(null))
      fill('#dashboard-password', password, modal)
      choose('#dashboardPeriod', 'lastMonth', modal)
      enabled('.js-create-dashboard', modal).click()
      await waitFor(() => {
        expect(writes).to.equal(1)
        expect(messages.some(message => message.includes(reason))).to.equal(true)
        expect(modal.querySelector('#dashboardURL')).to.equal(null)
        expect(tab.querySelectorAll('tbody tr')).to.have.length(0)
        expect(visible('#dashboard-period, #dashboardPeriod', modal).value).to.equal('lastMonth')
        expect(visible('#dashboard-password', modal).value).to.equal(password)
      })
      enabled('.js-create-dashboard', modal).click()
      dashboardId = await waitFor(() => {
        const url = new URL(visible('#dashboardURL', modal).value)
        expect(url.origin).to.equal(location.origin)
        const id = url.pathname.match(/^\/dashboard\/([^/]+)$/)?.[1]
        expect(id).to.be.a('string').and.not.to.equal(slug)
        expect(writes).to.equal(2)
        return id
      })
      expect(document.querySelectorAll('.modal-backdrop')).to.have.length(1)
      let closed = false
      modal.addEventListener('hidden.bs.modal', () => { closed = true }, { once: true })
      await waitFor(() => expect(getComputedStyle(visible('.modal-dialog', modal)).transform).to.equal('none'))
      enabled('.btn-close', modal).click()
      await waitFor(() => {
        expect(closed, 'modal finished closing').to.equal(true)
        expect(tab.querySelector('.js-dashboard-modal')).to.equal(null)
        expect(document.querySelectorAll('.modal-backdrop')).to.have.length(0)
        const anchor = visible('tbody a[href$="/dashboard/' + dashboardId + '"]', tab)
        expect(anchor.textContent.trim()).to.equal(dashboardId)
        expect(anchor.closest('tr').cells[1].textContent.trim()).to.equal(t('period.lastMonth'))
        expect(anchor.closest('tr').querySelector('.fa-lock')).to.be.an.instanceof(Element)
        expect(tab.querySelectorAll('tbody tr')).to.have.length(1)
      })
      // Save a custom date range in the project's actual edit dialog.
      const dateString = day => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, day)).toISOString().slice(0, 10)
      const from = dateString(9)
      const to = dateString(12)
      const openEditor = async () => {
        let shown
        tab.addEventListener('shown.bs.modal', event => { shown = event.target }, { once: true })
        const row = visible('tbody a[href$="/dashboard/' + dashboardId + '"]', tab).closest('tr')
        enabled('.js-edit-dashboard', row).click()
        return waitFor(() => {
          const editor = visible('.js-dashboard-modal.show', tab)
          expect(shown).to.equal(editor)
          return editor
        })
      }
      const editor = await openEditor()
      expect(visible('#dashboard-period', editor).value).to.equal('lastMonth')
      choose('#dashboard-period', 'custom', editor)
      await waitFor(() => visible('#customStartDate', editor))
      fill('#customStartDate', from, editor)
      fill('#customEndDate', to, editor)
      fill('#dashboard-password', '', editor)
      enabled('.js-save-dashboard', editor).click()
      await waitFor(() => {
        expect(tab.querySelector('.js-dashboard-modal')).to.equal(null)
        const row = visible('tbody a[href$="/dashboard/' + dashboardId + '"]', tab).closest('tr')
        expect(row.cells[1].textContent.trim()).to.equal(t('period.custom'))
      })
      const reopened = await openEditor()
      expect(visible('#dashboard-period', reopened).value).to.equal('custom')
      expect(reopened.querySelector('#customStartDate'), 'saved custom start date must be visible when reopened').to.be.an.instanceof(HTMLInputElement)
      expect(visible('#customStartDate', reopened).value).to.equal(from)
      expect(visible('#customEndDate', reopened).value).to.equal(to)
      // Cancel an unsubmitted date change, retaining the saved period.
      fill('#customEndDate', dateString(21), reopened)
      enabled('.btn-close', reopened).click()
      await waitFor(() => {
        expect(tab.querySelector('.js-dashboard-modal')).to.equal(null)
        expect(document.querySelectorAll('.modal-backdrop')).to.have.length(0)
      })
      FlowRouter.go('dashboard', { _id: dashboardId })
      await waitFor(() => visible('#pwInput'))
      fill('#pwInput', password)
      enabled('#pwSubmit').click()
      await waitFor(() => {
        expect(document.querySelector('#pwInput')).to.equal(null)
        expect([...document.querySelectorAll('h4')].some(title => title.textContent.trim() === name)).to.equal(true)
        const row = [...document.querySelectorAll('.list-group-item')].find(item => item.textContent.includes(task))
        expect(row?.lastElementChild?.lastElementChild?.textContent.trim()).to.match(/^2[.,]250*$/)
        const entries = [...document.querySelectorAll('.list-group-item')]
        expect(entries.some(item => item.textContent.includes(outsideTask))).to.equal(false)
        expect(Number(entries.at(-1)?.lastElementChild?.lastElementChild?.textContent.trim().replace(',', '.'))).to.equal(2.25)
      })
    } finally {
      Meteor.call = originalCall
      document.removeEventListener('show.bs.toast', observeToast, true)
      FlowRouter.go('profile')
      await waitFor(() => visible('#avatarColor'))
      if (dashboardId) await Meteor.callAsync('removeDashboard', { dashboardId })
      // Keep the synthetic booked project until this disposable database is destroyed.
    }
  })

  it('creates, edits and removes a shared dashboard for a disposable project', async function () {
    const name = 'Dashboard project ' + Random.id()
    await createProject(name)
    const slug = 'client-test-' + Random.id().toLowerCase()
    const updatedSlug = slug + '-revised'
    const tab = await openTab('dashboards')
    enabled('.js-create-dashboard', tab).click()
    const form = await waitFor(() => visible('.js-dashboard-modal.show', tab))
    expect(visible('#selectedProject', form).value).to.equal(name)
    fill('#dashboard-slug', slug, form)
    fill('#dashboard-password', 'OnlyForLocalTest2026', form)
    enabled('#togglePassword', form).click()
    expect(visible('#dashboard-password', form).type).to.equal('text')
    enabled('#togglePassword', form).click()
    expect(visible('#dashboard-password', form).type).to.equal('password')
    choose('#dashboardPeriod', 'all', form)
    enabled('.js-create-dashboard', form).click()
    await waitFor(() => {
      expect(new URL(visible('#dashboardURL', form).value).pathname).to.equal('/dashboard/' + slug)
    })
    await waitFor(() => expect(getComputedStyle(visible('.modal-dialog', form)).transform).to.equal('none'))
    enabled('.btn-close', form).click()
    const row = await waitFor(() => {
      expect(tab.querySelector('.js-dashboard-modal')).to.equal(null)
      return visible('a[href$="/dashboard/' + slug + '"]', tab).closest('tr')
    })
    const edit = enabled('.js-edit-dashboard', row)
    const id = edit.dataset.dashboardId
    edit.click()
    const editForm = await waitFor(() => {
      const element = visible('.js-dashboard-modal.show', tab)
      expect(visible('#dashboard-slug', element).value).to.equal(slug)
      expect(visible('#dashboard-period', element).value).to.equal('all')
      return element
    })
    fill('#dashboard-slug', updatedSlug, editForm)
    choose('#dashboard-period', 'currentWeek', editForm)
    // Let Bootstrap finish opening before the successful method callback hides it.
    await waitFor(() => expect(getComputedStyle(visible('.modal-dialog', editForm)).transform).to.equal('none'))
    enabled('.js-save-dashboard', editForm).click()
    const updatedRow = await waitFor(() => {
      expect(tab.querySelector('.js-dashboard-modal')).to.equal(null)
      expect(tab.querySelector('a[href$="/dashboard/' + slug + '"]')).to.equal(null)
      const row = visible('a[href$="/dashboard/' + updatedSlug + '"]', tab).closest('tr')
      expect(row.cells[1].textContent.trim()).to.equal(t('period.currentWeek'))
      return row
    })
    const remove = enabled('.js-remove-dashboard', updatedRow)
    expect(remove.dataset.dashboardId).to.equal(id)
    const originalConfirm = window.confirm
    const originalCall = Meteor.call
    const reason = 'Simulated project dashboard removal failure'
    let requested = 0
    const existing = 'a[href$="/dashboard/' + updatedSlug + '"]'
    Meteor.call = function (method, ...args) {
      if (method === 'removeDashboard' && args[0]?.dashboardId === id) {
        requested += 1
        if (requested === 1) {
          queueMicrotask(() => args.at(-1)(new Meteor.Error('local-project-dashboard-removal', reason)))
          return undefined
        }
      }
      return originalCall.call(this, method, ...args)
    }
    const messages = []
    const observeToast = event => {
      if (event.target?.matches('.toast.bg-danger')) messages.push(event.target.querySelector('.toast-body')?.textContent.trim())
    }
    document.addEventListener('show.bs.toast', observeToast, true)
    try {
      window.confirm = () => false
      remove.click()
      expect(requested).to.equal(0)
      visible(existing, tab)

      window.confirm = () => true
      remove.click()
      await waitFor(() => {
        expect(requested).to.equal(1)
        expect(messages, 'the browser displayed the removal error').to.include(t('dashboard.removeDashboardFailed'))
        visible(existing, tab)
      })

      enabled('.js-remove-dashboard[data-dashboard-id="' + id + '"]', tab).click()
      expect(requested).to.equal(2)
    } finally {
      document.removeEventListener('show.bs.toast', observeToast, true)
      Meteor.call = originalCall
      window.confirm = originalConfirm
    }
    await waitFor(() => {
      expect(tab.querySelector('a[href$="/dashboard/' + updatedSlug + '"]')).to.equal(null)
      expect(tab.querySelector('.js-edit-dashboard[data-dashboard-id="' + id + '"]')).to.equal(null)
    })
    FlowRouter.go('dashboard', { _id: updatedSlug })
    await waitFor(() => {
      expect(FlowRouter.getRouteName()).to.equal('404')
      expect(visible('h3.text-center').textContent).to.include('404')
      expect(visible('p.text-center.text-muted').textContent.trim()).to.equal(t('globals.not_found'))
    })
    FlowRouter.go('profile')
    await waitFor(() => visible('#avatarColor'))
  })

  it('keeps working-day hours and precision after reopening settings and can reset them', async function () {
    FlowRouter.go('settings')
    const settings = await waitFor(() => {
      const field = visible('#holidayCountry')
      expect(field.options.length).to.be.greaterThan(1)
      return field.closest('form')
    })
    const initialUnit = visible('#timeunit', settings).value
    const initialPrecision = visible('#precision', settings).value
    choose('#timeunit', 'd', settings)
    await waitFor(() => visible('#hoursToDays', settings))
    fill('#hoursToDays', '7.5', settings)
    fill('#precision', '2', settings)
    enabled('.js-save').click()
    await waitFor(() => {
      expect(Meteor.user()?.profile?.timeunit).to.equal('d')
      expect(Meteor.user()?.profile?.hoursToDays).to.equal(7.5)
      expect(Meteor.user()?.profile?.precision).to.equal(2)
      expect(visible('#holidayCountry').options.length).to.be.greaterThan(1)
    })
    FlowRouter.go('profile')
    await waitFor(() => visible('#avatarColor'))
    FlowRouter.go('settings')
    await waitFor(() => {
      expect(visible('#timeunit').value).to.equal('d')
      expect(visible('#hoursToDays').value).to.equal('7.5')
      expect(visible('#precision').value).to.equal('2')
      expect(visible('#holidayCountry').options.length).to.be.greaterThan(1)
    })
    const priorCall = Meteor.call
    let resetRejected = false
    Meteor.call = function localUserReset(method, ...args) {
      if (method === 'resetUserSettings' && !resetRejected) {
        queueMicrotask(() => {
          args.at(-1)(new Meteor.Error('local-user-reset-fixture', 'Temporary user settings reset failure'))
          resetRejected = true
        })
        return
      }
      return priorCall.call(this, method, ...args)
    }
    try {
      enabled('.js-reset').click()
      await waitFor(() => expect(resetRejected).to.equal(true))
      expect(Meteor.user()?.profile).to.include({ timeunit: 'd', hoursToDays: 7.5, precision: 2 })
      expect(visible('#timeunit').value).to.equal('d')
      expect(visible('#hoursToDays').value).to.equal('7.5')
      expect(visible('#precision').value).to.equal('2')
    } finally {
      Meteor.call = priorCall
    }
    enabled('.js-reset').click()
    await waitFor(() => {
      expect(Meteor.user()?.profile?.timeunit).to.equal(undefined)
      expect(Meteor.user()?.profile?.hoursToDays).to.equal(undefined)
      expect(Meteor.user()?.profile?.precision).to.equal(undefined)
      expect(visible('#timeunit').value).to.equal(initialUnit)
      expect(visible('#precision').value).to.equal(initialPrecision)
    })
  })
}
