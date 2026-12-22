import { Meteor } from 'meteor/meteor'
import { Template } from 'meteor/templating'
import { ReactiveVar } from 'meteor/reactive-var'
import dayjs from 'dayjs'
import { FlowRouter } from 'meteor/ostrio:flow-router-extra'
import './timetracker.html'
import { getGlobalSetting, getUserSetting, showErrorToast } from '../../../../utils/frontend_helpers'
import { t } from '../../../../utils/i18n'
import CustomFields from '../../../../api/customfields/customfields'
import Projects from '../../../../api/projects/projects'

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
  this.subscribe('customfieldsForClass', { classname: 'time_entry' })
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
    if (templateInstance.pending.get()) return
    templateInstance.pending.set(true)
    Meteor.call('setTimer', { expectedTimestamp: templateInstance.timer.get() }, (error, stopped) => {
      templateInstance.pending.set(false)
      if (error || !stopped) {
        showErrorToast(t('tracktime.timer_unavailable'))
        return
      }
      const minutes = Math.floor(stopped.duration / 60000)
      if (getUserSetting('timeunit') === 'm') {
        $('#hours').val(Math.round(stopped.duration / 60000).toString())
      } else {
        $('#hours').val((minutes / 60).toFixed(getUserSetting('precision'))).trigger('change')
      }
      if (stopped.project) {
        const input = $('.js-target-project')
        const project = Projects.findOne({ _id: stopped.project })
        if (project && !project.archived) {
          input.attr('data-value', stopped.project).val(project.name).trigger('change')
        } else {
          // A deleted or inaccessible project must not silently become the currently selected project.
          input.removeAttr('data-value').val('').addClass('is-invalid')
        }
      }
      if (stopped.task) $('.js-tasksearch-input').val(stopped.task)
      if (getGlobalSetting('useStartTime') && stopped.entryStartTime) {
        $('#startTime').val(stopped.entryStartTime)
      }
      for (const customField of stopped.customFields || []) {
        const input = document.getElementById(customField.name)
        if (input) $(input).val(customField.value)
      }
    })
  },
  'click .js-start': (event, templateInstance) => {
    event.preventDefault()
    if (templateInstance.pending.get()) return
    templateInstance.pending.set(true)
    templateInstance.$('[data-bs-toggle="tooltip"]').tooltip('hide')
    const customFields = CustomFields.find().fetch().map((field) => ({
      name: field.name,
      value: document.getElementById(field.name)?.value,
    }))
    Meteor.call('setTimer', {
      timestamp: new Date(),
      project: $('.js-target-project').get(0)?.getAttribute('data-value'),
      task: $('.js-tasksearch-input').val(),
      startTime: $('#startTime').val(),
      customFields,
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
  timerPending: () => (Template.instance().pending.get() ? { disabled: true } : {}),
  isWidget: () => FlowRouter.getRouteName() !== 'tracktime',
})

Template.timetracker.onDestroyed(function timetrackerDestroyed() {
  Meteor.clearInterval(this.intervalHandle)
})
