// Where this device keeps her session. (the phone app: sessionStore.native.js)
const KEY = 'ceo-assistant:google'
export const readSession = () => localStorage.getItem(KEY)
export const writeSession = (text) => localStorage.setItem(KEY, text)
export const dropSession = () => localStorage.removeItem(KEY)
