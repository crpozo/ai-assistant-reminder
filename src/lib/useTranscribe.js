import { useCallback, useEffect, useRef, useState } from 'react'
import { getListenUrls } from './api.js'
import { audioEvent, readMessage, workletModule } from './transcribeStream.js'

// End of turn: how long a pause means "I'm done"
const SILENCE_MS = 1000
// ...longer when the sentence is clearly unfinished ("and…", "the…", "y…", "que…")
const SILENCE_UNFINISHED_MS = 2800
// Transcribe runs about a second behind the audio: wait for its words to settle, up to this long
const SETTLE_MAX_MS = 4000
const UNFINISHED =
  /\b(and|or|but|so|because|to|the|a|an|of|for|with|at|on|in|my|your|um+|uh+|like|then|that|if|about|from|is|are|i'm|i|y|o|pero|que|de|del|el|la|los|las|un|una|para|con|en|mi|tu|este|esta|eh+|em+|entonces|porque|como)\s*$/i
const MAX_MS = 60000 // hard cap on one turn
const IDLE_CLOSE_MS = 8000 // no voice for this long: stop streaming (Transcribe bills streamed audio)
const PRE_ROLL = 8 // chunks of 100 ms kept before the voice starts, so the first word isn't cut
const MIN_LEVEL = 0.02 // quietest sound that counts as voice (taps, clicks and room noise stay below)
// Words from far away (music, other tables) reach the mic much quieter than her voice close to the phone.
// A word counts only if the mic was at least this share of her recent speaking level while it was said.
const NEAR_SHARE = 0.3
const MIN_WORD_LEVEL = 0.012
// ...and a turn counts only if at least one word reached this share (a few stray far-off words never do)
const TURN_SHARE = 0.4
const STALL_MS = 1800 // no new words for this long after a pause: the turn is over
const DEAF_TAIL_MS = 350 // after she stops, her last word still rings in the room
const MIN_CONFIDENCE = 0.5 // words Transcribe is unsure of are usually noise
const SHORT_CONFIDENCE = 0.75 // ...and a lone short word ("sí", "ya", "no") needs to be clearer still
const URL_TTL_MS = 240000 // signed URLs last 5 minutes

// She switches between Spanish and English at any moment. Language detection on a stream needs
// several seconds and garbles short phrases, so each turn is transcribed in both languages side by
// side and the version Transcribe is surer of wins.
const LANGS = ['es-US', 'en-US']
// The language she spoke last: shown first while both are still guessing
const LANG_KEY = 'ceo-assistant:lang'
const lastLanguage = () => (localStorage.getItem(LANG_KEY) === 'es-US' ? 'es-US' : 'en-US') // English is her main language

const supportedHere =
  typeof window !== 'undefined' &&
  Boolean(navigator.mediaDevices?.getUserMedia && window.AudioWorkletNode && window.WebSocket)

/**
 * Speech-to-text with Amazon Transcribe, English and Spanish, from an always-open microphone.
 *
 * The mic is captured with the phone's echo cancellation (as in a call), so the assistant's
 * own voice is removed before anything is transcribed and you can talk over her.
 * Audio is only streamed while someone is talking (plus a short tail), to keep costs down.
 *
 * Same interface as useSpeechInput: start() begins a turn, onFinal(text) ends it once,
 * onPartial(text) fires as words arrive. open() / close() turn the microphone on and off.
 * onError: 'not-allowed' (mic blocked) or 'transcribe-unavailable' (fall back to the browser).
 * onLevel(rms) reports the mic loudness every 100 ms (for the orb).
 */
export default function useTranscribe({ onFinal, onError, onPartial, onLevel } = {}) {
  const cbs = useRef({})
  cbs.current = { onFinal, onError, onPartial, onLevel }
  const [interim, setInterim] = useState('')
  const eng = useRef({
    mic: null, // { stream, ctx, node }
    opening: null,
    socks: [], // one live stream per language: { lang, ws, open, pending }
    wsState: 'closed', // closed | connecting | open
    ring: [],
    ringLevels: [], // loudness of each chunk in the ring
    levels: [], // loudness of each 100 ms chunk of the current stream, in order (word times map onto it)
    speechLevel: 0.06, // how loud her voice reaches the mic (recent peaks, slowly fading)
    pending: [], // audio captured while the URLs are being fetched
    lastVoice: 0,
    voiceRun: 0,
    floor: 0.004,
    recent: [], // loudness of the last 3 s, to find the room's quiet level
    failures: 0,
    deaf: false, // while she speaks on phones without echo cancellation: send silence instead
    deafUntil: 0, // ...and for a moment after (room echo of her last word)
    urls: null, // signed stream URLs fetched ahead of time { urls, at }
  })
  // Per turn, per language: what each stream heard and how sure it was
  // { segs: { lang: Map(resultId → text) }, score: { lang: Map(resultId → points) }, unsettled, timers }
  const turn = useRef(null)
  const consumed = useRef(new Set()) // `${lang}:${resultId}` already delivered (Transcribe keeps updating them)

  const textOf = (t, lang) => [...t.segs[lang].values()].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim()
  const pointsOf = (t, lang) => [...t.score[lang].values()].reduce((a, b) => a + b, 0)
  // The language that heard her best: by confidence once phrases are final, until then her last language
  const bestLang = (t) => {
    const [a, b] = LANGS.map((l) => pointsOf(t, l))
    if (a || b) return a > b ? LANGS[0] : LANGS[1] // a tie goes to English, her main language
    const first = lastLanguage()
    const other = LANGS.find((l) => l !== first)
    return textOf(t, first) || !textOf(t, other) ? first : other
  }
  const heardOf = (t) => textOf(t, bestLang(t))

  const newTurn = () => ({
    segs: Object.fromEntries(LANGS.map((l) => [l, new Map()])),
    score: Object.fromEntries(LANGS.map((l) => [l, new Map()])),
    unsettled: new Set(),
    timers: {},
    started: Date.now(),
    changedAt: Date.now(),
  })
  const clearTurn = (t) => {
    Object.values(t.timers).forEach(clearTimeout)
    t.timers = {}
  }
  const consume = (t) => {
    const c = consumed.current
    for (const l of LANGS) t.segs[l].forEach((_, id) => c.add(`${l}:${id}`))
    if (c.size > 800) consumed.current = new Set([...c].slice(-300))
  }

  const deliver = useCallback(() => {
    const t = turn.current
    if (!t) return
    turn.current = null
    clearTurn(t)
    consume(t)
    setInterim('')
    const lang = bestLang(t)
    const spoke = (t.peak ?? 0) >= eng.current.speechLevel * TURN_SHARE
    const heard = spoke ? textOf(t, lang) : ''
    if (heard) localStorage.setItem(LANG_KEY, lang)
    const other = spoke ? textOf(t, LANGS.find((l) => l !== lang)) : '' // the other language's reading of the same words
    cbs.current.onFinal?.(heard, other)
  }, [])

  // ---------- Transcribe connections (one per language)

  const endStream = useCallback(() => {
    const e = eng.current
    const socks = e.socks
    e.socks = []
    e.wsState = 'closed'
    e.pending = []
    for (const s of socks) {
      try {
        if (s.ws.readyState === WebSocket.OPEN) s.ws.send(audioEvent(new Uint8Array(0))) // "that's all"
      } catch {
        // closing anyway
      }
      setTimeout(() => s.ws.close(), 1500) // let the last results arrive
    }
  }, [])

  // Audio to every stream (each holds it until its connection opens)
  const sendAll = (bytes, rms = 0) => {
    const e = eng.current
    e.levels.push(rms)
    if (!e.socks.length) return void e.pending.push(bytes)
    for (const s of e.socks) {
      if (!s.open) s.pending.push(bytes)
      else
        try {
          s.ws.send(audioEvent(bytes))
        } catch {
          // closing
        }
    }
  }

  const scheduleEnd = useCallback(
    (t) => {
      clearTimeout(t.timers.silence)
      const heard = heardOf(t)
      if (!heard) return
      const need = UNFINISHED.test(heard) ? SILENCE_UNFINISHED_MS : SILENCE_MS
      // The pause is measured from when the voice actually stopped, not from when Transcribe's text
      // arrived (it runs about a second behind): otherwise that second is waited out twice
      const check = () => {
        if (turn.current !== t) return
        const quietFor = Date.now() - eng.current.lastVoice
        const settled = !t.unsettled.size || quietFor >= SETTLE_MAX_MS
        // A noisy room keeps looking like a voice: then no new words for a while means done
        const noisyStall = quietFor < 600 && Date.now() - t.changedAt > STALL_MS
        if (settled && (quietFor >= need || noisyStall)) deliver()
        else t.timers.silence = setTimeout(check, 120)
      }
      t.timers.silence = setTimeout(check, 120)
    },
    [deliver]
  )

  // Keep only the words said close to the phone: loud enough compared with her own voice
  const nearOnly = (alt, levels) => {
    const items = alt?.Items
    if (!items?.length) return alt
    const e = eng.current
    const need = Math.max(MIN_WORD_LEVEL, e.floor * 3, e.speechLevel * NEAR_SHARE)
    let peak = 0
    const near = (i) => {
      if (typeof i.StartTime !== 'number') return (peak = Infinity), true
      const from = Math.max(0, Math.floor(i.StartTime * 10))
      const to = Math.ceil((i.EndTime ?? i.StartTime) * 10)
      const span = levels.slice(from, to + 1)
      if (!span.length) return false // no record of that moment: not hers
      const level = Math.max(...span)
      if (level >= need) peak = Math.max(peak, level)
      return level >= need
    }
    const kept = []
    for (const i of items) {
      if (i.Type === 'punctuation') {
        if (kept.length && kept[kept.length - 1].Type !== 'punctuation') kept.push(i)
      } else if (near(i)) kept.push(i)
    }
    if (kept.length === items.length) return { ...alt, peak }
    const Transcript = kept.reduce((t, i) => (i.Type === 'punctuation' ? t + i.Content : t ? `${t} ${i.Content}` : i.Content), '')
    return { ...alt, Items: kept, Transcript, peak }
  }

  const onResults = useCallback(
    (lang, results = [], levels = eng.current.levels) => {
      const t = turn.current
      if (!t) return // between turns: later updates of the same phrase are picked up by the next turn
      let changed = false
      const raw = [] // exactly what was heard, before the noise filter (a quiet "para" still counts as a stop word)
      for (const r of results) {
        const id = r.ResultId
        if (!id || consumed.current.has(`${lang}:${id}`)) continue
        const key = `${lang}:${id}`
        const alt = nearOnly(r.Alternatives?.[0], levels)
        let text = alt?.Transcript?.trim() ?? ''
        if (text) t.peak = Math.max(t.peak ?? 0, alt.peak ?? 0)
        if (text) raw.push(text)
        // A short finished phrase that Transcribe barely believes is a cough, a door, the TV…: drop it
        const words = (alt?.Items ?? []).filter((i) => i.Type === 'pronunciation' && typeof i.Confidence === 'number')
        // Lone "sí" / "ya" is what Spanish recognition tends to invent from a breath or echo: ask more of it
        const short = words.length && words.every((i) => (i.Content ?? '').length <= 3)
        const needed = short ? SHORT_CONFIDENCE : MIN_CONFIDENCE
        if (!r.IsPartial && words.length && words.length <= 2 && words.reduce((a, i) => a + i.Confidence, 0) / words.length < needed) text = ''
        // How sure this language is of the phrase: sure words count much more than doubtful ones
        if (!r.IsPartial) t.score[lang].set(id, text ? words.reduce((a, i) => a + i.Confidence ** 2, 0) : 0)
        // With stabilization on, a partial whose words are all stable won't change any more
        const stable = r.IsPartial && words.length > 0 && (alt?.Items ?? []).every((i) => i.Stable !== false)
        if (r.IsPartial && !stable) t.unsettled.add(key)
        else t.unsettled.delete(key)
        if (t.segs[lang].get(id) !== text) {
          t.segs[lang].set(id, text)
          changed = true
        }
      }
      const spoke = (t.peak ?? 0) >= eng.current.speechLevel * TURN_SHARE
      if (!changed) {
        if (raw.length && spoke) cbs.current.onPartial?.(heardOf(t), '', raw.join(' '))
        return
      }
      t.changedAt = Date.now()
      const heard = heardOf(t)
      setInterim(spoke ? heard : "")
      // While she speaks, a word heard by either language can interrupt her ("Stop", "Para")
      const other = textOf(t, LANGS.find((l) => l !== bestLang(t)))
      if (spoke) cbs.current.onPartial?.(heard || other, other, raw.join(' '))
      scheduleEnd(t)
    },
    [scheduleEnd]
  )

  // Signed URLs are valid for 5 minutes: keep a pair ready so connecting skips a round trip
  const prefetchUrls = useCallback(() => {
    const e = eng.current
    if (e.fetchingUrls) return
    e.fetchingUrls = true
    getListenUrls()
      .then((urls) => (e.urls = { urls, at: Date.now() }))
      .catch(() => {})
      .finally(() => (e.fetchingUrls = false))
  }, [])
  const takeUrls = () => {
    const e = eng.current
    const u = e.urls
    e.urls = null
    return u && Date.now() - u.at < URL_TTL_MS ? u.urls : null
  }

  const openSock = (lang, url, pending) => {
    const e = eng.current
    // Each connection keeps its own loudness record: word times count from its first chunk
    const s = { lang, ws: new WebSocket(url), open: false, pending, levels: e.levels }
    s.ws.binaryType = 'arraybuffer'
    s.ws.onopen = () => {
      if (!e.socks.includes(s)) return s.ws.close()
      s.open = true
      e.wsState = 'open'
      for (const chunk of s.pending) s.ws.send(audioEvent(chunk))
      s.pending = []
    }
    s.ws.onmessage = ({ data }) => {
      const m = readMessage(data)
      if (m.type === 'event' && m.name === 'TranscriptEvent') {
        e.failures = 0
        onResultsRef.current(lang, m.body?.Transcript?.Results, s.levels)
      } else if (m.type === 'exception') {
        console.warn('Transcribe', lang, m.name, m.body?.Message)
        if (/Forbidden|AccessDenied|UnrecognizedClient|BadRequest/i.test(m.name ?? '')) e.failures++
      }
    }
    s.ws.onclose = () => {
      if (!e.socks.includes(s)) return
      e.socks = e.socks.filter((x) => x !== s)
      if (!e.socks.length) {
        e.wsState = 'closed'
        e.pending = []
      }
    }
    s.ws.onerror = () => {
      if (e.socks.includes(s) && !s.open && ++e.failures >= 2) cbs.current.onError?.('transcribe-unavailable')
    }
    return s
  }
  const onResultsRef = useRef(onResults)
  onResultsRef.current = onResults

  const connect = useCallback(async () => {
    const e = eng.current
    if (e.wsState !== 'closed') return
    e.wsState = 'connecting'
    e.pending = e.ring
    e.levels = e.ringLevels
    e.ring = []
    e.ringLevels = []
    let urls = takeUrls()
    if (!urls) {
      try {
        urls = await getListenUrls()
      } catch {
        urls = null
      }
    }
    prefetchUrls() // the next connection starts without a round trip
    if (e.wsState !== 'connecting' || e.socks.length) return // closed (or connected) meanwhile
    const langs = LANGS.filter((l) => urls?.[l])
    if (!langs.length) {
      e.wsState = 'closed'
      e.pending = []
      if (++e.failures >= 2) cbs.current.onError?.('transcribe-unavailable')
      return
    }
    const pending = e.pending
    e.pending = []
    e.socks = langs.map((l) => openSock(l, urls[l], pending.slice()))
  }, [prefetchUrls])

  // ---------- Microphone (100 ms chunks of 16 kHz PCM from the audio worklet)

  const onChunk = useCallback(
    (pcm, rms) => {
      const e = eng.current
      if (e.deaf || Date.now() < e.deafUntil) {
        // Her voice coming back through the mic: send silence so the streams stay warm, hear nothing
        e.voiceRun = 0
        e.ring = []
        e.ringLevels = []
        if (e.wsState === 'open') sendAll(new Uint8Array(pcm.length * 2), 0)
        return
      }
      cbs.current.onLevel?.(rms)
      // The room's quiet level: the quietest moment of the last 3 seconds (speech always has gaps)
      e.recent.push(rms)
      if (e.recent.length > 30) e.recent.shift()
      e.floor = Math.max(0.002, Math.min(...e.recent))
      const voice = rms > Math.max(MIN_LEVEL, e.floor * 4)
      if (voice) {
        e.voiceRun++
        e.lastVoice = Date.now()
        e.speechLevel = Math.max(rms, e.speechLevel)
      } else {
        e.voiceRun = 0
      }
      e.speechLevel = Math.max(0.05, e.speechLevel * 0.998) // fades over a minute or so
      const chunk = new Uint8Array(pcm.buffer)
      if (e.wsState !== 'closed') {
        sendAll(chunk, rms)
        const t = turn.current
        if (e.wsState === 'open' && Date.now() - Math.max(e.lastVoice, e.warmSince ?? 0) > IDLE_CLOSE_MS && (!t || !heardOf(t))) endStream()
      } else {
        e.ring.push(chunk)
        e.ringLevels.push(rms)
        if (e.ring.length > PRE_ROLL) {
          e.ring.shift()
          e.ringLevels.shift()
        }
        // Three chunks of voice (300 ms) during a turn: start streaming, pre-roll first
        if (turn.current && e.voiceRun >= 3) connect()
      }
    },
    [connect, endStream]
  )

  const open = useCallback(() => {
    const e = eng.current
    if (e.mic) return Promise.resolve(true)
    if (e.opening) return e.opening
    if (!supportedHere) return Promise.resolve(false)
    // Created inside the tap, so iPhone lets it run
    const ctx = new (window.AudioContext || window.webkitAudioContext)()
    ctx.resume().catch(() => {})
    e.opening = (async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          // No automatic gain: it turns the room up whenever she pauses, so far-off music sounds as close as her voice
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: false, channelCount: 1 },
        })
        await ctx.audioWorklet.addModule(workletModule())
        const source = ctx.createMediaStreamSource(stream)
        const node = new AudioWorkletNode(ctx, 'pcm-16k')
        const mute = ctx.createGain()
        mute.gain.value = 0
        source.connect(node)
        node.connect(mute).connect(ctx.destination) // keeps the worklet running, silently
        node.port.onmessage = ({ data }) => onChunk(data.pcm, data.rms)
        if (ctx.state !== 'running') await ctx.resume().catch(() => {})
        e.mic = { stream, ctx, node }
        prefetchUrls()
        return true
      } catch (err) {
        ctx.close().catch(() => {})
        cbs.current.onError?.(err?.name === 'NotAllowedError' || err?.name === 'SecurityError' ? 'not-allowed' : 'transcribe-unavailable')
        return false
      } finally {
        e.opening = null
      }
    })()
    return e.opening
  }, [onChunk, prefetchUrls])

  // ---------- Turns

  const start = useCallback(() => {
    if (!supportedHere) return false
    if (turn.current) {
      clearTurn(turn.current)
      consume(turn.current)
    }
    setInterim('')
    const t = newTurn()
    turn.current = t
    t.timers.max = setTimeout(() => turn.current === t && deliver(), MAX_MS)
    open()
    // Connect now rather than at the first word, so nothing waits on the handshake
    // (an idle stream closes itself after a few seconds)
    const e = eng.current
    e.warmSince = Date.now()
    if (e.wsState === 'closed') connect()
    return true
  }, [connect, deliver, open])

  // Phones whose echo cancellation misses her voice: stop hearing while she speaks
  const deafen = useCallback((on) => {
    const e = eng.current
    if (on === e.deaf) return
    e.deaf = on
    e.ring = []
    e.recent = []
    if (!on) e.deafUntil = Date.now() + DEAF_TAIL_MS
  }, [])

  // Ends the turn now; onFinal follows with what was heard
  const stop = useCallback(() => deliver(), [deliver])

  // Ends the turn without calling onFinal
  const cancel = useCallback(() => {
    const t = turn.current
    turn.current = null
    if (t) {
      clearTurn(t)
      consume(t)
    }
    setInterim('')
  }, [])

  // Microphone off
  const close = useCallback(() => {
    cancel()
    endStream()
    const e = eng.current
    e.ring = []
    e.voiceRun = 0
    const m = e.mic
    e.mic = null
    if (m) {
      m.node.port.onmessage = null
      m.stream.getTracks().forEach((tr) => tr.stop())
      m.ctx.close().catch(() => {})
    }
  }, [cancel, endStream])

  useEffect(() => close, [close])

  return { supported: supportedHere, interim, start, stop, cancel, open, close, deafen, prefetch: prefetchUrls, keepsTurn: true }
}
