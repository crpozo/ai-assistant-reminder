// Notifications on her phone: iPhones straight through Apple (APNs, over HTTP/2), Android phones through Google
// (Firebase Cloud Messaging, the only way into an Android phone with the app closed).
// The app registers each phone here (POST /devices) under the Google account signed in on it.
// Apple's key is three SSM SecureString parameters, created by hand (see docs/ios.md):
//   <PARAM_PREFIX>apns-key (the whole .p8 file), <PARAM_PREFIX>apns-key-id and <PARAM_PREFIX>apns-team-id
// Google needs no key, only one more parameter that says who to ask: <PARAM_PREFIX>fcm-service-account, the JSON settings of
// the trust set up in Google Cloud (see docs/android.md). Whichever is missing, those phones get their reminders by email.
import { createHash, createHmac, createPrivateKey, type KeyObject, sign } from 'node:crypto'
import { connect } from 'node:http2'
import { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { DeleteCommand, DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb'
import { GetParametersCommand, SSMClient } from '@aws-sdk/client-ssm'

const db = DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } })
const ssm = new SSMClient({})
const TABLE = process.env.TABLE_NAME as string
const PREFIX = process.env.PARAM_PREFIX ?? '/ceo-assistant/'
const TOPIC = process.env.APNS_TOPIC ?? 'com.heyreminders.app' // the app's bundle id
// TestFlight and App Store installs live on the first; one run from Xcode only exists on the second
const HOSTS = (process.env.APNS_HOSTS ?? 'https://api.push.apple.com,https://api.sandbox.push.apple.com').split(',')
const FCM_HOST = process.env.FCM_HOST ?? 'https://fcm.googleapis.com'

// ---------- Phones ----------
const isApple = (token: string) => /^[0-9a-f]{64,200}$/i.test(token)
// Google's always have a colon, which Apple's never do
const isAndroid = (token: string) => /^[\w-]{8,64}:[\w-]{64,400}$/.test(token)
/** A phone's token as Apple (hexadecimal; its length may change) or Google hands it out, or undefined. */
export const deviceToken = (v: unknown): string | undefined => (typeof v !== 'string' ? undefined : isApple(v) ? v.toLowerCase() : isAndroid(v) ? v : undefined)

const get = async (pk: string, sk: string) => (await db.send(new GetCommand({ TableName: TABLE, Key: { pk, sk } }))).Item
const drop = (pk: string, sk: string) => db.send(new DeleteCommand({ TableName: TABLE, Key: { pk, sk } }))

/** This phone is hers from now on. A phone belongs to one person: whoever was signed in on it before stops getting theirs there. */
export async function saveDevice(userId: string, token: string): Promise<void> {
  const updatedAt = new Date().toISOString()
  const before = await db.send(new PutCommand({ TableName: TABLE, Item: { pk: `DEVICE#${token}`, sk: 'OWNER', userId, updatedAt }, ReturnValues: 'ALL_OLD' }))
  const old = before.Attributes?.userId as string | undefined
  if (old && old !== userId) await drop(`USER#${old}`, `DEVICE#${token}`)
  await db.send(new PutCommand({ TableName: TABLE, Item: { pk: `USER#${userId}`, sk: `DEVICE#${token}`, updatedAt } }))
}

export async function removeDevice(userId: string, token: string): Promise<void> {
  await drop(`USER#${userId}`, `DEVICE#${token}`)
  if ((await get(`DEVICE#${token}`, 'OWNER'))?.userId === userId) await drop(`DEVICE#${token}`, 'OWNER')
}

async function devicesOf(userId: string): Promise<string[]> {
  const r = await db.send(
    new QueryCommand({
      TableName: TABLE,
      KeyConditionExpression: 'pk = :pk AND begins_with(sk, :prefix)',
      ExpressionAttributeValues: { ':pk': `USER#${userId}`, ':prefix': 'DEVICE#' },
      Limit: 20,
    })
  )
  return (r.Items ?? []).map((i) => String(i.sk).slice('DEVICE#'.length))
}

/** She disconnected her account everywhere: no phone keeps getting her reminders. */
export async function removeDevices(userId: string): Promise<void> {
  await Promise.all((await devicesOf(userId)).map((token) => removeDevice(userId, token)))
}

// ---------- Who can be notified ----------
/** The account behind an address Google vouched for, so "remind my mom" finds mom's phone. */
export async function saveAddress(userId: string, email: string): Promise<void> {
  await db.send(new PutCommand({ TableName: TABLE, Item: { pk: `EMAIL#${email.toLowerCase()}`, sk: 'USER', userId, updatedAt: new Date().toISOString() } }))
}
export const accountOf = async (email: string) => (await get(`EMAIL#${email.toLowerCase()}`, 'USER'))?.userId as string | undefined

