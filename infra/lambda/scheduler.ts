// Reminders she wants by email: a one-time EventBridge Scheduler schedule per reminder, which calls this
// same Lambda at the reminder's time (in her time zone) to send the email with SES. The schedule deletes
// itself after it runs; deleting the reminder in the app deletes it too.
import { randomUUID } from 'node:crypto'
import { CreateScheduleCommand, DeleteScheduleCommand, ResourceNotFoundException, SchedulerClient } from '@aws-sdk/client-scheduler'
import { sendMail } from './mail'

const scheduler = new SchedulerClient({})
const ROLE = process.env.SCHEDULER_ROLE_ARN // lets the scheduler call this function
export const REMINDER_SOURCE = 'pamina.reminder'
const ID = /^pamina-[0-9a-f-]{36}$/

export interface EmailReminder {
  to: string
  title: string
  note?: string
  date: string // YYYY-MM-DD, her local day
  time: string // HH:MM, her local time
  tz: string // IANA time zone, e.g. America/Guayaquil
  spanish: boolean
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

/** Schedules the email; returns the schedule's id (kept with the reminder so deleting it cancels the email). */
export async function scheduleReminderEmail(r: EmailReminder): Promise<string> {
  const fn = process.env.AWS_LAMBDA_FUNCTION_NAME
  const account = ROLE?.split(':')[4]
  if (!ROLE || !fn || !account) throw new Error('Reminder emails are not set up')
  const id = `pamina-${randomUUID()}`
  await scheduler.send(
    new CreateScheduleCommand({
      Name: id,
      ScheduleExpression: `at(${r.date}T${r.time}:00)`,
      ScheduleExpressionTimezone: r.tz,
      FlexibleTimeWindow: { Mode: 'OFF' },
      ActionAfterCompletion: 'DELETE',
      Target: {
        Arn: `arn:aws:lambda:${process.env.AWS_REGION}:${account}:function:${fn}`,
        RoleArn: ROLE,
        Input: JSON.stringify({ source: REMINDER_SOURCE, reminder: r }),
        RetryPolicy: { MaximumRetryAttempts: 3, MaximumEventAgeInSeconds: 3600 },
      },
    })
  )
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
  const when = new Date(`${r.date}T${r.time}:00Z`).toLocaleString(r.spanish ? 'es' : 'en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'UTC',
  })
  const note = r.note ? `\n${r.note}\n` : ''
  const body = r.spanish
    ? `Hola,\n\nEste es tu recordatorio:\n\n${r.title}\n${note}\nProgramado para el ${when}.\n\nPamina`
    : `Hi,\n\nThis is your reminder:\n\n${r.title}\n${note}\nSet for ${when}.\n\nPamina`
  await sendMail({ to: r.to, subject: `${r.spanish ? 'Recordatorio' : 'Reminder'}: ${r.title}`, body })
}
