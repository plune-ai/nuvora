# Architecture Decision Records

Short records of the decisions that shape Nuvora, each with its context and
consequences. The _how-it-works_ detail lives in
[`docs/architecture.md`](../architecture.md) — these records hold the _why_.

| #                                               | Decision                                                           |
| ----------------------------------------------- | ------------------------------------------------------------------ |
| [0001](./0001-local-first-sqlite.md)            | Local-first storage: SQLite in the main process                    |
| [0002](./0002-typed-contextbridge-ipc.md)       | All renderer↔main traffic through a typed contextBridge contract   |
| [0003](./0003-safe-storage-secrets.md)          | Secrets only as OS-keychain ciphertext                             |
| [0004](./0004-oauth-native-app.md)              | OAuth like a native app: system browser + loopback + PKCE          |
| [0005](./0005-embedded-app-isolation.md)        | Embedded web apps in isolated, persistent, default-deny partitions |
| [0006](./0006-sandboxed-html.md)                | Email HTML renders only in a sandboxed iframe                      |
| [0007](./0007-offline-outbox.md)                | Every action persists first: the offline outbox                    |
| [0008](./0008-ical-subset.md)                   | Hand-rolled RFC 5545 subset, no iCal dependency                    |
| [0009](./0009-gpl-3-0-and-open-source-model.md) | GPL-3.0-or-later, free for everyone, Nuvora brand                  |
