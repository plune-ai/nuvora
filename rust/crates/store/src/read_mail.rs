use super::{InboxRow, MailStore, StoreError, inbox_row};
use rusqlite::{OptionalExtension, params};

#[derive(Default)]
pub struct SearchFilters {
    pub account_id: Option<i64>,
    pub folder_id: Option<i64>,
    pub date_from: Option<i64>,
    pub date_to: Option<i64>,
    pub has_attachments: bool,
}

#[derive(Debug, Eq, PartialEq)]
pub struct LocalFlags {
    pub seen: bool,
    pub flagged: bool,
}

#[derive(Debug, Eq, PartialEq)]
pub struct PlainMessage {
    pub id: i64,
    pub account_id: i64,
    pub subject: Option<String>,
    pub body_text: Option<String>,
    pub body_fetched: bool,
}

#[derive(Debug, Eq, PartialEq)]
pub struct SearchHit {
    pub message: InboxRow,
    /// Unescaped text with FTS mark delimiters; never render as HTML.
    pub highlight: String,
}

#[derive(Debug, Eq, PartialEq)]
pub struct AttachmentSearchHit {
    pub id: i64,
    pub message_id: i64,
    pub filename: String,
    pub mime_type: Option<String>,
    pub size: Option<i64>,
    pub account_id: i64,
    pub subject: Option<String>,
    pub from_name: Option<String>,
    pub from_address: Option<String>,
    pub date: Option<i64>,
}

impl MailStore {
    /// Search cached mail locally, returning just the matching headers.
    pub fn search_messages(
        &self,
        raw: &str,
        filters: &SearchFilters,
    ) -> Result<Vec<InboxRow>, StoreError> {
        Ok(self
            .search_hits(raw, filters)?
            .into_iter()
            .map(|hit| hit.message)
            .collect())
    }

