import assert from 'node:assert/strict'
import { test } from 'node:test'
import { changedEvent, googleChange, isReminderCopy, spanOf } from '../../src/lib/editEvent.js'

const at = (day, h, m = 0, month = 0) => new Date(2027, month, day, h, m)
const lunch = { id: 'a', title: 'Lunch', source: 'work', start: at(4, 13), end: at(4, 14), allDay: false, invitedBy: 'Ana' }
// One day of an event that repeats, as eachTime (userData.js) shows it
const dayOf = (e, day) => ({ ...e, id: `${e.id}@2027-01-${day}`, start: at(day, 13), end: at(day, 14), repeats: true })
const form = (e, patch = {}) => ({ title: e.title, source: e.source, start: e.start, end: e.end, allDay: e.allDay, location: e.location, ...(e.repeat ? { repeat: e.repeat } : {}), ...patch })

test('an event of her own: what the form says, and the rest as it was', () => {
  const next = changedEvent(lunch, lunch, form(lunch, { title: 'Lunch with Ana', start: at(5, 15), end: at(5, 16) }))
  assert.deepEqual({ ...next, location: undefined }, { ...lunch, title: 'Lunch with Ana', start: at(5, 15), end: at(5, 16), location: undefined })
})
test('one that repeats: every time changes, from its own first day', () => {
  const weekly = { ...lunch, repeat: 'weekly' } // Mondays, from January 4
  const shown = dayOf(weekly, 18)
  const later = changedEvent(weekly, shown, form(shown, { start: at(18, 9), end: at(18, 9, 30) }))
  assert.deepEqual([later.id, later.start, later.end], ['a', at(4, 9), at(4, 9, 30)])
  const tuesdays = changedEvent(weekly, shown, form(shown, { start: at(19, 13), end: at(19, 14) }))
  assert.deepEqual(tuesdays.start, at(5, 13))
  assert.ok(!('repeats' in later))
})
test('it stops repeating, or repeats in another way: from the day on screen', () => {
  const weekly = { ...lunch, repeat: 'weekly' }
  const shown = dayOf(weekly, 18)
  const once = changedEvent(weekly, shown, form(shown, { repeat: undefined }))
  assert.deepEqual([once.repeat, once.start], [undefined, at(18, 13)])
  assert.deepEqual(changedEvent(weekly, shown, form(shown, { repeat: 'daily' })).start, at(18, 13))
})
test('Google is sent only what changed', () => {
  assert.equal(googleChange(lunch, form(lunch)), null)
  assert.deepEqual(googleChange(lunch, form(lunch, { title: 'Brunch' })), { title: 'Brunch' })
  assert.deepEqual(googleChange({ ...lunch, location: 'Room 2' }, form(lunch, { source: 'board' })), { location: '', calendar: 'board' })
  assert.deepEqual(googleChange(lunch, form(lunch, { end: at(4, 15) })), { when: { date: '2027-01-04', endDate: '2027-01-04', allDay: false, start: '13:00', end: '15:00' } })
  assert.deepEqual(googleChange(lunch, form(lunch, { repeat: 'weekly' })), { repeat: 'weekly', when: { date: '2027-01-04', endDate: '2027-01-04', allDay: false, start: '13:00', end: '14:00' } })
  assert.deepEqual(googleChange(lunch, form(lunch, { allDay: true, start: at(4, 0), end: at(4, 0) })), { when: { date: '2027-01-04', endDate: '2027-01-04', allDay: true } })
})
test('one of several days, or past midnight, keeps its length', () => {
  assert.equal(spanOf({ allDay: true, start: at(4, 0), end: at(4, 0), days: 3 }), 2)
  assert.equal(spanOf({ allDay: false, start: at(4, 22), end: at(5, 2) }), 1)
  assert.equal(spanOf(undefined), 0)
  // renamed only: its days are not even mentioned
  const trip = { ...lunch, allDay: true, start: at(4, 0), end: at(4, 0), days: 3 }
  assert.deepEqual(googleChange(trip, form(trip, { title: 'Trip', end: at(6, 0) })), { title: 'Trip' })
})
test('the calendar copy of a reminder is changed with the reminder', () => {
  const reminders = [{ id: 'r', eventId: 'ev1' }, { id: 's' }]
  assert.deepEqual(['ev1', 'ev1_20270104T130000Z', 'ev12', 'a'].map((id) => isReminderCopy({ id }, reminders)), [true, true, false, false])
})
