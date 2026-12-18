// Reminders by text message (SMS). They go out with AWS End User Messaging from the AI account (the same
// borrowed role as the models), where the phone number that sends them lives. Until that account has an
// active number and the role may use it, text messages are "not set up" and nothing is promised to her.
import { DescribePhoneNumbersCommand, PinpointSMSVoiceV2Client, SendTextMessageCommand } from '@aws-sdk/client-pinpoint-sms-voice-v2'
import { AssumeRoleCommand, STSClient } from '@aws-sdk/client-sts'

// Where the sending number is registered (N. Virginia, like Claude)
const SMS_REGION = process.env.SMS_REGION ?? 'us-east-1'

// --- Phone numbers ---------------------------------------------------------------------------------

/** A number in the international form (+13055550123), or undefined when it is not a whole number. */
export function phoneOf(raw: unknown, tz = ''): string | undefined {
  if (typeof raw !== 'string') return undefined
  const plus = /^\s*(\+|plus\b|m[aá]s\b)/i.test(raw)
  const digits = raw.replace(/\D/g, '')
  if (plus) return digits.length >= 8 && digits.length <= 15 ? `+${digits}` : undefined
  // Ecuador: 09XXXXXXXX on the phone, +5939XXXXXXXX abroad
  if (/^09\d{8}$/.test(digits) && /Guayaquil|Galapagos/.test(tz)) return `+593${digits.slice(1)}`
  if (/^5939\d{8}$/.test(digits)) return `+${digits}`
  // United States and Canada: ten digits, or eleven with the 1 in front
  if (/^[2-9]\d{9}$/.test(digits)) return `+1${digits}`
  if (/^1[2-9]\d{9}$/.test(digits)) return `+${digits}`
  return undefined
}

/** The way it is read out and shown: "+1 305 555 0123". */
export function writtenPhone(phone: string): string {
  const us = phone.match(/^\+1(\d{3})(\d{3})(\d{4})$/)
  if (us) return `+1 ${us[1]} ${us[2]} ${us[3]}`
  const ec = phone.match(/^\+593(\d{2})(\d{3})(\d{4})$/)
  if (ec) return `+593 ${ec[1]} ${ec[2]} ${ec[3]}`
  return phone
}

const plain = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

