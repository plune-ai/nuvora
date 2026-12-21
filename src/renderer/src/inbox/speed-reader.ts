/**
 * RSVP speed reading (#55): the pure core of the Speed Reader.
 *
 * Text preparation — strip quoted replies (`>` lines and the classic "On <date> X
 * wrote:" lead-ins), signature blocks (`-- `), and collapse whitespace — then chunk
 * into the words a RSVP display flashes one at a time. Long words and punctuation
 * get extra display time: a period holds the beat, a long token needs the eyes longer.
 *
 * Pure functions, unit-tested; the component (`SpeedReader.tsx`) only wires a timer.
 */

/** A token for the display: the word plus how many base ticks it should hold. */
export interface SpeedWord {
  word: string
  /** Multiplier over the base interval (1 = normal word, >1 = needs a longer beat). */
  weight: number
}

/**
 * Strip the parts of an email body that shouldn't be speed-read: quoted replies,
 * "On … wrote:" lead-ins, signature blocks, quoted headers.
 */
export function stripEmailNoise(text: string): string {
  const lines = text.split(/\r?\n/)
  const out: string[] = []
  for (const line of lines) {
    const t = line.trim()
    if (t.startsWith('>')) continue // quoted reply
    if (/^-----original message-----$/i.test(t)) continue // quoted header block
    if (/^on .+wrote:$/i.test(t)) continue // quote lead-in
    if (/^from:\s|^to:\s|^subject:\s|^sent from my/i.test(t)) continue // quoted headers / sigs
    if (t === '--') break // signature delimiter: everything below is the signature
    out.push(line)
  }
  return out
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** Words that carry a sentence end get a pause; long words get a longer beat. */
function weightOf(word: string): number {
  let weight = 1
  if (word.length > 9) weight += 1 // long token: eyes need longer
  if (word.length > 14) weight += 1
  if (/[.!?;:]$/.test(word)) weight += 1.5 // sentence boundary: let it land
  return weight
}

/**
 * Prepare a body for RSVP reading: strip noise, split into words, keep paragraph
 * breaks as an explicit pause token (rendered as a beat of silence between blocks).
 */
export function buildSpeedWords(text: string): SpeedWord[] {
  const cleaned = stripEmailNoise(text)
  if (!cleaned) return []
  const words: SpeedWord[] = []
  const paragraphs = cleaned.split(/\n\s*\n/)
  for (const [i, paragraph] of paragraphs.entries()) {
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      words.push({ word, weight: weightOf(word) })
    }
    if (i < paragraphs.length - 1) words.push({ word: '¶', weight: 4 }) // paragraph beat
  }
  return words
}

/** The display interval for one word, given the words-per-minute setting. */
export function intervalFor(word: SpeedWord, wpm: number): number {
  const base = 60_000 / Math.max(100, Math.min(1000, wpm))
  return Math.round(base * word.weight)
}

/** Progress as 0–1 across the word list. */
export function progressOf(index: number, total: number): number {
  if (total === 0) return 1
  return Math.min(1, Math.max(0, index / total))
}
