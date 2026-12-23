// The pieces every screen is made of.
import Ionicons from '@expo/vector-icons/Ionicons'
import DateTimePicker, { DateTimePickerAndroid } from '@react-native-community/datetimepicker'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Alert, AppState, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native'
import { SafeAreaProvider, SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { styles, useColors } from './theme.js'

/** kind: ghost, primary or danger. */
export function Button({ label, onPress, kind = 'ghost', disabled, style }) {
  const s = useStyles()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: Boolean(disabled) }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [s.button, s[kind], disabled && s.disabled, pressed && s.pressed, style]}
    >
      <Text style={[s.buttonText, s[`${kind}Text`]]}>{label}</Text>
    </Pressable>
  )
}

const UNDO_MS = 6000
/**
 * Deleting that can be taken back: it goes from the screen at once, and is really deleted a few seconds later, or on
 * leaving the screen. Returns { gone (its id), deleted (for Screen), del(id, name) }.
 */
export function useDelete(remove) {
  const [deleted, setDeleted] = useState(null) // { id, name }
  const waiting = useRef(null) // { id, timer }
  const removeRef = useRef(remove)
  removeRef.current = remove
  const settle = useCallback((really) => {
    const w = waiting.current
    if (!w) return
    clearTimeout(w.timer)
    waiting.current = null
    if (really) removeRef.current(w.id)
    setDeleted(null)
  }, [])
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => state === 'background' && settle(true))
    return () => {
      sub.remove()
      settle(true)
    }
  }, [settle])
  const del = (id, name) => {
    settle(true)
    waiting.current = { id, timer: setTimeout(() => settle(true), UNDO_MS) }
    setDeleted({ id, name })
  }
  return { gone: deleted?.id, deleted: deleted && { name: deleted.name, undo: () => settle(false) }, del }
}

/** A screen with its title, an "add" button (or one to go back) and what it lists. deleted: what can still be taken back (see useDelete). */
export function Screen({ title, onAdd, addLabel, onBack, deleted, children }) {
  const s = useStyles()
  const color = useColors()
  return (
    <View style={s.screen}>
      <View style={s.header}>
        {onBack && <IconButton icon="chevron-back" label="Back" size={26} tint={color.text} onPress={onBack} />}
        <Text accessibilityRole="header" style={[s.title, onBack && s.fill]}>{title}</Text>
        {onAdd && (
          <Pressable accessibilityRole="button" accessibilityLabel={addLabel} onPress={onAdd} hitSlop={4} style={({ pressed }) => [s.button, s.primary, s.add, pressed && s.pressed]}>
            <Ionicons name="add" size={22} color={color.onAccent} />
            <Text style={[s.buttonText, s.primaryText]}>Add</Text>
          </Pressable>
        )}
      </View>
      <ScrollView contentContainerStyle={[s.content, deleted && s.aboveUndo]}>{children}</ScrollView>
      {deleted && (
        <View accessibilityLiveRegion="polite" style={s.undoBar}>
          <Text numberOfLines={1} style={s.undoText}>Deleted “{deleted.name}”</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Undo" onPress={deleted.undo} hitSlop={8} style={({ pressed }) => [s.undo, pressed && s.pressed]}>
            <Text style={s.undoLabel}>Undo</Text>
          </Pressable>
        </View>
      )}
    </View>
  )
}

export function IconButton({ icon, label, onPress, tint, size = 20 }) {
  const s = useStyles()
  const color = useColors()
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} hitSlop={4} style={({ pressed }) => [s.icon, pressed && s.pressed]}>
      <Ionicons name={icon} size={size} color={tint ?? color.muted} />
    </Pressable>
  )
}

export const Heading = ({ children }) => <Text accessibilityRole="header" style={useStyles().heading}>{children}</Text>
export const Note = ({ children, style }) => <Text style={[useStyles().note, style]}>{children}</Text>
export const Empty = ({ children }) => <Text style={useStyles().empty}>{children}</Text>
export const Card = ({ children, style }) => <View style={[useStyles().card, style]}>{children}</View>