/** The people on her "Names" list who have a phone number: "- Carlos +1 305 555 0123". */
export function phoneContacts(context = '', tz = ''): { names: string[]; phone: string }[] {
  const found: { names: string[]; phone: string }[] = []
  for (const line of context.split('\n')) {
    if (!/^- (?!\[)/.test(line) || / = \d{4}-\d{2}-\d{2}:/.test(line)) continue
    const number = line.match(/(?:\+|\b)\d[\d\s().-]{7,}\d/)?.[0]
    const phone = number && phoneOf(number, tz)
    if (!number || !phone) continue
    const names = plain(line.slice(2).replace(number, ' '))
      .split(/[^a-z]+/)
      .filter((w) => w.length >= 3 && !/^(tel|telefono|phone|cel|celular|movil|mobile|numero|number|sms)$/.test(w))
    if (names.length) found.push({ names, phone })
  }
  return found
}

/** Her own number, saved once on the Dashboard ("Her own phone (for text messages to herself): +1305…"). */
export const ownPhone = (context = ''): string | undefined => context.match(/^Her own phone[^:]*: (\+\d{8,15})$/m)?.[1]

const SELF = /^(me|myself|my (phone|cell|mobile|number)|mine|mi (tel[eé]fono|celular|n[uú]mero)|m[ií]|yo|a m[ií]|her|herself|own|self)$/i

/** Who a text message is for: a number she said, somebody on her list, or herself. */
export function resolvePhone(raw: unknown, context = '', tz = ''): { phone?: string; mine?: boolean; who: string } {
  const who = typeof raw === 'string' ? raw.trim().slice(0, 80) : ''
  const said = phoneOf(who, tz)
  const own = ownPhone(context)
  if (said) return { phone: said, mine: said === own, who }
  if (!who || SELF.test(who)) return { phone: own, mine: true, who }
  const words = plain(who)
    .split(/[^a-z]+/)
    .filter((w) => w.length >= 3)
  const people = phoneContacts(context, tz).filter((c) => c.names.some((n) => words.includes(n)))
  return people.length === 1 ? { phone: people[0].phone, who } : { who }
}

// --- Sending ---------------------------------------------------------------------------------------

const sts = new STSClient({})
let client: PinpointSMSVoiceV2Client | undefined
let expires = 0

async function sms(): Promise<PinpointSMSVoiceV2Client> {
  if (client && expires - Date.now() > 5 * 60_000) return client
  const role = process.env.AI_ROLE_ARN
  if (!role) throw new Error('AI_ROLE_ARN is not set')
  const { Credentials: c } = await sts.send(
    new AssumeRoleCommand({ RoleArn: role, ExternalId: process.env.AI_EXTERNAL_ID, RoleSessionName: 'ceo-assistant-sms', DurationSeconds: 3600 })
  )
  if (!c?.AccessKeyId || !c.SecretAccessKey) throw new Error('AssumeRole returned no credentials')
  client = new PinpointSMSVoiceV2Client({
    region: SMS_REGION,
    credentials: { accessKeyId: c.AccessKeyId, secretAccessKey: c.SecretAccessKey, sessionToken: c.SessionToken },
    maxAttempts: 2,
  })
  expires = c.Expiration?.getTime() ?? Date.now() + 3600_000
  return client
}

let ready: { ok: boolean; why: string; at: number } | undefined

/**
 * Can text messages go out now? True when the AI account has an active number that sends SMS and this
 * function may use it. `why` says what is missing (for the logs and the status check, never said to her).
 */
export async function smsReady(): Promise<{ ok: boolean; why: string }> {
  if (ready && Date.now() - ready.at < (ready.ok ? 10 * 60_000 : 60_000)) return ready
  let ok = false
  let why = 'no active phone number that sends text messages'
  try {
    const res = await (await sms()).send(new DescribePhoneNumbersCommand({ MaxResults: 20 }))
    ok = (res.PhoneNumbers ?? []).some((n) => n.Status === 'ACTIVE' && (n.NumberCapabilities ?? []).includes('SMS'))
    if (ok) why = 'ready'
  } catch (err) {
    why = (err as Error).name === 'AccessDeniedException' ? 'the role is not allowed to use text messages yet' : `error: ${(err as Error).name}`
    console.warn('SMS not ready', { name: (err as Error).name, message: (err as Error).message })
  }
  ready = { ok, why, at: Date.now() }
  return ready
}

/** Sends one text message. Throws when it could not be handed over, so the scheduler retries. */
export async function sendSms(to: string, text: string): Promise<{ id: string }> {
  if (!/^\+\d{8,15}$/.test(to)) throw new Error('Not a phone number')
  const res = await (await sms()).send(
    new SendTextMessageCommand({ DestinationPhoneNumber: to, MessageBody: text.trim().slice(0, 300), MessageType: 'TRANSACTIONAL' })
  )
  return { id: res.MessageId ?? '' }
}

/** What the person reads on their phone. */
export function reminderText(r: { title: string; note?: string; spanish: boolean }): string {
  const note = r.note && plain(r.note) !== plain(r.title) ? ` (${r.note})` : ''
  const [head, tail] = r.spanish
    ? ['Recordatorio de Pamina (MindfulTech): ', '. Responde STOP para no recibir más.']
    : ['Reminder from Pamina (MindfulTech): ', '. Reply STOP to opt out.']
  // The whole message fits in 300 characters: a long reminder is cut short, never the STOP line
  const room = 300 - head.length - tail.length
  const what = `${r.title}${note}`
  return `${head}${what.length > room ? `${what.slice(0, room - 1).trimEnd()}…` : what}${tail}`
}
