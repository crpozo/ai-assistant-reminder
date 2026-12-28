// Tests Google sign-in and Google Calendar against a fake Google: no Google account, no real calendar.
// The table, the KMS key, the SSM parameters and Google's servers are all in memory here; the whole
// server code (lambda/api.ts) runs for real.
//
//   npx tsx scripts/test-google.ts          sign-in, calendar and sync checks (no AWS, no cost)
//   npx tsx scripts/test-google.ts talk     …plus a conversation with the real model (needs AWS
//                                            credentials that can use the AI role in config.local.json)
import { createHash, generateKeyPairSync, verify } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb'
import { KMSClient } from '@aws-sdk/client-kms'
import { SSMClient } from '@aws-sdk/client-ssm'
import { SchedulerClient } from '@aws-sdk/client-scheduler'

const TALK = process.argv.includes('talk')
const ORIGIN = 'http://localhost:5173'
process.env.TABLE_NAME = 'fake-table'
process.env.GOOGLE_KEY_ARN = 'fake-key'
process.env.PARAM_PREFIX = '/ceo-assistant/'
process.env.WEB_ORIGINS = ORIGIN
process.env.AWS_REGION ??= 'us-east-2'
if (TALK) {
  const config = JSON.parse(readFileSync(join(__dirname, '..', 'config.local.json'), 'utf8'))
  process.env.AI_ROLE_ARN = config.ai.roleArn
  process.env.AI_EXTERNAL_ID = config.ai.externalId
}

