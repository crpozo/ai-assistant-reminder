import { useEffect, useRef } from 'react'
import { formatHour, formatTime, formatWeekday, isSameDay, minutesOfDay } from '../../lib/date.js'
import { SOURCE_STYLES } from './sourceStyles.js'

const HOUR_START = 7
const HOUR_END = 22
const HOUR_H = 60 // px per hour
const hours = Array.from({ length: HOUR_END - HOUR_START }, (_, i) => HOUR_START + i)

// Place overlapping events side by side: returns [{ event, col, cols }]
function layoutDay(events) {
  const out = []
  let cluster = []
  let columns = []
  let clusterEnd = 0

  const flush = () => {
    cluster.forEach((item) => (item.cols = columns.length))
    out.push(...cluster)
    cluster = []
    columns = []
  }

  for (const event of events) {
    if (cluster.length && event.start >= clusterEnd) flush()
    let col = columns.findIndex((end) => end <= event.start)
    if (col === -1) {
      col = columns.length
      columns.push(event.end)
    } else {
      columns[col] = event.end
    }
    cluster.push({ event, col, cols: 1 })
    clusterEnd = Math.max(clusterEnd, +event.end)
  }
  flush()
  return out
}

const topFor = (date) => ((minutesOfDay(date) - HOUR_START * 60) / 60) * HOUR_H

export default function TimeGrid({ days, events, sources, selectedId, onSelect, now }) {
  const scrollRef = useRef(null)
  const colsClass = days.length === 1 ? 'grid-cols-1' : 'grid-cols-7'

  // Start scrolled to roughly one hour before the current time
  useEffect(() => {
    const target = Math.max(0, (now.getHours() - 1 - HOUR_START) * HOUR_H)
    if (scrollRef.current) scrollRef.current.scrollTop = target
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [days.length])

  const forDay = (day) => events.filter((e) => isSameDay(e.start, day))
  const hasAllDay = days.some((d) => forDay(d).some((e) => e.allDay))

  return (
    <div className="overflow-hidden rounded-xl border border-fg/[0.06]">
      {/* Day headers */}
      <div className="flex border-b border-fg/[0.06] bg-sunken">
        <div className="w-16 shrink-0" />
        <div className={`grid flex-1 ${colsClass}`}>
          {days.map((d) => {
            const today = isSameDay(d, now)
            return (
              <div key={+d} className="flex flex-col items-center gap-1 border-l border-fg/[0.06] py-2">
                <span className="tabular-nums text-xs text-tone-500">{formatWeekday(d)}</span>
                <span
                  className={`flex h-7 w-7 items-center justify-center rounded-full text-[15px] font-semibold ${
                    today ? 'bg-cyan-400 text-ink-950' : 'text-tone-200'
                  }`}
                >
                  {d.getDate()}
                </span>
              </div>
            )
          })}
        </div>
      </div>

      {/* All-day row */}
      {hasAllDay && (
        <div className="flex border-b border-fg/[0.06]">
          <div className="flex w-16 shrink-0 items-center justify-end pr-2 tabular-nums text-[11px] text-tone-500">
            All day
          </div>
          <div className={`grid flex-1 ${colsClass}`}>
            {days.map((d) => (
              <div key={+d} className="min-h-8 space-y-1 border-l border-fg/[0.06] p-1">
                {forDay(d)
                  .filter((e) => e.allDay && sources[e.source])
                  .map((e) => (
                    <button
                      key={e.id}
                      type="button"
                      onClick={() => onSelect(e.id)}
                      className={`block w-full truncate rounded-md border-l-2 px-1.5 py-0.5 text-left text-[13px] font-medium text-fg ${
                        SOURCE_STYLES[sources[e.source].color].block
                      } ${selectedId === e.id ? 'ring-2 ring-cyan-400' : ''}`}
                    >
                      {e.title}
                    </button>
                  ))}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Timed grid */}
      <div ref={scrollRef} className="max-h-[480px] overflow-y-auto">
        <div className="relative flex" style={{ height: hours.length * HOUR_H }}>
          {/* Hour labels */}
          <div className="w-16 shrink-0">
            {hours.map((h) => (
              <div key={h} className="relative pr-2 text-right" style={{ height: HOUR_H }}>
                <span className="absolute -top-2 right-2 tabular-nums text-xs text-tone-500">
                  {h === HOUR_START ? '' : formatHour(h)}
                </span>
              </div>
            ))}
          </div>

          {/* Columns */}
          <div className={`relative grid flex-1 ${colsClass}`}>
            {/* Hour lines */}
            <div aria-hidden className="pointer-events-none absolute inset-0">
              {hours.map((h, i) => (
                <div key={h} className="absolute inset-x-0 border-t border-fg/[0.05]" style={{ top: i * HOUR_H }} />
              ))}
            </div>

            {days.map((d) => {
              const today = isSameDay(d, now)
              const timed = forDay(d).filter((e) => !e.allDay && sources[e.source])
              const nowTop = topFor(now)

              return (
                <div key={+d} className={`relative border-l border-fg/[0.06] ${today ? 'bg-cyan-400/[0.03]' : ''}`}>
                  {layoutDay(timed).map(({ event: e, col, cols }) => {
                    const top = Math.max(0, topFor(e.start))
                    const height = Math.max(22, topFor(e.end) - top - 2)
                    const short = height < 46
                    const style = SOURCE_STYLES[sources[e.source].color]
                    const past = e.end < now
                    return (
                      <button
                        key={e.id}
                        type="button"
                        onClick={() => onSelect(e.id)}
                        title={`${e.title} · ${formatTime(e.start)} – ${formatTime(e.end)}`}
                        className={`absolute overflow-hidden rounded-md border-l-2 px-1.5 py-1 text-left transition-ui ${style.block} ${
                          selectedId === e.id ? 'z-10 ring-2 ring-cyan-400' : ''
                        } ${past ? 'opacity-55' : ''}`}
                        style={{
                          top,
                          height,
                          left: `calc(${(col / cols) * 100}% + 2px)`,
                          width: `calc(${100 / cols}% - 4px)`,
                        }}
                      >
                        <span className={`block text-[13px] leading-tight font-semibold break-words text-fg ${short ? 'truncate' : 'line-clamp-2'}`}>
                          {e.title}
                        </span>
                        {!short && (
                          <span className="block truncate tabular-nums text-xs text-tone-400">
                            {formatTime(e.start)} – {formatTime(e.end)}
                          </span>
                        )}
                      </button>
                    )
                  })}

                  {/* Current time indicator */}
                  {today && nowTop >= 0 && nowTop <= hours.length * HOUR_H && (
                    <div aria-hidden className="pointer-events-none absolute inset-x-0 z-20" style={{ top: nowTop }}>
                      <div className="relative h-px bg-rose-500">
                        <span className="absolute -top-[3px] -left-[3px] h-[7px] w-[7px] rounded-full bg-rose-500" />
                      </div>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      </div>
    </div>
  )
}
