// What the assistant knows about the user's day, and how its actions change the dashboard.
// Items get short refs ([e1] events, [t1] tasks, [r1] reminders, [m1] memories) so the model can point at them;
// the refs map back to real ids only for this one request.
import { addDays, formatDay, formatLongDate, formatTime as clock, fromInputs, isRepeat, isSameDay, nextRepeat, repeatLabel, repeatsOn, startOfDay, toDateInput, toTimeInput } from './date.js'


/** The email draft on screen, as context for the model (ref [d1]). */
export function draftContext(d) {
  if (!d) return ''
  const to = d.to ? `${d.to}${d.toName ? ` (${d.toName})` : ''}` : `(missing)${d.toName ? ` for ${d.toName}` : ''}`
  return `Email draft on her screen, not sent yet:\n- [d1] To: ${to}\n  Subject: ${d.subject || '(none)'}\n  Body: ${(d.body || '(empty)').slice(0, 1500)}\n\n`
}
/** The draft on screen with what a draft_email action changes in it. */
export function changeDraft(cur, input) {
  const fields = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined && v !== null && v !== ''))
  // An email for somebody else whose address isn't known yet never keeps the address of the draft before it
  const other = fields.toName && !fields.to && (cur?.toName ? fields.toName.toLowerCase() !== cur.toName.toLowerCase() : Boolean(fields.body))
  const { to: _to, ...kept } = cur ?? {}
  return { ...(other ? kept : (cur ?? {})), ...fields, status: 'draft', error: '' }
}

