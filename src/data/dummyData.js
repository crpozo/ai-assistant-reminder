// Mock data for the MVP. Replace with real integrations later.

export const suggestions = ['Brief me on today', 'Move the 3 PM call', 'Draft investor update']

export const stats = [
  {
    id: 'meetings',
    label: 'Meetings today',
    icon: 'calendar',
    value: '5',
    highlight: { text: 'Next in 30m', tone: 'cyan' },
    footer: { text: 'Board prep sync', badge: 'Confirmed' },
  },
  {
    id: 'tasks',
    label: 'Open tasks',
    icon: 'clipboard',
    value: '9',
    highlight: { text: '3 high priority', tone: 'rose' },
    footer: { text: '4 done today', progress: 0.45 },
  },
  {
    id: 'inbound',
    label: 'Urgent inbound',
    icon: 'mail',
    value: '4',
    highlight: { text: 'Need approval', tone: 'slate' },
    footer: { text: 'Legal review', badge: 'Pending' },
  },
  {
    id: 'focus',
    label: 'Focus window',
    icon: 'clock',
    value: '2',
    unit: 'h',
    highlight: { text: 'Protected', tone: 'cyan' },
    footer: { text: '10 AM – 12 PM', note: 'Do not disturb' },
  },
]

export const taskFilters = ['All', 'Urgent', 'Finance', 'Strategy']

export const tasks = [
  { id: 1, title: 'Finalize FY27 operating budget', area: 'Finance', priority: 'high', due: 'Today' },
  { id: 2, title: 'Approve vendor consolidation plan', area: 'Operations', priority: 'high', due: 'Today' },
  { id: 3, title: 'Draft quarterly letter to shareholders', area: 'Strategy', priority: 'medium', due: 'Wed' },
  { id: 4, title: 'Review pricing model for enterprise tier', area: 'Finance', priority: 'medium', due: 'Thu' },
  { id: 5, title: 'Mentoring session with the new COO', area: 'People', priority: 'low', due: 'Fri' },
  { id: 6, title: 'Evaluate acquisition shortlist', area: 'Strategy', priority: 'high', due: 'Mon' },
]

export const reminders = [
  {
    id: 1,
    time: '10:30 AM',
    title: 'Partner sync with Andes Capital',
    detail: 'Google Meet · Agenda shared',
    status: { text: 'Live soon', tone: 'cyan' },
    actions: [
      { label: 'Join call', primary: true },
      { label: 'Open agenda' },
    ],
  },
  {
    id: 2,
    time: '12:45 PM',
    title: 'Lunch with Head of Sales',
    detail: 'Downtown bistro · Booked for 2',
    note: 'Topic · Q1 pipeline review',
  },
  {
    id: 3,
    time: '3:00 PM',
    title: 'Approve press release',
    detail: 'Awaiting your sign-off',
    status: { text: 'Action required', tone: 'rose' },
    link: 'Review draft',
  },
  {
    id: 4,
    time: '7:15 PM',
    title: 'Flight to Miami',
    detail: 'Gate B12 · Car pickup at 5:30 PM',
    note: 'Boarding pass in Wallet',
  },
]
