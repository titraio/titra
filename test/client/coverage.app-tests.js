import { Meteor } from 'meteor/meteor'

after(async function () {
  if (globalThis.__coverage__) {
    await Meteor.callAsync('titra-test:saveClientCoverage', globalThis.__coverage__)
  }
})
