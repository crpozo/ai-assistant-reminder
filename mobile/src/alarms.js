// The reminders this phone rings by itself: with no account, without internet and with the app closed (see alarmList.js).
import * as Notifications from 'expo-notifications'
import { useEffect } from 'react'
import { allowNotifications, CHANNEL } from '../../src/lib/push.native.js'
import { alarmsFor } from './alarmList.js'

const TIMER = 'timer:'
/** "Set a timer for five minutes": rings with the app closed too. */
export async function setTimer(label, seconds) {
  await allowNotifications()
  await Notifications.scheduleNotificationAsync({
    identifier: `${TIMER}${crypto.randomUUID()}`,
    content: { title: 'Time’s up', body: label, sound: 'default' },
    trigger: { type: 'timeInterval', seconds: Math.max(1, Math.round(seconds)), channelId: CHANNEL },
  })
}

async function setAlarms(reminders) {
  const wanted = new Map(alarmsFor(reminders).map((a) => [a.identifier, a]))
  const waiting = new Set((await Notifications.getAllScheduledNotificationsAsync()).map((n) => n.identifier).filter((id) => !id.startsWith(TIMER)))
  for (const id of waiting) if (!wanted.has(id)) await Notifications.cancelScheduledNotificationAsync(id)
  if ([...wanted.keys()].some((id) => !waiting.has(id))) await allowNotifications() // (asks her the first time)
  for (const { identifier, title, body, trigger } of wanted.values()) {
    if (waiting.has(identifier)) continue
    await Notifications.scheduleNotificationAsync({ identifier, content: { title, body, sound: 'default' }, trigger: { ...trigger, channelId: CHANNEL } })
  }
}

let last = Promise.resolve()
export default function useAlarms(reminders) {
  useEffect(() => {
    // One after another: two at once would each set the same ones
    last = last.then(() => setAlarms(reminders)).catch((err) => console.warn('Reminders could not be set on this phone', err?.message))
  }, [reminders])
}
