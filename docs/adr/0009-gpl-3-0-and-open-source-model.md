# 0009 — GPL-3.0-or-later, free for everyone, Nuvora brand

**Status:** Accepted (2026-12-21)

## Context

Nuvora is being rebuilt in Rust and opened up as a community project. The
operator considered a source-available model (“free for personal use, paid for
companies”) but chose the GNU GPL instead:

- Nuvora is **free and open source for everyone**, including commercial use.
  There is no paid edition gated by the license; the project can be supported
  through voluntary donations (Donatello) and contributions.
- **GPL-3.0-or-later** is compatible with the reference project Hyperbox
  (`daedlock/hyperbox`, GPL-3.0-or-later). With the license settled, GPL code
  from Hyperbox may be reused or adapted **with attribution and full GPL
  compliance** (keep copyright notices, license the combined work under
  GPL-3.0-or-later, publish sources). Ideas and architecture remain usable
  regardless.
- The product name is **Nuvora**. Old `mailbird` identifiers are migrated:
  `appId: ai.plune.nuvora`, `productName: Nuvora`, `executableName: nuvora`,
  and the local database `mailbird.db` → `nuvora.db` (renamed on first start;
  WAL/SHM sidecars move with it).

The product goal stays: a free, privacy-first, local-first email client that is
better than Mailbird — full feature parity and beyond, with an agent/MCP layer
for automation, reminders and triage.

## Decision

1. License: **GNU General Public License v3.0 or later** (`LICENSE`), for the
   whole repository. Contributions are accepted under the same license
   (inbound = outbound; no CLA needed for GPL-only; a lightweight DCO/CLA may
   be added later for record-keeping).
2. No paid license tier and no feature paywall. Donations are voluntary
   (Donatello; link published on the site/README when the page exists).
3. Brand identity is Nuvora everywhere (appId, executable, DB filename, docs).
4. Any Hyperbox-derived code must carry its original copyright notice and be
   listed in `NOTICE`/commit message; vendored third-party code keeps its own
   license file.

## Consequences

- We can legally reuse GPL-3.0 Hyperbox crates/QML/patches where it accelerates
  parity, as long as the combined work stays GPL-3.0-or-later and attribution
  is preserved.
- Third-party dependencies must be GPL-3.0-compatible (MIT/Apache-2.0/BSD/ISC
  are; Qt 6 under LGPLv3 is, under its dynamic-linking terms; verify with
  `cargo deny`).
- Companies may use, modify and redistribute Nuvora for free under the GPL; the
  project's leverage is community, quality and support, not license restriction.
- Existing private profiles migrate transparently from `mailbird.db`.
