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

/** A 5-minute signed WebSocket URL for live speech-to-text (Amazon Transcribe). */
export async function getListenUrl(prefer = 'en-US') {
  const { apiUrl } = await getConfig()
  if (!apiUrl) throw new Error('API URL not configured')
  const res = await fetch(`${apiUrl}/listen`, { method: 'POST', body: JSON.stringify({ prefer }) })
  if (!res.ok) throw new Error(`Listen error ${res.status}`)
  return res.json()
}

/** One signed URL per language ({ 'es-US': url, 'en-US': url }), for transcribing both side by side. */
export async function getListenUrls() {
  const { apiUrl } = await getConfig()
  if (!apiUrl) throw new Error('API URL not configured')
  const res = await fetch(`${apiUrl}/listen`, { method: 'POST', body: JSON.stringify({ both: true }) })
  if (!res.ok) throw new Error(`Listen error ${res.status}`)
  return (await res.json()).urls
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
export async function askAssistant({ message, context, fallback, history = [], speed = 'normal', speak = true, signal }) {
  const { apiUrl } = await getConfig()
  if (!apiUrl) throw new Error('API URL not configured')
  const send = () =>
    fetch(`${apiUrl}/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message, context, fallback, history, speed, speak, tz: timeZone() }),
      signal,
    })
  // One quiet retry on a dropped connection or a busy server, so a blip doesn't lose what she asked
  let res
  try {
    res = await send()
  } catch (err) {
    if (signal?.aborted) throw err
  }
  if (!res || [429, 500, 502, 503, 504].includes(res.status)) {
    await new Promise((r) => setTimeout(r, 700))
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    res = await send()
  }
  if (!res.ok) throw new Error(`Assistant error ${res.status}`)
  return res.json()
}
