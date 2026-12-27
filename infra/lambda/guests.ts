// Guests of a meeting: who she wants to invite, worked out to email addresses before the event is saved.
// An invitation is an email to somebody else, so it is only sent after she confirms the read-back.
import { type Action, check, refsIn } from './actions'
import { resolveAddress, spokenAddress } from './address'
import { invitedTo, ownAddress, reach, type Reach } from './invites'

/** The context says so when she is signed in with Google (see assistantContext.js). */
export const GOOGLE_ON = /^Google Calendar: connected/m

const plain = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

/** The events of the context: "- [e2] Friday, December 11, 3:00 PM–4:00 PM: Budget review (Room 2) · guests: a@x.com, b@y.com". */
function eventsIn(context: string): { ref: string; title: string; guests: string[] }[] {
  return [...context.matchAll(/^- \[(e\d+)\] .*?(?:[AP]M|all day): (.*)$/gm)].map((m) => ({
    ref: m[1],
    title: plain(m[2].split(' · ')[0]),
    guests: (m[2].match(/· guests: (.*)$/)?.[1].match(/[^\s,]+@[^\s,]+\.[a-z]{2,}/gi) ?? []).map((a) => a.toLowerCase()),
  }))
}

/** Is [ref] the meeting called `title`? (its line may add the place after the title) */
export function isEvent(context: string, ref: string, title: string): boolean {
  const t = plain(title)
  return Boolean(t) && eventsIn(context).some((e) => e.ref === ref && (e.title === t || e.title.startsWith(`${t} `)))
}

// She asked for an invitation in so many words ("invita a Carlos", "send her the invite", "mándale la invitación")
const INVITE = /invit|convoc/i

/** Is that address on her list under exactly the name she said? ("Mario" for "Maria" is not) */
function namedExactly(g: string, address: string, context: string): boolean {
  if (/@|arroba|\bat\b/i.test(g)) return false
  const names = `${plain(context.split('\n').filter((l) => !/^- \[e\d+\]/.test(l) && l.toLowerCase().includes(address)).join(' ').toLowerCase().split(address).join(' '))} ${plain(address.split('@')[0])}`.split(' ')
  return plain(g).split(' ').filter((w) => w.length >= 3).every((w) => names.includes(w))
}

/** Did she ask, in what she said, for this person to get it? ("invita a René", "un evento para René", "also for Ana") */
function askedFor(g: string, said: string): boolean {
  if (INVITE.test(said)) return true
  const first = plain(g).split(' ')[0]
  return Boolean(first) && new RegExp(`(?:^| )(?:para|for) (?:el |la |mi |my )?${first}(?: |$)`).test(plain(said))
}

/** Is the meeting about that person? (their name is in its title: "Regalo para Ana", "Cumpleaños de René") */
const aboutThem = (title: string, name: string) => ` ${plain(title)} `.includes(` ${plain(name).split(' ')[0]} `)

/**
 * The contacts she wants this for, when the model named no guest ("un evento para René", "invite Ana to it").
 * Only people on her list, only from what she just said, and never when she says not to invite.
 */
export function namedFor(message: string, context: string, title = ''): string[] {
  const said = plain(message)
  if (/(?:^| )(?:sin|no|without|don t|do not|not) (?:[a-z]+ ){0,2}invit/.test(said)) return []
  const names = [...context.matchAll(/^- (.+?) <[^<>\s]+@[^<>\s]+>$/gm)].map((m) => m[1].trim())
  return names.filter((name) => {
    const first = plain(name).split(' ')[0]
    // "Comprar un regalo para Ana" is about Ana, not for her to see
    if (aboutThem(title, name)) return false
    return first.length >= 2 && new RegExp(`(?:^| )(?:(?:para|for) (?:el |la |mi |my )?|invit[a-z]* (?:tambien |also )?(?:a |to )?)${first}(?: |$)`).test(said)
  })
}

/**
 * Guests without Google: whoever uses the app themselves, and keeps her in their contacts, gets the meeting on
 * their own calendar there (see invites.ts). The others cannot be invited, and she hears why when she asked for it.
 */
