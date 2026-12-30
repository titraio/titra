import { expect } from 'chai'
import { FlowRouter } from 'meteor/ostrio:flow-router-extra'
import { Meteor } from 'meteor/meteor'
import { Random } from 'meteor/random'
import { t } from '../../imports/utils/i18n.js'
import Projects from '../../imports/api/projects/projects.js'
import Timecards from '../../imports/api/timecards/timecards.js'
import { createProject, enabled, fill, readyProjectForm, visible, waitFor } from './browser-helpers.js'

export function wekanCases() {
  it('validates Wekan board settings and persists either list or swimlane filters', async function () {
    const id = await createProject('Integration settings ' + Random.id())
    const root = '#editProjectForm '
    const board = 'https://wekan-fixture.invalid/api/boards/local-board/'
    const exportUrl = board + 'export?authToken=local-fixture'
    const list = root + '.js-wekan-list-entry[value="todo"]'
    const lane = root + '.js-wekan-swimlane-entry[value="delivery"]'
    const saved = () => Projects.findOne(id)
    const previousFetch = window.fetch
    const requests = []
    let available = true
    let offline = false
    let lists = [{ _id: 'todo', title: 'To do' }, { _id: 'done', title: 'Done' }]
    const lanes = [{ _id: 'default', title: 'General' }, { _id: 'delivery', title: 'Delivery' }]
    window.fetch = function localWekan(input, options) {
      const url = new URL(input instanceof Request ? input.url : input, location.origin)
      if (url.hostname !== 'wekan-fixture.invalid') return previousFetch.call(this, input, options)
      expect(url.href === board + 'lists' || url.href === board + 'swimlanes').to.equal(true)
      expect(new Headers(options?.headers).get('Authorization')).to.equal('Bearer local-fixture')
      requests.push(url.pathname.split('/').pop())
      if (offline) return Promise.reject(new TypeError('Local Wekan fixture is offline'))
      const fixture = !available ? { error: 'Board unavailable' } : url.href.endsWith('/lists') ? lists : lanes
      return Promise.resolve(new Response(JSON.stringify(fixture), { headers: { 'Content-Type': 'application/json' } }))
    }

    try {
      await waitFor(() => enabled(root + '#wekanurl'))
      enabled(root + '#wekan-status').click()
      expect(visible(root + '#wekanurl').classList.contains('is-invalid'), 'URL marked invalid').to.equal(true)
      fill(root + '#wekanurl', board + 'export')
      expect(visible(root + '#wekanurl').classList.contains('is-invalid'), 'URL marked invalid').to.equal(true)
      // A token alone is not enough: the URL must be a board export URL.
      fill(root + '#wekanurl', board + '?authToken=local-fixture')
      expect(visible(root + '#wekanurl').classList.contains('is-invalid')).to.equal(true)
      expect(visible(root + '#wekan-status .fa-times')).to.be.an.instanceof(HTMLElement)
      expect(requests).to.deep.equal([])
      expect(saved()?.wekanurl || '').to.equal('')

      available = false
      visible(root + '#wekanurl').value = exportUrl
      enabled(root + '#wekan-status').click()
      await waitFor(() => {
        expect(requests, 'board endpoints after checking the corrected URL').to.have.members(['lists', 'swimlanes'])
        const input = enabled(root + '#wekanurl')
        expect(input.value).to.equal(exportUrl)
        expect(input.classList.contains('is-invalid'), 'remote error marking; Wekan status: ' + visible(root + '#wekan-status').innerHTML).to.equal(true)
      })
      available = true
      enabled(root + '#wekan-status').click()
      await waitFor(() => {
        expect(enabled(root + '#wekanurl').classList.contains('is-invalid')).to.equal(false)
        expect(enabled(list).checked).to.equal(false)
        expect(enabled(lane).checked).to.equal(false)
      })
      enabled(list).click()
      await waitFor(() => {
        expect(saved()?.wekanurl).to.equal(exportUrl)
        expect(saved()?.selectedWekanList).to.deep.equal(['todo'])
        expect(saved()?.selectedWekanSwimlanes).to.deep.equal([])
      })
      enabled(lane).click()
      await waitFor(() => {
        expect(enabled(list).checked).to.equal(false)
        expect(saved()?.selectedWekanList).to.deep.equal([])
        expect(saved()?.selectedWekanSwimlanes).to.deep.equal(['delivery'])
      })

      lists = [...lists, { _id: 'review', title: 'Review' }]
      enabled(root + '#wekan-status').click()
      await waitFor(() => {
        enabled(root + '.js-wekan-list-entry[value="review"]')
        expect(saved()?.selectedWekanSwimlanes, 'the persisted filter survives refreshing the list').to.deep.equal(['delivery'])
      })
      FlowRouter.go('projectlist')
      await waitFor(() => {
        visible('.all-projects-bg .js-chart-container svg')
        visible('.all-projects-bg .js-pie-chart-container svg')
      })
      FlowRouter.go('editproject', { id })
      await waitFor(() => {
        readyProjectForm()
        expect(enabled(root + '#wekanurl').value).to.equal(exportUrl)
      })
      enabled(root + '#wekan-status').click()
      await waitFor(() => {
        expect(enabled(list).checked).to.equal(false)
        expect(enabled(lane).checked, 'saved Delivery swimlane after reopening the project').to.equal(true)
      })

      const lastRequest = requests.length
      offline = true
      enabled(root + '#wekan-status').click()
      await waitFor(() => {
        expect(requests.slice(lastRequest)).to.have.members(['lists', 'swimlanes'])
        expect(visible(root + '#wekanurl').classList.contains('is-invalid')).to.equal(true)
        expect(visible(root + '#wekan-status').textContent.trim()).to.equal('check')
        expect(saved()?.selectedWekanSwimlanes).to.deep.equal(['delivery'])
      })
      offline = false
      enabled(root + '#wekan-status').click()
      await waitFor(() => {
        const input = enabled(root + '#wekanurl')
        expect(input.classList.contains('is-invalid')).to.equal(false)
        expect(input.value).to.equal(exportUrl)
        expect(enabled(lane).checked).to.equal(true)
      })
      enabled(lane).click()
      await waitFor(() => {
        expect(saved()?.selectedWekanSwimlanes).to.deep.equal([])
        expect(saved()?.selectedWekanList).to.deep.equal([])
        expect(enabled(lane).checked).to.equal(false)
      })
    } finally {
      window.fetch = previousFetch
    }
  })
}

