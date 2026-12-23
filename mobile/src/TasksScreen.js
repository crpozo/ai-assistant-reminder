import Ionicons from '@expo/vector-icons/Ionicons'
import { useState } from 'react'
import { Pressable, Text } from 'react-native'
import { formatDay, fromInputs, toDateInput } from '../../src/lib/date.js'
import { Card, Choice, Empty, Field, IconButton, Screen, Sheet, When } from './ui.js'
import { styles, useColors } from './theme.js'

const PRIORITY = [['high', 'High'], ['medium', 'Medium'], ['low', 'Low']]
const FILTERS = {
  Open: (t) => !t.done,
  Urgent: (t) => !t.done && t.priority === 'high',
  Done: (t) => t.done,
}

/** A new task, or changing `task`. */
function EditTask({ task, onSave, onClose }) {
  const [title, setTitle] = useState(task?.title ?? '')
  const [priority, setPriority] = useState(task?.priority ?? 'medium')
  const [due, setDue] = useState(() => (!task ? new Date() : task.due ? fromInputs(task.due, '12:00') : null))
  const save = () => {
    onSave({ title: title.trim(), priority, due: due ? toDateInput(due) : '' })
    onClose()
  }
  return (
    <Sheet open title={task ? 'Edit task' : 'New task'} saveLabel={task ? 'Save' : 'Add'} onClose={onClose} onSave={save} canSave={Boolean(title.trim())}>
      <Field label="What needs to get done?" value={title} onChangeText={setTitle} autoFocus={!task} maxLength={140} returnKeyType="done" />
      <Choice label="Due" options={[[true, 'On a day'], [false, 'No date']]} value={Boolean(due)} onChange={(on) => setDue(on ? (due ?? new Date()) : null)} />
      {due && <When label="Day" mode="date" value={due} text={formatDay(toDateInput(due))} onChange={setDue} />}
      <Choice label="Priority" options={PRIORITY} value={priority} onChange={setPriority} />
    </Sheet>
  )
}

export default function TasksScreen({ data }) {
  const s = useStyles()
  const color = useColors()
  const [filter, setFilter] = useState('Open')
  const [editing, setEditing] = useState(null) // a task, or {} for a new one
  const today = toDateInput(new Date())
  const shown = data.tasks.filter(FILTERS[filter])
  return (
    <Screen title="Tasks" addLabel="Add task" onAdd={() => setEditing({})}>
      <Choice options={Object.keys(FILTERS).map((f) => [f, f])} value={filter} onChange={setFilter} />
      {!shown.length && <Empty>{data.tasks.length ? 'Nothing here.' : 'No tasks yet. Tap Add, or ask Pamina.'}</Empty>}
      {shown.map((t) => {
        const overdue = !t.done && t.due && t.due < today
        const lines = [t.due && `${overdue ? 'Overdue · ' : 'Due '}${formatDay(t.due)}`, t.priority === 'high' && 'High priority'].filter(Boolean)
        return (
          <Card key={t.id} style={s.row}>
            <Pressable
              accessibilityRole="checkbox"
              accessibilityLabel={[t.title, ...lines].join(', ')}
              accessibilityState={{ checked: Boolean(t.done) }}
              onPress={() => data.updateTask(t.id, { done: !t.done })}
              style={s.check}
            >
              <Ionicons name={t.done ? 'checkmark-circle' : 'ellipse-outline'} size={26} color={t.done ? color.accent : color.muted} />
            </Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel={`Edit ${t.title}`} onPress={() => setEditing(t)} style={s.what}>
              <Text style={[s.title, t.done && s.done]}>{t.title}</Text>
              {lines.length > 0 && <Text style={[s.due, overdue && { color: color.danger }]}>{lines.join(' · ')}</Text>}
            </Pressable>
            <IconButton icon="close" label={`Delete ${t.title}`} onPress={() => data.removeTask(t.id)} />
          </Card>
        )
      })}
      {editing && (
        <EditTask task={editing.id ? editing : undefined} onSave={(t) => (editing.id ? data.updateTask(editing.id, t) : data.addTask(t))} onClose={() => setEditing(null)} />
      )}
    </Screen>
  )
}

const useStyles = styles((color) => ({
  row: { flexDirection: 'row', alignItems: 'center', padding: 0, paddingRight: 4 },
  check: { alignSelf: 'stretch', justifyContent: 'center', paddingLeft: 14, paddingRight: 12 },
  what: { flex: 1, gap: 2, justifyContent: 'center', minHeight: 60, paddingVertical: 14 },
  title: { color: color.text, fontSize: 17, fontWeight: '500' },
  done: { color: color.muted, textDecorationLine: 'line-through' },
  due: { color: color.muted, fontSize: 14 },
}))
