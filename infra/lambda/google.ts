// Google sign-in and Google Calendar.
// She signs in with Google (OAuth authorization code, handled here and never in the browser). Her refresh
// token stays in the table, encrypted with our own KMS key; the browser only holds a session token of ours.
// The OAuth client id and secret are SSM SecureString parameters, created by hand:
//   <PARAM_PREFIX>google-client-id and <PARAM_PREFIX>google-client-secret
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { DeleteCommand, DynamoDBDocumentClient, GetCommand, PutCommand } from '@aws-sdk/lib-dynamodb'
import { DecryptCommand, EncryptCommand, KMSClient } from '@aws-sdk/client-kms'
import { GetParametersCommand, SSMClient } from '@aws-sdk/client-ssm'
import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from 'aws-lambda'
import type { Action } from './actions'
import { followEvents, type News, onClock, tellGuests } from './invites'
import { accountOf, deviceToken, removeDevice, removeDevices, saveAddress, saveDevice } from './push'
import { timeZone } from './scheduler'

const db = DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } })
const kms = new KMSClient({})
const ssm = new SSMClient({})
const TABLE = process.env.TABLE_NAME as string
const KEY_ID = process.env.GOOGLE_KEY_ARN
const PREFIX = process.env.PARAM_PREFIX ?? '/ceo-assistant/'
// Where the web app runs: sign-in only ever sends her back to one of these
const ORIGINS = (process.env.WEB_ORIGINS ?? '').split(',').filter(Boolean)
// Where the phone app is handed a finished sign-in (see ios/App/App/Info.plist)
const APP_LINK = 'heyreminders://signin'

// Phase 1: who she is, and her calendar events. Gmail, Contacts and Tasks come later.
const CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar.events'
const SCOPES = ['openid', 'email', 'profile', CALENDAR_SCOPE]
// A session lasts half a year from the last time the app was used: each day of use pushes its end back,
// so she signs in once per device and stays signed in
const SESSION_DAYS = 180
/** The new end of a session used now, or undefined when it was already pushed back today. */
export function renewed(ttl: number, now: number): number | undefined {
  const end = now + SESSION_DAYS * 86400
  return end - ttl >= 86400 ? end : undefined
}
const CALENDAR = 'https://www.googleapis.com/calendar/v3/calendars/primary/events'

/** A failure the app can show: `code` is 'reconnect' when she has to sign in with Google again. */
export class GoogleError extends Error {
  constructor(
    public status: number,
    public code: 'reconnect' | 'setup' | 'google' | 'bad_request',
    message: string
  ) {
    super(message)
  }
}

export const json = (statusCode: number, body?: unknown): APIGatewayProxyResultV2 => ({
  statusCode,
  headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  body: body === undefined ? '' : JSON.stringify(body),
})
export const redirect = (location: string, statusCode = 302): APIGatewayProxyResultV2 => ({ statusCode, headers: { location, 'cache-control': 'no-store' }, body: '' })

const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64url')
const sha = (s: string) => createHash('sha256').update(s).digest('hex')
const seconds = () => Math.floor(Date.now() / 1000)

// ---------- OAuth client (from SSM) ----------
let client: Promise<{ id: string; secret: string }> | undefined
const oauthClient = () =>
  (client ??= ssm
    .send(new GetParametersCommand({ Names: [`${PREFIX}google-client-id`, `${PREFIX}google-client-secret`], WithDecryption: true }))
    .then((r) => {
      const value = (name: string) => r.Parameters?.find((p) => p.Name === `${PREFIX}${name}`)?.Value?.trim()
      const id = value('google-client-id')
      const secret = value('google-client-secret')
      if (!id || !secret) throw new GoogleError(503, 'setup', 'Google sign-in is not set up yet')
      return { id, secret }
    })
    .catch((err) => {
      client = undefined // try SSM again next time
      throw err instanceof GoogleError ? err : new GoogleError(503, 'setup', 'Google sign-in is not set up yet')
    }))

// Google names the host of this address on its sign-in page. With a custom domain it is a page of the web
// app (public/google/callback) that hands Google's answer to this API; without one, the API itself.
const redirectUri = (event: APIGatewayProxyEventV2) =>
  process.env.SIGN_IN_DOMAIN ? `https://${process.env.SIGN_IN_DOMAIN}/google/callback/` : `https://${event.requestContext.domainName}/google/callback`

// The state that travels through Google (or Apple) and back: where to return her, signed so it can't be forged
interface State {
  o: string // origin
  n: string // the app's nonce
  t: number // good until
  a?: number // back to the phone app
  c?: number // only connecting her calendar to the account she already has (signed in with Apple)
  v?: string // the phone app: the one-time code is only good with the secret this is the fingerprint of
}
export const stateSecret = () => oauthClient().then((c) => c.secret)
export function signState(payload: object, secret: string): string {
  const body = b64(JSON.stringify(payload))
  return `${body}.${b64(createHmac('sha256', secret).update(body).digest())}`
}
export function readState(state: string, secret: string): State | undefined {
  const [body, mac] = state.split('.')
  if (!body || !mac) return undefined
  const want = createHmac('sha256', secret).update(body).digest()
  const got = Buffer.from(mac, 'base64url')
  if (got.length !== want.length || !timingSafeEqual(got, want)) return undefined
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
    return p.t > seconds() && ORIGINS.includes(p.o) ? p : undefined
  } catch {
    return undefined
  }
}

