import Ionicons from '@expo/vector-icons/Ionicons'
import { useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { formatDay, fromInputs, toDateInput } from '../../src/lib/date.js'
import { Card, Choice, Empty, Field, IconButton, Menu, Screen, Sheet, useDelete, When } from './ui.js'
import { styles, useColors } from './theme.js'

// (Pamina may save one as low: on screen it is a normal one, as nothing tells them apart)
const PRIORITY = [['medium', 'Normal'], ['high', 'Urgent']]
const urgentFirst = (a, b) => (b.priority === 'high') - (a.priority === 'high')
const FILTERS = {
  Open: (t) => !t.done,
  Urgent: (t) => !t.done && t.priority === 'high',
  Done: (t) => t.done,
}

/** A new task (`urgent`: added from the urgent ones), or changing `task`. */
function EditTask({ task, urgent, onSave, onClose }) {
  const [title, setTitle] = useState(task?.title ?? '')
  const [priority, setPriority] = useState((task ? task.priority === 'high' : urgent) ? 'high' : 'medium')
  const [due, setDue] = useState(() => (!task ? new Date() : task.due ? fromInputs(task.due, '12:00') : null))
  const save = () => {
    onSave({ title: title.trim(), priority, due: due ? toDateInput(due) : '' })
    onClose()
  }
  return (
    <Sheet open title={task ? 'Edit task' : 'New task'} saveLabel={task ? 'Save' : 'Add'} onClose={onClose} onSave={save} canSave={Boolean(title.trim())} changed={title.trim() !== (task?.title ?? '')}>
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
  const [chosen, setChosen] = useState(null) // the task whose menu is open
  const { gone, deleted, del } = useDelete(data.removeTask)
  const today = toDateInput(new Date())
  const shown = data.tasks.filter((t) => t.id !== gone && FILTERS[filter](t)).sort(urgentFirst)
  return (
    <Screen title="Tasks" addLabel="Add task" deleted={deleted} onAdd={filter === 'Done' ? undefined : () => setEditing({})}>
      <Choice options={Object.keys(FILTERS).map((f) => [f, f])} value={filter} onChange={setFilter} />
      {!shown.length && <Empty>{data.tasks.length ? 'Nothing here.' : 'No tasks yet. Tap Add, or ask Pamina.'}</Empty>}
      {shown.map((t) => {
        const overdue = !t.done && t.due && t.due < today
        const lines = [t.due && `${overdue ? 'Overdue · ' : 'Due '}${formatDay(t.due)}`].filter(Boolean)
        const urgent = !t.done && t.priority === 'high'
        return (
          <Card key={t.id} style={s.row}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={[t.title, t.done && 'Done', urgent && 'Urgent', ...lines].filter(Boolean).join(', ')}
              accessibilityHint="Opens what you can do with it"
              onPress={() => setChosen(t)}
              style={s.task}
            >
              <Ionicons name={t.done ? 'checkmark-circle' : 'ellipse-outline'} size={26} color={t.done ? color.accent : color.muted} />
              <View style={s.what}>
                <Text style={[s.title, t.done && s.done]}>{t.title}</Text>
                {urgent && (
                  <View style={s.urgent}>
                    <Ionicons name="alert-circle" size={15} color={color.danger} />
                    <Text style={s.urgentText}>Urgent</Text>
                  </View>
                )}
                {lines.length > 0 && <Text style={[s.due, overdue && { color: color.danger }]}>{lines.join(' · ')}</Text>}
              </View>
            </Pressable>
            <IconButton icon="close" label={`Delete ${t.title}`} onPress={() => del(t.id, t.title)} />
          </Card>
        )
      })}
      {chosen && (
        <Menu
          title={chosen.title}
          onClose={() => setChosen(null)}
          options={[
            { icon: 'ellipse-outline', label: 'Open', checked: !chosen.done && chosen.priority !== 'high', onPress: () => data.updateTask(chosen.id, { done: false, ...(chosen.priority === 'high' ? { priority: 'medium' } : {}) }) },
            { icon: 'alert-circle-outline', label: 'Urgent', checked: !chosen.done && chosen.priority === 'high', onPress: () => data.updateTask(chosen.id, { done: false, priority: 'high' }) },
            { icon: 'checkmark-circle-outline', label: 'Done', checked: Boolean(chosen.done), onPress: () => data.updateTask(chosen.id, { done: true }) },
            { icon: 'create-outline', label: 'Edit', onPress: () => setEditing(chosen) },
            { icon: 'trash-outline', label: 'Delete', danger: true, onPress: () => del(chosen.id, chosen.title) },
          ]}
        />
      )}
      {editing && (
        <EditTask
          task={editing.id ? editing : undefined}
          urgent={filter === 'Urgent'}
          onSave={(t) => {
            if (editing.id) return data.updateTask(editing.id, t)
            data.addTask(t)
            if (!FILTERS[filter](t)) setFilter('Open') // where the new one is
          }}
          onClose={() => setEditing(null)}
        />
      )}
    </Screen>
  )
}

const useStyles = styles((color) => ({
  row: { flexDirection: 'row', alignItems: 'center', padding: 0, paddingRight: 4 },
  task: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, minHeight: 60 },
  what: { flex: 1, gap: 2 },
  title: { color: color.text, fontSize: 17, fontWeight: '500' },
  done: { color: color.muted, textDecorationLine: 'line-through' },
  urgent: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  urgentText: { color: color.danger, fontSize: 14, fontWeight: '600' },
  due: { color: color.muted, fontSize: 14 },
}))
