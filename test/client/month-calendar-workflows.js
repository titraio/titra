import { expect } from 'chai'
import { FlowRouter } from 'meteor/ostrio:flow-router-extra'
import { Meteor } from 'meteor/meteor'
import { Random } from 'meteor/random'
import { cleanupProjectFixture, createProject, enabled, fill, visible, waitFor } from './browser-helpers.js'

const trackingForm = 'form:has(.js-toggle-timecards)'

function leafText(root, text) {
  const match = [...root.querySelectorAll('div, span, button, a')].find(element => (
    element.childElementCount === 0 && element.textContent.trim() === text
    && element.getClientRects().length > 0
  ))
  expect(match, text).to.be.an.instanceof(HTMLElement)
  return match
}

export function monthCalendarCases() {
  it('displays and edits all dense-day bookings through the month overflow popover, then leaves and reopens the calendar', async function () {
    const suffix = Random.id()
    const projectId = await createProject('Month calendar ' + suffix)
    const day = new Date().toISOString().slice(0, 10)
    const task = 'Month entry ' + suffix
    const tasks = [task, ...Array.from({ length: 5 }, (_, i) => 'Additional month activity ' + i + ' ' + suffix)]
    try {
      // Use the ordinary authenticated method, with only this test account's
      // own project and a single calendar day. No external calendar data.
      for (let i = 0; i < tasks.length; i++) {
        await Meteor.callAsync('insertTimeCard', {
          projectId,
          task: tasks[i],
          date: new Date(day + 'T12:00:00Z'),
          hours: i === 0 ? 1.5 : 0.25,
          user: Meteor.userId(),
        })
      }
      FlowRouter.go('tracktime', { projectId }, { view: 'd', date: day })
      await waitFor(() => {
        expect(FlowRouter.getParam('projectId')).to.equal(projectId)
        expect(FlowRouter.getQueryParam('view')).to.equal('d')
        expect(FlowRouter.getQueryParam('date')).to.equal(day)
        const form = visible(trackingForm)
        visible('.js-tracktime-projectselect .js-target-project[data-value="' + projectId + '"]', form)
        enabled('.js-month')
      })
      enabled('.js-month').click()
      const cellSelector = '#cal [role="cell"][data-date="' + day + '"]'
      const popoverSelector = '[role="dialog"][data-date="' + day + '"]'
      const openOverflow = async () => {
        const more = await waitFor(() => {
          const cell = visible(cellSelector)
          const control = [...cell.querySelectorAll('div, span, button, a')].find(el => (
            el.childElementCount === 0 && /^\+\d+(?:\s+more)?$/i.test(el.textContent.trim())
            && el.getClientRects().length > 0
          ))
          expect(control, 'overflow link on the selected calendar day').to.be.an.instanceof(HTMLElement)
          return control
        })
        more.click()
        return waitFor(() => {
          const popup = visible(popoverSelector)
          tasks.forEach(text => leafText(popup, text))
          return popup
        })
      }
      let popup = await openOverflow()
      const entry = leafText(popup, task)
      if (window.innerWidth >= 768) {
        entry.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
        await waitFor(() => expect(visible('.tooltip.show .tooltip-inner').textContent.trim()).to.include(task + ': 1.5 hours'))
        const trigger = entry.closest('[aria-describedby]')
        expect(trigger, 'the actual tooltip trigger').to.be.an.instanceof(HTMLElement)
        trigger.dispatchEvent(new MouseEvent('mouseleave', { relatedTarget: document.body }))
        await waitFor(() => expect(document.querySelector('.tooltip.show')).to.equal(null))
      }
      const editDialog = document.querySelector('#edit-tc-entry-modal')
      let fullyShown = false
      editDialog.addEventListener('shown.bs.modal', () => { fullyShown = true }, { once: true })
      entry.click()
      const modal = await waitFor(() => {
        expect(fullyShown, 'edit dialog finished opening').to.equal(true)
        const active = visible('#edit-tc-entry-modal.show')
        visible('.js-tracktime-projectselect .js-target-project[data-value="' + projectId + '"]', active)
        expect(visible('.js-tasksearch-input', active).value).to.equal(task)
        expect(visible('#hours', active).value).to.match(/^1[.,]50*$/)
        return active
      })
      fill('#hours', '1.75', modal)
      enabled('.js-save', modal).click()
      await waitFor(() => expect(document.querySelector('#edit-tc-entry-modal.show')).to.equal(null))
      // Navigate normally rather than destroying or hiding the DOM by hand.
      FlowRouter.go('timecards', { projectId }, { activeTab: 'detailed-tab', period: 'currentMonth' })
      await waitFor(() => {
        const rows = [...visible('#datatable-container').querySelectorAll('.dt-scrollable .dt-row')]
          .map(row => [...row.querySelectorAll('.dt-cell__content')].map(e => e.textContent.trim()))
        for (const name of tasks) expect(rows.filter(row => row.includes(name))).to.have.length(1)
        const edited = rows.find(row => row.includes(task))
        expect(edited.some(value => /^1[.,]750*$/.test(value))).to.equal(true)
      })
      expect(await Meteor.callAsync('titra-test:fixtureTimecardIds', projectId)).to.have.length(tasks.length)
      FlowRouter.go('tracktime', { projectId }, { view: 'd', date: day })
      await waitFor(() => {
        expect(FlowRouter.getParam('projectId')).to.equal(projectId)
        expect(FlowRouter.getQueryParam('view')).to.equal('d')
        expect(FlowRouter.getQueryParam('date')).to.equal(day)
        visible('.js-tracktime-projectselect .js-target-project[data-value="' + projectId + '"]', visible(trackingForm))
        return enabled('.js-month')
      }).then(button => button.click())
      popup = await openOverflow()
      leafText(popup, task)
      const close = await waitFor(() => {
        const button = [...popup.querySelectorAll('button')].find(el => /close/i.test(el.getAttribute('aria-label') || ''))
        expect(button).to.be.an.instanceof(HTMLButtonElement)
        return button
      })
      close.click()
      await waitFor(() => expect(document.querySelector(popoverSelector)).to.equal(null))
      enabled('.js-day').click()
      await waitFor(() => {
        visible(trackingForm)
        expect(document.querySelector('#cal')).to.equal(null)
        expect(document.querySelector('.tooltip.show')).to.equal(null)
      })
    } finally {
      // The project's normal delete guard is preserved: delete only these
      // synthetic bookings first, then the now-empty project.
      FlowRouter.go('tracktime', {}, { view: 'd' })
      await waitFor(() => visible(trackingForm))
      await cleanupProjectFixture(projectId)
    }
  })
}
