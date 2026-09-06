# 0005 — Embedded web apps in isolated, persistent, default-deny partitions

**Status:** Accepted · **Details:** architecture.md → Integrations

## Context

Embedding Slack/Telegram/etc. beside the mail is the "workspace" promise — but a
third-party page must never see the mail session, each other, or the app's API.

## Decision

Third-party web apps run in `WebContentsView` with **one persistent session
partition per integration** (`persist:integration-<slug>`), `sandbox` +
`contextIsolation` + **no preload at all**, permissions **default-deny** against
a short host allow-list (camera/microphone absent entirely), `https:` enforced
at embed and at navigation, and `window.open` sent to the OS browser. Lifecycle
is lazy-load, keep-on-hide, LRU-unload past three live views. The catalog is a
table seeded idempotently; built-ins that hurt more than they help get removed
(the embedded Google Calendar was: signed-out, it traps users in Google's
sign-in/onboarding inside the pane — #222).

## Consequences

- A login survives restarts; cookies never cross apps or the mail session.
- The isolation is also the boundary for features: the unread badge can only ride
  the page's **tab title** (no preload inside to invent richer channels).
- Native views layer above all renderer content — a lesson recorded as state
  rules (#219): modals suppress panels, and switching mail scope closes them.
- A user-added URL is opt-in trust; built-ins are curated.
