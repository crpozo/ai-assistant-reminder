// Invitations between people who use the app, with no Google on her side: the meeting is put on the guest's own
// calendar (their Google Calendar when they connected one, their account's events when not) and their phone says
// who invited them. As with notifications, only people the guest keeps in their own contacts can do this (see
// senderFor in push.ts): nobody fills a stranger's calendar.
// What she sent is kept under her account (INVITE#…), so a meeting she later moves or deletes by voice leaves
// the guests' calendars too.
import { randomUUID } from 'node:crypto'
import { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { DeleteCommand, DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb'
import { deleteEvent, hasCalendar, insertEvent } from './google'
import { accountOf, addressOf, pushNote, senderFor } from './push'
import { instantOf } from './scheduler'

const db = DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } })
const TABLE = process.env.TABLE_NAME as string

const plain = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

/** Can `sender` put a meeting on the calendar of whoever signs in with `email`? */
export type Reach =
  | { userId: string; name: string } // yes: `name` is how the guest sees the sender
  | 'none' // nobody uses the app with that address
  | 'unlisted' // they do, but have not added the sender to their contacts
  | 'self'
export async function reach(sender: string, email: string): Promise<Reach> {
  const userId = await accountOf(email)
  if (!userId) return 'none'
  if (userId === sender) return 'self'
  const name = await senderFor(userId, sender)
  return name ? { userId, name } : 'unlisted'
}

/** A meeting and who it goes to, as add_event had it. */
export interface Invite {
  title: string
  date: string // YYYY-MM-DD, on her clock
  start?: string // HH:MM
  end?: string
  allDay?: boolean
  repeat?: string
  location?: string
  calendar?: string
  guests: string[] // addresses
  tz: string
  spanish?: boolean
  again?: boolean // a meeting they were already invited to, at its new time
}

interface Copy {
  email: string
  userId: string
  doc?: string // id of the event in their account's document
  google?: string // id of the event on their Google Calendar
}
interface Sent {
  id: string
  title: string
  key: string // the title, plain
  date: string
  start?: string
  copies: Copy[]
}

// ---------- The guest's own events (see "The same on every device" in userData.js) ----------
type Doc = Record<string, unknown> & { events?: unknown }
/** Changes the events of somebody's document. False when it could not be done (it is left as it was). */
async function changeEvents(userId: string, change: (events: unknown[]) => unknown[] | undefined): Promise<boolean> {
  const key = { pk: `USER#${userId}`, sk: 'DATA' }
  for (let tries = 0; tries < 4; tries++) {
    const item = (await db.send(new GetCommand({ TableName: TABLE, Key: key, ConsistentRead: true }))).Item
    const version = typeof item?.version === 'number' ? item.version : 0
    if (item && !version) return false // not written by the app as we know it: untouched
    let data: Doc = {}
    try {
      const read = item ? (JSON.parse(item.data as string) as unknown) : {}
      if (!read || typeof read !== 'object' || Array.isArray(read)) return false
      data = read as Doc
    } catch {
      return false
    }
    if (data.events !== undefined && !Array.isArray(data.events)) return false
    const next = change((data.events as unknown[] | undefined) ?? [])
    if (!next) return true
    const text = JSON.stringify({ ...data, events: next })
    if (text.length > 300_000) return false
    try {
      // Her devices merge it in the next time they look (a save of theirs that started from the old version is sent back to merge)
      await db.send(
        new PutCommand({
          TableName: TABLE,
          Item: { ...item, ...key, data: text, version: version + 1, updatedAt: new Date().toISOString() },
          ConditionExpression: version ? 'version = :base' : 'attribute_not_exists(pk)',
          ...(version ? { ExpressionAttributeValues: { ':base': version } } : {}),
        })
      )
      return true
    } catch (err) {
      if ((err as Error).name !== 'ConditionalCheckFailedException') throw err
    }
  }
  return false
}

