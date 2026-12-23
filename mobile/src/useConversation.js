// The hands-free conversation (listen → answer → listen, and she can be interrupted), with the same rules as the
// web app's AssistantPanel.
import { useCallback, useEffect, useRef, useState } from 'react'
import { AppState, Platform } from 'react-native'
import { AudioManager } from 'react-native-audio-api'
import { askAssistant, commitAnswer, sendEmail } from '../../src/lib/api.js'
import { applyActions, buildContext, changeDraft, draftContext } from '../../src/lib/assistantContext.js'
import {
  COMMIT_INCOMPLETE_MS, COMMIT_MS, CONTINUE_STALL_MS, cutsIn, ECHO_TAIL_MS, HOLD_MAX_MS, incomplete, ownWords, STOP, stripEcho, tidy, VOICE_HOLD_MS, worthAnswering,
} from '../../src/lib/turns.js'
import useTranscribe from '../../src/lib/useTranscribe.js'
import { note as diagNote, turnOn } from '../../src/lib/voiceDiag.js'
import { setTimer } from './alarms.js'
import { createPlayer } from './player.js'

turnOn() // while it is being tested: the record of the last minute and a half can always be shared

const FALLBACK = "I can't answer right now. Please try again."
let nextId = 0
const newId = () => String(++nextId)
const nothing = { id: null, text: '', said: '', startedAt: 0, ms: 0 }

// What the web does and this app does not yet: she says so instead of letting it look done
const NOT_YET = {
  quiet_mode: 'Quiet mode isn’t in this app yet · tap the mic to mute',
}
const VOICE_KEY = 'ceo-assistant:voice-on'
const BACK_MS = 30_000 // away for less than this, she is still talking to Pamina

