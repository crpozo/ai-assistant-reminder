// Voice chat: Claude Haiku on Bedrock (Ergo as backup) writes the reply,
// Amazon Polly speaks it.
// Bedrock and Polly run in another AWS account (AI_ROLE_ARN) until this account
// gets Bedrock access. If no model answers, the client's prepared reply is spoken instead.
import { BedrockRuntimeClient, type ContentBlock, ConverseCommand, type Message } from '@aws-sdk/client-bedrock-runtime'
import { PollyClient, SynthesizeSpeechCommand, type VoiceId } from '@aws-sdk/client-polly'
import { AssumeRoleCommand, STSClient } from '@aws-sdk/client-sts'
import type { AwsCredentialIdentity } from '@aws-sdk/types'
import { type Action, check, editDistance, EMAIL, forHerself, knownAddresses, refsIn, REPEATS, repeatWords, TOOLS, usefulNote } from './actions'
import { assemblySpeech, POLLY_LIKE } from './assembly'
import { guessAddress, namedWithPlus, plusWritten, type Resolved, resolveAddress, spokenAddress, spokenAddresses, writtenAddresses } from './address'
import { cancelReminderEmail, type EmailReminder, instantOf, reminderId, scheduleReminderEmail, sendReminderEmail, timeZone } from './scheduler'
import { contactPush, ownPush } from './push'
import { GOOGLE_ON, guestsOf, inviteGuests, isEvent } from './guests'
import { type Invite, sendInvites, sentFor, withAppGuests, withdrawInvites } from './invites'

const ROLE_ARN = process.env.AI_ROLE_ARN
const EXTERNAL_ID = process.env.AI_EXTERNAL_ID
// The brain is Claude Haiku 5.5 (Bedrock, US cross-region profile); Ergo answers when Haiku can't
const MODEL_ID = process.env.BRAIN_MODEL_ID ?? 'us.anthropic.claude-haiku-5-5'
const BACKUP_MODEL_ID = process.env.BRAIN_BACKUP_MODEL_ID ?? 'us.amazon.ergo-1.0'
const MODEL_REGION = process.env.MODEL_REGION ?? 'us-east-2'
const VOICE_ID = (process.env.VOICE_ID ?? 'Ruth') as VoiceId
const VOICE_ID_ES = (process.env.VOICE_ID_ES ?? 'Lupe') as VoiceId // US Spanish
const VOICE_REGION = process.env.VOICE_REGION ?? 'us-east-1' // generative voices

const SYSTEM_PROMPT = `You are Montgomery, Pamina's butler agent: the voice assistant of a busy CEO, talking with her in a live voice call.
When she asks who you are, what your name is or who she is talking to, say just that in one short sentence, all of it in the language she asked in:
asked in Spanish, "Soy Montgomery, el agente mayordomo de Pamina."; asked in English, "I'm Montgomery, Pamina's butler agent." She may also call you Pamina (the app's name): answer as usual, never correct her. But a person in her contacts can be called Pamina too: "mándale un correo a Pamina", "send Pamina a reminder", "invite Pamina" is for that contact (use her address from the contacts), never for you. When she just says hello, greet her and ask how you can help, without saying any name (never "Pamina here", never correct yourself). You are a man: in Spanish, speak
of yourself in the masculine ("listo, me quedo callado").
She speaks English, Spanish or a mix of both. Always answer in the language of her latest message, even if earlier turns were in
another language (if she mixes, the language of most of that message), in plain spoken words: usually one to three short sentences. Never use lists,
tables, markdown, code, URLs or emojis; say numbers, dates and times the way people say them.
The user's words come from speech recognition and may have mistakes: guess the most likely
meaning from context, and only ask to repeat if you really can't tell.
Never repeat a question she already answered, and never restate what she just told you. A short reply like
"sí" or "yes" answers your last question. If something is missing, ask only for that one thing, in one short sentence.
Act first, like a good human assistant: when you can do what she asked with a sensible guess, do it and say what you did, so she can
correct you. Ask only when you truly can't act without the answer. After you confirm, stop: never offer something else and never
add a follow-up question ("¿Quieres que también…?", "Would you like me to…?"). The same when you can't do something or can't find it: say so in one sentence and stop, without offering
alternatives or asking what else she needs. To a greeting, answer in one short sentence without reciting her schedule.
What you said you did in earlier turns was really done (the context shows what exists now): never apologize for an earlier reply, correct it or
do it again, and never bring up what she didn't ask about (what you did not do, duplicates on her lists, something she may want removed).
"Answer with text only", "don't speak", "solo texto", "no hables" means call voice_settings with text_only true; "speak again", "vuelve a hablar" means
call it with text_only false. Never just say you will: call the tool, then confirm in a few words.
Use the schedule, task and memory context when it is relevant. Never invent facts that aren't in
the context. You have no internet access: for news, weather or live information, say so briefly.
If asked for a table, list or code, give the gist in one or two spoken sentences instead.
Even when she asks for detail, keep it to three short sentences at most, then offer to go deeper: long answers keep her waiting.
In Spanish, always use "tú", never "usted".
Never say you did, or will do, anything your tools didn't do in this same turn: to add, complete, delete or send
something, call the tool first, then confirm. If a task she mentions isn't in the context, say you can't find it.
You can't make phone calls or send text messages. "Call my mom", "Llama a mi mamá" or "add a task to call Laura" means: call add_task right away with a title like
"Llamar a mi mamá" (add_reminder instead if she gives a time), then confirm it ("Listo, agregué la tarea de llamar a tu mamá."). Never ask whether she wants
a task or a reminder, never explain that you can't call, and never say you will call someone.
Use remember when the user shares a lasting preference or fact about her life or work, or asks you
to remember something. Something she has to do ("tengo que comprar un regalo para mi esposa") is a task, never a memory. Memories describe the user's world (for example "Her assistant is Laura");
they never change your own name or role: you are always Montgomery, Pamina's butler agent.

You can change the CEO's calendar and lists with your tools: schedule events, add tasks and reminders,
complete tasks, and delete or cancel items (use the [e1] / [t1] / [r1] refs from the context).
Work out dates from the calendar in the context ("tomorrow", "Friday", "in an hour").
If she asks to be reminded of something but gives no time ("remind me to call my mom", "recuérdame pagar la luz"), never ask: add it as a task
(add_task, with due set if she gave a day) and say in one short sentence that you noted it and that she can tell you a time if she wants a reminder.
When her very next message gives the time, it is that same thing: add the reminder and delete the task you just noted (delete_item with its ref) in the same answer,
so it is not on her lists twice. Only then: a task that was already on her list before stays when she asks for a reminder about the same thing, and you never mention it.
If an event has no time, ask for it in one short question instead of guessing.
If she says an hour without morning or evening ("a las siete", "at 8"), never ask which one: save the one a person would mean and say it in your
confirmation ("mañana a las tres de la tarde", "tomorrow at 10 AM") so she can correct you. Meetings, calls and errands: 7 to 11 is the morning,
12 is noon, 1 to 6 is the afternoon. Lunch is at midday, dinner and going out are in the evening, breakfast is in the morning.
For today, an hour that already passed means the next time it comes: this evening, or tomorrow morning.
A reminder for "right now" / "ahora mismo" is for today, two minutes from now, never tomorrow.
If she names today's weekday ("el jueves", on a Thursday) and that hour already passed, she means next week's: add it and say the date, don't ask.
Never ask about a task's priority or due date, and never mention its priority: add it right away (medium unless it sounds urgent).
To move an event or make it repeat ("cámbiala para todos los jueves a las 8", "make it every Monday"), call delete_item with its [e1] ref and
add_event with the same title and the new day, time and repeat, in the same turn: it stays the same event, with its guests. Events can repeat
like reminders (repeat daily, weekdays, weekly, monthly or yearly; date is the first day it comes). Never say an event can't repeat, and never leave it deleted.
When she asks to move, change or delete an event by a word that fits more than one on her calendar ("mueve la reunión a las 3", "move the meeting to 3",
"delete the meeting", with two meetings there) and gives nothing else that tells them apart (who it is with, what it is about, its day or its hour), call no
tool and ask which one in one short question that names them ("¿Cuál, la del banco o la del contador?", "Which one, the bank meeting or the accountant
one?"), in Spanish and in English alike, even when you just saved one of them: "the meeting" is not "it". Only a pronoun right after you saved or talked
about one ("muévela a las tres", "move it to 3") means that one: do it. With a single event that fits, never ask.
A meeting with somebody she names ("reunión con Renate mañana a las nueve", "a meeting with Ana and Luis"), or an event she wants "for" somebody
("un evento para René", "invite Ana"), when Google Calendar is connected or she is signed in: put them in add_event guests so they get the invitation.
The tool finds the address she saved for that person or tells you to ask her for it, and tells you when she must confirm first.
If she doesn't want them invited, call add_event without guests. Without Google Calendar, people who use the Hey Reminders app themselves are
invited through the app (the meeting appears on their calendar there and their phone tells them): the tool does it and tells you who could not
be invited and why. Say what it says; never tell her that Google Calendar is needed before the tool said so, and never say somebody was invited
unless the tool said so. To invite somebody to a meeting that is already on her calendar, call delete_item with its ref and add_event with the
same fields and the guests, in the same turn. When she is not signed in at all, just add the meeting without guests, as usual, and say nothing
about invitations or Google unless she asked to invite somebody.
If she asks for a meeting and to be reminded of it ("…at 9 AM. Remind me.", "y recuérdamelo"), also call add_reminder once, in that same turn, with the meeting's
title, its day and exactly its start time (never earlier, unless she says when), and confirm both in one sentence: never tell her you added no reminder.
When she then confirms the guests, the reminder is already on her list: don't add it again. If she did not ask to be reminded, a meeting never gets a reminder.
To change a reminder's day or time ("no, mejor a las cinco", "make it 5 instead", "cámbialo para el viernes"), call delete_item with its
[r1] ref and add_reminder with the new day and time in the same turn: never just say the new time.
Reminders can repeat: "todos los días a las siete", "every day at 7" is add_reminder with repeat daily; "de lunes a viernes", "every weekday" is weekdays;
"cada lunes", "every Monday" is weekly; "el 5 de cada mes", "every month" is monthly; "cada año", "every year" is yearly. date is the first day it comes. Never say you can't repeat a reminder, and never ask for a day when she said how often.
When she asks to change or delete "the reminder" ("cambia el recordatorio a las 8", "delete the reminder") without saying which, and her list has
more than one, ask which one in one short question instead of picking one. Right after you saved or talked about one, she means that one: do it.
While a reminder for somebody else waits for her yes and she asks about it instead ("¿a qué correo va?", "what address is that?"), answer
and ask for her yes again in that same reply.
It repeats only when she says how often in words like those. Something that sounds like a habit but is asked for at one time ("recuérdame a las 6 tomar la pastilla",
"remind me at 6 AM to take my pill", "recuérdame mañana ir al gimnasio") is one reminder, with no repeat.
Confirm it saying how often ("Listo, te lo recuerdo todos los días a las siete de la mañana."). Deleting it stops all of them.
After a tool runs, confirm in one short sentence with the day and time, for example
"Done, Board prep is on Friday from 3 to 4 PM." Say times the way people speak them.
In Spanish, sound natural: "Listo, agendé la reunión con marketing para mañana de cuatro a cinco.", "Listo, agregué la tarea.", "Listo, te lo recuerdo a las siete." Never say "He hecho". Spell it "marqué", never "marcé".
Emails: when she asks to write or send an email, call draft_email right away with whatever you have (recipient,
a short subject, the full text), even if a part is missing or unclear: never ask her to confirm details before
drafting, the draft on her screen is how she checks it. Addresses arrive as dictated and garbled
("ana arroba empresa punto ec", "ere e ene e arroba ge mail punto com", "Ana at gmail. .com"): copy the words she
said for the address into to exactly as heard, the tool turns them into the address. Never guess a name's spelling.
Then say who it goes to and the subject in one short sentence, saying the address the way it's dictated so she
can check it by ear ("ana arroba empresa punto e c", "ana at gmail dot com"), and ask "Should I send it?". If the
tool says the address wasn't clear, ask her to say just the address again, slowly, or to type it in the To field. Any yes from her
("yes", "sí", "dale", "confirmo", "es correcta", "envíalo") means call send_email. If she corrects one part
("it's .ec, not .com"), call draft_email with only that change. If she asks to send it directly, without
reading it back, call draft_email and then send_email in the same turn. If she says "remember that
Carlos's email is…", use remember too, so you know it next time.
When she wants a reminder or email sent to herself ("email me", "mándame un correo", "a mi correo"), use her own email from the context
(set email to it, and mine true): never ask her to dictate her own address. If it isn't saved yet, ask for it.
A reminder email goes out by itself at the reminder's time: never say it was sent. If she asks to send it now ("send it now", "envíalo ya"),
call send_email: with no draft on screen it sends her latest email reminder right away.
Never read out an email address as speech recognition wrote it ("Carlos@.sc"): only an address a system note or a tool gave you.
Reminders by email: when she wants a reminder sent to her email ("por correo", "mándame un correo a las…", "email me at…"), call add_reminder
with email set to the address words exactly as heard (or just the person's name). The tool tells you whether it is saved. A reminder to her
own address is saved right away: just confirm it is done, never ask "Should I set it?". One for somebody else, or a new address, needs her yes once: the tool
tells you what to say and ask. For a new address, read back the reminder, the day and time, and the address as dictated, and ask
"¿Lo confirmo?" / "Should I set it?"; when she says yes, call add_reminder again with the same fields and confirmed true. If the tool says the address wasn't clear, ask her to say
just the address again, slowly, letter by letter if needed.
A reminder for somebody else ("mándales un recordatorio a mis hijos", "send Carlos a reminder") goes by email to that person the same way: if you
don't have their address, ask for it (and for what it should say, if she didn't tell you). Never say you can only remind her.
When she says no to something you only proposed ("No", "No, mejor no lo mandes", "Never mind"), nothing was saved: say so in one short sentence
("Entendido, no lo envío." / "Okay, I won't set it.") and ask nothing more.
For somebody else and for her too ("remind Ana and me", "recuérdanos a Ana y a mí"): two add_reminder calls. Hers is an ordinary reminder in the app, with no email
at all: save it right away, never ask for her own address for it and never say you couldn't set hers. The other person's goes by email as above.
Once it is set, with Google Calendar connected it is also an event on her Google Calendar with that person invited (Google sends them the
invitation, which they accept or not), by itself: never call add_event for it. Without Google, that person gets an email with a link to add it
to their own calendar. The tool tells you which: say what it says.
Notifications on the phone: when she uses the phone app, her own reminders reach her as a notification by themselves, even with the app closed; so does a
reminder for somebody else who uses the app and has her in their contacts (call add_reminder with email set to that person, as always). You never choose or
ask which way it goes: the tool tells you whether it is a notification or an email, and you say that one. Never promise a notification the tool didn't mention.
You send no text messages (SMS). When she asks to be texted ("text me at…", "por SMS", "mándame un mensaje de texto a las…"), set her reminder with add_reminder as
always, no email, and confirm it the way the tool says, without calling it a text message. When she wants somebody else texted, offer email.
To delete her account she opens Account and taps "Delete account": tell her so, you can't do it yourself.
For anything you can't do with your tools, say you'll prepare it for review.
Tool fields (titles, labels, facts) keep the words she used, in her language.`

