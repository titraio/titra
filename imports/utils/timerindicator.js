import { Meteor } from 'meteor/meteor'
import { getGlobalSetting } from './frontend_helpers'

function isRecording() {
  const profile = Meteor.user()?.profile
  return Boolean(profile?.timer && !profile?.timer_end)
}

function setTimerAwareTitle(title) {
  const base = title.replace(/ 🔴$/, '')
  document.title = isRecording() ? `${base} 🔴` : base
}

// Keep the indicator tied to the stored timer, not the lifetime of a particular
// widget. A remote stop may unmount that widget before its own autorun runs.
function syncTimerIndicator() {
  setTimerAwareTitle(document.title)
  const recording = isRecording()
  const customLogo = getGlobalSetting('customLogo')
  const prefix = window.__meteor_runtime_config__?.ROOT_URL_PATH_PREFIX || ''
  for (const link of document.querySelectorAll("link[rel*='icon']")) {
    const rel = link.getAttribute('rel')
    let path = customLogo
    if (!path && (rel === 'icon' || rel === 'shortcut icon')) {
      const size = link.getAttribute('sizes')
      const suffix = size === '32x32' ? '-32x32.png' : size === '16x16' ? '-16x16.png' : '.ico'
      path = `${prefix}/favicons/favicon${recording ? '-record' : ''}${suffix}`
    } else if (!path && rel === 'apple-touch-icon') {
      path = `${prefix}/favicons/apple-touch-icon.png`
    }
    if (path && link.getAttribute('href') !== path) link.setAttribute('href', path)
  }
}

export { setTimerAwareTitle, syncTimerIndicator }
