import { t } from '../../imports/utils/i18n.js'
import { expect } from 'chai'
import { FlowRouter } from 'meteor/ostrio:flow-router-extra'
import { Meteor } from 'meteor/meteor'
import { Random } from 'meteor/random'
import Timecards from '../../imports/api/timecards/timecards.js'
import { cleanupProjectFixture, createProject, enabled, fill, visible, waitFor } from './browser-helpers.js'

export function ticketPickerCases() {

  it('filters imported task suggestions by literal text before booking', async function () {
    const suffix = Random.id()
    const projectId = await createProject('Imported task suggestions ' + suffix)
    const source = { _id: 'local-source-' + suffix, name: 'local-fixture', description: 'Imported tasks' }
    const chosen = 'Delivery [review] ' + suffix
    const unrelated = 'Planning ' + suffix
    const rows = [
      { name: chosen, description: 'Prepared delivery' },
      { name: unrelated, description: 'Unrelated planning' },
    ]
    const original = Meteor.call
    const requests = []
    let failList = false
    let listRejected = false
    let failTasks = false
    let tasksRejected = false
    Meteor.call = function (method, ...args) {
      if (method === 'inboundinterfaces.get') {
        if (failList) {
          failList = false
          queueMicrotask(() => {
            args.at(-1)(new Meteor.Error('local-inbound-list-fixture', 'Simulated local list failure'))
            listRejected = true
          })
        } else queueMicrotask(() => args.at(-1)(null, [source]))
        return
      }
      if (method === 'inboundinterfaces.getTasks') {
        requests.push(args[0])
        if (failTasks) {
          failTasks = false
          queueMicrotask(() => {
            args.at(-1)(new Meteor.Error('local-inbound-tasks-fixture', 'Simulated local tasks failure'))
            tasksRejected = true
          })
        } else queueMicrotask(() => args.at(-1)(null, rows))
        return
      }
      return original.call(this, method, ...args)
    }
    try {
      FlowRouter.go('tracktime', { projectId }, { view: 'd', date: '2025-03-10' })
      const form = await waitFor(() => {
        const tracking = visible('form:has(.js-toggle-timecards)')
        visible('.js-target-project[data-value="' + projectId + '"]', tracking)
        visible('.js-tasksearch-input.dropdown-toggle', tracking)
        return tracking
      })
      const input = visible('.js-tasksearch-input', form)
      const selectSuggestion = async () => {
        input.focus()
        fill('.js-tasksearch-input', '[review]', form)
        input.dispatchEvent(new KeyboardEvent('keyup', { key: 'w', bubbles: true }))
        const suggestion = await waitFor(() => {
          input.dispatchEvent(new Event('input', { bubbles: true }))
          const menu = visible('.dropdown-menu.show', input.parentElement)
          const buttons = [...menu.querySelectorAll('button.dropdown-item')]
          expect(buttons.map(button => button.dataset.label)).to.deep.equal([chosen])
          return buttons[0]
        })
        suggestion.click()
        await waitFor(() => expect(input.value).to.equal(chosen))
      }
      await selectSuggestion()
      expect(Timecards.findOne({ projectId, task: chosen })).to.equal(undefined)
      const clear = input.parentElement.querySelector('.js-remove-value')
      expect(clear).to.be.an.instanceof(Element)
      clear.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
      await waitFor(() => expect(input.value).to.equal(''))
      await selectSuggestion()
      expect(Timecards.findOne({ projectId, task: chosen })).to.equal(undefined)
      expect(requests, 'task suggestions were scoped to the selected project').to.deep.include({ _id: source._id, projectId })

      // The separate task chooser has its own source-loading flow.
      // Recover from temporary list and task requests without any real provider.
      const openPopup = async () => {
        enabled('.js-show-task-select-popup', form).click()
        return waitFor(() => visible('#taskSelectPopup.show'))
      }
      const closePopup = async popup => {
        enabled('.btn-close', popup).click()
        await waitFor(() => expect(document.querySelector('#taskSelectPopup')).to.equal(null))
      }
      const sourceTab = '#' + source.name + '-tab'
      failList = true
      let popup = await openPopup()
      await waitFor(() => {
        expect(listRejected).to.equal(true)
        expect(popup.querySelector(sourceTab)).to.equal(null)
        visible('#local-tab', popup)
      })
      await closePopup(popup)
      popup = await openPopup()
      failTasks = true
      await waitFor(() => enabled(sourceTab, popup)).then(tab => tab.click())
      await waitFor(() => {
        expect(tasksRejected).to.equal(true)
        const panel = visible('#' + source.name + '.active.show', popup)
        expect(panel.querySelectorAll('.js-select-task')).to.have.length(0)
        expect(input.value).to.equal(chosen)
      })
      await closePopup(popup)
      popup = await openPopup()
      await waitFor(() => enabled(sourceTab, popup)).then(tab => tab.click())
      const panel = await waitFor(() => {
        const node = visible('#' + source.name + '.active.show', popup)
        expect([...node.querySelectorAll('.js-select-task')].map(button => button.dataset.task).sort()).to.deep.equal([chosen, unrelated].sort())
        expect(node.textContent).to.include('Prepared delivery')
        return node
      })
      const query = visible('#taskSelectSearch', popup)
      fill('#taskSelectSearch', '[review]', popup)
      query.dispatchEvent(new KeyboardEvent('keyup', { key: 'w', bubbles: true }))
      const matching = await waitFor(() => {
        const buttons = [...panel.querySelectorAll('.js-select-task')]
        expect(buttons.map(button => button.dataset.task)).to.deep.equal([chosen])
        return buttons[0]
      })
      matching.click()
      await waitFor(() => {
        expect(document.querySelector('#taskSelectPopup')).to.equal(null)
        expect(input.value).to.equal(chosen)
        expect(Timecards.find({ projectId }).count()).to.equal(0)
      })

      fill('#hours', '0.5', form)
      enabled('.js-save', form).click()
      await waitFor(() => {
        expect(Timecards.findOne({ projectId, task: chosen })?.hours).to.equal(0.5)
        expect(Timecards.findOne({ projectId, task: unrelated })).to.equal(undefined)
      })
    } finally {
      Meteor.call = original
      FlowRouter.go('profile')
      await waitFor(() => visible('#avatarColor'))
      await cleanupProjectFixture(projectId)
    }
  })
  it('recovers the task autocomplete after a failed source list and task fetch', async function () {
    const suffix = Random.id()
    const projectId = await createProject('Imported autocomplete ' + suffix)
    const source = { _id: 'local-autocomplete-' + suffix, name: 'local-autocomplete', description: 'Imported suggestions' }
    const task = 'Review contract ' + suffix
    const distractor = 'Write notes ' + suffix
    const original = Meteor.call
    const failures = []
    const requests = []
    let phase = 'list'
    Meteor.call = function (method, ...args) {
      if (method === 'inboundinterfaces.get') {
        queueMicrotask(() => {
          if (phase === 'list') {
            args.at(-1)(new Meteor.Error('local-autocomplete-list', 'Simulated source-list failure'))
            failures.push('list')
          } else args.at(-1)(null, [source])
        })
        return
      }
      if (method === 'inboundinterfaces.getTasks') {
        requests.push(args[0])
        queueMicrotask(() => {
          if (phase === 'tasks') {
            args.at(-1)(new Meteor.Error('local-autocomplete-tasks', 'Simulated source-task failure'))
            failures.push('tasks')
          } else args.at(-1)(null, [{ name: task }, { name: distractor }])
        })
        return
      }
      return original.call(this, method, ...args)
    }
    const open = async () => {
      FlowRouter.go('tracktime', { projectId }, { view: 'd', date: '2025-03-10' })
      return waitFor(() => {
        const form = visible('form:has(.js-toggle-timecards)')
        visible('.js-target-project[data-value="' + projectId + '"]', form)
        visible('.js-tasksearch-input.dropdown-toggle', form)
        return form
      })
    }
    const leave = async () => {
      FlowRouter.go('profile')
      await waitFor(() => visible('#avatarColor'))
    }
    const search = form => {
      const field = visible('.js-tasksearch-input', form)
      field.focus()
      fill('.js-tasksearch-input', 'Review contract ' + suffix, form)
      field.dispatchEvent(new KeyboardEvent('keyup', { key: 't', bubbles: true }))
      return field
    }
    try {
      for (const failedStage of ['list', 'tasks']) {
        phase = failedStage
        const form = await open()
        await waitFor(() => expect(failures).to.include(failedStage))
        const input = search(form)
        await waitFor(() => {
          expect(input.value).to.equal(task)
          expect(input.parentElement.querySelector('[data-label="' + task + '"]')).to.equal(null)
          expect(Timecards.find({ projectId }).count()).to.equal(0)
        })
        await leave()
      }
      expect(requests).to.deep.include({ _id: source._id, projectId })
      phase = 'ready'
      const form = await open()
      const input = search(form)
      const match = await waitFor(() => {
        input.dispatchEvent(new Event('input', { bubbles: true }))
        const menu = visible('.dropdown-menu.show', input.parentElement)
        const buttons = [...menu.querySelectorAll('button.dropdown-item')]
        expect(buttons.map(button => button.dataset.label)).to.deep.equal([task])
        return buttons[0]
      })
      match.click()
      await waitFor(() => expect(input.value).to.equal(task))
      fill('#hours', '0.75', form)
      enabled('.js-save', form).click()
      await waitFor(() => {
        const saved = Timecards.find({ projectId }).fetch()
        expect(saved).to.have.length(1)
        expect(saved[0]).to.include({ task, hours: 0.75, projectId })
      })
      expect([...new Set(failures)]).to.have.members(['list', 'tasks'])
    } finally {
      Meteor.call = original
      await leave()
    }
  })

  it('keeps GitLab suggestions available when Zammad is offline and recovers after reopening', async function () {
    const suffix = Random.id()
    const projectId = await createProject('Ticket picker ' + suffix)
    const zammad = 'https://zammad-picker.invalid/'
    const gitlab = 'https://gitlab-picker.invalid/'
    const zammadTask = 'Support ' + suffix
    const gitlabTask = 'Delivery ' + suffix
    const endpoints = new Map([
      [zammad + 'api/v1/tickets', {
        header: 'Authorization', value: 'Token token=test-ticket-fixture',
        selected: { title: zammadTask, note: 'Customer request ' + suffix },
      }],
      [gitlab + 'api/v4/issues', {
        header: 'PRIVATE-TOKEN', value: 'test-issue-fixture',
        selected: { title: gitlabTask, description: 'Release task ' + suffix },
      }],
    ])
    const priorFetch = window.fetch
    const calls = new Map()
    let zammadOffline = true
    window.fetch = function localTickets(input, options) {
      const url = new URL(input instanceof Request ? input.url : input, location.origin)
      if (![zammad, gitlab].some(origin => url.origin + '/' === origin)) return priorFetch.call(this, input, options)
      const fixture = endpoints.get(url.href)
      if (!fixture) return Promise.reject(new Error('Unexpected local ticket endpoint: ' + url.pathname))
      calls.set(url.href, new Headers(options?.headers).get(fixture.header))
      if (url.origin + '/' === zammad && zammadOffline) {
        return Promise.reject(new TypeError('Simulated local Zammad outage'))
      }
      return Promise.resolve(new Response(JSON.stringify([
        { title: 'Unrelated ticket', note: 'Other', description: 'Other' },
        fixture.selected,
      ]), { headers: { 'Content-Type': 'application/json' } }))
    }
    const names = ['zammadurl', 'zammadtoken', 'gitlaburl', 'gitlabtoken']
    const setSources = async values => {
      FlowRouter.go('settings')
      await waitFor(() => names.forEach(name => visible('#' + name)))
      names.forEach((name, i) => fill('#' + name, values[i]))
      enabled('.js-save').click()
      await waitFor(() => names.forEach((name, i) => {
        expect(Meteor.user()?.profile?.[name] || '').to.equal(values[i])
      }))
    }
    const priorSettings = names.map(name => Meteor.user()?.profile?.[name] || '')
    let outageShown = false
    const observeToast = event => {
      if (event.target?.matches('.toast') && event.target.textContent.includes(t('notifications.zammad_error'))) outageShown = true
    }
    document.addEventListener('show.bs.toast', observeToast, true)
    try {
      await setSources([zammad, 'test-ticket-fixture', gitlab, 'test-issue-fixture'])
      const openTracking = async () => {
        FlowRouter.go('tracktime', { projectId }, { view: 'd' })
        return await waitFor(() => {
          const tracking = visible('form:has(.js-toggle-timecards)')
          visible('.js-target-project[data-value="' + projectId + '"]', tracking)
          return tracking
        })
      }
      let form = await openTracking()
      let taskInput = await waitFor(() => visible('.js-tasksearch-input.dropdown-toggle', form))
      taskInput.focus()
      const filterSource = async (title, provider) => {
        fill('.js-tasksearch-input', title, form)
        taskInput.dispatchEvent(new KeyboardEvent('keyup', { key: 't', bubbles: true }))
        return waitFor(() => {
          taskInput.dispatchEvent(new Event('input', { bubbles: true }))
          const menu = visible('.dropdown-menu.show', taskInput.parentElement)
          const items = [...menu.querySelectorAll('button.dropdown-item')]
          expect(items.map(item => item.dataset.label)).to.deep.equal([title])
          expect(items[0].querySelector('img')?.alt).to.equal(provider)
          return items[0]
        })
      }
      await waitFor(() => {
        expect(calls.get(zammad + 'api/v1/tickets')).to.equal('Token token=test-ticket-fixture')
        expect(outageShown, 'outage toast was presented').to.equal(true)
      })
      const offlineChoice = await filterSource(gitlabTask, 'GitLab')
      expect(offlineChoice.dataset.label).to.equal(gitlabTask)
      expect(Timecards.findOne({ projectId, task: gitlabTask })).to.equal(undefined)

      FlowRouter.go('profile')
      await waitFor(() => visible('#avatarColor'))
      zammadOffline = false
      calls.clear()
      form = await openTracking()
      taskInput = await waitFor(() => visible('.js-tasksearch-input.dropdown-toggle', form))
      taskInput.focus()
      await filterSource(zammadTask, 'Zammad')
      const choice = await filterSource(gitlabTask, 'GitLab')
      choice.click()
      await waitFor(() => expect(taskInput.value).to.equal(gitlabTask))
      // In the recovered session, verify the modal's source tabs as well as
      // the inline suggestions. Both provider responses are local fixtures.
      await waitFor(() => expect(document.querySelectorAll('#taskSelectPopup')).to.have.length(0))
      const openPopup = async () => {
        enabled('.js-show-task-select-popup', form).click()
        return waitFor(() => {
          expect(document.querySelectorAll('#taskSelectPopup')).to.have.length(1)
          return visible('#taskSelectPopup.show')
        })
      }
      const filterTab = async (popup, tab, title, description) => {
        enabled('#' + tab + '-tab', popup).click()
        const panel = await waitFor(() => {
          const node = visible('#' + tab + '.active.show', popup)
          expect([...node.querySelectorAll('.js-select-task')].map(button => button.dataset.task).sort())
            .to.deep.equal([title, 'Unrelated ticket'].sort())
          expect(node.textContent).to.contain(description)
          return node
        })
        const search = visible('#taskSelectSearch', popup)
        fill('#taskSelectSearch', title, popup)
        search.dispatchEvent(new KeyboardEvent('keyup', { key: 't', bubbles: true }))
        const match = await waitFor(() => {
          const choices = [...panel.querySelectorAll('.js-select-task')]
          expect(choices.map(button => button.dataset.task)).to.deep.equal([title])
          return choices[0]
        })
        return { match, panel, search }
      }
      let popup = await openPopup()
      const filtered = await filterTab(popup, 'gitlab', gitlabTask, 'Release task ' + suffix)
      fill('#taskSelectSearch', '', popup)
      filtered.search.dispatchEvent(new KeyboardEvent('keyup', { key: 'Backspace', bubbles: true }))
      await waitFor(() => expect([...filtered.panel.querySelectorAll('.js-select-task')].map(button => button.dataset.task).sort()).to.deep.equal([gitlabTask,'Unrelated ticket'].sort()))
      const support = await filterTab(popup, 'zammad', zammadTask, 'Customer request ' + suffix)
      support.match.click()
      await waitFor(() => {
        expect(document.querySelectorAll('#taskSelectPopup')).to.have.length(0)
        expect(taskInput.value).to.equal(zammadTask)
        expect(Timecards.findOne({ projectId, task: zammadTask })).to.equal(undefined)
      })
      const firstPopup = popup
      popup = await openPopup()
      expect(popup).not.to.equal(firstPopup)
      expect(visible('#taskSelectSearch', popup).value).to.equal('')
      const delivery = await filterTab(popup, 'gitlab', gitlabTask, 'Release task ' + suffix)
      delivery.match.click()
      await waitFor(() => {
        expect(document.querySelectorAll('#taskSelectPopup')).to.have.length(0)
        expect(taskInput.value).to.equal(gitlabTask)
      })
      for (const [url, fixture] of endpoints) expect(calls.get(url)).to.equal(fixture.value)

      fill('#hours', '0.75', form)
      enabled('.js-save', form).click()
      await waitFor(() => {
        expect(Timecards.findOne({ projectId, task: gitlabTask })?.hours).to.equal(0.75)
        expect(Timecards.findOne({ projectId, task: zammadTask })).to.equal(undefined)
        expect(visible('#hours', form).value).to.equal('')
      })
    } finally {
      document.removeEventListener('show.bs.toast', observeToast, true)
      try {
        await setSources(priorSettings)
      } finally {
        window.fetch = priorFetch
      }
    }
  })
}