/** Something to fill in, sliding up over the screen. changed: she wrote something that closing it would lose. */
export function Sheet({ open, title, onClose, onSave, canSave, changed, saveLabel = 'Add', children }) {
  const s = useStyles()
  const close = () =>
    changed
      ? Alert.alert('Discard what you wrote?', '', [{ text: 'Keep writing', style: 'cancel' }, { text: 'Discard', style: 'destructive', onPress: onClose }], { cancelable: true })
      : onClose()
  return (
    <Modal visible={open} animationType="slide" presentationStyle="pageSheet" onRequestClose={close}>
      <SafeAreaProvider>
        <SafeAreaView style={s.sheet}>
          <View style={s.sheetBar}>
            <Button label="Cancel" onPress={close} />
            <Text accessibilityRole="header" numberOfLines={1} style={s.sheetTitle}>{title}</Text>
            <Button label={saveLabel} kind="primary" disabled={!canSave} onPress={onSave} />
          </View>
          <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={s.fill}>
            <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.form}>{children}</ScrollView>
          </KeyboardAvoidingView>
        </SafeAreaView>
      </SafeAreaProvider>
    </Modal>
  )
}

/** What can be done with one thing: a short list at the bottom of the screen. options: [{ icon, label, onPress, checked, danger }]. */
export function Menu({ title, options, onClose }) {
  const { bottom } = useSafeAreaInsets()
  const s = useStyles()
  const color = useColors()
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <Pressable accessibilityLabel="Close" onPress={onClose} style={s.behind} />
      <View style={[s.menu, { paddingBottom: 12 + bottom }]}>
        <Text accessibilityRole="header" numberOfLines={2} style={s.menuTitle}>{title}</Text>
        {options.map(({ icon, label, onPress, checked, danger }) => (
          <Pressable
            key={label}
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityState={{ selected: Boolean(checked) }}
            onPress={() => {
              onClose()
              // (an iPhone opens nothing over a screen that is still closing)
              setTimeout(onPress, Platform.OS === 'ios' ? 400 : 0)
            }}
            style={({ pressed }) => [s.menuItem, pressed && s.pressed]}
          >
            <Ionicons name={icon} size={22} color={danger ? color.danger : checked ? color.accent : color.muted} />
            <Text style={[s.menuText, danger && { color: color.danger }, checked && { color: color.accent, fontWeight: '600' }]}>{label}</Text>
            {checked && <Ionicons name="checkmark" size={20} color={color.accent} />}
          </Pressable>
        ))}
      </View>
    </Modal>
  )
}

export function Field({ label, ...props }) {
  const s = useStyles()
  const color = useColors()
  return (
    <View style={s.field}>
      <Text style={s.label}>{label}</Text>
      <TextInput accessibilityLabel={label} placeholderTextColor={color.muted} keyboardAppearance={color.dark ? 'dark' : 'light'} style={[s.input, props.multiline && s.tall]} {...props} />
    </View>
  )
}

