import { describe, expect, it } from 'vitest'

import {
  formatUndoCountdown,
  undoDeadline,
  UNDO_SEND_SECONDS
} from '../src/renderer/src/inbox/undo-send'

describe('undo send (#225)', () => {
  it('schedules the release one grace window out', () => {
    expect(undoDeadline(1_000_000)).toBe(1_000_000 + UNDO_SEND_SECONDS * 1000)
  })

  it('counts down whole seconds, then stops pretending to know the future', () => {
    expect(formatUndoCountdown(9_900)).toBe('Sending in 10s…')
    expect(formatUndoCountdown(2_400)).toBe('Sending in 3s…')
    expect(formatUndoCountdown(1_000)).toBe('Sending…')
    expect(formatUndoCountdown(0)).toBe('Sending…')
    expect(formatUndoCountdown(-500)).toBe('Sending…')
  })
})
