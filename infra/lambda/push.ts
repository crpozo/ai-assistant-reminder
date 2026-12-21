// Notifications on the iPhone (Apple Push Notification service), sent straight to Apple over HTTP/2.
// The app registers each phone here (POST /devices) under the Google account signed in on it.
// Apple's key is three SSM SecureString parameters, created by hand (see docs/ios.md):
//   <PARAM_PREFIX>apns-key (the whole .p8 file), <PARAM_PREFIX>apns-key-id and <PARAM_PREFIX>apns-team-id
import { createPrivateKey, type KeyObject, sign } from 'node:crypto'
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

// ---------- Phones ----------
/** A device token as Apple hands it out (hexadecimal; its length may change), or undefined. */
export const deviceToken = (v: unknown): string | undefined => (typeof v === 'string' && /^[0-9a-f]{64,200}$/i.test(v) ? v.toLowerCase() : undefined)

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
const accountOf = async (email: string) => (await get(`EMAIL#${email.toLowerCase()}`, 'USER'))?.userId as string | undefined

const canReach = async (userId: string) => (await devicesOf(userId)).length > 0 && Boolean(await appleKey())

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
async function senderFor(userId: string, from: string): Promise<string | undefined> {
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
let apple: { at: number; value: Promise<AppleKey | undefined> } | undefined
/** Apple's key, or undefined while it is not set up (then nobody is promised a notification). */
async function appleKey(): Promise<AppleKey | undefined> {
  if (!apple) {
    const names = ['apns-key', 'apns-key-id', 'apns-team-id'].map((n) => PREFIX + n)
    const value = ssm
      .send(new GetParametersCommand({ Names: names, WithDecryption: true }))
      .then((r) => {
        const [key, id, team] = names.map((n) => r.Parameters?.find((p) => p.Name === n)?.Value?.trim())
        return key && id && team ? { key: createPrivateKey(key), id, team } : undefined
      })
      .catch((err) => {
        console.warn('Apple key not usable', { name: (err as Error).name }) // never the message: it could quote the key
        return undefined
      })
    apple = { at: Date.now(), value }
  }
  const asked = apple
  const found = await asked.value
  if (!found && Date.now() - asked.at > 60_000 && apple === asked) {
    apple = undefined // not there a minute ago: look again
    return appleKey()
  }
  return found
}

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

/** Shows it on all her phones. True when Apple took it for at least one. */
async function notify(userId: string, alert: { title: string; body: string }): Promise<boolean> {
  const [key, devices] = await Promise.all([appleKey(), devicesOf(userId)])
  if (!key || !devices.length) return false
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
    if (refused.some((a) => a.status === 403)) apple = undefined // the key was replaced: read it again next time
    left = refused.filter((a) => a.reason === 'BadDeviceToken').map((a) => a.token) // from Apple's other server
  }
  return sent
}

/** A reminder's time has come: on the phone of `userId`. False when it did not get there (it goes by email then). */
export async function pushReminder(r: { userId: string; from?: string; title: string; note?: string }): Promise<boolean> {
  // Asked again now: they may have taken the sender off their contacts since it was set
  const sender = r.from ? await senderFor(r.userId, r.from) : undefined
  if (r.from && !sender) return false
  return notify(r.userId, { title: sender ? `Reminder from ${sender.slice(0, 60)}` : 'Reminder', body: r.note ? `${r.title}\n${r.note}` : r.title })
}
