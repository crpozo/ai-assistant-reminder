// Going to Google's or Apple's page and coming back, in the phone app: the phone shows it in its own secure
// browser and hands the answer to this app.
import * as Crypto from 'expo-crypto'
import * as WebBrowser from 'expo-web-browser'

const LINK = 'heyreminders://signin'

export const onWeb = false
export const origin = () => 'https://heyreminders.com'
export const startOver = () => {}
export const isPhoneApp = () => true

let proof = {}
/**
 * What only this phone knows about the sign-in it starts. Another app could claim the same link and be handed
 * the answer: the server only accepts it together with the `verifier`, which never leaves this app until then.
 */
export async function startProof() {
  const nonce = Crypto.randomUUID().replaceAll('-', '')
  const verifier = Crypto.randomUUID() + Crypto.randomUUID()
  const hash = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, verifier, { encoding: Crypto.CryptoEncoding.BASE64 })
  proof = { nonce, verifier }
  return { nonce, extra: `&challenge=${hash.replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')}` }
}
export function takeProof() {
  const kept = proof
  proof = {}
  return kept
}

/** Opens the page and resolves with what it answered (null: she closed it). */
export async function openPage(url) {
  const result = await WebBrowser.openAuthSessionAsync(`${url}&app=1`, LINK)
  return result.type === 'success' ? new URLSearchParams(result.url.split('?')[1] ?? '') : null
}

export const takeReturn = () => null
export const onReturn = () => {}
