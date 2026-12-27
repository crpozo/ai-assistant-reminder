import Ionicons from '@expo/vector-icons/Ionicons'
import { File, Paths } from 'expo-file-system'
import * as Sharing from 'expo-sharing'
import { useState } from 'react'
import { Linking, Modal, Platform, Pressable, Text, View } from 'react-native'
import { askSignIn, connectCalendar, disconnectCalendar } from '../../src/lib/google.js'
import { deleteAccount, signOut } from '../../src/lib/userData.js'
import { record } from '../../src/lib/voiceDiag.js'
import { Button, Card, Choice, Heading, Note, Screen } from './ui.js'
import { ACCENTS, setAppearance, styles, useAppearance, useColors } from './theme.js'

const Link = ({ label, url }) => (
  <Text accessibilityRole="link" style={useStyles().link} onPress={() => Linking.openURL(url)}>{label}</Text>
)

const THEMES = [['light', 'Light'], ['dark', 'Dark'], ['auto', 'Same as phone']]

function AppearanceSettings() {
  const s = useStyles()
  const color = useColors()
  const { theme, accent } = useAppearance()
  return (
    <Card style={s.card}>
      <Choice label="Background" options={THEMES} value={theme} onChange={(t) => setAppearance({ theme: t })} />
      <Text style={s.label}>Color</Text>
      <View accessibilityRole="radiogroup" style={s.swatches}>
        {Object.entries(ACCENTS).map(([id, [name, light, dark]]) => (
          <Pressable
            key={id}
            accessibilityRole="radio"
            accessibilityLabel={name}
            accessibilityState={{ checked: id === accent }}
            onPress={() => setAppearance({ accent: id })}
            style={[s.swatch, { backgroundColor: color.dark ? dark : light }]}
          >
            {id === accent && <Ionicons name="checkmark" size={22} color={color.onAccent} />}
          </Pressable>
        ))}
      </View>
    </Card>
  )
}

/** The last minute and a half of the voice, to find out what went wrong in a call. Only leaves the phone if she sends it. */
async function shareRecording() {
  const file = new File(Paths.cache, 'pamina-voice.json')
  file.create({ overwrite: true })
  file.write(JSON.stringify(record({ app: 'native', platform: Platform.OS, version: Platform.Version, model: Platform.constants?.Model })))
  await Sharing.shareAsync(file.uri, { mimeType: 'application/json', UTI: 'public.json' })
}

/** Asks before deleting, and says how it went. (step: ask, busy, failed or done) */
function DeleteAccount({ email, onClose }) {
  const s = useStyles()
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
  const s = useStyles()
  const { profile, error } = data.google
  const [deleting, setDeleting] = useState(false)
  const [stuck, setStuck] = useState('') // why signing out did not go through
  return (
    <Screen title="Account">
      {error || stuck ? <Text accessibilityRole="alert" style={s.error}>{error || stuck}</Text> : null}
      {profile ? (
        <>
          <Card style={s.card}>
            <Text style={s.name}>{profile.name || profile.email}</Text>
            <Note>Signed in with {profile.apple ? 'Apple' : 'Google'} as {profile.email}</Note>
            {/* Nothing of hers stays on this phone: the sign-in screen comes back */}
            <Button label="Sign out" onPress={() => (setStuck(''), signOut(email).catch((err) => setStuck(err.message)))} style={s.wide} />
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
      <Heading>Appearance</Heading>
      <AppearanceSettings />
      <Heading>About</Heading>
      <Card style={s.card}>
        <Link label="Support" url="https://heyreminders.com/support/" />
        <Link label="Privacy Policy" url="https://heyreminders.com/privacy/" />
        <Link label="Terms" url="https://heyreminders.com/terms/" />
        <Text accessibilityRole="button" style={s.link} onPress={() => shareRecording().catch(() => {})}>Send a voice problem</Text>
        <Note>Shares the last 90 seconds of your voice with whoever you choose.</Note>
      </Card>
      {profile && (
        <Text accessibilityRole="button" onPress={() => setDeleting(true)} style={s.delete}>Delete account</Text>
      )}
      {deleting && <DeleteAccount email={email} onClose={() => setDeleting(false)} />}
    </Screen>
  )
}

const useStyles = styles((color) => ({
  card: { gap: 12 },
  wide: { marginTop: 4 },
  name: { color: color.text, fontSize: 18, fontWeight: '600' },
  error: { color: color.danger, fontSize: 15, lineHeight: 21 },
  link: { color: color.accent, fontSize: 16, paddingVertical: 10 },
  label: { color: color.soft, fontSize: 15, fontWeight: '500' },
  swatches: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  swatch: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  delete: { color: color.danger, fontSize: 16, fontWeight: '500', textAlign: 'center', paddingVertical: 16 },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.7)', justifyContent: 'center', padding: 24 },
  dialog: { backgroundColor: color.card, borderRadius: 20, padding: 22, gap: 14 },
  dialogTitle: { color: color.text, fontSize: 20, fontWeight: '600' },
  strong: { color: color.text, fontSize: 15, fontWeight: '600' },
}))
