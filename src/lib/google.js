// Signed in with Google or Apple: who she is and, with Google, her Google Calendar, the same on every device.
// The browser keeps only this app's session token; her Google tokens stay on the server.
import { useSyncExternalStore } from 'react'
import { apiUrl, googleFetch, loadGoogleSession, saveGoogleSession } from './api.js'
import { registerPush, unregisterPush } from './push.js'
import { isPhoneApp, onReturn, onWeb, openPage, origin, startProof, takeProof, takeReturn } from './signInPage.js'
import { addDays, fromInputs, startOfDay, toDateInput, toTimeInput } from './date.js'
import { googleChange } from './editEvent.js'

const ASKED_KEY = 'ceo-assistant:asked-sign-in'
// She just signed out: the page that starts over asks who she is (see signOut in userData.js)
export const ASK_AGAIN_KEY = 'ceo-assistant:ask-sign-in'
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

// Timed events arrive as instants; all-day ones as a day, shown on that day wherever she is (days: how many it lasts)
const revive = (e) => (e.allDay ? { ...e, start: fromInputs(e.start), end: fromInputs(e.start), days: Math.round((fromInputs(e.end) - fromInputs(e.start)) / 86_400_000) || 1 } : { ...e, start: new Date(e.start), end: new Date(e.end) })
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
  const api = await apiUrl().catch(() => '')
  if (!api) return set({ error: 'The server could not be reached. Try again.', asking: true })
  const { nonce, extra: proof } = await startProof()
  const back = await openPage(`${api}/${provider}/start?origin=${encodeURIComponent(origin())}&nonce=${nonce}${proof}${extra}`)
  if (back) await finishSignIn(back)
}

/** The iPhone app: Apple answered in its own window (no page), and its code becomes the session. */
export async function signInWithAppleCode(code, name) {
  set({ error: '' })
  try {
    enter(await googleFetch('/apple/native', { method: 'POST', body: { code, name } }))
  } catch {
    set({ error: ERRORS.apple, asking: true })
  }
}
function enter(session) {
  saveGoogleSession(session)
  set({ profile: profileOf(session), events: [], loaded: false, error: '', fresh: true, asking: false })
  return ready()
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

export { isPhoneApp }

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
        repeat: e.repeat,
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

/**
 * She changed an event by hand: shown at once, then changed in Google, which tells its guests.
 * Returns what to tell her when Google did not take it.
 */
export async function updateGoogleEvent(old, next) {
  const change = googleChange(old, next)
  if (!change) return
  set({ events: state.events.map((e) => (e.id === old.id ? { ...e, ...next } : e)).sort(byStart) })
  let error = ''
  try {
    await googleFetch('/calendar/events', { method: 'POST', body: { id: old.id, ...change, tz: Intl.DateTimeFormat().resolvedOptions().timeZone } })
  } catch (err) {
    error =
      err.code === 'reconnect'
        ? 'Google Calendar did not accept the change. Only who created a meeting can change it; if it is yours, sign in with Google again.'
        : 'The change could not be saved to Google Calendar.'
  }
  await refreshEvents()
  if (error) set({ error })
  return error || undefined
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

// Back from Google's or Apple's page with its answer: google_code=…&nonce=… (or google_error=…)
async function finishSignIn(q) {
  const connect = q.get('google_connect')
  const code = q.get('google_code') ?? connect
  const error = q.get('google_error')
  const { nonce, verifier } = takeProof()
  // Only a sign-in this device started counts
  if (!nonce || q.get('nonce') !== nonce) return
  // (already signed in: it was only her calendar)
  if (error) return set({ error: ERRORS[error] ?? ERRORS.failed, asking: error !== 'denied' && !state.profile })
  try {
    if (connect) {
      setCalendar((await googleFetch('/google/connect', { method: 'POST', body: { code, verifier } })).google, { fresh: true })
      return ready()
    }
    await enter(await googleFetch('/google/session', { method: 'POST', body: { code, verifier } }))
  } catch {
    set(connect ? { error: 'Google Calendar could not be connected. Try again.' } : { error: ERRORS.failed, asking: true })
  }
}

/** Signed in (or the app just opened): what comes from the server. */
export async function ready() {
  await checkCalendar()
  refreshEvents()
  if (state.profile) registerPush() // the phone app: reminders as notifications
}

if (onWeb) {
  const back = takeReturn()
  // (a sign-in that worked has already read everything)
  Promise.resolve(back && finishSignIn(back)).then(() => state.fresh || ready())
  if (localStorage.getItem(ASK_AGAIN_KEY)) {
    localStorage.removeItem(ASK_AGAIN_KEY)
    if (!state.profile) set({ asking: true })
  }
  // The phone app, the first time: without an account it has no notifications and keeps everything on the phone
  if (isPhoneApp() && !state.profile && !localStorage.getItem(ASKED_KEY)) {
    localStorage.setItem(ASKED_KEY, '1')
    set({ asking: true })
  }
  onReturn(finishSignIn)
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
