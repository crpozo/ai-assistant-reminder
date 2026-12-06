import { useMemo, useState } from 'react'
import GlassCard from './GlassCard.jsx'
import { CheckIcon, PlusIcon, XIcon } from './Icons.jsx'
import { addLink, deleteBtn, ghostBtn, inputClass, primaryBtn } from './forms.js'
import { formatDay, toDateInput } from '../lib/date.js'

const PRIORITY = {
  high: 'border-rose-400/25 bg-rose-500/10 text-danger',
  medium: 'border-cyan-400/25 bg-cyan-400/10 text-accent',
  low: 'border-fg/10 bg-fg/[0.05] text-tone-300',
}

const FILTERS = ['Open', 'Urgent', 'Done', 'All']

function matches(task, filter) {
  if (filter === 'Open') return !task.done
  if (filter === 'Urgent') return !task.done && task.priority === 'high'
  if (filter === 'Done') return task.done
  return true
}

function AddTaskForm({ onAdd, onClose }) {
  const [title, setTitle] = useState('')
  const [priority, setPriority] = useState('medium')
  const [due, setDue] = useState(() => toDateInput(new Date()))

  const submit = (e) => {
    e.preventDefault()
    if (!title.trim()) return
    onAdd({ title: title.trim(), priority, due })
    setTitle('')
  }

  return (
    <form onSubmit={submit} onKeyDown={(e) => e.key === 'Escape' && onClose()} className="grid gap-2 sm:grid-cols-[1fr_auto_auto]">
      <input
        autoFocus
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        placeholder="What needs to get done?"
        aria-label="Task"
        maxLength={140}
        className={`${inputClass} sm:col-span-3`}
      />
      <select value={priority} onChange={(e) => setPriority(e.target.value)} aria-label="Priority" className={inputClass}>
        <option value="high">High priority</option>
        <option value="medium">Medium priority</option>
        <option value="low">Low priority</option>
      </select>
      <input type="date" value={due} onChange={(e) => setDue(e.target.value)} aria-label="Due date" className={inputClass} />
      <div className="flex gap-2">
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

export default function TaskList({ tasks, onAdd, onToggle, onRemove }) {
  const [filter, setFilter] = useState('Open')
  const [adding, setAdding] = useState(false)

  const visible = useMemo(() => tasks.filter((t) => matches(t, filter)), [tasks, filter])
  const openCount = tasks.filter((t) => !t.done).length
  const today = toDateInput(new Date())

  const filters = (
    <div role="tablist" aria-label="Filter tasks" className="flex gap-1 rounded-lg border border-fg/[0.06] bg-sunken p-1">
      {FILTERS.map((f) => (
        <button
          key={f}
          role="tab"
          type="button"
          aria-selected={filter === f}
          onClick={() => setFilter(f)}
          className={`rounded-md px-2.5 py-1 text-sm font-medium transition-ui ${
            filter === f ? 'bg-cyan-400 text-ink-950' : 'text-tone-400 hover:text-fg'
          }`}
        >
          {f}
        </button>
      ))}
    </div>
  )

  const footer = adding ? (
    <AddTaskForm onAdd={onAdd} onClose={() => setAdding(false)} />
  ) : (
    <button type="button" onClick={() => setAdding(true)} className={addLink}>
      <PlusIcon width={16} height={16} />
      Add task
    </button>
  )

  return (
    <GlassCard title="Tasks" icon={<CheckIcon width={16} height={16} />} count={openCount} action={filters} footer={footer}>
      {visible.length === 0 ? (
        <p className="py-10 text-center text-[15px] text-tone-500">
          {tasks.length === 0 ? 'No tasks yet. Add your first one below.' : 'Nothing in this view.'}
        </p>
      ) : (
        <ul className="divide-y divide-fg/[0.05]">
          {visible.map((t) => {
            const overdue = !t.done && t.due && t.due < today
            return (
              <li key={t.id} className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => onToggle(t.id)}
                  aria-pressed={t.done}
                  data-press="soft"
                  className="group flex min-w-0 flex-1 items-center gap-3 py-3 text-left"
                >
                  <span
                    className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md border transition-ui ${
                      t.done ? 'border-cyan-400 bg-cyan-400 text-ink-950' : 'border-fg/20 group-hover:border-cyan-400/60'
                    }`}
                  >
                    {t.done && <CheckIcon width={12} height={12} strokeWidth={3} />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span
                      className={`block line-clamp-2 text-[15px] font-medium sm:truncate ${t.done ? 'text-tone-500 line-through' : 'text-tone-100'}`}
                    >
                      {t.title}
                    </span>
                    {t.due && (
                      <span className={`tabular-nums text-[13px] ${overdue ? 'text-danger' : 'text-tone-500'}`}>
                        {overdue ? 'Overdue · ' : 'Due '}
                        {formatDay(t.due)}
                      </span>
                    )}
                  </span>
                  <span className={`rounded-full border px-2.5 py-0.5 text-[13px] font-medium capitalize ${PRIORITY[t.priority]}`}>
                    {t.priority}
                  </span>
                </button>
                <button type="button" onClick={() => onRemove(t.id)} aria-label={`Delete ${t.title}`} className={deleteBtn}>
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