// ---------- Refresh token: encrypted with our KMS key before it touches the table ----------
export async function seal(text: string): Promise<string> {
  if (!KEY_ID) throw new GoogleError(503, 'setup', 'Google sign-in is not set up yet')
  const r = await kms.send(new EncryptCommand({ KeyId: KEY_ID, Plaintext: Buffer.from(text) }))
  return Buffer.from(r.CiphertextBlob as Uint8Array).toString('base64')
}
export async function unseal(sealed: string): Promise<string> {
  const r = await kms.send(new DecryptCommand({ KeyId: KEY_ID, CiphertextBlob: Buffer.from(sealed, 'base64') }))
  return Buffer.from(r.Plaintext as Uint8Array).toString('utf8')
}

async function tokenRequest(params: Record<string, string>) {
  const { id, secret } = await oauthClient()
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: id, client_secret: secret, ...params }),
    signal: AbortSignal.timeout(8000),
  })
  const data = (await res.json().catch(() => ({}))) as {
    access_token?: string
    refresh_token?: string
    id_token?: string
    scope?: string
    expires_in?: number
    error?: string
  }
  return { ok: res.ok, data }
}

// ---------- Sign-in ----------
/** What the app asks for when it starts a sign-in; undefined when it is not a request of ours. */
export function startRequest(event: APIGatewayProxyEventV2): State | undefined {
  const origin = event.queryStringParameters?.origin ?? ''
  const nonce = event.queryStringParameters?.nonce ?? ''
  // The phone app signs in through the phone's browser (Google refuses to show its page inside an app) and is
  // handed the result back through its own link
  const app = event.queryStringParameters?.app === '1'
  if (!ORIGINS.includes(origin) || !/^[\w-]{16,64}$/.test(nonce)) return undefined
  const connect = event.queryStringParameters?.connect === '1'
  // Another app of the phone could claim the same link and be handed the code: without the secret it is worth nothing
  const challenge = event.queryStringParameters?.challenge
  if (challenge !== undefined && !/^[\w-]{43}$/.test(challenge)) return undefined
  return { o: origin, n: nonce, t: seconds() + 600, ...(app ? { a: 1 } : {}), ...(connect ? { c: 1 } : {}), ...(challenge ? { v: challenge } : {}) }
}
/** Where she goes back to with the result: the web app, or the phone app through its own link. */
export const returnTo = (state: State, params: Record<string, string>) => `${state.a ? APP_LINK : `${state.o}/`}?${new URLSearchParams({ ...params, nonce: state.n })}`

