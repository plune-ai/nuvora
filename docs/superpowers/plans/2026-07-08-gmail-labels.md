# Gmail Labels Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give Gmail accounts read + apply/remove of their labels — captured on sync, shown as chips, toggled per message.

**Architecture:** A dedicated many-to-many store (`labels` + `message_labels`) keyed to the local message row. Sync captures `X-GM-LABELS` at the existing `storeEnvelopes` seam (user labels only); the read path folds `labels: string[]` into the message DTOs; the write path mirrors the `'flag'` outbox pattern with imapflow's `useLabels` store. Three PR-per-slice units: **35.4a** backend read, **35.4b** UI read, **35.4c** write (`Closes #35`).

**Tech Stack:** Electron (main/preload/renderer), TypeScript, node:sqlite (tests) + better-sqlite3 (runtime), imapflow, Vitest.

## Global Constraints

- Spec: `docs/superpowers/specs/2026-07-08-gmail-labels-design.md` — this plan implements it.
- Gmail only: `X-GM-LABELS` (read) + `messageFlagsAdd/Remove(..., { useLabels: true })` (write). Non-Gmail accounts see no labels; `msg.labels` is simply absent there.
- System labels (`\`-prefixed: `\Inbox`, `\Sent`, `\Important`, `\Starred`, …) are filtered out; store/show user labels only.
- Migrations are APPEND-ONLY; next version is **8**. Never edit a shipped migration.
- Repo squash-merges. One issue = one branch = one PR. `Part of #35` on 35.4a/b, `Closes #35` on 35.4c.
- No AI/assistant attribution in commits or PR bodies.
- Don't bump `package.json` version. Don't touch CI secrets.
- `dao.folders.remove`-style FK cascade cleans `message_labels` automatically (`message_id`/`label_id` both `ON DELETE CASCADE`) — no manual cleanup.

---

## File Structure (slice 35.4a)

- **Create** `src/main/db/migrations/008_gmail_labels.sql` — the two tables + index.
- **Modify** `src/main/db/migrations.ts` — register migration 8.
- **Modify** `src/main/db/models.ts` — `Label` / `NewLabel` row types.
- **Modify** `src/main/db/dao.ts` — `LabelRepo` + `MessageLabelRepo` interfaces and their `createDao` implementations.
- **Modify** `src/main/sync/envelopes.ts` — add `labels: true` to `ENVELOPE_FIELDS`.
- **Modify** `src/main/sync/messages.ts` — capture labels in the `storeEnvelopes` loop.
- **Modify** `src/shared/ipc.ts` — add `labels: string[]` to `InboxMessage`.
- **Modify** `src/main/mail/ipc.ts` — a `withLabels` fold applied at every `InboxMessage` producer.
- **Modify** `scripts/db-smoke.mjs` — bump the table-count assertion if migration 008 changes it.
- **Create** `test/mail-labels.test.ts` — DAO + capture tests.
- **Modify** `test/mail-ipc.test.ts` (or the inbox handler test) — assert labels ride the DTO.

---

## Task 1: Store layer — migration 008, models, DAO

**Files:**

- Create: `src/main/db/migrations/008_gmail_labels.sql`
- Modify: `src/main/db/migrations.ts:1-36`
- Modify: `src/main/db/models.ts` (add `Label`, `NewLabel`)
- Modify: `src/main/db/dao.ts` (interfaces near line 129; impl near line 237)
- Test: `test/mail-labels.test.ts`

**Interfaces:**

- Produces:
  - `Label = { id: number; account_id: number; name: string; created_at: string }`
  - `NewLabel = { account_id: number; name: string }`
  - `dao.labels.upsert(accountId: number, name: string): number` (idempotent → label id)
  - `dao.labels.listByAccount(accountId: number): Label[]`
  - `dao.messageLabels.replaceForMessage(messageId: number, labelIds: number[]): void`
  - `dao.messageLabels.listForMessages(messageIds: number[]): Map<number, string[]>`

- [ ] **Step 1: Write the migration SQL**

Create `src/main/db/migrations/008_gmail_labels.sql`:

```sql
-- Migration v8 — Gmail labels (#35).
--
-- A message's Gmail labels are a property of the MESSAGE, not of a per-folder row, but
-- the store keeps messages per folder. `message_labels` attaches labels to the local row
-- (every row of a message carries the same set, since X-GM-LABELS is message-global), so
-- chips are a JOIN on the row already shown and no canonical message identity is needed.
-- `labels` is the per-account catalog, populated from labels seen during sync. Both FKs
-- cascade, so deleting a message (or pruning its folder, #35.3) reaps its memberships.

CREATE TABLE labels (
  id         INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name       TEXT    NOT NULL,
  created_at TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (account_id, name)
);

CREATE TABLE message_labels (
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  label_id   INTEGER NOT NULL REFERENCES labels(id)   ON DELETE CASCADE,
  PRIMARY KEY (message_id, label_id)
);

CREATE INDEX idx_message_labels_label_id ON message_labels (label_id);
```

- [ ] **Step 2: Register the migration**

In `src/main/db/migrations.ts`, add the import after line 8:

```ts
import schema008 from './migrations/008_gmail_labels.sql?raw'
```

and the entry after the version-7 line in `MIGRATIONS`:

```ts
  { version: 8, name: 'gmail_labels', sql: schema008 }
```

- [ ] **Step 3: Add the row types**

In `src/main/db/models.ts`, following the existing `Folder`/`NewFolder` pair, add:

```ts
export interface Label {
  id: number
  account_id: number
  name: string
  created_at: string
}
export type NewLabel = Omit<Label, 'id' | 'created_at'>
```

- [ ] **Step 4: Write the failing DAO test**

Create `test/mail-labels.test.ts`:

```ts
import { DatabaseSync } from 'node:sqlite'
import type { Database } from 'better-sqlite3'
import { beforeEach, describe, expect, it } from 'vitest'

import schema001 from '../src/main/db/migrations/001_init.sql?raw'
import schema005 from '../src/main/db/migrations/005_message_flags.sql?raw'
import schema008 from '../src/main/db/migrations/008_gmail_labels.sql?raw'
import { createDao, type Dao } from '../src/main/db/dao'

let raw: DatabaseSync
let dao: Dao
let accountId: number
let folderId: number

beforeEach(() => {
  raw = new DatabaseSync(':memory:')
  raw.exec('PRAGMA foreign_keys = ON')
  raw.exec(schema001)
  raw.exec(schema005)
  raw.exec(schema008)
  dao = createDao(raw as unknown as Database)
  accountId = dao.accounts.create({ email: 'me@gmail.com', provider: 'gmail', auth_type: 'oauth2' })
  folderId = dao.folders.create({ account_id: accountId, name: 'INBOX' })
})

function makeMessage(): number {
  return dao.messages.create({
    account_id: accountId,
    folder_id: folderId,
    uid: 1,
    seen: 0,
    flagged: 0
  })
}

describe('dao.labels', () => {
  it('upserts a label idempotently and lists it by account', () => {
    const a = dao.labels.upsert(accountId, 'Work')
    const b = dao.labels.upsert(accountId, 'Work')
    expect(a).toBe(b) // same row, no duplicate
    expect(dao.labels.listByAccount(accountId).map((l) => l.name)).toEqual(['Work'])
  })
})

describe('dao.messageLabels', () => {
  it('replaces a message label set and groups it back by message', () => {
    const msg = makeMessage()
    const work = dao.labels.upsert(accountId, 'Work')
    const rcpt = dao.labels.upsert(accountId, 'Receipts')
    dao.messageLabels.replaceForMessage(msg, [work, rcpt])
    expect(dao.messageLabels.listForMessages([msg]).get(msg)?.sort()).toEqual(['Receipts', 'Work'])

    // Replace with a strict subset — the dropped membership is gone.
    dao.messageLabels.replaceForMessage(msg, [work])
    expect(dao.messageLabels.listForMessages([msg]).get(msg)).toEqual(['Work'])
  })

  it('cascades membership when the message is deleted', () => {
    const msg = makeMessage()
    dao.messageLabels.replaceForMessage(msg, [dao.labels.upsert(accountId, 'Work')])
    dao.messages.remove(msg)
    expect(dao.messageLabels.listForMessages([msg]).size).toBe(0)
  })

  it('returns an empty map for no ids (guards the empty IN () clause)', () => {
    expect(dao.messageLabels.listForMessages([]).size).toBe(0)
  })
})
```

- [ ] **Step 5: Run the test to verify it fails**

Run: `npx vitest run test/mail-labels.test.ts`
Expected: FAIL — `dao.labels` / `dao.messageLabels` are undefined.

- [ ] **Step 6: Add the DAO interfaces**

In `src/main/db/dao.ts`, near the other repo interfaces (~line 129), add:

```ts
export interface LabelRepo {
  /** Insert or return the existing (account, name) label — the sync catalog upsert. */
  upsert(accountId: number, name: string): number
  listByAccount(accountId: number): Label[]
}
export interface MessageLabelRepo {
  /** Set a message's label membership to exactly `labelIds` (delete-then-insert). */
  replaceForMessage(messageId: number, labelIds: number[]): void
  /** name[] per message id, for folding into the inbox/thread DTOs. Empty ids → empty map. */
  listForMessages(messageIds: number[]): Map<number, string[]>
}
```

Add `labels: LabelRepo` and `messageLabels: MessageLabelRepo` to the `Dao` interface, and import `Label`/`NewLabel` from `./models`.

- [ ] **Step 7: Implement the repos**

In `createDao` (near the `folders` repo, ~line 237), add:

```ts
    labels: {
      upsert: (accountId: number, name: string): number => {
        const existing = one<Label>(
          'SELECT * FROM labels WHERE account_id = ? AND name = ?',
          accountId,
          name
        )
        if (existing) return existing.id
        return insert(db, 'labels', { account_id: accountId, name } satisfies NewLabel)
      },
      listByAccount: (accountId: number): Label[] =>
        all<Label>('SELECT * FROM labels WHERE account_id = ? ORDER BY name', accountId)
    },
    messageLabels: {
      replaceForMessage: (messageId: number, labelIds: number[]): void => {
        db.prepare('DELETE FROM message_labels WHERE message_id = ?').run(messageId)
        const ins = db.prepare('INSERT INTO message_labels (message_id, label_id) VALUES (?, ?)')
        for (const labelId of labelIds) ins.run(messageId, labelId)
      },
      listForMessages: (messageIds: number[]): Map<number, string[]> => {
        const out = new Map<number, string[]>()
        if (messageIds.length === 0) return out
        const placeholders = messageIds.map(() => '?').join(',')
        const rows = all<{ message_id: number; name: string }>(
          `SELECT ml.message_id, l.name
           FROM message_labels ml JOIN labels l ON l.id = ml.label_id
           WHERE ml.message_id IN (${placeholders})`,
          ...messageIds
        )
        for (const r of rows) {
          const list = out.get(r.message_id)
          if (list) list.push(r.name)
          else out.set(r.message_id, [r.name])
        }
        return out
      }
    },
```

- [ ] **Step 8: Run the test to verify it passes**

Run: `npx vitest run test/mail-labels.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 9: Commit**

```bash
git add src/main/db/migrations/008_gmail_labels.sql src/main/db/migrations.ts src/main/db/models.ts src/main/db/dao.ts test/mail-labels.test.ts docs/superpowers/specs/2026-07-08-gmail-labels-design.md docs/superpowers/plans/2026-07-08-gmail-labels.md
git commit -m "feat(labels): migration 008 + labels/message_labels DAO (#35)"
```

---

## Task 2: Sync capture at the `storeEnvelopes` seam

**Files:**

- Modify: `src/main/sync/envelopes.ts:67-75` (`ENVELOPE_FIELDS`)
- Modify: `src/main/sync/messages.ts:152-184` (`storeEnvelopes`)
- Test: `test/mail-labels.test.ts` (add a capture describe block)

**Interfaces:**

- Consumes: `dao.labels.upsert`, `dao.messageLabels.replaceForMessage` (Task 1).
- Produces: after `storeEnvelopes`, each row's `message_labels` equals its `msg.labels` minus system labels.

- [ ] **Step 1: Write the failing capture test**

Append to `test/mail-labels.test.ts`. `storeEnvelopes` is imported from `../src/main/sync/messages`; a fetched message is a minimal `FetchMessageObject` with a `labels` Set:

```ts
import { storeEnvelopes } from '../src/main/sync/messages'
import type { FetchMessageObject } from 'imapflow'

function fetched(uid: number, labels: string[]): FetchMessageObject {
  return {
    seq: uid,
    uid,
    size: 100,
    flags: new Set<string>(),
    labels: new Set(labels),
    envelope: { date: new Date(uid * 1000), subject: `S${uid}`, messageId: `<m${uid}@x>` }
  } as unknown as FetchMessageObject
}

describe('storeEnvelopes — Gmail label capture (#35)', () => {
  it('stores user labels and filters system labels', () => {
    storeEnvelopes(dao, accountId, folderId, [
      fetched(1, ['Work', '\\Inbox', '\\Important', 'Receipts'])
    ])
    const msg = dao.messages.listByFolder(folderId)[0]
    expect(dao.messageLabels.listForMessages([msg.id]).get(msg.id)?.sort()).toEqual([
      'Receipts',
      'Work'
    ])
    expect(
      dao.labels
        .listByAccount(accountId)
        .map((l) => l.name)
        .sort()
    ).toEqual(['Receipts', 'Work'])
  })

  it('removes a label locally when the next sync no longer reports it', () => {
    storeEnvelopes(dao, accountId, folderId, [fetched(1, ['Work', 'Receipts'])])
    storeEnvelopes(dao, accountId, folderId, [fetched(1, ['Work'])]) // Receipts removed in Gmail
    const msg = dao.messages.listByFolder(folderId)[0]
    expect(dao.messageLabels.listForMessages([msg.id]).get(msg.id)).toEqual(['Work'])
  })
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run test/mail-labels.test.ts -t "label capture"`
Expected: FAIL — labels not captured (empty map).

- [ ] **Step 3: Add `labels: true` to the fetch query**

In `src/main/sync/envelopes.ts`, `ENVELOPE_FIELDS` gains one line:

```ts
export const ENVELOPE_FIELDS: FetchQueryObject = {
  uid: true,
  flags: true,
  envelope: true,
  bodyStructure: true,
  internalDate: true,
  size: true,
  labels: true, // #35: X-GM-LABELS (Gmail only; absent on other servers)
  headers: ['references']
}
```

- [ ] **Step 4: Capture labels in the store loop**

In `src/main/sync/messages.ts`, inside the `storeEnvelopes` loop, right after `const messageId = dao.messages.upsert(...)` (line ~164), add:

```ts
// #35: mirror the message's Gmail labels (user labels only — drop \-prefixed system
// labels like \Inbox/\Starred). X-GM-LABELS is message-global, so this row's set is the
// whole message's set; `labels` is undefined on non-Gmail servers → clears to empty.
const labelIds = [...(msg.labels ?? [])]
  .filter((name) => !name.startsWith('\\'))
  .map((name) => dao.labels.upsert(accountId, name))
dao.messageLabels.replaceForMessage(messageId, labelIds)
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `npx vitest run test/mail-labels.test.ts`
Expected: PASS (6 tests total).

- [ ] **Step 6: Commit**

```bash
git add src/main/sync/envelopes.ts src/main/sync/messages.ts test/mail-labels.test.ts
git commit -m "feat(labels): capture X-GM-LABELS during sync (#35)"
```

---

## Task 3: Fold `labels: string[]` into the message DTOs

**Files:**

- Modify: `src/shared/ipc.ts:293-307` (`InboxMessage`)
- Modify: `src/main/mail/ipc.ts:25-80` (`toInboxMessage` + every producer)
- Test: the existing inbox-handler test (add a labels assertion)

**Interfaces:**

- Consumes: `dao.messageLabels.listForMessages` (Task 1).
- Produces: `InboxMessage.labels: string[]` on `mail:listInbox`, `mail:listDrafts`, `mail:search`, `mail:thread`.

- [ ] **Step 1: Add the DTO field (required — the compiler becomes the coverage checklist)**

In `src/shared/ipc.ts`, add to `InboxMessage`:

```ts
  /** Gmail user labels on this message (#35); empty for non-Gmail or unlabelled. */
  labels: string[]
```

- [ ] **Step 2: Run typecheck to see every unfolded producer fail**

Run: `npm run typecheck:node`
Expected: FAIL — `toInboxMessage` return (and its call sites) now miss `labels`.

- [ ] **Step 3: Thread labels through the mapper and a shared fold**

In `src/main/mail/ipc.ts`, change `toInboxMessage` to take labels, and add a `withLabels` helper that batch-loads them:

```ts
function toInboxMessage(r: InboxListRow, labels: string[]): InboxMessage {
  return {
    // …existing field mapping…
    labels
  }
}

/** Fold each row's Gmail labels (#35) onto the DTO in one batched lookup. */
function withLabels(dao: Dao, rows: InboxListRow[]): InboxMessage[] {
  const byMsg = dao.messageLabels.listForMessages(rows.map((r) => r.id))
  return rows.map((r) => toInboxMessage(r, byMsg.get(r.id) ?? []))
}
```

Update each producer:

- `mail:listInbox` → `return withLabels(dao, dao.messages.listInbox(req))`
- `mail:listDrafts` → `return withLabels(dao, dao.messages.listDrafts())`
- `mail:search` → `const rows = dao.messages.search(match, req.filters); const byMsg = dao.messageLabels.listForMessages(rows.map((r) => r.id)); return rows.map((r) => ({ ...toInboxMessage(r, byMsg.get(r.id) ?? []), highlight: r.highlight }))`
- the `mail:thread` handler → wrap its `InboxListRow[]` in `withLabels(dao, …)`

- [ ] **Step 4: Run typecheck to verify it passes**

Run: `npm run typecheck:node`
Expected: PASS.

- [ ] **Step 5: Add a handler test asserting labels ride the DTO**

In the inbox-handler test (the file that exercises `registerMailHandlers` / `mail:listInbox`), seed a labelled message and assert:

```ts
it('includes Gmail labels on the inbox DTO (#35)', async () => {
  // …seed an INBOX message `msgId` for an account…
  dao.messageLabels.replaceForMessage(msgId, [dao.labels.upsert(accountId, 'Work')])
  const res = await invoke(IpcChannel.MailListInbox, { accountId })
  expect(res.find((m) => m.id === msgId)?.labels).toEqual(['Work'])
})
```

- [ ] **Step 6: Run the full suite**

Run: `npx vitest run`
Expected: PASS (all files).

- [ ] **Step 7: Commit**

```bash
git add src/shared/ipc.ts src/main/mail/ipc.ts test/<inbox-handler-test>.ts
git commit -m "feat(labels): fold labels into the inbox/thread DTOs (#35)"
```

---

## 35.4a finalize — VERIFY, smoke, PR, merge

- [ ] `npm run typecheck && npx eslint <changed files> && npm run build && npx vitest run` — all green.
- [ ] `npm run smoke:db` — migration 008 applies under better-sqlite3. If it asserts a table count, bump it (labels + message_labels add two tables). Verify the exact number in `scripts/db-smoke.mjs`.
- [ ] CHANGELOG `[Unreleased] > Added` bullet for the labels backend read slice.
- [ ] `git push -u origin feat/issue-35-gmail-labels-read`, open PR `Part of #35`, watch CI, self-merge (squash) under standing authorization.

---

## Slice 35.4b — UI read (outline; plan in detail when reached)

- **Chips:** render `InboxMessage.labels` on the `MessageList` row and in `ThreadView`. Deterministic per-name colour (reuse the id-derived account-colour helper). Pure-logic candidate: a `labelColour(name)` in a testable `.ts`.
- **Sidebar «Labels» section:** list `dao.labels.listByAccount` behind a new `mail:labels` read IPC (or fold into `mail:accounts`); selecting a label enters feed-MODE (the search #33 / attachments #34 pattern) driven by a new `dao.messages.listByLabel(labelId)` join query + a `mail:listByLabel` channel.
- Renderer-mostly; one read IPC + one DAO query. `Part of #35`.

## Slice 35.4c — write, apply/remove (outline; `Closes #35`)

- **Outbox `'label'` type:** payload `{ messageId, name, op: 'add' | 'remove' }`; drain dispatches to a manager executor calling `messageFlagsAdd/Remove([uid], [name], { useLabels: true })` on the row's `(folder, uid)`; best-effort drop-on-give-up (mirror `'flag'`, #32.1). Extend the `outbox_queue.type` comment set.
- **IPC `mail:setLabel`** `{ messageId, name, op }` → optimistic `message_labels` update (`upsert` + `replaceForMessage`) + `mail:labels` push (mirror `mail:flags`); next sweep reconciles.
- **UI:** remove a chip (×), an add affordance offering `dao.labels.listByAccount` (apply-only — label creation is out of scope).
- Tests: apply/remove service (outbox enqueue + optimistic update + drop-on-give-up).

---

## Self-Review

**Spec coverage:** capture (spec §35.4a) → Task 2; store/model (§data model) → Task 1; DTO fold (§35.4a DTO) → Task 3; chips + sidebar filter (§35.4b) → 35.4b outline; write path (§35.4c) → 35.4c outline; system-label filter → Task 2 Step 4; catalog-from-sync → Task 1 `upsert` called in Task 2. No gaps for 35.4a.

**Placeholder scan:** all code steps carry real code and exact commands; the one deferred number (smoke table count) is flagged with how to resolve it, not left as logic-TBD. 35.4b/c are explicitly outlines to be detailed when reached, not placeholders inside 35.4a.

**Type consistency:** `upsert(accountId, name)→number`, `replaceForMessage(messageId, labelIds)`, `listForMessages(ids)→Map<number,string[]>`, `InboxMessage.labels: string[]`, `toInboxMessage(r, labels)` — used identically across Tasks 1–3. `Label`/`NewLabel` defined in Task 1 Step 3, consumed in Task 1 Step 7.
