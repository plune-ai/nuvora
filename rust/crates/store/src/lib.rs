//! The local mail store: the shipped SQLite schema, reads for the interface, and the writes
//! that synchronization and mailbox actions make. It opens no connection and holds no secret.

mod accounts;
mod actions;
mod apps;
mod backup;
mod bodies;
mod calendar;
mod contacts;
mod lists;
mod mailbox;
mod outbox;
mod profile;
mod rules;
mod search;
mod settings;
mod signatures;
mod templates;
mod threads;
pub use accounts::{AccountSettings, AuthType, NewAccount};
pub use actions::{Operation, QueuedOperation};
pub use backup::{
    ATTACHMENTS, BackupError, DATABASE, back_up, finish_restore, move_profile, stage_restore,
};
pub use bodies::{Body, MessageLocation, SavedFile, StoredAttachment, StoredMessage};
pub use calendar::EventRecord;
pub use lists::{InboxCursor, InboxPage};
pub use mailbox::{FolderRecord, FolderState, IMPORTED};
pub use nuvora_core::view::{
    AttachmentSearchHit, InboxRow, Lane, LocalFlags, MailAccount, MailFolder, MailLabel,
    SearchFilters,
};
pub use outbox::{
    DeliveryOutcome, OutboxCounts, QueuedSend, RecoveredSends, ScheduledSendSummary, SendClaim,
};

use rusqlite::{Connection, OpenFlags};
use std::{error::Error, fmt, path::Path};

const MIGRATIONS: &[(&str, &str)] = &[
    (
        "init",
        include_str!("../../../../src/main/db/migrations/001_init.sql"),
    ),
    (
        "account_secrets",
        include_str!("../../../../src/main/db/migrations/002_account_secrets.sql"),
    ),
    (
        "folder_sync_state",
        include_str!("../../../../src/main/db/migrations/003_folder_sync_state.sql"),
    ),
    (
        "sync_checkpoint",
        include_str!("../../../../src/main/db/migrations/004_sync_checkpoint.sql"),
    ),
    (
        "message_flags",
        include_str!("../../../../src/main/db/migrations/005_message_flags.sql"),
    ),
    (
        "messages_fts",
        include_str!("../../../../src/main/db/migrations/006_messages_fts.sql"),
    ),
    (
        "attachments_fts",
        include_str!("../../../../src/main/db/migrations/007_attachments_fts.sql"),
    ),
    (
        "gmail_labels",
        include_str!("../../../../src/main/db/migrations/008_gmail_labels.sql"),
    ),
    (
        "message_snooze",
        include_str!("../../../../src/main/db/migrations/009_message_snooze.sql"),
    ),
    (
        "outbox_schedule",
        include_str!("../../../../src/main/db/migrations/010_outbox_schedule.sql"),
    ),
    (
        "rules",
        include_str!("../../../../src/main/db/migrations/011_rules.sql"),
    ),
    (
        "signatures",
        include_str!("../../../../src/main/db/migrations/012_signatures.sql"),
    ),
    (
        "contact_groups",
        include_str!("../../../../src/main/db/migrations/013_contact_groups.sql"),
    ),
    (
        "integrations",
        include_str!("../../../../src/main/db/migrations/014_integrations.sql"),
    ),
    (
        "calendar_events",
        include_str!("../../../../src/main/db/migrations/015_calendar_events.sql"),
    ),
    (
        "remove_google_calendar_builtin",
        include_str!("../../../../src/main/db/migrations/016_remove_google_calendar_builtin.sql"),
    ),
    (
        "message_list_id",
        include_str!("../../../../src/main/db/migrations/017_message_list_id.sql"),
    ),
    (
        "calendar_series",
        include_str!("../migrations/018_calendar_series.sql"),
    ),
    ("settings", include_str!("../migrations/019_settings.sql")),
    (
        "online_contacts",
        include_str!("../migrations/020_online_contacts.sql"),
    ),
    (
        "calendar_servers",
        include_str!("../migrations/021_calendar_servers.sql"),
    ),
    ("templates", include_str!("../migrations/022_templates.sql")),
];
/// The first ones, which a database of the earlier app has too.
const LEGACY: usize = 17;

