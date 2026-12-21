use crate::{
    MailStore,
    mime::{MAX_WIRE_BYTES, decode_plain},
    uid_sync::CompleteEpoch,
};

pub struct WireMessage<'a> {
    pub uid: u32,
    pub seen: bool,
    pub flagged: bool,
    pub declared_size: usize,
    pub content: &'a [u8],
}

pub enum ReceiveMode {
    Incremental {
        validity: u32,
        cursor: u32,
    },
    ReplaceEpoch {
        prior_validity: u32,
        cursor: u32,
        new_validity: u32,
    },
}

#[derive(Debug)]
pub enum ReceiveFailure {
    IncompleteBatch,
    WireLimit,
    InvalidMime { uid: u32 },
    Storage(rusqlite::Error),
}

/// Accept an already completely fetched response. The transport must bound
/// literals before reading them and attest the listing count independently.
pub fn commit_received_batch(
    store: &mut MailStore,
    account: i64,
    folder: i64,
    mode: ReceiveMode,
    expected_count: usize,
    wire: &[WireMessage<'_>],
) -> Result<u32, ReceiveFailure> {
    if wire.len() != expected_count {
        return Err(ReceiveFailure::IncompleteBatch);
    }
    const MAX_BATCH_BYTES: usize = 8 * 1024 * 1024;
    if wire.len() > 1000
        || wire
            .iter()
            .try_fold(0usize, |sum, item| sum.checked_add(item.content.len()))
            .is_none_or(|sum| sum > MAX_BATCH_BYTES)
    {
        return Err(ReceiveFailure::WireLimit);
    }
    let mut decoded = Vec::with_capacity(wire.len());
    for item in wire {
        if item.content.len() != item.declared_size {
            return Err(ReceiveFailure::IncompleteBatch);
        }
        if item.declared_size > MAX_WIRE_BYTES {
            return Err(ReceiveFailure::WireLimit);
        }
        let message =
            decode_plain(item.content).ok_or(ReceiveFailure::InvalidMime { uid: item.uid })?;
        decoded.push((
            item.uid,
            message.subject,
            item.seen,
            item.flagged,
            Some(message.text),
        ));
    }
    let result = match mode {
        ReceiveMode::Incremental { validity, cursor } => {
            store.apply_uid_page(account, folder, validity, cursor, &decoded)
        }
        ReceiveMode::ReplaceEpoch {
            prior_validity,
            cursor,
            new_validity,
        } => store.rebuild_uid_epoch(
            account,
            folder,
            (prior_validity, cursor),
            CompleteEpoch {
                validity: new_validity,
                expected_messages: expected_count,
                rows: &decoded,
            },
        ),
    };
    result.map_err(ReceiveFailure::Storage)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bad_second_item_never_partially_commits_first_item_or_cursor() {
        let dir = std::env::temp_dir().join(format!(
            "nuvora-receive-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir(&dir).unwrap();
        let path = dir.join("batch.sqlite");
        let mut store = crate::demo::open_synthetic_profile(&path).unwrap();
        store
            .db
            .execute(
                "INSERT INTO folders(id,account_id,name) VALUES (10,1,'Receive fixture')",
                [],
            )
            .unwrap();
        let valid = b"Subject: test\r\n\r\nplain";
        let html = b"Subject: Metadata only\r\nContent-Type: text/html\r\n\r\n<img src=ignored>";
        let one = |uid, content: &'static [u8]| WireMessage {
            uid,
            seen: true,
            flagged: false,
            declared_size: content.len(),
            content,
        };
        let mode = || ReceiveMode::Incremental {
            validity: 7,
            cursor: 0,
        };
        assert!(matches!(
            commit_received_batch(&mut store, 1, 10, mode(), 2, &[one(1, valid)]),
            Err(ReceiveFailure::IncompleteBatch)
        ));
        assert!(matches!(
            commit_received_batch(
                &mut store,
                1,
                10,
                mode(),
                2,
                &[one(1, valid), one(2, b"bad")]
            ),
            Err(ReceiveFailure::InvalidMime { uid: 2 })
        ));
        let mut truncated = one(2, valid);
        truncated.declared_size += 1;
        assert!(matches!(
            commit_received_batch(&mut store, 1, 10, mode(), 2, &[one(1, valid), truncated]),
            Err(ReceiveFailure::IncompleteBatch)
        ));
        assert!(store.list_folder(10).unwrap().is_empty());
        assert_eq!(
            commit_received_batch(
                &mut store,
                1,
                10,
                mode(),
                3,
                &[one(1, valid), one(2, html), one(3, valid)]
            )
            .unwrap(),
            3
        );
        let rows = store.list_folder(10).unwrap();
        assert_eq!(rows.len(), 3);
        assert_eq!(
            store
                .read_plain_message(1, rows[0].id)
                .unwrap()
                .unwrap()
                .body_text
                .as_deref(),
            Some("plain")
        );
        drop(store);
        let mut reopened = crate::demo::open_synthetic_profile(&path).unwrap();
        let same_cursor = ReceiveMode::Incremental {
            validity: 7,
            cursor: 3,
        };
        assert_eq!(
            commit_received_batch(&mut reopened, 1, 10, same_cursor, 1, &[one(2, html)]).unwrap(),
            3
        );
        let rows = reopened.list_folder(10).unwrap();
        assert_eq!(rows.len(), 3);
        let meta = rows
            .iter()
            .find(|r| r.subject.as_deref() == Some("Metadata only"))
            .unwrap();
        let body = reopened.read_plain_message(1, meta.id).unwrap().unwrap();
        assert!(body.body_fetched && body.body_text.is_none());
        assert!(reopened.read_plain_message(2, meta.id).unwrap().is_none());
        let mode = ReceiveMode::Incremental {
            validity: 7,
            cursor: 3,
        };
        assert!(matches!(
            commit_received_batch(&mut reopened, 2, 10, mode, 1, &[one(4, valid)]),
            Err(ReceiveFailure::Storage(_))
        ));
        assert_eq!(reopened.list_inbox(Some(2)).unwrap().len(), 1);
        drop(reopened);
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }
}
