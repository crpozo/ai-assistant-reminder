import { useCallback, useEffect, useState } from 'react'

// Minimal hash router: #/assistant (default) and #/dashboard
export const ROUTES = ['assistant', 'dashboard']

const read = () => {
  const r = window.location.hash.replace(/^#\/?/, '')
  return ROUTES.includes(r) ? r : 'assistant'
}

export default function useHashRoute() {
  const [route, setRoute] = useState(read)

  useEffect(() => {
    const onChange = () => setRoute(read())
    window.addEventListener('hashchange', onChange)
    return () => window.removeEventListener('hashchange', onChange)
  }, [])

  const navigate = useCallback((r) => {
    window.location.hash = `/${r}`
  }, [])

  return [route, navigate]
}
