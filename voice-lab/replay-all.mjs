// Tries a build of the app on recorded real sessions (see replay-server.mjs) and shows where what the app
// writes down differs from what it wrote in the recording.
//   node voice-lab/replay-all.mjs <recorded run folder> <dist> <out folder> [caseId…]
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const [rec, dist, out, ...only] = process.argv.slice(2)
const WORKERS = Number(process.env.WORKERS ?? 4)
const ids = readdirSync(rec).filter((f) => f.endsWith('.json') && f !== 'summary.json').map((f) => f.slice(0, -5)).filter((id) => !only.length || only.includes(id))
const run = (cmd, args, env = {}) => new Promise((done) => spawn(cmd, args, { stdio: 'ignore', env: { ...process.env, ...env } }).on('exit', done))
await Promise.all(
  Array.from({ length: WORKERS }, async (_, w) => {
    const mine = ids.filter((_, i) => i % WORKERS === w)
    if (!mine.length) return
    const api = 8800 + w
    const server = spawn('node', [join(here, 'replay-server.mjs')], { stdio: 'ignore', env: { ...process.env, REPLAY_DIR: resolve(rec), MOCK_PORT: String(api) } })
    await new Promise((r) => setTimeout(r, 700))
    await run('node', [join(here, 'e2e.mjs'), '--mock', '--api', `http://localhost:${api}`, '--port', String(5200 + w), '--dist', dist, '--out', join(out, `w${w}`), ...mine])
    server.kill()
  })
)
let same = 0
for (const id of ids) {
  const was = JSON.parse(readFileSync(join(rec, `${id}.json`), 'utf8'))
  const f = Array.from({ length: WORKERS }, (_, w) => join(out, `w${w}`, `${id}.json`)).find(existsSync)
  if (!f) { console.log('MISSING', id); continue }
  const now = JSON.parse(readFileSync(f, 'utf8'))
  const a = JSON.stringify(was.userTurns), b = JSON.stringify(now.userTurns)
  const errors = now.timeline.filter((e) => /pageerror/.test(e.type)).map((e) => e.text)
  if (a === b && !errors.length) same++
  else console.log(`DIFF ${id}\n   recorded: ${a}\n   now:      ${b}${errors.length ? `\n   errors: ${errors.join(' | ')}` : ''}`)
  console.log(`     ${id.padEnd(16)} turn end ${String(was.latency?.turnEndMs).padStart(5)} → ${String(now.latency?.turnEndMs).padStart(5)} ms   requests ${was.requests ?? was.chats?.length} → ${now.requests}`)
}
console.log(`${same}/${ids.length} identical`)
