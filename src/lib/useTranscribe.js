import { useCallback, useEffect, useRef, useState } from 'react'
import { getListenToken } from './api.js'
import { workletModule } from './transcribeStream.js'
import * as diag from './voiceDiag.js'

// End of turn: how long a pause means "I'm probably done". The app then asks the assistant, but only
// acts on the answer if she is still quiet when it arrives (see AssistantPanel): a pause to think doesn't cut her off
const SILENCE_MS = 700
// ...longer when the sentence is clearly unfinished ("and…", "the…", "y…", "que…")
const SILENCE_UNFINISHED_MS = 2800
// Recognition runs a bit behind the audio: wait for its phrases to be final, up to this long
// (with voices in the background it may not close a phrase for many seconds)
const SETTLE_MAX_MS = 1800
// When the recognizer itself decided she finished (it weighs the words, not just the pause), a pause this
// long is enough to answer
const MODEL_END_MS = 250
// A phrase's final text arrives up to this long (s) after its last word was said
const PHRASE_LAG = 2.5
// While she talks, the recognizer sends what it has about this often
const WORDS_EVERY_MS = 1100
const UNFINISHED =
  /\b(and|or|but|so|because|to|the|a|an|of|for|with|at|on|in|my|your|um+|uh+|like|then|that|if|about|from|is|are|i'm|i|y|o|pero|que|de|del|el|la|los|las|un|una|para|con|en|mi|tu|este|esta|eh+|em+|entonces|porque|como)\s*$/i
const MAX_MS = 60000 // hard cap on one turn
// No voice for this long: stop streaming (a session is billed while it is open). Long enough that a whole
// conversation runs on one session: the service limits how many can be started per minute, and one per
// sentence reaches that limit with two people talking to her at once
const IDLE_CLOSE_MS = 180000
const PRE_ROLL = 8 // chunks of 100 ms kept before the voice starts, so the first word isn't cut
const MIN_LEVEL = 0.006 // quietest sound that counts as voice (a quiet room stays below; so do single taps, which don't last)
// Words from far away (music, other tables) reach the mic much quieter than her voice close to the phone.
// A word counts if the mic reached this share of her recent speaking level while it was said…
const WORD_SHARE = 0.4
const MIN_WORD_LEVEL = 0.004
// …or if it was said within this many seconds of one that did (see nearOnly).
// (On 128 recorded sessions this pair keeps all 3,398 of her words; per word alone, at any share, loses some.)
const WORD_REACH = 0.5
// The mic is hearing a voice like hers (not the room) from this share of her level up
const NEAR_SHARE = 0.3
const NEW_WORD_GAP = 0.2 // a word that starts this long after the last one already used is a new word (so is the next one in the phrase)
// Recognition closes a phrase at the first pause. One still open long after she finished means other voices are
// filling the pauses: there, a new stretch of words (set apart by OPEN_GAP seconds) counts only if it is about as loud as her
const OPEN_SHARE = 0.78
const OPEN_GAP = 1
// ...and only if it starts after that turn was over (recognition also goes back and rewrites what it heard earlier);
// its last moments may hold words that had not been written yet
const USED_BACK = 1.5
// ...and a turn counts only if at least one phrase reached this share (a few stray far-off words never do)
const TURN_SHARE = 0.4
// Her speaking level on this phone is learned from the turns she actually says. Until the first one,
// assume this (voices some 15 dB quieter than a normal one close to the phone are taken as the room's)
const UNKNOWN_LEVEL = 0.03
const SPEECH_LEVEL_MIN = 0.012 // ...and once known, it is never assumed quieter than this
const LOUD_CAP = 2.5 // ...nor louder than this many times her last turns (see onChunk)
// While the assistant speaks, what is left of its own voice in the mic (after the phone's echo cancellation) is
// measured: only something clearly louder than that can be you (see echoLevel). The last ECHO_SKIP chunks are
// left out of the measure, because they may already hold the voice that is interrupting.
const ECHO_SKIP = 12
const ECHO_MIN = 8 // chunks needed to tell
/** The level a sound must pass to be louder than nearly all of these (the 95th percentile). */
export const highOf = (levels) => [...levels].sort((a, b) => a - b)[Math.floor(levels.length * 0.95)] ?? 0
// A quiet voice in a quiet room (she is across the room, or speaks softly) is quieter than that, but nothing
// else is making a sound: a phrase counts whole when it rises out of silence. The half second before it must
// stay under this share of its loudest moment…
const FAINT_ROOM_SHARE = 0.35
const FAINT_QUIET = 5 // (chunks of 100 ms)
const FAINT_CARRY = 2 // …or it carries on within this many seconds of a phrase that did
const FAINT_CONFIDENCE = 0.7 // and the recognizer must be fairly sure of it (a murmur next door isn't)
const WORD_TAIL_MS = 400 // a word's last, quieter syllable can outlast the loud part of her voice by this much
const STALL_MS = 1800 // no new words for this long after a pause: the turn is over
const DEAF_TAIL_MS = 350 // after she stops, her last word still rings in the room
const MIN_CONFIDENCE = 0.5 // words the recognizer is unsure of are usually noise
const SHORT_CONFIDENCE = 0.75 // ...and a lone short word ("sí", "ya", "no") needs to be clearer still
const TOKEN_MARGIN_MS = 60000 // a streaming token is used well before it expires
// "Too many sessions" (the last one is still closing, or too many were started this minute): try again after
// this long, a little longer each time, up to this many times. What she says meanwhile is kept and sent then.
const BUSY_RETRY_MS = 1000
const BUSY_TRIES = 6
const KEEP_SENT = 600 // audio kept per connection to send again if it is refused (100 ms chunks)

// She switches between Spanish and English at any moment: one AssemblyAI stream follows her (it switches
// language mid-sentence by itself), told to expect those two so a short phrase isn't read as Italian
const LANG = 'live'
const LANGS = [LANG]
const STREAM_URL = 'wss://streaming.assemblyai.com/v3/ws'
const LANGUAGES = ['es', 'en']
// Words it should expect: her name (and how she greets it) and the names she keeps on the Dashboard
const KEYTERMS = ['Pamina', 'Hola Pamina', 'Hi Pamina', 'Hey Pamina', 'Oye Pamina']
const keyterms = (names) =>
  [...new Set([...KEYTERMS, ...(Array.isArray(names) ? names : []).filter((n) => typeof n === 'string' && !n.includes('@')).map((n) => n.trim()).filter((n) => n && n.length <= 50)])].slice(0, 100)
// An AssemblyAI turn in the shape the rest of this file reads: one phrase per turn. Its word times count
// from the start of the phrase, not of the stream, so they are left out (Duration: how long the phrase lasted)
// (phrase numbers start again on every connection: `serial` tells connections apart)
const turnResult = (m, serial) => ({
  ResultId: `${serial}:${m.turn_order}`,
  IsPartial: !m.end_of_turn,
  Alternatives: [
    {
      Transcript: m.transcript ?? '',
      Items: (m.words ?? []).map((w) => ({ Type: 'pronunciation', Content: w.text, Confidence: w.confidence })),
      Duration: Math.max(0, ...(m.words ?? []).map((w) => w.end / 1000 || 0)),
    },
  ],
})

// Her name is not a common word: speech recognition without a hint writes "Hi Pamina" as as "Hypomina", "Hamina", "Thamina", "Olapamina",
// barely believed (confidence 0.01–0.2), so it was dropped as noise. A word shaped like it is her name.
const NAME_LIKE = /^(hi|hy|hey|hai|hola|ola|oye)?(p|f|th|t|h|b|v)?[aeiouy]m[iey]n[ae]s?$/
const GREETING = { hi: 'Hi', hy: 'Hi', hai: 'Hi', hey: 'Hey', hola: 'Hola', ola: 'Hola', oye: 'Oye' }
// "Hola Pamina" in Spanish often loses its "Ho": "la Pamina", "o la Pamina", "A la Pamina, ¿estás ahí?". Nobody opens
// with "a la" before her own name, so right at the start that scrap is the greeting ("llama a la doctora" is untouched).
const HOLA_SCRAP = /^([\s¿¡]*)(?:(?:a|o|oh)[\s,]+la|h?ola|la)[\s,.]+Pamina(?!\p{L})/iu
/** The phrase with her name written right, or null when it doesn't call her. */
export function callsPamina(text) {
  let found = false
  const out = text.replace(/[\p{L}]+/gu, (w) => {
    const plain = w.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    const m = plain.length >= 5 && plain.length <= 11 && plain.match(NAME_LIKE)
    if (!m) return w
    found = true
    return m[1] ? `${GREETING[m[1]]} Pamina` : 'Pamina'
  })
  return found ? out.replace(HOLA_SCRAP, '$1Hola Pamina') : null
}

const supportedHere =
  typeof window !== 'undefined' &&
  Boolean(navigator.mediaDevices?.getUserMedia && window.AudioWorkletNode && window.WebSocket)

/**
 * Speech-to-text with AssemblyAI (one stream, English and Spanish), from an always-open microphone.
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
export default function useTranscribe({ onFinal, onError, onPartial, onLevel, terms } = {}) {
  const cbs = useRef({})
  cbs.current = { onFinal, onError, onPartial, onLevel, terms }
  const [interim, setInterim] = useState('')
  const eng = useRef({
    mic: null, // { stream, ctx, node }
    opening: null,
    socks: [], // the live stream: { lang, ws, open, pending, sent }
    wsState: 'closed', // closed | connecting | open
    ring: [],
    ringLevels: [], // loudness of each chunk in the ring
    levels: [], // loudness of each 100 ms chunk of the current stream, in order (word times map onto it)
    speechLevel: UNKNOWN_LEVEL, // how loud her voice reaches the mic (recent peaks, slowly fading)
    herLevel: 0, // ...and how loud her last turns were (0 until she has said one since the mic was turned on)
    playing: false, // the assistant is speaking
    echo: [], // how loud the mic was, chunk by chunk, while it speaks this answer
    echoBase: 0, // ...and what that came to over the answers before (0: not known yet)
    lastRms: 0,
    lastNear: 0, // last moment a voice as loud as hers was heard (the room's chatter doesn't count)
    pending: [], // audio captured while the URLs are being fetched
    lastVoice: 0,
    voiceRun: 0,
    floor: 0.004,
    recent: [], // loudness of the last 3 s, to find the room's quiet level
    failures: 0,
    deaf: false, // while she speaks on phones without echo cancellation: send silence instead
    deafUntil: 0, // ...and for a moment after (room echo of her last word)
    urls: null, // a streaming token fetched ahead of time { tok: { token, model, expiresIn }, at }
    fetchingUrls: null, // the request for it, while it is on its way
  })
  // Per turn, per language: what each stream heard and how sure it was
  // { segs: { lang: Map(resultId → text) }, score: { lang: Map(resultId → points) }, unsettled, timers }
  const turn = useRef(null)
  // Phrases already used by a turn: `${lang}:${resultId}` → { at: up to when (seconds into the stream), n: how
  // many words }. With voices in the background the recognizer keeps adding to the same phrase for many seconds:
  // what she says after that point is new, the rest was already handled.
  const consumed = useRef(new Map())

  const textOf = (t, lang) => [...(t.segs[lang]?.values() ?? [])].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim()
  // (one stream for both languages)
  const bestLang = () => LANG
  const heardOf = (t) => textOf(t, bestLang(t))

  const newTurn = () => ({
    segs: Object.fromEntries(LANGS.map((l) => [l, new Map()])),
    score: Object.fromEntries(LANGS.map((l) => [l, new Map()])),
    unsettled: new Set(),
    forced: new Set(), // phrases already asked to finish
    timers: {},
    started: Date.now(),
    changedAt: Date.now(),
    changed: Object.fromEntries(LANGS.map((l) => [l, Date.now()])), // last new text, per language
    closedAt: 0, // last time either language closed a phrase
    wordEnd: {}, // per language: where its last word ended in the stream, and that stream's loudness record
    seen: Object.fromEntries(LANGS.map((l) => [l, new Map()])), // resultId → { at: when its last word so far started, n: its words }
  })
  const clearTurn = (t) => {
    Object.values(t.timers).forEach(clearTimeout)
    t.timers = {}
  }
  const consume = (t) => {
    const c = consumed.current
    const now = eng.current.levels.length / 10 // seconds of audio sent so far
    for (const l of LANGS)
      t.segs[l].forEach((_, id) => {
        const key = `${l}:${id}`
        const was = c.get(key)
        const seen = t.seen[l].get(id)
        c.set(key, { at: Math.max(was?.at ?? 0, seen?.at ?? 0, now - USED_BACK), n: Math.max(was?.n ?? 0, seen?.n ?? 0) })
      })
    if (c.size > 800) consumed.current = new Map([...c].slice(-300))
  }

  const deliver = useCallback(() => {
    const t = turn.current
    if (!t) return
    turn.current = null
    clearTurn(t)
    consume(t)
    setInterim('')
    const lang = bestLang(t)
    const near = (t.peak ?? 0) >= eng.current.speechLevel * TURN_SHARE
    const spoke = near || t.faint
    // As loud as her own voice has been (an echo of the assistant's voice, after echo cancellation, is far quieter)
    // ...and clearly louder than the assistant's voice comes back through this mic (not known yet: no)
    const echo = echoLevel()
    const loud = Boolean(eng.current.herLevel) && echo > 0 && (t.peak ?? 0) >= Math.max(eng.current.speechLevel * TURN_SHARE, eng.current.herLevel * 0.5, echo * 3)
    const heard = spoke ? textOf(t, lang) : ''
    if (heard) {
      const e = eng.current
      // (a quiet voice across the room is not how loud she is close to the phone)
      if (t.peak && near) e.herLevel = e.herLevel ? (e.herLevel + t.peak) / 2 : t.peak
    }
    const other = '' // (no second reading: one stream hears both languages)
    if (diag.diagOn()) {
      const e = eng.current
      diag.note('deliver', {
        heard, lang, near, faint: Boolean(t.faint), barge: Boolean(t.barge), peak: t.peak ?? 0, speechLevel: e.speechLevel, herLevel: e.herLevel, floor: e.floor,
        quietFor: quietFor(t), unsettled: [...t.unsettled], texts: Object.fromEntries(LANGS.map((l) => [l, textOf(t, l)])), tookMs: Date.now() - t.started,
      })
    }
    cbs.current.onFinal?.(heard, other, { quietFor: quietFor(t), heardAt: t.heardAt, loud, peak: t.peak ?? 0, echo, her: eng.current.herLevel })
  }, [])

  // ---------- AssemblyAI connection

  const endStream = useCallback(() => {
    const e = eng.current
    const socks = e.socks
    e.socks = []
    e.wsState = 'closed'
    e.pending = []
    for (const s of socks) {
      try {
        if (s.ws.readyState === WebSocket.OPEN) s.ws.send(JSON.stringify({ type: 'Terminate' })) // "that's all"
      } catch {
        // closing anyway
      }
      setTimeout(() => s.ws.close(), 1500) // let the last results arrive
    }
  }, [])

  // Ends the phrase being written: its final text comes back right away
  const forceEnd = () => {
    for (const s of eng.current.socks)
      try {
        if (s.open) s.ws.send(JSON.stringify({ type: 'ForceEndpoint' }))
      } catch {
        // closing
      }
  }

  // Audio to the stream (held until its connection opens)
  const sendAll = (bytes, rms = 0) => {
    const e = eng.current
    e.levels.push(rms)
    if (!e.socks.length) return void e.pending.push(bytes)
    for (const s of e.socks) {
      if (!s.open) s.pending.push(bytes)
      else
        try {
          s.ws.send(bytes)
          if (s.sent.length < KEEP_SENT) s.sent.push(bytes)
        } catch {
          // closing
        }
    }
  }

  // How long she has been quiet (ms). Two clocks, and the shorter one counts: the mic (no voice as loud as
  // hers: immediate, but deaf to a very quiet voice) and the recognizer (time since the end of the last word it
  // heard: sure, but about half a second late).
  const quietFor = (t) => {
    const sinceVoice = Date.now() - eng.current.lastNear
    const w = t?.wordEnd[bestLang(t)]
    // (in a noisy room the recognizer stretches the last word over the noise that follows: her word can't have
    // ended long after her voice did)
    const sinceWord = w ? Math.max((w.levels.length / 10 - w.end) * 1000, sinceVoice - WORD_TAIL_MS) : Infinity
    return Math.max(0, Math.min(sinceVoice, sinceWord))
  }

  const scheduleEnd = useCallback(
    (t) => {
      clearTimeout(t.timers.silence)
      if (!heardOf(t)) return
      const check = () => {
        if (turn.current !== t) return
        const heard = heardOf(t)
        const unfinished = UNFINISHED.test(heard)
        const need = unfinished ? SILENCE_UNFINISHED_MS : t.modelEnded && !t.unsettled.size ? MODEL_END_MS : SILENCE_MS
        // A voice too quiet for the mic to follow: she is quiet once new words stop coming (they come about once a second)
        const quiet = t.faint ? Math.min(quietFor(t), Date.now() - t.changedAt - WORDS_EVERY_MS) : quietFor(t)
        // Its phrases must be final (a phrase still being written may be the room's voices, rewritten a moment
        // later): all of them, or asked to finish long enough ago (the connection may be gone)
        const settled = !t.unsettled.size || (t.forcedAt && Date.now() - t.forcedAt >= SETTLE_MAX_MS)
        // A noisy room keeps looking like a voice: then no new words for a while means done
        const noisyStall = quiet < 600 && Date.now() - t.changedAt > STALL_MS
        if (settled && (quiet >= need || noisyStall)) return deliver()
        // The pause is long enough but a phrase is still being written: have it finished now rather than
        // wait for the recognizer's own decision (up to 1.3 s). If she goes on, her next words start a new phrase.
        const open = [...t.unsettled].filter((k) => !t.forced.has(k))
        if (open.length && (quiet >= Math.min(need, SILENCE_MS) || noisyStall)) {
          open.forEach((k) => t.forced.add(k))
          t.forcedAt = Date.now()
          forceEnd()
        }
        t.timers.silence = setTimeout(check, 100)
      }
      t.timers.silence = setTimeout(check, 100)
    },
    [deliver]
  )

  // When a word was said (seconds into its stream) and how loud the mic was meanwhile
  const heardAt = (item, levels, fallback = 0) => {
    const timed = typeof item.StartTime === 'number'
    const from = timed ? item.StartTime : fallback
    const to = Math.max(from, typeof item.EndTime === 'number' ? item.EndTime : from) // (a word may be timed as ending before it starts)
    // A chunk either side: word times are approximate. No record of that moment: not hers
    const span = timed ? levels.slice(Math.max(0, Math.floor(from * 10) - 1), Math.ceil(to * 10) + 2) : []
    return { item, from, to, level: span.length ? Math.max(...span) : 0 }
  }

  const written = (items) => items.reduce((t, i) => (i.Type === 'punctuation' ? t + i.Content : t ? `${t} ${i.Content}` : i.Content), '')

  // Keep only what was said close to the phone. A word is hers if the mic was as loud as her voice while it
  // was said, or if it is next to one that was: within her own sentence unstressed and trailing words ("me",
  // "at", the last word) are 20 dB quieter than the stressed ones. Words from the room, away from hers, go.
  // How loud a quiet voice in a quiet room got (0: this phrase isn't one). Only while no voice of normal
  // loudness has been heard lately, and never while the assistant speaks (her own voice, faint in the mic).
  const faintVoice = (words, levels) => {
    const e = eng.current
    const t = turn.current
    if (!t || t.barge || !words.length || e.speechLevel > UNKNOWN_LEVEL) return 0
    const top = words.reduce((m, w) => Math.max(m, w.level), 0)
    if (top < MIN_LEVEL || top >= UNKNOWN_LEVEL * WORD_SHARE) return 0
    const from = Math.min(...words.map((w) => w.from))
    if ((levels.length / 10 - from) * 1000 > Date.now() - t.started) return 0 // said before this turn began
    const last = e.faintEnd
    if (last?.levels === levels && from - last.at <= FAINT_CARRY) return top
    const i = Math.floor(from * 10) - 1
    const before = levels.slice(Math.max(0, i - FAINT_QUIET), Math.max(0, i))
    return before.length >= FAINT_QUIET && Math.max(...before) <= top * FAINT_ROOM_SHARE ? top : 0
  }

  const nearOnly = (alt, levels) => {
    const items = alt?.Items
    if (!items?.length) return alt
    const e = eng.current
    if (!items.some((i) => typeof i.StartTime === 'number')) return wholePhrase(alt, levels)
    const need = Math.max(MIN_WORD_LEVEL, e.floor * 3, e.speechLevel * WORD_SHARE)
    const words = [] // { item, from, to, level }
    let at = 0
    for (const item of items) {
      if (item.Type === 'punctuation') continue
      const w = heardAt(item, levels, at)
      at = w.to
      words.push(w)
    }
    const faint = faintVoice(words, levels)
    if (faint) return { ...alt, peak: faint, end: words.reduce((m, w) => Math.max(m, w.to), 0), faint: true }
    const loud = words.filter((w) => w.level >= need)
    const hers = new Set()
    for (const w of words) if (w.level >= need || loud.some((l) => Math.max(w.from - l.to, l.from - w.to) <= WORD_REACH)) hers.add(w.item)
    const peak = loud.reduce((m, w) => Math.max(m, w.level), 0)
    const end = words.reduce((m, w) => (hers.has(w.item) ? Math.max(m, w.to) : m), 0)
    if (hers.size === words.length) return { ...alt, peak, end }
    let keep = false
    const kept = items.filter((i) => (i.Type === 'punctuation' ? keep : (keep = hers.has(i)))) // punctuation follows its word
    return { ...alt, Items: kept, Transcript: written(kept), peak, end }
  }

  // A phrase without word times (AssemblyAI) is kept or dropped whole, by how loud the mic was over the
  // stretch of audio that could hold it: its length, plus how far the recognizer runs behind
  const wholePhrase = (alt, levels) => {
    const e = eng.current
    const t = turn.current
    const span = Math.ceil(((alt.Duration ?? 0) + PHRASE_LAG) * 10)
    const top = Math.max(0, ...levels.slice(Math.max(0, levels.length - span)))
    // A quiet voice in a quiet room (no voice of normal loudness lately, not while the assistant speaks):
    // well above the room's own level counts as hers
    const faint = t && !t.barge && e.speechLevel <= UNKNOWN_LEVEL && top >= MIN_LEVEL && top >= e.floor * 4 && top < UNKNOWN_LEVEL * WORD_SHARE
    return { ...alt, peak: faint ? 0 : top, faint }
  }

  // What she added to a phrase after the part an earlier turn already used (null: nothing)
  const since = (alt, cut, levels) => {
    const items = alt?.Items ?? []
    // Without word times: the words past the ones already used
    if (!items.some((i) => typeof i.StartTime === 'number')) {
      let n = 0
      const rest = items.filter((i) => i.Type === 'punctuation' ? n > cut.n : ++n > cut.n)
      return rest.length ? { ...alt, Items: rest, Transcript: written(rest) } : null
    }
    let n = 0 // position among the phrase's words
    const from = items.findIndex((i) => {
      if (i.Type === 'punctuation') return false
      const next = n++ >= cut.n // one more word than the phrase had
      return typeof i.StartTime === 'number' && (i.StartTime > cut.at + NEW_WORD_GAP || (next && i.StartTime >= cut.at))
    })
    if (from < 0) return null
    const need = eng.current.speechLevel * OPEN_SHARE
    const rest = []
    let stretch = []
    let hers = false
    let last = -Infinity
    const close = () => {
      if (hers) rest.push(...stretch)
      stretch = []
      hers = false
    }
    for (const item of items.slice(from)) {
      if (item.Type !== 'punctuation' && typeof item.StartTime === 'number') {
        const w = heardAt(item, levels)
        if (w.from - last > OPEN_GAP) close()
        last = Math.max(last, w.to)
        if (w.level >= need) hers = true
      }
      stretch.push(item)
    }
    close()
    return rest.length ? { ...alt, Items: rest, Transcript: written(rest) } : null
  }

  // How loud the assistant's own voice reaches the mic (0: not known yet)
  const echoLevel = () => {
    const e = eng.current
    const past = e.echo.slice(0, -ECHO_SKIP)
    const level = Math.max(past.length >= ECHO_MIN ? highOf(past) : 0, e.echoBase)
    // You talking over her at length is in that measure too. Her own voice in the mic is never taken to be
    // louder than 0.6 of yours, so a voice as loud as yours can always get through
    return e.herLevel ? Math.min(level, e.herLevel * 0.6) : level
  }

  const onResults = useCallback(
    (lang, results = [], levels = eng.current.levels) => {
      const t = turn.current
      if (!t) return // between turns: later updates of the same phrase are picked up by the next turn
      let changed = false
      let top = 0 // how loud the phrases of this update were
      const raw = [] // exactly what was heard, before the noise filter (a quiet "para" still counts as a stop word)
      for (const r of results) {
        const id = r.ResultId
        if (!id) continue
        const key = `${lang}:${id}`
        let whole = r.Alternatives?.[0]
        const starts = (whole?.Items ?? []).filter((i) => i.Type !== 'punctuation' && typeof i.StartTime === 'number').map((i) => i.StartTime)
        const cut = consumed.current.get(key)
        if (cut !== undefined) {
          whole = since(whole, cut, levels)
          if (!whole) continue
        }
        const count = (whole?.Items ?? []).filter((i) => i.Type !== 'punctuation').length
        if (count) t.seen[lang].set(id, { at: starts.length ? Math.max(...starts) : 0, n: count })
        const alt = nearOnly(whole, levels)
        let text = alt?.Transcript?.trim() ?? ''
        // Her name, however it was misheard: written right, and never dropped as noise
        const named = text ? callsPamina(text) : null
        if (named) text = named
        if (named && !r.IsPartial) (t.named ??= {})[lang] = true
        if (alt?.faint && text) {
          const e = eng.current
          t.faint = true
          // The mic can't tell a voice this quiet from the room: the recognizer's word times say when she last spoke
          if (typeof alt.end === 'number') {
            e.faintEnd = { levels, at: alt.end }
            e.lastNear = Math.max(e.lastNear, Date.now() - (levels.length / 10 - alt.end) * 1000)
          }
        }
        if (text) t.peak = Math.max(t.peak ?? 0, alt.peak ?? 0)
        if (text) top = Math.max(top, alt.peak ?? 0)
        if (text) raw.push(text)
        if (text) t.heardAt ??= Date.now() // when her first words of this turn were made out
        if (text && alt.end) t.wordEnd[lang] = { end: alt.end, levels }
        // A short finished phrase that the recognizer barely believes is a cough, a door, the TV…: drop it
        const words = (alt?.Items ?? []).filter((i) => i.Type === 'pronunciation' && typeof i.Confidence === 'number')
        // Lone "sí" / "ya" is what Spanish recognition tends to invent from a breath or echo: ask more of it
        const short = words.length && words.every((i) => (i.Content ?? '').length <= 3)
        const needed = short ? SHORT_CONFIDENCE : MIN_CONFIDENCE
        const sure = words.length ? words.reduce((a, i) => a + i.Confidence, 0) / words.length : 0
        if (!r.IsPartial && !named && words.length && words.length <= 2 && sure < needed) text = ''
        if (!r.IsPartial && alt?.faint && sure < FAINT_CONFIDENCE) text = ''
        // How sure this language is of the phrase: sure words count much more than doubtful ones
        if (!r.IsPartial) t.score[lang].set(id, text ? words.reduce((a, i) => a + i.Confidence ** 2, 0) : 0)
        if (!r.IsPartial && text) t.closedAt = Date.now()
        // A phrase still being written is not final yet
        if (r.IsPartial && text) t.unsettled.add(key)
        else t.unsettled.delete(key)
        // (the recognizer ended this phrase on its own: she is probably done; new words say otherwise)
        if (text) t.modelEnded = !r.IsPartial && !t.forced.has(key)
        if (t.segs[lang].get(id) !== text) {
          t.segs[lang].set(id, text)
          t.changed[lang] = Date.now()
          changed = true
        }
      }
      // While she speaks the phone turns your voice down (echo cancellation): ask less of it to interrupt her
      const spoke = t.faint || (t.peak ?? 0) >= eng.current.speechLevel * (t.barge ? TURN_SHARE / 2 : TURN_SHARE)
      if (!changed) {
        if (raw.length && spoke) cbs.current.onPartial?.(heardOf(t), '', raw.join(' '), { peak: top, echo: echoLevel(), her: eng.current.herLevel })
        return
      }
      t.changedAt = Date.now()
      const heard = heardOf(t)
      setInterim(spoke ? heard : "")
      // While she speaks, a word she says can interrupt her ("Stop", "Para")
      const other = ''
      if (spoke) cbs.current.onPartial?.(heard || other, other, raw.join(' '), { peak: top, echo: echoLevel(), her: eng.current.herLevel })
      scheduleEnd(t)
    },
    [scheduleEnd]
  )

  // A streaming token lasts 10 minutes: keep one ready so connecting skips a round trip
  // (about a second on a phone, more when the server has been idle). One request at a time:
  // a connection that starts while one is on its way waits for it instead of asking again.
  const fresh = (u, margin) => u && Date.now() - u.at < (u.tok.expiresIn ?? 600) * 1000 - margin
  const prefetchUrls = useCallback(() => {
    const e = eng.current
    if (e.fetchingUrls) return e.fetchingUrls
    if (fresh(e.urls, 2 * TOKEN_MARGIN_MS)) return Promise.resolve()
    e.fetchingUrls = getListenToken()
      .then((tok) => {
        if (tok?.token) e.urls = { tok, at: Date.now() }
      })
      .catch(() => {})
      .finally(() => (e.fetchingUrls = null))
    return e.fetchingUrls
  }, [])
  const takeUrls = () => {
    const e = eng.current
    const u = e.urls
    e.urls = null
    return fresh(u, TOKEN_MARGIN_MS) ? u.tok : null
  }
  const streamUrl = (tok) =>
    `${STREAM_URL}?${new URLSearchParams({
      sample_rate: '16000',
      encoding: 'pcm_s16le',
      speech_model: tok.model,
      language_codes: JSON.stringify(LANGUAGES),
      // Her voice, close to the phone: voices across the room (other tables, the TV) are left out
      voice_focus: 'near-field',
      keyterms_prompt: JSON.stringify(keyterms(cbs.current.terms?.())),
      token: tok.token,
    })}`

  // Ready before the first tap, and kept fresh while the app is on screen
  useEffect(() => {
    if (!supportedHere) return
    const refresh = () => document.visibilityState === 'visible' && prefetchUrls()
    refresh()
    const timer = setInterval(refresh, 60000)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [prefetchUrls])

  const openSock = (lang, url, pending, tries = 0) => {
    const e = eng.current
    // The connection keeps its own loudness record: word times count from its first chunk
    const s = { lang, ws: new WebSocket(url), open: false, pending, sent: [], levels: e.levels, tries, serial: (e.serial = (e.serial ?? 0) + 1) }
    s.ws.onopen = () => {
      if (!e.socks.includes(s)) return s.ws.close()
      s.open = true
      e.wsState = 'open'
      for (const chunk of s.pending) {
        s.ws.send(chunk)
        if (s.sent.length < KEEP_SENT) s.sent.push(chunk)
      }
      s.pending = []
    }
    s.ws.onmessage = ({ data }) => {
      let m
      try {
        m = JSON.parse(data)
      } catch {
        return
      }
      if (m.type === 'Begin') {
        e.failures = 0 // the session was accepted
      } else if (m.type === 'Turn') {
        e.failures = 0
        const results = [turnResult(m, s.serial)]
        if (diag.diagOn()) diag.note('results', { lang, audioSeconds: s.levels.length / 10, results: diag.compact(results) })
        onResultsRef.current(lang, results, s.levels)
      } else if (m.type === 'Error') {
        console.warn('AssemblyAI', m.error_code, m.error)
        diag.note('stream-error', { lang, name: String(m.error_code), message: m.error })
        // The last session is still closing on their side: the same audio goes again in a moment
        if (/concurrent/i.test(m.error ?? '')) s.busy = true
        else e.failures++
      }
    }
    s.ws.onclose = () => {
      if (!e.socks.includes(s)) return
      e.socks = e.socks.filter((x) => x !== s)
      if (s.busy && s.tries < BUSY_TRIES && e.mic) {
        // Everything this connection was given, then what arrives meanwhile, goes to the next one
        e.wsState = 'connecting'
        e.pending = [...s.sent, ...s.pending, ...e.pending]
        setTimeout(() => dialRef.current(s.tries + 1), BUSY_RETRY_MS * (s.tries + 1))
        return
      }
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

  // Opens the stream with the audio waiting in e.pending (wsState is 'connecting')
  const dial = useCallback(
    async (tries = 0) => {
      const e = eng.current
      let tok = takeUrls()
      if (!tok && e.fetchingUrls) {
        await e.fetchingUrls // already on its way (the app just opened, or the mic just turned on)
        tok = takeUrls()
      }
      if (!tok) {
        try {
          tok = await getListenToken()
        } catch {
          tok = null
        }
      }
      prefetchUrls() // the next connection starts without a round trip
      if (e.wsState !== 'connecting' || e.socks.length) return // closed (or connected) meanwhile
      if (!tok?.token) {
        e.wsState = 'closed'
        e.pending = []
        if (++e.failures >= 2) cbs.current.onError?.('transcribe-unavailable')
        return
      }
      const pending = e.pending
      e.pending = []
      diag.note('stream-open', { langs: LANGS, preRollChunks: pending.length, tries })
      e.socks = [openSock(LANG, streamUrl(tok), pending, tries)]
    },
    [prefetchUrls]
  )
  const dialRef = useRef(dial)
  dialRef.current = dial

  const connect = useCallback(() => {
    const e = eng.current
    if (e.wsState !== 'closed') return
    e.wsState = 'connecting'
    e.pending = e.ring
    e.levels = e.ringLevels
    e.ring = []
    e.ringLevels = []
    return dial()
  }, [dial])

  // ---------- Microphone (100 ms chunks of 16 kHz PCM from the audio worklet)

  const onChunk = useCallback(
    (pcm, rms) => {
      const e = eng.current
      if (e.deaf || Date.now() < e.deafUntil) {
        // Her voice coming back through the mic: send silence so the stream stays warm, hear nothing
        e.voiceRun = 0
        e.ring = []
        e.ringLevels = []
        if (e.wsState === 'open') sendAll(new Uint8Array(pcm.length * 2), 0)
        return
      }
      cbs.current.onLevel?.(rms)
      diag.heard(pcm, rms, e.wsState)
      // The room's quiet level: the quietest moment of the last 3 seconds (speech always has gaps)
      e.recent.push(rms)
      if (e.recent.length > 30) e.recent.shift()
      e.floor = Math.max(0.002, Math.min(...e.recent))
      // (a long sentence said without a breath has no gaps for seconds: its own level then looks like the room's.
      // Once her level is known, anything as loud as her voice is a voice, whatever the room seems to be)
      const known = e.herLevel || e.speechLevel > UNKNOWN_LEVEL
      const voice = rms > Math.max(MIN_LEVEL, Math.min(e.floor * 4, known ? e.speechLevel * NEAR_SHARE : Infinity))
      // Her level: the loudest the mic has held for two chunks in a row (a clap or a door doesn't last that long)
      const held = Math.min(rms, e.lastRms)
      e.lastRms = rms
      if (e.playing && turn.current?.barge) {
        e.echo.push(rms)
        if (e.echo.length > 900) e.echo.shift()
      }
      if (voice) {
        e.voiceRun++
        e.lastVoice = Date.now()
        // (never far above how loud her own turns have been: a cough or the phone knocking the table is much
        // louder than her voice, and would leave her normal voice counted as the room's for the next minute)
        e.speechLevel = Math.max(Math.min(held, e.herLevel ? e.herLevel * LOUD_CAP : UNKNOWN_LEVEL * 5), e.speechLevel)
        // As loud as her own voice, and lasting: the room's chatter and single knocks don't keep the turn open
        if (e.voiceRun >= 2 && rms >= e.speechLevel * NEAR_SHARE) e.lastNear = Date.now()
      } else {
        e.voiceRun = 0
      }
      // Fades over a minute or so, down to half of how loud her own turns have been
      e.speechLevel = Math.max(e.herLevel ? Math.max(SPEECH_LEVEL_MIN, e.herLevel / 2) : UNKNOWN_LEVEL, e.speechLevel * 0.998)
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
        if (diag.diagOn()) {
          const { autoGainControl, echoCancellation, noiseSuppression, sampleRate, channelCount } = stream.getAudioTracks()[0]?.getSettings?.() ?? {}
          diag.note('mic-open', { settings: { autoGainControl, echoCancellation, noiseSuppression, sampleRate, channelCount }, contextRate: ctx.sampleRate })
        }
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

  // barge: listening while the assistant speaks (to be interrupted)
  const start = useCallback(({ barge = false } = {}) => {
    if (!supportedHere) return false
    if (turn.current) {
      clearTurn(turn.current)
      consume(turn.current)
    }
    setInterim('')
    const t = newTurn()
    t.barge = barge
    diag.note('turn-start', { barge, micOpen: Boolean(eng.current.mic), stream: eng.current.wsState })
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

  // The assistant starts or stops speaking. When it stops, how loud its voice reached the mic during this answer
  // joins what is known from the answers before.
  const playing = useCallback((on) => {
    const e = eng.current
    if (on === e.playing) return
    e.playing = on
    if (on) {
      e.echo = []
      return
    }
    const past = e.echo.slice(0, -ECHO_SKIP)
    e.echo = []
    if (past.length >= ECHO_MIN) e.echoBase = e.echoBase ? (e.echoBase + highOf(past)) / 2 : highOf(past)
  }, [])

  // Milliseconds since a voice as loud as hers was last heard (to hold an answer while she is still talking)
  const voiceAgo = useCallback(() => Date.now() - eng.current.lastNear, [])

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
    e.herLevel = 0
    e.echo = []
    e.echoBase = 0
    e.speechLevel = UNKNOWN_LEVEL
    e.faintEnd = null
    const m = e.mic
    e.mic = null
    if (m) {
      m.node.port.onmessage = null
      m.stream.getTracks().forEach((tr) => tr.stop())
      m.ctx.close().catch(() => {})
    }
  }, [cancel, endStream])

  useEffect(() => close, [close])

  return { supported: supportedHere, interim, start, stop, cancel, open, close, deafen, playing, voiceAgo, prefetch: prefetchUrls, keepsTurn: true }
}
