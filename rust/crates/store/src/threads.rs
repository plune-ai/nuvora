//! Conversation grouping: the reply graph first, then the subject for messages without one.

use crate::{MailStore, StoreError};
use rusqlite::params;
use std::collections::HashMap;

/// Messages with the same subject join one conversation when they are at most this far apart.
const SUBJECT_WINDOW_MS: i64 = 7 * 24 * 60 * 60 * 1000;

#[derive(Clone, Debug, Default)]
pub(crate) struct ThreadInput {
    pub id: i64,
    pub message_id: Option<String>,
    pub in_reply_to: Option<String>,
    pub references: Option<String>,
    pub from: Option<String>,
    pub subject: Option<String>,
    pub date: Option<i64>,
    pub seen: bool,
    /// The conversation it is in now.
    pub thread: Option<i64>,
}

impl MailStore {
    /// Regroup an account's messages. Running it again gives the same conversations, and a
    /// conversation that did not change is not written again.
    pub fn rebuild_threads(&mut self, account: i64) -> Result<usize, StoreError> {
        let tx = self.db.transaction()?;
        let messages: Vec<ThreadInput> = tx
            .prepare(
                "SELECT id, message_id, in_reply_to, reference_ids, subject, date, seen, thread_id,
                     lower(from_address)
                 FROM messages WHERE account_id = ?1 ORDER BY id",
            )?
            .query_map([account], |row| {
                Ok(ThreadInput {
                    id: row.get(0)?,
                    message_id: row.get(1)?,
                    in_reply_to: row.get(2)?,
                    references: row.get(3)?,
                    subject: row.get(4)?,
                    date: row.get(5)?,
                    seen: row.get(6)?,
                    thread: row.get(7)?,
                    from: row.get(8)?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
        type Thread = (Option<String>, Option<i64>, i64, i64);
        let mut known: HashMap<i64, Thread> = tx
            .prepare(
                "SELECT id, subject, last_message_at, message_count, unread_count
                 FROM threads WHERE account_id = ?1",
            )?
            .query_map([account], |row| {
                let thread = (row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?);
                Ok((row.get(0)?, thread))
            })?
            .collect::<rusqlite::Result<_>>()?;
        let groups = group(&messages);
        {
            let mut create = tx.prepare(
                "INSERT INTO threads(account_id, subject, last_message_at, message_count, unread_count)
                 VALUES (?1, ?2, ?3, ?4, ?5) RETURNING id",
            )?;
            let mut change = tx.prepare(
                "UPDATE threads SET subject = ?2, last_message_at = ?3, message_count = ?4,
                     unread_count = ?5 WHERE id = ?1",
            )?;
            let mut assign = tx.prepare("UPDATE messages SET thread_id = ?2 WHERE id = ?1")?;
            for members in &groups {
                let members: Vec<_> = members.iter().map(|index| &messages[*index]).collect();
                // The first message names the conversation; an undated one never outranks it.
                let first = members
                    .iter()
                    .min_by_key(|message| (message.date.is_none(), message.date));
                let wanted: Thread = (
                    first.and_then(|message| message.subject.clone()),
                    members.iter().filter_map(|message| message.date).max(),
                    members.len() as i64,
                    members.iter().filter(|message| !message.seen).count() as i64,
                );
                let (subject, last, count, unread) = &wanted;
                // The first of its messages that has a conversation nobody else took keeps it.
                let old = members.iter().find_map(|message| {
                    let id = message.thread?;
                    known.remove(&id).map(|thread| (id, thread))
                });
                let thread: i64 = match old {
                    Some((id, thread)) => {
                        if thread != wanted {
                            change.execute(params![id, subject, last, count, unread])?;
                        }
                        id
                    }
                    None => create
                        .query_row(params![account, subject, last, count, unread], |row| {
                            row.get(0)
                        })?,
                };
                for message in members {
                    if message.thread == Some(thread) {
                        continue;
                    }
                    assign.execute(params![message.id, thread])?;
                }
            }
        }
        // What is left belongs to no message any more.
        for thread in known.keys() {
            tx.execute("DELETE FROM threads WHERE id = ?1", [thread])?;
        }
        tx.commit()?;
        Ok(groups.len())
    }
}

/// Partition messages into conversations, as lists of indexes into `messages`.
pub(crate) fn group(messages: &[ThreadInput]) -> Vec<Vec<usize>> {
    let mut sets = DisjointSets::new(messages.len());

    let mut by_message_id: HashMap<&str, usize> = HashMap::new();
    for (index, message) in messages.iter().enumerate() {
        if let Some(id) = message.message_id.as_deref().and_then(bare_id) {
            // One message copied into several folders is one member of the conversation.
            let first = *by_message_id.entry(id).or_insert(index);
            sets.union(first, index);
        }
    }

    let mut by_subject: HashMap<String, Vec<usize>> = HashMap::new();
    for (index, message) in messages.iter().enumerate() {
        let references = message.references.as_deref().unwrap_or_default();
        let mut linked = false;
        for id in message
            .in_reply_to
            .iter()
            .flat_map(|value| value.split_whitespace())
            .chain(references.split_whitespace())
            .filter_map(bare_id)
        {
            if let Some(&target) = by_message_id.get(id).filter(|target| **target != index) {
                sets.union(index, target);
                linked = true;
            }
        }
        if !linked {
            let key = normalize_subject(message.subject.as_deref().unwrap_or_default());
            if !key.is_empty() {
                by_subject.entry(key).or_default().push(index);
            }
        }
    }
    for bucket in by_subject.values_mut() {
        let date = |index: usize| messages[index].date.unwrap_or(0);
        bucket.sort_by_key(|index| date(*index));
        // Two people who both write "Invoice" are not in one conversation. A reply belongs to
        // what came before it, and anything else only to mail of the same sender.
        let (mut last, mut last_from) = (None, HashMap::<&str, usize>::new());
        for &index in bucket.iter() {
            let subject = messages[index]
                .subject
                .as_deref()
                .unwrap_or_default()
                .trim();
            let from = messages[index].from.as_deref();
            let own = from.and_then(|from| last_from.insert(from, index));
            let before = match without_prefixes(subject).len() < subject.len() {
                true => last,
                false => own,
            };
            if let Some(before) = before
                && date(index).saturating_sub(date(before)) <= SUBJECT_WINDOW_MS
            {
                sets.union(before, index);
            }
            last = Some(index);
        }
    }

    let mut groups: Vec<Vec<usize>> = Vec::new();
    let mut group_of: HashMap<usize, usize> = HashMap::new();
    for index in 0..messages.len() {
        let slot = *group_of.entry(sets.find(index)).or_insert_with(|| {
            groups.push(Vec::new());
            groups.len() - 1
        });
        groups[slot].push(index);
    }
    groups
}

fn bare_id(id: &str) -> Option<&str> {
    let id = id.trim();
    let id = id.strip_prefix('<').unwrap_or(id);
    let id = id.strip_suffix('>').unwrap_or(id).trim();
    (!id.is_empty()).then_some(id)
}

/// The subject after `Re:`, `Fwd:`, `WG:`, `Forward:`, `Re[2]:` and the like.
fn without_prefixes(subject: &str) -> &str {
    nuvora_core::without_prefixes(subject, &nuvora_core::SUBJECT_PREFIXES)
}

/// Drop the prefixes, case and extra spaces.
fn normalize_subject(subject: &str) -> String {
    without_prefixes(subject)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

struct DisjointSets(Vec<usize>);

impl DisjointSets {
    fn new(len: usize) -> Self {
        Self((0..len).collect())
    }

    fn find(&mut self, mut index: usize) -> usize {
        while self.0[index] != index {
            self.0[index] = self.0[self.0[index]];
            index = self.0[index];
        }
        index
    }

    fn union(&mut self, a: usize, b: usize) {
        let (a, b) = (self.find(a), self.find(b));
        self.0[a.max(b)] = a.min(b);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn message(id: &str, reply_to: &str, subject: &str, day: i64) -> ThreadInput {
        ThreadInput {
            message_id: (!id.is_empty()).then(|| format!("<{id}>")),
            in_reply_to: (!reply_to.is_empty()).then(|| format!("<{reply_to}>")),
            from: Some("ann@x".into()),
            subject: Some(subject.into()),
            date: Some(day * 24 * 60 * 60 * 1000),
            ..ThreadInput::default()
        }
    }

    #[test]
    fn groups_by_reply_graph_then_by_subject_inside_the_window() {
        let messages = [
            message("a", "", "Launch", 0),
            message("b", "a", "Another subject", 30),
            message("c", "missing", "Re[2]: FWD:  launch", 5),
            message("d", "", "Launch", 20),
            message("a", "", "Launch", 0),
            message("", "", "", 0),
            message("", "", "", 0),
        ];
        assert_eq!(
            group(&messages),
            [vec![0, 1, 2, 4], vec![3], vec![5], vec![6]]
        );
    }

    #[test]
    fn strangers_with_the_same_subject_stay_apart() {
        let from = |from: &str, subject, day| ThreadInput {
            from: Some(from.into()),
            ..message("", "", subject, day)
        };
        let messages = [
            from("ann@x", "Invoice", 0),
            from("bo@x", "Invoice", 1),
            from("ann@x", "invoice", 2),
            from("cy@x", "Re: Invoice", 3),
            ThreadInput {
                from: None,
                ..message("", "", "Invoice", 3)
            },
        ];
        assert_eq!(group(&messages), [vec![0, 2, 3], vec![1], vec![4]]);
    }

    #[test]
    fn a_reply_loop_does_not_hang() {
        let messages = [message("a", "b", "x", 0), message("b", "a", "y", 0)];
        assert_eq!(group(&messages), [vec![0, 1]]);
    }

    #[test]
    fn keeps_a_subject_that_only_looks_like_a_reply() {
        assert_eq!(normalize_subject("Re: AW: Plan: B"), "plan: b");
        assert_eq!(normalize_subject("WG: Plan"), "plan");
        assert_eq!(normalize_subject("Odp: Re: Plan"), "plan");
        assert_eq!(normalize_subject("Odpady: plan"), "odpady: plan");
        assert_eq!(normalize_subject("Forward: Plan"), "plan");
        assert_eq!(normalize_subject("Wgs: Plan"), "wgs: plan");
        assert_eq!(normalize_subject("Regarding: plan"), "regarding: plan");
        assert_eq!(normalize_subject("Re[x]: plan"), "re[x]: plan");
    }

    #[test]
    fn groups_german_and_full_forward_prefixes_with_their_conversation() {
        let messages = [
            message("a", "", "Plan", 0),
            message("b", "", "WG: Plan", 1),
            message("c", "", "Forward: Plan", 2),
            message("d", "", "Wgs: Plan", 3),
        ];
        assert_eq!(group(&messages), [vec![0, 1, 2], vec![3]]);
    }
}
