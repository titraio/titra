import { writeFile } from 'node:fs/promises'
import { Meteor } from 'meteor/meteor'
import { check } from 'meteor/check'
import Projects from '../../imports/api/projects/projects.js'
import Timecards from '../../imports/api/timecards/timecards.js'
import { Dashboards } from '../../imports/api/dashboards/dashboards.js'

if (Meteor.isAppTest && process.env.TITRA_CLIENT_COVERAGE_RAW) {
  // This method is bundled only in full-app test mode, on the loopback test instance.
  Meteor.methods({
    async 'titra-test:saveClientCoverage'(coverage) {
      await writeFile(process.env.TITRA_CLIENT_COVERAGE_RAW, JSON.stringify(coverage))
    },
  })
}

// Read only IDs of the runner's own synthetic bookings, irrespective of active
// client subscriptions. Cleanup itself uses the actual deleteTimeCard method.
if (Meteor.isAppTest && process.env.TITRA_CLIENT_TEST_FIXTURES === '1'
  && process.env.ROOT_URL === 'http://127.0.0.1:3110') {
  Meteor.methods({
    async 'titra-test:fixtureTimecardIds'(projectId) {
      check(projectId, String)
      const user = this.userId && await Meteor.users.findOneAsync(this.userId, { fields: { emails: 1 } })
      const email = user?.emails?.[0]?.address
      if (!email || !/^titra-client-[A-Za-z0-9]+@example\.invalid$/.test(email)
        || !await Projects.findOneAsync({ _id: projectId, userId: this.userId }, { fields: { _id: 1 } })) {
        throw new Meteor.Error('invalid-client-test-fixture')
      }
      const bookings = await Timecards.find({ projectId, userId: this.userId }, { fields: { _id: 1 } }).fetchAsync()
      return bookings.map(({ _id }) => _id)
    },
    // Age an existing synthetic timer instead of allowing callers to choose
    // the production timestamp. The method is available only in the loopback app test.
    async 'titra-test:ageRunningTimer'() {
      const user = this.userId && await Meteor.users.findOneAsync(this.userId, { fields: { emails: 1, profile: 1 } })
      if (!user?.emails?.[0]?.address || !/^titra-client-[A-Za-z0-9]+@example\.invalid$/.test(user.emails[0].address)
        || !(user.profile?.timer instanceof Date)) {
        throw new Meteor.Error('invalid-client-test-fixture')
      }
      const timestamp = new Date(Date.now() - 12 * 60 * 1000)
      await Meteor.users.updateAsync({ _id: this.userId, 'profile.timer': user.profile.timer }, { $set: { 'profile.timer': timestamp } })
      return timestamp
    },
    // Simulate a historical dashboard record only in the isolated test database.
    // The usual method validation still applies to every production request.
    async 'titra-test:legacyDashboardPeriod'({ projectId, dashboardId }) {
      check(projectId, String)
      check(dashboardId, String)
      const user = this.userId && await Meteor.users.findOneAsync(this.userId, { fields: { emails: 1 } })
      const email = user?.emails?.[0]?.address
      if (!email || !/^titra-client-[A-Za-z0-9]+@example\.invalid$/.test(email)
        || !await Projects.findOneAsync({ _id: projectId, userId: this.userId }, { fields: { _id: 1 } })) {
        throw new Meteor.Error('invalid-client-test-fixture')
      }
      return Dashboards.updateAsync({ _id: dashboardId, projectId, timePeriod: 'currentMonth' }, { $unset: { timePeriod: '' } })
    },
  })
}
