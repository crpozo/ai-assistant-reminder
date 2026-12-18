import { useLayoutEffect, useRef, useState } from 'react'
import { addDays, formatTime, isSameDay, startOfMonth, startOfWeek } from '../../lib/date.js'
import { SOURCE_STYLES } from './sourceStyles.js'

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const LINE = 21 // px one event takes in a day's cell

export default function MonthGrid({ cursor, events, sources, selectedId, onSelect, onOpenDay, now }) {
  const first = startOfWeek(startOfMonth(cursor))
  // Only the weeks this month touches (five most months), so the whole month fits without scrolling
  const weeks = addDays(first, 35).getMonth() === cursor.getMonth() ? 6 : addDays(first, 28).getMonth() === cursor.getMonth() ? 5 : 4
  const days = Array.from({ length: weeks * 7 }, (_, i) => addDays(first, i))

  // The whole month fits the window: the grid is as tall as the room left under it, and each day shows as many
  // events as fit (then "+2 more")
  const grid = useRef(null)
  const [height, setHeight] = useState(null)
  useLayoutEffect(() => {
    const fit = () => {
      const el = grid.current
      if (!el || !el.offsetParent) return setHeight(null) // hidden on a phone (the list is shown instead)
      const top = el.getBoundingClientRect().top + window.scrollY
      setHeight(Math.max(weeks * 64, window.innerHeight - top - 44))
    }
    fit()
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [weeks])
  const MAX_PER_DAY = height ? Math.max(1, Math.floor((height / weeks - 40) / LINE)) : 4

  // On a phone the grid's cells are too narrow for a title: the month is a list of its days that have something
  const busy = days
    .filter((d) => d.getMonth() === cursor.getMonth())
    .map((d) => ({
      d,
      list: events
        .filter((e) => isSameDay(e.start, d) && sources[e.source])
        .sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.start - b.start),
    }))
    .filter((x) => x.list.length)

  return (
    <>
    <ul className="divide-y divide-fg/[0.06] overflow-hidden rounded-xl border border-fg/[0.06] sm:hidden">
      {busy.length === 0 && <li className="px-3 py-6 text-center text-sm text-tone-500">Nothing this month</li>}
      {busy.map(({ d, list }) => (
        <li key={+d} className="flex gap-3 px-3 py-2">
          <div className={`flex h-10 w-10 shrink-0 flex-col items-center justify-center rounded-lg text-xs leading-tight ${isSameDay(d, now) ? 'bg-cyan-400 font-semibold text-ink-950' : 'bg-sunken text-tone-300'}`}>
            <span>{WEEKDAYS[(d.getDay() + 6) % 7]}</span>
            <span className="text-sm font-semibold">{d.getDate()}</span>
          </div>
          <div className="min-w-0 flex-1 space-y-0.5">
            {list.map((e) => (
              <button
                key={e.id}
                type="button"
                onClick={() => onSelect(e.id)}
                className={`flex w-full items-center gap-2 rounded px-1 py-0.5 text-left text-sm text-tone-200 ${selectedId === e.id ? 'bg-fg/[0.08]' : ''}`}
              >
                <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${SOURCE_STYLES[sources[e.source].color].dot}`} />
                <span className="min-w-0 flex-1 truncate">{e.title}</span>
                <span className="shrink-0 tabular-nums text-tone-500">{e.allDay ? 'All day' : formatTime(e.start)}</span>
              </button>
            ))}
          </div>
        </li>
      ))}
    </ul>
    <div className="hidden overflow-hidden rounded-xl border border-fg/[0.06] sm:block">
      <div className="grid grid-cols-7 border-b border-fg/[0.06] bg-sunken">
        {WEEKDAYS.map((d) => (
          <div key={d} className="py-2 text-center tabular-nums text-xs text-tone-500">
            {d}
          </div>
        ))}
      </div>

      <div ref={grid} className="grid grid-cols-7" style={height ? { height, gridTemplateRows: `repeat(${weeks}, minmax(0, 1fr))` } : undefined}>
        {days.map((d, i) => {
          const inMonth = d.getMonth() === cursor.getMonth()
          const today = isSameDay(d, now)
          const dayEvents = events
            .filter((e) => isSameDay(e.start, d) && sources[e.source])
            .sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.start - b.start)
          // The last line is "+N more" when they don't all fit
          const shown = dayEvents.length > MAX_PER_DAY ? Math.max(0, MAX_PER_DAY - 1) : dayEvents.length
          const extra = dayEvents.length - shown

          return (
            <div
              key={+d}
              role="button"
              data-press="soft"
              tabIndex={0}
              onClick={() => onOpenDay(d)}
              onKeyDown={(e) => e.key === 'Enter' && onOpenDay(d)}
              aria-label={`Open ${d.toDateString()}`}
              className={`${height ? 'min-h-0 overflow-hidden' : 'min-h-28'} cursor-pointer p-1.5 transition-ui hover:bg-fg/[0.03] ${
                i % 7 ? 'border-l border-fg/[0.06]' : ''
              } ${i >= 7 ? 'border-t border-fg/[0.06]' : ''} ${inMonth ? '' : 'bg-sunken/60'}`}
            >
              <span
                className={`mb-1 flex h-6 w-6 items-center justify-center rounded-full text-sm font-semibold ${
                  today ? 'bg-cyan-400 text-ink-950' : inMonth ? 'text-tone-200' : 'text-tone-600'
                }`}
              >
                {d.getDate()}
              </span>
              <div className="space-y-0.5">
                {dayEvents.slice(0, shown).map((e) => (
                  <button
                    key={e.id}
                    type="button"
                    onClick={(ev) => {
                      ev.stopPropagation()
                      onSelect(e.id)
                    }}
                    className={`flex w-full items-center gap-1 truncate rounded px-1 py-0.5 text-left text-xs hover:bg-fg/[0.06] ${
                      selectedId === e.id ? 'bg-fg/[0.08]' : ''
                    } ${inMonth ? 'text-tone-300' : 'text-tone-500'}`}
                  >
                    <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${SOURCE_STYLES[sources[e.source].color].dot}`} />
                    <span className="min-w-0 flex-1 truncate">{e.title}</span>
                    {!e.allDay && <span className="hidden shrink-0 tabular-nums text-tone-500 lg:inline">{formatTime(e.start)}</span>}
                  </button>
                ))}
                {extra > 0 && <p className="px-1 text-xs font-medium text-accent">+{extra} more</p>}
              </div>
            </div>
          )
        })}
      </div>
    </div>
    </>
  )
}
