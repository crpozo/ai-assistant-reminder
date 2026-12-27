// Actions the assistant can take on the user's dashboard. The model calls them as Bedrock tools;
// this file checks each call, and the web app applies the accepted ones to the user's data.
import type { Tool } from '@aws-sdk/client-bedrock-runtime'

export interface Action {
  name: string
  input: Record<string, unknown>
}

const DATE = { type: 'string', description: 'Day as YYYY-MM-DD' }
const TIME = { type: 'string', description: '24-hour time as HH:MM' }

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON Schema is free-form
const spec = (name: string, description: string, properties: Record<string, any>, required: string[]): Tool => ({
  toolSpec: { name, description, inputSchema: { json: { type: 'object', properties, required } } },
})

// Reminders that come again and again
export const REPEATS = ['daily', 'weekdays', 'weekly', 'monthly', 'yearly']
/** "every day", "Monday to Friday", "every Friday" (the weekday of its first day), as the app's list says it. */
export function repeatWords(repeat: unknown, date: unknown): string {
  if (repeat === 'daily') return 'every day'
  if (repeat === 'weekdays') return 'Monday to Friday'
  if (typeof date !== 'string') return ''
  const on = (o: Intl.DateTimeFormatOptions) => new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', { ...o, timeZone: 'UTC' })
  if (repeat === 'monthly') return `every month on day ${Number(date.slice(8))}`
  if (repeat === 'yearly') return `every ${on({ month: 'long', day: 'numeric' })}`
  if (repeat !== 'weekly') return ''
  return `every ${on({ weekday: 'long' })}`
}

const FILLER = new Set('a an the of for to in on at s is are it her his my your reminder remind recordatorio recordar recuerda recuerdo un una el la los las de del al para por en que es su sus tu mi'.split(' '))
/** A note that adds nothing to the title ("Happy birthday, Ana!" / "Reminder of Ana's birthday") is left out. */
export function usefulNote(note: unknown, title: string): string {
  const words = (t: string) => t.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().split(/[^\p{L}\d]+/u).filter(Boolean)
  const text = typeof note === 'string' ? note.trim().slice(0, 200) : ''
  const said = new Set(words(title))
  return words(text).every((w) => said.has(w) || FILLER.has(w)) ? '' : text
}

