import { formatLongDate, formatRelative, formatTime, repeatLabel, toDateInput } from '../../lib/date.js'
import { ghostBtn } from '../forms.js'
import { MapPinIcon } from '../Icons.jsx'
import { SOURCE_STYLES } from './sourceStyles.js'

export default function EventDetail({ event, source, now, isNext, empty, reminder, onEdit, onDelete }) {
  if (!event) {
    return (
      <p className="py-6 text-center text-[15px] text-tone-500">
        {empty ? 'No events yet. Tap “Add event” to create one.' : 'Select an event to see its details.'}
      </p>
    )
  }

  const style = SOURCE_STYLES[source?.color] ?? SOURCE_STYLES.sky
  const live = !event.allDay && event.start <= now && event.end > now

  return (
    <div>
      <p className="text-sm font-medium text-tone-400">
        {live ? 'Happening now' : isNext ? 'Up next' : 'Selected event'}
        {!event.allDay && event.start > now && <span className="text-accent"> · {formatRelative(event.start, now)}</span>}
      </p>

      <h3 className="mt-2 text-lg leading-snug font-semibold text-fg">{event.title}</h3>

      <p className="mt-1 text-[15px] text-tone-400">
        {formatLongDate(event.start)}
        <br />
        {event.allDay ? 'All day' : `${formatTime(event.start)} – ${formatTime(event.end)}`}
      </p>

      <ul className="mt-4 space-y-2.5 text-[15px] text-tone-300">
        <li className="flex items-center gap-2.5">
          <span className={`h-2.5 w-2.5 rounded-full ${style.dot}`} />
          {source?.name ?? 'Calendar'}
        </li>
        {event.repeats && <li className="text-tone-400">{event.repeat ? repeatLabel(event.repeat, toDateInput(event.start)) : 'Repeats'}</li>}
        {event.location && (
          <li className="flex items-center gap-2.5">
            <MapPinIcon width={15} height={15} className="text-tone-500" />
            {event.location}
          </li>
        )}
        {event.guests?.length > 0 && <li className="break-words text-tone-400">Guests: {event.guests.join(', ')}</li>}
        {typeof event.meet === 'string' && (
          <li>
            <a href={event.meet} target="_blank" rel="noreferrer" className="font-semibold text-accent hover:underline">
              Join with Google Meet
            </a>
          </li>
        )}
      </ul>

      {reminder && <p className="mt-4 text-sm text-tone-400">This is a reminder. To change it, ask Pamina.</p>}

      <div className="mt-5 flex flex-wrap gap-2">
        {!reminder && (
          <button type="button" onClick={onEdit} className={ghostBtn}>
            Edit
          </button>
        )}
        <button
          type="button"
          onClick={() => onDelete(event.id)}
          className="rounded-lg border border-fg/10 bg-fg/[0.04] px-3 py-2 text-sm font-semibold text-tone-300 transition-ui hover:border-rose-400/30 hover:bg-rose-500/10 hover:text-danger"
        >
          {event.repeats ? 'Delete every time it repeats' : 'Delete event'}
        </button>
      </div>
    </div>
  )
}
