import { useCallback, useEffect, useRef, useState } from 'react'
import { createVoiceStream } from './voiceStream.js'

// Live audio level (0..1) for the orb, from the microphone while listening and
// from the browser's speech synthesis while the assistant talks.
// levelRef.current = -1 means "no live signal", so the orb uses its own motion.
// Words that are Spanish and nothing else ("la", "de", "no", "al" and "tu" are also names, places and English)
const ES_ONLY = /(?<!\p{L})(que|el|los|las|del|una|para|con|por|hoy|tengo|tienes|llamar|pagar|tomar|comprar|enviar|revisar|recoger|reuni[oó]n|cita|recordatorio|correo|ma[nñ]ana|tarde|noche)(?!\p{L})/giu
// Next to English words, an accent in a capitalized word is just somebody's name ("Call René")
const ENGLISH = /(?<!\p{L})(the|is|are|you|your|to|for|at|on|with|and|call|meeting|pay|buy|send|check|email|text)(?!\p{L})/iu
const ACCENTED_NAME = /(?<!\p{L})(?=\p{L}*[ñáéíóúÑÁÉÍÓÚ])\p{Lu}\p{L}*/gu
/** Is this text Spanish? An accent or `need` Spanish-only words say so (one is enough for a short title). */
export function isSpanish(text, need = 2) {
  const plain = ENGLISH.test(text) ? text.replace(ACCENTED_NAME, '') : text
  return /[ñ¿¡áéíóú]/i.test(plain) || (text.match(ES_ONLY)?.length ?? 0) >= need
}

