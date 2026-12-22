import { Meteor } from 'meteor/meteor'
import { Template } from 'meteor/templating'
import { ReactiveVar } from 'meteor/reactive-var'
import { Tracker } from 'meteor/tracker'
import dayjs from 'dayjs'
import utc from 'dayjs/plugin/utc'
import customParseFormat from 'dayjs/plugin/customParseFormat'
import { FlowRouter } from 'meteor/ostrio:flow-router-extra'
import './timetracker.html'
import { getGlobalSetting, getUserSetting, showErrorToast, showToast } from '../../../../utils/frontend_helpers'
import { t } from '../../../../utils/i18n'
import { dateFromLocalStartTime } from '../../../../utils/timeentrydate.js'
import Projects from '../../../../api/projects/projects'

dayjs.extend(utc)
dayjs.extend(customParseFormat)

function setRecordingIndicator(recording) {
  if (recording && !document.title.includes('🔴')) {
    document.title = `${document.title} 🔴`
  } else if (!recording) {
    document.title = document.title.replace(' 🔴', '')
  }
  if (getGlobalSetting('customLogo')) return
  for (const link of document.querySelectorAll("link[rel='icon'], link[rel='shortcut icon']")) {
    const size = link.getAttribute('sizes')
    const suffix = size === '32x32' ? '-32x32.png' : size === '16x16' ? '-16x16.png' : '.ico'
    const path = `favicons/favicon${recording ? '-record' : ''}${suffix}`
    if (!link.href.endsWith(path)) link.href = path
  }
}

function displayDuration(timestamp, end) {
  const seconds = Math.max(0, Math.floor(((end || new Date()) - timestamp) / 1000))
  const pad = (value) => String(value).padStart(2, '0')
  return `${pad(Math.floor(seconds / 3600))}:${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}`
}

Template.timetracker.onCreated(function createTimeTracker() {
  this.timer = new ReactiveVar(null)
  this.end = new ReactiveVar(null)
  this.display = new ReactiveVar('00:00:00')
  this.pending = new ReactiveVar(false)
  this.autorun(() => {
    const storedTimer = getUserSetting('timer') || null
    const storedEnd = getUserSetting('timer_end') || null
    this.timer.set(storedTimer)
    this.end.set(storedEnd)
    if (this.intervalHandle) {
      Meteor.clearInterval(this.intervalHandle)
      this.intervalHandle = undefined
    }
    const running = Boolean(storedTimer && !storedEnd)
    setRecordingIndicator(running)
    if (storedTimer) {
      this.display.set(displayDuration(storedTimer, storedEnd))
      if (running) {
        this.intervalHandle = Meteor.setInterval(() => {
          this.display.set(displayDuration(storedTimer))
        }, 1000)
      }
    } else {
      this.display.set('00:00:00')
    }
  })
})

