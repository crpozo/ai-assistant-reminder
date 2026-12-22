// CEO Assistant API — one Lambda behind an HTTP API.
// Routes: GET /health (public), and per-user tasks protected by a Cognito JWT.
import { randomUUID } from 'node:crypto'
import { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import {
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb'
import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyResultV2 } from 'aws-lambda'
import { chat, commitTurn, type Held } from './chat'
import type { Action } from './actions'
import { streamingToken } from './assembly'
import { appleReady, appleRoute } from './apple'
import { googleRoute, hasCalendar, signedIn, syncCalendar } from './google'
import { androidReady } from './push'
import { MailError, sendMail } from './mail'
import { cancelReminderEmail, type EmailReminder, REMINDER_SOURCE, sendReminderEmail } from './scheduler'
import { smsReady } from './sms'

const db = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
  marshallOptions: { removeUndefinedValues: true },
})
const TABLE = process.env.TABLE_NAME as string

const PRIORITIES = ['high', 'medium', 'low'] as const
type Priority = (typeof PRIORITIES)[number]

interface Task {
  id: string
  title: string
  area?: string
  priority: Priority
  due?: string
  done: boolean
  createdAt: string
  updatedAt?: string
}

const json = (statusCode: number, body?: unknown): APIGatewayProxyResultV2 => ({
  statusCode,
  headers: { 'content-type': 'application/json' },
  body: body === undefined ? '' : JSON.stringify(body),
})

class BadRequest extends Error {}

function parseBody(raw: string | undefined, isBase64?: boolean): Record<string, unknown> {
  if (!raw) return {}
  try {
    const text = isBase64 ? Buffer.from(raw, 'base64').toString('utf8') : raw
    const value = JSON.parse(text)
    if (value && typeof value === 'object' && !Array.isArray(value)) return value
  } catch {
    // fall through
  }
  throw new BadRequest('Body must be a JSON object')
}

// The actions of an answer, as the app sends them back when it commits it
function actionList(value: unknown): Action[] {
  if (!Array.isArray(value)) return []
  return value
    .filter((a) => a && typeof a === 'object' && typeof a.name === 'string' && a.input && typeof a.input === 'object' && !Array.isArray(a.input))
    .slice(0, 40)
    .map((a) => ({ name: a.name, input: a.input }) as Action)
}

// Recent conversation for /chat: up to 12 turns of up to 600 characters each (an address can be dictated over several)
function turns(value: unknown): { role: 'user' | 'assistant'; text: string }[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value) || value.length > 12) throw new BadRequest('history must be a list of up to 12 turns')
  return value.map((t) => {
    const role = (t as { role?: unknown })?.role
    const text = optionalString((t as { text?: unknown })?.text, 'history text', 600)
    if ((role !== 'user' && role !== 'assistant') || !text) throw new BadRequest('history turns need role and text')
    return { role, text }
  })
}

function optionalString(value: unknown, field: string, max: number): string | undefined {
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value !== 'string' || value.length > max) throw new BadRequest(`${field} must be a string up to ${max} characters`)
  return value.trim()
}

function priority(value: unknown, fallback?: Priority): Priority | undefined {
  if (value === undefined) return fallback
  if (!PRIORITIES.includes(value as Priority)) throw new BadRequest(`priority must be one of ${PRIORITIES.join(', ')}`)
  return value as Priority
}

// Strip storage keys before returning items to the client
const toTask = ({ pk: _pk, sk: _sk, ...task }: Record<string, unknown>) => task as unknown as Task

