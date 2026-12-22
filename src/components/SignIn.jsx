import { useEffect, useRef, useState } from 'react'
import { apiUrl } from '../lib/api.js'
import useGoogle, { closeSignIn, isPhoneApp, signIn } from '../lib/google.js'

const BUTTON = 'flex h-12 w-full items-center justify-center gap-3 rounded-xl text-base font-semibold transition-ui'

/** The choice of account. Opened by "Sign in", and by itself the first time the phone app starts. */
export default function SignIn() {
  const { asking, error } = useGoogle()
  const ref = useRef(null)
  const [apple, setApple] = useState(false)

  useEffect(() => {
    const dialog = ref.current
    if (asking && !dialog.open) dialog.showModal()
    if (!asking && dialog.open) dialog.close()
    if (!asking) return
    // Apple is offered once the server has its key
    let here = true
    apiUrl()
      .then((api) => fetch(`${api}/health?apple=1`))
      .then((r) => r.json())
      .then((r) => here && setApple(r.apple === true))
      .catch(() => {})
    return () => {
      here = false
    }
  }, [asking])

  return (
    <dialog
      ref={ref}
      onClose={closeSignIn}
      onClick={(e) => e.target === ref.current && closeSignIn()}
      aria-labelledby="sign-in-title"
      className="m-auto w-[min(24rem,calc(100vw-2rem))] rounded-2xl border border-fg/10 bg-card p-0 text-fg shadow-card backdrop:bg-black/60"
    >
      <div className="flex flex-col gap-3 p-6">
        <h2 id="sign-in-title" className="text-xl font-semibold">
          Sign in to keep your data
        </h2>
        <p className="mb-2 text-sm text-tone-400">
          Your reminders, tasks and contacts are saved to your account and are the same on every device
          {isPhoneApp() ? ', and reminders reach this phone as notifications.' : '.'} Without an account they stay on this device only.
        </p>
        {error && (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        )}
        {apple && (
          <button type="button" onClick={() => signIn('apple')} className={`${BUTTON} border border-white/30 bg-black text-white hover:bg-neutral-800`}>
            <svg aria-hidden width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
              <path d="M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701" />
            </svg>
            Continue with Apple
          </button>
        )}
        <button type="button" onClick={() => signIn('google')} className={`${BUTTON} border border-fg/20 bg-white text-neutral-900 hover:bg-neutral-100`}>
          <svg aria-hidden width="18" height="18" viewBox="0 0 48 48">
            <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
            <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
            <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
            <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
          </svg>
          Continue with Google
        </button>
        <p className="text-center text-xs text-tone-400">Google also connects your Google Calendar. With Apple you can connect it later.</p>
        <button type="button" onClick={closeSignIn} className="h-10 text-sm font-medium text-tone-400 hover:text-fg">
          Not now
        </button>
      </div>
    </dialog>
  )
}
