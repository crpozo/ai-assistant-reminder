// Phone numbers for reminders by text message, in the international form the server uses (+13055550123).
// Same rules as the server (infra/lambda/sms.ts): US and Canada by default, Ecuador when her clock is there.
export function toPhone(raw, tz = Intl.DateTimeFormat().resolvedOptions().timeZone ?? '') {
  if (typeof raw !== 'string') return undefined
  const digits = raw.replace(/\D/g, '')
  if (/^\s*\+/.test(raw)) return digits.length >= 8 && digits.length <= 15 ? `+${digits}` : undefined
  if (/^09\d{8}$/.test(digits) && /Guayaquil|Galapagos/.test(tz)) return `+593${digits.slice(1)}`
  if (/^5939\d{8}$/.test(digits)) return `+${digits}`
  if (/^[2-9]\d{9}$/.test(digits)) return `+1${digits}`
  if (/^1[2-9]\d{9}$/.test(digits)) return `+${digits}`
  return undefined
}

/** The way it is shown: "+1 305 555 0123". */
export function showPhone(phone = '') {
  const us = phone.match(/^\+1(\d{3})(\d{3})(\d{4})$/)
  if (us) return `+1 ${us[1]} ${us[2]} ${us[3]}`
  const ec = phone.match(/^\+593(\d{2})(\d{3})(\d{4})$/)
  return ec ? `+593 ${ec[1]} ${ec[2]} ${ec[3]}` : phone
}
