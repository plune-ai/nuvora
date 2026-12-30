//! The programs that a person lets read the mail, and what each of them may see.

use crate::{MailStore, StoreError};
use nuvora_core::view::Agent;
use rusqlite::{OptionalExtension, Transaction, params};

/// The time of the last use is only for a person to read, so it is not written each time.
const MINUTE: i64 = 60_000;

impl MailStore {
    /// All agents, the oldest first.
    pub fn agents(&self) -> Result<Vec<Agent>, StoreError> {
        let mut stmt = self
            .db
            .prepare("SELECT id, name, used_at FROM agents ORDER BY id")?;
        let rows = stmt.query_map([], |row| {
            Ok(Agent {
                id: Some(row.get(0)?),
                name: row.get(1)?,
                used_at: row.get(2)?,
                accounts: Vec::new(),
            })
        })?;
        let mut agents = rows.collect::<rusqlite::Result<Vec<_>>>()?;
        for agent in &mut agents {
            agent.accounts = self.accounts_of(agent.id.unwrap_or_default())?;
        }
        Ok(agents)
    }

    fn accounts_of(&self, agent: i64) -> Result<Vec<i64>, StoreError> {
        let sql = "SELECT account_id FROM agent_accounts WHERE agent_id = ?1 ORDER BY account_id";
        let mut stmt = self.db.prepare_cached(sql)?;
        let rows = stmt.query_map([agent], |row| row.get(0))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// `key_hash` is the SHA-256 of its key.
    pub fn add_agent(&mut self, agent: &Agent, key_hash: &str) -> Result<(), StoreError> {
        let tx = self.db.transaction()?;
        tx.execute(
            "INSERT INTO agents(name, key_hash) VALUES (?1, ?2)",
            [&agent.name, key_hash],
        )?;
        allow(&tx, tx.last_insert_rowid(), &agent.accounts)?;
        Ok(tx.commit()?)
    }

    /// Give an agent another name or other accounts. Its key stays.
    pub fn change_agent(&mut self, agent: &Agent) -> Result<(), StoreError> {
        let tx = self.db.transaction()?;
        let changed = tx.execute(
            "UPDATE agents SET name = ?2 WHERE id = ?1",
            params![agent.id, agent.name],
        )?;
        let id = agent.id.filter(|_| changed > 0);
        let id = id.ok_or(StoreError::Missing)?;
        tx.execute("DELETE FROM agent_accounts WHERE agent_id = ?1", [id])?;
        allow(&tx, id, &agent.accounts)?;
        Ok(tx.commit()?)
    }

    pub fn delete_agent(&self, id: i64) -> Result<(), StoreError> {
        self.db.execute("DELETE FROM agents WHERE id = ?1", [id])?;
        Ok(())
    }

    /// The accounts that the owner of this key may read now. `None` for an unknown key, and for
    /// everybody while agents are not let in at all.
    pub fn agent_accounts(&self, key_hash: &str, now: i64) -> Result<Option<Vec<i64>>, StoreError> {
        if !self.settings()?.agents {
            return Ok(None);
        }
        let sql = "SELECT id FROM agents WHERE key_hash = ?1";
        let mut stmt = self.db.prepare_cached(sql)?;
        let agent = stmt.query_row([key_hash], |row| row.get(0)).optional()?;
        let Some(agent) = agent else {
            return Ok(None);
        };
        self.db.execute(
            "UPDATE agents SET used_at = ?2
             WHERE id = ?1 AND (used_at IS NULL OR abs(?2 - used_at) >= ?3)",
            [agent, now, MINUTE],
        )?;
        self.accounts_of(agent).map(Some)
    }
}

fn allow(tx: &Transaction<'_>, agent: i64, accounts: &[i64]) -> rusqlite::Result<()> {
    let sql = "INSERT OR IGNORE INTO agent_accounts(agent_id, account_id) VALUES (?1, ?2)";
    let mut stmt = tx.prepare(sql)?;
    for account in accounts {
        stmt.execute([agent, *account])?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use nuvora_core::view::Settings;

    fn store() -> MailStore {
        let store = MailStore::in_memory().unwrap();
        store
            .db
            .execute_batch(
                "INSERT INTO accounts(id,email,provider,auth_type) VALUES
                   (1,'a@example.test','imap','password'),(2,'b@example.test','imap','password');",
            )
            .unwrap();
        store
    }

    fn let_in(store: &MailStore, agents: bool) {
        let settings = Settings {
            agents,
            ..Settings::default()
        };
        store.save_settings(&settings).unwrap();
    }

    #[test]
    fn a_key_opens_only_what_a_person_has_chosen() {
        let mut store = store();
        let agent = Agent {
            name: "One".into(),
            accounts: vec![2],
            ..Agent::default()
        };
        store.add_agent(&agent, "first").unwrap();
        store
            .add_agent(
                &Agent {
                    accounts: vec![1, 2],
                    ..agent
                },
                "second",
            )
            .unwrap();
        assert_eq!(store.agent_accounts("first", 0).unwrap(), None, "off");
        let_in(&store, true);
        assert_eq!(store.agent_accounts("first", 0).unwrap(), Some(vec![2]));
        assert_eq!(store.agent_accounts("second", 0).unwrap(), Some(vec![1, 2]));
        assert_eq!(store.agent_accounts("third", 0).unwrap(), None);
        assert_eq!(store.agent_accounts("", 0).unwrap(), None);

        let mut first = store.agents().unwrap().remove(0);
        (first.name, first.accounts) = ("Two".into(), vec![1]);
        store.change_agent(&first).unwrap();
        assert_eq!(store.agents().unwrap()[0], first);
        assert_eq!(store.agent_accounts("first", 0).unwrap(), Some(vec![1]));

        store.delete_agent(first.id.unwrap()).unwrap();
        assert_eq!(store.agent_accounts("first", 0).unwrap(), None);
        assert!(store.change_agent(&first).is_err());
        let_in(&store, false);
        assert_eq!(store.agent_accounts("second", 0).unwrap(), None);
    }

    #[test]
    fn a_new_account_with_an_old_number_is_not_open() {
        let mut store = store();
        let_in(&store, true);
        let agent = Agent {
            accounts: vec![1, 2],
            ..Agent::default()
        };
        store.add_agent(&agent, "key").unwrap();
        store
            .db
            .execute("DELETE FROM accounts WHERE id = 2", [])
            .unwrap();
        store
            .db
            .execute(
                "INSERT INTO accounts(id,email,provider,auth_type)
                 VALUES (2,'c@example.test','imap','password')",
                [],
            )
            .unwrap();
        assert_eq!(store.agent_accounts("key", 0).unwrap(), Some(vec![1]));
    }

    #[test]
    fn the_last_use_is_kept_to_the_minute() {
        let mut store = store();
        let_in(&store, true);
        store.add_agent(&Agent::default(), "key").unwrap();
        let used = |at| {
            store.agent_accounts("key", at).unwrap();
            store.agents().unwrap()[0].used_at
        };
        assert_eq!([0, 59_999, 60_000].map(used), [0, 0, 60_000].map(Some));
    }
}
