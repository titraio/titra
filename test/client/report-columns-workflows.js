import { expect } from 'chai'
import { FlowRouter } from 'meteor/ostrio:flow-router-extra'
import { Meteor } from 'meteor/meteor'
import { Random } from 'meteor/random'
import CustomFields from '../../imports/api/customfields/customfields.js'
import Projects from '../../imports/api/projects/projects.js'
import Timecards from '../../imports/api/timecards/timecards.js'
import { getGlobalSetting, getUserTimeUnitVerbose } from '../../imports/utils/frontend_helpers.js'
import { t } from '../../imports/utils/i18n.js'
import { cleanupProjectFixture, createProject, enabled, fill, visible, waitFor } from './browser-helpers.js'

import { captureExport, worksheetRows } from './export-helpers.js'

const tableSelector = '#datatable-container'

function cells(row) {
  return [...row.querySelectorAll('.dt-cell__content')].map(cell => cell.textContent.trim())
}

function reportRows() {
  return [...visible(tableSelector).querySelectorAll('.dt-scrollable .dt-row')]
}

function rowFor(task) {
  const match = reportRows().find(row => cells(row).includes(task))
  expect(match, task).to.be.an.instanceof(HTMLElement)
  return match
}

function headers() {
  return [...visible(tableSelector).querySelectorAll('.dt-cell--header')]
    .map(cell => cell.querySelector('.dt-cell__content')?.textContent.trim())
}

function openReport(projectId, extra = {}) {
  FlowRouter.go('timecards', { projectId }, { activeTab: 'detailed-tab', period: 'all', ...extra })
}

function settings(values) {
  return Meteor.callAsync('updateGlobalSettings', Object.entries(values).map(([name, value]) => ({ name, value })))
}

async function applySettings(values) {
  await settings(values)
  await waitFor(() => {
    for (const [name, value] of Object.entries(values)) expect(getGlobalSetting(name), name).to.equal(value)
  })
}

