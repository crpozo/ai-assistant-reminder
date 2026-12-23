// Sign in with Apple: the same kind of account and session as Google sign-in (google.ts). It has no calendar of its own:
// her events are kept with the rest of her data, and she can connect a Google Calendar to it.
// The settings are SSM SecureString parameters, created by hand (see docs/ios.md):
//   <PARAM_PREFIX>apple-service-id, <PARAM_PREFIX>apple-signin-key (the whole .p8), <PARAM_PREFIX>apple-signin-key-id
//   and <PARAM_PREFIX>apns-team-id (the same team as the notifications)
import { createPrivateKey, type KeyObject, sign } from 'node:crypto'
import { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { DynamoDBDocumentClient, GetCommand, PutCommand } from '@aws-sdk/lib-dynamodb'
import { GetParametersCommand, SSMClient } from '@aws-sdk/client-ssm'
import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from 'aws-lambda'
import { json, loginCode, newSession, readState, redirect, returnTo, seal, signState, startRequest, stateSecret, unseal } from './google'
import { accountOf, saveAddress } from './push'

const db = DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } })
const ssm = new SSMClient({})
const TABLE = process.env.TABLE_NAME as string
const PREFIX = process.env.PARAM_PREFIX ?? '/ceo-assistant/'
const APPLE = process.env.APPLE_ID_HOST ?? 'https://appleid.apple.com'
// The iPhone app asks Apple by itself, under its own bundle id (the web and Android, under the service id)
const APP = process.env.APNS_TOPIC ?? 'com.heyreminders.app'

interface Settings {
  service: string
  key: KeyObject
  keyId: string
  team: string
}
let settings: Promise<Settings> | undefined
const appleSettings = () =>
  (settings ??= ssm
    .send(new GetParametersCommand({ Names: ['apple-service-id', 'apple-signin-key', 'apple-signin-key-id', 'apns-team-id'].map((n) => PREFIX + n), WithDecryption: true }))
    .then((r) => {
      const [service, key, keyId, team] = ['apple-service-id', 'apple-signin-key', 'apple-signin-key-id', 'apns-team-id'].map((n) => r.Parameters?.find((p) => p.Name === PREFIX + n)?.Value?.trim())
      if (!service || !key || !keyId || !team) throw new Error('not set up')
      return { service, key: createPrivateKey(key), keyId, team }
    })
    .catch((err) => {
      settings = undefined // try SSM again next time
      throw new Error(`Apple sign-in settings not usable (${(err as Error).name})`) // never the message: it could quote the key
    }))

/** Can people sign in with Apple yet? (the app only offers it then) */
export const appleReady = () => appleSettings().then(() => true, () => false)

const b64 = (v: object) => Buffer.from(JSON.stringify(v)).toString('base64url')
/** What proves to Apple it is us, instead of a fixed password: signed for this one request. */
function clientSecret(s: Settings, client: string): string {
  const now = Math.floor(Date.now() / 1000)
  const text = `${b64({ alg: 'ES256', kid: s.keyId })}.${b64({ iss: s.team, iat: now, exp: now + 300, aud: 'https://appleid.apple.com', sub: client })}`
  return `${text}.${sign('sha256', Buffer.from(text), { key: s.key, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`
}

// Apple posts its answer, so it comes to the API itself (the web app is only files)
const redirectUri = (event: APIGatewayProxyEventV2) => `https://${event.requestContext.domainName}/apple/callback`

