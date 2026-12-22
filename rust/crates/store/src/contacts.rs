//! People from the mail, their groups, and how often they write.

use crate::{MailStore, StoreError};
use nuvora_core::view::Contact;
use rusqlite::{OptionalExtension, params};
use std::collections::HashMap;

impl MailStore {
    /// All contacts, the ones who wrote last first. How often somebody writes is counted from the
    /// mail each time: a stored number would drift from it.
    pub fn contacts(&self) -> Result<Vec<Contact>, StoreError> {
        let mut groups = HashMap::<i64, Vec<String>>::new();
        let mut stmt = self.db.prepare(
            "SELECT m.contact_id, g.name FROM contact_group_members m
             JOIN contact_groups g ON g.id = m.group_id ORDER BY g.name",
        )?;
        for member in stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))? {
            let (contact, group) = member?;
            groups.entry(contact).or_default().push(group);
        }
        let mut stmt = self.db.prepare(
            "SELECT c.id, c.account_id, c.email, c.name, count(m.id), max(m.date)
             FROM contacts c LEFT JOIN messages m ON m.account_id = c.account_id
               AND lower(m.from_address) = lower(c.email) AND m.deleted = 0
             GROUP BY c.id ORDER BY max(m.date) DESC, c.email",
        )?;
        let rows = stmt.query_map([], |row| {
            let id = row.get(0)?;
            Ok(Contact {
                id: Some(id),
                account_id: row.get(1)?,
                email: row.get(2)?,
                name: row.get(3)?,
                messages: row.get(4)?,
                last_seen: row.get(5)?,
                groups: groups.remove(&id).unwrap_or_default(),
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Add a contact or change the one with the same `id`. `false` when another contact of the
    /// account has the address. A group lives as long as somebody is in it.
    pub fn save_contact(&mut self, contact: &Contact) -> Result<bool, StoreError> {
        let email = contact.email.trim().to_lowercase();
        let name = contact.name.as_deref().map(str::trim);
        let name = name.filter(|name| !name.is_empty());
        let account = contact.account_id;
        let tx = self.db.transaction()?;
        let known: Option<i64> = tx
            .query_row(
                "SELECT id FROM contacts WHERE account_id = ?1 AND email = ?2",
                params![account, email],
                |row| row.get(0),
            )
            .optional()?;
        if known.is_some() && known != contact.id {
            return Ok(false);
        }
        let id: i64 = tx.query_row(
            "INSERT INTO contacts(id, account_id, email, name) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(id) DO UPDATE SET email = excluded.email, name = excluded.name
             RETURNING id",
            params![contact.id, account, email, name],
            |row| row.get(0),
        )?;
        tx.execute(
            "DELETE FROM contact_group_members WHERE contact_id = ?1",
            [id],
        )?;
        for group in contact.groups.iter().map(|group| group.trim()) {
            if group.is_empty() {
                continue;
            }
            tx.execute(
                "INSERT OR IGNORE INTO contact_groups(account_id, name) VALUES (?1, ?2)",
                params![account, group],
            )?;
            tx.execute(
                "INSERT OR IGNORE INTO contact_group_members(group_id, contact_id)
                 SELECT id, ?3 FROM contact_groups WHERE account_id = ?1 AND name = ?2",
                params![account, group, id],
            )?;
        }
        tx.execute(EMPTY_GROUPS, [])?;
        tx.commit()?;
        Ok(true)
    }

    /// Contacts from a file. Returns how many were new. One that is here already gets the
    /// groups, and the name if it has none.
    pub fn import_contacts(&mut self, account: i64, list: &[Contact]) -> Result<usize, StoreError> {
        let mut known: HashMap<String, Contact> = self
            .contacts()?
            .into_iter()
            .filter(|contact| contact.account_id == account)
            .map(|contact| (contact.email.clone(), contact))
            .collect();
        let before = known.len();
        for contact in list {
            let email = contact.email.trim().to_lowercase();
            let own = known.entry(email.clone()).or_insert_with(|| Contact {
                account_id: account,
                email,
                ..Contact::default()
            });
            if own.name.is_none() {
                own.name.clone_from(&contact.name);
            }
            own.groups.extend_from_slice(&contact.groups);
        }
        let added = known.len() - before;
        for contact in known.values() {
            self.save_contact(contact)?;
        }
        Ok(added)
    }

    pub fn delete_contact(&mut self, id: i64) -> Result<(), StoreError> {
        let tx = self.db.transaction()?;
        tx.execute("DELETE FROM contacts WHERE id = ?1", [id])?;
        tx.execute(EMPTY_GROUPS, [])?;
        tx.commit()?;
        Ok(())
    }
}

const EMPTY_GROUPS: &str =
    "DELETE FROM contact_groups WHERE id NOT IN (SELECT group_id FROM contact_group_members)";

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fixture;
    use rusqlite::Connection;

    #[test]
    fn contacts_from_a_file_join_the_known_ones() {
        let mut store = fixture(Connection::open_in_memory().unwrap()).unwrap();
        store
            .db
            .execute_batch(
                "INSERT INTO accounts(id,email,provider,auth_type) VALUES
                   (1,'a@example.test','imap','password');
                 INSERT INTO contacts(account_id,email,name) VALUES
                   (1,'ann@example.test','Ann'),(1,'bo@example.test',NULL);",
            )
            .unwrap();
        let card = |name: &str, email: &str| Contact {
            name: Some(name.into()),
            email: email.into(),
            groups: vec!["Work".into()],
            ..Contact::default()
        };
        let cards = [
            card("Other", "ANN@example.test"),
            card("Bo", "bo@example.test"),
            card("New", "new@example.test"),
            card("Again", "New@example.test"),
        ];
        assert_eq!(store.import_contacts(1, &cards).unwrap(), 1);
        assert_eq!(store.import_contacts(1, &cards).unwrap(), 0);
        let list = store.contacts().unwrap();
        let names: Vec<_> = list.iter().map(|contact| contact.name.as_deref()).collect();
        assert_eq!(names, [Some("Ann"), Some("Bo"), Some("New")]);
        assert!(list.iter().all(|contact| contact.groups == ["Work"]));
    }

    #[test]
    fn contacts_count_their_mail_and_groups_live_with_their_members() {
        let mut store = fixture(Connection::open_in_memory().unwrap()).unwrap();
        store
            .db
            .execute_batch(
                "INSERT INTO accounts(id,email,provider,auth_type) VALUES
                   (1,'a@example.test','imap','password'),(2,'b@example.test','imap','password');
                 INSERT INTO folders(id,account_id,name) VALUES (1,1,'INBOX'),(2,2,'INBOX');
                 INSERT INTO messages(account_id,folder_id,from_address,date,deleted) VALUES
                   (1,1,'Ann@example.test',100,0),(1,1,'ann@example.test',300,0),
                   (1,1,'ann@example.test',900,1),(2,2,'ann@example.test',500,0);",
            )
            .unwrap();
        let contact = |email: &str, groups: &[&str]| Contact {
            account_id: 1,
            email: email.into(),
            groups: groups.iter().map(|&group| group.into()).collect(),
            ..Contact::default()
        };
        let team = ["Team", " ", "Team "];
        assert!(
            store
                .save_contact(&contact("bo@example.test", &team))
                .unwrap()
        );
        assert!(
            store
                .save_contact(&contact(" Ann@Example.test ", &["Team"]))
                .unwrap()
        );
        // The same address twice.
        assert!(
            !store
                .save_contact(&contact("ann@example.test", &[]))
                .unwrap()
        );

        let mut list = store.contacts().unwrap();
        assert_eq!(list.len(), 2);
        assert_eq!((list[0].messages, list[0].last_seen), (2, Some(300)));
        assert_eq!(list[0].groups, ["Team"]);
        assert_eq!((list[1].messages, list[1].last_seen), (0, None));

        let groups = |store: &MailStore| -> i64 {
            let count = "SELECT count(*) FROM contact_groups";
            store.db.query_row(count, [], |row| row.get(0)).unwrap()
        };
        list[0].name = Some("Ann".into());
        list[0].groups.clear();
        assert!(store.save_contact(&list[0]).unwrap());
        assert_eq!(store.contacts().unwrap()[0].name.as_deref(), Some("Ann"));
        assert_eq!(groups(&store), 1);
        store.delete_contact(list[1].id.unwrap()).unwrap();
        assert_eq!(groups(&store), 0);
    }
}
