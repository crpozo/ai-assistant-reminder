/**
 * Joins audio of any length and rate (samples from -1 to 1) into 100 ms chunks of 16 kHz 16-bit audio, averaging it
 * down as the web app's worklet does (transcribeStream.js). Returns push(samples, rate).
 */
export function chunker(onChunk, size = 1600) {
  let buf = new Int16Array(size)
  let len = 0
  let sq = 0
  let acc = 0
  let n = 0
  let pos = 0
  return (samples, rate = 16000) => {
    const ratio = Math.max(1, rate / 16000)
    for (let i = 0; i < samples.length; i++) {
      acc += samples[i]
      n++
      pos++
      if (pos < ratio) continue
      pos -= ratio
      const v = Math.max(-1, Math.min(1, acc / n))
      acc = 0
      n = 0
      sq += v * v
      buf[len++] = v < 0 ? v * 0x8000 : v * 0x7fff
      if (len === size) {
        const chunk = buf
        const rms = Math.sqrt(sq / size)
        buf = new Int16Array(size)
        len = 0
        sq = 0
        onChunk(chunk, rms)
      }
    }
  }
}
