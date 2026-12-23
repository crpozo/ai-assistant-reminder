// The phone's own microphone, as 100 ms chunks of 16 kHz 16-bit audio with their loudness (same shape as mic.js).
// The phone is put in "call" mode: it removes from the mic what its own speaker is playing.
import { Platform } from 'react-native'
import { AudioManager, AudioRecorder } from 'react-native-audio-api'
import { chunker } from './pcm.js'

const RATE = 16000
export const micSupported = true

/** Call mode, through the loudspeaker. Before any sound is played or recorded. */
export function callMode() {
  // (the communication mode of Android needs Android 12; before that, only the recorder's own echo cancellation)
  const android = Platform.OS === 'android' && Platform.Version >= 31 ? { mode: 'inCommunication', communicationDevice: 'speaker' } : {}
  AudioManager.setSystemOptions({
    ios: { category: 'playAndRecord', mode: 'voiceChat', options: ['defaultToSpeaker', 'allowBluetoothHFP'] },
    android,
  })
}

export async function openMic(onChunk) {
  if ((await AudioManager.requestRecordingPermissions()) !== 'Granted') throw Object.assign(new Error('Microphone not allowed'), { name: 'NotAllowedError' })
  callMode()
  await AudioManager.setAudioSessionActivity(true)
  const recorder = new AudioRecorder({ iosVoiceProcessing: true, androidInputPreset: 'voiceCommunication' })
  let rate = 0
  let hearing
  const firstSound = new Promise((resolve) => (hearing = resolve))
  const push = chunker(onChunk)
  recorder.onError((err) => console.warn('Microphone', err?.message))
  const close = () => {
    recorder.clearOnAudioReady()
    recorder.clearOnError()
    recorder.stop().catch(() => {})
  }
  const asked = recorder.onAudioReady({ sampleRate: RATE, bufferLength: RATE / 10, channelCount: 1 }, ({ buffer }) => {
    rate = buffer.sampleRate
    hearing(true)
    push(buffer.getChannelData(0), rate)
  })
  if (asked?.status === 'error') {
    close()
    throw new Error(asked.message)
  }
  const started = await recorder.start()
  if (started?.status === 'error') {
    close()
    throw new Error(started.message)
  }
  // The phone starts a moment before the sound does: "listening" is only true once some has arrived
  if (!(await Promise.race([firstSound, new Promise((resolve) => setTimeout(resolve, 3000))]))) {
    close()
    throw new Error('The microphone gives no sound')
  }
  return { settings: { platform: Platform.OS, version: Platform.Version, voiceProcessing: true, asked: RATE, given: rate }, close }
}
