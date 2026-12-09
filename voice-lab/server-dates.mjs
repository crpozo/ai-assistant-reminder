// Checks the server's corrections of what the model saves (fixWeekday and fixUnchanged in
// infra/lambda/chat.ts, complete_task on a reminder in actions.ts) without the AWS SDK:
// loads just those parts of the files.   node voice-lab/server-dates.mjs
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
const src = readFileSync(process.argv[2] ?? new URL('../infra/lambda/chat.ts', import.meta.url), 'utf8')
const part = src.slice(src.indexOf('const WEEKDAYS'), src.indexOf('// A reply that says something was changed'))
const js = stripTypeScriptTypes(part.replace(/export /g, '')) + '\nreturn { fixWeekday, fixUnchanged, saidTimes }'
const { fixWeekday, fixUnchanged, saidTimes } = new Function(js)()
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

// The clock times she said without doubt
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const times = [
  ['actually make it 5 p.m. instead.', ['17:00']],
  ['Actually, make it five PM instead.', ['17:00']],
  ['mejor a las 5 de la tarde.', ['17:00']],
  ['cámbialo a las 05:30 de la tarde', ['17:30']],
  ['a las nueve de la mañana', ['09:00']],
  ['a las 3 p. m.', ['15:00']],
  ["at 7 o'clock in the evening", ['19:00']],
  ['at 17:45', ['17:45']],
  ['12 pm', ['12:00']],
  ['12 a.m.', ['00:00']],
  ['Remind me at 8 am that the meeting is at 5 pm', ['08:00', '17:00']],
  ['make it 5', []],
  ['mañana a las 9', []],
  ['a las 12 de la noche', []],
  ['at 5 a meeting with Laura', []],
  ['el 12 de diciembre', []],
]
for (const [m, want] of times) { const got = saidTimes(m); if (!same(got, want)) bad++; console.log(same(got, want) ? 'ok  ' : 'FAIL', JSON.stringify(got), `(esperado ${JSON.stringify(want)})`, '|', m) }

// A reminder she changes: deleted and added again at the time it had
const list = 'Upcoming reminders:\n- [r1] Tomorrow 3:00 PM: call the dentist\n- [r2] Tomorrow 3:00\u202fPM: Llamar al dentista (llevar papeles)\n- [r3] Friday, Dec 11 8:00 AM: Tomar mi medicina'
const change = (message, title, time, deleted) => { const a = { name: 'add_reminder', input: { title, date: '2026-12-10', time } }; fixUnchanged(a, message, list, deleted); return a.input.time }
const changes = [
  // [message, title, time the model saved, reminders deleted in the same request, expected time]
  ['actually make it 5 p.m. instead.', 'call the dentist', '15:00', ['r1'], '17:00'],
  ['actually make it 5 p.m. instead.', 'Call the dentist.', '15:00', ['r1'], '17:00'],
  ['mejor a las 5 de la tarde', 'llamar al dentista', '15:00', ['r2'], '17:00'],
  ['move it from 3 pm to 5 pm', 'call the dentist', '15:00', ['r1'], '17:00'],
  // already right, or not this case: leave it
  ['actually make it 5 p.m. instead.', 'call the dentist', '17:00', ['r1'], '17:00'],
  ['actually make it 5 p.m. instead.', 'call the dentist', '15:00', [], '15:00'],
  ['actually make it 5 p.m. instead.', 'call mom', '15:00', ['r1'], '15:00'],
  ['actually make it 5 p.m. instead.', 'call the dentist', '15:00', ['r3'], '15:00'],
  ['make it 3 p.m.', 'call the dentist', '15:00', ['r1'], '15:00'],
  ['make it 5', 'call the dentist', '15:00', ['r1'], '15:00'],
  ['make it 5 pm or 6 pm', 'call the dentist', '15:00', ['r1'], '15:00'],
  ['make it half past 5 p.m.', 'call the dentist', '15:00', ['r1'], '15:00'],
  ['move it to Friday', 'call the dentist', '15:00', ['r1'], '15:00'],
]
for (const [m, title, given, deleted, want] of changes) { const got = change(m, title, given, deleted); if (got !== want) bad++; console.log(got === want ? 'ok  ' : 'FAIL', given, '→', got, `(esperado ${want})`, '|', m, '|', title, deleted.join()) }

// "Mark that reminder as done" comes off the list; tasks are still completed; anything else is refused
const actionsSrc = readFileSync(new URL('../infra/lambda/actions.ts', import.meta.url), 'utf8')
const { check } = await import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(actionsSrc)))
const refs = new Set(['t1', 'r1', 'e1'])
const done = [
  ['r1', 'delete_item'],
  ['t1', 'complete_task'],
  ['e1', undefined],
  ['r9', undefined],
]
for (const [ref, want] of done) { const got = check('complete_task', { ref }, refs).action?.name; if (got !== want) bad++; console.log(got === want ? 'ok  ' : 'FAIL', 'complete_task', ref, '→', got, `(esperado ${want})`) }
process.exit(bad ? 1 : 0)