/** GET /apple/start?origin=…&nonce=… → Apple's sign-in page. */
async function start(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> {
  const state = startRequest(event)
  if (!state) return json(400, { error: 'Bad sign-in request' })
  const query = new URLSearchParams({
    client_id: (await appleSettings()).service,
    redirect_uri: redirectUri(event),
    response_type: 'code',
    response_mode: 'form_post', // the only way Apple gives the name and address
    scope: 'name email',
    state: signState(state, await stateSecret()),
  })
  return redirect(`${APPLE}/auth/authorize?${query}`)
}

/** POST /apple/callback: Apple's answer; she goes back to the app with a one-time code, as with Google. */
async function callback(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> {
  const form = new URLSearchParams(event.isBase64Encoded ? Buffer.from(event.body ?? '', 'base64').toString('utf8') : (event.body ?? ''))
  const state = readState(form.get('state') ?? '', await stateSecret())
  if (!state) return json(400, { error: 'Sign-in expired. Go back to the app and try again.' })
  // 303: Apple posted here, but the app is opened with a plain visit
  const back = (params: Record<string, string>) => redirect(returnTo(state, params), 303)
  const code = form.get('code')
  if (!code) return back({ google_error: form.get('error') === 'user_cancelled_authorize' ? 'denied' : 'apple' })

  const s = await appleSettings()
  const userId = await identify(s, s.service, { code, redirect_uri: redirectUri(event) }, nameIn(form.get('user')))
  return userId ? back({ google_code: await loginCode(userId, state.v) }) : back({ google_error: 'apple' })
}

/** POST /apple/native { code, name? }: the iPhone app already asked Apple (its own window); its code becomes a session. */
async function native(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> {
  let sent: { code?: unknown; name?: unknown } = {}
  try {
    sent = JSON.parse((event.isBase64Encoded ? Buffer.from(event.body ?? '', 'base64').toString('utf8') : event.body) || '{}') ?? {}
  } catch {
    // answered below
  }
  if (typeof sent.code !== 'string' || !sent.code || sent.code.length > 2000) return json(400, { error: 'Bad code' })
  const name = typeof sent.name === 'string' ? sent.name.trim().slice(0, 100) || undefined : undefined
  const userId = await identify(await appleSettings(), APP, { code: sent.code }, name)
  return userId ? newSession(userId) : json(401, { error: 'Apple sign-in did not work. Try again.' })
}

/** Swaps Apple's code for who she is and keeps her account. The same person has the same id on the web and in the app. */
async function identify(s: Settings, client: string, params: { code: string; redirect_uri?: string }, name?: string): Promise<string | undefined> {
  const res = await fetch(`${APPLE}/auth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: client, client_secret: clientSecret(s, client), grant_type: 'authorization_code', ...params }),
    signal: AbortSignal.timeout(8000),
  })
  const data = (await res.json().catch(() => ({}))) as { id_token?: string; refresh_token?: string; error?: string }
  if (!res.ok || !data.id_token) {
    console.warn('Apple code exchange failed', { error: data.error })
    return undefined
  }
  // The id token came straight from Apple over TLS, so its payload is read as is
  const who = JSON.parse(Buffer.from(data.id_token.split('.')[1], 'base64url').toString('utf8')) as { sub?: string; aud?: string; email?: string; email_verified?: boolean | string }
  if (!who.sub || who.aud !== client) return undefined
  const userId = `a-${who.sub}`
  const key = { pk: `USER#${userId}`, sk: 'GOOGLE' }
  const old = (await db.send(new GetCommand({ TableName: TABLE, Key: key }))).Item
  const email = who.email ?? (old?.email as string | undefined)
  if (!email) return undefined // her data is kept under her address
  // Only kept to tell Apple when she deletes her account (see account.ts)
  const fresh = data.refresh_token && (await seal(data.refresh_token).catch(() => undefined))
  const kept = fresh ? { appleRefresh: fresh, appleClient: client } : {}
  // Apple says her name only the first time she signs in. A calendar she connected stays (see connect in google.ts)
  await db.send(new PutCommand({ TableName: TABLE, Item: { ...old, ...key, provider: 'apple', email, name: name ?? old?.name, ...kept, updatedAt: new Date().toISOString() } }))
  // An address that already leads to somebody's Google account stays with it
  if (who.email && String(who.email_verified) === 'true' && !(await accountOf(who.email))) await saveAddress(userId, who.email)
  return userId
}

/** She deleted her account: Apple stops listing the app under hers. */
export async function revokeApple(sealed: string, client?: string): Promise<void> {
  try {
    const s = await appleSettings()
    const id = client ?? s.service // (Apple only takes it back from whom it gave it to)
    const res = await fetch(`${APPLE}/auth/revoke`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: id, client_secret: clientSecret(s, id), token: await unseal(sealed), token_type_hint: 'refresh_token' }),
      signal: AbortSignal.timeout(8000),
    })
    if (!res.ok) console.warn('Apple did not take the revocation', { status: res.status })
  } catch (err) {
    console.warn('Apple could not be told', { name: (err as Error).name })
  }
}

function nameIn(user: string | null): string | undefined {
  try {
    const { firstName, lastName } = (JSON.parse(user ?? '') as { name?: { firstName?: unknown; lastName?: unknown } }).name ?? {}
    return [firstName, lastName].filter((n) => typeof n === 'string').join(' ').trim().slice(0, 100) || undefined
  } catch {
    return undefined
  }
}

/** The Apple routes of the API; undefined when the route is not one of them. */
export async function appleRoute(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2 | undefined> {
  try {
    if (event.routeKey === 'GET /apple/start') return await start(event)
    if (event.routeKey === 'POST /apple/callback') return await callback(event)
    if (event.routeKey === 'POST /apple/native') return await native(event)
    return undefined
  } catch (err) {
    console.error('Apple sign-in failed', { route: event.routeKey, message: (err as Error).message })
    return json(503, { error: 'Apple sign-in is not available right now. Go back to the app and try again.' })
  }
}