/** GET /google/start?origin=…&nonce=… → Google's consent page. */
async function start(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> {
  const state = startRequest(event)
  if (!state) return json(400, { error: 'Bad sign-in request' })
  const { id, secret } = await oauthClient()
  const query = new URLSearchParams({
    client_id: id,
    redirect_uri: redirectUri(event),
    response_type: 'code',
    scope: SCOPES.join(' '),
    access_type: 'offline', // a refresh token, so her calendar works without her signing in each hour
    prompt: 'consent', // …which Google only hands out when it asks for consent
    include_granted_scopes: 'true',
    state: signState(state, secret),
  })
  return redirect(`https://accounts.google.com/o/oauth2/v2/auth?${query}`)
}

/** GET /google/callback: Google sends her back here with a code; we keep her tokens and return her to the app. */
async function callback(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> {
  const q = event.queryStringParameters ?? {}
  const { secret } = await oauthClient()
  const state = readState(q.state ?? '', secret)
  if (!state) return json(400, { error: 'Sign-in expired. Go back to the app and try again.' })
  const back = (params: Record<string, string>) => redirect(returnTo(state, params))
  if (!q.code) return back({ google_error: q.error === 'access_denied' ? 'denied' : 'failed' })

  const { ok, data } = await tokenRequest({ code: q.code, grant_type: 'authorization_code', redirect_uri: redirectUri(event) })
  if (!ok || !data.id_token) {
    console.warn('Google code exchange failed', { error: data.error })
    return back({ google_error: 'failed' })
  }
  // She can untick the calendar on Google's page: without it there is nothing to connect
  if (!data.scope?.split(' ').includes(CALENDAR_SCOPE)) return back({ google_error: 'calendar' })
  // The id token came straight from Google over TLS, so its payload is read as is
  const who = JSON.parse(Buffer.from(data.id_token.split('.')[1], 'base64url').toString('utf8')) as { sub?: string; email?: string; email_verified?: boolean; name?: string }
  if (!who.sub) return back({ google_error: 'failed' })
  if (state.c) {
    // Nothing is connected yet: the app that asked for it (it checks the nonce) brings this code back with its own
    // session (see connect), so nobody can be led into connecting their calendar to somebody else's account
    if (!data.refresh_token) return back({ google_error: 'failed' })
    const code = b64(randomBytes(32))
    const item = { pk: `LOGIN#${sha(code)}`, sk: 'CONNECT', refresh: await seal(data.refresh_token), google: who.email, scope: data.scope, v: state.v, ttl: seconds() + 120 }
    await db.send(new PutCommand({ TableName: TABLE, Item: item }))
    return back({ google_connect: code })
  }
  const userId = `g-${who.sub}`
  const old = await db.send(new GetCommand({ TableName: TABLE, Key: { pk: `USER#${userId}`, sk: 'GOOGLE' } }))
  const refresh = data.refresh_token ? await seal(data.refresh_token) : (old.Item?.refresh as string | undefined)
  if (!refresh) return back({ google_error: 'failed' })
  await db.send(
    new PutCommand({
      TableName: TABLE,
      Item: { pk: `USER#${userId}`, sk: 'GOOGLE', email: who.email, name: who.name, refresh, scope: data.scope, updatedAt: new Date().toISOString() },
    })
  )
  // So a reminder somebody sets for this address finds her phone (see push.ts); only an address Google checked is hers
  if (who.email && who.email_verified) await saveAddress(userId, who.email)
  if (data.access_token) access.set(userId, { token: data.access_token, until: Date.now() + ((data.expires_in ?? 3600) - 120) * 1000 })
  return back({ google_code: await loginCode(userId, state.v) })
}

/** A one-time code, good for two minutes, that the app swaps for its session (a session token never rides in a URL). */
export async function loginCode(userId: string, challenge?: string): Promise<string> {
  const code = b64(randomBytes(32))
  await db.send(new PutCommand({ TableName: TABLE, Item: { pk: `LOGIN#${sha(code)}`, sk: 'LOGIN', userId, v: challenge, ttl: seconds() + 120 } }))
  return code
}
/** Does whoever brings a one-time code have the secret it was asked for with? (the web asks without one) */
const proven = (used: Record<string, unknown> | undefined, verifier: unknown) =>
  !used?.v || (typeof verifier === 'string' && verifier.length <= 128 && createHash('sha256').update(verifier).digest('base64url') === used.v)
export const isGoogle = (userId: string) => userId.startsWith('g-')
const account = async (userId: string) => (await db.send(new GetCommand({ TableName: TABLE, Key: { pk: `USER#${userId}`, sk: 'GOOGLE' } }))).Item
/** Is there a Google Calendar? Always when she signed in with Google; with Apple, once she connected one. */
export const hasCalendar = async (userId: string) => isGoogle(userId) || Boolean((await account(userId))?.refresh)

/** POST /google/connect { code }: puts the calendar she just allowed on the account she is signed in with (Apple). */
async function connect(event: APIGatewayProxyEventV2, userId: string): Promise<APIGatewayProxyResultV2> {
  const { code, verifier } = body(event)
  if (isGoogle(userId) || typeof code !== 'string' || code.length > 100) return json(400, { error: 'Bad code' })
  const used = (await db.send(new DeleteCommand({ TableName: TABLE, Key: { pk: `LOGIN#${sha(code)}`, sk: 'CONNECT' }, ReturnValues: 'ALL_OLD' }))).Attributes
  const item = await account(userId)
  if (!used || !item || !proven(used, verifier) || (used.ttl as number) < seconds()) return json(401, { error: 'That took too long. Try again.' })
  await db.send(new PutCommand({ TableName: TABLE, Item: { ...item, refresh: used.refresh, scope: used.scope, google: used.google } }))
  return json(200, { google: used.google })
}

/** Takes the calendar off an Apple account; the account itself stays. (Google keeps the permission: she may also sign in with it.) */
async function disconnect(userId: string): Promise<void> {
  const { refresh, scope: _scope, google: _google, ...item } = (await account(userId)) ?? {}
  if (refresh) await db.send(new PutCommand({ TableName: TABLE, Item: item }))
  forgetAccess(userId)
}

/** POST /google/session { code } → { token, email, name }: the app's session on this device. */
async function session(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> {
  const { code, verifier } = body(event)
  if (typeof code !== 'string' || code.length > 100) return json(400, { error: 'Bad code' })
  const used = await db.send(new DeleteCommand({ TableName: TABLE, Key: { pk: `LOGIN#${sha(code)}`, sk: 'LOGIN' }, ReturnValues: 'ALL_OLD' }))
  const userId = used.Attributes?.userId as string | undefined
  if (!userId || !proven(used.Attributes, verifier) || (used.Attributes?.ttl as number) < seconds()) return json(401, { error: 'Sign-in expired. Try again.' })
  return newSession(userId)
}
/** She is who she says: a session for this device. */
export async function newSession(userId: string): Promise<APIGatewayProxyResultV2> {
  const profile = await db.send(new GetCommand({ TableName: TABLE, Key: { pk: `USER#${userId}`, sk: 'GOOGLE' } }))
  if (!profile.Item) return json(401, { error: 'Sign-in expired. Try again.' })
  const token = b64(randomBytes(32))
  await db.send(new PutCommand({ TableName: TABLE, Item: { pk: `SESSION#${sha(token)}`, sk: 'SESSION', userId, ttl: seconds() + SESSION_DAYS * 86400 } }))
  return json(200, { token, email: profile.Item.email, name: profile.Item.name, provider: profile.Item.provider, google: profile.Item.google })
}

const bearer = (event: APIGatewayProxyEventV2) => /^Bearer ([\w-]{20,100})$/.exec(event.headers?.authorization ?? '')?.[1]

/** Who is calling, from the session token the app sends; undefined when not signed in. */
export async function signedIn(event: APIGatewayProxyEventV2): Promise<{ userId: string } | undefined> {
  const token = bearer(event)
  if (!token) return undefined
  const s = await db.send(new GetCommand({ TableName: TABLE, Key: { pk: `SESSION#${sha(token)}`, sk: 'SESSION' } }))
  const userId = s.Item?.userId as string | undefined
  const ttl = s.Item?.ttl as number
  if (!userId || !(ttl > seconds())) return undefined
  const end = renewed(ttl, seconds())
  // Only if it is still there (she may have signed out meanwhile); a failure here never fails the call
  if (end)
    await db
      .send(new PutCommand({ TableName: TABLE, Item: { ...s.Item, ttl: end }, ConditionExpression: 'attribute_exists(userId)' }))
      .catch(() => {})
  return { userId }
}

/** Tell Google she left, so the app no longer shows under her account's connected apps. */
export async function revokeGoogle(sealed: string): Promise<void> {
  const refresh = await unseal(sealed).catch(() => '')
  if (!refresh) return
  await fetch('https://oauth2.googleapis.com/revoke', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token: refresh }),
    signal: AbortSignal.timeout(8000),
  }).catch(() => {})
}