async function viaApp(
  i: Record<string, unknown>,
  asked: string[],
  context: string,
  spanish: boolean,
  lastReply: string,
  moving: string[],
  said: string,
  userId: string,
  guessed: boolean // the model named no guest: these are the contacts her words name (see namedFor)
): Promise<{ input: Record<string, unknown>; note?: string } | { error: string } | undefined> {
  const { guests: _guests, confirmed: _confirmed, ...rest } = i
  const found = await Promise.all(asked.map((g) => resolveAddress(g, context)))
  let who: { g: string; address?: string; reach?: Reach }[]
  try {
    who = await Promise.all(
      asked.map(async (g, n) => {
        const address = found[n].sure && found[n].address ? (found[n].address as string).toLowerCase() : undefined
        return { g, address, reach: address ? await reach(userId, address) : undefined }
      })
    )
  } catch (err) {
    console.warn('Guests not looked up', { name: (err as Error).name, message: (err as Error).message })
    return { error: 'Not saved: who can be invited could not be checked right now. Tell her so in one sentence and ask whether to try again or to put the meeting on her calendar without inviting anyone (then call add_event without guests).' }
  }
  // Somebody she wants invited whose address nobody gave
  const unknown = who.filter((w) => !w.address && askedFor(w.g, said)).map((w) => w.g)
  if (unknown.length) {
    return {
      error: `Not saved. There is no email address for: ${unknown.join(', ')}. Ask her in one short question for the address (said slowly, with "${spanish ? 'arroba' : 'at'}" and "${spanish ? 'punto' : 'dot'}"), or to add the person in Contacts. Do not say any address you were not given. If she answers that she doesn't want to invite them ("no", "sin invitar", "just put it on my calendar"), call add_event again without guests.`,
    }
  }
  const can = who.filter((w): w is { g: string; address: string; reach: Exclude<Reach, string> } => typeof w.reach === 'object')
  const cannot = who.filter((w) => (w.reach === 'none' || w.reach === 'unlisted') && askedFor(w.g, said))
  const own = cannot.some((w) => w.reach === 'unlisted') ? await ownAddress(userId) : ''
  const why = cannot
    .map((w) =>
      w.reach === 'none'
        ? `${w.g} was NOT invited: nobody uses the Hey Reminders app with the address "${spokenAddress(w.address as string, spanish)}", and her Google Calendar is not connected, so there is no way to invite them yet. ${w.g} has to create an account in the Hey Reminders app with that address first (or she can connect her Google Calendar in Account).`
        : `${w.g} was NOT invited: ${w.g} uses Hey Reminders but has not added her to their contacts in the app, and the app only puts meetings on the calendar of people who did. ${w.g} has to add her in Contacts${own ? ` with her address, "${spokenAddress(own, spanish)}",` : ''} first.`
    )
    .join(' ')
  const tell = why ? ` ${why} Tell her that in one or two short sentences, as it is said here, without asking her anything about it.` : ''
  if (!can.length) {
    // "Meeting with Renate", who cannot be invited and whom she did not ask to invite: just saved, as before
    if (!why) return undefined
    return { input: rest, note: `Saved on her own calendar only.${tell} Never say the invitation was sent.` }
  }
  const guests = [...new Set(can.map((w) => w.address))]
  const title = String(i.title ?? '')
  // Moving a meeting: its guests are already invited (it moves on their calendars too), so only new people need her yes
  const exists = moving.length > 0 || eventsIn(context).some((e) => isEvent(context, e.ref, title))
  const already = exists ? new Set(await invitedTo(userId, title).catch(() => [])) : new Set<string>()
  const again = already.size > 0 && guests.every((g) => already.has(g))
  // She asked for it for a person who is on her list under that very name: it is sent, with no second question
  // (not when the meeting is about that person, nor when the model did not take them for a guest)
  const plainly = !guessed && can.every((w) => askedFor(w.g, said) && namedExactly(w.g, w.address, context) && !aboutThem(title, w.g))
  if (!again && !plainly && (i.confirmed !== true || !/\?/.test(lastReply))) {
    const names = can.map((w) => (namedExactly(w.g, w.address, context) ? w.g : `${w.g}, whose address on her list is "${spokenAddress(w.address, spanish)}" (say that address, so she can check it is the right person)`)).join('; ')
    return {
      error: `Not saved yet: the meeting will be put on other people's calendars, so she must confirm first. Read back in one or two short sentences the meeting, its day and time, and who will be invited (${names}): they use Hey Reminders, so it appears on their calendar in the app and their phone tells them.${why ? ` Also: ${why}` : ''} Then ask if you should send the invitation. When she says yes, call ${moving.length ? `delete_item with ref ${moving[0]} and ` : ''}add_event again with the same fields, guests ${JSON.stringify(can.map((w) => w.g))} and confirmed true.`,
    }
  }
  return {
    input: { ...rest, guests, inApp: true, ...(again ? { again: true } : {}) },
    note: `Saved, and ${can.map((w) => w.g).join(', ')} ${again ? 'gets the change' : 'is invited'} through the Hey Reminders app: it is on their calendar there and their phone tells them. Say so in a few words; never mention Google or email for them.${tell}`,
  }
}

/**
 * For add_event with guests. Returns the input with the guests as addresses once she confirmed,
 * an error for the model to act on (ask, read back), or undefined when there are no guests.
 * `lastReply`: what the assistant said just before; a confirmation only counts as the answer to a question.
 * `moving`: refs of the events deleted in this same answer. "Move it to five" is delete + add of the same
 * meeting: the people already invited to it stay invited without asking again.
 * `message`: what she just said.
 * `userId`: who she is, when signed in; `said`: her last few messages, this one included.
 */
