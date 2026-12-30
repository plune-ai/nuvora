//! Programs of a person that may work with their mail: who they are, and the way in for them. The rules
//! of the way itself are in `nuvora-mcp`.

use crate::{
    commands::{self, Mail, now, text},
    windows::Profile,
};
use nuvora_core::view::{Agent, Change, FlagChanges, LogEntry};
use nuvora_mcp::{Answer, Got, Host, Need, Session};
use nuvora_store::{Access, Before, MailStore, StoreError};
use nuvora_sync::Engine;
use sha2::{Digest, Sha256};
use std::{
    env,
    error::Error,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, PoisonError},
    time::Duration,
};
use tauri::{AppHandle, Manager, State, async_runtime::JoinHandle};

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
    pub fn open(&self, app: &AppHandle, profile: &Path, open: bool) {
        let mut task = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(task) = task.take() {
            task.abort();
        }
        if !open {
            return;
        }
        let (mail, profile) = (Arc::new(Door(app.clone())), profile.to_owned());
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

struct Door(AppHandle);

impl Door {
    fn engine(&self) -> Engine {
        self.0.state::<Mail>().engine.clone()
    }
}

impl Host for Door {
    fn access(&self, key: &str) -> Option<Access> {
        let access = |store: &mut MailStore| store.agent_access(&hash(key), now());
        self.engine().store(access).ok().flatten()
    }

    fn answer(
        &self,
        session: &mut Session,
        access: &Access,
        line: &str,
        got: Option<&Got>,
    ) -> Answer {
        self.engine().store(|store| {
            let answer = session.answer(store, access, line, got);
            if let Some(look) = session.look()
                && let Err(error) = store.note_look(&access.name, now(), look)
            {
                eprintln!("the log of agents: {error}");
            }
            answer
        })
    }

    async fn get(&self, access: &Access, need: Need) -> Got {
        let engine = self.engine();
        match need {
            Need::Text(message) => {
                // The answer says that the text is not here.
                if let Err(error) = engine.fetch_body(message).await {
                    eprintln!("message {message}: {error}");
                }
                Got::Text
            }
            Need::Events { from, to } => {
                let mut events = engine.events_between(from, to).unwrap_or_default();
                let accounts = engine.store(|store| store.accounts()).unwrap_or_default();
                for account in accounts {
                    // Nothing, without access to the calendar or without a network.
                    let online = engine.online_events(account.id, from, to).await;
                    events.extend(online.ok().flatten().unwrap_or_default());
                }
                Got::Events(events)
            }
            Need::Change { messages, change } => {
                let (app, agent) = (self.0.clone(), access.name.clone());
                let work = move || organize(&app, &agent, &messages, &change);
                let done = tauri::async_runtime::spawn_blocking(work).await;
                let (count, problem) = done.unwrap_or_else(|error| (0, Some(error.to_string())));
                Got::Changed { count, problem }
            }
        }
    }
}

/// Change messages as the interface does, and keep how they were. Returns how many changed, and
/// why it stopped.
fn organize(
    app: &AppHandle,
    agent: &str,
    messages: &[i64],
    change: &Change,
) -> (usize, Option<String>) {
    let mail = app.state::<Mail>();
    let mut changed = Vec::new();
    let mut work = || -> Result<()> {
        for message in messages {
            let before = mail.engine.store(|store| store.before(*message, change));
            if let Some(before) = before.map_err(text)? {
                apply(app, *message, change)?;
                changed.push(before);
            }
        }
        Ok(())
    };
    let mut problem = work().err();
    if !changed.is_empty() {
        let note = |store: &mut MailStore| store.note_change(agent, now(), change, &changed);
        if let Err(error) = mail.engine.store(note) {
            problem = Some(error.to_string());
        }
    }
    (changed.len(), problem)
}

fn apply(app: &AppHandle, message: i64, change: &Change) -> Result<()> {
    let (app, mail) = (app.clone(), app.state::<Mail>());
    let flags = |seen, flagged| FlagChanges { seen, flagged };
    match change {
        Change::Read { on } => commands::set_flags(app, mail, message, flags(Some(*on), None)),
        Change::Star { on } => commands::set_flags(app, mail, message, flags(None, Some(*on))),
        Change::Label { name, on } => {
            let op = if *on { "add" } else { "remove" };
            commands::set_label(app, mail, message, name.clone(), op.into())
        }
        Change::Move { folder, .. } => {
            commands::move_to_folder(app, mail, message, *folder).map(drop)
        }
        Change::Snooze { until } => commands::snooze(app, mail, message, *until),
    }
}

/// Make a message again as it was. `false` when it is not where the agent has left it.
fn put_back(app: &AppHandle, before: &Before, change: &Change) -> Result<bool> {
    let mail = app.state::<Mail>();
    let there = match change {
        Change::Move { folder, .. } => Some(*folder),
        _ => None,
    };
    let message = mail.engine.store(|store| store.after(before, there));
    let Some(message) = message.map_err(text)? else {
        // A move that the server does not know of yet.
        let waits = there.is_some()
            && commands::undo_move(app.clone(), mail, before.message, before.folder).is_ok();
        return Ok(waits);
    };
    let back = match change {
        Change::Read { on } => Change::Read { on: !on },
        Change::Star { on } => Change::Star { on: !on },
        Change::Label { name, on } => Change::Label {
            name: name.clone(),
            on: !on,
        },
        Change::Move { .. } => Change::Move {
            folder: before.folder,
            name: String::new(),
        },
        Change::Snooze { .. } => Change::Snooze {
            until: before.snoozed.filter(|until| *until > now()),
        },
    };
    Ok(apply(app, message, &back).is_ok())
}

/// What agents did, the newest first.
#[tauri::command(async)]
pub fn agent_log(mail: State<'_, Mail>) -> Result<Vec<LogEntry>> {
    let log = mail.engine.store(|store| store.agent_log(now()));
    log.map_err(text)
}

/// Take back what one line of the log says.
#[tauri::command(async)]
pub fn undo_agent(app: AppHandle, mail: State<'_, Mail>, id: i64) -> Result<()> {
    let changed = mail.engine.store(|store| store.changed_by(id));
    let Some((change, messages)) = changed.map_err(text)? else {
        return Ok(());
    };
    let all = messages.len();
    let mut left = Vec::new();
    for before in messages {
        if !put_back(&app, &before, &change)? {
            left.push(before);
        }
    }
    let noted = mail.engine.store(|store| store.note_undone(id, &left));
    noted.map_err(text)?;
    match left.len() {
        0 => Ok(()),
        left => Err(format!(
            "{left} of {all} messages could not be put back. They have been moved or deleted, or \
             the new folder is not synchronized yet."
        )),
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

/// Whether agents are let in, all of them, and whether there is something in their log.
#[tauri::command(async)]
pub fn agents(mail: State<'_, Mail>) -> Result<(bool, Vec<Agent>, bool)> {
    let known = mail.engine.store(|store| {
        let logged = !store.agent_log(now())?.is_empty();
        Ok::<_, StoreError>((store.settings()?.agents, store.agents()?, logged))
    });
    known.map_err(text)
}

#[tauri::command(async)]
pub fn allow_agents(
    app: AppHandle,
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
    entrance.open(&app, &profile.0, on);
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
