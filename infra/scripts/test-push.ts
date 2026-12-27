// Tests the phone notifications against a fake Apple and a fake Google: no accounts, no AWS, nothing is sent.
// The table, the parameters, the scheduler, the mail and the model are in memory; the server code (lambda/api.ts)
// and the calls to "Apple" (HTTP/2) and "Google" run for real.
//
//   npx tsx scripts/test-push.ts
import { createHash, generateKeyPairSync, verify } from 'node:crypto'
import { createServer as createWeb } from 'node:http'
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
let asksAgain = false
;(BedrockRuntimeClient.prototype as any).send = async (cmd: any) => {
  const last = cmd.input.messages.at(-1)
  const results = last.content.filter((c: any) => c.toolResult)
  // (asksAgain: it reads the reminder back once more instead of calling the tool, until it is told to)
  if (asksAgain && !results.length && !JSON.stringify(cmd.input.messages).includes('(System:')) return { stopReason: 'end_turn', output: { message: { role: 'assistant', content: [{ text: 'It is for Mom, tomorrow at 9 AM. Should I set it?' }] } } }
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

// Fake Google: hands out a pass for a well signed request, then takes messages
let passes = 0
let signedWell = false
let fcmAnswer: [number, string] = [200, '']
let refuse = false // Google does not let our server use the sending account
let fcm: { path: string; auth?: string; message: any }[] = []
const google = createWeb((req, res) => {
  let text = ''
  req.on('data', (d) => (text += d))
  req.on('end', () => {
    if (req.url === '/token') {
      passes++
      const asked = JSON.parse(text)
      const who = JSON.parse(decodeURIComponent(asked.subjectToken))
      const h = Object.fromEntries(who.headers.map((x: { key: string; value: string }) => [x.key, x.value]))
      signedWell =
        asked.audience === '//fake/provider' && h['x-goog-cloud-target-resource'] === '//fake/provider' && h.host === 'sts.us-east-2.amazonaws.com' &&
        h['x-amz-security-token'] === 'session' && /^AWS4-HMAC-SHA256 Credential=AKFAKE\/\d{8}\/us-east-2\/sts\/aws4_request, SignedHeaders=host;x-amz-date;x-amz-security-token;x-goog-cloud-target-resource, Signature=[0-9a-f]{64}$/.test(h.authorization) &&
        !text.includes('SECRET')
      return res.end(JSON.stringify({ access_token: 'ours', expires_in: 3600 }))
    }
    if (req.url?.endsWith(':generateAccessToken')) {
      if (refuse) return res.writeHead(403).end('{"error":{"message":"no"}}')
      signedWell &&= req.headers.authorization === 'Bearer ours' && JSON.parse(text).scope.join() === 'https://www.googleapis.com/auth/firebase.messaging'
      return res.end(JSON.stringify({ accessToken: 'pass' }))
    }
    fcm.push({ path: String(req.url), auth: req.headers.authorization, message: JSON.parse(text).message })
    res.writeHead(fcmAnswer[0])
    res.end(fcmAnswer[1] ? JSON.stringify({ error: { details: [{ errorCode: fcmAnswer[1] }] } }, null, 2) : '{}')
  })
})

let failed = 0
const ok = (name: string, pass: unknown, detail?: unknown) => {
  if (!pass) failed++
  console.log(`${pass ? '  ok  ' : ' FAIL '} ${name}${pass ? '' : ` ${JSON.stringify(detail ?? '')}`}`)
}

async function main() {
  await Promise.all(apple.map((s) => new Promise<void>((r) => s.listen(0, '127.0.0.1', r))))
  await new Promise<void>((done) => google.listen(0, '127.0.0.1', done))
  const googleUrl = `http://127.0.0.1:${(google.address() as AddressInfo).port}`
  Object.assign(process.env, {
    FCM_HOST: googleUrl, AWS_ACCESS_KEY_ID: 'AKFAKE', AWS_SECRET_ACCESS_KEY: 'SECRET', AWS_SESSION_TOKEN: 'session',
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
  const YES = [{ role: 'assistant', text: 'It says “Take the pill”, tomorrow at 9 AM. Should I set it?' }]
  const ask = async (input: object, message: string, who: string | undefined = 'ana', during?: () => void, history: object[] = []) => {
    schedules = new Map()
    mails = []
    toolCall = { name: 'add_reminder', input: { title: 'Take the pill', date: tomorrow, time: '09:00', ...input } }
    const a = await call('POST /chat', who, { message, context, history, speak: false, hold: true, tz: 'America/New_York' })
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
  ok('her own: Pamina is told it is a notification', /notification on her phone/.test(toolSaid))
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
  ok('to somebody else: nothing is set before her yes', !r.job && !r.reminder && mails.length === 0 && /Should I set it/.test(toolSaid), toolSaid)
  r = await ask({ email: 'Mom', confirmed: true }, 'Yes', 'ana', undefined, YES)
  ok('to somebody who has her as a contact: notification', r.job?.reminder.userId === 'mom' && r.job.reminder.from === 'ana' && r.reminder.push && /as a notification on their phone/.test(toolSaid), toolSaid)
  ok('…and no email with a link', mails.length === 0)
  const toMom = r.job
  const CUT = [{ role: 'user', text: 'send Mom a reminder tomorrow at 9 AM to take the pill' }, { role: 'assistant', text: 'It is for Mom, and it says…' }]
  asksAgain = true
  r = await ask({ email: 'Mom', confirmed: true }, 'Perfecto.', 'ana', undefined, CUT)
  ok('her yes cut the reading short and the model asks again: it is told to set it', r.job?.reminder.userId === 'mom' && r.reminder?.emailId, r.done)
  r = await ask({ email: 'Mom', confirmed: true }, 'What time is it?', 'ana', undefined, CUT)
  ok('…but not when she says something else', !r.job && !r.reminder && /Should I set it/.test(r.done.reply), r.done)
  asksAgain = false
  r = await ask({ email: 'Bob', confirmed: true }, 'Yes', 'ana', undefined, YES)
  ok('to somebody who does not: email with the link', r.job && !r.job.reminder.userId && r.job.reminder.link && !r.reminder.push && mails[0]?.to === 'bob@example.com' && /by email/.test(toolSaid), { toolSaid, mails })
  r = await ask({ email: 'Zoe', confirmed: true }, 'Yes', 'ana', undefined, YES)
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

  console.log('Android')
  const droid = `fakeinstance-id_1234567:${'Ab9_-'.repeat(28)}`
  const hasDroid = () => table.has(`USER#ana|DEVICE#${droid}`)
  const ringBoth = async (job: any) => {
    fcm = []
    await ring(job)
  }
  ok('registers, its token as it is', (await call('POST /devices', 'ana', { token: droid })).status === 204 && hasDroid())
  r = await ask({}, own)
  ok("without Google's key no notification is promised", !r.job && !r.reminder.push, r)
  await ringBoth(mine)
  ok("without Google's key: email", mails.length === 1 && fcm.length === 0)
  params['/ceo-assistant/fcm-service-account'] = JSON.stringify({
    type: 'external_account', audience: '//fake/provider', token_url: `${googleUrl}/token`,
    service_account_impersonation_url: `${googleUrl}/v1/projects/-/serviceAccounts/push@fake-project.iam.gserviceaccount.com:generateAccessToken`,
  })
  Date.now = () => clock() + 130_000
  refuse = true
  await ringBoth(mine)
  ok('Google does not trust this server: email', mails.length === 1 && fcm.length === 0)
  refuse = false
  passes = 0
  r = await ask({}, own)
  ok('her own: scheduled for her phone', r.job?.reminder.userId === 'ana' && r.reminder.push, r)
  await ringBoth(mine)
  const m = fcm[0]?.message
  ok('reaches her phone, no email', fcm.length === 1 && got.length === 0 && mails.length === 0 && m?.token === droid && fcm[0].path === '/v1/projects/fake-project/messages:send' && fcm[0].auth === 'Bearer pass', { fcm, mails })
  ok('what it says and how it rings', m?.notification.title === 'Reminder' && m.notification.body === 'Take the pill' && m.android.priority === 'high' && m.android.notification.channel_id === 'reminders', m)
  await ringBoth(mine)
  ok('signed as Google wants, and one pass for several', signedWell && passes === 1, passes)
  answers[0] = {}
  await call('POST /devices', 'ana', { token: phone('e') })
  await ringBoth(mine)
  ok('an iPhone and an Android phone: both ring', fcm.length === 1 && got.length === 1 && mails.length === 0)
  await call('DELETE /devices', 'ana', { token: phone('e') })
  fcmAnswer = [503, 'UNAVAILABLE']
  await ringBoth(mine)
  ok('Google is down: email, and the phone stays', mails.length === 1 && hasDroid())
  fcmAnswer = [404, 'UNREGISTERED']
  await ringBoth(mine)
  ok('the app is gone from that phone: forgotten, and email', mails.length === 1 && !hasDroid())
  Date.now = clock

  await call('POST /google/signout', 'bob', { everywhere: true })
  ok('disconnecting everywhere removes the phones', !has('bob', 'b'))

  apple.forEach((s) => s.close())
  google.close()
  console.log(failed ? `\n${failed} FAILED` : '\nAll good')
  process.exit(failed ? 1 : 0)
}
main()
