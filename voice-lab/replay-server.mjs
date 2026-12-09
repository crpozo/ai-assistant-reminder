// Replays a recorded session (a <case>.json written by e2e.mjs against the real backend) as the backend:
// the same speech-recognition results Amazon Transcribe gave for that recording, at the same moments, and
// the assistant's recorded answers. Lets a change to the app be tried on real sessions without the network.
//   REPLAY_DIR=<run folder> node voice-lab/replay-server.mjs     then: node voice-lab/e2e.mjs --mock …
import { createServer } from 'node:http'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocketServer } from 'ws'
import { transcriptEvent, audioOf } from './wire.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const dir = process.env.REPLAY_DIR
const PORT = Number(process.env.MOCK_PORT ?? 8787)
const replyAudio = readFileSync(join(here, 'audio', 'es_mejor5.mp3')).toString('base64')
let rec = null
let opened = {} // language → connections so far in this case

const server = createServer((req, res) => {
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
  if (req.method === 'OPTIONS') return res.writeHead(204, cors).end()
  let body = ''
  req.on('data', (c) => (body += c))
  req.on('end', () => {
    const send = (o) => res.writeHead(200, { ...cors, 'content-type': 'application/json' }).end(JSON.stringify(o))
    if (req.url.startsWith('/case')) {
      const f = join(dir, `${new URL(req.url, 'http://x').searchParams.get('id')}.json`)
      rec = existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null
      opened = {}
      return send({ ok: Boolean(rec) })
    }
    if (req.url === '/listen') return send({ urls: { 'es-US': `ws://localhost:${PORT}/t?lang=es-US`, 'en-US': `ws://localhost:${PORT}/t?lang=en-US` } })
    if (req.url === '/chat') {
      const { message } = JSON.parse(body || '{}')
      // The recorded answer to the same words, if the assistant was asked exactly that; otherwise a neutral one
      const was = rec?.chats.find((x) => x.message === message && x.reply)
      const answer = was
        ? { reply: was.reply, source: was.source, actions: was.actions ?? [], audio: replyAudio, ms: was.ms, lang: was.lang }
        : { reply: `(sin respuesta grabada para: "${message}")`, source: 'model', actions: [], audio: replyAudio, ms: { model: 1500, voice: 1000 } }
      return setTimeout(() => send(answer), was?.tookMs ?? 2700)
    }
    res.writeHead(404, cors).end()
  })
})

new WebSocketServer({ server, path: '/t' }).on('connection', (ws, req) => {
  const lang = new URL(req.url, 'http://x').searchParams.get('lang')
  const n = (opened[lang] = (opened[lang] ?? 0) + 1) - 1
  const streams = rec?.streams.map((s, i) => ({ ...s, first: rec.coverage[i]?.firstAudioAfterMicMs })).filter((s) => s.lang === lang) ?? []
  const stream = streams[n]
  let started = false
  const timers = []
  ws.on('message', (data) => {
    if (started || !audioOf(data).length || !stream) return
    started = true // results come back at the same moments after the first audio as in the recording
    for (const r of stream.results) {
      const event = transcriptEvent([{
        ResultId: r.id, IsPartial: r.partial, StartTime: r.start, EndTime: r.end,
        Alternatives: [{ Transcript: r.text, Items: r.items.map((i) => ({ Content: i.w, Type: i.p ? 'punctuation' : 'pronunciation', StartTime: i.s, EndTime: i.e, Confidence: i.c, Stable: i.st })) }],
      }])
      timers.push(setTimeout(() => ws.readyState === 1 && ws.send(event), Math.max(0, r.t - (stream.first ?? 0))))
    }
  })
  ws.on('close', () => timers.forEach(clearTimeout))
})
server.listen(PORT, () => console.log(`replaying ${dir} on :${PORT}`))