/** One of a few options: [[value, label], …]. */
export function Choice({ label, options, value, onChange }) {
  const s = useStyles()
  return (
    <View style={s.field}>
      {label && <Text style={s.label}>{label}</Text>}
      <View accessibilityRole="radiogroup" style={s.choices}>
        {options.map(([v, text]) => (
          <Pressable key={v} accessibilityRole="radio" accessibilityState={{ checked: v === value }} onPress={() => onChange(v)} style={[s.choice, v === value && s.chosen]}>
            <Text style={[s.choiceText, v === value && s.primaryText]}>{text}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  )
}

/** A day or a time, with the phone's own picker. `value` is a Date; `text` how it reads. mode: date or time. */
export function When({ label, mode, value, text, onChange }) {
  const s = useStyles()
  const color = useColors()
  const picker = { mode, value, onValueChange: (_, date) => onChange(date) }
  return (
    <View style={[s.field, s.when]}>
      <Text style={s.label}>{label}</Text>
      {Platform.OS === 'ios' ? (
        <DateTimePicker {...picker} display="compact" themeVariant={color.dark ? 'dark' : 'light'} accentColor={color.accent} />
      ) : (
        <Pressable accessibilityRole="button" accessibilityLabel={`${label}: ${text}`} onPress={() => DateTimePickerAndroid.open(picker)} style={s.pick}>
          <Text style={s.pickText}>{text}</Text>
        </Pressable>
      )}
    </View>
  )
}

const useStyles = styles((color) => ({
  fill: { flex: 1 },
  screen: { flex: 1 },
  add: { flexDirection: 'row', gap: 4, paddingLeft: 12, paddingRight: 16 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingLeft: 20, paddingRight: 12, minHeight: 60 },
  title: { color: color.text, fontSize: 28, fontWeight: '700' },
  content: { paddingHorizontal: 20, paddingBottom: 28, gap: 10 },
  aboveUndo: { paddingBottom: 92 },
  undoBar: { position: 'absolute', left: 16, right: 16, bottom: 14, flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 52, borderRadius: 16, paddingLeft: 18, paddingRight: 6, backgroundColor: color.dark ? '#e2e8f0' : '#0f172a' },
  undoText: { flex: 1, color: color.dark ? '#0f172a' : '#ffffff', fontSize: 15 },
  undo: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 14 },
  undoLabel: { color: color.dark ? '#0f172a' : '#ffffff', fontSize: 16, fontWeight: '700', textDecorationLine: 'underline' },
  icon: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  heading: { color: color.muted, fontSize: 14, fontWeight: '600', marginTop: 10 },
  note: { color: color.muted, fontSize: 14, lineHeight: 20 },
  empty: { color: color.muted, fontSize: 16, lineHeight: 23, textAlign: 'center', paddingVertical: 48, paddingHorizontal: 16 },
  card: { backgroundColor: color.card, borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, borderColor: color.line, padding: 14 },
  button: { minHeight: 44, justifyContent: 'center', alignItems: 'center', borderRadius: 22, paddingHorizontal: 18, borderWidth: 1, borderColor: color.line },
  ghost: {},
  buttonText: { color: color.soft, fontSize: 15, fontWeight: '500' },
  ghostText: {},
  primary: { backgroundColor: color.accent, borderColor: color.accent },
  primaryText: { color: color.onAccent, fontWeight: '600' },
  danger: { backgroundColor: '#be123c', borderColor: '#be123c' },
  dangerText: { color: '#fff', fontWeight: '600' },
  disabled: { opacity: 0.4 },
  pressed: { opacity: 0.7 },
  sheet: { flex: 1, backgroundColor: color.bg },
  sheetBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, padding: 14 },
  sheetTitle: { color: color.text, fontSize: 17, fontWeight: '600', flexShrink: 1 },
  behind: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.45)' },
  menu: { position: 'absolute', left: 0, right: 0, bottom: 0, backgroundColor: color.dark ? color.card : color.bg, borderTopLeftRadius: 20, borderTopRightRadius: 20, paddingHorizontal: 12, paddingTop: 18 },
  menuTitle: { color: color.text, fontSize: 17, fontWeight: '600', paddingHorizontal: 12, paddingBottom: 8 },
  menuItem: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 52, paddingHorizontal: 12 },
  menuText: { flex: 1, color: color.text, fontSize: 17 },
  form: { padding: 20, gap: 20 },
  field: { gap: 8 },
  label: { color: color.soft, fontSize: 15, fontWeight: '500' },
  input: { color: color.text, fontSize: 17, backgroundColor: color.card, borderRadius: 12, borderWidth: 1, borderColor: color.line, paddingHorizontal: 14, minHeight: 50 },
  tall: { minHeight: 140, paddingVertical: 12, textAlignVertical: 'top' },
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  choice: { minHeight: 44, justifyContent: 'center', borderRadius: 22, paddingHorizontal: 16, borderWidth: 1, borderColor: color.line, backgroundColor: color.card },
  chosen: { backgroundColor: color.accent, borderColor: color.accent },
  choiceText: { color: color.soft, fontSize: 15, fontWeight: '500' },
  when: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 44 },
  pick: { minHeight: 44, justifyContent: 'center', borderRadius: 12, paddingHorizontal: 16, backgroundColor: color.card, borderWidth: 1, borderColor: color.line },
  pickText: { color: color.accent, fontSize: 17 },
}))