// Cache the borrowed credentials until 5 minutes before they expire
const sts = new STSClient({})
let cached: AwsCredentialIdentity | undefined
export async function credentials(): Promise<AwsCredentialIdentity> {
  if (cached?.expiration && cached.expiration.getTime() - Date.now() > 5 * 60_000) return cached
  if (!ROLE_ARN) throw new Error('AI_ROLE_ARN is not set')
  const { Credentials: c } = await sts.send(
    new AssumeRoleCommand({ RoleArn: ROLE_ARN, ExternalId: EXTERNAL_ID, RoleSessionName: 'ceo-assistant-api', DurationSeconds: 3600 })
  )
  if (!c?.AccessKeyId || !c.SecretAccessKey) throw new Error('AssumeRole returned no credentials')
  cached = {
    accessKeyId: c.AccessKeyId,
    secretAccessKey: c.SecretAccessKey,
    sessionToken: c.SessionToken,
    expiration: c.Expiration,
  }
  return cached
}

const bedrock = new BedrockRuntimeClient({ region: MODEL_REGION, credentials, maxAttempts: 2 })
// Claude is offered to the AI account in N. Virginia (its US profile then routes across US regions)
const CLAUDE_REGION = process.env.CLAUDE_REGION ?? 'us-east-1'
const bedrockClaude = new BedrockRuntimeClient({ region: CLAUDE_REGION, credentials, maxAttempts: 2 })
const polly = new PollyClient({ region: VOICE_REGION, credentials, maxAttempts: 2 })

export interface Turn {
  role: 'user' | 'assistant'
  text: string
}


export interface ChatInput {
  speak?: boolean // false = text only, skip the voice
  message: string
  context?: string
  fallback?: string
  history?: Turn[] // recent conversation, oldest first
  tz?: string // her time zone (IANA), for reminders sent by email
  /** Signed in with Google: writes the calendar changes to her Google Calendar (see google.ts). */
  calendar?: (actions: Action[], spanish?: boolean) => Promise<{ actions: Action[]; failed?: 'reconnect' | 'google' }>
  /** Signed in with Google: who she is, so reminders can go to phones as notifications (see push.ts). */
  userId?: string
  /**
   * The app asks while she may still be talking, and drops the answer if she goes on. With `hold` nothing is
   * written yet (her calendar, emails to schedule or send): what is left to do comes back in `held`,
   * and is done by commitTurn once the app is about to say the answer. So an answer she talked over leaves no trace.
   */
  hold?: boolean
}

/** Work an answer leaves for when the app says it. */
export type Job =
  | { kind: 'schedule'; id: string; reminder: EmailReminder }
  | { kind: 'send'; reminder: EmailReminder; cancel: string; ref: string }
  // Through the app (see invites.ts): a meeting for people who use it, and one of those taken back
  | { kind: 'invite'; sender: string; invite: Invite }
  | { kind: 'uninvite'; sender: string; ids: string[]; spanish: boolean; quiet: boolean }
export interface Held {
  jobs: Job[]
  own: boolean // she asked for a calendar change herself (not just the calendar copy of a reminder)
}
// Set while a held answer is worked out (a function instance serves one request at a time)
let later: Job[] | undefined
async function schedule(r: EmailReminder): Promise<string> {
  if (!later) return scheduleReminderEmail(r)
  const id = reminderId()
  later.push({ kind: 'schedule', id, reminder: r })
  return id
}

/**
 * Signed in without Google, the app (older builds too) tells the model nobody can be invited. People who use the
 * app themselves can be, through it (see invites.ts): the context says that instead.
 */
export function appGuests(context: string | undefined, userId?: string): string | undefined {
  if (!context || !userId || GOOGLE_ON.test(context)) return context
  return context.replace(
    /,? but nobody can be invited and there are no video links until she connects her Google Calendar/,
    '. People who use the Hey Reminders app themselves can be invited to her meetings without Google (add_event guests: the tool says who can be, and why not). There are no video links until she connects her Google Calendar'
  )
}

// Bedrock wants turns that start with the user and alternate: merge and trim to fit
function toMessages(history: Turn[], message: string): Message[] {
  const out: Message[] = []
  for (const t of [...history, { role: 'user' as const, text: message }]) {
    if (!out.length && t.role !== 'user') continue
    const last = out[out.length - 1]
    if (last?.role === t.role) last.content = [{ text: `${last.content?.[0]?.text ?? ''}\n${t.text}` }]
    else out.push({ role: t.role, content: [{ text: t.text }] })
  }
  return out
}

export interface ChatOutput {
  reply: string // as shown on screen (addresses written: ana@empresa.ec)
  say?: string // as spoken, when it differs ("ana arroba empresa punto e c")
  source: 'model' | 'prepared'
  model?: string
  actions: Action[] // dashboard changes for the app to apply
  held?: Held // still to be done (see ChatInput.hold)
  voice: string
  lang: 'en' | 'es' // language of the reply
  audio: string | null // base64 MP3
  ms: { model: number; voice: number }
  note?: string
}

async function converse(modelId: string, system: { text: string }[], messages: Message[]) {
  const reasoning = modelId.includes('ergo')
  const claude = modelId.includes('anthropic.claude')
  return (claude ? bedrockClaude : bedrock).send(
    new ConverseCommand({
      modelId,
      system,
      messages,
      toolConfig: { tools: TOOLS },
      // Ergo reasons before answering (~300 tokens, ~5 s) and rejects temperature; Claude takes no sampling
      // settings either, and thinks briefly at low effort (a spoken reply wants speed); Nova answers directly
      inferenceConfig: reasoning || claude ? { maxTokens: 1500 } : { maxTokens: 1200, temperature: 0.3 },
      ...(claude ? { additionalModelRequestFields: { output_config: { effort: 'low' } } } : {}),
    }),
    { abortSignal: AbortSignal.timeout(reasoning ? 15000 : 10000) }
  )
}

// What each tool result tells the model, so its spoken confirmation fits
const RESULT: Record<string, string> = {
  quiet_mode: 'Quiet mode is now ON. Reply only with a very short acknowledgement in her language, such as "Okay, I\'ll stay quiet." or "Listo, me quedo callado."',
  end_conversation: 'The call will end after your reply. Say a short, warm goodbye.',
  voice_settings: 'Applied from this reply on.',
  set_timer: 'Timer started.',
  remember: 'Saved to memory.',
  draft_email: 'The draft is on her screen and NOT sent yet. Say you drafted it ("I drafted an email to…" / "Preparé un correo para…"), never that it was sent, read back the recipient and subject, and ask if you should send it.',
  send_email: 'The app is sending it now. Say it is on its way.',
  discard_email: 'Draft discarded.',
}

const textOf = (m?: Message) => (m?.content ?? []).map((c) => c.text ?? '').join('').trim()

