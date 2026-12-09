import { useState } from 'react'
import GlassCard from './GlassCard.jsx'
import { PlusIcon, UsersIcon, XIcon } from './Icons.jsx'
import { inputClass, primaryBtn } from './forms.js'

// People, clients and companies she mentions, spelled her way: Pamina fixes them when speech recognition mishears them
export default function NameList({ names = [], onAdd, onRemove }) {
  const [name, setName] = useState('')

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
