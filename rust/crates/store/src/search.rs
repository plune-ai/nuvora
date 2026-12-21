//! Full-text search over the mail that is on this computer.

use crate::{
    InboxRow, MailStore, StoreError,
    lists::{COLUMNS, inbox_row},
};
use rusqlite::params;
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SearchFilters {
    pub account_id: Option<i64>,
    pub folder_id: Option<i64>,
    pub date_from: Option<i64>,
    pub date_to: Option<i64>,
    pub has_attachments: bool,
}

#[derive(Debug, Eq, PartialEq, Serialize)]
pub struct SearchHit {
    #[serde(flatten)]
    pub message: InboxRow,
    /// Unescaped text with FTS mark delimiters; never render as HTML.
    pub highlight: String,
}

#[derive(Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentSearchHit {
    pub id: i64,
    pub message_id: i64,
    pub filename: String,
    pub mime_type: Option<String>,
    pub size: Option<i64>,
    /// The file is on this computer.
    pub has_file: bool,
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
        let mut query_stmt = self.db.prepare(&format!(
            "SELECT {COLUMNS},
                    snippet(messages_fts, -1, '<mark>', '</mark>', '…', 12)
             FROM messages_fts JOIN messages m ON m.id = messages_fts.rowid
             WHERE messages_fts MATCH ?1 AND m.deleted = 0
               AND (?2 IS NULL OR m.account_id = ?2)
               AND (?3 IS NULL OR m.folder_id = ?3)
               AND (?4 IS NULL OR m.date >= ?4)
               AND (?5 IS NULL OR m.date <= ?5)
               AND (NOT ?6 OR m.has_attachments = 1)
             ORDER BY bm25(messages_fts), m.date DESC, m.id DESC LIMIT 200"
        ))?;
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
                    highlight: row.get(13)?,
                })
            },
        )?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Find attachments by file name or type.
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
            "SELECT a.id, a.message_id, a.filename, a.mime_type, a.size, a.storage_path IS NOT NULL,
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
                    has_file: r.get(5)?,
                    account_id: r.get(6)?,
                    subject: r.get(7)?,
                    from_name: r.get(8)?,
                    from_address: r.get(9)?,
                    date: r.get(10)?,
                })
            },
        )?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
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
}
