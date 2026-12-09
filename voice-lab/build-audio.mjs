// Builds the test recordings (48 kHz mono WAV, as a microphone delivers them) from the spoken clips
// in audio/: joins parts with pauses, changes speed and volume, adds background noise.
// Usage: node voice-lab/build-audio.mjs [caseId…]   →  voice-lab/out/wav/<case>.wav and out/audio.json
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const out = join(here, 'out', 'wav')
mkdirSync(out, { recursive: true })
const RATE = 48000
export const LEAD = 1.5 // seconds of quiet before the first word
const TAIL = 1.0

/** A clip as 48 kHz mono samples. */
function pcm(file, filters = 'anull', input = []) {
  const r = spawnSync('ffmpeg', ['-v', 'error', ...input, '-i', file, '-af', filters, '-ac', '1', '-ar', String(RATE), '-f', 'f32le', '-'], { maxBuffer: 1 << 28 })
  if (r.status !== 0) throw new Error(r.stderr.toString())
  return new Float32Array(r.stdout.buffer, r.stdout.byteOffset, r.stdout.length / 4).slice()
}
const rms = (x) => Math.sqrt(x.reduce((a, v) => a + v * v, 0) / Math.max(1, x.length))
const silence = (s) => new Float32Array(Math.round(s * RATE))
const join32 = (list) => {
  const o = new Float32Array(list.reduce((a, x) => a + x.length, 0))
  let p = 0
  for (const x of list) (o.set(x, p), (p += x.length))
  return o
}
function writeWav(file, x) {
  const b = Buffer.alloc(44 + x.length * 2)
  b.write('RIFF', 0); b.writeUInt32LE(36 + x.length * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16)
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(RATE, 24); b.writeUInt32LE(RATE * 2, 28)
  b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(x.length * 2, 40)
  for (let i = 0; i < x.length; i++) b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, x[i])) * 32767), 44 + i * 2)
  writeFileSync(file, b)
}
// Where the voice is (100 ms steps above a level), to know when she starts and stops talking
function speechSpan(x) {
  const step = RATE / 10
  let first = -1, last = -1
  for (let i = 0; i + step <= x.length; i += step) {
    if (rms(x.subarray(i, i + step)) > 0.004) { if (first < 0) first = i; last = i + step }
  }
  return [first / RATE, last / RATE]
}

const cases = JSON.parse(readFileSync(join(here, 'cases.json'), 'utf8'))
const only = process.argv.slice(2)
const infoFile = join(here, 'out', 'audio.json')
const info = only.length && existsSync(infoFile) ? JSON.parse(readFileSync(infoFile, 'utf8')) : {}
for (const c of cases) {
  if (only.length && !only.includes(c.id)) continue
  const tempo = c.tempo ? `atempo=${c.tempo}` : 'anull'
  let voice = join32(c.parts.map((p) => (typeof p === 'number' ? silence(p) : pcm(join(here, 'audio', `${p}.mp3`), tempo))))
  const level = rms(voice.filter((v) => Math.abs(v) > 0.003)) // loudness of the spoken parts
  if (c.gain) voice = voice.map((v) => v * 10 ** (c.gain / 20))
  let x = join32([silence(LEAD), voice, silence(TAIL)])
  if (c.noise) {
    // A café: other people talking further away (muffled, echoing) over a steady hum
    const far = 'lowpass=f=2200,aecho=0.8:0.7:60|140:0.4|0.25'
    const voices = c.noise.from.map((n, i) => join32([silence(i * 1.3), pcm(join(here, 'audio', `${n}.mp3`), far)]))
    const hum = pcm('anoisesrc=color=pink:amplitude=0.05:duration=30:sample_rate=48000:seed=7', 'anull', ['-f', 'lavfi'])
    const bed = new Float32Array(x.length)
    for (let i = 0; i < bed.length; i++) bed[i] = voices.reduce((a, v) => a + (v[i % v.length] ?? 0), 0) + (hum[i % hum.length] ?? 0)
    const k = (level * 10 ** ((c.gain ?? 0) / 20) * 10 ** (-c.noise.snr / 20)) / rms(bed)
    x = x.map((v, i) => v + bed[i] * k)
  }
  writeWav(join(out, `${c.id}.wav`), x)
  const [from, to] = speechSpan(join32([silence(LEAD), voice]))
  info[c.id] = { seconds: +(x.length / RATE).toFixed(2), speechFrom: +from.toFixed(2), speechTo: +to.toFixed(2), level: +level.toFixed(4) }
  console.log(c.id, JSON.stringify(info[c.id]))
}
writeFileSync(infoFile, JSON.stringify(info, null, 2))
