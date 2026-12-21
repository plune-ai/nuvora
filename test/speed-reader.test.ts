import { describe, expect, it } from 'vitest'

import {
  buildSpeedWords,
  intervalFor,
  progressOf,
  stripEmailNoise
} from '../src/renderer/src/inbox/speed-reader'

// The Speed Reader's pure core (#55): noise stripping, RSVP chunking with beat
// weights, and pacing math. The component only wires a timer to these.

describe('stripEmailNoise (#55)', () => {
  it('drops quoted replies, quote lead-ins and signature blocks', () => {
    const text = [
      'Real answer here.',
      '',
      'On Mon, Sep 10, 2026 Alice wrote:',
      '> earlier point one',
      '> earlier point two',
      '',
      '--',
      'Bob Signature',
      'Sent from my iPhone'
    ].join('\n')
    expect(stripEmailNoise(text)).toBe('Real answer here.')
  })

  it('drops "-----Original Message-----" headers and collapses blank runs', () => {
    const text = [
      'First paragraph.',
      '',
      '-----Original Message-----',
      'From: x',
      'To: y',
      '',
      '',
      '',
      'Second paragraph.'
    ].join('\n')
    const result = stripEmailNoise(text)
    expect(result).toBe('First paragraph.\n\nSecond paragraph.')
  })

  it('returns empty for a body that is all quote', () => {
    expect(stripEmailNoise('> only a quote\n> nothing else')).toBe('')
  })
})

describe('buildSpeedWords (#55)', () => {
  it('splits words in order, weighting long words and sentence ends', () => {
    const words = buildSpeedWords('Short text. A considerably longer word follows!')
    expect(words.map((w) => w.word)).toEqual([
      'Short',
      'text.',
      'A',
      'considerably',
      'longer',
      'word',
      'follows!'
    ])
    const byWord = new Map(words.map((w) => [w.word, w.weight]))
    expect(byWord.get('Short')).toBe(1)
    expect(byWord.get('considerably')).toBeGreaterThan(1) // 12 chars
    expect(byWord.get('follows!')).toBeGreaterThan(1) // sentence end
  })

  it('inserts a paragraph beat between paragraphs', () => {
    const words = buildSpeedWords('First bit.\n\nSecond bit.')
    const beats = words.filter((w) => w.word === '¶')
    expect(beats).toHaveLength(1)
    expect(beats[0].weight).toBeGreaterThan(2) // a longer silence than a sentence end
  })

  it('returns nothing for a body that is all noise', () => {
    expect(buildSpeedWords('> quoted only')).toEqual([])
  })
})

describe('pacing (#55)', () => {
  it('scales the interval by weight and clamps wpm to a sane range', () => {
    const normal: { word: string; weight: number } = { word: 'hi', weight: 1 }
    const slow: { word: string; weight: number } = { word: 'stop.', weight: 2.5 }

    expect(intervalFor(normal, 400)).toBe(150) // 60000/400
    expect(intervalFor(slow, 400)).toBe(Math.round(150 * 2.5))
    // wpm clamps to 100..1000 — a bad slider value can't make it instant or eternal.
    expect(intervalFor(normal, 5)).toBe(600)
    expect(intervalFor(normal, 99999)).toBe(60)
  })

  it('reports progress across the list', () => {
    expect(progressOf(0, 10)).toBe(0)
    expect(progressOf(5, 10)).toBe(0.5)
    expect(progressOf(10, 10)).toBe(1)
    expect(progressOf(3, 0)).toBe(1) // empty body: already done
  })
})