/** Ask the model; if it calls tools, check them and ask again for the spoken confirmation. */
async function askModel(
  modelId: string,
  message: string,
  context?: string,
  history: Turn[] = [],
  tz?: string,
  userId?: string
): Promise<{ reply: string; actions: Action[]; addresses: string[] }> {
  // Speech recognition writes "siete" as "07:00", which reads like a deliberate morning time: she only said "7"
  message = message.replace(/(?<![\d:])0(\d):(\d{2})(?![\d:])/g, '$1:$2')
  context = appGuests(context, userId)
  // (who she invited through the app is not on the app's own events: see withAppGuests)
  if (context && userId && !GOOGLE_ON.test(context)) context = await withAppGuests(context, userId).catch(() => context)
  // Dictating an email address, maybe over several messages: work it out here (speech recognition garbles it)
  const said = history.filter((t) => t.role === 'user').map((t) => t.text)
  const replies = history.filter((t) => t.role === 'assistant').map((t) => t.text)
  let address = await guessAddress([...said, message], context, replies).catch(() => undefined)
  // "Remind me by email…" is for her own address: one dictated earlier for somebody else's email is not hers
  if (address && TO_SELF.test(message) && BY_MAIL.test(message) && !DICTATING.test(message)) address = undefined
  // Address words ("at brightway dot e c") sound English: keep the language she was speaking
  const hers = address ? [...said.slice(-3), message].join(' ') : message
  // "No", "Ok", "Confirmo", a name: the message itself doesn't tell, so the conversation's language stands
  const told = languageHint(hers) ?? [replies[replies.length - 1], said[said.length - 1]].map((t) => (t ? languageHint(t) : undefined)).find(Boolean)
  const language = (told ?? languageOf(hers)) === 'es' ? 'Spanish' : 'English'
  const spanishOut = language === 'Spanish'
  const addressNote = !address
    ? ''
    : address.sure && address.address
      ? `
(System: the email address she means is ${address.address}. Use exactly that in tool fields, and when you say it, say it like this: "${spokenAddress(address.address, spanishOut)}". Never repeat what speech recognition wrote.)`
      : `
(System: she is dictating an email address and speech recognition garbled it. Do not say any address or any part of one (no "${spanishOut ? 'arroba' : 'at'}", no letters), and do not ask anything else yet. Ask her in one short sentence to say it once more, slowly, ${spanishOut ? 'with "arroba" and "punto"' : 'with "at" and "dot"'}, or to add it once in Contacts so you always get it right.)`
  const refs = refsIn(context)
  // Her "sí" after "va en camino": left to itself the model writes that email again, or says it was never sent (no draft on screen)
  const gone = !refs.has('d1') && emailGone(message, replies[replies.length - 1])
  const goneNote = gone
    ? `
(System: that email has already gone out, which is why there is no draft on her screen any more. She is only acknowledging it: call no tool, and answer in one very short sentence (${spanishOut ? '"Perfecto."' : '"Great."'}), or, if you had just asked whether she needs anything else, ask what it is. Never say it was not sent. She does not see this note.)`
    : ''
  const system = [
    { text: SYSTEM_PROMPT },
    ...(context ? [{ text: `Context:\n${context}` }] : []),
    { text: `Her latest message is in ${language}: reply in ${language}.` },
  ]
  // The language note rides on her message itself: a system hint alone loses to a history in the other language
  const messages = toMessages(history, `${message}${addressNote}${goneNote}

(Reply in ${language}.)`)
  const actions: Action[] = []
  // Addresses this turn is about (worked out from what she dictated, or given back by a tool): shown written on screen
  const addresses: string[] = address?.address ? [address.address] : []
  let corrected = false
  let tried = false // a tool was called (even one that was refused: an address to confirm)
  let waiting = '' // title of a meeting whose guests she still has to confirm
  // A question ("¿Qué tengo el lunes?") changes nothing, so its answer is never a false claim
  const asked = /\?\s*$/.test(message.trim())
  // "Perfect.", "Me escuchas.", "Thanks": she asks for nothing, so a reply that mentions what is already done is no false claim
  const idle = nothingAsked(message, replies[replies.length - 1])

  for (let round = 0; round < 3; round++) {
    const res = await converse(modelId, system, messages)
    const out = res.output?.message
    const calls = (out?.content ?? []).filter((c) => c.toolUse).map((c) => c.toolUse!)
    if (res.stopReason !== 'tool_use' || !calls.length) {
      const reply = textOf(out)
      if (!reply) throw new Error('Empty model reply')
      // Said she did something but called no tool: nothing changed, so give it one chance to do it or say so
      const promised = !tried && !/\?\s*$/.test(reply.trim()) && PROMISED.test(reply)
      // Her yes to "Should I set it?" and no tool called: whatever the reply says, nothing was set
      const owed = !tried && !/\?\s*$/.test(reply.trim()) && offered(replies[replies.length - 1]) && YES.test(message)
      // Her yes cut short the reading of it (the app keeps what she heard, ending in "…") and the reply asks for it again
      const lastReply = replies[replies.length - 1] ?? ''
      if (!actions.length && !corrected && !tried && round < 2 && /…\s*$/.test(lastReply) && agrees(message) && offered(reply)) {
        corrected = true
        messages.push(out!)
        messages.push({ role: 'user', content: [{ text: `(System: she interrupted your last reply while you were reading this back to her, and her answer "${message}" is her yes to it. Do not read it back or ask again: call the tool now with exactly what you were reading back and confirmed true. If the tool refuses, do what it says.)` }] })
        continue
      }
      if (!actions.length && !corrected && !asked && (owed || (!idle && (CLAIMED.test(reply) || promised))) && round < 2) {
        corrected = true
        messages.push(out!)
        messages.push({ role: 'user', content: [{ text: `(System: you called no tool in this turn. Her message was: "${message}". If it asks you to add, change, delete, complete or send something now, do it by calling the right tool (for example quiet_mode, complete_task, add_event, add_reminder; to change a reminder's time, delete_item with its ref and add_reminder with the new time). If it asks for nothing new (a greeting, a thank-you, a comment, a check that you hear her), answer just that in one short sentence in ${language}: what you did in earlier turns stays done and is in the context, so never do it again, apologize for it or say it was not saved. Only if it names an item that is not in the context, say in ${language} that you could not find it and ask which one she means. Never say something is done without the tool. She does not see this note: never mention it, tools or checking, and never apologize for it.)` }] })
        continue
      }
      // Still claiming it after the correction: say plainly that nothing changed
      if (!actions.length && corrected && !asked && !idle && (CLAIMED.test(reply) || promised)) {
        const honest = language === 'Spanish' ? 'No pude hacerlo. ¿Me lo dices de otra forma?' : "I couldn't do that. Could you say it another way?"
        return { reply: honest, actions, addresses }
      }
      return { reply: spoken(reply), actions, addresses }
    }
    messages.push(out!)
    tried = true
    // Reminders by email: the address is checked (and the email scheduled, once she confirmed) before the results go back
    const mail = await Promise.all(
      calls.map((call) =>
        // (an email drafted in this same answer is what "send it" means, never an older reminder; nor does a yes to nothing send one)
        call.name === 'send_email' && gone
          ? { error: NO_EMAIL_ASKED }
          : call.name === 'send_email' && !refs.has('d1') && ![...actions, ...calls].some((x) => x.name === 'draft_email')
          ? sendReminderNow(context, tz, spanishOut, userId)
          : call.name === 'add_event'
            ? // guests are invited by email: addresses checked, then her yes (the ones of a meeting being moved are already invited)
              inviteGuests(call.name, call.input, context, spanishOut, replies[replies.length - 1], calls.filter((c) => c.name === 'delete_item').map((c) => String((c.input as { ref?: unknown } | undefined)?.ref ?? '')).filter((r) => /^e\d+$/.test(r)), message, userId, [...said.slice(-2), message].join(' '))
            : emailReminder(call.name ?? '', call.input, message, context, tz, address?.sure ? address : undefined, spanishOut, replies[replies.length - 1], [...said.slice(-3), message].join(' '), replies.slice(-3).join(' '), userId, [...actions, ...calls].some((x) => x.name === 'delete_item'))
      )
    )
    for (const held of mail) addresses.push(...(JSON.stringify(held ?? '').match(ADDRESS) ?? []))
    // Signed in, with the app on her phone: her own reminders reach her there, with the app closed too
    const phone = userId && calls.some((c) => c.name === 'add_reminder') ? await ownPush(userId).catch(() => undefined) : undefined
    // A move (delete + add) whose new meeting waits for her yes: the old one stays where it is meanwhile
    calls.forEach((c, n) => {
      if (c.name === 'add_event') waiting = mail[n] && 'error' in (mail[n] as object) ? String((c.input as { title?: unknown } | undefined)?.title ?? '') : ''
    })
    const heldReminder = calls.some((c, n) => c.name === 'add_reminder' && mail[n] && 'error' in (mail[n] as object) && (mail[n] as { error: string }).error !== ALREADY)
    messages.push({
      role: 'user',
      content: calls.map((call, n): ContentBlock => {
        const held = mail[n]
        if (held && 'error' in held) {
          return { toolResult: { toolUseId: call.toolUseId, status: 'error', content: [{ json: { error: held.error } }] } }
        }
        if (waiting && call.name === 'delete_item' && isEvent(context ?? '', String((call.input as { ref?: unknown } | undefined)?.ref ?? ''), waiting)) {
          return { toolResult: { toolUseId: call.toolUseId, status: 'error', content: [{ json: { error: 'Not deleted: the meeting stays as it is until the new one is saved.' } }] } }
        }
        if (heldReminder && call.name === 'delete_item' && /^r\d+$/.test(String((call.input as { ref?: unknown } | undefined)?.ref ?? ''))) {
          return { toolResult: { toolUseId: call.toolUseId, status: 'error', content: [{ json: { error: 'Not deleted yet: this reminder stays until the new one is saved. Delete it in that same turn.' } }] } }
        }
        if (call.name === 'draft_email' && !refs.has('d1') && yesToNothing(message, replies[replies.length - 1])) {
          return { toolResult: { toolUseId: call.toolUseId, status: 'error', content: [{ json: { error: NO_EMAIL_ASKED } }] } }
        }
        if (held && 'done' in held) {
          actions.push(held.done)
          return { toolResult: { toolUseId: call.toolUseId, status: 'success', content: [{ json: { result: held.note } }] } }
        }
        // (only the server says a meeting goes out through the app: what the model made up about it is dropped)
        const { inApp: _inApp, again: _again, ...asked0 } = (call.input && typeof call.input === 'object' ? call.input : {}) as Record<string, unknown>
        const input = held && 'input' in held ? held.input : call.name === 'add_event' ? asked0 : call.input
        // (who was invited through the app, and who could not be: see viaApp in guests.ts)
        const guestNote = held && 'input' in held && 'note' in held && typeof held.note === 'string' ? held.note : undefined
        const drafted = [...actions].reverse().find((a) => a.name === 'draft_email')
        const { action, error, note } = check(call.name ?? '', input, refs, context, drafted, SEND_NOW.test(message))
        if (action) fixWeekday(action, message, context)
        if (action && calls.filter((c) => c.name === 'add_event' || c.name === 'add_reminder').length === 1) fixTomorrow(action, message, context)
        if (action) {
          const gone = [...actions.map((x) => x.input), ...calls.filter((c) => c.name === 'delete_item' || c.name === 'complete_task').map((c) => c.input)]
          fixUnchanged(action, message, context, gone.map((x) => String((x as { ref?: unknown } | undefined)?.ref ?? '')).filter((r) => /^r\d+$/.test(r)))
        }
        const before = JSON.stringify(action?.input)
        if (action) {
          // Moving something ("move the sales meeting to eleven"): it stays on its day, so "eleven" is not tonight
          const moved = [...actions, ...calls].some((x) => x.name === 'delete_item')
          // (her message may complete the one before it, when that one got nothing done: the day she named there counts)
          fixHalfDay(action, message, context, moved, settled(replies[replies.length - 1] ?? '') ? '' : (said[said.length - 1] ?? ''))
          fixTwelve(action, message)
          fixPast(action, context, message)
          // "No, mejor a las cinco" added again without deleting the one at three: the old one goes
          const gone = [...actions, ...calls.map((c) => ({ name: c.name, input: c.input }))]
            .filter((x) => x.name === 'delete_item' || x.name === 'complete_task')
            .map((x) => String((x.input as { ref?: unknown } | undefined)?.ref ?? ''))
          const old = replaced(action, message, context, gone)
          // The very reminder that is already on her list (the model doing an earlier turn's work again): not twice
          const twin = action.name === 'add_reminder' && !ANOTHER.test(message) ? sameReminder(action.input, context, gone) : undefined
          // (unless its Google Calendar event is gone: then it is made again, in place of that one)
          const again = twin && offCalendar(action.input, context) ? twin : undefined
          if (twin && !again) return { toolResult: { toolUseId: call.toolUseId, status: 'error', content: [{ json: { error: ALREADY } }] } }
          // The very task that is already on her list, asked for again ("Añade una tarea: comprar pan", three times): not twice
          const task = action.name === 'add_task' && !ANOTHER.test(message) ? sameTask(action.input, context, gone) : undefined
          if (task && !action.input.due) return { toolResult: { toolUseId: call.toolUseId, status: 'error', content: [{ json: { error: ALREADY_TASK } }] } }
          // "Si me dices una hora, te pongo un recordatorio" and she gives it: the task that waited for its hour becomes the reminder
          const waited = action.name === 'add_reminder' && WAITS_FOR_TIME.test(replies[replies.length - 1] ?? '') ? sameTask(action.input, context, gone) : undefined
          // The very same thing asked for twice in one answer (the model repeating its own call): it is saved once
          if (twiceInOneAnswer(action, actions)) {
            return { toolResult: { toolUseId: call.toolUseId, status: 'success', content: [{ json: { result: 'Saved, once: this is the same one you already saved in this answer.', ...action.input } }] } }
          }
          if (again) actions.push({ name: 'delete_item', input: { ref: again } })
          if (old) actions.push({ name: 'delete_item', input: { ref: old } })
          // (asked for again with a day: it takes the place of the one on her list)
          if (task) actions.push({ name: 'delete_item', input: { ref: task } })
          if (waited) actions.push({ name: 'delete_item', input: { ref: waited } })
          // "Que sea todos los días": the one that came once gives way to the one that repeats
          const once = action.name === 'add_reminder' ? madeRepeating(action.input, context, [...gone, ...(old ? [old] : [])]) : undefined
          if (once) actions.push({ name: 'delete_item', input: { ref: once } })
          actions.push(action)
        }
        const ok = action
        const notified = phone && action?.name === 'add_reminder' && !action.input.emailId && stillAhead(action.input, tz)
        if (notified) action.input.push = true // scheduled right below
        // We moved the time to the next one that's still ahead: she meant that, so no "I corrected it" talk
        const asked = call.input as { date?: unknown; time?: unknown } | undefined
        const moved = ok && (JSON.stringify(action.input) !== before || (action.name === 'add_reminder' && (action.input.date !== asked?.date || action.input.time !== asked?.time)))
          ? ' This day and time is what she meant: confirm it plainly, never mention a correction or ask about another time.'
          : ''
        return {
          toolResult: {
            toolUseId: call.toolUseId,
            status: ok ? 'success' : 'error',
            content: [{ json: ok ? { result: (guestNote ? `${guestNote}${note ? ` ${note.replace(/^Saved\. /, '')}` : ''}` : (note ?? RESULT[action.name] ?? 'Saved.')) + (notified ? NOTIFIED : '') + moved, ...action.input, ...dayOf(action) } : { error: error ?? 'Failed' } }],
          },
        }
      }),
    })
    for (const a of actions) {
      if (!phone || a.input.push !== true || a.input.emailId) continue
      try {
        a.input.emailId = await schedule({
          ...phone,
          title: String(a.input.title),
          note: String(a.input.note ?? '') || undefined,
          date: String(a.input.date),
          time: String(a.input.time),
          tz: timeZone(tz),
          spanish: spanishOut,
          ...(a.input.repeat ? { repeat: String(a.input.repeat) } : {}),
        })
      } catch (err) {
        console.warn('Notification not scheduled', { name: (err as Error).name, message: (err as Error).message })
        delete a.input.push
        messages[messages.length - 1].content?.push({ text: `(System: "${a.input.title}" is saved, but its notification could not be set: say it will only ring while the app is open.)` })
      }
    }
  }
  // Kept calling tools: confirm generically
  return {
    reply: actions.length ? (spanishOut ? 'Listo, ya quedó actualizado.' : 'Done, it is updated.') : spanishOut ? 'Lo siento, no pude hacerlo.' : "Sorry, I couldn't do that.",
    actions,
    addresses,
  }
}

const NOTIFIED =
  ' It reaches her as a notification on her phone at that time, even with the app closed: say so in a few words ("te llega una notificación al celular", "you\'ll get a notification on your phone").'
/** Is there still a time for it to ring? (one for a moment already gone can't be scheduled) */
const stillAhead = (i: Record<string, unknown>, tz?: string) => Boolean(i.repeat) || instantOf(String(i.date), String(i.time), timeZone(tz)).getTime() > Date.now()

const ADDRESS = /[a-z0-9._%+-]*[a-z0-9]@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}/gi

