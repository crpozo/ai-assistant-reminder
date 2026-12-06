// Mock events from several connected calendars, generated relative to the
// current week so the calendar always has content. Replace with real
// Google / Outlook / iCloud integrations later.
import { addDays, startOfWeek } from '../lib/date.js'

export const calendarSources = [
  { id: 'work', name: 'Work', provider: 'Google Calendar', account: 'ceo@company.com', color: 'sky' },
  { id: 'board', name: 'Board & Investors', provider: 'Outlook', account: 'board@company.com', color: 'rose' },
  { id: 'personal', name: 'Personal', provider: 'iCloud', account: 'personal@icloud.com', color: 'emerald' },
  { id: 'travel', name: 'Travel', provider: 'TripIt', account: 'trips@tripit.com', color: 'amber' },
]

export const availableProviders = ['Google Calendar', 'Microsoft Outlook', 'Apple iCloud', 'Zoho Calendar', 'CalDAV']

const base = startOfWeek(new Date())
let seq = 0

function ev(day, title, source, [sh, sm], [eh, em], extra = {}) {
  const d = addDays(base, day)
  return {
    id: `ev-${++seq}`,
    title,
    source,
    start: new Date(d.getFullYear(), d.getMonth(), d.getDate(), sh, sm),
    end: new Date(d.getFullYear(), d.getMonth(), d.getDate(), eh, em),
    allDay: false,
    ...extra,
  }
}

function allDay(day, title, source, extra = {}) {
  const d = addDays(base, day)
  return { id: `ev-${++seq}`, title, source, start: d, end: d, allDay: true, ...extra }
}

const people = {
  cfo: 'Elena Park',
  coo: 'Marcus Webb',
  sales: 'Priya Nair',
  product: 'Tom Alvarez',
  board: 'Helen Ortiz',
  investor: 'David Chen',
}

function build() {
  const events = []

  // Recurring leadership standup, weekdays, two weeks back to five weeks ahead
  for (let w = -2; w <= 5; w++) {
    for (let d = 0; d < 5; d++) {
      events.push(
        ev(w * 7 + d, 'Leadership standup', 'work', [9, 0], [9, 30], {
          location: 'Google Meet',
          meetingUrl: '#',
          attendees: [people.coo, people.cfo, people.product],
          recurring: 'Every weekday',
        })
      )
    }
  }

  events.push(
    // This week
    ev(0, 'Board prep sync', 'board', [11, 0], [12, 0], { location: 'Teams', meetingUrl: '#', attendees: [people.board, people.cfo] }),
    ev(0, 'Product roadmap review', 'work', [14, 0], [15, 30], { location: 'HQ · Room Atlas', attendees: [people.product, people.coo] }),
    ev(0, 'Kids soccer game', 'personal', [18, 30], [20, 0], { location: 'Riverside Park' }),

    ev(1, 'Personal training', 'personal', [7, 0], [8, 0], { location: 'City Gym' }),
    ev(1, 'Investor call · Andes Capital', 'board', [10, 0], [11, 0], { location: 'Zoom', meetingUrl: '#', attendees: [people.investor, people.cfo] }),
    ev(1, 'Lunch with the CFO', 'work', [12, 30], [13, 30], { location: 'Downtown bistro', attendees: [people.cfo] }),
    ev(1, '1:1 with COO', 'work', [16, 0], [16, 45], { location: 'Office', attendees: [people.coo] }),

    ev(2, 'Quarterly business review', 'work', [11, 0], [12, 30], { location: 'HQ · Boardroom', attendees: [people.coo, people.cfo, people.sales] }),
    ev(2, 'Pipeline deep dive', 'work', [11, 30], [12, 15], { location: 'Google Meet', meetingUrl: '#', attendees: [people.sales] }),
    ev(2, 'Press release sign-off', 'work', [15, 0], [15, 30], { attendees: [people.product] }),
    ev(2, 'Dinner with Helen', 'personal', [19, 30], [21, 0], { location: 'Osteria Nova' }),

    ev(3, 'Customer visit · Northwind', 'work', [10, 0], [11, 30], { location: 'Northwind HQ', attendees: [people.sales] }),
    ev(3, 'Compensation committee', 'board', [14, 0], [15, 0], { location: 'Teams', meetingUrl: '#', attendees: [people.board] }),
    ev(3, 'Flight to Miami · AA 1043', 'travel', [17, 30], [20, 15], { location: 'Terminal 2 · Gate B12' }),

    allDay(4, 'Fintech Leaders Summit', 'travel', { location: 'Miami Convention Center' }),
    ev(4, 'Keynote rehearsal', 'work', [8, 30], [9, 30], { location: 'Hotel lobby' }),
    ev(4, 'Keynote · The future of finance ops', 'travel', [11, 0], [12, 0], { location: 'Main stage' }),
    ev(4, 'Partner dinner', 'board', [19, 0], [21, 0], { location: 'Ocean Grill', attendees: [people.investor] }),

    allDay(5, 'Fintech Leaders Summit', 'travel', { location: 'Miami Convention Center' }),
    ev(5, 'Flight home · AA 2210', 'travel', [15, 0], [18, 0], { location: 'MIA · Gate D4' }),
    ev(6, 'Family brunch', 'personal', [10, 30], [12, 0], { location: 'Home' }),
    ev(6, 'Weekly planning', 'work', [17, 0], [17, 45], { attendees: [] }),

    // Past and upcoming weeks (for the month view)
    ev(-6, 'Hiring panel · VP Engineering', 'work', [13, 0], [14, 30], { attendees: [people.coo] }),
    ev(-4, 'Board meeting', 'board', [9, 30], [13, 0], { location: 'HQ · Boardroom', attendees: [people.board] }),
    ev(-2, 'Dentist', 'personal', [8, 0], [9, 0]),
    ev(8, 'Budget review FY27', 'work', [10, 0], [11, 30], { attendees: [people.cfo] }),
    ev(9, 'Series B data room review', 'board', [15, 0], [16, 30], { attendees: [people.investor, people.cfo] }),
    allDay(11, 'Company offsite', 'work', { location: 'Lakeside Lodge' }),
    allDay(12, 'Company offsite', 'work', { location: 'Lakeside Lodge' }),
    ev(15, 'Anniversary dinner', 'personal', [20, 0], [22, 0]),
    ev(17, 'Flight to New York · DL 482', 'travel', [7, 15], [10, 30]),
    ev(18, 'Analyst day', 'board', [9, 0], [12, 0], { location: 'NYSE' }),
    ev(22, 'All-hands', 'work', [16, 0], [17, 0], { location: 'HQ · Auditorium' }),
    ev(24, 'Quarterly board meeting', 'board', [9, 30], [13, 0], { location: 'HQ · Boardroom' }),
    ev(26, 'School recital', 'personal', [18, 0], [19, 30])
  )

  return events.sort((a, b) => a.start - b.start)
}

export const calendarEvents = build()
