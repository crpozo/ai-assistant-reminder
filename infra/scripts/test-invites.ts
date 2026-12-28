// Tests the invitations between people who use the app (lambda/invites.ts): no accounts, no AWS, nothing is sent.
// The table, the parameters, Apple's and Google's servers and the model are fakes in memory; the server code
// (lambda/api.ts) runs for real, from POST /chat to what lands on the guest's calendar and phone.
//
//   npx tsx scripts/test-invites.ts
import { createHash, generateKeyPairSync } from 'node:crypto'
import { createServer } from 'node:http2'
import type { AddressInfo } from 'node:net'
import { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime'
import { KMSClient } from '@aws-sdk/client-kms'
import { SchedulerClient } from '@aws-sdk/client-scheduler'
import { SESv2Client } from '@aws-sdk/client-sesv2'
import { SSMClient } from '@aws-sdk/client-ssm'
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb'

/* eslint-disable @typescript-eslint/no-explicit-any */
const table = new Map<string, any>()
const k = (key: any) => `${key.pk}|${key.sk}`
let raced = 0 // how many saves somebody else gets in first
let tableDown = false
;(DynamoDBDocumentClient.prototype as any).send = async (cmd: any) => {
  const i = cmd.input
  const old = table.get(k(i.Key ?? i.Item ?? {}))
  switch (cmd.constructor.name) {
    case 'GetCommand':
      if (tableDown && i.Key.pk.startsWith('EMAIL#')) throw new Error('table down')
      return { Item: old && { ...old } }
    case 'PutCommand': {
      if (i.ConditionExpression === 'version = :base' || i.ConditionExpression === 'attribute_not_exists(pk)') {
        // Her own phone saves in between: the version moved on
        if (raced && i.Item.sk === 'DATA') {
          raced--
          const mine = JSON.parse(old?.data ?? '{}')
          table.set(k(i.Item), { ...old, pk: i.Item.pk, sk: 'DATA', data: JSON.stringify({ ...mine, tasks: [...(mine.tasks ?? []), { id: `t${raced}` }] }), version: (old?.version ?? 0) + 1 })
          throw Object.assign(new Error('raced'), { name: 'ConditionalCheckFailedException' })
        }
        if (i.ConditionExpression === 'version = :base' ? old?.version !== i.ExpressionAttributeValues[':base'] : old) throw Object.assign(new Error('changed'), { name: 'ConditionalCheckFailedException' })
      }
      table.set(k(i.Item), i.Item)
      return { Attributes: old }
    }
    case 'DeleteCommand':
      table.delete(k(i.Key))
      return { Attributes: old }
    case 'UpdateCommand': // only the two that commit an answer
      table.set(k(i.Key), { ...old, ...(i.ExpressionAttributeValues[':r'] ? { result: i.ExpressionAttributeValues[':r'] } : { claimed: 1 }) })
      return {}
    case 'QueryCommand':
      return { Items: [...table.values()].filter((x) => x.pk === i.ExpressionAttributeValues[':pk'] && x.sk.startsWith(i.ExpressionAttributeValues[':prefix'])) }
    default:
      throw new Error(`Fake table: ${cmd.constructor.name}`)
  }
}

const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
const params: Record<string, string> = {
  '/ceo-assistant/apns-key': privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
  '/ceo-assistant/apns-key-id': 'KEY1234567',
  '/ceo-assistant/apns-team-id': 'TEAM123456',
  '/ceo-assistant/google-client-id': 'fake-client-id',
  '/ceo-assistant/google-client-secret': 'fake-client-secret',
}
;(SSMClient.prototype as any).send = async (cmd: any) => ({ Parameters: cmd.input.Names.filter((n: string) => params[n]).map((Name: string) => ({ Name, Value: params[Name] })) })
;(KMSClient.prototype as any).send = async (cmd: any) => ({ Plaintext: Buffer.from(Buffer.from(cmd.input.CiphertextBlob).toString('utf8').replace(/^sealed:/, '')) })
;(SchedulerClient.prototype as any).send = async () => ({})
let mails = 0
;(SESv2Client.prototype as any).send = async () => (mails++, { MessageId: 'x' })

// The model: makes the calls it is given; told to ask or to read back, it asks; else it says done
let toolCalls: { name: string; input: any }[] = []
let toolSaid = ''
let seen = '' // the context it was given
let heard = '' // her message, with what the server adds to it
;(BedrockRuntimeClient.prototype as any).send = async (cmd: any) => {
  const last = cmd.input.messages.at(-1)
  const results = last.content.filter((c: any) => c.toolResult)
  seen = JSON.stringify(cmd.input.system)
  if (!results.length) heard = last.content[0].text
  if (!results.length) return { stopReason: 'tool_use', output: { message: { role: 'assistant', content: toolCalls.map((c, n) => ({ toolUse: { toolUseId: `t${n}`, ...c } })) } } }
  toolSaid = JSON.stringify(last.content)
  const asks = results.some((r: any) => r.toolResult.status === 'error')
  return { stopReason: 'end_turn', output: { message: { role: 'assistant', content: [{ text: asks ? 'It is AI News, tomorrow at 9 AM, with Rene. Should I send the invitation?' : 'Done, AI News is on your calendar.' }] } } }
}

// Fake Apple: what reaches each phone
let got: { token: string; body: any }[] = []
const apple = createServer((req, res) => {
  let text = ''
  req.on('data', (d) => (text += d))
  req.on('end', () => {
    got.push({ token: String(req.url).split('/').pop() as string, body: JSON.parse(text) })
    res.writeHead(200)
    res.end('')
  })
})

// Fake Google Calendar: the events of whoever's token it is
const gcal: { id: string; body: any }[] = []
let googleDown = false
let userinfo = {} // what Google says of the address whose calendar was connected
globalThis.fetch = (async (input: any, init?: any) => {
  const url = new URL(String(input?.url ?? input))
  const answer = (status: number, body?: unknown) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  if (url.host === 'oauth2.googleapis.com') return answer(200, { access_token: 'access', expires_in: 3600 })
  if (url.host === 'openidconnect.googleapis.com') return answer(200, userinfo)
  if (url.host !== 'www.googleapis.com') throw new Error(`Fake fetch: ${url.host}`)
  if (googleDown) return answer(500, {})
  if (init?.method === 'POST') {
    const body = JSON.parse(init.body)
    const id = `g${gcal.length + 1}`
    gcal.push({ id, body })
    return answer(200, { id, summary: body.summary, start: body.start, end: body.end })
  }
  const one = gcal.find((e) => e.id === decodeURIComponent(url.pathname.split('/events/')[1] ?? ''))
  if (one && init?.method === 'PATCH') Object.assign(one.body, JSON.parse(init.body))
  if (one && init?.method !== 'DELETE') return answer(200, { id: one.id, organizer: { self: true }, ...one.body })
  if (init?.method === 'DELETE') {
    const n = gcal.findIndex((e) => e.id === decodeURIComponent(url.pathname.split('/').pop() as string))
    if (n >= 0) gcal.splice(n, 1)
    return answer(204)
  }
  return answer(200, { items: [] })
}) as typeof fetch

let failed = 0
const ok = (name: string, pass: unknown, detail?: unknown) => {
  if (!pass) failed++
  console.log(`${pass ? '  ok  ' : ' FAIL '} ${name}${pass ? '' : ` ${JSON.stringify(detail ?? '')}`}`)
}

async function main() {
  await new Promise<void>((r) => apple.listen(0, '127.0.0.1', r))
  Object.assign(process.env, {
    AWS_ACCESS_KEY_ID: 'AKFAKE', AWS_SECRET_ACCESS_KEY: 'SECRET', AWS_SESSION_TOKEN: 'session', GOOGLE_KEY_ARN: 'fake-key',
    TABLE_NAME: 'fake', AWS_REGION: 'us-east-2', PARAM_PREFIX: '/ceo-assistant/', MAIL_FROM: 'Pamina <pamina@example.com>', AI_ROLE_ARN: 'x',
    AWS_LAMBDA_FUNCTION_NAME: 'fn', SCHEDULER_ROLE_ARN: 'arn:aws:iam::000000000000:role/fake',
    APNS_HOSTS: `http://127.0.0.1:${(apple.address() as AddressInfo).port}`,
  })
  console.warn = () => {}
  const { handler } = await import('../lambda/api')
  const { saveAddress } = await import('../lambda/push')
  const { appGuests } = await import('../lambda/chat')
  const { eventFor, whenWords } = await import('../lambda/invites')
  const call = async (routeKey: string, who: string | undefined, body?: unknown) => {
    const res = (await handler({ routeKey, headers: who ? { authorization: `Bearer ${who.padEnd(24, '_')}` } : {}, body: body ? JSON.stringify(body) : undefined, requestContext: {} } as any)) as any
    return { status: res.statusCode, ...(res.body ? JSON.parse(res.body) : {}) }
  }
  // (Apple's tokens are hexadecimal)
  const PHONES: Record<string, string> = { carlos: 'c', rene: 'a', sam: 'b', gina: 'd', lia: 'e', maria: 'f' }
  const phone = (id: string) => PHONES[id].repeat(64)
  /** Somebody who uses the app (signed in with Apple): their contacts, their phone, and maybe a Google Calendar. */
  const person = async (id: string, name: string, contacts: string[], o: { google?: boolean; data?: object | null } = {}) => {
    table.set(`SESSION#${createHash('sha256').update(id.padEnd(24, '_')).digest('hex')}|SESSION`, { pk: 's', sk: 'SESSION', userId: id, ttl: Date.now() / 1000 + 200 * 86400 })
    table.set(`USER#${id}|GOOGLE`, { pk: `USER#${id}`, sk: 'GOOGLE', provider: 'apple', email: `${id}@example.com`, name, ...(o.google ? { refresh: Buffer.from('sealed:refresh').toString('base64') } : {}) })
    if (o.data !== null) table.set(`USER#${id}|DATA`, { pk: `USER#${id}`, sk: 'DATA', data: JSON.stringify({ tasks: [{ id: 'own-task' }], reminders: [], events: [{ id: 'own-event', title: 'Dentist' }], memories: [], names: contacts, myEmail: '', ...o.data }), version: 3 })
    await saveAddress(id, `${id}@example.com`)
    await call('POST /devices', id, { token: phone(id) })
  }
  await person('carlos', 'Carlos Pozo', ['Rene <rene@example.com>', 'Sam <sam@example.com>', 'Nora <nora@example.com>', 'Gina <gina@example.com>', 'Lia <lia@example.com>', 'Maria <maria@example.com>'])
  await person('rene', 'Rene', ['Carlos <carlos@example.com>'])
  await person('sam', 'Sam', ['Somebody <else@example.com>']) // uses the app, does not have Carlos in their contacts
  await person('gina', 'Gina', ['Carlos <carlos@example.com>'], { google: true })
  await person('lia', 'Lia', ['Carlos <carlos@example.com>'])
  // (Lia only ever saved her contacts: her document has no events yet)
  const bare = () => table.set('USER#lia|DATA', { pk: 'USER#lia', sk: 'DATA', data: JSON.stringify({ names: ['Carlos <carlos@example.com>'] }), version: 1 })
  bare()
  await person('maria', 'Maria', ['Carlos <carlos@example.com>'])
  // (Nora has no account)

  const day = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)
  const names = 'Names:\n- Rene <rene@example.com>\n- Sam <sam@example.com>\n- Nora <nora@example.com>\n- Gina <gina@example.com>\n- Lia <lia@example.com>\n- Maria <maria@example.com>'
  const APPLE = 'Google Calendar: not connected. She is signed in with Apple, so her events, tasks and reminders are kept in her account and are the same on all her devices, but nobody can be invited and there are no video links until she connects her Google Calendar, with the link at the top of the Dashboard. If she asks whether a reminder is on her Google Calendar, say no.'
  const base = `Current time: x (${new Date().toISOString().slice(0, 10)} 00:00).\n\n${names}\n\n${APPLE}\nOnly the items below exist.\n`
  const context = `${base}All events:\n- none`
  const news = { title: 'AI News', date: day, start: '09:00', end: '09:30', repeat: 'weekdays' }
  const eventsOf = (id: string) => JSON.parse(table.get(`USER#${id}|DATA`)?.data ?? '{}').events ?? []
  const docOf = (id: string) => JSON.parse(table.get(`USER#${id}|DATA`)?.data ?? '{}')
  const sentBy = (id: string) => [...table.values()].filter((x) => x.pk === `USER#${id}` && x.sk.startsWith('INVITE#')).map((x) => JSON.parse(x.sent))
  const reset = () => {
    for (const key of [...table.keys()]) if (key.includes('|INVITE#')) table.delete(key)
    for (const id of ['rene', 'sam', 'gina', 'maria']) {
      const d = docOf(id)
      table.set(`USER#${id}|DATA`, { ...table.get(`USER#${id}|DATA`), data: JSON.stringify({ ...d, events: d.events.filter((e: any) => !String(e.id).startsWith('inv-')) }) })
    }
    bare()
    gcal.length = 0
  }
  /** One answer of Pamina's, said (so what it left to do is done), as the app does it. */
  const ask = async (calls: { name: string; input: any }[], message: string, o: { who?: string; context?: string; history?: object[]; hold?: boolean; say?: boolean; eventIds?: object } = {}) => {
    got = []
    toolSaid = ''
    toolCalls = calls
    const a = await call('POST /chat', 'who' in o ? o.who : 'carlos', { message, context: o.context ?? context, history: o.history ?? [], speak: false, hold: o.hold !== false, tz: 'America/New_York', eventIds: o.eventIds })
    const waiting = { rene: eventsOf('rene').length, pushes: got.length }
    const done = a.commit && o.say !== false ? await call('POST /chat', 'who' in o ? o.who : 'carlos', { commit: a.commit, reply: a.reply, actions: a.actions, tz: 'America/New_York', eventIds: o.eventIds }) : a
    await new Promise((r) => setTimeout(r, 30))
    return { a, done, waiting, event: (done.actions ?? a.actions)?.find((x: any) => x.name === 'add_event')?.input, reply: done.reply ?? a.reply }
  }
  const add = (input: object) => [{ name: 'add_event', input: { ...news, ...input } }]
  const FOR_RENE = 'Necesito que crees un evento todos los días a las 9 de lunes a viernes. Para René. Diciendo AI News.'

  console.log('What the model is told')
  ok('signed in without Google: people who use the app can be invited', /can be invited to her meetings without Google/.test(appGuests(context, 'carlos') ?? '') && !/nobody can be invited/.test(appGuests(context, 'carlos') ?? ''))
  ok('not signed in: as before', appGuests(context.replace(APPLE, 'Google Calendar: not connected. Events stay on this device, nobody can be invited and there are no video links; she can sign in with Google on the Dashboard.'), undefined)?.includes('nobody can be invited'))
  ok('with Google: untouched', appGuests('Google Calendar: connected as a@b.co. x', 'carlos') === 'Google Calendar: connected as a@b.co. x')

  console.log('Somebody who uses the app and has her in their contacts')
  let r = await ask(add({ guests: ['René'] }), FOR_RENE)
  ok('nothing reaches them before the answer is said', r.waiting.rene === 1 && r.waiting.pushes === 0, r.waiting)
  let theirs = eventsOf('rene').find((e: any) => String(e.id).startsWith('inv-'))
  ok('asked for a contact by name: no second question, and it is saved', r.event?.title === 'AI News' && r.event.inApp === true && r.event.guests?.join() === 'rene@example.com', { toolSaid, event: r.event })
  ok('Pamina is told they were invited through the app', /René is invited through the Hey Reminders app/.test(toolSaid) && !/NOT invited/.test(toolSaid), toolSaid)
  ok('it is on their calendar: title, who from, repeating', theirs?.title === 'AI News (Carlos Pozo)' && theirs.invitedBy === 'Carlos Pozo' && theirs.repeat === 'weekdays' && theirs.allDay === false, theirs)
  ok('at the same moment, on their own clock', theirs?.start === new Date(`${day}T14:00:00Z`).toISOString() && theirs.end === new Date(`${day}T14:30:00Z`).toISOString(), theirs)
  ok('what they had stays', eventsOf('rene').some((e: any) => e.id === 'own-event') && docOf('rene').tasks[0].id === 'own-task' && docOf('rene').names.length === 1 && table.get('USER#rene|DATA').version === 4, docOf('rene'))
  ok('their phone says who invited them', got.length === 1 && got[0].token === phone('rene') && got[0].body.aps.alert.title === 'Invitation from Carlos Pozo' && /^AI News\n.*9:00 AM · Monday to Friday$/s.test(got[0].body.aps.alert.body), got)
  ok('no email goes out', mails === 0)
  ok('kept under her account', sentBy('carlos').length === 1 && sentBy('carlos')[0].copies[0].doc === theirs?.id)
  ok('their app gets it when it next looks', (await call('GET /data', 'rene')).data.events.some((e: any) => e.id === theirs?.id))

  reset()
  r = await ask(add({ guests: ['René'] }), FOR_RENE, { say: false })
  ok('an answer she talked over invites nobody', eventsOf('rene').length === 1 && got.length === 0 && sentBy('carlos').length === 0)
  r = await ask(add({ guests: ['René'] }), FOR_RENE, { hold: false })
  ok('an app that does not hold answers: sent right away', eventsOf('rene').length === 2 && got.length === 1)

  reset()
  raced = 2
  r = await ask(add({ guests: ['René'] }), FOR_RENE)
  ok('their phone saves at the same time: both stay', eventsOf('rene').length === 2 && docOf('rene').tasks.length === 3 && raced === 0, docOf('rene'))

  reset()
  r = await ask(add({ guests: ['Lia'] }), 'An event for Lia tomorrow at 9, AI News')
  ok('somebody with no events yet: their first one, and their contacts stay', eventsOf('lia').length === 1 && docOf('lia').names.length === 1 && table.get('USER#lia|DATA').version === 2 && got[0]?.body.aps.alert.title === 'Invitation from Carlos Pozo', docOf('lia'))

  reset()
  r = await ask(add({}), FOR_RENE)
  ok('the model named no guest, she did: asks whether to invite them', !r.event && /must confirm first/.test(toolSaid) && /guests \[\\"Rene\\"\]/.test(toolSaid) && eventsOf('rene').length === 1, toolSaid)
  r = await ask(add({ guests: ['Rene'], confirmed: true }), 'Sí', { history: [{ role: 'user', text: FOR_RENE }, { role: 'assistant', text: 'It is AI News, tomorrow at 9 AM, with Rene. Should I send the invitation?' }] })
  ok('...and her yes sends it', r.event?.guests?.join() === 'rene@example.com' && eventsOf('rene').length === 2 && got.length === 1, { toolSaid, event: r.event })
  r = await ask(add({}), 'Un evento mañana a las 9, AI News, sin invitar a René')
  ok('...unless she says not to', r.event && !r.event.inApp && eventsOf('rene').length === 2 && got.length === 0, r.event)
  r = await ask(add({ title: 'Comprar regalo para René' }), 'Agenda comprar un regalo para René mañana a las 9')
  ok('a meeting about them is not for them', r.event && !r.event.inApp && eventsOf('rene').length === 2 && got.length === 0, { toolSaid, event: r.event })
  r = await ask(add({ title: 'Regalo de René', guests: ['René'] }), 'Agenda el regalo para René mañana a las 9')
  ok('...and if the model takes them for a guest, she is asked first', !r.event && /must confirm first/.test(toolSaid) && eventsOf('rene').length === 2, toolSaid)
  r = await ask(add({}), 'Un evento mañana a las 9 para revisar el presupuesto')
  ok('...and nobody is made up', r.event && !r.event.inApp && got.length === 0, r.event)
  r = await ask(add({}), FOR_RENE, { who: undefined, context: context.replace(APPLE, 'Google Calendar: not connected. Events stay on this device, nobody can be invited.') })
  ok('...and not without an account', r.event && !r.event.inApp && !/NOT invited|address/.test(toolSaid) && got.length === 0, toolSaid)

  console.log('A meeting with somebody (she did not ask to invite them)')
  reset()
  r = await ask(add({ guests: ['Rene'] }), 'Reunión con Rene mañana a las 9, AI News')
  ok('asks first', !r.event && /Should I send/.test(r.reply) && /must confirm first/.test(toolSaid) && eventsOf('rene').length === 1, { reply: r.reply, toolSaid })
  r = await ask(add({ guests: ['Rene'], confirmed: true }), 'Sí', { history: [{ role: 'user', text: 'Reunión con Rene mañana a las 9, AI News' }, { role: 'assistant', text: 'It is AI News, tomorrow at 9 AM, with Rene. Should I send the invitation?' }] })
  ok('her yes sends it', r.event?.inApp && eventsOf('rene').length === 2 && got.length === 1, r)
  reset()
  r = await ask(add({ guests: ['Mario'] }), 'Un evento para Mario mañana a las 9, AI News')
  ok('a name that only sounds like one on her list: asks, saying the address', !r.event && /maria/.test(toolSaid) && eventsOf('maria').length === 1, toolSaid)

  console.log('Who cannot be invited')
  reset()
  r = await ask(add({ guests: ['Nora'] }), 'Un evento para Nora mañana a las 9, AI News')
  ok('no account: saved for her only, and she hears why', r.event?.title === 'AI News' && !r.event.guests && !r.event.inApp && /Nora was NOT invited: nobody uses the Hey Reminders app with the address/.test(toolSaid) && /has to create an account/.test(toolSaid), { toolSaid, event: r.event })
  ok('no account: nothing is sent anywhere', got.length === 0 && mails === 0 && sentBy('carlos').length === 0)
  r = await ask(add({ guests: ['Sam'] }), 'Invita a Sam a AI News mañana a las 9')
  ok('uses the app and does not have her in their contacts: invited all the same', r.event?.guests?.join() === 'sam@example.com' && /Sam is invited/.test(toolSaid) && !/NOT invited|contacts/.test(toolSaid) && eventsOf('sam').length === 2 && got.length === 1 && got[0].token === phone('sam') && got[0].body.aps.alert.title === 'Invitation from Carlos Pozo', { toolSaid, got })
  r = await ask(add({ guests: ['Nora'] }), 'Reunión con Nora mañana a las 9')
  ok('a meeting with somebody without an account, not asked to invite: just saved', r.event && !/NOT invited/.test(toolSaid), toolSaid)
  r = await ask(add({ guests: ['Pedro'] }), 'Un evento para Pedro mañana a las 9, AI News')
  ok('nobody by that name: asks for the address', !r.event && /There is no email address for: Pedro/.test(toolSaid), toolSaid)
  r = await ask(add({ guests: ['Pedro'] }), 'Reunión con Pedro mañana a las 9')
  ok('a meeting with a stranger, not asked to invite: just saved', r.event && !/address/.test(toolSaid), toolSaid)
  r = await ask(add({ guests: ['René', 'Nora'] }), 'Un evento para René y para Nora mañana a las 9, AI News')
  ok('one can, one cannot: the one is invited, and she hears about the other', r.event?.guests?.join() === 'rene@example.com' && /René is invited/.test(toolSaid) && /Nora was NOT invited/.test(toolSaid) && eventsOf('rene').length === 2, toolSaid)
  reset()
  r = await ask(add({ guests: ['Carlos'] }), 'Un evento para Carlos mañana a las 9', { context: context.replace('- Rene <', '- Carlos <carlos@example.com>\n- Rene <') })
  ok('herself as a guest: just hers', r.event && !r.event.inApp && got.length === 0, { toolSaid, event: r.event })
  r = await ask(add({ guests: ['René'] }), FOR_RENE, { who: undefined, context: context.replace(APPLE, 'Google Calendar: not connected. Events stay on this device, nobody can be invited.') })
  ok('not signed in: as before, nobody is invited', r.event && !r.event.inApp && eventsOf('rene').length === 1, { toolSaid, event: r.event })
  tableDown = true
  r = await ask(add({ guests: ['René'] }), FOR_RENE)
  tableDown = false
  ok('cannot be checked right now: she hears that, nothing is saved', !r.event && /could not be checked right now/.test(toolSaid), toolSaid)

  console.log('A guest with a Google Calendar')
  reset()
  r = await ask(add({ guests: ['Gina'] }), 'An event for Gina tomorrow at 9, AI News, Monday to Friday')
  ok('it goes to their Google Calendar, saying who from', gcal.length === 1 && gcal[0].body.summary === 'AI News' && gcal[0].body.description === 'Invitation from Carlos Pozo · Hey Reminders' && !gcal[0].body.attendees && gcal[0].body.recurrence?.[0].includes('BYDAY=MO,TU,WE,TH,FR'), gcal)
  ok('not to their own events, and their phone says it', eventsOf('gina').length === 1 && got.length === 1 && got[0].token === phone('gina'))
  reset()
  googleDown = true
  r = await ask(add({ guests: ['Gina'] }), 'An event for Gina tomorrow at 9, AI News')
  googleDown = false
  ok('Google refuses: the meeting is hers, and she hears the invitation did not get there', r.event && /did not reach gina@example.com/.test(r.reply) && got.length === 0 && sentBy('carlos').length === 0, r.reply)

  console.log('Moving and deleting')
  reset()
  await ask(add({ guests: ['René'] }), FOR_RENE)
  const listed = `${base}All events:\n- [e1] ${new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' }).format(new Date(`${day}T12:00:00Z`))}, 9:00 AM–9:30 AM: AI News · repeats\n- [e2] Today, 3:00 PM–4:00 PM: Lunch`
  r = await ask([{ name: 'delete_item', input: { ref: 'e2' } }], 'Borra el almuerzo', { context: listed })
  ok('another meeting deleted: theirs stays', eventsOf('rene').length === 2 && got.length === 0)
  ok('the model sees who she invited', /AI News · repeats · guests: rene@example\.com/.test(seen), seen.slice(-300))
  const old = eventsOf('rene').find((e: any) => String(e.id).startsWith('inv-'))
  r = await ask([{ name: 'delete_item', input: { ref: 'e1' } }, ...add({ start: '10:00', end: '10:30' })], 'Mueve AI News a las 10', { context: listed })
  theirs = eventsOf('rene').find((e: any) => String(e.id).startsWith('inv-'))
  ok('moved (the model named no guests): it moves on their calendar too', eventsOf('rene').length === 2 && theirs?.id !== old?.id && theirs?.start === new Date(`${day}T15:00:00Z`).toISOString(), eventsOf('rene'))
  ok('their phone says the new time, not a cancellation', got.length === 1 && got[0].body.aps.alert.title === 'New time from Carlos Pozo', got)
  ok('one note of it is kept', sentBy('carlos').length === 1 && sentBy('carlos')[0].start === '10:00')
  const at10 = listed.replace('9:00 AM–9:30 AM', '10:00 AM–10:30 AM')
  r = await ask([{ name: 'delete_item', input: { ref: 'e1' } }, ...add({ start: '11:00', end: '11:30', guests: ['rene@example.com'] })], 'Mueve AI News a las 11', { context: at10 })
  ok('moved (the model named them): no question, moved once', r.event?.again === true && eventsOf('rene').length === 2 && eventsOf('rene').some((e: any) => e.start === new Date(`${day}T16:00:00Z`).toISOString()) && got.length === 1, { toolSaid, events: eventsOf('rene') })
  r = await ask([{ name: 'delete_item', input: { ref: 'e1' } }], 'Borra AI News', { context: at10.replace('10:00 AM–10:30 AM', '11:00 AM–11:30 AM') })
  ok('deleted: it leaves their calendar, what they had stays', eventsOf('rene').length === 1 && eventsOf('rene')[0].id === 'own-event' && sentBy('carlos').length === 0, eventsOf('rene'))
  ok('their phone says it was cancelled', got.length === 1 && got[0].body.aps.alert.title === 'Cancelled by Carlos Pozo' && got[0].body.aps.alert.body === 'AI News', got)
  reset()
  await ask(add({ guests: ['Gina'] }), 'An event for Gina tomorrow at 9, AI News')
  r = await ask([{ name: 'delete_item', input: { ref: 'e1' } }], 'Delete AI News', { context: listed })
  ok('deleted: it leaves their Google Calendar', gcal.length === 0 && got[0]?.body.aps.alert.title === 'Cancelled by Carlos Pozo', { gcal, got })

  console.log('Deleted or changed by hand: her app saves her events, and the guests\' calendars follow')
  const iso = (time: string) => new Date(`${day}T${time}:00Z`).toISOString()
  const save = async (events: object[] | undefined) => {
    got = []
    const r = await call('POST /data', 'carlos', { base: table.get('USER#carlos|DATA').version, data: { ...docOf('carlos'), events } })
    await new Promise((r) => setTimeout(r, 30))
    return r.status
  }
  const guestOf = (id: string) => eventsOf(id).filter((e: any) => String(e.id).startsWith('inv-'))
  const lunch = { id: 'h0', title: 'Lunch', start: iso('17:00'), end: iso('18:00'), allDay: false, source: 'work' }
  const mine = { id: 'h1', title: 'AI News', start: iso('14:00'), end: iso('14:30'), allDay: false, source: 'work', repeat: 'weekdays' }
  const invited = async (input = {}, mineToo: object = mine) => {
    reset()
    await save([lunch])
    await ask(add({ guests: ['René'], ...input }), FOR_RENE)
    await save([lunch, mineToo])
  }
  await invited()
  ok('saved as it was: nothing happens', guestOf('rene').length === 1 && got.length === 0, got)
  ok('deleted by hand: saved, and it leaves their calendar', (await save([lunch])) === 200 && guestOf('rene').length === 0 && sentBy('carlos').length === 0, eventsOf('rene'))
  ok('their phone says it was cancelled', got.length === 1 && got[0].body.aps.alert.title === 'Cancelled by Carlos Pozo', got)
  await invited()
  await save([mine])
  ok('another event deleted: theirs stays', guestOf('rene').length === 1 && got.length === 0, got)
  await save([{ ...mine, start: iso('16:00'), end: iso('17:00') }])
  ok('moved by hand: once on their calendar, at its new time', guestOf('rene').length === 1 && guestOf('rene')[0].start === iso('16:00') && guestOf('rene')[0].end === iso('17:00') && guestOf('rene')[0].repeat === 'weekdays', guestOf('rene'))
  ok('their phone says the new time, on her clock', got.length === 1 && got[0].body.aps.alert.title === 'New time from Carlos Pozo' && /11:00 AM · Monday to Friday$/.test(got[0].body.aps.alert.body), got)
  await save([{ ...mine, title: 'AI Weekly', start: iso('16:00'), end: iso('17:00') }])
  ok('renamed: theirs too, said as a change', guestOf('rene').length === 1 && guestOf('rene')[0].title === 'AI Weekly (Carlos Pozo)' && got[0]?.body.aps.alert.title === 'Change from Carlos Pozo', got)
  await save([{ ...mine, title: 'AI Weekly', start: iso('16:00'), end: iso('17:00'), source: 'board' }])
  ok('only her own calendar colour changed: they hear nothing', guestOf('rene').length === 1 && got.length === 0, got)
  await save([])
  ok('...and deleted after all that: gone', guestOf('rene').length === 0 && got.length === 1, got)
  await invited({ allDay: true, start: undefined, end: undefined, repeat: undefined }, { ...mine, start: iso('05:00'), end: iso('05:00'), allDay: true, repeat: undefined })
  await save([lunch])
  ok('all day: deleted too', guestOf('rene').length === 0 && got.length === 1, { got, sent: sentBy('carlos') })
  await invited()
  await save([lunch, { ...mine, id: 'h2' }])
  ok('deleted and added again in one go (her voice, saved by the app): theirs stays', guestOf('rene').length === 1 && got.length === 0, got)
  await save(undefined)
  ok('a document with no events in it (she signed in with Google): theirs stays', guestOf('rene').length === 1 && got.length === 0, got)
  await invited()
  table.set('USER#carlos|GOOGLE', { ...table.get('USER#carlos|GOOGLE'), refresh: Buffer.from('sealed:refresh').toString('base64') })
  await save([])
  ok('she connected her Google Calendar and her events moved there: theirs stays', guestOf('rene').length === 1 && got.length === 0, got)
  delete table.get('USER#carlos|GOOGLE').refresh
  await invited()
  const [note] = [...table.entries()].filter(([key]) => key.includes('|INVITE#'))
  const lastWeek = (time: string) => new Date(Date.parse(iso(time)) - 8 * 86_400_000).toISOString()
  table.set(note[0], { ...note[1], sent: JSON.stringify({ ...JSON.parse(note[1].sent), at: lastWeek('14:00') }) })
  await save([{ ...mine, id: 'h3', start: lastWeek('14:00'), end: lastWeek('14:30'), repeat: undefined }])
  await save([])
  ok('one that is over, cleared from her calendar: nobody is told it was cancelled', guestOf('rene').length === 1 && got.length === 0, got)

  console.log('Invited through Google: the ones who use the app hear it there too')
  reset()
  mails = 0
  const online = `Current time: x (${new Date().toISOString().slice(0, 10)} 00:00).\n\nNames:\n- Rene <rene@example.com>\n- Nora <nora@example.com>\n- Rob <rg@work.com>\n\nGoogle Calendar: connected as gina@example.com. The events below are her Google Calendar.\nOnly the items below exist.\nAll events:\n`
  const asGina = (calls: { name: string; input: any }[], message: string, events = '- none', eventIds = {}, last = 'Should I send the invitations?') =>
    ask(calls, message, { who: 'gina', context: online + events, eventIds, history: [{ role: 'user', text: 'Invite Rene and Nora' }, { role: 'assistant', text: last }] })
  const pushed = () => got.map((g) => [g.token === phone('rene') ? 'rene' : g.token, g.body.aps.alert.title, g.body.aps.alert.body])
  r = await asGina(add({ guests: ['Rene', 'Nora'], confirmed: true, repeat: undefined }), 'Yes')
  ok('the invitation is on Google, and on the phone of the one who uses the app', gcal.length === 1 && gcal[0].body.attendees.length === 2 && got.length === 1 && pushed()[0][0] === 'rene' && pushed()[0][1] === 'Invitation from Gina' && /^AI News\n.* 9:00 AM$/.test(pushed()[0][2]), { gcal, got })
  ok('it is not put on their own calendar as well: Google already does', guestOf('rene').length === 0)
  const [gid] = gcal.map((e) => e.id)
  const line = '- [e1] Tomorrow, 9:00 AM–9:30 AM: AI News · guests: rene@example.com, nora@example.com'
  gcal[0].body.start = { dateTime: iso('14:00') }
  gcal[0].body.end = { dateTime: iso('14:30') }
  r = await asGina([{ name: 'delete_item', input: { ref: 'e1' } }, ...add({ start: '10:00', end: '10:30', repeat: undefined })], 'Move AI News to 10', line, { e1: gid }, 'Done.')
  ok('moved by voice: they hear the new time', gcal.length === 1 && got.length === 1 && pushed()[0][1] === 'New time from Gina' && /10:00 AM$/.test(pushed()[0][2]), { got, toolSaid })
  const byHand = async (route: string, body?: object, id = gid) => {
    got = []
    const res = (await handler({ routeKey: route, headers: { authorization: `Bearer ${'gina'.padEnd(24, '_')}` }, body: body && JSON.stringify(body), pathParameters: { id }, requestContext: {} } as any)) as any
    return res.statusCode
  }
  await byHand('POST /calendar/events', { id: gid, title: 'AI Weekly', tz: 'America/New_York' })
  ok('renamed by hand: they hear of the change', got.length === 1 && pushed()[0][1] === 'Change from Gina' && /^AI Weekly\n/.test(pushed()[0][2]), got)
  gcal[0].body.start = { dateTime: iso('16:00') }
  await byHand('POST /calendar/events', { id: gid, when: { date: day, endDate: day, start: '11:00', end: '12:00' }, tz: 'America/New_York' })
  ok('moved by hand: they hear the new time, on her clock', got.length === 1 && pushed()[0][1] === 'New time from Gina', got)
  await byHand('POST /calendar/events', { id: gid, calendar: 'board', tz: 'America/New_York' })
  ok('only her own calendar colour changed: they hear nothing', got.length === 0, got)
  gcal[0].body.end = { dateTime: iso('17:00') }
  ok('deleted by hand: they hear it was cancelled', (await byHand('DELETE /calendar/events/{id}')) === 204 && gcal.length === 0 && got.length === 1 && pushed()[0][1] === 'Cancelled by Gina' && pushed()[0][2] === 'AI Weekly', got)
  await asGina(add({ guests: ['Rene'], confirmed: true, repeat: undefined }), 'Yes')
  gcal[0].body.end = { dateTime: iso('14:30') }
  got = []
  r = await ask([{ name: 'delete_item', input: { ref: 'e1' } }], 'Borra AI News', { who: 'gina', context: online + line, eventIds: { e1: gcal[0].id } })
  ok('deleted by voice: they hear it', gcal.length === 0 && got.length === 1 && /Cancelled by Gina|Gina canceló/.test(pushed()[0][1]), got)
  const put = (body: object) => (gcal.length = 0, gcal.push({ id: 'gx', body: { summary: 'AI News', start: { dateTime: iso('14:00') }, end: { dateTime: iso('14:30') }, attendees: [{ email: 'gina@example.com', self: true }, { email: 'rene@example.com' }], ...body } }))
  put({ organizer: { self: false } })
  await byHand('DELETE /calendar/events/{id}', undefined, 'gx')
  ok("somebody else's meeting taken off her calendar: nobody is told it was cancelled", gcal.length === 0 && got.length === 0, got)
  put({ end: { dateTime: new Date(Date.now() - 3_600_000).toISOString() } })
  await byHand('DELETE /calendar/events/{id}', undefined, 'gx')
  ok('nor of one that is over', gcal.length === 0 && got.length === 0, got)
  put({ extendedProperties: { private: { reminder: '1' } } })
  await byHand('DELETE /calendar/events/{id}', undefined, 'gx')
  ok('nor of the copy of a reminder (it reaches them as a reminder)', gcal.length === 0 && got.length === 0, got)
  // René signs in with Apple; his Google Calendar has another address
  const google = { ...table.get('USER#rene|GOOGLE') }
  table.set('USER#rene|GOOGLE', { ...google, google: 'rg@work.com', refresh: Buffer.from('sealed:refresh').toString('base64') })
  userinfo = { email: 'rg@work.com', email_verified: false }
  await call('GET /me', 'rene')
  ok('an address Google did not check is nobody\'s', !table.has('EMAIL#rg@work.com|USER'))
  userinfo = { email: 'rg@work.com', email_verified: true }
  await call('GET /me', 'rene')
  await asGina(add({ guests: ['Rob'], confirmed: true, repeat: undefined }), 'Yes', '- none')
  ok('invited at the address of the Google Calendar they connected: their phone too', got.length === 1 && pushed()[0][0] === 'rene', { got, toolSaid })
  table.set('USER#rene|GOOGLE', google)
  gcal.length = 0
  ok('no email of ours goes out', mails === 0)

  console.log('A yes after the email went out')
  const draft = [{ name: 'draft_email', input: { to_name: 'Rene', subject: 'Budget', body: 'Hello' } }]
  r = await ask(draft, 'Sí.', { history: [{ role: 'user', text: 'Envíalo' }, { role: 'assistant', text: 'Listo, el correo para Rene va en camino.' }] })
  ok('the model knows it went out, so it never says it did not', /has already gone out/.test(heard) && /Reply in Spanish/.test(heard), heard)
  ok('no second draft', !r.a.actions.some((a: any) => a.name === 'draft_email') && /never draft it again/.test(toolSaid), { toolSaid, actions: r.a.actions })
  const waiting = `${base}All events:\n- none\n\nUpcoming reminders:\n- [r1] Tomorrow 9:00 AM: Pay rent (by email to sam@example.com, id pamina-00000000-0000-0000-0000-000000000000)`
  r = await ask([{ name: 'send_email', input: {} }], 'Sí.', { context: waiting, history: [{ role: 'user', text: 'Envíalo' }, { role: 'assistant', text: 'Listo, el correo para Rene va en camino.' }] })
  ok('nor is a reminder to somebody else sent ahead of its time', mails === 0 && !r.a.commit && !r.a.actions.length, { mails, actions: r.a.actions })
  r = await ask([{ name: 'send_email', input: {} }], 'Envíalo ya', { context: waiting, history: [{ role: 'user', text: 'Recuérdale a Sam pagar la renta' }, { role: 'assistant', text: 'Listo, le llegará mañana a las nueve.' }] })
  ok('...unless she asks for it', mails === 1 && r.a.actions.some((a: any) => a.name === 'delete_item' && a.input.ref === 'r1'), { mails, actions: r.a.actions, toolSaid })
  r = await ask(draft, 'Sí.', { history: [{ role: 'user', text: 'Rene no sabe del presupuesto' }, { role: 'assistant', text: '¿Quieres que le escriba un correo a Rene?' }] })
  ok('her yes to writing one still writes it', r.a.actions.some((a: any) => a.name === 'draft_email' && a.input.to === 'rene@example.com'), { toolSaid, actions: r.a.actions })
  r = await ask(draft, 'Escríbele un correo a Rene sobre el presupuesto', { history: [{ role: 'assistant', text: 'Listo, el correo para Ana va en camino.' }] })
  ok('another email she asks for is written', r.a.actions.some((a: any) => a.name === 'draft_email'), r.a.actions)

  console.log('Whether or not they keep her in their contacts')
  reset()
  await ask(add({ guests: ['René'] }), FOR_RENE)
  const d = docOf('rene')
  table.set('USER#rene|DATA', { ...table.get('USER#rene|DATA'), data: JSON.stringify({ ...d, names: [] }) })
  r = await ask(add({ guests: ['René'], title: 'Budget' }), 'Un evento para René mañana a las 9, Budget')
  ok('they took her off their contacts: still invited', r.event?.inApp && eventsOf('rene').length === 3 && got.length === 1, toolSaid)
  r = await ask([{ name: 'delete_item', input: { ref: 'e1' } }], 'Borra AI News', { context: listed })
  ok('...and what she deletes goes from theirs, and they hear it', eventsOf('rene').length === 2 && eventsOf('rene').some((e: any) => /^Budget/.test(e.title)) && got.length === 1 && got[0].body.aps.alert.title === 'Cancelled by Carlos Pozo', { events: eventsOf('rene'), got })

  console.log('The meeting as they keep it')
  const e = eventFor({ title: 'Trip', date: '2027-03-14', allDay: true, guests: [], tz: 'America/Guayaquil' }, 'Ana', 'inv-1')
  ok('all day: that same day on their clock', e.allDay && e.start === '2027-03-14T17:00:00.000Z' && e.end === e.start, e)
  ok('said in her language', whenWords({ date: '2027-03-15', start: '09:00', repeat: 'weekdays', spanish: true }) === 'lunes, 15 de marzo, 9:00 a. m. · de lunes a viernes' || /lunes, 15 de marzo.*9:00.*de lunes a viernes/.test(whenWords({ date: '2027-03-15', start: '09:00', repeat: 'weekdays', spanish: true })), whenWords({ date: '2027-03-15', start: '09:00', repeat: 'weekdays', spanish: true }))

  apple.close()
  console.log(failed ? `\n${failed} FAILED` : '\nAll good')
  process.exit(failed ? 1 : 0)
}
main()
