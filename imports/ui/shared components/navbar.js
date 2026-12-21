import { Template } from 'meteor/templating'
import { FlowRouter } from 'meteor/ostrio:flow-router-extra'
import { displayUserAvatar, getUserSetting, getGlobalSetting } from '../../utils/frontend_helpers'

import './navbar.html'
import '../pages/track/components/timetracker.js'

Template.navbar.onCreated(function navbarCreated() {
  this.displayHoursToDays = new ReactiveVar()
  this.defaultLogo = new ReactiveVar()
  const refreshLogo = () => {
    const now = new Date()
    this.defaultLogo.set(now.getMonth() === 11 ? 'navbar_logo_christmas.svg' : 'navbar_logo.svg')
    const nextMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
    this.logoRefreshTimer = window.setTimeout(refreshLogo, nextMidnight - now)
  }
  refreshLogo()
  this.autorun(() => {
    if (Meteor.user()) {
      this.subscribe('userRoles')
    }
    this.displayHoursToDays.set(getUserSetting('timeunit'))
  })
})
Template.navbar.onDestroyed(function navbarDestroyed() {
  window.clearTimeout(this.logoRefreshTimer)
})
Template.navbar.onRendered(function settingsRendered() {
  const templateInstance = Template.instance()
  templateInstance.autorun(() => {
    if (!Meteor.loggingIn() && Meteor.user()
        && Meteor.user().profile && this.subscriptionsReady()) {
      templateInstance.$('#timeunit').val(getUserSetting('timeunit'))
    }
  })
})
Template.navbar.helpers({
  defaultLogo: () => Template.instance().defaultLogo.get(),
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
    Meteor.call('updateTimeUnit', { timeunit: templateInstance.$('#timeunitnavbar').val() }, (error, result) => {
      if (error) {
        console.error(error)
      }
    })
  },
})
