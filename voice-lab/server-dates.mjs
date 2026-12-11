// Checks the server's corrections of what the model saves (fixWeekday and fixUnchanged in
// infra/lambda/chat.ts, complete_task on a reminder in actions.ts) without the AWS SDK:
// loads just those parts of the files.   node voice-lab/server-dates.mjs
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
const src = readFileSync(process.argv[2] ?? new URL('../infra/lambda/chat.ts', import.meta.url), 'utf8')
const part = src.slice(src.indexOf('const WEEKDAYS'), src.indexOf('// She asked to send an email straight away'))
// (how often a reminder repeats comes from actions.ts, and when its email goes out from scheduler.ts)
const file = (name) => readFileSync(new URL(`../infra/lambda/${name}`, import.meta.url), 'utf8')
const acts = file('actions.ts')
const repeats = acts.slice(acts.indexOf('// Reminders that come again and again'), acts.indexOf('export const TOOLS'))
const sched = file('scheduler.ts')
const when = sched.slice(sched.indexOf('const DAYS ='), sched.indexOf('/** Schedules the email'))
const js = stripTypeScriptTypes((repeats + part + when).replace(/export /g, '')) + '\nreturn { fixWeekday, fixUnchanged, saidTimes, replaced, PROMISED, CLAIMED, smallTalk, sameReminder, madeRepeating, scheduleOf, instantOf }'
const { fixWeekday, fixUnchanged, saidTimes, replaced, PROMISED, CLAIMED, smallTalk, sameReminder, madeRepeating, scheduleOf, instantOf } = new Function(js)()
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

// A reminder added again at a new time without deleting the old one: which one it replaces
const kept = 'Upcoming reminders:\n- [r1] Tomorrow 3:00 PM: llamar a mi mamá\n- [r2] Friday, Dec 11 8:00 AM: Tomar mi medicina\n- [r3] Friday, Dec 11 9:00 AM: Pagar la luz\n- [r4] Saturday, Dec 12 9:00 AM: pagar la luz'
const swaps = [
  // [message, title, new time, refs deleted in the same request, expected ref to delete]
  ['No, mejor a las 5:00 de la tarde.', 'llamar a mi mamá', '17:00', [], 'r1'],
  ['No, mejor a las 5:00 de la tarde.', 'Llamar a mi mamá.', '17:00', [], 'r1'],
  ['actually make it 5 p.m. instead.', 'llamar a mi mamá', '17:00', [], 'r1'],
  ['cámbialo para las 5', 'llamar a mi mamá', '17:00', [], 'r1'],
  ['No, mejor a las 5:00 de la tarde.', 'llamar a mi mamá', '17:00', ['r1'], undefined], // already deleted by the model
  ['No, mejor a las 5:00 de la tarde.', 'llamar a mi mamá', '15:00', [], undefined], // same time: nothing to replace
  ['Recuérdame también llamar a mi mamá a las 5', 'llamar a mi mamá', '17:00', [], undefined], // another one
  ['Recuérdame llamar a mi mamá a las 5 de la tarde', 'llamar a mi mamá', '17:00', [], undefined], // not a correction
  ['mejor a las 10', 'pagar la luz', '10:00', [], undefined], // two with that title: not clear which
  ['mejor a las 5', 'llamar al dentista', '17:00', [], undefined], // no such reminder
  ['Mañana a las 5:00 de la tarde. Recuérdame también pagar el agua.', 'pagar el agua', '17:00', [], undefined],
]
for (const [m, title, time, deleted, want] of swaps) { const got = replaced({ name: 'add_reminder', input: { title, date: '2026-12-10', time } }, m, kept, deleted); if (got !== want) bad++; console.log(got === want ? 'ok  ' : 'FAIL', 'replaced', '→', got, `(esperado ${want})`, '|', m, '|', title, time) }
console.log(replaced({ name: 'add_event', input: { title: 'llamar a mi mamá', time: '17:00' } }, 'mejor a las 5', kept, []) === undefined ? 'ok  ' : (bad++, 'FAIL'), 'replaced: only reminders')

