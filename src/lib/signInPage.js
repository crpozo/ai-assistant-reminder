// Going to Google's or Apple's page and coming back, on the web and in the app that shows the web.
// (the phone app: signInPage.native.js)
const NONCE_KEY = 'ceo-assistant:google-nonce'

/** This is a web page: it can be opened in several tabs, reloaded, and left for the sign-in page. */
export const onWeb = typeof window !== 'undefined'
export const origin = () => window.location.origin
/** Start over with nothing of hers in memory. */
export const startOver = () => window.location.reload()

/** The phone app's own plugins (see capacitor.config.json), or undefined on the web. */
export const isPhoneApp = () => Boolean(native())
const native = () => (typeof window !== 'undefined' && window.Capacitor?.isNativePlatform?.() ? window.Capacitor.Plugins : undefined)

/** What only this device knows about the sign-in it starts: { nonce, extra (for the address) }. */
export async function startProof() {
  const nonce = crypto.randomUUID().replaceAll('-', '')
  sessionStorage.setItem(NONCE_KEY, nonce)
  return { nonce, extra: '' }
}
/** …asked back once, when she returns: { nonce, verifier }. */
export function takeProof() {
  const nonce = sessionStorage.getItem(NONCE_KEY)
  sessionStorage.removeItem(NONCE_KEY)
  return { nonce }
}

/** Opens the page. The web leaves for it, and comes back as a new visit (see takeReturn). */
export async function openPage(url) {
  // In the phone app that page opens in the phone's browser (Google does not show it inside an app);
  // the app is handed the result back (see onReturn)
  if (native()) return void native().Browser.open({ url: `${url}&app=1` })
  window.location.assign(url)
}

/** Back from the page: what it answered (?google_code=…&nonce=… or ?google_error=…), taken off the address; or null. */
export function takeReturn() {
  const q = new URLSearchParams(window.location.search)
  if (!['google_code', 'google_connect', 'google_error'].some((k) => q.get(k))) return null
  window.history.replaceState(null, '', window.location.pathname + window.location.hash)
  return q
}

/** The app that shows the web: back through heyreminders://signin?google_code=… */
export function onReturn(cb) {
  native()?.App?.addListener('appUrlOpen', ({ url }) => {
    if (!/^heyreminders:\/\/signin/.test(url ?? '')) return
    native().Browser.close().catch(() => {})
    cb(new URLSearchParams(url.split('?')[1] ?? ''))
  })
}
