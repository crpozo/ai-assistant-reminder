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

export const TOOLS: Tool[] = [
  spec(
    'add_event',
    'Put a meeting or event on the calendar.',
    {
      title: { type: 'string' },
      date: DATE,
      start: { ...TIME, description: 'Start time, 24-hour HH:MM. Omit only for all-day events.' },
      end: { ...TIME, description: 'End time, 24-hour HH:MM. If the user gave no end or duration, use one hour after start.' },
      all_day: { type: 'boolean' },
      calendar: { type: 'string', enum: ['work', 'board', 'personal', 'travel'], description: 'Default work.' },
      location: { type: 'string' },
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
    'Remind the user of something at a given day and time.',
    { title: { type: 'string' }, date: DATE, time: TIME, note: { type: 'string' } },
    ['title', 'date', 'time']
  ),
  spec(
    'complete_task',
    'Mark an existing task as done.',
    { ref: { type: 'string', description: 'The task ref from the context, like t2.' } },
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
    'Change how the assistant answers: speak slower or faster, or answer in text only on screen (or back to voice).',
    {
      speed: { type: 'string', enum: ['slower', 'normal', 'faster'] },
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

const EMAIL = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[a-z]{2,}$/i

/**
 * Returns the cleaned action, or an error the model can relay to the user.
 * `drafted`: an email was drafted earlier in this same request (it must be confirmed first).
 */
export function check(name: string, raw: unknown, refs: Set<string>, context = '', drafted = false): { action?: Action; error?: string } {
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
      return {
        action: {
          name,
          input: { title, date: i.date, start: allDay ? null : i.start, end: allDay ? null : end, allDay, calendar, location: text(i.location) || undefined },
        },
      }
    }
    case 'add_task': {
      if (!title) return { error: 'A task needs a title.' }
      const priority = ['high', 'medium', 'low'].includes(i.priority as string) ? i.priority : 'medium'
      return { action: { name, input: { title, priority, due: isDate(i.due) ? i.due : '' } } }
    }
    case 'add_reminder': {
      if (!title || !isDate(i.date) || !isTime(i.time)) return { error: 'Ask the user what day and time to remind them.' }
      return { action: { name, input: { title, date: i.date, time: i.time, note: text(i.note, 200) } } }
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
      const speed = ['slower', 'normal', 'faster'].includes(i.speed as string) ? i.speed : undefined
      const textOnly = typeof i.text_only === 'boolean' ? i.text_only : undefined
      if (speed === undefined && textOnly === undefined) return { error: 'Ask whether to speak slower, faster or in text only.' }
      return { action: { name, input: { speed, textOnly } } }
    }
    case 'end_conversation':
      return { action: { name, input: {} } }
    case 'draft_email': {
      const to = text(i.to, 120).replace(/\s+/g, '').replace(/\.$/, '').toLowerCase()
      if (to && !EMAIL.test(to)) return { error: `"${to}" is not a valid email address. Ask her to type it in the To field.` }
      const input = {
        to: to || undefined,
        toName: text(i.to_name, 80) || undefined,
        subject: text(i.subject, 150) || undefined,
        body: text(i.body, 3000) || undefined,
      }
      if (!input.to && !input.toName && !input.subject && !input.body) return { error: 'Nothing to draft.' }
      return { action: { name, input } }
    }
    case 'send_email': {
      if (drafted) return { error: 'Read the draft back to her (recipient and subject) and ask her to confirm before sending.' }
      if (!refs.has('d1')) return { error: 'There is no email draft on screen. Draft it first.' }
      if (/^- \[d1\] To: \(missing\)/m.test(context)) {
        return { error: 'The draft has no recipient address. Ask her to type it in the To field on screen.' }
      }
      return { action: { name, input: {} } }
    }
    case 'discard_email':
      return refs.has('d1') ? { action: { name, input: {} } } : { error: 'There is no email draft.' }
    case 'complete_task':
    case 'delete_item': {
      const ref = text(i.ref, 10)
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
