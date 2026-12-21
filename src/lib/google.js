// Signed in with Google: who she is and her Google Calendar, the same on every device.
// The browser keeps only this app's session token; her Google tokens stay on the server.
import { useSyncExternalStore } from 'react'
import { apiUrl, googleFetch, loadGoogleSession, saveGoogleSession } from './api.js'
import { registerPush, unregisterPush } from './push.js'
import { addDays, fromInputs, startOfDay, toDateInput, toTimeInput } from './date.js'

const NONCE_KEY = 'ceo-assistant:google-nonce'
const ERRORS = {
  denied: 'Google sign-in was cancelled.',
  calendar: 'Pamina needs access to your calendar: tick the calendar box on Google’s page.',
  failed: 'Google sign-in did not work. Try again.',
}

// profile: { email, name } when signed in · events: her Google Calendar · loaded: the first read came back
// fresh: she signed in just now, in this visit (what she made before goes to her calendar, see moveToGoogle)
let state = { profile: profileOf(loadGoogleSession()), events: [], loaded: false, error: '', fresh: false }
const listeners = new Set()
const set = (patch) => {
  state = { ...state, ...patch }
  listeners.forEach((l) => l())
}
const subscribe = (l) => {
  listeners.add(l)
  return () => listeners.delete(l)
}

function profileOf(session) {
  return session?.token ? { email: session.email ?? '', name: session.name ?? '' } : null
}

// Timed events arrive as instants; all-day ones as a day, shown on that day wherever she is
const revive = (e) => (e.allDay ? { ...e, start: fromInputs(e.start), end: fromInputs(e.start) } : { ...e, start: new Date(e.start), end: new Date(e.end) })
const byStart = (a, b) => a.start - b.start

function forget(error = '') {
  saveGoogleSession(null)
  set({ profile: null, events: [], loaded: false, error })
}

/** Send her to Google's sign-in page; she comes back to this same page. */
export async function signInWithGoogle() {
  const api = await apiUrl()
  if (!api) return set({ error: 'The server is not configured.' })
  const nonce = crypto.randomUUID().replaceAll('-', '')
  sessionStorage.setItem(NONCE_KEY, nonce)
  const url = `${api}/google/start?origin=${encodeURIComponent(window.location.origin)}&nonce=${nonce}`
  // In the iPhone app Google's page opens in the phone's browser (Google does not show it inside an app);
  // the app is handed the result back (see the appUrlOpen listener below)
  if (native()) return native().Browser.open({ url: `${url}&app=1` })
  window.location.assign(url)
}

/** The iPhone app's own plugins (see capacitor.config.json), or undefined on the web. */
const native = () => (typeof window !== 'undefined' && window.Capacitor?.isNativePlatform?.() ? window.Capacitor.Plugins : undefined)

/** Sign out on this device; `everywhere` also disconnects Pamina from her Google account. */
export async function signOutOfGoogle({ everywhere = false } = {}) {
  await unregisterPush()
  await googleFetch('/google/signout', { method: 'POST', body: { everywhere } }).catch(() => {})
  forget()
}

let reading = null
/** Read her calendar again: a month back to four months ahead. */
export function refreshEvents() {
  if (!state.profile) return Promise.resolve()
  reading ??= (async () => {
    try {
      const today = startOfDay(new Date())
      const range = `from=${addDays(today, -31).toISOString()}&to=${addDays(today, 124).toISOString()}`
      const { events } = await googleFetch(`/calendar/events?${range}`)
      if (state.profile) set({ events: events.map(revive).sort(byStart), loaded: true, error: '' })
    } catch (err) {
      if (err.code === 'reconnect') forget('Sign in with Google again to see your calendar.')
      else set({ error: 'Your Google Calendar could not be read. Trying again shortly.' })
    } finally {
      reading = null
    }
  })()
  return reading
}

/** Add an event from the dashboard form: shown at once, then confirmed by Google. */
export async function addGoogleEvent(e) {
  const temp = { id: `new-${Date.now()}`, allDay: false, ...e }
  set({ events: [...state.events, temp].sort(byStart) })
  try {
    await googleFetch('/calendar/events', {
      method: 'POST',
      body: {
        title: e.title,
        date: toDateInput(e.start),
        start: e.allDay ? undefined : toTimeInput(e.start),
        end: e.allDay ? undefined : toTimeInput(e.end),
        allDay: Boolean(e.allDay),
        calendar: e.source,
        location: e.location,
        guests: e.guests,
        meet: e.meet === true,
        tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
      },
    })
  } catch (err) {
    set({ error: err.code === 'reconnect' ? 'Sign in with Google again.' : 'The event could not be saved to Google Calendar.' })
  }
  await refreshEvents()
}

/** Delete an event from the dashboard: gone at once, then deleted in Google. */
export async function removeGoogleEvent(id) {
  set({ events: state.events.filter((e) => e.id !== id) })
  try {
    await googleFetch(`/calendar/events/${encodeURIComponent(id)}`, { method: 'DELETE' })
  } catch {
    set({ error: 'The event could not be deleted from Google Calendar.' })
    await refreshEvents()
  }
}

/** Her Google state right now, outside React. */
export const googleNow = () => state
/** What she made before signing in has been carried over. */
export const settleSignIn = () => state.fresh && set({ fresh: false })

/** Take an event off the screen that the server already deleted in Google. */
export const dropEvent = (id) => set({ events: state.events.filter((e) => e.id !== id) })

// Back from Google's page: ?google_code=…&nonce=… (or ?google_error=…)
async function finishSignIn() {
  const q = new URLSearchParams(window.location.search)
  const code = q.get('google_code')
  const error = q.get('google_error')
  if (!code && !error) return
  const nonce = sessionStorage.getItem(NONCE_KEY)
  sessionStorage.removeItem(NONCE_KEY)
  window.history.replaceState(null, '', window.location.pathname + window.location.hash)
  // Only a sign-in this browser started counts
  if (!nonce || q.get('nonce') !== nonce) return
  if (error) return set({ error: ERRORS[error] ?? ERRORS.failed })
  try {
    const session = await googleFetch('/google/session', { method: 'POST', body: { code } })
    saveGoogleSession(session)
    set({ profile: profileOf(session), error: '', fresh: true })
  } catch {
    set({ error: ERRORS.failed })
  }
}

if (typeof window !== 'undefined') {
  const ready = () => {
    refreshEvents()
    if (state.profile) registerPush() // the iPhone app: reminders as notifications
  }
  finishSignIn().then(ready)
  // The iPhone app: back from Google's page in the phone's browser through heyreminders://signin?google_code=…
  native()?.App?.addListener('appUrlOpen', ({ url }) => {
    if (!/^heyreminders:\/\/signin/.test(url ?? '')) return
    native().Browser.close().catch(() => {})
    window.history.replaceState(null, '', `${window.location.pathname}?${url.split('?')[1] ?? ''}${window.location.hash}`)
    finishSignIn().then(ready)
  })
  // Changes made in Google Calendar or on another device show up here within a minute, or on coming back
  setInterval(() => document.visibilityState === 'visible' && refreshEvents(), 60_000)
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && refreshEvents())
  window.addEventListener('storage', (e) => {
    // Signed in or out in another tab
    if (e.key === 'ceo-assistant:google') {
      const profile = profileOf(loadGoogleSession())
      set(profile ? { profile } : { profile: null, events: [], loaded: false })
      refreshEvents()
    }
  })
}

/** { profile, events, loaded, error } of the Google account she signed in with. */
export default function useGoogle() {
  return useSyncExternalStore(subscribe, () => state)
}
