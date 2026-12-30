import { expect } from 'chai'
import { Accounts } from 'meteor/accounts-base'
import { FlowRouter } from 'meteor/ostrio:flow-router-extra'
import { Meteor } from 'meteor/meteor'
import { t } from '../../imports/utils/i18n.js'
import { getUserTimeUnitAbbreviated, getUserTimeUnitVerbose } from '../../imports/utils/frontend_helpers.js'
import { enabled, fill, testAccountPassword, visible, waitFor } from './browser-helpers.js'

export function signedOutAccountCases() {
  it('does not expose personal time-unit labels before the visitor signs in', function () {
    expect(Meteor.userId()).to.equal(null)
    expect(getUserTimeUnitVerbose()).to.equal(false)
    expect(getUserTimeUnitAbbreviated()).to.equal(false)
  })

  it('shows the localized not-found page when anonymous demo access is disabled', async function () {
    expect(Meteor.userId()).to.equal(null)
    FlowRouter.go('/try')
    await waitFor(() => {
      expect(FlowRouter.getRouteName()).to.equal('try')
      const title = [...document.querySelectorAll('h3')].find(node => node.textContent.trim() === '404')
      expect(title).to.be.an.instanceof(HTMLElement)
      expect(title.getClientRects().length).to.be.greaterThan(0)
      expect(title.nextElementSibling.textContent.trim()).to.equal(t('globals.not_found'))
      expect(Meteor.userId()).to.equal(null)
    })
    FlowRouter.go('signIn')
    await waitFor(() => visible('#signIn'))
  })

  it('requires a password for sign-in and a valid email before requesting a reset', async function () {
    FlowRouter.go('register')
    await waitFor(() => visible('#register'))
    FlowRouter.go('signIn')
    await waitFor(() => visible('#at-field-password'))
    for (const selector of ['#at-field-email', '#at-field-password']) {
      expect(visible(selector).classList.contains('is-invalid')).to.equal(false)
    }
    fill('#at-field-email', 'signin-check@example.invalid')
    fill('#at-field-password', '')
    enabled('#signIn').click()
    expect(visible('#at-field-password').classList.contains('is-invalid')).to.equal(true)
    fill('#at-field-email', 'invalid')
    enabled('#at-forgotPwd').click()
    expect(visible('#at-field-email').classList.contains('is-invalid')).to.equal(true)
    expect(document.querySelector('.notification').classList.contains('d-none')).to.equal(true)
    expect(Meteor.userId()).to.equal(null)
  })

  it('submits the sign-in form with Enter and reports invalid credentials without leaving the page', async function () {
    FlowRouter.go('register')
    await waitFor(() => visible('#register'))
    FlowRouter.go('signIn')
    await waitFor(() => visible('#at-field-password'))
    const email = '#at-field-email'
    const password = '#at-field-password'
    fill(email, 'local-signin-not-provisioned@example.invalid')
    fill(password, '')
    enabled('#signIn').click()
    expect(visible(password).classList.contains('is-invalid')).to.equal(true)
    fill(password, testAccountPassword)
    const enter = new KeyboardEvent('keypress', { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true })
    visible(password).dispatchEvent(enter)
    expect(enter.defaultPrevented).to.equal(true)
    await waitFor(() => {
      expect(visible('.notification').textContent.trim()).to.equal(t('login.403'))
      expect(visible(email).classList.contains('is-invalid')).to.equal(false)
      expect(visible(password).classList.contains('is-invalid')).to.equal(false)
      expect(FlowRouter.getRouteName()).to.equal('signIn')
      expect(Meteor.userId()).to.equal(null)
    })
  })

  it('shows the password-reset acknowledgement for a valid synthetic email', async function () {
    // The address is not provisioned in the disposable test database, so no
    // message is sent. Exercise the normal form and its server callback.
    expect(Meteor.isAppTest).to.equal(true)
    expect(location.origin).to.equal('http://127.0.0.1:3110')
    FlowRouter.go('register')
    await waitFor(() => visible('#register'))
    FlowRouter.go('signIn')
    await waitFor(() => visible('#at-field-password'))
    const email = '#at-field-email'
    const password = '#at-field-password'
    fill(email, 'invalid')
    enabled('#at-forgotPwd').click()
    expect(visible(email).classList.contains('is-invalid')).to.equal(true)
    fill(email, 'local-reset-fixture-not-provisioned@example.invalid')
    fill(password, '')
    enabled('#signIn').click()
    expect(visible(password).classList.contains('is-invalid')).to.equal(true)
    enabled('#at-forgotPwd').click()
    await waitFor(() => {
      expect(visible('.notification').textContent.trim()).to.equal(t('login.reset_password_mail'))
      expect(visible(email).classList.contains('is-invalid')).to.equal(false)
      expect(visible(password).classList.contains('is-invalid')).to.equal(false)
      expect(Meteor.userId()).to.equal(null)
      expect(FlowRouter.getRouteName()).to.equal('signIn')
    })
  })

  it('validates the reset link form before submitting and shows an ordinary reset rejection', async function () {
    const originalReset = Accounts.resetPassword
    const token = 'nonfunctional-local-form-fixture'
    const calls = []
    const fields = ['#at-field-password', '#at-field-password-again']
    const open = async () => {
      FlowRouter.go('signIn')
      await waitFor(() => visible('#signIn'))
      FlowRouter.go('changePassword', { token })
      await waitFor(() => {
        visible('#changePassword')
        fields.forEach(selector => visible(selector))
        expect(document.querySelector('#at-field-current-password')).to.equal(null)
      })
    }
    Accounts.resetPassword = (submittedToken, password, callback) => {
      calls.push({ token: submittedToken, passwordMatches: password === testAccountPassword })
      queueMicrotask(() => callback({ error: 403 }))
    }
    try {
      await open()
      fields.forEach(selector => fill(selector, 'short'))
      enabled('#changePassword').click()
      expect(calls, 'no reset request for a short password').to.deep.equal([])
      fields.forEach(selector => expect(visible(selector).classList.contains('is-invalid')).to.equal(true))
      expect(visible('.notification').textContent.trim()).not.to.equal('')

      // Open the form again to simulate revisiting the reset link after fixing the input.
      await open()
      fields.forEach(selector => fill(selector, testAccountPassword))
      enabled('#changePassword').click()
      await waitFor(() => {
        expect(calls).to.deep.equal([{ token, passwordMatches: true }])
        expect(visible('.notification').textContent.trim()).to.equal(t('login.403'))
        expect(FlowRouter.getRouteName()).to.equal('changePassword')
        expect(Meteor.userId()).to.equal(null)
      })
    } finally {
      Accounts.resetPassword = originalReset
      FlowRouter.go('signIn')
      await waitFor(() => visible('#signIn'))
    }
  })

  it('prefills the registration email from sign-in and rejects mismatched passwords', async function () {
    const email = 'register-check@example.invalid'
    FlowRouter.go('signIn')
    await waitFor(() => visible('#at-signUp'))
    fill('#at-field-email', email)
    enabled('#at-signUp').click()
    await waitFor(() => {
      expect(FlowRouter.getRouteName()).to.equal('register')
      expect(visible('#at-field-email').value).to.equal(email)
    })
    fill('#at-field-password', testAccountPassword)
    fill('#at-field-password-again', testAccountPassword + 'x')
    enabled('#register').click()
    expect(visible('.notification').textContent.trim()).to.equal(t('login.password_mismatch'))
    for (const selector of ['#at-field-password', '#at-field-password-again']) {
      expect(visible(selector).classList.contains('is-invalid')).to.equal(true)
    }
    expect(Meteor.userId()).to.equal(null)
  })

  it('validates the registration email and retains entered details after a local submission failure', async function () {
    expect(Meteor.isAppTest).to.equal(true)
    expect(location.origin).to.equal('http://127.0.0.1:3110')
    const email = '#at-field-email'
    const name = '#at-field-name'
    const password = '#at-field-password'
    const again = '#at-field-password-again'
    const open = async () => {
      FlowRouter.go('signIn')
      await waitFor(() => visible('#at-signUp'))
      FlowRouter.go('register')
      await waitFor(() => visible('#register'))
    }
    const originalCreate = Accounts.createUser
    const requests = []
    Accounts.createUser = (options, callback) => {
      requests.push({ email: options.email, name: options.profile.name,
        matchingPassword: options.password === testAccountPassword })
      queueMicrotask(() => callback({ error: 403, reason: 'Local registration unavailable' }))
    }
    try {
      await open()
      fill(name, 'Local registration fixture')
      fill(email, 'invalid')
      fill(password, testAccountPassword)
      fill(again, testAccountPassword)
      enabled('#register').click()
      expect(visible(email).classList.contains('is-invalid')).to.equal(true)
      expect(visible('.notification').textContent.trim()).to.equal(t('login.invalid_email'))
      expect(requests).to.deep.equal([])
      expect(Meteor.userId()).to.equal(null)

      await open()
      fill(name, 'Local registration fixture')
      fill(email, 'registration-retry@example.invalid')
      fill(password, testAccountPassword)
      fill(again, testAccountPassword)
      enabled('#register').click()
      await waitFor(() => {
        expect(requests).to.deep.equal([{ email: 'registration-retry@example.invalid',
          name: 'Local registration fixture', matchingPassword: true }])
        expect(visible('.notification').textContent.trim()).to.equal(t('login.403') + ' (Local registration unavailable)')
        expect(visible(email).value).to.equal('registration-retry@example.invalid')
        expect(visible(name).value).to.equal('Local registration fixture')
        expect(visible(password).value).to.equal(testAccountPassword)
        expect(visible(again).value).to.equal(testAccountPassword)
        expect(Meteor.userId()).to.equal(null)
      })
    } finally {
      Accounts.createUser = originalCreate
      FlowRouter.go('signIn')
      await waitFor(() => visible('#signIn'))
    }
  })

  it('shows live password feedback and rejects a matching but too-short password', async function () {
    // Re-enter the registration template to clear the preceding form state.
    FlowRouter.go('signIn')
    await waitFor(() => visible('#at-signUp'))
    FlowRouter.go('register')
    await waitFor(() => visible('#at-field-password-again'))
    fill('#at-field-email', 'register-check@example.invalid')
    fill('#at-field-password', 'short')
    fill('#at-field-password-again', 'short')
    const password = visible('#at-field-password')
    password.dispatchEvent(new KeyboardEvent('keyup', { key: 't', bubbles: true }))
    expect(visible('.js-password-feedback').classList.contains('invalid-feedback')).to.equal(true)
    enabled('#register').click()
    expect(visible('.notification').textContent.trim()).not.to.equal('')
    expect(Meteor.userId()).to.equal(null)

    fill('#at-field-password', testAccountPassword)
    password.dispatchEvent(new KeyboardEvent('keyup', { key: 'a', bubbles: true }))
    expect(document.querySelector('.js-password-feedback').classList.contains('valid-feedback')).to.equal(true)
    expect(password.classList.contains('is-invalid')).to.equal(false)
    expect(visible('#at-field-password-again').classList.contains('is-invalid')).to.equal(false)
  })
}

