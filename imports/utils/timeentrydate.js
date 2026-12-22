/**
 * Combine a selected calendar day and wall-clock start time in the browser's
 * local timezone, rather than setting local hours on a UTC-midnight Date
 * (which moves the booking to the previous day in negative UTC offsets).
 * Reject impossible dates/times, including nonexistent DST wall-clock times.
 */
function dateFromLocalStartTime(day, time) {
  if (typeof day !== 'string' || typeof time !== 'string'
      || !/^\d{4}-\d{2}-\d{2}$/.test(day)
      || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return undefined
  const date = new Date(`${day}T${time}:00`)
  const [year, month, dayOfMonth] = day.split('-').map(Number)
  const [hours, minutes] = time.split(':').map(Number)
  if (date.getFullYear() !== year || date.getMonth() + 1 !== month || date.getDate() !== dayOfMonth
      || date.getHours() !== hours || date.getMinutes() !== minutes) return undefined
  return date
}

export { dateFromLocalStartTime }
