//! What a synchronization pass writes: folders, pages of envelopes, flags and removals.
//! Every method commits a whole step or nothing, so an interrupted pass resumes cleanly.

use crate::{MailStore, StoreError};
use nuvora_core::{Address, Envelope, FolderRole, Mailbox, MessageState, view::RuleAction};
use rusqlite::{Connection, OptionalExtension, Row, Transaction, params};

/// The sync points a server reports when a folder is opened.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct FolderState {
    pub uid_validity: u32,
    pub uid_next: u32,
    pub highest_modseq: Option<u64>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FolderRecord {
    pub id: i64,
    pub account_id: i64,
    pub name: String,
    pub role: Option<String>,
    pub uid_validity: Option<u32>,
    pub uid_next: Option<u32>,
    pub highest_modseq: Option<u64>,
    /// The lowest UID a finished page reached; an unfinished sweep resumes below it.
    pub sync_cursor: Option<u32>,
    pub initial_synced: bool,
}

/// Where mail from files goes.
pub const IMPORTED: &str = "Imported";

impl FolderRecord {
    /// The server has never heard of it.
    pub fn is_local(&self) -> bool {
        self.uid_validity.is_none()
    }
}

impl MailStore {
    pub fn folder(&self, id: i64) -> Result<Option<FolderRecord>, StoreError> {
        self.find_folder("id = ?1", [id])
    }

    pub fn folder_named(
        &self,
        account: i64,
        name: &str,
    ) -> Result<Option<FolderRecord>, StoreError> {
        self.find_folder("account_id = ?1 AND name = ?2", params![account, name])
    }

    pub fn folder_with_role(
        &self,
        account: i64,
        role: FolderRole,
    ) -> Result<Option<FolderRecord>, StoreError> {
        self.find_folder(
            "account_id = ?1 AND role = ?2 ORDER BY id LIMIT 1",
            params![account, role.as_str()],
        )
    }

    fn find_folder(
        &self,
        filter: &str,
        values: impl rusqlite::Params,
    ) -> Result<Option<FolderRecord>, StoreError> {
        Ok(self
            .db
            .query_row(
                &format!(
                    "SELECT id, account_id, name, role, uid_validity, uid_next, highest_modseq,
                            sync_cursor, initial_synced FROM folders WHERE {filter}"
                ),
                values,
                folder_row,
            )
            .optional()?)
    }

    /// A number that no rule knows. SQLite gives the number of a deleted folder to the next one,
    /// and a rule that still holds it would move mail there.
    fn new_folder_id(&self) -> Result<i64, StoreError> {
        let sql = "SELECT coalesce(max(id), 0) FROM folders";
        let last: i64 = self.db.query_row(sql, [], |row| row.get(0))?;
        let rules = self.rules()?;
        let held = rules.iter().flat_map(|rule| &rule.actions);
        let held = held.filter_map(|action| match action {
            RuleAction::Move { folder_id } => Some(*folder_id),
            _ => None,
        });
        Ok(held.fold(last, i64::max) + 1)
    }

