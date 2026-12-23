import Ionicons from '@expo/vector-icons/Ionicons'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { styles, useColors } from './theme.js'

const TABS = [
  ['pamina', 'Pamina', 'mic'],
  ['calendar', 'Calendar', 'calendar'],
  ['reminders', 'Reminders', 'notifications'],
  ['tasks', 'Tasks', 'checkmark-circle'],
  ['contacts', 'Contacts', 'people'],
  ['account', 'Account', 'person-circle'],
]

export default function TabBar({ tab, onChange }) {
  const s = useStyles()
  const color = useColors()
  return (
    <View accessibilityRole="tablist" style={s.bar}>
      {TABS.map(([id, label, icon]) => {
        const on = tab === id
        return (
          <Pressable key={id} accessibilityRole="tab" accessibilityLabel={label} accessibilityState={{ selected: on }} onPress={() => onChange(id)} style={s.tab}>
            <Ionicons name={on ? icon : `${icon}-outline`} size={24} color={on ? color.accent : color.muted} />
            <Text maxFontSizeMultiplier={1.2} numberOfLines={1} style={[s.label, on && s.on]}>{label}</Text>
          </Pressable>
        )
      })}
    </View>
  )
}

const useStyles = styles((color) => ({
  bar: { flexDirection: 'row', borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.line },
  tab: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 2, minHeight: 56 },
  label: { color: color.muted, fontSize: 11 },
  on: { color: color.accent },
}))
