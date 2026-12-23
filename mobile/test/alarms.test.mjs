import assert from 'node:assert/strict'
import { test } from 'node:test'
import { nextRepeat, repeatsOn } from '../../src/lib/date.js'
import { alarmsFor } from '../src/alarmList.js'

const now = new Date(2026, 11, 23, 15, 0) // a Wednesday, at three in the afternoon
const r = (patch) => ({ id: 'x', title: 'Call Ana', date: '2026-12-24', time: '09:30', detail: '', ...patch })
const triggers = (...list) => alarmsFor(list, now).map((a) => a.trigger)

test('once: at its time, and never when it has passed', () => {
  assert.deepEqual(triggers(r()), [{ type: 'date', date: new Date(2026, 11, 24, 9, 30).getTime() }])
  assert.deepEqual(triggers(r({ date: '2026-12-23' })), [])
})
test('the ones the server sends do not ring twice', () => assert.deepEqual(triggers(r({ emailId: 'pamina-1', push: true })), []))
test('repeating: the phone repeats it by itself', () => {
  assert.deepEqual(triggers(r({ repeat: 'daily' })), [{ type: 'daily', hour: 9, minute: 30 }])
  assert.deepEqual(triggers(r({ repeat: 'daily', date: '2026-01-05' })), [{ type: 'daily', hour: 9, minute: 30 }])
  assert.deepEqual(triggers(r({ repeat: 'weekdays' })).map((t) => t.weekday), [2, 3, 4, 5, 6])
})
test('every week: on its own weekday (Sunday is 1)', () => {
  assert.deepEqual(triggers(r({ repeat: 'weekly' })), [{ type: 'weekly', weekday: 5, hour: 9, minute: 30 }]) // tomorrow, Thursday
  assert.equal(triggers(r({ repeat: 'weekly', date: '2026-12-27' }))[0].weekday, 1)
  assert.equal(triggers(r({ repeat: 'weekly', date: '2026-12-23' }))[0].weekday, 4) // today, already passed: next Wednesday
})
test('every month and every year', () => {
  assert.deepEqual(triggers(r({ repeat: 'monthly', date: '2026-01-05' })), [{ type: 'monthly', day: 5, hour: 9, minute: 30 }])
  assert.deepEqual(triggers(r({ repeat: 'yearly', date: '2020-12-23' })), [{ type: 'yearly', day: 23, month: 11, hour: 9, minute: 30 }])
  assert.equal(nextRepeat(r({ repeat: 'yearly', date: '2026-12-23' }), now), '2027-12-23')
  assert.equal(nextRepeat(r({ repeat: 'monthly', date: '2026-08-31' }), new Date(2026, 8, 1)), '2026-10-31') // September has no 31
  assert.equal(nextRepeat(r({ repeat: 'yearly', date: '2024-02-29' }), now), '2028-02-29')
  assert.ok(repeatsOn(r({ repeat: 'yearly', date: '2026-12-23' }), '2027-12-23') && !repeatsOn(r({ repeat: 'yearly', date: '2026-12-23' }), '2027-01-23'))
  assert.equal(triggers(r({ repeat: 'yearly', date: '2028-05-01' }))[0].type, 'date') // starts later: not before
})
test('one that starts later stays quiet until then', () => {
  for (const repeat of ['daily', 'weekdays', 'weekly']) {
    const list = triggers(r({ repeat, date: '2027-01-11' }))
    assert.equal(list.length, 5)
    assert.equal(list[0].date, new Date(2027, 0, 11, 9, 30).getTime())
  }
})
test('a change is another alarm; no more than the phone keeps', () => {
  const id = (patch) => alarmsFor([r(patch)], now)[0].identifier
  assert.notEqual(id(), id({ title: 'Call Eva' }))
  assert.notEqual(id(), id({ time: '09:31' }))
  assert.equal(id(), id())
  assert.equal(alarmsFor(Array.from({ length: 99 }, (_, i) => r({ id: String(i) })), now).length, 60)
})
