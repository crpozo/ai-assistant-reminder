// End-to-end voice test: plays each test recording into the real app as the microphone
// (Chromium fake capture device), and records what the app streamed, what speech recognition
// returned in each language, what was sent to the assistant, what it answered and what was saved.
//
//   node voice-lab/e2e.mjs --dist <built app> --api <API URL> --out <folder> [--video] [case ids…]
//
// The app must be served from http://localhost:5173 (the origin the API accepts besides the live site).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { audioOf, decode } from './wire.mjs'
import { evaluate, wer } from './score.mjs'
import { serve } from './serve.mjs'

const { chromium } = createRequire(import.meta.url)('playwright')
const here = dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`)
  if (i < 0) return fallback
  const v = args[i + 1]
  args.splice(i, 2)
  return v
}
const flag = (name) => {
  const i = args.indexOf(`--${name}`)
  if (i >= 0) args.splice(i, 1)
  return i >= 0
}
const dist = resolve(opt('dist', join(here, '..', 'dist')))
const api = opt('api', 'http://localhost:8787')
const out = resolve(opt('out', join(here, 'out', 'run')))
const parallel = Number(opt('parallel', 1))
const tz = opt('tz', 'America/New_York')
const video = flag('video')
// How early speech recognition commits to a word (high | medium | low): asked of the server instead of its own setting
const stability = opt('stability', '')
const mock = flag('mock')
const cases = JSON.parse(readFileSync(join(here, 'cases.json'), 'utf8')).filter((c) => !args.length || args.includes(c.id))
const audio = JSON.parse(readFileSync(join(here, 'out', 'audio.json'), 'utf8'))
mkdirSync(out, { recursive: true })

const port = Number(opt('port', 5173))
const web = await serve(dist, api, port)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const rmsOf = (pcm) => {
  const x = new Int16Array(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + (pcm.length & ~1)))
  let sq = 0
  for (const v of x) sq += (v / 32768) ** 2
  return Math.sqrt(sq / Math.max(1, x.length))
}

async function runCase(c) {
  const wav = join(here, 'out', 'wav', `${c.id}.wav`)
  const info = audio[c.id]
  const log = [] // everything that happened, with wall-clock times
  const mark = (type, data = {}) => log.push({ t: Date.now(), type, ...data })
  const browser = await chromium.launch({
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${wav}%noloop`, '--autoplay-policy=no-user-gesture-required'],
  })
  const context = await browser.newContext({
    viewport: { width: 430, height: 860 },
    timezoneId: tz,
    locale: 'en-US',
    permissions: ['microphone'],
    ...(video ? { recordVideo: { dir: join(out, 'video', c.id), size: { width: 430, height: 860 } } } : {}),
  })
  const page = await context.newPage()
  const t0 = Date.now() // the video starts about here
  if (mock) await fetch(`${api}/case?id=${c.id}`)
  page.on('console', (m) => /Transcribe|error/i.test(m.text()) && mark('console', { text: m.text().slice(0, 300) }))
  page.on('pageerror', (e) => mark('pageerror', { text: String(e).slice(0, 300) }))
  await page.exposeBinding('__lab', (_, ev) => mark(ev.type, ev))
  if (stability) {
    await page.route(/\/listen$/, (route) => {
      const req = route.request()
      if (req.method() !== 'POST') return route.continue()
      return route.continue({ postData: JSON.stringify({ ...JSON.parse(req.postData() || '{}'), stability }) })
    })
  }
  await page.addInitScript(() => {
    const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    navigator.mediaDevices.getUserMedia = async (c) => {
      const s = await real(c)
      window.__lab({ type: 'mic-open' })
      return s
    }
    // When sound really starts playing (her voice: the whole reply, or each piece as it streams in)
    const startSound = AudioBufferSourceNode.prototype.start
    AudioBufferSourceNode.prototype.start = function (...a) {
      if (this.buffer?.length > 1000) window.__lab({ type: 'sound', ms: Math.round(this.buffer.duration * 1000) })
      return startSound.apply(this, a)
    }
    // What is on screen, every 100 ms, reported when it changes
    let last = ''
    setInterval(() => {
      const text = (el) => el.textContent.replace(/\s+/g, ' ').trim()
      const messages = [...document.querySelectorAll('[aria-live] ul > li')].flatMap((li) => {
        const p = li.querySelector(':scope > p, :scope > span')
        if (!p) return []
        const role = li.className.includes('justify-center') ? 'note' : li.className.includes('justify-end') ? (p.className.includes('border-dashed') ? 'interim' : 'user') : 'assistant'
        return [{ role, text: text(p) }]
      })
      const status = text(document.querySelector('section > p.h-7, section > p.h-8') ?? document.createElement('p'))
      const snap = JSON.stringify({ status, messages })
      if (snap !== last) (last = snap), window.__lab({ type: 'screen', status, messages })
    }, 100)
  })

  // Speech recognition streams: the audio the app sent and the results that came back, per language
  const streams = []
  page.on('websocket', (ws) => {
    const lang = /language-code=([\w-]+)|lang=([\w-]+)/.exec(ws.url())?.slice(1).find(Boolean) ?? (/assemblyai/.test(ws.url()) ? "live" : "auto")
    const s = { lang, opened: Date.now(), sent: [], results: [], closed: null }
    streams.push(s)
    mark('stream-open', { lang })
    ws.on('framesent', (f) => {
      const pcm = audioOf(f.payload)
      s.sent.push({ t: Date.now(), bytes: pcm.length, rms: pcm.length ? +rmsOf(pcm).toFixed(4) : 0, pcm })
    })
    ws.on('framereceived', (f) => {
      const m = decode(f.payload)
      if (m.type === 'exception') return mark('stream-error', { lang, name: m.name, message: m.body?.Message })
      for (const r of m.body?.Transcript?.Results ?? []) {
        const alt = r.Alternatives?.[0]
        s.results.push({
          t: Date.now(), id: r.ResultId, partial: r.IsPartial, start: r.StartTime, end: r.EndTime, text: alt?.Transcript ?? '', lang: r.LanguageCode,
          items: (alt?.Items ?? []).map((i) => ({ w: i.Content, p: i.Type === 'punctuation' ? 1 : 0, s: i.StartTime, e: i.EndTime, c: i.Confidence, st: i.Stable })),
        })
      }
    })
    ws.on('close', () => ((s.closed = Date.now()), mark('stream-close', { lang })))
  })

  // The assistant: what the app asked and what came back
  const chats = []
  page.on('request', (r) => {
    if (r.method() !== 'POST' || !r.url().endsWith('/chat')) return
    let body = {}
    try { body = r.postDataJSON() ?? {} } catch { /* not JSON */ }
    const chat = { sent: Date.now(), message: body.message, history: body.history, context: body.context }
    chats.push(chat)
    mark('chat-request', { message: body.message })
    r.response().then(async (res) => {
      chat.status = res?.status()
      chat.dropped = !res // the app gave up on this request (she kept talking)
      const j = await res?.json().catch(() => null)
      chat.received = Date.now()
      if (j) {
        Object.assign(chat, { reply: j.reply, actions: j.actions, model: j.model, source: j.source, ms: j.ms, lang: j.lang, note: j.note, audioBytes: j.audio ? Math.round(j.audio.length * 0.75) : 0 })
        if (j.audio && video) writeFileSync(join(out, 'video', c.id, `reply-${chats.indexOf(chat)}.mp3`), Buffer.from(j.audio, 'base64'))
      }
      mark('chat-response', { status: chat.status, reply: chat.reply, actions: chat.actions })
    }).catch(() => mark('chat-failed'))
  })

  await page.goto(`http://localhost:${port}/`, { waitUntil: 'networkidle' })
  await page.evaluate(() => localStorage.clear())
  // Reminders she already had (days counted from today on the app's clock)
  if (c.seed) {
    await page.evaluate((seed) => {
      const day = (n) => {
        const d = new Date()
        d.setDate(d.getDate() + n)
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
      }
      const reminders = (seed.reminders ?? []).map(({ day: n, ...r }) => ({ ...r, date: day(n) }))
      localStorage.setItem('ceo-assistant:data:pamina', JSON.stringify({ tasks: [], events: [], memories: [], names: [], ...seed, reminders }))
    }, c.seed)
  }
  await page.reload({ waitUntil: 'networkidle' })
  const pageNow = await page.evaluate(() => ({ iso: new Date().toISOString(), y: new Date().getFullYear(), m: new Date().getMonth() + 1, d: new Date().getDate(), wd: new Date().getDay(), hh: new Date().getHours(), mm: new Date().getMinutes() }))
  mark('tap-mic')
  await page.getByRole('button', { name: 'Unmute microphone' }).click()

  // Done when the recording has played and the app has been quietly listening (or idle) for 3 s
  const deadline = Date.now() + (info.seconds + 50) * 1000
  let quietSince = 0
  for (;;) {
    await sleep(200)
    const micOpen = log.find((e) => e.type === 'mic-open')?.t
    const screen = log.findLast((e) => e.type === 'screen')
    const played = micOpen && Date.now() > micOpen + info.seconds * 1000
    const busy = chats.some((x) => !x.received) || /Thinking|interrupt/.test(screen?.status ?? '') || screen?.messages.some((m) => m.role === 'interim')
    const lastChange = Math.max(...log.filter((e) => e.type === 'screen' || e.type.startsWith('chat')).map((e) => e.t), 0)
    if (played && !busy && Date.now() - lastChange > 3000) quietSince ||= Date.now()
    else quietSince = 0
    if (quietSince && Date.now() - quietSince > 500) break
    if (Date.now() > deadline) { mark('timeout'); break }
  }
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('ceo-assistant:data:pamina') ?? '{}'))
  const tEnd = Date.now()
  if (video) {
    // For the recording: end on the dashboard, where the saved reminders are listed
    await page.getByRole('button', { name: 'Mute microphone' }).click({ timeout: 2000 }).catch(() => {})
    await sleep(1200)
    await page.evaluate(() => (location.hash = '#/dashboard'))
    await page.getByRole('heading', { name: 'Reminders' }).last().scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => {})
    await sleep(3500)
  }
  const tVideoEnd = Date.now()
  await context.close()
  await browser.close()

  // ---------- what happened
  const micOpen = log.find((e) => e.type === 'mic-open')?.t
  const speechEnd = micOpen + info.speechTo * 1000 // when she stopped talking (the recording plays from the moment the mic opens)
  const speechStart = micOpen + info.speechFrom * 1000
  const lastScreen = log.findLast((e) => e.type === 'screen')
  const firstScreen = log.find((e) => e.type === 'screen')
  // What the app wrote down as said: her bubbles on screen at the end (a request the app replaced
  // because she kept talking is not a turn)
  const userTurns = lastScreen?.messages.filter((m) => m.role === 'user').map((m) => m.text) ?? []
  const heard = userTurns.join(' ')
  const shownReplies = lastScreen?.messages.filter((m) => m.role === 'assistant').map((m) => m.text) ?? []
  // Answered (spoke, or wrote an answer or a note) before she had finished talking
  const count = (e) => e.messages.filter((m) => m.role === 'assistant' || m.role === 'note').length
  const answeredEarly = log.some((e) => e.type === 'screen' && e.t < speechEnd - 400 && (/interrupt/.test(e.status) || count(e) > count(firstScreen)))
  // The answer to what she said: the first reply that starts after she finished
  // (when the app asked more than once because she went on talking, the one whose answer it used)
  const final = chats.findLast((x) => !x.dropped && x.reply && shownReplies.includes(x.reply) && x.sent >= speechEnd - 300) ?? chats.find((x) => x.sent >= speechEnd - 300) ?? null
  const spoke = final && log.find((e) => e.type === 'screen' && e.t >= final.received && /interrupt/.test(e.status))
  const perLang = Object.fromEntries(
    [...new Set(streams.map((s) => s.lang))].map((lang) => {
      const finals = new Map()
      const latest = new Map()
      for (const s of streams.filter((x) => x.lang === lang)) for (const r of s.results) (latest.set(`${s.opened}:${r.id}`, r), !r.partial && finals.set(`${s.opened}:${r.id}`, r))
      const words = [...latest.values()].flatMap((r) => r.items.filter((i) => !i.p))
      return [lang, { text: [...latest.values()].map((r) => r.text).join(' ').trim(), finalText: [...finals.values()].map((r) => r.text).join(' ').trim(), words: words.length, confidence: words.length ? +(words.reduce((a, i) => a + (i.c ?? 0), 0) / words.length).toFixed(3) : null }]
    })
  )
  // Audio that reached speech recognition, per stream: how much of the time she was talking is covered
  const coverage = streams.map((s) => {
    const first = s.sent.find((f) => f.bytes)?.t
    const seconds = s.sent.reduce((a, f) => a + f.bytes, 0) / 32000
    const voiced = s.sent.filter((f) => f.rms > 0.004).length / 10
    return { lang: s.lang, openedAfterMicMs: s.opened - micOpen, firstAudioAfterMicMs: first ? first - micOpen : null, seconds: +seconds.toFixed(1), voicedSeconds: +voiced.toFixed(1) }
  })
  // When each answer started playing (for the evidence video: reply-N.mp3 is the N-th request's voice)
  const spoken = chats.flatMap((x, i) => {
    const at = x.audioBytes && shownReplies.includes(x.reply) ? log.find((e) => e.type === 'screen' && e.t >= x.received && /interrupt/.test(e.status))?.t : null
    return at ? [{ file: `reply-${i}.mp3`, t: at - micOpen }] : []
  })
  const result = {
    id: c.id, group: c.group, said: c.said, expect: c.expect, spoken,
    heard, userTurns, turns: userTurns.length, requests: chats.length, requestsSent: chats.map((x) => x.message),
    cutMidSentence: c.turns > 1 ? null : answeredEarly,
    perLang, coverage,
    chats: chats.map(({ context, ...x }) => ({ ...x, sentAfterSpeechEndMs: x.sent - speechEnd, tookMs: x.received ? x.received - x.sent : null })),
    reminders: saved.reminders ?? [], tasks: saved.tasks ?? [], events: saved.events ?? [],
    notes: lastScreen?.messages.filter((m) => m.role === 'note').map((m) => m.text) ?? [],
    replies: shownReplies,
    latency: {
      // from the moment she stops talking…
      turnEndMs: final ? final.sent - speechEnd : null, // …until the app decides she is done and asks the assistant
      replyMs: final?.received ? final.received - speechEnd : null, // …until the answer arrives
      voiceMs: spoke ? spoke.t - speechEnd : null, // …until the answer starts playing
      soundMs: final?.received ? (log.find((e) => e.type === 'sound' && e.t >= final.received)?.t ?? NaN) - speechEnd || null : null, // …until her voice is really heard
      replyToSoundMs: final?.received ? (log.find((e) => e.type === 'sound' && e.t >= final.received)?.t ?? NaN) - final.received || null : null,
      model: final?.ms?.model ?? null, polly: final?.ms?.voice ?? null,
    },
    pageNow, speechMs: info.speechTo * 1000 - info.speechFrom * 1000,
    timeline: log.filter((e) => e.type !== 'screen' || true).map((e) => ({ ...e, t: e.t - micOpen })),
    timedOut: log.some((e) => e.type === 'timeout'), videoStart: t0 - micOpen, videoEnd: tVideoEnd - micOpen, ended: tEnd - micOpen,
  }
  result.wer = wer(c.said, heard)
  Object.assign(result, evaluate(c, result))
  // The audio exactly as the app sent it to speech recognition (first stream), to listen to or measure
  const s0 = streams.find((s) => s.sent.some((f) => f.bytes))
  if (s0) writeFileSync(join(out, `${c.id}.sent.pcm`), Buffer.concat(s0.sent.map((f) => f.pcm)))
  writeFileSync(join(out, `${c.id}.json`), JSON.stringify({ ...result, streams: streams.map((s) => ({ lang: s.lang, opened: s.opened - micOpen, closed: s.closed && s.closed - micOpen, sent: s.sent.map((f) => [f.t - micOpen, f.bytes, f.rms]), results: s.results.map((r) => ({ ...r, t: r.t - micOpen })) })) }, null, 1))
  delete result.timeline
  void speechStart
  return result
}

const results = []
const queue = [...cases]
await Promise.all(
  Array.from({ length: parallel }, async () => {
    for (let c; (c = queue.shift()); ) {
      let r
      try {
        r = await runCase(c)
      } catch (err) {
        r = { id: c.id, group: c.group, said: c.said, pass: false, why: `harness error: ${String(err).slice(0, 200)}`, heard: '', reminders: [], latency: {} }
      }
      results.push(r)
      console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.id.padEnd(16)} heard: ${JSON.stringify(r.heard)}  →  ${r.why ?? ''}  [turn ${r.latency?.turnEndMs ?? '-'} ms, voice ${r.latency?.voiceMs ?? '-'} ms]`)
    }
  })
)
results.sort((a, b) => cases.findIndex((c) => c.id === a.id) - cases.findIndex((c) => c.id === b.id))
writeFileSync(join(out, 'summary.json'), JSON.stringify(results, null, 1))
web.close()