// A reply that promises a reminder: caught when no tool was called
const said = [
  ['Entendido, te recuerdo llamar a tu mamá mañana, jueves 10 de diciembre, a las cinco de la tarde.', true],
  ['Perfecto, te recuerdo dos cosas mañana a las 5:00 de la tarde: llamar a tu mamá y pagar la luz.', true],
  ['Listo, te lo recuerdo a las siete.', true],
  ['Claro, te avisaré mañana a las ocho.', true],
  ['Listo, el recordatorio para llamar a tu mamá está ajustado para mañana a las 5:00 de la tarde.', true],
  ["Sure, I'll remind you tomorrow at five.", true],
  ['Done, your reminder to call the dentist is now set for tomorrow at 5 p.m.', true],
  ['Tienes dos recordatorios mañana: tomar tu medicina a las ocho y llamar a tu mamá a las tres.', false],
  ['¿De la mañana o de la noche?', false],
  ['No encuentro ese recordatorio en tu lista.', false],
  ['You have two reminders tomorrow: your medicine at eight and calling your mom at three.', false],
  ['Recuerdo que tu asistente es Laura.', false],
]
for (const [reply, want] of said) { const got = PROMISED.test(reply) || CLAIMED.test(reply); if (got !== want) bad++; console.log(got === want ? 'ok  ' : 'FAIL', 'promete/afirma →', got, '|', reply) }

// She asks for nothing: no correction of the reply, whatever it mentions
const talk = [
  ['Me escuchas.', '', true], ['Perfect.', 'Done, the email reminder is set for tomorrow at 9 AM.', true], ['Gracias, Pamina.', '', true],
  ['Ok, perfecto, gracias.', 'Listo, te lo recuerdo a las siete.', true], ['Hola Pamina, ¿me escuchas?', '', true], ['Can you hear me', '', true],
  ['Yes.', 'Should I set it?', false], ['Ok.', 'Should I set it?', false], ['Perfecto.', 'Dime si lo confirmo.', false], ['Listo.', '¿Lo confirmo?', false],
  ['No, mejor a las cinco.', 'Listo, te lo recuerdo a las tres.', false], ['Bórralo.', 'Listo.', false], ['Perfect, and remind me at five too.', 'Done.', false],
  ['Gracias, cámbialo a las cinco.', 'Listo.', false], ['Sí.', 'Listo.', false],
]
for (const [m, last, want] of talk) { const got = smallTalk(m, last); if (got !== want) bad++; console.log(got === want ? 'ok  ' : 'FAIL', 'no pide nada →', got, '|', m, '| tras:', last || '(nada)') }

// The same reminder twice
const onList = `Current time: Thursday, December 10, 8:00 PM (2026-12-10 20:00).
Reminders:
- [r1] Tomorrow 9:00 AM: Let's start the day (by email to carlos@mindfultech.ec, id pamina-11111111-2222-3333-4444-555555555555)
- [r2] Tomorrow 3:00 PM: Llamar a mi mamá
Days:
- Thursday, December 10 (today) = 2026-12-10: nothing scheduled
- Friday, December 11 (tomorrow) = 2026-12-11: reminder [r1] 9:00 AM Let's start the day; reminder [r2] 3:00 PM Llamar a mi mamá
- Saturday, December 12 = 2026-12-12: nothing scheduled`
const twins = [
  [{ title: "Let's start the day", date: '2026-12-11', time: '09:00', email: 'carlos@mindfultech.ec' }, [], 'r1'],
  [{ title: "Let's start the day.", date: '2026-12-11', time: '09:00', email: 'Carlos@Mindfultech.ec' }, [], 'r1'],
  [{ title: "Let's start the day", date: '2026-12-11', time: '09:00' }, [], undefined], // in the app only: not the emailed one
  [{ title: "Let's start the day", date: '2026-12-11', time: '09:00', email: 'ana@empresa.com' }, [], undefined],
  [{ title: "Let's start the day", date: '2026-12-12', time: '09:00', email: 'carlos@mindfultech.ec' }, [], undefined],
  [{ title: "Let's start the day", date: '2026-12-11', time: '10:00', email: 'carlos@mindfultech.ec' }, [], undefined],
  [{ title: 'llamar a mi mamá', date: '2026-12-11', time: '15:00' }, [], 'r2'],
  [{ title: 'llamar a mi mamá', date: '2026-12-11', time: '15:00' }, ['r2'], undefined], // deleted and added again in the same request
  [{ title: 'llamar a mi mamá', date: '2026-12-11', time: '17:00' }, [], undefined],
  [{ title: 'pagar la luz', date: '2026-12-11', time: '15:00' }, [], undefined],
]
for (const [input, gone, want] of twins) { const got = sameReminder(input, onList, gone); if (got !== want) bad++; console.log(got === want ? 'ok  ' : 'FAIL', 'ya está →', got, `(esperado ${want})`, '|', JSON.stringify(input)) }