export const TOOLS: Tool[] = [
  spec(
    'add_event',
    'Put a meeting or event on the calendar. With guests, they are invited (Google Calendar emails the invitation; without Google, people who use the Hey Reminders app get it on their calendar there): the result says who was, and when she must confirm your read-back first.',
    {
      title: { type: 'string' },
      date: DATE,
      start: { ...TIME, description: 'Start time, 24-hour HH:MM. Omit only for all-day events.' },
      end: { ...TIME, description: 'End time, 24-hour HH:MM. If the user gave no end or duration, use one hour after start.' },
      all_day: { type: 'boolean' },
      calendar: { type: 'string', enum: ['work', 'board', 'personal', 'travel'], description: 'Default work.' },
      location: { type: 'string' },
      guests: {
        type: 'array',
        items: { type: 'string' },
        description:
          'The people she wants invited ("invita a Carlos y a Ana") and, when Google Calendar is connected, the person or people the meeting is with ' +
          '("reunión con Renate", "meeting with Ana and Luis"): each person\'s name as she said it, or the address words exactly as heard ' +
          '("ana arroba empresa punto e c"). Never invent an address. Omit for a team, a company or a group ("con marketing", "with the board"), ' +
          'and when she says not to invite them.',
      },
      meet: { type: 'boolean', description: 'true when she wants a video call link ("con enlace de Meet", "a video call", "virtual").' },
      repeat: {
        type: 'string',
        enum: REPEATS,
        description:
          'Only when it happens again and again: daily ("todos los días"), weekdays ("de lunes a viernes"), weekly ("todos los jueves", "every Monday"), monthly ("cada mes") or yearly ("cada año", birthdays). ' +
          'date is then the first day it comes (for weekly, the next such weekday). Leave it out for an event that happens once.',
      },
      confirmed: { type: 'boolean', description: 'true only when calling it again after she said yes to your read-back of the guests.' },
    },
    ['title', 'date']
  ),
  spec(
    'add_task',
    'Add a to-do item.',
    {
      title: { type: 'string' },
      priority: { type: 'string', enum: ['high', 'medium', 'low'], description: 'Default medium; high if urgent.' },
      due: { ...DATE, description: 'Due day as YYYY-MM-DD, if the user gave one.' },
    },
    ['title']
  ),
  spec(
    'add_reminder',
    'Remind the user of something at a given day and time. When she wants it by email ("por correo", "send me an email"), ' +
      'also give email: the reminder is then emailed at that time, after she confirms the address.',
    {
      title: { type: 'string' },
      date: DATE,
      time: TIME,
      note: { type: 'string', description: 'Only details she gave that the title does not say. Leave it out otherwise: never the title in other words.' },
      repeat: {
        type: 'string',
        enum: REPEATS,
        description:
          'Only when she wants it again and again: daily ("todos los días", "every day"), weekdays ("de lunes a viernes", "every weekday"), weekly ' +
          '("cada lunes", "every Monday"), monthly ("el 5 de cada mes") or yearly ("cada año", "every December 23"). date is then the first day it comes (for weekly, the next such weekday). Leave it out for a reminder that comes once.',
      },
      email: {
        type: 'string',
        description:
          'Only when she wants the reminder by email: the address exactly as she said it (even garbled, like "ana arroba empresa punto e c"), ' +
          'or just the name of the person if she said a name ("a Carlos"). Never invent one.',
      },
      mine: {
        type: 'boolean',
        description: 'true when the email is her own address (she said "my email is…", "send it to me").',
      },

      confirmed: {
        type: 'boolean',
        description: 'true only when calling it again after she said yes to your read-back of this emailed reminder.',
      },
    },
    ['title', 'date', 'time']
  ),
  spec(
    'complete_task',
    'Mark an existing task as done. Also for a reminder she says she already did or wants marked as done: it comes off her reminders.',
    { ref: { type: 'string', description: 'The task ref from the context, like t2 (or the reminder ref, like r1).' } },
    ['ref']
  ),
  spec(
    'delete_item',
    'Delete an existing event, task, reminder or remembered fact (also used to cancel a meeting).',
    { ref: { type: 'string', description: 'The ref from the context: e1 events, t1 tasks, r1 reminders, m1 memories.' } },
    ['ref']
  ),
  spec(
    'set_timer',
    'Start a countdown timer that rings and speaks when it ends.',
    { minutes: { type: 'number' }, seconds: { type: 'number' }, label: { type: 'string', description: 'What the timer is for.' } },
    []
  ),
  spec(
    'remember',
    'Save a lasting fact or preference about the user for future conversations (people, preferences, context).',
    { fact: { type: 'string', description: 'One short sentence about the user, in third person: "Prefers meetings after 10 AM." or "Her assistant is Laura."' } },
    ['fact']
  ),
  spec(
    'quiet_mode',
    'Stop answering and just listen, when the user asks for silence ("be quiet for five minutes", "stop talking"). The assistant wakes when called by name or when the time is up.',
    { minutes: { type: 'number', description: 'How long; omit if no time was given.' } },
    []
  ),
  spec(
    'voice_settings',
    'Change how the assistant answers: text only on screen, or back to voice. (Its speaking speed can\'t be changed.)',
    {
      text_only: { type: 'boolean', description: 'true = no voice, text on screen only; false = voice again.' },
    },
    []
  ),
  spec(
    'draft_email',
    'Write an email draft that appears on her screen for review. Nothing is sent until she confirms. ' +
      'Call it again to change the draft (only the fields that change).',
    {
      to: {
        type: 'string',
        description:
          'Recipient email address, only if she said it or it is in the remembered facts. Spoken addresses become ' +
          'written ones: "carlos at gmail dot com" is carlos@gmail.com. Never invent one.',
      },
      to_name: { type: 'string', description: 'Recipient name, if known.' },
      subject: { type: 'string', description: 'Short subject line.' },
      body: { type: 'string', description: 'The email text, ready to send, in the language she asked for. No signature placeholders.' },
    },
    []
  ),
  spec('send_email', 'Send the email draft that is on her screen ([d1] in the context), only after she clearly confirms.', {}, []),
  spec('discard_email', 'Throw away the email draft on her screen.', {}, []),
  spec(
    'end_conversation',
    'Hang up when the user says goodbye or that they are done. Always say a short goodbye in the reply.',
    {},
    []
  ),
]

