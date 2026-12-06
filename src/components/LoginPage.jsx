import { useState } from 'react'
import Orb from './Orb.jsx'
import ThemeToggle from './ThemeToggle.jsx'
import { ArrowRightIcon } from './Icons.jsx'
import { DEMO_EMAIL, EMAIL_RE, signIn } from '../auth/auth.js'

// Mock sign-in options. None of them ask for a password.
const PROVIDERS = [
  { id: 'google', label: 'Continue with Google', mark: 'G', tone: 'from-rose-500 via-amber-400 to-emerald-500' },
  { id: 'microsoft', label: 'Continue with Microsoft', mark: 'M', tone: 'from-sky-500 to-blue-700' },
]

export default function LoginPage({ onSignIn }) {
  const [email, setEmail] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(null) // provider id while signing in

  const enter = async (provider) => {
    if (email && !EMAIL_RE.test(email)) {
      setError('Enter a valid email address, or leave it empty to use the demo account.')
      return
    }
    setLoading(provider)
    onSignIn(await signIn({ email, provider }))
  }

  const handleSubmit = (e) => {
    e.preventDefault()
    enter('demo')
  }

  return (
    <main className="relative flex min-h-screen items-center justify-center px-4 py-12 text-tone-100">
      <ThemeToggle className="absolute top-5 right-5" />
      <div className="w-full max-w-sm">
        <div className="mb-8 flex flex-col items-center text-center">
          <Orb mode={loading ? 'speaking' : 'idle'} size="sm" />
          <p className="mt-8 font-mono text-[11px] tracking-[0.25em] text-accent uppercase">CEO Assistant</p>
          <h1 className="mt-2 text-2xl font-semibold">Welcome back</h1>
          <p className="mt-1 text-sm text-tone-500">Sign in to continue to your dashboard</p>
        </div>

        <div className="space-y-5 rounded-2xl border border-fg/[0.08] bg-card p-6 shadow-card backdrop-blur-xl">
          <div className="space-y-2">
            {PROVIDERS.map((p) => (
              <button
                key={p.id}
                type="button"
                disabled={!!loading}
                onClick={() => enter(p.id)}
                className="flex h-11 w-full items-center justify-center gap-3 rounded-xl border border-fg/10 bg-fg/[0.03] text-sm font-medium text-tone-100 transition-ui hover:border-cyan-400/50 hover:bg-fg/[0.06] disabled:opacity-60"
              >
                <span
                  className={`flex h-5 w-5 items-center justify-center rounded-full bg-gradient-to-br text-[10px] font-bold text-white ${p.tone}`}
                >
                  {p.mark}
                </span>
                {loading === p.id ? 'Connecting…' : p.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-3 font-mono text-[10px] tracking-wider text-tone-500 uppercase">
            <span className="h-px flex-1 bg-fg/10" />
            or
            <span className="h-px flex-1 bg-fg/10" />
          </div>

          <form noValidate onSubmit={handleSubmit} className="space-y-3">
            <div>
              <label htmlFor="email" className="mb-1.5 flex justify-between text-xs font-medium text-tone-400">
                Email <span className="text-tone-600">Optional</span>
              </label>
              <input
                id="email"
                type="email"
                autoComplete="email"
                placeholder={DEMO_EMAIL}
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value)
                  setError('')
                }}
                aria-invalid={!!error}
                aria-describedby={error ? 'email-error' : undefined}
                className={`w-full rounded-xl border bg-fg/[0.04] px-4 py-3 text-base text-tone-100 outline-none sm:text-sm placeholder:text-tone-600 transition-ui focus:border-cyan-400/70 ${
                  error ? 'border-red-500/60' : 'border-fg/10'
                }`}
              />
              {error && (
                <p id="email-error" className="mt-1.5 text-xs text-danger">
                  {error}
                </p>
              )}
            </div>

            <button
              type="submit"
              disabled={!!loading}
              className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-sky-500 to-cyan-400 text-sm font-semibold text-ink-950 shadow-[0_0_30px_rgba(34,211,238,0.3)] transition-ui hover:shadow-[0_0_40px_rgba(34,211,238,0.5)] active:scale-[0.98] disabled:cursor-wait disabled:opacity-70 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-cyan-400"
            >
              {loading === 'demo' ? (
                <span className="h-4 w-4 animate-spin rounded-full border-2 border-ink-950/30 border-t-ink-950" />
              ) : null}
              {loading === 'demo' ? 'Entering…' : 'Enter dashboard'}
              {loading !== 'demo' && <ArrowRightIcon width={16} height={16} />}
            </button>
          </form>
        </div>

        <p className="mt-6 text-center text-xs text-tone-600">Demo mode · No password required</p>
      </div>
    </main>
  )
}
