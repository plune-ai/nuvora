//! What the interface lists: the inbox, folders, labels and smart lanes, and the sidebar.

use crate::{MailStore, StoreError};
use nuvora_core::{
    Address,
    view::{InboxRow, Lane, MailAccount, MailFolder, MailLabel},
};
use rusqlite::{Row, params};
use std::collections::BTreeMap;

/// Position in descending (date, id) order. An undated message sorts last.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct InboxCursor {
    pub date: Option<i64>,
    pub id: i64,
}

#[derive(Debug, Eq, PartialEq)]
pub struct InboxPage {
    pub rows: Vec<InboxRow>,
    pub next: Option<InboxCursor>,
}

/// Each lane is a condition over columns already stored; no lane sends anything about a message
/// anywhere.
trait Query {
    fn condition(self, today_start: i64) -> String;
    fn counts_everything(self) -> bool;
}

impl Query for Lane {
    /// The condition over `m` and `f`. `?1` is the account in scope, or NULL for all.
    fn condition(self, today_start: i64) -> String {
        match self {
            Self::Inbox => INBOX.into(),
            Self::Today => format!("{INBOX} AND m.date >= {today_start}"),
            Self::Waiting => WAITING.into(),
            Self::Sent => "f.role = 'sent'".into(),
            Self::Drafts => "f.role = 'drafts'".into(),
            Self::Snoozed => "m.snooze_until IS NOT NULL".into(),
            Self::Mentions => format!(
                "{INBOX} AND EXISTS (SELECT 1 FROM accounts me
                     WHERE (?1 IS NULL OR me.id = ?1)
                         AND instr(lower(m.to_addresses), lower(me.email)))"
            ),
            Self::Attachments => "m.has_attachments = 1".into(),
            Self::Newsletters => format!("{INBOX} AND m.list_id IS NOT NULL"),
            Self::Purchases => keywords(&[
                "order", "receipt", "invoice", "purchase", "payment", "shipped", "shipping",
                "delivery", "refund", "tracking",
            ]),
            Self::Travel => keywords(&[
                "flight",
                "boarding",
                "itinerary",
                "booking",
                "reservation",
                "hotel",
                "check-in",
                "departure",
                "airline",
                "trip",
            ]),
        }
    }

    /// Outgoing mail is always read, so an unread count there would always be zero.
    fn counts_everything(self) -> bool {
        matches!(self, Self::Waiting | Self::Sent | Self::Drafts)
    }
}

/// What [`inbox_row`] reads, for any query over `messages m`.
pub(crate) const COLUMNS: &str =
    "m.id, m.account_id, m.thread_id, m.subject, m.from_name, m.from_address,
    m.date, m.seen, m.flagged, m.has_attachments, m.snippet, m.snooze_until,
    (SELECT json_group_array(l.name ORDER BY l.name) FROM message_labels ml
         JOIN labels l ON l.id = ml.label_id WHERE ml.message_id = m.id),
    (SELECT coalesce(m.to_addresses, '[]') FROM folders own
         WHERE own.id = m.folder_id AND own.role IN ('sent', 'drafts')),
    (SELECT r.remind_at FROM follow_ups r JOIN folders own ON own.id = m.folder_id
         WHERE r.account_id = m.account_id AND r.message_id = m.message_id AND own.role = 'sent')";
pub(crate) const MAIL: &str =
    "messages m JOIN folders f ON f.id = m.folder_id AND f.account_id = m.account_id";
const INBOX: &str = "f.name = 'INBOX' AND m.snooze_until IS NULL";
const NEWEST: &str = "m.date DESC, m.id DESC";
/// What two copies of one message share. The Message-ID alone is not enough: the sender chooses it,
/// so another message could take the place of a real one.
const SAME: &str = "m.account_id, coalesce(m.message_id, m.id), m.from_address, m.date, m.subject";
/// Which copy to show: the one in the inbox, and the one in "All Mail" only if there is no other.
pub(crate) const BEST: &str =
    "f.name <> 'INBOX', coalesce(f.role IN ('archive', 'junk', 'trash'), 0), m.id";
/// A draft reply is yours, not an answer. The same message filed in two folders is no answer
/// to itself either.
pub(crate) const WAITING: &str = "f.role = 'sent' AND NOT EXISTS (
    SELECT 1 FROM messages r JOIN folders rf ON rf.id = r.folder_id
    WHERE r.thread_id = m.thread_id AND r.deleted = 0
        AND (rf.role IS NULL OR rf.role NOT IN ('sent', 'drafts'))
        AND (r.message_id IS NULL OR m.message_id IS NULL OR r.message_id <> m.message_id)
        AND (r.date > m.date OR (r.date = m.date AND r.id > m.id)))";

// ponytail: English words in the subject and the sender are the whole classifier. A list that
// people can edit is the next step when this misfiles too much.
fn keywords(words: &[&str]) -> String {
    let text = "lower(coalesce(m.subject, '') || ' ' || coalesce(m.from_name, '') || ' '
        || coalesce(m.from_address, ''))";
    let any: Vec<_> = words
        .iter()
        .map(|word| format!("instr({text}, '{word}')"))
        .collect();
    format!("{INBOX} AND ({})", any.join(" OR "))
}