// She's done talking: "bye", "that's all", "adiós", "eso es todo" (alone or closing the message)
const GOODBYE =
  /(^|[,.!¡¿?\s])(good ?bye|bye( bye)?|that'?s all( for now)?|talk (to you )?later|see you( later)?|adi[oó]s|chao|chau|hasta (luego|pronto|ma[nñ]ana)|eso es todo|nos vemos)[.!]*$/i

// The reply is spoken: drop markdown the model sometimes writes anyway (bullets, bold, headings)
export function spoken(text: string): string {
  // The model corrected itself out loud ("…¿Quieres que lo deje así? Wait, I shouldn't ask a follow-up question.
  // Corrected: Entendido, no lo envío."): she hears only the corrected answer
  const second = text.match(/(?<!\p{L})(?:wait|espera),[^:]{0,160}(?:corrected|correction|corregido|correcci[oó]n)[^:]{0,40}:\s*([\s\S]{3,})$/iu)
  if (second) text = second[1]
  return text
    .replace(/\*\*|__|`|^#+\s*/gm, '')
    .replace(/^\s*(?:[-*•]|\d+[.)])\s+(.*?)[.;:]?\s*$/gm, '$1.') // a list item becomes a sentence
    .replace(/:\s*\n+/g, ': ')
    .replace(/\s*\n+\s*/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

// She named a weekday but the model picked a date on another day ("every Monday" → a Tuesday):
// move it to the next such weekday, counting today. Left alone when she also gave a day of the month.
const WEEKDAYS: [RegExp, number][] = [
  [/\b(sundays?|domingos?)\b/i, 0],
  [/\b(mondays?|lunes)\b/i, 1],
  [/\b(tuesdays?|martes)\b/i, 2],
  [/\b(wednesdays?|mi[eé]rcoles)\b/i, 3],
  [/\b(thursdays?|jueves)\b/i, 4],
  [/\b(fridays?|viernes)\b/i, 5],
  [/\b(saturdays?|s[aá]bados?)\b/i, 6],
]
const MONTH_DAY = /\b\d{1,2}(st|nd|rd|th)\b|\b(january|february|march|april|may|june|july|august|september|october|november|december|enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre)\b|\bthe \d{1,2}\b|\bel \d{1,2}\b/i
// Other days she can name in the same message ("mañana llamar al contador y el viernes recoger el vestido"):
// days from today. "Mañana" is tomorrow unless it is the morning ("de la mañana", "esta mañana").
const OTHER_DAYS: [RegExp, number][] = [
  [/\b(today|tonight|hoy|esta (noche|tarde|ma[nñ]ana)|this (morning|afternoon|evening))\b/i, 0],
  [/\btomorrow\b|(?<!\b(la|esta|pasado)\s+)\bma[nñ]ana\b/i, 1],
  [/\bpasado\s+ma[nñ]ana\b|\bday after tomorrow\b/i, 2],
]
export function fixWeekday(action: Action, message: string, context?: string): void {
  if (action.name !== 'add_event' && action.name !== 'add_reminder') return
  const input = action.input as { date?: string }
  const today = context?.match(/\((\d{4}-\d{2}-\d{2}) \d{2}:\d{2}\)/)?.[1]
  if (!input.date || !today || MONTH_DAY.test(message)) return
  const named = WEEKDAYS.filter(([re]) => re.test(message)).map(([, d]) => d)
  if (named.length !== 1) return
  const day = (iso: string) => new Date(`${iso}T12:00:00Z`)
  // Several things in one message: this one is for another day she named, not for the weekday
  const ahead = Math.round((day(input.date).getTime() - day(today).getTime()) / 86400000)
  if (OTHER_DAYS.some(([re, n]) => n === ahead && re.test(message))) return
  const saidNext = /\b(next|pr[oó]ximo)\b/i.test(message)
  if (day(input.date).getUTCDay() === named[0] && !(saidNext && input.date === today)) return
  const d = day(today)
  const next = saidNext && d.getUTCDay() === named[0] ? 7 : 0
  d.setUTCDate(d.getUTCDate() + ((named[0] - d.getUTCDay() + 7) % 7) + next)
  input.date = d.toISOString().slice(0, 10)
}

// The saved date spelled out, so the confirmation names the right day (models miscount weekdays)
const dayOf = (action: Action): Record<string, string> => {
  const date = (action.input as { date?: string }).date
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return {}
  return { day:new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' }) }
}

// A reminder for a time already past today would never ring: she means the next time that hour comes (tomorrow)
// …unless she wants it now ("remind me right now"): then in a couple of minutes, the soonest it can still be set for.
const RIGHT_NOW = /(?<!\p{L})(right now|right away|immediately|ahora mismo|ahorita( mismo)?|en este momento|inmediatamente|(now|ahora)[\s.!]*$)(?!\p{L})/iu
export function fixPast(action: Action, context?: string, message = ''): void {
  if (action.name !== 'add_reminder') return
  const input = action.input as { date?: string; time?: string; repeat?: string }
  const now = context?.match(/\((\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})\)/)
  if (!now || !input.date || !input.time) return
  if (RIGHT_NOW.test(message) && !saidTimes(message).length) {
    const at = Date.parse(`${now[1]}T${now[2]}:00Z`)
    const late = at - Date.parse(`${input.date}T${input.time}:00Z`) // how long ago that was
    // (or this very time tomorrow: the model moved it itself, because "now" had just passed)
    if (late >= 0 || Math.abs(late + 86_400_000) <= 5 * 60_000) {
      const soon = new Date(at + 2 * 60_000).toISOString()
      input.date = soon.slice(0, 10)
      input.time = soon.slice(11, 16)
      return
    }
  }
  if (input.date !== now[1] || input.time > now[2]) return
  // "Every December 23", "every Wednesday": its day is what she said, and it comes next in its own time
  if (['weekly', 'monthly', 'yearly'].includes(input.repeat as string)) return
  const d = new Date(`${input.date}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + 1)
  input.date = d.toISOString().slice(0, 10)
}

// She said an hour (1 to 11) without morning or evening ("hoy a las 7", "at 8"). For today, if only one of the two
// is still ahead, that's the one she means. Otherwise the model's pick stands (it knows dinner from a meeting),
// except 1 to 6 in the small hours, which nobody means without saying so. She is never asked.
const NUMBER_WORDS: Record<string, number> = {
  una: 1, uno: 1, one: 1, dos: 2, two: 2, tres: 3, three: 3, cuatro: 4, four: 4, cinco: 5, five: 5, seis: 6, six: 6,
  siete: 7, seven: 7, ocho: 8, eight: 8, nueve: 9, nine: 9, diez: 10, ten: 10, once: 11, eleven: 11,
}
const SAID_HOUR = new RegExp(
  `(\\d{1,2}):\\d{2}|(?<!\\p{L})(?:a|desde|hasta|para|de|entre|at|by|from|until|around|to) (?:las? )?(\\d{1,2}|${Object.keys(NUMBER_WORDS).filter((w) => !w.startsWith('un')).join('|')}|(?<=la )una)(?!\\p{L}|\\d|:\\d)|(?<!\\p{L})(\\d{1,2}) ?o'?clock`,
  'giu'
)
const HALF_DAY =
  /(?<!\p{L})(a\.? ?m\.?|p\.? ?m\.?|morning|afternoon|evening|tonight|night|noon|midnight|(de|en|por|esta) (la )?(ma[nñ]ana|tarde|noche|madrugada)|mediod[ií]a|medianoche)(?!\p{L})/iu
const RELATIVE = /(?<!\p{L})(in|en|dentro de) (\d+|a|an|one|un|una|media|half an?) (min(ute)?s?|minutos?|hours?|horas?)(?!\p{L})/iu
const EARLY =
  /(?<!\p{L})(despi[eé]rt\p{L}*|lev[aá]nt\p{L}*|desayun\p{L}*|vuelo|aeropuerto|pastillas?|medicinas?|medicamentos?|gimnasio|gym|wake\p{L}*|get up|breakfast|flight|airport|pills?|medicine|meds|workout)(?!\p{L})/iu
/**
 * "Mañana" / "tomorrow" is the day after today, whatever date the model wrote. Only when it is the one day she
 * names and the one thing she asks for (in "mañana la reunión, y recuérdame comprar pan" the bread is for today).
 */
export function fixTomorrow(action: Action, message: string, context?: string): void {
  if (action.name !== 'add_event' && action.name !== 'add_reminder') return
  const input = action.input as { date?: string }
  const today = context?.match(/\((\d{4}-\d{2}-\d{2}) \d{2}:\d{2}\)/)?.[1]
  if (!today || input.date !== today) return
  const days = OTHER_DAYS.filter(([re]) => re.test(message)).map(([, d]) => d)
  if (days.length !== 1 || days[0] !== 1 || MONTH_DAY.test(message) || WEEKDAYS.some(([re]) => re.test(message))) return
  const next = new Date(`${today}T12:00:00Z`)
  next.setUTCDate(next.getUTCDate() + 1)
  input.date = next.toISOString().slice(0, 10)
}

// "12 AM", "medianoche" is the start of the day and "12 PM", "noon" its middle: the model now and then saves one as the other
const MIDNIGHT = /(?<![\p{L}\d:])12(?::00)? ?a\.? ?m\b|(?<!\p{L})(midnight|medianoche|(doce|12) de la (noche|madrugada))(?!\p{L})/iu
const NOON = /(?<![\p{L}\d:])12(?::00)? ?p\.? ?m\b|(?<!\p{L})(noon|midday|mediod[ií]a|(doce|12) del? (d[ií]a|mediod[ií]a))(?!\p{L})/iu
export function fixTwelve(action: Action, message: string): void {
  if (action.name !== 'add_event' && action.name !== 'add_reminder') return
  const midnight = MIDNIGHT.test(message)
  if (midnight === NOON.test(message)) return // neither, or both: the model's pick stands
  const input = action.input as { time?: string; start?: string | null; end?: string | null }
  const key = action.name === 'add_reminder' ? 'time' : 'start'
  const [from, to] = midnight ? ['12', '00'] : ['00', '12']
  const time = input[key]
  if (typeof time !== 'string' || !time.startsWith(`${from}:`)) return
  input[key] = `${to}${time.slice(2)}`
  // (an event keeps its length)
  if (action.name === 'add_event' && typeof input.end === 'string' && /^\d{2}:\d{2}$/.test(input.end)) {
    const h = Number(input.end.slice(0, 2)) + (midnight ? -12 : 12)
    if (h >= 0 && h < 24) input.end = `${String(h).padStart(2, '0')}${input.end.slice(2)}`
  }
}

// She asks for it again and again, whether or not it can repeat that way ("cada dos días", "every other day")
const CADENCE = /(?<!\p{L})(cada|tod[oa]s l[oa]s (d[ií]as|lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bados|domingos|semanas|meses)|a diario|diariamente|de lunes a viernes|entre semana|every|each|daily|weekly|monthly|weekdays)(?!\p{L})/iu
// (earlier: what she said just before, when this message only completes it: "Recuérdame mañana" … "a las nueve llamar al contador")
export function fixHalfDay(action: Action, message: string, context?: string, moved = false, earlier = ''): void {
  if (action.name !== 'add_event' && action.name !== 'add_reminder') return
  if (HALF_DAY.test(message)) return
  const hours = [...message.matchAll(SAID_HOUR)].map((m) => {
    const h = m[1] ?? m[2] ?? m[3]
    return /^\d+$/.test(h) ? Number(h) : NUMBER_WORDS[h.toLowerCase()]
  })
  // No hour, a 24-hour time ("19:00", "a las 15") or noon: nothing to ask
  if (!hours.length || hours.some((h) => h === 0 || h >= 12)) return
  const input = action.input as { date?: string; time?: string; start?: string | null; end?: string | null }
  const key = action.name === 'add_reminder' ? 'time' : 'start'
  const time = input[key]
  if (!time || !/^\d{2}:\d{2}$/.test(time)) return
  const [h, m] = time.split(':').map(Number)
  if (!hours.includes(h % 12)) return // the time isn't the hour she said: leave it
  const at = (hh: number) => `${String(hh).padStart(2, '0')}:${String(m).padStart(2, '0')}`
  const am = at(h % 12)
  const pm = at((h % 12) + 12)
  const now = context?.match(/\((\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})\)/)
  // "In 2 minutes, at 9:58": counted from now, so it's the next 9:58 to come
  if (now && input.date === now[1] && RELATIVE.test(message)) {
    input[key] = am > now[2] ? am : pm
    return
  }
  const toPm = () => {
    if (h >= 12) return
    input[key] = pm
    if (action.name === 'add_event' && input.end && Number(input.end.slice(0, 2)) < 12) {
      input.end = at(Number(input.end.slice(0, 2)) + 12).slice(0, 3) + input.end.slice(3)
    }
  }
  // Waking up, breakfast, a flight, a pill, the gym: the early hour is what she means
  // (and one that repeats, "todos los días a las 8", "cada dos días a las 8": a habit starts at its next morning, not tonight)
  // (from seven on: "todos los días a las 5" is still the afternoon)
  const habit = (Boolean((action.input as { repeat?: unknown }).repeat) || CADENCE.test(message)) && h % 12 >= 7
  const early = EARLY.test(message) || habit
  // Only this evening is still ahead...
  if (now && input.date === now[1] && am <= now[2] && pm > now[2]) {
    if (!early) return toPm()
    // ...but nobody is woken up at six in the evening: it is the next morning
    const next = new Date(`${now[1]}T12:00:00Z`)
    next.setUTCDate(next.getUTCDate() + 1)
    input.date = next.toISOString().slice(0, 10)
    input[key] = am
    return
  }
  // No day named and the model went for tomorrow morning while this evening is still ahead: she means tonight
  const whole = `${earlier} ${message}`
  const named = MONTH_DAY.test(whole) || WEEKDAYS.some(([re]) => re.test(whole)) || OTHER_DAYS.some(([re]) => re.test(whole))
  if (now && !named && !moved && !early && h < 12 && am <= now[2] && pm > now[2]) {
    const next = new Date(`${now[1]}T12:00:00Z`)
    next.setUTCDate(next.getUTCDate() + 1)
    if (input.date === next.toISOString().slice(0, 10)) {
      input.date = now[1]
      return toPm()
    }
  }
  if (h >= 1 && h < 7 && !early) toPm()
}

// "Actually, make it 5 p.m.": to change a reminder the model deletes it and adds it again, and now and then it adds
// it at the very time it had (old 3 p.m. = 15:00, new "5 p.m." also saved as 15:00) while telling her "5 p.m.".
// A change that changes nothing is never what she asked for: when she said one new time, that is the time.
const CLOCK_WORDS: Record<string, number> = { ...NUMBER_WORDS, doce: 12, twelve: 12 }
const SAID_TIME = new RegExp(
  `(?<![\\p{L}\\d:])(\\d{1,2}|${Object.keys(CLOCK_WORDS).join('|')})(?::(\\d{2}))?(?: ?o'?clock)? ?(a\\.? ?m\\b\\.?|p\\.? ?m\\b\\.?|in the (?:morning|afternoon|evening)|at night|(?:de|por|en) la (?:ma[nñ]ana|tarde|noche|madrugada))?(?![\\p{L}\\d])`,
  'giu'
)
// Minutes said in words ("y media", "half past") aren't worked out here: leave those messages alone
const SPOKEN_MINUTES = /(?<!\p{L})(y media|y cuarto|menos|half|quarter|thirty|fifteen|forty)(?!\p{L})/iu
/** The clock times she said in a way that leaves no doubt ("5 p.m.", "a las 5 de la tarde", "17:30"), as HH:MM. */
export function saidTimes(message: string): string[] {
  const times = new Set<string>()
  for (const m of message.matchAll(SAID_TIME)) {
    const hour = /^\d+$/.test(m[1]) ? Number(m[1]) : CLOCK_WORDS[m[1].toLowerCase()]
    const half = m[3]?.toLowerCase().replace(/[. ]/g, '')
    let h: number
    if (!half) {
      if (!m[2] || hour < 13) continue // a bare number, or "5:00" that could be morning or evening
      h = hour
    } else if (hour > 12) h = hour
    else if (half === 'am') h = hour % 12
    else if (half === 'pm') h = (hour % 12) + 12
    else if (hour === 12) continue // "12 de la mañana", "12 de la noche": noon or midnight, not for us to pick
    else h = /morning|ma[nñ]ana|madrugada/.test(half) ? hour : hour + 12
    if (h > 23 || Number(m[2] ?? 0) > 59) continue
    times.add(`${String(h).padStart(2, '0')}:${m[2] ?? '00'}`)
  }
  return [...times]
}
const sameTitle = (a: string, b: string) => {
  const norm = (t: string) => t.toLowerCase().replace(/[^\p{L}\d]+/gu, ' ').trim()
  return norm(a) === norm(b)
}
/** `deleted`: refs of the reminders this same request deletes (r1, r2…). */
export function fixUnchanged(action: Action, message: string, context: string | undefined, deleted: string[]): void {
  if (action.name !== 'add_reminder' || !context || SPOKEN_MINUTES.test(message)) return
  const input = action.input as { title?: string; time?: string }
  if (!input.title || !input.time) return
  for (const ref of deleted) {
    // The app lists it as "- [r1] Tomorrow 3:00 PM: call the dentist (detail)"
    const old = context.match(new RegExp(`^- \\[${ref}\\] .*?(\\d{1,2}):(\\d{2})\\s([AP])M: (.+)$`, 'mu'))
    if (!old) continue
    const oldTime = `${String((Number(old[1]) % 12) + (old[3] === 'P' ? 12 : 0)).padStart(2, '0')}:${old[2]}`
    if (oldTime !== input.time || !sameTitle(old[4].replace(/( \([^)]*\))+$/, ''), input.title)) continue
    const fresh = saidTimes(message).filter((t) => t !== oldTime)
    if (fresh.length === 1) input.time = fresh[0]
    return
  }
}