const isDate = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v))
const isTime = (v: unknown) => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v)
const text = (v: unknown, max = 140) => (typeof v === 'string' ? v.trim().slice(0, max) : '')

export const EMAIL = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[a-z]{2,}$/i

// Letters spelled out loud, in Spanish and English ("ere e ene e", "punto e ce")
const LETTERS: Record<string, string> = {
  a: 'a', be: 'b', ce: 'c', de: 'd', e: 'e', efe: 'f', ge: 'g', hache: 'h', i: 'i', jota: 'j', ka: 'k', ele: 'l',
  eme: 'm', ene: 'n', o: 'o', pe: 'p', cu: 'q', erre: 'r', ere: 'r', ese: 's', te: 't', u: 'u', uve: 'v', ve: 'v',
  equis: 'x', ye: 'y', zeta: 'z', ceta: 'z', bee: 'b', cee: 'c', see: 'c', dee: 'd', ef: 'f', gee: 'g', aitch: 'h',
  jay: 'j', kay: 'k', em: 'm', pee: 'p', cue: 'q', ar: 'r', tee: 't', vee: 'v', ex: 'x', zee: 'z', zed: 'z',
}
/** A run of two or more spelled letters becomes the letters themselves. */
function spelled(t: string): string {
  const tokens = t.replace(/\b(doble (ve|u)|double you)\b/g, 'w').split(/\s+/)
  const out: string[] = []
  for (let i = 0; i < tokens.length; ) {
    let j = i
    while (j < tokens.length && (LETTERS[tokens[j]] || /^[a-z]$/.test(tokens[j]))) j++
    if (j - i >= 2) {
      out.push(tokens.slice(i, j).map((w) => LETTERS[w] ?? w).join(''))
      i = j
    } else out.push(tokens[i++])
  }
  return out.join(' ')
}

const LEAD_IN = new Set(
  'en el la mi su tu correo email mail e-mail direccion es seria sería is the address a para to de del its it\'s send sent envialo manda mandalo al'.split(' ')
)

// How the big providers come out of speech recognition
const PROVIDERS: [RegExp, string][] = [
  [/\b(g ?mail|ge ?mail|gi ?meil|yi ?meil|ji ?meil|g ?meil|gmeil|jimeil|yimeil|gemail)\b/g, 'gmail'],
  [/\b(hot ?mail|jot ?mail|hot ?meil|jotmeil)\b/g, 'hotmail'],
  [/\b(out ?look|aut ?luk|out ?luk|autlook)\b/g, 'outlook'],
  [/\b(yahoo|yahu|yajoo|ya ?ju)\b/g, 'yahoo'],
  [/\b(i ?cloud|ai ?cloud|ai ?claud|icloud)\b/g, 'icloud'],
]

/** Addresses we already know: from the context (her contacts) and the app's own sender. */
/** The address of the one saved contact a name names ("Ana", "Luis Pérez"), by a word of the name said exactly. */
export function contactNamed(name: string, context: string): string | undefined {
  const plain = (t: string) => t.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
  const words = plain(name).split(/[^\p{L}]+/u).filter((w) => w.length >= 3)
  if (!words.length) return undefined
  const found = new Set<string>()
  for (const [, who, address] of context.matchAll(/^- (.+?) <([^<>\s]+@[^<>\s]+)>/gmu)) {
    if (plain(who).split(/[^\p{L}]+/u).some((w) => words.includes(w))) found.add(address.toLowerCase())
  }
  return found.size === 1 ? [...found][0] : undefined
}

