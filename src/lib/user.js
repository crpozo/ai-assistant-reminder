// Helpers to derive display info from the signed-in user's email.

const capitalize = (s) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase()

function nameParts(email = '') {
  return email
    .split('@')[0]
    .split(/[._\-+]+/)
    .filter((p) => /[a-z]/i.test(p))
}

export function firstName(email) {
  const [first] = nameParts(email)
  return first ? capitalize(first.replace(/\d+/g, '')) : ''
}

export function initials(email) {
  const parts = nameParts(email)
  if (!parts.length) return '?'
  const letters = parts.length > 1 ? parts[0][0] + parts[1][0] : parts[0].slice(0, 2)
  return letters.toUpperCase()
}

export function greeting(date = new Date()) {
  const h = date.getHours()
  if (h < 12) return 'Good morning'
  if (h < 18) return 'Good afternoon'
  return 'Good evening'
}
