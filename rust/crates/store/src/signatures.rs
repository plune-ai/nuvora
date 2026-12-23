//! Mail signatures: several for an account, and at most one that new messages start with.

use crate::{MailStore, StoreError};
use nuvora_core::view::Signature;
use rusqlite::params;

impl MailStore {
    /// All signatures. In an account the default one is first.
    pub fn signatures(&self) -> Result<Vec<Signature>, StoreError> {
        let mut stmt = self.db.prepare(
            "SELECT id, account_id, name, body_html, body_text, is_default FROM signatures
             ORDER BY account_id, is_default DESC, name, id",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok(Signature {
                id: Some(row.get(0)?),
                account_id: row.get(1)?,
                name: row.get(2)?,
                html: row.get(3)?,
                text: row.get(4)?,
                is_default: row.get(5)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Add a signature, or replace the one with the same `id`.
    pub fn save_signature(&mut self, signature: &Signature) -> Result<(), StoreError> {
        let tx = self.db.transaction()?;
        if signature.is_default {
            tx.execute(
                "UPDATE signatures SET is_default = 0 WHERE account_id = ?1",
                [signature.account_id],
            )?;
        }
        tx.execute(
            "INSERT INTO signatures(id, account_id, name, body_html, body_text, is_default)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(id) DO UPDATE SET account_id = excluded.account_id, name = excluded.name,
                 body_html = excluded.body_html, body_text = excluded.body_text,
                 is_default = excluded.is_default, updated_at = CURRENT_TIMESTAMP",
            params![
                signature.id,
                signature.account_id,
                signature.name,
                signature.html,
                signature.text,
                signature.is_default
            ],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn delete_signature(&self, id: i64) -> Result<(), StoreError> {
        self.db
            .execute("DELETE FROM signatures WHERE id = ?1", [id])?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fixture;
    use rusqlite::Connection;

    #[test]
    fn an_account_has_one_default_signature_at_most() {
        let mut store = fixture(Connection::open_in_memory().unwrap()).unwrap();
        store
            .db
            .execute_batch(
                "INSERT INTO accounts(id,email,provider,auth_type) VALUES
                   (1,'a@example.test','imap','password'),(2,'b@example.test','imap','password');",
            )
            .unwrap();
        let signature = |account_id, name: &str, is_default| Signature {
            account_id,
            name: name.into(),
            is_default,
            ..Signature::default()
        };
        store.save_signature(&signature(1, "Work", true)).unwrap();
        store.save_signature(&signature(2, "Other", true)).unwrap();
        store.save_signature(&signature(1, "Home", true)).unwrap();
        let shown = |store: &MailStore| {
            let list = store.signatures().unwrap().into_iter();
            list.map(|s| (s.name, s.is_default)).collect::<Vec<_>>()
        };
        let list = [("Home", true), ("Work", false), ("Other", true)];
        assert_eq!(shown(&store), list.map(|(name, on)| (name.to_owned(), on)));

        let mut home = store.signatures().unwrap().remove(0);
        home.is_default = false;
        home.name = "Zoo".into();
        store.save_signature(&home).unwrap();
        let list = [("Work", false), ("Zoo", false), ("Other", true)];
        assert_eq!(shown(&store), list.map(|(name, on)| (name.to_owned(), on)));
        store.delete_signature(home.id.unwrap()).unwrap();
        assert_eq!(store.signatures().unwrap().len(), 2);
    }
}
