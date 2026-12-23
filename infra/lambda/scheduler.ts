// Reminders that reach somebody with the app closed: a one-time EventBridge Scheduler schedule per reminder, which
// calls this same Lambda at the reminder's time (in her time zone) to notify a phone (push.ts) or send the email
// with SES. The schedule deletes itself after it runs; deleting the reminder in the app deletes it too.
import { randomUUID } from 'node:crypto'
import { ConflictException, CreateScheduleCommand, DeleteScheduleCommand, ResourceNotFoundException, SchedulerClient } from '@aws-sdk/client-scheduler'
import { sendMail } from './mail'
import { pushReminder } from './push'

const scheduler = new SchedulerClient({})
const ROLE = process.env.SCHEDULER_ROLE_ARN // lets the scheduler call this function
export const REMINDER_SOURCE = 'pamina.reminder'
const ID = /^pamina-[0-9a-f-]{36}$/

export interface EmailReminder {
  to: string // the email address
  title: string
  note?: string
  date: string // YYYY-MM-DD, her local day
  time: string // HH:MM, her local time
  tz: string // IANA time zone, e.g. America/Guayaquil
  spanish: boolean
  repeat?: string // daily | weekdays | weekly | monthly | yearly: it goes out again and again, from `date` on
  userId?: string // as a notification on this person's phone; by email to `to` when it can't get there
  from?: string // …set by somebody else (their user id): only while that person has them in their contacts
  both?: boolean // she asked for it by email: the email goes out as well as the notification
  link?: boolean // for somebody else: when it is set they get an email with a link that puts it on their own calendar
}

const DAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']

/** The moment (UTC) a day and time on her clock happen. */
export function instantOf(date: string, time: string, tz: string): Date {
  const guess = new Date(`${date}T${time}:00Z`)
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
      .formatToParts(guess)
      .map((x) => [x.type, Number(x.value)])
  )
  const shown = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) // her clock at `guess`
  return new Date(guess.getTime() - (shown - guess.getTime()))
}

/** When it goes out: once ("at(…)"), or again and again (a cron expression on her clock, from its first day on). */
export function scheduleOf(r: Pick<EmailReminder, 'date' | 'time' | 'tz' | 'repeat'>, now = new Date()): { expression: string; start?: Date } {
  const [h, m] = r.time.split(':').map(Number)
  const [, month, day] = r.date.split('-').map(Number)
  const days =
    r.repeat === 'monthly' ? `${day} * ?` : r.repeat === 'yearly' ? `${day} ${month} ?` :
    r.repeat === 'daily' ? '* * ?' : r.repeat === 'weekdays' ? '? * MON-FRI' : r.repeat === 'weekly' ? `? * ${DAYS[new Date(`${r.date}T12:00:00Z`).getUTCDay()]}` : ''
  if (!days) return { expression: `at(${r.date}T${r.time}:00)` }
  // Not before its first day (a minute early, so that first time is included; never in the past)
  const first = instantOf(r.date, r.time, r.tz).getTime() - 60_000
  return { expression: `cron(${m} ${h} ${days} *)`, start: first > now.getTime() + 60_000 ? new Date(first) : undefined }
}

/** A time zone name AWS and the browser both understand, or New York (the client's) when it isn't one. */
export function timeZone(tz: unknown): string {
  if (typeof tz === 'string' && tz.length < 64) {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: tz })
      return tz
    } catch {
      // not a real zone
    }
  }
  return 'America/New_York'
}

/** An id for a schedule that is created later (see chat.ts: an answer is only acted on once the app says it). */
export const reminderId = () => `pamina-${randomUUID()}`

/** Schedules the email; returns the schedule's id (kept with the reminder so deleting it cancels the email). */
export async function scheduleReminderEmail(r: EmailReminder, id = reminderId()): Promise<string> {
  const fn = process.env.AWS_LAMBDA_FUNCTION_NAME
  const account = ROLE?.split(':')[4]
  if (!ROLE || !fn || !account) throw new Error('Reminder emails are not set up')
  const when = scheduleOf(r)
  let made = true
  await scheduler
    .send(
    new CreateScheduleCommand({
      Name: id,
      ScheduleExpression: when.expression,
      ScheduleExpressionTimezone: r.tz,
      ...(when.start ? { StartDate: when.start } : {}),
      FlexibleTimeWindow: { Mode: 'OFF' },
      // one that repeats stays until she deletes the reminder
      ActionAfterCompletion: r.repeat ? 'NONE' : 'DELETE',
      Target: {
        Arn: `arn:aws:lambda:${process.env.AWS_REGION}:${account}:function:${fn}`,
        RoleArn: ROLE,
        Input: JSON.stringify({ source: REMINDER_SOURCE, reminder: r }),
        RetryPolicy: { MaximumRetryAttempts: 3, MaximumEventAgeInSeconds: 3600 },
      },
    })
    )
    .catch((err) => {
      if (!(err instanceof ConflictException)) throw err // this very schedule exists already: asked twice
      made = false
    })
  // Somebody else's reminder: they hear about it now, with a link that puts it on their own calendar
  if (made && r.link && r.to) await sendCalendarLink(r).catch((err) => console.warn('Calendar link not sent', { name: (err as Error).name, message: (err as Error).message }))
  return id
}

export async function cancelReminderEmail(id: string): Promise<void> {
  if (!ID.test(id)) throw new Error('Not a reminder id')
  try {
    await scheduler.send(new DeleteScheduleCommand({ Name: id }))
  } catch (err) {
    if (!(err instanceof ResourceNotFoundException)) throw err // already sent (and gone)
  }
}

