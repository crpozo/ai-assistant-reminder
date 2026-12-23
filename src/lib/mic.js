// The microphone, as 100 ms chunks of 16 kHz 16-bit audio with their loudness. (the phone app: mic.native.js)
import { workletModule } from './transcribeStream.js'

export const micSupported =
  typeof window !== 'undefined' &&
  Boolean(navigator.mediaDevices?.getUserMedia && window.AudioWorkletNode && window.WebSocket)

/**
 * Turn the microphone on. Call it inside the tap, so iPhone lets it run.
 * onChunk(pcm: Int16Array, rms) every 100 ms. Resolves with { settings, close }; rejects when it is blocked.
 */
export async function openMic(onChunk) {
  const ctx = new (window.AudioContext || window.webkitAudioContext)()
  ctx.resume().catch(() => {})
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      // No automatic gain: it turns the room up whenever she pauses, so far-off music sounds as close as her voice
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: false, channelCount: 1 },
    })
    await ctx.audioWorklet.addModule(workletModule())
    const source = ctx.createMediaStreamSource(stream)
    const node = new AudioWorkletNode(ctx, 'pcm-16k')
    const mute = ctx.createGain()
    mute.gain.value = 0
    source.connect(node)
    node.connect(mute).connect(ctx.destination) // keeps the worklet running, silently
    node.port.onmessage = ({ data }) => onChunk(data.pcm, data.rms)
    if (ctx.state !== 'running') await ctx.resume().catch(() => {})
    const { autoGainControl, echoCancellation, noiseSuppression, sampleRate, channelCount } = stream.getAudioTracks()[0]?.getSettings?.() ?? {}
    return {
      settings: { autoGainControl, echoCancellation, noiseSuppression, sampleRate, channelCount, contextRate: ctx.sampleRate },
      close() {
        node.port.onmessage = null
        stream.getTracks().forEach((tr) => tr.stop())
        ctx.close().catch(() => {})
      },
    }
  } catch (err) {
    ctx.close().catch(() => {})
    throw err
  }
}
