use super::{MailStore, StoreError, fixture};
use rusqlite::{Connection, OpenFlags};
use std::{fs::OpenOptions, io::ErrorKind, path::Path};

pub(crate) const DEMO_APPLICATION_ID: i32 = 0x4e56_5552; // NVUR

/// A small anonymous demo mailbox; no paths or credentials are accepted.
pub fn synthetic_mailbox() -> Result<MailStore, StoreError> {
    let store = fixture(Connection::open_in_memory()?)?;
    store.db.execute_batch(
        "INSERT INTO accounts(id,email,display_name,provider,auth_type)
         VALUES (1,'preview@example.test','Personal demo','imap','password'),
                (2,'studio@example.test',NULL,'imap','password');
         INSERT INTO folders(id,account_id,name) VALUES (1,1,'INBOX'),(2,2,'INBOX'),(3,1,'Archive');
         INSERT INTO messages(id,account_id,folder_id,date,subject,from_name,body_text,body_fetched)
         VALUES (1,1,1,100,'Roadmap notes','Synthetic Alex','Bring the roadmap draft on Tuesday.',1),
                (2,1,1,1781524800000,'Design review','Synthetic Morgan','Please review the new inbox layout.',1),
                (3,2,2,150,'Studio brief','Synthetic Casey','Bring the studio design brief on Thursday.',1),
                (4,1,3,1781179200000,'Archived receipt','Synthetic Alex','Archived receipt for the office.',1);
         INSERT INTO threads(id,account_id,subject) VALUES
            (1,1,'Design review'),(2,2,'Design review');
         UPDATE messages SET thread_id = 1 WHERE id = 2;
         UPDATE messages SET thread_id = 2 WHERE id = 3;
         INSERT INTO messages(id,account_id,folder_id,thread_id,date,subject,from_name,body_text,body_fetched,seen)
         VALUES (5,1,3,1,1781092800000,'Design kickoff','Synthetic Riley','The kickoff notes are in the shared draft.',1,1);
         UPDATE messages SET uid = id;
         UPDATE messages SET has_attachments = 1 WHERE id IN (3,5);
         INSERT INTO attachments(id,message_id,filename,mime_type,size)
         VALUES (1,5,'design.txt','text/plain',256),
                (2,3,'studio-design.pdf','application/pdf',2048);
         INSERT INTO outbox_queue(id,account_id,type,payload,status,send_at)
         VALUES (1,1,'send','{}','scheduled',1893456000000),
                (2,2,'send','{}','scheduled',1893452400000),
                (3,2,'send','{}','pending',1893450000000);",
    )?;
    Ok(store)
}

/// Write the anonymous demo data to a fresh SQLite snapshot for desktop smoke tests.
/// SQLite refuses to overwrite an existing populated database.
pub fn write_synthetic_snapshot(path: &std::path::Path) -> Result<(), StoreError> {
    vacuum_into(&synthetic_mailbox()?, path)
}

fn vacuum_into(store: &MailStore, path: &Path) -> Result<(), StoreError> {
    let path = path
        .to_str()
        .ok_or(rusqlite::Error::InvalidPath(path.into()))?;
    store.db.execute("VACUUM INTO ?1", [path])?;
    Ok(())
}

