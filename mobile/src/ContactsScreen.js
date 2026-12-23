import { useState } from 'react'
import { Pressable, Text } from 'react-native'
import { Card, Empty, Field, IconButton, Note, Screen, Sheet, useDelete } from './ui.js'
import { styles } from './theme.js'

const EMAIL = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i
// Kept with the names Pamina knows, as "Carlos Pozo <carlos@company.com>"
const parts = (n) => {
  const m = n.match(/^(.*?)\s*<([^>]+)>$/)
  return m ? { name: m[1], email: m[2] } : n.includes('@') ? { name: '', email: n } : { name: n, email: '' }
}

function EditContact({ contact, onSave, onClose }) {
  const start = parts(contact)
  const [name, setName] = useState(start.name)
  const [email, setEmail] = useState(start.email)
  const mail = email.trim().toLowerCase()
  const save = () => {
    onSave(mail ? `${name.trim()} <${mail}>` : name.trim())
    onClose()
  }
  return (
    <Sheet open title={contact ? 'Edit contact' : 'New contact'} saveLabel={contact ? 'Save' : 'Add'} onClose={onClose} onSave={save} canSave={Boolean(name.trim()) && (!mail || EMAIL.test(mail))} changed={name.trim() !== start.name || mail !== start.email.toLowerCase()}>
      <Field label="Name" value={name} onChangeText={setName} autoFocus maxLength={40} autoCapitalize="words" textContentType="name" returnKeyType="next" />
      <Field label="Email" value={email} onChangeText={setEmail} maxLength={80} autoCapitalize="none" autoCorrect={false} keyboardType="email-address" textContentType="emailAddress" returnKeyType="done" />
    </Sheet>
  )
}

export default function ContactsScreen({ data }) {
  const s = useStyles()
  const [editing, setEditing] = useState(null) // the contact as it is saved, '' for a new one
  const { gone, deleted, del } = useDelete(data.removeName)
  const names = data.names.filter((n) => n !== gone)
  const save = (to) => {
    if (editing) data.removeName(editing)
    data.addName(to)
  }
  return (
    <Screen title="Contacts" addLabel="Add contact" deleted={deleted} onAdd={() => setEditing('')}>
      <Note>Add a person with their email once, then just say “send Carlos a reminder…”.</Note>
      {!names.length && <Empty>No contacts yet. Tap Add.</Empty>}
      {names.map((n) => {
        const { name, email } = parts(n)
        return (
          <Card key={n} style={s.row}>
            <Pressable accessibilityRole="button" accessibilityLabel={`Edit ${name || email}`} onPress={() => setEditing(n)} style={s.who}>
              <Text style={s.name}>{name || email}</Text>
              {name && email ? <Note>{email}</Note> : null}
            </Pressable>
            <IconButton icon="close" label={`Remove ${name || email}`} onPress={() => del(n, name || email)} />
          </Card>
        )
      })}
      {editing !== null && <EditContact contact={editing} onSave={save} onClose={() => setEditing(null)} />}
    </Screen>
  )
}

const useStyles = styles((color) => ({
  row: { flexDirection: 'row', alignItems: 'center', padding: 0, paddingRight: 4 },
  who: { flex: 1, padding: 14, minHeight: 56, justifyContent: 'center', gap: 2 },
  name: { color: color.text, fontSize: 17, fontWeight: '500' },
}))
