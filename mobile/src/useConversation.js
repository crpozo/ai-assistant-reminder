// The hands-free conversation (listen → answer → listen, and she can be interrupted), with the same rules as the
// web app's AssistantPanel. Voice test: nothing she is asked for is saved, it only shows what would be.
import { useCallback, useEffect, useRef, useState } from 'react'
import { AppState, Platform } from 'react-native'
import { AudioManager } from 'react-native-audio-api'
import { askAssistant } from '../../src/lib/api.js'
import { buildContext } from '../../src/lib/assistantContext.js'
import {
  COMMIT_INCOMPLETE_MS, COMMIT_MS, CONTINUE_STALL_MS, cutsIn, ECHO_TAIL_MS, HOLD_MAX_MS, incomplete, ownWords, STOP, stripEcho, tidy, VOICE_HOLD_MS, worthAnswering,
} from '../../src/lib/turns.js'
import useTranscribe from '../../src/lib/useTranscribe.js'
import { note as diagNote, turnOn } from '../../src/lib/voiceDiag.js'
import { createPlayer } from './player.js'

turnOn() // this app is the test: the record of the last minute and a half can always be shared

const FALLBACK = "I can't answer right now. Please try again."
let nextId = 0
const newId = () => String(++nextId)
const nothing = { id: null, text: '', said: '', startedAt: 0, ms: 0 }

