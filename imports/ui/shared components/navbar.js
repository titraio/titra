import { Template } from 'meteor/templating'
import { FlowRouter } from 'meteor/ostrio:flow-router-extra'
import { displayUserAvatar, getUserSetting, getGlobalSetting, showErrorToast } from '../../utils/frontend_helpers'

import { t } from '../../utils/i18n.js'

import './navbar.html'
import '../pages/track/components/timetracker.js'

Template.navbar.onCreated(function navbarCreated() {
  this.displayHoursToDays = new ReactiveVar()
  this.autorun(() => {
    if (Meteor.user()) {
      this.subscribe('userRoles')
    }
    this.displayHoursToDays.set(getUserSetting('timeunit'))
  })
})
Template.navbar.onRendered(function settingsRendered() {
  const templateInstance = Template.instance()
  templateInstance.autorun(() => {
    if (!Meteor.loggingIn() && Meteor.user()
        && Meteor.user().profile && this.subscriptionsReady()) {
      templateInstance.$('#timeunitnavbar').val(getUserSetting('timeunit'))
    }
  })
})
Template.navbar.helpers({
  isRouteActive: (routename) => (FlowRouter.getRouteName() === routename ? 'active' : ''),
  displayLinkText: (routename) => (FlowRouter.getRouteName() === routename),
  avatar: () => displayUserAvatar(Meteor.user()),
  getUserSetting: (setting) => getUserSetting(setting),
  getGlobalSetting: (setting) => getGlobalSetting(setting),
})
Template.navbar.events({
  'click .js-logout': (event) => {
    event.preventDefault()
    Meteor.logout()
  },
  'change #timeunitnavbar': (event, templateInstance) => {
    event.preventDefault()
    const select = event.currentTarget
    select.disabled = true
    Meteor.call('updateTimeUnit', { timeunit: select.value }, (error) => {
      if (error) {
        console.error(error)
        select.value = getUserSetting('timeunit')
        showErrorToast(t('notifications.unknown_error'))
      }
      select.disabled = false
    })
  },
})
