import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { webhookAuthConfiguration, verifyWebhookBearer, verifyWebhookStripe } from '../../server/webhookAuthentication.js'

describe('Webhook authentication configuration (server)', function () {
  it('requires exactly one configured server credential', function () {
    const token = 'fixture-test-token-12345678901234567890'
    const secret = 'whsec_testfixture'
    assert.equal(webhookAuthConfiguration({}), null)
    assert.equal(webhookAuthConfiguration({ TITRA_WEBHOOK_TOKEN: 'short' }), null)
    assert.equal(webhookAuthConfiguration({ TITRA_WEBHOOK_TOKEN: token, TITRA_WEBHOOK_STRIPE_SIGNING_SECRET: secret }), null)
    assert.deepEqual(webhookAuthConfiguration({ TITRA_WEBHOOK_TOKEN: token }), { mode: 'bearer', secret: token })
    assert.deepEqual(webhookAuthConfiguration({ TITRA_WEBHOOK_STRIPE_SIGNING_SECRET: secret }), { mode: 'stripe', secret })
    assert.equal(verifyWebhookBearer(`Bearer ${token}`, token), true)
    assert.equal(verifyWebhookBearer(undefined, token), false)
  })

  it('accepts a current legitimate Stripe signature and handles omitted metadata', function () {
    const secret = 'whsec_syntheticfixture'
    const timestamp = 1760000000
    const body = Buffer.from('{ "note": "Überprüfung" }\n')
    const signature = createHmac('sha256', secret).update(`${timestamp}.`).update(body).digest('hex')
    assert.equal(verifyWebhookStripe(`t=${timestamp},v1=${signature},destination=fixture`, body, secret, timestamp * 1000), true)
    assert.equal(verifyWebhookStripe(undefined, body, secret, timestamp * 1000), false)
    assert.equal(verifyWebhookStripe(`t=${timestamp},v1=${signature}`, body, secret, (timestamp + 301) * 1000), false)
  })
})
