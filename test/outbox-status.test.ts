import { describe, expect, it } from 'vitest'
import { outboxStatus } from '../src/renderer/src/inbox/outbox-status'

// Pure roll-up behind the OutboxStatus pill (#31): the component is untested glue (no DOM under
// Vitest), so the state/label/priority choice is tested here.

describe('outboxStatus', () => {
  it('hides on an empty, healthy queue', () => {
    expect(outboxStatus({ queued: 0, sending: 0, failed: 0 })).toBeNull()
  })

  it('shows a queued count while mail waits', () => {
    expect(outboxStatus({ queued: 2, sending: 0, failed: 0 })).toEqual({
      state: 'queued',
      label: '2 queued'
    })
  })

  it('shows a sending state while a message goes out', () => {
    expect(outboxStatus({ queued: 0, sending: 1, failed: 0 })).toEqual({
      state: 'sending',
      label: 'Sending…'
    })
  })

  it('shows a failure count that needs attention', () => {
    expect(outboxStatus({ queued: 0, sending: 0, failed: 1 })).toEqual({
      state: 'error',
      label: '1 failed to send'
    })
  })

  it('ranks by urgency: error over sending over queued', () => {
    expect(outboxStatus({ queued: 3, sending: 1, failed: 2 })?.state).toBe('error')
    expect(outboxStatus({ queued: 3, sending: 1, failed: 0 })?.state).toBe('sending')
  })
})
