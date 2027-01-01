import { AsyncLocalStorage } from 'node:async_hooks'

// Only trusted server code can set the provisioning origin. Do not rely on
// flags supplied in the options of Accounts.createUser or an anonymous login.
const provisioningOrigin = new AsyncLocalStorage()

export const runTrustedProvisioning = (origin, fn) => {
  if (!['admin', 'ldap'].includes(origin)) throw new Error('Invalid provisioning origin')
  return provisioningOrigin.run(origin, fn)
}

export const registrationOrigin = (options, user) => {
  const trusted = provisioningOrigin.getStore()
  if (trusted) return trusted
  if (user.services?.oidc) return 'oidc'
  if (options.anonymous === true && !user.services && !user.username && !user.emails) return 'anonymous'
  return 'password'
}

export const asEnabled = (value) => value === true || value === 'true'

// Disabling self-registration is distinct from administrator provisioning and
// an explicitly configured external identity provider.
export const mayCreateAccount = (origin, settings) => {
  switch (origin) {
    case 'admin': return true
    case 'ldap': return asEnabled(settings.enableLDAP)
    case 'oidc': return asEnabled(settings.enableOpenIDConnect)
    case 'anonymous': return asEnabled(settings.enableAnonymousLogins)
    case 'password': return settings.disableUserRegistration === false || settings.disableUserRegistration === 'false'
    default: return false
  }
}
