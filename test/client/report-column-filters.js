import { expect } from 'chai'
import { FlowRouter } from 'meteor/ostrio:flow-router-extra'
import { Meteor } from 'meteor/meteor'
import { Random } from 'meteor/random'
import { getGlobalSetting } from '../../imports/utils/frontend_helpers.js'
import { t } from '../../imports/utils/i18n.js'
import Timecards from '../../imports/api/timecards/timecards.js'
import { createProject, enabled, visible, waitFor } from './browser-helpers.js'

const table = '#detailed #datatable-container'

function rows() {
  return [...visible(table).querySelectorAll('.dt-scrollable .dt-row')]
    .map(row => [...row.querySelectorAll('.dt-cell__content')].map(cell => cell.textContent.trim()))
}

function matchRows(expected, step) {
  const values = rows()
  expect(values, step + ': ' + JSON.stringify(values)).to.have.length(expected.length)
  for (const [task, date, state] of expected) {
    expect(values.filter(row => row.includes(task) && row.includes(date) && row.includes(state))).to.have.length(1)
  }
}

async function applyColumnFilter(title, value) {
  const button = await waitFor(() => {
    const header = [...visible(table).querySelectorAll('.dt-cell--header')]
      .find(cell => cell.querySelector('.dt-cell__content')?.textContent.trim() === title)
    expect(header, title).to.be.an.instanceof(HTMLElement)
    return enabled('.dt-dropdown__toggle', header)
  })
  button.click()
  const item = await waitFor(() => {
    const menu = visible('.dt-dropdown__list')
    const action = [...menu.querySelectorAll('.dt-dropdown__list-item')].find(el => el.textContent.trim() === 'Filter')
    expect(action).to.be.an.instanceof(HTMLElement)
    return action
  })
  item.click()
  const modal = await waitFor(() => {
    const dialog = visible('#filterModal.show')
    expect(getComputedStyle(visible('.modal-dialog', dialog)).transform).to.equal('none')
    return dialog
  })
  const select = visible('#genericFilter', modal)
  const options = [...select.options].map(option => option.value)
  expect(options).to.include(value)
  expect(new Set(options).size).to.equal(options.length)
  select.value = value
  enabled('#saveFilter', modal).click()
  await waitFor(() => expect(modal.classList.contains('show')).to.equal(false))
  return options
}

export function reportColumnFilterCases() {
  it('combines task and booking status filters and restores all rows after clearing them', async function () {
    const previous = getGlobalSetting('useState')
    await Meteor.callAsync('updateGlobalSettings', [{ name: 'useState', value: true }])
    const projectId = await createProject('Column filter ' + Random.id())
    const task = 'Delivery ' + Random.id()
    const other = 'Review ' + Random.id()
    const dates = ['10.03.2025', '12.03.2025']
    const status = ['new', 'billed'].map(key => t('details.' + key))
    try {
      for (const [label, day, hours] of [[task, 10, 1.25], [task, 12, 2.5], [other, 12, 4]]) {
        await Meteor.callAsync('insertTimeCard', {
          projectId, task: label, hours, user: Meteor.userId(), date: new Date(Date.UTC(2025, 2, day, 11)),
        })
      }
      FlowRouter.go('timecards', { projectId }, { activeTab: 'detailed-tab', period: 'all' })
      const billed = await waitFor(() => {
        const timecard = Timecards.findOne({ projectId, task, hours: 2.5 })
        expect(timecard?._id).to.be.a('string')
        return timecard._id
      })
      await Meteor.callAsync('setTimeEntriesState', { timeEntries: [billed], state: 'billed' })
      const first = [task, dates[0], status[0]]
      const second = [task, dates[1], status[1]]
      const third = [other, dates[1], status[0]]
      await waitFor(() => matchRows([first, second, third], 'all rows'))
      expect(await applyColumnFilter(t('globals.task'), task)).to.have.members([task, other])
      await waitFor(() => matchRows([first, second], 'task filter'))
      await applyColumnFilter(t('details.state'), 'new')
      await waitFor(() => matchRows([first], 'combined filters'))
      enabled('#detailed .js-remove-filters').click()
      await waitFor(() => matchRows([first, second, third], 'all rows'))
    } finally {
      await Meteor.callAsync('updateGlobalSettings', [{ name: 'useState', value: previous }])
      await waitFor(() => expect(getGlobalSetting('useState')).to.equal(previous))
    }
  })
}