async function canReach(userId: string): Promise<boolean> {
  const devices = await devicesOf(userId)
  const [apple, google] = await Promise.all([devices.some(isApple) && appleKey(), devices.some(isAndroid) && googleKey()])
  return Boolean(apple || google)
}

/** Her own phone: who to notify and, should her phone be gone by then, the address to write to. Undefined: no phone. */
export async function ownPush(userId: string): Promise<{ userId: string; to: string } | undefined> {
  if (!(await canReach(userId))) return undefined
  return { userId, to: String((await get(`USER#${userId}`, 'GOOGLE'))?.email ?? '') }
}

/**
 * Somebody else's phone. They are only notified by people they keep in their own contacts, under the address
 * that person signs in with; anybody else reaches them by email. Undefined: by email.
 */
export async function contactPush(from: string, email: string): Promise<{ userId: string; from: string } | undefined> {
  const userId = await accountOf(email)
  if (!userId || userId === from || !(await senderFor(userId, from)) || !(await canReach(userId))) return undefined
  return { userId, from }
}

/** The name `from` is shown by to `userId`, when `userId` has them as a contact. */
export async function senderFor(userId: string, from: string): Promise<string | undefined> {
  const [data, sender] = await Promise.all([get(`USER#${userId}`, 'DATA'), get(`USER#${from}`, 'GOOGLE')])
  const email = String(sender?.email ?? '').toLowerCase()
  // (an address Google did not vouch for is nobody's: see saveAddress)
  if (!email || (await accountOf(email)) !== from) return undefined
  // Contacts are kept as "Carlos Pozo <carlos@company.com>"
  const names = data ? (JSON.parse(data.data as string) as { names?: unknown }).names : undefined
  const listed = Array.isArray(names) && names.some((n) => typeof n === 'string' && /<([^<>]+)>\s*$/.exec(n)?.[1].trim().toLowerCase() === email)
  return listed ? String(sender?.name || email) : undefined
}

// ---------- Apple ----------
interface AppleKey {
  key: KeyObject
  id: string
  team: string
}
/** A key kept in SSM: read once, looked for again a minute after it was missing, or when `reset` says it is no good. */
function keptKey<T>(names: string[], make: (values: string[]) => T) {
  let kept: { at: number; value: Promise<T | undefined> } | undefined
  const read = async (): Promise<T | undefined> => {
    if (!kept) {
      const value = ssm
        .send(new GetParametersCommand({ Names: names.map((n) => PREFIX + n), WithDecryption: true }))
        .then((r) => {
          const values = names.map((n) => r.Parameters?.find((p) => p.Name === PREFIX + n)?.Value?.trim() ?? '')
          return values.every(Boolean) ? make(values) : undefined
        })
        .catch((err) => {
          console.warn('Notification key not usable', { key: names[0], name: (err as Error).name }) // never the message: it could quote the key
          return undefined
        })
      kept = { at: Date.now(), value }
    }
    const asked = kept
    const found = await asked.value
    if (!found && Date.now() - asked.at > 60_000 && kept === asked) {
      kept = undefined // not there a minute ago: look again
      return read()
    }
    return found
  }
  return { read, reset: () => (kept = undefined) }
}
const apple = keptKey<AppleKey>(['apns-key', 'apns-key-id', 'apns-team-id'], ([key, id, team]) => ({ key: createPrivateKey(key), id, team }))
/** Apple's key, or undefined while it is not set up (then nobody is promised a notification). */
const appleKey = apple.read

const b64 = (v: object) => Buffer.from(JSON.stringify(v)).toString('base64url')
let jwt: { text: string; at: number; key: AppleKey } | undefined
/** What proves to Apple it is us. Apple wants the same one reused for 20 to 60 minutes. */
export function appleToken(key: AppleKey, now = Date.now()): string {
  if (jwt && jwt.key === key && now - jwt.at < 45 * 60_000) return jwt.text
  const body = `${b64({ alg: 'ES256', kid: key.id })}.${b64({ iss: key.team, iat: Math.floor(now / 1000) })}`
  const text = `${body}.${sign('sha256', Buffer.from(body), { key: key.key, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`
  jwt = { text, at: now, key }
  return text
}

