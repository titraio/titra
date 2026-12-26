import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { chromium } from 'playwright'

const origin = 'http://127.0.0.1:3116'
if (process.env.TITRA_DISPOSABLE_INSTANCE !== '1') {
  throw new Error('Start a fresh local titra instance on port 3116 and set TITRA_DISPOSABLE_INSTANCE=1.')
}

const browser = await chromium.launch()
const errors = []
async function isolatedPage() {
  const context = await browser.newContext({ timezoneId: 'UTC', locale: 'en-US', serviceWorkers: 'block' })
  await context.route('**/*', route =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  const page = await context.newPage()
  page.on('pageerror', error => errors.push(error.message))
  page.setDefaultTimeout(15000)
  return page
}

try {
  const owner = await isolatedPage()
  const id = randomUUID()
  const name = 'Shared project ' + id
  const task = 'Synthetic delivery ' + id
  const slug = 'local-shared-' + id
  const password = 'Smoke-only!Titra2026'
  await owner.goto(origin + '/join')
  await owner.locator('#at-field-name').fill('Browser Smoke')
  await owner.locator('#at-field-email').fill('titra-shared-' + id + '@example.invalid')
  await owner.locator('#at-field-password').fill(password)
  await owner.locator('#at-field-password-again').fill(password)
  await owner.locator('#register').click()
  await owner.locator('a#next[href$="/create/project"]').waitFor()

  await owner.goto(origin + '/create/project/')
  await owner.locator('#editProjectForm #richDesc [contenteditable="true"]').waitFor()
  await owner.locator('#editProjectForm #name').fill(name)
  await owner.locator('#editProjectForm #save').click()
  await owner.waitForURL(/\/edit\/project\/[a-zA-Z0-9]+$/)
  const edit = owner.url()
  const projectId = new URL(edit).pathname.split('/').pop()

  await owner.goto(origin + '/tracktime/' + projectId + '?view=d&date=2025-03-10')
  const form = owner.locator('form').filter({ has: owner.locator('.js-toggle-timecards') })
  await form.locator('.js-target-project[data-value="' + projectId + '"]').waitFor()
  await form.locator('.js-tasksearch-input').fill(task)
  await form.locator('#hours').fill('2.25')
  await form.locator('.js-save').click()
  await form.locator('.js-time-row').filter({ hasText: task }).waitFor()

  await owner.goto(edit)
  await owner.locator('#dashboards-tab').click()
  const dashboards = owner.locator('#dashboards')
  await dashboards.locator('.js-create-dashboard').click()
  const modal = dashboards.locator('.js-dashboard-modal.show')
  await modal.locator('#dashboardPeriod').selectOption('all')
  await modal.locator('#dashboard-slug').fill(slug)
  await modal.locator('.js-create-dashboard').click()
  const shareURL = new URL('/dashboard/' + slug, origin).href
  await owner.waitForFunction(url => document.querySelector('#dashboardURL')?.value === url, shareURL)

  // New browser context: not signed in, no shared cookies or local storage.
  const visitor = await isolatedPage()
  await visitor.goto(shareURL)
  await visitor.getByRole('heading', { name, exact: true }).waitFor()
  const row = visitor.locator('.list-group-item').filter({ hasText: task })
  await row.waitFor()
  assert.match((await row.innerText()).replace(/\s+/g, ' '), /\b2[.,]250*\b/)
  assert.equal(await visitor.locator('#pwInput').count(), 0)
  await visitor.locator('.js-linechart-container svg').waitFor()
  await visitor.locator('.js-piechart-container svg').waitFor()
  assert.deepEqual(errors, [], 'no uncaught browser errors')
  console.log('Shared-dashboard smoke passed: the signed-out visitor sees the shared sample booking and charts.')
} finally {
  await browser.close()
}
