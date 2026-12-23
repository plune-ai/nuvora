//! Message bodies and attachment files, fetched on demand and cached.

use crate::{MailStore, StoreError};
use nuvora_core::Address;
use rusqlite::{OptionalExtension, params};
use std::path::PathBuf;

/// Where a message lives on the server, for fetching its body.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MessageLocation {
    pub account_id: i64,
    pub folder: String,
    pub uid: u32,
    pub uid_validity: Option<u32>,
    pub body_fetched: bool,
}

#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct Body {
    pub text: Option<String>,
    pub html: Option<String>,
    pub list_id: Option<String>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StoredMessage {
    pub account_id: i64,
    pub message_id: Option<String>,
    pub references: Option<String>,
    pub subject: Option<String>,
    pub from: Vec<Address>,
    pub to: Vec<Address>,
    pub date: Option<i64>,
    pub text: Option<String>,
    pub html: Option<String>,
    pub fetched: bool,
    pub seen: bool,
    pub attachments: Vec<StoredAttachment>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StoredAttachment {
    pub id: i64,
    pub message_id: i64,
    pub filename: Option<String>,
    pub mime_type: Option<String>,
    pub size: Option<i64>,
    pub content_id: Option<String>,
    pub storage_path: Option<PathBuf>,
}

/// An attachment written to disk.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SavedFile {
    pub filename: Option<String>,
    pub mime_type: Option<String>,
    pub content_id: Option<String>,
    pub size: i64,
    pub path: PathBuf,
}

const SNIPPET_CHARS: usize = 200;

impl MailStore {
    pub fn locate(&self, message: i64) -> Result<Option<MessageLocation>, StoreError> {
        Ok(self
            .db
            .query_row(
                "SELECT m.account_id, f.name, m.uid, f.uid_validity, m.body_fetched
                 FROM messages m JOIN folders f ON f.id = m.folder_id
                 WHERE m.id = ?1 AND m.uid IS NOT NULL",
                [message],
                |row| {
                    Ok(MessageLocation {
                        account_id: row.get(0)?,
                        folder: row.get(1)?,
                        uid: row.get(2)?,
                        uid_validity: row.get(3)?,
                        body_fetched: row.get(4)?,
                    })
                },
            )
            .optional()?)
    }

    pub fn message(&self, id: i64) -> Result<Option<StoredMessage>, StoreError> {
        let message = self
            .db
            .query_row(
                "SELECT account_id, message_id, reference_ids, subject, from_name, from_address,
                     to_addresses, date, body_text, body_html, body_fetched, seen
                 FROM messages WHERE id = ?1",
                [id],
                |row| {
                    let name = row.get(4)?;
                    let from: Option<String> = row.get(5)?;
                    let to: Option<String> = row.get(6)?;
                    Ok(StoredMessage {
                        account_id: row.get(0)?,
                        message_id: row.get(1)?,
                        references: row.get(2)?,
                        subject: row.get(3)?,
                        from: from
                            .map(|address| Address { name, address })
                            .into_iter()
                            .collect(),
                        // Imported mail has a plain list here instead of JSON.
                        to: to
                            .and_then(|list| serde_json::from_str(&list).ok())
                            .unwrap_or_default(),
                        date: row.get(7)?,
                        text: row.get(8)?,
                        html: row.get(9)?,
                        fetched: row.get(10)?,
                        seen: row.get(11)?,
                        attachments: Vec::new(),
                    })
                },
            )
            .optional()?;
        let Some(mut message) = message else {
            return Ok(None);
        };
        message.attachments = self.attachments(id)?;
        Ok(Some(message))
    }

    pub fn attachments(&self, message: i64) -> Result<Vec<StoredAttachment>, StoreError> {
        self.find_attachments("message_id = ?1 ORDER BY id", message)
    }

    pub fn attachment(&self, id: i64) -> Result<Option<StoredAttachment>, StoreError> {
        Ok(self.find_attachments("id = ?1", id)?.pop())
    }

    fn find_attachments(
        &self,
        filter: &str,
        value: i64,
    ) -> Result<Vec<StoredAttachment>, StoreError> {
        let mut stmt = self.db.prepare(&format!(
            "SELECT id, message_id, filename, mime_type, size, content_id, storage_path
             FROM attachments WHERE {filter}"
        ))?;
        let rows = stmt.query_map([value], |row| {
            Ok(StoredAttachment {
                id: row.get(0)?,
                message_id: row.get(1)?,
                filename: row.get(2)?,
                mime_type: row.get(3)?,
                size: row.get(4)?,
                content_id: row.get(5)?,
                storage_path: row.get::<_, Option<String>>(6)?.map(PathBuf::from),
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Cache a fetched body and its files. A row that is already known by its name or content
    /// id keeps its id, because the interface may be holding it.
    pub fn save_body(
        &mut self,
        message: i64,
        body: &Body,
        files: &[SavedFile],
    ) -> Result<(), StoreError> {
        let tx = self.db.transaction()?;
        tx.execute(
            "UPDATE messages SET body_text = ?2, body_html = ?3, snippet = ?4, body_fetched = 1,
                 list_id = coalesce(?5, list_id) WHERE id = ?1",
            params![
                message,
                body.text,
                body.html,
                body.text.as_deref().and_then(snippet),
                body.list_id
            ],
        )?;
        let mut known: Vec<(i64, Option<String>, Option<String>)> = tx
            .prepare(
                "SELECT id, filename, content_id FROM attachments WHERE message_id = ?1 ORDER BY id",
            )?
            .query_map([message], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?
            .collect::<rusqlite::Result<_>>()?;
        for file in files {
            let id = known
                .iter()
                .position(|(_, name, content_id)| {
                    *name == file.filename
                        || (content_id.is_some() && *content_id == file.content_id)
                })
                .map(|at| known.remove(at).0);
            tx.execute(
                "INSERT INTO attachments(id, message_id, filename, mime_type, size, content_id,
                     storage_path) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                 ON CONFLICT(id) DO UPDATE SET filename = excluded.filename,
                     mime_type = excluded.mime_type, size = excluded.size,
                     content_id = excluded.content_id, storage_path = excluded.storage_path",
                params![
                    id,
                    message,
                    file.filename,
                    file.mime_type,
                    file.size,
                    file.content_id,
                    file.path.to_string_lossy()
                ],
            )?;
        }
        for (id, ..) in known {
            tx.execute("DELETE FROM attachments WHERE id = ?1", [id])?;
        }
        tx.commit()?;
        Ok(())
    }
}

fn snippet(text: &str) -> Option<String> {
    // Only the start matters: a huge body must not be copied whole to keep 200 characters.
    let mut flat = String::new();
    for word in text.split_whitespace() {
        if !flat.is_empty() {
            flat.push(' ');
        }
        flat.push_str(word);
        if flat.len() >= SNIPPET_CHARS * 4 {
            break;
        }
    }
    let short: String = flat.chars().take(SNIPPET_CHARS).collect();
    (!short.is_empty()).then_some(short)
}
