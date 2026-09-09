# Nuvora Design System

Nuvora is a concept for a free, privacy-first, multi-account email workspace — "email without noise." Three surfaces: a desktop email client (the primary product), a lightweight mobile companion app, and a marketing website. The product doesn't exist in code yet; this design system is built directly from the founder's concept deck and mockups, treated as source of truth.

**One-liner:** Email without noise. All your accounts, calendar, and replies in one calm workspace.

## Sources

No codebase or Figma file was attached — only a concept folder of markdown and PNG mockups (mounted locally at `design/`):

- `design/nuvora_project_concept.md` — full positioning doc: problem, brand concept, site/app structure, MVP scope, tone of voice, legal notes
- `design/README.md` — file index and concept-vs-built status (note: calendar and mobile app are *drawn, not built* — see the source doc)
- `design/concept_01_website_landing_nuvora.png`, `сучасна_лендинг_сторінка_nuvora.png` — landing page concepts
- `design/concept_03_desktop_app_focus_center.png`, `сучасний_інтерфейс_робочої_пошти.png` — desktop app concepts
- `design/concept_04_mobile_companion.png`, `маркетингова_презентація_додатку_nuvora.png` — mobile companion concepts
- `design/mail_client_design_sketches_board.png` — the sketch board that fixed the actual color palette and Inter typography used here

Copies of all seven images are kept at `assets/source-concepts/` for reference.

**Important caveat:** because there's no real product, this design system standardizes on *one* interpretation of concept art that varied slightly between mockups (e.g. nav items, feature-card counts differ between the two landing variants). Treat visual details here as the system's own decisions, not settled fact — see "Open questions" at the end.

## Index

- `styles.css` — root stylesheet, imports everything under `tokens/`
- `tokens/` — colors, typography, spacing, effects (radius/shadow/motion), fonts
- `guidelines/` — foundation specimen cards (Colors, Type, Spacing, Brand) shown in the Design System tab
- `assets/` — `logo-mark.svg`, `logo-wordmark.svg`, `illustrations/` (infinity-loop, privacy-lock), `source-concepts/` (original mockups)
- `components/` — 13 React primitives, grouped by concern
- `ui_kits/` — 3 full click-through product recreations
- `SKILL.md` — portable skill file for using this system in Claude Code

### Components

- `components/core/` — **Button**, **IconButton**, **Badge**, **Avatar**, **Card**
- `components/forms/` — **Input** (command-bar search), **Switch**, **Checkbox**
- `components/navigation/` — **SidebarNavItem**, **SmartLaneTile**
- `components/mail/` — **MailListItem**, **AIReplyCard**, **Callout**
- `components/productivity/` — **TaskItem**, **CalendarEventItem**, **AttachmentChip**

No component library existed in the source material, so this is a standard set sized to what the mockups actually show repeatedly — nothing was added beyond what recurs across the desktop, mobile, and web concepts. No Tabs/Dialog/Toast/Select/Tooltip exist because the concept never shows them.

### UI kits

- `ui_kits/website/` — landing page, plus a **Privacy** page (four pillars + built-in checklist) and a **Roadmap** page (MVP layers 1–4 from the concept doc). Nav items switch pages.
- `ui_kits/desktop-app/` — the main product, six screens behind a view switcher in the top bar:
  - **Inbox** — account + smart-lane sidebar (all 11 lanes), mail list, reading pane with attachments and AI reply, right rail (calendar, tasks, focus mode)
  - **Focus Center** — the lane-column board from `concept_03` (Now / Waiting / Newsletters / Snoozed)
  - **Command palette** — ⌘K overlay with live filtering (Reply with AI, Create task, Snooze, Archive, Open in full view)
  - **Compose** — modal with From/To/Subject, AI draft toggle, attachment actions
  - **Focus mode** — full-screen paused-notifications state
  - **Settings** — Accounts / Privacy / AI / Appearance panels
  - **Local search** — filter chips and on-device results
  - **First run** — 5-step onboarding from concept doc §14 (welcome → account → privacy → import progress → lane setup)
- `ui_kits/mobile-app/` — phone-framed companion, eight screens: Inbox, Calendar, AI quick reply, Settings, full Smart Lanes list, Privacy, message Reader, Compose, and Search. Tabs and in-screen taps navigate between them.

## Content fundamentals

**Voice:** plain, calm, declarative. Short sentences. No hype, no competitive trash-talk, no "best email client ever" — the source doc explicitly lists this as something to avoid.

**Casing:** sentence case everywhere (headlines, buttons, nav) — "Email without noise.", "Download free", not title case.

**Person:** speaks to "you" / "your" (*"Your inbox is personal."*), the product refers to itself in third person or by name, never "we" in headlines.

