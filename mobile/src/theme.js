// The app's colours: white unless she chooses otherwise (Account → Appearance).
import { useSyncExternalStore } from 'react'
import { Appearance, StyleSheet, useColorScheme } from 'react-native'

const KEY = 'ceo-assistant:appearance'
const BASE = {
  light: { dark: false, bg: '#ffffff', card: '#f5f7fb', line: '#dfe5ee', text: '#0f172a', soft: '#334155', muted: '#56637a', danger: '#be123c', onAccent: '#ffffff' },
  dark: { dark: true, bg: '#05080f', card: '#0f1626', line: '#263248', text: '#ffffff', soft: '#cbd5e1', muted: '#94a3b8', danger: '#fda4af', onAccent: '#05080f' },
}
/** [name, on white, on black]: each one readable on its background. */
export const ACCENTS = {
  teal: ['Teal', '#0e7490', '#67e8f9'],
  blue: ['Blue', '#1d4ed8', '#93c5fd'],
  purple: ['Purple', '#7e22ce', '#d8b4fe'],
  pink: ['Pink', '#be185d', '#f9a8d4'],
  orange: ['Orange', '#c2410c', '#fdba74'],
  green: ['Green', '#15803d', '#86efac'],
}

const read = () => {
  try {
    const { theme, accent } = JSON.parse(localStorage.getItem(KEY)) ?? {}
    return { theme: ['light', 'dark', 'auto'].includes(theme) ? theme : 'light', accent: ACCENTS[accent] ? accent : 'teal' }
  } catch {
    return { theme: 'light', accent: 'teal' }
  }
}
// The phone's own pieces (keyboard, date picker, alerts) follow the same choice
const tellPhone = () => Appearance.setColorScheme?.(state.theme === 'auto' ? 'unspecified' : state.theme)

let state = read()
tellPhone()
const listeners = new Set()
export function setAppearance(change) {
  state = { ...state, ...change }
  localStorage.setItem(KEY, JSON.stringify(state))
  tellPhone()
  listeners.forEach((l) => l())
}
const subscribe = (l) => {
  listeners.add(l)
  return () => listeners.delete(l)
}
/** What she chose: { theme: light, dark or auto; accent }. */
export const useAppearance = () => useSyncExternalStore(subscribe, () => state)

const made = {}
export function useColors() {
  const { theme, accent } = useAppearance()
  const phone = useColorScheme()
  const mode = theme === 'auto' ? (phone === 'dark' ? 'dark' : 'light') : theme
  return (made[mode + accent] ??= { ...BASE[mode], accent: ACCENTS[accent][mode === 'dark' ? 2 : 1] })
}

/** Styles that depend on the colours: `const useStyles = styles((color) => ({ … }))`, and in the component `const s = useStyles()`. */
export function styles(make) {
  const sheets = new Map()
  return () => {
    const color = useColors()
    if (!sheets.has(color)) sheets.set(color, StyleSheet.create(make(color)))
    return sheets.get(color)
  }
}
