import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  ldapLoginErrorCode, ldapLoginErrorKey, ldapLoginErrorReason,
} from '../../imports/utils/ldapLoginErrors.js'

test('LDAP reason codes map to localizable login messages', () => {
  const cases = [
    [ldapLoginErrorReason.authenticationFailed, 'ldap_authentication_failed'],
    [ldapLoginErrorReason.accountConflict, 'ldap_account_conflict'],
    [ldapLoginErrorReason.missingEmail, 'ldap_missing_email'],
  ]
  for (const [details, key] of cases) {
    assert.equal(ldapLoginErrorKey({ error: ldapLoginErrorCode, details }), `login.${key}`)
  }
})

test('legacy and unknown LDAP details use a safe localized fallback', () => {
  for (const details of [undefined, 'unknown', '__proto__']) {
    assert.equal(
      ldapLoginErrorKey({ error: ldapLoginErrorCode, details }),
      'login.ldap_authentication_failed',
    )
  }
})

test('password and OIDC errors are not handled as LDAP errors', () => {
  assert.equal(ldapLoginErrorKey({ error: 403 }), undefined)
  assert.equal(ldapLoginErrorKey({ error: 'oidc-error' }), undefined)
  assert.equal(ldapLoginErrorKey(null), undefined)
})

test('every selectable locale covers the reference catalog and messages changed by this PR', () => {
  const root = new URL('../../', import.meta.url)
  const dir = new URL('imports/ui/translations/', root)
  const settings = readFileSync(new URL('imports/ui/pages/settings.html', root), 'utf8')
  const select = settings.match(/<select[^>]*id="language">([\s\S]*?)<\/select>/)?.[1]
  assert.ok(select, 'language picker')
  const locales = [...select.matchAll(/<option value="([^"]+)"/g)]
    .map(([, locale]) => locale).filter((locale) => locale !== 'auto')
  const translateCatalogName = (locale) => locale === 'uk' ? 'ukr' : locale
  const files = readdirSync(dir).filter((name) => name.endsWith('.json')).sort()
  assert.deepEqual(locales.map((locale) => `${translateCatalogName(locale)}.json`).sort(), files)

  const english = JSON.parse(readFileSync(new URL('en.json', dir), 'utf8'))
  const leafKeys = (object) => Object.entries(object).flatMap(([key, value]) => (
    value && typeof value === 'object'
      ? leafKeys(value).map((child) => `${key}.${child}`) : [key]
  ))
  const keys = new Set([...leafKeys(english),
    'dashboard.slugTaken', 'dashboard.slugSanitized', 'dashboard.updateFailed',
    'dashboard.updatedSuccessfully', 'dashboard.removeDashboardFailed',
    'dashboard.removedSuccessfully', 'notifications.success', 'settings.ru',
    'login.ldap_account_conflict', 'login.ldap_missing_email', 'login.ldap_authentication_failed',
  ])
  for (const locale of files) {
    const translations = JSON.parse(readFileSync(new URL(locale, dir), 'utf8'))
    for (const key of keys) {
      const value = key.split('.').reduce((entry, part) => entry?.[part], translations)
      // A DataTables postfix may intentionally be empty in every language.
      if (key === 'tabular.sInfoPostFix') assert.equal(typeof value, 'string', `${locale}: ${key}`)
      else assert.ok(typeof value === 'string' && value.trim() && value !== key, `${locale}: missing ${key}`)
    }
  }
})