**Emoji:** none in product copy or marketing copy. A single ✨ sparkle glyph marks AI features in the UI (label prefix), not decorative emoji in sentences.

**Example phrases from the source doc:**
- "Email without noise."
- "All your accounts, calendar, and replies in one calm workspace."
- "Free core. No ads. No tracking."
- "Built for focus. Designed for privacy. Yours to keep."
- "Your inbox is personal. Nuvora is designed to keep it that way."

**What to avoid:** aggressive competitor comparisons, superlative claims, bird/envelope imagery (avoiding association with Mailbird/Thunderbird), "corporate blue" tone, copying competitor screenshots or layouts 1:1.

## Visual foundations

**Color:** off-white background (`--surface-bg #F4F6FA`), graphite text (`--ink-900 #0B141C`) — not black. Two primary brand colors carry meaning, not decoration: **blue** (`#275EE4`) = productivity/action (primary buttons, links, active states), **green** (`#07A968`) = privacy/trust (privacy callouts, success). Violet (`#7C5CFC`) is reserved for AI features only. Orange (`#FE8226`) marks attachments/finance/priority accents. Red (`#FF353D`) is reserved for alerts only — used sparingly, per the source doc's "measured calm" principle. Max one saturated accent color per screen region; everything else stays neutral.

**Type:** Inter throughout (Regular/Medium/Semibold/Bold — confirmed directly in the sketch board), no serif, no secondary display face. Headlines are large and bold with tight letter-spacing (-0.02em); body copy is small (13–14px) and calm, never shouting.

**Spacing:** generous whitespace, 4px base grid, cards typically use 24px internal padding. Nothing feels dense — the "calm" brief is explicitly a density constraint, not just a visual one.

**Backgrounds:** flat off-white or white, no gradients, no photography, no full-bleed imagery. The only imagery used is two glossy 3D rendered glyphs (an infinity loop for "free forever", a padlock for "privacy") used sparingly as single accents next to text blocks — never as backgrounds or hero imagery.

**Shadows:** soft and low-contrast (`--shadow-md`, `--shadow-lg`) — used only for the floating "elevated" app-window mockup on the landing page. Flat cards elsewhere use a 1px border instead of a shadow.

**Corners:** generously rounded. Cards: 16–20px. Buttons: primary CTAs are full pill (999px); in-app toolbar buttons use 10px. Small tiles/chips use 8px.

**Animation:** not shown in any mockup (all static). Apply only conventional, restrained UI transitions — 120–180ms ease, no bounce, no dramatic motion — consistent with the "calm" brief. No hover states were visible in source material; treat opacity/background shifts as safe defaults, avoid scale or color inversion.

**Borders:** thin (1px), low-contrast neutral (`--border-subtle #EBEEF2`), used instead of shadows on most cards and list separators.

**Transparency/blur:** none observed; the system doesn't use frosted-glass or translucent panels anywhere in the concept art.

**Imagery color mood:** the two illustrations used are cool-toned, glossy/glass-like 3D renders (mint green, ice blue) — not warm, not photographic, no grain.

## Iconography

No icon font or SVG set exists in the source material — mockups show simple thin-stroke line icons (mail, calendar, shield, sparkles, search, paperclip, flag) consistent with common outline icon systems. **Substitution:** this system uses [Lucide](https://lucide.dev) static SVGs via CDN (`https://unpkg.com/lucide-static@latest/icons/<name>.svg`) as the closest open stroke-icon match — flagging this as a substitution, not a confirmed brand asset. No emoji or Unicode glyphs are used as icons in the UI kits (one ✨ text glyph is used only as an AI-feature label prefix, matching the mockups).

## Intentional additions

- **IconButton** and **Switch** — not shown as standalone specimens in mockups, but needed to implement the toolbar icon buttons and theme toggle visible in every screen.
- **Callout** — factored out of the repeated "your data stays on your device" / privacy-tile pattern that recurs across all three surfaces.

## Fonts

Inter (400/500/600/700) is loaded from Google Fonts CDN in `tokens/fonts.css` — this is the exact typeface named in the source sketch board, not a substitution. No local font files were provided to self-host; ask if you'd like real `.woff2` files vendored instead of the CDN import.

## Open questions / caveats

- No real logo file exists — the mark (two overlapping rounded squares, blue + green outline) is recreated from the concept mockups since it's simple enough to reproduce faithfully; flag if a vector original exists elsewhere.
- Two landing-page mockup variants disagree slightly on nav items and feature-card count; this system follows the more detailed v2 variant (5 nav items → 6, 5 feature cards).
- Calendar and the mobile app are marked "drawn, not built" in `design/README.md` — treat both as aspirational/concept-only, not confirmed shipping features.
- No dark theme mockup was provided despite a moon-icon toggle appearing in the UI — dark-theme tokens don't exist yet.
