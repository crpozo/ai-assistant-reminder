import Ionicons from '@expo/vector-icons/Ionicons'
import { useState } from 'react'
import { Alert, Linking, Pressable, Text, View } from 'react-native'
import { calendarCategories } from '../../src/lib/categories.js'
import {
  addDays, addMonths, formatDay, formatLongDate, formatMonth, formatTime, fromInputs, isRepeat, isSameDay, REPEAT_OPTIONS, repeatLabel, repeatsOn, startOfDay, startOfMonth, startOfWeek, toDateInput, toTimeInput,
} from '../../src/lib/date.js'
import { isReminderCopy, spanOf } from '../../src/lib/editEvent.js'
import useClock from '../../src/lib/useClock.js'
import { Button, Card, Choice, Empty, Field, Heading, IconButton, Note, Screen, Sheet, useDelete, When } from './ui.js'
import { styles, useColors } from './theme.js'

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const HOUR = 60 * 60_000

/** A new event on `day`, the one she is looking at, or changing `e`. */
function EditEvent({ day, e, onSave, onClose }) {
  const color = useColors()
  const [title, setTitle] = useState(e?.title ?? '')
  const [allDay, setAllDay] = useState(Boolean(e?.allDay))
  const [start, setStart] = useState(() => {
    if (e && !e.allDay) return e.start
    const at = new Date(day)
    at.setHours(Math.min(new Date().getHours() + 1, 22), 0, 0, 0)
    return at
  })
  const [end, setEnd] = useState(() => (e && !e.allDay ? e.end : new Date(start.getTime() + HOUR)))
  const [repeat, setRepeat] = useState(e?.repeat ?? '')
  const [source, setSource] = useState(e?.source ?? 'work')
  const [location, setLocation] = useState(e?.location ?? '')
  const oneDay = e?.repeats && !e.repeat // one day of a series in her Google Calendar
  const over = spanOf({ start, end }) // 1: it goes past midnight
  const at = (d, time) => fromInputs(toDateInput(d), toTimeInput(time))
  const setDay = (d) => {
    setStart(at(d, start))
    setEnd(addDays(at(d, end), over))
  }
  // Moving the start keeps how long it lasts (within its day, unless it already went past it)
  const setFrom = (d) => {
    const from = at(start, d)
    const to = new Date(from.getTime() + Math.max(end - start, 0))
    setStart(from)
    setEnd(over || isSameDay(from, to) ? to : fromInputs(toDateInput(from), '23:59'))
  }
  const wrong = !allDay && end <= start
  const past = !repeat && startOfDay(start) < startOfDay(new Date())
  const save = () => {
    const from = allDay ? startOfDay(start) : start
    onSave({ title: title.trim(), source, start: from, end: allDay ? addDays(from, e?.allDay ? spanOf(e) : 0) : end, allDay, location: location.trim() || undefined, ...(repeat ? { repeat } : {}) })
    onClose()
  }
  return (
    <Sheet open title={e ? 'Edit event' : 'New event'} saveLabel={e ? 'Save' : 'Add'} onClose={onClose} onSave={save} canSave={Boolean(title.trim()) && !wrong} changed={title.trim() !== (e?.title ?? '') || location.trim() !== (e?.location ?? '')}>
      <Field label="Title" value={title} onChangeText={setTitle} autoFocus={!e} maxLength={140} returnKeyType="done" />
      <When label="Day" mode="date" value={start} text={`${formatDay(toDateInput(start))}, ${start.getFullYear()}`} onChange={setDay} />
      {past && <Note>This day has already passed. It is saved as a record.</Note>}
      <Choice label="Time" options={[[false, 'At a time'], [true, 'All day']]} value={allDay} onChange={setAllDay} />
      {!allDay && <When label="Starts" mode="time" value={start} text={formatTime(start)} onChange={setFrom} />}
      {!allDay && <When label="Ends" mode="time" value={end} text={formatTime(end)} onChange={(d) => setEnd(addDays(at(start, d), over))} />}
      {wrong && <Note style={{ color: color.danger }}>It must end after it starts.</Note>}
      {!oneDay && <Choice label="Repeat" options={REPEAT_OPTIONS} value={repeat} onChange={setRepeat} />}
      {repeat ? <Note>{repeatLabel(repeat, toDateInput(start))}</Note> : null}
      {e?.repeats && <Note>{oneDay ? 'It repeats: only this day changes.' : 'It repeats: every time it comes changes.'}</Note>}
      {e?.guests?.length > 0 && <Note>Google tells its guests about the change.</Note>}
      <Choice label="Calendar" options={calendarCategories.map((c) => [c.id, c.name])} value={source} onChange={setSource} />
      <Field label="Location (optional)" value={location} onChangeText={setLocation} maxLength={140} returnKeyType="done" />
    </Sheet>
  )
}

