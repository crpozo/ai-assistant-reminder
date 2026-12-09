// Checks the server's weekday correction (fixWeekday in infra/lambda/chat.ts) without the AWS SDK:
// loads just that part of the file.   node voice-lab/server-dates.mjs
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
const src = readFileSync(process.argv[2] ?? new URL('../infra/lambda/chat.ts', import.meta.url), 'utf8')
const part = src.slice(src.indexOf('const WEEKDAYS'), src.indexOf('// The saved date spelled out'))
const js = stripTypeScriptTypes(part.replace(/export /g, '')) + '\nreturn fixWeekday'
const fixWeekday = new Function(js)()
const ctx = 'Current time: Wednesday (2026-12-09 10:00)'
const run = (message, date, name = 'add_reminder') => { const a = { name, input: { date } }; fixWeekday(a, message, ctx); return a.input.date }
const cases = [
  // [message, date the model chose, expected date]
  ['Recuérdame mañana a las nueve llamar al contador y el viernes a las cuatro de la tarde recoger el vestido.', '2026-12-10', '2026-12-10'],
  ['Recuérdame mañana a las nueve llamar al contador y el viernes a las cuatro de la tarde recoger el vestido.', '2026-12-11', '2026-12-11'],
  ['Remind me tomorrow at nine to call the accountant and on Friday at 4 PM to pick up the dry cleaning.', '2026-12-10', '2026-12-10'],
  ['Remind me tomorrow at nine to call the accountant and on Friday at 4 PM to pick up the dry cleaning.', '2026-12-11', '2026-12-11'],
  // the correction it exists for still works
  ['Recuérdame el viernes a las nueve de la mañana pagar la luz', '2026-12-10', '2026-12-11'],
  ['Remind me next Friday at noon to send the invoice', '2026-12-12', '2026-12-11'],
  ['Recuérdame el viernes pagar la luz', '2026-12-11', '2026-12-11'],
  ['Hoy tengo que llamar al banco y el lunes ir al dentista', '2026-12-09', '2026-12-09'],
  ['Hoy tengo que llamar al banco y el lunes ir al dentista', '2026-12-15', '2026-12-14'],
  ['Pasado mañana recuérdame pagar la renta y el lunes llamar a Laura', '2026-12-11', '2026-12-11'],
  ['El jueves por la mañana recuérdame ir al banco', '2026-12-09', '2026-12-10'],
]
let bad = 0
for (const [m, given, want] of cases) { const got = run(m, given); if (got !== want) bad++; console.log(got === want ? 'ok  ' : 'FAIL', given, '→', got, `(esperado ${want})`, '|', m.slice(0, 70)) }
process.exit(bad ? 1 : 0)
