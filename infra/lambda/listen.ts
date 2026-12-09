// Live speech-to-text: a short-lived, pre-signed WebSocket URL for Amazon Transcribe streaming.
// The browser streams the microphone straight to Transcribe with it; nothing else is exposed.
import { createHash, createHmac } from 'node:crypto'
import type { AwsCredentialIdentity } from '@aws-sdk/types'
import { credentials as aiCredentials } from './chat'

const REGION = process.env.TRANSCRIBE_REGION ?? 'us-east-2'
// 'self' = this account's Transcribe, 'ai' = the AI account (same role as Bedrock and Polly)
const VIA = process.env.TRANSCRIBE_VIA ?? 'self'
const LANGUAGES = 'en-US,es-US'
// Transcribe's US Spanish model also writes English (and Spanglish) correctly, while automatic
// language detection garbles the first words of short phrases. 'auto' turns detection back on.
const MODE = process.env.TRANSCRIBE_LANGUAGE ?? 'es-US'
// Words she uses that Spanish speech recognition doesn't know (board, deadline, Pamina…): see scripts/vocabulary.sh
const VOCABULARY_ES = process.env.TRANSCRIBE_VOCABULARY_ES ?? 'ceo-assistant-es'

const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex')
const hmac = (key: string | Buffer, s: string) => createHmac('sha256', key).update(s, 'utf8').digest()
// RFC 3986 encoding, as SigV4 wants it
const enc = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)

function ownCredentials(): AwsCredentialIdentity {
  const { AWS_ACCESS_KEY_ID: accessKeyId, AWS_SECRET_ACCESS_KEY: secretAccessKey, AWS_SESSION_TOKEN: sessionToken } = process.env
  if (!accessKeyId || !secretAccessKey) throw new Error('No Lambda credentials')
  return { accessKeyId, secretAccessKey, sessionToken }
}

export type Language = 'en-US' | 'es-US'
// How early Transcribe commits to a word while she is still talking: 'high' settles soonest and is
// the least accurate, 'low' the opposite. A request may pick one (the voice lab compares them).
// At 'high' it dropped words it had already heard ("a las cuatro de la tarde" → "a las de"): the same
// recording came out whole 3 times in 17, at 'medium' 6 in 6, with turns ending 30 ms later.
export type Stability = 'high' | 'medium' | 'low'
const STABILITY: Stability = 'medium'

export function presign(c: AwsCredentialIdentity, prefer: Language = 'en-US', only?: Language, stability: Stability = STABILITY, region = REGION, now = new Date()): string {
  const host = `transcribestreaming.${region}.amazonaws.com:8443`
  const path = '/stream-transcription-websocket'
  const amzDate = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
  const day = amzDate.slice(0, 8)
  const scope = `${day}/${region}/transcribe/aws4_request`
  const params: Record<string, string> = {
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${c.accessKeyId}/${scope}`,
    'X-Amz-Date': amzDate,
    'X-Amz-Expires': '300',
    'X-Amz-SignedHeaders': 'host',
    ...(c.sessionToken ? { 'X-Amz-Security-Token': c.sessionToken } : {}),
    ...(only
      ? { 'language-code': only, ...(only === 'es-US' && VOCABULARY_ES ? { 'vocabulary-name': VOCABULARY_ES } : {}) }
      : { 'identify-multiple-languages': 'true', 'language-options': LANGUAGES, 'preferred-language': prefer }),
    'media-encoding': 'pcm',
    'sample-rate': '16000',
    // Words are marked stable as soon as Transcribe won't change them: the turn can end without
    // waiting for its own end-of-phrase decision (about a second later)
    'enable-partial-results-stabilization': 'true',
    'partial-results-stability': stability,
  }
  const query = Object.keys(params)
    .sort()
    .map((k) => `${enc(k)}=${enc(params[k])}`)
    .join('&')
  const canonical = ['GET', path, query, `host:${host}\n`, 'host', sha256('')].join('\n')
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonical)].join('\n')
  const key = hmac(hmac(hmac(hmac(`AWS4${c.secretAccessKey}`, day), region), 'transcribe'), 'aws4_request')
  const signature = createHmac('sha256', key).update(toSign, 'utf8').digest('hex')
  return `wss://${host}${path}?${query}&X-Amz-Signature=${signature}`
}

export async function listenUrl(
  prefer: Language = 'en-US',
  only: Language | undefined = MODE === 'auto' ? undefined : (MODE as Language),
  stability: Stability = STABILITY
): Promise<{ url: string; region: string; languages: string[] }> {
  const c = VIA === 'ai' ? await aiCredentials() : ownCredentials()
  return { url: presign(c, prefer, only, stability), region: REGION, languages: LANGUAGES.split(',') }
}
