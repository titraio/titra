import { expect } from 'chai'
import { Accounts } from 'meteor/accounts-base'
import { FlowRouter } from 'meteor/ostrio:flow-router-extra'
import { Meteor } from 'meteor/meteor'
import { OAuth } from 'meteor/oauth'
import { ServiceConfiguration } from 'meteor/service-configuration'
import { Random } from 'meteor/random'
import { Globalsettings } from '../../imports/api/globalsettings/globalsettings.js'
import WebhookVerification from '../../imports/api/webhookverification/webhookverification.js'
import { t } from '../../imports/utils/i18n.js'
import { enabled, fill, visible, waitFor } from './browser-helpers.js'

async function openAdminTab(name) {
  enabled('#administration-tab-pane #' + name + '-tab').click()
  return waitFor(() => visible('#administration-content #' + name + '.active.show'))
}

function findRow(tab, value) {
  return [...tab.querySelectorAll('tbody tr')].find(row =>
    [...row.cells].some(cell => cell.textContent.trim() === value))
}

// Exercise an ordinary form's failure feedback, then let its next submission
// use the real local method. No external service or webhook is contacted.
async function rejectOnceWithToast(method, predicate, click, reason, message = reason) {
  const prior = Meteor.call
  const toast = document.querySelector('.toast')
  expect(toast).to.be.an.instanceof(HTMLElement)
  await waitFor(() => expect(toast.matches('.show, .showing')).to.equal(false))
  let observed
  let rejected = false
  const onShow = () => { observed = toast.querySelector('.toast-body')?.textContent.trim() }
  toast.addEventListener('show.bs.toast', onShow)
  Meteor.call = function localWriteFailure(actual, ...args) {
    if (!rejected && actual === method && predicate(args[0])) {
      rejected = true
      queueMicrotask(() => args.at(-1)(new Meteor.Error('local-admin-write-fixture', reason)))
      return
    }
    return prior.call(this, actual, ...args)
  }
  try {
    click()
    await waitFor(() => {
      expect(rejected).to.equal(true)
      expect(observed).to.include(message)
    })
  } finally {
    Meteor.call = prior
    toast.removeEventListener('show.bs.toast', onShow)
  }
}

