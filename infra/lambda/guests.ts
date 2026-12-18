// Guests of a meeting: who she wants to invite, worked out to email addresses before the event is saved.
// An invitation is an email to somebody else, so it is only sent after she confirms the read-back.
import { type Action, check, refsIn } from './actions'
import { resolveAddress, spokenAddress } from './address'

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

/**
 * For add_event with guests. Returns the input with the guests as addresses once she confirmed,
 * an error for the model to act on (ask, read back), or undefined when there are no guests.
 * `lastReply`: what the assistant said just before; a confirmation only counts as the answer to a question.
 * `moving`: refs of the events deleted in this same answer. "Move it to five" is delete + add of the same
 * meeting: the people already invited to it stay invited without asking again.
 * `message`: what she just said.
 */
export async function inviteGuests(
  name: string,
  raw: unknown,
  context = '',
  spanish = false,
  lastReply = '',
  moving: string[] = [],
  message = ''
): Promise<{ input: Record<string, unknown> } | { error: string } | undefined> {
  if (name !== 'add_event') return undefined
  const i = (raw ?? {}) as Record<string, unknown>
  const asked = (Array.isArray(i.guests) ? i.guests : typeof i.guests === 'string' ? [i.guests] : [])
    .filter((g): g is string => typeof g === 'string' && Boolean(g.trim()))
    .slice(0, 20)
  if (!asked.length) return undefined
  // The event itself first (title, day, time): no point confirming guests for something that can't be saved
  const { guests: _guests, ...rest } = i
  const basics = check(name, rest, refsIn(context), context)
  if (!basics.action) return { error: basics.error ?? 'Failed' }
  if (!GOOGLE_ON.test(context)) {
    // "Meeting with Renate" without Google: nobody can be invited, so it is just saved, as before
    if (!INVITE.test(message)) return undefined
    return {
      error:
        'She is not signed in with Google, so invitations cannot be sent. Tell her that in one sentence, and that she can sign in with Google on the Dashboard; offer to put the meeting on her calendar without inviting anyone (then call add_event without guests).',
    }
  }
  const found = await Promise.all(asked.map((g) => resolveAddress(g, context)))
  const unknown = asked.filter((_, n) => !found[n].sure || !found[n].address)
  if (unknown.length) {
    return {
      error: `Not saved. There is no email address for: ${unknown.join(', ')}. Ask her in one short question for the address (said slowly, with "${spanish ? 'arroba' : 'at'}" and "${spanish ? 'punto' : 'dot'}"), or to add the person to "Names and emails" on the Dashboard. Do not say any address you were not given. If she answers that she doesn't want to invite them ("no", "sin invitar", "just put it on my calendar"), call add_event again without guests.`,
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
