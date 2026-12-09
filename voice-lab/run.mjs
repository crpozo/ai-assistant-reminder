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

for (const build of cfg.builds) {
  console.log(`\n=== ${build} ===`)
  const out = join(here, 'out', 'runs', build)
  spawnSync('node', [join(here, 'e2e.mjs'), '--dist', dists[build], '--api', api, '--out', out, '--parallel', String(cfg.parallel ?? 2), ...(cfg.video ? ['--video'] : []), ...(cfg.tz ? ['--tz', cfg.tz] : []), ...(cfg.cases ?? [])], { stdio: 'inherit' })
  if (!existsSync(join(out, 'summary.json'))) continue
  // One line the results can be read back from (gzip + base64)
  console.log(`LAB-SUMMARY ${build} ${gzipSync(readFileSync(join(out, 'summary.json'))).toString('base64')}`)
  for (const id of cfg.dump ?? []) {
    const f = join(out, `${id}.json`)
    if (existsSync(f)) console.log(`LAB-DETAIL ${build} ${id} ${gzipSync(readFileSync(f)).toString('base64')}`)
  }
}