export function knownAddresses(context: string): string[] {
  const env = `${process.env.MAIL_FROM ?? ''} ${process.env.MAIL_REPLY_TO ?? ''}`
  const found = `${context} ${env}`.match(/[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}/gi) ?? []
  return [...new Set(found.map((a) => a.toLowerCase()))]
}

export const editDistance = (a: string, b: string): number => {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)])
  for (let j = 1; j <= b.length; j++) d[0][j] = j
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
  return d[a.length][b.length]
}

/** Names are what speech recognition gets wrong ("renee" for "rene"): one or two letters off a known
 * address at the same domain means that address. */
function closestKnown(address: string, context: string): string {
  const [user, domain] = address.split('@')
  let best = address
  let bestD = 3
  for (const k of knownAddresses(context)) {
    const [ku, kd] = k.split('@')
    if (kd !== domain) continue
    const d = editDistance(user, ku)
    if (d < bestD && d <= Math.max(1, Math.floor(ku.length / 3))) {
      best = k
      bestD = d
    }
  }
  return best
}

/** Domains we already know: from addresses in the context and the app's own sender. */
function knownDomains(context: string): string[] {
  const env = `${process.env.MAIL_FROM ?? ''} ${process.env.MAIL_REPLY_TO ?? ''}`
  const found = `${context} ${env}`.match(/[a-z0-9._%+-]+@([a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,})/gi) ?? []
  return [...new Set(found.map((a) => a.split('@')[1].toLowerCase()))]
}

/**
 * Turns a dictated address into a written one: "Ana arroba empresa punto ec" → ana@empresa.ec.
 * Speech recognition often garbles the ending (".ec" heard as ". .s."), so a domain whose name matches
 * one we already know is completed from it.
 */