export const sessionKey = (event: APIGatewayProxyEventV2) => `SESSION#${sha(bearer(event) ?? '')}`
/** The answer to a call without a session: sign in again or, when she deleted the account on another device, that it is gone. */
export async function noSession(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> {
  const gone = bearer(event) && (await db.send(new GetCommand({ TableName: TABLE, Key: { pk: sessionKey(event), sk: 'SESSION' } }))).Item?.deleted === true
  return gone ? json(401, { error: 'This account was deleted', code: 'deleted' }) : json(401, { error: 'Sign in with Google', code: 'reconnect' })
}

/** POST /google/signout { everywhere? }: ends this device's session; `everywhere` also disconnects Google. */
async function signOut(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> {
  const token = bearer(event)
  const user = await signedIn(event)
  if (token) await db.send(new DeleteCommand({ TableName: TABLE, Key: { pk: `SESSION#${sha(token)}`, sk: 'SESSION' } }))
  if (user && body(event).everywhere === true) {
    const key = { pk: `USER#${user.userId}`, sk: 'GOOGLE' }
    const item = await db.send(new GetCommand({ TableName: TABLE, Key: key }))
    if (item.Item?.refresh) {
      await revokeGoogle(item.Item.refresh as string)
    }
    await db.send(new DeleteCommand({ TableName: TABLE, Key: key }))
    await removeDevices(user.userId)
    forgetAccess(user.userId)
  }
  return json(204)
}

// ---------- Access tokens (an hour each, kept in memory between calls) ----------
const access = new Map<string, { token: string; until: number }>()
export const forgetAccess = (userId: string) => [...access.keys()].filter((k) => k === userId || k.startsWith(`${userId}|`)).forEach((k) => access.delete(k))

async function accessToken(userId: string): Promise<string> {
  const good = (k: string) => ((access.get(k)?.until ?? 0) > Date.now() ? access.get(k)?.token : undefined)
  const kept = isGoogle(userId) && good(userId)
  if (kept) return kept
  const key = { pk: `USER#${userId}`, sk: 'GOOGLE' }
  const item = await db.send(new GetCommand({ TableName: TABLE, Key: key }))
  if (!item.Item?.refresh) throw new GoogleError(401, 'reconnect', 'Sign in with Google again')
  // An Apple account can change which Google Calendar it has: a pass is only good for the one it was asked for
  const slot = isGoogle(userId) ? userId : `${userId}|${sha(item.Item.refresh as string)}`
  const same = good(slot)
  if (same) return same
  const { ok, data } = await tokenRequest({ grant_type: 'refresh_token', refresh_token: await unseal(item.Item.refresh as string) })
  if (!ok || !data.access_token) {
    // She removed the app's access, or Google expired the token: only signing in again fixes it
    if (data.error === 'invalid_grant') {
      await (isGoogle(userId) ? db.send(new DeleteCommand({ TableName: TABLE, Key: key })) : disconnect(userId))
      throw new GoogleError(401, 'reconnect', 'Sign in with Google again')
    }
    throw new GoogleError(502, 'google', 'Google is not answering')
  }
  access.set(slot, { token: data.access_token, until: Date.now() + ((data.expires_in ?? 3600) - 120) * 1000 })
  return data.access_token
}

// ---------- Calendar ----------
interface GoogleEvent {
  id: string
  status?: string
  summary?: string
  location?: string
  htmlLink?: string
  hangoutLink?: string
  start?: { date?: string; dateTime?: string }
  end?: { date?: string; dateTime?: string }
  attendees?: { email?: string; self?: boolean; responseStatus?: string }[]
  organizer?: { self?: boolean }
  recurrence?: string[]
  conferenceData?: unknown
  extendedProperties?: { private?: Record<string, string> }
  recurringEventId?: string // one day of an event that repeats: the id of the whole series
}

/** An event as the app shows it. Timed: ISO instants. All day: start is the day, YYYY-MM-DD. */
export interface CalendarEvent {
  id: string
  title: string
  start: string
  end: string
  allDay: boolean
  location?: string
  source: string
  link?: string
  meet?: string // Google Meet link
  guests?: string[] // who else is invited (addresses)
  repeats?: boolean // one day of an event that repeats
}

const SOURCES = ['work', 'board', 'personal', 'travel']

function toEvent(e: GoogleEvent): CalendarEvent | undefined {
  const allDay = Boolean(e.start?.date)
  const start = e.start?.date ?? e.start?.dateTime
  const end = e.end?.date ?? e.end?.dateTime
  if (!e.id || !start || !end || e.status === 'cancelled') return undefined
  // An invitation she declined is not on her day
  if (e.attendees?.some((a) => a.self && a.responseStatus === 'declined')) return undefined
  const source = e.extendedProperties?.private?.pamina
  return {
    id: e.id,
    title: e.summary?.trim() || '(No title)',
    start,
    end,
    allDay,
    location: e.location || undefined,
    source: source && SOURCES.includes(source) ? source : 'work',
    link: e.htmlLink,
    meet: e.hangoutLink,
    guests: e.attendees?.filter((a) => !a.self && a.email).map((a) => a.email as string).slice(0, 30),
    ...(e.recurringEventId ? { repeats: true } : {}),
  }
}

async function calendar<T>(userId: string, path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const call = async () =>
    fetch(`${CALENDAR}${path}`, {
      method: init.method ?? 'GET',
      headers: { authorization: `Bearer ${await accessToken(userId)}`, ...(init.body ? { 'content-type': 'application/json' } : {}) },
      body: init.body ? JSON.stringify(init.body) : undefined,
      signal: AbortSignal.timeout(8000),
    })
  let res = await call()
  if (res.status === 401) {
    forgetAccess(userId) // the cached token was revoked early: one more try with a new one
    res = await call()
  }
  // Deleting something already gone is done
  if (init.method === 'DELETE' && (res.ok || res.status === 404 || res.status === 410)) return undefined as T
  if (!res.ok) {
    console.warn('Google Calendar failed', { status: res.status, method: init.method ?? 'GET' })
    if (res.status === 401 || res.status === 403) throw new GoogleError(401, 'reconnect', 'Sign in with Google again')
    throw new GoogleError(502, 'google', 'Google Calendar is not answering')
  }
  return (await res.json()) as T
}

const isDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v))
const isTime = (v: unknown): v is string => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v)
const dayAfter = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)

