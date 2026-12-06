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
    'end_conversation',
    'Hang up when the user says goodbye or that they are done. Always say a short goodbye in the reply.',
    {},
    []
  ),
]

const isDate = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v))
const isTime = (v: unknown) => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v)
const text = (v: unknown, max = 140) => (typeof v === 'string' ? v.trim().slice(0, max) : '')

/** Returns the cleaned action, or an error the model can relay to the user. */
export function check(name: string, raw: unknown, refs: Set<string>): { action?: Action; error?: string } {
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
export const refsIn = (context = '') => new Set([...context.matchAll(/\[([term]\d{1,3})\]/g)].map((m) => m[1]))
