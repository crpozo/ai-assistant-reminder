// Mock authentication for the MVP: no passwords, no backend.
// Replace signIn() with a real provider (OAuth / SSO) later.
const STORAGE_KEY = 'ceo-assistant:session'

export const DEMO_EMAIL = 'alex.morgan@demo.ceo'
export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export function loadSession() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? sessionStorage.getItem(STORAGE_KEY))
  } catch {
    return null
  }
}

export async function signIn({ email, provider = 'demo', remember = true }) {
  await new Promise((r) => setTimeout(r, 700)) // simulate network latency
  const session = { email: email || DEMO_EMAIL, provider, signedInAt: Date.now() }
  ;(remember ? localStorage : sessionStorage).setItem(STORAGE_KEY, JSON.stringify(session))
  return session
}

export function signOut() {
  localStorage.removeItem(STORAGE_KEY)
  sessionStorage.removeItem(STORAGE_KEY)
}
