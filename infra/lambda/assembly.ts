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
