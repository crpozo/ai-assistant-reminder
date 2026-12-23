import { addDays, fromInputs, isRepeat, nextRepeat, toDateInput } from '../../src/lib/date.js'

const MAX = 60 // an iPhone keeps 64 and silently drops the rest

/**
 * What this phone should have waiting to ring: [{ identifier, title, body, at, trigger }], the soonest first.
 * The ones Pamina handed to the server (emailId) are not here: the server sends those, and they would ring twice.
 */
export function alarmsFor(reminders, now = new Date()) {
  const list = []
  for (const r of reminders) {
    if (r.emailId || !r.date || !r.time) continue
    const add = (at, trigger) =>
      // The name says everything about it, so one that changed is another one
      list.push({ identifier: JSON.stringify([r.id, trigger, r.title, r.detail ?? '']), title: 'Reminder', body: r.detail ? `${r.title}\n${r.detail}` : r.title, at, trigger })
    const [hour, minute] = r.time.split(':').map(Number)
    let at = fromInputs(r.date, r.time)
    if (!isRepeat(r.repeat)) {
      if (at > now) add(at, { type: 'date', date: at.getTime() })
      continue
    }
    at = fromInputs(nextRepeat(r, now), r.time)
    // The phone repeats it for ever by itself, but from now on: one that starts later waits as single days
    // until it starts (there are more of them each time the app opens)
    const [year, month, day] = r.date.split('-')
    const byDate = r.repeat === 'monthly' || r.repeat === 'yearly'
    const soonest = byDate ? fromInputs(nextRepeat({ ...r, date: `${year - 8 * Math.ceil((Math.max(0, year - now.getFullYear()) + 1) / 8)}-${month}-${day}` }, now), r.time) : r.repeat === 'weekly' ? addDays(now, 7) : fromInputs(nextRepeat({ ...r, date: toDateInput(now) }, now), r.time)
    if (at <= soonest) {
      if (r.repeat === 'daily') add(at, { type: 'daily', hour, minute })
      else if (r.repeat === 'weekly') add(at, { type: 'weekly', weekday: at.getDay() + 1, hour, minute })
      else if (r.repeat === 'monthly') add(at, { type: 'monthly', day: at.getDate(), hour, minute })
      else if (r.repeat === 'yearly') add(at, { type: 'yearly', day: at.getDate(), month: at.getMonth(), hour, minute })
      else for (const weekday of [2, 3, 4, 5, 6]) add(at, { type: 'weekly', weekday, hour, minute })
    } else {
      for (let n = 0; n < 5; n++, at = fromInputs(nextRepeat(r, at), r.time)) add(at, { type: 'date', date: at.getTime() })
    }
  }
  return list.sort((a, b) => a.at - b.at).slice(0, MAX)
}
