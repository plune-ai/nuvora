# 0006 — Email HTML renders only in a sandboxed iframe

**Status:** Accepted · **Details:** architecture.md → Reading

## Context

Email HTML is attacker-controlled content delivered straight to the user: scripts,
tracking pixels, `javascript:` URLs, break-out styling.

## Decision

Message HTML renders inside a sandboxed `<iframe>` under a strict CSP — never
injected into the app DOM. The sandbox blocks scripts and forms by default; CSP
blocks remote images unless the user loads them, and forbids `blob:`/`frame-src`
entirely (which is why inline PDF preview is a documented non-feature). Search
snippets are never fed to `dangerouslySetInnerHTML` — React escapes them as text.

## Consequences

- A malicious message is a rendering problem contained in a frame, not an app
  compromise.
- Some conveniences cost extra plumbing (preview needs `data:` URLs for images;
  printing needs its own path) — accepted rather than loosening the frame.
