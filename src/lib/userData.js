// The user's own tasks, reminders and calendar events. Starts empty.
// Saved in this browser; once she signs in with Google it is the same on every device: the events are her
// Google Calendar (see google.js) and the rest is kept on the server under her account (see "The same on every device").
import { useCallback, useEffect, useSyncExternalStore } from 'react'
import { cancelReminderEmail, googleFetch } from './api.js'
import { addMonths, formatDay, formatTime, fromInputs, isRepeat, nextRepeat, startOfDay, toDateInput, toTimeInput } from './date.js'
import useGoogle, { addGoogleEvent, askSignIn, ASK_AGAIN_KEY, dropEvent, forget, googleNow, refreshEvents, removeGoogleEvent, signOutOfGoogle, updateGoogleEvent } from './google.js'
import { changedEvent } from './editEvent.js'
import { unregisterPush } from './push.js'
import { AI_KEY } from './aiConsent.js'
import { onWeb, startOver } from './signInPage.js'
import { whileOnScreen } from './onScreen.js'

// memories: lasting facts the assistant was asked to remember ({ id, fact })
// names: how she writes the people, clients and companies she mentions ("Helixona"), so misheard ones get fixed
// myEmail: her own address, for reminders by email (there is no sign-in email yet)
const EMPTY = { tasks: [], reminders: [], events: [], memories: [], names: [], myEmail: '' }
const key = (email) => `ceo-assistant:data:${(email || 'guest').toLowerCase()}`
const listeners = new Set()
const cache = new Map() // email -> parsed data (stable reference between changes)

