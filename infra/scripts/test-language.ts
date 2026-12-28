// Which language Pamina answers in: only a phrase in that language changes it, never a name with an accent.
//   npm run test:language    (no AWS, no cost)
import { check, contactNamed, spokenEmail, usefulNote } from '../lambda/actions'
import { guessAddress, namedWithPlus, plusWritten, resolveAddress, spokenAddress, writtenAddresses } from '../lambda/address'
import { agrees, asking, spoken, twiceInOneAnswer, emailReminder, heardInstead, lastReadBack, fixHalfDay, fixPast, fixTwelve, nothingAsked, hourPassed, languageHint, languageOf, rightName, sameTask, settled, yesToNothing, emailGone } from '../lambda/chat'
import { withButton } from '../lambda/mail'
import { scheduleOf } from '../lambda/scheduler'
import { isSpanish } from '../../src/lib/useVoice.js'
import { buildContext } from '../../src/lib/assistantContext.js'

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
const every = (repeat: string) => {
  const input = { title: 'x', date: '2026-12-23', time: '09:00', repeat }
  fixPast({ name: 'add_reminder', input } as never, 'Now: Wednesday (2026-12-23 13:28)', 'Remind me at 9 AM')
  return input.date
}
ok('every year on this day, its hour gone: still this day', every('yearly'), '2026-12-23')
ok('every Wednesday: still Wednesday', every('weekly'), '2026-12-23')
ok('every day: from tomorrow', every('daily'), '2026-12-24')
console.log('Names, notes and repeats')
const CTX = 'Now: Wednesday (2026-12-23 13:47)\nNames:\n- Genesis <gen@example.com>\n- Ana Ruiz <ana@example.com>\n'
ok('her contact is Genesis', rightName('Happy birthday, Kinesis!', 'gen@example.com', CTX), 'Happy birthday, Genesis!')
ok('another contact stays', rightName('Call Ana Ruiz about Business', 'gen@example.com', CTX), 'Call Ana Ruiz about Business')
ok('the title in other words is no note', usefulNote("Reminder of Kinesis's birthday", 'Happy birthday, Kinesis!'), '')
ok('a note that says more', usefulNote('Bring the blue folder', 'Meeting with Ana'), 'Bring the blue folder')
const cron = (repeat: string, date: string) => scheduleOf({ date, time: '13:50', tz: 'America/Guayaquil', repeat }, new Date('2026-12-23T12:00:00Z')).expression
ok('every month', cron('monthly', '2026-12-05'), 'cron(50 13 5 * ? *)')
ok('every year', cron('yearly', '2026-12-23'), 'cron(50 13 23 12 ? *)')
ok('the link is a button', withButton('A <b>\n\nhttps://x.y/?a=1&b=2\n', { url: 'https://x.y/?a=1&b=2', label: 'Add' }).includes('A &#60;b&#62;<br><br><a href="https://x.y/?a=1&#38;b=2"'), true)
console.log('A reminder for somebody else')
const late = (message: string, recent = message, date = '2026-12-24') => hourPassed({ date, time: '13:00' }, message, recent, CTX)
ok('1 PM passed, no day said', late('Remind Genesis at 1 PM'), true)
ok('she said tomorrow', late('Remind Genesis tomorrow at 1 PM'), false)
ok('she had said Thursday', late('At 1 PM', 'Remind Genesis on Thursday. At 1 PM'), false)
const other = async (message: string, last = '', input = {}) => {
  const r = await emailReminder('add_reminder', { title: 'Happy birthday, Kinesis!', date: '2026-12-24', time: '13:00', email: 'Genesis', ...input }, message, CTX, 'America/Guayaquil', undefined, false, last)
  return r && 'error' in r ? (/already passed today/.test(r.error) ? 'asks the day' : /hears it first/.test(r.error) && /Happy birthday, Genesis!/.test(r.error) ? 'reads it back' : r.error) : 'goes on'
}
const run = async () => {
ok('an hour that passed', await other('Send Genesis a birthday reminder at 1 PM'), 'asks the day')
ok('still ahead', await other('Send Genesis a birthday reminder at 5 PM', '', { date: '2026-12-23', time: '17:00' }), 'reads it back')
// (saying yes goes on to schedule it, which these tests have no AWS for)
const YES_ERROR = 'The email could not be scheduled. Tell her it failed and offer a normal reminder in the app instead.'
ok('yes', await other('Yes', 'It says "Happy birthday, Genesis!", tomorrow at 1 PM. Should I set it?', { confirmed: true }), YES_ERROR)
ok('no', await other('No, change the text', 'It says "Happy birthday, Genesis!". Should I set it?', { confirmed: true }), 'reads it back')
ok('yes before she finished reading it', await other('Sí, es justo para él.', 'Es para Genesis, a su correo gen@example.com, con el recordatorio "Happy…'), YES_ERROR)
ok('yes, cut after the name', await other('Yes', 'It is for Genesis, with the…'), YES_ERROR)
ok('cut short, "Perfecto" the model took as yes', await other('Perfecto.', 'Es para Genesis, con el…', { confirmed: true }), YES_ERROR)
ok('cut short, "Sounds good" the model took as yes', await other('Sounds good.', 'It is for Genesis, with the…', { confirmed: true }), YES_ERROR)
ok('cut short, "Perfecto" the model did not mark', await other('Perfecto.', 'Es para Genesis, con el…'), YES_ERROR)
ok('cut short, "Está bien, gracias"', await other('Está bien, gracias.', 'Es para Genesis, con el…'), YES_ERROR)
ok('cut short, "Bien, pero más tarde"', await other('Bien, pero más tarde.', 'Es para Genesis, con el…'), 'reads it back')
ok('"Perfecto" after the whole question', await other('Perfecto.', 'It says "Happy birthday, Genesis!", tomorrow at 1 PM. Should I set it?'), YES_ERROR)
for (const w of ['Sí', 'Dale.', 'Perfecto.', 'Está bien.', 'Confirmado.', 'Así está bien, gracias.', 'Sounds good.', "That's right.", 'Sure.', 'Okay, go ahead.', 'Envíalo.']) ok(`agrees: ${w}`, agrees(w), true)
for (const w of ['No.', 'Perfecto, pero a las 5.', 'Mejor mañana.', 'Wait.', 'Bien, cámbialo al lunes.', 'What time is it?', 'Recuérdale a Genesis mañana a la una su cita con el doctor.', 'Not right.']) ok(`does not agree: ${w}`, agrees(w), false)
ok('cut short, a new request the model marked confirmed', await other('Send Genesis a birthday reminder tomorrow at 1 PM', 'Genesis has the…', { confirmed: true }), 'reads it back')
ok('cut short, and she says something else', await other('Wait a moment', 'It is for Genesis, at gen@example.com, with the…'), 'reads it back')
ok('cut short, and she says no', await other('No, not that', 'It is for Genesis, at gen@example.com, with the…'), 'reads it back')
ok('cut before it said who', await other('Yes', 'It…'), 'reads it back')
ok('tomorrow, after the question', await other('Tomorrow is fine', '1 PM has already passed today. Send it tomorrow at 1 PM, or at another time today?'), YES_ERROR)
console.log('A yes that answers nothing (an email already sent is not drafted again)')
for (const [said, last, nothing] of [
  ['Sí.', 'Listo, el correo para Ana va en camino.', true],
  ['Yes, thanks.', 'Your email to Ana is on its way.', true],
  ['Sí.', 'El correo va en camino. ¿Necesitas algo más por ahora?', true],
  ['Ok', 'Listo, va en ca…', true],
  ['Sí.', '¿Quieres que le escriba un correo a Ana?', false],
  ['Sí.', 'El correo para Ana va en camino. ¿Preparo otro para Juan?', false],
  ['Sí.', '¿Quieres que le escriba a…', false],
  ['Sí, a Juan.', 'Listo, el correo para Ana va en camino.', false],
  ['Sí, y escríbele otro a Juan.', 'Listo, el correo para Ana va en camino.', false],
  ['Siete', 'Listo.', false],
] as const) ok(`"${said}" after "${last}"`, yesToNothing(said, last), nothing)
for (const [said, last, went] of [
  ['Sí.', 'Listo, el correo para Ana va en camino.', true],
  ['Ok, gracias', 'Listo, enviado a Ana.', true],
  ['Yes.', 'Your email to Ana is on its way. Anything else?', true],
  ['Sí.', 'Listo, agregué la tarea.', false],
  ['Sí.', 'Todavía no he enviado nada.', false],
  ['Sí, y otro a Juan', 'Listo, el correo para Ana va en camino.', false],
] as const) ok(`it went out: "${said}" after "${last}"`, emailGone(said, last), went)
console.log('The question is not the last thing said')
const HINT_ES = 'Listo, te lo recuerdo mañana a la una. Para Genesis, el recordatorio dirá "Happy birthday, Genesis!" y saldrá por correo mañana a la una de la tarde, una sola vez. ¿Lo confirmo? Si conectas tu Google Calendar, también lo pongo ahí.'
ok('a question before the Google Calendar hint', asking(HINT_ES).endsWith('¿Lo confirmo?'), true)
ok('a question and one more sentence', asking('1 PM already passed. Send it tomorrow, or today at another time? It says "Happy birthday".').endsWith('time?'), true)
ok('no question', asking('Done, it is set for tomorrow at 1 PM.'), '')
ok('a question long before the end', asking('Should I set it? ' + 'Then she went on about something else entirely. '.repeat(5)), '')
ok('cut short', asking('It is for Genesis. Should I…'), '')
ok('yes, with the hint after the question', await other('Sí.', HINT_ES), YES_ERROR)
ok('"Mañana", with a sentence after the question', await other('Mañana.', 'La una de la tarde de hoy ya pasó. ¿Lo mando para mañana a la una de la tarde, o para otra hora de hoy? El recordatorio para Genesis dirá "Happy birthday, Genesis!".'), YES_ERROR)
ok('"Mañana", after "ya pasaron"', await other('Mañana.', 'Las 6 de la mañana de hoy ya pasaron. ¿Lo mando para mañana a las 6 de la mañana, o para otra hora de hoy?'), YES_ERROR)
{
  // Already on her list: her "sí" after "Listo…" is not read back as if it were new
  const now = new Date(2026, 11, 23, 13, 47)
  const made = buildContext(now, { tasks: [], events: [], reminders: [{ id: 'a', title: 'Happy birthday, Genesis!', date: '2026-12-24', time: '13:00', detail: '', email: 'gen@example.com', emailId: 'pamina-x' }], names: ['Genesis <gen@example.com>'] }).text
  const r = await emailReminder('add_reminder', { title: 'Happy birthday, Genesis!', date: '2026-12-24', time: '13:00', email: 'Genesis' }, 'Sí.', made, 'America/Guayaquil', undefined, true, 'Listo, el recordatorio para Genesis llegará mañana a la una de la tarde.')
  ok('already set: not read back again', r && 'error' in r && /already on her list/.test(r.error), true)
}
ok('an address with a plus is read back whole', lastReadBack('For Ana, it goes by email to ana+work@example.com every Monday. Should I set it?', 'ana+work@example.com'), 'ana+work@example.com')
ok('a plain one', lastReadBack('It goes to gen@example.com. Should I set it?', 'gen@example.com'), 'gen@example.com')
ok('a corrected one still wins', lastReadBack('It goes to jen at example dot com. Should I set it?', 'gen@example.com'), 'jen@example.com')
console.log('The address of a draft')
const NAMES = 'Names:\n- Carlos <carlos@empresa.ec>\n- René <rene@mindfultech.ec>\n'
ok("a contact's whole line", spokenEmail('Carlos <carlos@empresa.ec>', NAMES), 'carlos@empresa.ec')
ok('name and address', spokenEmail('René rene@mindfultech.ec', NAMES), 'rene@mindfultech.ec')
ok('whole line, not a saved one', spokenEmail('Ana María <ana.maria@otra.com>', NAMES), 'ana.maria@otra.com')
ok('just the address', spokenEmail('carlos@empresa.ec', NAMES), 'carlos@empresa.ec')
ok('a plus sign said in Spanish', spokenEmail('juan más trabajo arroba empresa punto ec', NAMES), 'juan+trabajo@empresa.ec')
ok('…with a dot after it', spokenEmail('success más luis punto perez arroba empresa punto ec', NAMES), 'success+luis.perez@empresa.ec')
ok('…and in English', spokenEmail('juan plus work at empresa dot ec', NAMES), 'juan+work@empresa.ec')
ok('"más" that is not in the address', spokenEmail('uno más para ana arroba empresa punto ec', NAMES), 'unomasparaana@empresa.ec')
ok('dictated', spokenEmail('ana arroba empresa punto ec', NAMES), 'ana@empresa.ec')
ok('dictated, two words before the at', spokenEmail('ana maria arroba otra punto com', NAMES), 'anamaria@otra.com')
{
  const book = 'Names:\n- Carlos <carlos@empresa.ec>\n- Ana <ana@empresa.ec>\n- Luis Pérez <luis.perez@empresa.ec>\n'
  ok('the name she said, not a word that sounds like another', (await resolveAddress('Email Luis the agenda: budget review at ten and planning at two.', book)).address, 'luis.perez@empresa.ec')
  ok('a misheard name still finds its contact', (await resolveAddress('un correo para Carlo', book)).address, 'carlos@empresa.ec')
  ok('two names said: not sure which', (await resolveAddress('un correo para Ana y Carlos', book)).sure, false)
}
{
  const book = 'Names:\n- Carlos <carlos@empresa.ec>\n- Ana <ana@empresa.ec>\n'
  const first = 'Listo, el recordatorio para Carlos se enviará por correo mañana a las cuatro. La dirección es carlos@empresa.ec.'
  const second = 'Le enviaría el recordatorio a Ana por correo mañana a las cuatro de la tarde, con el texto "Enviar el contrato". ¿Lo confirmo?'
  ok('her yes is for the contact just read back, not the address said before', (await guessAddress(['Recuérdale a Carlos mañana a las 4 enviar el contrato.', 'Sí.', 'Y otro igual para Ana.', 'Sí.'], book, ['¿Lo confirmo?', first, second]))?.address, 'ana@empresa.ec')
  ok('the same contact: the address read back', (await guessAddress(['Recuérdale a Carlos mañana a las 4 enviar el contrato.', 'Sí.'], book, ['Va a carlos@empresa.ec.', 'Le enviaría el recordatorio a Carlos mañana a las cuatro. ¿Lo confirmo?']))?.address, 'carlos@empresa.ec')
  // Dictated in a message of its own, for somebody who is not a contact: all the words before "arroba" are the address
  const asks = ['¿Cuál es el correo de Marta?']
  ok('dictated with a dot: not just its last word', (await guessAddress(['Recuérdale a Marta mañana a las 9 enviar el informe.', 'Su correo es luis punto perez arroba empresa punto ec.'], book, asks))?.address, 'luis.perez@empresa.ec')
  ok('dictated with a plus and a dot', (await guessAddress(['Recuérdale a Marta mañana a las 9 enviar el informe.', 'Su correo es marta más trabajo punto ventas arroba empresa punto ec.'], book, asks))?.address, 'marta+trabajo.ventas@empresa.ec')
  ok('dictated in English', (await guessAddress(['Remind Marta tomorrow at 9 to send the report.', 'Her email is marta plus work at empresa dot ec.'], book, ["What is Marta's email?"]))?.address, 'marta+work@empresa.ec')
  ok('one word before the at, as before', (await guessAddress(['Recuérdale a Marta mañana a las 9 enviar el informe.', 'Su correo es marta arroba empresa punto ec.'], book, asks))?.address, 'marta@empresa.ec')
  ok('no contact named in the question: the address read back', (await guessAddress(['Mándale un correo a Carlos.', 'Sí.'], book, ['Va a carlos@empresa.ec.', '¿Lo envío?']))?.address, 'carlos@empresa.ec')
}
ok('a plus said aloud in Spanish', lastReadBack('Para Ana, mañana a las cuatro, a ana más trabajo arroba example punto com. ¿Lo confirmo?', 'ana+trabajo@example.com'), 'ana+trabajo@example.com')
ok('a plus said aloud in English', lastReadBack('It goes to ana plus work, at example dot com. Should I set it?', 'ana+work@example.com'), 'ana+work@example.com')
ok('"más" that is no plus sign', lastReadBack('Una vez más: va a ana arroba example punto com. ¿Lo confirmo?', 'ana@example.com'), 'ana@example.com')
{
  const book = 'Names:\n- Carlos <carlos@empresa.ec>\n- Ana <ana+work@empresa.ec>\n'
  ok('an address with a plus heard two replies ago', (await guessAddress(['Remind Ana tomorrow at 2 PM to send the invoice.', 'What address is that?', 'Yes.'], book, ["Ana's reminder goes to ana plus work, at empresa dot ec.", 'Should I set it?']))?.address, 'ana+work@empresa.ec')
}
{
  const book = 'Names:\n- Carlos <carlos@empresa.ec>\n- René <rene@empresa.ec>\n- Genesis <gen@otra.com>\n'
  ok("another contact's address at the same company, just said, is not hers", heardInstead('Listo, va a rene@empresa.ec.', 'carlos@empresa.ec', book), undefined)
  ok('nor one that is no contact, far from hers', heardInstead('La dirección es ventas@empresa.ec.', 'carlos@empresa.ec', book), undefined)
  ok('a spelling she corrected wins', heardInstead('It goes to jen at otra dot com. Should I set it?', 'gen@otra.com', book), 'jen@otra.com')
  ok('a dictated one that is no contact: what she heard', heardInstead('Va a anita arroba nueva punto com. ¿Lo confirmo?', 'ana@nueva.com', book), 'anita@nueva.com')
  ok('her yes to a read-back: the address she heard', heardInstead('Va a rene@empresa.ec. ¿Lo confirmo?', 'carlos@empresa.ec', book, true), 'rene@empresa.ec')
  ok('the same one: nothing to change', heardInstead('Va a carlos@empresa.ec. ¿Lo confirmo?', 'carlos@empresa.ec', book), undefined)
}
{
  const book = 'Names:\n- Carlos <carlos@empresa.ec>\n- Luis Pérez <luis.perez@empresa.ec>\n- Ana <ana+work@empresa.ec>\n'
  const asked = 'Le envío a Luis Pérez un recordatorio mañana a las 9. ¿Lo confirmo?'
  const spoken = 'Va a luis punto perez arroba empresa punto ec. ¿Lo confirmo?'
  ok('an address with a dot, said aloud, is the whole address', (await guessAddress(['Recuérdale a Luis mañana a las 9 la entrega.', '¿A qué correo va?', 'Sí.'], book, [asked, spoken]))?.address, 'luis.perez@empresa.ec')
  ok('and her yes to it is for the whole address', heardInstead(spoken, 'perez@empresa.ec', book, true), 'luis.perez@empresa.ec')
  const plus = plusWritten('Va a ana más work arroba empresa punto ec. ¿Lo confirmo?', ['ana+work@empresa.ec'])
  ok('with a plus said aloud, whatever the model made of it', heardInstead(plus, 'work@empresa.ec', book, true), 'ana+work@empresa.ec')
}
console.log('A draft for a saved contact')
{
  const book = 'Names:\n- Carlos <carlos@empresa.ec>\n- Ana <ana+work@empresa.ec>\n- Luis Pérez <luis.perez@empresa.ec>\n- Ana María <anamaria@otra.com>\n'
  ok('by first name', contactNamed('Luis', book), 'luis.perez@empresa.ec')
  ok('by surname, without the accent', contactNamed('perez', book), 'luis.perez@empresa.ec')
  ok('two with that name: not guessed', contactNamed('Ana', book), undefined)
  ok('nobody saved', contactNamed('Marta', book), undefined)
  const to = (input: Record<string, unknown>, context = book) => (check('draft_email', input, new Set(), context).action?.input as { to?: string } | undefined)?.to
  ok('only her name: the saved address', to({ to_name: 'Carlos', subject: 'Hola', body: 'Hola' }), 'carlos@empresa.ec')
  ok('an address given: that one', to({ to: 'otro@empresa.ec', to_name: 'Carlos', body: 'Hola' }), 'otro@empresa.ec')
  ok('the draft on screen already has one: kept', to({ to_name: 'Carlos', body: 'Hola otra vez' }, `${book}Email draft on her screen, not sent yet:\n- [d1] To: Carlos <carlos@nueva.com>\n  Subject: Hola\n  Body: Hola\n`), undefined)
  ok('the draft on screen has none: filled', to({ to_name: 'Carlos', body: 'Hola' }, `${book}Email draft on her screen, not sent yet:\n- [d1] To: (missing)\n  Subject: Hola\n  Body: Hola\n`), 'carlos@empresa.ec')
}
console.log('An address with a plus sign, said and written')
{
  const a = 'ana+work@empresa.ec'
  ok('said in Spanish', spokenAddress(a, true), 'ana más work arroba empresa punto e c')
  ok('said in English', spokenAddress(a, false), 'ana plus work at empresa dot e c')
  ok('written again on screen', writtenAddresses('Va a ana más work arroba empresa punto e c. ¿Lo envío?', [a]), `Va a ${a}. ¿Lo envío?`)
  ok('and from English', writtenAddresses('It goes to ana plus work at empresa dot ec. Should I send it?', [a]), `It goes to ${a}. Should I send it?`)
  ok('only its ending said, and this turn sends to it: the whole address', writtenAddresses('Preparé un correo para Ana, dirigido a work arroba empresa punto e c. ¿Lo envío?', [a], [a]), `Preparé un correo para Ana, dirigido a ${a}. ¿Lo envío?`)
  ok('the whole address is left alone', writtenAddresses(`Va a ${a}. ¿Lo envío?`, [a], [a]), `Va a ${a}. ¿Lo envío?`)
  {
    // Read back before anything is sent, with only the ending of the contact's address: she hears the whole address,
    // and her yes sets it for that address
    const plus = 'Names:\n- Carlos <carlos@empresa.ec>\n- Ana <success+ana@empresa.ec>\n'
    const asks = 'Listo, tu recordatorio quedó guardado. Para Ana, el recordatorio va por correo a ana arroba empresa punto e c, con el mismo texto. ¿Lo confirmo?'
    ok('the contact a reply names, with a plus in her address', namedWithPlus(asks, plus).join(), 'success+ana@empresa.ec')
    ok('…said whole in that reply', writtenAddresses(asks, ['success+ana@empresa.ec'], namedWithPlus(asks, plus)), asks.replace('ana arroba empresa punto e c', 'success+ana@empresa.ec'))
    ok('her yes is for the contact, not for the ending of her address', (await guessAddress(['Recuérdanos a Ana y a mí cada lunes a las 9 la reunión de equipo.', 'Sí.'], plus, [asks]))?.address, 'success+ana@empresa.ec')
    ok('a contact without a plus is not touched', namedWithPlus('Para Carlos, va por correo a carlos arroba empresa punto e c. ¿Lo confirmo?', plus).length, 0)
  }
  ok('not sent to in this turn: as the reply has it', writtenAddresses('Va a work arroba empresa punto e c.', [a]), 'Va a work arroba empresa punto e c.')
  ok('that ending is somebody else: theirs', writtenAddresses('Va a work arroba empresa punto e c.', [a, 'work@empresa.ec'], [a]), 'Va a work@empresa.ec.')
  ok('no plus: as before', writtenAddresses('Va a luis punto perez arroba empresa punto e c.', ['luis.perez@empresa.ec']), 'Va a luis.perez@empresa.ec.')
}
console.log('Hours the model gets wrong')
{
  const at = (message: string, input: Record<string, unknown>, earlier = '', name = 'add_reminder') => {
    const action = { name, input: { ...input } } as never
    fixHalfDay(action, message, 'Now: Sunday (2026-12-27 10:05)', false, earlier)
    fixTwelve(action, message)
    const i = (action as { input: Record<string, string> }).input
    return [i.date, i.time ?? i.start, i.end].filter(Boolean).join(' ')
  }
  ok('the day she named in the message before counts', at('a las nueve llamar al contador', { date: '2026-12-28', time: '09:00' }, 'Recuérdame mañana'), '2026-12-28 09:00')
  ok('no day anywhere: tonight', at('a las nueve llamar al contador', { date: '2026-12-28', time: '09:00' }), '2026-12-27 21:00')
  // "Recuérdame mañana llamar al banco" was noted as a task with an offer; her "A las 9" completes it, for tomorrow
  const noted = 'Listo, anoté la tarea de llamar al banco para mañana. Si me dices una hora, te pongo un recordatorio.'
  ok('noted as a task, waiting for the hour: not settled', settled(noted), false)
  ok('…in other words', settled('Listo, anoté la tarea de lavar el carro. Si quieres un recordatorio con hora, dime a qué hora.'), false)
  ok('…in English', settled("Done, I noted the task. Tell me a time if you want a reminder."), false)
  ok('…so the day named before still counts', at('A las 9.', { date: '2026-12-28', time: '09:00' }, settled(noted) ? '' : 'Recuérdame mañana llamar al banco.'), '2026-12-28 09:00')
  ok('a reminder that was set is settled', settled('Listo, te lo recuerdo mañana a las nueve de la mañana para llamar al banco. Si conectas tu Google Calendar, también lo pongo ahí.'), true)
  ok('…also when it names its time', settled('Done, I will remind you tomorrow at 9 AM. This time it rings once.'), true)
  ok('a question is not settled', settled('¿A qué hora te lo recuerdo?'), false)
  // (it is 10:05: eight in the morning is gone and eight in the evening is still ahead)
  ok('once, no day: tonight', at('Recuérdame a las 8 sacar la basura.', { date: '2026-12-28', time: '08:00' }), '2026-12-27 20:00')
  ok('every day: its morning stays', at('Recuérdame todos los días a las 8 tomar agua.', { date: '2026-12-28', time: '08:00', repeat: 'daily' }), '2026-12-28 08:00')
  ok('…also when the model starts it today', at('Recuérdame todos los días a las 8 tomar agua.', { date: '2026-12-27', time: '08:00', repeat: 'daily' }), '2026-12-28 08:00')
  ok('weekdays: its morning stays', at('Recuérdame de lunes a viernes a las 7 salir a caminar.', { date: '2026-12-28', time: '07:00', repeat: 'weekdays' }), '2026-12-28 07:00')
  ok('every other day (saved once): tomorrow morning stays', at('Recuérdame cada dos días a las 8 regar las plantas.', { date: '2026-12-28', time: '08:00' }), '2026-12-28 08:00')
  ok('every day, in English', at('Remind me every day at 8 to drink water.', { date: '2026-12-28', time: '08:00', repeat: 'daily' }), '2026-12-28 08:00')
  ok('every day at 5 is still the afternoon', at('Recuérdame todos los días a las 5 llamar a mamá.', { date: '2026-12-27', time: '05:00', repeat: 'daily' }), '2026-12-27 17:00')
  ok('12 AM is midnight', at('Remind me at 12 AM tomorrow to check the server.', { date: '2026-12-28', time: '12:00' }), '2026-12-28 00:00')
  ok('12 a.m.', at('at 12 a.m. tomorrow', { date: '2026-12-28', time: '12:00' }), '2026-12-28 00:00')
  ok('12 PM is noon', at('Remind me at 12 PM tomorrow to eat.', { date: '2026-12-28', time: '00:00' }), '2026-12-28 12:00')
  ok('medianoche', at('Recuérdame mañana a medianoche apagar el horno.', { date: '2026-12-28', time: '12:00' }), '2026-12-28 00:00')
  ok('mediodía stays', at('Recuérdame mañana al mediodía comer.', { date: '2026-12-28', time: '12:00' }), '2026-12-28 12:00')
  ok('12:30 PM stays', at('Remind me at 12:30 PM tomorrow', { date: '2026-12-28', time: '12:30' }), '2026-12-28 12:30')
  ok('a noon event keeps its length', at('Schedule lunch at 12 PM tomorrow', { date: '2026-12-28', start: '00:00', end: '01:00' }, '', 'add_event'), '2026-12-28 12:00 13:00')
  ok('just twelve: as the model had it', at('Recuérdame mañana a las 12 comer.', { date: '2026-12-28', time: '12:00' }), '2026-12-28 12:00')
}
console.log('She asks for nothing')
{
  // Her own reminder is saved ("Listo…") and the one for Ana waits for her yes, asked without a question mark
  const waits = 'Listo, tu recordatorio de la reunión de equipo se repetirá todos los lunes a las nueve de la mañana. Para Ana, el recordatorio va por correo a Ana, con el mismo texto y horario; dime si lo confirmo.'
  ok('"dime si lo confirmo" asks for her yes', asking(waits) !== '', true)
  ok('…so her yes is an answer, not a nod to something done', nothingAsked('Sí.', waits), false)
  ok('in English', asking("Your reminder is set. Ana's would go by email every Monday at 9. Let me know if I should set it.") !== '', true)
  ok('"confírmame y lo envío"', asking('El correo para Carlos está listo. Confírmame y lo envío.') !== '', true)
  ok('an offer of a time is no such request', asking('Listo, anoté la tarea de llamar al banco para mañana. Dime a qué hora y te pongo un recordatorio.'), '')
  ok('a plain confirmation is no such request', asking('Listo, te lo recuerdo mañana a las nueve de la mañana.'), '')
  ok('…and her "sí" after it asks for nothing', nothingAsked('Sí.', 'Listo, te lo recuerdo mañana a las nueve de la mañana.'), true)
}
{
  const asks = 'Es para Carlos, por correo: "Enviar el contrato", mañana a las 4:00 de la tarde, una sola vez. ¿Lo confirmo?'
  ok('"No, mejor no lo mandes" to what was only proposed asks for nothing', nothingAsked('No, mejor no lo mandes.', asks), true)
  ok('"No, better not"', nothingAsked('No, better not.', 'Carlos gets it by email tomorrow at 4 PM. Should I set it?'), true)
  ok('"No, actually never mind"', nothingAsked('No, actually never mind.', 'Carlos gets it by email tomorrow at 4 PM. Should I set it?'), true)
  ok('"No, mejor a las 5" is a change', nothingAsked('No, mejor a las 5.', asks), false)
  ok('"No, mejor mándaselo a Ana" is a change', nothingAsked('No, mejor mándaselo a Ana.', asks), false)
  ok('second thoughts said aloud are not heard', spoken("Entendido, no envío nada. ¿Quieres que lo deje sin programar? Wait, I shouldn't ask a follow-up question. Corrected: Entendido, no lo envío."), 'Entendido, no lo envío.')
  ok('an ordinary reply is left alone', spoken('Listo, te lo recuerdo mañana a las nueve.'), 'Listo, te lo recuerdo mañana a las nueve.')
  ok('"espera" in an ordinary reply is left alone', spoken('Claro, espera, lo busco: tienes una reunión a las tres.'), 'Claro, espera, lo busco: tienes una reunión a las tres.')
}
{
  const lunch = { name: 'add_event', input: { title: 'Lunch with the team', date: '2027-01-01', start: '12:00', end: '13:00', allDay: false, calendar: 'work' } }
  ok('the same event twice in one answer is saved once', twiceInOneAnswer({ ...lunch, input: { ...lunch.input } }, [lunch]), true)
  ok('another event the same day is saved', twiceInOneAnswer({ ...lunch, input: { ...lunch.input, start: '15:00', end: '16:00' } }, [lunch]), false)
  ok('the first one is saved', twiceInOneAnswer(lunch, []), false)
  {
    const list = 'Open tasks:\n- [t1] Comprar pan (medium priority)\n- [t2] Pagar el alquiler (high priority, due tomorrow)\n\nUpcoming reminders:\n- none'
    ok('a task that is already on her list', sameTask({ title: 'comprar pan' }, list), 't1')
    ok('a task with a day that is already on her list', sameTask({ title: 'Pagar el alquiler.' }, list), 't2')
    ok('a task this same request deletes is no twin', sameTask({ title: 'Comprar pan' }, list, ['t1']), undefined)
    ok('another task is new', sameTask({ title: 'Comprar café' }, list), undefined)
    ok('no tasks, no twin', sameTask({ title: 'Comprar pan' }, 'Open tasks:\n- none'), undefined)
  }
  ok('a delete is never dropped', twiceInOneAnswer({ name: 'delete_item', input: { ref: 'r1' } }, [{ name: 'delete_item', input: { ref: 'r1' } }]), false)
}
ok('she took it back in the same message', nothingAsked('Recuérdame mañana a las 9 llamar al banco. No, mejor no, déjalo.'), true)
ok('in English', nothingAsked('Remind me tomorrow at 9 to call the bank. Actually, never mind.'), true)
ok('a request that only mentions leaving something', nothingAsked('Recuérdame mañana a las 9 decirle a Juan que mejor no venga el lunes.'), false)
ok('a plain request', nothingAsked('Recuérdame mañana a las 9 llamar al banco.'), false)
ok('taking back what was already saved is a request', nothingAsked('Recuérdame mañana a las 9 llamar al banco. No, mejor no, déjalo.', 'Listo, te lo recuerdo mañana a las nueve.'), false)
const DONE_ES = 'Listo, Carlos recibirá por correo el recordatorio mañana a las seis de la tarde.'
const ASK_ES = 'Le enviaré a Carlos un recordatorio mañana a las cuatro de la tarde. ¿Lo confirmo?'
const CUT_ES = 'Le enviaré a Carlos un recordatorio por correo mañana a…'
ok('"Sí" after it was done', nothingAsked('Sí.', DONE_ES), true)
ok('"Perfecto, gracias" after it was done', nothingAsked('Perfecto, gracias.', DONE_ES), true)
ok('"Sí" to the question is an answer', nothingAsked('Sí.', ASK_ES), false)
ok('"Perfecto" that cut the reading is an answer', nothingAsked('Perfecto.', CUT_ES), false)
ok('"Sí, y otro para Ana" after it was done', nothingAsked('Sí, y pon otro para Ana el martes a las tres.', DONE_ES), false)
ok('"No, mejor no lo mandes" to the question', nothingAsked('No, mejor no lo mandes.', ASK_ES), true) // "mejor no" drops it; "mejor a las 5" is a change
ok('"No, no lo mandes" to the question', nothingAsked('No, no lo mandes.', ASK_ES), true)
ok('"No, espera, no lo mandes" that cut the reading', nothingAsked('No, espera, no lo mandes.', CUT_ES), true)
ok('"No." to the question', nothingAsked('No.', ASK_ES), true)
ok('"Never mind" to the question', nothingAsked('No, never mind.', 'It goes to Carlos tomorrow at 4 PM. Should I set it?'), true)
ok('"No, a las cinco" is a change', nothingAsked('No, a las cinco.', ASK_ES), false)
ok('"No, bórralo" names something saved', nothingAsked('No, bórralo.', ASK_ES), false)
ok('"No lo mandes" about something saved', nothingAsked('No, no lo mandes.', DONE_ES), false)
console.log('Voice for a title')
ok('Call René', isSpanish('Call René', 1), false)
ok('Llamar a René', isSpanish('Llamar a René', 1), true)
ok('Reunión', isSpanish('Reunión', 1), true)
console.log(failed ? `\n${failed} failed` : '\nAll good')
process.exit(failed ? 1 : 0)
}
run()