/** When an event is, as Google wants it: her wall-clock time plus her time zone (all day: the day itself). */
function when(i: { date: string; start?: unknown; end?: unknown; allDay?: unknown }, tz: string) {
  if (i.allDay || !isTime(i.start)) return { start: { date: i.date }, end: { date: dayAfter(i.date) } }
  const end = isTime(i.end) && i.end > i.start ? i.end : `${String(Math.min(Number(i.start.slice(0, 2)) + 1, 23)).padStart(2, '0')}:${i.start.slice(3)}`
  return { start: { dateTime: `${i.date}T${i.start}:00`, timeZone: tz }, end: { dateTime: `${i.date}T${end}:00`, timeZone: tz } }
}

export async function listEvents(userId: string, from: Date, to: Date): Promise<CalendarEvent[]> {
  const events: CalendarEvent[] = []
  let pageToken: string | undefined
  for (let page = 0; page < 4; page++) {
    const query = new URLSearchParams({
      singleEvents: 'true', // repeating meetings come as their own dated events
      orderBy: 'startTime',
      timeMin: from.toISOString(),
      timeMax: to.toISOString(),
      maxResults: '250',
      fields: 'nextPageToken,items(id,status,summary,location,htmlLink,hangoutLink,start,end,recurringEventId,attendees(email,self,responseStatus),extendedProperties/private)',
      ...(pageToken ? { pageToken } : {}),
    })
    const r = await calendar<{ items?: GoogleEvent[]; nextPageToken?: string }>(userId, `?${query}`)
    for (const e of r.items ?? []) {
      const ev = toEvent(e)
      if (ev) events.push(ev)
    }
    pageToken = r.nextPageToken
    if (!pageToken) break
  }
  return events
}

interface NewEvent {
  title: string
  date: string
  start?: unknown
  end?: unknown
  allDay?: unknown
  calendar?: unknown
  location?: unknown
  guests?: unknown // addresses to invite: Google emails them the invitation
  meet?: unknown // true: with a Google Meet link
  repeat?: unknown // 'daily' | 'weekdays' | 'weekly' | 'monthly' | 'yearly': a reminder that repeats is a repeating event
  description?: unknown // who it comes from, when somebody who uses the app put it here (see invites.ts)
  reminder?: unknown // true: the calendar copy of a reminder
}

type Invited = Parameters<typeof tellGuests>[3]

const RULES: Record<string, string> = { daily: 'RRULE:FREQ=DAILY', weekdays: 'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', weekly: 'RRULE:FREQ=WEEKLY', monthly: 'RRULE:FREQ=MONTHLY', yearly: 'RRULE:FREQ=YEARLY' }
/** Google makes the first day an occurrence, so Monday to Friday never starts on a weekend. */
export function firstDay(date: string, repeat: unknown): string {
  if (repeat !== 'weekdays') return date
  const day = new Date(`${date}T00:00:00Z`).getUTCDay()
  return day === 6 ? dayAfter(dayAfter(date)) : day === 0 ? dayAfter(date) : date
}
/** What Google is sent for a new event. */
export function eventBody(i: NewEvent, tz: string) {
  const guests = guestList(i.guests)
  const rule = RULES[i.repeat as string]
  return {
    summary: i.title,
    location: typeof i.location === 'string' && i.location ? i.location : undefined,
    description: typeof i.description === 'string' && i.description ? i.description.slice(0, 300) : undefined,
    ...when({ ...i, date: firstDay(i.date, i.repeat) }, tz),
    ...(rule ? { recurrence: [rule] } : {}),
    ...(guests.length ? { attendees: guests.map((email) => ({ email })) } : {}),
    ...(i.meet === true ? meetRoom() : {}),
    // Which of her dashboard calendars it belongs to (Work, Board…) rides along with the event
    extendedProperties: { private: { pamina: SOURCES.includes(i.calendar as string) ? i.calendar : 'work', ...(i.reminder === true ? { reminder: '1' } : {}) } },
  }
}

const guestList = (v: unknown) => (Array.isArray(v) ? v.filter((g): g is string => typeof g === 'string' && /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(g)) : [])
// A new Google Meet room for the event
const meetRoom = () => ({ conferenceData: { createRequest: { requestId: randomUUID(), conferenceSolutionKey: { type: 'hangoutsMeet' } } } })
// Guests hear about it from Google (invitation, new time, cancellation); the Meet room needs version 1
const NOTIFY = 'sendUpdates=all&conferenceDataVersion=1'

