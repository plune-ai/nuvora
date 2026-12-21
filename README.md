# Nuvora

Email without noise. All your accounts, calendar, and replies in one calm workspace.

Free and open-source desktop email client (GPL-3.0-or-later).

## Status

Nuvora is moving from Electron to Rust. Both applications live in this repository:

- **Electron app** (`src/`) works with real accounts today: IMAP, SMTP, POP3, Google and
  Microsoft sign-in, calendar, rules, search.
- **Rust app** (`rust/`) runs the same interface in a [Tauri](https://tauri.app) window. It
  still opens a synthetic demo mailbox and connects to no server.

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

## Check it

```sh
npm run lint && npm run typecheck && npm test

cd rust
cargo fmt --all --check
cargo clippy --workspace --all-targets --all-features -- -D warnings
cargo test --workspace --all-features
```

`npm run smoke:rust` opens the Rust app twice on a disposable profile and drives it.

## Rust workspace

| Crate          | Holds                                                   |
| -------------- | ------------------------------------------------------- |
| `crates/store` | SQLite mail store on the shipped schema, search, outbox |
| `crates/mime`  | Message parsing with hard limits on hostile input       |
| `crates/net`   | Verified TLS connections                                |
| `desktop`      | Tauri window and the commands the interface calls       |

## License

[GNU General Public License v3.0 or later](LICENSE)
