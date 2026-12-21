// Tests the iPhone notifications against a fake Apple: no Apple account, no AWS, nothing is sent.
// The table, the parameters, the scheduler, the mail and the model are in memory; the server code (lambda/api.ts)
// and the HTTP/2 calls to "Apple" run for real.
//
//   npx tsx scripts/test-push.ts
import { createHash, generateKeyPairSync, verify } from 'node:crypto'
import { createServer, type IncomingHttpHeaders } from 'node:http2'
import type { AddressInfo } from 'node:net'
import { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime'
import { SchedulerClient } from '@aws-sdk/client-scheduler'
import { SESv2Client } from '@aws-sdk/client-sesv2'
import { SSMClient } from '@aws-sdk/client-ssm'
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb'

/* eslint-disable @typescript-eslint/no-explicit-any */
const table = new Map<string, any>()
const k = (key: any) => `${key.pk}|${key.sk}`
;(DynamoDBDocumentClient.prototype as any).send = async (cmd: any) => {
  const i = cmd.input
  const old = table.get(k(i.Key ?? i.Item ?? {}))
  switch (cmd.constructor.name) {
    case 'GetCommand':
      return { Item: old }
    case 'PutCommand':
      table.set(k(i.Item), i.Item)
      return { Attributes: old }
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

const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
const params: Record<string, string> = {}
;(SSMClient.prototype as any).send = async (cmd: any) => ({ Parameters: cmd.input.Names.filter((n: string) => params[n]).map((Name: string) => ({ Name, Value: params[Name] })) })

let schedules = new Map<string, any>()
let schedulerDown = false
;(SchedulerClient.prototype as any).send = async (cmd: any) => {
  if (schedulerDown) throw new Error('scheduler down')
  if (cmd.constructor.name === 'CreateScheduleCommand') schedules.set(cmd.input.Name, JSON.parse(cmd.input.Target.Input))
  else schedules.delete(cmd.input.Name)
  return {}
}
let mails: { to: string; subject: string }[] = []
let mailDown = false
;(SESv2Client.prototype as any).send = async (cmd: any) => {
  if (mailDown) throw new Error('mail down')
  mails.push({ to: cmd.input.Destination.ToAddresses[0], subject: cmd.input.Content.Simple.Subject.Data })
  return { MessageId: 'x' }
}
// The model: calls the tool it is given, then confirms; what the tool answered is kept
let toolCall: any
let toolSaid = ''
;(BedrockRuntimeClient.prototype as any).send = async (cmd: any) => {
  const last = cmd.input.messages.at(-1)
  const results = last.content.filter((c: any) => c.toolResult)
  if (!results.length) return { stopReason: 'tool_use', output: { message: { role: 'assistant', content: [{ toolUse: { toolUseId: 't', ...toolCall } }] } } }
  toolSaid = JSON.stringify(last.content)
  return { stopReason: 'end_turn', output: { message: { role: 'assistant', content: [{ text: 'Done, it is set for you.' }] } } }
}

// Two fake Apple servers (production, sandbox): what they answer for each phone
const answers: Record<string, [number, string]>[] = [{}, {}]
let got: { host: number; token: string; headers: IncomingHttpHeaders; body: any }[] = []
const apple = answers.map((replies, host) =>
  createServer((req, res) => {
    let text = ''
    req.on('data', (d) => (text += d))
    req.on('end', () => {
      const token = String(req.url).split('/').pop() as string
      got.push({ host, token, headers: req.headers, body: JSON.parse(text) })
      const [status, reason] = replies[token] ?? [200, '']
      res.writeHead(status)
      res.end(reason ? JSON.stringify({ reason }) : '')
    })
  })
)

let failed = 0
const ok = (name: string, pass: unknown, detail?: unknown) => {
  if (!pass) failed++
  console.log(`${pass ? '  ok  ' : ' FAIL '} ${name}${pass ? '' : ` ${JSON.stringify(detail ?? '')}`}`)
}

async function main() {
  await Promise.all(apple.map((s) => new Promise<void>((r) => s.listen(0, '127.0.0.1', r))))
  Object.assign(process.env, {
    TABLE_NAME: 'fake', AWS_REGION: 'us-east-2', PARAM_PREFIX: '/ceo-assistant/', MAIL_FROM: 'Pamina <pamina@example.com>', AI_ROLE_ARN: 'x',
    AWS_LAMBDA_FUNCTION_NAME: 'fn', SCHEDULER_ROLE_ARN: 'arn:aws:iam::000000000000:role/fake',
    APNS_HOSTS: apple.map((s) => `http://127.0.0.1:${(s.address() as AddressInfo).port}`).join(','),
  })
  console.warn = () => {}
  const { handler } = await import('../lambda/api')
  const { saveAddress } = await import('../lambda/push')
  const call = async (routeKey: string, who: string | undefined, body?: unknown) => {
    const res = (await handler({ routeKey, headers: who ? { authorization: `Bearer ${who.padEnd(24, '_')}` } : {}, body: body ? JSON.stringify(body) : undefined, requestContext: {} } as any)) as any
    return { status: res.statusCode, ...(res.body ? JSON.parse(res.body) : {}) }
  }
  const person = async (id: string, contacts: string[]) => {
    table.set(`SESSION#${createHash('sha256').update(id.padEnd(24, '_')).digest('hex')}|SESSION`, { pk: 's', sk: 'SESSION', userId: id, ttl: Date.now() / 1000 + 200 * 86400 })
    table.set(`USER#${id}|GOOGLE`, { pk: `USER#${id}`, sk: 'GOOGLE', email: `${id}@example.com`, name: id.toUpperCase() })
    table.set(`USER#${id}|DATA`, { pk: `USER#${id}`, sk: 'DATA', data: JSON.stringify({ names: contacts }), version: 1 })
    await saveAddress(id, `${id}@example.com`)
  }
  await person('ana', ['Mom <mom@example.com>', 'Bob <bob@example.com>', 'Zoe <zoe@example.com>'])
  await person('mom', ['Ana <ana@example.com>'])
  await person('bob', ['Fake <notana@example.com>', 'Ana'])
  const phone = (c: string) => c.repeat(64)
  const has = (id: string, c: string) => table.has(`USER#${id}|DEVICE#${phone(c)}`)

  console.log('Phones')
  ok('needs a session', (await call('POST /devices', undefined, { token: phone('a') })).status === 401)
  ok('refuses what is no token', (await call('POST /devices', 'ana', { token: '../x' })).status === 400)
  ok('registers', (await call('POST /devices', 'ana', { token: phone('A') })).status === 204 && has('ana', 'a'))
  await call('POST /devices', 'bob', { token: phone('a') })
  ok('a phone somebody else signs in on changes hands', has('bob', 'a') && !has('ana', 'a'))
  await call('DELETE /devices', 'ana', { token: phone('a') })
  ok('nobody takes a phone off somebody else', has('bob', 'a'))
  await call('POST /devices', 'ana', { token: phone('a') })
  await call('DELETE /devices', 'ana', { token: phone('a') })
  ok('signing out removes it', !has('ana', 'a') && !table.has(`DEVICE#${phone('a')}|OWNER`))

  // ---------- What Pamina does ----------
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)
  const today = new Date().toISOString().slice(0, 10)
  const context = `Current time: x (${today} 00:00).\n\nHer own email (for reminders or emails to herself): ana@example.com\n\nNames:\n- Mom <mom@example.com>\n- Bob <bob@example.com>\n- Zoe <zoe@example.com>\n\nGoogle Calendar: not connected.`
  const ask = async (input: object, message: string, who: string | undefined = 'ana', during?: () => void) => {
    schedules = new Map()
    mails = []
    toolCall = { name: 'add_reminder', input: { title: 'Take the pill', date: tomorrow, time: '09:00', ...input } }
    const a = await call('POST /chat', who, { message, context, speak: false, hold: true, tz: 'America/New_York' })
    const before = schedules.size
    during?.()
    const done = a.commit ? await call('POST /chat', who, { commit: a.commit, reply: a.reply, actions: a.actions, tz: 'America/New_York' }) : a
    return { before, done, reminder: done.actions?.find((x: any) => x.name === 'add_reminder')?.input, job: [...schedules.values()][0] }
  }
  const own = 'remind me to take the pill tomorrow at 9 AM'

  console.log('Setting reminders')
  await call('POST /devices', 'ana', { token: phone('a') })
  await call('POST /devices', 'mom', { token: phone('c') })
  await call('POST /devices', 'bob', { token: phone('b') })
  let r = await ask({}, own)
  ok('without Apple\'s key no notification is promised', !r.job && r.reminder && !r.reminder.push && !/notification/.test(toolSaid), toolSaid)
  params['/ceo-assistant/apns-key'] = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string
  params['/ceo-assistant/apns-key-id'] = 'KEY1234567'
  params['/ceo-assistant/apns-team-id'] = 'TEAM123456'
  const clock = Date.now
  Date.now = () => clock() + 61_000 // a missing key is looked for again after a minute
  r = await ask({}, own)
  Date.now = clock
  ok('her own: nothing is scheduled until it is said', r.before === 0)
  ok('her own: scheduled for her phone', r.job?.reminder.userId === 'ana' && r.job.reminder.to === 'ana@example.com' && r.reminder.push && r.reminder.emailId, r)
  ok('her own: Pamina is told it is a notification', /notification on her iPhone/.test(toolSaid))
  const mine = r.job
  r = await ask({ repeat: 'daily' }, 'remind me every day at 9 AM to take the pill')
  ok('her own, repeating', r.job?.reminder.repeat === 'daily' && r.job.reminder.userId === 'ana')
  r = await ask({}, own, '')
  ok('not signed in: as before, only in the app', !r.job && r.reminder && !r.reminder.push)
  r = await ask({}, own, 'ana', () => (schedulerDown = true))
  schedulerDown = false
  ok('the scheduler fails: the reminder is kept and she hears it', r.reminder && !r.reminder.push && !r.reminder.emailId && /only ring while the app is open/.test(r.done.reply), r.done)
  r = await ask({ email: 'me' }, 'email me a reminder tomorrow at 9 AM to take the pill')
  ok('by email to herself: email and notification', r.job?.reminder.both && r.job.reminder.userId === 'ana' && /say both/.test(toolSaid), toolSaid)
  const both = r.job
  r = await ask({ email: 'Mom' }, 'send Mom a reminder tomorrow at 9 AM to take the pill')
  ok('to somebody who has her as a contact: notification', r.job?.reminder.userId === 'mom' && r.job.reminder.from === 'ana' && r.reminder.push && /as a notification on their iPhone/.test(toolSaid), toolSaid)
  ok('…and no email with a link', mails.length === 0)
  const toMom = r.job
  r = await ask({ email: 'Bob' }, 'send Bob a reminder tomorrow at 9 AM to take the pill')
  ok('to somebody who does not: email with the link', r.job && !r.job.reminder.userId && r.job.reminder.link && !r.reminder.push && mails[0]?.to === 'bob@example.com' && /by email/.test(toolSaid), { toolSaid, mails })
  r = await ask({ email: 'Zoe' }, 'send Zoe a reminder tomorrow at 9 AM to take the pill')
  ok('to somebody without the app: email with the link', r.job && !r.job.reminder.userId && mails[0]?.to === 'zoe@example.com')

  // ---------- When the time comes ----------
  const ring = async (job: any) => {
    got = []
    mails = []
    await handler(job)
  }
  console.log('Sending')
  await ring(mine)
  const h = got[0]?.headers ?? {}
  ok('reaches her phone, no email', got.length === 1 && got[0].token === phone('a') && got[0].host === 0 && mails.length === 0, got)
  ok('what it says', got[0]?.body.aps.alert.title === 'Reminder' && got[0].body.aps.alert.body === 'Take the pill' && got[0].body.aps.sound === 'default', got[0]?.body)
  ok('headers', h['apns-topic'] === 'com.heyreminders.app' && h['apns-push-type'] === 'alert' && h['apns-priority'] === '10', h)
  const [head, claims, sig] = String(h.authorization).replace('bearer ', '').split('.')
  const read = (s: string) => JSON.parse(Buffer.from(s, 'base64url').toString())
  ok('signed as Apple wants (ES256)', verify('sha256', Buffer.from(`${head}.${claims}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')) && read(head).alg === 'ES256' && read(head).kid === 'KEY1234567' && read(claims).iss === 'TEAM123456')
  await ring(toMom)
  ok('to mom, saying who it is from', got[0]?.token === phone('c') && got[0].body.aps.alert.title === 'Reminder from ANA')
  await ring(both)
  ok('both: email and notification', mails.length === 1 && got.length === 1)
  mailDown = true
  ok('both, mail down: notified once, not tried again', await ring(both).then(() => got.length === 1, () => false))
  mailDown = false
  table.set('USER#mom|DATA', { pk: 'USER#mom', sk: 'DATA', data: '{"names":[]}' })
  await ring(toMom)
  ok('mom took her off her contacts: email', got.length === 0 && mails[0]?.to === 'mom@example.com')

  answers[0][phone('a')] = [400, 'BadDeviceToken']
  await ring(mine)
  ok('an app run from Xcode: the sandbox', got.length === 2 && got[1].host === 1 && mails.length === 0)
  answers[0][phone('a')] = [500, 'InternalServerError']
  await ring(mine)
  ok('Apple is down: email, and the phone stays', mails[0]?.to === 'ana@example.com' && has('ana', 'a'))
  answers[0][phone('a')] = [410, 'Unregistered']
  await call('POST /devices', 'ana', { token: phone('d') })
  await ring(mine)
  ok('410: that phone is forgotten, the other one rings', !has('ana', 'a') && has('ana', 'd') && mails.length === 0)
  await call('DELETE /devices', 'ana', { token: phone('d') })
  await ring(mine)
  ok('no phone left: email', got.length === 0 && mails[0]?.to === 'ana@example.com')
  await call('POST /google/signout', 'bob', { everywhere: true })
  ok('disconnecting everywhere removes the phones', !has('bob', 'b'))

  apple.forEach((s) => s.close())
  console.log(failed ? `\n${failed} FAILED` : '\nAll good')
  process.exit(failed ? 1 : 0)
}
main()
