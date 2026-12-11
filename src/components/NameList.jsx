import { useState } from 'react'
import GlassCard from './GlassCard.jsx'
import { PlusIcon, UsersIcon, XIcon } from './Icons.jsx'
import { inputClass, primaryBtn } from './forms.js'
import { showPhone, toPhone } from '../lib/phone.js'

// People, clients and companies she mentions, spelled her way: Pamina fixes them when speech recognition mishears them
export default function NameList({ names = [], onAdd, onRemove, myEmail = '', onSetMyEmail, myPhone = '', onSetMyPhone }) {
  const [name, setName] = useState('')
  const [mine, setMine] = useState(myEmail)
  const mineValid = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(mine.trim())
  const saveMine = (e) => {
    e.preventDefault()
    if (mineValid || (!mine.trim() && myEmail)) onSetMyEmail?.(mine.trim())
  }

  const [phone, setPhone] = useState(() => showPhone(myPhone))
  const phoneValid = Boolean(toPhone(phone))
  const savePhone = (e) => {
    e.preventDefault()
    if (phoneValid || (!phone.trim() && myPhone)) {
      onSetMyPhone?.(phone.trim())
      setPhone(showPhone(toPhone(phone) ?? ''))
    }
  }

  const submit = (e) => {
    e.preventDefault()
    if (!name.trim()) return
    onAdd(name)
    setName('')
  }

  const footer = (
    <form onSubmit={submit} className="flex gap-2">
      <input
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder="A name or email, e.g. Helixona"
        aria-label="Name"
        maxLength={60}
        className={inputClass}
      />
      <button type="submit" disabled={!name.trim()} aria-label="Add name" className={`${primaryBtn} flex items-center gap-1`}>
        <PlusIcon width={16} height={16} />
        Add
      </button>
    </form>
  )

  return (
    <GlassCard title="Names and emails Pamina knows" icon={<UsersIcon width={16} height={16} />} count={names.length} footer={footer}>
      <form onSubmit={saveMine} className="pb-4">
        <label htmlFor="my-email" className="mb-1.5 block text-sm font-medium text-fg">
          Your email
        </label>
        <div className="flex gap-2">
          <input
            id="my-email"
            type="email"
            value={mine}
            onChange={(e) => setMine(e.target.value)}
            placeholder="you@company.com"
            autoComplete="email"
            maxLength={120}
            className={inputClass}
          />
          <button
            type="submit"
            disabled={mine.trim() ? !mineValid || mine.trim().toLowerCase() === myEmail : !myEmail}
            className={primaryBtn}
          >
            {!mine.trim() && myEmail ? 'Clear' : 'Save'}
          </button>
        </div>
        <p className="mt-1.5 text-sm text-tone-400">
          {myEmail ? `“Email me a reminder…” goes to ${myEmail}.` : 'Save it once and just say “email me a reminder…”.'}
        </p>
      </form>
      <form onSubmit={savePhone} className="pb-4">
        <label htmlFor="my-phone" className="mb-1.5 block text-sm font-medium text-fg">
          Your phone
        </label>
        <div className="flex gap-2">
          <input
            id="my-phone"
            type="tel"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="+1 305 555 0123"
            autoComplete="tel"
            maxLength={24}
            className={inputClass}
          />
          <button type="submit" disabled={phone.trim() ? !phoneValid || toPhone(phone) === myPhone : !myPhone} className={primaryBtn}>
            {!phone.trim() && myPhone ? 'Clear' : 'Save'}
          </button>
        </div>
        <p className="mt-1.5 text-sm text-tone-400">
          {myPhone ? `“Text me a reminder…” goes to ${showPhone(myPhone)}.` : 'Save it once and just say “text me a reminder…”.'}
        </p>
        <p className="mt-1.5 text-sm text-tone-500">
          By saving your number you agree to receive the reminder text messages you ask Pamina for. Message and data rates may apply. Reply STOP to
          any message to stop them, or HELP for help. To text someone else, add their number next to their name below, only if they agreed to receive
          reminders by text.{' '}
          <a href="/terms/" className="underline hover:text-fg">
            Terms
          </a>{' '}
          ·{' '}
          <a href="/privacy/" className="underline hover:text-fg">
            Privacy Policy
          </a>
        </p>
      </form>
      <p className="pb-3 text-sm text-tone-400">
        Clients, companies, people and email addresses you mention. When she mishears one, she uses it the way you wrote it here.
      </p>
      {names.length === 0 ? (
        <p className="py-4 text-center text-[15px] text-tone-500">No names yet.</p>
      ) : (
        <ul className="flex flex-wrap gap-2 pb-1">
          {names.map((n) => (
            <li key={n} className="flex items-center gap-1 rounded-full border border-fg/10 bg-sunken py-1 pl-3 pr-1 text-[15px] text-fg">
              {n}
              <button
                type="button"
                onClick={() => onRemove(n)}
                aria-label={`Remove ${n}`}
                className="flex h-6 w-6 items-center justify-center rounded-full text-tone-500 transition-ui hover:bg-rose-500/10 hover:text-danger"
              >
                <XIcon width={13} height={13} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </GlassCard>
  )
}
