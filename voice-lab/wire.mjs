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
/** The PCM bytes inside an AudioEvent message the app sent. */
export function audioOf(data) {
  const m = Buffer.isBuffer(data) ? data : Buffer.from(data)
  if (m.length < 16) return Buffer.alloc(0)
  return m.subarray(12 + m.readUInt32BE(4), m.readUInt32BE(0) - 4)
}
/** A message from Transcribe, decoded. */
export const decode = (data) => {
  const b = Buffer.isBuffer(data) ? data : Buffer.from(data)
  return readMessage(b.buffer.slice(b.byteOffset, b.byteOffset + b.length))
}
