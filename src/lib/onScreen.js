/** Calls `run` now and every `ms` while the app is on screen, and when she comes back to it. Returns how to stop. */
export function whileOnScreen(run, ms) {
  const visible = () => document.visibilityState === 'visible' && run()
  visible()
  const timer = setInterval(visible, ms)
  document.addEventListener('visibilitychange', visible)
  return () => {
    clearInterval(timer)
    document.removeEventListener('visibilitychange', visible)
  }
}
