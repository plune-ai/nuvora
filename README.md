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
too. Your own event in a Google or Microsoft calendar can be changed, if it has no guests and does
not repeat; the others open where they live.
Notifications tell about new mail while the window is not in front. The icon in the tray shows the
window and quits the app. Settings turns the notifications off, and keeps the app in the tray when its
window is closed.
A Gmail account can attach files from Google Drive, after its owner allows Nuvora to read them.
An assistant can summarize a conversation and draft a reply. It is off until you connect a language
model: Anthropic, OpenAI or OpenRouter with your own key, a server with an OpenAI-compatible API,
which can run on your computer, or an agent that is installed there, such as OpenCode or Gemini CLI.
Any program that speaks the [Agent Client Protocol](https://agentclientprotocol.com) will do. It works
with your own sign-in there, and Nuvora stops it when it wants to do more than write.
Another program on your computer, such as an AI agent, can work with the mail through MCP. Nobody is
let in until you add it, each one sees only the accounts you choose, and Nuvora asks you before it
sends a message, answers an invitation or moves an event. A log shows what it did.
Still missing from the earlier Electron app: taking over its profile.

Installers are on the [releases page](https://github.com/plune-ai/nuvora/releases). The plan is in the
[issues](https://github.com/plune-ai/nuvora/issues): phase, epic, task.

The site is in [`site`](site/README.md), with a user guide that says what is where in the app.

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

`cargo xtask smoke` builds the app with mail servers inside it, opens it twice on a disposable
profile and drives it. It needs no account and no network.

## Take part

[Good first issues](https://github.com/plune-ai/nuvora/labels/good%20first%20issue) are small, and each
one names the place in the code and what has to work. Write in the issue before you start. Then make a
branch from `main` in your fork, and open one pull request that says `Closes` with the number of the
issue. All checks have to pass on Windows, macOS and Linux.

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
| `crates/assistant`   | Client for language models and for agents on the computer      |
| `crates/providers`   | Server settings for an email address                           |
| `crates/net`         | Verified TLS connections and the HTTP client                   |
| `crates/pop3`        | POP3 client                                                    |
| `crates/calendar`    | Calendar files, invitations, repeating events and time zones   |
| `crates/caldav`      | CalDAV client: finds calendars and reads their events          |
| `crates/mcp`         | Answers for agents that a person lets in, over MCP             |
| `crates/conformance` | IMAP, POP3, SMTP and model servers for the tests               |
| `desktop`            | Tauri window and the commands the interface calls              |
| `ui`                 | The Leptos interface                                           |
| `xtask`              | Build steps: `cargo xtask ui`, `cargo xtask smoke`             |

## License

[GNU General Public License v3.0 or later](LICENSE)
