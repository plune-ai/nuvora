# Prompt 3 — Invitation card & RSVP in the reading pane

## Goal

Design the invitation experience for `.ics` attachments inside an open message:
the invitation card, its three RSVP buttons, and the states around answering.
This UI exists in code (issue #50) but was never designed.

## Deliverable

Static HTML mockups of a **reading pane** (message header, body excerpt, then the
attachment area) showing the card in five states:

1. **Not answered** — invitation card with title, time range, location, organizer;
   buttons Accept / Maybe / Decline.
2. **Answered** — the same card after replying ("On the calendar — you replied
   'Going'.") with the accepted state visibly active; buttons remain to change
   the answer.
3. **Not addressed to you** — a plain event (no attendees or you organize it):
   one "Add to calendar" button instead of RSVP; after adding, it reads
   "Added ✓" (disabled).
4. **Attached-file row** — the `.ics` file remains an ordinary downloadable
   attachment row below the card; show both together.
5. **Already on the calendar** (re-opened invitation) — the answered state without
   re-import ambiguity.

## Behavior facts the design must reflect (already built)

- Opening a message never writes to the calendar — only a button press imports;
  the design must not imply auto-import (no progress/spinner on render).
- Answering queues a reply to the organizer — one calm line of reassurance is
  welcome ("A reply will be sent to <organizer>."), not a modal confirm.
- The card sits between the message body and the file list; it must not compete
  with the email body for attention.

## Style requirements (DS)

- Card: 16px radius, 1px `#EBEEF2` border, off-white surface, generous padding;
  a calendar glyph (Lucide `calendar`, not emoji).
- RSVP buttons: three equal quiet buttons; the **active answer** gets the blue
  action treatment; Decline is not red — red is alerts-only, and declining a
  meeting is a normal outcome, not an alarm.
- Sentence case copy, no exclamation marks, no emoji.

## Acceptance checklist

- [ ] All five states shown, clearly labelled in the mock.
- [ ] Active answer is identifiable without color alone (check mark/glyph).
- [ ] Decline reads as a calm choice (not destructive red).
- [ ] The organizer-reply reassurance line is present in the answered state.
- [ ] The card hierarchy is below the message body, above attachments.
