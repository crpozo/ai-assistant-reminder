import { useEffect, useRef, useState } from 'react'
import { createMotion, createProgram } from '../lib/orb.js'

const SIZES = {
  sm: 'h-20 w-20',
  lg: 'h-60 w-60 sm:h-80 sm:w-80',
  // fills its container (which sets container-type: size), never larger than it
  fluid: 'h-[min(100cqh,100cqw,24rem)] w-[min(100cqh,100cqw,24rem)]',
}

const isAndroid = typeof navigator !== 'undefined' && /android/i.test(navigator.userAgent)

function createRenderer(canvas, palette) {
  const gl = canvas.getContext('webgl', { premultipliedAlpha: true, antialias: false, alpha: true })
  if (!gl) return null

  // Many Android GPUs lack high precision in fragment shaders: fall back, and drop the grain
  // (its hash turns into visible static at medium precision)
  const high = gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT)?.precision > 0
  const program = createProgram(gl, palette, { high, grain: high && !isAndroid })

  let quality = 1 // render scale, lowered if frames run slow
  return {
    get quality() {
      return quality
    },
    set quality(q) {
      quality = q
      this.resize()
    },
    resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2) * quality
      const w = Math.round(canvas.clientWidth * dpr)
      const h = Math.round(canvas.clientHeight * dpr)
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w
        canvas.height = h
        gl.viewport(0, 0, w, h)
      }
      program.size(w, h)
    },
    draw: program.draw,
    dispose: program.dispose,
  }
}

export default function Orb({ mode = 'idle', size = 'lg', palette = 'ocean', levelRef }) {
  const canvasRef = useRef(null)
  const wrapRef = useRef(null)
  const glowRef = useRef(null)
  const modeRef = useRef(mode)
  const [fallback, setFallback] = useState(false)

  modeRef.current = mode

  useEffect(() => {
    const canvas = canvasRef.current
    let renderer
    try {
      renderer = createRenderer(canvas, palette)
    } catch (err) {
      console.warn('Orb: WebGL unavailable, using CSS fallback', err)
    }
    if (!renderer) {
      setFallback(true)
      return
    }

    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const ro = new ResizeObserver(() => renderer.resize())
    ro.observe(canvas)
    renderer.resize()

    const motion = createMotion(reduced)
    let last = performance.now()
    let raf
    // Frame-time watchdog: if the phone can't keep up, render fewer pixels instead of stuttering
    let slow = 0
    let frames = 0

    const frame = (now) => {
      const raw = now - last
      const dt = Math.min(raw / 1000, 0.05)
      last = now
      if (!document.hidden && raw < 250 && ++frames > 30) {
        // Only a sustained slowdown counts: a busy moment (her audio decoding, a new message) is not the GPU
        slow = raw > 30 ? slow + 1 : Math.max(0, slow - 2)
        if (slow > 45 && renderer.quality > 0.75) {
          renderer.quality = 0.75
          slow = 0
          frames = 0
        }
      }
      const energy = motion.step(dt, now / 1000, modeRef.current, levelRef?.current)
      renderer.draw(motion.phase, 1.3 + energy * 2, energy)

      // Only transform and opacity change per frame: the GPU composites them without repainting
      const wrap = wrapRef.current
      if (wrap) wrap.style.transform = `scale(${(0.98 + energy * (reduced ? 0.02 : 0.06)).toFixed(4)})`
      const glow = glowRef.current
      if (glow) {
        glow.style.opacity = (0.35 + 0.65 * energy).toFixed(3)
        glow.style.transform = `scale(${(0.9 + 0.25 * energy).toFixed(4)})`
      }
      raf = requestAnimationFrame(frame)
    }
    raf = requestAnimationFrame(frame)

    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
      renderer.dispose()
    }
  }, [palette])

  return (
    <div className="relative flex items-center justify-center">
      <div ref={glowRef} aria-hidden="true" className="orb-glow pointer-events-none absolute rounded-full" data-palette={palette} />
      <div ref={wrapRef} className={`orb-shell relative rounded-full ${SIZES[size]}`} data-palette={palette}>
        {fallback ? (
          <div role="img" aria-label={`Assistant ${mode}`} className="orb orb-idle h-full w-full rounded-full" />
        ) : (
          <canvas ref={canvasRef} role="img" aria-label={`Assistant ${mode}`} className="block h-full w-full rounded-full" />
        )}
      </div>
    </div>
  )
}
