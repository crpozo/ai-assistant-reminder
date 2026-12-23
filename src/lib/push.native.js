// This phone gets her reminders as notifications, even with the app closed. Signed in, the server is given the
// phone's token from Apple or Google; signing out takes it back.
import * as Notifications from 'expo-notifications'
import { Platform } from 'react-native'
import { googleFetch, loadGoogleSession } from './api.js'

const TOKEN_KEY = 'ceo-assistant:push-token'
export const CHANNEL = 'reminders' // the server names it too (infra/lambda/push.ts)

/** May this phone show notifications? Asks her the first time (the phone shows its question once). */
let asking
export const allowNotifications = () => (asking ??= allow().finally(() => (asking = undefined)))
async function allow() {
  // Android only: what its settings call these notifications, and that they pop up and ring
  if (Platform.OS === 'android')
    await Notifications.setNotificationChannelAsync(CHANNEL, { name: 'Reminders', importance: Notifications.AndroidImportance.MAX, vibrationPattern: [0, 250, 250, 250] })
  let status = await Notifications.getPermissionsAsync()
  if (!status.granted && status.canAskAgain) status = await Notifications.requestPermissionsAsync()
  return status.granted
}

let listening = false
/** Signed in: register this phone. Also on every start, because the token changes now and then. */
export async function registerPush() {
  try {
    if (!(await allowNotifications())) return
    if (!listening) {
      listening = true
      Notifications.addPushTokenListener(({ data }) => save(data))
    }
    await save((await Notifications.getDevicePushTokenAsync()).data)
  } catch (err) {
    console.warn('Notifications could not be set up', err?.message)
  }
}

async function save(token) {
  if (!loadGoogleSession()) return // signed out meanwhile
  try {
    localStorage.setItem(TOKEN_KEY, token)
    await googleFetch('/devices', { method: 'POST', body: { token } })
  } catch (err) {
    console.warn('This phone could not be registered; trying again when the app opens', err?.message)
  }
}

/** Signing out (while her session still works): this phone stops getting her reminders. */
export async function unregisterPush() {
  const token = localStorage.getItem(TOKEN_KEY)
  localStorage.removeItem(TOKEN_KEY)
  if (token) await googleFetch('/devices', { method: 'DELETE', body: { token } }).catch(() => {})
}
