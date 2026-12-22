import { Meteor } from 'meteor/meteor'
import { Email } from 'meteor/email'
import { getGlobalSettingAsync } from '../../../utils/server_method_helpers.js'

import de from '../../../ui/translations/de.json'
import en from '../../../ui/translations/en.json'
import es from '../../../ui/translations/es.json'
import fr from '../../../ui/translations/fr.json'
import ru from '../../../ui/translations/ru.json'
import ukr from '../../../ui/translations/ukr.json'
import zh from '../../../ui/translations/zh.json'

const languages = { de, en, es, fr, ru, ukr, zh }
const hour = 3600000
const activeTimer = { 'profile.timer_end': { $exists: false } }
const timerFields = {
  'profile.timer': '',
  'profile.timer_project': '',
  'profile.timer_task': '',
  'profile.timer_start_time': '',
  'profile.timer_custom_fields': '',
  'profile.timer_end': '',
  'profile.timer_notified': '',
}

/** A zero setting disables the corresponding timer policy. */
function isValidTimerHours(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 8760
}

function enabledHours(value) {
  return isValidTimerHours(value) && value > 0 ? value : 0
}

function timerEnd(profile, now, limit) {
  const started = profile.timer.getTime()
  if (profile.timer_end instanceof Date) return profile.timer_end
  return new Date(Math.min(now.getTime(), started + (limit ? limit * hour : Infinity)))
}

/** Atomically start a timer with a fresh context. A stopped draft must be recovered first. */
async function startUserTimer(userId, { timestamp, project, task, startTime, customFields }) {
  const fields = { 'profile.timer': timestamp }
  const unset = { ...timerFields }
  delete unset['profile.timer']
  for (const [key, value] of Object.entries({
    timer_project: project,
    timer_task: task,
    timer_start_time: startTime,
    timer_custom_fields: customFields,
  })) {
    if (value) {
      fields[`profile.${key}`] = value
      delete unset[`profile.${key}`]
    }
  }
  return Meteor.users.updateAsync({ _id: userId, 'profile.timer': null }, {
    $set: fields, $unset: unset,
  })
}

/** Stop and recover exactly one timer, even if a policy sweep runs concurrently. */
async function recoverUserTimer(userId, expectedTimestamp) {
  const limit = enabledHours(await getGlobalSettingAsync('timerAutoStopHours'))
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const user = await Meteor.users.findOneAsync(userId, { fields: { profile: 1 } })
    const profile = user?.profile
    if (!(profile?.timer instanceof Date)) return null
    if (expectedTimestamp && profile.timer.getTime() !== expectedTimestamp.getTime()) return null
    const end = timerEnd(profile, new Date(), limit)
    const selector = {
      _id: userId,
      'profile.timer': profile.timer,
      'profile.timer_end': profile.timer_end || { $exists: false },
    }
    // A competing sweep can change timer_end. Re-read rather than lose the capped duration.
    if (await Meteor.users.updateAsync(selector, { $unset: timerFields })) {
      return {
        startTime: profile.timer,
        duration: Math.max(0, end.getTime() - profile.timer.getTime()),
        project: profile.timer_project,
        task: profile.timer_task,
        entryStartTime: profile.timer_start_time,
        customFields: profile.timer_custom_fields,
      }
    }
  }
  return null
}

/** Stop overdue timers first, then claim and send at most one reminder per running timer. */
async function applyTimerPolicies({ now = new Date(), sendReminder = null, checkStop = true, checkReminders = true } = {}) {
  const stopHours = enabledHours(await getGlobalSettingAsync('timerAutoStopHours'))
  const reminderHours = enabledHours(await getGlobalSettingAsync('timerReminderHours'))
  const users = Meteor.users
  if (checkStop && stopHours) {
    const cutoff = new Date(now.getTime() - stopHours * hour)
    const overdue = users.find({ ...activeTimer, 'profile.timer': { $type: 'date', $lte: cutoff } }, {
      fields: { 'profile.timer': 1 },
    })
    for (const user of await overdue.fetchAsync()) {
      await users.updateAsync({ _id: user._id, 'profile.timer': user.profile.timer, ...activeTimer }, {
        $set: { 'profile.timer_end': new Date(user.profile.timer.getTime() + stopHours * hour) },
      })
    }
  }
  if (!checkReminders || !reminderHours || (!sendReminder && !process.env.MAIL_URL)) return
  const send = sendReminder || (async ({ recipient, user, hours }) => {
    const from = await getGlobalSettingAsync('fromAddress')
    const name = await getGlobalSettingAsync('fromName')
    if (!from) throw new Error('Missing sender address')
    const locale = user.profile.language === 'uk' ? 'ukr' : user.profile.language
    const strings = (languages[locale] || en).tracktime
    await Email.sendAsync({
      to: recipient,
      from: `${name} <${from}>`,
      subject: strings.timer_reminder_subject,
      text: strings.timer_reminder_body.replace('{hours}', String(hours)).replace('{url}', Meteor.absoluteUrl()),
    })
  })
  const cutoff = new Date(now.getTime() - reminderHours * hour)
  // Even if a stop scan is busy, do not send a running-timer email for an overdue stop.
  const timerRange = { $type: 'date', $lte: cutoff }
  if (stopHours) timerRange.$gt = new Date(now.getTime() - stopHours * hour)
  const due = users.find({
    ...activeTimer,
    inactive: { $ne: true },
    'profile.timer': timerRange,
    'profile.timer_notified': { $exists: false },
    'emails.address': { $exists: true },
  }, { fields: { 'profile.timer': 1, 'profile.language': 1, emails: 1 } })
  for (const user of await due.fetchAsync()) {
    const recipient = user.emails?.find((email) => email.verified)?.address || user.emails?.[0]?.address
    if (!recipient) continue
    const claimed = await users.updateAsync({
      _id: user._id,
      'profile.timer': user.profile.timer,
      ...activeTimer,
      'profile.timer_notified': { $exists: false },
    }, { $set: { 'profile.timer_notified': now } })
    if (!claimed) continue
    try {
      await send({ recipient, user, hours: reminderHours })
    } catch {
      // Do not repeatedly send after ambiguous SMTP failures; never log addresses or mail contents.
      console.warn('Timer reminder could not be sent')
    }
  }
}

/** Server-side scheduling also works while the browser is closed. */
function startTimerPolicyMonitor() {
  let stopping = false
  let sending = false
  const scan = async () => {
    if (!stopping) {
      stopping = true
      try {
        await applyTimerPolicies({ checkReminders: false })
      } catch {
        console.warn('Automatic timer stop check failed')
      } finally {
        stopping = false
      }
    }
    // A slow SMTP server must never delay the next automatic stop check.
    if (!sending) {
      sending = true
      try {
        await applyTimerPolicies({ checkStop: false })
      } catch {
        console.warn('Timer reminder check failed')
      } finally {
        sending = false
      }
    }
  }
  Meteor.setInterval(scan, 60000)
  scan()
}

export { applyTimerPolicies, isValidTimerHours, recoverUserTimer, startUserTimer, startTimerPolicyMonitor, timerEnd, enabledHours }