/// Open explicitly standalone synthetic preview storage. An Electron snapshot
/// does not have this application ID and must never be opened for writes.
pub fn open_synthetic_profile(path: &Path) -> Result<MailStore, Box<dyn std::error::Error>> {
    match OpenOptions::new().write(true).create_new(true).open(path) {
        Ok(reservation) => {
            drop(reservation);
            let store = synthetic_mailbox()?;
            store
                .db
                .pragma_update(None, "application_id", DEMO_APPLICATION_ID)?;
            vacuum_into(&store, path)?;
        }
        Err(error) if error.kind() == ErrorKind::AlreadyExists => {}
        Err(error) => return Err(error.into()),
    }
    // Validate with read-only flags before opening this file for writes.
    let reader = MailStore::open_snapshot(path)?;
    let application_id: i32 = reader
        .db
        .pragma_query_value(None, "application_id", |row| row.get(0))?;
    if application_id != DEMO_APPLICATION_ID {
        return Err("Only the synthetic Rust demo profile can be opened for writes".into());
    }
    drop(reader);
    let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    let application_id: i32 = db.pragma_query_value(None, "application_id", |row| row.get(0))?;
    if application_id != DEMO_APPLICATION_ID {
        return Err("The writable database is not a synthetic Rust demo profile".into());
    }
    db.pragma_update(None, "foreign_keys", true)?;
    crate::drafts::init_schema(&db)?;
    crate::uid_sync::init_schema(&db)?;
    Ok(MailStore { db })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn synthetic_profile_persists_flags_without_touching_legacy_or_outbox() {
        let directory = std::env::temp_dir().join(format!(
            "nuvora-writable-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir(&directory).unwrap();
        let source = directory.join("legacy.sqlite");
        let destination = directory.join("demo.sqlite");
        write_synthetic_snapshot(&source).unwrap();
        let source_bytes = std::fs::read(&source).unwrap();
        assert!(open_synthetic_profile(&source).is_err());
        {
            let snapshot = MailStore::open_snapshot(&source).unwrap();
            assert!(snapshot.set_local_flags(1, 1, Some(true), None).is_err());
            let destination = open_synthetic_profile(&destination).unwrap();
            assert!(
                destination
                    .set_local_flags(2, 1, Some(true), None)
                    .unwrap()
                    .is_none()
            );
            assert_eq!(
                destination
                    .set_local_flags(1, 1, Some(true), Some(true))
                    .unwrap(),
                Some(crate::LocalFlags {
                    seen: true,
                    flagged: true
                })
            );
            assert!(
                destination
                    .set_local_flags(1, 1, Some(true), Some(true))
                    .unwrap()
                    .is_none()
            );
        }
        {
            let reopened = open_synthetic_profile(&destination).unwrap();
            let rows = reopened.list_inbox(Some(1)).unwrap();
            let row = rows.iter().find(|m| m.id == 1).unwrap();
            assert!(row.seen && row.flagged);
            assert_eq!(
                reopened
                    .db
                    .query_row("SELECT count(*) FROM outbox_queue", [], |r| r
                        .get::<_, i64>(0))
                    .unwrap(),
                3
            );
        }
        assert_eq!(std::fs::read(&source).unwrap(), source_bytes);
        std::fs::remove_file(source).unwrap();
        std::fs::remove_file(destination).unwrap();
        std::fs::remove_dir(directory).unwrap();
    }

    #[test]
    fn local_archive_preserves_message_and_can_be_reversed() {
        let store = synthetic_mailbox().unwrap();
        assert!(!store.archive_local_message(2, 3).unwrap()); // no Studio Archive
        assert!(!store.move_local_message(1, 1, 2).unwrap()); // Studio Inbox
        assert!(store.archive_local_message(1, 1).unwrap());
        assert!(!store.archive_local_message(1, 1).unwrap());
        assert!(
            !store
                .list_inbox(Some(1))
                .unwrap()
                .iter()
                .any(|row| row.id == 1)
        );
        assert!(store.list_folder(3).unwrap().iter().any(|row| row.id == 1));
        assert!(
            store
                .read_plain_message(1, 1)
                .unwrap()
                .unwrap()
                .body_text
                .is_some()
        );
        assert!(store.move_local_message(1, 1, 1).unwrap());
        assert!(
            store
                .list_inbox(Some(1))
                .unwrap()
                .iter()
                .any(|row| row.id == 1)
        );
        assert!(!store.list_folder(3).unwrap().iter().any(|row| row.id == 1));
        assert_eq!(
            store
                .db
                .query_row("SELECT count(*) FROM outbox_queue", [], |r| r
                    .get::<_, i64>(0))
                .unwrap(),
            3
        );
    }

    #[test]
    fn attachment_metadata_filters_follow_their_messages() {
        let store = synthetic_mailbox().unwrap();
        let matches = store
            .search_attachments("des", &crate::SearchFilters::default())
            .unwrap();
        assert_eq!(matches.len(), 2);
        let studio = store
            .search_attachments("pdf", &crate::SearchFilters::default())
            .unwrap();
        assert_eq!(
            (studio[0].id, studio[0].account_id, studio[0].size),
            (2, 2, Some(2048))
        );
        let personal = crate::SearchFilters {
            account_id: Some(1),
            folder_id: Some(3),
            date_from: Some(1781092800000),
            date_to: Some(1781092800000),
            ..Default::default()
        };
        let hit = store.search_attachments("des", &personal).unwrap();
        assert_eq!(hit.len(), 1);
        assert_eq!(
            (hit[0].filename.as_str(), hit[0].message_id),
            ("design.txt", 5)
        );
        let wrong_folder = crate::SearchFilters {
            folder_id: Some(2),
            ..personal
        };
        assert!(
            store
                .search_attachments("des", &wrong_folder)
                .unwrap()
                .is_empty()
        );
    }

    #[test]
    fn thread_headers_follow_account_and_thread_not_subject_or_folder() {
        let store = synthetic_mailbox().unwrap();
        let ids = |rows: Vec<crate::InboxRow>| rows.into_iter().map(|r| r.id).collect::<Vec<_>>();
        assert_eq!(ids(store.thread_messages(1, 2).unwrap()), [2, 5]);
        assert_eq!(ids(store.thread_messages(1, 5).unwrap()), [2, 5]);
        assert_eq!(ids(store.thread_messages(2, 3).unwrap()), [3]);
        assert_eq!(ids(store.thread_messages(1, 4).unwrap()), [4]);
        assert!(store.thread_messages(1, 3).unwrap().is_empty());
        assert!(store.thread_messages(1, 0).unwrap().is_empty());
    }

    #[test]
    fn demo_accounts_expose_only_summary_fields_and_keep_mail_scoped() {
        let store = synthetic_mailbox().unwrap();
        let accounts = store.list_accounts().unwrap();
        assert_eq!(accounts.len(), 2);
        assert_eq!(
            (accounts[0].id, accounts[0].display_name.as_deref()),
            (1, Some("Personal demo"))
        );
        assert_eq!(
            (
                accounts[1].id,
                accounts[1].email.as_str(),
                accounts[1].display_name.as_deref()
            ),
            (2, "studio@example.test", None)
        );
        assert_eq!(store.inbox_page(None, None, 5).unwrap().rows.len(), 3);
        let studio = store.inbox_page(Some(2), None, 5).unwrap();
        assert_eq!(
            studio.rows.iter().map(|row| row.id).collect::<Vec<_>>(),
            [3]
        );
        let folders = store.list_folders(1).unwrap();
        assert_eq!(
            folders
                .iter()
                .map(|f| (f.name.as_str(), f.unread))
                .collect::<Vec<_>>(),
            [("Archive", 1), ("INBOX", 2)]
        );
        assert_eq!(store.list_folders(2).unwrap().len(), 1);
        assert_eq!(store.list_folder(3).unwrap()[0].id, 4);
        assert!(store.read_plain_message(2, 1).unwrap().is_none());
        assert!(store.read_plain_message(1, 3).unwrap().is_none());
    }
}
