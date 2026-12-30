import { createServer } from 'node:http'
import { readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { chromium } from 'playwright'
import assert from 'node:assert/strict'

const require = createRequire(import.meta.url)
const { createInstrumenter } = require('istanbul-lib-instrument')

export async function testServiceWorker(coverageFile) {
  const path = 'public/sw.js'
  const original = await readFile(new URL('../../public/sw.js', import.meta.url), 'utf8')
  const offline = await readFile(new URL('../../public/offline.html', import.meta.url))
  const workerSource = coverageFile
    ? createInstrumenter({ esModules: false, coverageGlobalScope: 'self' }).instrumentSync(original, path)
    : original
  // Dedicated origin keeps the worker from controlling the Meteor driver.
  const onlineBody = '<!doctype html><title>Fixture online</title><p id="online">Online</p>'
  const server = createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    const url = new URL(req.url, 'http://127.0.0.1')
    if (url.pathname === '/sw.js') {
      res.setHeader('Content-Type', 'text/javascript; charset=utf-8')
      return res.end(workerSource)
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    if (url.pathname === '/offline.html') return res.end(offline)
    if (url.pathname === '/') return res.end(onlineBody)
    res.statusCode = 404
    return res.end()
  })
  let browser
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    const origin = 'http://127.0.0.1:' + server.address().port
    browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH })
    const context = await browser.newContext({ serviceWorkers: 'allow' })
    const page = await context.newPage()
    page.setDefaultTimeout(15000)
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(origin)
    await page.evaluate(() => navigator.serviceWorker.register('/sw.js'))
    await page.waitForFunction(url => navigator.serviceWorker.controller?.scriptURL === url, origin + '/sw.js')
    const worker = context.serviceWorkers().find(entry => entry.url() === origin + '/sw.js')
    assert.ok(worker)
    const count = () => worker.evaluate(key => self.__coverage__?.[key] ?? null, path)
    const installed = await count()
    assert.equal(Boolean(installed), Boolean(coverageFile))
    assert.deepEqual(await page.evaluate(async () => (await (await caches.open('offline')).keys())
      .map(request => request.url)), [origin + '/offline.html'])

    const navigate = async (label, selector) => {
      const result = await page.goto(origin + '/?phase=' + label)
      assert.equal(result?.status(), 200)
      assert.equal(result?.fromServiceWorker(), true)
      await page.locator(selector).waitFor()
    }
    await navigate('online', '#online')
    const online = await count()
    await context.setOffline(true)
    await navigate('offline', 'h1')
    assert.equal(await page.title(), 'titra | disconnected')
    assert.equal(await page.locator('#online').count(), 0)
    const off = await count()
    await context.setOffline(false)
    await navigate('recovered', '#online')
    assert.deepEqual(errors, [])
    if (coverageFile) {
      assert.ok(Object.keys(off.s).some(id => online.s[id] === 0 && off.s[id] > 0),
        'offline navigation executed statements not hit when online')
      await writeFile(coverageFile, JSON.stringify({ [path]: await count() }), { flag: 'wx' })
    }
    console.log('Additional browser test passed: service worker offline and recovery')
  } finally {
    try {
      await browser?.close()
    } finally {
      if (server.listening) await new Promise(resolve => server.close(resolve))
    }
  }
}
