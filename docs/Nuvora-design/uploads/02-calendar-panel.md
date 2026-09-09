# Prompt 2 — Calendar panel: day / week / month + event editor

## Goal

Design the calendar that already exists in the product (issue #50) so it looks
like Nuvora instead of "a grid someone coded". The design system marks the
calendar "drawn, not built" — you are closing that gap. There are no designed
reference screens; derive the look from the DS and the desktop mockup's right
rail, and keep it unmistakably calm.

## Deliverable

Three static HTML mockups sharing one header:

1. **Week view** (default) — seven day columns, each listing that day's events as
   compact cards ordered by time.
2. **Month view** — a 6×7 grid; cells show up to three event chips then "+N more";
   leading/trailing days are dimmed; today is marked.
3. **Day view** — a single column of event rows (time block, title, location).

Plus the **event editor modal** (create + edit states): title, account, all-day
toggle, date, from/to times, reminder select (None / At start / 5 / 15 / 30 min /
1 hour before), location, notes.

## Functional facts the design must reflect (already built)

- Header: view switcher (Day/Week/Month) · range label · ‹ Today › navigation ·
  "New event" primary button · close ✕.
- Two event sources merge in the views: **local events** (editable) and a Google
  account's **read-only** events. Google events need a subtle visual marker and
  are not clickable into the editor.
- Event states: normal, past (dimmed), cancelled (struck through), all-day.
- Reminders exist ("At start", "5 minutes before", …) — surface them in the editor
  and optionally as a small bell marker on event cards.
- The panel replaces the app's main pane (roughly 900×600 of usable space) —
  design for that, plus a narrow-sidebar variant note.

## Style requirements (DS)

- 4px grid; cards 16px radius with 1px `#EBEEF2` borders (no shadows); pill
  "New event" CTA in blue `#275EE4`; view switcher as a segmented control with a
  10px radius; Inter 13–14px body, semibold titles.
- Events use neutral surfaces with a **single accent edge or dot** — blue for
  local events. Do not rainbow-code event categories (no source shows it).
- Month cells must stay calm at a glance: max three chips, muted overflow count.

## Acceptance checklist

- [ ] All four deliverables share one visual system and the DS tokens.
- [ ] Local vs Google is distinguishable without color alone (marker/label).
- [ ] Past/cancelled/all-day states are each visible in the mockups.
- [ ] The editor shows every field listed above, in sentence case, with the
      reminder select present.
- [ ] Empty states are designed ("Nothing scheduled this day." — calm, short).