export function extendedReportCases() {
  it('filters the detail report by month presets and exports the last day of the previous month', async function () {
    const suffix = Random.id()
    const projectId = await createProject('Month report ' + suffix)
    const anotherId = await createProject('Other month report ' + suffix)
    const now = new Date()
    const year = now.getUTCFullYear()
    const month = now.getUTCMonth()
    const cases = [
      { projectId, task: 'Previous month first ' + suffix, date: new Date(Date.UTC(year, month - 1, 1, 12)), hours: 2 },
      { projectId, task: 'Previous month last ' + suffix, date: new Date(Date.UTC(year, month, 0, 23, 50)), hours: 3.5 },
      { projectId, task: 'Current month first ' + suffix, date: new Date(Date.UTC(year, month, 1, 0, 5)), hours: 8 },
      { projectId: anotherId, task: 'Other project ' + suffix, date: new Date(Date.UTC(year, month, 0, 22)), hours: 9 },
    ]
    for (const item of cases) await Meteor.callAsync('insertTimeCard', { ...item, user: Meteor.userId() })
    const [first, last, current] = cases
    const assertRows = expected => waitFor(() => {
      const shown = reportRows().map(cells)
      expect(shown).to.have.length(expected.length)
      for (const { task } of expected) rowFor(task)
    })
    async function selectPeriod(value) {
      const field = visible('#period')
      field.value = value
      field.dispatchEvent(new Event('change', { bubbles: true }))
      await waitFor(() => expect(FlowRouter.getQueryParam('period')).to.equal(value))
    }
    openReport(projectId)
    await assertRows([first, last, current])
    await selectPeriod('lastMonth')
    await assertRows([first, last])
    const [columns, ...exported] = await worksheetRows(await captureExport('#detailed .js-export-xlsx',
      file => file.type === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'))
    const taskIndex = columns.indexOf(t('globals.task'))
    const hoursIndex = columns.indexOf(getUserTimeUnitVerbose())
    expect(exported.map(row => [row[taskIndex], Number(row[hoursIndex])])).to.have.deep.members([
      [first.task, first.hours],
      [last.task, last.hours],
    ])
    await selectPeriod('currentMonth')
    await assertRows([current])
    await selectPeriod('all')
    await assertRows([first, last, current])
  })

  it('keeps year and last-three-month presets consistent with the Excel export', async function () {
    const suffix = Random.id()
    const projectId = await createProject('Year and quarter report ' + suffix)
    const now = new Date()
    const year = now.getUTCFullYear()
    const month = now.getUTCMonth()
    const quarterStart = new Date(Date.UTC(year, month - 3, 1))
    const yearStart = new Date(Date.UTC(year, 0, 1))
    const entries = [
      { task: 'Last year end ' + suffix, date: new Date(yearStart.getTime() - 60000), hours: 2 },
      { task: 'Current year start ' + suffix, date: yearStart, hours: 3 },
      { task: 'Before rolling period ' + suffix, date: new Date(quarterStart.getTime() - 60000), hours: 4 },
      { task: 'Rolling period start ' + suffix, date: quarterStart, hours: 5 },
    ]
    for (const entry of entries) {
      await Meteor.callAsync('insertTimeCard', { ...entry, projectId, user: Meteor.userId() })
    }

    async function checkPeriod(value, expected) {
      const field = visible('#period')
      field.value = value
      field.dispatchEvent(new Event('change', { bubbles: true }))
      await waitFor(() => {
        expect(FlowRouter.getQueryParam('period')).to.equal(value)
        expect(reportRows()).to.have.length(expected.length)
        for (const { task } of expected) rowFor(task)
      })
      const [columns, ...exported] = await worksheetRows(await captureExport('#detailed .js-export-xlsx',
        file => file.type === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'))
      const taskIndex = columns.indexOf(t('globals.task'))
      const hoursIndex = columns.indexOf(getUserTimeUnitVerbose())
      expect(exported.map(row => [row[taskIndex], Number(row[hoursIndex])])).to.have.deep.members(
        expected.map(({ task, hours }) => [task, hours])
      )
    }

    openReport(projectId)
    await waitFor(() => expect(reportRows()).to.have.length(entries.length))
    await checkPeriod('lastYear', entries.filter(({ date }) => date.getUTCFullYear() === year - 1))
    await checkPeriod('currentYear', entries.filter(({ date }) => date.getUTCFullYear() === year))
    await checkPeriod('last3months', entries.filter(({ date }) => date >= quarterStart))
  })

  it('keeps reversed custom report dates in the editor for correction', async function () {
    const projectId = await createProject('Report date validation ' + Random.id())
    openReport(projectId)
    const period = await waitFor(() => visible('#period'))
    const modal = document.querySelector('.js-custom-period-modal')
    let shown = false
    modal.addEventListener('shown.bs.modal', () => { shown = true }, { once: true })
    period.value = 'custom'
    period.dispatchEvent(new Event('change', { bubbles: true }))
    await waitFor(() => expect(shown).to.equal(true))
    fill('#customStartDate', '2025-03-15', modal)
    fill('#customEndDate', '2025-03-10', modal)
    enabled('.js-save', modal).click()
    await waitFor(() => {
      expect(visible('#customStartDate', modal).classList.contains('is-invalid')).to.equal(true)
      expect(visible('#customEndDate', modal).classList.contains('is-invalid')).to.equal(true)
      expect(modal.classList.contains('show')).to.equal(true)
    })
    enabled('.btn-close', modal).click()
    await waitFor(() => expect(modal.getClientRects().length).to.equal(0))
    openReport(projectId)
    await waitFor(() => expect(visible('#period').value).to.equal('all'))
  })

  it('disables export for an empty project report and preserves punctuation in the Excel export', async function () {
    const name = 'Reporting symbols ' + Random.id()
    const projectId = await createProject(name)
    openReport(projectId)
    await waitFor(() => {
      expect(visible('#detailed .js-export-xlsx').disabled).to.equal(true)
      expect(visible('#detailed .js-export-csv').disabled).to.equal(true)
      expect(reportRows()).to.have.length(0)
    })
    const task = 'Review, "approval" & Übergabe'
    await Meteor.callAsync('insertTimeCard', {
      projectId, task, hours: 2.25, date: new Date('2025-03-10T12:00:00Z'), user: Meteor.userId(),
    })
    await waitFor(() => {
      enabled('#detailed .js-export-xlsx')
      enabled('#detailed .js-export-csv')
      expect(reportRows()).to.have.length(1)
    })
    const workbook = await worksheetRows(await captureExport('#detailed .js-export-xlsx', file =>
      file.type === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'))
    expect(workbook).to.have.length(2)
    const [columns, entry] = workbook
    expect(entry[columns.indexOf(t('globals.project'))]).to.equal(name)
    expect(entry[columns.indexOf(t('globals.date'))]).to.equal('10.03.2025')
    expect(entry[columns.indexOf(t('globals.task'))]).to.equal(task)
    expect(entry[columns.indexOf(getUserTimeUnitVerbose())]).to.equal('2.25')
  })

  it('includes optional columns in the report, CSV and worksheet, preserving billed rows', async function () {
    expect(Meteor.isAppTest).to.equal(true)
    expect(location.origin).to.equal('http://127.0.0.1:3110')
    const config = {
      showResourceInDetails: true, showCustomerInDetails: true, showCustomFieldsInDetails: true,
      showNameOfCustomFieldInDetails: false, useStartTime: true, showRateInDetails: true, useState: true,
    }
    const previous = Object.fromEntries(Object.keys(config).map(key => [key, getGlobalSetting(key)]))
    const projectField = 'Reference' + Random.id()
    const timeField = 'Activity' + Random.id()
    const subscriptions = []
    const fields = []
    const projectName = 'Export detail ' + Random.id()
    const customer = 'Test customer'
    const fresh = 'Fixture new ' + Random.id()
    const billed = 'Fixture billed ' + Random.id()
    const person = Meteor.user().profile.name
    try {
      await applySettings(config)
      for (const [classname, name, desc] of [
        ['project', projectField, 'Client reference'], ['time_entry', timeField, 'Activity code'],
      ]) {
        await Meteor.callAsync('addCustomField', { classname, name, desc, type: 'text' })
        subscriptions.push(Meteor.subscribe('customfieldsForClass', { classname }))
        fields.push(await waitFor(() => {
          const field = CustomFields.findOne({ name })
          expect(field?._id).to.be.a('string')
          return field._id
        }))
      }
      const projectId = await createProject(projectName)
      const form = visible('#editProjectForm')
      await Meteor.callAsync('updateProject', {
        projectId, projectArray: Object.entries({
          name: projectName, customer, rate: '85', [projectField]: 'PO-25',
        }).map(([name, value]) => ({ name, value })),
      })
      await waitFor(() => expect(Projects.findOne(projectId)?.[projectField]).to.equal('PO-25'))
      expect(visible('#name', form).value).to.equal(projectName)
      for (const [task, date, rate, code] of [
        [fresh, '2025-03-10T09:15:00Z', 90.5, 'DES-42'], [billed, '2025-03-11T09:15:00Z', undefined, 'INT-5'],
      ]) {
        await Meteor.callAsync('insertTimeCard', {
          projectId, task, hours: 1.5, date: new Date(date), user: Meteor.userId(),
          taskRate: rate, customfields: { [timeField]: code },
        })
      }
      openReport(projectId)
      const record = await waitFor(() => {
        rowFor(fresh)
        rowFor(billed)
        return Timecards.findOne({ projectId, task: billed })
      })
      await Meteor.callAsync('setTimeEntriesState', { timeEntries: [record._id], state: 'billed' })
      await waitFor(() => {
        expect(headers()).to.include.members([
          t('globals.resource'), 'Activity code', 'Client reference', t('globals.customer'),
          t('details.startTime'), t('details.endTime'), t('project.rate'),
        ])
        expect(cells(rowFor(fresh))).to.include.members(
          [person, 'DES-42', 'PO-25', customer, '09:15', '10:45', t('details.new')],
        )
        expect(cells(rowFor(fresh)).some(value => /^90[.,]50*$/.test(value))).to.equal(true)
        expect(cells(rowFor(billed))).to.include(t('details.billed'))
        expect(cells(rowFor(billed)).some(value => /^85(?:[.,]0+)?$/.test(value))).to.equal(true)
      })
      await applySettings({ showNameOfCustomFieldInDetails: true })
      await waitFor(() => expect(headers()).to.include.members([timeField, projectField]))

      const columns = [
        t('globals.project'), t('globals.date'), t('globals.task'), t('globals.resource'), timeField,
        projectField, t('globals.customer'), t('details.state'), t('details.startTime'),
        t('details.endTime'), getUserTimeUnitVerbose(), t('project.rate'),
      ]
      const csv = await captureExport('#detailed .js-export-csv', file => file.type.startsWith('text/csv'))
      const csvRows = (await csv.text()).replace(/^\uFEFF/, '').trim().split(/\r?\n/).map(line => line.split(','))
      expect(csvRows[0]).to.deep.equal(columns)
      expect(csvRows.find(row => row.includes(fresh))).to.deep.equal([
        projectName, '10.03.2025', fresh, person, 'DES-42', 'PO-25', customer,
        t('details.new'), '09:15', '10:45', '1.5', '90.5',
      ])
      expect(csvRows.find(row => row.includes(billed))[7]).to.equal(t('details.billed'))
      await waitFor(() => {
        expect(Timecards.findOne({ projectId, task: fresh }).state).to.equal('exported')
        expect(Timecards.findOne(record._id).state).to.equal('billed')
      })

      const book = await captureExport('#detailed .js-export-xlsx', file => file.type === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      const workbook = await worksheetRows(book)
      expect(workbook[0]).to.deep.equal(columns)
      expect(workbook.find(row => row.includes(fresh))).to.deep.equal([
        projectName, '10.03.2025', fresh, person, 'DES-42', 'PO-25', customer,
        t('details.exported'), '09:15', '10:45', '1.5', '90.5',
      ])
      expect(workbook.find(row => row.includes(billed))[7]).to.equal(t('details.billed'))
    } finally {
      FlowRouter.go('profile')
      await waitFor(() => visible('#avatarColor'))
      for (const _id of fields) await Meteor.callAsync('removeCustomField', { _id })
      subscriptions.forEach(sub => sub.stop())
      await applySettings(previous)
    }
  })

  it('exports booking status and start and end times without exposing the configured rate', async function () {
    const suffix = Random.id()
    const projectName = 'Export without rate ' + suffix
    const projectId = await createProject(projectName)
    const task = 'Customer delivery ' + suffix
    const config = { useState: true, useStartTime: true, showRateInDetails: false }
    const previous = Object.fromEntries(Object.keys(config).map(key => [key, getGlobalSetting(key)]))
    const times = ['13:15', '14:45']
    try {
      await applySettings(config)
      await Meteor.callAsync('insertTimeCard', {
        projectId, task, hours: 1.5, date: new Date('2025-03-10T13:15:00Z'),
        user: Meteor.userId(), taskRate: 187.25,
      })
      openReport(projectId)
      await waitFor(() => {
        expect(headers()).to.include.members([t('details.state'), t('details.startTime'), t('details.endTime')])
        expect(headers()).not.to.include(t('project.rate'))
        expect(cells(rowFor(task))).to.include.members([t('details.new'), ...times])
      })
      const assertExport = (columns, rows, status) => {
        const row = rows.find(values => values.includes(task))
        expect(row).to.be.an('array')
        expect(columns).not.to.include(t('project.rate'))
        expect(row).not.to.include('187.25')
        expect([
          row[columns.indexOf(t('details.state'))],
          row[columns.indexOf(t('details.startTime'))],
          row[columns.indexOf(t('details.endTime'))],
          Number(row[columns.indexOf(getUserTimeUnitVerbose())]),
        ]).to.deep.equal([status, ...times, 1.5])
      }
      const csv = await captureExport('#detailed .js-export-csv', file => file.type.startsWith('text/csv'))
      const [columns, ...rows] = (await csv.text()).replace(/^\uFEFF/, '').trim().split(/\r?\n/).map(line => line.split(','))
      assertExport(columns, rows, t('details.new'))
      await waitFor(() => expect(cells(rowFor(task))).to.include(t('details.exported')))
      const xlsx = await captureExport('#detailed .js-export-xlsx',
        file => file.type === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      const [sheetColumns, ...sheetRows] = await worksheetRows(xlsx)
      expect(sheetColumns).to.deep.equal(columns)
      assertExport(sheetColumns, sheetRows, t('details.exported'))
    } finally {
      await applySettings(previous)
    }
  })

  it('uses the booking rate before the person rate and project default in the detail report and Excel', async function () {
    const suffix = Random.id()
    const previous = getGlobalSetting('showRateInDetails')
    const projectId = await createProject('Rate precedence ' + suffix)
    const userId = Meteor.userId()
    const ordinary = 'Use person rate ' + suffix
    const override = 'Use booking rate ' + suffix
    try {
      fill('#rate', '75', visible('#editProjectForm'))
      enabled('#save', visible('#editProjectForm')).click()
      await waitFor(() => expect(Number(Projects.findOne(projectId)?.rate)).to.equal(75))
      await applySettings({ showRateInDetails: true })
      await Meteor.callAsync('setRateForUser', { projectId, userId, rate: 100 })
      await waitFor(() => expect(Projects.findOne(projectId)?.rates?.[userId]).to.equal(100))
      const base = { projectId, user: userId, hours: 2, date: new Date('2025-03-10T12:00:00Z') }
      await Meteor.callAsync('insertTimeCard', { ...base, task: ordinary })
      await Meteor.callAsync('insertTimeCard', { ...base, task: override, taskRate: 125 })
      openReport(projectId)

      const verify = async (defaultRate) => {
        await waitFor(() => {
          const rateColumn = headers().indexOf(t('project.rate'))
          expect(rateColumn).to.be.greaterThan(-1)
          expect(Number(cells(rowFor(ordinary))[rateColumn])).to.equal(defaultRate)
          expect(Number(cells(rowFor(override))[rateColumn])).to.equal(125)
        })
        const [columns, ...rows] = await worksheetRows(await captureExport('#detailed .js-export-xlsx',
          file => file.type === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'))
        const taskIndex = columns.indexOf(t('globals.task'))
        const rateIndex = columns.indexOf(t('project.rate'))
        expect(rateIndex).to.be.greaterThan(-1)
        expect(rows.map(row => [row[taskIndex], Number(row[rateIndex])])).to.have.deep.members([
          [ordinary, defaultRate], [override, 125],
        ])
      }
      await verify(100)
      await Meteor.callAsync('setRateForUser', { projectId, userId, rate: 0 })
      await waitFor(() => expect(Projects.findOne(projectId)?.rates?.[userId]).to.equal(undefined))
      openReport(projectId)
      await verify(75)
    } finally {
      await applySettings({ showRateInDetails: previous })
      await cleanupProjectFixture(projectId)
    }
  })

  it('marks only new rows matching the Excel export without overwriting existing statuses', async function () {
    const suffix = Random.id()
    const projectId = await createProject('Scoped Excel ' + suffix)
    const previous = getGlobalSetting('useState')
    const tasks = {
      fresh: 'Selected new ' + suffix,
      billed: 'Selected billed ' + suffix,
      nonBillable: 'Selected nonbillable ' + suffix,
      excluded: 'Different task ' + suffix,
    }
    const selector = key => ({ projectId, task: tasks[key] })
    try {
      await applySettings({ useState: true })
      const date = new Date('2025-03-10T12:00:00Z')
      for (const [key, task] of Object.entries(tasks)) {
        await Meteor.callAsync('insertTimeCard', { projectId, task, hours: key === 'fresh' ? 1.25 : 2, date, user: Meteor.userId() })
      }
      openReport(projectId)
      await waitFor(() => {
        for (const task of Object.values(tasks)) rowFor(task)
      })
      for (const [key, state] of [['billed', 'billed'], ['nonBillable', 'notBillable']]) {
        await Meteor.callAsync('setTimeEntriesState', { timeEntries: [Timecards.findOne(selector(key))._id], state })
      }
      fill('#detailed .js-search', 'Selected')
      await waitFor(() => {
        expect(reportRows()).to.have.length(3)
        expect(cells(rowFor(tasks.fresh))).to.include(t('details.new'))
        expect(cells(rowFor(tasks.billed))).to.include(t('details.billed'))
        expect(cells(rowFor(tasks.nonBillable))).to.include(t('details.notBillable'))
      })
      const [columns, ...rows] = await worksheetRows(await captureExport('#detailed .js-export-xlsx',
        file => file.type === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'))
      const taskIndex = columns.indexOf(t('globals.task'))
      const stateIndex = columns.indexOf(t('details.state'))
      const hoursIndex = columns.indexOf(getUserTimeUnitVerbose())
      expect(rows.map(row => [row[taskIndex], row[stateIndex], Number(row[hoursIndex])])).to.have.deep.members([
        [tasks.fresh, t('details.new'), 1.25],
        [tasks.billed, t('details.billed'), 2],
        [tasks.nonBillable, t('details.notBillable'), 2],
      ])
      await waitFor(() => expect(cells(rowFor(tasks.fresh))).to.include(t('details.exported')))
      fill('#detailed .js-search', '')
      await waitFor(() => {
        expect(reportRows()).to.have.length(4)
        expect(cells(rowFor(tasks.fresh))).to.include(t('details.exported'))
        expect(cells(rowFor(tasks.billed))).to.include(t('details.billed'))
        expect(cells(rowFor(tasks.nonBillable))).to.include(t('details.notBillable'))
        expect(cells(rowFor(tasks.excluded))).to.include(t('details.new'))
      })
    } finally {
      await applySettings({ useState: previous })
    }
  })

  for (const format of ['Excel', 'CSV']) {
    it('keeps the ' + format + ' file intact when marking exported bookings fails and can repeat the export', async function () {
      const suffix = Random.id()
      const previous = getGlobalSetting('useState')
      const projectId = await createProject('Export retry ' + suffix)
      const task = 'Exported work ' + suffix
      const untouched = 'Different work ' + suffix
      const call = Meteor.call
      const requests = []
      let bookingId
      let responseDelivered = false
      try {
        await applySettings({ useState: true })
        const date = new Date('2025-03-10T00:00:00Z')
        for (const [name, hours] of [[task, 2.25], [untouched, 3.5]]) {
          await Meteor.callAsync('insertTimeCard', { projectId, task: name, date, hours, user: Meteor.userId() })
        }
        openReport(projectId)
        bookingId = await waitFor(() => {
          rowFor(task)
          rowFor(untouched)
          const id = Timecards.findOne({ projectId, task })?._id
          expect(id).to.be.a('string')
          return id
        })
        fill('#detailed .js-search', 'Exported work ' + suffix)
        await waitFor(() => {
          expect(reportRows()).to.have.length(1)
          expect(cells(rowFor(task))).to.include(t('details.new'))
        })

        Meteor.call = function failFirstExportStatusWrite(method, ...args) {
          if (method === 'setTimeEntriesState' && args[0]?.state === 'exported') {
            requests.push(structuredClone(args[0]))
            if (requests.length === 1) {
              queueMicrotask(() => {
                args.at(-1)(new Meteor.Error('local-export-state-fixture', 'Simulated export status failure'))
                responseDelivered = true
              })
              return
            }
          }
          return call.call(this, method, ...args)
        }
        const exportRows = async () => {
          const isCsv = format === 'CSV'
          const file = await captureExport('#detailed .js-export-' + (isCsv ? 'csv' : 'xlsx'),
            blob => isCsv ? blob.type.startsWith('text/csv')
              : blob.type === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
          const [columns, ...rows] = isCsv
            ? (await file.text()).replace(/^\uFEFF/, '').trim().split(/\r?\n/).map(line => line.split(','))
            : await worksheetRows(file)
          expect(rows.map(row => [
            row[columns.indexOf(t('globals.task'))],
            row[columns.indexOf(t('details.state'))],
            Number(row[columns.indexOf(getUserTimeUnitVerbose())]),
          ])).to.deep.equal([[task, t('details.new'), 2.25]])
        }
        await exportRows()
        await waitFor(() => expect(responseDelivered).to.equal(true))
        expect(requests).to.deep.equal([{ timeEntries: [bookingId], state: 'exported' }])
        expect(cells(rowFor(task))).to.include(t('details.new'))
        await exportRows()
        await waitFor(() => {
          expect(requests).to.deep.equal(Array.from({ length: 2 }, () => ({ timeEntries: [bookingId], state: 'exported' })))
          expect(Timecards.findOne(bookingId)?.state).to.equal('exported')
          expect(cells(rowFor(task))).to.include(t('details.exported'))
        })
        fill('#detailed .js-search', '')
        await waitFor(() => {
          expect(reportRows()).to.have.length(2)
          expect(cells(rowFor(untouched))).to.include(t('details.new'))
        })
      } finally {
        Meteor.call = call
        FlowRouter.go('profile')
        await waitFor(() => visible('#avatarColor'))
        await cleanupProjectFixture(projectId)
        await applySettings({ useState: previous })
      }
    })
  }

  it('exports only matching report rows to CSV and retains their prior billing states', async function () {
    const suffix = Random.id()
    const projectId = await createProject('Scoped CSV ' + suffix)
    const previous = Object.fromEntries(['useState', 'useStartTime', 'showRateInDetails'].map(name => [name, getGlobalSetting(name)]))
    const [fresh, billed, excluded] = ['Included fresh ', 'Included billed ', 'Excluded '].map(label => label + suffix)
    try {
      await applySettings({ useState: true, useStartTime: false, showRateInDetails: false })
      for (const [task, hours] of [[fresh, 1.25], [billed, 2.5], [excluded, 4]]) {
        await Meteor.callAsync('insertTimeCard', {
          projectId, task, hours, user: Meteor.userId(), date: new Date('2025-03-10T00:00:00Z'),
        })
      }
      openReport(projectId)
      const billedId = await waitFor(() => {
        const card = Timecards.findOne({ projectId, task: billed })
        expect(card?._id).to.be.a('string')
        return card._id
      })
      await Meteor.callAsync('setTimeEntriesState', { timeEntries: [billedId], state: 'billed' })
      fill('#detailed .js-search', 'Included')
      await waitFor(() => {
        expect(reportRows()).to.have.length(2)
        expect(cells(rowFor(fresh))).to.include(t('details.new'))
        expect(cells(rowFor(billed))).to.include(t('details.billed'))
      })
      const csv = await captureExport('#detailed .js-export-csv', file => file.type.startsWith('text/csv'))
      const [columns, ...rows] = (await csv.text()).replace(/^\uFEFF/, '').trim().split(/\r?\n/).map(line => line.split(','))
      const taskIndex = columns.indexOf(t('globals.task'))
      const statusIndex = columns.indexOf(t('details.state'))
      const hoursIndex = columns.indexOf(getUserTimeUnitVerbose())
      expect(rows.map(row => [row[taskIndex], row[statusIndex], Number(row[hoursIndex])])).to.have.deep.members([
        [fresh, t('details.new'), 1.25],
        [billed, t('details.billed'), 2.5],
      ])
      await waitFor(() => expect(cells(rowFor(fresh))).to.include(t('details.exported')))
      fill('#detailed .js-search', '')
      await waitFor(() => {
        expect(reportRows()).to.have.length(3)
        expect(cells(rowFor(billed))).to.include(t('details.billed'))
        expect(cells(rowFor(excluded))).to.include(t('details.new'))
      })
    } finally {
      await applySettings(previous)
    }
  })

  it('edits an individual report state and can cancel a subsequent edit', async function () {
    const projectId = await createProject('Inline status ' + Random.id())
    const task = 'Status fixture ' + Random.id()
    await Meteor.callAsync('insertTimeCard', {
      projectId, task, hours: 1, date: new Date('2025-03-12T00:00:00Z'), user: Meteor.userId(),
    })
    openReport(projectId)
    await waitFor(() => rowFor(task))
    function selectState() {
      const row = rowFor(task)
      const icon = row.querySelector('.js-edit-state')
      expect(icon).to.be.an.instanceof(Element)
      icon.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
      return waitFor(() => visible('.js-state-select', rowFor(task)))
    }
    function key(select, name, keyCode) {
      select.dispatchEvent(new KeyboardEvent('keydown', { key: name, keyCode, bubbles: true, cancelable: true }))
    }
    let editing = await selectState()
    expect(editing.value).to.equal('new')
    editing.value = 'notBillable'
    key(editing, 'Enter', 13)
    await waitFor(() => {
      expect(Timecards.findOne({ projectId, task }).state).to.equal('notBillable')
      expect(cells(rowFor(task))).to.include(t('details.notBillable'))
    })
    editing = await selectState()
    expect(editing.value).to.equal('notBillable')
    editing.value = 'billed'
    key(editing, 'Escape', 27)
    await waitFor(() => {
      expect(rowFor(task).querySelector('.dt-cell--editing')).to.equal(null)
      expect(Timecards.findOne({ projectId, task }).state).to.equal('notBillable')
    })

    const savedCard = Timecards.findOne({ projectId, task })
    const call = Meteor.call
    const attempts = []
    let refused = false
    Meteor.call = function rejectFirstInlineState(method, ...args) {
      if (method === 'setTimeEntriesState' && args[0]?.state === 'billed'
        && args[0]?.timeEntries?.includes(savedCard._id)) {
        attempts.push([...args[0].timeEntries])
        if (attempts.length === 1) {
          queueMicrotask(() => {
            args.at(-1)(new Meteor.Error('local-inline-state-fixture', 'Simulated inline state update failure'))
            refused = true
          })
          return
        }
      }
      return call.call(this, method, ...args)
    }
    try {
      editing = await selectState()
      editing.value = 'billed'
      key(editing, 'Enter', 13)
      await waitFor(() => expect(refused).to.equal(true))
      expect(Timecards.findOne(savedCard._id).state).to.equal('notBillable')

      // Refresh through ordinary report filtering so the cell reads the saved state.
      fill('#detailed .js-search', 'No matching status fixture ' + Random.id())
      await waitFor(() => expect(reportRows()).to.have.length(0))
      fill('#detailed .js-search', '')
      await waitFor(() => expect(cells(rowFor(task))).to.include(t('details.notBillable')))
      editing = await selectState()
      expect(editing.value).to.equal('notBillable')
      editing.value = 'billed'
      key(editing, 'Enter', 13)
      await waitFor(() => {
        expect(Timecards.findOne(savedCard._id).state).to.equal('billed')
        expect(cells(rowFor(task))).to.include(t('details.billed'))
      })
      expect(attempts).to.deep.equal([[savedCard._id], [savedCard._id]])
      expect(Timecards.find({ projectId, task }).count()).to.equal(1)
    } finally {
      Meteor.call = call
    }
  })

  it('keeps all detailed report rows when the task column is widened', async function () {
    const projectId = await createProject('Report limits ' + Random.id())
    for (let day = 10; day <= 20; day += 1) {
      await Meteor.callAsync('insertTimeCard', {
        projectId, task: 'Report row ' + day, hours: 1, user: Meteor.userId(),
        date: new Date('2025-03-' + day + 'T00:00:00Z'),
      })
    }
    openReport(projectId, { limit: '10' })
    const limit = await waitFor(() => {
      expect(reportRows()).to.have.length(10)
      return enabled('#detailed #limitpicker')
    })
    expect(limit.value).to.equal('10')
    limit.value = '-1'
    limit.dispatchEvent(new Event('change', { bubbles: true }))
    await waitFor(() => {
      expect(FlowRouter.getQueryParam('limit')).to.equal('-1')
      expect(reportRows()).to.have.length(11)
      rowFor('Report row 10')
      rowFor('Report row 20')
    })

    const header = [...visible(tableSelector).querySelectorAll('.dt-cell--header')]
      .find(cell => cell.querySelector('.dt-cell__content')?.textContent.trim() === t('globals.task'))
    expect(header).to.be.an.instanceof(HTMLElement)
    const content = visible('.dt-cell__content', header)
    const handle = header.querySelector('.dt-cell__resize-handle')
    expect(handle).to.be.an.instanceof(HTMLElement)
    const originalWidth = content.getBoundingClientRect().width
    const startX = Math.floor(handle.getBoundingClientRect().left)
    const pointer = (type, x, buttons) => new MouseEvent(type, {
      bubbles: true, clientX: x, button: 0, buttons, view: window,
    })
    handle.dispatchEvent(pointer('mousedown', startX, 1))
    try {
      document.body.dispatchEvent(pointer('mousemove', startX + 64, 1))
    } finally {
      content.dispatchEvent(pointer('mouseup', startX + 64, 0))
    }
    await waitFor(() => {
      expect(document.body.classList.contains('dt-resize')).to.equal(false)
      expect(content.getBoundingClientRect().width).to.be.greaterThan(originalWidth + 32)
      const scrollable = visible('.dt-scrollable', visible(tableSelector))
      const last = scrollable.querySelector('.dt-row.vrow:last-of-type')
      expect(last, 'last rendered report row').to.be.an.instanceof(HTMLElement)
      const expectedHeight = parseInt(last.style.top, 10) + 40
      expect(expectedHeight).to.be.greaterThan(40)
      expect(parseFloat(scrollable.style.height), 'resized table contains the last rendered row').to.equal(expectedHeight)
      expect(reportRows()).to.have.length(11)
      rowFor('Report row 10')
      rowFor('Report row 20')
    })
    const [columns, ...exported] = await worksheetRows(await captureExport('#detailed .js-export-xlsx',
      file => file.type === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'))
    const taskIndex = columns.indexOf(t('globals.task'))
    expect(exported.map(row => row[taskIndex])).to.have.members(
      Array.from({ length: 11 }, (_, i) => 'Report row ' + (10 + i)),
    )
  })
}
