// A dictated email address, made into one we can trust before anything is sent to it.
// Spanish speech recognition garbles addresses with English words in them ("ana arroba brightway
// punto e c" comes out as "Ana@Bright whey", "Ana@roba Brightwave.ec" or just "Ana"),
// so a dictated address is matched against the ones she already uses (her names list, memories,
// contacts), and a new one must have a real domain that receives mail.
import { resolveMx } from 'node:dns/promises'
import { EMAIL, editDistance, knownAddresses, spokenEmail } from './actions'

export interface Resolved {
  address?: string // the address to use, when we have one
  sure: boolean // safe to read back and use; false = ask her to say it again or type it
  heard: string
}

const letters = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z]/g, '')

// "@roba", "@arroba", "Arobaminful": the word "arroba" itself, half-heard, stuck to the domain
const ARROBA_BITS = /@\s*(a?r?r?oba|aroba)\s*/gi

/** Close enough for a misheard word: one letter off for short ones, about a third for long ones. */
const near = (a: string, b: string) => {
  if (!a || !b) return false
  if (a === b) return true
  const d = editDistance(a, b)
  return Math.max(a.length, b.length) <= 5 ? d <= 1 : d / Math.max(a.length, b.length) <= 0.36
}

/** Each known address with the names written next to it in the context ("- Carlos Pozo <carlos@x.com>"). */
function aliases(context: string): { address: string; names: string[] }[] {
  const out = new Map<string, Set<string>>()
  for (const address of knownAddresses(context)) out.set(address, new Set([letters(address.split('@')[0])]))
  for (const line of context.split('\n')) {
    const found = line.match(/[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}/i)
    if (!found) continue
    const address = found[0].toLowerCase()
    const words = line
      .replace(found[0], ' ')
      .split(/[^\p{L}]+/u)
      .map(letters)
      .filter((w) => w.length >= 3 && !/^(email|correo|mail|names|she|uses|her|the|and|del|las|los)$/.test(w))
    for (const w of words) out.get(address)?.add(w)
  }
  return [...out].map(([address, names]) => ({ address, names: [...names] }))
}

async function receivesMail(domain: string): Promise<boolean> {
  try {
    const mx = await Promise.race([resolveMx(domain), new Promise<never>((_, no) => setTimeout(() => no(new Error('timeout')), 1500))])
    return mx.length > 0
  } catch {
    return false
  }
}

export async function resolveAddress(raw: string, context = ''): Promise<Resolved> {
  const heard = raw.trim().slice(0, 160)
  const known = aliases(context)
  const written = spokenEmail(heard.replace(ARROBA_BITS, '@'), context)

  if (EMAIL.test(written)) {
    if (known.some((k) => k.address === written)) return { address: written, sure: true, heard }
    // A known person at a misheard domain ("brightwave.ec" for "brightway.ec")
    const [user, domain] = written.split('@')
    const byDomain = known.filter((k) => {
      const [ku, kd] = k.address.split('@')
      return near(letters(user), letters(ku)) && near(letters(domain.split('.')[0]), letters(kd.split('.')[0]))
    })
    if (byDomain.length === 1) return { address: byDomain[0].address, sure: true, heard }
    // A new address: only if its domain really receives mail
    if (await receivesMail(domain)) return { address: written, sure: true, heard }
    return { address: written, sure: false, heard }
  }

  // No usable address: a person's name ("a Carlos") or a name with a garbled domain ("Carlos@Mful touch")
  const [userPart, domainPart = ''] = written.split('@')
  const domainName = letters(domainPart.split('.')[0])
  // Her words one by one ("Carlos Arobaminful punto": the joined-up spelling hides the name)
  const words = [userPart, ...heard.split(/[\s@]+/)].map(letters).filter((w) => w.length >= 3)
  const byName = known.filter((k) => k.names.some((n) => words.some((w) => near(w, n))))
  if (byName.length === 1) return { address: byName[0].address, sure: true, heard }
  if (byName.length > 1 && domainName) {
    const ranked = byName
      .map((k) => ({ k, d: editDistance(domainName, letters(k.address.split('@')[1].split('.')[0])) }))
      .sort((a, b) => a.d - b.d)
    if (ranked[0].d < ranked[1].d) return { address: ranked[0].k.address, sure: true, heard }
  }
  return { sure: false, heard }
}

/** The address the way it's said out loud, so she can check it by ear ("ana arroba empresa punto e c"). */
export function spokenAddress(address: string, spanish: boolean): string {
  const [user, domain] = address.split('@')
  const say = (part: string) =>
    part
      .split(/([._-])/)
      .map((p) => {
        if (p === '.') return spanish ? ' punto ' : ' dot '
        if (p === '_') return spanish ? ' guion bajo ' : ' underscore '
        if (p === '-') return spanish ? ' guion ' : ' dash '
        return p
      })
      .join('')
  const labels = domain.split('.')
  const tld = labels.pop() ?? ''
  const spokenTld = ['com', 'net', 'org'].includes(tld) ? tld : tld.split('').join(' ')
  return `${say(user)} ${spanish ? 'arroba' : 'at'} ${say(labels.join('.'))} ${spanish ? 'punto' : 'dot'} ${spokenTld}`.replace(/\s+/g, ' ').trim()
}
