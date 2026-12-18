// Reminders she wants by email: a one-time EventBridge Scheduler schedule per reminder, which calls this
// same Lambda at the reminder's time (in her time zone) to send the email with SES. The schedule deletes
// itself after it runs; deleting the reminder in the app deletes it too.
import { randomUUID } from 'node:crypto'
import { ConflictException, CreateScheduleCommand, DeleteScheduleCommand, ResourceNotFoundException, SchedulerClient } from '@aws-sdk/client-scheduler'
import { sendMail } from './mail'
import { reminderText, sendSms } from './sms'

const scheduler = new SchedulerClient({})
const ROLE = process.env.SCHEDULER_ROLE_ARN // lets the scheduler call this function
export const REMINDER_SOURCE = 'pamina.reminder'
const ID = /^pamina-[0-9a-f-]{36}$/

export interface EmailReminder {
  to: string // the email address ('' when it goes by text message)
  phone?: string // by text message instead: the number, +13055550123
  title: string
  note?: string
  date: string // YYYY-MM-DD, her local day
  time: string // HH:MM, her local time
  tz: string // IANA time zone, e.g. America/Guayaquil
  spanish: boolean
  repeat?: string // daily | weekdays | weekly: it goes out again and again, from `date` on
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
  const days =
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
    })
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

/** Called by the schedule at the reminder's time. */
export async function sendReminderEmail(r: EmailReminder): Promise<void> {
  if (r.phone) {
    await sendSms(r.phone, reminderText(r))
    return
  }
  const when = new Date(`${r.date}T${r.time}:00Z`).toLocaleString(r.spanish ? 'es' : 'en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'UTC',
  })
  const note = r.note ? `\n${r.note}\n` : ''
  // One that repeats: how often and at what time (the day it was first set for says nothing about today)
  const hour = new Date(`2000-01-01T${r.time}:00Z`).toLocaleTimeString(r.spanish ? 'es' : 'en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' })
  const day = new Date(`${r.date}T12:00:00Z`).toLocaleDateString(r.spanish ? 'es' : 'en-US', { weekday: 'long', timeZone: 'UTC' })
  const often = r.spanish
    ? { daily: 'todos los días', weekdays: 'de lunes a viernes', weekly: `cada ${day}` }[r.repeat ?? '']
    : { daily: 'every day', weekdays: 'Monday to Friday', weekly: `every ${day}` }[r.repeat ?? '']
  const set = often ? (r.spanish ? `Se repite ${often} a las ${hour}.` : `It repeats ${often} at ${hour}.`) : r.spanish ? `Programado para el ${when}.` : `Set for ${when}.`
  const body = r.spanish
    ? `Hola,\n\nEste es tu recordatorio:\n\n${r.title}\n${note}\n${set}\n\nPamina`
    : `Hi,\n\nThis is your reminder:\n\n${r.title}\n${note}\n${set}\n\nPamina`
  await sendMail({ to: r.to, subject: `${r.spanish ? 'Recordatorio' : 'Reminder'}: ${r.title}`, body })
}