export async function insertEvent(userId: string, i: NewEvent, tz: string): Promise<CalendarEvent> {
  const created = await calendar<GoogleEvent>(userId, `?${NOTIFY}`, { method: 'POST', body: eventBody(i, tz) })
  return toEvent(created) as CalendarEvent
}

/**
 * What Google is sent when she changes an event by hand: only what she changed, so its guests, video link and notes
 * stay. Undefined when it makes no sense.
 */
export function changeBody(b: Record<string, unknown>, tz: string): Record<string, unknown> | undefined {
  const title = typeof b.title === 'string' ? b.title.trim().slice(0, 140) : undefined
  if (title === '') return undefined
  const rule = RULES[b.repeat as string]
  let at = {}
  if (b.when !== undefined || rule) {
    const { date, endDate, allDay, start, end } = (b.when ?? {}) as Record<string, unknown>
    if (!isDay(date) || !isDay(endDate) || endDate < date) return undefined
    if (!allDay && (!isTime(start) || !isTime(end) || `${endDate}T${end}` <= `${date}T${start}`)) return undefined
    const first = firstDay(date, b.repeat)
    const last = new Date(Date.parse(endDate) + Date.parse(first) - Date.parse(date)).toISOString().slice(0, 10)
    // (the other kind of time is taken off: Google refuses an event with a day and an hour)
    const none = { date: null, dateTime: null, timeZone: null }
    at = allDay
      ? { start: { ...none, date: first }, end: { ...none, date: dayAfter(last) } }
      : { start: { ...none, dateTime: `${first}T${start}:00`, timeZone: tz }, end: { ...none, dateTime: `${last}T${end}:00`, timeZone: tz } }
  }
  const change = {
    ...(title ? { summary: title } : {}),
    ...(typeof b.location === 'string' ? { location: b.location.slice(0, 200) } : {}),
    ...(SOURCES.includes(b.calendar as string) ? { extendedProperties: { private: { pamina: b.calendar } } } : {}),
    ...(rule ? { recurrence: [rule] } : {}),
    ...at,
  }
  return Object.keys(change).length ? change : undefined
}

export const deleteEvent = (userId: string, id: string) => calendar<void>(userId, `/${encodeURIComponent(id)}?sendUpdates=all`, { method: 'DELETE' })

/**
 * What Google tells the guests of one of her meetings by email, told on their phones by the app too.
 * Not for the calendar copy of a reminder: that one reaches them as a reminder, at its time (see push.ts).
 */
async function tellOthers(userId: string, what: News, e: GoogleEvent, o: { at?: NewEvent; tz?: string; to?: string[]; spanish?: boolean } = {}): Promise<void> {
  const to = o.to ?? (e.attendees ?? []).flatMap((a) => (a.self || !a.email ? [] : [a.email]))
  if (!to.length || e.extendedProperties?.private?.reminder) return
  const [date, start] = o.at ? [o.at.date, o.at.start as string | undefined] : e.start?.dateTime ? onClock(e.start.dateTime, o.tz ?? 'UTC') : [e.start?.date ?? '', undefined]
  await tellGuests(userId, to, what, { title: e.summary?.trim() || '(No title)', date, start, allDay: !start, repeat: o.at?.repeat as string | undefined, spanish: o.spanish })
}

/** Deletes one of her events; when it was a meeting of hers still ahead, its guests hear that it was cancelled. */
async function cancelEvent(userId: string, id: string, spanish?: boolean): Promise<void> {
  const old = await calendar<GoogleEvent>(userId, `/${encodeURIComponent(id)}?fields=id,summary,end,recurrence,organizer(self),attendees(email,self),extendedProperties/private`).catch(() => undefined)
  await deleteEvent(userId, id)
  // (a meeting somebody else invited her to only leaves her own calendar)
  if (old?.organizer?.self && (old.recurrence || Date.parse(old.end?.dateTime ?? old.end?.date ?? '') > Date.now())) await tellOthers(userId, 'cancelled', old, { spanish })
}

/**
 * The address of the Google Calendar an Apple account connected is hers as well, once Google says it checked it:
 * whoever invites her there finds her phone (see accountOf in push.ts).
 */
async function saveGoogleAddress(userId: string, email: unknown): Promise<void> {
  if (typeof email !== 'string' || !email || (await accountOf(email))) return
  const res = await fetch('https://openidconnect.googleapis.com/v1/userinfo', { headers: { authorization: `Bearer ${await accessToken(userId)}` }, signal: AbortSignal.timeout(5000) })
  const who = res.ok ? ((await res.json()) as { email?: string; email_verified?: boolean }) : {}
  if (who.email_verified === true && who.email?.toLowerCase() === email.toLowerCase()) await saveAddress(userId, email)
}

// Same meeting under two wordings ("Sales meeting" / "Sales meeting with Juan"): they share a real word
const words = (s: string) =>
  new Set(
    s
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 3 && !['with', 'para', 'meeting', 'reunion', 'call', 'llamada'].includes(w))
  )
function sameMeeting(a: string, b: string): boolean {
  const x = a.trim().toLowerCase()
  const y = b.trim().toLowerCase()
  if (x === y || x.includes(y) || y.includes(x)) return true
  const wb = words(b)
  return [...words(a)].some((w) => wb.has(w))
}

/**
 * Writes the calendar changes of one answer to her Google Calendar, before she hears "done".
 * `ids` maps the refs the model used ([e1]…) to Google event ids. The actions that were written come back
 * marked `synced` (the app then only refreshes); `failed` says why something could not be written.
 */