export default function useConversation(data) {
  const dataRef = useRef(data)
  dataRef.current = data
  const [voiceOn, setVoiceOnState] = useState(() => localStorage.getItem(VOICE_KEY) !== '0')
  const voiceRef = useRef(voiceOn)
  const player = useRef(null)
  player.current ??= createPlayer({ muted: !voiceOn })
  const setVoiceOn = useCallback((on) => {
    voiceRef.current = on
    player.current.mute(!on)
    setVoiceOnState(on)
    localStorage.setItem(VOICE_KEY, on ? '1' : '0')
  }, [])
  const [mode, setModeState] = useState('idle') // idle | listening | thinking | speaking
  const modeRef = useRef('idle')
  const [micOn, setMicOnState] = useState(false)
  const micOnRef = useRef(false)
  const [messages, setMessagesState] = useState([]) // { id, role: 'user' | 'assistant' | 'note', text }
  const messagesRef = useRef(messages)
  const [notice, setNotice] = useState('')
  const [draft, setDraftState] = useState(null) // the email on screen: { to, toName, subject, body, status, error }
  const draftRef = useRef(null)
  const setDraft = useCallback((next) => {
    draftRef.current = typeof next === 'function' ? next(draftRef.current) : next
    setDraftState(draftRef.current)
  }, [])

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
    setNotice('')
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
    if (hangUp.current) return end('Call ended · tap the mic to talk again')
    if (barge.current) {
      barge.current = false
      return setMode('listening')
    }
    setMode('idle')
    if (micOnRef.current) listen()
    else AudioManager.setAudioSessionActivity(false).catch(() => {}) // other apps get their sound back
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
    setMode(micOnRef.current ? 'listening' : 'idle')
  }, [setMessages, setMode])

  /** Sends the email on screen: with its button, or when she says "send it". */
  const sendDraft = useCallback(async () => {
    const d = draftRef.current
    if (!d || d.status === 'sending') return
    if (!d.to || !d.subject || !d.body) return setDraft({ ...d, error: `Tap Edit and write the ${!d.to ? 'address' : !d.subject ? 'subject' : 'message'}` })
    setDraft({ ...d, status: 'sending', error: '' })
    try {
      await sendEmail({ to: d.to, subject: d.subject, body: d.body })
      setDraft(null)
      add('note', `Email sent · ${d.to} · ${d.subject}`)
    } catch (err) {
      setDraft((cur) => (cur ? { ...cur, status: 'draft', error: err.message } : cur))
    }
  }, [add, setDraft])

  /** Changes her data, and says in the conversation what changed. */
  const act = useCallback(({ actions = [], refs }) => {
    for (const line of applyActions(actions, refs, dataRef.current)) add('note', line)
    for (const { name, input = {} } of actions) {
      if (name === 'end_conversation') hangUp.current = true
      else if (name === 'voice_settings' && typeof input.textOnly === 'boolean') {
        setVoiceOn(!input.textOnly)
        add('note', input.textOnly ? 'Text only · answers on screen' : 'Voice on')
      } else if (name === 'set_timer') {
        const { label, seconds } = input
        setTimer(label, seconds).catch(() => add('note', 'The timer could not be set'))
        add('note', `Timer · ${label}, ${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, '0')}`)
      } else if (name === 'draft_email') setDraft((cur) => changeDraft(cur, input))
      else if (name === 'send_email') sendDraft()
      else if (name === 'discard_email') {
        setDraft(null)
        add('note', 'Email draft discarded')
      } else if (NOT_YET[name]) add('note', NOT_YET[name])
    }
  }, [add, sendDraft, setDraft, setVoiceOn])

  const answer = useCallback(
    async ({ res, controller, endedAt }) => {
      if (res.commit) {
        // Only now does the server write what the answer implies (her Google Calendar, notifications, emails):
        // one she talked over was dropped before this and left nothing behind
        try {
          const done = await commitAnswer({ commit: res.commit, reply: res.reply, actions: res.actions, eventIds: res.eventIds })
          res = { ...res, actions: done.actions, ...(done.reply ? { reply: done.reply, say: undefined } : {}) }
        } catch (err) {
          if (controller.signal.aborted) return
          const es = res.lang === 'es'
          const reply = err?.gone
            ? es ? 'Tardé demasiado y no se guardó nada. Por favor, dilo otra vez.' : 'That took too long, so nothing was saved. Please say that again.'
            : es ? 'No pude conectarme. Puede que no se haya guardado: revísalo, por favor.' : 'I couldn’t connect. It may not have been saved: please check.'
          res = { lang: res.lang, reply }
        }
      }
      act(res)
      const said = res.say || res.reply
      const id = add('assistant', res.reply, res.say ? { said } : {})
      if (controller.signal.aborted) return // she asked something else meanwhile: done, but not said over her
      if (!voiceRef.current) return finish()
      setMode('speaking')
      speaking.current = { id, text: res.reply, said, startedAt: Date.now(), ms: 0 }
      try {
        const ms = await player.current.say(said, res.lang, { onEnd: finish, signal: controller.signal })
        if (controller.signal.aborted || speaking.current.id !== id) return
        speaking.current = { ...speaking.current, startedAt: Date.now(), ms }
        diagNote('answer', { text: res.reply, wait: Date.now() - endedAt })
        startBarge()
      } catch (err) {
        if (controller.signal.aborted || err?.name === 'Stopped') return
        diagNote('voice-failed', { error: String(err?.message ?? err) })
        setNotice('Her voice could not be played')
        finish()
      }
    },
    [act, add, finish, setMode, startBarge]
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
      if (micOnRef.current) speechRef.current.start() // what she adds after a pause belongs to this same sentence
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
      const ctx = buildContext(new Date(), { ...dataRef.current, me: dataRef.current.myEmail })
      // With Google Calendar: the Google event behind each [e1] ref, so the server changes that one
      const eventIds = dataRef.current.google?.profile?.calendar ? Object.fromEntries(Object.entries(ctx.refs).filter(([ref]) => ref[0] === 'e')) : undefined
      try {
        const res = await askAssistant({
          message: text.slice(0, 2000),
          // (what the web has at the top of its Dashboard is in this app's Account tab)
          context: (draftContext(draftRef.current) + ctx.text.replace(/(with the link )?(at the top of|on) the Dashboard/g, 'in the Account tab of this app')).slice(0, 24900),
          history,
          fallback: FALLBACK,
          eventIds,
          speak: false, // her voice is always made here
          signal: controller.signal,
        })
        if (controller.signal.aborted || pending.current !== p) return
        p.res = { ...res, refs: ctx.refs, eventIds }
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
      if (!cut) return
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
    // (she may be answering what was said before the microphone was turned off)
    if (modeRef.current === 'speaking') startBarge()
    else if (pending.current) speechRef.current.start()
    else if (modeRef.current === 'idle') listen()
  }, [listen, setMicOn, startBarge])

  /** Microphone off, for example because of the noise around: what was already said is still answered. */
  const micOff = useCallback(() => {
    if (!micOnRef.current) return
    const heard = speechRef.current.interim
    setMicOn(false)
    setNotice('')
    barge.current = false
    speechRef.current.cancel()
    speechRef.current.close()
    if (modeRef.current === 'speaking') return
    const p = pending.current
    if (p) {
      p.continuing = false // (what came after the question may be that noise)
      setMode('thinking')
      return commitRef.current()
    }
    if (modeRef.current === 'thinking') return // its answer is being saved
    // Tapped right after her last word, before the pause that ends a sentence
    const text = heard && cutReply.current && Date.now() < cutAt.current + 4000 ? stripEcho(heard, cutReply.current) : heard
    if (text && worthAnswering(text) && !STOP.test(text.trim())) return void respond(text)
    setMode('idle')
    AudioManager.setAudioSessionActivity(false).catch(() => {})
  }, [respond, setMicOn, setMode])

  const startRef = useRef(start)
  startRef.current = start

  /** Tapped while she speaks: she stops and listens. */
  const cutOff = useCallback(() => {
    if (modeRef.current !== 'speaking') return
    request.current?.abort()
    interrupt()
    listen()
  }, [interrupt, listen])

  const clear = useCallback(() => {
    setMessages(() => [])
    setDraft(null)
  }, [setDraft, setMessages])

  /** Her voice on or off, at once: what she is saying goes on in silence, and is heard again from wherever it has got to. */
  const toggleVoice = useCallback(() => setVoiceOn(!voiceRef.current), [setVoiceOn])

  // Out of sight, or a phone call comes in: the microphone goes off. Back shortly after, the conversation carries on
  // (on Android the phone's own questions, such as a permission, count as leaving the app).
  useEffect(() => {
    let left = 0
    const app = AppState.addEventListener('change', (s) => {
      if (s === 'background' && (micOnRef.current || modeRef.current !== 'idle')) {
        if (micOnRef.current) left = Date.now()
        end()
      } else if (s === 'active') {
        if (Date.now() - left < BACK_MS) startRef.current()
        left = 0
      }
    })
    let call
    if (Platform.OS === 'ios') {
      AudioManager.observeAudioInterruptions(true)
      call = AudioManager.addSystemEventListener('interruption', (e) => e.type === 'began' && (micOnRef.current || modeRef.current !== 'idle') && end('Paused by another app or a call'))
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

  return { mode, micOn, messages, interim: speech.interim, notice, voiceOn, toggleVoice, start, micOff, end, cutOff, clear, draft, setDraft, sendDraft }
}
