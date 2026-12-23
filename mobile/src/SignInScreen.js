import Ionicons from '@expo/vector-icons/Ionicons'
import * as AppleAuthentication from 'expo-apple-authentication'
import { useEffect } from 'react'
import { BackHandler, Image, Platform, Pressable, ScrollView, Text } from 'react-native'
import useGoogle, { closeSignIn, signIn, signInWithAppleCode } from '../../src/lib/google.js'
import { Button, Note } from './ui.js'
import { styles, useColors } from './theme.js'

// On an iPhone, Apple's own window; its code becomes the session. On Android, Apple's page.
async function withApple() {
  if (Platform.OS !== 'ios') return signIn('apple')
  const { FULL_NAME, EMAIL } = AppleAuthentication.AppleAuthenticationScope
  let answer
  try {
    answer = await AppleAuthentication.signInAsync({ requestedScopes: [FULL_NAME, EMAIL] })
  } catch (err) {
    if (err.code === 'ERR_REQUEST_CANCELED') return // she closed it
  }
  // Apple says her name only the first time
  await signInWithAppleCode(answer?.authorizationCode, [answer?.fullName?.givenName, answer?.fullName?.familyName].filter(Boolean).join(' '))
}

/** The choice of account. Opened by "Sign in", and by itself the first time the app starts. */
export default function SignInScreen() {
  const s = useStyles()
  const color = useColors()
  const { error } = useGoogle()
  useEffect(() => {
    const back = BackHandler.addEventListener('hardwareBackPress', () => (closeSignIn(), true))
    return () => back.remove()
  }, [])
  return (
    <ScrollView contentContainerStyle={s.screen}>
      <Image source={require('../assets/icon.png')} style={s.logo} accessible={false} />
      <Text accessibilityRole="header" style={s.title}>Sign in to keep your data</Text>
      <Note style={s.text}>
        Your reminders, tasks and contacts are saved to your account and are the same on every device. Without an account they stay on this phone only.
      </Note>
      {error ? <Text accessibilityRole="alert" style={s.error}>{error}</Text> : null}
      {Platform.OS === 'ios' ? (
        <AppleAuthentication.AppleAuthenticationButton
          buttonType={AppleAuthentication.AppleAuthenticationButtonType.CONTINUE}
          buttonStyle={AppleAuthentication.AppleAuthenticationButtonStyle[color.dark ? 'WHITE' : 'BLACK']}
          cornerRadius={12}
          style={s.apple}
          onPress={withApple}
        />
      ) : (
        <Pressable accessibilityRole="button" onPress={withApple} style={({ pressed }) => [s.provider, !color.dark && s.black, pressed && s.pressed]}>
          <Ionicons name="logo-apple" size={21} color={color.dark ? '#000' : '#fff'} />
          <Text style={[s.providerText, !color.dark && s.onBlack]}>Continue with Apple</Text>
        </Pressable>
      )}
      <Pressable accessibilityRole="button" onPress={() => signIn('google')} style={({ pressed }) => [s.provider, pressed && s.pressed]}>
        <Image source={require('../assets/google.png')} style={s.google} accessible={false} />
        <Text style={s.providerText}>Continue with Google</Text>
      </Pressable>
      <Note style={s.text}>Google also connects your Google Calendar. With Apple you can connect it later.</Note>
      <Button label="Not now" onPress={closeSignIn} style={s.later} />
    </ScrollView>
  )
}

const useStyles = styles((color) => ({
  screen: { flexGrow: 1, justifyContent: 'center', padding: 28, gap: 14 },
  logo: { width: 76, height: 76, borderRadius: 18, alignSelf: 'center', marginBottom: 6 },
  title: { color: color.text, fontSize: 26, fontWeight: '700', textAlign: 'center' },
  text: { textAlign: 'center' },
  error: { color: color.danger, fontSize: 15, textAlign: 'center' },
  apple: { height: 50, marginTop: 8 },
  provider: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, minHeight: 50, borderRadius: 12, backgroundColor: '#fff', borderWidth: 1, borderColor: '#cbd5e1' },
  black: { backgroundColor: '#000', borderColor: '#000' },
  onBlack: { color: '#fff' },
  providerText: { color: '#1f1f1f', fontSize: 18, fontWeight: '600' },
  google: { width: 20, height: 20 },
  pressed: { opacity: 0.8 },
  later: { borderColor: 'transparent' },
}))