export const handler = async (event: APIGatewayProxyEventV2WithJWTAuthorizer): Promise<APIGatewayProxyResultV2> => {
  // A reminder's time has come: EventBridge Scheduler calls this function directly (not through the API)
  const scheduled = event as unknown as { source?: string; reminder?: EmailReminder }
  if (scheduled.source === REMINDER_SOURCE && scheduled.reminder) {
    await sendReminderEmail(scheduled.reminder) // throws on failure, so the scheduler retries
    return json(200, { sent: true })
  }

  const route = event.routeKey

  // She deleted a reminder that was going to be emailed: cancel the email (the id is unguessable)
  if (route === 'DELETE /reminder-email/{id}') {
    try {
      await cancelReminderEmail(event.pathParameters?.id ?? '')
      return json(204)
    } catch (err) {
      console.warn('Cancel reminder email failed', { name: (err as Error).name })
      return json(400, { error: 'Could not cancel' })
    }
  }

  const apple = await appleRoute(event)
  if (apple) return apple

  // Google sign-in and her Google Calendar
  const google = await googleRoute(event)
  if (google) return google

  if (route === 'GET /health') {
    // ?sms=1 also says whether text messages can go out (no secrets: just ready or what is missing)
    const sms = event.queryStringParameters?.sms ? await smsReady().then(({ ok, why }) => ({ ready: ok, why })) : undefined
    const apple = event.queryStringParameters?.apple ? await appleReady() : undefined
    const android = event.queryStringParameters?.android ? await androidReady() : undefined
    return json(200, { ok: true, service: 'ceo-assistant-api', time: new Date().toISOString(), ...(sms ? { sms } : {}), ...(apple === undefined ? {} : { apple }), ...(android === undefined ? {} : { android }) })
  }

  // Send an email the user reviewed and confirmed (public for the demo, rate-limited, SES sandbox)
  if (route === 'POST /email') {
    try {
      const body = parseBody(event.body, event.isBase64Encoded)
      const str = (v: unknown) => (typeof v === 'string' ? v : undefined)
      return json(200, await sendMail({ to: str(body.to), subject: str(body.subject), body: str(body.body) }))
    } catch (err) {
      if (err instanceof MailError) return json(err.status, { error: err.message })
      if (err instanceof BadRequest) return json(400, { error: err.message })
      console.error('Email failed', { err })
      return json(500, { error: 'Internal error' })
    }
  }

  // Live speech-to-text: a short-lived AssemblyAI streaming token (public for the demo, rate-limited)
  if (route === 'POST /listen') {
    try {
      return json(200, await streamingToken())
    } catch (err) {
      console.error('Listen token failed', { name: (err as Error).name, message: (err as Error).message })
      return json(503, { error: 'Speech service unavailable' })
    }
  }

  // Public for the demo (the app still uses the mock login); rate-limited at the API stage
  if (route === 'POST /chat') {
    try {
      const body = parseBody(event.body, event.isBase64Encoded)
      // Signed in with Google: calendar changes are written to her Google Calendar before she hears "done"
      const user = await signedIn(event).catch(() => undefined)
      const tz = optionalString(body.tz, 'tz', 64)
      const eventIds = Object.fromEntries(
        Object.entries(body.eventIds && typeof body.eventIds === 'object' ? body.eventIds : {})
          .filter(([ref, id]) => /^e\d{1,3}$/.test(ref) && typeof id === 'string' && /^[\w-]{1,1024}$/.test(id))
          .slice(0, 100)
      ) as Record<string, string>
      const calendar = user && (await hasCalendar(user.userId).catch(() => false)) ? (actions: Action[]) => syncCalendar(user.userId, actions, eventIds, tz) : undefined

      // The app is about to say an answer it asked for with `hold`: do now what that answer left to do
      if (typeof body.commit === 'string') {
        if (!/^[0-9a-f-]{36}$/.test(body.commit)) throw new BadRequest('Bad commit id')
        const key = { pk: `TURN#${body.commit}`, sk: 'TURN' }
        const read = async () => (await db.send(new GetCommand({ TableName: TABLE, Key: key, ConsistentRead: true }))).Item
        const turn = await read()
        if (!turn || (turn.ttl as number) < Date.now() / 1000) return json(410, { error: 'That answer is no longer waiting' })
        // Asked twice (a dropped connection, a slow answer): it is done once, and both get the same result
        if (turn.result) return json(200, JSON.parse(turn.result as string))
        try {
          await db.send(
            new UpdateCommand({
              TableName: TABLE,
              Key: key,
              UpdateExpression: 'SET claimed = :now',
              ConditionExpression: 'attribute_exists(pk) AND attribute_not_exists(claimed)',
              ExpressionAttributeValues: { ':now': Date.now() },
            })
          )
        } catch (err) {
          if ((err as Error).name !== 'ConditionalCheckFailedException') throw err
          // The first request is still at it: wait for what it comes to
          for (let i = 0; i < 16; i++) {
            await new Promise((r) => setTimeout(r, 500))
            const done = (await read())?.result
            if (done) return json(200, JSON.parse(done as string))
          }
          return json(409, { error: 'That answer is still being saved' })
        }
        const result = await commitTurn(optionalString(body.reply, 'reply', 4000) ?? '', actionList(body.actions), JSON.parse(turn.held as string) as Held, calendar)
        await db.send(new UpdateCommand({ TableName: TABLE, Key: key, UpdateExpression: 'SET #r = :r', ExpressionAttributeNames: { '#r': 'result' }, ExpressionAttributeValues: { ':r': JSON.stringify(result) } }))
        return json(200, result)
      }

      const message = optionalString(body.message, 'message', 2000)
      if (!message) throw new BadRequest('message is required')
      const { held, ...answer } = await chat({
        message,
        context: optionalString(body.context, 'context', 25000),
        fallback: optionalString(body.fallback, 'fallback', 600),
        history: turns(body.history),
        tz,
        speak: body.speak !== false,
        calendar,
        userId: user?.userId,
        hold: body.hold === true,
      })
      if (!held) return json(200, answer)
      // What this answer still has to do waits here (a quarter of an hour) for the app to say it
      const commit = randomUUID()
      await db.send(new PutCommand({ TableName: TABLE, Item: { pk: `TURN#${commit}`, sk: 'TURN', held: JSON.stringify(held), ttl: Math.floor(Date.now() / 1000) + 900 } }))
      return json(200, { ...answer, commit })
    } catch (err) {
      if (err instanceof BadRequest) return json(400, { error: err.message })
      console.error('Chat failed', { err })
      return json(500, { error: 'Internal error' })
    }
  }

  const userId = event.requestContext.authorizer?.jwt?.claims?.sub
  if (typeof userId !== 'string' || !userId) return json(401, { error: 'Unauthorized' })
  const pk = `USER#${userId}`

  try {
    switch (route) {
      case 'GET /tasks': {
        const result = await db.send(
          new QueryCommand({
            TableName: TABLE,
            KeyConditionExpression: 'pk = :pk AND begins_with(sk, :prefix)',
            ExpressionAttributeValues: { ':pk': pk, ':prefix': 'TASK#' },
          })
        )
        return json(200, { tasks: (result.Items ?? []).map(toTask) })
      }

      case 'POST /tasks': {
        const body = parseBody(event.body, event.isBase64Encoded)
        const title = optionalString(body.title, 'title', 200)
        if (!title) throw new BadRequest('title is required')
        const id = randomUUID()
        const task: Task = {
          id,
          title,
          area: optionalString(body.area, 'area', 60),
          priority: priority(body.priority, 'medium') as Priority,
          due: optionalString(body.due, 'due', 40),
          done: false,
          createdAt: new Date().toISOString(),
        }
        await db.send(new PutCommand({ TableName: TABLE, Item: { pk, sk: `TASK#${id}`, ...task } }))
        return json(201, { task })
      }

      case 'PATCH /tasks/{id}': {
        const id = event.pathParameters?.id
        if (!id) throw new BadRequest('Missing task id')
        const body = parseBody(event.body, event.isBase64Encoded)

        const updates: Record<string, unknown> = {}
        if (body.title !== undefined) {
          const title = optionalString(body.title, 'title', 200)
          if (!title) throw new BadRequest('title cannot be empty')
          updates.title = title
        }
        if (body.area !== undefined) updates.area = optionalString(body.area, 'area', 60) ?? ''
        if (body.due !== undefined) updates.due = optionalString(body.due, 'due', 40) ?? ''
        if (body.priority !== undefined) updates.priority = priority(body.priority)
        if (body.done !== undefined) {
          if (typeof body.done !== 'boolean') throw new BadRequest('done must be a boolean')
          updates.done = body.done
        }
        if (Object.keys(updates).length === 0) throw new BadRequest('Nothing to update')
        updates.updatedAt = new Date().toISOString()

        const names: Record<string, string> = {}
        const values: Record<string, unknown> = {}
        const sets = Object.entries(updates).map(([key, value], i) => {
          names[`#f${i}`] = key
          values[`:v${i}`] = value
          return `#f${i} = :v${i}`
        })

        const result = await db.send(
          new UpdateCommand({
            TableName: TABLE,
            Key: { pk, sk: `TASK#${id}` },
            UpdateExpression: `SET ${sets.join(', ')}`,
            ConditionExpression: 'attribute_exists(pk)',
            ExpressionAttributeNames: names,
            ExpressionAttributeValues: values,
            ReturnValues: 'ALL_NEW',
          })
        )
        return json(200, { task: toTask(result.Attributes ?? {}) })
      }

      case 'DELETE /tasks/{id}': {
        const id = event.pathParameters?.id
        if (!id) throw new BadRequest('Missing task id')
        await db.send(
          new DeleteCommand({
            TableName: TABLE,
            Key: { pk, sk: `TASK#${id}` },
            ConditionExpression: 'attribute_exists(pk)',
          })
        )
        return json(204)
      }

      default:
        return json(404, { error: 'Route not found' })
    }
  } catch (err) {
    if (err instanceof BadRequest) return json(400, { error: err.message })
    if ((err as { name?: string }).name === 'ConditionalCheckFailedException') return json(404, { error: 'Task not found' })
    console.error('Unhandled error', { route, err })
    return json(500, { error: 'Internal error' })
  }
}
