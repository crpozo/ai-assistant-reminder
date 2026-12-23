import { AppState } from 'react-native'

/** Calls `run` now and every `ms` while the app is on screen, and when she comes back to it. Returns how to stop. */
export function whileOnScreen(run, ms) {
  const visible = () => AppState.currentState !== 'background' && run()
  visible()
  const timer = setInterval(visible, ms)
  const sub = AppState.addEventListener('change', (state) => state === 'active' && run())
  return () => {
    clearInterval(timer)
    sub.remove()
  }
}
