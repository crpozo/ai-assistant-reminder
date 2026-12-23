// Her voice on the phone: played as it is generated (voiceStream.js), or failing that as one MP3.
import { AudioContext } from 'react-native-audio-api'
import { createVoiceStream } from '../../src/lib/voiceStream.js'

export function createPlayer() {
  const stream = createVoiceStream()
  let ctx = null
  let source = null // the MP3 being played

  // In a call the sound has to go out as a call too, or Android can't take it away from the microphone
  const context = () => (ctx ??= new AudioContext({ androidOutputProfile: 'voiceCommunication' }))

  function stop() {
    stream.stop()
    if (!source) return
    source.onended = null
    try {
      source.stop()
    } catch {
      // already stopped
    }
    source = null
  }

  /** Say a reply. Resolves once it starts to sound, with how long it takes (ms); `onEnd` fires when it is over. */
  async function say(text, lang, { onEnd, signal } = {}) {
    stop()
    const c = context()
    if (c.state !== 'running') await c.resume()
    const voice = lang === 'es' ? 'es' : 'en'
    try {
      return await stream.play(text, voice, { ctx: c, out: c.destination, onEnd })
    } catch (err) {
      if (err?.name === 'Stopped') throw err
      const mp3 = await stream.mp3(text, voice)
      const bytes = Uint8Array.from(atob(mp3), (x) => x.charCodeAt(0))
      const buffer = await c.decodeAudioData(bytes.buffer)
      if (signal?.aborted) throw Object.assign(new Error('Voice stopped'), { name: 'Stopped' })
      const src = c.createBufferSource()
      src.buffer = buffer
      src.connect(c.destination)
      src.onended = () => {
        if (source !== src) return
        source = null
        onEnd?.()
      }
      source = src
      src.start(0)
      return buffer.duration * 1000
    }
  }

  function close() {
    stop()
    stream.close()
    ctx?.close().catch(() => {})
    ctx = null
  }

  return { warm: stream.warm, ready: stream.ready, say, stop, close }
}
