import { expect } from 'chai'
import { FlowRouter } from 'meteor/ostrio:flow-router-extra'
import { Meteor } from 'meteor/meteor'
import { Random } from 'meteor/random'
import { getLanguage, i18nReady, loadLanguage, t } from '../../imports/utils/i18n.js'
import Timecards from '../../imports/api/timecards/timecards.js'
import { getGlobalSetting } from '../../imports/utils/frontend_helpers.js'
import { cleanupProjectFixture, createProject, enabled, fill, visible, waitFor } from './browser-helpers.js'

function setOption(selector, value) {
  const field = visible(selector)
  expect([...field.options].map(option => option.value)).to.include(value)
  field.value = value
  field.dispatchEvent(new Event('change', { bubbles: true }))
}

export function searchPreferenceCases() {
  it('finds an active project without accents, excludes its archived namesake and opens its project info', async function () {
    const suffix = Random.id()
    const activeName = 'Café ' + suffix
    const active = await createProject(activeName)
    const otherName = activeName + ' other customer'
    const otherProject = await createProject(otherName)
    const archivedName = activeName + ' archived'
    const archived = await createProject(archivedName)
    const customer = 'Selected customer ' + suffix
    for (const [projectId, name, projectCustomer] of [
      [active, activeName, customer], [archived, archivedName, customer],
      [otherProject, otherName, 'Other customer ' + suffix],
    ]) {
      await Meteor.callAsync('updateProject', {
        projectId, projectArray: [{ name: 'name', value: name }, { name: 'customer', value: projectCustomer }],
      })
    }
    enabled('#editProjectForm .js-archive-project').click()
    await waitFor(() => visible('#editProjectForm .js-restore-project'))

    FlowRouter.go('tracktime')
    const form = await waitFor(() => {
      const current = visible('form:has(.js-toggle-timecards)')
      expect(visible('.js-target-project', current).classList.contains('dropdown-toggle')).to.equal(true)
      return current
    })
    const picker = visible('.js-target-project', form)
    const parent = picker.parentElement
    picker.focus()
    const search = () => {
      fill('.js-target-project', 'CAFE ' + suffix, form)
      return [...visible('.dropdown-menu.show', parent).querySelectorAll('button.dropdown-item')]
    }
    await waitFor(() => expect(search().map(button => button.dataset.label)).to.deep.equal([activeName, otherName]))
    // Escape closes the ordinary project picker without changing its selection.
    const beforeEscape = FlowRouter.getParam('projectId')
    picker.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }))
    await waitFor(() => expect(parent.querySelector('.dropdown-menu.show')).to.equal(null))
    expect(FlowRouter.getParam('projectId')).to.equal(beforeEscape)
    FlowRouter.setQueryParams({ customer })
    await waitFor(() => {
      expect(FlowRouter.getQueryParam('customer')).to.equal(customer)
      expect(search().map(button => button.dataset.label)).to.deep.equal([activeName])
    })
    FlowRouter.setQueryParams({ customer: null })
    const match = await waitFor(() => {
      const results = search()
      expect(results.map(button => button.dataset.label)).to.deep.equal([activeName, otherName])
      return results[0]
    })
    match.click()
    await waitFor(() => {
      expect(FlowRouter.getParam('projectId')).to.equal(active)
      expect(picker.value).to.equal(activeName)
    })

    const popup = await waitFor(() => {
      const element = form.querySelector('#projectInfoPopup')
      expect(element?.querySelector('.modal-title').textContent.trim()).to.equal(activeName)
      return element
    })
    let open = false
    popup.addEventListener('shown.bs.modal', () => { open = true }, { once: true })
    enabled('.js-display-project-info', form).click()
    await waitFor(() => expect(open).to.equal(true))
    expect(visible('.modal-title', popup).textContent.trim()).to.equal(activeName)
    enabled('.js-close-projectinfo-popup', popup).click()
    await waitFor(() => expect(popup.classList.contains('show')).to.equal(false))
  })

  it('shows the saved project description and customer without rate fields for a nonbillable project', async function () {
    const suffix = Random.id()
    const name = 'Nonbillable internal project ' + suffix
    const customer = 'Internal team ' + suffix
    const description = 'Coordination notes ' + suffix
    const projectId = await createProject(name)
    await Meteor.callAsync('updateProject', {
      projectId,
      projectArray: [
        { name: 'name', value: name },
        { name: 'customer', value: customer },
        { name: 'desc', value: '<p><strong>' + description + '</strong></p>' },
        { name: 'notbillable', value: true },
      ],
    })
    try {
      FlowRouter.go('tracktime', { projectId }, { view: 'd' })
      const form = await waitFor(() => {
        const current = visible('form:has(.js-display-project-info)')
        visible('.js-target-project[data-value="' + projectId + '"]', current)
        return current
      })
      const popup = await waitFor(() => {
        const element = form.querySelector('#projectInfoPopup')
        expect(element?.querySelector('.modal-title').textContent.trim()).to.equal(name)
        return element
      })
      let shown = false
      popup.addEventListener('shown.bs.modal', () => { shown = true }, { once: true })
      enabled('.js-display-project-info', form).click()
      await waitFor(() => {
        expect(shown).to.equal(true)
        expect(visible('.modal-title', popup).textContent.trim()).to.equal(name)
        expect(visible('label[for="customer"] + p', popup).textContent.trim()).to.equal(customer)
        expect([...popup.querySelectorAll('.modal-body strong')].map(node => node.textContent.trim())).to.include(description)
        expect(popup.querySelector('label[for="rate"]')).to.equal(null)
        expect(popup.querySelector('label[for="target"]')).to.equal(null)
      })
      enabled('.js-close-projectinfo-popup', popup).click()
      await waitFor(() => expect(popup.classList.contains('show')).to.equal(false))
      expect(Timecards.find({ projectId }).count()).to.equal(0)
    } finally {
      FlowRouter.go('profile')
      await waitFor(() => visible('#avatarColor'))
      await cleanupProjectFixture(projectId)
    }
  })

  it('clears the project picker and books against the next project with its default task', async function () {
    const id = Random.id()
    const first = await createProject('Picker first ' + id)
    const secondName = 'Picker second ' + id
    const second = await createProject(secondName)
    const task = 'Default customer work ' + id
    await Meteor.callAsync('updateProject', {
      projectId: second,
      projectArray: [{ name: 'name', value: secondName }, { name: 'defaultTask', value: task }],
    })
    FlowRouter.go('tracktime', { projectId: first }, { view: 'd' })
    const formSelector = 'form:has(.js-toggle-timecards)'
    const original = await waitFor(() => {
      const current = visible(formSelector)
      expect(visible('.js-target-project', current).dataset.value).to.equal(first)
      return current
    })
    enabled('.js-remove-value', original).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    const cleared = await waitFor(() => {
      const current = visible(formSelector)
      expect(FlowRouter.getParam('projectId')).to.equal(undefined)
      expect(visible('.js-target-project', current).value).to.equal('')
      expect(current.querySelector('.js-display-project-info')).to.equal(null)
      return current
    })
    const picker = visible('.js-target-project', cleared)
    picker.focus()
    fill('.js-target-project', secondName, cleared)
    const match = await waitFor(() => {
      const options = [...visible('.dropdown-menu.show', picker.parentElement).querySelectorAll('button.dropdown-item')]
      expect(options.map(option => option.dataset.label)).to.deep.equal([secondName])
      return options[0]
    })
    match.click()
    const selected = await waitFor(() => {
      const current = visible(formSelector)
      expect(FlowRouter.getParam('projectId')).to.equal(second)
      expect(visible('.js-target-project', current).value).to.equal(secondName)
      expect(visible('.js-tasksearch-input', current).value).to.equal(task)
      return current
    })
    fill('#hours', '0.5', selected)
    enabled('.js-save', selected).click()
    await waitFor(() => {
      expect(visible('#hours', selected).value).to.equal('')
      visible('#tracktime-time_tracked', selected)
    })
    FlowRouter.go('timecards', { projectId: second }, { activeTab: 'detailed-tab', period: 'all' })
    await waitFor(() => {
      const rows = [...visible('#datatable-container').querySelectorAll('.dt-scrollable .dt-row')]
      expect(rows).to.have.length(1)
      const values = [...rows[0].querySelectorAll('.dt-cell__content')].map(cell => cell.textContent.trim())
      expect(values).to.include(task)
      expect(values.some(value => /^0[.,]50*$/.test(value))).to.equal(true)
    })
  })


  it('limits project suggestions and lets the keyboard dismiss and select a matching project', async function () {
    const suffix = Random.id()
    const prefix = 'Keyboard ' + suffix
    const firstName = prefix + ' A'
    const secondName = prefix + ' B'
    const setting = 'projectSearchNumResults'
    const previous = getGlobalSetting(setting)
    const projects = []
    const key = (node, name, keyCode) => node.dispatchEvent(new KeyboardEvent('keydown', {
      key: name, keyCode, bubbles: true, cancelable: true,
    }))
    try {
      projects.push(await createProject(firstName))
      projects.push(await createProject(secondName))
      await Meteor.callAsync('updateGlobalSettings', [{ name: setting, value: 1 }])
      await waitFor(() => expect(getGlobalSetting(setting)).to.equal(1))

      FlowRouter.go('tracktime', {}, { view: 'd' })
      const form = await waitFor(() => {
        const current = visible('form:has(.js-toggle-timecards)')
        visible('.js-target-project.dropdown-toggle', current)
        return current
      })
      const picker = visible('.js-target-project', form)
      const parent = picker.parentElement
      const suggestions = () => [...visible('.dropdown-menu.show', parent).querySelectorAll('button.dropdown-item')]
      picker.focus()
      fill('.js-target-project', prefix, form)
      await waitFor(() => expect(suggestions().map(button => button.dataset.label)).to.deep.equal([firstName]))
      key(picker, 'Escape', 27)
      await waitFor(() => expect(parent.querySelector('.dropdown-menu.show')).to.equal(null))
      expect(FlowRouter.getParam('projectId')).to.equal(undefined)

      fill('.js-target-project', 'No match ' + suffix, form)
      await waitFor(() => expect(parent.querySelector('.dropdown-menu.show')).to.equal(null))
      fill('.js-target-project', secondName, form)
      await waitFor(() => expect(suggestions().map(button => button.dataset.label)).to.deep.equal([secondName]))
      key(picker, 'ArrowDown', 40)
      const selected = await waitFor(() => {
        const item = suggestions()[0]
        expect(document.activeElement).to.equal(item)
        return item
      })
      key(selected, 'Enter', 13)
      await waitFor(() => {
        expect(FlowRouter.getParam('projectId')).to.equal(projects[1])
        expect(visible('.js-target-project', form).dataset.value).to.equal(projects[1])
        expect(visible('.js-target-project', form).value).to.equal(secondName)
        expect(parent.querySelector('.dropdown-menu.show')).to.equal(null)
      })
    } finally {
      FlowRouter.go('profile')
      await waitFor(() => visible('#avatarColor'))
      for (const projectId of projects) await cleanupProjectFixture(projectId)
      await Meteor.callAsync('updateGlobalSettings', [{ name: setting, value: previous }])
      await waitFor(() => expect(getGlobalSetting(setting)).to.equal(previous))
    }
  })

  it('reopens a saved booking on its direct edit route without selecting the project again', async function () {
    const suffix = Random.id()
    const name = 'Direct edit project ' + suffix
    const task = 'Direct edit booking ' + suffix
    const revised = task + ' revised'
    const projectId = await createProject(name)
    const date = new Date().toISOString().slice(0, 10)
    FlowRouter.go('tracktime', { projectId }, { date, view: 'd' })
    const formSelector = 'form:has(.js-tracktime-projectselect)'
    const original = await waitFor(() => {
      const form = visible(formSelector)
      expect(visible('.js-target-project', form).dataset.value).to.equal(projectId)
      return form
    })
    fill('.js-tasksearch-input', task, original)
    fill('#hours', '1.25', original)
    enabled('.js-save', original).click()
    const cardId = await waitFor(() => {
      const row = [...document.querySelectorAll('.js-time-row')].find(item => item.textContent.includes(task))
      const id = row?.querySelector('.js-edit-time-entry')?.dataset.tcid
      expect(id).to.be.a('string').and.not.to.equal('')
      expect(visible('#hours', original).value).to.equal('')
      return id
    })
    FlowRouter.go('edittime', { tcid: cardId })
    const editor = await waitFor(() => {
      expect(FlowRouter.getParam('tcid')).to.equal(cardId)
      expect(FlowRouter.getParam('projectId')).to.equal(undefined)
      const form = visible(formSelector)
      const picker = visible('.js-target-project', form)
      expect(picker.dataset.value).to.equal(projectId)
      expect(picker.value).to.equal(name)
      expect(visible('.js-tasksearch-input', form).value).to.equal(task)
      expect(visible('#hours', form).value).to.match(/^1[.,]250*$/)
      return form
    })
    fill('.js-tasksearch-input', revised, editor)
    fill('#hours', '1.75', editor)
    enabled('.js-save', editor).click()
    await waitFor(() => {
      expect(Timecards.findOne(cardId)).to.include({ projectId, task: revised, hours: 1.75 })
      enabled('.js-save', editor)
    })
    FlowRouter.go('timecards', { projectId }, { activeTab: 'detailed-tab', period: 'all' })
    await waitFor(() => {
      const rows = [...visible('#datatable-container').querySelectorAll('.dt-scrollable .dt-row')]
      expect(rows).to.have.length(1)
      expect(rows[0].textContent).to.contain(revised)
      expect([...rows[0].querySelectorAll('.dt-cell__content')].some(cell => /^1[.,]750*$/.test(cell.textContent.trim()))).to.equal(true)
    })
  })

  it('applies saved interface language and appearance and restores automatic defaults', async function () {
    FlowRouter.go('settings')
    await waitFor(() => {
      expect(visible('#holidayCountry').options.length).to.be.greaterThan(1)
      visible('#language')
    })
    const previousTheme = Meteor.user()?.profile?.theme
    const previousLanguage = Meteor.user()?.profile?.language
    const originalCall = Meteor.call
    const notifications = []
    const observeToast = event => {
      if (event.target?.matches('.toast')) notifications.push(event.target.querySelector('.toast-body')?.textContent.trim())
    }
    let rejected
    document.addEventListener('show.bs.toast', observeToast, true)
    try {
      Meteor.call = function settingsFixture(method, ...args) {
        if (!rejected && method === 'updateSettings' && args[0]?.theme === 'dark' && args[0]?.language === 'de') {
          rejected = args[0]
          queueMicrotask(() => args.at(-1)(new Meteor.Error('notifications.unknown_error', 'Simulated settings write failure')))
          return
        }
        return originalCall.call(this, method, ...args)
      }
      setOption('#theme', 'dark')
      setOption('#language', 'de')
      enabled('.js-save').click()
      await waitFor(() => {
        expect(rejected).to.include({ theme: 'dark', language: 'de' })
        expect(notifications).to.include(t('notifications.unknown_error'))
        expect(Meteor.user()?.profile?.theme).to.equal(previousTheme)
        expect(Meteor.user()?.profile?.language).to.equal(previousLanguage)
        expect(visible('#theme').value).to.equal('dark')
        expect(visible('#language').value).to.equal('de')
      })
    } finally {
      Meteor.call = originalCall
      document.removeEventListener('show.bs.toast', observeToast, true)
    }
    enabled('.js-save').click()
    await waitFor(() => {
      expect(Meteor.user()?.profile).to.include({ theme: 'dark', language: 'de' })
      expect(document.body.classList.contains('is-dark')).to.equal(true)
      expect(document.documentElement.lang).to.equal('de')
    })
    FlowRouter.go('administration', {}, { activeTab: 'inboundinterfaces-tab' })
    await waitFor(() => {
      const help = visible('#inboundinterfaces.active.show .form-text')
      expect(help.textContent.trim()).to.equal(t('administration.inbound_processdata_hint'))
      expect(getComputedStyle(help).color).to.equal('rgba(240, 240, 240, 0.75)')
    })
    FlowRouter.go('profile')
    await waitFor(() => visible('#avatarColor'))
    FlowRouter.go('settings')
    await waitFor(() => {
      expect(visible('#holidayCountry').options.length).to.be.greaterThan(1)
      expect(visible('#theme').value).to.equal('dark')
      expect(visible('#language').value).to.equal('de')
      expect(visible('label[for=theme]').textContent.trim()).to.equal('Thema')
    })
    setOption('#theme', 'light')
    setOption('#language', 'en')
    enabled('.js-save').click()
    await waitFor(() => {
      expect(document.body.classList.contains('is-dark')).to.equal(false)
      expect(document.documentElement.lang).to.equal('en')
    })
    setOption('#theme', 'auto')
    setOption('#language', 'auto')
    enabled('.js-save').click()
    await waitFor(() => {
      expect(Meteor.user()?.profile).to.include({ theme: 'auto', language: 'auto' })
      expect(visible('#theme').value).to.equal('auto')
      expect(visible('#language').value).to.equal('auto')
      expect(document.body.classList.contains('is-dark')).to.equal(window.matchMedia('(prefers-color-scheme: dark)').matches)
    })
  })

  it('opens the saved default tracking view and honors an explicit daily link', async function () {
    const openSettings = async () => {
      FlowRouter.go('settings')
      return waitFor(() => {
        expect(visible('#holidayCountry').options.length).to.be.greaterThan(1)
        const field = visible('#timetrackview')
        expect(field.value).not.to.equal('')
        return field
      })
    }
    const saveView = async view => {
      const field = await openSettings()
      if (field.value !== view || Meteor.user()?.profile?.timetrackview !== view) {
        const toast = document.querySelector('.toast')
        await waitFor(() => expect(toast.matches('.show, .showing')).to.equal(false))
        let acknowledgement
        const onShow = () => { acknowledgement = toast.querySelector('.toast-body')?.textContent.trim() }
        toast.addEventListener('show.bs.toast', onShow)
        try {
          setOption('#timetrackview', view)
          enabled('button.js-save').click()
          await waitFor(() => {
            expect(acknowledgement).to.equal(t('notifications.settings_saved_success'))
            expect(Meteor.user()?.profile?.timetrackview).to.equal(view)
          })
        } finally {
          toast.removeEventListener('show.bs.toast', onShow)
        }
      }
    }
    const priorView = (await openSettings()).value
    try {
      await saveView('w')
      FlowRouter.go('tracktimewithoutparam')
      await waitFor(() => {
        expect(FlowRouter.getQueryParam('view')).to.equal(undefined)
        visible('.nav-tabs .js-week.active')
        visible('.js-next-week')
      })

      await saveView('T')
      FlowRouter.go('tracktimewithoutparam')
      await waitFor(() => {
        expect(FlowRouter.getQueryParam('view')).to.equal(undefined)
        visible('.nav-tabs .js-timeline.active')
        visible('table:has(tbody .js-add-time-entry-date)')
      })
      const date = '2025-03-10'
      FlowRouter.go('tracktimewithoutparam', {}, { view: 'd', date })
      await waitFor(() => {
        expect(FlowRouter.getQueryParam('date')).to.equal(date)
        expect(FlowRouter.getQueryParam('view')).to.equal('d')
        visible('.nav-tabs .js-day.active')
        visible('form:has(.js-toggle-timecards)')
      })
      expect((await openSettings()).value).to.equal('T')
    } finally {
      await saveView(priorView)
    }
  })

  it('switches among the Spanish, French and Chinese settings catalogs and returns to automatic language', async function () {
    FlowRouter.go('settings')
    await waitFor(() => {
      expect(visible('#holidayCountry').options.length).to.be.greaterThan(1)
      visible('#language')
    })
    const priorLanguage = visible('#language').value
    const selectLanguage = async (code, expectedCode) => {
      setOption('#language', code)
      enabled('.js-save').click()
      await waitFor(() => {
        expect(Meteor.user()?.profile?.language).to.equal(code)
        expect(getLanguage()).to.equal(expectedCode)
        expect(document.documentElement.lang).to.equal(expectedCode)
        expect(i18nReady.get()).to.equal(true)
      })
    }
    try {
      for (const [code, theme, language] of [['es', 'Tema', 'Idioma'], ['fr', 'Thème', 'Langue'], ['zh', '主题', '语言']]) {
        await selectLanguage(code, code)
        await waitFor(() => {
          const labels = [...document.querySelectorAll('label[for=theme]')].map(label => label.textContent.trim())
          expect(labels).to.include(theme)
          expect(labels).to.include(language)
        })
      }
      await selectLanguage('auto', navigator.language.slice(0, 2))
    } finally {
      await selectLanguage(priorLanguage, priorLanguage === 'auto' ? navigator.language.slice(0, 2) : priorLanguage)
    }
  })

  it('falls back to English for an unavailable locale and interpolates its messages', async function () {
    const original = getLanguage()
    const messages = []
    const originalWarn = console.warn
    const originalLog = console.log
    const fallbackNotice = 'Language not found, using default language en'
    const missingNotice = 'Translation for key settings.fixture_missing_label not found.'
    const loadNotice = 'Loading i18n for language en'
    console.warn = function (...args) {
      if ([fallbackNotice, missingNotice].includes(args[0])) messages.push(args[0])
      else originalWarn.apply(this, args)
    }
    console.log = function (...args) {
      if (args[0] === loadNotice) messages.push(args[0])
      else originalLog.apply(this, args)
    }
    try {
      loadLanguage('de', false)
      await waitFor(() => expect(getLanguage()).to.equal('de'))
      // Use the startup loader with a language the fixture does not offer.
      loadLanguage('unavailable-fixture-language', true)
      await waitFor(() => {
        expect(getLanguage()).to.equal('en')
        expect(document.documentElement.lang).to.equal('en')
        expect(i18nReady.get()).to.equal(true)
        expect(t('settings.theme')).to.equal('Theme')
        expect(t('verification.days_remaining_message', { count: 2 })).to.equal(
          'You have 2 day(s) remaining to complete the required action.',
        )
        expect(t()).to.equal(false)
        expect(t('settings.fixture_missing_label')).to.equal('settings.fixture_missing_label')
      })
      expect(messages).to.deep.equal([fallbackNotice, loadNotice, missingNotice])
    } finally {
      console.warn = originalWarn
      console.log = originalLog
      loadLanguage(original, false)
      await waitFor(() => {
        expect(getLanguage()).to.equal(original)
        expect(document.documentElement.lang).to.equal(original)
      })
    }
  })

  it('loads holiday settings for Vienna and Augsburg and disables subdivisions when cleared', async function () {
    FlowRouter.go('profile')
    await waitFor(() => visible('#avatarColor'))
    FlowRouter.go('settings')
    await waitFor(() => {
      expect([...visible('#holidayCountry').options].map(option => option.value)).to.include('AT')
      expect(visible('#holidayState').disabled).to.equal(true)
      expect(visible('#holidayRegion').disabled).to.equal(true)
    })
    setOption('#holidayCountry', 'AT')
    await waitFor(() => {
      expect(visible('#holidayState').disabled).to.equal(false)
      expect([...visible('#holidayState').options].map(option => option.value)).to.include('9')
    })
    setOption('#holidayState', '9')
    enabled('.js-save').click()
    await waitFor(() => {
      expect(Meteor.user()?.profile).to.include({ holidayCountry: 'AT', holidayState: '9' })
    })
    FlowRouter.go('profile')
    await waitFor(() => visible('#avatarColor'))
    FlowRouter.go('settings')
    await waitFor(() => {
      expect(visible('#holidayCountry').value).to.equal('AT')
      expect([...visible('#holidayCountry').options].map(option => option.value)).to.include('DE')
    })
    setOption('#holidayCountry', 'DE')
    await waitFor(() => {
      expect([...visible('#holidayState').options].map(option => option.value)).to.include('BY')
    })
    setOption('#holidayState', 'BY')
    await waitFor(() => {
      expect(visible('#holidayRegion').disabled).to.equal(false)
      expect([...visible('#holidayRegion').options].find(option => option.value === 'A')?.textContent)
        .to.equal('Stadt Augsburg')
    })
    setOption('#holidayRegion', 'A')
    enabled('.js-save').click()
    await waitFor(() => {
      expect(Meteor.user()?.profile).to.include({
        holidayCountry: 'DE', holidayState: 'BY', holidayRegion: 'A',
      })
    })
    setOption('#holidayCountry', '')
    await waitFor(() => {
      expect(visible('#holidayState').disabled).to.equal(true)
      expect(visible('#holidayRegion').disabled).to.equal(true)
    })
    enabled('.js-reset').click()
    await waitFor(() => {
      expect(Meteor.user()?.profile?.holidayCountry).to.equal(undefined)
      expect(Meteor.user()?.profile?.holidayState).to.equal(undefined)
      expect(Meteor.user()?.profile?.holidayRegion).to.equal(undefined)
    })
  })
}
