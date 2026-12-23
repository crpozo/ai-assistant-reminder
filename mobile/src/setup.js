// What the code shared with the web expects to find in a browser, from the phone.
import 'expo-sqlite/localStorage/install'
import * as Crypto from 'expo-crypto'
import * as Notifications from 'expo-notifications'

globalThis.crypto ??= {}
globalThis.crypto.randomUUID ??= Crypto.randomUUID

// A reminder that comes while she is in the app shows and sounds too
Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false }),
})
