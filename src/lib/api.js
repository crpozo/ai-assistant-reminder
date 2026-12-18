// Backend calls. The API URL comes from /config.json (written at publish time),
// or VITE_API_URL during local development.
let configPromise

function getConfig() {
  configPromise ??= fetch('/config.json', { cache: 'no-store' })
    .then((r) => (r.ok ? r.json() : {}))
    .catch(() => ({}))
    .then((c) => ({ ...c, apiUrl: import.meta.env.VITE_API_URL || c.apiUrl }))
  return configPromise
}

export const apiUrl = () => getConfig().then((c) => c.apiUrl)

// Signed in with Google: this app's own session token ({ token, email, name }), sent with each call
const GOOGLE_KEY = 'ceo-assistant:google'
export function loadGoogleSession() {
  try {
    return JSON.parse(localStorage.getItem(GOOGLE_KEY))
  } catch {
    return null
  }
}
export function saveGoogleSession(session) {
  try {
    if (session) localStorage.setItem(GOOGLE_KEY, JSON.stringify(session))
    else localStorage.removeItem(GOOGLE_KEY)
  } catch {
    // storage blocked: signed in for this visit only
  }
}
const authHeader = () => {
  const token = loadGoogleSession()?.token
  return token ? { authorization: `Bearer ${token}` } : {}
}

/** A call to the Google routes of the API. Throws an error with `code` ('reconnect' = sign in again). */
export async function googleFetch(path, { method = 'GET', body } = {}) {
  const { apiUrl } = await getConfig()
  if (!apiUrl) throw new Error('API URL not configured')
  const res = await fetch(`${apiUrl}${path}`, {
    method,
    headers: { ...authHeader(), ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  const data = res.status === 204 ? {} : await res.json().catch(() => ({}))
  if (!res.ok) throw Object.assign(new Error(data.error || `Error ${res.status}`), { code: data.code, status: res.status })
  return data
}

/** A short-lived AssemblyAI streaming token: { token, model, expiresIn } (seconds). */
export async function getListenToken() {
  const { apiUrl } = await getConfig()
  if (!apiUrl) throw new Error('API URL not configured')
  const res = await fetch(`${apiUrl}/listen`, { method: 'POST' })
  if (!res.ok) throw new Error(`Listen error ${res.status}`)
  return res.json()
}

/** Send an email the user confirmed. Throws with a readable message if it can't be sent. */
export async function sendEmail({ to, subject, body }) {
  const { apiUrl } = await getConfig()
  if (!apiUrl) throw new Error('API URL not configured')
  const res = await fetch(`${apiUrl}/email`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ to, subject, body }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || (res.status === 429 ? 'Too many emails, try again in a minute' : 'The email could not be sent'))
  return data
}

const timeZone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone
  } catch {
    return undefined
  }
}

/** Cancel the email of a reminder she deleted. */
export async function cancelReminderEmail(id) {
  const { apiUrl } = await getConfig()
  if (!apiUrl) return
  await fetch(`${apiUrl}/reminder-email/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

/**
 * Ask the assistant. Returns { reply, source: 'model' | 'prepared', model, audio (base64 MP3) | null }.
 * `fallback` is spoken if the model is unavailable.
 */
export async function askAssistant({ message, context, fallback, history = [], speak = true, eventIds, signal }) {
  const { apiUrl } = await getConfig()
  if (!apiUrl) throw new Error('API URL not configured')
  // No answer after this long: she is told it failed instead of waiting in silence (the server gives up at 25 s)
  const limit = new AbortController()
  const abort = () => limit.abort()
  signal?.addEventListener('abort', abort, { once: true })
  if (signal?.aborted) abort()
  const timer = setTimeout(abort, 20000)
  const send = () =>
    fetch(`${apiUrl}/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...authHeader() },
      // eventIds: which Google Calendar event each [e1] ref in the context is, so the server can change it
      // hold: nothing is written until this answer is committed (she may still be talking, and it is dropped then)
      body: JSON.stringify({ message, context, fallback, history, speak, tz: timeZone(), eventIds, hold: true }),
      signal: limit.signal,
    })
  // One quiet retry on a dropped connection or a busy server, so a blip doesn't lose what she asked
  let res
  try {
    try {
      res = await send()
    } catch (err) {
      if (signal?.aborted) throw err
    }
    if (limit.signal.aborted) throw new Error('Assistant timed out')
    if (!res || [429, 500, 502, 503, 504].includes(res.status)) {
      await new Promise((r) => setTimeout(r, 700))
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
      res = await send()
    }
    if (!res.ok) throw new Error(`Assistant error ${res.status}`)
    return await res.json()
  } catch (err) {
    // Our own time limit is a failure to tell her about, not a request she cancelled
    if (limit.signal.aborted && !signal?.aborted) throw new Error('Assistant timed out')
    throw err
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
  }
}

/**
 * The answer is about to be said: the server now does what it left waiting (her Google Calendar, emails and
 * texts to schedule or send). Returns { actions, reply? }: `reply` only when she must hear something else.
 * Throws with `gone` when the answer waited too long and nothing was done.
 */
export async function commitAnswer({ commit, reply, actions, eventIds }) {
  const { apiUrl } = await getConfig()
  const send = async () => {
    // (no answer in 10 seconds: asked again, then she is told)
    const limit = new AbortController()
    const timer = setTimeout(() => limit.abort(), 10000)
    try {
      return await fetch(`${apiUrl}/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...authHeader() },
        body: JSON.stringify({ commit, reply, actions, eventIds, tz: timeZone() }),
        signal: limit.signal,
      })
    } finally {
      clearTimeout(timer)
    }
  }
  // Asking twice is safe: the server does it once and answers the same (409: it is still at it)
  let res = await send().catch(() => null)
  if (!res || [409, 429, 500, 502, 503, 504].includes(res.status)) {
    await new Promise((r) => setTimeout(r, 700))
    res = await send()
  }
  if (!res.ok) throw Object.assign(new Error(`Assistant error ${res.status}`), { gone: res.status === 410 })
  return res.json()
}
