import { useEffect, useRef } from 'react'
import { ghostBtn, primaryBtn } from './forms.js'

/** Who gets what she says, and her yes or no. Shown the first time she turns the microphone on in the phone app. */
export default function AiConsent({ open, onAllow, onClose }) {
  const ref = useRef(null)
  useEffect(() => {
    if (open && !ref.current.open) ref.current.showModal()
    if (!open && ref.current.open) ref.current.close()
  }, [open])
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      aria-labelledby="ai-title"
      className="m-auto w-[min(26rem,calc(100vw-2rem))] rounded-2xl border border-fg/10 bg-card p-0 text-fg shadow-card backdrop:bg-black/60"
    >
      <div className="flex flex-col gap-4 p-6">
        <h2 id="ai-title" className="text-xl font-semibold">
          Pamina uses AI to answer you
        </h2>
        <p className="text-sm text-tone-300">To understand you and reply, the app shares this with two companies:</p>
        <ul className="flex flex-col gap-3 text-sm text-tone-300">
          <li>
            <strong className="font-semibold text-fg">AssemblyAI</strong> gets your voice, to turn it into text, and the text Pamina says, to speak it.
          </li>
          <li>
            <strong className="font-semibold text-fg">Amazon Web Services</strong> gets that text with your reminders, tasks, events, contacts and notes. It
            runs the AI models that write the answer, including Claude by Anthropic.
          </li>
        </ul>
        <p className="text-sm text-tone-400">
          If you don’t allow it, you can still use the Dashboard by hand. More in the{' '}
          <a href="/privacy/" className="underline hover:text-fg">
            Privacy Policy
          </a>
          .
        </p>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className={`${ghostBtn} min-h-11`}>
            Don’t allow
          </button>
          <button type="button" onClick={onAllow} className={`${primaryBtn} min-h-11`}>
            Allow
          </button>
        </div>
      </div>
    </dialog>
  )
}
