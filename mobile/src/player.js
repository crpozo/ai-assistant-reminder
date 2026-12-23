// Her voice on the phone: played as it is generated (voiceStream.js), or failing that as one MP3.
import { AudioContext } from 'react-native-audio-api'
import { createVoiceStream } from '../../src/lib/voiceStream.js'

export function createPlayer({ muted = false } = {}) {
  const stream = createVoiceStream()
  let ctx = null
  let out = null // her volume: muted, she goes on in silence, so she can be heard again at once
  let source = null // the MP3 being played

  // In a call the sound has to go out as a call too, or Android can't take it away from the microphone
  function context() {
    if (!ctx) {
      ctx = new AudioContext({ androidOutputProfile: 'voiceCommunication' })
      out = ctx.createGain()
      out.gain.value = muted ? 0 : 1
      out.connect(ctx.destination)
    }
    return ctx
  }
  function mute(on) {
    muted = on
    if (out) out.gain.value = on ? 0 : 1
  }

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
      return await stream.play(text, voice, { ctx: c, out, onEnd })
    } catch (err) {
      if (err?.name === 'Stopped') throw err
      const mp3 = await stream.mp3(text, voice)
      const bytes = Uint8Array.from(atob(mp3), (x) => x.charCodeAt(0))
      const buffer = await c.decodeAudioData(bytes.buffer)
      if (signal?.aborted) throw Object.assign(new Error('Voice stopped'), { name: 'Stopped' })
      const src = c.createBufferSource()
      src.buffer = buffer
      src.connect(out)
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
    ctx = out = null
  }

  return { warm: stream.warm, ready: stream.ready, say, stop, mute, close }
}
