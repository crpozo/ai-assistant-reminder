import { useCallback, useEffect, useRef, useState } from 'react'
import Orb from './Orb.jsx'
import EmailDraft from './EmailDraft.jsx'
import { CheckIcon, MicIcon, MicOffIcon, SpeakerIcon, SpeakerOffIcon } from './Icons.jsx'
import { firstName, greeting } from '../lib/user.js'
import useClock from '../lib/useClock.js'
import { formatDay, formatTime as clock, fromInputs, isRepeat, isSameDay, nextRepeat, toDateInput } from '../lib/date.js'
import { applyActions, buildContext } from '../lib/assistantContext.js'
import { fixNames } from '../lib/names.js'
import useVoice, { isSpanish } from '../lib/useVoice.js'
import useSpeechInput from '../lib/useSpeechInput.js'
import useTranscribe from '../lib/useTranscribe.js'
import { diagOn, download as downloadDiag, note as diagNote } from '../lib/voiceDiag.js'
import useUserData, { moveToGoogle } from '../lib/userData.js'
import { aiAllowed, allowAi } from '../lib/aiConsent.js'
import AiConsent from './AiConsent.jsx'
import { settleSignIn } from '../lib/google.js'
import { askAssistant, commitAnswer, sendEmail } from '../lib/api.js'

const BRIEFING = 'Brief me on today'
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`

// Spoken when the model is unavailable, built only from what the user has entered
function replyFor(prompt, now, { tasks, reminders, events }) {
  const today = toDateInput(now)
  const meetings = events.filter((e) => !e.allDay && isSameDay(e.start, now))
  const next = meetings.find((e) => e.end > now)
  const open = tasks.filter((t) => !t.done)
  const due = open.filter((t) => t.due && t.due <= today)
  const nextReminder = reminders.find((r) => fromInputs(r.date, r.time) >= now)
  const p = prompt.toLowerCase()

  if (!tasks.length && !reminders.length && !events.length) {
    return "You don't have anything saved yet. Add your meetings, tasks and reminders on the dashboard and I'll keep track of them for you."
  }
  if (p.includes('task') || p.includes('to do') || p.includes('todo')) {
    return open.length
      ? `You have ${plural(open.length, 'open task')}. ${due.length ? `${due[0].title} is due today.` : 'Nothing is due today.'}`
      : 'Your task list is clear.'
  }
  if (p.includes('remind')) {
    return nextReminder
      ? `Your next reminder is ${nextReminder.title}, ${formatDay(nextReminder.date, now).toLowerCase()} at ${clock(fromInputs(nextReminder.date, nextReminder.time))}.`
      : 'You have no upcoming reminders.'
  }
  const meetingLine = meetings.length
    ? `You have ${plural(meetings.length, 'meeting')} today. ${next ? `Next up is ${next.title} at ${clock(next.start)}.` : 'They are all done.'}`
    : 'Your calendar is clear today.'
  const taskLine = due.length ? ` ${plural(due.length, 'task')} due today.` : open.length ? ` ${plural(open.length, 'open task')}, none due today.` : ''
  return meetingLine + taskLine
}

// Android's echo cancellation misses audio the page plays, so her voice would come back as yours:
// there the mic stops hearing while she speaks (tap the orb to interrupt)
const echoProne = typeof navigator !== 'undefined' && /android/i.test(navigator.userAgent)

const isTyping = (el) => el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)
const isIOS =
  typeof navigator !== 'undefined' &&
  (/iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1))

// While she speaks the mic also hears her voice: ignore words that are just her own reply
const wordsOf = (t) => (t.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [])
function ownWords(heard, reply) {
  const said = new Set(wordsOf(reply))
  const words = wordsOf(heard)
  return words.length > 0 && words.filter((w) => said.has(w)).length / words.length >= 0.6
}
// Drop her echoed words from the start of what was heard
function stripEcho(heard, reply) {
  const said = new Set(wordsOf(reply))
  const parts = heard.trim().split(/\s+/)
  let i = 0
  while (i < parts.length && said.has(wordsOf(parts[i])[0] ?? '')) i++
  return parts.slice(i).join(' ')
}
// ("No, para", "Pamina, espera": the word before it changes nothing)
const STOP = /^[¡!]?(?:(?:no|pamina|oye|hey|ok|okay)[\s,.!]+)*(stop|wait|hold on|pause|ok(ay)? stop|never ?mind|shut up|quiet|para|p[aá]rale|espera|alto|basta|c[aá]llate|silencio|olv[ií]dalo)[.!]?$/i
// Sounds that come through as a lone word ("What", "Ah", "Eh") are noise, not a request
const FILLERS = new Set(['what', 'huh', 'ah', 'oh', 'uh', 'um', 'umm', 'hmm', 'mm', 'mhm', 'eh', 'em', 'ay', 'ha', 'the', 'a', 'and', 'i', 'y', 'e', 'o'])
const realWords = (t) => wordsOf(t).filter((w) => !FILLERS.has(w))
const worthAnswering = (t) => realWords(t).length > 0
// Acknowledgements ("sí", "ok", "ajá") are how people listen, not a request to stop her
const BACKCHANNEL = new Set(['sí', 'si', 'ok', 'okay', 'yes', 'yeah', 'yep', 'ajá', 'aja', 'aha', 'ya', 'claro', 'right', 'sure', 'bueno', 'vale', 'perfecto', 'exacto', 'no'])
// While she speaks, the mic also hears her own voice. How loud that is on this device is measured as she goes
// (`echo`, see useTranscribe); `peak` is how loud these words were.
const ECHO_SAME = 2 // up to this many times her own voice in the mic, it is her own voice
const ECHO_CLEAR = 3 // from this many times up, it is clearly somebody talking over her
/**
 * Are these words you talking over her? Starting to talk is enough, with no special word, as long as the mic
 * can tell: clearly louder than her own voice comes back. When it can't tell, it takes three words of your own
 * that she isn't saying; and what is no louder than her own voice is never taken as you.
 */
export function cutsIn(heard, reply, { peak = 0, echo = 0, her = 0 } = {}) {
  if (ownWords(heard, reply)) return false
  if (echo && peak < echo * ECHO_SAME) return false
  const said = wordsOf(reply)
  // (a word that is, or starts like, one she is saying is her own voice, misheard)
  const words = realWords(stripEcho(heard, reply)).filter((w) => !said.some((s) => s === w || (w.length >= 4 && s.slice(0, 4) === w.slice(0, 4))))
  // (and no far quieter than your own voice has been: a knock on the table while she speaks is not you)
  if (echo && peak >= echo * ECHO_CLEAR && peak >= her * 0.25) return words.length >= 2 || words.some((w) => w.length >= 4)
  return new Set(words.filter((w) => !BACKCHANNEL.has(w))).size >= 3
}
// Her name (and how speech recognition tends to mishear it) wakes her from quiet mode
const WAKE = /\b(pamina|pa mina|pamela|paulina|pumina|pamina's)\b|\b(wake up|you can talk( now)?|i'?m back|despierta|ya puedes hablar|ya volv[ií])\b/i

// Speech recognition writes "a las tres" as "a las 03:00" (she said 3, not three in the morning)
// and "Oye, Pamina" as "Oye, hepamina"
const tidy = (t) => t.replace(/(?<![\d:])0(\d):(\d{2})(?![\d:])/g, '$1:$2').replace(/(?<!\p{L})h[ea]pamina(?!\p{L})/giu, 'Pamina')

// The assistant is asked as soon as she pauses, but its answer only counts if she is still quiet when it
// arrives: at least this long after her last word…
const COMMIT_MS = 1000
// …or this long when a reminder is still missing its "what" or its "when" ("Recuérdame mañana a las nueve…":
// she is thinking of the rest)
const COMMIT_INCOMPLETE_MS = 4000
const VOICE_HOLD_MS = 500 // a voice this recently: wait for speech recognition to say whether it was words
const HOLD_MAX_MS = 1500 // …but not for longer than this (a noisy room never goes quiet)
const ECHO_TAIL_MS = 1500 // her last words can still be coming out of speech recognition this long after she stops
const CONTINUE_STALL_MS = 4500 // she seemed to go on, but no words have come for this long: the answer stands
const REMIND =
  /(?<!\p{L})(recu[eé]rd[ae]me|recordarme|acu[eé]rd[ae]me|av[ií]s[ae]me|remind me|set a reminder|a reminder|pon(me|le)? un recordatorio)(?!\p{L})/iu
const HOUR_WORD = 'una|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve'
const WHEN = new RegExp(
  `\\d{1,2}:\\d{2}|(?<!\\p{L})(\\d{1,2} ?[ap]\\.? ?m\\.?|noon|midnight|mediod[ií]a|medianoche|\\d{1,2} ?o'?clock|(a|para|at|by) (las? )?(\\d{1,2}|${HOUR_WORD})|(en|in|dentro de) (\\S+ ){0,2}(minutos?|horas?|minutes?|hours?)|tonight|esta (noche|tarde)|this (morning|afternoon|evening))(?!\\p{L})`,
  'giu'
)
const NOT_THE_TASK = new Set(
  `de del la el los las a al en por para que tengo tiene hay con mi mis tu su un una y o me te se lo le es no si
  the an to on at in of for my your i have need that is it and or please favor hey oye hola ok okay pamina
  mañana manana hoy pasado tomorrow today tonight next this proximo próximo proxima próxima este esta
  lunes martes miercoles miércoles jueves viernes sabado sábado domingo
  monday tuesday wednesday thursday friday saturday sunday
  am pm morning afternoon evening night noche tarde madrugada dia día day semana week`.split(/\s+/)
)
// She is in the middle of dictating an address ("his email is cr"): wait for the rest
const MID_ADDRESS = /(?<!\p{L})(e-?mail|correo|address|direcci[oó]n)\s+(is|es)(\s+\S{1,3})?[\s.,…]*$/iu
function incomplete(text) {
  if (MID_ADDRESS.test(text)) return true
  if (!REMIND.test(text)) return false
  if (!text.match(WHEN)) return true
  const rest = wordsOf(text.replace(REMIND, ' ').replace(WHEN, ' ')).filter((w) => w.length > 2 && !NOT_THE_TASK.has(w) && !/^\d+$/.test(w))
  return rest.length === 0
}