// Reminders that repeat
const often = `Current time: Thursday, December 10, 8:00 PM (2026-12-10 20:00).
Reminders:
- [r1] Tomorrow 7:00 AM: Sacar la basura (repeats every day)
- [r2] Tomorrow 9:00 AM: Enviar el informe (repeats every Friday) (by email to carlos@mindfultech.ec, id pamina-11111111-2222-3333-4444-555555555555)
- [r3] Tomorrow 3:00 PM: Llamar a mi mamá
Days:
- Friday, December 11 (tomorrow) = 2026-12-11: reminder [r1] 7:00 AM Sacar la basura; reminder [r2] 9:00 AM Enviar el informe; reminder [r3] 3:00 PM Llamar a mi mamá
- Saturday, December 12 = 2026-12-12: reminder [r1] 7:00 AM Sacar la basura`
const again = [
  ['sameReminder', { title: 'Sacar la basura', date: '2026-12-11', time: '07:00', repeat: 'daily' }, 'r1'],
  ['sameReminder', { title: 'Sacar la basura', date: '2026-12-12', time: '07:00' }, 'r1'], // the daily one already covers Saturday
  ['sameReminder', { title: 'Sacar la basura', date: '2026-12-11', time: '07:00', repeat: 'weekdays' }, undefined], // another rhythm
  ['sameReminder', { title: 'Enviar el informe', date: '2026-12-11', time: '09:00', repeat: 'weekly', email: 'carlos@mindfultech.ec' }, 'r2'],
  ['sameReminder', { title: 'Llamar a mi mamá', date: '2026-12-11', time: '15:00', repeat: 'daily' }, undefined], // the one that comes once is not it…
  ['madeRepeating', { title: 'Llamar a mi mamá', date: '2026-12-11', time: '15:00', repeat: 'daily' }, 'r3'], // …it gives way to it
  ['madeRepeating', { title: 'Llamar a mi mamá', date: '2026-12-11', time: '15:00' }, undefined],
  ['madeRepeating', { title: 'Sacar la basura', date: '2026-12-11', time: '07:00', repeat: 'weekdays' }, undefined],
  ['madeRepeating', { title: 'Pagar la luz', date: '2026-12-11', time: '15:00', repeat: 'daily' }, undefined],
]
for (const [fn, input, want] of again) { const got = (fn === 'sameReminder' ? sameReminder : madeRepeating)(input, often, []); if (got !== want) bad++; console.log(got === want ? 'ok  ' : 'FAIL', fn, '→', got, `(esperado ${want})`, '|', JSON.stringify(input)) }

// When a reminder's email goes out
const at = new Date('2026-12-10T12:00:00Z')
const outs = [
  [{ date: '2026-12-11', time: '07:00', tz: 'America/Guayaquil' }, 'at(2026-12-11T07:00:00)', undefined],
  [{ date: '2026-12-11', time: '07:00', tz: 'America/Guayaquil', repeat: 'daily' }, 'cron(0 7 * * ? *)', '2026-12-11T11:59:00.000Z'],
  [{ date: '2026-12-11', time: '19:30', tz: 'America/New_York', repeat: 'weekdays' }, 'cron(30 19 ? * MON-FRI *)', '2026-12-12T00:29:00.000Z'],
  [{ date: '2026-12-14', time: '09:05', tz: 'Europe/Madrid', repeat: 'weekly' }, 'cron(5 9 ? * MON *)', '2026-12-14T08:04:00.000Z'],
  [{ date: '2026-12-10', time: '07:00', tz: 'America/Guayaquil', repeat: 'daily' }, 'cron(0 7 * * ? *)', undefined], // its first time is now: no start date in the past
]
for (const [r, expression, start] of outs) { const got = scheduleOf(r, at); const good = got.expression === expression && got.start?.toISOString() === start; if (!good) bad++; console.log(good ? 'ok  ' : 'FAIL', 'correo →', got.expression, got.start?.toISOString() ?? '(sin fecha de inicio)', '|', JSON.stringify(r)) }
const noon = instantOf('2026-07-01', '12:00', 'America/New_York').toISOString()
if (noon !== '2026-07-01T16:00:00.000Z') bad++
console.log(noon === '2026-07-01T16:00:00.000Z' ? 'ok  ' : 'FAIL', 'mediodía de verano en Nueva York →', noon)
process.exit(bad ? 1 : 0)
