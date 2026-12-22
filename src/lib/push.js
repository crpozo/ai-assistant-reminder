// The phone app only: this phone gets her reminders as notifications, even with the app closed.
// Signed in, the app asks for permission (the phone shows its question once) and gives the server the phone's token
// from Apple or Google; signing out takes it back. On the web nothing here runs.
import { googleFetch, loadGoogleSession } from './api.js'

const TOKEN_KEY = 'ceo-assistant:push-token'
// Undefined on the web, and in an app installed before it had notifications
const plugin = () => (typeof window !== 'undefined' && window.Capacitor?.isNativePlatform?.() ? window.Capacitor.Plugins?.PushNotifications : undefined)

let listening = false
/** Signed in: register this phone. Also on every start, because the token changes now and then. */
export async function registerPush() {
  const push = plugin()
  if (!push) return
  try {
    if (!listening) {
      listening = true
      await push.addListener('registration', ({ value }) => save(value))
      await push.addListener('registrationError', (err) => console.warn('No notifications on this phone', err?.error))
    }
    // Android only: what its settings call these notifications, and that they pop up and ring
    if (window.Capacitor.getPlatform() === 'android')
      await push.createChannel({ id: 'reminders', name: 'Reminders', importance: 5, visibility: 0, vibration: true })
    let { receive } = await push.checkPermissions()
    if (receive.startsWith('prompt')) ({ receive } = await push.requestPermissions())
    if (receive === 'granted') await push.register() // the token arrives at the listener above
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
  const push = plugin()
  if (!push) return
  const token = localStorage.getItem(TOKEN_KEY)
  localStorage.removeItem(TOKEN_KEY)
  await Promise.allSettled([token && googleFetch('/devices', { method: 'DELETE', body: { token } }), push.unregister()])
}
