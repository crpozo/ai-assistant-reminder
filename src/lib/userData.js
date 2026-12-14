// The user's own tasks, reminders and calendar events. Starts empty.
// Saved in this browser only, except the calendar once she signs in with Google:
// then the events are her Google Calendar (see google.js), the same on every device.
import { useCallback, useSyncExternalStore } from 'react'
import { cancelReminderEmail } from './api.js'
import { fromInputs, isRepeat, nextRepeat } from './date.js'
import { toPhone } from './phone.js'
import useGoogle, { addGoogleEvent, dropEvent, refreshEvents, removeGoogleEvent } from './google.js'

// memories: lasting facts the assistant was asked to remember ({ id, fact })
// names: how she writes the people, clients and companies she mentions ("Helixona"), so misheard ones get fixed
// myEmail: her own address, for reminders by email (there is no sign-in email yet)
// myPhone: her own number (+13055550123), for reminders by text message
const EMPTY = { tasks: [], reminders: [], events: [], memories: [], names: [], myEmail: '', myPhone: '' }
const key = (email) => `ceo-assistant:data:${(email || 'guest').toLowerCase()}`
const listeners = new Set()
const cache = new Map() // email -> parsed data (stable reference between changes)

// Events keep Date objects in memory and ISO strings on disk
const revive = (d) => ({
  ...EMPTY,
  ...d,
  events: (d.events ?? []).map((e) => ({ ...e, start: new Date(e.start), end: new Date(e.end) })),
})

function read(email) {
  if (!cache.has(email)) {
    let data = EMPTY
    try {
      const raw = localStorage.getItem(key(email))
      if (raw) data = revive(JSON.parse(raw))
    } catch {
      // corrupt or unavailable storage: start empty
    }
    cache.set(email, data)
  }
  return cache.get(email)
}

function write(email, data) {
  cache.set(email, data)
  try {
    localStorage.setItem(key(email), JSON.stringify(data))
  } catch {
    // storage full or blocked: keep it in memory for this visit
  }
  listeners.forEach((l) => l())
}

const subscribe = (l) => {
  listeners.add(l)
  return () => listeners.delete(l)
}

const newId = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now() + Math.random()))
const byStart = (a, b) => a.start - b.start
const byTime = (a, b) => `${a.date || ''} ${a.time || ''}`.localeCompare(`${b.date || ''} ${b.time || ''}`)

/** The user's data plus add / update / remove helpers for each list. */
export default function useUserData(email) {
  const data = useSyncExternalStore(subscribe, () => read(email))
  const google = useGoogle()

  const change = useCallback((fn) => write(email, fn(read(email))), [email])

  const addTask = useCallback(
    (t) => change((d) => ({ ...d, tasks: [{ id: newId(), done: false, priority: 'medium', ...t }, ...d.tasks] })),
    [change]
  )
  const updateTask = useCallback(
    (id, patch) => change((d) => ({ ...d, tasks: d.tasks.map((t) => (t.id === id ? { ...t, ...patch } : t)) })),
    [change]
  )
  const removeTask = useCallback((id) => change((d) => ({ ...d, tasks: d.tasks.filter((t) => t.id !== id) })), [change])

  const addReminder = useCallback(
    (r) => {
      // One that repeats Monday to Friday never starts on a weekend
      const first = isRepeat(r.repeat) ? { ...r, date: nextRepeat(r, new Date(fromInputs(r.date, r.time).getTime() - 1)) } : r
      change((d) => ({ ...d, reminders: [...d.reminders, { id: newId(), ...first }].sort(byTime) }))
    },
    [change]
  )
  const updateReminder = useCallback(
    (id, patch) => change((d) => ({ ...d, reminders: d.reminders.map((r) => (r.id === id ? { ...r, ...patch } : r)).sort(byTime) })),
    [change]
  )
  const removeReminder = useCallback(
    (id) => {
      // One that was going to be emailed: the email is cancelled too
      const old = read(email).reminders.find((r) => r.id === id)
      if (old?.emailId) cancelReminderEmail(old.emailId).catch(() => {})
      // One that is also on her Google Calendar: that event goes too
      if (old?.eventId && google.profile) removeGoogleEvent(old.eventId)
      change((d) => ({ ...d, reminders: d.reminders.filter((r) => r.id !== id) }))
    },
    [change, email, google.profile]
  )

  const addEvent = useCallback(
    (e) => change((d) => ({ ...d, events: [...d.events, { id: newId(), allDay: false, ...e }].sort(byStart) })),
    [change]
  )
  const removeEvent = useCallback((id) => change((d) => ({ ...d, events: d.events.filter((e) => e.id !== id) })), [change])

  const addMemory = useCallback(
    (fact) => change((d) => ({ ...d, memories: [...(d.memories ?? []), { id: newId(), fact }].slice(-50) })),
    [change]
  )
  const removeMemory = useCallback(
    (id) => change((d) => ({ ...d, memories: (d.memories ?? []).filter((m) => m.id !== id) })),
    [change]
  )

  const addName = useCallback(
    (name) =>
      change((d) => {
        const n = name.trim().replace(/\s+/g, ' ')
        const names = d.names ?? []
        if (!n || names.some((x) => x.toLowerCase() === n.toLowerCase())) return d
        return { ...d, names: [...names, n].slice(-100) }
      }),
    [change]
  )
  const removeName = useCallback((name) => change((d) => ({ ...d, names: (d.names ?? []).filter((x) => x !== name) })), [change])

  const setMyEmail = useCallback((address) => change((d) => ({ ...d, myEmail: (address ?? '').trim().toLowerCase() })), [change])

  const setMyPhone = useCallback((phone) => change((d) => ({ ...d, myPhone: toPhone(phone) ?? '' })), [change])

  const clearAll = useCallback(() => write(email, EMPTY), [email])

  // Signed in with Google: the calendar is Google's, and her address is the one she signed in with
  const calendar = google.profile
    ? {
        events: google.events,
        addEvent: addGoogleEvent,
        removeEvent: removeGoogleEvent,
        dropEvent,
        refreshEvents,
        myEmail: data.myEmail || google.profile.email,
      }
    : { addEvent, removeEvent }

  return {
    ...data,
    google,
    ...calendar,
    addTask,
    updateTask,
    removeTask,
    addReminder,
    updateReminder,
    removeReminder,
    addMemory,
    removeMemory,
    addName,
    removeName,
    setMyEmail,
    setMyPhone,
    clearAll,
  }
}
