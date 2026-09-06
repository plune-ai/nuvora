# 0003 — Secrets only as OS-keychain ciphertext

**Status:** Accepted · **Details:** architecture.md → Secret storage

## Context

OAuth tokens and IMAP/SMTP passwords must persist across restarts. Plaintext on
disk is unacceptable for a privacy-first client; third-party keychain libraries
add a native dependency.

## Decision

Encrypt with Electron `safeStorage` (DPAPI on Windows, Keychain on macOS) and
store only the ciphertext BLOB in the database, one row per account, cascading
with the account. Where `safeStorage` is unavailable (headless Linux/CI), secrets
live in a session-only in-memory tier — never written in plaintext.

## Consequences

- Decryption keys live in the OS keychain; a stolen DB file is not a stolen
  identity.
- The ciphertext is **machine-bound**: a backup (#94) restores mail on the same
  machine, but a new machine requires re-sign-in — surfaced honestly in the
  backup UI.
- Headless environments trade persistence for safety rather than offering a
  weaker on-disk mode.
