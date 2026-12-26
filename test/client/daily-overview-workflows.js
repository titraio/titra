import { expect } from 'chai'
import { FlowRouter } from 'meteor/ostrio:flow-router-extra'
import { Meteor } from 'meteor/meteor'
import { Random } from 'meteor/random'
import { t } from '../../imports/utils/i18n.js'
import Projects from '../../imports/api/projects/projects.js'
import Timecards from '../../imports/api/timecards/timecards.js'
import { createProject, enabled, fill, readyProjectForm, visible, waitFor } from './browser-helpers.js'

const dayForm = 'form:has(.js-toggle-timecards)'

function cardFor(projectId) {
  return visible('.js-project-list a[href$="/tracktime/' + projectId + '"]').closest('.card')
}

export function dailyOverviewCases() {
  it('navigates by day, records a colon-duration booking, and deletes only that booking', async function () {
    const projectId = await createProject('Daily workflow ' + Random.id())
    const task = 'Design specification ' + Random.id()
    FlowRouter.go('tracktime', { projectId }, { view: 'd', date: '2025-03-10' })
    const form = await waitFor(() => {
      const current = visible(dayForm)
      visible('.js-target-project[data-value="' + projectId + '"]', current)
      expect(visible('.js-date', current).value).to.contain('10.03.2025')
      return current
    })
    enabled('.js-save', form).click()
    expect(visible('.js-tasksearch-input', form).classList.contains('is-invalid')).to.equal(true)
    fill('.js-tasksearch-input', task, form)
    enabled('.js-save', form).click()
    expect(visible('#hours', form).classList.contains('is-invalid')).to.equal(true)
    fill('#hours', '1:45', form)
    enabled('.js-save', form).click()
    await waitFor(() => {
      const entry = Timecards.findOne({ projectId, task })
      expect(entry?.hours).to.equal(1.75)
      expect(entry?.date.toISOString().slice(0, 10)).to.equal('2025-03-10')
      expect(visible('#hours', form).value).to.equal('')
      enabled('.js-save', form)
    })
    enabled('button.js-next', form).click()
    await waitFor(() => {
      expect(FlowRouter.getQueryParam('date')).to.equal('2025-03-11')
      expect(visible('.js-date', form).value).to.contain('11.03.2025')
    })
    enabled('button.js-previous', form).click()
    await waitFor(() => {
      expect(FlowRouter.getQueryParam('date')).to.equal('2025-03-10')
      expect(visible('.js-date', form).value).to.contain('10.03.2025')
    })
    const keep = 'Existing work ' + Random.id()
    await Meteor.callAsync('insertTimeCard', {
      projectId, task: keep, hours: 2.5, date: new Date('2025-03-10T00:00:00Z'), user: Meteor.userId(),
    })
    const row = () => {
      const element = [...form.querySelectorAll('.js-time-row')].find(item => item.textContent.includes(task))
      expect(element).to.be.an.instanceof(HTMLElement)
      expect(element.getClientRects().length).to.be.greaterThan(0)
      return element
    }
    const list = form.querySelector('.js-show-timecards')
    if (!list.getClientRects().length) enabled('.js-toggle-timecards', form).click()
    const entry = await waitFor(row)
    expect(entry.textContent).to.match(/1[.,]750*/)
    entry.click()
    const removal = await waitFor(() => enabled('.popover.show .js-delete-time-entry', form))
    removal.click()
    await waitFor(() => {
      expect(Timecards.findOne({ projectId, task })).to.equal(undefined)
      expect([...form.querySelectorAll('.js-time-row')].some(item => item.textContent.includes(task))).to.equal(false)
      expect(Timecards.findOne({ projectId, task: keep })?.hours).to.equal(2.5)
      expect([...form.querySelectorAll('.js-time-row')].filter(item => item.textContent.includes(keep))).to.have.length(1)
    })
    FlowRouter.go('timecards', { projectId }, { activeTab: 'detailed-tab', period: 'all' })
    await waitFor(() => {
      const report = visible('#datatable-container')
      const rows = [...report.querySelectorAll('.dt-scrollable .dt-row')]
      expect(rows).to.have.length(1)
      const cells = [...rows[0].querySelectorAll('.dt-cell__content')].map(cell => cell.textContent.trim())
      expect(cells).to.include(keep)
      expect(cells.some(value => /^2[.,]50*$/.test(value))).to.equal(true)
    })
  })

  it('changes a teammate role and rate, then removes the teammate from the project access table', async function () {
    expect(Meteor.isAppTest).to.equal(true)
    expect(location.origin).to.equal('http://127.0.0.1:3110')
    const projectId = await createProject('Project team ' + Random.id())
    const id = Random.id()
    const name = 'Test teammate ' + id
    const email = 'titra-member-' + id + '@example.invalid'
    const memberId = await Meteor.callAsync('adminCreateUser', {
      name, email, password: 'LocalTestOnly!' + id, isAdmin: false,
      currentLanguageProject: 'Fixture', currentLanguageProjectDesc: 'Disposable test project',
    })
    enabled('#addNewMember').click()
    expect(visible('#newmembermail').classList.contains('is-invalid')).to.equal(true)
    const missingEmail = 'titra-unknown-' + id + '@example.invalid'
    const submitByKeyboard = () => {
      const field = visible('#newmembermail')
      field.focus()
      field.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', keyCode: 13, bubbles: true }))
    }
    fill('#newmembermail', missingEmail)
    const toast = document.querySelector('.toast')
    expect(toast).to.be.an.instanceof(HTMLElement)
    await waitFor(() => expect(toast.matches('.show, .showing')).to.equal(false))
    let feedback
    const onShow = () => { feedback = toast.querySelector('.toast-body')?.textContent.trim() }
    toast.addEventListener('show.bs.toast', onShow)
    try {
      submitByKeyboard()
      await waitFor(() => {
        expect(feedback).to.equal(t('notifications.user_not_found'))
        expect(visible('#newmembermail').value).to.equal(missingEmail)
        expect(visible('#newmembermail').classList.contains('is-invalid')).to.equal(false)
        expect(Projects.findOne(projectId)?.team ?? []).not.to.include(memberId)
      })
    } finally {
      toast.removeEventListener('show.bs.toast', onShow)
    }
    fill('#newmembermail', email)
    submitByKeyboard()
    const roleSelector = '.js-rw-rights[data-id="' + memberId + '"]'
    const role = await waitFor(() => {
      expect(Projects.findOne(projectId)?.team).to.include(memberId)
      expect(visible('#newmembermail').value).to.equal('')
      const select = visible(roleSelector)
      expect(select.closest('.dt-row').textContent).to.contain(name)
      expect(select.value).to.equal('team')
      return select
    })
    role.value = 'admin'
    role.dispatchEvent(new Event('change', { bubbles: true }))
    await waitFor(() => {
      expect(Projects.findOne(projectId)?.admins).to.include(memberId)
      expect(visible(roleSelector).value).to.equal('admin')
    })
    const refreshed = visible(roleSelector)
    refreshed.value = 'team'
    refreshed.dispatchEvent(new Event('change', { bubbles: true }))
    await waitFor(() => {
      expect(Projects.findOne(projectId)?.admins ?? []).not.to.include(memberId)
      expect(visible(roleSelector).value).to.equal('team')
    })
    const editRate = async (value, key, keyCode) => {
      const row = visible(roleSelector).closest('.dt-row')
      const cell = row.querySelectorAll('.dt-cell')[1]
      expect(cell).to.be.an.instanceof(HTMLElement)
      cell.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
      const input = await waitFor(() => visible('.dt-cell--editing input[type="number"]', row))
      input.value = String(value)
      input.dispatchEvent(new KeyboardEvent('keydown', { key, keyCode, bubbles: true, cancelable: true }))
      await waitFor(() => expect(row.querySelector('.dt-cell--editing')).to.equal(null))
    }
    await editRate(86.5, 'Enter', 13)
    await waitFor(() => {
      expect(Projects.findOne(projectId)?.rates?.[memberId]).to.equal(86.5)
      expect(Projects.findOne(projectId)?.rates?.[Meteor.userId()]).to.equal(undefined)
      const row = visible(roleSelector).closest('.dt-row')
      expect(row.querySelectorAll('.dt-cell')[1].textContent.trim()).to.match(/^86[.,]50*$/)
    })
    await editRate(99, 'Escape', 27)
    expect(Projects.findOne(projectId)?.rates?.[memberId]).to.equal(86.5)
    await editRate(0, 'Enter', 13)
    await waitFor(() => expect(Projects.findOne(projectId)?.rates?.[memberId]).to.equal(undefined))
    enabled('.js-remove-team-member[data-id="' + memberId + '"]').click()
    await waitFor(() => {
      expect(Projects.findOne(projectId)?.team ?? []).not.to.include(memberId)
      expect(document.querySelector(roleSelector)).to.equal(null)
    })
    await Meteor.callAsync('adminDeleteUser', { userId: memberId })
  })

  it('shows archived projects only when requested and restores them in the overview', async function () {
    const name = 'Overview archive ' + Random.id()
    const id = await createProject(name)
    await Meteor.callAsync('insertTimeCard', {
      projectId: id, date: new Date(), hours: 2, task: 'Overview fixture', user: Meteor.userId(),
    })
    enabled('#editProjectForm .js-archive-project').click()
    await waitFor(() => visible('#editProjectForm .js-restore-project'))
    FlowRouter.go('projectlist')
    const root = await waitFor(() => {
      const summary = visible('.all-projects-bg')
      visible('.js-pie-chart-container svg', summary)
      visible('.js-chart-container svg', summary)
      expect(document.querySelector('.js-restore-project[data-id="' + id + '"]')).to.equal(null)
      return summary
    })
    enabled('[data-bs-target=".js-allproject-filter"]', root).click()
    const archived = await waitFor(() => enabled('.js-allproject-filter.show #showArchived', root))
    archived.click()
    const restore = await waitFor(() => {
      expect(FlowRouter.getQueryParam('showArchived')).to.equal('true')
      const button = enabled('.js-restore-project[data-id="' + id + '"]')
      expect(button.closest('.card').querySelector('.card-header').textContent).to.contain(name)
      return button
    })
    restore.click()
    await waitFor(() => {
      expect(Projects.findOne(id)?.archived).to.equal(false)
      expect(cardFor(id).querySelector('.card-header').textContent).to.contain(name)
      expect(document.querySelector('.js-restore-project[data-id="' + id + '"]')).to.equal(null)
    })
    enabled('#showArchived', root).click()
    await waitFor(() => {
      expect(FlowRouter.getQueryParam('showArchived')).to.equal('false')
      cardFor(id)
    })
    cardFor(id).scrollIntoView()
    await waitFor(() => visible('.js-hours-chart-container svg', cardFor(id)))
    enabled('.project-menu', cardFor(id)).click()
    enabled('.js-edit-project', cardFor(id)).click()
    await waitFor(() => {
      expect(FlowRouter.getParam('id')).to.equal(id)
      readyProjectForm()
    })
  })
}
