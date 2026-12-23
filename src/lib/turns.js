// The rules of the conversation, shared by the web and the phone app: is this her talking over the assistant or its
// own echo, is her sentence finished, how long to wait before acting on an answer.

// While she speaks the mic also hears her voice: ignore words that are just her own reply
const wordsOf = (t) => (t.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [])
export function ownWords(heard, reply) {
  const said = new Set(wordsOf(reply))
  const words = wordsOf(heard)
  return words.length > 0 && words.filter((w) => said.has(w)).length / words.length >= 0.6
}
// Drop her echoed words from the start of what was heard
export function stripEcho(heard, reply) {
  const said = new Set(wordsOf(reply))
  const parts = heard.trim().split(/\s+/)
  let i = 0
  while (i < parts.length && said.has(wordsOf(parts[i])[0] ?? '')) i++
  return parts.slice(i).join(' ')
}
// ("No, para", "Pamina, espera": the word before it changes nothing)
export const STOP = /^[¡!]?(?:(?:no|pamina|oye|hey|ok|okay)[\s,.!]+)*(stop|wait|hold on|pause|ok(ay)? stop|never ?mind|shut up|quiet|para|p[aá]rale|espera|alto|basta|c[aá]llate|silencio|olv[ií]dalo)[.!]?$/i
// Sounds that come through as a lone word ("What", "Ah", "Eh") are noise, not a request
const FILLERS = new Set(['what', 'huh', 'ah', 'oh', 'uh', 'um', 'umm', 'hmm', 'mm', 'mhm', 'eh', 'em', 'ay', 'ha', 'the', 'a', 'and', 'i', 'y', 'e', 'o'])
const realWords = (t) => wordsOf(t).filter((w) => !FILLERS.has(w))
export const worthAnswering = (t) => realWords(t).length > 0
// Acknowledgements ("sí", "ok", "ajá") are how people listen, not a request to stop her
const BACKCHANNEL = new Set(['sí', 'si', 'ok', 'okay', 'yes', 'yeah', 'yep', 'ajá', 'aja', 'aha', 'ya', 'claro', 'right', 'sure', 'bueno', 'vale', 'perfecto', 'exacto', 'no'])
// While she speaks, the mic also hears her own voice. How loud that is on this device is measured as she goes
// (`echo`, see useTranscribe); `peak` is how loud these words were.
const ECHO_SAME = 2 // up to this many times her own voice in the mic, it is her own voice
const ECHO_CLEAR = 3 // from this many times up, it is clearly somebody talking over her
/**
 * Are these words you talking over her? Starting to talk is enough, with no special word, as long as the mic
 * can tell: clearly louder than her own voice comes back. When it can't tell, it takes three words of your own
 * that she isn't saying; and what is no louder than her own voice is never taken as you.
 */
export function cutsIn(heard, reply, { peak = 0, echo = 0, her = 0 } = {}) {
  if (ownWords(heard, reply)) return false
  if (echo && peak < echo * ECHO_SAME) return false
  const said = wordsOf(reply)
  // (a word that is, or starts like, one she is saying is her own voice, misheard)
  const words = realWords(stripEcho(heard, reply)).filter((w) => !said.some((s) => s === w || (w.length >= 4 && s.slice(0, 4) === w.slice(0, 4))))
  // (and no far quieter than your own voice has been: a knock on the table while she speaks is not you)
  if (echo && peak >= echo * ECHO_CLEAR && peak >= her * 0.25) return words.length >= 2 || words.some((w) => w.length >= 4)
  return new Set(words.filter((w) => !BACKCHANNEL.has(w))).size >= 3
}
// Speech recognition writes "a las tres" as "a las 03:00" (she said 3, not three in the morning)
// and "Oye, Pamina" as "Oye, hepamina"
export const tidy = (t) => t.replace(/(?<![\d:])0(\d):(\d{2})(?![\d:])/g, '$1:$2').replace(/(?<!\p{L})h[ea]pamina(?!\p{L})/giu, 'Pamina')

// The assistant is asked as soon as she pauses, but its answer only counts if she is still quiet when it
// arrives: at least this long after her last word…
export const COMMIT_MS = 1000
// …or this long when a reminder is still missing its "what" or its "when" ("Recuérdame mañana a las nueve…":
// she is thinking of the rest)
export const COMMIT_INCOMPLETE_MS = 4000
export const VOICE_HOLD_MS = 500 // a voice this recently: wait for speech recognition to say whether it was words
export const HOLD_MAX_MS = 1500 // …but not for longer than this (a noisy room never goes quiet)
export const ECHO_TAIL_MS = 1500 // her last words can still be coming out of speech recognition this long after she stops
export const CONTINUE_STALL_MS = 4500 // she seemed to go on, but no words have come for this long: the answer stands
const REMIND =
  /(?<!\p{L})(recu[eé]rd[ae]me|recordarme|acu[eé]rd[ae]me|av[ií]s[ae]me|remind me|set a reminder|a reminder|pon(me|le)? un recordatorio)(?!\p{L})/iu
const HOUR_WORD = 'una|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve'
const WHEN = new RegExp(
  `\\d{1,2}:\\d{2}|(?<!\\p{L})(\\d{1,2} ?[ap]\\.? ?m\\.?|noon|midnight|mediod[ií]a|medianoche|\\d{1,2} ?o'?clock|(a|para|at|by) (las? )?(\\d{1,2}|${HOUR_WORD})|(en|in|dentro de) (\\S+ ){0,2}(minutos?|horas?|minutes?|hours?)|tonight|esta (noche|tarde)|this (morning|afternoon|evening))(?!\\p{L})`,
  'giu'
)
const NOT_THE_TASK = new Set(
  `de del la el los las a al en por para que tengo tiene hay con mi mis tu su un una y o me te se lo le es no si
  the an to on at in of for my your i have need that is it and or please favor hey oye hola ok okay pamina
  mañana manana hoy pasado tomorrow today tonight next this proximo próximo proxima próxima este esta
  lunes martes miercoles miércoles jueves viernes sabado sábado domingo
  monday tuesday wednesday thursday friday saturday sunday
  am pm morning afternoon evening night noche tarde madrugada dia día day semana week`.split(/\s+/)
)
// She is in the middle of dictating an address ("his email is cr"): wait for the rest
const MID_ADDRESS = /(?<!\p{L})(e-?mail|correo|address|direcci[oó]n)\s+(is|es)(\s+\S{1,3})?[\s.,…]*$/iu
export function incomplete(text) {
  if (MID_ADDRESS.test(text)) return true
  if (!REMIND.test(text)) return false
  if (!text.match(WHEN)) return true
  const rest = wordsOf(text.replace(REMIND, ' ').replace(WHEN, ' ')).filter((w) => w.length > 2 && !NOT_THE_TASK.has(w) && !/^\d+$/.test(w))
  return rest.length === 0
}
