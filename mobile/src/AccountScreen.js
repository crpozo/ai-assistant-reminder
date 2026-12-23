import { useState } from 'react'
import { Linking, Modal, StyleSheet, Text, View } from 'react-native'
import { askSignIn, connectCalendar, disconnectCalendar, signOutOfGoogle } from '../../src/lib/google.js'
import { deleteAccount } from '../../src/lib/userData.js'
import { Button, Card, color, Heading, Note, Screen } from './ui.js'

const Link = ({ label, url }) => (
  <Text accessibilityRole="link" style={s.link} onPress={() => Linking.openURL(url)}>{label}</Text>
)

/** Asks before deleting, and says how it went. (step: ask, busy, failed or done) */
function DeleteAccount({ email, onClose }) {
  const [step, setStep] = useState('ask')
  const remove = async () => {
    setStep('busy')
    try {
      await deleteAccount(email)
      setStep('done')
    } catch {
      setStep('failed')
    }
  }
  const close = () => step !== 'busy' && onClose()
  return (
    <Modal visible transparent animationType="fade" onRequestClose={close}>
      <View style={s.backdrop}>
        <View style={s.dialog}>
          <Text accessibilityRole="header" style={s.dialogTitle}>{step === 'done' ? 'Your account was deleted' : 'Delete your account?'}</Text>
          {step === 'done' ? (
            <Note>Nothing of yours is left on our servers or on this phone.</Note>
          ) : (
            <>
              <Note>
                Your reminders, tasks, contacts and notes are deleted from our servers and from your devices, and reminders waiting to be sent are cancelled. Events already on your
                Google Calendar stay there.
              </Note>
              <Text style={s.strong}>This can’t be undone.</Text>
            </>
          )}
          {step === 'failed' && <Text accessibilityRole="alert" style={s.error}>Your account could not be deleted. Check your connection and try again.</Text>}
          <Button label={step === 'done' ? 'Done' : 'Keep my account'} disabled={step === 'busy'} onPress={close} />
          {step !== 'done' && <Button label={step === 'busy' ? 'Deleting…' : 'Delete account'} kind="danger" disabled={step === 'busy'} onPress={remove} />}
        </View>
      </View>
    </Modal>
  )
}

export default function AccountScreen({ data, email }) {
  const { profile, error } = data.google
  const [deleting, setDeleting] = useState(false)
  return (
    <Screen title="Account">
      {error ? <Text accessibilityRole="alert" style={s.error}>{error}</Text> : null}
      {profile ? (
        <>
          <Card style={s.card}>
            <Text style={s.name}>{profile.name || profile.email}</Text>
            <Note>Signed in with {profile.apple ? 'Apple' : 'Google'} as {profile.email}</Note>
            <Button label="Sign out" onPress={() => signOutOfGoogle()} style={s.wide} />
          </Card>
          <Heading>Google Calendar</Heading>
          <Card style={s.card}>
            <Note>{profile.calendar ? `Connected as ${profile.google || profile.email}` : 'Connect it and your reminders and events go there too.'}</Note>
            {profile.apple &&
              (profile.calendar ? <Button label="Disconnect" onPress={disconnectCalendar} /> : <Button label="Connect Google Calendar" kind="primary" onPress={connectCalendar} />)}
          </Card>
        </>
      ) : (
        <Card style={s.card}>
          <Text style={s.name}>You’re not signed in</Text>
          <Note>Your reminders, tasks and contacts are only on this phone.</Note>
          <Button label="Sign in" kind="primary" onPress={askSignIn} style={s.wide} />
        </Card>
      )}
      <Heading>About</Heading>
      <Card style={s.card}>
        <Link label="Support" url="https://heyreminders.com/support/" />
        <Link label="Privacy Policy" url="https://heyreminders.com/privacy/" />
        <Link label="Terms" url="https://heyreminders.com/terms/" />
      </Card>
      {profile && (
        <Text accessibilityRole="button" onPress={() => setDeleting(true)} style={s.delete}>Delete account</Text>
      )}
      {deleting && <DeleteAccount email={email} onClose={() => setDeleting(false)} />}
    </Screen>
  )
}

const s = StyleSheet.create({
  card: { gap: 12 },
  wide: { marginTop: 4 },
  name: { color: color.text, fontSize: 18, fontWeight: '600' },
  error: { color: color.danger, fontSize: 15, lineHeight: 21 },
  link: { color: color.accent, fontSize: 16, paddingVertical: 10 },
  delete: { color: color.danger, fontSize: 16, fontWeight: '500', textAlign: 'center', paddingVertical: 16 },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.7)', justifyContent: 'center', padding: 24 },
  dialog: { backgroundColor: color.card, borderRadius: 20, padding: 22, gap: 14 },
  dialogTitle: { color: color.text, fontSize: 20, fontWeight: '600' },
  strong: { color: color.text, fontSize: 15, fontWeight: '600' },
})