// ---------- Fake AWS: table, key and parameters in memory ----------
const table = new Map<string, Record<string, unknown>>()
const k = (key: { pk: string; sk: string }) => `${key.pk}|${key.sk}`
// eslint-disable-next-line @typescript-eslint/no-explicit-any
;(DynamoDBDocumentClient.prototype as any).send = async (cmd: any) => {
  const i = cmd.input
  switch (cmd.constructor.name) {
    case 'GetCommand':
      return { Item: table.get(k(i.Key)) }
    case 'PutCommand':
      table.set(k(i.Item), i.Item)
      return {}
    case 'DeleteCommand': {
      const old = table.get(k(i.Key))
      table.delete(k(i.Key))
      return { Attributes: old }
    }
    case 'QueryCommand':
      return { Items: [] } // her phones (see test-push.ts)
    case 'ScanCommand': {
      // Two pages, as a table that has grown answers
      const all = [...table.values()]
      const page = i.ExclusiveStartKey ? all.slice(all.length >> 1) : all.slice(0, all.length >> 1)
      const v = i.ExpressionAttributeValues
      return { Items: page.filter((x) => x.pk === v[':pk'] || x.userId === v[':user']).map(({ pk, sk, ttl }) => ({ pk, sk, ttl })), ...(i.ExclusiveStartKey ? {} : { LastEvaluatedKey: { pk: 'x' } }) }
    }
    default:
      throw new Error(`Fake table: ${cmd.constructor.name}`)
  }
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
;(KMSClient.prototype as any).send = async (cmd: any) =>
  cmd.constructor.name === 'EncryptCommand'
    ? { CiphertextBlob: Buffer.from(`sealed:${Buffer.from(cmd.input.Plaintext).toString('utf8')}`) }
    : { Plaintext: Buffer.from(Buffer.from(cmd.input.CiphertextBlob).toString('utf8').replace(/^sealed:/, '')) }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const appleKeys = generateKeyPairSync('ec', { namedCurve: 'P-256' })
const appleParams: Record<string, string> = {}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
;(SSMClient.prototype as any).send = async (cmd: any) => ({
  Parameters: (cmd.input.Names as string[])
    .map((Name) => ({ Name, Value: /google-client/.test(Name) ? (Name.endsWith('id') ? 'fake-client-id' : 'fake-client-secret') : appleParams[Name.split('/').pop() as string] }))
    .filter((p) => p.Value),
})
const apple = { who: {} as Record<string, unknown>, signedWell: false, revoked: '', client: '' }
const cancelled: string[] = []
let schedulerDown = false
// eslint-disable-next-line @typescript-eslint/no-explicit-any
;(SchedulerClient.prototype as any).send = async (cmd: any) => {
  if (schedulerDown) throw new Error('scheduler down')
  if (cmd.constructor.name === 'DeleteScheduleCommand') cancelled.push(cmd.input.Name)
  return {}
}

// ---------- Fake Google: OAuth and Calendar ----------
interface FakeEvent {
  id: string
  status?: string
  summary?: string
  location?: string
  hangoutLink?: string
  start: { date?: string; dateTime?: string; timeZone?: string }
  end: { date?: string; dateTime?: string; timeZone?: string }
  attendees?: { email?: string; self?: boolean; responseStatus?: string }[]
  extendedProperties?: unknown
}
const google = {
  events: new Map<string, FakeEvent>(),
  calls: [] as string[], // "POST /events?sendUpdates=all…" as Google saw them
  revoked: false, // she removed the app's access
  down: false, // Google Calendar answers 500
  seq: 0,
}
const day = (offset: number) => {
  const d = new Date()
  d.setDate(d.getDate() + offset)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const instant = (e: FakeEvent['start']) => new Date(e.dateTime ?? `${e.date}T00:00:00`).getTime()
const reply = (status: number, body?: unknown) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

const realFetch = globalThis.fetch
globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url)
  const method = init?.method ?? 'GET'
  if (url.host === 'oauth2.googleapis.com' && url.pathname === '/token') {
    const p = new URLSearchParams(String(init?.body))
    if (p.get('client_secret') !== 'fake-client-secret') return reply(401, { error: 'invalid_client' })
    if (p.get('grant_type') === 'authorization_code') {
      if (p.get('code') !== 'fake-code') return reply(400, { error: 'invalid_grant' })
      const who = Buffer.from(JSON.stringify({ sub: '1234567890', email: 'ceo@example.com', name: 'Paula Example' })).toString('base64url')
      return reply(200, {
        access_token: 'access-1',
        refresh_token: 'refresh-1',
        id_token: `x.${who}.y`,
        scope: 'openid email profile https://www.googleapis.com/auth/calendar.events',
        expires_in: 3600,
      })
    }
    if (google.revoked || p.get('refresh_token') !== 'refresh-1') return reply(400, { error: 'invalid_grant' })
    return reply(200, { access_token: `access-${++google.seq}`, expires_in: 3600 })
  }
  if (url.host === 'appleid.apple.com' && url.pathname === '/auth/token') {
    const p = new URLSearchParams(String(init?.body))
    const [head, claims, sig] = (p.get('client_secret') ?? '').split('.')
    const c = JSON.parse(Buffer.from(claims, 'base64url').toString())
    apple.signedWell = verify('sha256', Buffer.from(`${head}.${claims}`), { key: appleKeys.publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')) && c.iss === 'TEAM' && c.sub === p.get('client_id') && JSON.parse(Buffer.from(head, 'base64url').toString()).kid === 'KID'
    apple.client = c.sub
    if (p.get('code') !== 'apple-code') return reply(400, { error: 'invalid_grant' })
    return reply(200, { refresh_token: 'apple-refresh', id_token: `x.${Buffer.from(JSON.stringify(apple.who)).toString('base64url')}.y` })
  }
  if (url.host === 'appleid.apple.com' && url.pathname === '/auth/revoke') {
    apple.revoked = new URLSearchParams(String(init?.body)).get('token') ?? ''
    apple.client = new URLSearchParams(String(init?.body)).get('client_id') ?? ''
    return reply(200)
  }
  if (url.host === 'oauth2.googleapis.com' && url.pathname === '/revoke') {
    google.revoked = true
    return reply(200, {})
  }
  if (url.host === 'www.googleapis.com' && url.pathname.startsWith('/calendar/v3/calendars/primary/events')) {
    const id = decodeURIComponent(url.pathname.split('/events/')[1] ?? '')
    const flags = ['sendUpdates', 'conferenceDataVersion'].filter((f) => url.searchParams.has(f)).map((f) => `${f}=${url.searchParams.get(f)}`)
    google.calls.push(`${method} /events${id ? `/${id}` : ''}${flags.length ? ` (${flags.join(', ')})` : ''}`)
    if (google.down) return reply(500, { error: 'backendError' })
    if (!String((init?.headers as Record<string, string>)?.authorization).startsWith('Bearer access-')) return reply(401, {})
    const body = init?.body ? JSON.parse(String(init.body)) : {}
    const meet = (e: FakeEvent) => {
      if (body.conferenceData?.createRequest && url.searchParams.get('conferenceDataVersion') === '1') e.hangoutLink = `https://meet.google.com/fake-${e.id}`
    }
    if (method === 'GET' && !id) {
      const from = Date.parse(url.searchParams.get('timeMin') ?? '')
      const to = Date.parse(url.searchParams.get('timeMax') ?? '')
      const items = [...google.events.values()].filter((e) => instant(e.start) >= from && instant(e.start) < to).sort((a, b) => instant(a.start) - instant(b.start))
      return reply(200, { items })
    }
    if (method === 'POST') {
      const e: FakeEvent = { id: `ev${++google.seq}`, ...body }
      delete (e as unknown as { conferenceData?: unknown }).conferenceData
      meet(e)
      google.events.set(e.id, e)
      return reply(200, e)
    }
    const e = google.events.get(id)
    if (!e) return reply(404, {})
    if (method === 'GET') return reply(200, e)
    if (method === 'PATCH') {
      const { conferenceData: _c, ...patch } = body
      Object.assign(e, patch)
      meet(e)
      return reply(200, e)
    }
    if (method === 'DELETE') {
      google.events.delete(id)
      return reply(204)
    }
  }
  return realFetch(input, init)
}

// ---------- Helpers ----------
let passed = 0
let failedChecks = 0
function ok(cond: unknown, what: string, seen?: unknown) {
  if (cond) passed++
  else failedChecks++
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${what}`, ...(cond || seen === undefined ? [] : [seen]))
}
const section = (title: string) => console.log(`\n${title}`)

async function main() {
  const { handler } = await import('../lambda/api')
  const { syncCalendar } = await import('../lambda/google')
  // The web app's own code builds the context and reads the answers, as in the browser
  const { buildContext } = (await import('../../src/lib/assistantContext.js')) as {
    buildContext: (now: Date, data: Record<string, unknown>) => { text: string; refs: Record<string, string> }
  }

  // One call to the API, as API Gateway would hand it over
  const api = async (routeKey: string, o: { token?: string; query?: Record<string, string>; body?: unknown; form?: Record<string, string>; id?: string } = {}) => {
    const res = (await handler({
      routeKey,
      headers: o.token ? { authorization: `Bearer ${o.token}` } : {},
      queryStringParameters: o.query,
      pathParameters: o.id ? { id: o.id } : undefined,
      body: o.form ? Buffer.from(new URLSearchParams(o.form).toString()).toString('base64') : o.body ? JSON.stringify(o.body) : undefined,
      isBase64Encoded: Boolean(o.form),
      requestContext: { domainName: 'api.test' },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any)) as { statusCode: number; headers?: Record<string, string>; body?: string }
    return { status: res.statusCode, location: res.headers?.location, data: res.body ? JSON.parse(res.body) : {} }
  }
  // Her calendar as the web app holds it (google.js)
  const events = async (token: string) => {
    const from = new Date(Date.now() - 31 * 86_400_000).toISOString()
    const to = new Date(Date.now() + 124 * 86_400_000).toISOString()
    const { data } = await api('GET /calendar/events', { token, query: { from, to } })
    return (data.events as { start: string; end: string; allDay: boolean }[]).map((e) => {
      const [y, m, d] = e.start.slice(0, 10).split('-').map(Number)
      return e.allDay ? { ...e, start: new Date(y, m - 1, d), end: new Date(y, m - 1, d) } : { ...e, start: new Date(e.start), end: new Date(e.end) }
    })
  }

  // ---------- 1. Sign-in ----------
  section('1. Sign in with Google')
  const nonce = 'n'.repeat(24)
  ok((await api('GET /google/start', { query: { origin: 'https://evil.example', nonce } })).status === 400, 'a site that is not the app cannot start a sign-in')
  const started = await api('GET /google/start', { query: { origin: ORIGIN, nonce } })
  const consent = new URL(started.location ?? 'http://x')
  ok(started.status === 302 && consent.host === 'accounts.google.com', 'start sends her to Google')
  ok(consent.searchParams.get('scope')?.includes('calendar.events') && consent.searchParams.get('access_type') === 'offline', 'asks for calendar events and a refresh token')
  ok(consent.searchParams.get('redirect_uri') === 'https://api.test/google/callback', 'Google returns her to the API callback')
  process.env.SIGN_IN_DOMAIN = 'app.test'
  const named = new URL((await api('GET /google/start', { query: { origin: ORIGIN, nonce } })).location ?? 'http://x')
  delete process.env.SIGN_IN_DOMAIN
  ok(named.searchParams.get('redirect_uri') === 'https://app.test/google/callback/', "with a custom domain, Google returns her to the app's own domain")
  const state = consent.searchParams.get('state') ?? ''
  ok((await api('GET /google/callback', { query: { code: 'fake-code', state: `${state}x` } })).status === 400, 'a forged state is refused')
  const denied = await api('GET /google/callback', { query: { error: 'access_denied', state } })
  ok(denied.location?.includes('google_error=denied'), 'cancelling on Google’s page returns her with a message')
  const back = await api('GET /google/callback', { query: { code: 'fake-code', state } })
  const backUrl = new URL(back.location ?? 'http://x')
  const code = backUrl.searchParams.get('google_code') ?? ''
  ok(back.status === 302 && backUrl.origin === ORIGIN && code && backUrl.searchParams.get('nonce') === nonce, 'callback returns her to the app with a one-time code')
  const stored = table.get('USER#g-1234567890|GOOGLE')
  ok(stored?.refresh && !String(stored.refresh).includes('refresh-1') && Buffer.from(String(stored.refresh), 'base64').toString() === 'sealed:refresh-1', 'her refresh token is stored encrypted, never as Google gave it')
  const signed = await api('POST /google/session', { body: { code } })
  const token = signed.data.token as string
  ok(signed.status === 200 && token && signed.data.email === 'ceo@example.com', 'the code becomes a session on this device')
  ok((await api('POST /google/session', { body: { code } })).status === 401, 'the same code cannot be used twice')
  ok(![...table.keys()].some((key) => key.includes(token)), 'the session token itself is not stored (only its hash)')
  ok((await api('GET /me', { token })).data.email === 'ceo@example.com', '/me says who she is')
  ok((await api('GET /me')).status === 401 && (await api('GET /calendar/events', { token: 'x'.repeat(43) })).status === 401, 'no session, no access')

  // ---------- 2. Calendar from the dashboard ----------
  section('2. Calendar')
  // What is already in her Google Calendar: a meeting somebody else set up, a holiday, one she declined
  google.events.set('g1', { id: 'g1', summary: 'Board prep', start: { dateTime: `${day(1)}T10:00:00` }, end: { dateTime: `${day(1)}T11:00:00` }, attendees: [{ email: 'ceo@example.com', self: true, responseStatus: 'accepted' }, { email: 'chair@example.com' }], hangoutLink: 'https://meet.google.com/fake-board' })
  google.events.set('g2', { id: 'g2', summary: 'Company holiday', start: { date: day(4) }, end: { date: day(5) } })
  google.events.set('g3', { id: 'g3', summary: 'Vendor pitch', start: { dateTime: `${day(1)}T16:00:00` }, end: { dateTime: `${day(1)}T17:00:00` }, attendees: [{ email: 'ceo@example.com', self: true, responseStatus: 'declined' }] })
  let list = await events(token)
  ok(list.length === 2 && !list.some((e) => (e as unknown as { title: string }).title === 'Vendor pitch'), 'her Google events are read; one she declined is left out')
  const board = list[0] as unknown as { title: string; guests: string[]; meet: string }
  ok(board.title === 'Board prep' && board.guests?.[0] === 'chair@example.com' && board.meet?.includes('meet.google.com'), 'guests and the Meet link come with the event')
  const made = await api('POST /calendar/events', { token, body: { title: 'Lunch with investors', date: day(2), start: '13:00', end: '14:00', calendar: 'board', tz: 'America/New_York' } })
  ok(made.status === 201 && made.data.event.source === 'board', 'the dashboard form creates an event in Google (and keeps its dashboard calendar)')
  ok(google.events.get(made.data.event.id)?.start.timeZone === 'America/New_York', 'saved in her time zone')
  const lunch = google.events.get(made.data.event.id)!
  lunch.attendees = [{ email: 'chair@example.com' }]
  const change = (body: object) => api('POST /calendar/events', { token, body: { id: lunch.id, tz: 'America/New_York', ...body } })
  google.calls.length = 0
  ok((await change({ title: 'Lunch' })).data.event.title === 'Lunch' && google.calls.join() === `PATCH /events/${lunch.id} (sendUpdates=all, conferenceDataVersion=1)` && lunch.start.dateTime === `${day(2)}T13:00:00` && lunch.attendees.length === 1, 'changed by hand: the same event, its time and guests kept, and Google tells them', { calls: google.calls, lunch })
  await change({ when: { date: day(3), endDate: day(4), allDay: false, start: '22:00', end: '01:00' }, location: 'Room 2' })
  ok(lunch.start.dateTime === `${day(3)}T22:00:00` && lunch.end.dateTime === `${day(4)}T01:00:00` && lunch.start.date === null && lunch.location === 'Room 2', 'a new time, past midnight', lunch)
  await change({ when: { date: day(3), endDate: day(4), allDay: true } })
  ok(lunch.start.date === day(3) && lunch.end.date === day(5) && lunch.start.dateTime === null, 'all day, two days (Google counts the day after the last)', lunch)
  const saturday = '2027-01-02'
  await change({ repeat: 'weekdays', when: { date: saturday, endDate: saturday, allDay: false, start: '09:00', end: '10:00' } })
  ok(lunch.start.dateTime === '2027-01-04T09:00:00' && lunch.end.dateTime === '2027-01-04T10:00:00' && (lunch as any).recurrence[0].includes('MO,TU'), 'Monday to Friday, from a Saturday: it starts on Monday', lunch)
  const bad = [{}, { title: ' ' }, { repeat: 'daily' }, { when: { date: day(3), endDate: day(2), allDay: true } }, { when: { date: day(3), endDate: day(3), start: '10:00', end: '09:00' } }, { id: '../x', title: 'x' }]
  ok((await Promise.all(bad.map(change))).every((r) => r.status === 400), 'a change that makes no sense is refused')
  ok((await api('DELETE /calendar/events/{id}', { token, id: made.data.event.id })).status === 204 && !google.events.has(made.data.event.id), 'the dashboard deletes it in Google')

  // ---------- 3. What Pamina does by voice (the server step after the model answers) ----------
  section('3. Voice changes written to Google')
  const user = 'g-1234567890'
  google.calls.length = 0
  let done = await syncCalendar(user, [{ name: 'add_event', input: { title: 'Budget review', date: day(1), start: '15:00', end: '16:00', guests: ['carlos@example.com', 'ana@example.com'], meet: true } }], {}, 'America/Guayaquil')
  const budget = [...google.events.values()].find((e) => e.summary === 'Budget review')
  ok(done.actions[0].input.synced === true && !done.failed, 'a new meeting is written to Google')
  ok(budget?.attendees?.length === 2 && budget.hangoutLink, 'with its two guests and a Meet link')
  ok(google.calls[0] === 'POST /events (sendUpdates=all, conferenceDataVersion=1)', 'Google is told to email the invitations')
  google.calls.length = 0
  done = await syncCalendar(user, [{ name: 'delete_item', input: { ref: 'e1' } }, { name: 'add_event', input: { title: 'Budget review', date: day(1), start: '17:00', end: '18:00' } }], { e1: budget!.id }, 'America/Guayaquil')
  ok(google.calls.join(' | ') === `GET /events/${budget!.id} | PATCH /events/${budget!.id} (sendUpdates=all, conferenceDataVersion=1)`, 'moving it changes the same Google event (no delete)')
  ok(google.events.get(budget!.id)?.start.dateTime === `${day(1)}T17:00:00` && google.events.get(budget!.id)?.attendees?.length === 2, 'new time, guests and link kept')
  ok(done.actions.every((a) => a.input.synced && a.input.moved), 'the app is told it was a move')
  google.calls.length = 0
  done = await syncCalendar(user, [{ name: 'delete_item', input: { ref: 'e1' } }, { name: 'add_event', input: { title: 'Dentist', date: day(3), start: '09:00', end: '10:00' } }], { e1: budget!.id }, 'America/Guayaquil')
  ok(!google.events.has(budget!.id) && [...google.events.values()].some((e) => e.summary === 'Dentist'), 'cancelling one meeting and adding an unrelated one is a delete and an add, not a move')
  ok(google.calls.includes(`DELETE /events/${budget!.id} (sendUpdates=all)`), 'guests are told about the cancellation')
  const tasks = await syncCalendar(user, [{ name: 'add_task', input: { title: 'x' } }, { name: 'delete_item', input: { ref: 't1' } }], {}, 'UTC')
  ok(tasks.actions.length === 2 && !tasks.actions.some((a) => a.input.synced), 'tasks and reminders are left to the app')
  google.down = true
  done = await syncCalendar(user, [{ name: 'add_event', input: { title: 'Nope', date: day(1), start: '08:00', end: '09:00' } }], {}, 'UTC')
  ok(done.failed === 'google' && done.actions.length === 0, 'Google down: nothing is reported as done')
  google.down = false

  // ---------- 4. A conversation with the real model ----------
  let transcript = ''
  if (TALK) {
    section('4. Conversation (real model, fake Google)')
    for (const e of [...google.events.values()]) if (e.summary === 'Dentist') google.events.delete(e.id)
    const names = ['Carlos Mendoza <carlos.mendoza@example.com>', 'Ana Torres <ana.torres@example.com>']
    const history: { role: 'user' | 'assistant'; text: string }[] = []
    const say = async (message: string, o: { signedIn?: boolean } = {}) => {
      const signedIn = o.signedIn !== false
      const ctx = buildContext(new Date(), { tasks: [], reminders: [], memories: [], names, events: signedIn ? await events(token) : [], me: 'ceo@example.com', google: signedIn ? { profile: { email: 'ceo@example.com' } } : null })
      google.calls.length = 0
      const eventIds = Object.fromEntries(Object.entries(ctx.refs).filter(([ref]) => ref[0] === 'e'))
      const res = await api('POST /chat', { token: signedIn ? token : undefined, body: { message, context: ctx.text, history: history.slice(-12), speak: false, tz: 'America/Guayaquil', eventIds } })
      history.push({ role: 'user', text: message }, { role: 'assistant', text: res.data.say ?? res.data.reply })
      const did = (res.data.actions as { name: string; input: Record<string, unknown> }[]).map((a) => `${a.name}${a.input.synced ? ' (written to Google)' : ''}`)
      const lines = [`She:    ${message}`, `Pamina: ${res.data.reply}`, ...(did.length ? [`        [actions: ${did.join(', ')}]`] : []), ...(google.calls.filter((c) => !c.startsWith('GET')).length ? [`        [Google: ${google.calls.filter((c) => !c.startsWith('GET')).join(' | ')}]`] : []), '']
      console.log(lines.map((l) => `  ${l}`).join('\n'))
      transcript += `${lines.join('\n')}\n`
      return res.data as { reply: string; actions: { name: string; input: Record<string, unknown> }[] }
    }
    const find = (title: RegExp) => [...google.events.values()].find((e) => title.test(e.summary ?? ''))

    await say('¿Qué tengo mañana?')
    const asked = await say('Agenda una reunión mañana a las tres de la tarde para revisar el presupuesto, invita a Carlos y a Ana, y ponle enlace de Meet.')
    ok(!find(/presupuesto/i) && !asked.actions.length, 'nothing is created or sent before she confirms the guests')
    await say('Sí, envíalas.')
    const meeting = find(/presupuesto/i)
    ok(meeting?.start.dateTime === `${day(1)}T15:00:00`, 'after her yes the meeting is in Google tomorrow at 3 PM')
    ok(meeting?.attendees?.map((a) => a.email).sort().join() === 'ana.torres@example.com,carlos.mendoza@example.com', 'Carlos and Ana are invited at the addresses from her list')
    ok(Boolean(meeting?.hangoutLink), 'it has a Google Meet link')
    await say('Mejor muévela a las cinco.')
    ok(meeting && google.events.get(meeting.id)?.start.dateTime === `${day(1)}T17:00:00` && google.events.get(meeting.id)?.attendees?.length === 2, 'moved to 5 PM: same event, same guests')
    await say("What's on my calendar tomorrow now?")
    await say('Cancela la reunión del presupuesto.')
    ok(!find(/presupuesto/i) && google.events.has('g1'), 'cancelled in Google; her other meeting is untouched')
    // Another device, where she has not signed in with Google
    history.length = 0
    transcript += '(not signed in with Google)\n'
    console.log('  (not signed in with Google)')
    const off = await say('Schedule a call with Ana tomorrow at nine and send her the invitation.', { signedIn: false })
    ok(!off.actions.some((a) => Array.isArray(a.input.guests)) && !google.calls.some((c) => !c.startsWith('GET')), 'not signed in with Google: no invitation is sent or claimed')
  }

  // ---------- Apple ----------
  section('Sign in with Apple')
  const from = { origin: ORIGIN, nonce }
  ok((await api('GET /health', { query: { apple: '1' } })).data.apple === false && (await api('GET /apple/start', { query: from })).status === 503, 'not offered until its key is there')
  Object.assign(appleParams, { 'apple-service-id': 'web.test', 'apple-signin-key': appleKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }), 'apple-signin-key-id': 'KID', 'apns-team-id': 'TEAM' })
  ok((await api('GET /health', { query: { apple: '1' } })).data.apple === true, 'offered once it is')
  ok((await api('GET /apple/start', { query: { ...from, origin: 'https://evil.example' } })).status === 400, 'a site that is not the app cannot start a sign-in')
  const page = new URL((await api('GET /apple/start', { query: from })).location ?? 'http://x')
  const astate = page.searchParams.get('state') ?? ''
  ok(page.host === 'appleid.apple.com' && page.searchParams.get('response_mode') === 'form_post' && page.searchParams.get('redirect_uri') === 'https://api.test/apple/callback', 'start sends her to Apple')
  ok((await api('POST /apple/callback', { form: { code: 'apple-code', state: `${astate}x` } })).status === 400, 'a forged state is refused')
  ok((await api('POST /apple/callback', { form: { error: 'user_cancelled_authorize', state: astate } })).location?.includes('google_error=denied'), 'cancelling returns her with a message')
  ok((await api('POST /apple/callback', { form: { code: 'wrong', state: astate } })).location?.includes('google_error=apple'), 'a code Apple refuses signs nobody in')
  apple.who = { sub: 'mal.1', aud: 'another.app', email: 'x@example.com', email_verified: true }
  ok((await api('POST /apple/callback', { form: { code: 'apple-code', state: astate } })).location?.includes('google_error=apple'), "another app's answer signs nobody in")
  apple.who = { sub: '001.abc', aud: 'web.test', email: 'ceo@example.com', email_verified: 'true' }
  table.set('EMAIL#ceo@example.com|USER', { pk: 'EMAIL#ceo@example.com', sk: 'USER', userId: 'g-1234567890' })
  const appleIn = async (form = {}) => {
    const r = await api('POST /apple/callback', { form: { code: 'apple-code', state: astate, ...form } })
    return { ...r, session: (await api('POST /google/session', { body: { code: new URL(r.location ?? 'http://x').searchParams.get('google_code') } })).data }
  }
  let ap = await appleIn({ user: JSON.stringify({ name: { firstName: 'Paula', lastName: 'Example' } }) })
  ok(ap.status === 303 && ap.location?.startsWith(ORIGIN) && apple.signedWell, 'back to the app with a one-time code; signed as Apple wants')
  ok(ap.session.provider === 'apple' && ap.session.name === 'Paula Example' && ap.session.email === 'ceo@example.com', 'the code becomes a session')
  ap = await appleIn()
  ok(ap.session.name === 'Paula Example', 'her name is kept (Apple says it only once)')
  ok(table.get('EMAIL#ceo@example.com|USER')?.userId === 'g-1234567890', 'an address of a Google account stays with it')
  ok((await api('POST /data', { token: ap.session.token, body: { base: 0, data: { tasks: [], events: [] } } })).status === 200 && !table.has('USER#g-1234567890|DATA'), 'her data is kept in her own account')
  ok((await api('GET /calendar/events', { token: ap.session.token, query: { from: new Date().toISOString(), to: new Date(Date.now() + 86_400_000).toISOString() } })).status === 401, "and she sees nobody's Google Calendar")
  // The iPhone app asks Apple itself
  ok((await api('POST /apple/native', { body: {} })).status === 400 && (await api('POST /apple/native', { body: { code: 'wrong' } })).status === 401, 'iPhone app: a missing or refused code signs nobody in')
  ok((await api('POST /apple/native', { body: { code: 'apple-code' } })).status === 401, "iPhone app: a code Apple gave the website is not the app's")
  apple.who = { ...apple.who, aud: 'com.heyreminders.app' }
  const inApp = await api('POST /apple/native', { body: { code: 'apple-code' } })
  ok(inApp.data.provider === 'apple' && inApp.data.name === 'Paula Example' && apple.signedWell && apple.client === 'com.heyreminders.app', 'iPhone app: signed in, under its own id')
  ok((await api('GET /data', { token: inApp.data.token })).data.version === (await api('GET /data', { token: ap.session.token })).data.version && [...table.keys()].filter((k) => k.startsWith('USER#a-') && k.endsWith('|GOOGLE')).length === 1, 'and it is the same account as on the web')
  apple.who = { ...apple.who, aud: 'web.test' }

  // The code handed to the phone app is only good with the secret it was asked for with
  const secret = 'a-secret-only-this-phone-has-0123456789'
  const challenge = createHash('sha256').update(secret).digest('base64url')
  const phoneCode = async () => {
    const s = new URL((await api('GET /apple/start', { query: { ...from, app: '1', challenge } })).location ?? 'http://x').searchParams.get('state') ?? ''
    return new URL((await api('POST /apple/callback', { form: { code: 'apple-code', state: s } })).location ?? 'http://x').searchParams.get('google_code')
  }
  ok((await api('GET /apple/start', { query: { ...from, challenge: 'short' } })).status === 400, 'a malformed fingerprint is refused')
  ok((await api('POST /google/session', { body: { code: await phoneCode() } })).status === 401 && (await api('POST /google/session', { body: { code: await phoneCode(), verifier: 'x' } })).status === 401, 'without the secret the code is worth nothing')
  ok(Boolean((await api('POST /google/session', { body: { code: await phoneCode(), verifier: secret } })).data.token), 'with it she is signed in')

  // Her Google Calendar on the Apple account
  const T = ap.session.token as string
  const range = { from: new Date().toISOString(), to: new Date(Date.now() + 86_400_000 * 3).toISOString() }
  const googleBefore = JSON.stringify(table.get('USER#g-1234567890|GOOGLE'))
  const asked = new URL((await api('GET /google/start', { query: { ...from, connect: '1' } })).location ?? 'http://x').searchParams.get('state') ?? ''
  const allowed = new URL((await api('GET /google/callback', { query: { code: 'fake-code', state: asked } })).location ?? 'http://x')
  const link = allowed.searchParams.get('google_connect')
  ok(link && !allowed.searchParams.get('google_code') && !table.get('USER#a-001.abc|GOOGLE')?.refresh, 'allowing it in Google connects nothing until the app that asked brings the code')
  ok((await api('POST /google/session', { body: { code: link } })).status === 401, 'that code signs nobody in')
  ok((await api('POST /google/connect', { body: { code: link } })).status === 401, 'and does nothing without a session')
  const linked = await api('POST /google/connect', { token: T, body: { code: link } })
  ok(linked.data.google === 'ceo@example.com' && (await api('GET /me', { token: T })).data.google === 'ceo@example.com', 'the app connects it to her account')
  ok((await api('POST /google/connect', { token: T, body: { code: link } })).status === 401, 'only once')
  ok(String(table.get('USER#a-001.abc|GOOGLE')?.refresh) !== 'refresh-1' && !JSON.stringify([...table.values()]).includes('"refresh-1"'), 'its token is stored encrypted')
  ok((await api('GET /calendar/events', { token: T, query: range })).status === 200, 'she sees her Google Calendar')
  ok(JSON.stringify(table.get('USER#g-1234567890|GOOGLE')) === googleBefore, 'the Google account with that address is left as it was')
  ok((await appleIn()).session.google === 'ceo@example.com', 'signing in with Apple again keeps it')
  ok((await api('DELETE /google/connect', { token: T })).status === 204 && (await api('GET /calendar/events', { token: T, query: range })).status === 401 && (await api('GET /data', { token: T })).status === 200, 'disconnecting takes the calendar off; the account and its data stay')
  const viaApp = new URL((await api('GET /apple/start', { query: { ...from, app: '1' } })).location ?? 'http://x').searchParams.get('state') ?? ''
  ok((await api('POST /apple/callback', { form: { code: 'apple-code', state: viaApp } })).location?.startsWith('heyreminders://signin?'), 'the phone app is handed the result through its link')

  // ---------- 5. She removes the app's access in her Google account ----------
  section('5. Access removed')
  const out = await api('POST /google/signout', { token, body: { everywhere: true } })
  ok(out.status === 204 && google.revoked && !table.has('USER#g-1234567890|GOOGLE'), 'disconnecting revokes the token at Google and deletes it here')
  ok((await api('GET /calendar/events', { token, query: { from: new Date().toISOString(), to: new Date(Date.now() + 86_400_000).toISOString() } })).status === 401, 'the old session no longer works')

  // ---------- 6. She deletes her account ----------
  section('6. Deleting the account')
  google.revoked = false
  const googleIn = async () => {
    const st = new URL((await api('GET /google/start', { query: from })).location ?? 'http://x').searchParams.get('state') ?? ''
    const code = new URL((await api('GET /google/callback', { query: { code: 'fake-code', state: st } })).location ?? 'http://x').searchParams.get('google_code')
    return (await api('POST /google/session', { body: { code } })).data.token as string
  }
  const [laptop, mobile] = [await googleIn(), await googleIn()]
  const mail = 'pamina-00000000-0000-4000-8000-000000000001'
  const base = (await api('GET /data', { token: laptop })).data.version
  await api('POST /data', { token: laptop, body: { base, data: { reminders: [{ id: '1', title: 'Private thing', emailId: mail }, { id: '2', title: 'No email' }] } } })
  table.set('DEVICE#abc|OWNER', { pk: 'DEVICE#abc', sk: 'OWNER', userId: 'g-1234567890' })
  table.set('USER#g-1234567890|DEVICE#abc', { pk: 'USER#g-1234567890', sk: 'DEVICE#abc' })
  table.set('USER#g-999|DATA', { pk: 'USER#g-999', sk: 'DATA', data: '{}' })
  table.set('EMAIL#other@example.com|USER', { pk: 'EMAIL#other@example.com', sk: 'USER', userId: 'g-999' })
  ok((await api('DELETE /me')).status === 401 && table.has('USER#g-1234567890|DATA'), 'nobody can do it without a session')
  schedulerDown = true
  ok((await api('DELETE /me', { token: mobile })).status === 500 && table.has('USER#g-1234567890|DATA') && !google.revoked, 'if a reminder cannot be cancelled nothing is deleted, and she can try again')
  schedulerDown = false
  // The Apple account of the same person first: her Google account is another one and stays as it is
  await api('POST /data', { token: T, body: { base: (await api('GET /data', { token: T })).data.version, data: { tasks: [{ id: 't', title: 'Apple thing' }] } } })
  Object.assign(table.get('USER#a-001.abc|GOOGLE') ?? {}, { refresh: table.get('USER#g-1234567890|GOOGLE')?.refresh, google: 'ceo@example.com' })
  ok((await api('DELETE /me', { token: T })).status === 204 && !JSON.stringify([...table]).includes('a-001.abc'), 'with Apple: nothing of hers is left')
  ok(apple.revoked === 'apple-refresh', 'and Apple is told')
  ok(!google.revoked && (await api('GET /data', { token: laptop })).status === 200, 'her separate Google account keeps working')
  ok((await api('DELETE /me', { token: laptop })).status === 204 && google.revoked, 'with Google: done, and Google is told')
  const left = JSON.stringify([...table])
  ok(!/g-1234567890|ceo@example|Private thing|DEVICE#abc/.test(left), 'nothing of hers is left: data, address, phones, sessions', left)
  ok(cancelled.includes(mail), 'the reminder waiting to be sent is cancelled')
  ok(table.has('USER#g-999|DATA') && table.has('EMAIL#other@example.com|USER'), "other people's accounts are untouched")
  const elsewhere = await api('GET /data', { token: mobile })
  ok(elsewhere.status === 401 && elsewhere.data.code === 'deleted', 'her other phone is told the account is gone, so it clears its copy')
  ok((await api('POST /data', { token: mobile, body: { base: 0, data: { tasks: [] } } })).status === 401 && !table.has('USER#g-1234567890|DATA'), 'and cannot bring the data back')
  ok((await api('GET /data', { token: 'x'.repeat(43) })).data.code === 'reconnect', 'an unknown session is only asked to sign in')
  const anew = await googleIn()
  ok((await api('GET /data', { token: anew })).data.version === 0, 'signing in again starts a new, empty account')

  console.log(`\n${passed} passed, ${failedChecks} failed`)
  if (transcript && process.env.TRANSCRIPT) (await import('node:fs')).writeFileSync(process.env.TRANSCRIPT, transcript)
  process.exit(failedChecks ? 1 : 0)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
