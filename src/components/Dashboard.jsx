import StatCard from './StatCard.jsx'
import TaskList from './TaskList.jsx'
import ReminderList from './ReminderList.jsx'
import NameList from './NameList.jsx'
import CalendarCard from './calendar/CalendarCard.jsx'
import { calendarCategories } from '../data/categories.js'
import useClock, { formatDate } from '../lib/useClock.js'
import useUserData from '../lib/userData.js'
import { signInWithGoogle } from '../lib/google.js'
import { addDays, formatRelative, formatTime, fromInputs, isSameDay, toDateInput } from '../lib/date.js'

export default function Dashboard({ user }) {
  const now = useClock()
  const data = useUserData(user?.email)
  const { tasks, reminders, events, google } = data
  const today = toDateInput(now)

  const todays = events.filter((e) => !e.allDay && isSameDay(e.start, now))
  const nextMeeting = todays.find((e) => e.end > now)

  const open = tasks.filter((t) => !t.done)
  const done = tasks.length - open.length
  const urgent = open.filter((t) => t.priority === 'high').length
  const dueToday = open.filter((t) => t.due && t.due <= today)
  const overdue = dueToday.filter((t) => t.due < today).length

  const upcoming = reminders.filter((r) => fromInputs(r.date, r.time) >= now)
  const nextReminder = upcoming[0]
  // The card counts what is still ahead: today's while any are left, then tomorrow's, then everything coming up
  // (a reminder for tomorrow morning is not "1 today", and one that already went off no longer counts)
  const aheadOn = (day) => upcoming.filter((r) => r.date === day).length
  const tomorrow = toDateInput(addDays(now, 1))
  const reminderCount = aheadOn(today)
    ? { value: aheadOn(today), unit: 'today' }
    : aheadOn(tomorrow)
      ? { value: aheadOn(tomorrow), unit: 'tomorrow' }
      : { value: upcoming.length, unit: upcoming.length ? 'upcoming' : 'today' }

  const stats = [
    {
      id: 'meetings',
      label: 'Meetings today',
      icon: 'calendar',
      value: String(todays.length),
      highlight: nextMeeting
        ? { text: formatRelative(nextMeeting.start, now), tone: 'cyan' }
        : { text: todays.length ? 'All done' : 'Nothing scheduled', tone: 'slate' },
      footer: { text: nextMeeting ? nextMeeting.title : 'No more meetings today' },
    },
    {
      id: 'tasks',
      label: 'Open tasks',
      icon: 'clipboard',
      value: String(open.length),
      highlight: urgent ? { text: `${urgent} high priority`, tone: 'rose' } : { text: 'None urgent', tone: 'slate' },
      footer: { text: `${done} of ${tasks.length} done`, progress: tasks.length ? done / tasks.length : 0 },
    },
    {
      id: 'due',
      label: 'Due today',
      icon: 'clock',
      value: String(dueToday.length),
      highlight: overdue ? { text: `${overdue} overdue`, tone: 'rose' } : { text: 'On track', tone: 'slate' },
      footer: { text: dueToday[0]?.title ?? 'Nothing due today' },
    },
    {
      id: 'reminders',
      label: 'Reminders',
      icon: 'bell',
      value: String(reminderCount.value),
      unit: reminderCount.unit,
      highlight: nextReminder
        ? { text: formatRelative(fromInputs(nextReminder.date, nextReminder.time), now), tone: 'cyan' }
        : { text: 'None coming up', tone: 'slate' },
      footer: {
        text: nextReminder ? `${nextReminder.title} · ${formatTime(fromInputs(nextReminder.date, nextReminder.time))}` : 'Add one below',
      },
    },
  ]

  return (
    <section className="mx-auto flex max-w-[1600px] flex-col gap-6 px-4 py-6 sm:px-8 lg:py-8">
      {/* Header */}
      <header>
        <h1 className="text-2xl font-semibold tracking-tight text-fg sm:text-3xl">Today</h1>
        <p className="mt-1 text-base text-tone-400">{formatDate(now)}</p>
      </header>

      {/* Stats */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {stats.map((s) => (
          <StatCard key={s.id} {...s} />
        ))}
      </div>

      {/* Signed in with Google: her calendar is Google's and the rest is the same on every device; otherwise all of it lives in this browser only */}
      <p role="status" className="-mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-tone-400">
        {google.profile ? (
          <span>
            Google Calendar · {google.profile.email}
            {!google.loaded && !google.error && ' · loading…'}
          </span>
        ) : (
          <>
            <span>Everything is saved on this device only.</span>
            <button type="button" onClick={signInWithGoogle} className="font-semibold text-accent hover:underline">
              Sign in with Google to have it on your phone and your computer, with your Google Calendar
            </button>
          </>
        )}
        {google.error && <span className="text-danger">{google.error}</span>}
      </p>

      {/* Calendar */}
      <CalendarCard events={events} sources={calendarCategories} onAdd={data.addEvent} onDelete={data.removeEvent} />

      {/* Tasks + reminders */}
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] [&>*]:min-w-0">
        <TaskList
          tasks={tasks}
          onAdd={data.addTask}
          onToggle={(id) => data.updateTask(id, { done: !tasks.find((t) => t.id === id)?.done })}
          onRemove={data.removeTask}
        />
        <ReminderList reminders={reminders} onAdd={data.addReminder} onRemove={data.removeReminder} />
      </div>

      <NameList names={data.names} onAdd={data.addName} onRemove={data.removeName} myEmail={data.myEmail} onSetMyEmail={data.setMyEmail} myPhone={data.myPhone} onSetMyPhone={data.setMyPhone} />
    </section>
  )
}
