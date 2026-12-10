// Live speech-to-text with AssemblyAI: the browser streams the microphone straight to AssemblyAI with a
// short-lived token minted here. The API key stays in SSM (SecureString) and never reaches the phone.
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm'

const ssm = new SSMClient({})
const KEY_NAME = `${process.env.PARAM_PREFIX ?? '/ceo-assistant/'}assemblyai-key`
// Streaming model for voice agents: one stream that follows her between Spanish and English
export const SPEECH_MODEL = process.env.ASSEMBLYAI_MODEL ?? 'assemblyai-stt-3-7-realtime-agent'
// A token starts sessions for this long (AssemblyAI allows up to 600 s). The app keeps one ready.
const TOKEN_SECONDS = 600
// ...and each session it starts ends after this long (the app reconnects; a leaked token can't stream for hours)
const SESSION_SECONDS = 1800

let key: Promise<string> | undefined
const apiKey = () =>
  (key ??= ssm
    .send(new GetParameterCommand({ Name: KEY_NAME, WithDecryption: true }))
    .then((r) => {
      if (!r.Parameter?.Value) throw new Error('AssemblyAI key missing')
      return r.Parameter.Value
    })
    .catch((err) => {
      key = undefined // try SSM again next time
      throw err
    }))

export async function streamingToken(): Promise<{ token: string; model: string; expiresIn: number }> {
  const res = await fetch(`https://streaming.assemblyai.com/v3/token?expires_in_seconds=${TOKEN_SECONDS}&max_session_duration_seconds=${SESSION_SECONDS}`, {
    headers: { authorization: await apiKey() },
  })
  if (!res.ok) throw new Error(`AssemblyAI token ${res.status}`)
  const { token } = (await res.json()) as { token?: string }
  if (!token) throw new Error('AssemblyAI token missing')
  return { token, model: SPEECH_MODEL, expiresIn: TOKEN_SECONDS }
}

// Pamina's voice: AssemblyAI text-to-speech. Montgomery (American English) and Antonio Luis (Mexican Spanish), both
// men; the language is set, never guessed (it reads numbers and times in that language)
export const TTS_VOICE = { en: process.env.TTS_VOICE_EN ?? 'aai-montgomery', es: process.env.TTS_VOICE_ES ?? 'aai-antonioluis' }
// Polly voices of the same kind, for slower or faster replies and when AssemblyAI fails
export const POLLY_LIKE = { en: process.env.POLLY_LIKE_EN ?? 'Matthew', es: process.env.POLLY_LIKE_ES ?? 'Pedro' }
const TTS_MODEL = process.env.TTS_MODEL ?? 'assemblyai-tts-1-1'

/** The reply as MP3 (base64), or an error the caller can fall back from. */
export async function assemblySpeech(text: string, lang: 'en' | 'es'): Promise<{ audio: string; voice: string }> {
  const voice = TTS_VOICE[lang]
  const res = await fetch('https://tts.us.assemblyai.com/v1/speech', {
    method: 'POST',
    headers: { authorization: await apiKey(), 'content-type': 'application/json' },
    body: JSON.stringify({
      // (bracketed notes would be read aloud)
      text: text.replace(/\[[^\]]*\]/g, ' ').slice(0, 4900),
      voice_id: voice,
      model_id: TTS_MODEL,
      language: lang === 'es' ? 'spanish' : 'english',
      encoding: 'mp3',
      stream: false,
    }),
    signal: AbortSignal.timeout(8000),
  })
  if (!res.ok) throw new Error(`AssemblyAI speech ${res.status}`)
  const bytes = Buffer.from(await res.arrayBuffer())
  if (!bytes.length) throw new Error('Empty audio')
  return { audio: bytes.toString('base64'), voice: voice.replace(/^aai-/, '') }
}