// Events keep Date objects in memory and ISO strings on disk
const revive = ({ myPhone: _old, ...d }) => ({ // (a phone number older versions kept for text messages: forgotten)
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
  if (!applying) saveSoon(email)
}

// ---------- The same on every device ----------
// Signed in with Google, her tasks, reminders, names, notes and own address and number are also one document on
// the server. Each device remembers the version it last agreed with (`synced`): what changed here since then is
// merged into what the server has now, so two devices changing different things lose nothing.
const syncedKey = (email) => `ceo-assistant:synced:${(email || 'guest').toLowerCase()}`
// Signed in with Apple her events travel in that document too: it may have no Google Calendar connected.
const LISTS = ['tasks', 'reminders', 'memories', 'events']
const SHARED = { tasks: [], reminders: [], memories: [], names: [], myEmail: '' }
const SHARED_EVENTS = { ...SHARED, events: [] }
const pick = (d, all) => Object.fromEntries(Object.keys(all).map((k) => [k, d?.[k] ?? all[k]]))
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

/** What this device changed since `base`, applied to what the server has now (`theirs`). */
export function merge(base, mine, theirs) {
  const out = { ...theirs }
  for (const k of LISTS) {
    if (!base[k]) continue
    const before = new Map(base[k].map((x) => [x.id, JSON.stringify(x)]))
    const here = new Map(mine[k].map((x) => [x.id, x]))
    const kept = theirs[k]
      .filter((x) => !before.has(x.id) || here.has(x.id)) // deleted here: gone
      .map((x) => (here.has(x.id) && JSON.stringify(here.get(x.id)) !== before.get(x.id) ? here.get(x.id) : x)) // changed here
    const ids = new Set(theirs[k].map((x) => x.id))
    const added = mine[k].filter((x) => !before.has(x.id) && !ids.has(x.id))
    out[k] = k === 'events' ? [...kept, ...added].sort((a, b) => new Date(a.start) - new Date(b.start)) : k === 'reminders' ? [...kept, ...added].sort(byTime) : k === 'tasks' ? [...added, ...kept] : [...kept, ...added]
  }
  const lower = (list) => new Set(list.map((n) => n.toLowerCase()))
  const [before, here, there] = [lower(base.names), lower(mine.names), lower(theirs.names)]
  out.names = [
    ...theirs.names.filter((n) => !before.has(n.toLowerCase()) || here.has(n.toLowerCase())),
    ...mine.names.filter((n) => !before.has(n.toLowerCase()) && !there.has(n.toLowerCase())),
  ]
  for (const k of ['myEmail']) out[k] = mine[k] !== base[k] ? mine[k] : theirs[k]
  return out
}

let applying = false // a change that came from the server is being written here
let syncing = null
let again = false
const timers = new Map()
function saveSoon(email) {
  if (!googleNow().profile) return
  clearTimeout(timers.get(email))
  timers.set(email, setTimeout(() => sync(email), 800))
}

/** Bring this device and the server to the same data (signed in only). */
export function sync(email) {
  const { account: who, apple } = googleNow().profile ?? {}
  if (!who) return Promise.resolve()
  const shared = (d) => pick(d, apple ? SHARED_EVENTS : SHARED)
  if (syncing) {
    again = true
    return syncing
  }
  syncing = (async () => {
    try {
      cache.delete(email) // another tab of this browser may have changed it
      let known = null
      try {
        known = JSON.parse(localStorage.getItem(syncedKey(email)))
      } catch {
        // unreadable: as if this device had never agreed with the server
      }
      let remote = await googleFetch('/data')
      if (known && known.who !== who) {
        // Another account was signed in on this device before: what is here is that person's, so it is neither
        // merged into this account nor kept on screen. This account's own data takes its place.
        const theirs = shared(remote.data)
        applying = true
        try {
          // (events that were kept in that person's account are theirs too)
          write(email, revive({ ...read(email), ...(known.data?.events ? { events: [] } : {}), ...theirs }))
        } finally {
          applying = false
        }
        localStorage.setItem(syncedKey(email), JSON.stringify({ who, version: remote.version, data: theirs }))
        return
      }
      known ??= { who, version: -1, data: SHARED } // first sign-in here: what she made on this device is added
      const base = shared(known.data)
      for (let tries = 0; tries < 4; tries++) {
        const mine = shared(read(email))
        const theirs = remote.data ? shared(remote.data) : base
        const merged = remote.version === known.version ? mine : merge(base, mine, theirs)
        let version = remote.version
        if (!remote.data || !same(merged, theirs)) {
          try {
            ;({ version } = await googleFetch('/data', { method: 'POST', body: { data: merged, base: remote.version } }))
          } catch (err) {
            if (err.status !== 409) throw err
            // Another device saved meanwhile: merge with what it saved
            remote = await googleFetch('/data')
            continue
          }
        }
        // What changed here while this was on its way stays, and goes up next
        const now = shared(read(email))
        const final = same(now, mine) ? merged : merge(mine, now, merged)
        if (!same(final, now)) {
          applying = true
          try {
            write(email, revive({ ...read(email), ...final }))
          } finally {
            applying = false
          }
        }
        try {
          localStorage.setItem(syncedKey(email), JSON.stringify({ who, version, data: merged }))
        } catch {
          // storage blocked: it is merged again next time
        }
        if (!same(final, merged)) again = true
        return
      }
    } catch (err) {
      // She deleted the account on another device: this one keeps nothing of it either
      if (err.code === 'deleted') return wipe(email).then(startOver)
      // With Google the calendar says so (see refreshEvents)
      if (err.code === 'reconnect' && apple) forget('Sign in again to keep your data on every device.')
      // offline, or her session ended: this device keeps working and tries again shortly
    }
  })().finally(() => {
    syncing = null
    if (again) {
      again = false
      saveSoon(email)
    }
  })
  return syncing
}

/** Nothing of the account stays on this device: her data, the conversation, the session. */
async function wipe(email) {
  await unregisterPush()
  forget() // first: signed out, nothing written from here on is sent
  clearTimeout(timers.get(email))
  write(email, EMPTY)
  for (const k of [key(email), syncedKey(email), `ceo-assistant:talk:${(email || 'guest').toLowerCase()}`, 'ceo-assistant:alerted', AI_KEY]) localStorage.removeItem(k)
}
/**
 * Signs out on this device. What is hers is in her account: none of it stays here to be seen, and the sign-in
 * page comes back. Throws, still signed in, when what she last changed could not be saved to her account first.
 */
export async function signOut(email, options) {
  const { account: who, apple } = googleNow().profile ?? {}
  if (who) {
    clearTimeout(timers.get(email))
    await sync(email)
    await syncing // (one more round, when something changed while the first was on its way)
    let known = null
    try {
      known = JSON.parse(localStorage.getItem(syncedKey(email)))
    } catch {
      // unreadable: not known to be saved
    }
    const shape = apple ? SHARED_EVENTS : SHARED
    if (known?.who !== who || !same(pick(known.data, shape), pick(read(email), shape))) {
      throw new Error('Your latest changes could not be saved to your account, so you are still signed in. Check your connection and try again.')
    }
  }
  await signOutOfGoogle(options) // (signed out first: nothing written from here on is sent)
  clearTimeout(timers.get(email))
  write(email, EMPTY)
  for (const k of [key(email), syncedKey(email), `ceo-assistant:talk:${(email || 'guest').toLowerCase()}`, 'ceo-assistant:alerted']) localStorage.removeItem(k)
  // The web starts over (the conversation on screen goes too) and asks who she is; the phone app shows its sign-in screen
  if (onWeb) localStorage.setItem(ASK_AGAIN_KEY, '1')
  askSignIn()
  startOver()
}

/** Deletes her account on the server and everything here. Throws, with nothing lost here, when the server could not. */
export async function deleteAccount(email) {
  clearTimeout(timers.get(email))
  await syncing // a save on its way would put her data back
  await googleFetch('/me', { method: 'DELETE' }).catch((err) => {
    if (err.code !== 'deleted') throw err // (its answer got lost the first time: it is gone)
  })
  await wipe(email)
}

const watched = new Set()
/** Keep it up to date: on opening, on coming back to the app, and every 20 seconds while it is on screen. */
function watch(email) {
  if (watched.has(email)) return
  watched.add(email)
  if (!onWeb) return void whileOnScreen(() => sync(email), 20_000)
  const visible = () => document.visibilityState === 'visible' && sync(email)
  setInterval(visible, 20_000)
  document.addEventListener('visibilitychange', visible)
  window.addEventListener('online', visible)
  // Changed in another tab of this browser: this tab shows it too (and never saves its older copy over it)
  window.addEventListener('storage', (e) => {
    if (e.key !== key(email)) return
    cache.delete(email)
    listeners.forEach((l) => l())
  })
}

const subscribe = (l) => {
  listeners.add(l)
  return () => listeners.delete(l)
}

const EXPANDED = new WeakMap()
/** Events kept on this device that repeat, as one event for each time they come (two years ahead; ten, once a year). */
export function eachTime(events, now = new Date()) {
  if (!events.some((e) => isRepeat(e.repeat))) return events
  const day = toDateInput(now)
  const made = EXPANDED.get(events)
  if (made?.day === day) return made.list
  const list = events
    .flatMap((e) => {
      if (!isRepeat(e.repeat)) return [e]
      const out = []
      const until = addMonths(now, e.repeat === 'yearly' ? 120 : 24)
      const byDate = e.repeat === 'yearly' || e.repeat === 'monthly' // (counted from its first day: the 31st stays the 31st)
      let r = { repeat: e.repeat, date: toDateInput(e.start), time: toTimeInput(e.start) }
      let start = new Date(e.start.getTime() - 1)
      for (;;) {
        const date = nextRepeat(r, start)
        start = fromInputs(date, r.time)
        if (start > until && out.length) return out
        out.push({ ...e, id: `${e.id}@${date}`, start, end: new Date(start.getTime() + (e.end - e.start)), repeats: true })
        if (!byDate) r = { ...r, date }
      }
    })
    .sort(byStart)
  EXPANDED.set(events, { day, list })
  return list
}

const newId = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now() + Math.random()))
const byStart = (a, b) => a.start - b.start
const byTime = (a, b) => `${a.date || ''} ${a.time || ''}`.localeCompare(`${b.date || ''} ${b.time || ''}`)

