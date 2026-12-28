// Changing an event by hand, in the web's form or the phone app's: what stays as it was, and what Google is sent.
import { addDays, fromInputs, isRepeat, startOfDay, toDateInput, toTimeInput } from './date.js'

const daysBetween = (a, b) => Math.round((startOfDay(b) - startOfDay(a)) / 86_400_000)

/** How many days after its first one it ends: one that goes past midnight, or lasts several days, keeps doing so. */
export const spanOf = (e) => (!e ? 0 : e.allDay ? (e.days ?? 1) - 1 : daysBetween(e.start, e.end))

/** One of her own events (`old`) with what the form says (`next`); `shown` is the day of it she opened, when it repeats. */
export function changedEvent(old, shown, next) {
  const { repeat: _repeat, ...rest } = old
  const out = { ...rest, ...next }
  if (!isRepeat(next.repeat) || next.repeat !== old.repeat) return out
  // Still the same series: its first day moves as many days as she moved this one
  const first = addDays(old.start, daysBetween(shown.start, next.start))
  const start = fromInputs(toDateInput(first), toTimeInput(next.start))
  return { ...out, start, end: new Date(start.getTime() + (next.end - next.start)) }
}

/** What to change in her Google Calendar: only what is different (null: nothing), so the rest stays as Google has it. */
export function googleChange(old, next) {
  const moved = Boolean(old.allDay) !== next.allDay || old.start.getTime() !== next.start.getTime() || (!next.allDay && old.end.getTime() !== next.end.getTime())
  const change = {
    ...(next.title !== old.title ? { title: next.title } : {}),
    ...((next.location ?? '') !== (old.location ?? '') ? { location: next.location ?? '' } : {}),
    ...(next.source !== old.source ? { calendar: next.source } : {}),
    ...(next.repeat ? { repeat: next.repeat } : {}),
    ...(moved || next.repeat
      ? { when: { date: toDateInput(next.start), endDate: toDateInput(next.end), allDay: next.allDay, ...(next.allDay ? {} : { start: toTimeInput(next.start), end: toTimeInput(next.end) }) } }
      : {}),
  }
  return Object.keys(change).length ? change : null
}

/** The copy of a reminder on her Google Calendar: it is changed where the reminder is, or it would still ring at the old time. */
export const isReminderCopy = (e, reminders) => reminders.some((r) => r.eventId && (e.id === r.eventId || String(e.id).startsWith(`${r.eventId}_`)))
