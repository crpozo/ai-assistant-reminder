// Pamina's sphere, drawn by the phone's graphics chip with the same code as on the web (src/lib/orb.js).
import { GLView } from 'expo-gl'
import { useCallback, useEffect, useRef, useState } from 'react'
import { AccessibilityInfo, Animated, Image, PixelRatio, Platform, StyleSheet, View } from 'react-native'
import { createMotion, createProgram } from '../../src/lib/orb.js'

const SCALE = Math.min(1, 1.5 / PixelRatio.get()) // soft shapes: fewer pixels look the same and cost much less

export default function Orb({ mode, size, active }) {
  const now = useRef({ mode, active })
  now.current = { mode, active }
  const [drawn, setDrawn] = useState(false) // until the first frame, a picture of it
  const swell = useRef(new Animated.Value(1)).current
  const glow = useRef(new Animated.Value(0.42)).current
  const reduced = useRef(false)
  const stop = useRef(() => {})

  useEffect(() => {
    AccessibilityInfo.isReduceMotionEnabled().then((on) => (reduced.current = on)).catch(() => {})
    return () => stop.current()
  }, [])

  const start = useCallback((gl) => {
    let program
    try {
      const high = gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT)?.precision > 0
      program = createProgram(gl, 'ocean', { high, grain: high && Platform.OS === 'ios' })
    } catch (err) {
      return console.warn('The sphere stays still on this phone', err?.message)
    }
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight)
    program.size(gl.drawingBufferWidth, gl.drawingBufferHeight)
    const motion = createMotion(reduced.current)
    let last = performance.now()
    let first = true
    let raf
    const frame = (t) => {
      raf = requestAnimationFrame(frame)
      const { mode, active } = now.current
      // Behind another tab nothing is drawn; waiting, it moves slowly and half the frames are enough
      if ((!active && !first) || (mode === 'idle' && t - last < 30)) return
      const dt = Math.min((t - last) / 1000, 0.05)
      last = t
      const energy = motion.step(dt, t / 1000, mode)
      program.draw(motion.phase, 1.3 + energy * 2, energy)
      gl.flush()
      gl.endFrameEXP()
      swell.setValue(0.98 + energy * (reduced.current ? 0.02 : 0.06))
      glow.setValue(0.35 + 0.65 * energy)
      if (first) setDrawn(true)
      first = false
    }
    raf = requestAnimationFrame(frame)
    stop.current = () => cancelAnimationFrame(raf)
  }, [glow, swell])

  const inner = size * SCALE
  return (
    <View style={{ width: size, height: size }} accessible={false}>
      <Animated.Image source={require('../assets/orb-glow.png')} style={[s.glow, { opacity: glow, transform: [{ scale: swell }] }]} />
      <Animated.View style={{ width: size, height: size, transform: [{ scale: swell }] }}>
        {!drawn && <Image source={require('../assets/orb.png')} style={StyleSheet.absoluteFill} resizeMode="contain" width={size} height={size} />}
        <GLView
          key={inner}
          onContextCreate={start}
          style={{ position: 'absolute', width: inner, height: inner, left: (size - inner) / 2, top: (size - inner) / 2, transform: [{ scale: 1 / SCALE }] }}
        />
      </Animated.View>
    </View>
  )
}

const s = StyleSheet.create({
  glow: { position: 'absolute', left: '-28%', top: '-28%', width: '156%', height: '156%' },
})