export default function useConversation() {
  const [mode, setModeState] = useState('idle') // idle | listening | thinking | speaking
  const modeRef = useRef('idle')
  const [micOn, setMicOnState] = useState(false)
  const micOnRef = useRef(false)
  const [messages, setMessagesState] = useState([]) // { id, role: 'user' | 'assistant' | 'note', text }
  const messagesRef = useRef(messages)
  const [notice, setNotice] = useState('')
  const [stats, setStats] = useState({ answers: 0, last: 0, waits: [], cuts: 0, echo: 0 })

  const player = useRef(null)
  player.current ??= createPlayer()
  const speechRef = useRef(null)
  const speaking = useRef(nothing) // the answer being said
  const barge = useRef(false) // listening while she speaks
  const cutReply = useRef('') // the answer that just ended, to filter its echo
  const cutAt = useRef(0) // …and when it ended
  const pending = useRef(null) // the question being answered, until its answer is acted on
  const request = useRef(null)
  const hangUp = useRef(false)
  const commitRef = useRef(() => {})

  const setMode = useCallback((m) => {
    modeRef.current = m
    setModeState(m)
    diagNote('mode', { mode: m })
    speechRef.current?.playing?.(m === 'speaking')
  }, [])
  const setMicOn = useCallback((on) => {
    micOnRef.current = on
    setMicOnState(on)
  }, [])
  const setMessages = useCallback((change) => {
    messagesRef.current = change(messagesRef.current).slice(-40)
    setMessagesState(messagesRef.current)
  }, [])
  const add = useCallback((role, text, more) => {
    const id = newId()
    setMessages((m) => [...m, { id, role, text, ...more }])
    return id
  }, [setMessages])

  const listen = useCallback(() => {
    if (!micOnRef.current) return
    setMode('listening')
    if (speechRef.current.start()) return
    setMicOn(false)
    setMode('idle')
    setNotice('Tap the button to talk')
  }, [setMicOn, setMode])

  const startBarge = useCallback(() => {
    if (micOnRef.current && modeRef.current === 'speaking') barge.current = speechRef.current.start({ barge: true })
  }, [])

  /** End the call: microphone and voice off. */
  const end = useCallback((why = '') => {
    request.current?.abort()
    clearTimeout(pending.current?.timer)
    pending.current = null
    player.current.stop()
    speaking.current = nothing
    barge.current = false
    hangUp.current = false
    setMicOn(false)
    speechRef.current?.cancel()
    speechRef.current?.close()
    setMode('idle')
    setNotice(why)
    AudioManager.setAudioSessionActivity(false).catch(() => {}) // other apps get their sound back
  }, [setMicOn, setMode])

  // She finished saying the answer: whatever is being said over it carries on as the next turn
  const finish = useCallback(() => {
    cutReply.current = speaking.current.said
    cutAt.current = Date.now()
    speaking.current = nothing
    if (hangUp.current) return end('Call ended')
    if (barge.current) {
      barge.current = false
      return setMode('listening')
    }
    setMode('idle')
    listen()
  }, [end, listen, setMode])

  const interrupt = useCallback(() => {
    const { id, text, said, startedAt, ms } = speaking.current
    cutReply.current = said
    cutAt.current = Date.now()
    player.current.stop()
    const words = text.split(' ')
    const heard = words.slice(0, Math.max(1, Math.round((words.length * (Date.now() - startedAt)) / (ms || 1)))).join(' ')
    if (id) setMessages((m) => m.map((x) => (x.id === id ? { ...x, text: `${heard}…`, said: undefined } : x)))
    speaking.current = nothing
    barge.current = false
    setMode('listening')
  }, [setMessages, setMode])

  const answer = useCallback(
    async ({ res, controller, endedAt }) => {
      for (const { name, input = {} } of res.actions ?? []) {
        if (name === 'end_conversation') hangUp.current = true
        else add('note', `Would do: ${name.replaceAll('_', ' ')}${input.title ? ` · ${input.title}` : ''}${input.date ? ` · ${input.date}` : ''}${input.time ? ` ${input.time}` : ''}`)
      }
      const said = res.say || res.reply
      const id = add('assistant', res.reply, res.say ? { said } : {})
      setMode('speaking')
      speaking.current = { id, text: res.reply, said, startedAt: Date.now(), ms: 0 }
      try {
        const ms = await player.current.say(said, res.lang, { onEnd: finish, signal: controller.signal })
        if (controller.signal.aborted || speaking.current.id !== id) return
        speaking.current = { ...speaking.current, startedAt: Date.now(), ms }
        const wait = Date.now() - endedAt
        diagNote('answer', { text: res.reply, wait })
        setStats((s) => ({ ...s, answers: s.answers + 1, last: wait, waits: [...s.waits, wait].slice(-50) }))
        startBarge()
      } catch (err) {
        if (controller.signal.aborted || err?.name === 'Stopped') return
        diagNote('voice-failed', { error: String(err?.message ?? err) })
        setNotice('Her voice could not be played')
        finish()
      }
    },
    [add, finish, setMode, startBarge]
  )

  // The answer is in: it only counts if she has stayed quiet
  const commit = useCallback(() => {
    const p = pending.current
    if (!p || (!p.res && !p.err)) return
    clearTimeout(p.timer)
    const again = (ms) => (p.timer = setTimeout(() => commitRef.current(), ms))
    if (p.continuing) {
      if (Date.now() - p.heardAt < CONTINUE_STALL_MS) return again(300)
      p.continuing = false
      setMode('thinking')
    }
    if (Date.now() < p.commitAt) return again(Math.min(150, p.commitAt - Date.now()))
    if (speechRef.current.voiceAgo() < VOICE_HOLD_MS && Date.now() - (p.heldSince ??= Date.now()) < HOLD_MAX_MS) return again(100)
    pending.current = null
    speechRef.current.cancel()
    if (p.err) {
      diagNote('answer-failed', { error: String(p.err?.message ?? p.err) })
      setNotice('Connection problem · say it again')
      setMode('idle')
      return listen()
    }
    answer(p)
  }, [answer, listen, setMode])
  commitRef.current = commit

  const respond = useCallback(
    async (said, { quietFor = 0, continues = false } = {}) => {
      const text = tidy(said)
      diagNote('said', { said, text, quietFor, continues })
      request.current?.abort()
      clearTimeout(pending.current?.timer)
      const controller = new AbortController()
      request.current = controller
      player.current.stop()
      player.current.warm()
      barge.current = false
      speechRef.current.start() // what she adds after a pause belongs to this same sentence
      setNotice('')
      setMode('thinking')
      const half = continues ? messagesRef.current.findLast((m) => m.role === 'user') : null
      const before = messagesRef.current.filter((m) => m !== half)
      const history = before
        .filter((m) => m.role !== 'note')
        .slice(-12)
        .map((m) => ({ role: m.role, text: (m.said ?? m.text).slice(0, 600) }))
      setMessages(() => [...before, { id: newId(), role: 'user', text }])
      const p = {
        text,
        controller,
        endedAt: Date.now() - quietFor, // her last word
        commitAt: Date.now() - quietFor + (incomplete(text) ? COMMIT_INCOMPLETE_MS : COMMIT_MS),
      }
      pending.current = p
      try {
        const res = await askAssistant({
          message: text.slice(0, 2000),
          context: buildContext(new Date(), { tasks: [], reminders: [], events: [] }).text,
          history,
          fallback: FALLBACK,
          speak: false, // her voice is always made here
          signal: controller.signal,
        })
        if (controller.signal.aborted || pending.current !== p) return
        p.res = res
      } catch (err) {
        if (controller.signal.aborted || pending.current !== p) return
        p.err = err
      }
      commitRef.current()
    },
    [setMessages, setMode]
  )

  const speech = useTranscribe({
    onError: (code) => end(code === 'not-allowed' ? 'Allow the microphone for Hey Reminders in your phone’s Settings' : 'The microphone or the connection failed · try again'),
    onPartial: (heard, alt = '', raw = '', level = {}) => {
      const p = pending.current
      if (p && modeRef.current !== 'speaking' && worthAnswering(heard)) {
        p.heardAt = Date.now()
        if (!p.continuing) {
          p.continuing = true
          setMode('listening')
        }
        return
      }
      if (!barge.current || modeRef.current !== 'speaking') return
      const reply = speaking.current.said
      const stopWord = [heard, alt, ...raw.split(/(?<=[.!?])\s+/)].some((x) => STOP.test(x.trim()) && !ownWords(x, reply))
      const cut = stopWord || cutsIn(heard, reply, level)
      diagNote('heard-while-speaking', { heard, level, cut })
      if (!speaking.current.echoed && ownWords(heard, reply)) {
        speaking.current.echoed = true
        setStats((s) => ({ ...s, echo: s.echo + 1 }))
      }
      if (!cut) return
      setStats((s) => ({ ...s, cuts: s.cuts + 1 }))
      interrupt()
    },
    onFinal: (heard, other = '', meta = {}) => {
      if (!micOnRef.current) return
      const p = pending.current
      if (p) {
        const more = heard && worthAnswering(heard) ? heard.trim() : ''
        if (STOP.test(more)) {
          request.current?.abort()
          clearTimeout(p.timer)
          pending.current = null
          return listen()
        }
        if (more) return void respond(`${p.text} ${more}`, { ...meta, continues: true })
        p.continuing = false
        speechRef.current.start()
        setMode('thinking')
        return commitRef.current()
      }
      const wasBarge = barge.current
      barge.current = false
      const echoable = !meta.heardAt || meta.heardAt < cutAt.current + ECHO_TAIL_MS
      const reply = speaking.current.said || (echoable ? cutReply.current : '')
      cutReply.current = ''
      const stripped = reply ? stripEcho(heard, reply) : heard
      if (wasBarge && modeRef.current === 'speaking') {
        if (heard && !ownWords(heard, reply) && (cutsIn(heard, reply, meta) || STOP.test(stripped.trim()))) {
          setStats((s) => ({ ...s, cuts: s.cuts + 1 }))
          interrupt()
          if (STOP.test(stripped.trim())) listen()
          else respond(stripped, meta)
        } else setTimeout(startBarge, 150)
        return
      }
      const answered = reply && !speaking.current.said && !worthAnswering(stripped) && meta.loud && meta.heardAt > cutAt.current + 400
      const text = answered ? heard : stripped
      if (text && worthAnswering(text) && !STOP.test(text.trim())) return void respond(text, meta)
      listen()
    },
  })
  speechRef.current = speech

  const start = useCallback(async () => {
    if (micOnRef.current) return
    setNotice('Starting the microphone…')
    setMicOn(true)
    const ok = await speechRef.current.open()
    if (!ok) return // onError said why
    if (!micOnRef.current) return void speechRef.current.close() // ended meanwhile
    player.current.warm()
    setNotice('')
    listen()
  }, [listen, setMicOn])

  /** Tapped while she speaks: she stops and listens. */
  const cutOff = useCallback(() => {
    if (modeRef.current !== 'speaking') return
    request.current?.abort()
    interrupt()
    listen()
  }, [interrupt, listen])

  // Out of sight, or a phone call comes in: the microphone goes off
  useEffect(() => {
    const app = AppState.addEventListener('change', (s) => s === 'background' && micOnRef.current && end('Paused while the app was closed'))
    let call
    if (Platform.OS === 'ios') {
      AudioManager.observeAudioInterruptions(true)
      call = AudioManager.addSystemEventListener('interruption', (e) => e.type === 'began' && micOnRef.current && end('Paused by another app or a call'))
    }
    return () => {
      app.remove()
      call?.remove()
    }
  }, [end])
  useEffect(
    () => () => {
      request.current?.abort()
      clearTimeout(pending.current?.timer)
      player.current?.close()
      player.current = null
    },
    []
  )

  return { mode, micOn, messages, interim: speech.interim, notice, setNotice, stats, start, end, cutOff }
}
