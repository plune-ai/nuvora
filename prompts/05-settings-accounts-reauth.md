# Prompt 5 — Accounts settings & the expired-grant reconnect state

## Goal

Design the accounts surface: where a user sees their connected accounts, their
connection health, and what an **expired Google grant** looks like and how it
recovers. The product recently gained a working reconnect (sidebar "Add account…"
→ re-run OAuth refreshes a known account in place), but the _state_ of "your
sign-in expired" has no designed home yet — today it appears as an error line in
whatever the user was doing.

## Deliverable

1. **Accounts panel** (modal or dedicated view, matching the DS Settings pattern):
   one row per account — provider glyph, email, account type (OAuth / password),
   sync state — with per-row actions (Reconnect where applicable).
2. **Expired-grant state** — one row flagged: calm amber-or-neutral attention
   (red is alerts-only and this is not an emergency), one-line explanation
   ("Google sign-in expired — reconnect to keep this account syncing."), and a
   primary **Reconnect** button that opens the OAuth flow.
3. **An error surfaced in context** — the composer's send/save-draft error line
   restyled to the same human sentence with a "Reconnect…" link, so the failure
   and the fix are one hop apart.
4. A small **empty/healthy state** for the panel ("All accounts are connected.")

## Behavior facts the design must reflect (already built)

- Reconnect re-runs the provider's OAuth flow for the same email and replaces the
  stored credential — no data loss, nothing to re-enter.
- The account keeps syncing until its token dies; after reconnect, sync resumes
  automatically. The design may promise exactly that, in one sentence.
- Multiple accounts are normal (the product's whole point); the panel must handle
  one healthy + one expired gracefully.

## Style requirements (DS)

- Settings patterns follow the DS desktop kit's Settings screen (Accounts panel).
- Rows: 16px radius cards or list rows with 1px borders; provider glyphs via
  Lucide; Inter 13–14px; sentence case.
- The expired state must stay calm: informative, actionable, not alarming —
  measured red/amber use, no warnings-with-exclamation-marks.

## Acceptance checklist

- [ ] Healthy, expired, and mixed-states all shown.
- [ ] Reconnect is one primary action, one hop from where the error appears.
- [ ] The composer error line and the panel row tell the same story in the same
      words (consistency of the message).
- [ ] No red-alert styling on the expired state; copy stays in the DS voice.