#[derive(Debug)]
pub enum StoreError {
    Sql(rusqlite::Error),
    IncompatibleHistory,
    InvalidPageSize,
    DuplicateAccount,
    Missing,
}

impl fmt::Display for StoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Sql(_) => f.write_str("SQLite operation failed"),
            Self::IncompatibleHistory => f.write_str("unsupported Nuvora schema migration history"),
            Self::InvalidPageSize => f.write_str("Inbox page size must be in 1..=200"),
            Self::DuplicateAccount => f.write_str("this account is already added"),
            Self::Missing => f.write_str("the record no longer exists"),
        }
    }
}

impl Error for StoreError {
    fn source(&self) -> Option<&(dyn Error + 'static)> {
        match self {
            Self::Sql(error) => Some(error),
            _ => None,
        }
    }
}
impl From<rusqlite::Error> for StoreError {
    fn from(value: rusqlite::Error) -> Self {
        Self::Sql(value)
    }
}

pub struct MailStore {
    db: Connection,
}

impl MailStore {
    /// Validate a legacy snapshot without creating or modifying its database.
    /// An offline snapshot must include any uncheckpointed WAL data before copying.
    pub fn open_snapshot(path: impl AsRef<Path>) -> Result<Self, StoreError> {
        let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        db.pragma_update(None, "query_only", true)?;
        check_history(&db)?;
        Ok(Self { db })
    }
}

