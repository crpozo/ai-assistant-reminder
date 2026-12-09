// Speech recognition can't spell names it never heard ("Helixona" comes out as "Elixona", "Eixona" or
// "Helix Sona"). Words that sound like one of her names are replaced by the name as she writes it.

// Roughly how a word sounds in Spanish or English: no accents, silent h, no doubled letters, b/v, c/k/q, s/z…
export function soundKey(word) {
  return word
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-zñ]/g, '')
    .replace(/ph/g, 'f')
    .replace(/(?<!c)h/g, '')
    .replace(/qu|c(?=[aou])|ck|q/g, 'k')
    .replace(/c(?=[ei])|z/g, 's')
    .replace(/ll|y/g, 'i')
    .replace(/v/g, 'b')
    .replace(/(.)\1+/g, '$1')
}

function distance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0]
    row[0] = i
    for (let j = 1; j <= b.length; j++) {
      const keep = row[j]
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1))
      prev = keep
    }
  }
  return row[b.length]
}

// Everyday words are never names, however close they sound
const COMMON = new Set(
  `el la los las un una uno de del que y en con por para es esta este eso esa hoy ayer mañana tarde noche hora horas
  dia lunes martes miercoles jueves viernes sabado domingo reunion llamada llamar correo tarea recordatorio agenda
  agendar recuerdame avisame ahora luego despues antes siempre nunca todo nada algo bien mal gracias favor
  the a an and or to of in on at for with from by is are was be it this that today tomorrow tonight morning
  evening meeting call email task reminder remind schedule add delete cancel move next last week month year
  monday tuesday wednesday thursday friday saturday sunday hour minute please thanks okay yes no`.split(/\s+/)
)

const close = (heard, name) => {
  // Short names ("Ana") only when heard exactly: too many everyday words are one letter away
  if (heard.length < 3 || name.length < 4) return false
  const d = distance(heard, name)
  const longest = Math.max(heard.length, name.length)
  // Up to five letters: one letter off, at the start only if it was dropped ("Xeta" for "Exeta")
  if (longest <= 5) return d <= 1 && (heard[0] === name[0] || heard === name.slice(1) || name === heard.slice(1))
  return d / longest <= 0.3
}

/** The text with misheard names replaced by her spelling. Tries single words and two words heard as one name. */
export function fixNames(text, names = []) {
  const known = names.map((n) => ({ name: n, key: soundKey(n), words: n.trim().split(/\s+/).length })).filter((n) => n.key.length >= 3)
  if (!known.length || !text) return text
  const parts = text.split(/(\s+)/) // words and the spaces between them
  const word = (i) => parts[i]?.match(/^([^\p{L}]*)([\p{L}'-]+)([^\p{L}]*)$/u)
  const out = []
  for (let i = 0; i < parts.length; i++) {
    const m = word(i)
    if (!m || COMMON.has(soundKey(m[2])) || COMMON.has(m[2].toLowerCase())) {
      out.push(parts[i])
      continue
    }
    // Two words that together sound like one name ("Helix Sona"), then the word alone
    const next = word(i + 2)
    const pair = next && !m[3] && !COMMON.has(next[2].toLowerCase()) ? soundKey(m[2] + next[2]) : ''
    const single = soundKey(m[2])
    const byPair = pair && known.find((n) => n.words === 1 && close(pair, n.key) && !close(single, n.key))
    if (byPair) {
      out.push(`${m[1]}${byPair.name}${next[3]}`)
      i += 2
      continue
    }
    const hit = known.find((n) => n.words === 1 && close(single, n.key))
    out.push(hit && m[2] !== hit.name ? `${m[1]}${hit.name}${m[3]}` : parts[i])
  }
  let fixed = out.join('')
  // Names of several words ("Grupo Ñandú"): match the same number of words in a row
  for (const n of known.filter((k) => k.words > 1)) {
    const words = fixed.split(/\s+/)
    for (let i = 0; i + n.words <= words.length; i++) {
      const chunk = words.slice(i, i + n.words)
      const tail = chunk[chunk.length - 1].match(/[^\p{L}]*$/u)[0]
      if (close(soundKey(chunk.join('')), n.key) && chunk.join(' ').replace(/[^\p{L}\s]/gu, '') !== n.name) {
        fixed = [...words.slice(0, i), n.name + tail, ...words.slice(i + n.words)].join(' ')
        break
      }
    }
  }
  return fixed
}
