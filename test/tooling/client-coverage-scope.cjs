const path = require('node:path')

// Browser entry points outside the UI directories are explicit so additions
// to the production runtime cannot silently vanish from the coverage metric.
const browserEntries = [
  'imports/utils/autocomplete.js',
  'imports/utils/debugLog.js',
  'imports/utils/excelExport.js',
  'imports/utils/frontend_helpers.js',
  'imports/utils/frappecharts.js',
  'imports/utils/google/google_client.js',
  'imports/utils/hex2rgba.js',
  'imports/utils/holiday.js',
  'imports/utils/i18n.js',
  'imports/utils/ldap_client.js',
  'imports/utils/ldapLoginErrors.js',
  'imports/utils/reportdates.js',
  'imports/utils/oidc/oidc_client.js',
  'imports/utils/oidc/oidc_helper.js',
  'imports/utils/periodHelpers.js',
  'imports/utils/sanitizer.js',
  'imports/utils/timeentrydate.js',
  'public/sw.js',
]
const roots = ['client/**/*.js', 'imports/startup/client/**/*.js', 'imports/ui/**/*.js', ...browserEntries]

function isClientSource(filename) {
  const relative = filename.split(path.sep).join('/')
  if (/\.(?:app-)?(?:test|spec)s?\.js$/.test(relative)) return false
  return browserEntries.includes(relative) || /^(client|imports\/startup\/client|imports\/ui)\/.+\.js$/.test(relative)
}

module.exports = { roots, isClientSource }
