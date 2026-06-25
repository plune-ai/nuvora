import { describe, it, expect } from 'vitest'

// ponytail: wiring smoke test — proves the test runner + gate work.
// Real suites land with real logic (PKCE, threading, sync-diffs, ...).
describe('smoke', () => {
  it('runs the test runner', () => {
    expect(1 + 1).toBe(2)
  })
})
