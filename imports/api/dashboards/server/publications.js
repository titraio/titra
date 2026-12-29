import { Meteor } from 'meteor/meteor'
import { check } from 'meteor/check'
import dayjs from 'dayjs'
import utc from 'dayjs/plugin/utc'
import customParseFormat from 'dayjs/plugin/customParseFormat'
import { Dashboards } from '../dashboards.js'
import Timecards from '../../timecards/timecards'
import Projects from '../../projects/projects.js'
import { periodToDates } from '../../../utils/periodHelpers.js'
import { checkAuthentication } from '../../../utils/server_method_helpers.js'
import bcrypt from 'bcrypt';
import { isAuthorizedShare, assertDashboardAdministrator, authorizedShareContext, observeShareAuthorization, shareTimecardSelector, sharedTimecardFields, dashboardDisplayFields } from './sharePolicy.js'


/**
 * Publishes all dashboards (dashboard details only)
 * No timecards included.
 */
Meteor.publish('allDashboardsDetails', async function allDashboardsDetails() {
  await assertDashboardAdministrator(this.userId)
  return Dashboards.find({}, { fields: dashboardDisplayFields })
})

// Administration can review any existing share, without publishing private
// project settings to the dashboard administration tab.
Meteor.publish('allDashboardProjects', async function () {
  await assertDashboardAdministrator(this.userId)
  return Projects.find({}, { fields: { name: 1, customer: 1 } })
})

/**
 * Publishes dashboards belonging to projects accessible by the current user.
 * Normal users only.
 */
Meteor.publish('myDashboards', async function myDashboards() {
  if (!this.userId) {
    return this.ready();
  }

  await checkAuthentication(this);

  // Find projects the user has access to
  const projectIds = await Projects.find(
    {
      $or: [
        { userId: this.userId },
        { public: true },
        { team: this.userId },
        { admins: this.userId },
      ],
    },
    { fields: { _id: 1 } }
  ).map(p => p._id);

  if (!projectIds.length) {
    return this.ready();
  }

  // Return dashboards linked to those projects
  return Dashboards.find(
    { projectId: { $in: projectIds } },
    { fields: dashboardDisplayFields },
  );
});

/**
 * Publishes the dashboard matching the provided ID with timecards.
 * Supports 'all' startDate/endDate (overrides with calculated dates).
 * @param {string} _id - The ID of the dashboard to publish.
 * @param {string} password - The password of the dashboard to publish, empty if no password is set on dashboard
 * @returns {Mongo.Cursor} The timecards for the dashboard.
 */
Meteor.publish('dashboardTimecardsById', async function dashboardTimecardsById(_id,password) {
  check(_id, String);
  check(password, Match.Optional(String));
  // Import dayjs extensions
  dayjs.extend(utc);
  dayjs.extend(customParseFormat);
  let startDate, endDate;

  const dashboard = await Dashboards.findOneAsync({ _id });
  const context = await authorizedShareContext(dashboard);
  if (!context) return this.ready();
  if (dashboard.password && (!password || !await bcrypt.compare(password, dashboard.password))) {
    throw new Meteor.Error('Wrong password', 'inserted password is not correct');
  } else {
    if (!await observeShareAuthorization(this, dashboard, context)) return;
    const selector = shareTimecardSelector(dashboard, context.project);
    if (!selector) return this.ready();
    const now = dayjs(); // Current date/time

    // Map the dashboard period to actual dates
    switch (dashboard.timePeriod) {

      case 'custom':
        // Use the custom dates stored in the dashboard
        startDate = dashboard.startDate ? new Date(dashboard.startDate) : now.startOf('month').toDate();
        endDate = dashboard.endDate ? new Date(dashboard.endDate) : now.endOf('month').toDate();
        break;

      case 'all':
        // No date filter for 'all' - return all timecards
        return Timecards.find(selector, { fields: sharedTimecardFields, sort: { date: 1 } });

      default:
        const dates = await periodToDates(dashboard.timePeriod);
        startDate = dates.startDate
        endDate = dates.endDate
    }

    selector.date = { $gte: startDate, $lte: endDate };
    return Timecards.find(selector, { fields: sharedTimecardFields, sort: { date: 1 } });
  }

});

/**
 * Publishes only the dashboard details (no timecards)
 * @param {string} _id - The ID or slug of the dashboard
 * @returns {Mongo.Cursor} The dashboard document
 */
Meteor.publish('dashboardPublicMeta', async function(_id) {
  check(_id, String);

  const dashboard = await Dashboards.findOneAsync({
    $or: [{ _id }, { slug: _id }]
  });

  if (await isAuthorizedShare(dashboard)) {
    this.added('dashboards', dashboard._id, {
      slug: dashboard.slug,
      hasPassword: !!dashboard.password,
      exists: true
    });
  } else {
    // Publish a placeholder document
    this.added('dashboards', _id, {
      exists: false,
      hasPassword: false
    });
  }

  this.ready();
});

Meteor.publish('dashboardDetailsById', async function(_id,password) {
  check(_id, String);
  check(password, Match.Optional(String));
  const dashboard = await Dashboards.findOneAsync({ _id });
  const context = await authorizedShareContext(dashboard);
  if (!context) return this.ready();
  if (dashboard.password && (!password || !await bcrypt.compare(password, dashboard.password))) {
    throw new Meteor.Error('Wrong password', 'inserted password is not correct');
  }
  if (!await observeShareAuthorization(this, dashboard, context)) return;
  return Dashboards.find({ _id }, { fields: dashboardDisplayFields });
});

Meteor.publish('dashboardProjectName', async function(_id, password) {
  check(_id, String)
  check(password, Match.Optional(String))
  const dashboard = await Dashboards.findOneAsync({ _id })
  const context = await authorizedShareContext(dashboard)
  if (!context) return this.ready()
  if (dashboard.password && (!password || !await bcrypt.compare(password, dashboard.password))) {
    throw new Meteor.Error('Wrong password', 'inserted password is not correct')
  }
  if (!await observeShareAuthorization(this, dashboard, context)) return
  return Projects.find({ _id: dashboard.projectId }, { fields: { name: 1 } })
})
