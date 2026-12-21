import { useState } from 'react'
import GlassCard from './GlassCard.jsx'
import { BellIcon, PlusIcon, XIcon } from './Icons.jsx'
import { addLink, deleteBtn, ghostBtn, inputClass, primaryBtn } from './forms.js'
import { showPhone } from '../lib/phone.js'
import { formatDay, formatTime, fromInputs, isRepeat, repeatLabel, toDateInput, toTimeInput } from '../lib/date.js'

// Next full hour, as the default time for a new reminder
const nextHour = () => {
  const d = new Date()
  d.setHours(d.getHours() + 1, 0, 0, 0)
  return d
}

function AddReminderForm({ onAdd, onClose }) {
  const [title, setTitle] = useState('')
  const [date, setDate] = useState(() => toDateInput(nextHour()))
  const [time, setTime] = useState(() => toTimeInput(nextHour()))
  const [detail, setDetail] = useState('')
  const [repeat, setRepeat] = useState('')

  const submit = (e) => {
    e.preventDefault()
    if (!title.trim() || !date || !time) return
    onAdd({ title: title.trim(), date, time, detail: detail.trim(), ...(repeat ? { repeat } : {}) })
    setTitle('')
    setDetail('')
  }

  return (
    <form onSubmit={submit} onKeyDown={(e) => e.key === 'Escape' && onClose()} className="grid grid-cols-2 gap-2">
      <input
        autoFocus
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        placeholder="Remind me to…"
        aria-label="Reminder"
        maxLength={140}
        className={`${inputClass} col-span-2`}
      />
      <input type="date" value={date} onChange={(e) => setDate(e.target.value)} aria-label="Date" className={inputClass} />
      <input type="time" value={time} onChange={(e) => setTime(e.target.value)} aria-label="Time" className={inputClass} />
      <select value={repeat} onChange={(e) => setRepeat(e.target.value)} aria-label="Repeat" className={`${inputClass} col-span-2`}>
        <option value="">Doesn't repeat</option>
        <option value="daily">Every day</option>
        <option value="weekdays">Monday to Friday</option>
        <option value="weekly">Every week</option>
      </select>
      <input
        value={detail}
        onChange={(e) => setDetail(e.target.value)}
        placeholder="Note (optional)"
        aria-label="Note"
        maxLength={200}
        className={`${inputClass} col-span-2`}
      />
      <div className="col-span-2 flex gap-2">
        <button type="submit" disabled={!title.trim()} className={`${primaryBtn} flex-1`}>
          Add
        </button>
        <button type="button" onClick={onClose} className={ghostBtn}>
          Done
        </button>
      </div>
    </form>
  )
}

export default function ReminderList({ reminders, onAdd, onRemove }) {
  const [adding, setAdding] = useState(false)
  const now = new Date()

  const footer = adding ? (
    <AddReminderForm onAdd={onAdd} onClose={() => setAdding(false)} />
  ) : (
    <button type="button" onClick={() => setAdding(true)} className={addLink}>
      <PlusIcon width={16} height={16} />
      Add reminder
    </button>
  )

  return (
    <GlassCard title="Reminders" icon={<BellIcon width={16} height={16} />} count={reminders.length} footer={footer}>
      {reminders.length === 0 ? (
        <p className="py-10 text-center text-[15px] text-tone-500">No reminders yet. Add one below.</p>
      ) : (
        <ul className="space-y-3 py-1">
          {reminders.map((r) => {
            const at = fromInputs(r.date, r.time)
            const past = at < now
            return (
              <li key={r.id} className="flex items-start gap-3 rounded-xl border border-fg/[0.06] bg-sunken p-3.5">
                <span
                  className={`shrink-0 rounded-md border border-fg/10 bg-fg/[0.04] px-2 py-1 text-center tabular-nums text-[13px] leading-tight ${past ? 'text-tone-500' : 'text-accent'}`}
                >
                  {formatTime(at)}
                  <span className="block text-[11px] text-tone-500">{formatDay(r.date)}</span>
                </span>
                <div className="min-w-0 flex-1">
                  <p className={`line-clamp-2 text-[15px] font-semibold ${past ? 'text-tone-400' : 'text-fg'}`}>{r.title}</p>
                  {r.detail && <p className="mt-0.5 text-sm text-tone-400">{r.detail}</p>}
                  {isRepeat(r.repeat) && <p className="mt-0.5 text-sm text-tone-400">{repeatLabel(r.repeat, r.date)}</p>}
                  {r.email && <p className="mt-0.5 text-sm text-tone-400">{r.push ? 'Notification' : 'Email'} to {r.email}</p>}
                  {r.phone && <p className="mt-0.5 text-sm text-tone-400">Text to {showPhone(r.phone)}</p>}
                  {r.push && !r.email && <p className="mt-0.5 text-sm text-tone-400">Notification on your iPhone</p>}
                </div>
                <button type="button" onClick={() => onRemove(r.id)} aria-label={`Delete ${r.title}`} className={deleteBtn}>
                  <XIcon width={15} height={15} />
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </GlassCard>
  )
}