const CALENDARS = ['work', 'board', 'personal', 'travel']
const REPEATS = ['daily', 'weekdays', 'weekly', 'monthly', 'yearly']
const isDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`))
const isTime = (v: unknown): v is string => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v)

/** The meeting as the guest's app keeps its own events: instants, so it comes at the same moment wherever they are. */
export function eventFor(i: Invite, from: string, id: string) {
  // (all day: noon on her clock, so it is that same day on theirs)
  const start = instantOf(i.date, i.allDay ? '12:00' : (i.start as string), i.tz)
  const end = i.allDay ? start : instantOf(i.date, isTime(i.end) && i.end > (i.start as string) ? i.end : (i.start as string), i.tz)
  return {
    id,
    title: `${i.title} (${from})`.slice(0, 200),
    source: CALENDARS.includes(i.calendar as string) ? i.calendar : 'work',
    start: start.toISOString(),
    end: (end > start ? end : new Date(start.getTime() + (i.allDay ? 0 : 30 * 60_000))).toISOString(),
    allDay: Boolean(i.allDay),
    ...(i.location ? { location: i.location.slice(0, 200) } : {}),
    ...(REPEATS.includes(i.repeat as string) ? { repeat: i.repeat } : {}),
    invitedBy: from,
  }
}

const REPEAT_WORDS: Record<string, [string, string]> = {
  daily: ['every day', 'todos los días'],
  weekdays: ['Monday to Friday', 'de lunes a viernes'],
  weekly: ['every week', 'cada semana'],
  monthly: ['every month', 'cada mes'],
  yearly: ['every year', 'cada año'],
}
/** "Monday, December 28, 9:00 AM · Monday to Friday", on the clock of whoever invites. */
export function whenWords(i: Pick<Invite, 'date' | 'start' | 'allDay' | 'repeat' | 'spanish'>): string {
  const day = new Intl.DateTimeFormat(i.spanish ? 'es' : 'en-US', {
    timeZone: 'UTC',
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    ...(i.allDay ? {} : { hour: 'numeric', minute: '2-digit', hour12: true }),
  }).format(new Date(`${i.date}T${i.allDay ? '00:00' : i.start}:00Z`))
  const again = REPEAT_WORDS[i.repeat as string]?.[i.spanish ? 1 : 0]
  return again ? `${day} · ${again}` : day
}

// ---------- Sending ----------
/** Puts the meeting on each guest's calendar and tells their phone. `failed`: the addresses it did not reach. */
export async function sendInvites(sender: string, i: Invite): Promise<{ sent: string[]; failed: string[] }> {
  const guests = [...new Set(i.guests.map((g) => g.toLowerCase()))].slice(0, 20)
  if (!i.title || !isDay(i.date) || (!i.allDay && !isTime(i.start))) return { sent: [], failed: guests }
  const copies: Copy[] = []
  const failed: string[] = []
  for (const email of guests) {
    try {
      // Asked again now: they may have taken her off their contacts since she was told they could be invited
      const guest = await reach(sender, email)
      if (typeof guest === 'string') {
        if (guest !== 'self') failed.push(email)
        continue
      }
      const copy: Copy = { email, userId: guest.userId }
      if (await hasCalendar(guest.userId)) {
        const made = await insertEvent(
          guest.userId,
          { title: i.title, date: i.date, start: i.start, end: i.end, allDay: i.allDay, location: i.location, repeat: i.repeat, calendar: 'personal', description: i.spanish ? `Invitación de ${guest.name} · Hey Reminders` : `Invitation from ${guest.name} · Hey Reminders` },
          i.tz
        )
        copy.google = made.id
      } else {
        const id = `inv-${randomUUID()}`
        if (!(await changeEvents(guest.userId, (events) => [...events, eventFor(i, guest.name, id)]))) {
          failed.push(email)
          continue
        }
        copy.doc = id
      }
      copies.push(copy)
      const title = i.spanish ? `${i.again ? 'Nueva hora' : 'Invitación'} de ${guest.name}` : `${i.again ? 'New time' : 'Invitation'} from ${guest.name}`
      await pushNote(guest.userId, title, `${i.title}\n${whenWords(i)}`)
    } catch (err) {
      console.warn('Invitation not delivered', { name: (err as Error).name, message: (err as Error).message })
      failed.push(email)
    }
  }
  if (copies.length) {
    const id = randomUUID()
    const sent: Sent = { id, title: i.title, key: plain(i.title), date: i.date, ...(i.allDay ? {} : { start: i.start }), copies }
    await db
      .send(new PutCommand({ TableName: TABLE, Item: { pk: `USER#${sender}`, sk: `INVITE#${id}`, sent: JSON.stringify(sent), updatedAt: new Date().toISOString() } }))
      .catch((err) => console.warn('Invitation not noted', { name: (err as Error).name }))
  }
  return { sent: copies.map((c) => c.email), failed }
}

// ---------- What she sent ----------
async function sentBy(sender: string): Promise<Sent[]> {
  const r = await db.send(new QueryCommand({ TableName: TABLE, KeyConditionExpression: 'pk = :pk AND begins_with(sk, :prefix)', ExpressionAttributeValues: { ':pk': `USER#${sender}`, ':prefix': 'INVITE#' } }))
  return (r.Items ?? []).flatMap((x) => {
    try {
      return [JSON.parse(x.sent as string) as Sent]
    } catch {
      return []
    }
  })
}