async function makeAvatar(width, height) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  context.fillStyle = '#458abc'
  context.fillRect(0, 0, width, height)
  return new File([await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))],
    'test-avatar.png', { type: 'image/png' })
}

export function profileAvatarCases() {
  it('signs the registered local account in with its own password through the actual form', async function () {
    expect(Meteor.isAppTest).to.equal(true)
    expect(location.origin).to.equal('http://127.0.0.1:3110')
    const userId = Meteor.userId()
    const email = Meteor.user()?.emails?.[0]?.address
    expect(email).to.match(/^titra-client-[A-Za-z0-9]+@example\.invalid$/)
    FlowRouter.go('signIn')
    await waitFor(() => visible('#at-field-password'))
    fill('#at-field-email', email)
    fill('#at-field-password', testAccountPassword)
    enabled('#signIn').click()
    await waitFor(() => {
      expect(FlowRouter.getRouteName()).to.equal('projectlist')
      expect(Meteor.userId()).to.equal(userId)
      expect(Meteor.user()?.emails?.[0]?.address).to.equal(email)
      visible('#navbarDropdownMenuLink')
      visible('.js-project-list')
    })
    // Wait for the overview's actual lazy chart before the next test navigates.
    await waitFor(() => visible('.js-chart-container svg'))
  })

  it('shows a friendly not-found page for an outdated link without ending the session', async function () {
    const userId = Meteor.userId()
    expect(userId).to.be.a('string')
    const missingPage = () => {
      const title = [...document.querySelectorAll('h3')].find(node => node.textContent.trim() === '404')
      expect(title).to.be.an.instanceof(HTMLElement)
      expect(title.getClientRects().length).to.be.greaterThan(0)
      expect(title.nextElementSibling.textContent.trim()).to.equal(t('globals.not_found'))
      expect(Meteor.userId()).to.equal(userId)
    }
    const missingPath = '/outdated-workspace-link-local-test'
    FlowRouter.go(missingPath)
    await waitFor(() => {
      expect(location.pathname).to.equal(missingPath)
      missingPage()
    })
    FlowRouter.go('404')
    await waitFor(() => {
      expect(FlowRouter.getRouteName()).to.equal('404')
      missingPage()
    })
    // Signed-in users opening the demo URL return to their existing overview.
    FlowRouter.go('/try')
    await waitFor(() => {
      expect(location.pathname).to.equal('/')
      expect(document.title).to.equal('titra - overview')
      visible('#next[href$="/create/project"]')
      visible('.js-project-list')
      expect(Meteor.userId()).to.equal(userId)
      expect([...document.querySelectorAll('h3')].some(node => node.textContent.trim() === '404')).to.equal(false)
    })
    FlowRouter.go('profile')
    await waitFor(() => {
      visible('#avatarColor')
      expect(Meteor.userId()).to.equal(userId)
    })
  })


  it('generates different unsaved API tokens and leaves the saved preference unchanged', async function () {
    // The test only generates synthetic local values; no API request is made.
    expect(Meteor.isAppTest).to.equal(true)
    expect(location.origin).to.equal('http://127.0.0.1:3110')
    const before = Meteor.user()?.profile?.APItoken
    FlowRouter.go('settings')
    const field = await waitFor(() => visible('#titraAPItoken'))
    const savedValue = field.value
    enabled('#generateToken').click()
    const first = field.value
    expect(first).to.be.a('string').and.not.to.equal(savedValue)
    enabled('#generateToken').click()
    expect(field.value).to.be.a('string').and.not.to.equal(first)
    expect(Meteor.user()?.profile?.APItoken).to.equal(before)
    FlowRouter.go('profile')
    await waitFor(() => visible('#avatarColor'))
    FlowRouter.go('settings')
    await waitFor(() => expect(visible('#titraAPItoken').value).to.equal(savedValue))
  })

  it('returns from the profile to the previous settings page using its back button', async function () {
    const userId = Meteor.userId()
    FlowRouter.go('settings')
    await waitFor(() => {
      expect(visible('#holidayCountry').options.length).to.be.greaterThan(1)
      visible('#timeunit')
    })
    FlowRouter.go('profile')
    await waitFor(() => visible('#avatarColor'))
    enabled('form:has(#avatarColor) .js-backbutton').click()
    await waitFor(() => {
      expect(FlowRouter.getRouteName()).to.equal('settings')
      expect(visible('#holidayCountry').options.length).to.be.greaterThan(1)
      visible('#timeunit')
      expect(Meteor.userId()).to.equal(userId)
    })
  })

  it('persists a selected navigation time unit and restores it after a failed save', async function () {
    expect(Meteor.isAppTest).to.equal(true)
    expect(location.origin).to.equal('http://127.0.0.1:3110')
    const email = Meteor.user()?.emails?.[0]?.address
    expect(email).to.match(/^titra-client-[A-Za-z0-9]+@example\.invalid$/)
    FlowRouter.go('settings')
    const current = await waitFor(() => visible('#timeunit'))
    const before = current.value
    expect(['m', 'h', 'd']).to.include(before)
    enabled('#navbarDropdownMenuLink').click()
    const field = await waitFor(() => visible('#timeunitnavbar'))
    expect(field.value).to.equal(before)
    const next = before === 'm' ? 'h' : 'm'
    const original = Meteor.call
    const replies = []
    Meteor.call = function observeTimeUnitMethod(method, ...args) {
      if (method === 'updateTimeUnit') {
        const callback = args.at(-1)
        return original.call(this, method, ...args.slice(0, -1), (error, result) => {
          replies.push({ error: error?.error, reason: error?.reason })
          callback(error, result)
        })
      }
      return original.call(this, method, ...args)
    }
    try {
      field.value = next
      field.dispatchEvent(new Event('change', { bubbles: true }))
      await waitFor(() => expect(replies).to.have.length(1))
      expect(replies[0].error, replies[0].reason).to.equal(undefined)
      await waitFor(() => {
        expect(getComputedStyle(field).display).not.to.equal('none')
        expect(field.disabled).to.equal(false)
        expect(current.value).to.equal(next)
        expect(Meteor.user()?.profile?.timeunit).to.equal(next)
      })
      // A regular transient local method failure rolls back the visible menu
      // choice. Then the next actual server call restores the original unit.
      let errorDelivered = false
      let toastText
      const onShow = event => {
        if (event.target?.matches('.toast.bg-danger')) toastText = event.target.textContent
      }
      document.addEventListener('show.bs.toast', onShow, true)
      try {
        Meteor.call = function simulatedFailure(method, ...args) {
          if (method === 'updateTimeUnit') {
            queueMicrotask(() => {
              args.at(-1)(new Meteor.Error('fixture-timeunit-write'))
              errorDelivered = true
            })
            return undefined
          }
          return original.call(this, method, ...args)
        }
        field.value = before
        field.dispatchEvent(new Event('change', { bubbles: true }))
        await waitFor(() => {
          expect(errorDelivered).to.equal(true)
          expect(toastText).to.include(t('notifications.unknown_error'))
          expect(field.value).to.equal(next)
          expect(field.disabled).to.equal(false)
          expect(current.value).to.equal(next)
          expect(Meteor.user()?.profile?.timeunit).to.equal(next)
        })
      } finally {
        Meteor.call = original
        document.removeEventListener('show.bs.toast', onShow, true)
      }
      field.value = before
      field.dispatchEvent(new Event('change', { bubbles: true }))
      await waitFor(() => {
        expect(current.value).to.equal(before)
        expect(Meteor.user()?.profile?.timeunit).to.equal(before)
        expect(field.value).to.equal(before)
        expect(field.disabled).to.equal(false)
      })
    } finally { Meteor.call = original }
  })

  it('validates a password change and updates the signed-in test account', async function () {
    const userId = Meteor.userId()
    const replacement = 'Local-change-456!'
    const old = '#at-field-current-password'
    const next = '#at-field-password'
    const again = '#at-field-password-again'
    const open = async () => {
      FlowRouter.go('profile')
      await waitFor(() => visible('#avatarColor'))
      FlowRouter.go('changePassword')
      await waitFor(() => visible(old))
    }
    const enter = (current, password, confirmation = password) => {
      fill(old, current)
      fill(next, password)
      fill(again, confirmation)
    }
    const showStrength = (password, key, valid) => {
      fill(next, password)
      visible(next).dispatchEvent(new KeyboardEvent('keyup', { key: 'a', bubbles: true }))
      const feedback = document.querySelector('.js-password-feedback')
      expect(feedback.textContent).to.equal(t('login.password_' + key))
      expect(feedback.classList.contains('valid-feedback')).to.equal(valid)
      expect(visible(next).classList.contains('is-invalid')).to.equal(!valid)
    }
    const submit = () => enabled('#changePassword').click()
    const changed = async () => waitFor(() => {
      expect(FlowRouter.getRouteName()).to.equal('projectlist')
      expect(Meteor.userId()).to.equal(userId)
    })

    await open()
    enter(testAccountPassword, replacement, replacement + 'x')
    submit()
    expect(visible('.notification').textContent.trim()).to.equal(t('login.password_mismatch'))
    expect(visible(again).classList.contains('is-invalid')).to.equal(true)

    await open()
    showStrength('', 'insufficient', false)
    showStrength('abcdefgh', 'weak', true)
    showStrength('Testchange1', 'medium', true)
    showStrength(replacement, 'strong', true)
    enter(testAccountPassword, 'short')
    submit()
    expect(visible('.notification').textContent.trim()).to.equal(t('login.password_insufficient'))
    expect(FlowRouter.getRouteName()).to.equal('changePassword')

    await open()
    enter('Wrong-local-password', replacement)
    submit()
    await waitFor(() => {
      expect(visible('.notification').textContent.trim()).to.equal(t('login.403'))
      expect(FlowRouter.getRouteName()).to.equal('changePassword')
    })

    await open()
    enter(testAccountPassword, replacement)
    submit()
    await changed()

    // The test account is disposable, but the rest of the suite uses its
    // starting password. Restoring it also proves the replacement took effect.
    await open()
    enter(replacement, testAccountPassword)
    submit()
    await changed()
  })
  it('resizes uploaded avatars in both orientations, saves them and restores the initials', async function () {
    FlowRouter.go('/profile')
    await waitFor(() => visible('#avatarImage'))
    // Clicking the actual initials opens the file control. Observe its click
    // and prevent only the native file chooser in this browser test.
    let chooserOpened = false
    const chooser = visible('#avatarImage')
    const nativePicker = event => {
      chooserOpened = true
      event.preventDefault()
    }
    chooser.addEventListener('click', nativePicker, { once: true })
    try {
      visible('form:has(#avatarImage) svg.rounded').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
      await waitFor(() => expect(chooserOpened).to.equal(true))
    } finally {
      chooser.removeEventListener('click', nativePicker)
    }
    async function applyProfileAction(selector) {
      const toast = document.querySelector('.toast-body')
      expect(toast).to.be.an.instanceof(HTMLElement)
      let acknowledged = false
      const observer = new MutationObserver(() => {
        acknowledged = toast.textContent === t('notifications.settings_saved_success')
      })
      observer.observe(toast, { childList: true, characterData: true, subtree: true })
      try {
        enabled(selector).click()
        // The success callback also hides the preview. Complete it before another upload.
        await waitFor(() => expect(acknowledged, 'profile update acknowledged').to.equal(true))
      } finally {
        observer.disconnect()
      }
    }
    for (const [width, height, expectedWidth, expectedHeight] of [
      [250, 100, 125, 50],
      [100, 250, 50, 125],
    ]) {
      const transfer = new DataTransfer()
      transfer.items.add(await makeAvatar(width, height))
      const input = visible('#avatarImage')
      input.files = transfer.files
      input.dispatchEvent(new Event('change', { bubbles: true }))
      const src = await waitFor(() => {
        const image = visible('#imagePreview img')
        expect([image.naturalWidth, image.naturalHeight]).to.deep.equal([expectedWidth, expectedHeight])
        expect(image.src).to.match(/^data:image\/png;base64,/)
        return image.src
      })
      await applyProfileAction('form:has(#avatarImage) .js-save')
      await waitFor(() => {
        expect(visible('#avatar').src).to.equal(src)
        expect(Meteor.user().profile.avatar).to.equal(src)
      })
      await applyProfileAction('#removeAvatar')
      await waitFor(() => {
        visible('form:has(#avatarImage) svg.rounded')
        expect(Meteor.user().profile.avatar || '').to.equal('')
      })
    }
  })

  it('keeps unsaved profile values after a temporary save failure and persists the retry', async function () {
    expect(Meteor.isAppTest).to.equal(true)
    const userId = Meteor.userId()
    const email = Meteor.user()?.emails?.[0]?.address
    expect(email).to.match(/^titra-client-[A-Za-z0-9]+@example\.invalid$/)
    FlowRouter.go('profile')
    const nameInput = await waitFor(() => visible('#name'))
    const previousName = nameInput.value
    const previousColor = visible('#avatarColor').value
    const nextName = previousName + ' Retry'
    const nextColor = previousColor === '#215380' ? '#358244' : '#215380'
    const save = () => enabled('form:has(#avatarColor) .js-save').click()
    const toast = document.querySelector('.toast')
    expect(toast).to.be.an.instanceof(HTMLElement)
    async function acknowledged(expected, click) {
      await waitFor(() => expect(toast.matches('.show, .showing')).to.equal(false))
      let message
      const shown = () => { message = toast.querySelector('.toast-body')?.textContent.trim() }
      toast.addEventListener('show.bs.toast', shown)
      try {
        click()
        await waitFor(() => expect(message).to.equal(t(expected)))
      } finally {
        toast.removeEventListener('show.bs.toast', shown)
      }
    }
    fill('#name', nextName)
    fill('#avatarColor', nextColor)
    const previousCall = Meteor.call
    let rejected = false
    Meteor.call = function localProfileFailure(method, ...args) {
      if (!rejected && method === 'updateProfile' && args[0]?.name === nextName) {
        expect(args[0].avatarColor).to.equal(nextColor)
        rejected = true
        queueMicrotask(() => args.at(-1)(new Meteor.Error('notifications.unknown_error', 'Local profile save unavailable')))
        return
      }
      return previousCall.call(this, method, ...args)
    }
    try {
      await acknowledged('notifications.unknown_error', save)
      expect(rejected).to.equal(true)
      expect(Meteor.userId()).to.equal(userId)
      expect(Meteor.user().profile.name).to.equal(previousName)
      expect(visible('#name').value).to.equal(nextName)
      expect(visible('#avatarColor').value).to.equal(nextColor)
    } finally {
      Meteor.call = previousCall
    }
    await acknowledged('notifications.settings_saved_success', save)
    await waitFor(() => {
      expect(Meteor.user().profile.name).to.equal(nextName)
      expect(Meteor.user().profile.avatarColor).to.equal(nextColor)
    })
    FlowRouter.go('settings')
    await waitFor(() => expect(visible('#holidayCountry').options.length).to.be.greaterThan(1))
    FlowRouter.go('profile')
    await waitFor(() => {
      expect(visible('#name').value).to.equal(nextName)
      expect(visible('#avatarColor').value).to.equal(nextColor)
    })
    fill('#name', previousName)
    fill('#avatarColor', previousColor)
    await acknowledged('notifications.settings_saved_success', save)
    await waitFor(() => {
      expect(Meteor.user().profile.name).to.equal(previousName)
      expect(Meteor.user().profile.avatarColor).to.equal(previousColor)
      expect(Meteor.userId()).to.equal(userId)
    })
  })
}
