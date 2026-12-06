import { cardClass, IconTile } from './GlassCard.jsx'
import { BellIcon, CalendarIcon, ClipboardIcon, ClockIcon, MailIcon } from './Icons.jsx'

const ICONS = { calendar: CalendarIcon, clipboard: ClipboardIcon, mail: MailIcon, clock: ClockIcon, bell: BellIcon }

const TONE = {
  cyan: 'text-accent',
  rose: 'text-danger',
  slate: 'text-tone-400',
}

export default function StatCard({ label, icon, value, unit, highlight, footer }) {
  const Icon = ICONS[icon]

  return (
    <article className={`${cardClass} flex min-w-0 flex-col gap-3 p-4 sm:p-5`}>
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-medium text-tone-300 sm:text-[15px]">{label}</p>
        <IconTile>
          <Icon width={16} height={16} />
        </IconTile>
      </div>

      <div>
        <p className="text-4xl font-semibold tracking-tight text-fg tabular-nums sm:text-5xl">
          {value}
          {unit && <span className="ml-1 text-2xl text-tone-400 sm:text-3xl">{unit}</span>}
        </p>
        <p className={`mt-1 text-sm font-medium ${TONE[highlight.tone]}`}>{highlight.text}</p>
      </div>

      <div className="mt-auto flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5 border-t border-fg/[0.06] pt-3 text-sm text-tone-400">
        <span className="min-w-0">{footer.text}</span>
        {footer.badge && (
          <span className="shrink-0 rounded-full border border-cyan-400/25 bg-cyan-400/10 px-2.5 py-0.5 text-xs font-medium text-accent">
            {footer.badge}
          </span>
        )}
        {footer.note && <span className="shrink-0 text-xs font-medium text-accent">{footer.note}</span>}
        {footer.progress != null && (
          <span
            role="progressbar"
            aria-valuenow={Math.round(footer.progress * 100)}
            aria-valuemin={0}
            aria-valuemax={100}
            className="h-2 w-full overflow-hidden rounded-full bg-fg/10 sm:w-20"
          >
            <span
              className="block h-full rounded-full bg-gradient-to-r from-sky-500 to-cyan-400"
              style={{ width: `${footer.progress * 100}%` }}
            />
          </span>
        )}
      </div>
    </article>
  )
}