/** The event [ref] of the context: "- [e2] Friday, December 11, 3:00 PM–4:00 PM: Budget review (Room 2) · repeats". */
function eventLine(context: string, ref: string): { title: string; start?: string } | undefined {
  const m = new RegExp(`^- \\[${ref}\\] .*?(?:(\\d{1,2}):(\\d{2}) ([AP]M)[–-]\\d{1,2}:\\d{2} [AP]M|all day): (.*)$`, 'm').exec(context)
  if (!m) return undefined
  const hour = m[1] ? (Number(m[1]) % 12) + (m[3] === 'PM' ? 12 : 0) : undefined
  return { title: plain(m[4].split(' · ')[0]), ...(hour === undefined ? {} : { start: `${String(hour).padStart(2, '0')}:${m[2]}` }) }
}

const sameTitle = (s: Sent, title: string) => Boolean(s.key) && (title === s.key || title.startsWith(`${s.key} `))

/** Of what she sent, the one for this line of her calendar (its title; when two share it, the one at its time). */
function sentOf(all: Sent[], line: { title: string; start?: string } | undefined): Sent | undefined {
  if (!line?.title) return undefined
  const named = all.filter((s) => sameTitle(s, line.title))
  const timed = named.filter((s) => s.start === line.start)
  return (timed.length ? timed : named).sort((a, b) => a.date.localeCompare(b.date))[0]
}

/** What she sent for the meeting [ref] of her calendar: its id and who got it (addresses). */
export async function sentFor(sender: string, context: string, ref: string): Promise<{ id: string; guests: string[] } | undefined> {
  const line = eventLine(context, ref)
  const found = line?.title ? sentOf(await sentBy(sender), line) : undefined
  return found && { id: found.id, guests: found.copies.map((c) => c.email) }
}

/**
 * Her own events keep no guests (they are not Google's), so the model would not know who she invited through
 * the app: their lines say it here, as Google's do ("· guests: ana@empresa.ec").
 */
export async function withAppGuests(context: string, sender: string): Promise<string> {
  if (!/^- \[e\d+\] /m.test(context)) return context
  const all = await sentBy(sender)
  if (!all.length) return context
  return context.replace(/^- \[(e\d+)\] .*$/gm, (line, ref: string) => {
    if (line.includes(' · guests: ')) return line
    const guests = sentOf(all, eventLine(line, ref))?.copies.map((c) => c.email) ?? []
    return guests.length ? `${line} · guests: ${guests.slice(0, 5).join(', ')}` : line
  })
}

/** Who she already invited, through the app, to a meeting called `title` (addresses). */
export async function invitedTo(sender: string, title: string): Promise<string[]> {
  const key = plain(title)
  return key ? (await sentBy(sender)).filter((s) => sameTitle(s, key)).flatMap((s) => s.copies.map((c) => c.email)) : []
}

/**
 * She deleted the meeting (or moved it: `quiet`, the new one is on its way): it leaves the guests' calendars.
 * Whoever still has her in their contacts hears it was cancelled.
 */
export async function withdrawInvites(sender: string, ids: string[], o: { spanish?: boolean; quiet?: boolean } = {}): Promise<void> {
  if (!ids.length) return
  for (const s of (await sentBy(sender)).filter((x) => ids.includes(x.id))) {
    for (const c of s.copies) {
      try {
        if (c.doc) await changeEvents(c.userId, (events) => (events.some((e) => (e as { id?: unknown } | null)?.id === c.doc) ? events.filter((e) => (e as { id?: unknown } | null)?.id !== c.doc) : undefined))
        if (c.google) await deleteEvent(c.userId, c.google)
        const name = o.quiet ? undefined : await senderFor(c.userId, sender)
        if (name) await pushNote(c.userId, o.spanish ? `${name} canceló` : `Cancelled by ${name}`, s.title)
      } catch (err) {
        console.warn('Invitation not withdrawn', { name: (err as Error).name, message: (err as Error).message })
      }
    }
    await db.send(new DeleteCommand({ TableName: TABLE, Key: { pk: `USER#${sender}`, sk: `INVITE#${s.id}` } })).catch(() => {})
  }
}

/** The address the others must have in their contacts for her invitations to reach them. */
export const ownAddress = (sender: string) => addressOf(sender).catch(() => '')
