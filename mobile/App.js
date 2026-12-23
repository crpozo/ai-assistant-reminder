import { StatusBar } from 'expo-status-bar'
import { useEffect, useState } from 'react'
import { View } from 'react-native'
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context'
import useGoogle, { askSignIn, ready, refreshEvents, settleSignIn } from '../src/lib/google.js'
import { whileOnScreen } from '../src/lib/onScreen.js'
import useUserData, { moveToGoogle } from '../src/lib/userData.js'
import AccountScreen from './src/AccountScreen.js'
import CalendarScreen from './src/CalendarScreen.js'
import ContactsScreen from './src/ContactsScreen.js'
import RemindersScreen from './src/RemindersScreen.js'
import SignInScreen from './src/SignInScreen.js'
import TabBar from './src/TabBar.js'
import TasksScreen from './src/TasksScreen.js'
import VoiceScreen from './src/VoiceScreen.js'
import useAlarms from './src/alarms.js'
import { useColors } from './src/theme.js'

const DATA = 'pamina' // where this phone keeps her data (the web uses the same name: src/App.jsx)
const ASKED_KEY = 'ceo-assistant:asked-sign-in'
const SCREENS = { calendar: CalendarScreen, reminders: RemindersScreen, tasks: TasksScreen, contacts: ContactsScreen, account: AccountScreen }

export default function App() {
  const [tab, setTab] = useState('pamina')
  const data = useUserData(DATA)
  const color = useColors()
  const { asking, profile, loaded, fresh } = useGoogle()
  useAlarms(data.reminders)

  useEffect(() => {
    ready()
    // The first time: the choice of account, or none
    if (!localStorage.getItem(ASKED_KEY)) {
      localStorage.setItem(ASKED_KEY, '1')
      if (!data.google.profile) askSignIn()
    }
    return whileOnScreen(refreshEvents, 60_000)
  }, [])

  // Just signed in: what she made on this phone goes to her Google Calendar
  const googleOn = Boolean(profile?.calendar && loaded)
  useEffect(() => {
    if (googleOn) moveToGoogle(DATA, { withReminders: fresh }).then(settleSignIn)
  }, [googleOn])

  const Screen = SCREENS[tab]
  return (
    <SafeAreaProvider>
      <StatusBar style={color.dark ? 'light' : 'dark'} />
      <SafeAreaView style={{ flex: 1, backgroundColor: color.bg }}>
        {asking ? (
          <SignInScreen />
        ) : (
          <>
            {/* Pamina stays there while she looks at something else: the conversation carries on */}
            <View style={{ flex: 1, display: tab === 'pamina' ? 'flex' : 'none' }}>
              <VoiceScreen data={data} active={tab === 'pamina'} />
            </View>
            {Screen && (
              <View style={{ flex: 1 }}>
                <Screen data={data} email={DATA} />
              </View>
            )}
            <TabBar tab={tab} onChange={setTab} />
          </>
        )}
      </SafeAreaView>
    </SafeAreaProvider>
  )
}