/**
 * What goes to her Google Calendar once she is signed in: the events still ahead that she made on this device
 * (they are not shown any more: the calendar is Google's) and, right after signing in, her own reminders still ahead.
 * `same` is the Google event that is already that one, so nothing is added twice.
 */
export function toCarryOver(now, data, googleEvents, { withReminders = false, me = '' } = {}) {
  const same = (title, start) => googleEvents.find((g) => g.title === title && g.start.getTime() === start.getTime())
  const events = data.events
    .map((e) => {
      if (!isRepeat(e.repeat)) return { ...e, local: e }
      const start = fromInputs(nextRepeat({ repeat: e.repeat, date: toDateInput(e.start), time: toTimeInput(e.start) }, new Date(now.getTime() - 1)), toTimeInput(e.start))
      return { ...e, local: e, start, end: new Date(start.getTime() + (e.end - e.start)) }
    })
    .filter((e) => (e.allDay ? e.start >= startOfDay(now) : e.end >= now))
    .map((e) => ({
      local: e.local,
      same: same(e.title, e.start),
      body: {
        title: e.title,
        date: toDateInput(e.start),
        start: e.allDay ? undefined : toTimeInput(e.start),
        end: e.allDay ? undefined : toTimeInput(e.end),
        allDay: Boolean(e.allDay),
        calendar: e.source,
        location: e.location,
        ...(isRepeat(e.repeat) ? { repeat: e.repeat } : {}),
      },
    }))
  const reminders = !withReminders
    ? []
    : data.reminders
        .filter((r) => !r.eventId && (!r.email || r.email === me))
        .map((r) => (isRepeat(r.repeat) ? { ...r, date: nextRepeat(r, new Date(now.getTime() - 1)) } : r))
        .filter((r) => fromInputs(r.date, r.time) >= now)
        .map((r) => ({ local: r, same: same(r.title, fromInputs(r.date, r.time)), body: reminderEvent(r) }))
  return { events, reminders }
}

