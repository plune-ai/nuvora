-- Migration v13 — contact groups (#40).
--
-- The `contacts` table itself has existed since v1 (account-scoped, UNIQUE on (account_id, email))
-- and needs no change. In particular it gains NO frequency or last-seen columns: both are already
-- derivable from `messages` (COUNT and MAX(date) per address), and a stored counter would drift —
-- sync re-upserts the same message freely, so an increment would double-count.
--
-- Groups are a plain many-to-many. A group belongs to an account for the same reason a contact
-- does: addresses are only meaningful in the mailbox that saw them.

CREATE TABLE contact_groups (
  id         INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name       TEXT    NOT NULL,
  created_at TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (account_id, name)
);

CREATE TABLE contact_group_members (
  group_id   INTEGER NOT NULL REFERENCES contact_groups(id) ON DELETE CASCADE,
  contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  PRIMARY KEY (group_id, contact_id)
);

-- The reverse read: "which groups is this contact in", for the contact list's chips.
CREATE INDEX idx_contact_group_members_contact ON contact_group_members (contact_id);

-- The stats join matches `lower(m.from_address)` against a contact's address, so a plain index on
-- the column wouldn't be used. An expression index on the lower-cased form is what makes the
-- contact list a lookup per contact instead of a scan of every message.
CREATE INDEX idx_messages_from_address_lower ON messages (account_id, lower(from_address));