    /// Record a folder before its initial sweep. A changed UIDVALIDITY means every cached UID
    /// now names some other message, so the cached mail goes away in the same transaction.
    pub fn begin_folder_sweep(
        &mut self,
        account: i64,
        mailbox: &Mailbox,
        state: FolderState,
    ) -> Result<FolderRecord, StoreError> {
        let new_id = self.new_folder_id()?;
        let tx = self.db.transaction()?;
        let known: Option<(i64, Option<u32>)> = tx
            .query_row(
                "SELECT id, uid_validity FROM folders WHERE account_id = ?1 AND name = ?2",
                params![account, mailbox.name],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        let role = mailbox.role.map(FolderRole::as_str);
        let modseq = state.highest_modseq.map(|value| value.to_string());
        let id = match known {
            None => tx.query_row(
                "INSERT INTO folders(id, account_id, name, role, uid_validity, uid_next,
                     highest_modseq)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7) RETURNING id",
                params![
                    new_id,
                    account,
                    mailbox.name,
                    role,
                    state.uid_validity,
                    state.uid_next,
                    modseq
                ],
                |row| row.get(0),
            )?,
            Some((id, validity)) => {
                if validity.is_some_and(|old| old != state.uid_validity) {
                    tx.execute(
                        "DELETE FROM messages WHERE folder_id = ?1 AND uid IS NOT NULL",
                        [id],
                    )?;
                    tx.execute("UPDATE folders SET sync_cursor = NULL WHERE id = ?1", [id])?;
                }
                // The sync points are those of the first page: mail that arrives during the
                // sweep stays above `uid_next` and the next incremental pass picks it up.
                tx.execute(
                    "UPDATE folders SET role = coalesce(?2, role), initial_synced = 0,
                         uid_next = CASE WHEN sync_cursor IS NULL THEN ?3 ELSE uid_next END,
                         highest_modseq = CASE WHEN sync_cursor IS NULL THEN ?4
                                               ELSE highest_modseq END,
                         uid_validity = ?5 WHERE id = ?1",
                    params![id, role, state.uid_next, modseq, state.uid_validity],
                )?;
                id
            }
        };
        tx.commit()?;
        self.folder(id)?.ok_or(StoreError::Missing)
    }

    /// Store one page and move the resume cursor in the same transaction.
    pub fn save_page(
        &mut self,
        folder: &FolderRecord,
        page: &[Envelope],
        cursor: u32,
    ) -> Result<Vec<i64>, StoreError> {
        let tx = self.db.transaction()?;
        let ids = save_envelopes(&tx, &mut self.last_message, folder, page)?;
        tx.execute(
            "UPDATE folders SET sync_cursor = ?2 WHERE id = ?1",
            params![folder.id, cursor],
        )?;
        tx.commit()?;
        Ok(ids)
    }

    pub fn finish_folder_sweep(&self, folder: i64) -> Result<(), StoreError> {
        self.db.execute(
            "UPDATE folders SET initial_synced = 1, sync_cursor = NULL, needs_resync = 0
             WHERE id = ?1",
            [folder],
        )?;
        Ok(())
    }

    /// Apply one incremental pass: changed flags, new mail, removed mail and the new sync
    /// points, all or nothing. Returns the ids of the new messages.
    pub fn save_changes(
        &mut self,
        folder: &FolderRecord,
        states: &[MessageState],
        arrived: &[Envelope],
        removed: &[u32],
        state: FolderState,
    ) -> Result<Vec<i64>, StoreError> {
        let tx = self.db.transaction()?;
        {
            let mut update = tx.prepare(
                "UPDATE messages SET seen = ?3, flagged = ?4, answered = ?5, deleted = ?6
                 WHERE folder_id = ?1 AND uid = ?2 RETURNING id",
            )?;
            for MessageState { uid, flags, labels } in states {
                let id: Option<i64> = update
                    .query_row(
                        params![
                            folder.id,
                            uid,
                            flags.seen,
                            flags.flagged,
                            flags.answered,
                            flags.deleted
                        ],
                        |row| row.get(0),
                    )
                    .optional()?;
                if let (Some(id), Some(labels)) = (id, labels) {
                    save_labels(&tx, folder.account_id, id, labels)?;
                }
            }
            let mut delete =
                tx.prepare("DELETE FROM messages WHERE folder_id = ?1 AND uid = ?2")?;
            for uid in removed {
                delete.execute(params![folder.id, uid])?;
            }
        }
        let ids = save_envelopes(&tx, &mut self.last_message, folder, arrived)?;
        tx.execute(
            "UPDATE folders SET uid_next = ?2, highest_modseq = ?3 WHERE id = ?1",
            params![
                folder.id,
                state.uid_next,
                state.highest_modseq.map(|value| value.to_string())
            ],
        )?;
        tx.commit()?;
        Ok(ids)
    }

    /// Store a message from a file. `None` when it is here already; one that has no text yet is
    /// from an import that was cut off, and gets it now. It has no UID: no server
    /// knows about it, so no change of it is sent anywhere.
    pub fn import_message(
        &mut self,
        account: i64,
        mut envelope: Envelope,
    ) -> Result<Option<i64>, StoreError> {
        self.db.execute(
            "INSERT OR IGNORE INTO folders(id, account_id, name) VALUES (?1, ?2, ?3)",
            params![self.new_folder_id()?, account, IMPORTED],
        )?;
        let folder = self.folder_named(account, IMPORTED)?;
        let folder = folder.ok_or(StoreError::Missing)?;
        let tx = self.db.transaction()?;
        let headers = &envelope.headers;
        let known: Option<(i64, bool)> = tx
            .query_row(
                "SELECT id, body_fetched FROM messages WHERE folder_id = ?1 AND CASE
                     WHEN ?2 IS NULL THEN message_id IS NULL AND date IS ?3 AND subject IS ?4
                       AND size IS ?5
                     ELSE message_id = ?2 END",
                params![
                    folder.id,
                    headers.message_id,
                    headers.date,
                    headers.subject,
                    envelope.size
                ],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        if let Some((id, whole)) = known {
            return Ok((!whole).then_some(id));
        }
        // An archive is not a pile of new mail.
        envelope.flags.seen = true;
        envelope.uid = 0;
        let id = save_envelopes(&tx, &mut self.last_message, &folder, &[envelope])?[0];
        tx.execute("UPDATE messages SET uid = NULL WHERE id = ?1", [id])?;
        tx.commit()?;
        Ok(Some(id))
    }

    pub fn rename_folder(&self, folder: i64, name: &str) -> Result<(), StoreError> {
        self.db.execute(
            "UPDATE folders SET name = ?2 WHERE id = ?1",
            params![folder, name],
        )?;
        Ok(())
    }

    /// Forget a folder with its mail.
    pub fn delete_folder(&self, folder: i64) -> Result<(), StoreError> {
        self.db
            .execute("DELETE FROM folders WHERE id = ?1", [folder])?;
        Ok(())
    }

    pub fn folder_uids(&self, folder: i64) -> Result<Vec<u32>, StoreError> {
        let mut stmt = self
            .db
            .prepare("SELECT uid FROM messages WHERE folder_id = ?1 AND uid IS NOT NULL")?;
        let rows = stmt.query_map([folder], |row| row.get(0))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Drop fully synchronized folders the server no longer lists, and labels that are gone with
    /// them: a label is a folder there. Returns how many of both.
    pub fn prune_folders(&mut self, account: i64, listed: &[Mailbox]) -> Result<usize, StoreError> {
        let tx = self.db.transaction()?;
        let local: Vec<(i64, String)> = tx
            .prepare("SELECT id, name FROM folders WHERE account_id = ?1 AND initial_synced = 1")?
            .query_map([account], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        let mut pruned = 0;
        for (id, name) in local {
            if !listed.iter().any(|mailbox| mailbox.name == name) {
                pruned += 1;
                // Mail from files is only here, so it stays, in a folder that is only here.
                tx.execute(
                    "DELETE FROM messages WHERE folder_id = ?1 AND uid IS NOT NULL",
                    [id],
                )?;
                tx.execute(
                    "UPDATE folders SET uid_validity = NULL, uid_next = NULL, highest_modseq = NULL,
                         sync_cursor = NULL, initial_synced = 0, role = NULL WHERE id = ?1",
                    [id],
                )?;
                tx.execute(
                    "DELETE FROM folders WHERE id = ?1
                       AND NOT EXISTS (SELECT 1 FROM messages WHERE folder_id = ?1)",
                    [id],
                )?;
            }
        }
        let unused: Vec<(i64, String)> = tx
            .prepare(
                "SELECT id, name FROM labels WHERE account_id = ?1
                   AND NOT EXISTS (SELECT 1 FROM message_labels WHERE label_id = labels.id)",
            )?
            .query_map([account], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        for (id, name) in unused {
            // One that is only empty can still be given to a message.
            if !listed.iter().any(|mailbox| mailbox.name == name) {
                pruned += tx.execute("DELETE FROM labels WHERE id = ?1", [id])?;
            }
        }
        tx.commit()?;
        Ok(pruned)
    }
}

fn folder_row(row: &Row<'_>) -> rusqlite::Result<FolderRecord> {
    Ok(FolderRecord {
        id: row.get(0)?,
        account_id: row.get(1)?,
        name: row.get(2)?,
        role: row.get(3)?,
        uid_validity: row.get(4)?,
        uid_next: row.get(5)?,
        highest_modseq: row
            .get::<_, Option<String>>(6)?
            .and_then(|value| value.parse().ok()),
        sync_cursor: row.get(7)?,
        initial_synced: row.get(8)?,
    })
}

fn save_envelopes(
    tx: &Transaction<'_>,
    last: &mut i64,
    folder: &FolderRecord,
    page: &[Envelope],
) -> rusqlite::Result<Vec<i64>> {
    let mut upsert = tx.prepare(
        "INSERT INTO messages(account_id, folder_id, uid, message_id, in_reply_to, reference_ids,
             subject, from_name, from_address, to_addresses, date, seen, flagged, answered, deleted,
             has_attachments, size, list_id, id)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18,
             (SELECT max(coalesce(max(id), 0), ?19) + 1 FROM messages))
         ON CONFLICT(folder_id, uid) DO UPDATE SET
             message_id = excluded.message_id, in_reply_to = excluded.in_reply_to,
             reference_ids = excluded.reference_ids, subject = excluded.subject,
             from_name = excluded.from_name, from_address = excluded.from_address,
             to_addresses = excluded.to_addresses, date = excluded.date, seen = excluded.seen,
             flagged = excluded.flagged, answered = excluded.answered, deleted = excluded.deleted,
             has_attachments = excluded.has_attachments, size = excluded.size,
             list_id = coalesce(excluded.list_id, list_id)
         RETURNING id",
    )?;
    let mut ids = Vec::with_capacity(page.len());
    for envelope in page {
        let headers = &envelope.headers;
        let from = headers.from.first();
        let id: i64 = upsert.query_row(
            params![
                folder.account_id,
                folder.id,
                envelope.uid,
                headers.message_id,
                headers.in_reply_to,
                headers.references,
                headers.subject,
                from.and_then(|sender| sender.name.as_deref()),
                from.map(|sender| sender.address.as_str()),
                addresses_json(tx, &headers.to)?,
                headers.date,
                envelope.flags.seen,
                envelope.flags.flagged,
                envelope.flags.answered,
                envelope.flags.deleted,
                envelope.attachments.iter().any(|part| !part.inline),
                envelope.size,
                headers.list_id,
                *last,
            ],
            |row| row.get(0),
        )?;
        *last = id.max(*last);
        // Nobody wants to be offered the address of a spammer.
        if folder.role.as_deref() != Some(FolderRole::Junk.as_str()) {
            save_contacts(
                tx,
                folder.account_id,
                headers.from.iter().chain(&headers.to),
            )?;
        }
        if let Some(labels) = &envelope.labels {
            save_labels(tx, folder.account_id, id, labels)?;
        }
        // Once the body is here, the rows describe the real files and must stay.
        let fetched: bool = tx.query_row(
            "SELECT body_fetched FROM messages WHERE id = ?1",
            [id],
            |row| row.get(0),
        )?;
        if !fetched {
            save_attachments(tx, id, envelope)?;
        }
        ids.push(id);
    }
    Ok(ids)
}

/// `[{"name":…,"address":…}]`, the shape the interface reads. SQLite does the escaping.
fn addresses_json(db: &Connection, list: &[Address]) -> rusqlite::Result<Option<String>> {
    if list.is_empty() {
        return Ok(None);
    }
    let mut stmt = db.prepare_cached("SELECT json_object('name', ?1, 'address', ?2)")?;
    let items = list
        .iter()
        .map(|entry| stmt.query_row(params![entry.name, entry.address], |row| row.get(0)))
        .collect::<rusqlite::Result<Vec<String>>>()?;
    Ok(Some(format!("[{}]", items.join(","))))
}

fn save_contacts<'a>(
    tx: &Transaction<'_>,
    account: i64,
    people: impl Iterator<Item = &'a Address>,
) -> rusqlite::Result<()> {
    let mut stmt = tx.prepare_cached(
        "INSERT INTO contacts(account_id, email, name) VALUES (?1, ?2, ?3)
         ON CONFLICT(account_id, email) DO UPDATE SET name = coalesce(name, excluded.name),
           online = min(online, 1)",
    )?;
    for person in people.filter(|person| !person.address.is_empty()) {
        stmt.execute(params![account, person.address.to_lowercase(), person.name])?;
    }
    Ok(())
}

