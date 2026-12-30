import dayjs from 'dayjs'
import utc from 'dayjs/plugin/utc'
import { Template } from 'meteor/templating'
import { Modal, Tooltip } from 'bootstrap'
import { FlowRouter } from 'meteor/ostrio:flow-router-extra'
import hex2rgba from '../../../../utils/hex2rgba.js'
import Timecards from '../../../../api/timecards/timecards.js'
import Projects from '../../../../api/projects/projects.js'
import './calendar.html'
import './editTimeEntryModal.js'
import 'fullcalendar/skeleton.css'
import 'fullcalendar/themes/classic/theme.css'
import 'fullcalendar/themes/classic/palette.css'
import { getUserSetting } from '../../../../utils/frontend_helpers.js'
import { getHolidays } from '../../../../utils/holiday.js'

Template.calendar.onCreated(function calendarCreated() {
  dayjs.extend(utc)
  this.subscribe('myprojects', {})
  this.startDate = new ReactiveVar(dayjs.utc().startOf('month').toDate()) // Ensure consistent timezone usage
  this.endDate = new ReactiveVar(dayjs.utc().endOf('month').toDate()) // Ensure consistent timezone usage
  this.tcid = new ReactiveVar()
  this.selectedProjectId = new ReactiveVar()
  this.selectedDate = new ReactiveVar()
})

Template.calendar.onRendered(() => {
  const safeReplacer = (transform) => transform.replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  const templateInstance = Template.instance()
  templateInstance.calendarInitialized = new ReactiveVar(false)
  templateInstance.calendarDestroyed = false
  templateInstance.autorun(async (computation) => {
    if (window.BootstrapLoaded.get() && !templateInstance.calendar) {
      const { Calendar } = await import('fullcalendar')
      const interActionPlugin = await import('fullcalendar/interaction')
      const dayGridPlugin = await import('fullcalendar/daygrid')
      const classicThemePlugin = await import('fullcalendar/themes/classic')
      // Lazy imports can finish after the user has left the month view.
      if (computation.stopped || computation.invalidated || templateInstance.calendarDestroyed) return
      const calendarEl = templateInstance.find('#cal')
      const projectContainer = templateInstance.find('.js-project-container')
      if (!calendarEl?.isConnected || !projectContainer?.isConnected) return
      const { Draggable } = interActionPlugin
      templateInstance.draggable = new Draggable(projectContainer, {
        itemSelector: '.drag',
      })
      templateInstance.calendar = new Calendar(calendarEl, {
        plugins: [classicThemePlugin.default, dayGridPlugin.default, interActionPlugin.default],
        initialView: 'dayGridMonth',
        headerToolbar: {
          left: 'title',
          center: '',
          right: 'today prev,next',
        },
        droppable: true,
        aspectRatio: 2,
        height: 'auto',
        // Keep rows within their day-cell height. Overflow entries remain
        // accessible in FullCalendar's more popover; expanding every event
        // inside the responsive grid can trigger ResizeObserver feedback.
        dayMaxEventRows: true,
        dayRowClass: 'titra-month-day-row',
        timeZone: 'UTC', // Ensure consistent timezone usage
        firstDay: getUserSetting('startOfWeek'),
        events: (fetchInfo, successCallback) => {
          templateInstance.startDate.set(fetchInfo.start)
          templateInstance.endDate.set(fetchInfo.end)
          const events = Timecards.find(
            {
              date: {
                $gte: templateInstance.startDate.get(),
                $lte: templateInstance.endDate.get(),
              },
            },
          ).map((it) => (
            {
              id: it._id,
              title: it.task,
              start: it.date,
              allDay: true,
              backgroundColor: hex2rgba(Projects.findOne({ _id: it.projectId }).color ? Projects.findOne({ _id: it.projectId }).color : '#009688', 100),
              borderColor: 'rgba(255, 255, 255, 0)',
              extendedProps: {
                hours: it.hours,
              },
            }))
          getHolidays().then((holidays) => {
            if (templateInstance.calendarDestroyed) return
            holidays.forEach((holiday) => {
              if (holiday.type === 'public') {
                events.push({
                  title: holiday.name,
                  start: holiday.date,
                  allDay: true,
                  display: 'background',
                })
              }
            })
            successCallback(events)
          })
        },
        eventMouseEnter: (info) => {
          // Decide at hover time so a calendar opened on a narrow screen
          // still shows its tooltip after switching to a desktop viewport.
          if (window.innerWidth < 768) return
          const title = info.event.id === ''
            ? safeReplacer(info.event.title)
            : `${safeReplacer(info.event.title)}: ${info.event.extendedProps.hours} hours`
          Tooltip.getOrCreateInstance(info.el, {
            html: true,
            placement: 'right',
            customClass: 'titra-calendar-tooltip',
            trigger: 'manual',
            title: `<span>${title}</span>`,
          }).show()
        },
        eventMouseLeave: (info) => {
          Tooltip.getInstance(info.el)?.dispose()
        },
        eventWillUnmount: (info) => {
          Tooltip.getInstance(info.el)?.dispose()
        },
        drop: function dropEvent(dropInfo) {
          templateInstance.tcid.set(undefined)
          templateInstance.selectedDate.set(dropInfo.date)
          templateInstance.selectedProjectId.set($(dropInfo.draggedEl).data('project'))
          new Modal($('#edit-tc-entry-modal')[0], { focus: false }).show()
        },
        eventClick: (eventClickInfo) => {
          if (eventClickInfo.event.id !== '') {
            templateInstance.selectedDate.set(undefined)
            templateInstance.selectedProjectId.set(undefined)
            templateInstance.tcid.set(eventClickInfo.event.id)
            new Modal($('#edit-tc-entry-modal')[0], { focus: false }).show()
          }
        },
        dateClick: (dateClickInfo) => {
          templateInstance.tcid.set(undefined)
          templateInstance.selectedProjectId.set('all')
          templateInstance.selectedDate.set(dateClickInfo.date)
          new Modal($('#edit-tc-entry-modal')[0], { focus: false }).show()
        },
        datesSet: (dateInfo) => {
          FlowRouter.setQueryParams({ date: dayjs.utc(dateInfo.view.currentStart).format('YYYY-MM-DD') }) // Ensure consistent timezone usage
        },
      })
      templateInstance.calendar.render()
      templateInstance.calendarInitialized.set(true)
    }
  })
  templateInstance.autorun(() => {
    templateInstance.periodTimecardsSub = templateInstance.subscribe(
      'periodTimecards',
      {
        startDate: templateInstance.startDate.get(),
        endDate: templateInstance.endDate.get(),
        userId: Meteor.userId(),
      },
    )
  })
  templateInstance.autorun(() => {
    if (templateInstance.calendarInitialized.get()) {
      if (templateInstance.periodTimecardsSub.ready()) {
        templateInstance.calendar.refetchEvents()
      }
    }
  })
})

Template.calendar.helpers({
  projects() {
    return Projects.find(
      {
        $or: [{ archived: { $exists: false } }, { archived: false }],
      },
      { sort: { name: 1 } },
    )
  },
  tcid: () => Template.instance().tcid,
  selectedDate: () => Template.instance().selectedDate,
  selectedProjectId: () => Template.instance().selectedProjectId,
})

Template.calendar.onDestroyed(function calendarDestroyed() {
  this.calendarDestroyed = true
  this.draggable?.destroy()
  this.calendar?.destroy()
  this.draggable = undefined
  this.calendar = undefined
})
