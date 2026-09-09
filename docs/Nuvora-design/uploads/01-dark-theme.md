# Prompt 1 — Dark theme token set + dark mockups

## Goal

Design Nuvora's dark theme: a complete token mapping plus two key screens rendered
in dark, so the app (currently light-only) can ship a light/dark switch. This is
board issue #56 and the design system's own recorded open question — the desktop
mockup shows a moon toggle but no dark tokens exist.

## Deliverable

1. A **dark token table** mirroring the light tokens below — same token names,
   dark values, including `--surface-bg`, `--ink-900`, `--border-subtle`,
   `--action-primary` (blue), `--privacy-green`, `--ai-violet`, `--alert-red`,
   `--accent-orange`, hover/selected states, and the shadow tokens.
2. Two static HTML mockups in dark: **Inbox** (sidebar + mail list + reading pane)
   and **Calendar panel** (week view + event editor modal). Reuse the design
   system's component markup conventions.

## Constraints the dark theme must respect

- Calm, not "midnight gamer": the background steps down in gentle layers
  (window → surface → raised card), never true black unless that is a deliberate
  token decision you justify.
- Text stays graphite-family, not `#fff` on black; muted text must still pass
  ~4.5:1 contrast on its background.
- The semantic accent rule is stricter in dark than in light: blue for actions,
  green for privacy/success, violet **only** on AI labels, red **only** for
  destructive/alert, orange for attachments. Saturation may need a small lift to
  survive dark backgrounds — adjust values, never add new hues.
- 1px borders replace shadows in light; decide (and show) whether dark keeps
  borders, adds slightly elevated surfaces, or both.
- Selected/hover states and the unread badge must read at a glance.
- Provide the theme toggle affordance (the mockup's moon icon) in the sidebar
  footer, next to Settings.

## Acceptance checklist

- [ ] Every light token has a dark counterpart; no hardcoded hexes in the mockups.
- [ ] Body text and muted text pass WCAG AA contrast on every surface used.
- [ ] Accent-color-per-region rule holds in both mockups.
- [ ] The calendar and inbox mockups look unmistakably like the same product as
      the light DS screens (same layout, spacing, radii, type).
- [ ] A short table documents any token whose value needed a rationale note.
