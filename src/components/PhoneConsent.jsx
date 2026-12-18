import { useState } from 'react'
import { BellIcon } from './Icons.jsx'
import { inputClass, primaryBtn } from './forms.js'
import { showPhone, toPhone } from '../lib/phone.js'

// Her own number for reminders by text message, saved with her consent (the wording carriers ask for).
// Under the contacts, open; she can hide it.
export default function PhoneConsent({ myPhone = '', onSetMyPhone }) {
  const [phone, setPhone] = useState(() => showPhone(myPhone))
  const valid = Boolean(toPhone(phone))
  const save = (e) => {
    e.preventDefault()
    if (valid || (!phone.trim() && myPhone)) {
      onSetMyPhone?.(phone.trim())
      setPhone(showPhone(toPhone(phone) ?? ''))
    }
  }

  return (
    <details open className="group rounded-2xl border border-fg/10 bg-card shadow-card">
      <summary className="flex cursor-pointer list-none items-center gap-3 px-5 py-4 [&::-webkit-details-marker]:hidden">
        <BellIcon width={16} height={16} className="text-accent" />
        <span className="text-base font-semibold text-fg">Text message reminders</span>
        <span className="ml-auto text-sm text-tone-400 group-open:hidden">Show</span>
        <span className="ml-auto hidden text-sm text-tone-400 group-open:inline">Hide</span>
      </summary>
      <form onSubmit={save} className="border-t border-fg/[0.06] px-5 py-4">
        <label htmlFor="my-phone" className="mb-1.5 block text-sm font-medium text-fg">
          Your phone
        </label>
        <div className="flex gap-2">
          <input id="my-phone" type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+1 305 555 0123" autoComplete="tel" maxLength={24} className={inputClass} />
          <button type="submit" disabled={phone.trim() ? !valid || toPhone(phone) === myPhone : !myPhone} className={primaryBtn}>
            {!phone.trim() && myPhone ? 'Clear' : 'Save'}
          </button>
        </div>
        <p className="mt-1.5 text-sm text-tone-400">
          {myPhone ? `“Text me a reminder…” goes to ${showPhone(myPhone)}.` : 'Save it once and just say “text me a reminder…”.'}
        </p>
        <p className="mt-1.5 text-sm text-tone-500">
          By saving your number you agree to receive reminder text messages from Pamina (MindfulTech) on this number, only for the reminders you ask
          for. Message frequency varies. Message and data rates may apply. Reply STOP to any message to stop them, or HELP for help.{' '}
          <a href="/terms/" className="underline hover:text-fg">
            Terms
          </a>{' '}
          ·{' '}
          <a href="/privacy/" className="underline hover:text-fg">
            Privacy Policy
          </a>
        </p>
      </form>
    </details>
  )
}
