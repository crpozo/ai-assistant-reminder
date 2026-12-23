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

// Reminders that repeat: every day, Monday to Friday, every week on the weekday of their date, every month on its day
// (months that have it) or every year
export const REPEATS = ['daily', 'weekdays', 'weekly', 'monthly', 'yearly']
/** To choose from, in a form. */
export const REPEAT_OPTIONS = [['', 'Doesn’t repeat'], ['daily', 'Every day'], ['weekdays', 'Monday to Friday'], ['weekly', 'Every week'], ['monthly', 'Every month'], ['yearly', 'Every year']]
export const isRepeat = (repeat) => REPEATS.includes(repeat)

/** "Every day", "Monday to Friday", "Every Friday" ('' when it doesn't repeat). */
export function repeatLabel(repeat, date) {
  if (repeat === 'daily') return 'Every day'
  if (repeat === 'weekdays') return 'Monday to Friday'
  if (repeat === 'weekly') return `Every ${fmt({ weekday: 'long' }).format(fromInputs(date))}`
  if (repeat === 'monthly') return `Every month on day ${fromInputs(date).getDate()}`
  if (repeat === 'yearly') return `Every ${fmt({ month: 'long', day: 'numeric' }).format(fromInputs(date))}`
  return ''
}

const onRepeatDay = (repeat, d) => repeat !== 'weekdays' || (d.getDay() >= 1 && d.getDay() <= 5)

/** The day ("YYYY-MM-DD") a repeating reminder comes next, after `after` (its own day while that is still ahead). */
export function nextRepeat(r, after = new Date()) {
  let at = fromInputs(r.date, r.time)
  if (r.repeat === 'monthly' || r.repeat === 'yearly') {
    const first = at
    for (let n = 1; n < 1200 && (at <= after || at.getDate() !== first.getDate()); n++)
      at = new Date(first.getFullYear(), first.getMonth() + n * (r.repeat === 'yearly' ? 12 : 1), first.getDate(), first.getHours(), first.getMinutes())
    return toDateInput(at)
  }
  const step = r.repeat === 'weekly' ? 7 : 1
  for (let n = 0; n < 4000 && (at <= after || !onRepeatDay(r.repeat, at)); n++) at = addDays(at, step)
  return toDateInput(at)
}

/** Whether a repeating reminder comes on that day ("YYYY-MM-DD"), from its own day on. */
export function repeatsOn(r, day) {
  if (!isRepeat(r.repeat) || day < r.date) return false
  const d = fromInputs(day)
  if (r.repeat === 'weekly') return d.getDay() === fromInputs(r.date).getDay()
  if (r.repeat === 'monthly') return day.slice(8) === r.date.slice(8)
  if (r.repeat === 'yearly') return day.slice(5) === r.date.slice(5)
  return onRepeatDay(r.repeat, d)
}