/// How many shipped migrations a database has. Anything but an exact prefix is refused.
fn applied_migrations(db: &Connection) -> Result<usize, StoreError> {
    let mut stmt = db.prepare("SELECT version, name FROM schema_migrations ORDER BY version")?;
    let rows = stmt
        .query_map([], |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let known = rows.len() <= MIGRATIONS.len()
        && rows.iter().zip(MIGRATIONS).enumerate().all(
            |(index, ((version, name), (expected, _)))| {
                *version == index as i64 + 1 && name == expected
            },
        );
    if known {
        Ok(rows.len())
    } else {
        Err(StoreError::IncompatibleHistory)
    }
}

fn check_history(db: &Connection) -> Result<(), StoreError> {
    if applied_migrations(db)? >= LEGACY {
        Ok(())
    } else {
        Err(StoreError::IncompatibleHistory)
    }
}

/// Boot a synthetic in-memory store through exactly the shipped SQL. No file or
/// live profile is touched and no network account is created.
pub fn verify_shipped_schema() -> Result<usize, StoreError> {
    let db = Connection::open_in_memory()?;
    let store = fixture(db)?;
    store.list_inbox(None)?;
    Ok(MIGRATIONS.len())
}

fn fixture(mut db: Connection) -> Result<MailStore, StoreError> {
    db.pragma_update(None, "foreign_keys", true)?;
    profile::migrate(&mut db)?;
    Ok(MailStore { db })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn applies_all_legacy_migrations_with_fts_enabled() {
        let store = fixture(Connection::open_in_memory().unwrap()).unwrap();
        assert_eq!(verify_shipped_schema().unwrap(), 22);
        let count: i64 = store.db.query_row(
            "SELECT count(*) FROM sqlite_schema WHERE name IN ('messages_fts', 'attachments_fts')",
            [],
            |row| row.get(0),
        ).unwrap();
        assert_eq!(count, 2);
        assert!(store.list_inbox(None).unwrap().is_empty());
    }

    #[test]
    fn returns_newest_visible_inbox_rows_with_stable_ties_and_account_filter() {
        let store = fixture(Connection::open_in_memory().unwrap()).unwrap();
        store.db.execute_batch(
            "INSERT INTO accounts(id,email,provider,auth_type) VALUES
                (1,'alpha@example.test','imap','password'),(2,'beta@example.test','imap','password');
             INSERT INTO folders(id,account_id,name) VALUES (1,1,'INBOX'),(2,2,'INBOX'),(3,1,'Archive');
             INSERT INTO messages(id,account_id,folder_id,date,deleted,snooze_until) VALUES
                (1,1,1,100,0,NULL),(2,2,2,100,0,NULL),(3,1,1,NULL,0,NULL),
                (4,1,1,200,1,NULL),(5,1,1,200,0,300),(6,1,3,200,0,NULL),
                (7,1,2,200,0,NULL);",
        ).unwrap();
        let ids = |rows: Vec<InboxRow>| rows.into_iter().map(|row| row.id).collect::<Vec<_>>();
        assert_eq!(ids(store.list_inbox(None).unwrap()), [2, 1, 3]);
        assert_eq!(ids(store.list_inbox(Some(1)).unwrap()), [1, 3]);
        assert!(store.list_inbox(Some(3)).unwrap().is_empty());
    }

    #[test]
    fn inbox_pages_cross_equal_dates_and_nulls_without_skips() {
        let store = fixture(Connection::open_in_memory().unwrap()).unwrap();
        store.db.execute_batch(
            "INSERT INTO accounts(id,email,provider,auth_type) VALUES
                (1,'alpha@example.test','imap','password'),(2,'beta@example.test','imap','password');
             INSERT INTO folders(id,account_id,name) VALUES (1,1,'INBOX'),(2,2,'INBOX');
             INSERT INTO messages(id,account_id,folder_id,date,deleted,snooze_until) VALUES
                (1,1,1,100,0,NULL),(2,2,2,100,0,NULL),(3,1,1,NULL,0,NULL),
                (4,1,1,NULL,0,NULL),(5,1,1,500,1,NULL),(6,1,1,400,0,600),
                (7,1,2,400,0,NULL);",
        ).unwrap();
        for (account, expected) in [(None, vec![2, 1, 4, 3]), (Some(1), vec![1, 4, 3])] {
            let mut cursor = None;
            for (i, id) in expected.iter().enumerate() {
                let page = store.inbox_page(account, cursor, 1).unwrap();
                assert_eq!(page.rows.len(), 1);
                assert_eq!(page.rows[0].id, *id);
                assert_eq!(page.next.is_some(), i + 1 < expected.len());
                cursor = page.next;
            }
        }
        let exact = store.inbox_page(None, None, 4).unwrap();
        assert_eq!(exact.rows.len(), 4);
        assert_eq!(exact.next, None);
        let empty = store.inbox_page(Some(99), None, 5).unwrap();
        assert!(empty.rows.is_empty());
        assert_eq!(empty.next, None);
        for size in [0, 201] {
            assert!(matches!(
                store.inbox_page(None, None, size),
                Err(StoreError::InvalidPageSize)
            ));
        }
    }

    #[test]
    fn rejects_unknown_or_incomplete_schema() {
        let store = fixture(Connection::open_in_memory().unwrap()).unwrap();
        store
            .db
            .execute("DELETE FROM schema_migrations WHERE version=10", [])
            .unwrap();
        assert!(matches!(
            check_history(&store.db),
            Err(StoreError::IncompatibleHistory)
        ));
        let store = fixture(Connection::open_in_memory().unwrap()).unwrap();
        // A database of the earlier app stops at version 17 and is complete.
        let last = "DELETE FROM schema_migrations WHERE version > 17";
        store.db.execute(last, []).unwrap();
        check_history(&store.db).unwrap();
        let store = fixture(Connection::open_in_memory().unwrap()).unwrap();
        store
            .db
            .execute(
                "INSERT INTO schema_migrations(version,name) VALUES (23,'future')",
                [],
            )
            .unwrap();
        assert!(matches!(
            check_history(&store.db),
            Err(StoreError::IncompatibleHistory)
        ));
    }

    #[test]
    fn opening_snapshot_is_read_only_and_does_not_create_missing_files() {
        let dir = std::env::temp_dir().join(format!(
            "nuvora-rust-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir(&dir).unwrap();
        let path = dir.join("synthetic.sqlite");
        assert!(MailStore::open_snapshot(&path).is_err());
        assert!(!path.exists());
        drop(fixture(Connection::open(&path).unwrap()).unwrap());
        let before = std::fs::read(&path).unwrap();
        let store = MailStore::open_snapshot(&path).unwrap();
        assert!(
            store
                .db
                .execute("DELETE FROM schema_migrations", [])
                .is_err()
        );
        assert!(store.list_inbox(None).unwrap().is_empty());
        drop(store);
        assert_eq!(std::fs::read(&path).unwrap(), before);
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }
}
