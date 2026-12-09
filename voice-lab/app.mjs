// The reminder flows as a user does them on the dashboard (no voice): create, list, edit, complete,
// delete, and the alert at the reminder's time. Runs against the built app; needs no backend.
//   node voice-lab/app.mjs [--dist <built app>]
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { serve } from './serve.mjs'

const { chromium } = createRequire(import.meta.url)('playwright')
const here = dirname(fileURLToPath(import.meta.url))
const i = process.argv.indexOf('--dist')
const dist = resolve(i > 0 ? process.argv[i + 1] : join(here, '..', 'dist'))
const web = await serve(dist, 'http://localhost:1') // no backend: nothing here talks to it
const browser = await chromium.launch()
const rows = []
const row = (flow, expected, got, pass) => (rows.push({ flow, expected, got, pass }), console.log(`${pass === null ? 'N/A ' : pass ? 'PASS' : 'FAIL'}  ${flow}: ${got}`))
const KEY = 'ceo-assistant:data:pamina'

async function open(seed, { at } = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: 'America/New_York', locale: 'en-US' })
  const page = await context.newPage()
  if (at) await page.clock.install({ time: at })
  // Record what the app says out loud and when
  await page.addInitScript(() => {
    window.__spoken = []
    const speak = window.speechSynthesis?.speak?.bind(window.speechSynthesis)
    if (speak) window.speechSynthesis.speak = (u) => (window.__spoken.push({ text: u.text, at: Date.now() }), speak(u))
  })
  await page.goto('http://localhost:5173/#/dashboard')
  if (seed !== undefined) {
    await page.evaluate(([k, v]) => (v ? localStorage.setItem(k, JSON.stringify(v)) : localStorage.clear()), [KEY, seed])
    await page.reload()
  }
  return { context, page }
}
const saved = (page) => page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? '{}').reminders ?? [], KEY)
const card = (page) => page.locator('section').filter({ has: page.getByRole('heading', { name: 'Reminders' }) }).last()

