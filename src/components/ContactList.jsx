import { useState } from 'react'
import { PlusIcon, UsersIcon, XIcon } from './Icons.jsx'
import { inputClass, primaryBtn } from './forms.js'

const EMAIL = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i

// People she sends reminders to, with their email: "remind Carlos…" then needs no address dictated.
// Kept with the names Pamina knows, as "Carlos Pozo <carlos@empresa.com>". Closed until she opens it.
export default function ContactList({ names = [], onAdd, onRemove }) {
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const ok = name.trim() && (!email.trim() || EMAIL.test(email.trim()))

  const submit = (e) => {
    e.preventDefault()
    if (!ok) return
    onAdd(email.trim() ? `${name.trim()} <${email.trim().toLowerCase()}>` : name.trim())
    setName('')
    setEmail('')
  }

  return (
    <details className="group rounded-2xl border border-fg/10 bg-card shadow-card">
      <summary className="flex cursor-pointer list-none items-center gap-3 px-5 py-4 [&::-webkit-details-marker]:hidden">
        <UsersIcon width={16} height={16} className="text-accent" />
        <span className="text-base font-semibold text-fg">Contacts</span>
        <span className="rounded-full border border-fg/10 px-2 text-sm text-tone-400">{names.length}</span>
        <span className="ml-auto text-sm text-tone-400 group-open:hidden">Show</span>
        <span className="ml-auto hidden text-sm text-tone-400 group-open:inline">Hide</span>
      </summary>
      <div className="border-t border-fg/[0.06] px-5 py-4">
        <p className="pb-3 text-sm text-tone-400">Add a person with their email once, then just say “send Carlos a reminder…”.</p>
        <form onSubmit={submit} className="flex flex-col gap-2 sm:flex-row">
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name, e.g. Carlos" aria-label="Contact name" maxLength={40} className={inputClass} />
          <input value={email} onChange={(e) => setEmail(e.target.value)} type="email" placeholder="Email, e.g. carlos@company.com" aria-label="Contact email" maxLength={80} className={inputClass} />
          <button type="submit" disabled={!ok} className={`${primaryBtn} flex shrink-0 items-center justify-center gap-1`}>
            <PlusIcon width={16} height={16} />
            Add
          </button>
        </form>
        {names.length === 0 ? (
          <p className="pt-4 text-center text-[15px] text-tone-500">No contacts yet.</p>
        ) : (
          <ul className="flex flex-wrap gap-2 pt-4">
            {names.map((n) => (
              <li key={n} className="flex items-center gap-1 rounded-full border border-fg/10 bg-sunken py-1 pl-3 pr-1 text-[15px] text-fg">
                {n.replace(/[<>]/g, (c) => (c === '<' ? '· ' : ''))}
                <button type="button" onClick={() => onRemove(n)} aria-label={`Remove ${n}`} className="flex h-6 w-6 items-center justify-center rounded-full text-tone-500 transition-ui hover:bg-rose-500/10 hover:text-danger">
                  <XIcon width={13} height={13} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </details>
  )
}
