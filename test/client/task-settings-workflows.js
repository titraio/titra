import { expect } from 'chai'
import { FlowRouter } from 'meteor/ostrio:flow-router-extra'
import { Meteor } from 'meteor/meteor'
import { Random } from 'meteor/random'
import { Globalsettings } from '../../imports/api/globalsettings/globalsettings.js'
import CustomFields from '../../imports/api/customfields/customfields.js'
import Tasks from '../../imports/api/tasks/tasks.js'
import Projects from '../../imports/api/projects/projects.js'
import Timecards from '../../imports/api/timecards/timecards.js'
import { t } from '../../imports/utils/i18n.js'
import { cleanupProjectFixture, createProject, enabled, fill, testAccountPassword, visible, waitFor } from './browser-helpers.js'

export function taskSettingsCases() {
  it('keeps task form values and retries failed create, update and delete operations', async function () {
    const suffix = Random.id()
    const name = 'Retry planned task ' + suffix
    const renamed = 'Revised planned task ' + suffix
    const projectId = await createProject('Task write recovery ' + suffix)
    const start = '2025-03-10'
    const end = '2025-03-12'
    const revisedEnd = '2025-03-14'
    const retainedTask = 'Retained task ' + suffix
    await Meteor.callAsync('insertProjectTask', {
      projectId, name: retainedTask, start: new Date(start), end: new Date(end),
    })
    const originalCall = Meteor.call
    const methods = ['insertProjectTask', 'updateTask', 'removeProjectTask']
    const attempts = Object.fromEntries(methods.map(method => [method, 0]))
    const rejected = new Set()
    let taskId
    Meteor.call = function localTaskWrite(method, ...args) {
      const data = args[0]
      const own = data?.projectId === projectId || (taskId && data?.taskId === taskId)
      if (methods.includes(method) && own) {
        attempts[method] += 1
        if (attempts[method] === 1) {
          queueMicrotask(() => {
            args.at(-1)(new Meteor.Error('local-task-write-fixture', 'Temporary task operation failure: ' + method))
            rejected.add(method)
          })
          return
        }
      }
      return originalCall.call(this, method, ...args)
    }
    try {
      enabled('#tasks-tab').click()
      const tab = await waitFor(() => visible('#tasks.active.show'))
      await waitFor(() => {
        visible('#projectGantt svg.gantt .bar-wrapper', tab)
        expect(visible('#projectTasks .dt-scrollable', tab).textContent).to.include(retainedTask)
      })
      enabled('.js-open-task-modal', tab).click()
      const modal = await waitFor(() => visible('#task-modal.show', tab))
      fill('#name', name, modal)
      fill('#start', start, modal)
      fill('#end', end, modal)
      enabled('.js-save-task', modal).click()
      await waitFor(() => {
        expect(rejected.has('insertProjectTask')).to.equal(true)
        expect(visible('#name', modal).value).to.equal(name)
        expect(visible('#start', modal).value).to.equal(start)
        expect(visible('#end', modal).value).to.equal(end)
        expect(Tasks.find({ projectId }).count()).to.equal(1)
        expect(modal.classList.contains('show')).to.equal(true)
      })
      enabled('.js-save-task', modal).click()
      taskId = await waitFor(() => {
        expect(modal.classList.contains('show')).to.equal(false)
        const task = Tasks.findOne({ projectId, name })
        expect(task?._id).to.be.a('string')
        expect(Tasks.find({ projectId }).count()).to.equal(2)
        visible('#projectGantt .bar-wrapper[data-id="' + task._id + '"]', tab)
        return task._id
      })
      const bar = visible('#projectGantt .bar-wrapper[data-id="' + taskId + '"]', tab)
      bar.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await waitFor(() => {
        expect(visible('#name', visible('#task-modal.show', tab)).value).to.equal(name)
        expect(visible('#end', modal).value).to.equal(end)
      })
      fill('#name', renamed, modal)
      fill('#end', revisedEnd, modal)
      enabled('.js-save-task', modal).click()
      await waitFor(() => {
        expect(rejected.has('updateTask')).to.equal(true)
        expect(visible('#name', modal).value).to.equal(renamed)
        expect(visible('#end', modal).value).to.equal(revisedEnd)
        expect(Tasks.findOne(taskId)?.name).to.equal(name)
        expect(Tasks.findOne(taskId)?.end.toISOString().slice(0, 10)).to.equal(end)
        expect(modal.classList.contains('show')).to.equal(true)
      })
      enabled('.js-save-task', modal).click()
      await waitFor(() => {
        expect(modal.classList.contains('show')).to.equal(false)
        expect(Tasks.findOne(taskId)?.name).to.equal(renamed)
        expect(Tasks.findOne(taskId)?.end.toISOString().slice(0, 10)).to.equal(revisedEnd)
        expect(visible('#projectTasks .dt-scrollable', tab).textContent).to.include(renamed)
      })
      visible('#projectGantt .bar-wrapper[data-id="' + taskId + '"]', tab).dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await waitFor(() => expect(visible('#name', visible('#task-modal.show', tab)).value).to.equal(renamed))

      const confirmDeletion = async () => {
        enabled('.js-remove-task', modal).click()
        const confirm = await waitFor(() => visible('body > .modal.show:has([data-ret="true"])'))
        await waitFor(() => expect(confirm.style.zIndex).not.to.equal(''))
        enabled('[data-ret="true"]', confirm).click()
        await waitFor(() => expect(confirm.isConnected).to.equal(false))
      }
      await confirmDeletion()
      await waitFor(() => {
        expect(rejected.has('removeProjectTask')).to.equal(true)
        expect(Tasks.findOne(taskId)?.name).to.equal(renamed)
        expect(visible('#name', modal).value).to.equal(renamed)
        expect(modal.classList.contains('show')).to.equal(true)
      })
      await confirmDeletion()
      await waitFor(() => {
        expect(Tasks.findOne(taskId)).to.equal(undefined)
        expect(Tasks.find({ projectId }).count()).to.equal(1)
        expect(modal.classList.contains('show')).to.equal(false)
        expect(tab.querySelector('#projectGantt .bar-wrapper[data-id="' + taskId + '"]')).to.equal(null)
        expect(visible('#projectTasks .dt-scrollable', tab).textContent).not.to.include(renamed)
        expect(visible('#projectTasks .dt-scrollable', tab).textContent).to.include(retainedTask)
        expect(Tasks.findOne({ projectId, name: retainedTask })).not.to.equal(undefined)
      })
      expect(attempts).to.deep.equal({ insertProjectTask: 2, updateTask: 2, removeProjectTask: 2 })
      // Preserve the existing assertion that another task is unaffected, then
      // delete the last remaining task via its real Gantt/modal workflow.
      Meteor.call = originalCall
      const retainedId = Tasks.findOne({ projectId, name: retainedTask })._id
      visible('#projectGantt .bar-wrapper[data-id="' + retainedId + '"]', tab).dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await waitFor(() => expect(visible('#name', visible('#task-modal.show', tab)).value).to.equal(retainedTask))
      await confirmDeletion()
      await waitFor(() => {
        expect(Tasks.find({ projectId }).count()).to.equal(0)
        expect(modal.classList.contains('show')).to.equal(false)
        expect(tab.querySelectorAll('#projectGantt .bar-wrapper')).to.have.length(0)
        expect(visible('#projectTasks .dt-scrollable', tab).textContent).not.to.include(retainedTask)
      })
      const newName = 'New task after empty project ' + suffix
      enabled('.js-open-task-modal', tab).click()
      await waitFor(() => visible('#task-modal.show', tab))
      fill('#name', newName, modal)
      fill('#start', start, modal)
      fill('#end', end, modal)
      enabled('.js-save-task', modal).click()
      await waitFor(() => {
        expect(modal.classList.contains('show')).to.equal(false)
        const replacement = Tasks.findOne({ projectId, name: newName })
        expect(replacement?._id).to.be.a('string').and.not.to.equal(retainedId)
        expect(Tasks.find({ projectId }).count()).to.equal(1)
        expect(tab.querySelectorAll('#projectGantt .bar-wrapper')).to.have.length(1)
        visible('#projectGantt .bar-wrapper[data-id="' + replacement._id + '"]', tab)
        expect(visible('#projectTasks .dt-scrollable', tab).textContent).to.include(newName)
        expect(visible('#projectTasks .dt-scrollable', tab).textContent).not.to.include(retainedTask)
      })
    } finally {
      Meteor.call = originalCall
      const dialog = document.querySelector('#task-modal.show')
      if (dialog) {
        enabled('.btn-close', dialog).click()
        await waitFor(() => expect(dialog.classList.contains('show')).to.equal(false))
      }
      FlowRouter.go('profile')
      await waitFor(() => visible('#avatarColor'))
      await cleanupProjectFixture(projectId)
    }
  })

  it('shows planned effort warnings and exact budgets, then edits and deletes a task', async function () {
    const suffix = Random.id()
    const baseName = 'Planning predecessor ' + suffix
    const name = 'Planned delivery ' + suffix
    const updated = 'Revised delivery ' + suffix
    const nearBudget = 'Near budget ' + suffix
    const onBudget = 'On budget ' + suffix
    const projectId = await createProject('Edit tasks ' + suffix)
    const setting = () => Globalsettings.findOne({ name: 'enableTaskPlanning' })?.value
    await waitFor(() => expect(setting()).to.equal(false))
    const setPlanning = value => Meteor.callAsync('updateGlobalSettings', [{ name: 'enableTaskPlanning', value }])
    const start = new Date(Date.now() - 3 * 86400000).toISOString().slice(0, 10)
    const end = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10)
    const revisedEnd = new Date(Date.now() + 4 * 86400000).toISOString().slice(0, 10)
    await Meteor.callAsync('insertProjectTask', {
      projectId, name: baseName, start: new Date(start), end: new Date(end), estimatedHours: 4,
    })
    await Meteor.callAsync('insertProjectTask', {
      projectId, name, start: new Date(start), end: new Date(end), estimatedHours: 1.5,
    })
    await Meteor.callAsync('insertTimeCard', {
      projectId, user: Meteor.userId(), date: new Date(start), task: name, hours: 2,
    })

    for (const [task, hours] of [[nearBudget, 4.25], [onBudget, 4]]) {
      await Meteor.callAsync('insertProjectTask', {
        projectId, name: task, start: new Date(start), end: new Date(end), estimatedHours: 4,
      })
      await Meteor.callAsync('insertTimeCard', {
        projectId, user: Meteor.userId(), date: new Date(start), task, hours,
      })
    }

    try {
      await setPlanning(true)
      await waitFor(() => expect(setting()).to.equal(true))
      enabled('#tasks-tab').click()
      const tab = await waitFor(() => visible('#tasks.active.show'))
      const task = await waitFor(() => {
        visible('#projectGantt svg.gantt .bar-wrapper', tab)
        const current = Tasks.findOne({ projectId, name })
        expect(current).to.be.an('object')
        return current
      })
      const bar = () => visible('#projectGantt .bar-wrapper[data-id="' + task._id + '"]', tab)
      const taskRow = taskName => {
        const row = [...tab.querySelectorAll('#projectTasks .dt-scrollable .dt-row')]
          .find(node => [...node.querySelectorAll('.dt-cell__content')].some(cell => cell.textContent.trim() === taskName))
        expect(row, taskName).to.be.an.instanceof(HTMLElement)
        return row
      }
      await waitFor(() => {
        const positive = taskRow(name)
        expect(positive.querySelector('.progress-bar.bg-danger').textContent.trim()).to.match(/^133/)
        expect([...positive.querySelectorAll('.text-danger')].some(cell => /^\+0[.,]5/.test(cell.textContent))).to.equal(true)
        expect(taskRow(baseName).querySelector('.progress-bar.bg-success').textContent.trim()).to.match(/^0/)
        expect([...taskRow(baseName).querySelectorAll('.text-success')].some(cell => /^-4/.test(cell.textContent))).to.equal(true)
        const warning = taskRow(nearBudget)
        expect(warning.querySelector('.progress-bar.bg-warning').textContent.trim()).to.match(/^106/)
        expect([...warning.querySelectorAll('.text-danger')].some(cell => /^\+0[.,]25/.test(cell.textContent))).to.equal(true)
        const exact = taskRow(onBudget)
        const exactProgress = exact.querySelector('.progress-bar.bg-success')
        expect(exactProgress.getAttribute('aria-valuenow')).to.equal('100')
        expect(exactProgress.textContent.trim()).to.match(/^100(?:[.,]0+)?%$/)
        expect([...exact.querySelectorAll('.text-muted')].some(cell => /^0(?:[.,]0+)?$/.test(cell.textContent))).to.equal(true)
      })

      bar().dispatchEvent(new MouseEvent('click', { bubbles: true }))
      const modal = await waitFor(() => {
        const current = visible('#task-modal.show')
        expect(visible('#name', current).value).to.equal(name)
        return current
      })
      expect(visible('#start', modal).value).to.equal(start)
      expect(visible('#end', modal).value).to.equal(end)
      expect(visible('#estimatedHours', modal).value).to.equal('1.5')
      const predecessor = Tasks.findOne({ projectId, name: baseName })
      const dependencies = visible('#dependencies', modal)
      expect([...dependencies.options].some(option => option.value === task._id)).to.equal(false)
      expect([...dependencies.options].some(option => option.value === predecessor._id && option.textContent === baseName)).to.equal(true)
      dependencies.value = predecessor._id
      dependencies.dispatchEvent(new Event('change', { bubbles: true }))
      fill('#name', updated, modal)
      fill('#end', revisedEnd, modal)
      fill('#estimatedHours', '2.5', modal)
      enabled('.js-save-task', modal).click()
      await waitFor(() => {
        expect(modal.classList.contains('show')).to.equal(false)
        expect(taskRow(updated).textContent).to.contain(baseName)
        expect(Tasks.findOne(task._id)?.end.toISOString().slice(0, 10)).to.equal(revisedEnd)
      })
      bar().dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await waitFor(() => {
        expect(visible('#name', visible('#task-modal.show')).value).to.equal(updated)
        expect(visible('#estimatedHours', modal).value).to.equal('2.5')
        expect(visible('#dependencies', modal).value).to.equal(predecessor._id)
      })

      async function chooseDeletion(answer) {
        enabled('.js-remove-task', modal).click()
        const confirm = await waitFor(() => visible('body > .modal.show:has([data-ret="true"])'))
        await waitFor(() => expect(confirm.style.zIndex).not.to.equal(''))
        enabled('[data-ret="' + answer + '"]', confirm).click()
        await waitFor(() => expect(confirm.isConnected).to.equal(false))
      }
      await chooseDeletion(false)
      expect(Tasks.findOne(task._id)?.name).to.equal(updated)
      visible('#task-modal.show')
      await chooseDeletion(true)
      await waitFor(() => {
        expect(Tasks.findOne(task._id)).to.equal(undefined)
        expect(modal.classList.contains('show')).to.equal(false)
        expect(tab.textContent).not.to.contain(updated)
        taskRow(baseName)
        expect(tab.querySelector('#projectGantt .bar-wrapper[data-id="' + task._id + '"]')).to.equal(null)
      })
    } finally {
      await setPlanning(false)
      await waitFor(() => expect(setting()).to.equal(false))
      // Give the table its scheduled update after restoring the setting.
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    }
  })

  it('shows a task custom field in the project table and persists changes made from that row', async function () {
    const suffix = Random.id()
    const field = 'deliveryNote' + suffix
    const name = 'Task with context ' + suffix
    FlowRouter.go('profile')
    await waitFor(() => visible('#avatarColor'))
    const projectId = await createProject('Task custom fields ' + suffix)
    const classname = 'task'
    await Meteor.callAsync('addCustomField', { classname, name: field, type: 'text', desc: 'Delivery note' })
    const subscription = Meteor.subscribe('customfieldsForClass', { classname })
    let fieldId
    try {
      fieldId = await waitFor(() => {
        expect(subscription.ready()).to.equal(true)
        const id = CustomFields.findOne({ name: field })?._id
        expect(id).to.be.a('string')
        return id
      })
      await Meteor.callAsync('insertProjectTask', {
        projectId, name, start: new Date('2025-03-10T00:00:00Z'), end: new Date('2025-03-12T00:00:00Z'),
        customfields: { [field]: 'Ready for review' },
      })
      enabled('#tasks-tab').click()
      const tab = await waitFor(() => visible('#tasks.active.show'))
      const findCell = value => {
        const match = [...tab.querySelectorAll('#projectTasks .dt-scrollable .dt-cell__content')]
          .find(cell => cell.textContent.trim() === value)
        expect(match, value).to.be.an.instanceof(HTMLElement)
        return match
      }
      const openFromRow = async value => {
        const cell = await waitFor(() => findCell(name))
        cell.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, view: window }))
        return waitFor(() => {
          const modal = visible('#task-modal.show')
          expect(visible('#name', modal).value).to.equal(name)
          expect(visible('#' + field, modal).value).to.equal(value)
          return modal
        })
      }
      await waitFor(() => {
        expect(visible('#projectTasks .dt-header', tab).textContent).to.contain('Delivery note')
        findCell('Ready for review')
      })
      const modal = await openFromRow('Ready for review')
      fill('#' + field, 'Approved for delivery', modal)
      enabled('.js-save-task', modal).click()
      await waitFor(() => {
        expect(modal.classList.contains('show')).to.equal(false)
        expect(Tasks.findOne({ projectId, name })?.[field]).to.equal('Approved for delivery')
        findCell('Approved for delivery')
      })
      const reopened = await openFromRow('Approved for delivery')
      enabled('.btn-close', reopened).click()
      await waitFor(() => expect(reopened.classList.contains('show')).to.equal(false))
    } finally {
      FlowRouter.go('profile')
      await waitFor(() => visible('#avatarColor'))
      if (fieldId) await Meteor.callAsync('removeCustomField', { _id: fieldId })
      subscription.stop()
      await cleanupProjectFixture(projectId)
    }
  })

  it('recovers a default task selection after a failed write and books the chosen task', async function () {
    const suffix = Random.id()
    const first = 'Preparation ' + suffix
    const second = 'Delivery ' + suffix
    FlowRouter.go('profile')
    await waitFor(() => visible('#avatarColor'))
    const projectId = await createProject('Default task ' + suffix)
    const start = new Date(Date.now() - 3 * 86400000).toISOString().slice(0, 10)
    const end = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10)
    await Meteor.callAsync('insertProjectTask', { projectId, name: first, start: new Date(start), end: new Date(end) })

    enabled('#tasks-tab').click()
    let tab = await waitFor(() => {
      const active = visible('#tasks.active.show')
      visible('#projectGantt svg.gantt .bar-wrapper', active)
      return active
    })
    const taskModal = tab.querySelector('#task-modal')
    let modalShown = false
    taskModal.addEventListener('shown.bs.modal', () => { modalShown = true }, { once: true })
    enabled('.js-open-task-modal', tab).click()
    const modal = await waitFor(() => {
      expect(modalShown).to.equal(true)
      return visible('#task-modal.show')
    })
    enabled('.js-save-task', modal).click()
    expect(visible('#name', modal).classList.contains('is-invalid')).to.equal(true)
    fill('#name', second, modal)
    fill('#start', start, modal)
    fill('#end', end, modal)
    enabled('.js-save-task', modal).click()
    const pair = await waitFor(() => {
      expect(modal.classList.contains('show')).to.equal(false)
      return [first, second].map(name => {
        const task = Tasks.findOne({ projectId, name })
        expect(task?._id).to.be.a('string')
        visible('#projectGantt .bar-wrapper[data-id="' + task._id + '"]', tab)
        return task._id
      })
    })
    const check = id => enabled('#projectTasks input[type="checkbox"][data-id="' + id + '"]', tab)
    const selection = name => waitFor(() => {
      expect(Projects.findOne(projectId)?.defaultTask || undefined).to.equal(name)
      expect(check(pair[0]).checked).to.equal(name === first)
      expect(check(pair[1]).checked).to.equal(name === second)
    })
    await selection(undefined)
    const previousCall = Meteor.call
    let delivered = false
    Meteor.call = function rejectDefaultTaskFixture(method, ...args) {
      if (method === 'setDefaultTaskForProject' && args[0]?.projectId === projectId && !delivered) {
        expect(args[0].taskId).to.equal(pair[0])
        queueMicrotask(() => {
          args.at(-1)(new Meteor.Error('local-default-task-write-fixture', 'Simulated default task write failure'))
          delivered = true
        })
        return
      }
      return previousCall.call(this, method, ...args)
    }
    try {
      check(pair[0]).click()
      await waitFor(() => expect(delivered).to.equal(true))
      expect(Projects.findOne(projectId)?.defaultTask || undefined).to.equal(undefined)
      expect(Tasks.findOne(pair[0])?.isDefaultTask || false).to.equal(false)
    } finally {
      Meteor.call = previousCall
    }
    FlowRouter.go('profile')
    await waitFor(() => visible('#avatarColor'))
    FlowRouter.go('editproject', { id: projectId })
    await waitFor(() => {
      visible('#editProjectForm #name')
      visible('#project-access-rights-table .datatable')
      enabled('#tasks-tab')
    })
    enabled('#tasks-tab').click()
    tab = await waitFor(() => {
      const current = visible('#tasks.active.show')
      visible('#projectGantt svg.gantt .bar-wrapper', current)
      visible('#projectTasks input[data-id="' + pair[0] + '"]', current)
      return current
    })
    await selection(undefined)
    check(pair[0]).click()
    await selection(first)
    check(pair[1]).click()
    await selection(second)
    check(pair[1]).click()
    await selection(undefined)
    check(pair[1]).click()
    await selection(second)

    FlowRouter.go('tracktime', { projectId }, { view: 'd' })
    const form = await waitFor(() => {
      const current = visible('form:has(.js-toggle-timecards)')
      visible('.js-target-project[data-value="' + projectId + '"]', current)
      expect(visible('.js-tasksearch-input', current).value).to.equal(second)
      return current
    })
    fill('#hours', '0.75', form)
    enabled('.js-save', form).click()
    await waitFor(() => {
      expect(Timecards.findOne({ projectId, task: second })?.hours).to.equal(0.75)
      expect(Timecards.findOne({ projectId, task: first })).to.equal(undefined)
      expect(visible('#hours', form).value).to.equal('')
    })
  })

  it('shows local runtime information and handles release metadata and lookup failures', async function () {
    FlowRouter.go('about')
    await waitFor(() => {
      visible('#retrieveChangeLog')
      expect(document.querySelector('form:has(#retrieveChangeLog)').textContent).to.match(/Node\.js:\s+\d+/)
    })
    const original = $.getJSON
    let response = { tag_name: 'v9.8.7-local', published_at: '2025-03-10T12:00:00Z', body: 'Example release notes for this test.' }
    let reject = false
    $.getJSON = function localRelease(url) {
      expect(url).to.equal('https://api.github.com/repos/titraio/titra/releases/latest')
      const result = $.Deferred()
      if (reject) result.reject()
      else result.resolve(response)
      return result
    }
    const toggle = enabled('#retrieveChangeLog')
    const panel = document.querySelector('#changelog')
    const close = async () => {
      toggle.click()
      await waitFor(() => expect(panel.matches('.collapse:not(.show)')).to.equal(true))
    }
    try {
      toggle.click()
      await waitFor(() => {
        const link = visible('#changelog.show #titra-changelog a')
        expect(link.textContent).to.equal(response.tag_name)
        expect(link.getAttribute('href')).to.equal('https://github.com/titraio/titra/releases/tag/' + response.tag_name)
        expect(document.querySelector('#titra-changelog').textContent).to.contain(response.body)
      })
      await close()
      response = {}
      toggle.click()
      await waitFor(() => expect(visible('#changelog.show #titra-changelog').textContent).to.equal(t('settings.titra_changelog_error')))
      await close()
      reject = true
      toggle.click()
      await waitFor(() => expect(visible('#changelog.show #titra-changelog').textContent).to.equal(t('settings.titra_changelog_error')))
    } finally {
      $.getJSON = original
    }
  })

  it('formats long runtime uptime and zero free memory from local statistics', async function () {
    const realCall = Meteor.call
    const fixture = {
      version: 'test-runtime',
      process: { nodeVersion: '26.15.1', uptime: 2 * 86400 + 3 * 3600 + 4 * 60 },
      meteor: { meteorVersion: '3.6.0' },
      mongo: { mongoVersion: 'test' },
      os: { type: 'Fixture OS', arch: 'local', totalmem: 2 * 1024 ** 3, freemem: 0 },
    }
    try {
      FlowRouter.go('profile')
      await waitFor(() => visible('#avatarColor'))
      let reads = 0
      let rejected = false
      Meteor.call = function localRuntime(method, ...args) {
        if (method === 'getStatistics') {
          reads += 1
          if (reads === 1) {
            queueMicrotask(() => {
              args.at(-1)(new Meteor.Error('local-runtime-read-fixture', 'Temporary runtime statistics failure'))
              rejected = true
            })
          } else {
            queueMicrotask(() => args.at(-1)(null, fixture))
          }
          return
        }
        return realCall.call(this, method, ...args)
      }
      FlowRouter.go('about')
      await waitFor(() => {
        visible('#retrieveChangeLog')
        expect(rejected).to.equal(true)
        expect(document.querySelector('form:has(#retrieveChangeLog)').textContent).not.to.include(fixture.os.type)
      })
      FlowRouter.go('profile')
      await waitFor(() => visible('#avatarColor'))
      FlowRouter.go('about')
      const text = label => {
        const item = [...document.querySelectorAll('form:has(#retrieveChangeLog) li')]
          .find(node => node.querySelector('strong')?.textContent === label + ':')
        expect(item, label).to.be.an.instanceof(HTMLElement)
        return item.textContent.replace(/\s+/g, ' ').trim()
      }
      await waitFor(() => {
        expect(text(t('about.uptime'))).to.include('2 ' + t('globals.day_plural') + ', 3 ' + t('globals.hour_plural') + ', 4 ' + t('globals.minute_plural'))
        expect(text(t('about.total_memory'))).to.match(/2 GB$/)
        expect(text(t('about.free_memory'))).to.match(/0 Byte$/)
        expect(text(t('about.os'))).to.include('Fixture OS (local)')
        expect(reads).to.equal(2)
      })
    } finally {
      Meteor.call = realCall
      FlowRouter.go('profile')
      await waitFor(() => visible('#avatarColor'))
    }
  })

  it('rejects mismatched and weak passwords before saving a valid one', async function () {
    const original = testAccountPassword
    const revised = 'Changed!Titra2026'
    const userId = Meteor.userId()
    const route = () => {
      FlowRouter.go('changePassword')
      return waitFor(() => visible('#at-field-current-password'))
    }
    const submit = (current, password, confirmation) => {
      fill('#at-field-current-password', current)
      fill('#at-field-password', password)
      fill('#at-field-password-again', confirmation)
      visible('#at-field-password').dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'a' }))
      enabled('#changePassword').click()
    }

    await route()
    submit(original, revised, 'Does-not-match!')
    expect(visible('.notification').textContent).to.equal(t('login.password_mismatch'))
    expect(visible('#at-field-password-again').classList.contains('is-invalid')).to.equal(true)

    FlowRouter.go('projectlist')
    await waitFor(() => {
      visible('.all-projects-bg .js-chart-container svg')
      visible('.all-projects-bg .js-pie-chart-container svg')
    })
    await route()
    submit(original, 'short', 'short')
    expect(visible('.notification').textContent).to.equal(t('login.password_insufficient'))
    expect(visible('.js-password-feedback').classList.contains('invalid-feedback')).to.equal(true)

    submit(original, revised, revised)
    await waitFor(() => {
      expect(FlowRouter.getRouteName()).to.equal('projectlist')
      expect(Meteor.userId()).to.equal(userId)
      visible('.all-projects-bg .js-chart-container svg')
      visible('.all-projects-bg .js-pie-chart-container svg')
    })
    // The real server must accept the new password for the reverse operation.
    // Restore the fixture so other tests can reuse the documented credentials.
    await route()
    submit(revised, original, original)
    await waitFor(() => {
      expect(FlowRouter.getRouteName()).to.equal('projectlist')
      expect(Meteor.userId()).to.equal(userId)
      visible('.all-projects-bg .js-chart-container svg')
      visible('.all-projects-bg .js-pie-chart-container svg')
    })
  })
}