// Voice preferences survive reloads
const PREFS_KEY = 'ceo-assistant:voice'
const loadPrefs = () => {
  try {
    return { voiceOn: true, ...JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') }
  } catch {
    return { voiceOn: true }
  }
}
const ALERTED_KEY = 'ceo-assistant:alerted'
// The conversation survives leaving the page for a moment (signing in with Google, a reload): half an hour
const TALK_MS = 30 * 60_000
const talkKey = (email) => `ceo-assistant:talk:${(email || 'guest').toLowerCase()}`
export function loadTalk(email, now = Date.now()) {
  try {
    const saved = JSON.parse(localStorage.getItem(talkKey(email)) ?? 'null')
    if (!saved || !(now - saved.at < TALK_MS) || !Array.isArray(saved.messages)) return []
    return saved.messages.filter((m) => m && typeof m.text === 'string' && ['user', 'assistant', 'note'].includes(m.role)).slice(-40)
  } catch {
    return []
  }
}
function saveTalk(email, messages) {
  try {
    if (messages.length) localStorage.setItem(talkKey(email), JSON.stringify({ at: Date.now(), messages: messages.slice(-40) }))
    else localStorage.removeItem(talkKey(email))
  } catch {
    // storage full or blocked: the conversation lives for this visit only
  }
}

// The email draft on screen, as context for the model (ref [d1])
function draftContext(d) {
  if (!d) return ''
  const to = d.to ? `${d.to}${d.toName ? ` (${d.toName})` : ''}` : `(missing)${d.toName ? ` for ${d.toName}` : ''}`
  return `Email draft on her screen, not sent yet:\n- [d1] To: ${to}\n  Subject: ${d.subject || '(none)'}\n  Body: ${(d.body || '(empty)').slice(0, 1500)}\n\n`
}
const mmss = (ms) => {
  const s = Math.max(0, Math.ceil(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

export default function AssistantPanel({ user, active = true }) {
  const activeRef = useRef(active)
  activeRef.current = active
  const [mode, setModeState] = useState('idle') // 'idle' | 'listening' | 'thinking' | 'speaking'
  const modeRef = useRef('idle')
  const setMode = useCallback((m) => {
    modeRef.current = m
    setModeState(m)
    diagNote('mode', { mode: m })
    // Deaf while she speaks on echo-prone phones (set right away, before her audio starts)
    speechRef.current?.deafen?.(echoProne && m === 'speaking')
    speechRef.current?.playing?.(m === 'speaking')
  }, [])
  const barge = useRef(false) // listening while she speaks, so you can interrupt
  const speaking = useRef({ id: null, text: '', said: '', shown: 0 }) // the answer being spoken (text: on screen; said: as she says it)
  const speechRef = useRef(null)
  const cutReply = useRef('') // answer that was just interrupted, to filter its echo
  const lastLang = useRef('en') // language of her last answer
  const cutAt = useRef(0) // ...and when it stopped
  const startBargeRef = useRef(() => {})
  const [messages, setMessages] = useState(() => loadTalk(user?.email)) // live transcript: { id, role: 'user' | 'assistant', text }
  const messagesRef = useRef(messages)
  messagesRef.current = messages
  useEffect(() => saveTalk(user?.email, messages), [messages, user?.email])
  const [revealId, setRevealId] = useState(null) // assistant message being revealed word by word
  const transcriptEnd = useRef(null)
  const [shownWords, setShownWords] = useState(0)
  const [voiceOn, setVoiceOnState] = useState(() => loadPrefs().voiceOn)
  const voiceRef = useRef(voiceOn)
  const savePrefs = () => localStorage.setItem(PREFS_KEY, JSON.stringify({ voiceOn: voiceRef.current }))
  const setVoiceOn = useCallback((on) => {
    voiceRef.current = on
    setVoiceOnState(on)
    savePrefs()
  }, [])
  // Quiet mode: keeps listening but only answers when called by name
  const [quietUntil, setQuietUntilState] = useState(null) // ms timestamp, Infinity, or null
  const quietRef = useRef(null)
  const setQuietUntil = useCallback((v) => {
    quietRef.current = v
    setQuietUntilState(v)
  }, [])
  const hangUp = useRef(false) // she said goodbye: end the call after this answer
  const [draft, setDraftState] = useState(null) // email on screen: { to, toName, subject, body, status, error }
  const draftRef = useRef(null)
  const setDraft = useCallback((next) => {
    const value = typeof next === 'function' ? next(draftRef.current) : next
    draftRef.current = value
    setDraftState(value)
  }, [])
  const [countdowns, setCountdowns] = useState([]) // timers: { id, label, endsAt }
  const [tick, setTick] = useState(() => Date.now())
  const [micOn, setMicOnState] = useState(false)
  const micOnRef = useRef(false)
  const setMicOn = useCallback((on) => {
    micOnRef.current = on
    setMicOnState(on)
  }, [])
  const listenRef = useRef(() => {})
  const [notice, setNotice] = useState('')
  const timers = useRef([])
  const request = useRef(null) // AbortController of the reply in flight
  // The question the assistant is answering, until its answer is acted on:
  // { text, res, err, commitAt, continuing (she kept talking), heldSince, timer }
  const pending = useRef(null)
  const commitRef = useRef(() => {})
  const now = useClock()
  const data = useUserData(user?.email)
  // Greeted by the name of the Google account that signed in (no name when nobody did)
  const profile = data.google?.profile
  const name = profile ? profile.name?.trim().split(/\s+/)[0] || firstName(profile.email) : ''
  const dataRef = useRef(data)
  dataRef.current = data
  const userRef = useRef(user)
  userRef.current = user
  const { levelRef, micState, startMic, stopMic, speak, stopSpeaking, unlockAudio, playAudio, playReply, warmVoice, voiceReady } = useVoice()

  const clearTimers = () => {
    timers.current.forEach(clearTimeout)
    timers.current = []
  }
  useEffect(() => clearTimers, [])

  // Reveal the caption word by word across the speech duration
  // (said: the same answer as she says it, when an email address is written on screen but spoken word by word)
  const showCaption = useCallback((answer, totalMs, said = answer) => {
    clearTimers()
    const words = answer.split(' ')
    const id = crypto.randomUUID ? crypto.randomUUID() : String(Date.now())
    diagNote('answer', { text: answer })
    setMessages((m) => [...m, { id, role: 'assistant', text: answer, ...(said !== answer ? { said } : {}) }].slice(-40))
    setRevealId(id)
    setShownWords(0)
    speaking.current = { id, text: answer, said, shown: 0 }
    const step = Math.max(150, (totalMs - 400) / words.length)
    words.forEach((_, i) =>
      timers.current.push(
        setTimeout(() => {
          speaking.current.shown = i + 1
          setShownWords(i + 1)
        }, 100 + i * step)
      )
    )
    startBargeRef.current()
  }, [])

  // Answer finished: with the mic on, listen for the next question
  const finish = useCallback(() => {
    clearTimers()
    setShownWords(Infinity)
    const reply = speaking.current.said
    speaking.current = { id: null, text: '', said: '', shown: 0 }
    if (barge.current && speechRef.current?.keepsTurn && !hangUp.current) {
      // The mic is still open: whatever you're saying carries on as your next turn
      barge.current = false
      cutReply.current = reply // to filter any echo of her last words
      cutAt.current = Date.now()
      setMode('listening')
      return
    }
    if (barge.current) {
      barge.current = false
      speechRef.current?.cancel()
    }
    setMode('idle')
    if (hangUp.current) {
      hangUp.current = false
      setMicOn(false)
      speechRef.current?.cancel()
      speechRef.current?.close?.()
      setMessages((m) => [...m, { id: `n${Date.now()}`, role: 'note', text: 'Call ended' }].slice(-40))
      setNotice('Call ended · tap the mic to talk again')
      return
    }
    if (micOnRef.current) setTimeout(() => listenRef.current(), 150)
  }, [setMicOn, setMode])

  // Speak with the browser's own voice (fallback when the recorded voice isn't available)
  const speakLocally = useCallback(
    (answer, said = answer, lang) => {
      setMode('speaking')
      const total = speak(said, { voice: voiceRef.current, onEnd: finish, lang })
      showCaption(answer, total, said)
    },
    [finish, setMode, showCaption, speak]
  )

  const addNotes = useCallback((lines) => {
    if (!lines.length) return
    setMessages((m) => [...m, ...lines.map((n, i) => ({ id: `n${Date.now()}-${i}-${Math.random()}`, role: 'note', text: n }))].slice(-40))
  }, [])

  // Clear chat: the transcript goes; the model no longer sees those turns either
  const clearChat = useCallback(() => {
    clearTimers()
    setRevealId(null)
    setShownWords(Infinity)
    setMessages([])
  }, [])

  // Signed in with Google: what she made on this device before goes to her Google Calendar
  const googleOn = Boolean(data.google?.profile?.calendar && data.google.loaded)
  useEffect(() => {
    if (!googleOn) return
    moveToGoogle(userRef.current?.email, { withReminders: data.google.fresh }).then((notes) => {
      settleSignIn()
      addNotes(notes)
    })
  }, [googleOn, addNotes])

  // Send the draft on screen (from the Send button, or when she says "send it")
  const sendDraft = useCallback(async () => {
    const d = draftRef.current
    if (!d || d.status === 'sending') return
    if (!d.to) {
      setDraft({ ...d, error: 'Type the address in the To field' })
      return
    }
    setDraft({ ...d, status: 'sending', error: '' })
    try {
      await sendEmail({ to: d.to, subject: d.subject, body: d.body })
      setDraft(null)
      addNotes([`Email sent · ${d.to} · ${d.subject}`])
    } catch (err) {
      setDraft((cur) => (cur ? { ...cur, status: 'draft', error: err.message } : cur))
      addNotes([`Email not sent · ${err.message}`])
    }
  }, [addNotes, setDraft])

  // Call-control actions (the dashboard ones are applied by applyActions)
  const applyCallActions = useCallback(
    (actions = []) => {
      const lines = []
      for (const { name, input: i = {} } of actions) {
        if (name === 'voice_settings') {
          if (typeof i.textOnly === 'boolean') {
            setVoiceOn(!i.textOnly)
            lines.push(i.textOnly ? 'Text only · answers on screen' : 'Voice on')
          }
        } else if (name === 'quiet_mode') {
          setQuietUntil(i.minutes ? Date.now() + i.minutes * 60_000 : Infinity)
          lines.push(`Quiet mode${i.minutes ? ` · ${i.minutes} min` : ''} · say “Pamina” to wake me`)
        } else if (name === 'set_timer') {
          setCountdowns((c) => [...c, { id: String(Date.now() + Math.random()), label: i.label, endsAt: Date.now() + i.seconds * 1000 }])
          lines.push(`Timer · ${i.label}, ${mmss(i.seconds * 1000)}`)
        } else if (name === 'draft_email') {
          const fields = Object.fromEntries(Object.entries(i).filter(([, v]) => v !== undefined && v !== null && v !== ''))
          // An email for somebody else whose address isn't known yet never keeps the address of the draft before it
          setDraft((cur) => {
            const other = fields.toName && !fields.to && (cur?.toName ? fields.toName.toLowerCase() !== cur.toName.toLowerCase() : Boolean(fields.body))
            const { to: _to, ...kept } = cur ?? {}
            return { ...(other ? kept : (cur ?? {})), ...fields, status: 'draft', error: '' }
          })
        } else if (name === 'send_email') {
          sendDraft()
        } else if (name === 'discard_email') {
          setDraft(null)
          lines.push('Email draft discarded')
        } else if (name === 'end_conversation') {
          hangUp.current = true
        }
      }
      addNotes(lines)
    },
    [addNotes, sendDraft, setDraft, setQuietUntil, setVoiceOn]
  )

  // Act on the assistant's answer: apply its changes and say it
  const answer = useCallback(
    async (res, controller) => {
      if (res.commit) {
        // Only now, with the answer about to be said, does the server write what it implies (her Google Calendar,
        // emails and texts): an answer she talked over was dropped before this and left nothing behind
        try {
          const done = await commitAnswer({ commit: res.commit, reply: res.reply, actions: res.actions, eventIds: res.eventIds })
          res = { ...res, actions: done.actions, ...(done.reply ? { reply: done.reply, say: undefined, audio: null } : {}) }
        } catch (err) {
          if (controller.signal.aborted) return
          const es = res.lang === 'es'
          setNotice(err?.gone ? 'Connection problem · nothing was changed' : 'Connection problem · check if it was saved')
          speakLocally(
            err?.gone
              ? es ? 'Tardé demasiado y no se guardó nada. Por favor, dilo otra vez.' : 'That took too long, so nothing was saved. Please say that again.'
              : es ? 'No pude conectarme. Puede que no se haya guardado: revísalo, por favor.' : "I couldn't connect. It may not have been saved: please check."
          )
          return
        }
      }
      const notes = applyActions(res.actions, res.refs, dataRef.current)
      addNotes(notes)
      applyCallActions(res.actions)
      // Her voice: the MP3 the server made, or (when it was asked for text only) played as it is generated
      const muted = res.actions?.some((a) => a.name === 'voice_settings' && a.input?.textOnly) // "text only" asked just now
      // An email address is written on screen (ana@empresa.ec) and said word by word ("ana arroba empresa punto e c")
      const said = res.say || res.reply
      if (res.lang) lastLang.current = res.lang
      if (controller.signal.aborted) return // she asked something else meanwhile: done, but not said over her
      if (voiceRef.current && !muted) {
        let duration = 0
        try {
          setMode('speaking')
          duration = res.audio ? await playAudio(res.audio, { onEnd: finish }) : await playReply(said, res.lang, { onEnd: finish })
        } catch (err) {
          // Cut off before the first sound (she tapped the orb): nothing is said again in another voice
          if (!controller.signal.aborted && err?.name !== 'Stopped') speakLocally(res.reply, said, res.lang) // her voice couldn't play
          return
        }
        if (!controller.signal.aborted) showCaption(res.reply, duration, said)
      } else {
        speakLocally(res.reply, said, res.lang)
      }
    },
    [addNotes, applyCallActions, finish, playAudio, playReply, setMode, setNotice, showCaption, speakLocally]
  )

  // The answer is in. It only counts if she has stayed quiet: if she went on talking after a pause, what
  // she added is on its way (onFinal sends the whole sentence again) and this answer to half of it is dropped.
  const commit = useCallback(() => {
    const p = pending.current
    if (!p || (!p.res && !p.err)) return
    clearTimeout(p.timer)
    const again = (ms) => (p.timer = setTimeout(() => commitRef.current(), ms))
    const sp = speechRef.current
    if (p.continuing) {
      // She went on talking: onFinal decides once she stops. Unless what she seemed to add came to nothing
      if (Date.now() - p.heardAt < CONTINUE_STALL_MS) return again(300)
      p.continuing = false
      setMode('thinking')
    }
    if (micOnRef.current && sp?.keepsTurn && sp.voiceAgo) {
      if (Date.now() < p.commitAt) return again(Math.min(150, p.commitAt - Date.now()))
      // A voice just now, but no words yet: give speech recognition a moment to tell
      if (sp.voiceAgo() < VOICE_HOLD_MS && Date.now() - (p.heldSince ??= Date.now()) < HOLD_MAX_MS) return again(100)
    }
    pending.current = null
    sp?.cancel()
    if (p.err) {
      // Nothing was saved: say so plainly instead of answering something else
      setNotice('Connection problem · nothing was changed')
      const es = isSpanish(p.text, 1) || (lastLang.current === 'es' && !/\b(the|is|what|my|to|for|and|you|please)\b/i.test(p.text))
      speakLocally(es ? 'No pude conectarme y no se guardó nada. Por favor, dilo otra vez.' : "I couldn't connect, so nothing was saved. Please say that again.")
      return
    }
    answer(p.res, p.controller)
  }, [answer, setMode, speakLocally])
  commitRef.current = commit

  const respond = useCallback(
    async (said, { quietFor = 0, continues = false } = {}) => {
      // Her names as she writes them: speech recognition mishears names it never heard ("Elixona" → "Helixona")
      const text = tidy(fixNames(said, (dataRef.current.names ?? []).filter((n) => !n.includes('@'))))
      diagNote('said', { said, text, quietFor, continues })
      request.current?.abort()
      clearTimeout(pending.current?.timer)
      const controller = new AbortController()
      request.current = controller
      clearTimers()
      stopSpeaking()
      if (voiceRef.current) warmVoice() // her voice connects while the answer is on its way
      barge.current = false
      // Keep listening while the answer is on its way: what she adds after a pause belongs to this same sentence
      const sp = speechRef.current
      if (micOnRef.current && sp?.keepsTurn && sp.voiceAgo) sp.start()
      else sp?.cancel()
      setShownWords(Infinity) // finish revealing any earlier answer
      setNotice('')
      setMode('thinking')
      // Recent turns go to the model as conversation, so "At 1 PM" answers its last question
      // Only this call: a finished call ("bye") would teach the model to just chat back
      // (when she is continuing her sentence, its first half is replaced by the whole of it)
      const half = continues ? messagesRef.current.findLastIndex((m) => m.role === 'user') : -1
      const all = messagesRef.current.filter((_, i) => i !== half)
      const ended = all.findLastIndex((m) => m.role === 'note' && m.text === 'Call ended')
      const history = all
        .slice(ended + 1)
        .filter((m) => m.role !== 'note')
        .slice(-12) // an email address can be dictated over several messages
        .map((m) => ({ role: m.role, text: (m.said ?? m.text).slice(0, 600) })) // her replies as she said them
      setMessages((m) => [...(continues ? m.filter((x) => x !== messagesRef.current[half]) : m), { id: 'u' + Date.now(), role: 'user', text }].slice(-40))
      const t = new Date()
      const fallback = replyFor(text, t, dataRef.current)
      const ctx = buildContext(t, { ...dataRef.current, me: dataRef.current.myEmail || userRef.current?.email })
      const p = {
        text,
        controller,
        res: null,
        err: null,
        continuing: false,
        commitAt: Date.now() - quietFor + (incomplete(text) ? COMMIT_INCOMPLETE_MS : COMMIT_MS),
      }
      pending.current = p

      try {
        // Signed in with Google: the Google event behind each [e1] ref, so the server changes that one
        const eventIds = dataRef.current.google?.profile?.calendar ? Object.fromEntries(Object.entries(ctx.refs).filter(([ref]) => ref[0] === 'e')) : undefined
        const res = await askAssistant({
          message: text.slice(0, 2000),
          context: (draftContext(draftRef.current) + ctx.text).slice(0, 24900),
          history,
          fallback,
          eventIds,
          // With her voice already connected the reply comes as text and plays as it is generated
          speak: voiceRef.current && !voiceReady(),
          signal: controller.signal,
        })
        if (controller.signal.aborted || pending.current !== p) return
        p.res = { ...res, refs: ctx.refs, eventIds }
      } catch (err) {
        if (controller.signal.aborted || err?.name === 'AbortError' || pending.current !== p) return
        p.err = err
      }
      commitRef.current()
    },
    [setMode, stopSpeaking, voiceReady, warmVoice]
  )

  // Hands-free conversation: while the mic is on it stays open (listen → answer → listen),
  // and it keeps listening while she speaks so you can interrupt her.

  // Cut her off: stop the voice and keep the part of the answer she already said
  const interrupt = useCallback(() => {
    const { id, text, said, shown } = speaking.current
    cutReply.current = said
    cutAt.current = Date.now()
    clearTimers()
    stopSpeaking()
    if (id) {
      const heard = text.split(' ').slice(0, Math.max(shown, 1)).join(' ')
      setMessages((m) => m.map((x) => (x.id === id ? { id: x.id, role: x.role, text: heard + '…' } : x)))
    }
    setRevealId(null)
    setShownWords(Infinity)
    speaking.current = { id: null, text: '', said: '', shown: 0 }
    barge.current = false
    setMode('listening') // the same recognizer turn carries on with what you're saying
  }, [setMode, stopSpeaking])

  const [engine, setEngine] = useState('aws') // 'aws' = AssemblyAI (English + Spanish), 'web' = browser (English)
  const engineRef = useRef(engine)
  const speechHandlers = {
    // Names she keeps on the Dashboard: the recognizer is told to expect them
    terms: () => dataRef.current.names ?? [],
    onLevel: (rms) => {
      if (modeRef.current === 'listening') levelRef.current = Math.min(1, 0.18 + Math.pow(rms * 9, 0.8))
    },
    onError: (code) => {
      if (code === 'transcribe-unavailable' && engineRef.current === 'aws') {
        // Keep the call going with the browser's own recognizer
        engineRef.current = 'web'
        setEngine('web')
        speechRef.current?.close?.()
        setNotice('Using the browser’s speech recognition (English only)')
        if (micOnRef.current && modeRef.current === 'listening') setTimeout(() => listenRef.current(), 100)
        return
      }
      barge.current = false
      setMicOn(false)
      setNotice(
        code === 'service-not-allowed'
          ? 'Turn on Dictation in Settings › General › Keyboard'
          : 'Allow the microphone for this site in Settings › Safari'
      )
    },
    onPartial: (heard, alt = '', raw = '', level = {}) => {
      // She went on talking while the answer was on its way: hold it, she isn't done
      const p = pending.current
      if (p && (modeRef.current === 'thinking' || modeRef.current === 'listening') && worthAnswering(heard)) {
        p.heardAt = Date.now()
        if (!p.continuing) {
          p.continuing = true
          setMode('listening')
        }
        return
      }
      if (!barge.current || modeRef.current !== 'speaking') return
      if (quietRef.current && !WAKE.test(heard)) return // in quiet mode only her name interrupts
      const reply = speaking.current.said
      // "Stop" / "Para" counts in whichever language heard it (unless it is a word she is saying herself)
      const stopWord = [heard, alt, ...raw.split(/(?<=[.!?])\s+/)].some((x) => STOP.test(x.trim()) && !ownWords(x, reply))
      if (stopWord || cutsIn(heard, reply, level)) interrupt()
    },
    onFinal: (heard, other = '', meta = {}) => {
      stopMic()
      const p = pending.current
      if (p) {
        // What she said while the answer to the first part was on its way
        const more = heard && worthAnswering(heard) ? heard.trim() : ''
        if (STOP.test(more) || STOP.test(other.trim())) {
          // "Stop" / "Para": forget the question
          request.current?.abort()
          clearTimeout(p.timer)
          pending.current = null
          setMode('idle')
          if (micOnRef.current) listenRef.current()
          return
        }
        if (more) return void respond(`${p.text} ${more}`, { ...meta, continues: true })
        // Nothing after all (a noise): the answer stands
        p.continuing = false
        if (micOnRef.current) speechRef.current?.start()
        setMode('thinking')
        commitRef.current()
        return
      }
      const wasBarge = barge.current
      barge.current = false
      // Her own voice can only come back through the mic while she speaks or right after: what you start
      // saying later is all yours, even if it begins with words she used ("Mañana a las…")
      const echoable = !meta.heardAt || meta.heardAt < cutAt.current + ECHO_TAIL_MS
      const reply = speaking.current.said || (echoable ? cutReply.current : '')
      cutReply.current = ''
      if (wasBarge && modeRef.current === 'speaking') {
        // The recognizer timed out while she was still talking
        const yours = stripEcho(heard, reply)
        if (heard && !ownWords(heard, reply) && (cutsIn(heard, reply, meta) || STOP.test(yours.trim()))) {
          interrupt()
          if (!STOP.test(yours.trim())) respond(yours, meta)
          else listenRef.current()
        } else if (micOnRef.current) {
          setTimeout(() => startBargeRef.current(), 150)
        }
        return
      }
      const stripped = reply ? stripEcho(heard, reply) : heard
      // Her quick answer with a word of the question ("¿Lo confirmo?" "Confirmo") is no echo: said after the
      // assistant finished, and as loud as her own voice
      const answered = reply && !speaking.current.said && !worthAnswering(stripped) && meta.loud && meta.heardAt > cutAt.current + 400
      const text = answered ? heard : stripped
      if (quietRef.current) {
        if (text && WAKE.test(text)) {
          setQuietUntil(null)
          addNotes(['Quiet mode off'])
          respond(text, meta)
        } else {
          setMode('idle')
          if (micOnRef.current) listenRef.current()
        }
        return
      }
      // A stop word heard by either language is just "stop" (English hears "para" as "Bye.", which would hang up)
      if (text && worthAnswering(text) && !STOP.test(text.trim()) && !STOP.test(other.trim())) {
        respond(text, meta)
        return
      }
      // Nothing (or just "stop") heard: stay open until the mic is muted
      setMode('idle')
      if (micOnRef.current) listenRef.current()
    },
  }
  const aws = useTranscribe(speechHandlers)
  const web = useSpeechInput(speechHandlers)
  const speech = engine === 'aws' && aws.supported ? aws : web
  speechRef.current = speech

  const listen = useCallback(() => {
    if (!micOnRef.current) return
    setMode('listening')
    if (!speech.supported) {
      // No speech recognition in this browser: demo the briefing instead
      setMicOn(false)
      respond(BRIEFING)
      return
    }
    if (!speech.start()) {
      setMicOn(false)
      setMode('idle')
      setNotice('Tap the mic to talk')
      return
    }
    // iOS can't share the mic between the browser recognizer and the level meter
    if (!speech.keepsTurn && !isIOS) startMic()
  }, [respond, setMicOn, setMode, speech, startMic])
  listenRef.current = listen

  // Listen while she speaks (no level meter: the orb is showing her voice)
  const startBarge = useCallback(() => {
    if (!micOnRef.current || !speech.supported || modeRef.current !== 'speaking') return
    if (echoProne && speech.deafen) return // can't tell her voice from yours here
    barge.current = speech.start({ barge: true })
  }, [speech])
  startBargeRef.current = startBarge

  const [askingAi, setAskingAi] = useState(false) // may what she says go to the AI services? (the phone app)
  const toggleMic = useCallback(() => {
    diagNote('tap-mic', { turningOn: !micOnRef.current, mode: modeRef.current })
    if (micOnRef.current) {
      setMicOn(false)
      barge.current = false
      speech.cancel()
      speech.close?.()
      stopMic()
      if (modeRef.current === 'listening') setMode('idle')
      // A connection problem had moved her to the browser's recognizer (English only): the next call tries hers again
      if (engineRef.current === 'web' && aws.supported) {
        engineRef.current = 'aws'
        setEngine('aws')
        setNotice('')
      }
      return
    }
    if (!aiAllowed()) return setAskingAi(true)
    unlockAudio() // inside the tap, so replies can play on iPhone
    if (voiceRef.current) warmVoice()
    const ready = speech.open?.() // the mic, also inside the tap
    setMicOn(true)
    if (modeRef.current === 'speaking') return void startBarge()
    if (modeRef.current !== 'idle') return
    // The phone takes a moment to open the mic: words said before it is open are lost, so it shows
    // "listening" only once it really is
    setNotice('Starting the microphone…')
    Promise.resolve(ready).then((ok) => {
      if (ok === false || !micOnRef.current) return // blocked: onError says why
      setNotice('')
      if (modeRef.current === 'idle') listen()
    })
  }, [aws.supported, listen, setMicOn, setMode, speech, startBarge, stopMic, unlockAudio, warmVoice])

  // Tap the orb while she speaks to cut her off and talk
  const tapOrb = useCallback(() => {
    if (modeRef.current !== 'speaking') return
    unlockAudio()
    speech.open?.()
    speech.cancel()
    interrupt()
    if (!micOnRef.current) setMicOn(true)
    listen()
  }, [interrupt, listen, setMicOn, speech, unlockAudio])

  const toggleSpeaker = useCallback(() => {
    const on = voiceRef.current
    if (on) {
      stopSpeaking()
      if (modeRef.current === 'speaking') finish() // the caption still completes
    }
    setVoiceOn(!on)
  }, [finish, setVoiceOn, stopSpeaking])

  // Something to say out loud without asking the model (timers, reminders)
  const announce = useCallback(
    (line, spoken, lang) => {
      addNotes([line])
      navigator.vibrate?.([200, 100, 200])
      if (voiceRef.current && aiAllowed() && (modeRef.current === 'idle' || modeRef.current === 'listening')) {
        speak(spoken, { voice: true, lang })
      }
    },
    [addNotes, speak]
  )

  // Timers: tick every second while any is running, and ring when one ends
  useEffect(() => {
    if (!countdowns.length) return
    const id = setInterval(() => {
      const t = Date.now()
      setTick(t)
      const done = countdowns.filter((c) => c.endsAt <= t)
      if (done.length) {
        setCountdowns((c) => c.filter((x) => x.endsAt > t))
        done.forEach((c) => announce(`Timer done · ${c.label}`, `Your ${c.label === 'Timer' ? '' : c.label + ' '}timer is done.`, 'en'))
      }
    }, 1000)
    return () => clearInterval(id)
  }, [announce, countdowns])

  // Reminders: say them when their time comes (while the app is open)
  useEffect(() => {
    const check = () => {
      let alerted
      try {
        alerted = new Set(JSON.parse(localStorage.getItem(ALERTED_KEY) ?? '[]'))
      } catch {
        alerted = new Set()
      }
      const t = Date.now()
      for (const r of dataRef.current.reminders ?? []) {
        const at = fromInputs(r.date, r.time).getTime()
        const key = isRepeat(r.repeat) ? `${r.id}:${r.date}` : r.id // one that repeats rings again each time
        if (at <= t && at > t - 5 * 60_000 && !alerted.has(key)) {
          alerted.add(key)
          // Said in the language it was written in; a title that doesn't tell ("Ana", "Gym") follows the conversation
          const es = isSpanish(r.title, 1) || (lastLang.current === 'es' && !/\b(the|call|meeting|pay|with|to|for|at|my|buy|send|check)\b/i.test(r.title))
          announce(`Reminder · ${r.title}`, `${es ? 'Recordatorio' : 'Reminder'}: ${r.title}.`, es ? 'es' : 'en')
        }
        // ...and once its time has come it moves on to the next one
        if (isRepeat(r.repeat) && at <= t) dataRef.current.updateReminder?.(r.id, { date: nextRepeat(r, new Date(t)) })
      }
      localStorage.setItem(ALERTED_KEY, JSON.stringify([...alerted].slice(-200)))
    }
    check()
    const id = setInterval(check, 15_000)
    return () => clearInterval(id)
  }, [announce])

  useEffect(() => {
    if (!quietUntil || quietUntil === Infinity) return
    const id = setInterval(() => setTick(Date.now()), 1000)
    return () => clearInterval(id)
  }, [quietUntil])

  // Quiet mode ends by itself when its time is up
  useEffect(() => {
    if (!quietUntil || quietUntil === Infinity) return
    const id = setTimeout(() => {
      setQuietUntil(null)
      addNotes(['Quiet mode ended'])
    }, Math.max(0, quietUntil - Date.now()))
    return () => clearTimeout(id)
  }, [addNotes, quietUntil, setQuietUntil])

  // [Space] turns the mic on/off (ignored while typing in a field)
  useEffect(() => {
    const down = (e) => {
      if (!activeRef.current || e.code !== 'Space' || e.repeat || isTyping(document.activeElement)) return
      e.preventDefault()
      toggleMic()
    }
    window.addEventListener('keydown', down)
    return () => window.removeEventListener('keydown', down)
  }, [toggleMic])

  useEffect(
    () => () => {
      micOnRef.current = false
      request.current?.abort()
      clearTimeout(pending.current?.timer)
    },
    []
  )

  const listening = mode === 'listening'

  useEffect(() => {
    transcriptEnd.current?.scrollIntoView({ block: 'end' })
  }, [messages.length, shownWords, speech.interim, Boolean(draft)])
  const statusText = quietUntil
    ? `Quiet${quietUntil !== Infinity ? ` for ${mmss(quietUntil - tick)}` : ''} · say “Pamina” to wake me`
    : listening
    ? 'Listening…'
    : mode === 'thinking'
      ? 'Thinking…'
      : mode === 'speaking'
        ? micOn && !(echoProne && engine === 'aws')
          ? 'Talk or tap the orb to interrupt'
          : 'Tap the orb to interrupt'
      : notice || (micOn ? '' : 'Tap the mic to talk')

  // Fills exactly the space under the top bar: no scrolling on this page
  return (
    <section className="mx-auto flex h-[calc(100dvh-4rem-1px-env(safe-area-inset-top))] max-w-xl flex-col items-center justify-between overflow-hidden px-6 pt-[clamp(1rem,4dvh,2.5rem)] pb-[max(clamp(0.75rem,3dvh,2rem),calc(env(safe-area-inset-bottom)+0.5rem))]">
      <AiConsent
        open={askingAi}
        onClose={() => setAskingAi(false)}
        onAllow={() => {
          allowAi()
          setAskingAi(false)
          toggleMic()
        }}
      />
      {/* Greeting */}
      <div className="text-center">
        <h1 className="text-[clamp(1.6rem,4.5dvh,2.5rem)] font-semibold tracking-tight text-fg">
          {greeting(now)}
          {name && (
            <>
              ,{' '}
              <span className="bg-gradient-to-r from-fg via-sky-400 to-cyan-500 bg-clip-text text-transparent">{name}</span>
            </>
          )}
        </h1>
      </div>

      {/* Orb: fills the space the transcript leaves, never past the greeting */}
      <div className="flex min-h-[7rem] w-full flex-1 items-center justify-center py-[clamp(0.5rem,2dvh,1.5rem)] [container-type:size]">
        <button
          type="button"
          onClick={tapOrb}
          disabled={mode !== 'speaking'}
          aria-label="Interrupt the assistant"
          title={mode === 'speaking' ? 'Tap to interrupt' : undefined}
          className="rounded-full disabled:cursor-default"
        >
          <Orb mode={mode === 'thinking' ? 'listening' : mode} levelRef={levelRef} size="fluid" />
        </button>
      </div>

      {/* Live transcript: what you say and what the assistant answers */}
      {(messages.length > 0 || draft || (listening && speech.interim)) && (
        <div
          aria-live="polite"
          className="w-full max-h-[42%] shrink-0 overflow-y-auto overscroll-contain [mask-image:linear-gradient(to_bottom,transparent,black_1.25rem)]"
        >
          <ul className="flex flex-col gap-2 pt-5 pb-1">
            {messages.map((m) =>
              m.role === 'note' ? (
                <li key={m.id} className="flex justify-center">
                  <span className="flex items-center gap-1.5 rounded-full border border-cyan-400/30 bg-cyan-400/10 px-3 py-1 text-[13px] text-accent">
                    <CheckIcon width={13} height={13} strokeWidth={2.5} />
                    {m.text}
                  </span>
                </li>
              ) : (
              <li key={m.id} className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                <p
                  className={`max-w-[85%] rounded-2xl px-3.5 py-2 text-[15px] leading-snug ${
                    m.role === 'user'
                      ? 'rounded-br-md bg-cyan-400/15 text-fg'
                      : 'rounded-bl-md border border-fg/[0.07] bg-card text-tone-100'
                  }`}
                >
                  {m.id === revealId && shownWords !== Infinity ? (
                    <>
                      {m.text
                        .split(' ')
                        .slice(0, shownWords)
                        .map((w, i) => (
                          <span key={i} className="word-in">
                            {w}{' '}
                          </span>
                        ))}
                      <span className="ml-0.5 inline-block h-4 w-0.5 animate-pulse bg-cyan-400 align-middle" />
                    </>
                  ) : (
                    m.text
                  )}
                </p>
              </li>
              )
            )}
            {draft && (
              <li>
                <EmailDraft
                  draft={draft}
                  onChange={(patch) => setDraft((cur) => ({ ...cur, ...patch }))}
                  onSend={sendDraft}
                  onDiscard={() => setDraft(null)}
                />
              </li>
            )}
            {listening && speech.interim && (
              <li className="flex justify-end">
                <p className="max-w-[85%] rounded-2xl rounded-br-md border border-dashed border-cyan-400/40 px-3.5 py-2 text-[15px] leading-snug text-tone-300">
                  {speech.interim}
                </p>
              </li>
            )}
            <li ref={transcriptEnd} aria-hidden />
          </ul>
        </div>
      )}

      {/* Running timers */}
      {countdowns.length > 0 && (
        <ul className="mt-1 flex flex-wrap justify-center gap-2">
          {countdowns.map((c) => (
            <li
              key={c.id}
              className="flex items-center gap-2 rounded-full border border-fg/10 bg-card px-3 py-1 text-sm tabular-nums text-tone-200 shadow-card"
            >
              {c.label} · {mmss(c.endsAt - tick)}
              <button
                type="button"
                onClick={() => setCountdowns((x) => x.filter((y) => y.id !== c.id))}
                aria-label={`Cancel ${c.label} timer`}
                className="text-tone-500 hover:text-fg"
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}

      {/* Status */}
      <p className="flex h-8 shrink-0 items-center justify-center text-base font-medium text-tone-500">
        {statusText && (
          <span className="flex items-center gap-2">
            <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${mode === 'idle' ? 'bg-tone-500' : 'status-dot bg-cyan-400'}`} />
            {statusText}
          </span>
        )}
      </p>

      {diagOn() && (
        <button type="button" onClick={downloadDiag} className="shrink-0 text-xs text-tone-400 underline">
          Descargar diagnóstico de voz
        </button>
      )}

      {/* Controls: mic on/off in the middle, speaker on/off bottom right */}
      <div className="mt-1 flex w-full shrink-0 flex-col items-center">
        <button
          type="button"
          onClick={toggleMic}
          aria-pressed={micOn}
          aria-label={micOn ? 'Mute microphone' : 'Unmute microphone'}
          title={micOn ? 'Mic on · tap to mute' : 'Mic off · tap to talk'}
          className={`flex h-16 w-16 items-center justify-center rounded-full border transition-ui duration-200 active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-cyan-400 ${
            micOn
              ? listening
                ? 'border-cyan-300 bg-cyan-400 text-ink-950 shadow-[0_0_30px_rgba(34,211,238,0.6)]'
                : 'border-cyan-300 bg-cyan-400 text-ink-950 shadow-card'
              : 'border-rose-400/50 bg-rose-500/10 text-rose-500 shadow-card hover:border-rose-400'
          }`}
        >
          {micOn ? <MicIcon width={24} height={24} /> : <MicOffIcon width={24} height={24} />}
        </button>
        <span className={`mt-1.5 text-xs font-semibold uppercase tracking-wide ${micOn ? 'text-accent' : 'text-rose-500'}`}>{micOn ? 'Mic on' : 'Mic off'}</span>

        <div className="mt-2 flex w-full items-center justify-between">
          {/* Clear the conversation on screen (what she saved stays: reminders, events, tasks) */}
          <button
            type="button"
            onClick={clearChat}
            disabled={!messages.length}
            aria-label="Clear chat"
            className={`h-12 rounded-full border border-fg/10 bg-card px-4 text-sm font-medium text-tone-300 shadow-card transition-ui active:scale-95 hover:text-fg ${messages.length ? '' : 'invisible'}`}
          >
            Clear chat
          </button>
          <button
            type="button"
            onClick={toggleSpeaker}
            aria-pressed={voiceOn}
            aria-label={voiceOn ? 'Turn speaker off' : 'Turn speaker on'}
            title={voiceOn ? 'Speaker on' : 'Speaker off'}
            className={`flex h-12 w-12 items-center justify-center rounded-full border shadow-card transition-ui active:scale-95 ${
              voiceOn ? 'border-fg/10 bg-card text-fg' : 'border-fg/10 bg-card text-tone-500'
            }`}
          >
            {voiceOn ? <SpeakerIcon width={20} height={20} /> : <SpeakerOffIcon width={20} height={20} />}
          </button>
        </div>
      </div>
    </section>
  )
}
