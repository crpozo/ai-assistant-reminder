// Pamina's voice as it is generated: the reply's text goes to AssemblyAI's streaming text-to-speech over a
// WebSocket that is already open, and the audio plays as it arrives (the first sound about 150 ms later,
// instead of waiting for the server to make the whole reply as an MP3).
// A connection speaks one voice in one language, so one is kept open for each (English and Spanish).
import { getListenToken } from './api.js'
import { note } from './voiceDiag.js'

const SOCKET_URL = 'wss://tts.us.assemblyai.com/v1/ws'
const SPEECH_URL = 'https://tts.us.assemblyai.com/v1/speech'
const RATE = 24000 // the voice's own rate (16-bit mono)
const LANGUAGE = { en: 'english', es: 'spanish' }
const TOKEN_MARGIN_MS = 60000 // a token is used well before it expires
const KEEP_OPEN_MS = 5 * 60000 // connections stay open this long after the last reply…
const PING_MS = 50000 // …kept alive (the service closes one after 2 idle minutes)
const FIRST_SOUND_MS = 2500 // no sound by then: the reply is spoken another way
const LEAD_S = 0.05 // audio is scheduled this far ahead, so chunks join without gaps

/** Thrown when the voice was stopped on purpose (she interrupted, a new reply began). */
export class Stopped extends Error {
  constructor() {
    super('Voice stopped')
    this.name = 'Stopped'
  }
}