    /// Legacy prefix, rank and excerpt semantics. The renderer interprets mark
    /// delimiters and uses text nodes; snippets are not trusted HTML.
    pub fn search_hits(
        &self,
        raw: &str,
        filters: &SearchFilters,
    ) -> Result<Vec<SearchHit>, StoreError> {
        let query = match_query(raw);
        if query.is_empty() {
            return Ok(Vec::new());
        }
        let mut query_stmt = self.db.prepare(
            "SELECT m.id, m.account_id, m.thread_id, m.subject, m.from_name, m.from_address,
                    m.date, m.seen, m.flagged, m.has_attachments, m.snippet,
                    snippet(messages_fts, -1, '<mark>', '</mark>', '…', 12)
             FROM messages_fts JOIN messages m ON m.id = messages_fts.rowid
             WHERE messages_fts MATCH ?1 AND m.deleted = 0
               AND (?2 IS NULL OR m.account_id = ?2)
               AND (?3 IS NULL OR m.folder_id = ?3)
               AND (?4 IS NULL OR m.date >= ?4)
               AND (?5 IS NULL OR m.date <= ?5)
               AND (NOT ?6 OR m.has_attachments = 1)
             ORDER BY bm25(messages_fts), m.date DESC, m.id DESC LIMIT 200",
        )?;
        let rows = query_stmt.query_map(
            params![
                query,
                filters.account_id,
                filters.folder_id,
                filters.date_from,
                filters.date_to,
                filters.has_attachments
            ],
            |row| {
                Ok(SearchHit {
                    message: inbox_row(row)?,
                    highlight: row.get(11)?,
                })
            },
        )?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Find attachment metadata by filename or MIME type. No cache path or bytes
    /// are read or returned, even if Electron previously cached the attachment.
    pub fn search_attachments(
        &self,
        raw: &str,
        filters: &SearchFilters,
    ) -> Result<Vec<AttachmentSearchHit>, StoreError> {
        let query = match_query(raw);
        if query.is_empty() {
            return Ok(Vec::new());
        }
        let mut stmt = self.db.prepare(
            "SELECT a.id, a.message_id, a.filename, a.mime_type, a.size,
                    m.account_id, m.subject, m.from_name, m.from_address, m.date
             FROM attachments_fts
             JOIN attachments a ON a.id = attachments_fts.rowid
             JOIN messages m ON m.id = a.message_id
             WHERE attachments_fts MATCH ?1 AND a.filename IS NOT NULL AND m.deleted = 0
               AND (?2 IS NULL OR m.account_id = ?2)
               AND (?3 IS NULL OR m.folder_id = ?3)
               AND (?4 IS NULL OR m.date >= ?4)
               AND (?5 IS NULL OR m.date <= ?5)
             ORDER BY bm25(attachments_fts), m.date DESC, a.id DESC LIMIT 200",
        )?;
        let rows = stmt.query_map(
            params![
                query,
                filters.account_id,
                filters.folder_id,
                filters.date_from,
                filters.date_to
            ],
            |r| {
                Ok(AttachmentSearchHit {
                    id: r.get(0)?,
                    message_id: r.get(1)?,
                    filename: r.get(2)?,
                    mime_type: r.get(3)?,
                    size: r.get(4)?,
                    account_id: r.get(5)?,
                    subject: r.get(6)?,
                    from_name: r.get(7)?,
                    from_address: r.get(8)?,
                    date: r.get(9)?,
                })
            },
        )?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Return cached conversation headers, newest-first as in the renderer.
    /// An unthreaded anchor opens alone; no bodies or flags are changed here.
    pub fn thread_messages(&self, account: i64, id: i64) -> Result<Vec<InboxRow>, StoreError> {
        let mut stmt = self.db.prepare(
            "SELECT m.id, m.account_id, m.thread_id, m.subject, m.from_name, m.from_address,
                    m.date, m.seen, m.flagged, m.has_attachments, m.snippet
             FROM messages AS anchor
             JOIN messages AS m ON m.account_id = anchor.account_id
               AND (m.id = anchor.id OR m.thread_id = anchor.thread_id)
             WHERE anchor.account_id = ?1 AND anchor.id = ?2 AND anchor.deleted = 0
               AND m.deleted = 0
             ORDER BY m.date DESC, m.id DESC",
        )?;
        let rows = stmt.query_map(params![account, id], inbox_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Find the account's Archive, preferring the explicit server role in the
    /// fixture, and perform the same local-only move as the folder picker.
    pub fn archive_local_message(&self, account: i64, id: i64) -> Result<bool, StoreError> {
        let folder: Option<i64> = self
            .db
            .query_row(
                "SELECT id FROM folders WHERE account_id = ?1
               AND (role = 'archive' OR lower(name) = 'archive')
             ORDER BY (role = 'archive') DESC, id ASC LIMIT 1",
                [account],
                |row| row.get(0),
            )
            .optional()?;
        match folder {
            Some(folder) => self.move_local_message(account, id, folder),
            None => Ok(false),
        }
    }

    /// Move only between Inbox and Archive on the same account. The row ID,
    /// body and flags are retained; no network action is ever queued.
    pub fn move_local_message(
        &self,
        account: i64,
        id: i64,
        folder: i64,
    ) -> Result<bool, StoreError> {
        let changed = self.db.execute(
            "UPDATE messages AS m SET folder_id = ?3
             WHERE m.account_id = ?1 AND m.id = ?2 AND m.deleted = 0
               AND m.uid IS NOT NULL AND m.folder_id <> ?3
               AND EXISTS (
                 SELECT 1 FROM folders src JOIN folders dst ON dst.account_id = src.account_id
                 WHERE src.id = m.folder_id AND src.account_id = m.account_id AND dst.id = ?3
                   AND (((src.role = 'inbox' OR upper(src.name) = 'INBOX')
                     AND (dst.role = 'archive' OR lower(dst.name) = 'archive'))
                     OR ((src.role = 'archive' OR lower(src.name) = 'archive')
                     AND (dst.role = 'inbox' OR upper(dst.name) = 'INBOX')))
               )",
            params![account, id, folder],
        )?;
        Ok(changed == 1)
    }

    /// Apply an offline flag change only; never queue an IMAP action.
    pub fn set_local_flags(
        &self,
        account: i64,
        id: i64,
        seen: Option<bool>,
        flagged: Option<bool>,
    ) -> Result<Option<LocalFlags>, StoreError> {
        Ok(self
            .db
            .query_row(
                "UPDATE messages SET seen = coalesce(?3, seen), flagged = coalesce(?4, flagged)
             WHERE account_id = ?1 AND id = ?2 AND deleted = 0 AND uid IS NOT NULL
               AND (seen <> coalesce(?3, seen) OR flagged <> coalesce(?4, flagged))
             RETURNING seen, flagged",
                params![account, id, seen, flagged],
                |row| {
                    Ok(LocalFlags {
                        seen: row.get(0)?,
                        flagged: row.get(1)?,
                    })
                },
            )
            .optional()?)
    }

    /// Read a cached message without requesting the server, changing flags or opening HTML.
    pub fn read_plain_message(
        &self,
        account: i64,
        id: i64,
    ) -> Result<Option<PlainMessage>, StoreError> {
        Ok(self
            .db
            .query_row(
                "SELECT id, account_id, subject, body_text, body_fetched FROM messages
             WHERE account_id = ?1 AND id = ?2 AND deleted = 0",
                params![account, id],
                |row| {
                    Ok(PlainMessage {
                        id: row.get(0)?,
                        account_id: row.get(1)?,
                        subject: row.get(2)?,
                        body_text: row.get(3)?,
                        body_fetched: row.get(4)?,
                    })
                },
            )
            .optional()?)
    }
}

fn match_query(raw: &str) -> String {
    raw.split(is_js_whitespace)
        .filter(|term| !term.is_empty())
        .map(|term| format!("\"{}\"*", term.replace('"', "\"\"")))
        .collect::<Vec<_>>()
        .join(" ")
}

// Same whitespace class as JavaScript /\s/ in the legacy search.
fn is_js_whitespace(c: char) -> bool {
    matches!(c, '\u{0009}'..='\u{000d}' | '\u{0020}' | '\u{00a0}' | '\u{1680}' |
        '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fixture;
    use rusqlite::Connection;

    fn mailbox() -> MailStore {
        let store = fixture(Connection::open_in_memory().unwrap()).unwrap();
        store.db.execute_batch(
            "INSERT INTO accounts(id,email,provider,auth_type) VALUES
               (1,'alpha@example.test','imap','password'),(2,'beta@example.test','imap','password');
             INSERT INTO folders(id,account_id,name) VALUES (1,1,'INBOX'),(2,2,'INBOX'),(3,1,'Archive');
             INSERT INTO messages(id,account_id,folder_id,date,subject,body_text,body_html,body_fetched,has_attachments,deleted)
             VALUES (1,1,1,100,'Quarterly report','Plain report','<p>HTML report</p>',1,1,0),
                    (2,2,2,200,'Quarterly report',NULL,NULL,0,0,0),
                    (3,1,3,300,'Quarterly report archive',NULL,NULL,0,0,0),
                    (4,1,1,400,'Quarterly report deleted',NULL,NULL,0,1,1),
                    (5,1,1,500,'Unrelated matter',NULL,NULL,0,0,0);"
        ).unwrap();
        store
    }

    #[test]
    fn search_matches_prefixes_and_honors_combined_filters() {
        let store = mailbox();
        let ids =
            |results: Vec<InboxRow>| results.into_iter().map(|row| row.id).collect::<Vec<_>>();
        let mut all = ids(store
            .search_messages("Quart repo", &SearchFilters::default())
            .unwrap());
        all.sort_unstable();
        assert_eq!(all, [1, 2, 3]);
        let filters = SearchFilters {
            account_id: Some(1),
            folder_id: Some(1),
            date_from: Some(100),
            date_to: Some(100),
            has_attachments: true,
        };
        assert_eq!(
            ids(store
                .search_messages("Quart\u{feff}repo", &filters)
                .unwrap()),
            [1]
        );
        for query in ["  ", "Quart OR Unrelated", "NEAR(foo, bar)", "\""] {
            assert!(
                store
                    .search_messages(query, &SearchFilters::default())
                    .unwrap()
                    .is_empty()
            );
        }
    }

    #[test]
    fn read_only_returns_plain_cached_body_for_the_selected_account() {
        let store = mailbox();
        assert_eq!(
            store
                .read_plain_message(1, 1)
                .unwrap()
                .unwrap()
                .body_text
                .as_deref(),
            Some("Plain report")
        );
        assert!(
            !store
                .read_plain_message(2, 2)
                .unwrap()
                .unwrap()
                .body_fetched
        );
        assert!(store.read_plain_message(2, 1).unwrap().is_none());
        assert!(store.read_plain_message(1, 4).unwrap().is_none());
        let seen: i64 = store
            .db
            .query_row("SELECT seen FROM messages WHERE id=1", [], |row| row.get(0))
            .unwrap();
        assert_eq!(seen, 0);
    }
}