export default function useVoice() {
  const levelRef = useRef(-1)
  const mic = useRef(null) // { stream, ctx, raf }
  const speech = useRef({ raf: 0, pulse: 0, timer: 0 })
  const [micState, setMicState] = useState('off') // off | on | blocked | unsupported

  const stopMic = useCallback(() => {
    const m = mic.current
    if (m) {
      cancelAnimationFrame(m.raf)
      m.stream.getTracks().forEach((t) => t.stop())
      m.ctx.close()
      mic.current = null
    }
    levelRef.current = -1
    setMicState((s) => (s === 'on' ? 'off' : s))
  }, [])

  const startMic = useCallback(async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      setMicState('unsupported')
      return false
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
      const ctx = new (window.AudioContext || window.webkitAudioContext)()
      const analyser = ctx.createAnalyser()
      analyser.fftSize = 1024
      analyser.smoothingTimeConstant = 0.6
      ctx.createMediaStreamSource(stream).connect(analyser)
      const data = new Float32Array(analyser.fftSize)

      const tick = () => {
        analyser.getFloatTimeDomainData(data)
        let sum = 0
        for (let i = 0; i < data.length; i++) sum += data[i] * data[i]
        const rms = Math.sqrt(sum / data.length)
        // Map speech loudness (~0.01..0.2 RMS) to 0..1, keep a small floor
        levelRef.current = Math.min(1, 0.18 + Math.pow(rms * 9, 0.8))
        mic.current.raf = requestAnimationFrame(tick)
      }
      mic.current = { stream, ctx, raf: 0 }
      tick()
      setMicState('on')
      return true
    } catch {
      setMicState('blocked')
      return false
    }
  }, [])

  // Output audio for the assistant's voice, shared across replies
  const out = useRef({ ctx: null, source: null, raf: 0 })
  // Her voice played as it is generated (the whole reply as one MP3 is the fallback)
  const stream = useRef(null)
  const voiceStream = () => (stream.current ??= createVoiceStream())

  /** Call from a tap/keypress: iOS only allows audio from a context resumed in a user gesture. */
  const unlockAudio = useCallback(() => {
    const o = out.current
    if (!o.ctx) {
      const Ctx = window.AudioContext || window.webkitAudioContext
      if (!Ctx) return
      o.ctx = new Ctx()
    }
    if (o.ctx.state !== 'running') o.ctx.resume().catch(() => {})
    // A silent blip finishes the unlock on older iOS versions; only once, so it
    // doesn't grab the audio session while the speech recognizer is starting
    if (o.unlocked) return
    o.unlocked = true
    const blip = o.ctx.createBufferSource()
    blip.buffer = o.ctx.createBuffer(1, 1, 22050)
    blip.connect(o.ctx.destination)
    blip.start(0)
  }, [])

  const stopAudio = useCallback(() => {
    const o = out.current
    cancelAnimationFrame(o.raf)
    stream.current?.stop()
    if (o.source) {
      o.source.onended = null
      try {
        o.source.stop()
      } catch {
        // already stopped
      }
      o.source = null
    }
  }, [])

  const stopSpeaking = useCallback(() => {
    window.speechSynthesis?.cancel()
    cancelAnimationFrame(speech.current.raf)
    clearTimeout(speech.current.timer)
    stopAudio()
    levelRef.current = -1
  }, [stopAudio])

  /**
   * Play the assistant's recorded voice (base64 MP3) and drive the orb from its loudness.
   * Resolves with the duration in ms once playback has started; onEnd fires when it finishes.
   */
  const playAudio = useCallback(
    async (base64, { onEnd } = {}) => {
      stopSpeaking()
      unlockAudio()
      const o = out.current
      if (!o.ctx) throw new Error('Web Audio not supported')
      // iPhone can leave the context suspended after using the mic: try to wake it
      if (o.ctx.state !== 'running') {
        await Promise.race([o.ctx.resume().catch(() => {}), new Promise((r) => setTimeout(r, 800))])
        if (o.ctx.state !== 'running') throw new Error('Audio is locked')
      }
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
      const buffer = await o.ctx.decodeAudioData(bytes.buffer)

      const analyser = o.ctx.createAnalyser()
      analyser.fftSize = 1024
      analyser.smoothingTimeConstant = 0.5
      const source = o.ctx.createBufferSource()
      source.buffer = buffer
      source.connect(analyser)
      analyser.connect(o.ctx.destination)

      const data = new Float32Array(analyser.fftSize)
      const tick = () => {
        analyser.getFloatTimeDomainData(data)
        let sum = 0
        for (let i = 0; i < data.length; i++) sum += data[i] * data[i]
        const rms = Math.sqrt(sum / data.length)
        // Compressed so loud syllables don't spike the orb
        levelRef.current = Math.min(0.75, 0.25 + 0.5 * Math.pow(rms * 5, 0.8))
        o.raf = requestAnimationFrame(tick)
      }
      source.onended = () => {
        if (o.source !== source) return
        cancelAnimationFrame(o.raf)
        o.source = null
        levelRef.current = -1
        onEnd?.()
      }
      o.source = source
      source.start(0)
      tick()
      return buffer.duration * 1000
    },
    [stopSpeaking, unlockAudio]
  )

  /** The orb follows the loudness of what goes through `analyser`. */
  const follow = useCallback((analyser) => {
    const o = out.current
    const data = new Float32Array(analyser.fftSize)
    const tick = () => {
      analyser.getFloatTimeDomainData(data)
      let sum = 0
      for (let i = 0; i < data.length; i++) sum += data[i] * data[i]
      const rms = Math.sqrt(sum / data.length)
      // Compressed so loud syllables don't spike the orb
      levelRef.current = Math.min(0.75, 0.25 + 0.5 * Math.pow(rms * 5, 0.8))
      o.raf = requestAnimationFrame(tick)
    }
    tick()
  }, [])

  /**
   * Say a reply that came as text only: her voice plays as it is generated, or failing that as one MP3.
   * Resolves like playAudio, with how long it takes to say (a guess while it streams); throws if neither works.
   */
  const playReply = useCallback(
    async (text, lang, { onEnd } = {}) => {
      stopSpeaking()
      unlockAudio()
      const o = out.current
      if (!o.ctx) throw new Error('Web Audio not supported')
      if (o.ctx.state !== 'running') {
        await Promise.race([o.ctx.resume().catch(() => {}), new Promise((r) => setTimeout(r, 800))])
        if (o.ctx.state !== 'running') throw new Error('Audio is locked')
      }
      const vs = voiceStream()
      const analyser = o.ctx.createAnalyser()
      analyser.fftSize = 1024
      analyser.smoothingTimeConstant = 0.5
      analyser.connect(o.ctx.destination)
      const done = () => {
        cancelAnimationFrame(o.raf)
        analyser.disconnect()
        levelRef.current = -1
      }
      try {
        const ms = await vs.play(text, lang === 'es' ? 'es' : 'en', {
          ctx: o.ctx,
          out: analyser,
          onEnd: () => {
            done()
            onEnd?.()
          },
        })
        follow(analyser)
        return ms
      } catch (err) {
        analyser.disconnect()
        if (err?.name === 'Stopped') throw err
        return playAudio(await vs.mp3(text, lang === 'es' ? 'es' : 'en'), { onEnd })
      }
    },
    [follow, playAudio, stopSpeaking, unlockAudio]
  )

  /** Connect her voice ahead of the reply. */
  const warmVoice = useCallback(() => voiceStream().warm(), [])
  /** Her voice is connected: the reply can be asked for as text only. */
  const voiceReady = useCallback(() => Boolean(stream.current?.ready()), [])

  /**
   * Speak text aloud (lang: 'es' or 'en'; worked out from the text when not given). Calls onEnd when finished.
   * With voice disabled (or no speech support) it only drives a simulated envelope.
   */
  const speak = useCallback(
    (text, { voice = true, onEnd, lang } = {}) => {
      stopSpeaking()
      const s = speech.current
      s.pulse = 0.8
      let ended = false
      const finish = () => {
        if (ended) return
        ended = true
        cancelAnimationFrame(s.raf)
        clearTimeout(s.timer)
        levelRef.current = -1
        onEnd?.()
      }

      // Envelope: word pulses (from boundary events) decaying, plus syllable wobble
      const start = performance.now()
      const loop = (now) => {
        const t = (now - start) / 1000
        s.pulse *= 0.93
        const syllables = 0.5 + 0.5 * Math.abs(Math.sin(t * 9.1) * Math.sin(t * 3.4 + 1))
        levelRef.current = Math.min(1, 0.3 + 0.45 * syllables + s.pulse * 0.5)
        s.raf = requestAnimationFrame(loop)
      }
      s.raf = requestAnimationFrame(loop)

      const words = text.split(/\s+/).length
      const estimate = 800 + words * 330

      if (voice && 'speechSynthesis' in window) {
        const u = new SpeechSynthesisUtterance(text)
        // Spanish is read by a Spanish voice (an English one mangles it)
        const es = lang ? lang === 'es' : isSpanish(text)
        u.lang = es ? 'es-US' : 'en-US'
        u.rate = 1.02
        const voices = window.speechSynthesis.getVoices()
        const v = es
          ? (voices.find((x) => /es[-_](US|MX)/i.test(x.lang)) ?? voices.find((x) => /^es/i.test(x.lang)))
          : voices.find((x) => /en[-_]US/i.test(x.lang) && /natural|google|samantha|aria|jenny/i.test(x.name))
        if (v) u.voice = v
        u.onboundary = () => (s.pulse = 0.7 + Math.random() * 0.3)
        u.onend = finish
        u.onerror = finish
        window.speechSynthesis.speak(u)
        s.timer = setTimeout(finish, estimate * 2.5) // safety net if onend never fires
      } else {
        s.timer = setTimeout(finish, estimate)
      }
      return estimate
    },
    [stopSpeaking]
  )

  useEffect(
    () => () => {
      stopMic()
      stopSpeaking()
      stream.current?.close()
      out.current.ctx?.close()
      out.current.ctx = null
    },
    [stopMic, stopSpeaking]
  )

  return { levelRef, micState, startMic, stopMic, speak, stopSpeaking, unlockAudio, playAudio, playReply, warmVoice, voiceReady }
}
