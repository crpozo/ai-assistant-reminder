export const cardClass =
  'rounded-2xl border border-fg/[0.07] bg-card shadow-card backdrop-blur-xl'

export function IconTile({ children }) {
  return (
    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-cyan-400/20 bg-cyan-400/10 text-accent">
      {children}
    </span>
  )
}

export function CountPill({ children }) {
  return (
    <span className="flex h-6 min-w-6 items-center justify-center rounded-full border border-fg/10 bg-fg/[0.04] px-1.5 tabular-nums text-[13px] text-accent">
      {children}
    </span>
  )
}

export default function GlassCard({ title, icon, count, action, children, footer, className = '' }) {
  return (
    <section className={`${cardClass} flex min-w-0 flex-col ${className}`}>
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-fg/[0.06] px-5 py-4">
        <h2 className="flex items-center gap-3 text-base font-semibold text-fg">
          <IconTile>{icon}</IconTile>
          {title}
          {count != null && <CountPill>{count}</CountPill>}
        </h2>
        {action}
      </header>
      <div className="flex-1 px-5 py-3">{children}</div>
      {footer && <footer className="border-t border-fg/[0.06] px-5 py-3">{footer}</footer>}
    </section>
  )
}
