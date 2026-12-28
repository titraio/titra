import { createHash, createHmac, timingSafeEqual } from 'node:crypto'

// The credentials are read only from the server environment and never added to
// the interface collection, Meteor methods, publications or processing scripts.
export function webhookAuthConfiguration(env = process.env) {
  const token = env.TITRA_WEBHOOK_TOKEN
  const stripeSecret = env.TITRA_WEBHOOK_STRIPE_SIGNING_SECRET
  if (token && stripeSecret) return null
  if (typeof token === 'string' && /^[A-Za-z0-9._~+/-]{32,}={0,2}$/.test(token)) {
    return { mode: 'bearer', secret: token }
  }
  if (typeof stripeSecret === 'string' && /^whsec_[A-Za-z0-9]+$/.test(stripeSecret)) {
    return { mode: 'stripe', secret: stripeSecret }
  }
  return null
}

export function verifyWebhookBearer(header, secret) {
  if (typeof header !== 'string') return false
  const match = /^Bearer ([A-Za-z0-9._~+/-]+=*)$/i.exec(header)
  if (!match) return false
  const digest = value => createHash('sha256').update(value, 'utf8').digest()
  return timingSafeEqual(digest(match[1]), digest(secret))
}

// Stripe signs the exact HTTP request bytes plus a timestamp. Only v1 is a
// valid scheme; unknown entries and extra active-key signatures are normal.
// See https://docs.stripe.com/webhooks#verify-manually
export function verifyWebhookStripe(header, body, secret, now = Date.now()) {
  if (typeof header !== 'string' || !Buffer.isBuffer(body)) return false
  const parts = header.split(',').map(part => part.trim())
  const times = parts.filter(part => part.startsWith('t='))
  if (times.length !== 1 || !/^t=[0-9]+$/.test(times[0])) return false
  const timestamp = times[0].slice(2)
  const seconds = Number(timestamp)
  if (!Number.isSafeInteger(seconds) || Math.abs(now / 1000 - seconds) > 300) return false
  const expected = createHmac('sha256', secret).update(`${timestamp}.`, 'utf8').update(body).digest()
  const signatures = parts.filter(part => /^v1=[a-fA-F0-9]{64}$/.test(part))
  return signatures.some(part => timingSafeEqual(expected, Buffer.from(part.slice(3), 'hex')))
}
