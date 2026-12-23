// Which language Pamina answers in: only a phrase in that language changes it, never a name with an accent.
//   npm run test:language    (no AWS, no cost)
import { fixPast, languageHint, languageOf } from '../lambda/chat'
import { isSpanish } from '../../src/lib/useVoice.js'

let failed = 0
const ok = (what: string, got: unknown, want: unknown) => {
  if (got !== want) failed++
  console.log(`  ${got === want ? 'ok  ' : 'FAIL'} ${what}${got === want ? '' : ` → ${got}, not ${want}`}`)
}
console.log('English (or undecided: the conversation goes on in English)')
for (const t of ['René with just one E.', 'René with just one E at the end.', 'René.', 'José María', 'Call René at five', 'Email René and José today', 'Remind me to call María de la Cruz', 'Lunch with Peña tomorrow', 'I need a flight to Los Angeles', 'Meet Al', 'Coffee at the café', 'Send my résumé', 'To René, please', 'Okay, René', 'A meeting in Bogotá'])
  ok(t, languageHint(t) === 'es', false)
console.log('English replies are read by the English voice')
for (const t of ['Got it, I will email René at 5 PM.', "Done. I'll remind you to call José María tomorrow."]) ok(t, languageOf(t), 'en')
console.log('English, short and with none of the most usual words')
for (const t of ['I need that reminder.', 'No, no, I need a new reminder.', 'Need to testing on Android in 3 minutes.', 'Thank you.', 'Hello', 'Create a task', 'Delete that', 'Can we change this?', 'Remind me', 'I want another one', 'Monday morning', 'Yes, please']) ok(t, languageHint(t), 'en')
ok('Hola. Hello.', languageOf('Hola. Hello.'), 'en')
console.log('Either: the conversation decides')
for (const t of ['No', 'Ok', 'René', 'Will', 'Reminder']) ok(t, languageHint(t), undefined)
console.log('Spanish with English words in it')
for (const t of ['Agenda un meeting con el equipo', 'Ponme un reminder para mañana', 'Mándale un email a Will', 'Necesito un nuevo reminder', 'Crea una task', 'Cámbialo a las tres', 'Borra ese reminder', 'El lunes', 'En cinco minutos', 'Quita esa task', 'Recuérdame el follow up con Send Grid']) ok(t, languageHint(t), 'es')
console.log('Spanish')
for (const t of ['Recuérdame llamar a René', 'Envíame eso', 'Envíame un correo', 'Llévame a casa', '¿Qué tengo mañana?', 'Hola', 'Adiós', 'Llama a María de la Cruz', 'René necesita una reunión', 'Agéndame una cita con José', 'Mañana a las nueve', 'Sí, gracias', 'Reunión con Juan de la Torre', 'Perdón', 'Ahora en español, por favor'])
  ok(t, languageHint(t), 'es')
console.log('A reminder for right now (it is 1:28 PM)')
const when = (message: string, time = '13:28', now = '2026-12-23 13:28', date = now.slice(0, 10)) => {
  const input = { title: 'x', date, time }
  fixPast({ name: 'add_reminder', input } as never, `Now: Wednesday (${now})`, message)
  return `${input.date} ${input.time}`
}
ok('right now', when('This is a reminder to send the picture of the mountain right now.'), '2026-12-23 13:30')
ok('now', when('Send Genesis a reminder to take a picture of her now.'), '2026-12-23 13:30')
ok('ahora mismo', when('Recuérdame llamar a Ana ahora mismo'), '2026-12-23 13:30')
ok('right now, as an answer', when('Right now.'), '2026-12-23 13:30')
ok('right now, moved to tomorrow by the model', when('Right now.', '13:28', '2026-12-23 13:28', '2026-12-24'), '2026-12-23 13:30')
ok('tomorrow at another hour', when('Remind me tomorrow morning, not right now', '09:00', '2026-12-23 13:28', '2026-12-24'), '2026-12-24 09:00')
ok('just before midnight', when('Remind me right now', '23:59', '2026-12-23 23:59'), '2026-12-24 00:01')
ok('an hour that passed', when('Remind me to call Ana at 9 AM', '09:00'), '2026-12-24 09:00')
ok('an hour that passed, said now', when('Remind me at 9 AM, I am busy right now', '09:00'), '2026-12-24 09:00')
ok('still ahead', when('Remind me at 5 PM', '17:00'), '2026-12-23 17:00')
console.log('Voice for a title')
ok('Call René', isSpanish('Call René', 1), false)
ok('Llamar a René', isSpanish('Llamar a René', 1), true)
ok('Reunión', isSpanish('Reunión', 1), true)
console.log(failed ? `\n${failed} failed` : '\nAll good')
process.exit(failed ? 1 : 0)
