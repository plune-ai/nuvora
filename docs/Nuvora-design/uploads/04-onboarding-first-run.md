# Prompt 4 — First-run onboarding, aligned with the DS kit

## Goal

Redesign the real onboarding screens so they match the design system's "First run"
kit (welcome → account → privacy → import progress → lane setup) instead of the
current plain functional forms. The real app has: a provider-first picker, a
manual IMAP/SMTP form with server fields and a connection test, an OAuth success
state, and (from a modal) the same wizard reused as "Add account…".

## Deliverable

Static HTML mockups:

1. **Provider picker** — Google, Microsoft, Other/Import. Calm rows with Lucide
   glyphs; disabled "coming soon" rows for Yahoo/Exchange are allowed but must
   read as designed, not broken.
2. **Manual account form** — email, display name, username, password, IMAP host/
   port/secure, SMTP host/port/secure; autoconfigured values pre-filled with an
   editable affordance; a per-server connection-test result (imap/smtp, success
   or a specific reason, shown as data — never a browser alert).
3. **OAuth success** — "✓ Added <email>." with what happens next (Nuvora starts
   syncing this account) and a quiet "Add another account" action. This same
   screen doubles as the **reconnect confirmation** when the wizard was opened
   for an account whose Google sign-in had expired.
4. **Privacy reassurance tile** — the recurring "Your data stays on your device"
   Callout component, placed where it belongs in the flow.

## Style requirements (DS)

- Follow the DS "First run" kit structure and the Callout component; the DS's
  onboarding is the reference for pacing (five calm steps, generous whitespace).
- Sentence case, short sentences, "you/your" voice. No superlatives, no hype.
- Errors (bad password, unreachable host) are **data with a place in the layout** —
  inline, specific, next to the field they belong to; red `#FF353D` is allowed
  here as the alert color but the surrounding copy stays calm.
- Blue primary buttons as pills; the OAuth entry points are buttons, not banners.

## Acceptance checklist

- [ ] Four deliverables, one consistent system, DS tokens only.
- [ ] The manual form shows autoconfig pre-fill + editable override affordance.
- [ ] Per-server test results shown inline for IMAP and SMTP separately.
- [ ] The OAuth success screen doubles as reconnect confirmation (labelled).
- [ ] The privacy Callout appears exactly once, where it reassures most.
