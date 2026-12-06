// Amazon Transcribe streaming over a WebSocket: the AWS event-stream framing, by hand
// (a message = prelude + headers + payload, each part guarded by a CRC32).

const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

function crc32(bytes) {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

const utf8 = new TextEncoder()
const fromUtf8 = new TextDecoder()

// Headers of an audio chunk (all strings, type 7)
const AUDIO_HEADERS = (() => {
  const parts = []
  for (const [name, value] of [
    [':content-type', 'application/octet-stream'],
    [':event-type', 'AudioEvent'],
    [':message-type', 'event'],
  ]) {
    const n = utf8.encode(name)
    const v = utf8.encode(value)
    const h = new Uint8Array(1 + n.length + 1 + 2 + v.length)
    h[0] = n.length
    h.set(n, 1)
    h[1 + n.length] = 7
    new DataView(h.buffer).setUint16(2 + n.length, v.length)
    h.set(v, 4 + n.length)
    parts.push(h)
  }
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0))
  let o = 0
  for (const p of parts) {
    out.set(p, o)
    o += p.length
  }
  return out
})()

/** Wrap 16-bit PCM bytes as one AudioEvent message (empty payload = end of audio). */
export function audioEvent(pcm) {
  const payload = pcm instanceof Uint8Array ? pcm : new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength)
  const total = 12 + AUDIO_HEADERS.length + payload.length + 4
  const msg = new Uint8Array(total)
  const view = new DataView(msg.buffer)
  view.setUint32(0, total)
  view.setUint32(4, AUDIO_HEADERS.length)
  view.setUint32(8, crc32(msg.subarray(0, 8)))
  msg.set(AUDIO_HEADERS, 12)
  msg.set(payload, 12 + AUDIO_HEADERS.length)
  view.setUint32(total - 4, crc32(msg.subarray(0, total - 4)))
  return msg
}

/** Read one message from Transcribe: { type: 'event' | 'exception', name, body }. */
export function readMessage(buffer) {
  const msg = new Uint8Array(buffer)
  const view = new DataView(msg.buffer, msg.byteOffset, msg.byteLength)
  const total = view.getUint32(0)
  const headersLength = view.getUint32(4)
  const headers = {}
  let o = 12
  const end = 12 + headersLength
  while (o < end) {
    const nameLength = msg[o]
    const name = fromUtf8.decode(msg.subarray(o + 1, o + 1 + nameLength))
    o += 1 + nameLength
    const type = msg[o]
    o += 1
    if (type === 7 || type === 6) {
      const len = view.getUint16(o)
      const raw = msg.subarray(o + 2, o + 2 + len)
      headers[name] = type === 7 ? fromUtf8.decode(raw) : raw
      o += 2 + len
    } else {
      break // other header types never come from Transcribe
    }
  }
  let body = null
  try {
    body = JSON.parse(fromUtf8.decode(msg.subarray(end, total - 4)) || 'null')
  } catch {
    // not JSON
  }
  return {
    type: headers[':message-type'],
    name: headers[':event-type'] ?? headers[':exception-type'],
    body,
  }
}

// Runs in the audio thread: averages the mic down to 16 kHz mono 16-bit PCM,
// and posts 100 ms chunks with their loudness
const WORKLET = `
class Pcm16k extends AudioWorkletProcessor {
  constructor() {
    super()
    this.ratio = sampleRate / 16000
    this.acc = 0
    this.n = 0
    this.pos = 0
    this.buf = new Int16Array(1600)
    this.sq = 0
    this.len = 0
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0]
    if (!ch) return true
    for (let i = 0; i < ch.length; i++) {
      this.acc += ch[i]
      this.n++
      this.pos++
      if (this.pos >= this.ratio) {
        this.pos -= this.ratio
        const v = Math.max(-1, Math.min(1, this.acc / this.n))
        this.sq += v * v
        this.buf[this.len] = v < 0 ? v * 0x8000 : v * 0x7fff
        this.len++
        this.acc = 0
        this.n = 0
        if (this.len === this.buf.length) {
          this.port.postMessage({ pcm: this.buf, rms: Math.sqrt(this.sq / this.len) }, [this.buf.buffer])
          this.buf = new Int16Array(1600)
          this.len = 0
          this.sq = 0
        }
      }
    }
    return true
  }
}
registerProcessor('pcm-16k', Pcm16k)
`

let workletUrl
export const workletModule = () => (workletUrl ??= URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' })))