export default function CalendarScreen({ data }) {
  const s = useStyles()
  const color = useColors()
  const now = useClock()
  const [day, setDay] = useState(() => startOfDay(new Date())) // always inside the month on screen
  const [form, setForm] = useState(null) // open on an event to change it, on {} for a new one
  const { gone, deleted, del } = useDelete(data.removeEvent)
  const series = (id) => String(id).split('@')[0]
  const events = data.events.filter((e) => !gone || series(e.id) !== series(gone))
  // (one that is also on her Google Calendar is already among the events)
  const reminders = data.reminders.filter((r) => !(r.eventId && data.google.profile?.calendar))
  const comes = (r, iso) => (isRepeat(r.repeat) ? repeatsOn(r, iso) : r.date === iso)

  const first = startOfWeek(startOfMonth(day))
  const weeks = [4, 5].find((n) => addDays(first, n * 7).getMonth() !== day.getMonth()) ?? 6
  const days = Array.from({ length: weeks * 7 }, (_, i) => addDays(first, i))
  const busy = new Set(events.map((e) => toDateInput(e.start)))
  const go = (n) => {
    const month = addMonths(day, n)
    setDay(month.getMonth() === now.getMonth() && month.getFullYear() === now.getFullYear() ? startOfDay(now) : month)
  }
  const iso = toDateInput(day)
  const list = [
    ...events.filter((e) => isSameDay(e.start, day)).map((e) => ({ key: e.id, e, at: e.allDay ? 0 : e.start.getTime() })),
    ...reminders.filter((r) => comes(r, iso)).map((r) => ({ key: r.id, r, at: fromInputs(iso, r.time).getTime() })),
  ].sort((a, b) => a.at - b.at)
  const remove = (e) =>
    e.repeats
      ? Alert.alert('Delete every time it repeats?', `“${e.title}” repeats. All of them are deleted.`, [{ text: 'Cancel', style: 'cancel' }, { text: 'Delete all', style: 'destructive', onPress: () => del(e.id, e.title) }], { cancelable: true })
      : del(e.id, e.title)

  const edit = (e) => (isReminderCopy(e, data.reminders) ? Alert.alert('This is a reminder', 'Change it in the Reminders tab.') : setForm(e))

  return (
    <Screen title="Calendar" addLabel="Add event" deleted={deleted} onAdd={() => setForm({})}>
      <View style={s.bar}>
        <Text accessibilityRole="header" style={s.month}>{formatMonth(day)}</Text>
        <IconButton icon="chevron-back" label="Previous month" onPress={() => go(-1)} />
        <Button label="Today" onPress={() => setDay(startOfDay(now))} />
        <IconButton icon="chevron-forward" label="Next month" onPress={() => go(1)} />
      </View>
      <View>
        <View style={s.week}>{WEEKDAYS.map((d) => <Text key={d} maxFontSizeMultiplier={1.2} style={s.weekday}>{d}</Text>)}</View>
        {Array.from({ length: weeks }, (_, w) => (
          <View key={w} style={s.week}>
            {days.slice(w * 7, w * 7 + 7).map((d) => {
              const on = isSameDay(d, day)
              const other = d.getMonth() !== day.getMonth()
              const dIso = toDateInput(d)
              const some = busy.has(dIso) || reminders.some((r) => comes(r, dIso))
              return (
                <Pressable key={dIso} accessibilityRole="button" accessibilityLabel={`${formatLongDate(d)}${some ? ', has something' : ''}`} accessibilityState={{ selected: on }} onPress={() => setDay(d)} style={s.cell}>
                  <View style={[s.number, on && s.chosen]}>
                    <Text maxFontSizeMultiplier={1.3} style={[s.digit, other && s.other, isSameDay(d, now) && s.today, on && s.chosenDigit]}>{d.getDate()}</Text>
                  </View>
                  <View style={[s.dot, some && { backgroundColor: color.accent }]} />
                </Pressable>
              )
            })}
          </View>
        ))}
      </View>
      <Heading>{formatLongDate(day)}</Heading>
      {!list.length && <Empty>Nothing on this day. Tap Add, or ask Pamina.</Empty>}
      {list.map(({ key, e, r }) => {
        const lines = e
          ? [e.location, calendarCategories.find((c) => c.id === e.source)?.name, e.repeat ? repeatLabel(e.repeat, toDateInput(e.start)) : e.repeats && 'Repeats', e.guests?.length && `Guests: ${e.guests.join(', ')}`].filter(Boolean)
          : ['Reminder', isRepeat(r.repeat) && repeatLabel(r.repeat, r.date)].filter(Boolean)
        return (
          <Card key={key} style={s.row}>
            <View style={s.body}>
              <Pressable disabled={!e} accessibilityRole={e ? 'button' : undefined} accessibilityLabel={e && `Edit ${e.title}`} onPress={() => edit(e)} style={s.open}>
                <Text style={s.time}>{r ? formatTime(fromInputs(iso, r.time)) : e.allDay ? 'All day' : `${formatTime(e.start)}\n${formatTime(e.end)}`}</Text>
                <View style={s.what}>
                  <Text style={s.title}>{(e ?? r).title}</Text>
                  <Note>{lines.join(' · ')}</Note>
                </View>
              </Pressable>
              {typeof e?.meet === 'string' && <Text accessibilityRole="link" onPress={() => Linking.openURL(e.meet)} style={s.link}>Join with Google Meet</Text>}
            </View>
            {e ? <IconButton icon="close" label={`Delete ${e.title}`} onPress={() => remove(e)} /> : <Ionicons name="notifications-outline" size={18} color={color.muted} style={s.bell} />}
          </Card>
        )
      })}
      {form && (
        <EditEvent
          day={day}
          e={form.id ? form : undefined}
          onSave={(e) => {
            if (form.id) Promise.resolve(data.updateEvent(form, e)).then((problem) => problem && Alert.alert('Not changed', problem))
            else data.addEvent(e)
            setDay(startOfDay(e.start))
          }}
          onClose={() => setForm(null)}
        />
      )}
    </Screen>
  )
}