// ---------- create, list, edit, complete, delete
{
  const { context, page } = await open(null)
  const reminders = page.locator('div,section,article').filter({ has: page.getByRole('button', { name: 'Add reminder' }) }).last()
  await page.getByRole('button', { name: 'Add reminder' }).click()
  const add = async (title, date, time, note = '') => {
    await page.getByLabel('Reminder', { exact: true }).fill(title)
    await page.getByLabel('Date', { exact: true }).last().fill(date)
    await page.getByLabel('Time', { exact: true }).last().fill(time)
    await page.getByLabel('Note', { exact: true }).fill(note)
    await page.getByRole('button', { name: 'Add', exact: true }).click()
  }
  const d = await page.evaluate(() => { const x = new Date(); x.setDate(x.getDate() + 1); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}` })
  await add('Llamar a mi mamá', d, '15:00', 'Cumpleaños')
  await add('Tomar mi medicina', d, '08:00')
  let list = await saved(page)
  row('Crear (formulario)', '2 recordatorios guardados con título, fecha, hora y nota', `${list.length} guardados: ${list.map((r) => `${r.title} ${r.date} ${r.time}${r.detail ? ` (${r.detail})` : ''}`).join(' | ')}`, list.length === 2 && list.some((r) => r.title === 'Llamar a mi mamá' && r.time === '15:00' && r.detail === 'Cumpleaños'))

  const titles = await page.locator('li p.font-semibold').allTextContents()
  const shown = titles.filter((t) => /mamá|medicina/.test(t))
  row('Listar (orden por hora)', 'Tomar mi medicina (8:00) antes que Llamar a mi mamá (15:00)', shown.join(' → '), shown.join('|') === 'Tomar mi medicina|Llamar a mi mamá')

  await page.reload()
  list = await saved(page)
  const after = (await page.locator('li p.font-semibold').allTextContents()).filter((t) => /mamá|medicina/.test(t))
  row('Listar tras recargar la página', 'siguen los 2', `${after.length} en pantalla, ${list.length} guardados`, after.length === 2 && list.length === 2)

  // Edit and complete: look for any control that would do it
  const item = page.locator('li').filter({ hasText: 'Llamar a mi mamá' }).first()
  const controls = await item.locator('button, input, [role=checkbox], [contenteditable]').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') || e.textContent.trim() || e.tagName))
  await item.locator('p.font-semibold').dblclick()
  const editable = await page.locator('li input[value="Llamar a mi mamá"]').count()
  row('Editar (formulario)', 'poder cambiar título u hora de un recordatorio', `no existe: el recordatorio solo tiene estos controles: [${controls.join(', ')}]`, editable > 0 ? true : null)
  row('Completar (formulario)', 'poder marcar un recordatorio como hecho', `no existe: los recordatorios no tienen casilla ni estado "hecho" (las tareas sí)`, controls.some((c) => /done|complete|check/i.test(c)) ? true : null)

  await page.getByRole('button', { name: 'Delete Llamar a mi mamá' }).click()
  list = await saved(page)
  row('Eliminar', 'queda solo Tomar mi medicina', list.map((r) => r.title).join(' | '), list.length === 1 && list[0].title === 'Tomar mi medicina')
  void reminders, card
  await context.close()
}

// ---------- the alert at the reminder's time (real clock: a reminder for the next minute)
{
  const { context, page } = await open(null)
  await page.goto('http://localhost:5173/#/assistant')
  const due = await page.evaluate((k) => {
    const at = new Date(Date.now() + 60_000)
    at.setSeconds(0, 0)
    if (at.getTime() - Date.now() < 20_000) at.setMinutes(at.getMinutes() + 1)
    const p = (n) => String(n).padStart(2, '0')
    const r = { id: 'alert-1', title: 'Tomar mi medicina', date: `${at.getFullYear()}-${p(at.getMonth() + 1)}-${p(at.getDate())}`, time: `${p(at.getHours())}:${p(at.getMinutes())}`, detail: '' }
    localStorage.setItem(k, JSON.stringify({ tasks: [], events: [], memories: [], names: [], reminders: [r] }))
    return at.getTime()
  }, KEY)
  await page.reload()
  const note = page.getByText('Reminder · Tomar mi medicina')
  const early = await note.count()
  let shownAt = null
  try {
    await note.waitFor({ timeout: due - Date.now() + 40_000 })
    shownAt = Date.now()
  } catch { /* never shown */ }
  const spoken = await page.evaluate(() => window.__spoken)
  row('Aviso a su hora (app abierta, reloj real)', 'aviso en pantalla y hablado a la hora, ni antes ni mucho después', shownAt ? `aviso ${((shownAt - due) / 1000).toFixed(1)} s después de la hora; antes de la hora: ${early ? 'sí (mal)' : 'no'}; dicho en voz: ${spoken.map((s) => `"${s.text}"`).join(', ') || 'no'}` : 'no apareció', Boolean(shownAt) && !early && shownAt - due < 20_000 && spoken.length === 1)
  await context.close()
}

// ---------- the app was closed at the reminder's time
for (const [label, minutesLate, expectAlert] of [['App cerrada a la hora, se abre 3 min tarde', 3, true], ['App cerrada a la hora, se abre 10 min tarde', 10, true]]) {
  const { context, page } = await open(null)
  await page.evaluate(([k, late]) => {
    const at = new Date(Date.now() - late * 60_000)
    const p = (n) => String(n).padStart(2, '0')
    const r = { id: `late-${late}`, title: 'Pagar la tarjeta', date: `${at.getFullYear()}-${p(at.getMonth() + 1)}-${p(at.getDate())}`, time: `${p(at.getHours())}:${p(at.getMinutes())}`, detail: '' }
    localStorage.setItem(k, JSON.stringify({ tasks: [], events: [], memories: [], names: [], reminders: [r] }))
  }, [KEY, minutesLate])
  await page.reload()
  await page.goto('http://localhost:5173/#/assistant')
  await page.waitForTimeout(17_000)
  const shown = await page.getByText('Reminder · Pagar la tarjeta').count()
  row(label, 'avisar al abrir que se pasó un recordatorio', shown ? 'avisó al abrir' : 'no avisó: el recordatorio se pierde sin aviso', expectAlert ? shown > 0 : shown === 0)
  await context.close()
}

await browser.close()
web.close()
console.log('\n| Flujo | Esperado | Obtenido | Resultado |\n|---|---|---|---|')
for (const r of rows) console.log(`| ${r.flow} | ${r.expected} | ${r.got} | ${r.pass === null ? 'No existe' : r.pass ? 'Pasa' : 'Falla'} |`)