export function buildContext(now, { tasks, reminders, events, memories = [], names = [], me = '', google = null }) {
  const refs = {}
  const today = toDateInput(now)
  const ref = (prefix, list) => list.map((item, i) => ((refs[`${prefix}${i + 1}`] = item.id), `[${prefix}${i + 1}]`))

  // Today's events (even finished ones, so they can be deleted) and the next ones after today
  const evs = events.filter((e) => e.start >= startOfDay(now)).slice(0, 80)
  const evRefs = ref('e', evs)
  const eventLines = evs.map(
    (e, i) =>
      `- ${evRefs[i]} ${isSameDay(e.start, now) ? 'Today' : formatLongDate(e.start)}, ${
        e.allDay ? 'all day' : `${clock(e.start)}–${clock(e.end)}`
      }: ${e.title}${e.location ? ` (${e.location})` : ''}${e.guests?.length ? ` · guests: ${e.guests.slice(0, 5).join(', ')}${e.guests.length > 5 ? ` and ${e.guests.length - 5} more` : ''}` : ''}${e.meet ? ' · has a Google Meet link' : ''}${e.repeats ? ' · repeats' : ''}`
  )

  const open = tasks.filter((t) => !t.done).slice(0, 30)
  const taskRefs = ref('t', open)
  const taskLines = open.map(
    (t, i) =>
      `- ${taskRefs[i]} ${t.title} (${t.priority} priority${
        t.due ? `, due ${t.due < today ? 'overdue, ' : ''}${formatDay(t.due, now).toLowerCase()}` : ''
      })`
  )

  // One that repeats is listed at its next time
  const rems = reminders
    .map((r) => (isRepeat(r.repeat) ? { ...r, date: nextRepeat(r, new Date(now.getTime() - 1)) } : r))
    .filter((r) => fromInputs(r.date, r.time) >= now)
    .slice(0, 40)
  const remRefs = ref('r', rems)
  // A reminder that was put on her Google Calendar and whose event is not there any more (deleted in Google):
  // only said once her calendar has been read, and for days the app reads (the next four months)
  const far = toDateInput(addDays(now, 120))
  const lost = (r) => Boolean(google?.profile?.calendar && google.loaded && r.eventId && r.date <= far && !events.some((e) => e.id === r.eventId || String(e.id).startsWith(`${r.eventId}_`)))
  const remLines = rems.map(
    (r, i) => `- ${remRefs[i]} ${formatDay(r.date, now)} ${clock(fromInputs(r.date, r.time))}: ${r.title}${r.detail ? ` (${r.detail})` : ''}${isRepeat(r.repeat) ? ` (repeats ${repeatLabel(r.repeat, r.date).replace(/^E/, 'e')})` : ''}${r.email ? ` (by ${r.push ? 'notification' : 'email'} to ${r.email}${r.emailId ? `, id ${r.emailId}` : ''})` : r.push ? ' (rings as a notification on her phone)' : ''}${lost(r) ? ' (no longer on her Google Calendar: if she asks for this reminder again, do not say it is already set; delete_item this one and add_reminder it again)' : ''}`
  )

  const mems = memories.slice(-30)
  const memRefs = ref('m', mems)
  const memLines = mems.map((m, i) => `- ${memRefs[i]} ${m.fact}`)

  // Day by day for the next 8 days, each with exactly what is on it, so "what do I have on Monday"
  // is read off one line instead of worked out (models miscount weekdays)
  const onDay = {}
  const put = (date, line) => (onDay[date] ??= []).push(line)
  evs.forEach((e, i) => put(toDateInput(e.start), `${evRefs[i]} ${e.allDay ? 'all day' : `${clock(e.start)}–${clock(e.end)}`} ${e.title}`))
  rems.forEach((r, i) => {
    const line = `reminder ${remRefs[i]} ${clock(fromInputs(r.date, r.time))} ${r.title}`
    if (!isRepeat(r.repeat)) return put(r.date, line)
    // every day it comes in the days listed below
    for (let n = 0; n < 8; n++) {
      const day = toDateInput(addDays(startOfDay(now), n))
      if (repeatsOn(r, day)) put(day, line)
    }
  })
  const days = Array.from({ length: 8 }, (_, i) => {
    const d = addDays(startOfDay(now), i)
    const spelled = d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })
    const tag = i === 0 ? ' (today)' : i === 1 ? ' (tomorrow)' : ''
    return `- ${spelled}${tag} = ${toDateInput(d)}: ${onDay[toDateInput(d)]?.join('; ') || 'nothing scheduled'}`
  })

  // "In two hours", "en media hora": worked out here, because models add clock times badly (worse across midnight)
  const later = [[5, '5 minutes'], [10, '10 minutes'], [15, '15 minutes'], [30, '30 minutes'], [45, '45 minutes'], [60, '1 hour'], [90, '1 hour and a half'], [120, '2 hours'], [180, '3 hours'], [240, '4 hours'], [300, '5 hours'], [360, '6 hours'], [480, '8 hours'], [720, '12 hours']]
    .map(([min, label]) => {
      const at = new Date(now.getTime() + min * 60_000)
      return `in ${label} = ${toDateInput(at)} ${toTimeInput(at)}`
    })
    .join('; ')

  const base = [
    `Current time: ${formatLongDate(now)}, ${clock(now)} (${today} ${toTimeInput(now)}).`,
    `From now ("in two hours", "en media hora"): ${later}. Use these exact dates and times; for other amounts, add to the current time carefully.`,
    `Day by day (use these exact dates and items; never work out a weekday yourself):\n${days.join('\n')}`,
    `Things to remember about the user:\n${memLines.join('\n') || '- none'}`,
    // The address she signed in with: "email me" needs no dictation
    /@/.test(me)
      ? `Her own email (for reminders or emails to herself): ${me}`
      : 'Her own email: not saved yet. The first time she wants an email to herself, ask for her address.',
    // Her own number, for "text me a reminder" (only said when she saved one)
    // Names she types on the dashboard: speech recognition can't spell names it never heard, the model can fix them
    ...(names.length
      ? [
          `Names and emails she uses (people, clients, companies). Speech recognition often mishears them ("Elixona" or "Exona" for "Helixona"): when a word sounds like one of these, it is that name, so understand it that way and write it exactly like this in tool fields and replies:\n${names
            .slice(-100)
            .map((n) => `- ${n}`)
            .join('\n')}${
            names.some((n) => /<[^>]+@[^>]+>/.test(n))
              ? '\nThe ones written "Name <address>" are her contacts: a reminder "for Carlos" or "to Carlos" is a reminder emailed to that contact (add_reminder with email set to the name), never one for herself, and you never ask for an address you have here.'
              : ''
          }`,
        ]
      : []),
    // Signed in with Google: the events below are her Google Calendar, and guests and video links work
    google?.profile?.calendar
      ? `Google Calendar: connected${google.profile.google || google.profile.email ? ` as ${google.profile.google || google.profile.email}` : ''}. The events below are her Google Calendar. You can invite guests (add_event guests) and add a Google Meet link (add_event meet). A reminder she asks for is also put on her Google Calendar by itself (one emailed to somebody else has that person invited to it): never call add_event for it, and if she asks, yes, it is on her calendar. What she made before signing in was put on her Google Calendar when she signed in: if she asks you to put one of those there now and it is in the list below, say it is already on her Google Calendar and do not add it again.`
      : google?.profile
        ? 'Google Calendar: not connected. She is signed in with Apple, so her events, tasks and reminders are kept in her account and are the same on all her devices. People who use the Hey Reminders app themselves can be invited to her meetings without Google (add_event guests: the tool says who can be, and why not). There are no video links until she connects her Google Calendar, with the link at the top of the Dashboard. If she asks whether a reminder is on her Google Calendar, say no, and that once she connects it her reminders will go there too.'
        : 'Google Calendar: not connected. Events stay on this device, nobody can be invited and there are no video links; she can sign in with Google on the Dashboard. Reminders are only on her reminder list: if she asks whether one is on her Google Calendar, say no, and that once she signs in with Google on the Dashboard her reminders will go there too.',
    'Only the items below exist. If a list is empty, say so plainly.',
    `All events:\n${eventLines.join('\n') || '- none'}`,
    `Open tasks:\n${taskLines.join('\n') || '- none'}`,
    `Upcoming reminders:\n${remLines.join('\n') || '- none'}`,
  ].join('\n\n')

  return { text: base.slice(0, 24000), refs }
}

