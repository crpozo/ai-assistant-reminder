import Ionicons from '@expo/vector-icons/Ionicons'
import { useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { formatDay, toDateInput } from '../../src/lib/date.js'
import { Card, Choice, Empty, Field, IconButton, Screen, Sheet, When } from './ui.js'
import { styles, useColors } from './theme.js'

const PRIORITY = [['high', 'High'], ['medium', 'Medium'], ['low', 'Low']]
const FILTERS = {
  Open: (t) => !t.done,
  Urgent: (t) => !t.done && t.priority === 'high',
  Done: (t) => t.done,
}

function AddTask({ onAdd, onClose }) {
  const [title, setTitle] = useState('')
  const [priority, setPriority] = useState('medium')
  const [due, setDue] = useState(() => new Date())
  const save = () => {
    onAdd({ title: title.trim(), priority, due: toDateInput(due) })
    onClose()
  }
  return (
    <Sheet open title="New task" onClose={onClose} onSave={save} canSave={Boolean(title.trim())}>
      <Field label="What needs to get done?" value={title} onChangeText={setTitle} autoFocus maxLength={140} returnKeyType="done" />
      <When label="Due" mode="date" value={due} text={formatDay(toDateInput(due))} onChange={setDue} />
      <Choice label="Priority" options={PRIORITY} value={priority} onChange={setPriority} />
    </Sheet>
  )
}

export default function TasksScreen({ data }) {
  const s = useStyles()
  const color = useColors()
  const [filter, setFilter] = useState('Open')
  const [adding, setAdding] = useState(false)
  const today = toDateInput(new Date())
  const shown = data.tasks.filter(FILTERS[filter])
  return (
    <Screen title="Tasks" addLabel="Add task" onAdd={() => setAdding(true)}>
      <Choice options={Object.keys(FILTERS).map((f) => [f, f])} value={filter} onChange={setFilter} />
      {!shown.length && <Empty>{data.tasks.length ? 'Nothing here.' : 'No tasks yet. Tap + to add one.'}</Empty>}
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
              style={s.task}
            >
              <Ionicons name={t.done ? 'checkmark-circle' : 'ellipse-outline'} size={26} color={t.done ? color.accent : color.muted} />
              <View style={s.what}>
                <Text style={[s.title, t.done && s.done]}>{t.title}</Text>
                {lines.length > 0 && <Text style={[s.due, overdue && { color: color.danger }]}>{lines.join(' · ')}</Text>}
              </View>
            </Pressable>
            <IconButton icon="close" label={`Delete ${t.title}`} onPress={() => data.removeTask(t.id)} />
          </Card>
        )
      })}
      {adding && <AddTask onAdd={data.addTask} onClose={() => setAdding(false)} />}
    </Screen>
  )
}

const useStyles = styles((color) => ({
  row: { flexDirection: 'row', alignItems: 'center', padding: 0, paddingRight: 4 },
  task: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, minHeight: 60 },
  what: { flex: 1, gap: 2 },
  title: { color: color.text, fontSize: 17, fontWeight: '500' },
  done: { color: color.muted, textDecorationLine: 'line-through' },
  due: { color: color.muted, fontSize: 14 },
}))
