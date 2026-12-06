// Shared classes for the small add forms on the dashboard.
// text-base on phones stops iOS Safari from zooming into the field.
export const inputClass =
  'w-full rounded-lg border border-fg/10 bg-fg/[0.04] px-3 py-2 text-base text-fg placeholder:text-tone-600 outline-none focus:border-cyan-400/60 sm:text-[15px] [color-scheme:light_dark]'

export const primaryBtn =
  'rounded-lg bg-cyan-400 px-3.5 py-2 text-sm font-semibold text-ink-950 shadow-[0_0_20px_rgba(34,211,238,0.3)] transition-ui hover:brightness-110 disabled:opacity-50'

export const ghostBtn =
  'rounded-lg border border-fg/10 bg-fg/[0.04] px-3.5 py-2 text-sm font-semibold text-tone-200 transition-ui hover:bg-fg/[0.08]'

export const addLink = 'flex items-center gap-1.5 text-[15px] font-medium text-accent hover:text-accent-strong'

export const deleteBtn =
  'flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-tone-500 transition-ui hover:bg-rose-500/10 hover:text-danger'
