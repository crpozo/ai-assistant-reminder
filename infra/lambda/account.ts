// DELETE /me: she deletes her account from the app (Apple and Google ask every app with accounts for this).
// Nothing of hers stays: what is waiting to be sent is cancelled, Google and Apple are told she left, and every item
// of hers in the table goes. Her Google Calendar is hers: the events already there stay.
import { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { DeleteCommand, DynamoDBDocumentClient, GetCommand, PutCommand, ScanCommand } from '@aws-sdk/lib-dynamodb'
import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from 'aws-lambda'
import { revokeApple } from './apple'
import { forgetAccess, isGoogle, json, noSession, revokeGoogle, sessionKey, signedIn } from './google'
import { accountOf } from './push'
import { cancelReminderEmail } from './scheduler'

const db = DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } })
const TABLE = process.env.TABLE_NAME as string

/** Everything in the table that is hers: under her own key, or anywhere else that names her (sessions, phones, address). */
async function itemsOf(userId: string): Promise<{ pk: string; sk: string; ttl?: number }[]> {
  const found: { pk: string; sk: string; ttl?: number }[] = []
  let from: Record<string, unknown> | undefined
  do {
    // shortcut: reads the whole table. Fine while it is small and this is rare; an index by user when it is not.
    const r = await db.send(
      new ScanCommand({
        TableName: TABLE,
        FilterExpression: 'pk = :pk OR userId = :user',
        ExpressionAttributeValues: { ':pk': `USER#${userId}`, ':user': userId },
        ExpressionAttributeNames: { '#ttl': 'ttl' },
        ProjectionExpression: 'pk, sk, #ttl',
        ConsistentRead: true,
        ExclusiveStartKey: from,
      })
    )
    found.push(...((r.Items ?? []) as typeof found))
    from = r.LastEvaluatedKey
  } while (from)
  return found
}

async function deleteAccount(userId: string, own: string): Promise<void> {
  const get = async (sk: string) => (await db.send(new GetCommand({ TableName: TABLE, Key: { pk: `USER#${userId}`, sk }, ConsistentRead: true }))).Item
  const [data, profile] = await Promise.all([get('DATA'), get('GOOGLE')])

  // First, what is waiting to be sent: if this fails nothing is deleted yet, and she can try again
  const reminders = data ? (JSON.parse(data.data as string) as { reminders?: { emailId?: unknown }[] }).reminders : undefined
  const ids = (Array.isArray(reminders) ? reminders : []).map((r) => r?.emailId).filter((id): id is string => typeof id === 'string' && /^pamina-[0-9a-f-]{36}$/.test(id))
  for (let i = 0; i < ids.length; i += 10) await Promise.all(ids.slice(i, i + 10).map(cancelReminderEmail))

  // Google and Apple stop listing the app under her account. Neither being down keeps her from leaving.
  // (A Google Calendar on an Apple account may also be somebody's Google sign-in here: that one keeps working)
  const shared = !isGoogle(userId) && typeof profile?.google === 'string' && (await accountOf(profile.google))?.startsWith('g-')
  await Promise.all([profile?.refresh && !shared && revokeGoogle(profile.refresh as string), profile?.appleRefresh && revokeApple(profile.appleRefresh as string, profile.appleClient as string | undefined)])

  // Her other devices first, so none saves her data again. A closed session keeps no trace of who it was, only that the
  // account is gone: the device then clears its own copy. This one goes last: until then she can try again.
  const items = await itemsOf(userId)
  const close = ({ pk, sk, ttl }: (typeof items)[number]) => db.send(new PutCommand({ TableName: TABLE, Item: { pk, sk, ttl, deleted: true } }))
  const sessions = items.filter((i) => i.pk.startsWith('SESSION#'))
  await Promise.all(sessions.filter((s) => s.pk !== own).map(close))
  await Promise.all(items.filter((i) => !i.pk.startsWith('SESSION#')).map(({ pk, sk }) => db.send(new DeleteCommand({ TableName: TABLE, Key: { pk, sk } }))))
  await Promise.all(sessions.filter((s) => s.pk === own).map(close))
  forgetAccess(userId)
}

/** The account route of the API; undefined when it is another one. */
export async function accountRoute(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2 | undefined> {
  if (event.routeKey !== 'DELETE /me') return undefined
  try {
    const user = await signedIn(event)
    if (!user) return await noSession(event)
    await deleteAccount(user.userId, sessionKey(event))
    return json(204)
  } catch (err) {
    console.error('Account not deleted', { name: (err as Error).name, message: (err as Error).message })
    return json(500, { error: 'Internal error' })
  }
}