const useStyles = styles((color) => ({
  bar: { flexDirection: 'row', alignItems: 'center' },
  month: { flex: 1, color: color.text, fontSize: 18, fontWeight: '600' },
  week: { flexDirection: 'row' },
  weekday: { flex: 1, textAlign: 'center', color: color.muted, fontSize: 12, paddingVertical: 6 },
  cell: { flex: 1, alignItems: 'center', minHeight: 46, paddingTop: 2 },
  number: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  chosen: { backgroundColor: color.accent },
  digit: { color: color.text, fontSize: 16, fontVariant: ['tabular-nums'] },
  other: { color: color.muted, opacity: 0.55 },
  today: { color: color.accent, fontWeight: '700' },
  chosenDigit: { color: color.onAccent, fontWeight: '700', opacity: 1 },
  dot: { width: 5, height: 5, borderRadius: 3, marginTop: 2 },
  row: { flexDirection: 'row', alignItems: 'center', padding: 0, paddingRight: 4 },
  body: { flex: 1 },
  open: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14 },
  time: { minWidth: 72, color: color.accent, fontSize: 15, fontWeight: '600', lineHeight: 21, fontVariant: ['tabular-nums'] },
  what: { flex: 1, gap: 2 },
  title: { color: color.text, fontSize: 17, fontWeight: '500' },
  link: { color: color.accent, fontSize: 15, fontWeight: '600', textDecorationLine: 'underline', paddingTop: 0, paddingBottom: 14, marginLeft: 98 },
  bell: { marginRight: 13 },
}))