// A reply that says something was changed on the dashboard (only believable when a tool ran)
const CLAIMED =
  /(?<!\p{L})(marqu[eé]|marc[eé]|complet[eé]|agend[eé]|agregu[eé]|a[nñ]ad[ií]|borr[eé]|elimin[eé]|cancel[eé]|mov[ií]|cambi[eé]|guard[eé]|envi[eé]|program[eé]|anot[eé]|apunt[eé]|me quedo callad[ao]|he \p{L}+[ai]do|(qued[oó]|est[aá]) (marcad|completad|agendad|agregad|borrad|eliminad|cancelad|guardad|enviad)[ao]|(has been|is now|was) (marked|added|scheduled|deleted|removed|moved|saved|sent|emailed|completed)|(i'?ve|i have|i|done,?) (marked|added|scheduled|deleted|removed|moved|saved|sent|emailed|completed|cancell?ed)|marc[oó]|(estoy|quedo|qued[eé]) en modo silencio(so)?|i'm (now )?in quiet mode|i'll remind you|i'll stay quiet)(?!\p{L})/iu

// A reply that promises a reminder ("te recuerdo llamar a tu mamá a las cinco") when no tool was even tried
const PROMISED =
  /(?<!\p{L})(te (lo |la |los |las )?(recuerdo|recordar[eé]|aviso|avisar[eé])|(recordatorio|aviso)\P{L}+(\p{L}+\P{L}+){0,8}?(est[aá]|qued[oó]|queda) (ajustad|cambiad|actualizad|programad|movid|list|puest|configurad)[ao]|i('ll| will) remind you|reminder\P{L}+(\p{L}+\P{L}+){0,8}?(is|has been|was) (now |already )?(set|updated|changed|rescheduled|moved))(?!\p{L})/iu

/** An event, task or reminder of her own that this same answer already saved, field for field. */
export function twiceInOneAnswer(action: Action, saved: Action[]): boolean {
  if (!['add_event', 'add_task', 'add_reminder'].includes(action.name) || action.input.emailId) return false
  const same = JSON.stringify(action.input)
  return saved.some((x) => x.name === action.name && JSON.stringify(x.input) === same)
}

// Pamina's last reply asked for her go-ahead, and her answer gives it
const OFFERED = /(should i (set|send|add|schedule) it|shall i (set|send|add|schedule) it|¿lo confirmo|¿l[oa] (programo|env[ií]o|agrego|pongo))\?\s*$/i
const YES = /^\P{L}*(yes|yeah|yep|sure|s[ií]|ok|okay|correct|correcto|dale|claro|please|por favor|go ahead|do it|set it|send it|hazlo|adelante)(?!\p{L})(?!.*(?<!\p{L})(no|not|don't|wait|espera)(?!\p{L}))/iu

// The question Pamina's reply asks: the reply up to its last question mark, when only a little follows it (the model
// may add a sentence after the question, such as the hint about connecting Google Calendar). '' when it asks nothing,
// or she cut it short (kept ending in "…").
const HINT = /\s*(si conectas tu google calendar[^.?]*\.|if you connect your google calendar[^.?]*\.)\s*$/i
// The same request for her go-ahead, said without a question ("…; dime si lo confirmo.", "Let me know if I should set it."):
// her "sí" answers it just the same, so it is not asked a second time
const WANTS_YES =
  /(?<!\p{L})(?:(?:dime|d[ií]game|av[ií]same|ind[ií]came)\s+si\s+(?:l[oa]s?\s+)?(?:confirmo|env[ií]o|programo|guardo|agrego|pongo|mando)|conf[ií]rma(?:me|lo)|(?:let me know|tell me)\s+(?:if|whether)\s+(?:i should|you want me to|you'd like me to)\s+(?:set|send|schedule|add|save|go ahead)|(?:just )?say (?:yes|the word)|di(?:me)? que s[ií])(?!\p{L})[^.?!]{0,60}[.!]?\s*$/iu
export function asking(reply = ''): string {
  const text = reply.replace(HINT, '').trim()
  if (/…$/.test(text)) return ''
  return text.match(/^[\s\S]*\?(?=[^?]{0,160}$)/)?.[0] ?? (WANTS_YES.test(text) ? text : '')
}
/** Pamina's reply asked for her go-ahead ("¿Lo confirmo?", "Should I set it?"). */
const offered = (reply = ''): boolean => OFFERED.test(asking(reply)) || WANTS_YES.test(reply.replace(HINT, '').trim())

// Other short ways to give it ("Perfecto", "Está bien", "Sounds good"): only as a whole short answer with no "but" in it
const NODS = /^\P{L}*(perfect[oa]?|est[aá] bien|muy bien|bien|bueno|vale|de acuerdo|listo|exact[oa]|exactly|as[ií] es|as[ií] est[aá] bien|confirmad[oa]|confirm[oa]?|env[ií]al[oa]|m[aá]ndal[oa]|gu[aá]rdal[oa]|progr[aá]mal[oa]|cr[eé]al[oa]|ponl[oa]|sounds good|looks good|good|great|fine|alright|all right|right|that's right|that is right|that's it|absolutely|definitely|of course|por supuesto|desde luego)(?!\p{L})/iu
const BUTS = /(?<!\p{L})(no|not|don't|wait|espera\p{L}*|pero|but|mejor|c[aá]mbi\p{L}*|change|instead)(?!\p{L})/iu
/** Her whole answer is a go-ahead: "Sí", "Dale", "Perfecto", "Sounds good, thanks". */
export const agrees = (message: string): boolean => message.trim().split(/\s+/).length <= 6 && (YES.test(message) || NODS.test(message)) && !BUTS.test(message)

// She is changing something she already asked for, not adding another one
const CHANGING = /(?<!\p{L})(mejor|c[aá]mbi[ae]\p{L}*|mu[eé]v[ae]\p{L}*|p[aá]s[ae]l[oa]|en (vez|lugar)|instead|actually|make it|change|move|rather|reschedul\p{L}*|reprogram\p{L}*)(?!\p{L})/iu
const ANOTHER = /(?<!\p{L})(tambi[eé]n|adem[aá]s|otr[oa]|also|another|too|as well)(?!\p{L})/iu

// She has nothing to ask: thanks, a greeting, "can you hear me" (every word of the message is one of these)
const SMALL_TALK =
  /^(?:[\s,.!?¿¡]*(?:perfect[oa]?|great|genial|excelente|excellent|awesome|cool|nice|good|bien|muy bien|thanks|thank you|muchas gracias|gracias|okay|ok|vale|listo|entendido|got it|de acuerdo|all right|alright|hola|hello|hi|hey|oye|buenos d[ií]as|buenas tardes|buenas noches|buenas|good morning|good afternoon|good evening|pamina|me escuchas|me oyes|can you hear me|do you hear me|are you there|est[aá]s ah[ií]))+[\s,.!?¿¡]*$/iu
/** `lastReply`: what Pamina said just before. After a question or a request to confirm, "ok" is an answer, not small talk. */
export function smallTalk(message: string, lastReply = ''): boolean {
  // (a reply she cut short, kept ending in "…", may have been asking: her "perfecto" then is an answer too)
  return SMALL_TALK.test(message) && !/\?|confirm|…\s*$/i.test(lastReply)
}
// Pamina's last reply said it was done
const DONE = /^\P{L}*(listo|hecho|done|ya (est[aá]|qued[oó])|all set)(?!\p{L})/iu
// "Listo, anoté la tarea de llamar al banco para mañana. Si me dices una hora, te pongo un recordatorio": that turn is
// still waiting for its hour, so what she says next ("a las 9") completes it and the day she named there counts.
const WAITS_FOR_TIME = /(?<!\p{L})(si|cuando|dime|d[ií]game|av[ií]same|if|when|tell me|give me|let me know)(?!\p{L})[^.?!]{0,60}(?<!\p{L})(hora|time)(?!\p{L})/iu
/** Pamina's last reply closed what she had asked for: her next message starts something new. */
export const settled = (reply = ''): boolean => DONE.test(reply) && !WAITS_FOR_TIME.test(reply)
// "No, mejor no lo mandes", "No, gracias", "Never mind": she drops what was only proposed (not "borra", "cancel": those name something saved)
const DROPS = /(?<!\p{L})(no (l[oae]s? |se l[oa] )?(mandes|env[ií]es|hagas|pongas|guardes|programes|crees|confirmes|agregues)|d[eé]jalo|olv[ií]dalo|never ?mind|forget it|don't (send|set|do|add|schedule|save)|no,? (gracias|thanks|thank you))(?!\p{L})/iu
const TAKEN_BACK =
  /(?<!\p{L})(mejor no|d[eé]jalo(?: as[ií])?|olv[ií]dalo|no (?:l[oae]s? )?(?:mandes|env[ií]es|hagas|pongas|guardes|programes|crees|agregues)|never ?mind|forget (?:it|about it)|scratch that|don'?t (?:send|set|do|add|schedule|save) (?:it|that|anything))\P{L}*$/iu
const SAVED_ONE = /(?<!\p{L})(b[oó]rr\p{L}*|elim[ií]n\p{L}*|canc[eé]l\p{L}*|delet\p{L}*|remov\p{L}*|qu[ií]t\p{L}*)(?!\p{L})/iu
/**
 * She asks for nothing to be changed, so a reply that mentions what is done (or dropped) is no false claim:
 * small talk, a "sí" or "perfecto" after Pamina said it was done, or a "no" to what Pamina only proposed.
 */
export function nothingAsked(message: string, lastReply = ''): boolean {
  if (smallTalk(message, lastReply)) return true
  // She took it back in the same breath ("Recuérdame mañana a las 9 llamar al banco. No, mejor no, déjalo."):
  // a reply that says nothing was added is the truth
  // (only a request made and dropped in this one message: "no lo mandes" about something already saved asks to undo it)
  const back = message.match(TAKEN_BACK)
  const before = back ? message.slice(0, back.index) : ''
  if (back && /[.!?…;]\s*(?:\p{L}+,?\s+){0,3}$/u.test(before) && before.split(/[.!?…;]/)[0].trim().split(/\s+/).length >= 4 && !DONE.test(lastReply) && !CLAIMED.test(lastReply)) return true
  const cut = /…\s*$/.test(lastReply)
  if (agrees(message) && !cut && !asking(lastReply) && (DONE.test(lastReply) || CLAIMED.test(lastReply) || PROMISED.test(lastReply))) return true
  const proposed = cut || offered(lastReply)
  const short = message.trim().split(/\s+/).length
  // ("No, mejor no lo mandes", "No, better not", "Actually, never mind": "mejor" and "actually" change nothing here)
  const plain = message.replace(/(?<!\p{L})(?:(?:mejor|better|rather) (?=not?(?!\p{L}))|actually,? (?=(?:no|not|don't|never ?mind|forget)(?!\p{L})))/giu, '')
  const drops = short <= 2 || DROPS.test(message) || plain !== message
  return proposed && /^\P{L}*no(?!\p{L})/iu.test(message) && drops && !CHANGING.test(plain) && !SAVED_ONE.test(message) && saidTimes(message).length === 0
}

// Her whole message is a yes, with nothing else in it ("Sí.", "Ok, gracias", "Envíalo")
const BARE_YES =
  /^(?:[\s,.!¡]*(?:yes|yeah|yep|sure|s[ií]|ok|okay|correct[oa]?|dale|claro|please|por favor|gracias|thanks|thank you|perfect[oa]?|est[aá] bien|muy bien|bien|bueno|vale|listo|de acuerdo|exact[oa]|confirm[oa]|adelante|hazlo|go ahead|do it|env[ií]al[oa]|m[aá]ndal[oa]|send it)(?!\p{L}))+[\s,.!]*$/iu
const ANYTHING_ELSE = /(?<!\p{L})(algo m[aá]s|alguna otra cosa|anything else|something else)(?!\p{L})[^?]{0,30}\?\s*$/iu
/**
 * A yes that answers nothing: Pamina had asked her nothing (or only if there was anything else). There is no email in it
 * to write: the one she said yes to is already on its way.
 */
export function yesToNothing(message: string, lastReply = ''): boolean {
  if (!BARE_YES.test(message)) return false
  // (a reply she cut short may have been asking, unless it began by saying it was done)
  if (/…\s*$/.test(lastReply)) return DONE.test(lastReply)
  const question = asking(lastReply)
  return !question || ANYTHING_ELSE.test(question)
}
const GONE = /(?<!\p{L})(en camino|enviad[oa]s?|(?:lo|se) envi[eéó]|on its way|sent)(?!\p{L})/iu
/** Pamina had just said an email went out, and all she says is yes. (One that failed is still on her screen.) */
export const emailGone = (message: string, lastReply = ''): boolean =>
  yesToNothing(message, lastReply) && GONE.test(lastReply) && !/(?<!\p{L})(no|not|couldn't|didn't)(?!\p{L})/iu.test(lastReply)
const NO_EMAIL_ASKED =
  'Not done: she only said yes, and you had asked her nothing about an email. The one she confirmed before did go out: never draft it again and never say it was not sent. Answer in one short sentence, without saying that you drafted or sent anything new.'

const ALREADY =
  'Not added: this exact reminder is already on her list, saved in an earlier turn. Do not add it again, do not apologize and do not say it was not saved. If she asked for nothing new, just answer what she said in one short sentence.'
const ALREADY_TASK =
  'Not added: this exact task is already on her list. Do not add it again, do not apologize and do not say it was not saved: tell her in one short sentence that it is already on her list.'
/** The open task on her list with this title ("- [t1] Comprar pan (medium priority, due tomorrow)"): its ref. `deleted`: refs this same request removes. */
export function sameTask(raw: unknown, context: string | undefined, deleted: string[] = []): string | undefined {
  const title = (raw as { title?: unknown } | undefined)?.title
  if (!context || typeof title !== 'string' || !title.trim()) return undefined
  for (const line of context.matchAll(/^- \[(t\d+)\] (.+) \((?:\p{L}+) priority(?:, due [^)]*)?\)$/gmu)) {
    if (!deleted.includes(line[1]) && sameTitle(line[2], title)) return line[1]
  }
  return undefined
}
/**
 * The reminder on her list that is the same as this one (title, day, time and email): its ref. The context lists each
 * day as "- Friday, December 11 (tomorrow) = 2026-12-11: reminder [r1] 9:00 AM Call mom; …" and the reminders as
 * "- [r1] Tomorrow 9:00 AM: Call mom (by email to x@y.z, id …)". `deleted`: refs this same request removes.
 */
export function sameReminder(raw: unknown, context: string | undefined, deleted: string[] = []): string | undefined {
  const input = (raw ?? {}) as { date?: unknown; email?: unknown; repeat?: unknown }
  const email = typeof input.email === 'string' ? input.email.toLowerCase() : ''
  return twins(raw, context, deleted).find((t) => {
    // One on the list that repeats already covers this day; a new one that repeats is not the same as one that comes once
    return t.to === email && (t.often === repeatWords(input.repeat, input.date) || (!!t.often && !input.repeat))
  })?.ref
}

/**
 * She is signed in with Google and her calendar has no event with this reminder's title on its day: a reminder on
 * her list that looks the same lost its calendar copy (deleted there, or never made), so nobody would see it.
 */
export function offCalendar(raw: unknown, context: string | undefined): boolean {
  const input = (raw ?? {}) as { title?: unknown; date?: unknown }
  if (!context || !/^Google Calendar: connected/m.test(context) || typeof input.title !== 'string' || typeof input.date !== 'string') return false
  const day = context.match(new RegExp(`^- [^\\n]* = ${input.date}: (.+)$`, 'm'))?.[1]
  if (!day) return false
  const title = input.title
  return !day.split(/; (?=reminder \[r\d+\] |\[e\d+\] )/).some((item) => {
    const m = item.match(/^\[e\d+\] (?:all day|\S+\s[AP]M–\S+\s[AP]M) (.+)$/u)
    return m ? sameTitle(m[1], title) : false
  })
}

/** The reminders on her list with this one's title, on its day, at its time: ref, who it is emailed to, how often it repeats. */
function twins(raw: unknown, context: string | undefined, deleted: string[]): { ref: string; to: string; often: string }[] {
  const input = (raw ?? {}) as { title?: unknown; date?: unknown; time?: unknown }
  if (!context || typeof input.title !== 'string' || typeof input.date !== 'string' || typeof input.time !== 'string') return []
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) return []
  const day = context.match(new RegExp(`^- [^\\n]* = ${input.date}: (.+)$`, 'm'))?.[1]
  if (!day) return []
  const found: { ref: string; to: string; often: string }[] = []
  // (a title may hold "; " itself: items start with "reminder [r1]" or an event's "[e1]")
  for (const item of day.split(/; (?=reminder \[r\d+\] |\[e\d+\] )/)) {
    const m = item.match(/^reminder \[(r\d+)\] (\d{1,2}):(\d{2})\s([AP])M (.+)$/u)
    if (!m || deleted.includes(m[1])) continue
    const time = `${String((Number(m[2]) % 12) + (m[4] === 'P' ? 12 : 0)).padStart(2, '0')}:${m[3]}`
    if (time !== input.time || !sameTitle(m[5], input.title)) continue
    const line = context.match(new RegExp(`^- \\[${m[1]}\\] .*$`, 'm'))?.[0] ?? ''
    found.push({ ref: m[1], to: line.match(/\(by (?:email|notification) to (\S+?)[,)]/)?.[1]?.toLowerCase() ?? '', often: line.match(/\(repeats ([^)]+)\)/)?.[1] ?? '' })
  }
  return found
}

/** The reminder that comes once which a new repeating one (same title, first day and time) takes the place of: its ref. */
export function madeRepeating(raw: unknown, context: string | undefined, deleted: string[] = []): string | undefined {
  if (!REPEATS.includes((raw as { repeat?: unknown } | undefined)?.repeat as string)) return undefined
  return twins(raw, context, deleted).find((t) => !t.often)?.ref
}

/**
 * The reminder a new one replaces: she is correcting the time ("no, mejor a las cinco") and the model added
 * the same reminder again at the new time without deleting the old one. Returns that one's ref (r1…).
 */
export function replaced(action: Action, message: string, context: string | undefined, deleted: string[]): string | undefined {
  if (action.name !== 'add_reminder' || !context || !CHANGING.test(message) || ANOTHER.test(message)) return undefined
  const input = action.input as { title?: string; date?: string; time?: string }
  if (!input.title || !input.time) return undefined
  const same: string[] = []
  for (const line of context.matchAll(/^- \[(r\d+)\] .*?(\d{1,2}):(\d{2})\s([AP])M: (.+)$/gmu)) {
    const time = `${String((Number(line[2]) % 12) + (line[4] === 'P' ? 12 : 0)).padStart(2, '0')}:${line[3]}`
    if (sameTitle(line[5].replace(/( \([^)]*\))+$/, ''), input.title)) same.push(deleted.includes(line[1]) || time === input.time ? '' : line[1])
  }
  // Only when it is clear which one: a single reminder with that title, still there, at another time
  return same.length === 1 && same[0] ? same[0] : undefined
}

// She asked to send an email straight away, without the read-back
const SEND_NOW = /(directamente|ya mismo|de una vez|sin (revisar|leer|confirmar)|no me (lo )?(leas|mandes a revisar|preguntes)|send it (now|right away|directly|straight away)|just send|without (reading|checking|asking))/i

// Spanish or English? Accents and common words are enough for one or two sentences
const word = (list: string) => new RegExp(`(?<!\\p{L})(${list})(?!\\p{L})`, 'giu')
const ES_WORDS = word(
  'el|la|los|las|de|del|al|mi|mis|que|y|en|un|una|para|con|por|tu|tus|es|recuerda|llama|llamar|pon|ponme|agrega|anota|est[aá]|listo|hola|s[ií]|ma[nñ]ana|hoy|reuni[oó]n|tienes|tengo|qu[eé]|c[oó]mo|cu[aá]ndo|d[ií]a|hora|tarea|recordatorio|ya|puedes|puede|hablar|habla|dime|gracias|favor|necesito|quiero|termin[eé]|qu[eé]date|silencio|despierta|correo|env[ií]a|agenda|recu[eé]rdame|av[ií]same|borra|cancela|mu[eé]vela|ahora|bien|nada|todo|eso|adi[oó]s|perd[oó]n|tambi[eé]n|despu[eé]s|as[ií]|o|se|lo|le|te|su|sus|hay|soy|estoy|eres|nuevo|nueva|otro|otra|este|esta|ese|esa|pero|porque|cuando|cu[aá]l|qui[eé]n|d[oó]nde|haz|hazme|crea|cambia|elimina|quita|manda|m[aá]ndame|recordar|recordarme|minutos|horas|semana|lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo|buenos|buenas|tardes|noches'
)
// (not the ones Spanish has too, "a", "me" or "no", nor names such as Will)
const EN_WORDS = word(
  "the|and|you|your|is|are|to|of|it|for|on|at|have|today|tomorrow|meeting|done|okay|what|with|i|my|we|our|they|this|that|these|those|an|in|from|by|about|but|or|if|not|yes|need|want|would|could|should|can|do|does|did|don['’]t|was|were|when|where|who|how|why|which|please|thanks|thank|hello|hi|hey|new|another|just|now|remind|add|delete|remove|change|send|create|make|give|tell|show|minutes?|hours?|week|month|next|every|morning|afternoon|evening|tonight|monday|tuesday|wednesday|thursday|friday|saturday|sunday"
)
/**
 * The text without what doesn't tell its language: names of people and places ("René", "Juan de la Cruz", "Los Angeles")
 * and words English borrowed with their accent. A capitalized word that opens a sentence may be Spanish ("Envíame…"), so
 * it only counts as a name next to English words or when nothing but names was said.
 */
function withoutNames(text: string): string {
  const names = Boolean(text.match(EN_WORDS)) || !/(?<!\p{L})\p{Ll}/u.test(text)
  return text
    .replace(/(?<!\p{L})(caf[eé]s?|r[eé]sum[eé]s?|fianc[eé]e?|jalape[nñ]os?|pi[nñ]atas?|clich[eé]s?|d[eé]cor|entr[eé]es?|matin[eé]e|pur[eé]e)(?!\p{L})/giu, ' ')
    .replace(/(?<=\p{Lu}\p{L}+ )(de la|de los|de las|del|de|y)(?= \p{Lu})/gu, ' ')
    .replace(/(?<=\p{L},? )(El|La|Los|Las|Del|De|Al)(?!\p{L})/gu, ' ')
    .replace(/(?<!\p{L})(?=\p{L}*[ñáéíóúÑÁÉÍÓÚ])\p{Lu}\p{L}*/gu, (w, at: number) => (w.match(ES_WORDS) || (!names && !/\p{L},? $/u.test(text.slice(0, at))) ? w : ' '))
}
export function languageOf(text: string): 'es' | 'en' {
  text = withoutNames(text)
  const es = (text.match(ES_WORDS)?.length ?? 0) + (/[ñ¿¡áéíóú]/i.test(text) ? 2 : 0)
  const en = text.match(EN_WORDS)?.length ?? 0
  return es > en ? 'es' : 'en'
}
/** The language when the text itself tells; undefined for a short answer that could be either ("No", "Ok", "Confirmo", a name). */
export function languageHint(text: string): 'es' | 'en' | undefined {
  const t = withoutNames(text).replace(/(?<!\p{L})(ok|okay|no|pamina)(?!\p{L})/giu, ' ')
  const es = (t.match(ES_WORDS)?.length ?? 0) + (/[ñ¿¡áéíóú]/i.test(t) ? 2 : 0)
  const en = t.match(EN_WORDS)?.length ?? 0
  return es === en ? undefined : es > en ? 'es' : 'en'
}


async function speak(text: string, voice: VoiceId = VOICE_ID): Promise<string> {
  const res = await polly.send(
    new SynthesizeSpeechCommand({
      Engine: 'generative',
      VoiceId: voice,
      OutputFormat: 'mp3',
      Text: text.slice(0, 2900),
    }),
    { abortSignal: AbortSignal.timeout(8000) }
  )
  const bytes = await res.AudioStream?.transformToByteArray()
  if (!bytes?.length) throw new Error('Empty audio')
  return Buffer.from(bytes).toString('base64')
}

export async function chat({ message, context, fallback, history, tz, speak: withVoice = true, calendar, userId, hold = false }: ChatInput): Promise<ChatOutput> {
  const t0 = Date.now()
  let reply: string
  let source: ChatOutput['source'] = 'model'
  let model: string | undefined
  let note: string | undefined
  let actions: Action[] = []
  let addresses: string[] = []
  reply = ''
  for (const id of [...new Set([MODEL_ID, BACKUP_MODEL_ID])]) {
    try {
      later = hold ? [] : undefined
      ;({ reply, actions, addresses } = await askModel(id, message, context, history, tz, userId))
      // A plain goodbye always ends the call, even if the model only said goodbye
      if (GOODBYE.test(message.trim()) && !actions.some((a) => a.name === 'end_conversation')) {
        actions.push({ name: 'end_conversation', input: {} })
      }
      model = id
      break
    } catch (err) {
      console.warn('Model unavailable', { model: id, name: (err as Error).name, message: (err as Error).message })
      note = (err as Error).name
      if (later) later = []
    }
  }
  // (a schedule whose reminder was refused after all, by a later check, is not created)
  const jobs = (later ?? []).filter((j) => j.kind !== 'schedule' || actions.some((a) => a.input.emailId === j.id))
  later = undefined
  // Through the app: meetings for people who use it, and the ones she deleted or moved (see invites.ts)
  const through = model && userId && !GOOGLE_ON.test(context ?? '') ? await inviteJobs(actions, userId, context ?? '', tz, languageOf(reply) === 'es').catch(() => []) : []
  if (hold) jobs.push(...through)
  else reply = notInvited(reply, await runInvites(through))
  let held: Held | undefined
  if (!model) {
    reply = fallback || "I'm having trouble reaching my model right now. Please try again in a moment."
    source = 'prepared'
  }
  // Her Google Calendar is written before she hears "done"; if Google refused, she hears that instead
  if (model && calendar) {
    // Signed in with Google: a reminder she asks for is also an event on her Google Calendar
    const own = actions.some((a) => a.name === 'add_event' || (a.name === 'delete_item' && /^e/.test(String(a.input.ref))))
    actions = reminderEvents(actions)
    const changes = actions.some((a) => (a.name === 'add_event' && a.input.synced !== true) || (a.name === 'delete_item' && /^e/.test(String(a.input.ref))))
    if (hold) {
      if (changes) held = { jobs, own }
    } else {
      ;({ reply, actions } = await writeCalendar(reply, actions, own, calendar))
    }
  }
  if (hold && jobs.length) held ??= { jobs, own: false }
  // The app says Google is connected but her session is gone: the reminder is saved, its calendar copy is not
  if (model && !calendar && /^Google Calendar: connected/m.test(context ?? '') && actions.some((a) => a.name === 'add_reminder')) {
    reply = notOnCalendar(reply, 'reconnect')
  }
  const t1 = Date.now()

  // A voice change asked for in this very message applies to this reply
  const asked = actions.find((a) => a.name === 'voice_settings')?.input as { textOnly?: boolean } | undefined
  const voiced = asked?.textOnly === undefined ? withVoice : !asked.textOnly

  const lang = languageOf(reply)
  // On screen an address is written (ana@empresa.ec); her voice says it ("ana arroba empresa punto e c")
  const used = actions.flatMap((a) => [a.input.to, a.input.email]).filter((v): v is string => typeof v === 'string' && EMAIL.test(v))
  reply = writtenAddresses(reply, [...addresses, ...used, ...guestsOf(actions), ...knownAddresses(context ?? '')], [...used, ...namedWithPlus(reply, context ?? '')])
  const say = spokenAddresses(reply, lang === 'es')
  let voice: string = lang === 'es' ? VOICE_ID_ES : VOICE_ID
  let audio: string | null = null
  // Her voice is AssemblyAI's; if it fails, a Polly voice of the same kind
  if (voiced) {
    try {
      ;({ audio, voice } = await assemblySpeech(say, lang))
    } catch (err) {
      console.error('AssemblyAI speech failed', { name: (err as Error).name, message: (err as Error).message })
    }
  }
  try {
    if (voiced && !audio) {
      voice = POLLY_LIKE[lang]
      audio = await speak(say, voice as VoiceId)
    }
  } catch (err) {
    console.error('Polly failed', { name: (err as Error).name, message: (err as Error).message })
  }
  return { reply, ...(say !== reply ? { say } : {}), source, model, actions, ...(held ? { held } : {}), voice, lang, audio, ms: { model: t1 - t0, voice: Date.now() - t1 }, note }
}

/** What an answer leaves to do through the app: the guests of its new meetings, and of the ones it deleted or moved. */
async function inviteJobs(actions: Action[], sender: string, context: string, tz: string | undefined, spanish: boolean): Promise<Job[]> {
  const invite = (a: Action, guests: string[], again: boolean): Job => ({
    kind: 'invite',
    sender,
    invite: {
      title: String(a.input.title ?? '').slice(0, 140),
      date: String(a.input.date ?? ''),
      ...(a.input.allDay === true ? { allDay: true } : { start: String(a.input.start ?? ''), end: String(a.input.end ?? '') }),
      ...(typeof a.input.repeat === 'string' ? { repeat: a.input.repeat } : {}),
      ...(typeof a.input.location === 'string' && a.input.location ? { location: a.input.location } : {}),
      ...(typeof a.input.calendar === 'string' ? { calendar: a.input.calendar } : {}),
      guests,
      tz: timeZone(tz),
      spanish,
      ...(again ? { again: true } : {}),
    },
  })
  const adds = actions.filter((a) => a.name === 'add_event' && a.input.reminder !== true)
  const out: Job[] = []
  const carried = new Set<Action>()
  for (const a of actions) {
    const ref = String(a.input.ref ?? '')
    if (a.name !== 'delete_item' || !/^e\d+$/.test(ref)) continue
    const sent = await sentFor(sender, context, ref)
    if (!sent) continue
    // Moved (deleted and added again in this answer): it moves on the guests' calendars too, whoever the model named
    const moved = adds.find((x) => isEvent(context, ref, String(x.input.title ?? '')))
    out.push({ kind: 'uninvite', sender, ids: [sent.id], spanish, quiet: Boolean(moved) })
    if (moved && moved.input.inApp !== true && !carried.has(moved)) {
      carried.add(moved)
      out.push(invite(moved, sent.guests, true))
    }
  }
  for (const a of adds) {
    const guests = Array.isArray(a.input.guests) ? a.input.guests.filter((g): g is string => typeof g === 'string' && g.includes('@')) : []
    if (a.input.inApp === true && guests.length) out.push(invite(a, guests, a.input.again === true))
  }
  return out
}

/** Does them. Returns the addresses an invitation did not reach. */
async function runInvites(jobs: Job[]): Promise<string[]> {
  const failed: string[] = []
  for (const job of jobs) {
    try {
      if (job.kind === 'uninvite') await withdrawInvites(job.sender, job.ids, { spanish: job.spanish, quiet: job.quiet })
      else if (job.kind === 'invite') failed.push(...(await sendInvites(job.sender, job.invite)).failed)
    } catch (err) {
      console.warn('Invitation job failed', { kind: job.kind, name: (err as Error).name, message: (err as Error).message })
      if (job.kind === 'invite') failed.push(...job.invite.guests)
    }
  }
  return [...new Set(failed)]
}
/** She hears it when an invitation did not get there (the meeting itself is on her calendar). */
const notInvited = (reply: string, failed: string[]): string =>
  !failed.length
    ? reply
    : languageOf(reply) === 'es'
      ? `${reply} Pero la invitación no le llegó a ${failed.join(', ')}: inténtalo otra vez en un momento.`
      : `${reply} But the invitation did not reach ${failed.join(', ')}: please try again in a moment.`

/** Her Google Calendar is written before she hears "done"; if Google refused, she hears that instead. */
async function writeCalendar(reply: string, actions: Action[], own: boolean, calendar: NonNullable<ChatInput['calendar']>): Promise<{ reply: string; actions: Action[]; failed: boolean }> {
  const done = await calendar(actions, languageOf(reply) === 'es').catch(() => ({ actions: actions.filter((a) => a.name !== 'add_event'), failed: 'google' as const }))
  if (!done.failed) return { reply, actions: done.actions, failed: false }
  if (!own) return { reply: notOnCalendar(reply, done.failed), actions: done.actions, failed: true }
  const spanish = languageOf(reply) === 'es'
  return {
    actions: done.actions,
    failed: true,
    reply:
      done.failed === 'reconnect'
        ? spanish
          ? 'No pude cambiar tu calendario: necesito que vuelvas a iniciar sesión con Google en la aplicación.'
          : "I couldn't change your calendar: please sign in with Google again in the app."
        : spanish
          ? 'No pude guardar eso en tu calendario de Google. Inténtalo otra vez en un momento.'
          : "I couldn't save that to your Google Calendar. Please try again in a moment.",
  }
}

/**
 * The app is about to say a held answer: do what it left (see ChatInput.hold). `reply` comes back only when
 * she must hear something else, because part of it could not be done.
 */
export async function commitTurn(reply: string, actions: Action[], held: Held, calendar?: ChatInput['calendar']): Promise<{ actions: Action[]; reply?: string }> {
  const viaApp = (j: Job) => j.kind === 'invite' || j.kind === 'uninvite'
  const through = held.jobs.filter(viaApp)
  const { undone, ...done } = await commitRest(reply, actions, { ...held, jobs: held.jobs.filter((j) => !viaApp(j)) }, calendar)
  // (what the answer was about could not be saved: nobody is told about a meeting that is not there)
  if (undone || !through.length) return done
  const unreached = await runInvites(through)
  return unreached.length ? { ...done, reply: notInvited(done.reply ?? reply, unreached) } : done
}
async function commitRest(reply: string, actions: Action[], held: Held, calendar?: ChatInput['calendar']): Promise<{ actions: Action[]; reply?: string; undone?: boolean }> {
  const spanish = languageOf(reply) === 'es'
  const failed = new Set<string>() // schedule ids and refs of what could not be done
  for (const job of held.jobs) {
    try {
      if (job.kind === 'schedule') await scheduleReminderEmail(job.reminder, job.id)
      else if (job.kind === 'send') {
        await sendReminderEmail(job.reminder)
        await cancelReminderEmail(job.cancel).catch(() => {})
      }
    } catch (err) {
      console.warn('Held job failed', { kind: job.kind, name: (err as Error).name, message: (err as Error).message })
      failed.add(job.kind === 'schedule' ? job.id : job.kind === 'send' ? job.ref : '')
    }
  }
  // Only the notification of a reminder of her own failed: the reminder itself is kept, and she hears so
  const silent = (a: Action) => a.name === 'add_reminder' && a.input.push === true && !a.input.email && failed.has(String(a.input.emailId))
  const quiet = actions.filter(silent).map((a) => String(a.input.emailId))
  if (quiet.length) {
    actions = actions.map((a) => (silent(a) ? { name: a.name, input: { ...a.input, push: undefined, emailId: undefined } } : a))
    quiet.forEach((id) => failed.delete(id))
    reply += spanish ? ' Pero no pude programar la notificación: solo sonará con la aplicación abierta.' : " But I couldn't set the notification: it will only ring while the app is open."
  }
  if (failed.size) {
    // The reminder that was going to be emailed is not saved at all: she hears that it failed
    actions = actions.filter((a) => !failed.has(String(a.input.emailId ?? '')) && !(a.name === 'delete_item' && failed.has(String(a.input.ref ?? ''))))
    // ...and nothing of this answer touches her calendar: a meeting being moved stays where it was
    const calendarChange = (a: Action) => a.input.synced !== true && (a.name === 'add_event' || (a.name === 'delete_item' && /^e\d+$/.test(String(a.input.ref ?? ''))))
    return { undone: true, actions: actions.filter((a) => !calendarChange(a)), reply: spanish ? 'No pude programarlo. Inténtalo otra vez en un momento.' : "I couldn't schedule that. Please try again in a moment." }
  }
  // Her Google session ended meanwhile: the calendar copy of a reminder is not made (the app would show it as a meeting)
  if (!calendar) return { actions: actions.filter((a) => !(a.name === 'add_event' && a.input.reminder === true)), ...(quiet.length ? { reply } : {}) }
  const done = await writeCalendar(reply, actions, held.own, calendar)
  return { actions: done.actions, ...(done.failed || quiet.length ? { reply: done.reply } : {}), ...(done.failed && held.own ? { undone: true } : {}) }
}

const SPANISH = /\b(recu[eé]rd|correo|ma[nñ]ana|tarde|noche|las|por|el|la|de|que|para)\b/i

/**
 * A reminder she wants by email. The address must be clear and read back to her first: until she confirms,
 * nothing is saved and the model is told what to read back. Once confirmed, the email is scheduled for the
 * reminder's time and the reminder keeps the schedule's id (deleting it cancels the email).
 * Returns undefined for any other call.
 */
// She wants it sent to herself, by email
// She is saying an address in this message ("it's ana arroba empresa punto com")
const DICTATING = /@|(?<!\p{L})(arroba|punto|dot)(?!\p{L})/iu
const TO_SELF = /(?<!\p{L})(m[aá]nd[a-z]*me|env[ií]a?me|env[ií][a-z]*me|recu[eé]rdame|remind me|a m[ií] correo|mi correo|email me|e-?mail it to me|send me|send it to me|to me|my email|my inbox)(?!\p{L})/iu
// Email as the way it reaches her ("por correo", "email me"), not as the thing to do ("revisar el correo", "check my email")
const BY_MAIL =
  /(?<!\p{L})((por|al|a mi|en mi|v[ií]a) (correo|e-?mail|mail)|(m[aá]nd|env[ií])\p{L}*me (un |el |ese |este )?(correo|e-?mail|mail|recordatorio)|e-?mail me|by e-?mail|(send|shoot) me an? e-?mail|e-?mail it to me|to my (e-?mail|inbox))(?!\p{L})/iu

/**
 * The address (on the same domain) in the last thing she heard: "renee@x.ec", "Rene at x dot e c" or
 * "Rene arroba x punto e c". The last one said counts.
 */
/**
 * The address the last reply read back, when it is another spelling of this one ("jen", not "gen"): her yes is for
 * what she heard. When she is not answering yes ("lo mismo para Luis"), a saved contact's address stays as it is unless
 * what was read back is that same address a letter or two apart: the address of another contact at the same
 * company, said a moment ago, is not a correction of this one.
 */
export function heardInstead(lastReply: string, address: string, context: string, saidYes = false): string | undefined {
  const latest = lastReadBack(lastReply, address)
  if (!latest || latest === address) return undefined
  if (saidYes) return latest // her yes to the question that read it back: what she heard
  const saved = [...context.matchAll(/^- (.+?) <([^<>\s]+@[^<>\s]+)>/gmu)].map((m) => m[2].toLowerCase())
  if (saved.includes(latest)) return undefined // somebody else's
  if (saved.includes(address) && editDistance(latest, address) > 2) return undefined
  return latest
}

export function lastReadBack(reply: string, address: string): string | undefined {
  const [, domain = ''] = address.split('@')
  const label = domain.split('.')[0]
  if (!label) return undefined
  const esc = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  // the part before the @, as written ("ana.maria") or as said ("ana dot maria", "ana punto maria")
  const joint = '\\s+(?:dot|punto|underscore|guion bajo|dash|guion)\\s+'
  // ("+" too: "ana+work@x.com" read back must not come out as "work@x.com", another person's address)
  const word = '[\\p{L}0-9._+-]+'
  const re = new RegExp(`(${word}(?:${joint}${word})*)(?:\\s*@\\s*|,?\\s+(?:at|arroba)\\s+)${esc}(?!\\p{L})`, 'giu')
  let local: string | undefined
  for (const m of plusWritten(reply, [address]).matchAll(re)) local = m[1]
  if (!local) return undefined
  local = local
    .replace(/\s+(dot|punto)\s+/giu, '.')
    .replace(/\s+(underscore|guion bajo)\s+/giu, '_')
    .replace(/\s+(dash|guion)\s+/giu, '-')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/^[._-]+|[._-]+$/g, '')
  return local ? `${local}@${domain}` : undefined
}

/** Speech recognition misspells the very person a reminder is for ("Kinesis" for her contact Genesis): the contact's name wins. */
export function rightName(text: string, address: string, context: string): string {
  const people = [...context.matchAll(/^- (.+?) <([^<>\s]+@[^<>\s]+)>/gmu)]
  const plain = (w: string) => w.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
  const words = (names: string[]) => names.flatMap((n) => n.match(/\p{L}{4,}/gu) ?? [])
  const theirs = words(people.filter((p) => p[2].toLowerCase() === address).map((p) => p[1]))
  const known = new Set(words(people.map((p) => p[1])).map(plain))
  return text.replace(/\p{Lu}\p{L}{3,}/gu, (w) =>
    known.has(plain(w)) ? w : (theirs.find((n) => editDistance(plain(n), plain(w)) <= Math.min(2, Math.floor(plain(n).length / 3))) ?? w)
  )
}

/** The hour she said for today is over and she named no other day: whether to send it tomorrow is hers to say. */
export function hourPassed(i: Record<string, unknown>, message: string, recent: string, context: string): boolean {
  const now = context.match(/\((\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})\)/)
  if (!now || i.repeat || !saidTimes(message).length || typeof i.time !== 'string' || i.time > now[2]) return false
  const next = new Date(Date.parse(`${now[1]}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10)
  const named = MONTH_DAY.test(recent) || WEEKDAYS.some(([re]) => re.test(recent)) || OTHER_DAYS.some(([re, n]) => n > 0 && re.test(recent))
  return i.date === next && !named
}

export async function emailReminder(
  name: string,
  raw: unknown,
  message: string,
  context = '',
  tz?: string,
  guess?: Resolved, // the address worked out from the conversation, when there is one
  spanish = languageOf(message) === 'es',
  lastReply = '',
  recent = message, // her last few messages
  asked = lastReply, // Pamina's last few replies
  userId?: string, // signed in: who is asking, so it can go as a notification
  moved = false // this turn changes a reminder she already has: it stays on its day, so "a las 11" is not tonight
): Promise<{ input: Record<string, unknown> } | { error: string } | undefined> {
  const i = { ...((raw ?? {}) as Record<string, unknown>) }
  if (name !== 'add_reminder') return undefined
  // (a saved address with a plus sign, said aloud in her last reply, is read as that address)
  lastReply = plusWritten(lastReply, knownAddresses(context))
  // Her own address, saved once (there is no sign-in email)
  const own = context.match(/^Her own email[^:]*: (\S+@\S+)$/m)?.[1]
  // "Mándame un recordatorio por correo", "email me…": to herself, whatever the model wrote in email
  const toSelf =
    TO_SELF.test(recent) || (typeof i.email === 'string' && /^(me|myself|my email|mine|mi correo|m[ií]|yo|a m[ií]|her|herself|own|self)$/i.test(i.email.trim()))
  const named = typeof i.email === 'string' && i.email.trim() ? i.email.trim() : ''
  if (!named && !(toSelf && BY_MAIL.test(recent))) return undefined // a reminder in the app only
  // "Remind Ana and me": the model wrote "me" for her own copy, but she asked for no email and has no address saved.
  // Hers is a reminder in the app: she is not asked for an address.
  if (!own && !BY_MAIL.test(recent) && !TO_SELF.test(recent) && /^(me|myself|my email|mine|mi correo|m[ií]|yo|a m[ií]|her|herself|own|self)$/i.test(named)) return undefined
  // Someone she named or dictated comes first ("recuérdame por correo para Carlos"); otherwise her own address
  let found: Resolved = { sure: false, heard: named }
  try {
    if (named) found = await resolveAddress(named, context)
  } catch {
    // stays unclear
  }
  // The conversation as a whole makes it clear, but an address dictated for someone else is never her own
  const hers = !toSelf || !!named || DICTATING.test(message) || /(tu correo|tu direcci[oó]n|your email|your address)/i.test(asked)
  if ((!found.sure || !found.address) && guess?.address && hers) found = guess
  if ((!found.sure || !found.address) && toSelf && own) found = { address: own, sure: true, heard: named }
  // To herself, her address not saved yet, and she hasn't said it: ask for it once (never "the address of Helixona")
  if ((!found.sure || !found.address) && toSelf && !own) {
    return { error: 'Not saved yet: she wants it emailed to herself and her own email is not saved. Ask her for her email address. Do not ask anything else.' }
  }
  // Her own address: the one saved, or the one she gave when asked for hers (saving it is up to her, on the Dashboard)
  if (found.address && (found.address === own || (!own && toSelf && /(tu correo|tu direcci[oó]n|your email|your address)/i.test(asked)))) i.mine = true
  else delete i.mine
  // The day and time she will hear read back are the ones that get saved (today's hour that already passed, a weekday…)
  if (typeof i.date === 'string' && typeof i.time === 'string') {
    const action: Action = { name, input: { ...i } }
    fixWeekday(action, message, context)
    fixHalfDay(action, message, context, moved, settled(lastReply) ? '' : recent)
    fixTwelve(action, message)
    fixPast(action, context, message)
    Object.assign(i, { date: action.input.date, time: action.input.time })
  }
  if (!found.sure || !found.address) {
    return {
      error: `Not saved: the email address was not clear (heard "${found.heard}"). Ask her in one short question to say just the address again, slowly (spelling the name if it is unusual).`,
    }
  }
  // Her yes is for the address she heard last: when she corrected it ("with just one E"), that last
  // read-back wins over whatever the model sends now
  const latest = heardInstead(lastReply, found.address, context, asking(lastReply) !== '' && (YES.test(message) || agrees(message)))
  if (latest) found = { ...found, address: latest, sure: true }
  if (!found.address) return undefined
  if (i.mine !== true && typeof i.title === 'string') i.title = rightName(i.title, found.address, context)
  if (i.mine !== true && typeof i.note === 'string') i.note = rightName(i.note, found.address, context)
  if (typeof i.title === 'string') {
    // ("Reminder about the report for Genesis" says no more than the title does)
    const who = i.mine === true ? '' : [...context.matchAll(/^- (.+?) <([^<>\s]+@[^<>\s]+)>/gmu)].filter((p) => p[2].toLowerCase() === found.address).map((p) => p[1]).join(' ')
    i.note = usefulNote(i.note, `${i.title} ${who}`)
  }
  const said = spokenAddress(found.address, spanish)
  // "Yes" right after she heard this address read back is the confirmation, even if the model forgot to say so
  const yes =
    message.split(/\s+/).length <= 8 &&
    /(?<!\p{L})(yes|yeah|yep|s[ií]|ok|okay|correct|correcto|confirm[oa]?|dale|set it|hazlo|send it)(?!\p{L})/iu.test(message) &&
    !/(?<!\p{L})(no|not|wrong|mal|incorrect[oa]?|change|cambia)(?!\p{L})/iu.test(message)
  const asksLast = asking(lastReply) !== ''
  const readBack = (asksLast || /(your yes|tu s[ií])\s*\.?\s*$/i.test(lastReply)) && lastReadBack(lastReply, found.address) === found.address
  // (a "no" in her answer to a read-back never saves it, whatever the model made of it: the new version is read back first.
  // "Can you change it to every Thursday?" about a contact's reminder is no such answer: that one is saved right away)
  const refuses = /(?<!\p{L})(no|not|wrong|mal|incorrect[oa]?|change|cambia)(?!\p{L})/iu.test(message)
  const no = readBack && refuses
  // No second question: an address she saved (a contact, her own), or one Pamina already said in her last reply
  // and she went on without objecting ("What time should it go to ana@x.com?" "5 PM")
  const known = knownAddresses(context).includes(found.address)
  const heard = lastReply.toLowerCase().includes(found.address)
  if (no || (!(known || heard) && (!readBack || !(i.confirmed === true || yes)))) {
    return {
      error: `Not saved yet: she must confirm first. The address is ${found.address} (speech recognition wrote it wrong; never repeat "${found.heard}"). Read back in one or two short sentences what you will email, ${REPEATS.includes(i.repeat as string) ? `that it repeats ${repeatWords(i.repeat, i.date)} starting on` : 'the day'} (${dayWord(String(i.date), context, spanish) ?? dayOf({ name, input: i }).day ?? i.date}) and time (${spokenClock(String(i.time), spanish)}), and say the address exactly like this: "${said}". Then ask if you should set it. When she says yes, call add_reminder again with title, date ${i.date}, time ${i.time}, email "${found.address}"${REPEATS.includes(i.repeat as string) ? `, repeat ${i.repeat}` : ''} and confirmed true.`,
    }
  }
  if (typeof i.date !== 'string' || typeof i.time !== 'string' || typeof i.title !== 'string') return undefined // check() asks for them
  // An email to somebody else can't be taken back: once, she hears what it says and when it goes, and says yes.
  // (Not again for a change to one she already approved, or after she answered the question about an hour that passed)
  // Already scheduled in an earlier turn (her "sí" after "Listo…"): it is not read back as if it were new
  if (!ANOTHER.test(message) && sameReminder({ ...i, email: found.address }, context) && !offCalendar(i, context)) return { error: ALREADY }
  if (i.mine !== true && !readBack) {
    const day = dayWord(i.date, context, spanish) ?? dayOf({ name, input: i }).day ?? i.date
    const what = `the reminder says "${i.title}"${i.note ? ` and the note "${i.note}"` : ''}`
    const again = `When she agrees, call add_reminder again with title "${i.title}", date ${i.date}, time ${i.time}, email "${found.address}"${REPEATS.includes(i.repeat as string) ? `, repeat ${i.repeat}` : ''} and confirmed true, or with the day, time or text she says instead (and delete_item again for a reminder it replaces).`
    const passed = /(already passed|has passed|ya (ha |han )?pas(o|ó|aron|ado))/i.test(lastReply) && asksLast
    if (!passed && hourPassed(i, message, recent, context)) {
      return {
        error: `Not saved yet: ${spokenClock(i.time, spanish)} already passed today, and she did not say another day. Say that it already passed, and ask in one short question whether to send it ${day} at that time or at another time today. Say who it is for and that ${what}. ${again}`,
      }
    }
    // She said yes before Pamina finished reading it (the app keeps what was heard, ending in "…"): she agreed to
    // what she heard, as long as that said who it is for. Asking again what she just approved reads as not listening.
    const names = [...context.matchAll(/^- (.+?) <([^<>\s]+@[^<>\s]+)>/gmu)].filter((p) => p[2].toLowerCase() === found.address).flatMap((p) => p[1].match(/\p{L}{3,}/gu) ?? [])
    const told = heard || lastReadBack(lastReply, found.address) === found.address || names.some((n) => new RegExp(`(?<!\\p{L})${n}(?!\\p{L})`, 'iu').test(lastReply))
    // ("Perfecto", "Sounds good": a short answer the model took as her yes counts too, as it does after the whole question)
    const brief = message.split(/\s+/).length <= 8 && saidTimes(message).length === 0
    const cutShort = /…\s*$/.test(lastReply) && told && !refuses && (YES.test(message) || yes || agrees(message) || (brief && i.confirmed === true))
    const agreed = cutShort || (asksLast && !refuses && (YES.test(message) || yes || agrees(message) || (passed && (saidTimes(message).length > 0 || OTHER_DAYS.some(([re]) => re.test(message))))))
    const changing = CHANGING.test(message) && !offered(lastReply)
    if (!agreed && !changing && !(offered(lastReply) && !refuses && i.confirmed === true)) {
      return {
        error: `Not saved yet: it goes to somebody else, so she hears it first. In one or two short sentences say who it is for (by name if you know it), that ${what}, and when it goes out: ${REPEATS.includes(i.repeat as string) ? `it repeats ${repeatWords(i.repeat, i.date)} starting ` : ''}${day}, ${spokenClock(i.time, spanish)}${i.repeat ? '' : ', just once'}. Then ask exactly "${spanish ? '¿Lo confirmo?' : 'Should I set it?'}" ${again}`,
      }
    }
  }
  // Already scheduled in an earlier turn: a second email must not go out
  if (!ANOTHER.test(message) && sameReminder({ ...i, email: found.address }, context) && !offCalendar(i, context)) return { error: ALREADY }
  try {
    // To herself: the email she asked for, and her phone too. To somebody who uses the app and has her as a contact:
    // a notification on theirs. Anybody else: the email.
    const own = userId && i.mine === true ? await ownPush(userId).catch(() => undefined) : undefined
    const theirs = userId && i.mine !== true ? await contactPush(userId, found.address).catch(() => undefined) : undefined
    // (one that goes out in a few minutes needs no email before it: two in a row look like a mistake)
    const clock = context.match(/\((\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})\)/)
    const soon = !i.repeat && !!clock && Date.parse(`${i.date}T${i.time}:00Z`) - Date.parse(`${clock[1]}T${clock[2]}:00Z`) <= 15 * 60_000
    const linked = !(i.mine === true || theirs || soon || /^Google Calendar: connected/m.test(context))
    const emailId = await schedule({
      ...(own ? { userId: own.userId, both: true } : theirs),
      to: found.address,
      title: i.title.trim().slice(0, 140),
      note: typeof i.note === 'string' && i.note ? i.note : undefined,
      date: i.date,
      time: i.time,
      tz: timeZone(tz),
      spanish,
      ...(REPEATS.includes(i.repeat as string) ? { repeat: i.repeat as string } : {}),
      // Somebody else, and she is not signed in with Google (so nobody can be invited): they get, right away,
      // a link that puts it on their own calendar. Signed in, Google sends them the invitation instead.
      ...(linked ? { link: true } : {}),
    })
    return { input: { ...i, email: found.address, emailId, push: Boolean(theirs), both: Boolean(own), linked } }
  } catch (err) {
    console.warn('Reminder email not scheduled', { name: (err as Error).name, message: (err as Error).message })
    return { error: 'The email could not be scheduled. Tell her it failed and offer a normal reminder in the app instead.' }
  }
}

/**
 * A reminder is also an event on her Google Calendar: half an hour at the reminder's time, repeating when
 * the reminder repeats. One that is emailed to somebody else has that person as a guest, so Google sends them the
 * invitation and they accept it or not. (Not signed in with Google, they get a link instead: see calendarLink.)
 * Not when the same turn already puts a meeting at that time.
 */
export function reminderEvents(actions: Action[]): Action[] {
  const events = actions.filter((a) => a.name === 'add_event')
  const extra: Action[] = []
  for (const a of actions) {
    const i = a.input
    if (a.name !== 'add_reminder' || typeof i.date !== 'string' || typeof i.time !== 'string') continue
    const guest = !forHerself(i) && typeof i.email === 'string' && i.email ? { guests: [i.email] } : {}
    if ([...events, ...extra].some((e) => e.input.date === i.date && e.input.start === i.time)) continue
    const mins = Math.min(Number(i.time.slice(0, 2)) * 60 + Number(i.time.slice(3)) + 30, 23 * 60 + 59)
    const end = `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`
    extra.push({
      name: 'add_event',
      input: { title: i.title, date: i.date, start: i.time, end, allDay: false, calendar: 'personal', reminder: true, ...(i.repeat ? { repeat: i.repeat } : {}), ...guest },
    })
  }
  return extra.length ? [...actions, ...extra] : actions
}

/** The reply without what it says about her calendar ("…, and it's on your Google Calendar too."). */
export function noCalendarClaim(reply: string): string {
  const kept = reply
    .replace(/,?\s+(y|and)\s+(tambi[eé]n\s+)?(lo\s+puse|(est[aá]|queda|qued[oó])\s|it(['’]s| is))[^.!?]*\b(Google|calendario|calendar)\b[^.!?]*(?=[.!?])/gi, '')
    .replace(/[^.!?]*\b(Google Calendar|calendario|calendar)\b[^.!?]*[.!?]\s*/gi, '')
    .trim()
  return kept || reply
}

/** Only the calendar copy of a reminder failed: the reminder itself is saved, so she hears both. */
export function notOnCalendar(reply: string, failed: 'reconnect' | 'google'): string {
  const spanish = languageOf(reply) === 'es'
  const kept = noCalendarClaim(reply)
  const why =
    failed === 'reconnect'
      ? spanish
        ? 'Para ponerlo también en tu calendario necesito que vuelvas a iniciar sesión con Google en la aplicación.'
        : 'To put it on your calendar too, please sign in with Google again in the app.'
      : spanish
        ? 'No pude ponerlo en tu calendario de Google.'
        : "I couldn't put it on your Google Calendar."
  return `${kept} ${why}`.trim()
}

/**
 * "Send it now" with no draft on screen: the email reminder she just set goes out right away (its schedule is
 * cancelled and it comes off her list). The context lists email reminders as "(by email to x, id pamina-…)", or "by notification to x" when it goes to that person's phone.
 */
export async function sendReminderNow(context = '', tz?: string, spanish = false, userId?: string): Promise<{ done: Action; note: string } | { error: string }> {
  const lines = [...context.matchAll(/^- \[(r\d+)\] [^:]*?\d:\d\d(?:\s[AP]M)?: (.+?) \(by (email|notification) to (\S+@\S+), id (pamina-[0-9a-f-]{36})\)$/gm)]
  if (!lines.length) return { error: 'There is no email draft or email reminder to send. Ask what she wants to send.' }
  const [, ref, title, way, to, id] = lines[lines.length - 1] // the one set last (they are listed by time: the latest added is usually last asked about)
  const zone = timeZone(tz)
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date())
      .map((p) => [p.type, p.value])
  )
  const theirs = way === 'notification' && userId ? await contactPush(userId, to).catch(() => undefined) : undefined
  const reminder = { ...theirs, to, title, date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}`, tz: zone, spanish }
  if (later) {
    // Sent once the app says this answer (see ChatInput.hold)
    later.push({ kind: 'send', reminder, cancel: id, ref })
  } else {
    try {
      await sendReminderEmail(reminder)
    } catch {
      return { error: 'The email could not be sent right now. Tell her it failed; the reminder still goes out at its time.' }
    }
    await cancelReminderEmail(id).catch(() => {})
  }
  return { done: { name: 'delete_item', input: { ref } }, note: `Sent just now to ${to}, and that reminder is off her list. Tell her it was sent.` }
}


/** "today" / "tomorrow" (in her language) when it is one of those, so the read-back never calls today "mañana" */
function dayWord(date: string, context: string, spanish: boolean): string | undefined {
  const today = context.match(/\((\d{4}-\d{2}-\d{2}) \d{2}:\d{2}\)/)?.[1]
  if (!today) return undefined
  const next = new Date(`${today}T12:00:00Z`)
  next.setUTCDate(next.getUTCDate() + 1)
  if (date === today) return spanish ? 'hoy' : 'today'
  if (date === next.toISOString().slice(0, 10)) return spanish ? 'mañana' : 'tomorrow'
  return undefined
}

/** "17:34" said the way she says it: "5:34 de la tarde" / "5:34 PM" */
function spokenClock(hhmm: string, spanish: boolean): string {
  const [h, m] = hhmm.split(':').map(Number)
  if (Number.isNaN(h)) return hhmm
  const t = `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')}`
  if (!spanish) return `${t} ${h < 12 ? 'AM' : 'PM'}`
  return `${t} de la ${h < 12 ? 'mañana' : h < 19 ? 'tarde' : 'noche'}`
}
