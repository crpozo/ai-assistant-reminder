import * as Notifications from 'expo-notifications'
import { Fragment, useCallback, useEffect, useState } from 'react'
import { Alert, AppState, BackHandler, Linking, Pressable, Text, View } from 'react-native'
import { formatDay, formatMonth, formatTime, fromInputs, isRepeat, nextRepeat, REPEAT_OPTIONS, repeatLabel, startOfDay, toDateInput, toTimeInput } from '../../src/lib/date.js'
import { allowNotifications } from '../../src/lib/push.native.js'
import useClock from '../../src/lib/useClock.js'
import { Button, Card, Choice, Empty, Field, Heading, IconButton, Note, Screen, Sheet, useDelete, When } from './ui.js'
import { styles, useColors } from './theme.js'

const nextHour = () => {
  const d = new Date()
  d.setHours(d.getHours() + 1, 0, 0, 0)
  return d
}

/** A new reminder, or changing `r` (`at`: when it rings next). */
function EditReminder({ r, onSave, onClose }) {
  const color = useColors()
  const [title, setTitle] = useState(r?.title ?? '')
  const [at, setAt] = useState(() => r?.at ?? nextHour())
  const [repeat, setRepeat] = useState(isRepeat(r?.repeat) ? r.repeat : '')
  const [detail, setDetail] = useState(r?.detail ?? '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const past = !repeat && at <= new Date()
  const setDay = (d) => setAt(fromInputs(toDateInput(d), toTimeInput(at)))
  const setTime = (d) => setAt(fromInputs(toDateInput(at), toTimeInput(d)))
  const save = async () => {
    setSaving(true)
    try {
      await onSave({ title: title.trim(), date: toDateInput(at), time: toTimeInput(at), detail: detail.trim(), repeat: repeat || undefined })
      onClose()
    } catch {
      setSaving(false)
      setError('It could not be changed. Check your connection and try again.')
    }
  }
  return (
    <Sheet open title={r ? 'Edit reminder' : 'New reminder'} saveLabel={r ? 'Save' : 'Add'} onClose={onClose} onSave={save} canSave={Boolean(title.trim()) && !past && !saving} changed={title.trim() !== (r?.title ?? '') || detail.trim() !== (r?.detail ?? '')}>
      {error !== '' && <Note style={{ color: color.danger }}>{error}</Note>}
      <Field label="Remind me to" value={title} onChangeText={setTitle} autoFocus={!r} maxLength={140} returnKeyType="done" />
      <When label="Day" mode="date" value={at} text={formatDay(toDateInput(at))} onChange={setDay} />
      <When label="Time" mode="time" value={at} text={formatTime(at)} onChange={setTime} />
      {past && <Note style={{ color: color.danger }}>That time has already passed.</Note>}
      <Choice label="Repeat" options={REPEAT_OPTIONS} value={repeat} onChange={setRepeat} />
      {repeat ? <Note>{repeatLabel(repeat, toDateInput(at))}</Note> : null}
      <Field label="Note (optional)" value={detail} onChangeText={setDetail} maxLength={200} returnKeyType="done" />
    </Sheet>
  )
}

function Reminder({ r, past, onEdit, onRemove }) {
  const s = useStyles()
  const lines = [
    r.detail,
    isRepeat(r.repeat) && repeatLabel(r.repeat, r.date),
    r.email && `${r.push ? 'Notification' : 'Email'} to ${r.email}`,
  ].filter(Boolean)
  return (
    <Card style={s.row}>
      <Pressable accessibilityRole="button" accessibilityLabel={`Edit ${r.title}`} onPress={() => onEdit(r)} style={s.open}>
        <View style={s.when}>
          <Text style={[s.time, past && s.old]}>{formatTime(r.at)}</Text>
          <Text style={s.day}>{formatDay(toDateInput(r.at))}</Text>
        </View>
        <View style={s.what}>
          <Text style={[s.title, past && s.old]}>{r.title}</Text>
          {lines.map((l) => <Note key={l}>{l}</Note>)}
        </View>
      </Pressable>
      <IconButton icon="close" label={`Delete ${r.title}`} onPress={() => onRemove(r.id, r.title)} />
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

/** The ones from other days that already came, by month. */
function History({ list, deleted, onEdit, onRemove, onClear, onBack }) {
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => (onBack(), true))
    return () => sub.remove()
  }, [onBack])
  const months = [...new Set(list.map((r) => formatMonth(r.at)))]
  const clear = () =>
    Alert.alert('Clear the history?', `${list.length === 1 ? 'One past reminder is' : `${list.length} past reminders are`} deleted for good. The ones still to come stay.`, [{ text: 'Cancel', style: 'cancel' }, { text: 'Clear', style: 'destructive', onPress: onClear }], { cancelable: true })
  return (
    <Screen title="History" onBack={onBack} deleted={deleted}>
      {!list.length && <Empty>Nothing here.</Empty>}
      {months.map((m) => (
        <Fragment key={m}>
          <Heading>{m}</Heading>
          {list.filter((r) => formatMonth(r.at) === m).map((r) => <Reminder key={r.id} r={r} past onEdit={onEdit} onRemove={onRemove} />)}
        </Fragment>
      ))}
      {list.length > 0 && <Button label="Clear history" onPress={clear} />}
    </Screen>
  )
}

