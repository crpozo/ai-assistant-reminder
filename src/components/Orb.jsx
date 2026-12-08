import { useEffect, useRef, useState } from 'react'
import { FRAGMENT, PALETTES, VERTEX } from './orb/orbShader.js'

const SIZES = {
  sm: 'h-20 w-20',
  lg: 'h-60 w-60 sm:h-80 sm:w-80',
  // fills its container (which sets container-type: size), never larger than it
  fluid: 'h-[min(100cqh,100cqw,24rem)] w-[min(100cqh,100cqw,24rem)]',
}

// How each state moves: flow speed, base energy and how it oscillates
const MODES = {
  idle: { speed: 0.16, energy: (t) => 0.12 + 0.05 * Math.sin(t * 0.9) },
  listening: { speed: 0.26, energy: (t) => 0.4 + 0.12 * Math.sin(t * 2.6) },
  // Pseudo voice envelope (used when there is no live audio level)
  speaking: {
    speed: 0.28,
    energy: (t) => 0.4 + 0.25 * Math.abs(Math.sin(t * 5.2) * Math.sin(t * 2.3 + 1.2)) * (0.7 + 0.3 * Math.sin(t * 0.9)),
  },
}

const isAndroid = typeof navigator !== 'undefined' && /android/i.test(navigator.userAgent)

const hexToRgb =(hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)

function compile(gl, type, src) {
  const s = gl.createShader(type)
  gl.shaderSource(s, src)
  gl.compileShader(s)
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s))
  return s
}

function createRenderer(canvas, palette) {
  const gl = canvas.getContext('webgl', { premultipliedAlpha: true, antialias: false, alpha: true })
  if (!gl) return null

  // Many Android GPUs lack high precision in fragment shaders: fall back, and drop the grain
  // (its hash turns into visible static at medium precision)
  const high = gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT)?.precision > 0
  const prog = gl.createProgram()
  gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VERTEX))
  gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT.replace('PRECISION', high ? 'highp' : 'mediump')))
  gl.linkProgram(prog)
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog))
  gl.useProgram(prog)

  const buf = gl.createBuffer()
  gl.bindBuffer(gl.ARRAY_BUFFER, buf)
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW)
  const loc = gl.getAttribLocation(prog, 'aPos')
  gl.enableVertexAttribArray(loc)
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0)

  const u = Object.fromEntries(
    ['uTime', 'uWarp', 'uEnergy', 'uPx', 'uDeep', 'uMid', 'uLight', 'uGlow', 'uGrain'].map((n) => [n, gl.getUniformLocation(prog, n)])
  )
  gl.uniform1f(u.uGrain, high && !isAndroid ? 0.055 : 0)
  const [deep, mid, light, glow] = PALETTES[palette].map(hexToRgb)
  gl.uniform3fv(u.uDeep, deep)
  gl.uniform3fv(u.uMid, mid)
  gl.uniform3fv(u.uLight, light)
  gl.uniform3fv(u.uGlow, glow)
  gl.enable(gl.BLEND)
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)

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
      gl.uniform2f(u.uPx, w, h)
    },
    draw(time, warp, energy) {
      gl.uniform1f(u.uTime, time)
      gl.uniform1f(u.uWarp, warp)
      gl.uniform1f(u.uEnergy, energy)
      gl.clearColor(0, 0, 0, 0)
      gl.clear(gl.COLOR_BUFFER_BIT)
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
    },
    // Free GPU resources but keep the context: React may remount on the same canvas
    dispose() {
      gl.deleteBuffer(buf)
      gl.deleteProgram(prog)
    },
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

    // Smoothed values so state changes blend instead of jumping
    let phase = Math.random() * 100
    let speed = MODES.idle.speed
    let energy = 0.12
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
      const t = now / 1000
      const m = MODES[modeRef.current] ?? MODES.idle
      const k = 1 - Math.exp(-dt * 6) // easing factor

      // Live audio level wins over the built-in motion when available
      const live = levelRef?.current
      const target = modeRef.current !== 'idle' && live >= 0 ? live : m.energy(t)
      // Gentle attack and release so speech swells instead of jumping
      const rate = target > energy ? 7 : 3.5
      energy += (target - energy) * (1 - Math.exp(-dt * rate))
      speed += (m.speed - speed) * k

      // Louder = a little faster flow and folding
      phase += dt * (speed + energy * 0.45) * (reduced ? 0.25 : 1)
      renderer.draw(phase, 1.3 + energy * 2, energy)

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
