import { useRef, useState } from 'react'
import { ghostBtn } from './forms.js'
import { signOutOfGoogle } from '../lib/google.js'
import { deleteAccount } from '../lib/userData.js'

/** Which account she is in, and the way to delete it (the App Store asks for it inside the app). */
export default function Account({ email, profile }) {
  const ref = useRef(null)
  const [step, setStep] = useState('ask') // ask | busy | failed | done
  const remove = async () => {
    setStep('busy')
    try {
      await deleteAccount(email)
      setStep('done')
    } catch {
      setStep('failed')
    }
  }
  // Once it is deleted the app starts over, with nothing of hers in memory either
  const closed = () => (step === 'done' ? window.location.reload() : setStep('ask'))
  if (!profile && step === 'ask') return null

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-1 text-sm text-tone-400">
      {profile && (
        <>
          <span className="min-w-0 break-words">
            Signed in with {profile.apple ? 'Apple' : 'Google'} as {profile.email}
          </span>
          <button type="button" onClick={() => signOutOfGoogle()} className="min-h-10 font-semibold text-accent hover:underline">
            Sign out
          </button>
          <button type="button" onClick={() => ref.current.showModal()} className="min-h-10 font-semibold text-danger hover:underline">
            Delete account
          </button>
        </>
      )}
      <dialog
        ref={ref}
        onClose={closed}
        onCancel={(e) => step === 'busy' && e.preventDefault()}
        aria-labelledby="delete-title"
        className="m-auto w-[min(26rem,calc(100vw-2rem))] rounded-2xl border border-fg/10 bg-card p-0 text-fg shadow-card backdrop:bg-black/60"
      >
        <div className="flex flex-col gap-4 p-6">
          <h2 id="delete-title" className="text-xl font-semibold">
            {step === 'done' ? 'Your account was deleted' : 'Delete your account?'}
          </h2>
          {step === 'done' ? (
            <p className="text-sm text-tone-400">Nothing of yours is left on our servers or on this device.</p>
          ) : (
            <>
              <p className="text-sm text-tone-400">
                Your reminders, tasks, contacts and notes are deleted from our servers and from your devices, and reminders waiting to be sent are cancelled.
                Events already on your Google Calendar stay there.
              </p>
              <p className="text-sm font-semibold">This can’t be undone.</p>
            </>
          )}
          {step === 'failed' && (
            <p role="alert" className="text-sm text-danger">
              Your account could not be deleted. Check your connection and try again.
            </p>
          )}
          <div className="flex justify-end gap-2">
            <button type="button" autoFocus disabled={step === 'busy'} onClick={() => ref.current.close()} className={`${ghostBtn} min-h-11 disabled:opacity-50`}>
              {step === 'done' ? 'Done' : 'Keep my account'}
            </button>
            {step !== 'done' && (
              <button
                type="button"
                disabled={step === 'busy'}
                onClick={remove}
                className="min-h-11 rounded-lg bg-rose-600 px-3.5 py-2 text-sm font-semibold text-white transition-ui hover:bg-rose-700 disabled:opacity-50"
              >
                {step === 'busy' ? 'Deleting…' : 'Delete account'}
              </button>
            )}
          </div>
        </div>
      </dialog>
    </div>
  )
}
