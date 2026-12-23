# Nuvora

Email without noise. All your accounts, calendar, and replies in one calm workspace.

Free and open-source desktop email client (GPL-3.0-or-later).

## Status

Nuvora is written in Rust: the engine, the [Tauri](https://tauri.app) window and the interface,
which is [Leptos](https://leptos.dev) compiled to WebAssembly.

It works with IMAP, POP3 and SMTP accounts: synchronization with push, search, reading, sending now
or later, drafts, labels, snooze, folders, rules, contacts, signatures, templates, printing, import and backup.
Contacts also come from the address book of a Google or Microsoft account, which stays as it is.
The calendar keeps events and answers invitations. It shows the events of a Google
calendar, a Microsoft 365 calendar and the calendars of a CalDAV server. A new event can go there
too; to change one that is there, open it where it lives.
Notifications tell about new mail while the window is not in front. The icon in the tray shows the
window and quits the app. Settings turns the notifications off, and keeps the app in the tray when its
window is closed.
A Gmail account can attach files from Google Drive, after its owner allows Nuvora to read them.
Still missing: taking over the profile of the earlier Electron app.

The Electron app no longer starts from this repository. Its mail code stays in `src/` with its tests
until the last of it is replaced.

There are no published installers yet. The plan is in the
[issues](https://github.com/plune-ai/nuvora/issues): phase, epic, task.

## Run it

You need stable [Rust](https://rustup.rs) and the
[Tauri system libraries](https://tauri.app/start/prerequisites/).

```sh
rustup target add wasm32-unknown-unknown
cd rust
cargo xtask ui
cargo run -p nuvora-desktop
```

`cargo xtask ui` builds the interface into the app. Run it again after a change in `rust/ui`.

Set `NUVORA_PROFILE` to a directory to use a separate profile.

## Build an installer

```sh
cd rust
cargo xtask ui
cd desktop
npx @tauri-apps/cli@2.13.1 build --bundles nsis -- --locked
```

`nsis` is for Windows; take `dmg` on macOS and `deb` or `appimage` on Linux. The file is in
`rust/target/release/bundle`. It is not signed, so the system warns about it.

## Check it

```sh
cd rust
cargo xtask ui
cargo fmt --all --check
cargo clippy --workspace --all-targets --all-features -- -D warnings
cargo test --workspace --all-features
```

`node scripts/smoke-desktop.mjs` builds the app with mail servers inside it, opens it twice on a
disposable profile and drives it. It needs Node.js 22 or newer, but no account and no network.

The code in `src/` has its own check: `npm ci --ignore-scripts`, then `npm run lint`,
`npm run typecheck` and `npm test`.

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
| `crates/caldav`      | CalDAV client: finds calendars and reads their events          |
| `crates/conformance` | IMAP, POP3 and SMTP servers for the tests                      |
| `desktop`            | Tauri window and the commands the interface calls              |
| `ui`                 | The Leptos interface                                           |
| `xtask`              | Build steps: `cargo xtask ui`                                  |

## License

[GNU General Public License v3.0 or later](LICENSE)
