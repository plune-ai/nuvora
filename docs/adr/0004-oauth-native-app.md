# 0004 — OAuth like a native app: system browser + loopback + PKCE

**Status:** Accepted · **Details:** architecture.md → Onboarding (accounts)

## Context

Gmail and Outlook require OAuth2 for IMAP/SMTP. An embedded web view for consent
would teach users to type passwords into windows the app controls — the exact
pattern phishing normalizes.

## Decision

RFC 8252 native-app flow: PKCE (S256) + anti-CSRF state, a throwaway HTTP server
on loopback to catch the redirect, and the consent page opened in the **system
browser** — the app never sees the password. Provider quirks are explicit:
Google mandates the `127.0.0.1` redirect host, Entra ignores the port only for
`localhost` and delegates token plumbing to msal (no refresh token is returned;
the msal cache is the stored secret). Client IDs ship via environment (dev) or
compile-time bake (release) — never committed. Extra scopes (calendar, Drive)
are asked **on first use**, not at sign-in (incremental authorization), and a
dead refresh token surfaces as a reconnect affordance rather than a raw 400.

## Consequences

- The user's password is never visible to Nuvora; consent lives in a context the
  user already trusts.
- Each provider's differences concentrate in one module; the shared loopback/PKCE
  primitives are tested with injected fakes, no real endpoints in CI.
- Refresh tokens depend on Google's app status (Testing-mode tokens expire in 7
  days) — an external constraint the app can only surface, not remove.
