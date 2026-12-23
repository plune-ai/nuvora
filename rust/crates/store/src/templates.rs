//! Texts that a person writes once and puts into messages.

use crate::{MailStore, StoreError};
use nuvora_core::view::Template;
use rusqlite::params;

impl MailStore {
    /// All templates, the oldest first.
    pub fn templates(&self) -> Result<Vec<Template>, StoreError> {
        let mut stmt = self
            .db
            .prepare("SELECT id, name, subject, body FROM templates ORDER BY id")?;
        let rows = stmt.query_map([], |row| {
            Ok(Template {
                id: Some(row.get(0)?),
                name: row.get(1)?,
                subject: row.get(2)?,
                text: row.get(3)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Add a template, or replace the one with the same `id`.
    pub fn save_template(&self, template: &Template) -> Result<(), StoreError> {
        self.db.execute(
            "INSERT INTO templates(id, name, subject, body) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(id) DO UPDATE SET name = excluded.name, subject = excluded.subject,
                 body = excluded.body",
            params![template.id, template.name, template.subject, template.text],
        )?;
        Ok(())
    }

    pub fn delete_template(&self, id: i64) -> Result<(), StoreError> {
        self.db
            .execute("DELETE FROM templates WHERE id = ?1", [id])?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fixture;
    use rusqlite::Connection;

    #[test]
    fn a_template_is_added_changed_and_deleted() {
        let store = fixture(Connection::open_in_memory().unwrap()).unwrap();
        let mut template = Template {
            id: None,
            name: "Invoice".into(),
            subject: "Invoice for {month}".into(),
            text: "Hello {first_name}".into(),
        };
        store.save_template(&template).unwrap();
        store.save_template(&template).unwrap();
        template.id = store.templates().unwrap()[0].id;
        template.text = "Привіт".into();
        store.save_template(&template).unwrap();
        let kept = store.templates().unwrap();
        assert_eq!((kept.len(), &kept[0]), (2, &template));
        store.delete_template(template.id.unwrap()).unwrap();
        assert_eq!(store.templates().unwrap(), kept[1..]);
    }
}
