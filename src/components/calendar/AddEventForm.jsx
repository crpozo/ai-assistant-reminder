import { useEffect, useRef, useState } from 'react'
import { ghostBtn, inputClass, primaryBtn } from '../forms.js'
import { addDays, fromInputs, REPEAT_OPTIONS, toDateInput, toTimeInput } from '../../lib/date.js'
import { spanOf } from '../../lib/editEvent.js'

// New event on the given day (times default to the next full hour, one hour long), or changing `event`
export default function AddEventForm({ day, event, sources, onSave, onClose }) {
  const start = new Date()
  start.setHours(Math.min(start.getHours() + 1, 22), 0, 0, 0)
  const pad = (n) => String(n).padStart(2, '0')
  const timed = event && !event.allDay
  const oneDay = event?.repeats && !event.repeat // one day of a series in her Google Calendar

  const [title, setTitle] = useState(event?.title ?? '')
  const [chosen, setDate] = useState(event ? toDateInput(event.start) : null) // until she picks a day, it follows the calendar
  const date = chosen ?? toDateInput(day)
  const [repeat, setRepeat] = useState(event?.repeat ?? '')
  const [from, setFrom] = useState(timed ? toTimeInput(event.start) : `${pad(start.getHours())}:00`)
  const [to, setTo] = useState(timed ? toTimeInput(event.end) : `${pad(start.getHours() + 1)}:00`)
  const [allDay, setAllDay] = useState(Boolean(event?.allDay))
  const [source, setSource] = useState(event?.source ?? sources[0]?.id)
  const [location, setLocation] = useState(event?.location ?? '')
  const [error, setError] = useState('')
  const formRef = useRef(null)

  // On phones the form sits below the calendar: bring it into view
  useEffect(() => {
    formRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }, [])

  const submit = (e) => {
    e.preventDefault()
    if (!title.trim() || !date) return
    const s = fromInputs(date, allDay ? '00:00' : from)
    const end = addDays(allDay ? s : fromInputs(date, to), event && allDay === Boolean(event.allDay) ? spanOf(event) : 0)
    if (!allDay && end <= s) {
      setError('End time must be after the start time.')
      return
    }
    onSave({ title: title.trim(), source, start: s, end, allDay, location: location.trim() || undefined, ...(repeat ? { repeat } : {}) })
    onClose()
  }

  return (
    <form ref={formRef} onSubmit={submit} onKeyDown={(e) => e.key === 'Escape' && onClose()} className="grid grid-cols-2 gap-2">
      <p className="col-span-2 text-sm font-medium text-tone-400">{event ? 'Edit event' : 'New event'}</p>
      <input
        autoFocus
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        placeholder="Title"
        aria-label="Event title"
        maxLength={140}
        className={`${inputClass} col-span-2`}
      />
      <input type="date" value={date} onChange={(e) => setDate(e.target.value)} aria-label="Date" className={`${inputClass} col-span-2`} />
      {!allDay && (
        <>
          <input type="time" value={from} onChange={(e) => (setFrom(e.target.value), setError(''))} aria-label="Starts" className={inputClass} />
          <input type="time" value={to} onChange={(e) => (setTo(e.target.value), setError(''))} aria-label="Ends" className={inputClass} />
        </>
      )}
      <label className="col-span-2 flex items-center gap-2 text-sm text-tone-300">
        <input type="checkbox" checked={allDay} onChange={(e) => setAllDay(e.target.checked)} className="h-4 w-4 accent-cyan-400" />
        All day
      </label>
      {!oneDay && (
        <select value={repeat} onChange={(e) => setRepeat(e.target.value)} aria-label="Repeat" className={`${inputClass} col-span-2`}>
          {REPEAT_OPTIONS.map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      )}
      <select value={source} onChange={(e) => setSource(e.target.value)} aria-label="Calendar" className={`${inputClass} col-span-2`}>
        {sources.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
      </select>
      <input
        value={location}
        onChange={(e) => setLocation(e.target.value)}
        placeholder="Location (optional)"
        aria-label="Location"
        maxLength={140}
        className={`${inputClass} col-span-2`}
      />
      {event?.repeats && <p className="col-span-2 text-sm text-tone-400">{oneDay ? 'It repeats: only this day changes.' : 'It repeats: every time it comes changes.'}</p>}
      {event?.guests?.length > 0 && <p className="col-span-2 text-sm text-tone-400">Google tells its guests about the change.</p>}
      {error && <p role="alert" className="col-span-2 text-sm text-danger">{error}</p>}
      <div className="col-span-2 flex gap-2">
        <button type="submit" disabled={!title.trim()} className={`${primaryBtn} flex-1`}>
          {event ? 'Save' : 'Add event'}
        </button>
        <button type="button" onClick={onClose} className={ghostBtn}>
          Cancel
        </button>
      </div>
    </form>
  )
}
