// Signed in with Google or Apple: who she is and, with Google, her Google Calendar, the same on every device.
// The browser keeps only this app's session token; her Google tokens stay on the server.
import { useSyncExternalStore } from 'react'
import { apiUrl, googleFetch, loadGoogleSession, saveGoogleSession } from './api.js'
import { registerPush, unregisterPush } from './push.js'
import { addDays, fromInputs, startOfDay, toDateInput, toTimeInput } from './date.js'

const NONCE_KEY = 'ceo-assistant:google-nonce'
const ASKED_KEY = 'ceo-assistant:asked-sign-in'
const ERRORS = {
  denied: 'Sign-in was cancelled.',
  apple: 'Apple sign-in did not work. Try again.',
  calendar: 'Pamina needs access to your calendar: tick the calendar box on Google’s page.',
  failed: 'Sign-in did not work. Try again.',
}

// profile: { email, name, apple, calendar, google, account } when signed in (apple: with Apple · calendar: there is a
// Google Calendar · google: the address of the one connected to an Apple account · account: whose data it is) · events: her Google Calendar · loaded: the first read came back
// fresh: she signed in just now, in this visit (what she made before goes to her calendar, see moveToGoogle)
// asking: the choice between Google and Apple is on screen (SignIn.jsx)
let state = { profile: profileOf(loadGoogleSession()), events: [], loaded: false, error: '', fresh: false, asking: false }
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
  if (!session?.token) return null
  const email = session.email ?? ''
  const apple = session.provider === 'apple'
  // The same address in Google and in Apple is two accounts, each with its own data
  return { email, name: session.name ?? '', apple, calendar: !apple || Boolean(session.google), google: session.google, account: apple ? `apple:${email}` : email }
}

// Timed events arrive as instants; all-day ones as a day, shown on that day wherever she is
const revive = (e) => (e.allDay ? { ...e, start: fromInputs(e.start), end: fromInputs(e.start) } : { ...e, start: new Date(e.start), end: new Date(e.end) })
const byStart = (a, b) => a.start - b.start

export function forget(error = '') {
  saveGoogleSession(null)
  set({ profile: null, events: [], loaded: false, error })
}

export const askSignIn = () => set({ asking: true, error: '' })
export const closeSignIn = () => state.asking && set({ asking: false })

/** Send her to the sign-in page of 'google' or 'apple'; she comes back to this same page. */
export async function signIn(provider, extra = '') {
  set({ asking: false, error: '' })
  const api = await apiUrl()
  if (!api) return set({ error: 'The server is not configured.' })
  const nonce = crypto.randomUUID().replaceAll('-', '')
  sessionStorage.setItem(NONCE_KEY, nonce)
  const url = `${api}/${provider}/start?origin=${encodeURIComponent(window.location.origin)}&nonce=${nonce}${extra}`
  // In the phone app that page opens in the phone's browser (Google does not show it inside an app);
  // the app is handed the result back (see the appUrlOpen listener below)
  if (native()) return native().Browser.open({ url: `${url}&app=1` })
  window.location.assign(url)
}

/** Signed in with Apple: put a Google Calendar on that account. */
export const connectCalendar = () => signIn('google', '&connect=1')
export async function disconnectCalendar() {
  try {
    await googleFetch('/google/connect', { method: 'DELETE' })
    setCalendar(undefined)
  } catch {
    set({ error: 'Google Calendar could not be disconnected. Try again.' })
  }
}
/** Which Google Calendar an Apple account has now (undefined: none). */
function setCalendar(google, patch = {}) {
  const session = loadGoogleSession()
  if (session?.provider !== 'apple') return
  saveGoogleSession({ ...session, google })
  set({ profile: profileOf({ ...session, google }), events: [], loaded: false, error: '', ...patch })
}
/** Connected or disconnected on another device: this one finds out when it opens. */
async function checkCalendar() {
  if (!state.profile?.apple) return
  const me = await googleFetch('/me').catch(() => null)
  if (me && me.google !== state.profile?.google) setCalendar(me.google)
}

/** The phone app's own plugins (see capacitor.config.json), or undefined on the web. */
export const isPhoneApp = () => Boolean(native())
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
  if (!state.profile?.calendar) return Promise.resolve()
  reading ??= (async () => {
    try {
      const today = startOfDay(new Date())
      const range = `from=${addDays(today, -31).toISOString()}&to=${addDays(today, 124).toISOString()}`
      const { events } = await googleFetch(`/calendar/events?${range}`)
      if (state.profile) set({ events: events.map(revive).sort(byStart), loaded: true, error: '' })
    } catch (err) {
      if (err.code === 'reconnect' && state.profile?.apple) setCalendar(undefined, { error: 'Connect your Google Calendar again to see it.' })
      else if (err.code === 'reconnect') forget('Sign in with Google again to see your calendar.')
      else if (err.code !== 'deleted') // (deleted on another device: see sync in userData.js)
        set({ error: 'Your Google Calendar could not be read. Trying again shortly.' })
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

// Back from Google's or Apple's page: ?google_code=…&nonce=… (or ?google_error=…)
async function finishSignIn() {
  const q = new URLSearchParams(window.location.search)
  const connect = q.get('google_connect')
  const code = q.get('google_code') ?? connect
  const error = q.get('google_error')
  if (!code && !error) return
  const nonce = sessionStorage.getItem(NONCE_KEY)
  sessionStorage.removeItem(NONCE_KEY)
  window.history.replaceState(null, '', window.location.pathname + window.location.hash)
  // Only a sign-in this browser started counts
  if (!nonce || q.get('nonce') !== nonce) return
  // (already signed in: it was only her calendar)
  if (error) return set({ error: ERRORS[error] ?? ERRORS.failed, asking: error !== 'denied' && !state.profile })
  try {
    if (connect) return setCalendar((await googleFetch('/google/connect', { method: 'POST', body: { code } })).google, { fresh: true })
    const session = await googleFetch('/google/session', { method: 'POST', body: { code } })
    saveGoogleSession(session)
    set({ profile: profileOf(session), events: [], loaded: false, error: '', fresh: true, asking: false })
  } catch {
    set(connect ? { error: 'Google Calendar could not be connected. Try again.' } : { error: ERRORS.failed, asking: true })
  }
}

if (typeof window !== 'undefined') {
  const ready = async () => {
    await checkCalendar()
    refreshEvents()
    if (state.profile) registerPush() // the phone app: reminders as notifications
  }
  finishSignIn().then(ready)
  // The phone app, the first time: without an account it has no notifications and keeps everything on the phone
  if (native() && !state.profile && !localStorage.getItem(ASKED_KEY)) {
    localStorage.setItem(ASKED_KEY, '1')
    set({ asking: true })
  }
  // The phone app: back from the sign-in page in the phone's browser through heyreminders://signin?google_code=…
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
      set(profile ? { profile, asking: false, ...(profile.calendar ? {} : { events: [], loaded: false }) } : { profile: null, events: [], loaded: false })
      refreshEvents()
    }
  })
}

/** { profile, events, loaded, error } of the Google account she signed in with. */
export default function useGoogle() {
  return useSyncExternalStore(subscribe, () => state)
}