export default function RemindersScreen({ data }) {
  const s = useStyles()
  const color = useColors()
  const now = useClock()
  const [editing, setEditing] = useState(null) // a reminder, or {} for a new one
  const [history, setHistory] = useState(false)
  const back = useCallback(() => setHistory(false), [])
  const [allowed, setAllowed] = useAllowed()
  const { gone, deleted, del } = useDelete(data.removeReminder)
  const all = data.reminders.filter((r) => r.id !== gone).map((r) => ({ ...r, at: fromInputs(isRepeat(r.repeat) ? nextRepeat(r, now) : r.date, r.time) }))
  const next = all.filter((r) => r.at > now).sort((a, b) => a.at - b.at)
  const past = all.filter((r) => !(r.at > now)).sort((a, b) => b.at - a.at)
  // Only today's stay in sight: from the next day on they are in the history
  const today = past.filter((r) => r.at >= startOfDay(now))
  const older = past.filter((r) => r.at < startOfDay(now))
  const save = async (r) => {
    if (editing.id) {
      const but = await data.editReminder(editing.id, r)
      if (but) Alert.alert('Reminder changed', but)
    } else data.addReminder(r)
    if (allowed !== true) allowNotifications().then(setAllowed).catch(() => {})
  }
  // By email, or to somebody else: only the server can write that one again
  const edit = (r) => (r.email ? Alert.alert('Ask Pamina to change it', `This reminder also goes to ${r.email}. Tell Pamina what to change, for example “move it to five”.`) : setEditing(r))

  const form = editing && <EditReminder r={editing.id ? editing : undefined} onSave={save} onClose={() => setEditing(null)} />
  if (history)
    return (
      <>
        <History list={older} deleted={deleted} onEdit={edit} onRemove={del} onClear={() => data.forgetReminders(older.map((r) => r.id))} onBack={back} />
        {form}
      </>
    )

  return (
    <Screen title="Reminders" addLabel="Add reminder" deleted={deleted} onAdd={() => setEditing({})}>
      {allowed === false && (
        <Card style={s.warning}>
          <Note style={{ color: color.soft }}>Notifications are off for Hey Reminders, so nothing will ring on this phone.</Note>
          <Button label="Open Settings" onPress={() => Linking.openSettings()} />
        </Card>
      )}
      {!next.length && !today.length && <Empty>Nothing coming up. Tap Add, or ask Pamina.</Empty>}
      {next.map((r) => <Reminder key={r.id} r={r} onEdit={edit} onRemove={del} />)}
      {today.length > 0 && <Heading>Earlier today</Heading>}
      {today.map((r) => <Reminder key={r.id} r={r} past onEdit={edit} onRemove={del} />)}
      {older.length > 0 && <Button label={`History (${older.length})`} onPress={() => setHistory(true)} />}
      {form}
    </Screen>
  )
}

const useStyles = styles((color) => ({
  row: { flexDirection: 'row', alignItems: 'center', padding: 0, paddingRight: 4 },
  open: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 14, padding: 14 },
  when: { minWidth: 74 },
  time: { color: color.accent, fontSize: 16, fontWeight: '600', fontVariant: ['tabular-nums'] },
  day: { color: color.muted, fontSize: 13, marginTop: 2 },
  what: { flex: 1, gap: 2 },
  title: { color: color.text, fontSize: 17, fontWeight: '500' },
  old: { color: color.muted },
  warning: { gap: 12 },
}))
