import { expect } from 'chai'
import { FlowRouter } from 'meteor/ostrio:flow-router-extra'
import { Meteor } from 'meteor/meteor'
import { Random } from 'meteor/random'
import CustomFields from '../../imports/api/customfields/customfields.js'
import Timecards from '../../imports/api/timecards/timecards.js'
import { getGlobalSetting } from '../../imports/utils/frontend_helpers.js'
import { resetTimePreferences, setTimePreferences } from './project-configuration-workflows.js'
import { createProject, enabled, fill, visible, waitFor } from './browser-helpers.js'

const trackingForm = 'form:has(.js-toggle-timecards)'

function reportRows(pane, projectName) {
  return [...pane.querySelectorAll('.dt-scrollable .dt-row')]
    .map(row => [...row.querySelectorAll('.dt-cell__content')].map(cell => cell.textContent.trim()))
    .filter(cells => cells.includes(projectName))
}

async function captureExport(button, accepts) {
  const create = URL.createObjectURL
  let output
  URL.createObjectURL = function capture(blob) {
    if (blob instanceof Blob && accepts(blob)) output = blob
    return create.call(this, blob)
  }
  try {
    button.click()
    return await waitFor(() => {
      expect(output).to.be.an.instanceof(Blob)
      return output
    })
  } finally {
    URL.createObjectURL = create
  }
}

function entry(projectId, task, day, hours) {
  return Meteor.callAsync('insertTimeCard', {
    projectId, task, date: new Date(day + 'T12:00:00Z'), hours, user: Meteor.userId(),
  })
}

