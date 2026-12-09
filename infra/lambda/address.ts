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

// The app's own sender and reply-to are not hers: "Hola Pamina" must never pick Pamina's address
const OWN = `${process.env.MAIL_FROM ?? ''} ${process.env.MAIL_REPLY_TO ?? ''}`.toLowerCase()
const herAddresses = (context: string) => knownAddresses(context).filter((a) => !OWN.includes(a))

/** Each known address with the names written next to it in the context ("- Carlos Pozo <carlos@x.com>"). */
function aliases(context: string): { address: string; names: string[] }[] {
  const out = new Map<string, Set<string>>()
  for (const address of herAddresses(context)) out.set(address, new Set([letters(address.split('@')[0])]))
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

// Where a dictated address starts: "@", "arroba" (often half-heard as "roba", "aroba"), or English "at"
// (only when a domain follows: "at 3 pm" is a time)
const CUE = /@|\b(arroba|aroba|arova|roba)\b|\bat\b/i
const NOT_USER = /^(a|al|el|la|de|del|para|to|for|is|es|que|correo|email|mail|recordatorio|reminder|un|una|me|mi|my|send|manda|mandar|roba|aroba|arroba|at|punto|dot)$/i
const AFTER_END = /^(que|para|y|and|that|to|el|la|las|los|del|for|with|con|por|de)$/i
const TLDS = ['ec', 'com', 'es', 'net', 'org', 'com.ec', 'io', 'co', 'us']
const DOTTED = /\b(dot|punto)\b|\w\.\w|\w\.\s*$/i

/** The words around a dictated address in one message: the name before the cue and the domain words after it. */
function segment(text: string): { user?: string; after: string; whole: string } | undefined {
  const m = text.match(CUE)
  if (!m || m.index === undefined) return undefined
  const after = text
    .slice(m.index + m[0].length)
    .split(/\s+/)
    .filter(Boolean)
  const stop = after.findIndex((w, i) => i > 0 && AFTER_END.test(w.replace(/[.,]/g, '')))
  const tail = (stop > 0 ? after.slice(0, stop) : after.slice(0, 7)).join(' ')
  if (/^at$/i.test(m[0]) && !DOTTED.test(tail)) return undefined
  const before = text.slice(0, m.index).trim().split(/\s+/).pop() ?? ''
  const user = letters(before)
  return { user: user.length >= 2 && !NOT_USER.test(user) ? user : undefined, after: tail, whole: `${before} @ ${tail}` }
}

/** The domain she dictated: a known one that sounds alike, or a real one (with a mail server), completing a misheard ending. */
async function domainFrom(after: string, context: string): Promise<string | undefined> {
  const domain = spokenEmail(`x @ ${after}`, context).split('@')[1]
  if (!domain) return undefined
  const labels = domain.split('.').filter(Boolean)
  const name = labels[0]
  if (!name || name.length < 3) return undefined
  const known = [...new Set(herAddresses(context).map((a) => a.split('@')[1]))]
  const alike = known.filter((d) => near(letters(name), letters(d.split('.')[0])))
  if (alike.length === 1) return alike[0]
  if (labels.length >= 2 && EMAIL.test(`x@${labels.join('.')}`) && (await receivesMail(labels.join('.')))) return labels.join('.')
  const said = labels.slice(1).join('.')
  const hits = (await Promise.all(TLDS.map(async (t) => ((await receivesMail(`${name}.${t}`)) ? t : '')))).filter(Boolean)
  if (hits.length === 1) return `${name}.${hits[0]}`
  // Several exist: the one whose ending starts like what was heard (".e" → .ec / .es)
  const like = hits.filter((t) => said && t[0] === said[0])
  return like.length === 1 ? `${name}.${like[0]}` : undefined
}

/**
 * An address she is dictating, possibly over several messages ("Ana@.sc" … "no" … "at bright way.e.").
 * turns: her recent messages, oldest first, the latest last. Undefined when the latest message isn't about an address.
 */
export async function guessAddress(turns: string[], context = ''): Promise<Resolved | undefined> {
  const recent = turns.slice(-6) // the name can come a few messages before the domain
  const latest = recent[recent.length - 1] ?? ''
  // The latest message dictates an address, or talks about the one dictated just before ("¿tienes clara la dirección?")
  const about = /\b(punto|dot|direcci[oó]n|correo|e-?mail|address)\b/i.test(latest)
  if (!segment(latest) && !(about && recent.slice(0, -1).some((t) => segment(t)))) return undefined
  const segs = recent
    .slice()
    .reverse()
    .map(segment)
    .filter((s): s is NonNullable<typeof s> => !!s)
  for (const s of segs) {
    const r = await resolveAddress(s.whole, context)
    if (r.sure) return { ...r, heard: latest }
  }
  const user = segs.find((s) => s.user)?.user
  let domain: string | undefined
  for (const s of segs) if ((domain = await domainFrom(s.after, context))) break
  if (user && domain) return { address: `${user}@${domain}`, sure: true, heard: latest }
  if (domain) {
    const there = herAddresses(context).filter((a) => a.endsWith(`@${domain}`))
    if (there.length === 1) return { address: there[0], sure: true, heard: latest }
  }
  // Only a name ("para Carlos"): one of the addresses she saved
  const byName = await resolveAddress(recent.join(' '), context)
  return byName.sure ? { ...byName, heard: latest } : { sure: false, heard: latest }
}
