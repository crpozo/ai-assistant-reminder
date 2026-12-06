import { useState } from 'react'
import { MoonIcon, SunIcon } from './Icons.jsx'
import { getTheme, setTheme } from '../lib/theme.js'

export default function ThemeToggle({ className = '' }) {
  const [theme, setLocal] = useState(getTheme)
  const next = theme === 'light' ? 'dark' : 'light'

  const toggle = () => {
    setTheme(next)
    setLocal(next)
  }

  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={`Switch to ${next} theme`}
      title={`Switch to ${next} theme`}
      className={`flex h-10 w-10 items-center justify-center rounded-full border border-fg/10 bg-fg/[0.03] text-tone-300 transition-ui hover:border-cyan-400/50 hover:text-fg ${className}`}
    >
      {theme === 'light' ? <MoonIcon width={16} height={16} /> : <SunIcon width={16} height={16} />}
    </button>
  )
}
