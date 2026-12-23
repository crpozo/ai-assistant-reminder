// Voice diagnostics: off unless the app was opened with ?diag=1 (stays on until ?diag=0).
// Keeps, on this device only, what the microphone picked up and what speech recognition answered in
// the last minute and a half, so a turn that went wrong can be downloaded and looked at. Nothing is
// sent anywhere by itself.
const KEY = 'ceo-assistant:diag'
const MAX_CHUNKS = 900 // 100 ms each
const MAX_EVENTS = 6000

let on = false
if (typeof window !== 'undefined') {
  try {
    const asked = new URLSearchParams(window.location.search).get('diag')
    if (asked === '1') localStorage.setItem(KEY, '1')
    if (asked === '0') localStorage.removeItem(KEY)
    on = localStorage.getItem(KEY) === '1'
  } catch {
    on = false
  }
}
const events = []
const audio = [] // { t, rms, state, pcm }

export const diagOn = () => on
/** The phone app's voice test keeps the record without being asked in the address. */
export const turnOn = () => (on = true)

/** Something that happened (a turn began, results arrived, a turn was delivered…). */
export function note(type, data = {}) {
  if (!on) return
  events.push({ t: Date.now(), type, ...data })
  if (events.length > MAX_EVENTS) events.splice(0, 1000)
}

/** One 100 ms chunk from the microphone (16 kHz, 16-bit), as the app got it. */
export function heard(pcm, rms, state) {
  if (!on) return
  audio.push({ t: Date.now(), rms: +rms.toFixed(4), state, pcm: new Uint8Array(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength)) })
  if (audio.length > MAX_CHUNKS) audio.shift()
}

/** Transcribe results as the lab records them. */
export const compact = (results = []) =>
  results.map((r) => ({
    id: r.ResultId,
    partial: r.IsPartial,
    start: r.StartTime,
    end: r.EndTime,
    text: r.Alternatives?.[0]?.Transcript ?? '',
    items: (r.Alternatives?.[0]?.Items ?? []).map((i) => ({ w: i.Content, p: i.Type === 'punctuation' ? 1 : 0, s: i.StartTime, e: i.EndTime, c: i.Confidence, st: i.Stable })),
  }))

const base64 = (bytes) => {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

/** The record so far. `about`: where it was made (page, build, userAgent, language). */
export function record(about) {
  const total = audio.reduce((n, a) => n + a.pcm.length, 0)
  const pcm = new Uint8Array(total)
  let at = 0
  for (const a of audio) (pcm.set(a.pcm, at), (at += a.pcm.length))
  return {
    kind: 'pamina-voice-diagnostics',
    version: 1,
    savedAt: new Date().toISOString(),
    ...about,
    events,
    chunks: audio.map((a) => ({ t: a.t, rms: a.rms, state: a.state })),
    audio: { format: 'pcm_s16le', rate: 16000, base64: base64(pcm) },
  }
}

/** The record so far, as a file to save. */
export function download() {
  const data = record({
    page: window.location.origin,
    build: [...document.scripts].map((s) => s.src.split('/').pop()).filter((s) => /^index-/.test(s))[0] ?? null,
    userAgent: navigator.userAgent,
    language: navigator.language,
  })
  const url = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }))
  const a = document.createElement('a')
  a.href = url
  a.download = `pamina-diagnostico-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10000)
}
