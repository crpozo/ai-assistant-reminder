// CEO Assistant API — one Lambda behind an HTTP API.
// Routes: GET /health (public), and per-user tasks protected by a Cognito JWT.
import { randomUUID } from 'node:crypto'
import { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import {
  DeleteCommand,
  DynamoDBDocumentClient,
  PutCommand,
  QueryCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb'
import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyResultV2 } from 'aws-lambda'
import { chat } from './chat'
import { type Language, type Stability, listenUrl } from './listen'
import { MailError, sendMail } from './mail'
import { cancelReminderEmail, type EmailReminder, REMINDER_SOURCE, sendReminderEmail } from './scheduler'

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

  if (route === 'GET /health') {
    return json(200, { ok: true, service: 'ceo-assistant-api', time: new Date().toISOString() })
  }

  // Live speech-to-text: a 5-minute signed URL for Amazon Transcribe (public for the demo, rate-limited)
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

  if (route === 'POST /listen') {
    try {
      const body = event.body ? parseBody(event.body, event.isBase64Encoded) : {}
      const lang = (v: unknown): Language | undefined => (v === 'es-US' || v === 'en-US' ? v : undefined)
      // Undefined keeps the server's setting (see listen.ts)
      const level = (v: unknown): Stability | undefined => (v === 'high' || v === 'medium' || v === 'low' ? v : undefined)
      const stability = level(body.stability)
      // Both: one stream per language, transcribed side by side (the app keeps the surer one)
      if (body.both === true) {
        const [es, en] = await Promise.all([listenUrl('es-US', 'es-US', stability), listenUrl('en-US', 'en-US', stability)])
        return json(200, { urls: { 'es-US': es.url, 'en-US': en.url }, region: es.region })
      }
      const only = lang(body.only)
      // Default: the fixed language set on the server (see listen.ts); a request may pick one
      return json(200, await listenUrl(lang(body.prefer), only, stability))
    } catch (err) {
      console.error('Listen URL failed', { err })
      return json(503, { error: 'Speech service unavailable' })
    }
  }

  // Public for the demo (the app still uses the mock login); rate-limited at the API stage
  if (route === 'POST /chat') {
    try {
      const body = parseBody(event.body, event.isBase64Encoded)
      const message = optionalString(body.message, 'message', 2000)
      if (!message) throw new BadRequest('message is required')
      return json(
        200,
        await chat({
          message,
          context: optionalString(body.context, 'context', 8000),
          fallback: optionalString(body.fallback, 'fallback', 600),
          history: turns(body.history),
          tz: optionalString(body.tz, 'tz', 64),
          speed: ['slower', 'normal', 'faster'].includes(body.speed as string) ? (body.speed as 'slower' | 'normal' | 'faster') : 'normal',
          speak: body.speak !== false,
        })
      )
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