export function reportTrackingCases() {
  it('shows consistent daily, period and working-time totals and exports them', async function () {
    const name = 'Reporting project ' + Random.id()
    const projectId = await createProject(name)
    await entry(projectId, 'First morning', '2025-03-10', 1.25)
    await entry(projectId, 'Additional same-day work', '2025-03-10', 0.5)
    await entry(projectId, 'Second morning', '2025-03-13', 2.5)
    // A normal report link with no activeTab defaults to the detailed report.
    FlowRouter.go('timecards', { projectId }, { period: 'all' })
    await waitFor(() => {
      const detailed = visible('#detailed.active.show')
      expect(visible('.datatable', detailed).textContent).to.include('First morning')
    })
    enabled('#daily-tab').click()
    const daily = await waitFor(() => visible('#daily.active.show'))
    await waitFor(() => {
      const rows = reportRows(daily, name)
      expect(rows).to.have.length(2)
      expect(rows.some(cells => cells.some(value => /^1[.,]750*$/.test(value)))).to.equal(true)
      expect(rows.some(cells => cells.some(value => /^2[.,]50*$/.test(value)))).to.equal(true)
    })
    const dailyCsv = await captureExport(enabled('.js-export-csv', daily), blob => blob.type.startsWith('text/csv'))
    const dailyRows = (await dailyCsv.text()).split(/\r?\n/).filter(line => line.includes(name))
    expect(dailyRows).to.have.length(2)
    expect(dailyRows.find(line => line.includes('10.03.2025'))).to.match(/,1[.,]750*\r?$/)
    expect(dailyRows.find(line => line.includes('13.03.2025'))).to.match(/,2[.,]50*\r?$/)

    enabled('#time-period-tab').click()
    const total = await waitFor(() => visible('#time-period.active.show'))
    await waitFor(() => {
      const rows = reportRows(total, name)
      expect(rows).to.have.length(1)
      expect(rows[0].some(value => /^4[.,]250*$/.test(value))).to.equal(true)
    })
    const csv = await captureExport(enabled('.js-export-csv', total), blob => blob.type.startsWith('text/csv'))
    const row = (await csv.text()).split(/\r?\n/).find(line => line.includes(name))
    expect(row).to.match(/(?:^|,|")4[.,]250*(?:$|,|")/)
    const excel = await captureExport(enabled('.js-export-xlsx', total), blob => !blob.type.startsWith('text/csv'))
    const signature = new Uint8Array(await excel.slice(0, 4).arrayBuffer())
    expect([...signature]).to.deep.equal([0x50, 0x4b, 0x03, 0x04])

    enabled('#working-time-tab').click()
    const working = await waitFor(() => visible('#working-time.active.show'))
    await waitFor(() => {
      const rows = [...working.querySelectorAll('.dt-scrollable .dt-row')]
      expect(rows).to.have.length(2)
      expect(rows.every(row => row.textContent.includes('09:00'))).to.equal(true)
    })
    const workingCsv = await captureExport(enabled('.js-export-csv', working), blob => blob.type.startsWith('text/csv'))
    const amounts = (await workingCsv.text()).trim().split(/\r?\n/).slice(1)
      .map(line => Number(line.split(',')[6])).sort((a, b) => a - b)
    expect(amounts).to.deep.equal([1.75, 2.5])
  })

  it('starts and stops a timer for the selected project and restores the active task', async function () {
    const projectId = await createProject('Timer project ' + Random.id())
    const task = 'Timed work ' + Random.id()
    FlowRouter.go('tracktime', { projectId }, { view: 'd' })
    const form = await waitFor(() => {
      const active = visible(trackingForm)
      visible('.js-target-project[data-value="' + projectId + '"]', active)
      visible('.js-start', active)
      return active
    })
    fill('.js-tasksearch-input', task, form)
    enabled('.js-start', form).click()
    await waitFor(() => {
      const profile = Meteor.user()?.profile
      expect(profile?.timer).to.be.an.instanceof(Date)
      expect(profile?.timer_project).to.equal(projectId)
      expect(profile?.timer_task).to.equal(task)
      expect(document.title).to.contain('🔴')
      expect(visible('.js-timer', form).value).to.match(/^\d\d:\d\d:(?!00$)\d\d$/)
    })
    fill('.js-tasksearch-input', 'Unsaved alternative', form)
    enabled('.js-stop', form).click()
    await waitFor(() => {
      expect(Meteor.user()?.profile?.timer).to.equal(undefined)
      expect(Meteor.user()?.profile?.timer_task).to.equal(undefined)
      expect(visible('.js-tasksearch-input', form).value).to.equal(task)
      expect(document.title).not.to.contain('🔴')
      visible('.js-start', form)
    })
  })

  it('opens the running timer from the navbar without creating an unconfirmed booking', async function () {
    const projectId = await createProject('Timer navigation ' + Random.id())
    const task = 'Tracked navigation ' + Random.id()
    const ownCount = () => Meteor.callAsync('titra-test:fixtureTimecardIds', projectId)
    try {
      FlowRouter.go('tracktime', { projectId }, { view: 'd' })
      const form = await waitFor(() => {
        const node = visible(trackingForm)
        visible('.js-target-project[data-value="' + projectId + '"]', node)
        return node
      })
      fill('.js-tasksearch-input', task, form)
      enabled('.js-start', form).click()
      await waitFor(() => {
        expect(Meteor.user()?.profile?.timer).to.be.an.instanceof(Date)
        expect(Meteor.user()?.profile?.timer_project).to.equal(projectId)
        expect(Meteor.user()?.profile?.timer_task).to.equal(task)
      })
      // The navbar's existing Stop button opens the normal recording form
      // when the user has left the tracking page. It must not book implicitly.
      FlowRouter.go('profile')
      const stop = await waitFor(() => {
        visible('#avatarColor')
        return enabled('.navbar .js-stop')
      })
      stop.click()
      const current = await waitFor(() => {
        expect(FlowRouter.getRouteName()).to.equal('tracktime')
        const node = visible(trackingForm)
        visible('.js-stop', node)
        expect(Meteor.user()?.profile?.timer).to.be.an.instanceof(Date)
        return node
      })
      expect(await ownCount()).to.deep.equal([])
      enabled('.js-stop', current).click()
      await waitFor(() => {
        expect(Meteor.user()?.profile?.timer).to.equal(undefined)
        visible('.js-start', current)
      })
      expect(await ownCount()).to.deep.equal([])
    } finally {
      if (Meteor.user()?.profile?.timer) await Meteor.callAsync('setTimer', {})
      FlowRouter.go('profile')
      await waitFor(() => visible('#avatarColor'))
    }
  })

  it('restores a timer custom field and books it only after saving the draft', async function () {
    const suffix = Random.id()
    const field = 'timerContext' + suffix
    const selector = '#' + field
    const task = 'Tracked delivery ' + suffix
    const value = 'Review requested'
    const projectId = await createProject('Timer with context ' + suffix)
    const classname = 'time_entry'
    await Meteor.callAsync('addCustomField', { classname, name: field, type: 'text', desc: 'Delivery context' })
    const subscription = Meteor.subscribe('customfieldsForClass', { classname })
    let fieldId
    try {
      fieldId = await waitFor(() => {
        expect(subscription.ready()).to.equal(true)
        const id = CustomFields.findOne({ name: field })?._id
        expect(id).to.be.a('string')
        return id
      })
      await setTimePreferences('h', 2, 0)
      FlowRouter.go('tracktime', { projectId }, { view: 'd', date: '2025-03-12' })
      const form = await waitFor(() => {
        const node = visible(trackingForm)
        visible('.js-target-project[data-value="' + projectId + '"]', node)
        visible(selector, node)
        return node
      })
      fill('.js-tasksearch-input', task, form)
      fill(selector, value, form)
      enabled('.js-start', form).click()
      await waitFor(() => {
        expect(Meteor.user()?.profile?.timer_custom_fields).to.deep.include({ name: field, value })
        visible('.js-stop', form)
      })

      fill(selector, 'Uncommitted draft text', form)
      enabled('.js-stop', form).click()
      await waitFor(() => {
        expect(Meteor.user()?.profile?.timer_custom_fields).to.equal(undefined)
        expect(visible(selector, form).value).to.equal(value)
        expect(Timecards.find({ projectId, task }).count()).to.equal(0)
        visible('.js-start', form)
      })
      fill('#hours', '0.5', form)
      enabled('.js-save', form).click()
      await waitFor(() => {
        expect(Timecards.find({ projectId, task }).count()).to.equal(1)
        expect(Timecards.findOne({ projectId, task })).to.include({ hours: 0.5, [field]: value })
        expect(visible('#hours', form).value).to.equal('')
      })
    } finally {
      if (Meteor.user()?.profile?.timer) await Meteor.callAsync('setTimer', {})
      FlowRouter.go('profile')
      await waitFor(() => visible('#avatarColor'))
      if (fieldId) await Meteor.callAsync('removeCustomField', { _id: fieldId })
      subscription.stop()
      await resetTimePreferences()
    }
  })

  it('resumes a stored timer in minutes and creates a booking only after confirmation', async function () {
    const projectId = await createProject('Resumed timer ' + Random.id())
    const task = 'Resumed work ' + Random.id()
    const previous = getGlobalSetting('useStartTime')
    const startTime = '10:15'
    const day = '2025-03-12'
    const updateStartTimeSetting = async value => {
      await Meteor.callAsync('updateGlobalSettings', [{ name: 'useStartTime', value }])
      await waitFor(() => expect(getGlobalSetting('useStartTime')).to.equal(value))
    }
    try {
      await setTimePreferences('m', 2, 0)
      await updateStartTimeSetting(true)
      // Seed an ordinary timer already running for 12 minutes, as if the browser had been closed.
      await Meteor.callAsync('setTimer', { timestamp: new Date(), project: projectId, task, startTime,
        entryDay: day, entryDate: new Date(day + 'T10:15:00Z') })
      const timestamp = await Meteor.callAsync('titra-test:ageRunningTimer')
      FlowRouter.go('profile')
      await waitFor(() => {
        visible('#avatarColor')
        visible('nav .js-stop')
        expect(Meteor.user()?.profile?.timer_start_time).to.equal(startTime)
      })
      FlowRouter.go('tracktime', { projectId }, { view: 'd', date: day })
      const form = await waitFor(() => {
        const node = visible(trackingForm)
        visible('.js-stop', node)
        expect(Meteor.user()?.profile?.timer?.toISOString()).to.equal(timestamp.toISOString())
        return node
      })
      enabled('.js-stop', form).click()
      await waitFor(() => {
        expect(Meteor.user()?.profile?.timer).to.equal(undefined)
        expect(Meteor.user()?.profile?.timer_start_time).to.equal(undefined)
        expect(visible('.js-tasksearch-input', form).value).to.equal(task)
        expect(visible('#startTime', form).value).to.equal(startTime)
        expect(visible('#hours', form).value).to.equal('12')
        expect(Timecards.findOne({ projectId, task })).to.equal(undefined)
      })
      enabled('.js-save', form).click()
      await waitFor(() => {
        const booking = Timecards.findOne({ projectId, task })
        expect(booking?.hours).to.equal(0.2)
        expect(booking?.date.toISOString()).to.equal(day + 'T10:15:00.000Z')
      })
    } finally {
      if (Meteor.user()?.profile?.timer) await Meteor.callAsync('setTimer', {})
      FlowRouter.go('profile')
      await waitFor(() => visible('#avatarColor'))
      await updateStartTimeSetting(previous)
      await resetTimePreferences()
    }
  })

}
