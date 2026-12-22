# Nuvora

Email without noise. All your accounts, calendar, and replies in one calm workspace.

Free and open-source desktop email client (GPL-3.0-or-later).

## Status

Nuvora is moving from Electron to Rust. Both applications live in this repository:

- **Electron app** (`src/`) works with real accounts today: IMAP, SMTP, POP3, Google and
  Microsoft sign-in, calendar, rules, search.
- **Rust app** (`rust/`) runs the same interface in a [Tauri](https://tauri.app) window. It
  works with IMAP, POP3 and SMTP accounts: synchronization with push, search, reading, sending
  now or later, drafts, labels, snooze and folders. It keeps its own profile and does not read
  the Electron one yet. Still missing: rules, contacts, signatures, calendar, Google
  services, printing and backup.

There are no installers yet. The plan is in the
[issues](https://github.com/plune-ai/nuvora/issues): phase, epic, task.

## Run it

You need Node.js 22 or newer. The Rust app also needs stable
[Rust](https://rustup.rs) and the
[Tauri system libraries](https://tauri.app/start/prerequisites/).

```sh
npm install

# Electron app
npm run dev

# Rust app
npm run dev:rust
```

The interface of the Rust app is moving from React to [Leptos](https://leptos.dev), which is
Rust compiled to WebAssembly. The new one shows accounts, lists, search and conversations so
far. To open it:

```sh
rustup target add wasm32-unknown-unknown
npx vite build --config vite.rust.config.mjs
cd rust
cargo xtask ui
cargo run -p nuvora-desktop -- --new-ui
```

Set `NUVORA_PROFILE` to a directory to use a separate profile.

## Check it

```sh
npm run lint && npm run typecheck && npm test

cd rust
cargo fmt --all --check
cargo clippy --workspace --all-targets --all-features -- -D warnings
cargo test --workspace --all-features
```

`npm run smoke:rust` builds the Rust app with mail servers inside it, opens it three times on
a disposable profile and drives it. The last time is the Leptos interface. It needs no account and no network.

## Rust workspace

| Crate                | Holds                                                          |
| -------------------- | -------------------------------------------------------------- |
| `crates/core`        | Mail types that the other crates share                         |
| `crates/store`       | SQLite mail store on the shipped schema: lists, search, outbox |
| `crates/sync`        | The engine: synchronization, push, queued actions, sending     |
| `crates/imap`        | IMAP client                                                    |
| `crates/smtp`        | Message composition and SMTP delivery                          |
| `crates/mime`        | Message parsing with hard limits on hostile input              |
| `crates/auth`        | System credential store, OAuth for Google and Microsoft        |
| `crates/providers`   | Server settings for an email address                           |
| `crates/net`         | Verified TLS connections and the HTTP client                   |
| `crates/pop3`        | POP3 client                                                    |
| `crates/conformance` | IMAP, POP3 and SMTP servers for the tests                      |
| `desktop`            | Tauri window and the commands the interface calls              |
| `ui`                 | The Leptos interface                                           |
| `xtask`              | Build steps: `cargo xtask ui`                                  |

## License

[GNU General Public License v3.0 or later](LICENSE)
