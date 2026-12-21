//! Account rows. Passwords and tokens never enter the database.

use crate::{MailStore, StoreError};
use nuvora_core::ServerConfig;
use rusqlite::{ErrorCode, OptionalExtension, Row, params};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum AuthType {
    Password,
    OAuth2,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct NewAccount {
    pub email: String,
    pub display_name: Option<String>,
    /// `imap`, `gmail`, `outlook`, `yahoo` or `pop3`.
    pub provider: String,
    pub auth: AuthType,
    pub incoming: ServerConfig,
    pub smtp: ServerConfig,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AccountSettings {
    pub id: i64,
    pub email: String,
    pub display_name: Option<String>,
    pub provider: String,
    pub auth: AuthType,
    pub incoming: ServerConfig,
    pub smtp: ServerConfig,
}

impl AccountSettings {
    /// The incoming server is a POP3 server: one inbox, no folders and no flags there.
    pub fn is_pop3(&self) -> bool {
        self.provider == "pop3"
    }
}

impl MailStore {
    pub fn add_account(&self, account: &NewAccount) -> Result<i64, StoreError> {
        let auth = match account.auth {
            AuthType::Password => "password",
            AuthType::OAuth2 => "oauth2",
        };
        self.db
            .query_row(
                "INSERT INTO accounts(email, display_name, provider, auth_type,
                     imap_host, imap_port, imap_secure, smtp_host, smtp_port, smtp_secure)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10) RETURNING id",
                params![
                    account.email,
                    account.display_name,
                    account.provider,
                    auth,
                    account.incoming.host,
                    account.incoming.port,
                    account.incoming.implicit_tls,
                    account.smtp.host,
                    account.smtp.port,
                    account.smtp.implicit_tls,
                ],
                |row| row.get(0),
            )
            .map_err(|error| match error.sqlite_error_code() {
                Some(ErrorCode::ConstraintViolation) => StoreError::DuplicateAccount,
                _ => error.into(),
            })
    }

    pub fn account(&self, id: i64) -> Result<Option<AccountSettings>, StoreError> {
        Ok(self
            .db
            .query_row(
                &format!("{SELECT_ACCOUNT} WHERE id = ?1"),
                [id],
                account_row,
            )
            .optional()?)
    }

    pub fn accounts(&self) -> Result<Vec<AccountSettings>, StoreError> {
        let mut stmt = self.db.prepare(&format!("{SELECT_ACCOUNT} ORDER BY id"))?;
        let rows = stmt.query_map([], account_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Remove an account with its folders, mail and queued work.
    pub fn remove_account(&self, id: i64) -> Result<bool, StoreError> {
        Ok(self
            .db
            .execute("DELETE FROM accounts WHERE id = ?1", [id])?
            > 0)
    }
}

const SELECT_ACCOUNT: &str = "SELECT id, email, display_name, provider, auth_type,
    imap_host, imap_port, imap_secure, smtp_host, smtp_port, smtp_secure FROM accounts";

fn account_row(row: &Row<'_>) -> rusqlite::Result<AccountSettings> {
    let server = |at: usize| -> rusqlite::Result<ServerConfig> {
        Ok(ServerConfig {
            host: row.get::<_, Option<String>>(at)?.unwrap_or_default(),
            port: row.get::<_, Option<u16>>(at + 1)?.unwrap_or_default(),
            implicit_tls: row.get(at + 2)?,
        })
    };
    Ok(AccountSettings {
        id: row.get(0)?,
        email: row.get(1)?,
        display_name: row.get(2)?,
        provider: row.get(3)?,
        auth: match row.get_ref(4)?.as_str()? {
            "oauth2" => AuthType::OAuth2,
            _ => AuthType::Password,
        },
        incoming: server(5)?,
        smtp: server(8)?,
    })
}