/** One notification to several phones over one connection: what Apple said about each (status 0: no answer). */
async function post(host: string, tokens: string[], bearer: string, payload: string): Promise<{ token: string; status: number; reason: string }[]> {
  const session = connect(host)
  session.on('error', () => {}) // each request below ends by itself
  const timer = setTimeout(() => session.destroy(), 6000)
  try {
    return await Promise.all(
      tokens.map(
        (token) =>
          new Promise<{ token: string; status: number; reason: string }>((resolve) => {
            let status = 0
            let text = ''
            const req = session.request({
              ':method': 'POST',
              ':path': `/3/device/${token}`,
              authorization: `bearer ${bearer}`,
              'apns-topic': TOPIC,
              'apns-push-type': 'alert',
              'apns-priority': '10',
              // A phone that is off gets it when it comes back, for a day
              'apns-expiration': String(Math.floor(Date.now() / 1000) + 86_400),
            })
            req.setEncoding('utf8')
            req.on('response', (h) => (status = Number(h[':status'])))
            req.on('data', (d) => (text += d))
            req.on('error', () => {})
            req.on('close', () => resolve({ token, status, reason: /"reason"\s*:\s*"(\w+)"/.exec(text)?.[1] ?? '' }))
            req.end(payload)
          })
      )
    )
  } finally {
    clearTimeout(timer)
    session.destroy()
  }
}

interface Alert {
  title: string
  body: string
}
/** On these iPhones. True when Apple took it for at least one. */
async function notifyApple(userId: string, devices: string[], alert: Alert): Promise<boolean> {
  const key = devices.length ? await appleKey() : undefined
  if (!key) return false
  const payload = JSON.stringify({ aps: { alert, sound: 'default' } })
  let left = devices
  let sent = false
  for (const host of HOSTS) {
    if (!left.length) break
    const answers = await post(host, left, appleToken(key), payload)
    sent ||= answers.some((a) => a.status === 200)
    // The app is gone from that phone
    await Promise.all(answers.filter((a) => a.status === 410).map((a) => removeDevice(userId, a.token).catch(() => {})))
    const refused = answers.filter((a) => a.status !== 200 && a.status !== 410)
    if (refused.length) console.warn('Apple did not take a notification', { host, answers: refused.map(({ status, reason }) => ({ status, reason })) })
    if (refused.some((a) => a.status === 403)) apple.reset() // the key was replaced: read it again next time
    left = refused.filter((a) => a.reason === 'BadDeviceToken').map((a) => a.token) // from Apple's other server
  }
  return sent
}

// ---------- Google (Android) ----------
// No key of Google's is kept anywhere: Google trusts this server's own AWS identity. We hand it a signed "who am I?" request
// that AWS itself answers, and it gives us an hour's pass for an account that may only send messages (see docs/android.md).
interface GoogleKey {
  audience: string // the trust set up in Google Cloud
  tokenUrl: string
  accountUrl: string // where that account's passes are given out
  project: string
}
const google = keptKey<GoogleKey>(['fcm-service-account'], ([text]) => {
  const j = JSON.parse(text) as { audience: string; token_url: string; service_account_impersonation_url: string }
  const project = /@([\w-]+)\.iam\.gserviceaccount\.com:/.exec(j.service_account_impersonation_url)?.[1]
  if (!project || !j.audience || !j.token_url) throw new Error('Unexpected settings')
  return { audience: j.audience, tokenUrl: j.token_url, accountUrl: j.service_account_impersonation_url, project }
})
/** Google's settings, or undefined while Android is not set up. */
const googleKey = google.read

const sha = (text: string) => createHash('sha256').update(text).digest('hex')
const hmac = (key: string | Buffer, text: string) => createHmac('sha256', key).update(text).digest()
/** AWS's "who am I?" request, signed (Signature Version 4) with this server's temporary credentials and good only for `audience`. */
export function whoAmI(audience: string, env = process.env): { url: string; method: string; headers: { key: string; value: string }[] } {
  const region = env.AWS_REGION as string
  const host = `sts.${region}.amazonaws.com`
  const query = 'Action=GetCallerIdentity&Version=2011-06-15'
  const at = new Date().toISOString().replace(/[-:]|\.\d+/g, '')
  const headers = [
    ['host', host],
    ['x-amz-date', at],
    ...(env.AWS_SESSION_TOKEN ? [['x-amz-security-token', env.AWS_SESSION_TOKEN]] : []),
    ['x-goog-cloud-target-resource', audience],
  ]
  const names = headers.map(([k]) => k).join(';')
  const request = ['POST', '/', query, ...headers.map(([k, v]) => `${k}:${v}`), '', names, sha('')].join('\n')
  const scope = `${at.slice(0, 8)}/${region}/sts/aws4_request`
  const key = [region, 'sts', 'aws4_request'].reduce<Buffer>(hmac, hmac(`AWS4${env.AWS_SECRET_ACCESS_KEY}`, at.slice(0, 8)))
  const signature = hmac(key, ['AWS4-HMAC-SHA256', at, scope, sha(request)].join('\n')).toString('hex')
  const authorization = `AWS4-HMAC-SHA256 Credential=${env.AWS_ACCESS_KEY_ID}/${scope}, SignedHeaders=${names}, Signature=${signature}`
  return { url: `https://${host}?${query}`, method: 'POST', headers: [...headers, ['authorization', authorization]].map(([k, value]) => ({ key: k, value })) }
}

