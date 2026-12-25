import { expect } from 'chai'
import { FlowRouter } from 'meteor/ostrio:flow-router-extra'
import { Meteor } from 'meteor/meteor'
import { Random } from 'meteor/random'
import { Tracker } from 'meteor/tracker'

export async function waitFor(assertion) {
  const deadline = Date.now() + 7000
  let failure
  do {
    try {
      Tracker.flush()
      return assertion()
    } catch (error) {
      failure = error
      await new Promise(resolve => setTimeout(resolve, 25))
    }
  } while (Date.now() < deadline)
  throw failure
}

export function visible(selector, root = document) {
  const element = root.querySelector(selector)
  expect(element, selector).to.be.an.instanceof(Element)
  expect(element.getClientRects().length, selector + ' is visible').to.be.greaterThan(0)
  return element
}

export function fill(selector, value, root = document) {
  const input = visible(selector, root)
  expect(input).to.be.an.instanceof(HTMLInputElement)
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

export function enabled(selector, root = document) {
  const element = visible(selector, root)
  expect(element.matches(':disabled'), selector + ' is enabled').to.equal(false)
  return element
}

export const testAccountPassword = 'Test-only!Titra2026'

export async function register() {
  // Use one ordinary account per disposable browser run; no email is sent.
  const email = 'titra-client-' + Random.id() + '@example.invalid'
  FlowRouter.go('/join')
  await waitFor(() => visible('#at-field-password-again'))
  fill('#at-field-name', 'titra Client Tests')
  fill('#at-field-email', email)
  fill('#at-field-password', testAccountPassword)
  fill('#at-field-password-again', testAccountPassword)
  enabled('#register').click()
  await waitFor(() => {
    expect(Meteor.userId()).to.be.a('string')
    visible('a#next[href$="/create/project"]')
  })
}

export async function createProject(name) {
  // Navigate directly for the fixture. The test is about the create form;
  // entering and immediately leaving the overview races its lazy charts.
  FlowRouter.go('createProject')
  await waitFor(() => {
    visible('#editProjectForm #name')
    visible('#editProjectForm #richDesc [contenteditable="true"]')
  })
  fill('#editProjectForm #name', name)
  enabled('#editProjectForm #save').click()
  return waitFor(() => {
    expect(FlowRouter.getRouteName()).to.equal('editproject')
    expect(visible('#editProjectForm #name').value).to.equal(name)
    readyProjectForm()
    return FlowRouter.getParam('id')
  })
}

export function readyProjectForm() {
  visible('#editProjectForm #richDesc [contenteditable="true"]')
  visible('#project-access-rights-table .datatable')
}

// Remove the test's own bookings through the normal application method before
// deleting a project. No production authorization or deletion rules are bypassed.
export async function cleanupProjectFixture(projectId) {
  const ids = await Meteor.callAsync('titra-test:fixtureTimecardIds', projectId)
  for (const timecardId of ids) {
    await Meteor.callAsync('deleteTimeCard', { timecardId })
  }
  expect(await Meteor.callAsync('titra-test:fixtureTimecardIds', projectId)).to.deep.equal([])
  await Meteor.callAsync('deleteProject', { projectId })
}
