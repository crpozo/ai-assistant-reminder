// Her session, in the phone's encrypted store.
import * as SecureStore from 'expo-secure-store'

const KEY = 'session'
let kept // read once: the store is slower than memory
export const readSession = () => (kept === undefined ? (kept = SecureStore.getItem(KEY)) : kept)
export const writeSession = (text) => {
  kept = text
  // (reminders are also read with the phone locked)
  SecureStore.setItem(KEY, text, { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK })
}
export const dropSession = () => {
  kept = null
  SecureStore.deleteItemAsync(KEY).catch(() => {})
}
