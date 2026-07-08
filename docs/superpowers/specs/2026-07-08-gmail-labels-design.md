# Gmail labels — design (#35, acceptance «Мітки/теги (Gmail labels)»)

Status: approved 2026-07-08. Last of four #35 acceptance items (CRUD, DnD, structure-sync already shipped).

## Decisions

| Question      | Decision                                                                                                                                                                             |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Scope         | Read + apply/remove **existing** labels. Label CRUD (create/rename/delete a label) is a follow-up.                                                                                   |
| Provider      | **Gmail only** — `X-GM-LABELS` (read) + `useLabels` store (write). Non-Gmail accounts show no label UI.                                                                              |
| Storage model | **Dedicated many-to-many store, keyed to the local message row** (not labels-as-folders, not a canonical X-GM-MSGID identity).                                                       |
| System labels | Filter **all** `\`-prefixed system labels (`\Inbox`, `\Sent`, `\Important`, `\Starred`, …). Store/show user labels only. `Starred` is already `flagged`; `Inbox`/`Sent` are folders. |
| Label catalog | Populated from `X-GM-LABELS` seen during sync. A label carried by zero synced messages does not appear in the add-picker yet (rare; follow-up).                                      |
| Order         | Backend read → UI read → write. Three slices, PR-per-slice.                                                                                                                          |

## The core tension

Messages are stored **per folder**: `messages.folder_id` is single-valued, `UNIQUE(folder_id, uid)`. A Gmail message with N labels appears as N separate local rows (one per label-mailbox it lives in, plus All Mail). But a Gmail label is a property of the **message** (`X-GM-LABELS` returns the message's _entire_ label set regardless of which mailbox you fetch it from).

Approach 2 resolves this by attaching labels to the **local row**: each row of a message carries the same (correct) label set, because `X-GM-LABELS` is message-global. This denormalizes across rows but never diverges, and it avoids retrofitting a canonical message identity the app has nowhere else (threading, inbox, search all key off the local row).

## Data model — migration `008_gmail_labels.sql`

```sql
CREATE TABLE labels (
  id         INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name       TEXT    NOT NULL,          -- user label, e.g. 'Work', 'Receipts/2026'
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

- `message_id` cascade → deleting a message (or pruning its folder, #35.3) reaps its label membership automatically. No manual cleanup.
- `label_id` cascade → deleting a label row (a future label-CRUD op) reaps its memberships.
- `labels` is per-account; a Gmail label is scoped to one account.
- No `color` column — Gmail label colours are a later polish; YAGNI now.

## Slice 35.4a — backend read path (`Part of #35`)

- **Migration 008** (above) + `dao.labels` / `dao.messageLabels`: `upsertLabel(accountId, name)`, `setMessageLabels(messageId, labelIds)` (replace-set), `listForMessages(messageIds) → Map<messageId, string[]>`, `listByAccount(accountId)`.
- **Sync capture:** add `labels: true` to the `fetchEnvelopes` fetch query. At the `storeEnvelopes` seam (`engine.ts` where each page is persisted), for each stored row: drop `\`-prefixed system labels, `upsertLabel` the rest, and **replace** the row's `message_labels` set (a label removed in Gmail disappears on the next sync). Pure local DB writes; the sync engine's fetch/checkpoint logic is otherwise untouched.
- **DTO:** fold `labels: string[]` into the existing message summary DTOs (`mail:listInbox`, `mail:thread`) via one aggregating join — **no new read IPC**.
- **Tests (node:sqlite):** DAO upsert/replace/cascade; a sync-capture test asserting `labels:true` output lands in `message_labels` with system labels filtered. `smoke:db` covers migration 008 under the real engine.

## Slice 35.4b — UI read path (`Part of #35`)

- **Chips:** render `labels: string[]` as chips on the `MessageList` row and in `ThreadView`. Deterministic per-name colour (reuse the id-derived account-colour helper pattern).
- **Sidebar «Labels» section:** list the account's labels from `dao.labels.listByAccount`. Selecting one enters a **feed-MODE** (the same pattern as search #33 / attachments #34): the feed shows messages carrying that label via a DAO join.
- Renderer-only apart from the label-filter query path. No new mutation.

## Slice 35.4c — write path, apply/remove (`Closes #35`)

- **Outbox `'label'` type** (mirrors `'flag'`, #32.1): payload `{ messageId, name, op: 'add' | 'remove' }`. Drain dispatches to a manager executor that calls `messageFlagsAdd` / `messageFlagsRemove([uid], [name], { useLabels: true })` on the row's `(folder, uid)`. Best-effort **drop-on-give-up** (a stuck label change is dropped, not failed — same policy as flag/move).
- **IPC `mail:setLabel`** → optimistic `message_labels` update + `mail:labels` push (mirrors `mail:flags`); the next sweep reconciles all rows of the message.
- **UI:** add/remove a chip; an add affordance offering labels from the account catalog (`dao.labels.listByAccount`) — apply only, since label creation is out of scope.
- **Tests:** apply/remove service (outbox enqueue + optimistic local update + drop-on-give-up).

## Out of scope / follow-ups

- Label **CRUD** (create/rename/delete a label). In Gmail a label is an IMAP mailbox, so this largely reduces to folder CRUD (#35.2a) with a `useLabels`-aware twist — a natural next issue.
- **Empty-label** catalog gap: a label with no synced message isn't offerable in the add-picker. Fix by seeding the catalog from the folder `LIST` (Gmail labels are mailboxes) if it bites.
- Label **colours** (Gmail exposes them; cosmetic).
- FTS indexing of label names (filter-by-label is a DAO join today, not full-text).
- Cross-row eventual consistency: applying a label optimistically updates only the acted-on row; sibling rows of the same message reflect it after the next sync.

## Why this is the lazy-correct shape

Everything but the two tables reuses a mechanism already built: capture hooks the existing `storeEnvelopes` seam; the write path is a copy of the `'flag'` outbox pattern; filter-by-label is the same feed-MODE as search/attachments; chips are just a `labels: string[]` field on DTOs that already exist. The one genuinely new thing is the many-to-many store — which is the irreducible core of "a message has many labels".