let pass: { token: string; until: number; key: GoogleKey } | undefined
/** What lets us send through Google: an hour each, reused meanwhile. */
async function googlePass(key: GoogleKey): Promise<string> {
  if (pass && pass.key === key && pass.until > Date.now()) return pass.token
  const ask = async (step: string, url: string, body: object, bearer?: string) => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    })
    const data = (await res.json().catch(() => ({}))) as { access_token?: string; accessToken?: string; error?: unknown; error_description?: string }
    const token = data.access_token ?? data.accessToken
    if (res.ok && token) return token
    google.reset() // the settings may have been replaced: read them again next time
    const why = data.error_description ?? (data.error as { message?: string } | undefined)?.message ?? ''
    throw new Error(`Google refused the ${step} (${res.status}) ${why.slice(0, 200)}`)
  }
  const ours = await ask('server', key.tokenUrl, {
    grantType: 'urn:ietf:params:oauth:grant-type:token-exchange',
    audience: key.audience,
    scope: 'https://www.googleapis.com/auth/cloud-platform', // (only to ask for the next one)
    requestedTokenType: 'urn:ietf:params:oauth:token-type:access_token',
    subjectTokenType: 'urn:ietf:params:aws:token-type:aws4_request',
    subjectToken: encodeURIComponent(JSON.stringify(whoAmI(key.audience))),
  })
  const token = await ask('sending account', key.accountUrl, { scope: ['https://www.googleapis.com/auth/firebase.messaging'] }, ours)
  pass = { token, until: Date.now() + 3480_000, key }
  return token
}

/** Can Android phones be notified? Asks Google for a pass, so it says whether the trust between both really works. */
export async function androidReady(): Promise<boolean> {
  try {
    const key = await googleKey()
    return Boolean(key && (await googlePass(key)))
  } catch (err) {
    console.warn('Android notifications not ready', { message: (err as Error).message })
    return false
  }
}

/** On these Android phones. True when Google took it for at least one. */
async function notifyAndroid(userId: string, devices: string[], alert: Alert): Promise<boolean> {
  const key = devices.length ? await googleKey() : undefined
  if (!key) return false
  try {
    const bearer = await googlePass(key)
    const sent = await Promise.all(
      devices.map(async (token) => {
        try {
          const res = await fetch(`${FCM_HOST}/v1/projects/${key.project}/messages:send`, {
            method: 'POST',
            headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
            // High: rings with the phone asleep. A phone that is off gets it when it comes back, for a day.
            // The channel is made by the app (src/lib/push.js)
            body: JSON.stringify({ message: { token, notification: alert, android: { priority: 'high', ttl: '86400s', notification: { channel_id: 'reminders', sound: 'default' } } } }),
            signal: AbortSignal.timeout(6000),
          })
          if (res.ok) return true
          const text = await res.text()
          const reason = /"errorCode"\s*:\s*"(\w+)"/.exec(text)?.[1] ?? ''
          if (reason === 'UNREGISTERED') await removeDevice(userId, token).catch(() => {}) // the app is gone from that phone
          else console.warn('Google did not take a notification', { status: res.status, reason })
          if (res.status === 401) pass = undefined
        } catch (err) {
          console.warn('Google did not answer', { name: (err as Error).name })
        }
        return false
      })
    )
    return sent.some(Boolean)
  } catch (err) {
    console.warn('No notification through Google', { message: (err as Error).message })
    return false
  }
}

/** Shows it on all her phones. True when it was taken for at least one. */
async function notify(userId: string, alert: Alert): Promise<boolean> {
  const devices = await devicesOf(userId)
  const sent = await Promise.all([notifyApple(userId, devices.filter(isApple), alert), notifyAndroid(userId, devices.filter(isAndroid), alert)])
  return sent.some(Boolean)
}

/** Something a contact of theirs did (invited them, cancelled): said on their phones. False when they have none that can be reached. */
export const pushNote = (userId: string, title: string, body: string): Promise<boolean> => notify(userId, { title: title.slice(0, 100), body: body.slice(0, 300) }).catch(() => false)

/** How an account is called to the others: the name it signed in with, or its address. */
export async function nameOf(userId: string): Promise<string> {
  const who = await get(`USER#${userId}`, 'GOOGLE')
  return String(who?.name || who?.email || '').slice(0, 60)
}

/** A reminder's time has come: on the phone of `userId`. False when it did not get there (it goes by email then). */
export async function pushReminder(r: { userId: string; from?: string; title: string; note?: string }): Promise<boolean> {
  // Asked again now: they may have taken the sender off their contacts since it was set
  const sender = r.from ? await senderFor(r.userId, r.from) : undefined
  if (r.from && !sender) return false
  return notify(r.userId, { title: sender ? `Reminder from ${sender.slice(0, 60)}` : 'Reminder', body: r.note ? `${r.title}\n${r.note}` : r.title })
}
