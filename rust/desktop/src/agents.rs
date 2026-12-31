//! Programs of a person that may work with their mail: who they are, and the way in for them. The rules
//! of the way itself are in `nuvora-mcp`.

use crate::{
    commands::{self, Mail, now, text},
    windows::Profile,
};
use nuvora_core::{
    Address,
    view::{
        Agent, CalendarEvent, Change, Deed, FlagChanges, InvitationKind, LogEntry, Permission,
        Question, Rsvp, Wish,
    },
};
use nuvora_mcp::{Answer, Got, Host, Need, Session, Written};
use nuvora_store::{Access, Before, MailStore, StoreError};
use nuvora_sync::{Engine, SendResult, message_id};
use sha2::{Digest, Sha256};
use std::{
    env,
    error::Error,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex, MutexGuard, PoisonError,
        atomic::{AtomicI64, Ordering},
    },
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager, State, async_runtime::JoinHandle};
use tokio::sync::oneshot;

type Result<T> = std::result::Result<T, String>;

/// Starts the app as the relay of an agent, without a window.
const RELAY: &str = "--mcp";
/// The relay takes its key from here: a command line can be read by others.
const KEY: &str = "NUVORA_KEY";
const PREFIX: &str = "nva_";

/// How long an agent waits for the person. Its own patience is often a minute.
const PATIENCE: Duration = Duration::from_secs(45);

/// What agents want to do, until a person says something to it.
#[derive(Default)]
pub struct Questions(Mutex<Vec<(Question, Option<oneshot::Sender<Permission>>)>>);

