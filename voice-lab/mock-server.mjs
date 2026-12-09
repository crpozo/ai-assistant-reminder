// Local stand-in for the backend, to try the test harness without network access.
// NOT a speech recognizer: it "hears" the words of the case being played, spread over the time the
// voice is present, in the same wire format as Amazon Transcribe. Real results come from e2e.mjs
// against the real backend (see README).
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocketServer } from 'ws'
import { transcriptEvent, audioOf } from './wire.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const cases = JSON.parse(readFileSync(join(here, 'cases.json'), 'utf8'))
const PORT = Number(process.env.MOCK_PORT ?? 8787)
let current = cases[0]
const replyAudio = readFileSync(join(here, 'audio', 'es_list.mp3')).toString('base64')

const server = createServer((req, res) => {
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
  if (req.method === 'OPTIONS') return res.writeHead(204, cors).end()
  let body = ''
  req.on('data', (c) => (body += c))
  req.on('end', () => {
    const send = (o) => res.writeHead(200, { ...cors, 'content-type': 'application/json' }).end(JSON.stringify(o))
    if (req.url.startsWith('/case')) {
      current = cases.find((c) => c.id === new URL(req.url, 'http://x').searchParams.get('id')) ?? current
      for (const k of progress.keys()) if (k.startsWith(`${current.id}:`)) progress.delete(k)
      return send({ ok: true })
    }
    if (req.url === '/listen') {
      if (process.env.MOCK_LOG) console.log(`listen ${body}`)
      return send({ urls: { 'es-US': `ws://localhost:${PORT}/t?lang=es-US`, 'en-US': `ws://localhost:${PORT}/t?lang=en-US` } })
    }
    if (req.url === '/chat') {
      const { message } = JSON.parse(body || '{}')
      const d = new Date(Date.now() + 86400000)
      const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
      return setTimeout(() => send({ reply: `Mock: "${message}"`, source: 'model', actions: [{ name: 'add_reminder', input: { title: message.slice(0, 40), date, time: '15:00', note: '' } }], audio: replyAudio, ms: { model: 1500, voice: 1000 } }), Number(process.env.MOCK_CHAT_MS ?? 2700))
    }
    res.writeHead(404, cors).end()
  })
})

let connections = 0
const progress = new Map() // case + language → words already "heard" (a later connection carries on from there)
new WebSocketServer({ server, path: '/t' }).on('connection', (ws, req) => {
  const lang = new URL(req.url, 'http://x').searchParams.get('lang')
  const conn = ++connections
  const key = `${current.id}:${lang}`
  const all = current.said.replace(/\[[^\]]*\]/g, '').split(/\s+/).filter(Boolean)
  const words = all.slice(progress.get(key) ?? 0)
  const base = progress.get(key) ?? 0
  let chunks = 0, voiced = 0, quiet = 0, said = 0, seg = 0, segStart = 0, startAt = null
  const emit = (partial) => {
    const items = words.slice(segStart, said).map((w, i) => ({ Content: w.replace(/[.,?!]$/, ''), Type: 'pronunciation', StartTime: (startAt ?? 0) + i * 0.3, EndTime: (startAt ?? 0) + i * 0.3 + 0.25, Confidence: lang === 'es-US' ? 0.9 : 0.6, Stable: true }))
    if (!items.length) return
    ws.send(transcriptEvent([{ ResultId: `${lang}-${conn}-${seg}`, IsPartial: partial, StartTime: startAt, EndTime: chunks / 10, Alternatives: [{ Transcript: words.slice(segStart, said).join(' '), Items: items }] }]))
  }
  ws.on('message', (data) => {
    const pcm = audioOf(data)
    if (!pcm.length) return
    const x = new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length >> 1)
    let sq = 0
    for (const v of x) sq += (v / 32768) ** 2
    chunks++
    if (Math.sqrt(sq / x.length) > 0.003) {
      startAt ??= chunks / 10
      voiced++
      quiet = 0
      // about three words a second, a few hundred ms behind the voice
      const due = Math.min(words.length, Math.floor((voiced - 4) * 0.33))
      if (due > said) (said = due), emit(true)
    } else if (startAt !== null && ++quiet === 7 && said > segStart) {
      emit(false)
      seg++
      segStart = said
      progress.set(key, base + said)
    }
  })
})
server.listen(PORT, () => console.log(`mock backend on :${PORT}`))