export async function syncCalendar(
  userId: string,
  actions: Action[],
  ids: Record<string, string>,
  tzRaw?: string,
  spanish?: boolean
): Promise<{ actions: Action[]; failed?: 'reconnect' | 'google' }> {
  const tz = timeZone(tzRaw)
  const isDelete = (a: Action) => a.name === 'delete_item' && typeof a.input.ref === 'string' && Boolean(ids[a.input.ref])
  const deletes = actions.filter(isDelete)
  const adds = actions.filter((a) => a.name === 'add_event' && isDay(a.input.date))
  if (!deletes.length && !adds.length) return { actions }
  let failed: 'reconnect' | 'google' | undefined
  const out = new Map<Action, Action | null>() // null: could not be written, so it is dropped
  const fail = (err: unknown, a: Action) => {
    failed = err instanceof GoogleError && err.code === 'reconnect' ? 'reconnect' : (failed ?? 'google')
    console.warn('Calendar sync failed', { action: a.name, message: (err as Error).message })
    out.set(a, null)
  }

  // "Move the sales meeting to eleven" arrives as delete + add: the same Google event moves instead,
  // so its guests, video link and notes stay
  let moved = false
  if (deletes.length === 1 && adds.length === 1) {
    const [del] = deletes
    const [add] = adds
    const id = ids[del.input.ref as string]
    try {
      const old = await calendar<GoogleEvent>(userId, `/${encodeURIComponent(id)}?fields=id,summary,location,start,end,hangoutLink,recurringEventId,attendees(email,self,responseStatus),extendedProperties/private`)
      const title = String(add.input.title ?? '')
      if (sameMeeting(old.summary ?? '', title)) {
        // "Todos los jueves a las 8": it starts repeating (or, one day of a series, the whole series changes)
        const rule = RULES[add.input.repeat as string]
        const target = rule && old.recurringEventId ? old.recurringEventId : id
        const at = when({ ...(add.input as unknown as NewEvent), date: firstDay(String(add.input.date), add.input.repeat) }, tz)
        const sameTime =
          (old.start?.date ?? old.start?.dateTime?.slice(0, 16)) === (at.start.date ?? at.start.dateTime?.slice(0, 16)) &&
          (old.end?.date ?? old.end?.dateTime?.slice(0, 16)) === (at.end.date ?? at.end.dateTime?.slice(0, 16))
        // New guests join the ones already invited; a Meet link is added if it has none
        const invited = new Set((old.attendees ?? []).map((a) => a.email?.toLowerCase()))
        const more = guestList(add.input.guests).filter((g) => !invited.has(g))
        await calendar<GoogleEvent>(userId, `/${encodeURIComponent(target)}?${NOTIFY}`, {
          method: 'PATCH',
          // Same time: she renamed it. Otherwise it keeps the name it has in her calendar.
          body: {
            ...at,
            ...(rule ? { recurrence: [rule] } : {}),
            ...(sameTime ? { summary: title } : {}),
            ...(add.input.location ? { location: add.input.location } : {}),
            ...(more.length ? { attendees: [...(old.attendees ?? []), ...more.map((email) => ({ email }))] } : {}),
            ...(add.input.meet === true && !old.hangoutLink ? meetRoom() : {}),
          },
        })
        const now = { ...old, summary: sameTime ? title : old.summary }
        const about = { at: add.input as unknown as NewEvent, spanish }
        if (!sameTime || rule || title !== old.summary || (add.input.location && add.input.location !== old.location)) await tellOthers(userId, !sameTime || rule ? 'moved' : 'changed', now, about)
        if (more.length) await tellOthers(userId, 'invite', now, { ...about, to: more })
        out.set(del, { name: del.name, input: { ...del.input, synced: true, moved: true } })
        out.set(add, { name: add.name, input: { ...add.input, synced: true, moved: true } })
        moved = true
      }
    } catch (err) {
      if (err instanceof GoogleError && err.code === 'reconnect') {
        fail(err, del)
        fail(err, add)
        moved = true
      }
      // otherwise fall through to a plain delete and add
    }
  }
  if (!moved) {
    await Promise.all([
      ...deletes.map((a) =>
        cancelEvent(userId, ids[a.input.ref as string], spanish)
          .then(() => out.set(a, { name: a.name, input: { ...a.input, synced: true } }))
          .catch((err) => fail(err, a))
      ),
      ...adds.map((a) =>
        insertEvent(userId, a.input as unknown as NewEvent, tz)
          .then(async (made) => {
            if (a.input.reminder !== true) await tellGuests(userId, guestList(a.input.guests), 'invite', { ...(a.input as unknown as Invited), spanish })
            return made
          })
          .then((made) => out.set(a, { name: a.name, input: { ...a.input, synced: true, ...(made?.id ? { eventId: made.id } : {}) } }))
          .catch((err) => fail(err, a))
      ),
    ])
  }
  return { actions: actions.flatMap((a) => (out.has(a) ? (out.get(a) ? [out.get(a) as Action] : []) : [a])), failed }
}

function body(event: APIGatewayProxyEventV2): Record<string, unknown> {
  if (!event.body) return {}
  try {
    const v = JSON.parse(event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body)
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {}
  } catch {
    return {}
  }
}

