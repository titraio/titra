import { Meteor } from 'meteor/meteor'
import { Email } from 'meteor/email'
import { Random } from 'meteor/random'
import Projects from '../../projects/projects.js'
import Timecards from '../../timecards/timecards.js'
import { checkTimeEntryRule, insertTimeCard } from '../../timecards/server/methods.js'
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
  'profile.timer_entry_date': '',
  'profile.timer_entry_day': '',
  'profile.timer_task_rate': '',
  'profile.timer_booking_id': '',
  'profile.timer_booking_claim': '',
  'profile.timer_booking_writing': '',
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
async function startUserTimer(userId, { timestamp, project, task, startTime, customFields, entryDate, entryDay, taskRate }) {
  const fields = { 'profile.timer': timestamp }
  const unset = { ...timerFields }
  delete unset['profile.timer']
  for (const [key, value] of Object.entries({
    timer_project: project,
    timer_task: task,
    timer_start_time: startTime,
    timer_custom_fields: customFields,
    timer_entry_date: entryDate,
    timer_entry_day: entryDay,
    timer_task_rate: taskRate,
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

/** Reserve a single durable booking ID as part of the automatic stop transition. */
async function freezeOverdueTimer(userId, timestamp, end) {
  return Meteor.users.updateAsync({ _id: userId, 'profile.timer': timestamp, ...activeTimer }, {
    $set: { 'profile.timer_end': end, 'profile.timer_booking_id': Random.id() },
  })
}

/** Only complete and authorized timer context can be booked without user interaction. */
async function timerBookingDetails(user) {
  const profile = user.profile
  const { timer_project: projectId, timer_task: task, timer_entry_date: capturedDate, timer_entry_day: entryDay } = profile
  const hours = (profile.timer_end.getTime() - profile.timer.getTime()) / hour
  if (user.inactive || typeof projectId !== 'string' || typeof task !== 'string' || !task.trim()
    || !(capturedDate instanceof Date) || !Number.isFinite(capturedDate.getTime()) || !Number.isFinite(hours) || hours <= 0
    || typeof entryDay !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(entryDay)) return null
  const day = new Date(`${entryDay}T00:00:00.000Z`)
  if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== entryDay) return null
  const useStartTime = await getGlobalSettingAsync('useStartTime')
  if (useStartTime && !/^([01]\d|2[0-3]):[0-5]\d$/.test(profile.timer_start_time || '')) return null
  const date = useStartTime ? capturedDate : day
  const project = await Projects.findOneAsync({
    _id: projectId, archived: { $ne: true },
    $or: [{ userId: user._id }, { public: true }, { team: user._id }, { admins: user._id }],
  })
  if (!project) return null
  const customfields = Object.fromEntries((Array.isArray(profile.timer_custom_fields) ? profile.timer_custom_fields : [])
    .filter(field => typeof field?.name === 'string').map(field => [field.name, field.value]))
  const rate = profile.timer_task_rate
  const taskRate = await getGlobalSettingAsync('allowIndividualTaskRates') && Number.isFinite(rate) ? rate : undefined
  try {
    await checkTimeEntryRule({ userId: user._id, projectId, task, state: 'new', date, hours })
  } catch (error) {
    if (error instanceof Meteor.Error) return null
    throw error
  }
  return { projectId, task, date, hours, taskRate, customfields }
}

/** Finish a stopped timer with a stable ID; retry safely after process or database failure. */
async function settleStoppedTimer(userId, timestamp) {
  const user = await Meteor.users.findOneAsync(userId, { fields: { profile: 1, inactive: 1 } })
  const profile = user?.profile
  if (!(profile?.timer instanceof Date) || profile.timer.getTime() !== timestamp.getTime()) return 'gone'
  const id = profile.timer_booking_id
  if (!id) return 'draft'
  const reserved = { _id: userId, 'profile.timer': timestamp, 'profile.timer_booking_id': id }
  // Recover a successful insert if the previous worker stopped before clearing the profile.
  const alreadySaved = async () => Boolean(await Timecards.findOneAsync({ _id: id, userId }, { fields: { _id: 1 } }))
  const finish = async () => {
    await Meteor.users.updateAsync(reserved, { $unset: timerFields })
    return 'booked'
  }
  if (await alreadySaved()) return finish()

  const token = Random.id()
  const now = new Date()
  const claimed = await Meteor.users.updateAsync({
    ...reserved,
    $or: [{ 'profile.timer_booking_claim': { $exists: false } }, { 'profile.timer_booking_claim.expiresAt': { $lte: now } }],
  }, { $set: { 'profile.timer_booking_claim': { token, expiresAt: new Date(now.getTime() + 5 * 60000) } } })
  if (!claimed) return 'pending'
  const owned = { ...reserved, 'profile.timer_booking_claim.token': token }
  const release = async () => Meteor.users.updateAsync(owned, { $unset: { 'profile.timer_booking_claim': '' } })
  try {
    // Re-read after acquiring the claim so a recovered write marker is never missed.
    const current = await Meteor.users.findOneAsync(owned, { fields: { profile: 1, inactive: 1 } })
    if (!current) return 'pending'
    if (await alreadySaved()) return finish()
    const details = await timerBookingDetails(current)
    if (!details) {
      // Only a known pre-write validation failure can be handed back for manual recovery.
      // Once a write might have happened, preserve the reservation until it can be verified.
      if (current.profile.timer_booking_writing) {
        await release()
        return 'pending'
      }
      const released = await Meteor.users.updateAsync({ ...owned, 'profile.timer_booking_writing': { $exists: false } }, {
        $unset: { 'profile.timer_booking_id': '', 'profile.timer_booking_claim': '' },
      })
      return released ? 'draft' : 'pending'
    }
    // Durable marker prevents manual recovery after an ambiguous insert failure.
    if (!await Meteor.users.updateAsync(owned, { $set: { 'profile.timer_booking_writing': true } })) return 'pending'
    if (await alreadySaved()) return finish()
    const { projectId, task, date, hours, taskRate, customfields } = details
    await insertTimeCard(projectId, task, date, hours, userId, taskRate, customfields, id)
    return finish()
  } catch {
    // An idempotent retry uses the same ID rather than risking a second booking.
    if (await alreadySaved()) return finish()
    await release()
    console.warn('Automatic timer booking could not be completed; will retry')
    return 'pending'
  }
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
    if (!profile.timer_end && limit && Date.now() >= profile.timer.getTime() + limit * hour) {
      if (!await freezeOverdueTimer(userId, profile.timer, end)) continue
      const status = await settleStoppedTimer(userId, profile.timer)
      if (status === 'booked') return { booked: true }
      if (status !== 'draft') return null
      continue
    }
    if (profile.timer_booking_id) {
      const status = await settleStoppedTimer(userId, profile.timer)
      if (status === 'booked') return { booked: true }
      if (status !== 'draft') return null
      continue
    }
    const selector = {
      _id: userId,
      'profile.timer': profile.timer,
      'profile.timer_end': profile.timer_end || { $exists: false },
      'profile.timer_booking_id': { $exists: false },
    }
    // A competing sweep can change timer_end. Re-read rather than lose the capped duration.
    if (await Meteor.users.updateAsync(selector, { $unset: timerFields })) {
      return {
        startTime: profile.timer,
        duration: Math.max(0, end.getTime() - profile.timer.getTime()),
        project: profile.timer_project,
        task: profile.timer_task,
        entryStartTime: profile.timer_start_time,
        entryDay: profile.timer_entry_day,
        taskRate: profile.timer_task_rate,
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
      await freezeOverdueTimer(user._id, user.profile.timer, new Date(user.profile.timer.getTime() + stopHours * hour))
    }
  }
  if (checkStop) {
    const pending = users.find({ 'profile.timer_booking_id': { $exists: true }, 'profile.timer': { $type: 'date' } }, { fields: { 'profile.timer': 1 } })
    for (const user of await pending.fetchAsync()) {
      try {
        await settleStoppedTimer(user._id, user.profile.timer)
      } catch {
        console.warn('Automatic timer booking remains pending')
      }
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

export { applyTimerPolicies, settleStoppedTimer, isValidTimerHours, recoverUserTimer, startUserTimer, startTimerPolicyMonitor, timerEnd, enabledHours }
