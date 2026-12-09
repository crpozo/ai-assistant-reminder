// Before/after report from two run folders (each written by e2e.mjs): tables in Markdown and the numbers.
//   node voice-lab/report.mjs <before folder> <after folder> [--json out.json]
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { normalize } from './score.mjs'

const [beforeDir, afterDir] = process.argv.slice(2)
const jsonOut = process.argv.includes('--json') ? process.argv[process.argv.indexOf('--json') + 1] : null
const load = (dir) =>
  Object.fromEntries(
    JSON.parse(readFileSync(join(dir, 'summary.json'), 'utf8')).map((s) => {
      const f = join(dir, `${s.id}.json`)
      return [s.id, existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : s]
    })
  )
const runs = { before: load(beforeDir), after: load(afterDir) }
const ids = Object.keys(runs.after).filter((id) => runs.before[id])

const median = (xs) => {
  const v = xs.filter((x) => typeof x === 'number').sort((a, b) => a - b)
  return v.length ? (v.length % 2 ? v[(v.length - 1) / 2] : Math.round((v[v.length / 2 - 1] + v[v.length / 2]) / 2)) : null
}
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null)
// Words speech recognition made out (in the language the app chose) that the app did not write down
function lostWords(r) {
  const heard = normalize(r.heard ?? '')
  // (the language the app chose: the one whose text holds most of what it wrote; if both do, the closer one)
  const missing = (text) => {
    const have = new Map()
    for (const w of heard) have.set(w, (have.get(w) ?? 0) + 1)
    return text.filter((w) => (have.get(w) ? (have.set(w, have.get(w) - 1), false) : true))
  }
  const texts = Object.values(r.perLang ?? {}).map((l) => normalize(l.finalText ?? ''))
  const best = texts.sort((a, b) => overlap(heard, b) - overlap(heard, a) || missing(a).length - missing(b).length)[0] ?? []
  return missing(best)
}
function overlap(a, b) {
  const s = new Set(b)
  return a.filter((w) => s.has(w)).length
}
// Live text: share of on-screen updates (while she talks) where most words are not in what was finally written
function liveGarbage(r) {
  const final = new Set(normalize(r.heard ?? ''))
  const shots = (r.timeline ?? []).filter((e) => e.type === 'screen').map((e) => e.messages.find((m) => m.role === 'interim')?.text).filter(Boolean)
  const uniq = [...new Set(shots)]
  if (!uniq.length || !final.size) return null
  const bad = uniq.filter((t) => { const w = normalize(t); return w.length >= 2 && w.filter((x) => final.has(x)).length / w.length < 0.5 })
  return { shown: uniq.length, bad: bad.length, examples: bad.slice(0, 2) }
}
const stats = (run) => {
  const rs = ids.map((id) => run[id])
  const live = rs.map(liveGarbage).filter(Boolean)
  return {
    cases: rs.length,
    pass: rs.filter((r) => r.pass).length,
    wer: +mean(rs.map((r) => r.wer)).toFixed(3),
    werHeard: +mean(rs.filter((r) => r.heard).map((r) => r.wer)).toFixed(3),
    nothingHeard: rs.filter((r) => !r.heard).length,
    lostWords: rs.reduce((a, r) => a + (r.heard ? lostWords(r).length : 0), 0),
    answeredEarly: rs.filter((r) => r.cutMidSentence).length,
    liveShown: live.reduce((a, l) => a + l.shown, 0),
    liveBad: live.reduce((a, l) => a + l.bad, 0),
    turnEnd: median(rs.map((r) => r.latency?.turnEndMs)),
    turnEndMax: Math.max(...rs.map((r) => r.latency?.turnEndMs ?? 0)),
    reply: median(rs.map((r) => r.latency?.replyMs)),
    voice: median(rs.map((r) => r.latency?.voiceMs)),
    voiceMax: Math.max(...rs.map((r) => r.latency?.voiceMs ?? 0)),
    model: median(rs.map((r) => r.latency?.model)),
    polly: median(rs.map((r) => r.latency?.polly)),
    requests: rs.reduce((a, r) => a + (r.requests ?? r.chats?.length ?? 0), 0),
  }
}
const S = { before: stats(runs.before), after: stats(runs.after) }

const cell = (t) => String(t ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ')
const mark = (r) => (r.pass ? '✅' : '❌')
const got = (r) => (r.got?.length ? r.got.join('; ') : '(ninguno)') + (r.pass ? '' : ` — ${r.why}`)
const want = (c) => c.expect.map((e) => `${e.title.replace(/\[a[áa]\]|\[aá\]/g, 'á').replace(/\[o[óo]\]|\[oó\]/g, 'ó')} · ${e.time ?? `+${e.inMinutes} min`}${e.day !== undefined ? ` · día +${e.day}` : ''}${e.weekday !== undefined ? ` · ${['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'][e.weekday]}` : ''}`).join('; ')
const lines = []
lines.push('| Caso | Dicho | Esperado | Antes: transcrito → guardado | | Después: transcrito → guardado | |')
lines.push('|---|---|---|---|---|---|---|')
for (const id of ids) {
  const b = runs.before[id], a = runs.after[id]
  lines.push(`| ${cell(a.group)} (\`${id}\`) | ${cell(a.said)} | ${cell(want(a))} | «${cell(b.heard)}» → ${cell(got(b))} | ${mark(b)} | «${cell(a.heard)}» → ${cell(got(a))} | ${mark(a)} |`)
}
lines.push('')
lines.push('| Métrica | Antes | Después |')
lines.push('|---|---|---|')
const row = (name, f, unit = '') => lines.push(`| ${name} | ${f(S.before)}${unit} | ${f(S.after)}${unit} |`)
row('Casos que pasan', (s) => `${s.pass}/${s.cases}`)
row('Error de palabras medio (WER, todos los casos)', (s) => (s.wer * 100).toFixed(1), ' %')
row('Casos en que la app no escribió nada', (s) => s.nothingHeard)
row('Palabras que Transcribe oyó y la app descartó', (s) => s.lostWords)
row('Casos en que respondió antes de que terminara de hablar', (s) => s.answeredEarly)
row('Texto en vivo: actualizaciones con el idioma equivocado', (s) => `${s.liveBad}/${s.liveShown}`)
row('Fin de frase → pregunta al asistente (mediana / máx.)', (s) => `${s.turnEnd} / ${s.turnEndMax}`, ' ms')
row('Fin de frase → llega la respuesta (mediana)', (s) => s.reply, ' ms')
row('Fin de frase → empieza a hablar (mediana / máx.)', (s) => `${s.voice} / ${s.voiceMax}`, ' ms')
row('Servidor: modelo / voz (mediana)', (s) => `${s.model} / ${s.polly}`, ' ms')
row('Peticiones al asistente en total', (s) => s.requests)
console.log(lines.join('\n'))
if (jsonOut) writeFileSync(jsonOut, JSON.stringify({ stats: S, cases: ids.map((id) => ({ id, before: pick(runs.before[id]), after: pick(runs.after[id]) })) }, null, 1))
function pick(r) {
  return { pass: r.pass, why: r.why, heard: r.heard, got: r.got, wer: r.wer, latency: r.latency, lost: r.heard ? lostWords(r) : null, live: liveGarbage(r), answeredEarly: r.cutMidSentence, replies: r.replies, requests: r.requests ?? r.chats?.length }
}
