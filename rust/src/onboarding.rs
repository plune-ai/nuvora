//! Offline rehearsal only: this module records synthetic mailbox metadata.
//! It has no socket, password, authentication, sync, or delivery interface.

use crate::{MailStore, demo::DEMO_APPLICATION_ID};
use rusqlite::{OptionalExtension, params};

pub struct RehearsalServer {
    pub host: String,
    pub port: u16,
    pub secure: bool,
}

pub struct RehearsalAccount {
    pub email: String,
    pub display_name: Option<String>,
    pub imap: RehearsalServer,
    pub smtp: RehearsalServer,
}

#[derive(Debug)]
pub enum RehearsalError {
    NotSynthetic,
    TestAddress,
    LoopbackOnly,
    InvalidName,
    Duplicate,
    Database(rusqlite::Error),
}

impl std::fmt::Display for RehearsalError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::NotSynthetic => "Test accounts require the synthetic Rust profile.",
            Self::TestAddress => "Use a fake address ending in .test.",
            Self::LoopbackOnly => {
                "Use test server 127.0.0.1 and non-zero ports. No connection is attempted."
            }
            Self::InvalidName => {
                "The display name must be no more than 256 bytes and contain no control characters."
            }
            Self::Duplicate => "A test account with this address already exists.",
            Self::Database(_) => "The local test account could not be saved.",
        })
    }
}

impl std::error::Error for RehearsalError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Database(error) => Some(error),
            _ => None,
        }
    }
}

impl From<rusqlite::Error> for RehearsalError {
    fn from(error: rusqlite::Error) -> Self {
        Self::Database(error)
    }
}

fn normalize_email(input: &str) -> Result<String, RehearsalError> {
    let email = input.trim().to_ascii_lowercase();
    let Some((local, domain)) = email.split_once('@') else {
        return Err(RehearsalError::TestAddress);
    };
    let valid_local = !local.is_empty()
        && local.len() <= 64
        && !local.starts_with('.')
        && !local.ends_with('.')
        && !local.contains("..")
        && local
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-' | b'+'));
    let valid_domain = domain.ends_with(".test")
        && domain.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        });
    if !valid_local || !valid_domain || email.len() > 254 {
        return Err(RehearsalError::TestAddress);
    }
    Ok(email)
}

impl MailStore {
    pub fn add_rehearsal_account(
        &mut self,
        input: &RehearsalAccount,
    ) -> Result<i64, RehearsalError> {
        let application: i32 = self
            .db
            .pragma_query_value(None, "application_id", |row| row.get(0))?;
        if application != DEMO_APPLICATION_ID {
            return Err(RehearsalError::NotSynthetic);
        }
        let email = normalize_email(&input.email)?;
        if [&input.imap, &input.smtp]
            .iter()
            .any(|server| server.host != "127.0.0.1" || server.port == 0)
        {
            return Err(RehearsalError::LoopbackOnly);
        }
        let display_name = input
            .display_name
            .as_deref()
            .map(str::trim)
            .filter(|name| !name.is_empty());
        if display_name.is_some_and(|name| name.len() > 256 || name.chars().any(char::is_control)) {
            return Err(RehearsalError::InvalidName);
        }
        let tx = self.db.transaction()?;
        let id = tx
            .query_row(
                "INSERT INTO accounts(email, display_name, provider, auth_type,
                imap_host, imap_port, imap_secure, smtp_host, smtp_port, smtp_secure)
             VALUES (?1, ?2, 'imap', 'password', ?3, ?4, ?5, ?6, ?7, ?8)
             ON CONFLICT(email) DO NOTHING RETURNING id",
                params![
                    email,
                    display_name,
                    input.imap.host,
                    input.imap.port,
                    input.imap.secure,
                    input.smtp.host,
                    input.smtp.port,
                    input.smtp.secure
                ],
                |row| row.get::<_, i64>(0),
            )
            .optional()?
            .ok_or(RehearsalError::Duplicate)?;
        tx.execute(
            "INSERT INTO folders(account_id, name, role)
             VALUES (?1, 'INBOX', 'inbox'), (?1, 'Archive', 'archive'), (?1, 'Drafts', 'drafts')",
            [id],
        )?;
        tx.commit()?;
        Ok(id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::demo::open_synthetic_profile;
    use std::fs;

    #[test]
    fn validates_and_creates_empty_synthetic_account_atomically() {
        let directory = std::env::temp_dir().join(format!(
            "nuvora-account-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&directory).unwrap();
        let file = directory.join("profile.sqlite");
        let mut account = RehearsalAccount {
            email: "  Demo@Example.test  ".into(),
            display_name: Some("Offline demo".into()),
            imap: RehearsalServer {
                host: "127.0.0.1".into(),
                port: 1993,
                secure: true,
            },
            smtp: RehearsalServer {
                host: "127.0.0.1".into(),
                port: 1465,
                secure: true,
            },
        };
        let id;
        {
            let mut store = open_synthetic_profile(&file).unwrap();
            account.imap.host = "localhost".into();
            assert!(matches!(
                store.add_rehearsal_account(&account),
                Err(RehearsalError::LoopbackOnly)
            ));
            account.imap.host = "127.0.0.1".into();
            let email = std::mem::replace(&mut account.email, "not-an-address".into());
            assert!(matches!(
                store.add_rehearsal_account(&account),
                Err(RehearsalError::TestAddress)
            ));
            account.email = email;
            store
                .db
                .execute_batch(
                    "CREATE TEMP TRIGGER fail_rehearsal BEFORE INSERT ON folders
                 WHEN new.role = 'archive' BEGIN SELECT RAISE(ABORT, 'test folder failure'); END;",
                )
                .unwrap();
            assert!(store.add_rehearsal_account(&account).is_err());
            assert_eq!(store.list_accounts().unwrap().len(), 2);
            store
                .db
                .execute_batch("DROP TRIGGER fail_rehearsal")
                .unwrap();
            id = store.add_rehearsal_account(&account).unwrap();
            assert!(matches!(
                store.add_rehearsal_account(&account),
                Err(RehearsalError::Duplicate)
            ));
            assert_eq!(store.list_folders(id).unwrap().len(), 3);
            assert!(store.list_inbox(Some(id)).unwrap().is_empty());
        }
        {
            let reopened = open_synthetic_profile(&file).unwrap();
            let account = reopened
                .list_accounts()
                .unwrap()
                .into_iter()
                .find(|a| a.id == id)
                .unwrap();
            assert_eq!(account.email, "demo@example.test");
            assert_eq!(account.display_name.as_deref(), Some("Offline demo"));
            assert_eq!(reopened.list_folders(id).unwrap().len(), 3);
            assert_eq!(
                reopened
                    .db
                    .query_row("SELECT count(*) FROM account_secrets", [], |r| r
                        .get::<_, i64>(0))
                    .unwrap(),
                0
            );
            assert_eq!(
                reopened
                    .db
                    .query_row("SELECT count(*) FROM outbox_queue", [], |r| r
                        .get::<_, i64>(0))
                    .unwrap(),
                3
            );
        }
        fs::remove_file(file).unwrap();
        fs::remove_dir(directory).unwrap();
    }
}
