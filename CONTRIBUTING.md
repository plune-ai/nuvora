# Contributing to Nuvora

Thanks for helping build Nuvora. This guide covers how we branch, open pull
requests, and keep the code style consistent.

## Prerequisites

- **Node.js 22** and npm (matches CI).
- Run `npm install` once — its `postinstall` rebuilds the native `better-sqlite3`
  addon against Electron and installs the Husky pre-commit hook.

## Workflow

Work is tracked on the [project board](https://github.com/orgs/plune-ai/projects/4)
(Backlog → Ready → In progress → In review → Done).

**One issue = one branch = one PR.** Never push to `main` directly.

1. Pick an issue and move its board item to **In progress** (assign it to yourself).
2. Branch off fresh `main`:
   ```sh
   git switch main && git pull
   git switch -c <type>/issue-<N>-<short-slug>
   ```
3. Make the change, keeping the diff scoped to the issue.
4. Open a PR into `main` (see below) and move the board item to **In review**.

### Branch names

`<type>/issue-<N>-<short-slug>`, where `<type>` matches the change:

| Type    | Use for                     |
| ------- | --------------------------- |
| `feat`  | new features                |
| `fix`   | bug / performance fixes     |
| `docs`  | documentation               |
| `chore` | tooling, deps, housekeeping |
| `ci`    | CI / workflow changes       |

Example: `feat/issue-20-imap-onboarding`.

## Commits

We follow [Conventional Commits](https://www.conventionalcommits.org/):
`type: subject`, e.g. `feat: add manual IMAP onboarding screen (#20)`. Reference
the issue number. Keep commits focused and meaningful.

## Pull requests

- Target `main` with `Closes #<N>` in the description.
- Describe **what** changed and **how you verified it** (against the issue's
  acceptance criteria), plus any follow-ups.
- Add an entry to the `[Unreleased]` section of [`CHANGELOG.md`](CHANGELOG.md) —
  the changelog is maintained per PR.
- CI (lint / typecheck / test / build across the OS matrix) must be green.
- **Do not** bump the version in `package.json` (releases are handled separately)
  or touch CI secrets / permissions.

## Code style

Style is enforced automatically — a Husky + lint-staged pre-commit hook runs
ESLint `--fix` and Prettier over staged files. Before pushing:

```sh
npm run lint
npm run typecheck
npm test
```

House rules (see `.prettierrc.yaml` / `.editorconfig`):

- Single quotes, no semicolons, `printWidth` 100, no trailing commas.
- 2-space indent, UTF-8, **LF** line endings, final newline, no trailing whitespace.

### Architecture boundaries

Respect the process boundaries described in
[`docs/architecture.md`](docs/architecture.md):

- The renderer talks to the main process **only** through the `window.mailAPI`
  preload bridge — never import Node/Electron in the renderer.
- IPC channel names live in `src/shared/ipc.ts` (the single source of truth).
- `src/shared` must stay isomorphic — no `electron`, Node, or DOM imports.

## Labels

Issues use a committed label scheme (`.github/labels.yml`):
`type-*`, `phase-*`, `sprint-*`, `role-*`, `priority-*`.