Template.timetracker.events({
  'click .js-stop': (event, templateInstance) => {
    event.preventDefault()
    if (FlowRouter.getRouteName() !== 'tracktime') {
      FlowRouter.go('tracktime')
      return
    }
    if (templateInstance.pending.get() || getUserSetting('timer_booking_id')) return
    const form = $(event.currentTarget).closest('form')
    if (!form.length) return
    templateInstance.pending.set(true)
    Meteor.call('setTimer', { expectedTimestamp: templateInstance.timer.get() }, (error, stopped) => {
      templateInstance.pending.set(false)
      if (error || !stopped) {
        showErrorToast(t('tracktime.timer_unavailable'))
        return
      }
      if (stopped.booked) {
        showToast(t('notifications.time_entry_saved'))
        return
      }
      const restore = () => {
        if (stopped.entryDay) form.find('.js-date').val(dayjs.utc(stopped.entryDay, 'YYYY-MM-DD').format(getGlobalSetting('dateformatVerbose')))
        if (Number.isFinite(stopped.taskRate) && getGlobalSetting('allowIndividualTaskRates')) form.find('#taskRate').val(stopped.taskRate)
        const minutes = Math.floor(stopped.duration / 60000)
        if (getUserSetting('timeunit') === 'm') {
          form.find('#hours').val(Math.round(stopped.duration / 60000).toString())
        } else {
          form.find('#hours').val((minutes / 60).toFixed(getUserSetting('precision'))).trigger('change')
        }
        if (stopped.project) {
          const input = form.find('.js-target-project')
          const project = Projects.findOne({ _id: stopped.project })
          if (project && !project.archived) {
            input.attr('data-value', stopped.project).val(project.name).trigger('change')
          } else {
            // A deleted or inaccessible project must not silently become the currently selected project.
            input.removeAttr('data-value').val('').addClass('is-invalid')
          }
        }
        if (stopped.task) form.find('.js-tasksearch-input').val(stopped.task)
        if (getGlobalSetting('useStartTime') && stopped.entryStartTime) {
          form.find('#startTime').val(stopped.entryStartTime)
        }
        for (const customField of stopped.customFields || []) {
          const input = form.find('.js-customfield').filter((_, element) => element.id === customField.name)
          if (input.length) input.val(customField.value)
        }
      }
      const currentDay = dayjs.utc(form.find('.js-date').val(), getGlobalSetting('dateformatVerbose')).format('YYYY-MM-DD')
      if (stopped.entryDay && stopped.entryDay !== currentDay) {
        FlowRouter.setQueryParams({ date: stopped.entryDay })
        Tracker.afterFlush(restore)
      } else {
        restore()
      }
    })
  },
  'click .js-start': (event, templateInstance) => {
    event.preventDefault()
    if (templateInstance.pending.get()) return
    const form = $(event.currentTarget).closest('form')
    if (!form.length) return
    templateInstance.pending.set(true)
    templateInstance.$('[data-bs-toggle="tooltip"]').tooltip('hide')
    // Snapshot the same form values that a manual entry uses, before the timer starts.
    const customFields = form.find('.js-customfield').toArray().map(input => ({ name: input.id, value: $(input).val() }))
    const startTime = form.find('#startTime').val()
    const dateInput = form.find('.js-date').val()
    const dateFormat = getGlobalSetting('dateformatVerbose')
    const localDate = dayjs(dateInput).toDate()
    let date = dateInput && dayjs.utc(dateInput, dateFormat).isValid()
      ? dayjs.utc(dateInput, dateFormat).toDate()
      : dateInput ? dayjs.utc(`${localDate.getFullYear()}-${localDate.getMonth() + 1}-${localDate.getDate()}`).toDate() : undefined
    const entryDay = date && Number.isFinite(date.getTime()) ? dayjs.utc(date).format('YYYY-MM-DD') : undefined
    if (entryDay && getGlobalSetting('useStartTime') && startTime) {
      date = dateFromLocalStartTime(entryDay, startTime)
    }
    const rate = getGlobalSetting('allowIndividualTaskRates') && form.find('#taskRate').val() ? Number(form.find('#taskRate').val()) : undefined
    Meteor.call('setTimer', {
      timestamp: new Date(),
      project: form.find('.js-target-project').get(0)?.getAttribute('data-value'),
      task: form.find('.js-tasksearch-input').val(),
      startTime,
      customFields,
      entryDate: entryDay && date && Number.isFinite(date.getTime()) ? date : undefined,
      entryDay,
      taskRate: Number.isFinite(rate) ? rate : undefined,
    }, (error) => {
      templateInstance.pending.set(false)
      if (error) showErrorToast(t('tracktime.timer_unavailable'))
    })
  },
})

Template.timetracker.helpers({
  timerIsRunning: () => Template.instance().timer.get(),
  timerAutoStopped: () => Template.instance().end.get(),
  timerStartedAt: () => dayjs(Template.instance().timer.get()).format(`${getGlobalSetting('dateformatVerbose') || 'YYYY-MM-DD'} HH:mm`),
  timerDisplay: () => Template.instance().display.get(),
  timerBooking: () => Boolean(getUserSetting('timer_booking_id')),
  timerPending: () => (Template.instance().pending.get() || getUserSetting('timer_booking_id') ? { disabled: true } : {}),
  isWidget: () => FlowRouter.getRouteName() !== 'tracktime',
})

Template.timetracker.onDestroyed(function timetrackerDestroyed() {
  Meteor.clearInterval(this.intervalHandle)
})
