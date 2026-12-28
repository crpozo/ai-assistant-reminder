import { useMemo, useState } from 'react'
import { cardClass, CountPill, IconTile } from '../GlassCard.jsx'
import { CalendarIcon, ChevronLeftIcon, ChevronRightIcon, PlusIcon } from '../Icons.jsx'
import TimeGrid from './TimeGrid.jsx'
import MonthGrid from './MonthGrid.jsx'
import EventDetail from './EventDetail.jsx'
import SourceList from './SourceList.jsx'
import AddEventForm from './AddEventForm.jsx'
import useClock from '../../lib/useClock.js'
import { isReminderCopy } from '../../lib/editEvent.js'
import {
  addDays,
  addMonths,
  formatLongDate,
  formatMonth,
  formatWeekRange,
  isSameDay,
  startOfDay,
  startOfMonth,
  startOfWeek,
} from '../../lib/date.js'

const VIEWS = ['Day', 'Week', 'Month']

const navBtn =
  'flex h-8 w-8 items-center justify-center rounded-lg border border-fg/10 bg-fg/[0.03] text-tone-300 transition-ui hover:border-cyan-400/50 hover:text-fg'

export default function CalendarCard({ events, reminders, sources, onAdd, onUpdate, onDelete }) {
  const now = useClock()
  const [view, setView] = useState('Month') // the month shows every event at a glance, with nothing to scroll
  const [cursor, setCursor] = useState(() => startOfDay(new Date()))
  const [visible, setVisible] = useState(() => new Set(sources.map((s) => s.id)))
  const [selectedId, setSelectedId] = useState(null)
  const [form, setForm] = useState(null) // open on an event to change it, on {} for a new one

  // Only sources the user has switched on, keyed by id
  const activeSources = useMemo(
    () => Object.fromEntries(sources.filter((s) => visible.has(s.id)).map((s) => [s.id, s])),
    [sources, visible]
  )
  const sourceById = useMemo(() => Object.fromEntries(sources.map((s) => [s.id, s])), [sources])

  const counts = useMemo(() => {
    const weekStart = startOfWeek(now)
    const weekEnd = addDays(weekStart, 7)
    return events.reduce((acc, e) => {
      if (e.start >= weekStart && e.start < weekEnd) acc[e.source] = (acc[e.source] ?? 0) + 1
      return acc
    }, {})
  }, [events, now])

  const nextEvent = events.find((e) => !e.allDay && e.end > now && activeSources[e.source])
  const selected = events.find((e) => e.id === selectedId && activeSources[e.source]) ?? nextEvent
  const todayCount = events.filter((e) => isSameDay(e.start, now) && !e.allDay && activeSources[e.source]).length

  const days =
    view === 'Day' ? [cursor] : Array.from({ length: 7 }, (_, i) => addDays(startOfWeek(cursor), i))

  const label =
    view === 'Day' ? formatLongDate(cursor) : view === 'Week' ? formatWeekRange(startOfWeek(cursor)) : formatMonth(cursor)

  const move = (dir) =>
    setCursor((c) => (view === 'Month' ? addMonths(c, dir) : addDays(c, view === 'Week' ? dir * 7 : dir)))

  const toggleSource = (id) =>
    setVisible((prev) => {
      const next = new Set(prev)
      next.has(id) ? next.delete(id) : next.add(id)
      return next
    })

  // A new event goes on what is on screen: today when it is there, otherwise the first day of that month or week
  const newDay = view === 'Day' ? cursor : (view === 'Week' ? days.some((d) => isSameDay(d, now)) : cursor.getMonth() === now.getMonth() && cursor.getFullYear() === now.getFullYear()) ? startOfDay(now) : view === 'Week' ? days[0] : startOfMonth(cursor)

  const openDay = (day) => {
    setCursor(startOfDay(day))
    setView('Day')
  }

  return (
    <section className={`${cardClass} flex flex-col`}>
      {/* Header */}
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-fg/[0.06] px-5 py-4">
        <div className="flex items-center gap-3">
          <IconTile>
            <CalendarIcon width={16} height={16} />
          </IconTile>
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold text-fg">
              Calendar <CountPill>{todayCount}</CountPill>
            </h2>
            <p className="text-sm text-tone-500">{label}</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setForm({})}
            className="flex h-8 items-center gap-1.5 rounded-lg bg-cyan-400 px-3 text-sm font-semibold text-ink-950 shadow-[0_0_20px_rgba(34,211,238,0.3)] hover:brightness-110"
          >
            <PlusIcon width={14} height={14} />
            Add event
          </button>
          <div className="flex items-center gap-1">
            <button type="button" onClick={() => move(-1)} aria-label="Previous" className={navBtn}>
              <ChevronLeftIcon width={16} height={16} />
            </button>
            <button
              type="button"
              onClick={() => setCursor(startOfDay(new Date()))}
              className="h-8 rounded-lg border border-fg/10 bg-fg/[0.03] px-3 text-sm font-medium text-tone-200 hover:border-cyan-400/50"
            >
              Today
            </button>
            <button type="button" onClick={() => move(1)} aria-label="Next" className={navBtn}>
              <ChevronRightIcon width={16} height={16} />
            </button>
          </div>

          <div role="tablist" aria-label="Calendar view" className="flex gap-1 rounded-lg border border-fg/[0.06] bg-sunken p-1">
            {VIEWS.map((v) => (
              <button
                key={v}
                role="tab"
                type="button"
                aria-selected={view === v}
                onClick={() => setView(v)}
                className={`rounded-md px-2.5 py-1 text-sm font-medium transition-ui ${
                  view === v ? 'bg-cyan-400 text-ink-950' : 'text-tone-400 hover:text-fg'
                }`}
              >
                {v}
              </button>
            ))}
          </div>
        </div>
      </header>

      {/* Body */}
      <div className="grid gap-5 p-4 sm:p-5 xl:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="min-w-0">
          {view === 'Month' ? (
            <MonthGrid
              cursor={cursor}
              events={events}
              sources={activeSources}
              selectedId={selected?.id}
              onSelect={setSelectedId}
              onOpenDay={openDay}
              now={now}
            />
          ) : (
            <TimeGrid
              days={days}
              events={events}
              sources={activeSources}
              selectedId={selected?.id}
              onSelect={setSelectedId}
              now={now}
            />
          )}
        </div>

        <aside className="grid gap-6 md:grid-cols-2 xl:grid-cols-1 xl:content-start">
          <div className="rounded-xl border border-fg/[0.06] bg-sunken p-4">
            {form ? (
              <AddEventForm
                key={form.id}
                day={newDay}
                event={form.id ? form : undefined}
                sources={sources}
                onSave={(e) => {
                  form.id ? onUpdate(form, e) : onAdd(e)
                  setVisible((v) => new Set(v).add(e.source))
                  setCursor(startOfDay(e.start))
                }}
                onClose={() => setForm(null)}
              />
            ) : (
              <EventDetail
                event={selected}
                source={selected ? sourceById[selected.source] : null}
                now={now}
                isNext={selected?.id === nextEvent?.id}
                empty={events.length === 0}
                reminder={selected && isReminderCopy(selected, reminders)}
                onEdit={() => setForm(selected)}
                onDelete={(id) => {
                  onDelete(id)
                  setSelectedId(null)
                }}
              />
            )}
          </div>
          <SourceList sources={sources} visible={visible} onToggle={toggleSource} counts={counts} />
        </aside>
      </div>
    </section>
  )
}