/// The condition that a message is the best copy among the messages of `from`. Gmail has a message
/// in "All Mail" and in every other folder that shows it.
pub(crate) fn once(from: &str, best: &str) -> String {
    format!(
        "m.id IN (SELECT id FROM (
             SELECT m.id, row_number() OVER (PARTITION BY {SAME} ORDER BY {best}) AS copy
             FROM {from}) WHERE copy = 1)"
    )
}

impl MailStore {
    pub fn list_accounts(&self) -> Result<Vec<MailAccount>, StoreError> {
        let mut accounts = self
            .db
            .prepare("SELECT id, email, provider, display_name FROM accounts ORDER BY id")?
            .query_map([], |row| {
                Ok(MailAccount {
                    id: row.get(0)?,
                    email: row.get(1)?,
                    provider: row.get(2)?,
                    display_name: row.get(3)?,
                    unread: 0,
                    folders: Vec::new(),
                    labels: Vec::new(),
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for account in &mut accounts {
            account.folders = self.list_folders(account.id)?;
            account.unread = account
                .folders
                .iter()
                .filter(|folder| folder.name == "INBOX")
                .map(|folder| folder.unread)
                .sum();
            account.labels = self
                .db
                .prepare("SELECT id, name FROM labels WHERE account_id = ?1 ORDER BY name")?
                .query_map([account.id], |row| {
                    Ok(MailLabel {
                        id: row.get(0)?,
                        name: row.get(1)?,
                    })
                })?
                .collect::<rusqlite::Result<_>>()?;
        }
        Ok(accounts)
    }

    pub fn list_folders(&self, account: i64) -> Result<Vec<MailFolder>, StoreError> {
        let mut stmt = self.db.prepare(
            "SELECT f.id, f.name, count(m.id) FROM folders f
             LEFT JOIN messages m ON m.folder_id = f.id AND m.account_id = f.account_id
                 AND m.seen = 0 AND m.deleted = 0 AND m.snooze_until IS NULL
             WHERE f.account_id = ?1 GROUP BY f.id, f.name ORDER BY f.name, f.id",
        )?;
        let rows = stmt.query_map([account], |row| {
            Ok(MailFolder {
                id: row.get(0)?,
                name: row.get(1)?,
                unread: row.get(2)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn list_inbox(&self, account: Option<i64>) -> Result<Vec<InboxRow>, StoreError> {
        self.list_lane(Lane::Inbox, account, 0)
    }

    /// Everything that lives in a folder, snoozed mail included.
    pub fn list_folder(&self, folder: i64) -> Result<Vec<InboxRow>, StoreError> {
        self.rows("m.folder_id = ?1", NEWEST, [folder])
    }

    pub fn list_label(&self, label: i64) -> Result<Vec<InboxRow>, StoreError> {
        let labelled = "m.id IN (SELECT message_id FROM message_labels WHERE label_id = ?1)";
        self.rows(
            &once(&format!("{MAIL} WHERE m.deleted = 0 AND {labelled}"), BEST),
            NEWEST,
            [label],
        )
    }

    /// `today_start` is the local midnight that [`Lane::Today`] begins at: see
    /// [`MailStore::today_start`].
    pub fn list_lane(
        &self,
        lane: Lane,
        account: Option<i64>,
        today_start: i64,
    ) -> Result<Vec<InboxRow>, StoreError> {
        let order = match lane {
            Lane::Snoozed => "m.snooze_until, m.id", // What comes back first.
            _ => NEWEST,
        };
        let condition = lane.condition(today_start);
        let mut condition = format!("(?1 IS NULL OR m.account_id = ?1) AND ({condition})");
        if lane == Lane::Attachments {
            condition = once(&format!("{MAIL} WHERE m.deleted = 0 AND {condition}"), BEST);
        }
        let mut rows = self.rows(&condition, order, [account])?;
        if lane == Lane::Inbox {
            rows.splice(0..0, self.unanswered(account)?);
        }
        Ok(rows)
    }

    // ponytail: one scan over all mail per sidebar refresh. Partial indexes per lane if a
    // large mailbox ever shows this.
    pub fn lane_counts(&self, today_start: i64) -> Result<BTreeMap<Lane, i64>, StoreError> {
        let counts: Vec<_> = Lane::ALL
            .iter()
            .map(|lane| {
                let unread = match lane.counts_everything() {
                    true => "",
                    false => "m.seen = 0 AND ",
                };
                let condition = lane.condition(today_start);
                // The one lane that looks into every folder, and so meets every copy.
                let what = match lane {
                    Lane::Attachments => {
                        "DISTINCT m.account_id || ' ' || coalesce(m.message_id, m.id)"
                    }
                    _ => "*",
                };
                format!("count({what}) FILTER (WHERE {unread}({condition}))")
            })
            .collect();
        let query = format!(
            "SELECT {} FROM {MAIL} WHERE m.deleted = 0",
            counts.join(", ")
        );
        Ok(self.db.query_row(&query, [None::<i64>], |row| {
            let count = |(at, lane): (usize, &Lane)| Ok((*lane, row.get(at)?));
            Lane::ALL.iter().enumerate().map(count).collect()
        })?)
    }

    /// The last local midnight, in epoch milliseconds.
    pub fn today_start(&self) -> Result<i64, StoreError> {
        Ok(self.db.query_row(
            "SELECT unixepoch('now', 'localtime', 'start of day', 'utc') * 1000",
            [],
            |row| row.get(0),
        )?)
    }

    /// A conversation, newest first. A message outside any conversation is alone in the list. The
    /// message that was asked for is shown itself, not a copy of it.
    pub fn thread_messages(&self, message: i64) -> Result<Vec<InboxRow>, StoreError> {
        let thread = "m.id = ?1 OR m.thread_id = (SELECT thread_id FROM messages WHERE id = ?1)";
        self.rows(
            &once(
                &format!("{MAIL} WHERE m.deleted = 0 AND ({thread})"),
                &format!("m.id <> ?1, {BEST}"),
            ),
            NEWEST,
            [message],
        )
    }

    pub fn message_row(&self, message: i64) -> Result<Option<InboxRow>, StoreError> {
        Ok(self.rows("m.id = ?1", NEWEST, [message])?.pop())
    }

    /// Which of the messages that arrived a person wants to hear about, newest first. A copy in
    /// Sent, spam, and mail that was only moved or is read on another device are not news.
    pub fn unread_in_inbox(&self, arrived: &[i64]) -> Result<Vec<InboxRow>, StoreError> {
        let arrived = format!("{arrived:?}");
        self.rows(
            &format!("{INBOX} AND m.seen = 0 AND m.id IN (SELECT value FROM json_each(?1))"),
            NEWEST,
            [arrived],
        )
    }

    pub(crate) fn rows(
        &self,
        condition: &str,
        order: &str,
        values: impl rusqlite::Params,
    ) -> Result<Vec<InboxRow>, StoreError> {
        let mut stmt = self.db.prepare(&format!(
            "SELECT {COLUMNS} FROM {MAIL} WHERE m.deleted = 0 AND ({condition}) ORDER BY {order}"
        ))?;
        let rows = stmt.query_map(values, inbox_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Fetch one bounded page. Reuse the returned cursor only in the same Inbox scope.
    pub fn inbox_page(
        &self,
        account: Option<i64>,
        after: Option<InboxCursor>,
        size: u16,
    ) -> Result<InboxPage, StoreError> {
        if !(1..=200).contains(&size) {
            return Err(StoreError::InvalidPageSize);
        }
        let mut stmt = self.db.prepare(&format!(
            "SELECT {COLUMNS} FROM {MAIL}
             WHERE {INBOX} AND m.deleted = 0 AND (?1 IS NULL OR m.account_id = ?1)
                 AND (?2 IS NULL OR m.date < ?3
                     OR (m.date = ?3 AND m.id < ?2)
                     OR (m.date IS NULL AND (?3 IS NOT NULL OR m.id < ?2)))
             ORDER BY {NEWEST} LIMIT ?4"
        ))?;
        let values = params![
            account,
            after.map(|cursor| cursor.id),
            after.and_then(|cursor| cursor.date),
            size + 1
        ];
        let mut rows = stmt
            .query_map(values, inbox_row)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let next = if rows.len() > usize::from(size) {
            rows.pop();
            rows.last().map(|row| InboxCursor {
                date: row.date,
                id: row.id,
            })
        } else {
            None
        };
        Ok(InboxPage { rows, next })
    }
}

fn recipients(list: &str) -> Vec<String> {
    // Imported mail has a plain list here instead of JSON.
    let Ok(people) = serde_json::from_str::<Vec<Address>>(list) else {
        return vec![list.to_owned()];
    };
    let name = |person: Address| {
        let name = person.name.filter(|name| !name.trim().is_empty());
        name.unwrap_or(person.address)
    };
    people.into_iter().map(name).collect()
}

pub(crate) fn inbox_row(row: &Row<'_>) -> rusqlite::Result<InboxRow> {
    let labels: String = row.get(12)?;
    let to: Option<String> = row.get(13)?;
    Ok(InboxRow {
        id: row.get(0)?,
        account_id: row.get(1)?,
        thread_id: row.get(2)?,
        subject: row.get(3)?,
        from_name: row.get(4)?,
        from_address: row.get(5)?,
        to: to.map(|list| recipients(&list)),
        date: row.get(6)?,
        seen: row.get(7)?,
        flagged: row.get(8)?,
        has_attachments: row.get(9)?,
        snippet: row.get(10)?,
        snooze_until: row.get(11)?,
        remind_at: row.get(14)?,
        labels: serde_json::from_str(&labels).unwrap_or_default(),
        highlight: None,
    })
}