export function spokenEmail(raw: string, context = ''): string {
  // A contact's whole line ("Carlos <carlos@x.com>", "Carlos carlos@x.com") instead of just the address: the address
  // in it is the address. Run together as dictation, it would come out as carloscarlos@x.com, somebody else's.
  const inside = raw.match(/<\s*([a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,})\s*>/i)?.[1]
  if (inside) return closestKnown(inside.toLowerCase(), context)
  const tokens = raw.toLowerCase().split(/[\s<>()"',;]+/).map((t) => t.replace(/[.:]+$/, ''))
  const saved = knownAddresses(context).filter((k) => tokens.includes(k))
  if (saved.length === 1) return saved[0]
  let a = spelled(
    raw
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .replace(/(\S)@/g, '$1 @ ')
      .replace(/@(\S)/g, ' @ $1')
  )
  for (const [wrong, right] of PROVIDERS) a = a.replace(wrong, right)
  // Words around the address ("el correo es ana arroba…", "send it to ana at…")
  const lead = a.split(/\s+/)
  while (lead.length > 1 && LEAD_IN.has(lead[0])) lead.shift()
  a = lead
    .join(' ')
    .replace(/\s+(arroba|at|@)\s+/g, '@')
    // "juan más trabajo arroba…", "juan plus work at…": a plus sign in the part before the @
    .replace(/\s+(mas|plus)\s+(?=[^@\s]+(\s+(punto|dot|guion bajo|underscore|guion|dash|hyphen)\s+[^@\s]+)*@)/g, '+')
    .replace(/\s*\b(punto|dot)\b\s*/g, '.')
    .replace(/\s*\b(guion bajo|underscore)\b\s*/g, '_')
    .replace(/\s*\b(guion|dash|hyphen)\b\s*/g, '-')
    .replace(/[\s,;:"'<>()]+/g, '')
    .replace(/\.{2,}/g, '.')
    .replace(/^\.+|\.+$/g, '')
  a = a.replace(/@\.+/, '@').replace(/\.+@/, '@').replace(/\.(con|cum|comm|calm)$/, '.com')
  if (EMAIL.test(a)) return closestKnown(a, context)
  // Misheard ending ("empresa.s", "empresa"): complete it from a known domain with the same name
  const at = a.indexOf('@')
  if (at > 0) {
    const user = a.slice(0, at)
    const name = a.slice(at + 1).split('.')[0]
    const known = knownDomains(context).find((d) => d.split('.')[0] === name)
    if (known) return closestKnown(`${user}@${known}`, context)
  }
  return a
}

/**
 * Returns the cleaned action, or an error the model can relay to the user.
 * `drafted`: an email was drafted earlier in this same request (it must be confirmed first).
 */
/** A reminder for her, not one that is emailed to somebody else. */
export function forHerself(i: Record<string, unknown>): boolean {
  if (typeof i.email === 'string' && i.email) return i.mine === true
  return true
}

export function check(
  name: string,
  raw: unknown,
  refs: Set<string>,
  context = '',
  drafted?: Action,
  direct = false
): { action?: Action; error?: string; note?: string } {
  const i = (raw ?? {}) as Record<string, unknown>
  const title = text(i.title)
  switch (name) {
    case 'add_event': {
      if (!title || !isDate(i.date)) return { error: 'An event needs a title and a date.' }
      const allDay = i.all_day === true || (!i.start && !i.end)
      if (!allDay && !isTime(i.start)) return { error: 'Ask the user what time the event starts.' }
      let end = isTime(i.end) ? (i.end as string) : ''
      if (!allDay && (!end || end <= (i.start as string))) {
        const [h, m] = (i.start as string).split(':').map(Number)
        end = `${String(Math.min(h + 1, 23)).padStart(2, '0')}:${String(h + 1 > 23 ? 59 : m).padStart(2, '0')}`
      }
      const calendar = ['work', 'board', 'personal', 'travel'].includes(i.calendar as string) ? i.calendar : 'work'
      // Guests arrive here already worked out to addresses and confirmed by her (see guests.ts)
      const guests = Array.isArray(i.guests) ? [...new Set(i.guests.filter((g): g is string => typeof g === 'string' && EMAIL.test(g)).map((g) => g.toLowerCase()))].slice(0, 20) : []
      // Invitations and video links are Google's: only when she is signed in with Google
      const google = /^Google Calendar: connected/m.test(context)
      const meet = i.meet === true && google
      // ...or the app's own, for guests who use it themselves (set by viaApp in guests.ts, never by the model)
      const viaApp = !google && i.inApp === true && guests.length > 0
      const repeat = REPEATS.includes(i.repeat as string) ? (i.repeat as string) : undefined
      const said = [
        repeat ? `It repeats ${repeatWords(repeat, i.date)}: say so.` : '',
        guests.length && google ? `Google emails the invitation to ${guests.join(', ')}: say who was invited, by name.` : '',
        meet ? 'It has a Google Meet link: say so.' : '',
        i.meet === true && !google ? 'No video link was added: she is not signed in with Google. Say so in a few words.' : '',
      ].filter(Boolean)
      return {
        action: {
          name,
          input: {
            title,
            date: i.date,
            start: allDay ? null : i.start,
            end: allDay ? null : end,
            allDay,
            calendar,
            location: text(i.location) || undefined,
            ...(guests.length && (google || viaApp) ? { guests } : {}),
            ...(viaApp ? { inApp: true, ...(i.again === true ? { again: true } : {}) } : {}),
            ...(meet ? { meet } : {}),
            ...(repeat ? { repeat } : {}),
          },
        },
        note: said.length ? `Saved. ${said.join(' ')}` : undefined,
      }
    }
    case 'add_task': {
      if (!title) return { error: 'A task needs a title.' }
      const priority = ['high', 'medium', 'low'].includes(i.priority as string) ? i.priority : 'medium'
      return { action: { name, input: { title, priority, due: isDate(i.due) ? i.due : '' } } }
    }
    case 'add_reminder': {
      if (!title || !isDate(i.date) || !isTime(i.time)) return { error: 'No day and time for a reminder: do not ask. Call add_task with this title instead (due = the day, if she gave one), then say in one short sentence that you noted it and she can tell you a time if she wants a reminder.' }
      // email: already resolved to a checked address by the caller (see address.ts)
      const email = typeof i.email === 'string' && EMAIL.test(i.email) ? i.email.toLowerCase() : undefined
      const emailId = email && typeof i.emailId === 'string' && /^pamina-[0-9a-f-]{36}$/.test(i.emailId) ? i.emailId : undefined
      const repeat = REPEATS.includes(i.repeat as string) ? (i.repeat as string) : undefined
      const sent: Record<string, unknown> = emailId ? { email, emailId, ...(i.push === true ? { push: true } : {}), ...(i.mine === true ? { mine: true } : {}) } : {}
      const input = { title, date: i.date, time: i.time, note: usefulNote(i.note, title), ...(repeat ? { repeat } : {}), ...sent }
      const again = repeat ? ` It repeats ${repeatWords(repeat, i.date)} at that time: say so in your confirmation.` : ''
      // ("un cuarto para las diez" saved as 09:45 and confirmed as "nueve y cuarto": the minutes she hears are the ones saved)
      const [hh, mm] = String(i.time).split(':').map(Number)
      const clock = `${((hh + 11) % 12) + 1}:${String(mm).padStart(2, '0')}`
      const exact = mm
        ? ` It is set for ${i.time}. Say that time in your confirmation as "${clock} ${hh < 12 ? 'de la mañana' : hh < 19 ? 'de la tarde' : 'de la noche'}" / "${clock} ${hh < 12 ? 'AM' : 'PM'}", written with those digits: never the time of another reminder, and never her words for it.`
        : ''
      // Her own reminders also go on her Google Calendar (see reminderEvents in chat.ts)
      const hers = forHerself(input)
      const google = /^Google Calendar: connected/m.test(context)
      const cal = !hers
        ? email
          ? sent.push && !google
            ? ''
            : google
            ? ` It is also put on her Google Calendar at that time with ${email} invited: Google sends that person the calendar invitation, to accept or not. Say so in a few words ("y le mandé la invitación de calendario", "and I sent them the calendar invitation").`
            : i.linked === false
              ? ''
              : ` ${email} also gets an email now with a link that puts it on their own calendar: say so in a few words ("y le mandé un enlace para ponerlo en su calendario", "and I sent them a link to add it to their calendar").`
          : ''
        : google
          ? ' It is also put on her Google Calendar at that time: say so in a few words ("y lo puse en tu calendario de Google", "and it is on your Google Calendar too").'
          : ' After your confirmation add exactly one short sentence, unless you already said it earlier in this conversation: "Si conectas tu Google Calendar, también lo pongo ahí." / "If you connect your Google Calendar, I\'ll put it there too." Say nothing else about Google.'
      return {
        action: { name, input },
        note: emailId
          ? `Saved. ${sent.push ? `${email} uses this app, so it reaches them as a notification on their phone at that time, not by email: say it is a notification.` : `The email will go to ${email} at that time.${i.both === true ? ' She also gets it as a notification on her phone: say both in a few words.' : ' Say it goes by email.'}`}${exact}${again}${cal} Confirm it in one short sentence.`
          : `Saved.${exact}${again}${cal}`,
      }
    }
    case 'set_timer': {
      const secs = Math.round((Number(i.minutes) || 0) * 60 + (Number(i.seconds) || 0))
      if (!(secs >= 5 && secs <= 6 * 3600)) return { error: 'Ask the user how long the timer should be.' }
      return { action: { name, input: { seconds: secs, label: text(i.label, 60) || 'Timer' } } }
    }
    case 'remember': {
      const fact = text(i.fact, 200)
      if (!fact) return { error: 'Nothing to remember.' }
      return { action: { name, input: { fact } } }
    }
    case 'quiet_mode': {
      const minutes = Number(i.minutes)
      return { action: { name, input: { minutes: minutes > 0 && minutes <= 240 ? Math.round(minutes) : null } } }
    }
    case 'voice_settings': {
      const textOnly = typeof i.text_only === 'boolean' ? i.text_only : undefined
      if (textOnly === undefined) return { error: 'Only text-only or voice can be changed: her speaking speed is fixed. Say so in one sentence.' }
      return { action: { name, input: { textOnly } } }
    }
    case 'end_conversation':
      return { action: { name, input: {} } }
    case 'draft_email': {
      const heard = text(i.to, 160)
      const to = heard ? spokenEmail(heard, context) : ''
      const valid = EMAIL.test(to)
      // Only a name ("un correo a Ana") and she saved that person: the draft goes to that address, so the reply never
      // makes one up. (Not over a recipient the draft on her screen already has.)
      const saved = !heard && !/^- \[d1\] To: (?!\(missing\))/m.test(context) && !(drafted?.input as { to?: string } | undefined)?.to ? contactNamed(text(i.to_name, 80), context) : undefined
      if (saved) {
        return {
          action: { name, input: { to: saved, toName: text(i.to_name, 80) || undefined, subject: text(i.subject, 150) || undefined, body: text(i.body, 3000) || undefined } },
          note: `The recipient is her saved contact, at ${saved}: that is the address of this draft. If you say the address, say exactly that one.`,
        }
      }
      const input = {
        to: valid ? to : undefined,
        toName: text(i.to_name, 80) || undefined,
        subject: text(i.subject, 150) || undefined,
        body: text(i.body, 3000) || undefined,
      }
      if (!input.to && !input.toName && !input.subject && !input.body) return { error: 'Nothing to draft.' }
      // Never refuse the draft over a misheard address: it goes on screen without it
      const note =
        heard && !valid
          ? `The address was not clear ("${heard}"), so the draft has no recipient yet. Ask her in one short question to say just the address again, slowly, or to type it in the To field.`
          : undefined
      return { action: { name, input }, note }
    }
    case 'send_email': {
      if (drafted) {
        // Drafted in this same turn: only when she asked to send it straight away, and the address is clear
        if (!direct) return { error: 'Read the draft back to her (recipient and subject) and ask her to confirm before sending.' }
        if (!(drafted.input as { to?: string }).to) return { error: 'The draft has no recipient address yet. Ask her for it.' }
        return { action: { name, input: {} } }
      }
      if (!refs.has('d1')) {
        // "Send it now" right after an email reminder: those go out by themselves at their time
        if (/\(by (email|notification) to /.test(context)) {
          return { error: 'There is no email draft to send. A reminder email goes out by itself at the reminder time. Tell her when it will arrive; if she wants it now, offer to move the reminder to now.' }
        }
        return { error: 'There is no email draft on screen. Draft it first.' }
      }
      if (/^- \[d1\] To: \(missing\)/m.test(context)) {
        return { error: 'The draft has no recipient address. Ask her to spell it, or to type it in the To field on screen.' }
      }
      return { action: { name, input: {} } }
    }
    case 'discard_email':
      return refs.has('d1') ? { action: { name, input: {} } } : { error: 'There is no email draft.' }
    case 'complete_task':
    case 'delete_item': {
      const ref = text(i.ref, 10)
      // Reminders have no "done" state: one she already took care of simply comes off the list
      if (name === 'complete_task' && refs.has(ref) && ref.startsWith('r')) {
        return { action: { name: 'delete_item', input: { ref } }, note: 'Marked as done: that reminder is off her list now. Confirm it as done.' }
      }
      if (!refs.has(ref) || (name === 'complete_task' && !ref.startsWith('t'))) {
        return { error: 'That item is not in the list. Tell the user you could not find it.' }
      }
      return { action: { name, input: { ref } } }
    }
    default:
      return { error: 'Unknown action.' }
  }
}

/** Refs the app put in the context, like [t1] or [e3]. */
export const refsIn = (context = '') => new Set([...context.matchAll(/\[([termd]\d{1,3})\]/g)].map((m) => m[1]))
