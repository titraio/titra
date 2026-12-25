import { expect } from 'chai'
import { Meteor } from 'meteor/meteor'
import { FlowRouter } from 'meteor/ostrio:flow-router-extra'
import { Random } from 'meteor/random'
import { t } from '../../imports/utils/i18n.js'
import Projects from '../../imports/api/projects/projects.js'
import { cleanupProjectFixture, createProject, enabled, fill, readyProjectForm, visible, waitFor } from './browser-helpers.js'

export function projectOverviewActionCases() {
  it('keeps archive and report data after blocked deletion in editor and overview', async function () {
    const suffix = Random.id()
    const archiveName = 'Archived later ' + suffix
    const controlName = 'Always active ' + suffix
    const archiveId = await createProject(archiveName)
    const controlId = await createProject(controlName)
    const outsideId = await createProject('Outside selection ' + suffix)
    const archiveTask = 'Archive-report booking ' + suffix
    const controlTask = 'Archive-report control ' + suffix
    const outsideTask = 'Archive-report excluded ' + suffix
    const projectIds = [archiveId, controlId, outsideId]
    const profile = Meteor.user()?.profile
    const day = '2025-03-10'
    const chooseLabel = async label => {
      const field = document.getElementById('projectselect')
      const control = field.closest('.form-floating')
      const choice = await waitFor(() => {
        const node = [...control.querySelectorAll('.dropdown-menu label')].find(item => item.textContent.trim() === label)
        expect(node, label).to.be.an.instanceof(HTMLElement)
        return node
      })
      if (!choice.closest('.dropdown-menu').getClientRects().length) visible('ul.form-control', control).click()
      await waitFor(() => expect(choice.getClientRects().length).to.be.greaterThan(0))
      choice.closest('li').click()
    }
    try {
      for (const [projectId, task, hours] of [[archiveId, archiveTask, 3.25], [controlId, controlTask, 1.5], [outsideId, outsideTask, 2.5]]) {
        await Meteor.callAsync('insertTimeCard', {
          projectId, task, hours, user: Meteor.userId(), date: new Date(day + 'T00:00:00Z'),
        })
      }
      await Meteor.callAsync('setCustomPeriodDates', {
        customStartDate: new Date(day + 'T00:00:00Z'),
        customEndDate: new Date('2025-03-11T00:00:00Z'),
      })
      const expected = new Map([[archiveTask, 3.25], [controlTask, 1.5], [outsideTask, 2.5]])
      const verifyEntries = (label, lines, wantArchivedBooking, isNarrow) => {
        for (const [name, number] of expected) {
          const matching = lines.filter(cells => cells.includes(name))
          if ((name === archiveTask && !wantArchivedBooking) || (name === outsideTask && isNarrow)) {
            expect(matching, label + ': excluded booking ' + name).to.deep.equal([])
          } else {
            expect(matching, label + ': ' + name).to.have.length(1)
            expect(matching[0].some(cell => Number(cell.replace(',', '.')) === number), label + ': booking amount').to.equal(true)
          }
        }
      }
      const report = async (label, wantArchivedBooking, narrow = false) => {
        FlowRouter.go('timecards', { projectId: 'all' }, { activeTab: 'detailed-tab', period: 'custom' })
        const verifyTable = async (stage, excluded) => waitFor(() => {
          expect(FlowRouter.getRouteName()).to.equal('timecards')
          const pane = visible('#detailed.active.show #datatable-container')
          const rows = [...pane.querySelectorAll('.dt-scrollable .dt-row')].map(row =>
            [...row.querySelectorAll('.dt-cell__content')].map(cell => cell.textContent.trim()))
          verifyEntries(label + ' ' + stage + ' table', rows, wantArchivedBooking, excluded)
        })
        await verifyTable('all', false)
        if (narrow) {
          await chooseLabel(archiveName)
          await waitFor(() => expect(FlowRouter.getParam('projectId')).to.equal(archiveId))
          await chooseLabel(controlName)
          await waitFor(() => {
            const field = document.getElementById('projectselect')
            expect([...field.selectedOptions].map(option => option.value)).to.have.members([archiveId, controlId])
            expect(FlowRouter.getParam('projectId').split(',')).to.have.members([archiveId, controlId])
          })
          await verifyTable('selected', true)
        }
        const original = URL.createObjectURL
        let exported
        URL.createObjectURL = function captureCSV(blob) {
          if (blob.type.startsWith('text/csv')) exported = blob
          return original.call(this, blob)
        }
        try {
          enabled('#detailed .js-export-csv').click()
          await waitFor(() => expect(exported).to.be.an.instanceof(Blob))
          const text = await exported.text()
          const lines = text.trim().split(/\r?\n/).slice(1).map(line => line.split(','))
          verifyEntries(label + ' CSV', lines, wantArchivedBooking, narrow)
        } finally {
          URL.createObjectURL = original
        }
      }
      const edit = async () => {
        FlowRouter.go('editproject', { id: archiveId })
        return waitFor(() => {
          const form = visible('#editProjectForm')
          expect(visible('#name', form).value).to.equal('Archived later ' + suffix)
          return form
        })
      }
      await report('before archive', true, true)
      enabled('.js-archive-project', await edit()).click()
      await waitFor(() => enabled('#editProjectForm .js-restore-project'))
      await report('while archived', false)
      const archivedEditor = await edit()
      const toast = document.querySelector('.toast')
      let blockedMessage
      const observe = event => {
        if (event.target === toast) blockedMessage = toast.querySelector('.toast-body')?.textContent.trim()
      }
      toast.addEventListener('show.bs.toast', observe)
      try {
        enabled('.js-delete-project', archivedEditor).click()
        const dialog = await waitFor(() => {
          const candidate = visible('.modal.show:has(button[data-ret="true"])')
          expect(visible('.modal-body', candidate).textContent).to.equal(t('notifications.project_delete_confirm'))
          expect(getComputedStyle(visible('.modal-dialog', candidate)).transform).to.equal('none')
          return candidate
        })
        enabled('button[data-ret="true"]', dialog).click()
        await waitFor(() => {
          expect(blockedMessage).to.equal(t('notifications.project_delete_has_time_entries'))
          expect(Projects.findOne(archiveId)?.archived).to.equal(true)
          expect(FlowRouter.getParam('id')).to.equal(archiveId)
          enabled('.js-delete-project', archivedEditor)
          readyProjectForm()
        })
      } finally {
        toast.removeEventListener('show.bs.toast', observe)
      }
      // The overview's archived-card action must enforce the same rule.
      FlowRouter.go('/list/projects', {}, { showArchived: 'true', limit: '100' })
      const archivedCard = await waitFor(() => {
        visible('.js-pie-chart-container svg')
        visible('.js-chart-container svg')
        const card = visible('.js-project-list [id="' + archiveId + '"]').closest('.card')
        enabled('.js-delete-project', card)
        return card
      })
      const overviewCount = Number(visible('#projectCount').textContent)
      const confirm = window.confirm
      const confirmations = []
      const overviewToast = document.querySelector('.toast')
      let cardBlocked = false
      const observeCard = event => {
        if (event.target === overviewToast && overviewToast.querySelector('.toast-body')?.textContent.trim() === t('notifications.project_delete_has_time_entries')) {
          cardBlocked = true
        }
      }
      overviewToast.addEventListener('show.bs.toast', observeCard)
      try {
        window.confirm = text => { confirmations.push(text); return true }
        enabled('.js-delete-project', archivedCard).click()
        await waitFor(() => {
          expect(cardBlocked).to.equal(true)
          expect(Projects.findOne(archiveId)?.archived).to.equal(true)
          enabled('.js-delete-project', archivedCard)
          expect(Number(visible('#projectCount').textContent)).to.equal(overviewCount)
        })
        expect(confirmations).to.deep.equal([t('notifications.project_delete_confirm')])
      } finally {
        window.confirm = confirm
        overviewToast.removeEventListener('show.bs.toast', observeCard)
      }
      enabled('.js-restore-project', archivedCard).click()
      await waitFor(() => {
        expect(Projects.findOne(archiveId)?.archived).not.to.equal(true)
        visible('a[href$="/tracktime/' + archiveId + '"]', archivedCard)
      })
      await report('after restore', true, true)
    } finally {
      if (profile?.customStartDate instanceof Date && profile?.customEndDate instanceof Date) {
        const { customStartDate, customEndDate } = profile
        await Meteor.callAsync('setCustomPeriodDates', { customStartDate, customEndDate })
      }
      FlowRouter.go('profile')
      await waitFor(() => visible('#avatarColor'))
      for (const projectId of projectIds) await cleanupProjectFixture(projectId)
    }
  })

  it('keeps the project budget indicator consistent between booking details and the overview', async function () {
    const suffix = Random.id()
    const name = 'Project budget ' + suffix
    const customer = 'Budget customer ' + suffix
    const summary = 'Approved scope ' + suffix
    const projectId = await createProject(name)
    await Meteor.callAsync('updateProject', {
      projectId,
      projectArray: [
        { name: 'name', value: name },
        { name: 'target', value: '10' },
        { name: 'color', value: '#2f5070' },
        { name: 'customer', value: customer },
        { name: 'rate', value: '110' },
        { name: 'desc', value: { ops: [{ insert: summary, attributes: { bold: true } }, { insert: '\n' }] } },
      ],
    })
    const date = new Date()
    date.setUTCHours(0, 0, 0, 0)
    const book = (label, hours) => Meteor.callAsync('insertTimeCard', {
      projectId, task: label + ' ' + suffix, hours, date, user: Meteor.userId(),
    })
    await book('Initial work', 1)
    FlowRouter.go('tracktime', { projectId }, { view: 'd' })
    const form = await waitFor(() => {
      const current = visible('form:has(.js-display-project-info)')
      visible('.js-target-project[data-value="' + projectId + '"]', current)
      return current
    })
    const popup = form.querySelector('#projectInfoPopup')
    let shown = false
    popup.addEventListener('shown.bs.modal', () => { shown = true }, { once: true })
    enabled('.js-display-project-info', form).click()
    const progress = (container, used, percent, showLabel) => {
      const bar = visible('[role="progressbar"]', container)
      expect(Number(bar.getAttribute('aria-valuenow'))).to.equal(used)
      expect(Number(bar.getAttribute('aria-valuemax'))).to.equal(10)
      expect(bar.style.width).to.equal(percent + '%')
      expect(bar.style.maxWidth).to.equal('100%')
      expect(bar.textContent.trim()).to.equal((showLabel ? t('overview.percentage') + ': ' : '') + percent + ' %')
    }
    await waitFor(() => {
      expect(shown).to.equal(true)
      expect(visible('.modal-title', popup).textContent.trim()).to.equal(name)
      const description = [...popup.querySelectorAll('.modal-body strong')].map(node => node.textContent.trim())
      expect(description).to.include(summary)
      expect(visible('label[for="customer"] + p', popup).textContent.trim()).to.equal(customer)
      expect(Number(visible('label[for="rate"] + p', popup).textContent.trim())).to.equal(110)
      progress(popup, 1, 10, false)
    })
    await book('Later work', 1)
    await waitFor(() => progress(popup, 2, 20, true))
    let hidden = false
    popup.addEventListener('hidden.bs.modal', () => { hidden = true }, { once: true })
    enabled('.js-close-projectinfo-popup', popup).click()
    await waitFor(() => expect(hidden).to.equal(true))

    FlowRouter.go('/list/projects', {}, { limit: '100' })
    await waitFor(() => {
      visible('.js-pie-chart-container svg')
      visible('.js-chart-container svg')
      const row = visible('.js-project-list [id="' + projectId + '"]')
      progress(row.closest('.card'), 2, 20, true)
    })
  })

  it('creates a protected dashboard from the project overview with its chosen year', async function () {
    const id = Random.id().toLowerCase()
    const name = 'Overview share ' + id
    const projectId = await createProject(name)
    const password = 'DisposableDashboard-' + id
    const slug = 'overview-share-' + id
    const year = new Date().getUTCFullYear()
    const lastYear = 'Delivery last year ' + id
    const thisYear = 'Delivery this year ' + id
    for (const [task, date, hours] of [
      [lastYear, new Date(Date.UTC(year - 1, 11, 31, 12)), 2.75],
      [thisYear, new Date(Date.UTC(year, 0, 1, 0)), 4.5],
    ]) {
      await Meteor.callAsync('insertTimeCard', { projectId, task, hours, date, user: Meteor.userId() })
    }
    FlowRouter.go('/list/projects', {}, { limit: '100' })
    const card = await waitFor(() => {
      visible('.js-pie-chart-container svg')
      visible('.js-chart-container svg')
      const row = visible('.js-project-list [id="' + projectId + '"]')
      return row.closest('.card')
    })
    enabled('.project-menu', card).click()
    const modal = document.querySelector('.js-dashboard-modal')
    let modalShown = false
    modal.addEventListener('shown.bs.modal', () => { modalShown = true }, { once: true })
    enabled('.js-share', card).click()
    await waitFor(() => {
      expect(modalShown).to.equal(true)
      expect(visible('#selectedProject', modal).value).to.equal(name)
      visible('#dashboard-password ~ .text-warning', modal)
    })
    const period = visible('#dashboardPeriod', modal)
    period.value = 'lastYear'
    period.dispatchEvent(new Event('change', { bubbles: true }))
    await waitFor(() => expect(FlowRouter.getQueryParam('dashboardPeriod')).to.equal('lastYear'))
    fill('#dashboard-password', password, modal)
    visible('#dashboard-password', modal).dispatchEvent(new KeyboardEvent('keyup', { bubbles: true }))
    await waitFor(() => expect(modal.querySelector('#dashboard-password ~ .text-warning')).to.equal(null))
    const reservedSlug = 'reserved-for-overview-' + id
    const reservedId = await Meteor.callAsync('addDashboard', { projectId, timePeriod: 'all', slug: reservedSlug })
    const enterSlug = value => {
      fill('#dashboard-slug', value, modal)
      visible('#dashboard-slug', modal).dispatchEvent(new KeyboardEvent('keyup', { bubbles: true }))
    }
    try {
      enterSlug('  Reserved FOR -- Overview ' + id.toUpperCase() + '!  ')
      await waitFor(() => {
        expect(visible('#dashboard-slug', modal).value).to.equal(reservedSlug)
        expect(visible('#dashboard-slug ~ .text-warning', modal).textContent.trim()).to.equal(t('dashboard.slugSanitized'))
        expect(visible('#dashboard-slug ~ .text-danger', modal).textContent.trim()).to.equal(t('dashboard.slugTaken'))
      })
      const toast = document.querySelector('.toast')
      await waitFor(() => expect(toast.matches('.show, .showing')).to.equal(false))
      let refusal
      const onShown = () => { refusal = toast.querySelector('.toast-body')?.textContent }
      toast.addEventListener('shown.bs.toast', onShown, { once: true })
      try {
        enabled('.js-create-dashboard', modal).click()
        await waitFor(() => {
          expect(refusal).to.be.a('string')
          expect(refusal).to.include(t('dashboard.createFailed'))
          expect(refusal).to.include('This URL is already taken.')
          expect(modal.querySelector('#dashboardURL')).to.equal(null)
          expect(visible('#dashboard-slug', modal).value).to.equal(reservedSlug)
        })
      } finally {
        toast.removeEventListener('shown.bs.toast', onShown)
      }
      enterSlug('')
      await waitFor(() => {
        expect(modal.querySelector('#dashboard-slug ~ .text-danger')).to.equal(null)
        expect(modal.querySelector('#dashboard-slug ~ .text-warning')).to.equal(null)
      })
    } finally {
      await Meteor.callAsync('removeDashboard', { dashboardId: reservedId })
    }
    enterSlug('Overview -- SHARE ' + id.toUpperCase() + '?')
    await waitFor(() => {
      expect(visible('#dashboard-slug', modal).value).to.equal(slug)
      visible('#dashboard-slug ~ .text-success', modal)
    })
    enabled('.js-create-dashboard', modal).click()
    const url = await waitFor(() => {
      const result = new URL(visible('#dashboardURL', modal).value, location.origin)
      expect(result.origin).to.equal(location.origin)
      expect(result.pathname).to.equal('/dashboard/' + slug)
      return result
    })
    enabled('.btn-close', modal).click()
    await waitFor(() => expect(modal.getClientRects().length).to.equal(0))
    FlowRouter.go(url.pathname)
    await waitFor(() => visible('#pwInput'))
    fill('#pwInput', password)
    enabled('#pwSubmit').click()
    await waitFor(() => {
      expect([...document.querySelectorAll('h4')].some(title => title.textContent.trim() === name)).to.equal(true)
      const rows = [...document.querySelectorAll('.list-group-item')]
      const entry = rows.find(row => row.textContent.includes(lastYear))
      expect(entry?.lastElementChild?.lastElementChild?.textContent.trim()).to.match(/^2[.,]750*$/)
      expect(rows.some(row => row.textContent.includes(thisYear))).to.equal(false)
      visible('.js-linechart-container svg')
      visible('.js-piechart-container svg')
    })
  })

  it('shares only the custom overview span at a generated dashboard link', async function () {
    const suffix = Random.id()
    const name = 'Custom overview share ' + suffix
    const projectId = await createProject(name)
    const included = 'Included delivery ' + suffix
    const excluded = 'Excluded delivery ' + suffix
    const password = 'DisposableDashboard-' + suffix
    const prior = Meteor.user()?.profile
    let dashboardId
    try {
      for (const [task, date, hours] of [
        [included, new Date('2025-03-11T12:00:00Z'), 2.75],
        [excluded, new Date('2025-03-14T12:00:00Z'), 4.5],
      ]) {
        await Meteor.callAsync('insertTimeCard', { projectId, task, hours, date, user: Meteor.userId() })
      }
      FlowRouter.go('projectlist', {}, { limit: '100' })
      const card = await waitFor(() => {
        visible('.js-pie-chart-container svg')
        visible('.js-chart-container svg')
        return visible('.js-project-list [id="' + projectId + '"]').closest('.card')
      })
      enabled('.project-menu', card).click()
      const modal = document.querySelector('.js-dashboard-modal')
      let sharingShown = false
      modal.addEventListener('shown.bs.modal', event => {
        if (event.target === modal) sharingShown = true
      }, { once: true })
      enabled('.js-share', card).click()
      await waitFor(() => expect(sharingShown, 'sharing dialog shown').to.equal(true))
      expect(visible('#selectedProject', modal).value).to.equal(name)
      const dates = modal.querySelector('.js-custom-period-modal')
      let datesShown = false
      dates.addEventListener('shown.bs.modal', () => { datesShown = true }, { once: true })
      const period = visible('#dashboardPeriod', modal)
      period.value = 'custom'
      period.dispatchEvent(new Event('change', { bubbles: true }))
      await waitFor(() => expect(datesShown, 'custom date dialog shown').to.equal(true))
      fill('#customStartDate', '2025-03-10', dates)
      fill('#customEndDate', '2025-03-13', dates)
      enabled('.js-save', dates).click()
      await waitFor(() => {
        expect(dates.getClientRects().length, 'custom date dialog hidden').to.equal(0)
        expect(FlowRouter.getQueryParam('dashboardPeriod')).to.equal('custom')
      })
      fill('#dashboard-password', password, modal)
      enabled('.js-create-dashboard', modal).click()
      const url = await waitFor(() => {
        const result = new URL(visible('#dashboardURL', modal).value)
        expect(result.origin).to.equal(location.origin)
        expect(result.pathname).to.match(/^\/dashboard\/[a-zA-Z0-9]+$/)
        return result
      })
      dashboardId = url.pathname.split('/').at(-1)
      enabled('.btn-close', modal).click()
      await waitFor(() => expect(modal.getClientRects().length, 'sharing dialog hidden').to.equal(0))
      FlowRouter.go(url.pathname)
      await waitFor(() => visible('#pwInput'))
      fill('#pwInput', password)
      enabled('#pwSubmit').click()
      await waitFor(() => {
        expect([...document.querySelectorAll('h4')].some(title => title.textContent.trim() === name)).to.equal(true)
        const rows = [...document.querySelectorAll('.list-group-item')]
        const entry = rows.find(row => row.textContent.includes(included))
        expect(entry?.lastElementChild?.lastElementChild?.textContent.trim()).to.match(/^2[.,]750*$/)
        expect(rows.some(row => row.textContent.includes(excluded))).to.equal(false)
        visible('.js-piechart-container svg')
      })
    } finally {
      FlowRouter.go('profile')
      await waitFor(() => visible('#avatarColor'))
      if (dashboardId) await Meteor.callAsync('removeDashboard', { dashboardId })
      if (prior?.customStartDate && prior?.customEndDate) {
        const { customStartDate, customEndDate } = prior
        await Meteor.callAsync('setCustomPeriodDates', { customStartDate, customEndDate })
      }
      await cleanupProjectFixture(projectId)
    }
  })

  it('restores a longer project list from a limited overview without changing the total project count', async function () {
    const id = await createProject('Overview list limit ' + Random.id())
    FlowRouter.go('projectlist', {}, { limit: '1' })
    const rows = () => document.querySelectorAll('.js-project-list > .card')
    const projectCount = () => Number(visible('#projectCount').textContent)
    const total = await waitFor(() => {
      expect(rows()).to.have.length(1)
      expect(projectCount()).to.be.greaterThan(1)
      visible('.js-pie-chart-container svg')
      return projectCount()
    })

    enabled('[data-bs-target=".js-allproject-filter"]').click()
    const limit = await waitFor(() => enabled('.js-allproject-filter.show #limit'))
    limit.value = '100'
    limit.dispatchEvent(new Event('change', { bubbles: true }))
    await waitFor(() => {
      expect(FlowRouter.getQueryParam('limit')).to.equal('100')
      expect(rows()).to.have.length(total)
      expect(projectCount()).to.equal(total)
      visible('.js-project-list [id="' + id + '"]')
    })
    limit.value = '25'
    limit.dispatchEvent(new Event('change', { bubbles: true }))
    await waitFor(() => {
      expect(FlowRouter.getQueryParam('limit')).to.equal('25')
      expect(rows()).to.have.length(Math.min(25, total))
      expect(projectCount()).to.equal(total)
    })
  })

  it('uses the overview to edit, archive, restore and delete a disposable project', async function () {
    const name = 'Overview action ' + Random.id()
    const id = await createProject(name)
    const row = '.js-project-list [id="' + id + '"]'
    const card = () => visible(row).closest('.card')
    function menu(selector) {
      enabled('.project-menu', card()).click()
      return waitFor(() => enabled(selector, card()))
    }
    function openOverview() {
      FlowRouter.go('/list/projects')
      return waitFor(() => {
        visible('.js-pie-chart-container svg')
        visible('.js-chart-container svg')
        expect(card().querySelector('.card-header').firstChild.textContent.trim()).to.equal(name)
      })
    }
    await openOverview()
    const edit = await menu('.js-edit-project')
    edit.click()
    await waitFor(() => {
      expect(FlowRouter.getParam('id')).to.equal(id)
      readyProjectForm()
      expect(visible('#editProjectForm #name').value).to.equal(name)
    })
    await openOverview()
    const activeCount = Number(visible('#projectCount').textContent)
    async function failAction(methodName, click) {
      const call = Meteor.call
      let delivered = false
      let attempts = 0
      Meteor.call = function rejectOverviewFixture(method, ...args) {
        if (method === methodName && args[0]?.projectId === id && !attempts) {
          attempts += 1
          queueMicrotask(() => {
            args.at(-1)(new Meteor.Error('local-overview-fixture', 'Simulated project action failure'))
            delivered = true
          })
          return
        }
        return call.call(this, method, ...args)
      }
      try {
        click()
        await waitFor(() => expect(delivered).to.equal(true))
        expect(attempts).to.equal(1)
      } finally {
        Meteor.call = call
      }
    }
    const archive = await menu('.js-archive-project')
    await failAction('archiveProject', () => archive.click())
    expect(Boolean(Projects.findOne(id)?.archived)).to.equal(false)
    expect(Number(visible('#projectCount').textContent)).to.equal(activeCount)
    const retryArchive = card().querySelector('.dropdown-menu.show')
      ? enabled('.js-archive-project', card()) : await menu('.js-archive-project')
    retryArchive.click()
    await waitFor(() => {
      expect(document.querySelector(row)).to.equal(null)
      expect(Number(visible('#projectCount').textContent)).to.equal(activeCount - 1)
    })
    enabled('[data-bs-target=".js-allproject-filter"]').click()
    const showArchived = await waitFor(() => enabled('.js-allproject-filter.show #showArchived'))
    showArchived.click()
    const restore = await waitFor(() => {
      expect(FlowRouter.getQueryParam('showArchived')).to.equal('true')
      return enabled('.js-restore-project', card())
    })
    const archiveCount = Number(visible('#projectCount').textContent)
    await failAction('restoreProject', () => restore.click())
    expect(Projects.findOne(id)?.archived).to.equal(true)
    expect(Number(visible('#projectCount').textContent)).to.equal(archiveCount)
    enabled('.js-restore-project', card()).click()
    await waitFor(() => {
      visible('a[href$="/tracktime/' + id + '"]', card())
      expect(card().querySelector('.js-restore-project')).to.equal(null)
      expect(Number(visible('#projectCount').textContent)).to.equal(archiveCount)
    })
    const archiveAgain = await menu('.js-archive-project')
    archiveAgain.click()
    const remove = await waitFor(() => enabled('.js-delete-project', card()))
    const originalConfirm = window.confirm
    const asked = []
    try {
      window.confirm = text => { asked.push(text); return false }
      remove.click()
      expect(asked).to.deep.equal([t('notifications.project_delete_confirm')])
      visible('.js-delete-project', card())
      window.confirm = text => { asked.push(text); return true }
      await failAction('deleteProject', () => enabled('.js-delete-project', card()).click())
      expect(Projects.findOne(id)?.archived).to.equal(true)
      expect(Number(visible('#projectCount').textContent)).to.equal(archiveCount)
      enabled('.js-delete-project', card()).click()
      expect(asked).to.deep.equal(Array(3).fill(t('notifications.project_delete_confirm')))
      await waitFor(() => {
        expect(document.querySelector(row)).to.equal(null)
        expect(Number(visible('#projectCount').textContent)).to.equal(archiveCount - 1)
      })
    } finally {
      window.confirm = originalConfirm
    }
    const archived = document.querySelector('#showArchived')
    if (archived?.checked) archived.click()
    else FlowRouter.setQueryParams({ showArchived: null })
  })
}