impl Questions {
    fn all(&self) -> MutexGuard<'_, Vec<(Question, Option<oneshot::Sender<Permission>>)>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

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
            Need::Draft(written) => match self.draft(&access.name, *written).await {
                Ok(()) => Got::Written {
                    state: "saved",
                    note: None,
                },
                Err(why) => Got::Written {
                    state: "not saved",
                    note: Some(why),
                },
            },
            Need::Event(event) => match self.plan(&access.name, &event) {
                Ok(()) => Got::Written {
                    state: "added",
                    note: None,
                },
                Err(why) => Got::Written {
                    state: "not added",
                    note: Some(why),
                },
            },
            Need::Send(written) => {
                let (account, wish) = (written.account, self.send(*written).await);
                self.ask(&access.name, account, wish).await
            }
            Need::Answer { file, answer } => match self.answer_to(file, answer).await {
                Ok((account, wish)) => self.ask(&access.name, account, Ok(wish)).await,
                Err(why) => self.ask(&access.name, 0, Err(why)).await,
            },
            Need::Move { before, after } => {
                let account = before.account_id;
                self.ask(&access.name, account, Ok(Wish::Change { before, after }))
                    .await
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

impl Door {
    async fn draft(&self, agent: &str, written: Written) -> Result<()> {
        let engine = self.engine();
        let (account, mut message) = (written.account, written.message);
        let known = engine.store(|store| store.accounts()).map_err(text)?;
        let known = known.into_iter().find(|known| known.id == account);
        // Known before, so that it can be found again to take it back.
        let id = message_id(&known.ok_or("There is no such account.")?.email).map_err(text)?;
        message.message_id = Some(id.clone());
        engine
            .save_draft(account, &message, None)
            .await
            .map_err(text)?;
        let deed = Deed::Drafted {
            subject: message.subject,
        };
        let before = [Before::draft(account, id)];
        let note = |store: &mut MailStore| store.note_deed(agent, now(), &deed, Some(&before));
        engine.store(note).map_err(text)
    }

    fn plan(&self, agent: &str, event: &CalendarEvent) -> Result<()> {
        let engine = self.engine();
        let id = engine.change_event(event).map_err(text)?;
        let deed = Deed::Planned {
            title: event.title.clone(),
            start: event.start,
        };
        let before = [Before::event(event.account_id, id)];
        let noted = engine.store(|store| {
            let noted = store.note_deed(agent, now(), &deed, Some(&before));
            if noted.is_err() {
                // What the person cannot take back is not done.
                store.delete_event(id)?;
            }
            noted
        });
        crate::events::emit(&self.0, "calendar:changed", ());
        noted.map_err(text)
    }

    /// Look at a message that an agent wants to send as the person has to see it.
    async fn send(&self, written: Written) -> Result<Wish> {
        let engine = self.engine();
        nuvora_smtp::check_recipients(&written.message).map_err(text)?;
        let own = engine.store(|store| store.accounts()).map_err(text)?;
        let own = own.into_iter().find(|one| one.id == written.account);
        let own = own.map(|own| own.email).unwrap_or_default();
        let message = written.message;
        let mut strangers = Vec::new();
        if let Some(replies) = written.replies
            && let Ok(Some(before)) = engine.reply_context(replies).await
        {
            let there = [&before.from, &before.reply_to, &before.to, &before.cc];
            let there: Vec<&Address> = there.into_iter().flatten().collect();
            let here = |address: &&String| {
                let mut known = there.iter().map(|known| &known.address);
                address.eq_ignore_ascii_case(&own)
                    || known.any(|known| known.eq_ignore_ascii_case(address))
            };
            let all = message.to.iter().chain(&message.cc);
            strangers = all.filter(|address| !here(address)).cloned().collect();
        }
        let message = Box::new(message);
        Ok(Wish::Send { message, strangers })
    }

    /// The account that is invited, and the question about it.
    async fn answer_to(&self, file: i64, answer: Rsvp) -> Result<(i64, Wish)> {
        let mail = self.0.state::<Mail>();
        let read = commands::calendar_file(&mail, file).await?;
        let (message, raw) = read.ok_or("The invitation could not be read.")?;
        let found = mail.engine.invitation(message, &raw).map_err(text)?;
        let found = found.ok_or("The invitation could not be read.")?;
        if found.outdated {
            return Err("The calendar has a newer version of this event.".into());
        }
        let organizer = found.organizer_address;
        let organizer = organizer.filter(|_| found.kind == InvitationKind::Answer);
        let account = found.event.account_id;
        let wish = Wish::Answer {
            organizer: organizer.ok_or("Nobody waits for an answer to this.")?,
            event: Box::new(found.event),
            answer,
            file,
        };
        Ok((account, wish))
    }

    /// Show to the person what the agent wants, and wait a while for what they say.
    async fn ask(&self, agent: &str, account: i64, wish: Result<Wish>) -> Got {
        static NEXT: AtomicI64 = AtomicI64::new(1);
        let refused = |why: String| Got::Written {
            state: "not asked",
            note: Some(why),
        };
        let wish = match wish {
            Ok(wish) => wish,
            Err(why) => return refused(why),
        };
        let known = self.engine().store(|store| store.accounts());
        let known = known.unwrap_or_default();
        let Some(account) = known.into_iter().find(|one| one.id == account) else {
            return refused("There is no such account.".into());
        };
        let (title, text, done) = match &wish {
            Wish::Send { .. } => (
                "send a message",
                "Nothing is sent before you answer.",
                "sent",
            ),
            Wish::Answer { .. } => (
                "answer an invitation",
                "Nothing is sent before you answer.",
                "sent",
            ),
            Wish::Change { .. } => (
                "change an event",
                "Nothing is changed before you answer.",
                "changed",
            ),
        };
        let (say, said) = oneshot::channel();
        let questions = self.0.state::<Questions>();
        {
            let mut all = questions.all();
            if all.iter().any(|(question, _)| question.agent == agent) {
                let why = "The person has not answered the last question yet.";
                return refused(why.into());
            }
            let question = Question {
                id: NEXT.fetch_add(1, Ordering::Relaxed),
                agent: agent.into(),
                account_id: account.id,
                from: account.email,
                wish,
            };
            all.push((question, Some(say)));
        }
        let _ = self.0.emit("agent:question", ());
        if !crate::windows::in_front(&self.0) {
            let title = format!("{agent} wants to {title}");
            crate::events::tell(&self.0, title, text.to_owned(), Vec::new());
        }
        let state = match tokio::time::timeout(PATIENCE, said).await {
            Ok(Ok(Permission::Send)) => done,
            Ok(Ok(Permission::Refuse)) => "refused",
            Ok(Ok(Permission::Edit)) => "editing",
            _ => "waiting",
        };
        Got::Written { state, note: None }
    }
}

/// Do what the person has allowed. An error is why it did not work.
async fn grant(app: &AppHandle, mail: &Mail, question: &Question) -> Result<()> {
    match &question.wish {
        Wish::Send { message, .. } => {
            let sent = mail
                .engine
                .send(question.account_id, message.as_ref().clone())
                .await;
            match sent.map_err(text)? {
                SendResult::Sent | SendResult::Queued(_) => Ok(()),
                SendResult::Failed(why) | SendResult::SignInNeeded(why) => Err(why),
                SendResult::Unknown => Err(
                    "The connection broke while sending. The message may have been delivered: look \
                     in your Sent folder before you send it again."
                        .into(),
                ),
            }
        }
        Wish::Answer { file, answer, .. } => {
            let read = commands::calendar_file(mail, *file).await?;
            let (message, raw) = read.ok_or("The invitation could not be read.")?;
            let taken = mail.engine.take_invitation(message, &raw, Some(*answer));
            taken.map_err(text)?;
            crate::events::emit(app, "calendar:changed", ());
            Ok(())
        }
        Wish::Change { before, after } => {
            if before.source.is_none() {
                let (from, to) = (before.start - 1, before.start + 1);
                let now = mail.engine.events_between(from, to).map_err(text)?;
                // The question may have waited while the person changed the event.
                if !now.contains(before) {
                    return Err("This event has been changed in the meantime.".into());
                }
                mail.engine.change_event(after).map_err(text)?;
            } else {
                let changed = mail.engine.change_online_event(before, after);
                if !changed.await.map_err(text)? {
                    let why = "Nuvora may not change this calendar yet. Change an event in the \
                               calendar yourself once, and Nuvora asks for the permission.";
                    return Err(why.into());
                }
            }
            crate::events::emit(app, "calendar:changed", ());
            Ok(())
        }
    }
}

/// What agents want to do now.
#[tauri::command]
pub fn agent_questions(questions: State<'_, Questions>) -> Vec<Question> {
    let all = questions.all();
    all.iter().map(|(question, _)| question.clone()).collect()
}

/// What the person says to a question. After an error it is still there.
#[tauri::command]
pub async fn answer_agent(
    app: AppHandle,
    mail: State<'_, Mail>,
    questions: State<'_, Questions>,
    id: i64,
    permission: Permission,
) -> Result<()> {
    let place = |(question, _): &(Question, _)| question.id == id;
    // Taken out at once: two clicks do not send it twice.
    let taken = {
        let mut all = questions.all();
        let at = all.iter().position(place);
        at.map(|at| all.remove(at))
    };
    let Some((question, say)) = taken else {
        return Ok(());
    };
    if permission == Permission::Send
        && let Err(why) = grant(&app, &mail, &question).await
    {
        questions.all().push((question, say));
        return Err(why);
    }
    let deed = question.wish.deed(permission);
    let note = |store: &mut MailStore| store.note_deed(&question.agent, now(), &deed, None);
    if let Err(error) = mail.engine.store(note) {
        eprintln!("the log of agents: {error}");
    }
    if let Some(say) = say {
        // The agent may be gone, or tired of waiting.
        let _ = say.send(permission);
    }
    let _ = app.emit("agent:question", ());
    Ok(())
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
#[tauri::command]
pub async fn undo_agent(app: AppHandle, mail: State<'_, Mail>, id: i64) -> Result<()> {
    let changed = mail.engine.store(|store| store.changed_by(id));
    let Some((deed, messages)) = changed.map_err(text)? else {
        return Ok(());
    };
    let change = match deed {
        Deed::Changed { change, .. } => change,
        Deed::Drafted { .. } => {
            for before in &messages {
                let draft = mail.engine.store(|store| store.after(before, None));
                let draft = draft.map_err(text)?;
                let why = "The draft is not there any more, or it is not synchronized yet.";
                let draft = draft.ok_or(why)?;
                mail.engine.delete_draft(draft).await.map_err(text)?;
            }
            let noted = mail.engine.store(|store| store.note_undone(id, &[]));
            return noted.map_err(text);
        }
        Deed::Planned { title, start } => {
            let taken = mail.engine.store(|store| {
                for before in &messages {
                    // The number of a deleted event can belong to another one by now.
                    let event = store.event(before.message)?;
                    let same = event.is_some_and(|one| one.title == title && one.start == start);
                    if !same {
                        return Ok(false);
                    }
                    store.delete_event(before.message)?;
                }
                store.note_undone(id, &[]).map(|()| true)
            });
            if !taken.map_err(text)? {
                return Err("The event is not there any more, or it has been changed.".into());
            }
            crate::events::emit(&app, "calendar:changed", ());
            return Ok(());
        }
        Deed::Looked { .. } | Deed::Asked { .. } => return Ok(()),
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