/** The Google routes of the API; undefined when the route is not one of them. */
export async function googleRoute(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2 | undefined> {
  const route = event.routeKey
  if (!/^(GET|POST|DELETE) \/(google|me|calendar|data|devices)\b/.test(route)) return undefined
  try {
    if (route === 'GET /google/start') return await start(event)
    if (route === 'GET /google/callback') return await callback(event)
    if (route === 'POST /google/session') return await session(event)
    if (route === 'POST /google/signout') return await signOut(event)

    const user = await signedIn(event)
    if (!user) return await noSession(event)
    if (route === 'GET /me') {
      const p = await db.send(new GetCommand({ TableName: TABLE, Key: { pk: `USER#${user.userId}`, sk: 'GOOGLE' } }))
      if (!p.Item) return json(401, { error: 'Sign in with Google', code: 'reconnect' })
      if (p.Item.google) await saveGoogleAddress(user.userId, p.Item.google).catch((err) => console.warn('Google address not kept', { message: (err as Error).message }))
      return json(200, { email: p.Item.email, name: p.Item.name, provider: p.Item.provider, google: p.Item.google })
    }
    if (route === 'POST /google/connect') return await connect(event, user.userId)
    if (route === 'DELETE /google/connect') {
      if (!isGoogle(user.userId)) await disconnect(user.userId)
      return json(204)
    }
    // Her tasks, reminders, names and notes: one document per person, the same on every device.
    // A save names the version it started from; if another device saved meanwhile, it gets that one back to merge.
    if (route === 'GET /data') {
      const d = await db.send(new GetCommand({ TableName: TABLE, Key: { pk: `USER#${user.userId}`, sk: 'DATA' } }))
      return json(200, { data: d.Item ? JSON.parse(d.Item.data as string) : null, version: (d.Item?.version as number) ?? 0 })
    }
    if (route === 'POST /data') {
      const b = body(event)
      const base = typeof b.base === 'number' && Number.isInteger(b.base) && b.base >= 0 ? b.base : -1
      const data = b.data && typeof b.data === 'object' && !Array.isArray(b.data) ? JSON.stringify(b.data) : ''
      if (base < 0 || !data || data.length > 300_000) return json(400, { error: 'Bad data' })
      try {
        const { Attributes: old } = await db.send(
          new PutCommand({
            TableName: TABLE,
            Item: { pk: `USER#${user.userId}`, sk: 'DATA', data, version: base + 1, updatedAt: new Date().toISOString() },
            ConditionExpression: base ? 'version = :base' : 'attribute_not_exists(pk)',
            ...(base ? { ExpressionAttributeValues: { ':base': base } } : {}),
            ReturnValues: 'ALL_OLD',
          })
        )
        // A meeting she deleted or changed by hand: whoever she invited to it through the app sees it too
        if (old) await followEvents(user.userId, old.data as string, data)
        return json(200, { version: base + 1 })
      } catch (err) {
        if ((err as Error).name !== 'ConditionalCheckFailedException') throw err
        const d = await db.send(new GetCommand({ TableName: TABLE, Key: { pk: `USER#${user.userId}`, sk: 'DATA' }, ConsistentRead: true }))
        return json(409, { data: d.Item ? JSON.parse(d.Item.data as string) : null, version: (d.Item?.version as number) ?? 0 })
      }
    }
    // The phone app: this phone gets her reminders as notifications, until she signs out on it
    if (route === 'POST /devices' || route === 'DELETE /devices') {
      const token = deviceToken(body(event).token)
      if (!token) return json(400, { error: 'Bad device token' })
      await (route === 'POST /devices' ? saveDevice : removeDevice)(user.userId, token)
      return json(204)
    }
    if (route === 'GET /calendar/events') {
      const q = event.queryStringParameters ?? {}
      const from = new Date(q.from ?? '')
      const to = new Date(q.to ?? '')
      const span = to.getTime() - from.getTime()
      if (!(span > 0 && span <= 400 * 86_400_000)) return json(400, { error: 'from and to must be dates up to 400 days apart' })
      return json(200, { events: await listEvents(user.userId, from, to) })
    }
    if (route === 'POST /calendar/events') {
      const b = body(event)
      // One she changed by hand (here, not in a route of its own: that would be a change of the infrastructure)
      if (b.id !== undefined) {
        const change = changeBody(b, timeZone(b.tz))
        if (typeof b.id !== 'string' || !/^[\w-]{1,1024}$/.test(b.id) || !change) return json(400, { error: 'That change makes no sense' })
        const made = await calendar<GoogleEvent>(user.userId, `/${encodeURIComponent(b.id)}?${NOTIFY}`, { method: 'PATCH', body: change })
        if (change.start || change.summary || change.location !== undefined) await tellOthers(user.userId, change.start ? 'moved' : 'changed', made, { tz: timeZone(b.tz) })
        return json(200, { event: toEvent(made) })
      }
      const title = typeof b.title === 'string' ? b.title.trim().slice(0, 140) : ''
      if (!title || !isDay(b.date) || (!b.allDay && !isTime(b.start))) return json(400, { error: 'An event needs a title, a day and a start time' })
      const made = await insertEvent(user.userId, { ...b, title, date: b.date }, timeZone(b.tz))
      await tellGuests(user.userId, guestList(b.guests), 'invite', { ...(b as unknown as Invited), title, date: b.date })
      return json(201, { event: made })
    }
    if (route === 'DELETE /calendar/events/{id}') {
      const id = event.pathParameters?.id ?? ''
      if (!/^[\w-]{1,1024}$/.test(id)) return json(400, { error: 'Bad event id' })
      await cancelEvent(user.userId, id)
      return json(204)
    }
    return json(404, { error: 'Route not found' })
  } catch (err) {
    if (err instanceof GoogleError) return json(err.status, { error: err.message, code: err.code })
    console.error('Google route failed', { route, name: (err as Error).name, message: (err as Error).message })
    return json(500, { error: 'Internal error' })
  }
}
