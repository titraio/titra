import assert from 'node:assert/strict'
import nock from 'nock'
import { Meteor } from 'meteor/meteor'
import { asUser } from './imports/method-context.js'
import { getGoogleWorkspaceData } from '../../imports/api/timecards/server/methods.js'

describe('Google Workspace time suggestions (server, mocked HTTP)', function () {
  const startDate = new Date('2026-02-10T00:00:00.000Z')
  const endDate = new Date('2026-02-11T00:00:00.000Z')
  let userId

  beforeEach(async function () {
    nock.disableNetConnect()
    userId = await Meteor.users.insertAsync({ services: { googleapi: {} } })
  })

  afterEach(async function () {
    nock.cleanAll()
    nock.enableNetConnect()
    await Meteor.users.removeAsync(userId)
  })

  const suggestions = () => asUser(userId, () => getGoogleWorkspaceData._execute({ userId }, { startDate, endDate }))

  it('requires an authorized Google connection', async function () {
    await assert.rejects(suggestions, /authorize Google API access/)
  })

  it('converts an event and a sent email into duration suggestions without external calls', async function () {
    await Meteor.users.updateAsync(userId, { $set: { 'services.googleapi.serviceData': { accessToken: 'fixture-only' } } })
    const calendar = nock('https://www.googleapis.com', { reqheaders: { authorization: 'Bearer fixture-only' } })
      .get('/calendar/v3/calendars/primary/events')
      .query({ singleEvents: 'true', timeMin: startDate.toISOString(), timeMax: endDate.toISOString() })
      .reply(200, {
        items: [{
          summary: 'Weekly review', description: 'fixture',
          start: { dateTime: '2026-02-10T09:00:00.000Z' }, end: { dateTime: '2026-02-10T10:30:00.000Z' },
        }],
      })
    const mail = nock('https://www.googleapis.com', { reqheaders: { authorization: 'Bearer fixture-only' } })
      .get('/gmail/v1/users/me/messages')
      .query({ q: `in:sent after:${+startDate / 1000} before:${+endDate / 1000}` })
      .reply(200, { messages: [{ id: 'fixture' }, { id: 'no-headers' }] })
      .get('/gmail/v1/users/me/messages/fixture')
      .query({ format: 'metadata' })
      .reply(200, {
        snippet: 'Summary of design review', internalDate: String(+startDate + 43200000), sizeEstimate: 512,
        payload: { headers: [
          { name: 'Subject', value: 'Design' }, { name: 'To', value: 'a@example.invalid' },
          { name: 'CC', value: ', b@example.invalid' },
        ] },
      })
      .get('/gmail/v1/users/me/messages/no-headers')
      .query({ format: 'metadata' })
      .reply(200, {
        internalDate: String(+startDate + 43200000), sizeEstimate: 256,
      })
    const result = await suggestions()
    calendar.done()
    mail.done()
    assert.equal(result.returnEvents[0].summary, 'Weekly review')
    assert.equal(result.returnEvents[0].duration, 1.5)
    assert.equal(result.returnMessages[0].subject, 'Design')
    assert.equal(result.returnMessages[0].duration, 0.25)
    assert.equal(result.returnMessages[0].recipients, 'a@example.invalid, b@example.invalid')
    assert.deepEqual(result.returnMessages[1], { date: '2026-02-10', sizeEstimate: 256, recipients: '' })
  })
})
