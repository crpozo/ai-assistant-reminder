import { useCallback, useEffect, useRef, useState } from 'react'

const Recognition = typeof window !== 'undefined' ? window.SpeechRecognition || window.webkitSpeechRecognition : undefined

// End of turn: how long a pause means "I'm done"
const SILENCE_MS = 1800
// ...longer when the sentence is clearly unfinished ("and…", "the…", "um…")
const SILENCE_UNFINISHED_MS = 3200
const UNFINISHED = /\b(and|or|but|so|because|to|the|a|an|of|for|with|at|on|in|my|your|um+|uh+|like|then|that|if|about|from|is|are|i'm|i)\s*$/i
const NO_SPEECH_MS = 8000 // nothing heard: end this turn (the caller may start another)
const MAX_MS = 45000 // hard cap on one turn
const END_GRACE_MS = 1200 // wait this long for the recognizer's own "end" before forcing it
const MAX_RESTARTS = 20

/**
 * Speech-to-text with the browser's recognizer (Safari on iPhone, Chrome, Edge).
 *
 * The browser ends recognition at the first short pause, which cut people off mid-sentence.
 * Here the app decides when the turn is over: if the recognizer stops on its own, a new one
 * starts and the text is stitched together; the turn ends after a real pause (longer if the
 * sentence sounds unfinished), on stop(), or after a timeout. onFinal(text) is called exactly
 * once per turn ('' if nothing was heard).
 *
 * onPartial(text) fires as words come in (used to interrupt the assistant).
 * onError(code) reports 'not-allowed' / 'service-not-allowed' (mic or dictation off).
 */
export default function useSpeechInput({ onFinal, onError, onPartial } = {}) {
  const session = useRef(null)
  const cbs = useRef({ onFinal, onError, onPartial })
  cbs.current = { onFinal, onError, onPartial }
  const [interim, setInterim] = useState('')
  const supported = Boolean(Recognition)

  const clear = (s) => {
    Object.values(s.timers).forEach(clearTimeout)
    s.timers = {}
  }
  const halt = (s) => {
    try {
      s.r?.abort()
    } catch {
      // already stopped
    }
  }
  const heardSoFar = (s) => [s.prefix, s.current].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim()

  // Deliver the result once and drop the session
  const deliver = useCallback((s) => {
    if (s.done) return
    s.done = true
    clear(s)
    if (session.current === s) session.current = null
    halt(s)
    setInterim('')
    cbs.current.onFinal?.(heardSoFar(s))
  }, [])

  // End the turn: ask the recognizer to stop, and force the result if it never says it ended
  const finish = useCallback(
    (s) => {
      if (!s || s.done || s.stopping) return
      s.stopping = true
      clear(s)
      try {
        s.r?.stop()
      } catch {
        // not started
      }
      s.timers.grace = setTimeout(() => deliver(s), END_GRACE_MS)
    },
    [deliver]
  )

  // One browser recognizer; a turn may use several (see above)
  const run = useCallback(
    (s) => {
      const r = new Recognition()
      r.lang = 'en-US'
      r.interimResults = true
      r.continuous = false
      r.maxAlternatives = 1
      s.r = r
      s.current = ''

      r.onresult = (e) => {
        if (s.r !== r) return
        let text = ''
        for (let i = 0; i < e.results.length; i++) text += e.results[i][0].transcript
        s.current = text.trim()
        const heard = heardSoFar(s)
        setInterim(heard)
        cbs.current.onPartial?.(heard)
        if (s.stopping || !heard) return
        // Something was heard: the turn ends after a pause
        clearTimeout(s.timers.noSpeech)
        clearTimeout(s.timers.silence)
        s.timers.silence = setTimeout(() => finish(s), UNFINISHED.test(heard) ? SILENCE_UNFINISHED_MS : SILENCE_MS)
      }
      r.onerror = (e) => {
        if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
          s.fatal = true
          cbs.current.onError?.(e.error)
        }
      }
      r.onend = () => {
        if (s.r !== r || s.done) return
        if (s.stopping || s.fatal || s.restarts >= MAX_RESTARTS) {
          deliver(s)
          return
        }
        // The browser stopped by itself (a short pause): keep what was said and listen on
        s.prefix = heardSoFar(s)
        s.current = ''
        s.restarts++
        try {
          run(s)
        } catch {
          deliver(s)
        }
      }
      r.start()
    },
    [deliver, finish]
  )

  const start = useCallback(() => {
    if (!Recognition) return false
    if (session.current) {
      session.current.done = true
      clear(session.current)
      halt(session.current)
    }
    setInterim('')
    const s = { r: null, prefix: '', current: '', timers: {}, done: false, stopping: false, fatal: false, restarts: 0 }
    session.current = s
    try {
      run(s)
    } catch {
      session.current = null
      return false
    }
    s.timers.noSpeech = setTimeout(() => finish(s), NO_SPEECH_MS)
    s.timers.max = setTimeout(() => finish(s), MAX_MS)
    return true
  }, [finish, run])

  // Ends listening now; onFinal follows with what was heard
  const stop = useCallback(() => finish(session.current), [finish])

  // Cancels without calling onFinal
  const cancel = useCallback(() => {
    const s = session.current
    session.current = null
    if (s) {
      s.done = true
      clear(s)
      halt(s)
    }
    setInterim('')
  }, [])

  useEffect(
    () => () => {
      const s = session.current
      if (s) {
        s.done = true
        clear(s)
        halt(s)
      }
    },
    []
  )

  return { supported, interim, start, stop, cancel }
}
