//! Programs of a person that may read their mail: who they are, and the way in for them. The rules
//! of the way itself are in `nuvora-mcp`.

use crate::{
    commands::{Mail, now, text},
    windows::Profile,
};
use nuvora_core::view::Agent;
use nuvora_mcp::{Answer, Got, Host, Need, Session};
use nuvora_sync::Engine;
use sha2::{Digest, Sha256};
use std::{
    env,
    error::Error,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, PoisonError},
    time::Duration,
};
use tauri::{State, async_runtime::JoinHandle};

type Result<T> = std::result::Result<T, String>;

/// Starts the app as the relay of an agent, without a window.
const RELAY: &str = "--mcp";
/// The relay takes its key from here: a command line can be read by others.
const KEY: &str = "NUVORA_KEY";
const PREFIX: &str = "nva_";

/// The task that lets agents in, while a person wants that.
#[derive(Default)]
pub struct Entrance(Mutex<Option<JoinHandle<()>>>);

impl Entrance {
    /// Conversations that go on end by themselves: each question asks for the key again.
    pub fn open(&self, engine: &Engine, profile: &Path, open: bool) {
        let mut task = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(task) = task.take() {
            task.abort();
        }
        if !open {
            return;
        }
        let (mail, profile) = (Arc::new(Reader(engine.clone())), profile.to_owned());
        *task = Some(tauri::async_runtime::spawn(async move {
            loop {
                if let Err(error) = nuvora_mcp::listen(&profile, mail.clone()).await {
                    eprintln!("agents: {error}");
                }
                tokio::time::sleep(Duration::from_secs(1)).await;
            }
        }));
    }
}

struct Reader(Engine);

impl Host for Reader {
    fn accounts(&self, key: &str) -> Option<Vec<i64>> {
        let accounts = self
            .0
            .store(|store| store.agent_accounts(&hash(key), now()));
        accounts.ok().flatten()
    }

    fn answer(
        &self,
        session: &mut Session,
        accounts: &[i64],
        line: &str,
        got: Option<&Got>,
    ) -> Answer {
        self.0
            .store(|store| session.answer(store, accounts, line, got))
    }

    async fn get(&self, need: Need) -> Got {
        match need {
            Need::Text(message) => {
                // The answer says that the text is not here.
                if let Err(error) = self.0.fetch_body(message).await {
                    eprintln!("message {message}: {error}");
                }
                Got::Text
            }
            Need::Events { from, to } => {
                let mut events = self.0.events_between(from, to).unwrap_or_default();
                let accounts = self.0.store(|store| store.accounts()).unwrap_or_default();
                for account in accounts {
                    // Nothing, without access to the calendar or without a network.
                    let online = self.0.online_events(account.id, from, to).await;
                    events.extend(online.ok().flatten().unwrap_or_default());
                }
                Got::Events(events)
            }
        }
    }
}

