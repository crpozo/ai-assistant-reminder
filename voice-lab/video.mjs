// Evidence video: for each recorded case, the app's screen next to what was said and what was saved,
// with the input recording and the assistant's spoken answers on the soundtrack.
//   node voice-lab/video.mjs <run folder (from e2e.mjs --video)> <out.mp4> [caseId…]
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const { chromium } = createRequire(import.meta.url)('playwright')
const here = dirname(fileURLToPath(import.meta.url))
const [run, outFile, ...only] = process.argv.slice(2)
const label = process.env.LAB_LABEL ?? ''
const tmp = join(run, 'video', '_parts')
mkdirSync(tmp, { recursive: true })
const ff = (args) => {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', ...args], { maxBuffer: 1 << 26 })
  if (r.status !== 0) throw new Error(r.stderr.toString().slice(0, 2000))
}
const esc = (t) => String(t).replace(/[&<>]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[ch])
const W = 850, H = 860

const summary = JSON.parse(readFileSync(join(run, 'summary.json'), 'utf8'))
const ids = (only.length ? only : summary.map((r) => r.id)).filter((id) => existsSync(join(run, 'video', id)))
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 })
const parts = []
for (const id of ids) {
  const r = JSON.parse(readFileSync(join(run, `${id}.json`), 'utf8'))
  const webm = readdirSync(join(run, 'video', id)).find((f) => f.endsWith('.webm'))
  if (!webm) continue
  const list = (items, empty) => (items.length ? `<ul>${items.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : `<p class="none">${empty}</p>`)
  await page.setContent(`<!doctype html><meta charset="utf-8"><style>
    body{margin:0;background:#0b1020;color:#e8ecf5;font:20px/1.45 system-ui,sans-serif;padding:34px 40px;width:${W}px;height:${H}px;box-sizing:border-box}
    h1{font-size:27px;margin:0 0 4px} .tag{color:#8fa3c8;font-size:16px;margin:0 0 22px}
    h2{font-size:15px;letter-spacing:.08em;text-transform:uppercase;color:#8fa3c8;margin:20px 0 6px}
    p{margin:0} ul{margin:0;padding-left:22px} .said{font-size:21px} .heard{font-size:21px;color:#bfe3ff}
    .none{color:#8fa3c8;font-style:italic}
    .verdict{position:absolute;left:40px;bottom:34px;font-size:24px;font-weight:700;padding:8px 18px;border-radius:10px}
    .ok{background:#12391f;color:#7ee2a0} .bad{background:#47151a;color:#ff9aa5} small{font-weight:400;font-size:16px;display:block;margin-top:2px}
  </style>
  <h1>${esc(r.group)}</h1><p class="tag">${esc(label)} · caso ${esc(id)} · audio real por el micrófono → Amazon Transcribe → asistente</p>
  <h2>Lo que se dice (audio de entrada)</h2><p class="said">${esc(r.said)}</p>
  <h2>Lo que la app transcribió</h2>${r.userTurns?.length ? list(r.userTurns, '') : '<p class="none">(nada)</p>'}
  <h2>Lo esperado</h2>${list(r.expect.map((e) => `«${e.title.replace(/\[[^\]]*\]/g, '·').replace(/\|/g, ' / ')}» · ${e.time ?? `en ${e.inMinutes} min`}${e.day !== undefined ? ` · ${e.day === 0 ? 'hoy' : e.day === 1 ? 'mañana' : `en ${e.day} días`}` : ''}${e.weekday !== undefined ? ` · ${['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'][e.weekday]}` : ''}`), '(ninguno)')}
  <h2>Recordatorios guardados al terminar</h2>${list(r.got ?? [], '(ninguno)')}
  <h2>Tiempos</h2><p>Fin de la frase → empieza a responder: ${r.latency?.voiceMs != null ? (r.latency.voiceMs / 1000).toFixed(1) + ' s' : '—'}</p>
  <div class="verdict ${r.pass ? 'ok' : 'bad'}">${r.pass ? 'PASA' : 'FALLA'}${r.pass ? '' : `<small>${esc(r.why ?? '')}</small>`}</div>`)
  const png = join(tmp, `${id}.png`)
  await page.screenshot({ path: png })
  // The recording plays from the moment the mic opens; the screen video started a little earlier
  const micAt = Math.max(0, -r.videoStart)
  const wav = join(here, 'out', 'wav', `${id}.wav`)
  const audio = [{ file: wav, at: micAt }, ...(r.spoken ?? []).map((s) => ({ file: join(run, 'video', id, s.file), at: micAt + s.t }))].filter((a) => existsSync(a.file))
  const inputs = audio.flatMap((a) => ['-i', a.file])
  const total = (((r.videoEnd ?? r.ended) - r.videoStart) / 1000).toFixed(2) // length of the screen recording
  const mix = audio.map((a, i) => `[${i + 2}:a]aresample=44100,adelay=${Math.round(a.at)}:all=1[a${i}]`).join(';') + `;${audio.map((_, i) => `[a${i}]`).join('')}amix=inputs=${audio.length}:normalize=0:duration=longest,apad=whole_dur=${total}[a]`
  const part = join(tmp, `${id}.mp4`)
  ff(['-loop', '1', '-i', png, '-i', join(run, 'video', id, webm), ...inputs,
    '-filter_complex', `[1:v]scale=430:${H},fps=25,tpad=stop_mode=clone:stop_duration=3[app];[0:v]fps=25[panel];[app][panel]hstack=inputs=2:shortest=1[v];${mix}`,
    '-map', '[v]', '-map', '[a]', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '96k', '-ar', '44100', '-ac', '1', '-t', total, part])
  parts.push(part)
  console.log('part', id)
}
await browser.close()
writeFileSync(join(tmp, 'list.txt'), parts.map((p) => `file '${resolve(p)}'`).join('\n'))
ff(['-f', 'concat', '-safe', '0', '-i', join(tmp, 'list.txt'), '-c', 'copy', '-movflags', '+faststart', outFile])
console.log('video', outFile, parts.length, 'cases')
