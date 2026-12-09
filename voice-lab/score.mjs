// Scoring: did the right reminders get saved, and how close is the transcript to what was said.

const NUMBERS = {
  cero: 0, zero: 0, un: 1, una: 1, uno: 1, one: 1, dos: 2, two: 2, tres: 3, three: 3, cuatro: 4, four: 4, cinco: 5, five: 5, seis: 6, six: 6,
  siete: 7, seven: 7, ocho: 8, eight: 8, nueve: 9, nine: 9, diez: 10, ten: 10, once: 11, eleven: 11, doce: 12, twelve: 12, thirty: 30, treinta: 30,
}
/** Words as compared: no case, accents or punctuation; "3:00 p.m." = "3 pm" = "three pm". */
export function normalize(text) {
  return text
    .replace(/\[[^\]]*\]/g, ' ')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\b([ap])\.?\s?m\b\.?/g, '$1m')
    .replace(/(\d{1,2}):00/g, '$1')
    .replace(/(\d{1,2}):(\d{2})/g, '$1 $2')
    .replace(/\b0(\d)\b/g, '$1')
    .replace(/[^a-z0-9ñ\s']/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => (w in NUMBERS ? String(NUMBERS[w]) : w))
}

/** Word error rate (substitutions + deletions + insertions over the words said), 0 = perfect. */
export function wer(said, heard) {
  const a = normalize(said)
  const b = normalize(heard)
  const row = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0]
    row[0] = i
    for (let j = 1; j <= b.length; j++) {
      const keep = row[j]
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1))
      prev = keep
    }
  }
  return +(row[b.length] / Math.max(1, a.length)).toFixed(3)
}

const pad = (n) => String(n).padStart(2, '0')
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`

/** { pass, why, got }: the saved reminders against the expected ones (dates relative to the app's clock). */
export function evaluate(c, r) {
  const { y, m, d, hh, mm } = r.pageNow
  const today = new Date(y, m - 1, d)
  const got = r.reminders.map((x) => `${x.title} · ${x.date} ${x.time}`)
  const problems = []
  const used = new Set()
  for (const e of c.expect) {
    let date, time = e.time, slack = 0
    if (e.day !== undefined) date = iso(new Date(y, m - 1, d + e.day))
    if (e.weekday !== undefined) {
      const ahead = (e.weekday - today.getDay() + 7) % 7 || 7
      date = iso(new Date(y, m - 1, d + ahead))
    }
    if (e.inMinutes !== undefined) {
      const at = new Date(y, m - 1, d, hh, mm + e.inMinutes)
      date = iso(at)
      time = `${pad(at.getHours())}:${pad(at.getMinutes())}`
      slack = 4 // the test itself takes a minute or two
    }
    const minutes = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3))
    const hit = r.reminders.find((x, i) => !used.has(i) && new RegExp(e.title, 'i').test(x.title) && x.date === date && Math.abs(minutes(x.time) - minutes(time)) <= slack)
    if (hit) used.add(r.reminders.indexOf(hit))
    else problems.push(`falta «${e.title}» ${date} ${time}`)
  }
  if (r.reminders.length > c.expect.length) problems.push(`${r.reminders.length - c.expect.length} recordatorio(s) de más`)
  if (r.tasks?.length) problems.push(`creó ${r.tasks.length} tarea(s) en vez de recordatorio`)
  if (r.events?.length) problems.push(`creó ${r.events.length} evento(s) de calendario`)
  if (c.expectReply && !new RegExp(c.expectReply, 'is').test((r.replies ?? []).join(' '))) problems.push('la respuesta no menciona lo esperado')
  return { pass: !problems.length, why: problems.join('; ') || 'ok', got }
}