/** A reminder as an event of her Google Calendar: half an hour. */
function reminderEvent(r) {
  const end = new Date(Math.min(fromInputs(r.date, r.time).getTime() + 30 * 60_000, fromInputs(r.date, '23:59').getTime()))
  return { title: r.title, date: r.date, start: r.time, end: toTimeInput(end), allDay: false, calendar: 'personal', ...(isRepeat(r.repeat) ? { repeat: r.repeat } : {}) }
}

let moving = null
/** Carry them over (see toCarryOver). Returns one line per thing added, for the transcript. */
export function moveToGoogle(email, { withReminders = false } = {}) {
  moving ??= (async () => {
    const notes = []
    await sync(email) // first, so what another account left on this device is not carried over
    const g = googleNow()
    if (!g.profile?.calendar || !g.loaded) return notes
    const data = read(email)
    const { events, reminders } = toCarryOver(new Date(), data, g.events, { withReminders, me: data.myEmail || g.profile.email })
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
    try {
      for (const { local, same, body } of events) {
        if (!same) await googleFetch('/calendar/events', { method: 'POST', body: { ...body, tz } })
        write(email, { ...read(email), events: read(email).events.filter((e) => e.id !== local.id) })
        if (!same) notes.push(`Added to Google Calendar · ${local.title}, ${formatDay(body.date)}${local.allDay ? '' : ` ${formatTime(local.start)}`}`)
      }
      for (const { local, same, body } of reminders) {
        const id = same?.id ?? (await googleFetch('/calendar/events', { method: 'POST', body: { ...body, tz } })).event?.id
        if (!id) continue
        write(email, { ...read(email), reminders: read(email).reminders.map((r) => (r.id === local.id ? { ...r, eventId: id } : r)) })
        if (!same) notes.push(`Added to Google Calendar · ${local.title}, ${formatDay(body.date)} ${formatTime(fromInputs(body.date, body.start))}`)
      }
    } catch {
      // Google refused or the connection dropped: what is left stays here and goes next time
    }
    if (notes.length) await refreshEvents()
    return notes
  })().finally(() => (moving = null))
  return moving
}

