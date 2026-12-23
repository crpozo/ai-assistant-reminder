import * as Notifications from 'expo-notifications'
import { useEffect, useState } from 'react'
import { AppState, Linking, Text, View } from 'react-native'
import { formatDay, formatTime, fromInputs, isRepeat, nextRepeat, repeatLabel, toDateInput, toTimeInput } from '../../src/lib/date.js'
import { allowNotifications } from '../../src/lib/push.native.js'
import useClock from '../../src/lib/useClock.js'
import { Button, Card, Choice, Empty, Field, Heading, IconButton, Note, Screen, Sheet, When } from './ui.js'
import { styles, useColors } from './theme.js'

const REPEAT = [['', 'Doesn’t repeat'], ['daily', 'Every day'], ['weekdays', 'Monday to Friday'], ['weekly', 'Every week']]
const nextHour = () => {
  const d = new Date()
  d.setHours(d.getHours() + 1, 0, 0, 0)
  return d
}

function AddReminder({ onAdd, onClose }) {
  const color = useColors()
  const [title, setTitle] = useState('')
  const [at, setAt] = useState(nextHour)
  const [repeat, setRepeat] = useState('')
  const [detail, setDetail] = useState('')
  const past = !repeat && at <= new Date()
  const setDay = (d) => setAt(fromInputs(toDateInput(d), toTimeInput(at)))
  const setTime = (d) => setAt(fromInputs(toDateInput(at), toTimeInput(d)))
  const save = () => {
    onAdd({ title: title.trim(), date: toDateInput(at), time: toTimeInput(at), detail: detail.trim(), ...(repeat ? { repeat } : {}) })
    onClose()
  }
  return (
    <Sheet open title="New reminder" onClose={onClose} onSave={save} canSave={Boolean(title.trim()) && !past}>
      <Field label="Remind me to" value={title} onChangeText={setTitle} autoFocus maxLength={140} returnKeyType="done" />
      <When label="Day" mode="date" value={at} text={formatDay(toDateInput(at))} onChange={setDay} />
      <When label="Time" mode="time" value={at} text={formatTime(at)} onChange={setTime} />
      {past && <Note style={{ color: color.danger }}>That time has already passed.</Note>}
      <Choice label="Repeat" options={REPEAT} value={repeat} onChange={setRepeat} />
      <Field label="Note (optional)" value={detail} onChangeText={setDetail} maxLength={200} returnKeyType="done" />
    </Sheet>
  )
}

function Reminder({ r, past, onRemove }) {
  const s = useStyles()
  const lines = [
    r.detail,
    isRepeat(r.repeat) && repeatLabel(r.repeat, r.date),
    r.email && `${r.push ? 'Notification' : 'Email'} to ${r.email}`,
  ].filter(Boolean)
  return (
    <Card style={s.row}>
      <View style={s.when}>
        <Text style={[s.time, past && s.old]}>{formatTime(r.at)}</Text>
        <Text style={s.day}>{formatDay(toDateInput(r.at))}</Text>
      </View>
      <View style={s.what}>
        <Text style={[s.title, past && s.old]}>{r.title}</Text>
        {lines.map((l) => <Note key={l}>{l}</Note>)}
      </View>
      <IconButton icon="close" label={`Delete ${r.title}`} onPress={() => onRemove(r.id)} />
    </Card>
  )
}

/** Whether this phone lets the app show notifications (null: not asked yet). Looked at again on coming back from Settings. */
function useAllowed() {
  const [allowed, setAllowed] = useState(null)
  useEffect(() => {
    const look = () => Notifications.getPermissionsAsync().then((p) => setAllowed(p.granted ? true : p.canAskAgain ? null : false)).catch(() => {})
    look()
    const sub = AppState.addEventListener('change', (state) => state === 'active' && look())
    return () => sub.remove()
  }, [])
  return [allowed, setAllowed]
}

export default function RemindersScreen({ data }) {
  const s = useStyles()
  const color = useColors()
  const now = useClock()
  const [adding, setAdding] = useState(false)
  const [allowed, setAllowed] = useAllowed()
  const all = data.reminders.map((r) => ({ ...r, at: fromInputs(isRepeat(r.repeat) ? nextRepeat(r, now) : r.date, r.time) }))
  const next = all.filter((r) => r.at > now).sort((a, b) => a.at - b.at)
  const past = all.filter((r) => !(r.at > now)).sort((a, b) => b.at - a.at)
  const add = (r) => {
    data.addReminder(r)
    if (allowed !== true) allowNotifications().then(setAllowed).catch(() => {})
  }

  return (
    <Screen title="Reminders" addLabel="Add reminder" onAdd={() => setAdding(true)}>
      {allowed === false && (
        <Card style={s.warning}>
          <Note style={{ color: color.soft }}>Notifications are off for Hey Reminders, so nothing will ring on this phone.</Note>
          <Button label="Open Settings" onPress={() => Linking.openSettings()} />
        </Card>
      )}
      {!all.length && <Empty>No reminders yet. Tap + to add one.</Empty>}
      {next.map((r) => <Reminder key={r.id} r={r} onRemove={data.removeReminder} />)}
      {past.length > 0 && <Heading>Past</Heading>}
      {past.map((r) => <Reminder key={r.id} r={r} past onRemove={data.removeReminder} />)}
      {adding && <AddReminder onAdd={add} onClose={() => setAdding(false)} />}
    </Screen>
  )
}

const useStyles = styles((color) => ({
  row: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingRight: 4 },
  when: { minWidth: 74 },
  time: { color: color.accent, fontSize: 16, fontWeight: '600', fontVariant: ['tabular-nums'] },
  day: { color: color.muted, fontSize: 13, marginTop: 2 },
  what: { flex: 1, gap: 2 },
  title: { color: color.text, fontSize: 17, fontWeight: '500' },
  old: { color: color.muted },
  warning: { gap: 12 },
}))
