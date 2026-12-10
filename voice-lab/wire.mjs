// AWS event-stream framing helpers for the tests (the app's own are in src/lib/transcribeStream.js)
import { readMessage } from '../src/lib/transcribeStream.js'

const T = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()
const crc = (b) => {
  let c = 0xffffffff
  for (let i = 0; i < b.length; i++) c = T[(c ^ b[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
const header = (name, value) => {
  const n = Buffer.from(name), v = Buffer.from(value)
  const h = Buffer.alloc(1 + n.length + 3 + v.length)
  h[0] = n.length; n.copy(h, 1); h[1 + n.length] = 7; h.writeUInt16BE(v.length, 2 + n.length); v.copy(h, 4 + n.length)
  return h
}
/** A TranscriptEvent message as Transcribe sends it (used by the local mock). */
export function transcriptEvent(results) {
  const headers = Buffer.concat([header(':event-type', 'TranscriptEvent'), header(':content-type', 'application/json'), header(':message-type', 'event')])
  const payload = Buffer.from(JSON.stringify({ Transcript: { Results: results } }))
  const total = 12 + headers.length + payload.length + 4
  const m = Buffer.alloc(total)
  m.writeUInt32BE(total, 0); m.writeUInt32BE(headers.length, 4); m.writeUInt32BE(crc(m.subarray(0, 8)), 8)
  headers.copy(m, 12); payload.copy(m, 12 + headers.length); m.writeUInt32BE(crc(m.subarray(0, total - 4)), total - 4)
  return m
}
/** The PCM bytes the app sent: raw binary frames (AssemblyAI) or inside an AudioEvent message (Transcribe). */
export function audioOf(data) {
  if (typeof data === 'string') return Buffer.alloc(0) // a control message ("Terminate")
  const m = Buffer.isBuffer(data) ? data : Buffer.from(data)
  if (m.length < 16) return Buffer.alloc(0)
  // An event-stream message starts with its own total length
  if (m.readUInt32BE(0) === m.length && m.readUInt32BE(4) < m.length) return m.subarray(12 + m.readUInt32BE(4), m.readUInt32BE(0) - 4)
  return m
}
/** A message from the recognizer, in Transcribe's shape (AssemblyAI turns are converted). */
export const decode = (data) => {
  if (typeof data === 'string') {
    let m
    try {
      m = JSON.parse(data)
    } catch {
      return {}
    }
    if (m.type === 'Error') return { type: 'exception', name: String(m.error_code), body: { Message: m.error } }
    if (m.type !== 'Turn') return {}
    const items = (m.words ?? []).map((w) => ({ Type: 'pronunciation', Content: w.text, StartTime: w.start / 1000, EndTime: w.end / 1000, Confidence: w.confidence }))
    return { type: 'event', body: { Transcript: { Results: [{ ResultId: String(m.turn_order), IsPartial: !m.end_of_turn, LanguageCode: m.language_code, Alternatives: [{ Transcript: m.transcript ?? '', Items: items }] }] } } }
  }
  const b = Buffer.isBuffer(data) ? data : Buffer.from(data)
  return readMessage(b.buffer.slice(b.byteOffset, b.byteOffset + b.length))
}