/** The user's data plus add / update / remove helpers for each list. */
export default function useUserData(email) {
  const data = useSyncExternalStore(subscribe, () => read(email))
  const google = useGoogle()
  // Signed in: her data is brought over from the server, and kept up to date from here on
  const who = google.profile?.account
  useEffect(() => {
    if (!who) return
    watch(email)
    sync(email)
  }, [email, who])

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
  /**
   * She changed it by hand (the phone app). One the server was going to ring is taken back from it, and this phone rings
   * it from now on. Throws, with nothing changed, when that could not be done: it would ring at the old time too.
   */
  const editReminder = useCallback(
    async (id, patch) => {
      const old = read(email).reminders.find((r) => r.id === id)
      if (!old) return
      if (old.emailId) await cancelReminderEmail(old.emailId)
      const { emailId: _id, push: _push, ...kept } = { ...old, ...patch }
      // One that repeats Monday to Friday never starts on a weekend
      const next = isRepeat(kept.repeat) ? { ...kept, date: nextRepeat(kept, new Date(fromInputs(kept.date, kept.time).getTime() - 1)) } : kept
      const put = (r) => change((d) => ({ ...d, reminders: d.reminders.map((x) => (x.id === id ? r(x) : x)).sort(byTime) }))
      put(() => next)
      if (!old.eventId || !google.profile?.calendar || ['title', 'date', 'time', 'repeat'].every((k) => (old[k] ?? '') === (next[k] ?? ''))) return
      // Its event in Google: the new one first, so it is never left without
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
      const made = await googleFetch('/calendar/events', { method: 'POST', body: { ...reminderEvent(next), tz } }).catch(() => null)
      if (!made?.event?.id) return 'Changed here, but not on your Google Calendar.'
      put((r) => ({ ...r, eventId: made.event.id }))
      await removeGoogleEvent(old.eventId)
      await refreshEvents()
    },
    [change, email, google.profile]
  )
  const removeReminder = useCallback(
    (id) => {
      // One that was going to be emailed, or to ring on a phone: that is cancelled too
      const old = read(email).reminders.find((r) => r.id === id)
      if (old?.emailId) cancelReminderEmail(old.emailId).catch(() => {})
      // One that is also on her Google Calendar: that event goes too
      if (old?.eventId && google.profile?.calendar) removeGoogleEvent(old.eventId)
      change((d) => ({ ...d, reminders: d.reminders.filter((r) => r.id !== id) }))
    },
    [change, email, google.profile]
  )

  const addEvent = useCallback(
    (e) => change((d) => ({ ...d, events: [...d.events, { id: newId(), allDay: false, ...e }].sort(byStart) })),
    [change]
  )
  /** `shown`: the event as it was on screen (one day of it, when it repeats: all of them change). */
  const updateEvent = useCallback(
    (shown, next) => change((d) => ({ ...d, events: d.events.map((e) => (e.id === String(shown.id).split('@')[0] ? changedEvent(e, shown, next) : e)).sort(byStart) })),
    [change]
  )
  // (one that repeats goes whole: see eachTime)
  const removeEvent = useCallback((id) => change((d) => ({ ...d, events: d.events.filter((e) => e.id !== String(id).split('@')[0]) })), [change])
  /** Past reminders off her list. What they left on her Google Calendar stays there. */
  const forgetReminders = useCallback((ids) => change((d) => ({ ...d, reminders: d.reminders.filter((r) => !ids.includes(r.id)) })), [change])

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


  const clearAll = useCallback(() => write(email, EMPTY), [email])

  // Signed in with Google: the calendar is Google's, and her address is the one she signed in with
  const calendar = google.profile?.calendar
    ? {
        events: google.events,
        addEvent: addGoogleEvent,
        updateEvent: updateGoogleEvent,
        removeEvent: removeGoogleEvent,
        dropEvent,
        refreshEvents,
        myEmail: data.myEmail || google.profile.email,
      }
    : { events: eachTime(data.events), addEvent, updateEvent, removeEvent, myEmail: data.myEmail || google.profile?.email || '' }

  return {
    ...data,
    google,
    ...calendar,
    addTask,
    updateTask,
    removeTask,
    addReminder,
    updateReminder,
    editReminder,
    removeReminder,
    forgetReminders,
    addMemory,
    removeMemory,
    addName,
    removeName,
    setMyEmail,
    clearAll,
  }
}
