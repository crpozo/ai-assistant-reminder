// Small date helpers (no external dependency).

export const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate())

export const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, d.getHours(), d.getMinutes())

export const addMonths = (d, n) => new Date(d.getFullYear(), d.getMonth() + n, 1)

export const startOfMonth = (d) => new Date(d.getFullYear(), d.getMonth(), 1)

// Weeks start on Monday
export function startOfWeek(d) {
  const day = (d.getDay() + 6) % 7
  return startOfDay(addDays(d, -day))
}

export const isSameDay = (a, b) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()

export const minutesOfDay = (d) => d.getHours() * 60 + d.getMinutes()

const fmt = (opts) => new Intl.DateTimeFormat('en-US', opts)
const timeFmt = fmt({ hour: 'numeric', minute: '2-digit' })

export const formatTime = (d) => timeFmt.format(d)
export const formatHour = (h) => fmt({ hour: 'numeric' }).format(new Date(2000, 0, 1, h))
export const formatWeekday = (d) => fmt({ weekday: 'short' }).format(d)
export const formatLongDate = (d) => fmt({ weekday: 'long', month: 'long', day: 'numeric' }).format(d)
export const formatMonth = (d) => fmt({ month: 'long', year: 'numeric' }).format(d)

export function formatWeekRange(start) {
  const end = addDays(start, 6)
  const sameMonth = start.getMonth() === end.getMonth()
  const a = fmt({ month: 'short', day: 'numeric' }).format(start)
  const b = fmt(sameMonth ? { day: 'numeric' } : { month: 'short', day: 'numeric' }).format(end)
  return `${a} – ${b}, ${end.getFullYear()}`
}

export function formatRelative(target, now = new Date()) {
  const mins = Math.round((target - now) / 60000)
  if (mins <= 0) return 'Now'
  if (mins < 60) return `In ${mins}m`
  if (isSameDay(target, now)) return `At ${formatTime(target)}`
  return formatLongDate(target)
}

const pad = (n) => String(n).padStart(2, '0')

// "YYYY-MM-DD" in local time (the format of <input type="date">)
export const toDateInput = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`

// "HH:MM" in local time (the format of <input type="time">)
export const toTimeInput = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`

// Local Date from "YYYY-MM-DD" and optional "HH:MM"
export function fromInputs(date, time = '00:00') {
  const [y, m, d] = date.split('-').map(Number)
  const [h, min] = time.split(':').map(Number)
  return new Date(y, m - 1, d, h || 0, min || 0)
}

// "Today", "Tomorrow", "Yesterday" or "Dec 8" for a "YYYY-MM-DD" day
export function formatDay(date, now = new Date()) {
  if (!date) return ''
  const day = fromInputs(date)
  const diff = Math.round((day - startOfDay(now)) / 86_400_000)
  if (diff === 0) return 'Today'
  if (diff === 1) return 'Tomorrow'
  if (diff === -1) return 'Yesterday'
  return fmt({ month: 'short', day: 'numeric' }).format(day)
}