export function adminWorkflowCases() {
  describe('Administration on a fresh isolated instance', function () {
    before(async function () {
      // The signed-up test account is the first owner of the disposable DB.
      // Use the ordinary product setup screen, never a production instance.
      expect(Meteor.isAppTest).to.equal(true)
      expect(location.origin).to.equal('http://127.0.0.1:3110')
      // Accounts gives the first registered user the initial owner role.
      // Assert that fixture explicitly rather than elevating an existing user.
      await waitFor(() => expect(Meteor.user()?.isAdmin).to.equal(true))
      FlowRouter.go('administration')
      await waitFor(() => visible('#globalsettings #enableTaskPlanning'))
    })

    it('retries global setting changes after failed save and reset', async function () {
      const tab = await waitFor(() => visible('#globalsettings.active.show'))
      const input = await waitFor(() => visible('#enableTaskPlanning', tab))
      const label = input.getAttribute('aria-label').replace(/[^\p{L}\p{N}]+$/u, '')
      async function rejectSettingChange(methodName, payload, click, toastExpected) {
        const previousCall = Meteor.call
        const reason = 'Local settings write unavailable ' + Random.id()
        let attempt
        let delivered = false
        let errorShown = false
        const toastObserver = new MutationObserver(records => {
          errorShown ||= records.some(record =>
            [...record.addedNodes].some(node => node.textContent === reason))
        })
        if (toastExpected) {
          const bodies = [...document.querySelectorAll('.toast-body')]
          expect(bodies).not.to.be.empty
          for (const body of bodies) toastObserver.observe(body, { childList: true, subtree: true })
        }
        Meteor.call = function rejectSettingsFixture(method, ...args) {
          if (!attempt && method === methodName) {
            attempt = args[0]
            queueMicrotask(() => {
              args.at(-1)(new Meteor.Error('local-settings-write-fixture', reason))
              delivered = true
            })
            return
          }
          return previousCall.call(this, method, ...args)
        }
        try {
          click()
          await waitFor(() => {
            expect(delivered).to.equal(true)
            expect(attempt).to.deep.equal(payload)
            if (toastExpected) expect(errorShown, 'temporary failure notification was rendered').to.equal(true)
          })
        } finally {
          Meteor.call = previousCall
          toastObserver.disconnect()
        }
      }
      try {
        expect(input.checked).to.equal(false)
        fill('.js-globalsetting-search', label, tab)
        await waitFor(() => {
          visible('#enableTaskPlanning', tab)
          expect(tab.querySelectorAll('.js-setting-input')).to.have.length(1)
        })
        enabled('#enableTaskPlanning', tab).click()
        const save = () => enabled('.js-save', tab).click()
        await rejectSettingChange('updateGlobalSettings', [{ name: 'enableTaskPlanning', value: true }], save, true)
        expect(Globalsettings.findOne({ name: 'enableTaskPlanning' })?.value).to.equal(false)
        expect(visible('#enableTaskPlanning', tab).checked).to.equal(true)
        save()
        await waitFor(() => {
          expect(Globalsettings.findOne({ name: 'enableTaskPlanning' })?.value).to.equal(true)
          expect(visible('#enableTaskPlanning', tab).checked).to.equal(true)
        })
        const reset = () => enabled('.js-reset[data-setting-name="enableTaskPlanning"]', tab).click()
        await rejectSettingChange('resetGlobalsetting', { name: 'enableTaskPlanning' }, reset, false)
        expect(Globalsettings.findOne({ name: 'enableTaskPlanning' })?.value).to.equal(true)
        expect(visible('#enableTaskPlanning', tab).checked).to.equal(true)
        // The individual reset can succeed even when refreshing the
        // category list subsequently fails. The actual value must remain reset.
        const priorCall = Meteor.call
        let categoryRejected = false
        Meteor.call = function localCategoryRefresh(method, ...args) {
          if (method === 'getGlobalsettingCategories' && !categoryRejected) {
            queueMicrotask(() => {
              args.at(-1)(new Meteor.Error('local-settings-category-fixture', 'Temporary category refresh failure'))
              categoryRejected = true
            })
            return
          }
          return priorCall.call(this, method, ...args)
        }
        try {
          reset()
          await waitFor(() => {
            expect(categoryRejected).to.equal(true)
            expect(Globalsettings.findOne({ name: 'enableTaskPlanning' })?.value).to.equal(false)
            expect(visible('#enableTaskPlanning', tab).checked).to.equal(false)
          })
        } finally {
          Meteor.call = priorCall
        }
      } finally {
        if (Globalsettings.findOne({ name: 'enableTaskPlanning' })?.value === true) {
          await Meteor.callAsync('resetGlobalsetting', { name: 'enableTaskPlanning' })
        }
        fill('.js-globalsetting-search', '', tab)
        await waitFor(() => expect(tab.querySelectorAll('.js-setting-input').length).to.be.greaterThan(1))
      }
    })


    it('reloads global setting categories after a temporary read failure', async function () {
      const expected = Globalsettings.find().count()
      expect(expected).to.be.greaterThan(1)
      const priorCall = Meteor.call
      let delivered = false
      let requests = 0
      FlowRouter.go('profile')
      await waitFor(() => visible('#avatarColor'))
      Meteor.call = function localCategoryRead(method, ...args) {
        if (method === 'getGlobalsettingCategories') {
          requests += 1
          if (requests === 1) {
            queueMicrotask(() => {
              args.at(-1)(new Meteor.Error('local-category-read-fixture', 'Temporary category list failure'))
              delivered = true
            })
            return
          }
        }
        return priorCall.call(this, method, ...args)
      }
      try {
        FlowRouter.go('administration')
        await waitFor(() => {
          expect(delivered).to.equal(true)
          const page = visible('#globalsettings.active.show')
          visible('.js-globalsetting-search', page)
          expect(page.querySelectorAll('.js-setting-input')).to.have.length(0)
        })
        expect(Globalsettings.find().count()).to.equal(expected)
        FlowRouter.go('profile')
        await waitFor(() => visible('#avatarColor'))
        FlowRouter.go('administration')
        await waitFor(() => {
          const page = visible('#globalsettings.active.show')
          visible('#enableTaskPlanning', page)
          expect(page.querySelectorAll('.js-setting-input')).to.have.length(expected)
          expect(requests).to.equal(2)
        })
      } finally {
        Meteor.call = priorCall
      }
    })

    it('saves numeric defaults and restores them with the global reset', async function () {
      const tab = await waitFor(() => visible('#globalsettings.active.show'))
      const settings = { precision: [3, 2], hoursToDays: [8, 7] }
      const logo = '/favicons/favicon-32x32.png?local-branding-test'
      const originalIcons = [...document.querySelectorAll('link[rel*="icon"]')]
        .map(link => [link, link.getAttribute('href')])
      expect(originalIcons.length).to.be.greaterThan(1)
      const assertValues = position => {
        for (const [name, values] of Object.entries(settings)) {
          expect(Globalsettings.findOne({ name })?.value, name).to.equal(values[position])
          expect(visible('#' + name, tab).valueAsNumber, name).to.equal(values[position])
        }
      }
      await waitFor(() => assertValues(0))
      try {
        for (const [name, values] of Object.entries(settings)) {
          fill('#' + name, String(values[1]), tab)
        }
        const field = visible('#customLogo', tab)
        expect(field).to.be.an.instanceof(HTMLTextAreaElement)
        field.value = logo
        field.dispatchEvent(new Event('input', { bubbles: true }))
        field.dispatchEvent(new Event('change', { bubbles: true }))
        enabled('.js-save', tab).click()
        await waitFor(() => {
          assertValues(1)
          expect(Globalsettings.findOne({ name: 'customLogo' })?.value).to.equal(logo)
          const brand = visible('.navbar-brand img')
          expect(brand.getAttribute('src')).to.equal(logo)
          expect(brand.complete && brand.naturalWidth > 0).to.equal(true)
          const icons = [...document.querySelectorAll('link[rel*="icon"]')]
          expect(icons).to.have.length(originalIcons.length)
          expect(icons.every(link => link.href === new URL(logo, location.origin).href)).to.equal(true)
        })
        const priorCall = Meteor.call
        let resetRejected = false
        Meteor.call = function localGlobalReset(method, ...args) {
          if (method === 'resetSettings' && !resetRejected) {
            queueMicrotask(() => {
              args.at(-1)(new Meteor.Error('local-global-reset-fixture', 'Temporary global reset failure'))
              resetRejected = true
            })
            return
          }
          return priorCall.call(this, method, ...args)
        }
        try {
          enabled('#reset', tab).click()
          await waitFor(() => expect(resetRejected).to.equal(true))
          assertValues(1)
          expect(Globalsettings.findOne({ name: 'customLogo' })?.value).to.equal(logo)
          expect(visible('.navbar-brand img').getAttribute('src')).to.equal(logo)
        } finally {
          Meteor.call = priorCall
        }
        enabled('#reset', tab).click()
        await waitFor(() => {
          assertValues(0)
          expect(visible('#enableTaskPlanning', tab).checked).to.equal(false)
          expect(Globalsettings.findOne({ name: 'customLogo' })?.value).to.equal('')
          expect(visible('.navbar-brand img').getAttribute('src')).to.equal(new Date().getMonth() === 11 ? '/img/navbar_logo_christmas.svg' : '/img/navbar_logo.svg')
        })
      } finally {
        if (Globalsettings.findOne({ name: 'customLogo' })?.value !== '') {
          await Meteor.callAsync('resetGlobalsetting', { name: 'customLogo' })
          await waitFor(() => expect(Globalsettings.findOne({ name: 'customLogo' })?.value).to.equal(''))
        }
        // Keep the shared browser's icon links independent of this branding test.
        for (const [link, href] of originalIcons) link.setAttribute('href', href)
        for (const [name, [defaultValue]] of Object.entries(settings)) {
          if (Globalsettings.findOne({ name })?.value !== defaultValue) {
            await Meteor.callAsync('resetGlobalsetting', { name })
          }
        }
      }
    })

    it('uses the enabled LDAP sign-in adapter and shows a normal rejection without contacting a directory', async function () {
      const setting = 'enableLDAP'
      const originalEnabled = Globalsettings.findOne({ name: setting })?.value
      const originalLoginMethod = Accounts.callLoginMethod
      const originalAdapter = Meteor.loginWithLDAP
      const uid = Meteor.userId()
      const requests = []
      let response = new Meteor.Error(403)
      const username = 'offline-directory@example.invalid'
      const password = 'SyntheticDirectoryPassword'
      expect(originalEnabled).to.equal(false)

      try {
        await Meteor.callAsync('updateGlobalSettings', [{ name: setting, value: true }])
        await waitFor(() => {
          expect(Globalsettings.findOne({ name: setting })?.value).to.equal(true)
          expect(Meteor.loginWithLDAP).to.be.a('function')
        })
        Accounts.callLoginMethod = ({ methodArguments, userCallback }) => {
          requests.push(methodArguments)
          queueMicrotask(() => userCallback(response))
        }
        // Keep the logged-in fixture owner so the setting can be restored.
        // No real sign-in request leaves this tab.
        FlowRouter.go('signIn')
        await waitFor(() => enabled('#signIn'))
        fill('#at-field-email', username)
        fill('#at-field-password', password)
        enabled('#signIn').click()
        await waitFor(() => {
          expect(requests).to.deep.equal([[{
            ldap: true, username, ldapPass: password, ldapOptions: {},
          }]])
          expect(visible('.notification').textContent.trim()).to.equal(t('login.403'))
          expect(FlowRouter.getRouteName()).to.equal('signIn')
          expect(Meteor.userId()).to.equal(uid)
        })
        for (const [error, message] of [
          [new Meteor.Error('LDAP-login-error', 'Local directory rejection', 'account-conflict'), t('login.ldap_account_conflict')],
          [new Meteor.Error('LDAP-login-error', 'Local directory rejection', 'missing-email'), t('login.ldap_missing_email')],
          [new Meteor.Error('LDAP-login-error', 'Local directory rejection', 'authentication-failed'), t('login.ldap_authentication_failed')],
          [{ error: 'local-directory-unavailable', message: 'Local directory temporarily unavailable' }, 'Local directory temporarily unavailable'],
        ]) {
          response = error
          const before = requests.length
          enabled('#signIn').click()
          await waitFor(() => {
            expect(requests).to.have.length(before + 1)
            expect(requests.at(-1)).to.deep.equal([{ ldap: true, username, ldapPass: password, ldapOptions: {} }])
            expect(visible('.notification').textContent.trim()).to.equal(message)
            expect(visible('#at-field-email').value).to.equal(username)
            expect(FlowRouter.getRouteName()).to.equal('signIn')
            expect(Meteor.userId()).to.equal(uid)
          })
        }
      } finally {
        Accounts.callLoginMethod = originalLoginMethod
        await Meteor.callAsync('updateGlobalSettings', [{ name: setting, value: originalEnabled }])
        await waitFor(() => expect(Globalsettings.findOne({ name: setting })?.value).to.equal(originalEnabled))
        if (originalAdapter === undefined) delete Meteor.loginWithLDAP
        else Meteor.loginWithLDAP = originalAdapter
        FlowRouter.go('administration')
        await waitFor(() => visible('#globalsettings.active.show'))
      }
    })

    it('saves OIDC form values as typed settings without starting a sign-in', async function () {
      const setting = 'enableOpenIDConnect'
      const original = Globalsettings.findOne({ name: setting })?.value
      expect(original).to.equal(false)
      expect(document.querySelector('#oidc-tab')).to.equal(null)
      const previousCall = Meteor.call
      const submitted = []
      const setEnabled = async value => {
        await Meteor.callAsync('updateGlobalSettings', [{ name: setting, value }])
        await waitFor(() => expect(Globalsettings.findOne({ name: setting })?.value).to.equal(value))
      }

      try {
        await setEnabled(true)
        await waitFor(() => enabled('#oidc-tab'))
        const tab = await openAdminTab('oidc')
        const input = property => '#configure-oidc-' + property
        await waitFor(() => {
          expect(visible('.url', tab).textContent.trim()).to.equal(Meteor.absoluteUrl({ replaceLocalhost: true }) + '_oauth/oidc')
          visible(input('clientId'), tab)
        })
        const values = {
          clientId: 'offline-oidc-form-fixture',
          serverUrl: 'https://identity.example.invalid',
          authorizationEndpoint: '/authorize',
          tokenEndpoint: '/token',
          userinfoEndpoint: '/userinfo',
          idTokenWhitelistFields: 'sub email',
          requestPermissions: 'openid profile email',
          loginStyle: 'redirect',
        }
        for (const [property, value] of Object.entries(values)) fill(input(property), value, tab)
        expect(visible(input('secret'), tab).value).to.equal('')
        const autoInitiate = visible(input('autoInitiateLogin'), tab)
        const disableDefault = visible(input('disableDefaultLoginForm'), tab)
        expect(autoInitiate.checked).to.equal(false)
        expect(disableDefault.checked).to.equal(false)
        autoInitiate.click()
        expect(autoInitiate.checked).to.equal(true)
        // Capture the form's normal save request; no live provider is
        // configured and no sign-in option is enabled on the server.
        Meteor.call = function (method, ...args) {
          if (method !== 'updateOidcSettings') return previousCall.call(this, method, ...args)
          submitted.push(args[0])
          queueMicrotask(() => args.at(-1)(null))
        }
        const toast = document.querySelector('.toast')
        expect(toast, 'settings acknowledgement container').to.be.an.instanceof(HTMLElement)
        await waitFor(() => expect(toast.matches('.show, .showing')).to.equal(false))
        let acknowledgement
        const onShown = () => { acknowledgement = toast.querySelector('.toast-body')?.textContent.trim() }
        toast.addEventListener('shown.bs.toast', onShown)
        try {
          enabled('.js-update-oidc', tab).click()
          await waitFor(() => {
            expect(submitted).to.have.length(1)
            expect(submitted[0]).to.deep.equal({ configuration: {
              ...values,
              service: 'oidc',
              secret: '',
              autoInitiateLogin: true,
              disableDefaultLoginForm: false,
              idTokenWhitelistFields: ['sub', 'email'],
            } })
            expect(acknowledgement).to.equal(t('notifications.success'))
          })
        } finally {
          toast.removeEventListener('shown.bs.toast', onShown)
        }
      } finally {
        Meteor.call = previousCall
        await waitFor(() => enabled('#globalsettings-tab'))
        await openAdminTab('globalsettings')
        await setEnabled(original)
        await waitFor(() => expect(document.querySelector('#oidc-tab')).to.equal(null))
      }
    })

    it('renders the OIDC-only sign-in and builds a provider request without leaving titra', async function () {
      const setting = 'enableOpenIDConnect'
      const originalEnabled = Globalsettings.findOne({ name: setting })?.value
      const { configurations } = ServiceConfiguration
      const originalFindOne = configurations.findOne
      const originalLaunch = OAuth.launchLogin
      const calls = []
      const config = {
        service: 'oidc', clientId: 'offline time tracker', serverUrl: 'https://identity.example.invalid',
        authorizationEndpoint: '/authorize?tenant=example', requestPermissions: 'openid,email',
        loginStyle: 'popup', autoInitiateLogin: false, disableDefaultLoginForm: true,
      }
      expect(originalEnabled).to.equal(false)
      expect([false, 'false']).to.include(Globalsettings.findOne({ name: 'debugMode' })?.value)

      try {
        configurations.findOne = function (selector, ...options) {
          if (selector?.service === 'oidc') return config
          return originalFindOne.call(this, selector, ...options)
        }
        // Capture at the launch boundary. No popup, redirect, remote request or login occurs.
        OAuth.launchLogin = options => { calls.push(options) }
        await Meteor.callAsync('updateGlobalSettings', [{ name: setting, value: true }])
        await waitFor(() => {
          expect(Globalsettings.findOne({ name: setting })?.value).to.equal(true)
          expect(Meteor.loginWithOidc).to.be.a('function')
        })
        FlowRouter.go('signIn')
        await waitFor(() => {
          enabled('#oidc')
          expect(document.querySelector('#at-pwd-form, #at-signUp')).to.equal(null)
        })
        expect(calls).to.deep.equal([])
        enabled('#oidc').click()
        await waitFor(() => expect(calls).to.have.length(1))
        const options = calls[0]
        const url = new URL(options.loginUrl)
        expect(url.origin + url.pathname).to.equal('https://identity.example.invalid/authorize')
        expect(url.searchParams.get('tenant')).to.equal('example')
        expect(url.searchParams.get('client_id')).to.equal(config.clientId)
        expect(url.searchParams.get('response_type')).to.equal('code')
        expect(url.searchParams.get('scope')).to.equal('openid email')
        expect(url.searchParams.get('state')).to.be.a('string').and.not.to.equal('')
        expect(new URL(url.searchParams.get('redirect_uri')).pathname).to.equal('/_oauth/oidc')
        expect(options.loginStyle).to.equal('popup')
        expect(options.loginService).to.equal('oidc')
        expect(FlowRouter.getRouteName()).to.equal('signIn')
      } finally {
        OAuth.launchLogin = originalLaunch
        configurations.findOne = originalFindOne
        await Meteor.callAsync('updateGlobalSettings', [{ name: setting, value: originalEnabled }])
        await waitFor(() => expect(Globalsettings.findOne({ name: setting })?.value).to.equal(originalEnabled))
        FlowRouter.go('administration')
        await waitFor(() => visible('#globalsettings.active.show'))
      }
    })

    it('renders harmless custom HTML and CSS from the administration settings', async function () {
      const tab = await openAdminTab('globalsettings')
      const htmlInput = await waitFor(() => visible('#customHTML', tab))
      const cssInput = await waitFor(() => visible('#customCSS', tab))
      const setting = name => Globalsettings.findOne({ name })?.value
      expect(setting('customHTML')).to.equal('')
      expect(setting('customCSS')).to.equal('')
      const marker = 'local-branding-' + Random.id()
      const html = '<p data-branding-fixture="' + marker + '">Test instance banner</p>'
      const selector = '[data-branding-fixture="' + marker + '"]'
      const css = selector + ' { color: rgb(17, 81, 113); }'
      try {
        htmlInput.value = html
        cssInput.value = css
        enabled('.js-save', tab).click()
        await waitFor(() => {
          expect(setting('customHTML')).to.equal(html)
          expect(setting('customCSS')).to.equal(css)
          const banner = visible(selector)
          expect(banner.textContent).to.equal('Test instance banner')
          expect(getComputedStyle(banner).color).to.equal('rgb(17, 81, 113)')
        })
      } finally {
        for (const name of ['customHTML', 'customCSS']) {
          if (setting(name)) {
            enabled('.js-reset[data-setting-name="' + name + '"]', tab).click()
            await waitFor(() => expect(setting(name)).to.equal(''))
          }
        }
        // Remove only test-owned elements; these cases share the browser session.
        for (const banner of document.querySelectorAll(selector)) banner.parentElement.remove()
        for (const style of document.head.querySelectorAll('style')) {
          if (style.textContent === css) style.remove()
        }
      }
    })

    it('validates, saves, edits and removes a custom project field after transient write failures', async function () {
      const tab = await openAdminTab('customfields')
      const name = 'BillingCode' + Random.id()
      const desc = 'Test billing code'
      const updated = 'Updated billing code'
      const previousCall = Meteor.call
      let fieldId
      const failOnce = async (method, predicate, click) => {
        let delivered = false
        let attempted
        Meteor.call = function customFieldFixture(actual, ...args) {
          if (!attempted && actual === method && predicate(args[0])) {
            attempted = args[0]
            queueMicrotask(() => {
              args.at(-1)(new Meteor.Error('local-customfield-fixture', 'Simulated custom field write failure'))
              delivered = true
            })
            return
          }
          return previousCall.call(this, actual, ...args)
        }
        try {
          click()
          await waitFor(() => {
            expect(delivered, 'temporary failure delivered').to.equal(true)
            expect(attempted).to.be.an('object')
          })
          return attempted
        } finally {
          Meteor.call = previousCall
        }
      }
      try {
        enabled('[data-bs-target="#addCustomField"]', tab).click()
        const form = await waitFor(() => visible('#addCustomField.show', tab))
        enabled('.js-create-customfield', form).click()
        expect(visible('#customfieldName', form).classList.contains('is-invalid')).to.equal(true)
        fill('#customfieldName', name, form)
        enabled('.js-create-customfield', form).click()
        expect(visible('#customfieldDesc', form).classList.contains('is-invalid')).to.equal(true)
        fill('#customfieldDesc', desc, form)
        fill('#customfieldPossibleValues', 'Client,Internal', form)
        const create = () => enabled('.js-create-customfield', form).click()
        const payload = await failOnce('addCustomField', value => value?.name === name, create)
        expect(payload).to.include({ name, desc })
        expect(payload.possibleValues).to.deep.equal(['Client', 'Internal'])
        expect(findRow(tab, name)).to.equal(undefined)
        expect(visible('#customfieldName', form).value).to.equal(name)
        expect(visible('#customfieldDesc', form).value).to.equal(desc)
        create()
        const row = await waitFor(() => {
          const created = findRow(tab, name)
          expect(created).to.be.an.instanceof(HTMLTableRowElement)
          expect(created.cells[2].textContent.trim()).to.equal(desc)
          expect([...tab.querySelectorAll('tbody tr')].filter(candidate => candidate.cells[1]?.textContent.trim() === name)).to.have.length(1)
          return created
        })
        const edit = enabled('.js-edit-customfield', row)
        fieldId = edit.dataset.customfieldId
        expect(fieldId).to.be.a('string')
        let shown = false
        const dialog = tab.querySelector('.js-edit-customfield-modal')
        dialog.addEventListener('shown.bs.modal', () => { shown = true }, { once: true })
        edit.click()
        const modal = await waitFor(() => {
          expect(shown).to.equal(true)
          return visible('.js-edit-customfield-modal.show', tab)
        })
        expect(visible('#editCustomfieldName', modal).value).to.equal(name)
        expect(visible('#editCustomfieldPossibleValues', modal).value).to.equal('Client,Internal')
        fill('#editCustomfieldDesc', updated, modal)
        const update = () => enabled('.js-update-customfield', modal).click()
        expect(await failOnce('updateCustomField', value => value?._id === fieldId, update)).to.include({ _id: fieldId, desc: updated })
        expect(findRow(tab, name).cells[2].textContent.trim()).to.equal(desc)
        expect(visible('#editCustomfieldDesc', modal).value).to.equal(updated)
        update()
        const edited = await waitFor(() => {
          expect(modal.classList.contains('show')).to.equal(false)
          const candidate = findRow(tab, name)
          expect(candidate?.cells[2].textContent.trim()).to.equal(updated)
          return candidate
        })
        const remove = () => enabled('.js-remove-customfield', findRow(tab, name)).click()
        expect(await failOnce('removeCustomField', value => value?._id === fieldId, remove)).to.deep.equal({ _id: fieldId })
        expect(edited.isConnected).to.equal(true)
        expect(findRow(tab, name).cells[2].textContent.trim()).to.equal(updated)
        remove()
        await waitFor(() => expect(findRow(tab, name)).to.equal(undefined))
        fieldId = undefined
      } finally {
        Meteor.call = previousCall
        if (fieldId) await Meteor.callAsync('removeCustomField', { _id: fieldId })
      }
    })

    it('creates, edits, cancels and removes an inactive inbound definition without running it', async function () {
      const tab = await openAdminTab('inboundinterfaces')
      const name = 'Inactive inbound ' + Random.id()
      // This Blaze table inserts data rows directly under the table.
      const inboundRow = () => [...tab.querySelectorAll('table tr')]
        .find(row => row.cells[0]?.tagName === 'TD' && row.cells[0].textContent.trim() === name)
      const original = 'Original inbound fixture'
      const revised = 'Revised inbound fixture'
      const form = await waitFor(() => visible('form:has(#processData)', tab))
      fill('#name', name, form)
      fill('#description', original, form)
      visible('#processData', form).value = '// Inactive test fixture: no integrations'
      expect(visible('#isActive', form).checked).to.equal(false)
      enabled('.js-add-inbound-interface', form).click()
      const row = await waitFor(() => {
        const match = inboundRow()
        expect(match?.cells[1].textContent.trim()).to.equal(original)
        return match
      })
      const edit = () => enabled('.js-edit-inbound-interface', row).click()
      edit()
      expect(visible('#name', form).value).to.equal(name)
      expect(visible('#processData', form).value).to.equal('// Inactive test fixture: no integrations')
      expect(visible('#isActive', form).checked).to.equal(false)
      fill('#description', 'Unsaved change', form)
      enabled('.js-reset', form).click()
      enabled('.js-add-inbound-interface', form)
      expect(inboundRow().cells[1].textContent.trim()).to.equal(original)

      edit()
      fill('#description', revised, form)
      enabled('.js-update-inbound-interface', form).click()
      const edited = await waitFor(() => {
        const match = inboundRow()
        expect(match?.cells[1].textContent.trim()).to.equal(revised)
        return match
      })
      enabled('.js-edit-inbound-interface', edited).click()
      expect(visible('#description', form).value).to.equal(revised)
      expect(visible('#isActive', form).checked).to.equal(false)
      enabled('.js-reset', form).click()
      enabled('.js-remove-inbound-interface', edited).click()
      await waitFor(() => expect(inboundRow()).to.equal(undefined))
    })

    it('creates, updates and removes an inactive outbound definition after transient failures', async function () {
      const tab = await openAdminTab('outboundinterfaces')
      const name = 'Inactive outbound ' + Random.id()
      const original = 'Original outbound fixture'
      const revised = 'Revised outbound fixture'
      const form = await waitFor(() => visible('form:has(#processData)', tab))
      let id
      async function rejectOnce(methodName, draftDescription, selector) {
        const previousCall = Meteor.call
        const reason = 'Local outbound write unavailable ' + Random.id()
        let attempt
        Meteor.call = function rejectOutboundFixture(method, ...args) {
          if (!attempt && method === methodName && (args[0]?.name === name || (id && args[0]?._id === id))) {
            attempt = args[0]
            queueMicrotask(() => args.at(-1)(new Meteor.Error('local-outbound-write-fixture', reason)))
            return
          }
          return previousCall.call(this, method, ...args)
        }
        try {
          enabled(selector, selector.startsWith('.js-delete-') ? findRow(tab, name) : form).click()
          await waitFor(() => {
            if (methodName === 'outboundinterfaces.remove') {
              expect(attempt).to.deep.equal({ _id: id })
              expect(findRow(tab, name)?.cells[2].textContent.trim()).to.equal(draftDescription)
            } else {
              expect(attempt).to.include({ name, description: draftDescription, active: false })
              expect(visible('#description', form).value).to.equal(draftDescription)
              enabled(selector, form)
            }
            expect(document.querySelector('.toast-body')?.textContent).to.contain(reason)
          })
        } finally {
          Meteor.call = previousCall
        }
      }
      try {
        fill('#faIcon', 'fa-clock', form)
        fill('#name', name, form)
        fill('#description', original, form)
        visible('#processData', form).value = '// Inactive test fixture: no integrations'
        expect(visible('#isActive', form).checked).to.equal(false)
        await rejectOnce('outboundinterfaces.insert', original, '.js-create-outbound-interface')
        expect(findRow(tab, name)).to.equal(undefined)
        expect(visible('#faIcon', form).value).to.equal('fa-clock')
        enabled('.js-create-outbound-interface', form).click()
        const row = await waitFor(() => {
          const match = findRow(tab, name)
          expect(match?.cells[0].textContent.trim()).to.equal('fa-clock')
          expect(match.cells[2].textContent.trim()).to.equal(original)
          expect(match.querySelector('input[type=checkbox]').checked).to.equal(false)
          expect(visible('#name', form).value).to.equal('')
          return match
        })
        const edit = enabled('.js-edit-outbound-interface', row)
        id = edit.dataset.interfaceId
        edit.click()
        expect(visible('#faIcon', form).value).to.equal('fa-clock')
        expect(visible('#name', form).value).to.equal(name)
        expect(visible('#description', form).value).to.equal(original)
        expect(visible('#processData', form).value).to.equal('// Inactive test fixture: no integrations')
        fill('#faIcon', 'fa-list', form)
        fill('#description', revised, form)
        await rejectOnce('outboundinterfaces.update', revised, '.js-update-outbound-interface')
        expect(findRow(tab, name)?.cells[2].textContent.trim()).to.equal(original)
        expect(visible('#faIcon', form).value).to.equal('fa-list')
        enabled('.js-update-outbound-interface', form).click()
        const edited = await waitFor(() => {
          const match = findRow(tab, name)
          expect(match?.cells[0].textContent.trim()).to.equal('fa-list')
          expect(match.cells[2].textContent.trim()).to.equal(revised)
          expect(match.querySelector('input[type=checkbox]').checked).to.equal(false)
          return match
        })
        enabled('.js-edit-outbound-interface', edited).click()
        expect(visible('#description', form).value).to.equal(revised)
        await rejectOnce('outboundinterfaces.remove', revised, '.js-delete-outbound-interface')
        enabled('.js-delete-outbound-interface', edited).click()
        await waitFor(() => {
          expect(findRow(tab, name)).to.equal(undefined)
          expect(document.querySelector('.toast-body')?.textContent).to.equal(t('notifications.success'))
        })
        id = undefined
      } finally {
        if (id) await Meteor.callAsync('outboundinterfaces.remove', { _id: id })
      }
      await waitFor(() => expect(findRow(tab, name)).to.equal(undefined))
    })

    it('creates, edits, cancels and removes an inactive webhook verification definition without running it', async function () {
      const fixtureName = 'Local definition ' + Random.id()
      const domain = 'local-fixture.invalid'
      const script = 'return null'
      const setting = () => Globalsettings.findOne({ name: 'enableUserActionVerification' })?.value
      const previous = setting()
      const updateSetting = value => Meteor.callAsync('updateGlobalSettings', [{ name: 'enableUserActionVerification', value }])
      let fixtureId
      try {
        await updateSetting(true)
        await waitFor(() => enabled('#webhookverification-tab'))
        const tab = await openAdminTab('webhookverification')
        const form = await waitFor(() => visible('#addWebhookVerification form', tab))
        const create = () => enabled('.js-add-webhook-verification', form)
        const update = () => enabled('.js-update-webhook-verification', form)
        const value = field => visible(field, form).value
        const current = () => WebhookVerification.findOne({ name: fixtureName })
        expect(visible('#isActive', form).checked).to.equal(false)
        fill('#name', fixtureName, form)
        const toast = document.querySelector('.toast')
        expect(toast, 'Bootstrap toast container').to.be.an.instanceof(HTMLElement)
        await waitFor(() => expect(toast.matches('.show, .showing')).to.equal(false))
        let validationMessage
        const onShow = () => { validationMessage = toast.querySelector('.toast-body')?.textContent.trim() }
        toast.addEventListener('show.bs.toast', onShow)
        try {
          create().click()
          await waitFor(() => expect(validationMessage).to.equal(t('notifications.fields_required')))
          expect(current()).to.equal(undefined)
        } finally {
          toast.removeEventListener('show.bs.toast', onShow)
        }

        fill('#description', 'Inactive draft', form)
        fill('#allowedDomains', domain, form)
        fill('#verificationPeriod', '', form)
        fill('#urlParam', '', form)
        const process = visible('#processData', form)
        process.value = script
        process.dispatchEvent(new Event('input', { bubbles: true }))
        await rejectOnceWithToast('webhookverification.insert', payload => payload?.name === fixtureName && payload.active === false,
          () => create().click(), 'Local webhook create unavailable')
        expect(current()).to.equal(undefined)
        expect(value('#name')).to.equal(fixtureName)
        expect(value('#description')).to.equal('Inactive draft')
        expect(value('#processData')).to.equal(script)
        create().click()
        await waitFor(() => {
          expect(current()).to.include({ allowedDomains: domain, verificationPeriod: 30, urlParam: 'client_reference_id', active: false, processData: script })
          expect(value('#name')).to.equal('')
        })
        fixtureId = current()._id

        const editSelector = '.js-edit-webhook-verification[data-interface-id="' + fixtureId + '"]'
        const edit = () => enabled(editSelector, tab).click()
        const open = async () => {
          edit()
          await waitFor(() => {
            update()
            expect(value('#name')).to.equal(fixtureName)
            expect(value('#allowedDomains')).to.equal(domain)
            expect(value('#processData')).to.equal(script)
            expect(visible('#isActive', form).checked).to.equal(false)
          })
        }
        await open()
        fill('#description', 'Discard this description', form)
        enabled('.js-reset', form).click()
        await waitFor(() => {
          create()
          expect(value('#name')).to.equal('')
          expect(current()?.description).to.equal('Inactive draft')
        })
        await open()
        // A missing required description must not overwrite the saved draft.
        fill('#description', '', form)
        await waitFor(() => expect(toast.matches('.show, .showing')).to.equal(false))
        validationMessage = undefined
        toast.addEventListener('show.bs.toast', onShow)
        try {
          update().click()
          await waitFor(() => expect(validationMessage).to.equal(t('notifications.fields_required')))
          expect(current()?.description).to.equal('Inactive draft')
        } finally {
          toast.removeEventListener('show.bs.toast', onShow)
        }
        fill('#description', 'Revised inactive draft', form)
        fill('#verificationPeriod', '45', form)
        await rejectOnceWithToast('webhookverification.update', payload => payload?._id === fixtureId && payload.active === false,
          () => update().click(), 'Local webhook update unavailable')
        expect(current()?.description).to.equal('Inactive draft')
        expect(value('#description')).to.equal('Revised inactive draft')
        expect(value('#verificationPeriod')).to.equal('45')
        update().click()
        await waitFor(() => {
          create()
          expect(current()).to.include({ description: 'Revised inactive draft', verificationPeriod: 45, active: false })
          expect(visible(editSelector, tab).closest('tr').textContent).to.contain('Revised inactive draft')
        })

        const remove = () => enabled('.js-remove-webhook-verification[data-interface-id="' + fixtureId + '"]', tab)
        const previousConfirm = window.confirm
        try {
          window.confirm = () => false
          remove().click()
          expect(current()?._id).to.equal(fixtureId)
          window.confirm = () => true
          await rejectOnceWithToast('webhookverification.remove', payload => payload?._id === fixtureId,
            () => remove().click(), 'Local webhook removal unavailable')
          expect(current()?._id).to.equal(fixtureId)
          expect(current()?.active).to.equal(false)
          expect(visible(editSelector, tab).isConnected).to.equal(true)
          remove().click()
        } finally {
          window.confirm = previousConfirm
        }
        await waitFor(() => {
          expect(current()).to.equal(undefined)
          expect(tab.querySelector(editSelector)).to.equal(null)
        })
      } finally {
        const fixture = WebhookVerification.findOne({ name: fixtureName })
        if (fixture) await Meteor.callAsync('webhookverification.remove', { _id: fixture._id })
        await updateSetting(previous)
        await waitFor(() => expect(setting()).to.equal(previous))
        FlowRouter.go('administration', {}, { activeTab: 'globalsettings-tab' })
        await waitFor(() => visible('#globalsettings #enableTaskPlanning'))
      }
    })

    it('recovers user statistics on reopening the administration after a local read failure', async function () {
      await openAdminTab('globalsettings')
      const ownerId = Meteor.userId()
      const email = Meteor.user()?.emails?.[0]?.address
      expect(email).to.match(/^titra-client-[A-Za-z0-9]+@example\.invalid$/)
      const previousCall = Meteor.call
      let delivered = false
      let attempted = false
      Meteor.call = function localUserStatsUnavailable(method, ...args) {
        if (!attempted && method === 'adminUserStats') {
          attempted = true
          queueMicrotask(() => {
            args.at(-1)(new Meteor.Error('local-user-stats-fixture', 'Local user statistics unavailable'))
            delivered = true
          })
          return
        }
        return previousCall.call(this, method, ...args)
      }
      try {
        const tab = await openAdminTab('users')
        await waitFor(() => {
          expect(delivered).to.equal(true)
          expect(visible('.js-admin-users', tab).textContent.trim()).to.equal('0')
          expect(findRow(tab, email)).to.be.an.instanceof(HTMLTableRowElement)
          expect(Meteor.userId()).to.equal(ownerId)
        })
      } finally {
        Meteor.call = previousCall
      }
      await openAdminTab('globalsettings')
      await waitFor(() => visible('#globalsettings #enableTaskPlanning'))
      const tab = await openAdminTab('users')
      const stats = await Meteor.callAsync('adminUserStats')
      await waitFor(() => {
        for (const [selector, value] of [
          ['.js-total-users', stats.totalUsers],
          ['.js-new-users', stats.newUsers],
          ['.js-admin-users', stats.adminUsers],
          ['.js-inactive-users', stats.inactiveUsers],
        ]) {
          expect(visible(selector, tab).textContent.trim()).to.equal(String(value))
        }
        expect(stats.totalUsers).to.be.greaterThan(0)
        expect(findRow(tab, email)).to.be.an.instanceof(HTMLTableRowElement)
      })
    })

    it('finds users by name or email and changes only the selected account role', async function () {
      const tab = await openAdminTab('users')
      const suffix = Random.id().toLowerCase()
      const wanted = 'Client QA+ ' + suffix
      const other = 'Client QAA ' + suffix
      const targetEmail = 'literal-' + suffix + '@example.invalid'
      const otherEmail = 'similar-' + suffix + '@example.invalid'
      const fixtures = []
      const setup = { password: 'LocalFixturesOnly-' + suffix, isAdmin: false,
        currentLanguageProject: 'Project', currentLanguageProjectDesc: 'Test fixture' }
      const search = visible('#userSearch', tab)
      const enter = () => search.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', keyCode: 13, bubbles: true }))
      const blur = () => search.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
      const matching = () => [...tab.querySelectorAll('tbody tr')].map(row => row.cells[2].textContent.trim())
      try {
        for (const [name, email] of [[wanted, targetEmail], [other, otherEmail]]) {
          fixtures.push(await Meteor.callAsync('adminCreateUser', { ...setup, name, email }))
        }
        await waitFor(() => expect(matching()).to.include.members([targetEmail, otherEmail]))
        const limit = visible('#limitpicker', tab)
        limit.value = '10'
        limit.dispatchEvent(new Event('change', { bubbles: true }))
        await waitFor(() => expect(FlowRouter.getQueryParam('limit')).to.equal('10'))

        fill('#userSearch', 'qa+ ' + suffix, tab)
        enter()
        await waitFor(() => expect(matching()).to.deep.equal([targetEmail]))
        const target = () => findRow(tab, targetEmail)
        enabled('.js-make-admin', target()).click()
        await waitFor(() => {
          expect(Meteor.users.findOne(fixtures[0])?.isAdmin).to.equal(true)
          visible('.js-remove-admin', target())
        })

        fill('#userSearch', otherEmail.toUpperCase(), tab)
        blur()
        await waitFor(() => {
          expect(matching()).to.deep.equal([otherEmail])
          expect(Meteor.users.findOne(fixtures[1])?.isAdmin).to.equal(false)
          visible('.js-make-admin', findRow(tab, otherEmail))
        })

        fill('#userSearch', '', tab)
        enter()
        await waitFor(() => expect(matching()).to.include.members([targetEmail, otherEmail]))
        enabled('.js-remove-admin', target()).click()
        await waitFor(() => {
          expect(Meteor.users.findOne(fixtures[0])?.isAdmin).to.equal(false)
          visible('.js-make-admin', target())
          expect(Meteor.user().isAdmin).to.equal(true)
        })
      } finally {
        fill('#userSearch', '', tab)
        blur()
        FlowRouter.setQueryParams({ limit: '25' })
        for (const userId of fixtures) await Meteor.callAsync('adminDeleteUser', { userId })
      }
    })

    it('creates, deactivates, reactivates and deletes a regular test user', async function () {
      const tab = await openAdminTab('users')
      await waitFor(() => expect(visible('.js-admin-users', tab).textContent.trim()).to.equal('1'))
      const name = 'Client fixture ' + Random.id()
      const email = 'titra-fixture-' + Random.id() + '@example.invalid'
      enabled('[data-bs-target="#createUser"]', tab).click()
      const form = await waitFor(() => visible('#createUser.show', tab))
      fill('#email', 'invalid', form)
      enabled('#js-create-user', form).click()
      expect(visible('#email', form).classList.contains('is-invalid')).to.equal(true)
      fill('#name', name, form)
      fill('#email', email, form)
      enabled('.js-generate-password', form).click()
      expect(visible('#password', form).value.length).to.be.greaterThan(0)
      await rejectOnceWithToast('adminCreateUser', payload => payload?.email === email && payload.isAdmin === false,
        () => enabled('#js-create-user', form).click(), 'Local user create unavailable')
      expect(findRow(tab, email)).to.equal(undefined)
      expect(visible('#name', form).value).to.equal(name)
      expect(visible('#email', form).value).to.equal(email)
      expect(visible('#password', form).value.length).to.be.greaterThan(0)
      enabled('#js-create-user', form).click()
      const userRow = () => {
        const row = findRow(tab, email)
        expect(row).to.be.an.instanceof(HTMLTableRowElement)
        expect(row.cells[1].textContent.trim()).to.equal(name)
        return row
      }
      const activeUser = await waitFor(userRow)
      visible('.js-make-admin', activeUser)
      const fixtureId = enabled('.js-delete', activeUser).dataset.id
      expect(fixtureId).not.to.equal(Meteor.userId())
      const fixture = () => Meteor.users.findOne(fixtureId)
      const click = selector => enabled(selector, userRow()).click()
      async function rejectUserChange(methodName, predicate, action) {
        const previousCall = Meteor.call
        let attempted = false
        let delivered = false
        Meteor.call = function localUserChangeUnavailable(method, ...args) {
          if (!attempted && method === methodName && args[0]?.userId === fixtureId && predicate(args[0])) {
            attempted = true
            queueMicrotask(() => {
              args.at(-1)(new Meteor.Error('local-user-change-fixture', 'Local user change unavailable'))
              delivered = true
            })
            return
          }
          return previousCall.call(this, method, ...args)
        }
        try {
          action()
          await waitFor(() => expect(delivered).to.equal(true))
        } finally {
          Meteor.call = previousCall
        }
      }
      try {
        await rejectUserChange('adminToggleUserState', args => args.inactive === true, () => click('.js-activate-user'))
        visible('.js-activate-user', userRow())
        expect(fixture()?.inactive || false).to.equal(false)
        click('.js-activate-user')
        await waitFor(() => {
          enabled('.js-deactivate-user', userRow())
          expect(fixture()?.inactive).to.equal(true)
        })
        await rejectUserChange('adminToggleUserState', args => args.inactive === false, () => click('.js-deactivate-user'))
        visible('.js-deactivate-user', userRow())
        expect(fixture()?.inactive).to.equal(true)
        click('.js-deactivate-user')
        await waitFor(() => {
          visible('.js-activate-user', userRow())
          expect(fixture()?.inactive).to.equal(false)
        })
        const confirm = window.confirm
        try {
          window.confirm = () => false
          click('.js-delete')
          expect(fixture()?._id).to.equal(fixtureId)
          window.confirm = () => true
          await rejectUserChange('adminDeleteUser', () => true, () => click('.js-delete'))
          expect(fixture()?._id).to.equal(fixtureId)
          expect(userRow().isConnected).to.equal(true)
          click('.js-delete')
        } finally {
          window.confirm = confirm
        }
        await waitFor(() => {
          expect(findRow(tab, email)).to.equal(undefined)
          expect(fixture()).to.equal(undefined)
        })
      } finally {
        if (fixture()) await Meteor.callAsync('adminDeleteUser', { userId: fixtureId })
      }
    })
  })
}