/// A key has 256 random bits, so nobody can guess it from its hash.
fn hash(key: &str) -> String {
    hex(&Sha256::digest(key.as_bytes()))
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Only a key that was made here is taken: a short one could be guessed.
fn is_key(key: &str) -> bool {
    key.strip_prefix(PREFIX)
        .is_some_and(|key| key.len() == 64 && key.bytes().all(|byte| byte.is_ascii_hexdigit()))
}

/// What a person pastes into the settings of the agent.
fn connection(program: &Path, profile: Option<&str>, key: &str) -> String {
    let quoted = |text: &str| serde_json::Value::from(text).to_string();
    let profile = profile.map(|profile| format!(r#", "NUVORA_PROFILE": {}"#, quoted(profile)));
    format!(
        "\"nuvora\": {{\n  \"command\": {},\n  \"args\": [\"{RELAY}\"],\n  \"env\": {{ \"{KEY}\": {}{} }}\n}}",
        quoted(&program.to_string_lossy()),
        quoted(key),
        profile.unwrap_or_default()
    )
}

/// Whether agents are let in, and all of them.
#[tauri::command(async)]
pub fn agents(mail: State<'_, Mail>) -> Result<(bool, Vec<Agent>)> {
    let known = mail.engine.store(|store| {
        Ok::<_, nuvora_store::StoreError>((store.settings()?.agents, store.agents()?))
    });
    known.map_err(text)
}

#[tauri::command(async)]
pub fn allow_agents(
    mail: State<'_, Mail>,
    entrance: State<'_, Entrance>,
    profile: State<'_, Profile>,
    on: bool,
) -> Result<()> {
    let saved = mail.engine.store(|store| {
        let mut settings = store.settings()?;
        settings.agents = on;
        store.save_settings(&settings)
    });
    saved.map_err(text)?;
    entrance.open(&mail.engine, &profile.0, on);
    Ok(())
}

/// A new key, and the settings with it. Nobody has it until the agent is added.
#[tauri::command(async)]
pub fn new_agent_key() -> Result<(String, String)> {
    let mut random = [0; 32];
    getrandom::fill(&mut random).map_err(text)?;
    let key = format!("{PREFIX}{}", hex(&random));
    // An AppImage runs from a folder that is there only while it runs.
    let program = match env::var_os("APPIMAGE") {
        Some(image) => PathBuf::from(image),
        None => env::current_exe().map_err(text)?,
    };
    let profile = env::var("NUVORA_PROFILE").ok();
    let connection = connection(&program, profile.as_deref(), &key);
    Ok((key, connection))
}

/// Add an agent with its `key`, or change one that has an `id`.
#[tauri::command(async)]
pub fn save_agent(mail: State<'_, Mail>, mut agent: Agent, key: Option<String>) -> Result<()> {
    agent.name = agent.name.trim().to_owned();
    if agent.name.is_empty() {
        return Err("Give the agent a name.".into());
    }
    if agent.accounts.is_empty() {
        return Err("Choose at least one account.".into());
    }
    let saved = match (agent.id, key.filter(|key| is_key(key))) {
        (Some(_), _) => mail.engine.store(|store| store.change_agent(&agent)),
        (None, Some(key)) => {
            let hash = hash(&key);
            mail.engine.store(|store| store.add_agent(&agent, &hash))
        }
        (None, None) => return Err("The key is not right. Add the agent again.".into()),
    };
    saved.map_err(text)
}

#[tauri::command(async)]
pub fn remove_agent(mail: State<'_, Mail>, id: i64) -> Result<()> {
    mail.engine
        .store(|store| store.delete_agent(id))
        .map_err(text)
}

/// Carry lines for an agent, if that is what this start is for. `None` for the app itself.
pub fn relay(identifier: &str) -> Option<i32> {
    if env::args_os().nth(1).is_none_or(|first| first != RELAY) {
        return None;
    }
    match carry(identifier) {
        Ok(()) => Some(0),
        Err(error) => {
            // Only messages of the protocol may go to the standard output.
            eprintln!("{error}");
            Some(1)
        }
    }
}

#[tokio::main(flavor = "current_thread")]
async fn carry(identifier: &str) -> std::result::Result<(), Box<dyn Error>> {
    let key = env::var(KEY).map_err(|_| format!("Set {KEY} to the key of the agent."))?;
    let profile = match env::var_os("NUVORA_PROFILE") {
        Some(directory) => PathBuf::from(directory),
        // Where Tauri has it for the app.
        None => dirs::data_local_dir()
            .ok_or("There is no folder for the data of apps.")?
            .join(identifier),
    };
    nuvora_mcp::relay(&profile, &key, tokio::io::stdin(), tokio::io::stdout()).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_settings_for_an_agent_are_json() {
        for (program, profile) in [
            (r"C:\Users\Anna\Nuvora\nuvora.exe", None),
            ("/opt/a \"b\"/nuvora", Some("/tmp/x")),
        ] {
            let text = connection(Path::new(program), profile, "nva_1");
            let all: serde_json::Value = serde_json::from_str(&format!("{{{text}}}")).unwrap();
            let one = &all["nuvora"];
            assert_eq!(one["command"], program);
            assert_eq!(one["args"][0], RELAY);
            assert_eq!(one["env"][KEY], "nva_1");
            assert_eq!(
                one["env"].get("NUVORA_PROFILE").and_then(|p| p.as_str()),
                profile
            );
        }
    }

    #[test]
    fn only_a_long_key_is_a_key() {
        let (key, text) = new_agent_key().unwrap();
        assert!(is_key(&key) && text.contains(&key));
        assert_ne!(key, new_agent_key().unwrap().0);
        for wrong in ["", "nva_", "nva_12", &key[4..], &format!("{key}0")] {
            assert!(!is_key(wrong), "{wrong}");
        }
        // The hash of `abc` is in the standard, FIPS 180-4.
        assert!(hash("abc").starts_with("ba7816bf8f01cfea"));
    }
}