export function wekanPickerCases() {
  const sources = [
    { label: 'list', endpoint: 'lists/todo/cards', lists: ['todo'], lanes: [] },
    { label: 'legacy single-list setting', endpoint: 'lists/todo/cards', lists: 'todo', lanes: [] },
    { label: 'swimlane', endpoint: 'swimlanes/delivery/cards', lists: [], lanes: ['delivery'] },
  ]
  for (const { label, endpoint, lists, lanes } of sources) {
    it('books a card from the configured Wekan ' + label, async function () {
      const suffix = Random.id()
      const projectName = 'Wekan card source ' + suffix
      const projectId = await createProject(projectName)
      const board = 'https://wekan-picker.invalid/api/boards/fixtures/'
      const expectedTask = 'Design review ' + suffix
      const otherTask = 'Write notes ' + suffix
      const requested = []
      const fixtures = new Map([
        [board + endpoint, [
          { title: otherTask, description: 'Unrelated work' },
          { title: expectedTask, description: 'Review the draft' },
        ]],
      ])
      const previousFetch = window.fetch
      let offline = label !== 'list'
      let outageShown = false
      const observeToast = event => {
        if (event.target?.matches('.toast') && event.target.textContent.includes(t('notifications.wekan_error'))) outageShown = true
      }
      document.addEventListener('show.bs.toast', observeToast, true)
      window.fetch = function localCards(input, options) {
        const url = new URL(input instanceof Request ? input.url : input, location.origin)
        if (url.hostname !== 'wekan-picker.invalid') return previousFetch.call(this, input, options)
        expect(new Headers(options?.headers).get('Authorization')).to.equal('Bearer local-fixture')
        expect(fixtures.has(url.href), url.pathname + ' uses only the configured source').to.equal(true)
        requested.push(url.href)
        if (offline) return Promise.reject(new TypeError('Local Wekan picker fixture is offline'))
        return Promise.resolve(new Response(JSON.stringify(fixtures.get(url.href)), {
          headers: { 'Content-Type': 'application/json' },
        }))
      }
      try {
        await Meteor.callAsync('updateProject', {
          projectId,
          projectArray: [
            { name: 'name', value: projectName },
            { name: 'wekanurl', value: board + 'export?authToken=local-fixture' },
            { name: 'selectedWekanList', value: lists },
            { name: 'selectedWekanSwimlanes', value: lanes },
          ],
        })
        await waitFor(() => {
          expect(Projects.findOne(projectId)?.selectedWekanList).to.deep.equal(lists)
          expect(Projects.findOne(projectId)?.selectedWekanSwimlanes).to.deep.equal(lanes)
        })
        const openTracking = async () => {
          FlowRouter.go('tracktime', { projectId }, { view: 'd' })
          return await waitFor(() => {
            const tracking = visible('form:has(.js-toggle-timecards)')
            visible('.js-target-project[data-value="' + projectId + '"]', tracking)
            return tracking
          })
        }
        let form = await openTracking()
        if (offline) {
          await waitFor(() => {
            expect(requested).to.include(board + endpoint)
            expect(outageShown, 'translated Wekan outage notification').to.equal(true)
            expect(Timecards.findOne({ projectId })).to.equal(undefined)
          })
          FlowRouter.go('profile')
          await waitFor(() => visible('#avatarColor'))
          offline = false
          requested.length = 0
          form = await openTracking()
        }
        if (label !== 'list') {
          const input = await waitFor(() => visible('.js-tasksearch-input[data-bs-toggle="dropdown"]', form))
          const key = (node, type, name, keyCode) => node.dispatchEvent(new KeyboardEvent(type, {
            key: name, keyCode, bubbles: true, cancelable: true,
          }))
          input.focus()
          fill('.js-tasksearch-input', 'Design review', form)
          key(input, 'keyup', 'w', 87)
          await waitFor(() => {
            key(input, 'keydown', 'ArrowDown', 40)
            const item = document.activeElement
            expect(item.dataset.label).to.equal(expectedTask)
            expect(item.querySelector('img')?.alt).to.equal('Wekan')
            expect(item.parentElement.querySelector('[data-label="' + otherTask + '"]')).to.equal(null)
          })
          key(document.activeElement, 'keydown', 'Enter', 13)
        } else {
          await waitFor(() => enabled('.js-show-task-select-popup', form)).then(button => button.click())
          const popup = await waitFor(() => visible('#taskSelectPopup.show'))
          await waitFor(() => {
            expect(requested, 'Wekan requests so far').not.to.have.length(0)
            expect(popup.querySelector('#wekan-tab'), 'configured list tab; number of mounted task modals: ' + document.querySelectorAll('#taskSelectPopup').length).not.to.equal(null)
            return enabled('#wekan-tab', popup)
          }).then(tab => tab.click())
          const expected = '[data-task="' + expectedTask + '"]'
          const other = '[data-task="' + otherTask + '"]'
          await waitFor(() => {
            const panel = visible('#wekan.active.show', popup)
            visible(expected, panel)
            visible(other, panel)
            expect(panel.textContent).to.contain('Review the draft')
          })
          fill('#taskSelectSearch', 'Design review', popup)
          visible('#taskSelectSearch', popup).dispatchEvent(new KeyboardEvent('keyup', { key: 'w', bubbles: true }))
          const match = await waitFor(() => {
            const panel = visible('#wekan.active.show', popup)
            expect(panel.querySelector(other)).to.equal(null)
            return enabled(expected, panel)
          })
          match.click()
          await waitFor(() => {
            expect(popup.classList.contains('show')).to.equal(false)
            expect(visible('.js-tasksearch-input', form).value).to.equal(expectedTask)
          })
        }
        expect([...new Set(requested)]).to.deep.equal([board + endpoint])
        expect(visible('.js-tasksearch-input', form).value).to.equal(expectedTask)
        fill('#hours', '1.25', form)
        enabled('.js-save', form).click()
        await waitFor(() => {
          expect(Timecards.findOne({ projectId, task: expectedTask })?.hours).to.equal(1.25)
          expect(visible('#hours', form).value).to.equal('')
          enabled('.js-save', form)
        })
        const laneTask = 'Pair review ' + suffix
        if (label === 'list') {
          const secondLaneTask = 'Draft checklist ' + suffix
          const delivery = board + 'swimlanes/delivery/cards'
          const planning = board + 'swimlanes/planning/cards'
          fixtures.set(delivery, [{ title: laneTask, description: 'Deliver the paired review' }])
          fixtures.set(planning, [{ title: secondLaneTask, description: 'Prepare the checklist' }])
          requested.length = 0
          await Meteor.callAsync('updateProject', {
            projectId,
            projectArray: [{ name: 'name', value: projectName }, { name: 'selectedWekanSwimlanes', value: ['delivery', 'planning'] }],
          })
          await waitFor(() => expect(Projects.findOne(projectId)?.selectedWekanSwimlanes)
            .to.deep.equal(['delivery', 'planning']))
          await waitFor(() => enabled('.js-show-task-select-popup', form)).then(button => button.click())
          const popup = await waitFor(() => visible('#taskSelectPopup.show'))
          fill('#taskSelectSearch', '', popup)
          visible('#taskSelectSearch', popup).dispatchEvent(new KeyboardEvent('keyup', { key: 'Backspace', bubbles: true }))
          const tabs = popup.querySelector('#wekan-tab')
          if (!tabs?.classList.contains('active')) {
            await waitFor(() => enabled('#wekan-tab', popup)).then(tab => tab.click())
          }
          const laneRow = await waitFor(() => {
            const panel = visible('#wekan.active.show', popup)
            visible('[data-task="' + secondLaneTask + '"]', panel)
            expect(panel.querySelector('[data-task="' + expectedTask + '"]')).to.equal(null)
            return enabled('[data-task="' + laneTask + '"]', panel)
          })
          expect([...new Set(requested)]).to.have.members([delivery, planning])
          laneRow.click()
          await waitFor(() => {
            expect(popup.classList.contains('show')).to.equal(false)
            expect(visible('.js-tasksearch-input', form).value).to.equal(laneTask)
          })
          fill('#hours', '0.75', form)
          enabled('.js-save', form).click()
          await waitFor(() => {
            expect(Timecards.findOne({ projectId, task: laneTask })?.hours).to.equal(0.75)
            expect(Timecards.findOne({ projectId, task: secondLaneTask })).to.equal(undefined)
            expect(visible('#hours', form).value).to.equal('')
            enabled('.js-save', form)
          })
        }
        FlowRouter.go('timecards', { projectId }, { activeTab: 'detailed-tab', period: 'all' })
        await waitFor(() => {
          const rows = [...visible('#datatable-container').querySelectorAll('.dt-scrollable .dt-row')]
            .map(row => [...row.querySelectorAll('.dt-cell__content')].map(cell => cell.textContent.trim()))
          const row = rows.find(cells => cells.includes(expectedTask))
          expect(row, 'selected card appears in the saved time report').to.be.an('array')
          expect(row.some(value => /^1[.,]250*$/.test(value))).to.equal(true)
          expect(rows.every(cells => !cells.includes(otherTask))).to.equal(true)
          if (label === 'list') {
            const laneRow = rows.find(cells => cells.includes(laneTask))
            expect(laneRow, 'selected swimlane card appears in the report').to.be.an('array')
            expect(laneRow.some(value => /^0[.,]750*$/.test(value))).to.equal(true)
          }
        })
      } finally {
        try {
          // A test project should not leave a remote integration configured for later cases.
          await Meteor.callAsync('updateProject', {
            projectId,
            projectArray: [
              { name: 'name', value: projectName },
              { name: 'wekanurl', value: '' },
              { name: 'selectedWekanList', value: [] },
              { name: 'selectedWekanSwimlanes', value: [] },
            ],
          })
          await waitFor(() => expect(Projects.findOne(projectId)?.wekanurl || '').to.equal(''))
        } finally {
          window.fetch = previousFetch
          document.removeEventListener('show.bs.toast', observeToast, true)
        }
      }
    })
  }
}