const RULES: Record<string, string> = { daily: 'RRULE:FREQ=DAILY', weekdays: 'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', weekly: 'RRULE:FREQ=WEEKLY', monthly: 'RRULE:FREQ=MONTHLY', yearly: 'RRULE:FREQ=YEARLY' }
/**
 * A link that opens Google Calendar with the reminder filled in (half an hour, repeating if it repeats): the person
 * presses Save and it is on their own calendar. An invitation from an address they don't know is not added by Google.
 */
export function calendarLink(r: Pick<EmailReminder, 'title' | 'note' | 'date' | 'time' | 'tz' | 'repeat'>): string {
  // Monday to Friday never starts on a weekend
  const dow = new Date(`${r.date}T00:00:00Z`).getUTCDay()
  const skip = r.repeat === 'weekdays' ? (dow === 6 ? 2 : dow === 0 ? 1 : 0) : 0
  const day = new Date(Date.parse(`${r.date}T00:00:00Z`) + skip * 86_400_000).toISOString().slice(0, 10).replace(/-/g, '')
  const mins = Math.min(Number(r.time.slice(0, 2)) * 60 + Number(r.time.slice(3)) + 30, 23 * 60 + 59)
  const end = `${String(Math.floor(mins / 60)).padStart(2, '0')}${String(mins % 60).padStart(2, '0')}00`
  const q = new URLSearchParams({ action: 'TEMPLATE', text: r.title, dates: `${day}T${r.time.replace(':', '')}00/${day}T${end}`, ctz: r.tz })
  if (r.note) q.set('details', r.note)
  if (r.repeat && RULES[r.repeat]) q.set('recur', RULES[r.repeat])
  return `https://calendar.google.com/calendar/render?${q}`
}

/** When the reminder is set for, as a sentence ("It repeats every Tuesday at 5:00 PM."). */
function whenLine(r: EmailReminder): string {
  const when = new Date(`${r.date}T${r.time}:00Z`).toLocaleString(r.spanish ? 'es' : 'en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'UTC',
  })
  // One that repeats: how often and at what time (the day it was first set for says nothing about today)
  const hour = new Date(`2000-01-01T${r.time}:00Z`).toLocaleTimeString(r.spanish ? 'es' : 'en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' })
  const day = new Date(`${r.date}T12:00:00Z`).toLocaleDateString(r.spanish ? 'es' : 'en-US', { weekday: 'long', timeZone: 'UTC' })
  const yearDay = new Date(`${r.date}T12:00:00Z`).toLocaleDateString(r.spanish ? 'es' : 'en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' })
  const often = r.spanish
    ? { daily: 'todos los días', weekdays: 'de lunes a viernes', weekly: `cada ${day}`, monthly: `el ${Number(r.date.slice(8))} de cada mes`, yearly: `cada ${yearDay}` }[r.repeat ?? '']
    : { daily: 'every day', weekdays: 'Monday to Friday', weekly: `every ${day}`, monthly: `every month on day ${Number(r.date.slice(8))}`, yearly: `every ${yearDay}` }[r.repeat ?? '']
  return often ? (r.spanish ? `Se repite ${often} a las ${hour}.` : `It repeats ${often} at ${hour}.`) : r.spanish ? `Programado para el ${when} (una sola vez).` : `Set for ${when} (just once).`
}

/** Sent once, when a reminder for somebody else is set. */
export async function sendCalendarLink(r: EmailReminder): Promise<void> {
  const link = { url: calendarLink(r), label: r.spanish ? 'Agregar a Google Calendar' : 'Add to Google Calendar' }
  const note = r.note ? `\n${r.note}\n` : ''
  const body = r.spanish
    ? `Hola,\n\nTe pusieron un recordatorio:\n\n${r.title}\n${note}\n${whenLine(r)}\n\nA esa hora te llegará un correo. Para tenerlo también en tu Google Calendar, abre este enlace y pulsa "Guardar":\n\n${link.url}\n\nPamina`
    : `Hi,\n\nA reminder was set for you:\n\n${r.title}\n${note}\n${whenLine(r)}\n\nYou will get an email at that time. To have it on your Google Calendar too, open this link and press "Save":\n\n${link.url}\n\nPamina`
  await sendMail({ to: r.to, subject: `${r.spanish ? 'Nuevo recordatorio' : 'New reminder'}: ${r.title}`, body, link })
}

/** Called by the schedule at the reminder's time. */
export async function sendReminderEmail(r: EmailReminder): Promise<void> {
  const { userId } = r
  const push = async () =>
    userId
      ? pushReminder({ ...r, userId }).catch((err) => {
          console.warn('Notification failed', { name: (err as Error).name, message: (err as Error).message })
          return false
        })
      : false
  if (!r.both && (await push())) return
  const note = r.note ? `\n${r.note}\n` : ''
  const set = whenLine(r)
  const body = r.spanish
    ? `Hola,\n\nEste es tu recordatorio:\n\n${r.title}\n${note}\n${set}\n\nPamina`
    : `Hi,\n\nThis is your reminder:\n\n${r.title}\n${note}\n${set}\n\nPamina`
  try {
    await sendMail({ to: r.to, subject: `${r.spanish ? 'Recordatorio' : 'Reminder'}: ${r.title}`, body })
  } catch (err) {
    // Failing here makes the scheduler try it all again: not once the notification told her
    if (r.both && (await push())) return
    throw err
  }
  if (r.both) await push()
}