export async function inviteGuests(
  name: string,
  raw: unknown,
  context = '',
  spanish = false,
  lastReply = '',
  moving: string[] = [],
  message = '',
  userId?: string,
  said = message
): Promise<{ input: Record<string, unknown>; note?: string } | { error: string } | undefined> {
  if (name !== 'add_event') return undefined
  const i = (raw ?? {}) as Record<string, unknown>
  const asked = (Array.isArray(i.guests) ? i.guests : typeof i.guests === 'string' ? [i.guests] : [])
    .filter((g): g is string => typeof g === 'string' && Boolean(g.trim()))
    .slice(0, 20)
  // Through the app, a contact she asked it for is a guest even when the model did not say so
  const guessed = !asked.length && Boolean(userId) && !GOOGLE_ON.test(context)
  if (guessed) asked.push(...namedFor(message, context, String(i.title ?? '')))
  if (!asked.length) return undefined
  // The event itself first (title, day, time): no point confirming guests for something that can't be saved
  const { guests: _guests, ...rest } = i
  const basics = check(name, rest, refsIn(context), context)
  if (!basics.action) return { error: basics.error ?? 'Failed' }
  if (!GOOGLE_ON.test(context)) {
    // Signed in (with Apple): people who use the app themselves can be invited through it
    if (userId) return viaApp(i, asked, context, spanish, lastReply, moving, said, userId, guessed)
    // "Meeting with Renate" without an account: nobody can be invited, so it is just saved, as before
    if (!INVITE.test(message)) return undefined
    return {
      error:
        'She is not signed in with Google, so invitations cannot be sent. Tell her that in one sentence, and that she can sign in with Google in Account; offer to put the meeting on her calendar without inviting anyone (then call add_event without guests).',
    }
  }
  const found = await Promise.all(asked.map((g) => resolveAddress(g, context)))
  const unknown = asked.filter((_, n) => !found[n].sure || !found[n].address)
  if (unknown.length) {
    return {
      error: `Not saved. There is no email address for: ${unknown.join(', ')}. Ask her in one short question for the address (said slowly, with "${spanish ? 'arroba' : 'at'}" and "${spanish ? 'punto' : 'dot'}"), or to add the person in Contacts. Do not say any address you were not given. If she answers that she doesn't want to invite them ("no", "sin invitar", "just put it on my calendar"), call add_event again without guests.`,
    }
  }
  const guests = [...new Set(found.map((f) => (f.address as string).toLowerCase()))]
  // Moving a meeting: its guests are already invited (Google tells them the new time), so only new people need her yes
  const title = String(i.title ?? '')
  const already = new Set(
    eventsIn(context)
      .filter((e) => moving.includes(e.ref) || isEvent(context, e.ref, title))
      .flatMap((e) => e.guests)
  )
  if (already.size && guests.every((g) => already.has(g))) return { input: { ...i, guests } }
  if (i.confirmed !== true || !/\?/.test(lastReply)) {
    // People from her list are named; an address she dictated is said back so she can check it by ear
    // A name that only sounds like one on her list ("Mario" for "Maria"): the address is said too, so she hears who it really goes to
    const listed = (address: string) =>
      `${plain(context.split('\n').filter((l) => !/^- \[e\d+\]/.test(l) && l.toLowerCase().includes(address)).join(' ').toLowerCase().split(address).join(' '))} ${plain(address.split('@')[0])}`.split(' ')
    const who = asked
      .map((g, n) => {
        const address = (found[n].address ?? '').toLowerCase()
        const said = spokenAddress(address, spanish)
        if (/@|arroba|\bat\b/i.test(g)) return said
        const names = listed(address)
        const exact = plain(g).split(' ').filter((w) => w.length >= 3).every((w) => names.includes(w))
        return exact ? g : `${g}, whose address on her list is "${said}" (say that address, so she can check it is the right person)`
      })
      .join('; ')
    return {
      error: `Not saved yet: inviting people sends them an email, so she must confirm first. Read back in one or two short sentences the meeting, its day and time, and who will be invited (${who})${i.meet === true ? ', and that it will have a Google Meet link' : ''}. Then ask if you should send the invitations. When she says yes, call ${moving.length ? `delete_item with ref ${moving[0]} and ` : ''}add_event again with the same fields, guests ${JSON.stringify(guests)} and confirmed true. If she says not to invite them, call add_event again without guests.${moving.length ? ' The meeting has NOT been moved yet: do not say it was.' : ''}`,
    }
  }
  return { input: { ...i, guests } }
}

/** Guest addresses of the actions of one answer (shown written on screen, said word by word). */
export const guestsOf = (actions: Action[]): string[] => actions.flatMap((a) => (Array.isArray(a.input.guests) ? (a.input.guests as string[]) : []))
