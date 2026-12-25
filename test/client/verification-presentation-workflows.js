import { expect } from 'chai'
import { Blaze } from 'meteor/blaze'
import { Meteor } from 'meteor/meteor'
import { Template } from 'meteor/templating'
import { ReactiveVar } from 'meteor/reactive-var'
import { t } from '../../imports/utils/i18n.js'
import { enabled, visible, waitFor } from './browser-helpers.js'

const notice = '.verification-notification'
const overlay = '.verification-lock-overlay'
const destination = 'https://verification.example.invalid/continue'

async function withVerification({ status, kind, url }, check) {
  const host = document.createElement('section')
  document.body.append(host)
  const views = []
  const requests = []
  const previousCall = Meteor.call
  const previousTimeout = Meteor.setTimeout
  let reminder
  const results = new Map([
    ['getUserVerificationStatus', status],
    ['getUserVerificationUrl', url],
    ['webhookverification.getdefaulttype', kind],
  ])

  Meteor.call = function (method, ...args) {
    if (!results.has(method)) return previousCall.call(this, method, ...args)
    requests.push(method)
    const callback = args.at(-1)
    queueMicrotask(() => callback(null, results.get(method)))
  }
  Meteor.setTimeout = function (callback, delay, ...args) {
    if (delay !== 3600000) return previousTimeout.call(this, callback, delay, ...args)
    reminder = callback
  }

  try {
    views.push(Blaze.render(Template.verificationNotification, host))
    views.push(Blaze.render(Template.verificationLockOverlay, host))
    await waitFor(() => {
      expect(requests.filter(method => method === 'getUserVerificationStatus')).to.have.length(2)
    })
    await check(host, requests, () => {
      expect(reminder, 'one-hour reminder').to.be.a('function')
      reminder()
    })
  } finally {
    views.reverse().forEach(view => Blaze.remove(view))
    host.remove()
    Meteor.call = previousCall
    Meteor.setTimeout = previousTimeout
  }
}

function expectAction(host, root, label) {
  const action = visible(root + ' a', host)
  expect(action.href).to.equal(destination)
  expect(action.textContent.trim()).to.equal(label)
}

export function verificationPresentationCases() {
  it('presents the connection retry warning and invokes reconnect on the local status boundary', async function () {
    const host = document.createElement('section')
    document.body.append(host)
    const actualStatus = Meteor.status
    const actualReconnect = Meteor.reconnect
    const status = new ReactiveVar({ connected: false, status: 'waiting', retryCount: 1, retryTime: Date.now() + 60000 })
    let view
    let requests = 0
    // Isolate only the transport-status boundary for this actual Blaze
    // component. The running test app remains connected to its local server.
    Meteor.status = () => status.get()
    Meteor.reconnect = () => {
      requests += 1
      status.set({ connected: true, status: 'connected', retryCount: 0 })
    }
    try {
      view = Blaze.render(Template.connectioncheck, host)
      await waitFor(() => {
        expect(host.querySelector('#connectButton')).to.equal(null)
        expect(requests).to.equal(0)
      })
      for (const kind of ['waiting', 'failed']) {
        status.set({ connected: false, status: kind, retryCount: 2, retryTime: Date.now() + 60000 })
        const action = await waitFor(() => {
          const warning = visible('.alert-warning', host)
          expect(warning.textContent).to.include(t('notifications.connectioncheck'))
          expect(warning.textContent).to.include('...')
          const button = enabled('#connectButton', warning)
          expect(button.textContent.trim()).to.equal(t('navigation.retry'))
          return button
        })
        action.click()
        await waitFor(() => expect(host.querySelector('#connectButton')).to.equal(null))
      }
      expect(requests).to.equal(2)
    } finally {
      if (view) Blaze.remove(view)
      host.remove()
      Meteor.status = actualStatus
      Meteor.reconnect = actualReconnect
    }
    expect(Meteor.status().connected).to.equal(true)
  })

  it('shows the remaining verification time and brings back a dismissed reminder after an hour', async function () {
    await withVerification({
      status: { required: true, completed: false, overdue: false, daysRemaining: 3 },
      kind: 'payment',
      url: destination,
    }, async (host, requests, afterHour) => {
      await waitFor(() => {
        expect(visible(notice + ' strong', host).textContent.trim()).to.equal(t('verification.payment_required'))
        expect(visible(notice, host).textContent).to.include(t('verification.days_remaining_message', { count: 3 }))
        expectAction(host, notice, t('verification.complete_payment'))
        expect(host.querySelector(overlay)).to.equal(null)
      })
      enabled(notice + ' .js-dismiss-notification', host).click()
      await waitFor(() => expect(host.querySelector(notice).getClientRects().length).to.equal(0))
      afterHour()
      await waitFor(() => expectAction(host, notice, t('verification.complete_payment')))
      expect(requests.filter(method => method === 'getUserVerificationUrl')).to.have.length(1)
    })

    await withVerification({
      status: { required: true, completed: false, overdue: false, daysRemaining: 0 },
      kind: 'onboarding',
      url: destination,
    }, async (host) => {
      await waitFor(() => {
        expect(visible(notice + ' strong', host).textContent.trim()).to.equal('Onboarding Required')
        expect(visible(notice, host).textContent).to.include(t('verification.last_day_message'))
        expectAction(host, notice, 'Complete Onboarding')
      })
    })
  })

  it('shows overdue verification instructions instead of a dismissible reminder', async function () {
    const status = { required: true, completed: false, overdue: true, daysRemaining: -1 }
    await withVerification({ status, kind: 'payment', url: destination }, async (host) => {
      await waitFor(() => {
        expect(visible(overlay + ' h2', host).textContent.trim()).to.equal(t('verification.account_locked_payment'))
        expect(visible(overlay, host).textContent).to.include(t('verification.must_verify_message'))
        expectAction(host, overlay, t('verification.continue_to_payment'))
        expect(host.querySelector(notice)).to.equal(null)
      })
    })
    await withVerification({ status, kind: '', url: destination }, async (host) => {
      await waitFor(() => {
        expect(visible(overlay + ' h2', host).textContent.trim()).to.equal(t('verification.account_locked_default'))
        expectAction(host, overlay, t('verification.continue_to_default'))
      })
    })
    await withVerification({ status, kind: 'onboarding' }, async (host) => {
      await waitFor(() => {
        expect(visible(overlay + ' h2', host).textContent.trim()).to.equal('Account Locked - Onboarding Required')
        expect(visible(overlay + ' .alert-warning', host).textContent).to.include('Please contact your administrator.')
        expect(host.querySelector(overlay + ' a')).to.equal(null)
      })
    })
  })
}
