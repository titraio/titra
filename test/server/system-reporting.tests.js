import assert from 'node:assert/strict'
import { Meteor } from 'meteor/meteor'
import { MongoInternals } from 'meteor/mongo'
import { asUser } from './imports/method-context.js'
import { getStatistics } from '../../imports/api/statistics/methods.js'
import {
  getHolidayCountries, getHolidayRegions, getHolidayStates, getHolidays,
} from '../../imports/api/holidays/server/methods.js'
import { getAllCustomers } from '../../imports/api/customers/server/methods.js'
import Projects from '../../imports/api/projects/projects.js'

describe('System metadata and reference data (server)', function () {
  let member
  let admin
  const fixtures = []
  const call = (method, userId, args) => asUser(userId, () => method._execute({ userId }, args))

  beforeEach(async function () {
    member = await Meteor.users.insertAsync({ profile: { holidayCountry: 'AT' } })
    admin = await Meteor.users.insertAsync({ isAdmin: true })
  })

  afterEach(async function () {
    for (const id of fixtures.splice(0)) await Projects.removeAsync(id)
    await Meteor.users.removeAsync({ _id: { $in: [member, admin] } })
  })

  it('returns limited host details to members and process/database details to admins', async function () {
    const memberResult = await call(getStatistics, member)
    assert.equal(typeof memberResult.version, 'string')
    assert.deepEqual(Object.keys(memberResult.os).sort(), ['arch', 'type'])
    assert.equal(memberResult.process, undefined)
    assert.equal(memberResult.mongo, undefined)
    const adminResult = await call(getStatistics, admin)
    assert.equal(typeof adminResult.process.nodeVersion, 'string')
    assert.equal(typeof adminResult.meteor.meteorVersion, 'string')
    assert.equal(typeof adminResult.mongo.mongoVersion, 'string')
  })

  it('lists holiday locations and finds Austria’s fixed national holiday', async function () {
    assert.ok((await call(getHolidayCountries, member)).AT)
    const states = await call(getHolidayStates, member, { country: 'AT' })
    assert.ok(Object.keys(states).length > 0)
    assert.equal(await call(getHolidayStates, member, { country: '' }), false)
    const regions = await call(getHolidayRegions, member, { country: 'US', state: 'CA' })
    assert.ok(regions === undefined || typeof regions === 'object')
    assert.equal(await call(getHolidayRegions, member, { country: '', state: '' }), false)
    const holidays = await call(getHolidays, member)
    assert.ok(holidays.some(x => String(x.date).slice(5, 10) === '10-26'))
  })

  it('calculates lunar-calendar holidays for countries using Chinese New Year', async function () {
    for (const [country, name] of [['CN', '春节'], ['SG', 'Chinese New Year']]) {
      await Meteor.users.updateAsync(member, { $set: { 'profile.holidayCountry': country } })
      const holidays = await call(getHolidays, member)
      assert.ok(holidays.some(x => x.type === 'public' && String(x.date).slice(5, 10) === '01-01'))
      const lunar = holidays.find(x => x.type === 'public' && x.name === name)
      assert.ok(lunar, country)
      assert.ok(lunar.start instanceof Date && lunar.end instanceof Date)
      assert.ok(lunar.end > lunar.start)
      assert.ok(['01', '02'].includes(String(lunar.date).slice(5, 7)))
    }
  })

  it('lists each visible project’s customer once without private projects owned by others', async function () {
    for (const row of [
      { userId: member, customer: 'Visible A' },
      { userId: member, customer: 'Visible A' },
      { userId: admin, public: true, customer: 'Visible B' },
      { userId: admin, customer: 'Private' },
    ]) {
      fixtures.push(await Projects.insertAsync(row))
    }
    const customers = await call(getAllCustomers, member)
    assert.deepEqual(customers.map(x => x._id).sort(), ['Visible A', 'Visible B'])
  })

  it('falls back to Mongo build info and reports unknown data when neither command is available', async function () {
    const { mongo } = MongoInternals.defaultRemoteCollectionDriver()
    const originalCommand = mongo.db.command
    let hasBuildInfo = true
    mongo.db.command = function (command, ...args) {
      if (command.serverStatus) throw new Error('server status unavailable')
      if (command.buildinfo && hasBuildInfo) return Promise.resolve({ version: '7.0.26' })
      if (command.buildinfo) throw new Error('build info unavailable')
      return originalCommand.call(this, command, ...args)
    }
    try {
      const fallback = await call(getStatistics, admin)
      assert.equal(fallback.mongo.mongoVersion, '7.0.26')
      assert.equal(fallback.mongo.mongoStorageEngine, 'unknown')
      hasBuildInfo = false
      const unavailable = await call(getStatistics, admin)
      assert.equal(unavailable.mongo.mongoVersion, 'unknown')
      assert.equal(unavailable.mongo.mongoStorageEngine, 'unknown')
    } finally {
      mongo.db.command = originalCommand
    }
  })
})