fn save_labels(
    tx: &Transaction<'_>,
    account: i64,
    message: i64,
    labels: &[String],
) -> rusqlite::Result<()> {
    tx.execute(
        "DELETE FROM message_labels WHERE message_id = ?1",
        [message],
    )?;
    for name in labels.iter().filter(|name| !name.starts_with('\\')) {
        let label: i64 = tx.query_row(
            "INSERT INTO labels(account_id, name) VALUES (?1, ?2)
             ON CONFLICT(account_id, name) DO UPDATE SET name = excluded.name RETURNING id",
            params![account, name],
            |row| row.get(0),
        )?;
        tx.execute(
            "INSERT OR IGNORE INTO message_labels(message_id, label_id) VALUES (?1, ?2)",
            params![message, label],
        )?;
    }
    Ok(())
}

fn save_attachments(
    tx: &Transaction<'_>,
    message: i64,
    envelope: &Envelope,
) -> rusqlite::Result<()> {
    tx.execute("DELETE FROM attachments WHERE message_id = ?1", [message])?;
    let mut insert = tx.prepare_cached(
        "INSERT INTO attachments(message_id, filename, mime_type, size, content_id, part_id)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
    )?;
    for part in &envelope.attachments {
        insert.execute(params![
            message,
            part.filename,
            part.mime_type,
            part.size,
            part.content_id,
            part.part_id
        ])?;
    }
    Ok(())
}
