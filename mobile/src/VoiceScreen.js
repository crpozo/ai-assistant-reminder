import Ionicons from '@expo/vector-icons/Ionicons'
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake'
import { useEffect, useRef, useState } from 'react'
import { Linking, Modal, Pressable, ScrollView, Text, View } from 'react-native'
import { aiAllowed, allowAi } from '../../src/lib/aiConsent.js'
import useClock from '../../src/lib/useClock.js'
import { firstName, greeting } from '../../src/lib/user.js'
import Orb from './Orb.js'
import { styles, useColors } from './theme.js'
import { Button, Field, Note, Sheet } from './ui.js'
import useConversation from './useConversation.js'

const STATUS = { idle: '', listening: 'Listening…', thinking: 'Thinking…', speaking: 'Talk or tap the orb to interrupt' }

/** Who gets what she says, and her yes or no, before the microphone is turned on. */
function AiConsent({ open, onAllow, onClose }) {
  const s = useStyles()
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
            <Text style={s.strong}>Amazon Web Services</Text> gets that text, with your reminders, tasks, events and contacts. It runs the AI models that write the answer, including
            Claude by Anthropic.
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

/** The email she asked for: nothing is sent until she taps Send or says "send it". */
function EmailDraft({ draft, onChange, onSend, onDiscard }) {
  const s = useStyles()
  const color = useColors()
  const [form, setForm] = useState(null)
  const { to, toName, subject, body, status, error } = draft
  const sending = status === 'sending'
  const set = (key) => (v) => setForm((f) => ({ ...f, [key]: v }))
  return (
    <View style={s.draft}>
      <Text accessibilityRole="header" style={s.strong}>Email draft</Text>
      <Note>To: {to ? `${toName ? `${toName} · ` : ''}${to}` : 'no address yet'}</Note>
      <Text style={s.strong}>{subject || 'No subject'}</Text>
      <Text style={s.body}>{body}</Text>
      {error ? <Text accessibilityLiveRegion="polite" style={[s.body, { color: color.danger }]}>{error}</Text> : null}
      <View style={[s.row, s.wrap]}>
        <Button label="Discard" disabled={sending} onPress={onDiscard} />
        <Button label="Edit" disabled={sending} onPress={() => setForm({ to: to ?? '', subject: subject ?? '', body: body ?? '' })} />
        <Button label={sending ? 'Sending…' : 'Send'} kind="primary" disabled={sending} onPress={onSend} />
      </View>
      {form && (
        <Sheet
          open
          title="Edit email"
          saveLabel="Save"
          canSave
          changed={form.to !== (to ?? '') || form.subject !== (subject ?? '') || form.body !== (body ?? '')}
          onClose={() => setForm(null)}
          onSave={() => {
            onChange({ to: form.to.trim(), subject: form.subject.trim(), body: form.body.trim(), error: '' })
            setForm(null)
          }}
        >
          <Field label="To" value={form.to} onChangeText={set('to')} autoCapitalize="none" autoCorrect={false} keyboardType="email-address" maxLength={120} />
          <Field label="Subject" value={form.subject} onChangeText={set('subject')} maxLength={150} />
          <Field label="Message" value={form.body} onChangeText={set('body')} multiline maxLength={3000} />
        </Sheet>
      )}
    </View>
  )
}

/** Pamina: the greeting, her sphere, the conversation and the microphone, as on the web. */
export default function VoiceScreen({ data, active }) {
  const s = useStyles()
  const color = useColors()
  const c = useConversation(data)
  const now = useClock()
  const [asking, setAsking] = useState(false)
  const [room, setRoom] = useState(0) // what is left for the sphere
  const scroll = useRef(null)
  const { profile } = data.google
  const name = profile ? profile.name?.trim().split(/\s+/)[0] || firstName(profile.email) : ''

  useEffect(() => {
    if (!c.micOn) return
    activateKeepAwakeAsync('call').catch(() => {})
    return () => void deactivateKeepAwake('call').catch(() => {})
  }, [c.micOn])

  // Signed out, or the account deleted: what was said goes too
  const who = profile?.account
  const before = useRef(who)
  const { clear, end } = c
  useEffect(() => {
    if (before.current && before.current !== who) {
      end()
      clear()
    }
    before.current = who
  }, [who, clear, end])

  const toggleMic = () => {
    if (c.micOn) return c.micOff()
    if (!aiAllowed()) return setAsking(true)
    c.start()
  }
  const status = c.notice || (c.mode === 'speaking' && !c.voiceOn ? 'Muted · tap the speaker to hear her' : c.mode === 'speaking' && !c.micOn ? 'Tap the orb to interrupt' : STATUS[c.mode]) || (c.micOn ? '' : 'Tap the mic to talk')
  const talking = c.messages.length > 0 || c.interim || c.draft

  return (
    <View style={s.screen}>
      <Text accessibilityRole="header" adjustsFontSizeToFit numberOfLines={1} style={s.greeting}>
        {greeting(now)}
        {name ? <>, <Text style={s.name}>{name}</Text></> : null}
      </Text>

      <View style={s.middle} onLayout={({ nativeEvent: { layout } }) => setRoom(Math.floor(Math.min(layout.width * 0.8, layout.height * 0.82, 340)))}>
        {room > 0 && (
          <Pressable accessibilityRole="button" accessibilityLabel="Interrupt Pamina" disabled={c.mode !== 'speaking'} onPress={c.cutOff}>
            <Orb size={room} mode={c.mode === 'thinking' ? 'listening' : c.mode} active={active} />
          </Pressable>
        )}
      </View>

      {talking ? (
        <ScrollView ref={scroll} style={s.talk} contentContainerStyle={s.talkInner} onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: true })}>
          {c.messages.map((m) =>
            m.role === 'note' ? (
              <View key={m.id} style={s.note}>
                <Ionicons name="checkmark" size={14} color={color.accent} />
                <Text style={s.noteText}>{m.text}</Text>
              </View>
            ) : (
              <View key={m.id} style={[s.message, s[m.role]]}>
                <Text style={s.said}>{m.text}</Text>
              </View>
            )
          )}
          {c.draft ? <EmailDraft draft={c.draft} onChange={(patch) => c.setDraft((d) => ({ ...d, ...patch }))} onSend={c.sendDraft} onDiscard={() => c.setDraft(null)} /> : null}
          {c.interim ? (
            <View style={[s.message, s.user, s.interim]}>
              <Text style={s.said}>{c.interim}</Text>
            </View>
          ) : null}
        </ScrollView>
      ) : null}

      <View style={s.status}>
        {status ? <View style={[s.dot, c.mode !== 'idle' && { backgroundColor: color.accent }]} /> : null}
        <Text accessibilityLiveRegion="polite" style={s.statusText}>{status}</Text>
      </View>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel={c.micOn ? 'Mute microphone' : 'Unmute microphone'}
        onPress={toggleMic}
        style={({ pressed }) => [s.mic, c.micOn ? s.micOn : s.micOff, pressed && s.pressed]}
      >
        <Ionicons name={c.micOn ? 'mic' : 'mic-off'} size={28} color={c.micOn ? color.onAccent : color.danger} />
      </Pressable>
      <Text style={[s.micLabel, { color: c.micOn ? color.accent : color.danger }]}>{c.micOn ? 'MIC ON' : 'MIC OFF'}</Text>

      <View style={s.controls}>
        {c.messages.length ? <Button label="Clear chat" onPress={clear} /> : <View />}
        <Pressable
          accessibilityRole="switch"
          accessibilityLabel="Pamina’s voice"
          accessibilityState={{ checked: c.voiceOn }}
          onPress={c.toggleVoice}
          style={({ pressed }) => [s.speaker, pressed && s.pressed]}
        >
          <Ionicons name={c.voiceOn ? 'volume-high' : 'volume-mute'} size={22} color={c.voiceOn ? color.text : color.muted} />
        </Pressable>
      </View>

      <AiConsent
        open={asking}
        onClose={() => setAsking(false)}
        onAllow={() => {
          allowAi()
          setAsking(false)
          c.start()
        }}
      />
    </View>
  )
}

