// Runs the end-to-end voice tests as configured in run.json (used by .github/workflows/voice-lab.yml):
// the app as it was before the fixes and/or as it is now, against the real backend.
//   node voice-lab/run.mjs <API URL>
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'

const here = dirname(fileURLToPath(import.meta.url))
const cfg = JSON.parse(readFileSync(join(here, 'run.json'), 'utf8'))
const api = process.argv[2]
const dists = { before: join(here, '..', '..', 'before', 'dist'), after: join(here, '..', 'dist') }

// run.json: either "builds" + one set of options for all of them, or "runs": one entry per pass
// ({ build, name, cases, parallel, video, tz, stability }; results go to out/runs/<name>)
const runs = cfg.runs ?? cfg.builds.map((build) => ({ build, cases: cfg.cases, parallel: cfg.parallel, video: cfg.video, tz: cfg.tz }))
for (const r of runs) {
  const name = r.name ?? r.build
  console.log(`\n=== ${name} ===`)
  const out = join(here, 'out', 'runs', name)
  spawnSync('node', [join(here, 'e2e.mjs'), '--dist', dists[r.build], '--api', api, '--out', out, '--parallel', String(r.parallel ?? 2), ...(r.video ? ['--video'] : []), ...(r.tz ? ['--tz', r.tz] : []), ...(r.stability ? ['--stability', r.stability] : []), ...(r.cases ?? [])], { stdio: 'inherit' })
  if (!existsSync(join(out, 'summary.json'))) continue
  // One line the results can be read back from (gzip + base64)
  console.log(`LAB-SUMMARY ${name} ${gzipSync(readFileSync(join(out, 'summary.json'))).toString('base64')}`)
  for (const id of cfg.dump ?? []) {
    const f = join(out, `${id}.json`)
    if (existsSync(f)) console.log(`LAB-DETAIL ${name} ${id} ${gzipSync(readFileSync(f)).toString('base64')}`)
  }
}