const CALENDARS = ['work', 'board', 'personal', 'travel']

/**
 * Apply the assistant's actions to the user's data.
 * Returns one short line per change, shown in the transcript.
 */
export function applyActions(actions = [], refs = {}, data) {
  const notes = []
  for (const { name, input: i = {} } of actions) {
    try {
      if (i.synced && (name === 'add_event' || name === 'delete_item')) {
        // Already written to her Google Calendar by the server: show it and read the calendar again
        if (name === 'add_event') {
          // The calendar copy of a reminder: its line says so next to "Reminder set"
          if (i.reminder) {
            data.refreshEvents?.()
            continue
          }
          const at = i.allDay ? '' : ` ${clock(fromInputs(i.date, i.start))}`
          const extras = `${i.guests?.length ? ` · invited ${i.guests.join(', ')}` : ''}${i.meet ? ' · Google Meet link' : ''}`
          notes.push(`${i.moved ? 'Calendar updated' : 'Added to Google Calendar'} · ${i.title}, ${formatDay(i.date)}${at}${extras}`)
        } else {
          const id = refs[i.ref]
          const item = data.events.find((x) => x.id === id)
          if (!i.moved) {
            data.dropEvent?.(id)
            notes.push(`Removed from Google Calendar · ${item?.title ?? 'event'}`)
          }
        }
        data.refreshEvents?.()
      } else if (name === 'add_event') {
        const allDay = Boolean(i.allDay)
        const start = fromInputs(i.date, allDay ? '00:00' : i.start)
        const end = allDay ? start : fromInputs(i.date, i.end)
        if (Number.isNaN(start.getTime())) continue
        data.addEvent({
          title: i.title,
          source: CALENDARS.includes(i.calendar) ? i.calendar : 'work',
          start,
          end,
          allDay,
          location: i.location || undefined,
          ...(isRepeat(i.repeat) ? { repeat: i.repeat } : {}),
        })
        // (guests who use the app themselves got it on their calendar there: see invites.ts on the server)
        notes.push(`Added to calendar · ${i.title}, ${isRepeat(i.repeat) ? repeatLabel(i.repeat, i.date) : formatDay(i.date)}${allDay ? '' : ` ${clock(start)}`}${i.inApp && i.guests?.length ? ` · invited ${i.guests.join(', ')}` : ''}`)
      } else if (name === 'add_task') {
        data.addTask({ title: i.title, priority: i.priority || 'medium', due: i.due || '' })
        notes.push(`Task added · ${i.title}`)
      } else if (name === 'add_reminder') {
        const byEmail = i.email && i.emailId ? { email: i.email, emailId: i.emailId, ...(i.push ? { push: true } : {}) } : i.push && i.emailId ? { push: true, emailId: i.emailId } : {}
        const repeat = isRepeat(i.repeat) ? { repeat: i.repeat } : {}
        // Also written to her Google Calendar by the server: deleting the reminder deletes that event
        const copy = actions.find((a) => a.name === 'add_event' && a.input?.reminder && a.input.synced && a.input.title === i.title && a.input.date === i.date && a.input.start === i.time)
        const onCalendar = copy?.input.eventId ? { eventId: copy.input.eventId } : {}
        data.addReminder({ title: i.title, date: i.date, time: i.time, detail: i.note || '', ...repeat, ...byEmail, ...onCalendar })
        notes.push(
          `Reminder set · ${i.title}, ${repeat.repeat ? `${repeatLabel(i.repeat, i.date).toLowerCase()} at` : formatDay(i.date)} ${clock(fromInputs(i.date, i.time))}${i.emailId ? (i.email ? ` · ${i.push ? 'notification' : 'email'} to ${i.email}` : ' · notification on your phone') : ''}${copy ? ' · on Google Calendar' : ''}`
        )
      } else if (name === 'complete_task') {
        const id = refs[i.ref]
        const task = data.tasks.find((t) => t.id === id)
        if (!task) continue
        data.updateTask(id, { done: true })
        notes.push(`Task done · ${task.title}`)
      } else if (name === 'delete_item') {
        const id = refs[i.ref]
        const kind = i.ref?.[0]
        const list = { e: data.events, t: data.tasks, r: data.reminders, m: data.memories ?? [] }[kind] ?? []
        const item = list.find((x) => x.id === id)
        if (!item) continue
        if (kind === 'e') data.removeEvent(id)
        else if (kind === 't') data.removeTask(id)
        else if (kind === 'm') data.removeMemory(id)
        else data.removeReminder(id)
        const label = { e: 'Removed from calendar', t: 'Task deleted', r: 'Reminder deleted', m: 'Forgotten' }[kind]
        notes.push(`${label} · ${item.title ?? item.fact}`)
      } else if (name === 'remember') {
        data.addMemory(i.fact)
        notes.push(`Remembered · ${i.fact}`)
      }
    } catch {
      // skip a malformed action; the rest still apply
    }
  }
  return notes
}