const useStyles = styles((color) => ({
  screen: { flex: 1, paddingHorizontal: 20, paddingTop: 20, paddingBottom: 10, alignItems: 'center' },
  greeting: { color: color.text, fontSize: 32, fontWeight: '700', textAlign: 'center' },
  name: { color: color.accent },
  middle: { flex: 1, minHeight: 112, alignSelf: 'stretch', alignItems: 'center', justifyContent: 'center' },
  talk: { alignSelf: 'stretch', flexGrow: 0, maxHeight: '42%' },
  talkInner: { gap: 8, paddingVertical: 8 },
  message: { borderRadius: 18, paddingHorizontal: 14, paddingVertical: 9, maxWidth: '85%' },
  user: { alignSelf: 'flex-end', backgroundColor: `${color.accent}26`, borderBottomRightRadius: 6 },
  assistant: { alignSelf: 'flex-start', backgroundColor: color.card, borderWidth: 1, borderColor: color.line, borderBottomLeftRadius: 6 },
  said: { color: color.text, fontSize: 16, lineHeight: 22 },
  interim: { opacity: 0.65 },
  note: { alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 6, borderRadius: 14, paddingHorizontal: 12, paddingVertical: 5, backgroundColor: `${color.accent}1a` },
  noteText: { color: color.accent, fontSize: 13, flexShrink: 1 },
  status: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 36 },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: color.muted },
  statusText: { color: color.muted, fontSize: 16, fontWeight: '500', textAlign: 'center', flexShrink: 1 },
  mic: { width: 68, height: 68, borderRadius: 34, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  micOn: { backgroundColor: color.accent, borderColor: color.accent },
  micOff: { backgroundColor: `${color.danger}1a`, borderColor: `${color.danger}80` },
  micLabel: { fontSize: 12, fontWeight: '600', marginTop: 6 },
  controls: { alignSelf: 'stretch', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 48 },
  speaker: { width: 48, height: 48, borderRadius: 24, borderWidth: 1, borderColor: color.line, backgroundColor: color.card, alignItems: 'center', justifyContent: 'center' },
  pressed: { opacity: 0.7 },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'center', padding: 20 },
  dialog: { backgroundColor: color.dark ? color.card : color.bg, borderRadius: 20, padding: 22, gap: 12 },
  dialogTitle: { color: color.text, fontSize: 20, fontWeight: '600' },
  body: { color: color.soft, fontSize: 15, lineHeight: 21 },
  strong: { color: color.text, fontWeight: '600' },
  link: { color: color.accent, textDecorationLine: 'underline' },
  row: { flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 6 },
  wrap: { flexWrap: 'wrap', gap: 8 },
  draft: { gap: 6, borderRadius: 18, borderWidth: 1, borderColor: color.accent, backgroundColor: color.card, padding: 14 },
}))