// Bracketed notes would be read aloud
const clean = (text) => text.replace(/\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim()

export function createVoiceStream() {
  let tok = null // { token, voices, expiresIn, at }
  let fetching = null
  const socks = {} // language → { ws, ready, job, dropping }
  let lastUsed = 0
  let pinger = 0

  const fresh = () => tok && Date.now() - tok.at < tok.expiresIn * 1000 - TOKEN_MARGIN_MS
  const token = () => {
    if (fresh()) return Promise.resolve(tok)
    fetching ??= getListenToken()
      .then((res) => {
        if (!res?.speech?.token) throw new Error('No speech token')
        tok = { ...res.speech, at: Date.now() }
        return tok
      })
      .finally(() => (fetching = null))
    return fetching
  }

  const send = (s, msg) => {
    try {
      if (s.ws?.readyState === 1) s.ws.send(JSON.stringify(msg))
    } catch {
      // closing: onclose tidies up
    }
  }

  function open(lang) {
    const had = socks[lang]
    if (had && (!had.ws || had.ws.readyState <= 1)) return had
    const s = { ws: null, ready: false, job: null, dropping: 0 }
    socks[lang] = s
    const gone = () => {
      s.ready = false
      if (socks[lang] === s) delete socks[lang]
      s.job?.fail(new Error('Voice connection closed'))
    }
    token()
      .then((t) => {
        if (socks[lang] !== s) return
        const params = new URLSearchParams({
          voice_id: t.voices[lang],
          language: LANGUAGE[lang],
          sample_rate: String(RATE),
          encoding: 'pcm_s16le',
          word_boundaries: 'false',
          token: t.token,
        })
        const ws = new WebSocket(`${SOCKET_URL}?${params}`)
        s.ws = ws
        ws.onclose = gone
        ws.onerror = gone
        ws.onmessage = (e) => {
          let m
          try {
            m = JSON.parse(e.data)
          } catch {
            return
          }
          if (m.type === 'Begin') s.ready = true
          else if (m.type === 'Cancelled') s.dropping = Math.max(0, s.dropping - 1)
          // Sound still arriving for a reply that was cut off is thrown away
          else if (m.type === 'Audio') s.dropping || s.job?.audio(m.audio)
          else if (m.type === 'FlushDone') s.dropping || s.job?.done()
          else if (m.type === 'Error') note('voice-stream-error', { kind: m.error_type, code: m.error_code })
        }
      })
      .catch(gone)
    return s
  }

  /** Open both connections ahead of the reply, and keep them for a while. */
  function warm() {
    lastUsed = Date.now()
    if (typeof WebSocket === 'undefined') return
    open('en')
    open('es')
    pinger ||= setInterval(() => {
      const idle = Date.now() - lastUsed > KEEP_OPEN_MS
      for (const s of Object.values(socks)) {
        if (s.job || !s.ready) continue
        send(s, { type: idle ? 'Terminate' : 'KeepAlive' })
      }
      if (idle) {
        clearInterval(pinger)
        pinger = 0
      }
    }, PING_MS)
  }

  /** Both voices are connected: the reply can be asked for as text only. */
  const ready = () => Boolean(socks.en?.ready && socks.es?.ready)

  let current = null // the reply being spoken: { stop }

  /**
   * Speak `text`, playing through `out` (a node of `ctx`). Resolves once the first sound is scheduled, with a
   * guess of how long it will take to say (ms); `onEnd` fires when the last sound has played.
   * Rejects if it can't be spoken this way (the caller falls back), or with Stopped if it was cut off first.
   */
  function play(text, lang, { ctx, out, onEnd } = {}) {
    stop()
    lastUsed = Date.now()
    const s = socks[lang]
    const words = clean(text).slice(0, 1900)
    if (!s?.ready || !words) return Promise.reject(new Error('Voice stream not ready'))
    return new Promise((resolve, reject) => {
      const sources = new Set()
      let nextAt = 0
      let started = false
      let delivered = false // all the sound has arrived
      let over = false
      let timer = 0
      const sentAt = performance.now()
      const end = () => {
        if (over) return
        over = true
        clearTimeout(timer)
        if (s.job === job) s.job = null
        if (current === handle) current = null
      }
      const maybeEnd = () => {
        if (over || !delivered || sources.size) return
        end()
        onEnd?.()
      }
      const silence = () => {
        for (const src of sources) {
          src.onended = null
          try {
            src.stop()
          } catch {
            // already stopped
          }
        }
        sources.clear()
      }
      const job = {
        audio(base64) {
          if (over) return
          const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
          const pcm = new Int16Array(bytes.buffer, 0, bytes.length >> 1)
          if (!pcm.length) return
          const buffer = ctx.createBuffer(1, pcm.length, RATE)
          const data = buffer.getChannelData(0)
          for (let i = 0; i < pcm.length; i++) data[i] = pcm[i] / 32768
          const src = ctx.createBufferSource()
          src.buffer = buffer
          src.connect(out)
          nextAt = Math.max(nextAt, ctx.currentTime + LEAD_S)
          src.start(nextAt)
          nextAt += buffer.duration
          sources.add(src)
          src.onended = () => {
            sources.delete(src)
            maybeEnd()
          }
          if (!started) {
            started = true
            clearTimeout(timer)
            note('voice-stream', { lang, firstSoundMs: Math.round(performance.now() - sentAt) })
            resolve(600 + words.length * 68)
          }
        },
        done() {
          delivered = true
          if (!started) return job.fail(new Error('No sound for this reply'))
          maybeEnd()
        },
        fail(err) {
          if (over) return
          if (started) {
            // The connection dropped mid-reply: what already arrived plays out
            delivered = true
            return maybeEnd()
          }
          end()
          reject(err)
        },
      }
      const handle = {
        stop(why = new Stopped()) {
          if (over) return
          silence()
          // Still being generated: tell the service to drop the rest
          if (!delivered && s.ws?.readyState === 1) {
            s.dropping++
            send(s, { type: 'Cancel' })
          }
          end()
          if (!started) reject(why)
        },
      }
      timer = setTimeout(() => started || handle.stop(new Error('Voice stream too slow')), FIRST_SOUND_MS)
      s.job = job
      current = handle
      send(s, { type: 'Generate', text: words })
      send(s, { type: 'Flush' })
    })
  }

  /** Cut off the reply being spoken, if any. */
  function stop() {
    current?.stop()
    current = null
  }

  /** The same voice as one MP3 (base64), straight from the service: for when the stream can't be used. */
  async function mp3(text, lang) {
    const t = await token()
    const res = await fetch(SPEECH_URL, {
      method: 'POST',
      headers: { authorization: t.token, 'content-type': 'application/json' },
      body: JSON.stringify({ text: clean(text).slice(0, 4900), voice_id: t.voices[lang], language: LANGUAGE[lang], encoding: 'mp3', stream: false }),
      signal: AbortSignal.timeout(8000),
    })
    if (!res.ok) throw new Error(`Speech ${res.status}`)
    const bytes = new Uint8Array(await res.arrayBuffer())
    let binary = ''
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
    return btoa(binary)
  }

  function close() {
    stop()
    clearInterval(pinger)
    pinger = 0
    for (const s of Object.values(socks)) send(s, { type: 'Terminate' })
  }

  return { warm, ready, play, stop, mp3, close }
}
