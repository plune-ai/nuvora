# Nuvora design task prompts

These prompts describe the design work Nuvora needs next, written against the
**Nuvora Design System** (`AI-documents/nuvora/Nuvora Design System`) as the single
source of truth. Each file is self-contained: feed it (plus the design system
folder) to a designer or a design-capable AI and you get a usable mock.

## How to use

1. Attach the design system folder (or at least `tokens/`, `readme.md` and the
   referenced source mockup) alongside the prompt.
2. The prompt's **Deliverable** section says what to produce — usually static HTML
   mockups viewable in a browser, matching the DS ui-kit conventions.
3. The **Acceptance** checklist is what "done" means — review against it.

## Index

| #   | Prompt                                                               | Why                                                                                                                            |
| --- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| 1   | [`01-dark-theme.md`](./01-dark-theme.md)                             | The app has one light theme; the DS has no dark tokens (its own open question) — #56 on the board                              |
| 2   | [`02-calendar-panel.md`](./02-calendar-panel.md)                     | The calendar (day/week/month + editor) shipped in code (#50) but was never designed — the DS marks calendar "drawn, not built" |
| 3   | [`03-invite-card-rsvp.md`](./03-invite-card-rsvp.md)                 | The invitation card + RSVP buttons in the reading pane are new UI with no designed form                                        |
| 4   | [`04-onboarding-first-run.md`](./04-onboarding-first-run.md)         | Align the real onboarding (provider picker, forms) with the DS "First run" kit                                                 |
| 5   | [`05-settings-accounts-reauth.md`](./05-settings-accounts-reauth.md) | An account with an expired Google grant needs a designed reconnect state                                                       |

## Hard rules every prompt assumes (from the DS)

- Calm over powerful: nothing shouts. Sentence case everywhere. No emoji in copy
  (one ✨ glyph only ever marks AI features).
- Inter (400/500/600/700); headlines bold with -0.02em tracking; body 13–14px.
- Off-white `#F4F6FA` background, graphite `#0B141C` text — never pure black/white.
- **Blue `#275EE4`** = productivity/action. **Green `#07A968`** = privacy/trust.
  **Violet `#7C5CFC`** = AI features only. **Red `#FF353D`** = alerts only.
  **Orange `#FE8226`** = attachments/priority accents. Max one saturated accent per
  screen region.
- 4px spacing grid; cards 16–20px radius, 1px `#EBEEF2` borders instead of shadows;
  pill (999px) primary CTAs; 10px toolbar buttons; 8px chips.
- No gradients, no photography, no frosted glass. Icons: Lucide thin-stroke line
  icons, never emoji glyphs.
- Motion: 120–180ms ease only, no bounce, no scale.
