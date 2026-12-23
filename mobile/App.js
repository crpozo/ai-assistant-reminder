import { StatusBar } from 'expo-status-bar'
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake'
import { File, Paths } from 'expo-file-system'
import * as Sharing from 'expo-sharing'
import { useEffect, useRef, useState } from 'react'
import { Linking, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context'
import { record } from '../src/lib/voiceDiag.js'
import useConversation from './src/useConversation.js'

const STATUS = { idle: 'Tap to talk', listening: 'Listening…', thinking: 'Thinking…', speaking: 'Speaking · talk over her to interrupt' }
const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`
const median = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)]

function Button({ label, onPress, kind = 'ghost', style }) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [s.button, kind === 'primary' && s.primary, pressed && s.pressed, style]}>
      <Text style={[s.buttonText, kind === 'primary' && s.primaryText]}>{label}</Text>
    </Pressable>
  )
}

/** Who gets what she says, and her yes or no, before the microphone is turned on. */
function AiConsent({ open, onAllow, onClose }) {
  return (
    <Modal visible={open} transparent animationType="fade" onRequestClose={onClose}>
      <View style={s.backdrop}>
        <View style={s.dialog}>
          <Text accessibilityRole="header" style={s.dialogTitle}>Pamina uses AI to answer you</Text>
          <Text style={s.body}>To understand you and reply, the app shares this with two companies:</Text>
          <Text style={s.body}>
            <Text style={s.strong}>AssemblyAI</Text> gets your voice, to turn it into text, and the text Pamina says, to speak it.
          </Text>
          <Text style={s.body}>
            <Text style={s.strong}>Amazon Web Services</Text> gets that text. It runs the AI models that write the answer, including Claude by Anthropic.
          </Text>
          <Text accessibilityRole="link" style={[s.body, s.link]} onPress={() => Linking.openURL('https://heyreminders.com/privacy/')}>Privacy Policy</Text>
          <View style={s.row}>
            <Button label="Don’t allow" onPress={onClose} />
            <Button label="Allow" kind="primary" onPress={onAllow} />
          </View>
        </View>
      </View>
    </Modal>
  )
}

function VoiceTest() {
  const c = useConversation()
  const [asking, setAsking] = useState(false)
  const allowed = useRef(false)
  const scroll = useRef(null)

  useEffect(() => {
    if (!c.micOn) return
    activateKeepAwakeAsync('call').catch(() => {})
    return () => void deactivateKeepAwake('call').catch(() => {})
  }, [c.micOn])

  const press = () => {
    if (c.mode === 'speaking') return c.cutOff()
    if (c.micOn) return c.end('Call ended')
    if (!allowed.current) return setAsking(true)
    c.start()
  }
  const share = async () => {
    try {
      const file = new File(Paths.cache, 'pamina-voice-test.json')
      file.create({ overwrite: true })
      file.write(JSON.stringify(record({ app: 'native voice test', platform: Platform.OS, version: Platform.Version, model: Platform.constants?.Model, stats: c.stats })))
      await Sharing.shareAsync(file.uri, { mimeType: 'application/json', UTI: 'public.json' })
    } catch {
      c.setNotice('The recording could not be shared')
    }
  }
  const { stats } = c

  return (
    <SafeAreaView style={s.screen}>
      <StatusBar style="light" />
      <View style={s.header}>
        <Text accessibilityRole="header" style={s.title}>Pamina voice test</Text>
        <Text style={s.small}>Nothing you ask for here is saved.</Text>
      </View>
      <ScrollView ref={scroll} style={s.talk} contentContainerStyle={s.talkInner} onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: true })}>
        {!c.messages.length && !c.interim ? <Text style={s.hint}>Turn the volume up, put the phone on the table and talk in English or Spanish.</Text> : null}
        {c.messages.map((m) => (
          <Text key={m.id} style={[s.message, s[m.role]]}>{m.text}</Text>
        ))}
        {c.interim ? <Text style={[s.message, s.user, s.interim]}>{c.interim}</Text> : null}
      </ScrollView>
      <Text accessibilityLiveRegion="polite" style={s.status}>{c.notice || (c.micOn ? STATUS[c.mode] : STATUS.idle)}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={c.mode === 'speaking' ? 'Interrupt Pamina' : c.micOn ? 'End the call' : 'Talk to Pamina'}
        onPress={press}
        style={({ pressed }) => [s.orb, c.micOn && s.orbOn, c.mode === 'speaking' && s.orbSpeaking, pressed && s.pressed]}
      >
        <Text style={s.orbText}>{c.mode === 'speaking' ? 'Interrupt' : c.micOn ? 'End' : 'Talk'}</Text>
      </Pressable>
      <Text style={s.stats}>
        {stats.answers ? `Answers ${stats.answers} · last ${seconds(stats.last)} · usual ${seconds(median(stats.waits))}\n` : ''}
        Interruptions {stats.cuts} · heard herself {stats.echo}
      </Text>
      <Button label="Share this recording" onPress={share} style={s.share} />
      <Text style={s.small}>Includes the last 90 seconds of your voice.</Text>
      <AiConsent
        open={asking}
        onClose={() => setAsking(false)}
        onAllow={() => {
          allowed.current = true
          setAsking(false)
          c.start()
        }}
      />
    </SafeAreaView>
  )
}

export default function App() {
  return (
    <SafeAreaProvider>
      <VoiceTest />
    </SafeAreaProvider>
  )
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#05080f', paddingHorizontal: 20, paddingBottom: 12, alignItems: 'center' },
  header: { alignSelf: 'stretch', paddingVertical: 12, gap: 2 },
  title: { color: '#fff', fontSize: 22, fontWeight: '600' },
  small: { color: '#94a3b8', fontSize: 13 },
  talk: { alignSelf: 'stretch', flex: 1 },
  talkInner: { flexGrow: 1, justifyContent: 'flex-end', gap: 10, paddingVertical: 12 },
  hint: { color: '#94a3b8', fontSize: 16, textAlign: 'center', paddingHorizontal: 16 },
  message: { fontSize: 17, lineHeight: 24, borderRadius: 18, paddingHorizontal: 14, paddingVertical: 10, maxWidth: '88%', overflow: 'hidden' },
  user: { alignSelf: 'flex-end', backgroundColor: '#164e63', color: '#fff' },
  assistant: { alignSelf: 'flex-start', backgroundColor: '#141b2b', color: '#e2e8f0' },
  note: { alignSelf: 'center', color: '#94a3b8', fontSize: 13, paddingVertical: 2 },
  interim: { opacity: 0.6 },
  status: { color: '#cbd5e1', fontSize: 15, minHeight: 40, textAlign: 'center', paddingTop: 10 },
  orb: { width: 128, height: 128, borderRadius: 64, alignItems: 'center', justifyContent: 'center', backgroundColor: '#0e7490' },
  orbOn: { backgroundColor: '#1e293b', borderWidth: 3, borderColor: '#67e8f9' },
  orbSpeaking: { backgroundColor: '#155e75', borderColor: '#a5f3fc' },
  orbText: { color: '#fff', fontSize: 18, fontWeight: '600' },
  stats: { color: '#94a3b8', fontSize: 13, textAlign: 'center', marginTop: 12, minHeight: 36 },
  share: { marginTop: 8, marginBottom: 6 },
  button: { minHeight: 44, justifyContent: 'center', borderRadius: 22, paddingHorizontal: 18, borderWidth: 1, borderColor: '#334155' },
  buttonText: { color: '#e2e8f0', fontSize: 15, fontWeight: '500' },
  primary: { backgroundColor: '#67e8f9', borderColor: '#67e8f9' },
  primaryText: { color: '#05080f', fontWeight: '600' },
  pressed: { opacity: 0.7 },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.7)', justifyContent: 'center', padding: 20 },
  dialog: { backgroundColor: '#0f1626', borderRadius: 20, padding: 22, gap: 12 },
  dialogTitle: { color: '#fff', fontSize: 20, fontWeight: '600' },
  body: { color: '#cbd5e1', fontSize: 15, lineHeight: 21 },
  strong: { color: '#fff', fontWeight: '600' },
  link: { color: '#67e8f9', textDecorationLine: 'underline' },
  row: { flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 6 },
})
