import { CheckIcon } from '../Icons.jsx'
import { SOURCE_STYLES } from './sourceStyles.js'

// Calendar categories: tap to show or hide their events
export default function SourceList({ sources, visible, onToggle, counts }) {
  return (
    <div>
      <p className="mb-3 text-sm font-medium text-tone-400">Calendars</p>

      <ul className="space-y-1">
        {sources.map((s) => {
          const on = visible.has(s.id)
          const style = SOURCE_STYLES[s.color]
          return (
            <li key={s.id}>
              <button
                type="button"
                role="checkbox"
                data-press="soft"
                aria-checked={on}
                onClick={() => onToggle(s.id)}
                className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left transition-ui hover:bg-fg/[0.04]"
              >
                <span
                  className={`flex h-4 w-4 shrink-0 items-center justify-center rounded text-white transition-ui ${
                    on ? style.dot : `bg-transparent ring-1 ring-inset ${style.ring}`
                  }`}
                >
                  {on && <CheckIcon width={11} height={11} strokeWidth={3} />}
                </span>
                <span className={`min-w-0 flex-1 truncate text-[15px] font-medium ${on ? 'text-tone-100' : 'text-tone-500'}`}>
                  {s.name}
                </span>
                <span className="tabular-nums text-xs text-tone-500">{counts[s.id] ?? 0}</span>
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
