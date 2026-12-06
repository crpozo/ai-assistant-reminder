// Light/dark theme stored in localStorage. Light is the default.
const STORAGE_KEY = 'ceo-assistant:theme'

export const getTheme = () => document.documentElement.dataset.theme || 'light'

/**
 * Switch theme as one piece: per-element colour transitions are frozen during the swap
 * (otherwise the page body and the cards change at different speeds), and where the
 * browser supports it the whole page crossfades once in 200ms.
 */
export function setTheme(theme) {
  const root = document.documentElement
  const apply = () => {
    root.dataset.theme = theme
    localStorage.setItem(STORAGE_KEY, theme)
  }

  root.classList.add('theme-switching')
  const done = () => root.classList.remove('theme-switching')

  if (document.startViewTransition) {
    document.startViewTransition(apply).finished.finally(done)
  } else {
    apply()
    // Remove the freeze after the new colours have painted
    requestAnimationFrame(() => requestAnimationFrame(done))
  }
}
