//! The writable mail profile: the shipped schema, applied in order and never edited.

use crate::{MIGRATIONS, MailStore, StoreError, applied_migrations};
use rusqlite::{Connection, params};
use std::{path::Path, time::Duration};

impl MailStore {
    /// Open the profile at `path`, creating it when absent and applying pending migrations.
    /// A database written by a newer version is refused and left untouched.
    pub fn open_profile(path: impl AsRef<Path>) -> Result<Self, StoreError> {
        Self::prepare(Connection::open(path)?)
    }

    /// An empty profile that lives in memory only.
    pub fn in_memory() -> Result<Self, StoreError> {
        Self::prepare(Connection::open_in_memory()?)
    }

    fn prepare(mut db: Connection) -> Result<Self, StoreError> {
        db.busy_timeout(Duration::from_secs(5))?;
        db.pragma_update(None, "journal_mode", "WAL")?;
        db.pragma_update(None, "foreign_keys", true)?;
        migrate(&mut db)?;
        let sql = "SELECT coalesce(max(id), 0) FROM messages";
        let last_message = db.query_row(sql, [], |row| row.get(0))?;
        Ok(Self { db, last_message })
    }
}

pub(crate) fn migrate(db: &mut Connection) -> Result<(), StoreError> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS schema_migrations (
            version INTEGER PRIMARY KEY,
            name TEXT NOT NULL,
            applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        )",
    )?;
    let applied = applied_migrations(db)?;
    for (index, (name, sql)) in MIGRATIONS.iter().enumerate().skip(applied) {
        let step = db.transaction()?;
        step.execute_batch(sql)?;
        step.execute(
            "INSERT INTO schema_migrations(version, name) VALUES (?1, ?2)",
            params![index as i64 + 1, name],
        )?;
        step.commit()?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn applies_only_the_missing_migrations_and_refuses_a_newer_profile() {
        let mut db = Connection::open_in_memory().unwrap();
        db.execute_batch(
            "CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, name TEXT NOT NULL,
                applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);",
        )
        .unwrap();
        for (index, (name, sql)) in MIGRATIONS.iter().enumerate().take(8) {
            db.execute_batch(sql).unwrap();
            db.execute(
                "INSERT INTO schema_migrations(version, name) VALUES (?1, ?2)",
                params![index as i64 + 1, name],
            )
            .unwrap();
        }
        db.execute(
            "INSERT INTO accounts(email, provider, auth_type) VALUES ('a@example.test','imap','password')",
            [],
        )
        .unwrap();
        migrate(&mut db).unwrap();
        migrate(&mut db).unwrap();
        assert_eq!(applied_migrations(&db).unwrap(), MIGRATIONS.len());
        let kept: i64 = db
            .query_row("SELECT count(*) FROM accounts", [], |row| row.get(0))
            .unwrap();
        assert_eq!(kept, 1);

        db.execute(
            "INSERT INTO schema_migrations(version, name) VALUES (?1, 'future')",
            [MIGRATIONS.len() as i64 + 1],
        )
        .unwrap();
        assert!(matches!(
            migrate(&mut db),
            Err(StoreError::IncompatibleHistory)
        ));
    }
}
