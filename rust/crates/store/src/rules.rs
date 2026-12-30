//! Inbox rules: which messages they mean, and what they do with them. Every action goes through
//! the same queue as a person's own, so a rule works offline and can be undone the same way.

use crate::{MailStore, StoreError};
use nuvora_core::{
    Address, FolderRole,
    view::{Rule, RuleAction, RuleCondition, RuleField, RuleOperator, RuleRun, RuleValue},
};
use rusqlite::params;
use serde::Serialize;

/// What rules look at.
struct Target {
    id: i64,
    account: i64,
    from: Address,
    to: Vec<Address>,
    subject: String,
    attachments: bool,
    /// Only Gmail has labels.
    labels: bool,
}

/// What happened to the mail that rules were tried on.
#[derive(Debug, Default)]
pub struct Sorted {
    pub run: RuleRun,
    /// The messages that are still there and still new to a person.
    pub news: Vec<i64>,
}

impl MailStore {
    /// All rules in the order they are tried.
    pub fn rules(&self) -> Result<Vec<Rule>, StoreError> {
        let mut stmt = self.db.prepare(
            "SELECT id, account_id, name, enabled, conditions, actions FROM rules
             ORDER BY position, id",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok(Rule {
                id: Some(row.get(0)?),
                account_id: row.get(1)?,
                name: row.get(2)?,
                enabled: row.get(3)?,
                // All or nothing. A rule that lost one condition would match more mail than it
                // was made for; a rule without conditions matches none.
                conditions: serde_json::from_str(&row.get::<_, String>(4)?).unwrap_or_default(),
                actions: serde_json::from_str(&row.get::<_, String>(5)?).unwrap_or_default(),
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Add a rule after the others, or replace the one with the same `id` where it is.
    pub fn save_rule(&self, rule: &Rule) -> Result<(), StoreError> {
        self.db.execute(
            "INSERT INTO rules(id, account_id, name, enabled, position, conditions, actions)
             VALUES (?1, ?2, ?3, ?4, (SELECT coalesce(max(position), -1) + 1 FROM rules), ?5, ?6)
             ON CONFLICT(id) DO UPDATE SET account_id = excluded.account_id, name = excluded.name,
                 enabled = excluded.enabled, conditions = excluded.conditions,
                 actions = excluded.actions, updated_at = CURRENT_TIMESTAMP",
            params![
                rule.id,
                rule.account_id,
                rule.name,
                rule.enabled,
                json(&rule.conditions)?,
                json(&rule.actions)?,
            ],
        )?;
        Ok(())
    }

    pub fn order_rules(&mut self, ids: &[i64]) -> Result<(), StoreError> {
        let tx = self.db.transaction()?;
        for (position, id) in (0_i64..).zip(ids) {
            tx.execute(
                "UPDATE rules SET position = ?2 WHERE id = ?1",
                [*id, position],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn delete_rule(&self, id: i64) -> Result<(), StoreError> {
        self.db.execute("DELETE FROM rules WHERE id = ?1", [id])?;
        Ok(())
    }

    /// Try the rules on these messages, or on the whole inbox. Only mail in the inbox is
    /// touched: a copy in Sent or a message somebody has filed already is not for rules.
    pub fn apply_rules(&mut self, only: Option<&[i64]>) -> Result<Sorted, StoreError> {
        let mut sorted = Sorted {
            news: only.unwrap_or_default().to_vec(),
            ..Sorted::default()
        };
        let mut rules = self.rules()?;
        rules.retain(|rule| rule.enabled && !rule.conditions.is_empty());
        if rules.is_empty() || only.is_some_and(<[i64]>::is_empty) {
            return Ok(sorted);
        }
        for target in self.rule_targets(only)? {
            let matching = rules.iter().filter(|rule| matches(rule, &target));
            let actions: Vec<_> = matching.flat_map(|rule| &rule.actions).collect();
            if actions.is_empty() {
                continue;
            }
            let id = target.id;
            let mut done = 0;
            let mut quiet = false;
            for action in &actions {
                match action {
                    RuleAction::MarkRead => {
                        quiet = true;
                        done += usize::from(self.set_flags(id, Some(true), None)?.is_some());
                    }
                    RuleAction::Label { name } if target.labels => {
                        done += usize::from(self.set_label(id, name, true)?.is_some());
                    }
                    _ => {}
                }
            }
            // Last, because the message is gone from here afterwards. The first rule decides.
            for action in &actions {
                // Without its folder the message stays. A later rule may well be to delete it.
                if let RuleAction::Move { folder_id } = action
                    && self.folder(*folder_id)?.is_none()
                {
                    break;
                }
                let moved = match action {
                    RuleAction::Move { folder_id } => self.move_to_folder(id, *folder_id)?,
                    RuleAction::Delete => self.move_to_role(id, FolderRole::Trash)?,
                    _ => false,
                };
                if moved {
                    quiet = true;
                    done += 1;
                    break;
                }
            }
            if quiet {
                sorted.news.retain(|news| *news != id);
            }
            sorted.run.messages += usize::from(done > 0);
            sorted.run.actions += done;
        }
        Ok(sorted)
    }

    fn rule_targets(&self, only: Option<&[i64]>) -> Result<Vec<Target>, StoreError> {
        let mut stmt = self.db.prepare(
            "SELECT m.id, m.account_id, m.from_name, m.from_address, m.to_addresses, m.subject,
                    m.has_attachments, a.provider = 'gmail'
             FROM messages m JOIN folders f ON f.id = m.folder_id
             JOIN accounts a ON a.id = m.account_id
             WHERE f.name = 'INBOX' AND m.deleted = 0
               AND (?1 IS NULL OR m.id IN (SELECT value FROM json_each(?1)))",
        )?;
        let only = only.map(json).transpose()?;
        let text = |value: Option<String>| value.unwrap_or_default();
        let rows = stmt.query_map([only], |row| {
            let to: Option<String> = row.get(4)?;
            Ok(Target {
                id: row.get(0)?,
                account: row.get(1)?,
                from: Address {
                    name: row.get(2)?,
                    address: text(row.get(3)?),
                },
                to: to
                    .and_then(|to| serde_json::from_str(&to).ok())
                    .unwrap_or_default(),
                subject: text(row.get(5)?),
                attachments: row.get(6)?,
                labels: row.get(7)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }
}

fn json(value: &(impl Serialize + ?Sized)) -> Result<String, StoreError> {
    serde_json::to_string(value).map_err(|_| StoreError::Missing)
}

fn matches(rule: &Rule, target: &Target) -> bool {
    rule.account_id.is_none_or(|id| id == target.account)
        && rule
            .conditions
            .iter()
            .all(|condition| holds(condition, target))
}

fn holds(condition: &RuleCondition, target: &Target) -> bool {
    let wanted = match &condition.value {
        RuleValue::Flag(wanted) => {
            return condition.field == RuleField::HasAttachment && *wanted == target.attachments;
        }
        RuleValue::Text(wanted) => wanted.trim().to_lowercase(),
    };
    if wanted.is_empty() {
        return false;
    }
    // A person is meant by the name, by the address, or by both.
    let person = |person: &Address| match &person.name {
        Some(name) => {
            let both = format!("{name} {}", person.address);
            vec![both, name.clone(), person.address.clone()]
        }
        None => vec![person.address.clone()],
    };
    let texts = match condition.field {
        RuleField::From => person(&target.from),
        RuleField::To => target.to.iter().flat_map(person).collect(),
        RuleField::Subject => vec![target.subject.clone()],
        RuleField::HasAttachment => return false,
    };
    texts.iter().any(|text| {
        let text = text.trim().to_lowercase();
        match condition.op {
            RuleOperator::Contains => text.contains(&wanted),
            RuleOperator::Equals => text == wanted,
            RuleOperator::Is => false,
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{FolderState, Operation, fixture};
    use nuvora_core::Mailbox;
    use rusqlite::Connection;

    fn store() -> MailStore {
        let store = fixture(Connection::open_in_memory().unwrap()).unwrap();
        store
            .db
            .execute_batch(
                r#"INSERT INTO accounts(id,email,provider,auth_type) VALUES
                   (1,'a@example.test','imap','password'),(2,'b@example.test','imap','password');
                 INSERT INTO folders(id,account_id,name,role) VALUES
                   (1,1,'INBOX',NULL),(2,1,'Trash','trash'),(3,1,'Bills',NULL),(4,2,'INBOX',NULL);
                 INSERT INTO messages(id,account_id,folder_id,uid,from_name,from_address,
                     to_addresses,subject,has_attachments) VALUES
                   (1,1,1,1,'Ann','ann@example.test','[{"name":null,"address":"a@example.test"}]',
                    'Invoice 7',1),
                   (2,1,1,2,'Joann','joann@example.test',NULL,'Рахунок',0),
                   (3,2,4,1,'Ann','ann@example.test',NULL,'Invoice 8',0),
                   (4,1,3,1,'Ann','ann@example.test',NULL,'Invoice 6',0);"#,
            )
            .unwrap();
        store
    }

    fn text(field: RuleField, op: RuleOperator, value: &str) -> RuleCondition {
        RuleCondition {
            field,
            op,
            value: RuleValue::Text(value.into()),
        }
    }

    fn rule(conditions: Vec<RuleCondition>, actions: Vec<RuleAction>) -> Rule {
        Rule {
            enabled: true,
            conditions,
            actions,
            ..Rule::default()
        }
    }

    #[test]
    fn a_condition_means_what_it_says() {
        use {RuleField::*, RuleOperator::*};
        let store = store();
        let found = |condition: RuleCondition| {
            let rule = rule(vec![condition], Vec::new());
            let targets = store.rule_targets(None).unwrap();
            let found = targets.iter().filter(|target| matches(&rule, target));
            found.map(|target| target.id).collect::<Vec<_>>()
        };
        assert_eq!(found(text(From, Contains, "ANN@")), [1, 2, 3]);
        assert_eq!(found(text(From, Equals, "ann@example.test")), [1, 3]);
        assert_eq!(found(text(From, Equals, "Ann ann@example.test")), [1, 3]);
        assert_eq!(found(text(To, Contains, "a@example")), [1]);
        // A key of the stored list, not a person.
        assert_eq!(found(text(To, Contains, "address")), [0; 0]);
        assert_eq!(found(text(Subject, Equals, "рахунок ")), [2]);
        assert_eq!(found(text(Subject, Contains, " ")), [0; 0]);
        let files = |value| RuleCondition {
            field: HasAttachment,
            op: Is,
            value: RuleValue::Flag(value),
        };
        assert_eq!(found(files(true)), [1]);
        assert_eq!(found(files(false)), [2, 3]);
    }

    #[test]
    fn rules_run_in_order_and_only_on_the_inbox() {
        use {RuleField::*, RuleOperator::*};
        let mut store = store();
        let invoices = || vec![text(Subject, Contains, "invoice")];
        let delete = rule(invoices(), vec![RuleAction::Delete]);
        let file = rule(
            invoices(),
            vec![RuleAction::Move { folder_id: 3 }, RuleAction::MarkRead],
        );
        store.save_rule(&delete).unwrap();
        store.save_rule(&file).unwrap();
        let ids: Vec<_> = store
            .rules()
            .unwrap()
            .iter()
            .filter_map(|rule| rule.id)
            .collect();
        store.order_rules(&[ids[1], ids[0]]).unwrap();

        let sorted = store.apply_rules(Some(&[1, 2])).unwrap();
        assert_eq!((sorted.run.messages, sorted.run.actions), (1, 2));
        assert_eq!(sorted.news, [2]);
        let queued = store.pending_operations(1).unwrap();
        assert!(matches!(&queued[0].operation, Operation::Flag { add, .. } if add == &["\\Seen"]));
        assert!(
            matches!(&queued[1].operation, Operation::Move { target_folder, .. } if target_folder == "Bills")
        );
        assert_eq!(queued.len(), 2);

        // The other account has no such folder and no Trash: read is all that can be done.
        let sorted = store.apply_rules(None).unwrap();
        assert_eq!((sorted.run.messages, sorted.run.actions), (1, 1));
        assert_eq!(store.apply_rules(None).unwrap().run.actions, 0);
    }

    #[test]
    fn a_folder_that_is_gone_still_belongs_to_its_rule() {
        let mut store = store();
        let ann = || vec![text(RuleField::From, RuleOperator::Contains, "ann@")];
        store
            .save_rule(&rule(ann(), vec![RuleAction::Move { folder_id: 5 }]))
            .unwrap();
        store
            .save_rule(&rule(ann(), vec![RuleAction::Delete]))
            .unwrap();
        // Not the Trash of the second rule.
        assert_eq!(store.apply_rules(None).unwrap().run.actions, 0);

        // 5 would be the next number.
        let new = Mailbox {
            name: "New".into(),
            role: None,
        };
        let state = FolderState {
            uid_validity: 1,
            uid_next: 1,
            highest_modseq: None,
        };
        assert_eq!(store.begin_folder_sweep(1, &new, state).unwrap().id, 6);
        assert_eq!(store.apply_rules(None).unwrap().run.actions, 0);
    }

    #[test]
    fn a_rule_that_cannot_be_read_does_nothing() {
        let mut store = store();
        store
            .db
            .execute(
                r#"INSERT INTO rules(name,conditions,actions) VALUES ('Old',
                   '[{"field":"from","op":"contains","value":"ann"},{"field":"size","op":"over","value":"1"}]',
                   '[{"type":"delete"}]')"#,
                [],
            )
            .unwrap();
        assert!(store.rules().unwrap()[0].conditions.is_empty());
        assert_eq!(store.apply_rules(None).unwrap().run.messages, 0);
    }
}
