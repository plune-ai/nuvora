use crate::{MailStore, demo::DEMO_APPLICATION_ID};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
pub(crate) fn init_schema(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS rust_folder_progress (
      folder_id INTEGER PRIMARY KEY REFERENCES folders(id) ON DELETE CASCADE,
      validity INTEGER NOT NULL, cursor INTEGER NOT NULL)",
    )
}

/// A caller-certified complete decoded listing for a newly selected epoch.
/// The adapter must not construct this for partial listings or failed fetches.
/// None = headers only, Some(None) = fully fetched but no supported plain body.
/// Some(Some(text)) = fully fetched plain body.
pub type CachedBody = Option<Option<String>>;

pub struct CompleteEpoch<'a> {
    pub validity: u32,
    pub expected_messages: usize,
    pub rows: &'a [(u32, String, bool, bool, CachedBody)],
}

impl MailStore {
    pub fn rebuild_uid_epoch(
        &mut self,
        account: i64,
        folder: i64,
        prior: (u32, u32),
        replacement: CompleteEpoch<'_>,
    ) -> rusqlite::Result<u32> {
        let reject = || rusqlite::Error::InvalidQuery;
        let profile: i32 = self
            .db
            .pragma_query_value(None, "application_id", |r| r.get(0))?;
        if profile != DEMO_APPLICATION_ID
            || replacement.validity == 0
            || replacement.validity == prior.0
            || replacement.rows.len() > 10000
            || replacement.rows.len() != replacement.expected_messages
        {
            return Err(reject());
        }
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let matched: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM folders f
           JOIN rust_folder_progress p ON p.folder_id=f.id WHERE f.id=?1 AND f.account_id=?2
           AND p.validity=?3 AND p.cursor=?4 AND (f.uid_validity IS NULL OR f.uid_validity=?3))",
            params![folder, account, prior.0, prior.1],
            |r| r.get(0),
        )?;
        if !matched {
            return Err(reject());
        }
        tx.execute(
            "DELETE FROM messages WHERE folder_id=?1 AND account_id=?2 AND uid IS NOT NULL",
            params![folder, account],
        )?;
        let mut high = 0;
        for (uid, subject, seen, flagged, body) in replacement.rows {
            if *uid == 0
                || subject.len() > 4096
                || body
                    .as_ref()
                    .and_then(Option::as_ref)
                    .is_some_and(|b| b.len() > 262144)
            {
                return Err(reject());
            }
            tx.execute(
                "INSERT INTO messages(account_id,folder_id,uid,subject,seen,flagged,body_text,body_fetched,snippet)
              VALUES (?1,?2,?3,?4,?5,?6,?7,?8,substr(?7,1,160))",
                params![account, folder, uid, subject, seen, flagged, body.as_ref().and_then(Option::as_ref), body.is_some()],
            )?;
            high = high.max(*uid);
        }
        tx.execute(
            "UPDATE folders SET uid_validity=?2, sync_cursor=NULL, initial_synced=1
           WHERE id=?1",
            params![folder, replacement.validity],
        )?;
        tx.execute(
            "UPDATE rust_folder_progress SET validity=?2,cursor=?3 WHERE folder_id=?1",
            params![folder, replacement.validity, high],
        )?;
        tx.commit()?;
        Ok(high)
    }

    /// Commit a complete decoded page, never a partial or truncated response.
    /// A new UIDVALIDITY is blocked until an explicit cache rebuild is available.
    pub fn apply_uid_page(
        &mut self,
        account: i64,
        folder: i64,
        validity: u32,
        expected: u32,
        page: &[(u32, String, bool, bool, CachedBody)],
    ) -> rusqlite::Result<u32> {
        let reject = || rusqlite::Error::InvalidQuery;
        let profile: i32 = self
            .db
            .pragma_query_value(None, "application_id", |r| r.get(0))?;
        if profile != DEMO_APPLICATION_ID || validity == 0 || page.len() > 1000 {
            return Err(reject());
        }
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let current: Option<(Option<u32>, Option<u32>, Option<u32>)> = tx
            .query_row(
                "SELECT f.uid_validity,p.validity,p.cursor FROM folders f
           LEFT JOIN rust_folder_progress p ON p.folder_id=f.id WHERE f.id=?1 AND f.account_id=?2",
                params![folder, account],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        let Some((legacy, epoch, checkpoint)) = current else {
            return Err(reject());
        };
        if legacy.is_some_and(|v| v != validity)
            || epoch.is_some_and(|v| v != validity)
            || checkpoint.unwrap_or(0) != expected
        {
            return Err(reject());
        }
        if checkpoint.is_none()
            && tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM messages WHERE folder_id=?1 AND uid IS NOT NULL)",
                [folder],
                |r| r.get::<_, bool>(0),
            )?
        {
            return Err(reject());
        }
        let mut newest = expected;
        for (uid, subject, seen, flagged, body) in page {
            if *uid == 0 {
                return Err(reject());
            }
            if *uid <= expected {
                continue;
            }
            if subject.len() > 4096
                || body
                    .as_ref()
                    .and_then(Option::as_ref)
                    .is_some_and(|b| b.len() > 262144)
            {
                return Err(reject());
            }
            tx.execute(
                "INSERT INTO messages(account_id,folder_id,uid,subject,seen,flagged,body_text,body_fetched,snippet) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,substr(?7,1,160))",
                params![account, folder, uid, subject, seen, flagged, body.as_ref().and_then(Option::as_ref), body.is_some()],
            )?;
            newest = newest.max(*uid);
        }
        tx.execute(
            "INSERT INTO rust_folder_progress VALUES (?1,?2,?3)
            ON CONFLICT(folder_id) DO UPDATE SET cursor=excluded.cursor",
            params![folder, validity, newest],
        )?;
        tx.commit()?;
        Ok(newest)
    }
}
#[cfg(test)]
mod tests {
    #[test]
    fn scoped_pages_replay_and_rollback() {
        let dir = std::env::temp_dir().join(format!(
            "nuvora-uid-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir(&dir).unwrap();
        let file = dir.join("demo.sqlite");
        let r = |uid| (uid, format!("UID {uid}"), true, true, None);
        {
            let mut s = crate::demo::open_synthetic_profile(&file).unwrap();
            s.db.execute_batch("INSERT INTO folders(id,account_id,name) VALUES (10,1,'Synthetic A'),(11,2,'Synthetic B')").unwrap();
            assert_eq!(s.apply_uid_page(1, 10, 5, 0, &[r(7)]).unwrap(), 7);
            assert_eq!(s.apply_uid_page(2, 11, 5, 0, &[r(7)]).unwrap(), 7);
            assert!(s.apply_uid_page(2, 10, 5, 7, &[r(9)]).is_err());
            assert!(s.apply_uid_page(1, 10, 5, 7, &[r(8), r(8)]).is_err());
            assert_eq!(s.list_folder(10).unwrap().len(), 1);
        }
        {
            let mut s = crate::demo::open_synthetic_profile(&file).unwrap();
            assert_eq!(s.apply_uid_page(1, 10, 5, 7, &[r(7), r(6)]).unwrap(), 7);
            assert_eq!(s.apply_uid_page(1, 10, 5, 7, &[r(8)]).unwrap(), 8);
            assert!(s.apply_uid_page(1, 10, 6, 8, &[r(1)]).is_err());
            assert!(s.apply_uid_page(1, 10, 5, 7, &[r(9)]).is_err());
            assert_eq!(s.list_folder(10).unwrap().len(), 2);
            assert_eq!(s.list_folder(11).unwrap().len(), 1);
            s.db.execute(
                "INSERT INTO messages(account_id,folder_id,subject) VALUES (1,10,'Local row')",
                [],
            )
            .unwrap();
            let duplicate = [
                (7, "Broken".into(), true, true, None),
                (7, "Duplicate".into(), false, false, None),
            ];
            assert!(
                s.rebuild_uid_epoch(
                    1,
                    10,
                    (5, 8),
                    super::CompleteEpoch {
                        validity: 6,
                        expected_messages: 2,
                        rows: &duplicate
                    }
                )
                .is_err()
            );
            assert_eq!(s.list_folder(10).unwrap().len(), 3);
            assert!(
                s.rebuild_uid_epoch(
                    1,
                    10,
                    (5, 8),
                    super::CompleteEpoch {
                        validity: 6,
                        expected_messages: 1,
                        rows: &[]
                    }
                )
                .is_err()
            );
            let replacement = [(7, "New UID seven".into(), true, true, None)];
            assert_eq!(
                s.rebuild_uid_epoch(
                    1,
                    10,
                    (5, 8),
                    super::CompleteEpoch {
                        validity: 6,
                        expected_messages: 1,
                        rows: &replacement
                    }
                )
                .unwrap(),
                7
            );
            assert!(
                s.rebuild_uid_epoch(
                    1,
                    10,
                    (5, 8),
                    super::CompleteEpoch {
                        validity: 6,
                        expected_messages: 1,
                        rows: &replacement
                    }
                )
                .is_err()
            );
        }
        {
            let mut s = crate::demo::open_synthetic_profile(&file).unwrap();
            let rows = s.list_folder(10).unwrap();
            assert_eq!(rows.len(), 2);
            assert!(
                rows.iter()
                    .any(|r| r.subject.as_deref() == Some("Local row"))
            );
            assert!(
                rows.iter()
                    .any(|r| r.subject.as_deref() == Some("New UID seven") && r.seen && r.flagged)
            );
            assert_eq!(s.list_folder(11).unwrap().len(), 1);
            assert_eq!(s.apply_uid_page(1, 10, 6, 7, &[r(7)]).unwrap(), 7);
        }
        std::fs::remove_file(file).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }
}
