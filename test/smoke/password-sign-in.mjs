import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { chromium } from 'playwright'

const origin = 'http://127.0.0.1:3116'
if (process.env.TITRA_DISPOSABLE_INSTANCE !== '1') {
  throw new Error('Start a fresh local titra instance on port 3116 and set TITRA_DISPOSABLE_INSTANCE=1.')
}

const browser = await chromium.launch()
try {
  const context = await browser.newContext({ serviceWorkers: 'block' })
  await context.route('**/*', route => {
    const destination = new URL(route.request().url())
    return destination.origin === origin ? route.continue() : route.abort()
  })
  const page = await context.newPage()
  page.setDefaultTimeout(15000)
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(error.message))
  const id = randomUUID()
  const email = 'titra-smoke-' + id + '@example.invalid'
  const password = 'Smoke-only!Titra2026'
  const name = 'Smoke project ' + id

  await page.goto(origin + '/join')
  await page.locator('#at-field-name').fill('Browser Smoke')
  await page.locator('#at-field-email').fill(email)
  await page.locator('#at-field-password').fill(password)
  await page.locator('#at-field-password-again').fill(password)
  await page.locator('#register').click()
  await page.locator('a#next[href$="/create/project"]').waitFor()

  await page.goto(origin + '/create/project/')
  await page.locator('#editProjectForm #richDesc [contenteditable="true"]').waitFor()
  await page.locator('#editProjectForm #name').fill(name)
  await page.locator('#editProjectForm #save').click()
  await page.waitForURL(/\/edit\/project\/[a-zA-Z0-9]+$/)

  await page.locator('#navbarDropdownMenuLink').click()
  await page.locator('.js-logout').click()
  await page.locator('#signIn').waitFor()
  assert.match(page.url(), /\/signIn(?:\?|$)/)

  await page.locator('#at-field-email').fill(email)
  await page.locator('#at-field-password').fill(password)
  await page.locator('#signIn').click()
  const project = page.locator('.js-project-list').getByText(name, { exact: false })
  await project.first().waitFor()
  await page.reload()
  await project.first().waitFor()
  assert.deepEqual(pageErrors, [], 'no uncaught browser errors')
  console.log('Password sign-in smoke passed: the saved project is visible after login and reload.')
} finally {
  await browser.close()
}
