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

// The app's own sender is not hers: "Hola Pamina" must never pick the app's address. Only addresses she saved count
// (the reply-to may be a real person's inbox: when she saved it as a contact, "mándale un correo a Pamina" is that contact)
const OWN = (process.env.MAIL_FROM ?? '').toLowerCase()
const herAddresses = (context: string) => {
  const saved = context.toLowerCase()
  return knownAddresses(context).filter((a) => saved.includes(a) && !OWN.includes(a))
}

/** Each known address with the names written next to it in the context ("- Carlos Pozo <carlos@x.com>"). */
function aliases(context: string): { address: string; names: string[] }[] {
  const out = new Map<string, Set<string>>()
  for (const address of herAddresses(context)) out.set(address, new Set([letters(address.split('@')[0])]))
  for (const line of context.split('\n')) {
    const found = line.match(/[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}/i)
    // A calendar event's line lists its guests: its words (the meeting's title, the other guests) are nobody's name
    if (!found || /^- \[e\d+\]/.test(line)) continue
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
  // ("Hola Pamina, …" at the start calls the assistant: that "Pamina" is nobody's name)
  const rest = heard.replace(/^[\s¿¡]*(?:(?:hola|hi|hey|oye|ok|okay)[\s,]+)?pamina(?!\p{L})[\s,.:;!?]*/iu, '')
  const said = rest.trim() ? rest : heard // just "Pamina" is the contact's name
  const words = [said === heard ? userPart : '', ...said.split(/[\s@]+/)].map(letters).filter((w) => w.length >= 3)
  // A name she said exactly wins over one that only sounds alike ("…for Luis: budget at ten and planning at two":
  // that "and" is not Ana)
  let byName = known.filter((k) => k.names.some((n) => words.includes(n)))
  if (!byName.length) byName = known.filter((k) => k.names.some((n) => words.some((w) => near(w, n))))
  // Her own address is never "Carlos" when a contact is called that (hers is carlos@…, the contact is Carlos <…>)
  const own = context.match(/^Her own email[^:]*: (\S+@\S+)$/m)?.[1]
  if (byName.length > 1 && byName.some((k) => k.address !== own)) byName = byName.filter((k) => k.address !== own)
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
      .split(/([._+-])/)
      .map((p) => {
        if (p === '+') return spanish ? ' más ' : ' plus '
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

const ACCENTS: Record<string, string> = { a: '[aá]', e: '[eé]', i: '[ií]', o: '[oó]', u: '[uúü]', n: '[nñ]' }
const loose = (part: string) => part.replace(/[^a-z0-9]/gi, '\\$&').replace(/[aeioun]/gi, (c) => ACCENTS[c.toLowerCase()])
const JOINT: Record<string, string> = {
  '.': '\\s*(?:punto|dot|\\.)\\s*',
  _: '\\s*(?:guion bajo|underscore|_)\\s*',
  '-': '\\s*(?:guion|dash|hyphen|-)\\s*',
  '+': '\\s*(?:m[aá]s|plus|\\+)\\s*',
}
const spokenPart = (part: string) => part.split(/([._+-])/).map((p) => JOINT[p] ?? loose(p)).join('')

/**
 * On screen an address is shown as it is written, whatever way the reply says it: "ana arroba empresa punto e c"
 * (how she hears it, to check it by ear) becomes ana@empresa.ec. Only addresses we know are put back.
 */
export function writtenAddresses(text: string, addresses: string[], sent: string[] = []): string {
  const known = new Set(addresses.map((a) => a.toLowerCase()))
  const pattern = (user: string, domain: string) => {
    const labels = domain.split('.')
    const tld = labels.pop() ?? ''
    return `${spokenPart(user)}\\s*(?:arroba|at|@)\\s*${spokenPart(labels.join('.'))}\\s*(?:punto|dot|\\.)\\s*${tld.split('').map(loose).join('\\s*')}`
  }
  for (const address of known) {
    const [user, domain] = address.split('@')
    if (!user || !domain) continue
    text = text.replace(new RegExp(`(?<![\\p{L}\\d])${pattern(user, domain)}(?![\\p{L}\\d])`, 'giu'), address)
  }
  // The address this very turn sends to has a plus sign and the reply names only what follows it ("ana arroba…" for
  // success+ana@…): what she reads and hears is the address it really goes to
  for (const address of new Set(sent.map((a) => a.toLowerCase()))) {
    const [user, domain] = address.split('@')
    const tail = user?.includes('+') ? user.slice(user.lastIndexOf('+') + 1) : ''
    if (!tail || !domain || known.has(`${tail}@${domain}`)) continue
    text = text.replace(new RegExp(`(?<![\\p{L}\\d+._-])${pattern(tail, domain)}(?![\\p{L}\\d])`, 'giu'), address)
  }
  return text
}

/** For her voice every written address is said out loud ("ana arroba empresa punto e c"). */
export function spokenAddresses(text: string, spanish: boolean): string {
  return text.replace(/[a-z0-9._%+-]*[a-z0-9]@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}/gi, (a) => spokenAddress(a.toLowerCase(), spanish))
}

// Where a dictated address starts: "@", "arroba" (often half-heard as "roba", "aroba"), or English "at"
// (also heard as "add", "et"; only when a domain follows: "at 4:55" is a time, "add milk" a task)
const CUE = /@|\b(arroba|aroba|arova|roba|at|add|ad|et)\b/gi
const WEAK = /^(at|add|ad|et)$/i
const NOT_USER = /^(a|al|el|la|de|del|para|to|for|is|es|que|correo|email|mail|recordatorio|reminder|un|una|me|mi|my|send|manda|mandar|roba|aroba|arroba|at|punto|dot)$/i
const AFTER_END = /^(que|para|y|and|to|el|la|las|los|del|for|with|con|por|de|should|can|please)$/i
const TLDS = ['ec', 'com', 'es', 'net', 'org', 'com.ec', 'io', 'co', 'us']
const DOTTED = /\b(dot|punto|that|dat)\b|[a-z]\.\s*[a-z]|[a-z]\.\s*$/i
// What talk about an email sounds like: the address helpers only run then
const MAIL_TALK = /\b(e-?mail|correo|mail|arroba|address|direcci[oó]n)\b|@/i

const ENDING = /^(com|net|org|edu|gov|ec|es|io|co|us|mx|pe|cl|ar|uk|ai|app|dev)$/
/**
 * Where a dictated domain ends when she keeps talking ("…arroba brightway punto com diciéndole que llego tarde"):
 * the number of words up to and including its ending ("punto com", "dot e c", "punto com punto ec"), or 0.
 */
function domainEnd(words: string[]): number {
  const w = words.map((x) => x.toLowerCase().replace(/[.,;:?!]+$/, ''))
  let end = 0
  for (let i = 1; i < w.length - 1 && i < 8; i++) {
    if (!/^(punto|dot)$/.test(w[i])) continue
    if (ENDING.test(w[i + 1])) end = i + 2
    else if (/^[a-z]$/.test(w[i + 1]) && /^[a-z]$/.test(w[i + 2] ?? '') && ENDING.test(w[i + 1] + w[i + 2])) end = i + 3 // "e c"
    else if (end) break
    if (end && /[.,;:?!]$/.test(words[end - 1])) break // the sentence ended there
  }
  return end
}

/** The words around a dictated address in one message: the name before the cue and the domain words after it.
 * spoken: one of Pamina's own replies, whose sentences end with a full stop (the user's dots are part of the address). */
const SAID_CHAIN = /(?:[\p{L}0-9+_-]+\s+(?:punto|dot|guion bajo|underscore|guion|dash)\s+)+[\p{L}0-9+._-]+$/iu
const DICTATED_CHAIN = /(?:[\p{L}0-9+_-]+\s+(?:punto|dot|guion bajo|underscore|guion|dash|m[aá]s|plus)\s+)+[\p{L}0-9+._-]+$/iu
function segment(text: string, spoken = false): { user?: string; after: string; whole: string } | undefined {
  let best: { user?: string; after: string; whole: string } | undefined
  for (const m of text.matchAll(CUE)) {
    let rest = text.slice((m.index ?? 0) + m[0].length)
    if (spoken) rest = rest.split(/[?!]|\.\s+(?=[A-ZÁÉÍÓÚ¿¡])/)[0]
    // Already written as a domain ("Ana at brightway.ec. The subject is…"): the sentence after it is not part of it
    const written = /^\s*([a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)*\.[a-z]{2,6})(?=[.?!,;:]?(?:\s|$))/i.exec(rest)
    if (written) rest = written[1]
    const words = rest.split(/\s+/).filter(Boolean)
    const stop = words.findIndex((w, i) => i > 0 && AFTER_END.test(w.replace(/[.,?!]/g, '')))
    const end = written ? 0 : domainEnd(words)
    const tail = (end && (stop < 0 || end <= stop) ? words.slice(0, end) : stop > 0 ? words.slice(0, stop) : words.slice(0, 7)).join(' ')
    if (!/[a-z]{3}/i.test(tail) || /^\d/.test(tail)) continue
    if (WEAK.test(m[0]) && !DOTTED.test(tail)) continue
    const lead = text.slice(0, m.index).trim()
    const before = lead.split(/\s+/).pop() ?? ''
    // The part before the @ can be several words ("luis punto perez arroba…", and when she dictates it "juan más
    // trabajo arroba…"): all of it is the address, not just its last word
    const chain = lead.match(spoken ? SAID_CHAIN : DICTATED_CHAIN)?.[0] ?? before
    const user = chain === before ? letters(before) : spokenEmail(`${chain} @ example.com`).split('@')[0]
    best = { user: user.length >= 2 && !NOT_USER.test(user) ? user : undefined, after: tail, whole: `${chain} @ ${tail}` } // the last one wins
  }
  return best
}

/**
 * A saved address with a plus sign, written again where a reply says it aloud ("success plus ana at…",
 * "success más ana arroba…"): read as two words, the part before the plus is lost and it becomes another address.
 */
export function plusWritten(text: string, addresses: string[]): string {
  const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  let out = text
  for (const address of addresses) {
    const local = address.split('@')[0]
    const at = local.indexOf('+')
    const before = at > 0 ? local.slice(0, at).split(/[._-]/).pop() : ''
    const after = at > 0 ? local.slice(at + 1).split(/[._-]/)[0] : ''
    if (!before || !after) continue
    out = out.replace(new RegExp(`(?<![\\p{L}0-9])${esc(before)}\\s+(?:plus|m[aá]s)\\s+${esc(after)}(?![\\p{L}0-9])`, 'giu'), `${before}+${after}`)
  }
  return out
}

const CONTACT = /^- (.+?) <([^<>\s]+@[^<>\s]+)>/gmu
/** success+ana@x.com → ana@x.com: what is left when an address with a plus sign is said without its beginning */
const plusTail = (address: string) => {
  const [user, domain] = address.split('@')
  return user?.includes('+') && domain ? `${user.slice(user.lastIndexOf('+') + 1)}@${domain}` : ''
}
/** The saved contacts a reply names whose address has a plus sign: said in that reply, their address is said whole. */
export const namedWithPlus = (reply: string, context: string): string[] => contactsNamed(reply, context).filter((a) => plusTail(a))
const contactAddresses = (context: string) => [...context.matchAll(CONTACT)].map((m) => m[2].toLowerCase())
/** The saved contacts a sentence names, by a word of their name said exactly. */
function contactsNamed(text: string, context: string): string[] {
  const words = new Set(text.split(/[^\p{L}]+/u).map(letters).filter((w) => w.length >= 3))
  const out = new Set<string>()
  for (const [, name, address] of context.matchAll(CONTACT)) {
    if (name.split(/[^\p{L}]+/u).map(letters).some((n) => n.length >= 3 && words.has(n))) out.add(address.toLowerCase())
  }
  return [...out]
}

/** The domain she dictated: a known one that sounds alike, or a real one (with a mail server), completing a misheard ending. */
async function domainFrom(after: string, context: string): Promise<string | undefined> {
  const domain = spokenEmail(`x @ ${after.replace(/\b(that|dat)\b/gi, 'dot')}`, context).split('@')[1]
  if (!domain) return undefined
  const labels = domain.split('.').filter(Boolean)
  if (!labels.length) return undefined
  // "Bright. Way. EC": the dots she paused at aren't all part of the address
  const last = labels.length > 1 ? labels[labels.length - 1] : ''
  const names = [...new Set([labels[0], labels.length > 2 ? labels.slice(0, -1).join('') : '', last ? '' : labels.join('')])].filter((n) => n.length >= 3)
  const known = [...new Set(herAddresses(context).map((a) => a.split('@')[1]))]
  for (const name of names) {
    const alike = known.filter((d) => near(letters(name), letters(d.split('.')[0])))
    if (alike.length === 1) return alike[0]
  }
  for (const full of [labels.join('.'), names[1] && last ? `${names[1]}.${last}` : '']) {
    if (full && EMAIL.test(`x@${full}`) && (await receivesMail(full))) return full
  }
  for (const name of names) {
    const hits = (await Promise.all(TLDS.map(async (t) => ((await receivesMail(`${name}.${t}`)) ? t : '')))).filter(Boolean)
    if (hits.length === 1) return `${name}.${hits[0]}`
    // Several exist: the one whose ending starts like what was heard (".e" → .ec / .es)
    const like = hits.filter((t) => last && t[0] === last[0].toLowerCase())
    if (like.length === 1) return `${name}.${like[0]}`
  }
  return undefined
}

/**
 * An address she is dictating, possibly over several messages ("Ana@.sc" … "no" … "at bright way.e.").
 * turns: her recent messages, oldest first, the latest last. replies: Pamina's recent replies (an address she
 * already read back counts). Undefined when the conversation isn't about an address.
 */
const STARTS_OVER =
  /(?<!\p{L})(reminder|recordatorio|remind|recu[eé]rd\p{L}*|recordar\p{L}*|av[ií]s\p{L}*)(?!\p{L})|(?<!\p{L})(e-?mail|correo|address|direcci[oó]n)\s+(is|es)(?!\p{L})/iu
export async function guessAddress(turns: string[], context = '', replies: string[] = []): Promise<Resolved | undefined> {
  const latest = turns[turns.length - 1] ?? ''
  // A new reminder or "his email is…" starts over: an address dictated or read back earlier was somebody else's
  const fresh = STARTS_OVER.test(latest)
  const recent = fresh ? [latest] : turns.slice(-6) // the name can come a few messages before the domain
  if (!MAIL_TALK.test([...recent.slice(-4), ...replies.slice(-2)].join(' '))) return undefined
  const dictating = !!segment(latest)
  // Only while the address is the subject: dictating it, talking about it, or saying yes to it
  const yes = latest.split(/\s+/).length <= 10 && /(?<!\p{L})(yes|yeah|yep|s[ií]|ok|okay|correct|correcto|confirm|confirmo|dale|set it|that'?s|es esa|esa es)(?!\p{L})/iu.test(latest)
  if (!dictating && !MAIL_TALK.test(latest) && !yes) return undefined
  const segs = recent
    .slice()
    .reverse()
    .map((t) => segment(t))
    .filter((s): s is NonNullable<typeof s> => !!s)
  if (!segs.length && !replies.length) return undefined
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
  // Not dictating now ("yes, that's the email"): the address she already heard read back
  if (!dictating) {
    const last = replies[replies.length - 1] ?? ''
    const asked = /\?/.test(last) ? contactsNamed(last, context) : []
    for (const reply of fresh ? [] : replies.slice(-3).reverse()) {
      const s = segment(plusWritten(reply, herAddresses(context)), true)
      const r = s && (await resolveAddress(s.whole, context))
      if (!r?.sure) continue
      // An address read back earlier for one contact ("…for Carlos, at carlos@x.com") is not the one for the contact
      // her yes answers now ("Le enviaría el recordatorio a Ana… ¿Lo confirmo?")
      const others = contactAddresses(context)
      // Read back with less than the address ("para Ana… a ana arroba x punto com" for success+ana@x.com): it is that
      // contact's own address, never another one made of its ending
      const whole = r.address && !others.includes(r.address) ? contactsNamed(reply, context).find((c) => plusTail(c) === r.address) : undefined
      if (whole) return { address: whole, sure: true, heard: latest }
      if (reply !== last && asked.length === 1 && asked[0] !== r.address && !!r.address && others.includes(r.address)) {
        return { address: asked[0], sure: true, heard: latest }
      }
      return { ...r, heard: latest }
    }
  }
  // Only a name ("para Carlos"): one of the addresses she saved
  const byName = await resolveAddress(recent.join(' '), context)
  if (byName.sure) return { ...byName, heard: latest }
  return dictating ? { sure: false, heard: latest } : undefined
}
