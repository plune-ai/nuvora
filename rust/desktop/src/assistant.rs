//! The settings of the assistant. The key goes to the system credential store and never comes back
//! to the page: it learns only that there is one.

use crate::{
    commands::{Mail, text},
    events::emit,
};
use nuvora_assistant::{Agent, Error, LIMIT, Letter};
use nuvora_auth::{Auth, Error as AuthError, Secret};
use nuvora_core::{
    Credentials,
    view::{Assistant, AssistantProvider as Provider, AssistantTask, AssistantText, FoundAgent},
};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex, PoisonError},
};
use tauri::{AppHandle, State};
use tokio::sync::Notify;

type Result<T> = std::result::Result<T, String>;

/// Where the keys are.
pub struct Keys(pub Auth);

impl Keys {
    /// Not an address, so it is never the name of an account.
    fn name(provider: Provider) -> &'static str {
        match provider {
            Provider::Anthropic => "assistant:anthropic",
            Provider::OpenAi => "assistant:openai",
            Provider::OpenRouter => "assistant:openrouter",
            Provider::Own => "assistant:own",
            Provider::Agent => "assistant:agent",
        }
    }

    async fn load(&self, provider: Provider) -> Result<Option<String>> {
        if provider == Provider::Agent {
            // The agent has its own sign-in.
            return Ok(None);
        }
        match self.0.credentials(Self::name(provider)).await {
            Ok(Credentials::Password { password, .. }) => Ok(Some(password)),
            Ok(_) | Err(AuthError::NeedsSignIn) => Ok(None),
            Err(error) => Err(text(error)),
        }
    }

    async fn save(&self, provider: Provider, key: String) -> Result<()> {
        let secret = Secret::Password {
            user: String::new(),
            password: key,
        };
        let saved = self.0.save(Self::name(provider), secret).await;
        saved.map_err(text)
    }

    async fn remove(&self, provider: Provider) -> Result<()> {
        self.0.forget(Self::name(provider)).await.map_err(text)
    }
}

fn chosen(mail: &Mail) -> Result<Assistant> {
    let settings = mail.engine.store(|store| store.settings());
    Ok(settings.map_err(text)?.assistant)
}

/// How a message names it.
fn who(assistant: &Assistant) -> &'static str {
    match assistant.provider {
        Provider::Own => "The server",
        Provider::Agent => {
            nuvora_assistant::agent_name(&assistant.command).unwrap_or("The program")
        }
        provider => provider.name(),
    }
}

fn tell(assistant: &Assistant, error: Error) -> String {
    let who = who(assistant);
    if error == Error::NotInstalled {
        let mut found = nuvora_assistant::installed().into_iter();
        let found = found.find(|agent| agent.command == assistant.command);
        if let Some(package) = found.and_then(|agent| agent.needs) {
            return format!(
                "{who} needs one more program. Install it in a terminal: npm install -g {package}"
            );
        }
    }
    error.tell(who)
}

/// What answers.
enum Model {
    Online(nuvora_assistant::Assistant),
    Here(Agent),
}

/// The way to the chosen provider, if the assistant may be used.
fn connect(assistant: &Assistant, key: Option<&str>) -> Result<Model> {
    if !assistant.on {
        return Err("The assistant is off.".into());
    }
    let model = match assistant.provider {
        Provider::Agent if assistant.command.is_empty() => {
            return Err("Choose an agent in the settings of the assistant first.".into());
        }
        Provider::Agent => Agent::new(&assistant.command).map(Model::Here),
        provider => {
            nuvora_assistant::Assistant::new(provider, &assistant.address, key).map(Model::Online)
        }
    };
    model.map_err(|error| tell(assistant, error))
}

async fn models(assistant: &Assistant, key: Option<&str>) -> Result<Vec<String>> {
    let models = match connect(assistant, key)? {
        Model::Online(model) => model.models().await,
        Model::Here(agent) => agent.models().await,
    };
    models.map_err(|error| tell(assistant, error))
}

/// What is chosen, and whether there is a key for it.
#[tauri::command]
pub async fn assistant(mail: State<'_, Mail>, keys: State<'_, Keys>) -> Result<(Assistant, bool)> {
    let assistant = chosen(&mail)?;
    // Before it is on, there is no reason to open the credential store.
    let key = assistant.on && keys.load(assistant.provider).await?.is_some();
    Ok((assistant, key))
}

#[tauri::command]
pub async fn save_assistant(
    mail: State<'_, Mail>,
    keys: State<'_, Keys>,
    mut assistant: Assistant,
) -> Result<(Assistant, bool)> {
    let before = chosen(&mail)?;
    if assistant.provider == Provider::Own {
        assistant.address = nuvora_assistant::address(&assistant.address)
            .map_err(|error| error.tell(who(&assistant)))?;
    } else {
        assistant.address.clone_from(&before.address);
    }
    let moved = assistant.address != before.address;
    if moved && !before.address.is_empty() {
        // The key belongs to the server it was typed for.
        keys.remove(Provider::Own).await?;
    }
    assistant.command = assistant.command.trim().to_owned();
    let other = assistant.command != before.command;
    if moved || other || assistant.provider != before.provider {
        assistant.model.clear();
    }
    let saved = mail.engine.store(|store| {
        let mut settings = store.settings()?;
        settings.assistant = assistant.clone();
        store.save_settings(&settings)
    });
    saved.map_err(text)?;
    let key = assistant.on && keys.load(assistant.provider).await?.is_some();
    Ok((assistant, key))
}

/// The agents on this computer. None of them is started.
#[tauri::command]
pub async fn assistant_agents() -> Vec<FoundAgent> {
    nuvora_assistant::installed()
}

/// The models of the chosen provider. This is the check of the connection too.
#[tauri::command]
pub async fn assistant_models(mail: State<'_, Mail>, keys: State<'_, Keys>) -> Result<Vec<String>> {
    let assistant = chosen(&mail)?;
    let key = keys.load(assistant.provider).await?;
    models(&assistant, key.as_deref()).await
}

/// Keep a key, if the provider takes it.
#[tauri::command]
pub async fn save_assistant_key(
    mail: State<'_, Mail>,
    keys: State<'_, Keys>,
    password: String,
) -> Result<Vec<String>> {
    let key = password.trim();
    if key.is_empty() {
        return Err("Write the key first.".into());
    }
    let assistant = chosen(&mail)?;
    let models = models(&assistant, Some(key)).await?;
    keys.save(assistant.provider, key.to_owned()).await?;
    Ok(models)
}

#[tauri::command]
pub async fn remove_assistant_key(mail: State<'_, Mail>, keys: State<'_, Keys>) -> Result<()> {
    keys.remove(chosen(&mail)?.provider).await
}

/// What is being written now, each with the way to stop it.
#[derive(Default)]
pub struct Writing(Mutex<HashMap<u32, Arc<Notify>>>);

impl Writing {
    fn all(&self) -> std::sync::MutexGuard<'_, HashMap<u32, Arc<Notify>>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// Write about the conversation of a message. The text comes piece by piece as events with this
/// `id`, and whole as the answer: the last events may come after it. What is stopped ends well,
/// with the text that came.
#[tauri::command]
pub async fn assistant_write(
    app: AppHandle,
    mail: State<'_, Mail>,
    keys: State<'_, Keys>,
    writing: State<'_, Writing>,
    id: u32,
    message_id: i64,
    task: AssistantTask,
) -> Result<String> {
    let stop = Arc::<Notify>::default();
    writing.all().insert(id, stop.clone());
    let mut whole = String::new();
    let work = write(&mail, &keys, message_id, &task, |text| {
        whole.push_str(text);
        let text = text.to_owned();
        emit(&app, "assistant:text", AssistantText { id, text });
    });
    // Leaving the work closes its connection, so the provider stops too.
    let end = tokio::select! {
        end = work => end,
        () = stop.notified() => Ok(()),
    };
    writing.all().remove(&id);
    end.map(|()| whole)
}

#[tauri::command]
pub fn stop_assistant(writing: State<'_, Writing>, id: u32) {
    if let Some(stop) = writing.all().get(&id) {
        stop.notify_one();
    }
}

async fn write(
    mail: &Mail,
    keys: &Keys,
    message: i64,
    task: &AssistantTask,
    on_text: impl FnMut(&str),
) -> Result<()> {
    let chosen = chosen(mail)?;
    let key = keys.load(chosen.provider).await?;
    let model = connect(&chosen, key.as_deref())?;
    if chosen.model.is_empty() && chosen.provider != Provider::Agent {
        return Err("Choose a model in the settings of the assistant first.".into());
    }
    let (me, subject, letters) = conversation(mail, message, task).await?;
    let (system, question) = nuvora_assistant::prompt(task, &me, &subject, &letters);
    let name = &chosen.model;
    let end = match model {
        Model::Online(model) => model.write(name, &system, &question, on_text).await,
        Model::Here(agent) => agent.write(name, &system, &question, on_text).await,
    };
    end.map_err(|error| tell(&chosen, error))
}

/// Whose mail it is, the subject, and the messages, newest first.
async fn conversation(
    mail: &Mail,
    message: i64,
    task: &AssistantTask,
) -> Result<(String, String, Vec<Letter>)> {
    let rows = mail.engine.store(|store| store.thread_messages(message));
    let mut rows = rows.map_err(text)?;
    if let AssistantTask::Reply { .. } = task {
        // The answer is to this message, so what came after it does not count.
        let at = rows.iter().position(|row| row.id == message);
        rows.drain(..at.unwrap_or(0));
    }
    let first = rows.first().ok_or("This message no longer exists.")?;
    let subject = first.subject.clone().unwrap_or_default();
    let account = first.account_id;
    let account = mail.engine.store(|store| store.account(account));
    let me = account.map_err(text)?.map(|account| {
        let name = account.display_name.unwrap_or_default();
        format!("{name} <{}>", account.email)
            .trim_start()
            .to_owned()
    });
    let (mut letters, mut length) = (Vec::new(), 0);
    for row in rows {
        // The rest would not be sent, so it is not downloaded either.
        if length >= LIMIT {
            break;
        }
        mail.engine.fetch_body(row.id).await.map_err(text)?;
        let stored = mail.engine.store(|store| store.message(row.id));
        let body = stored.map_err(text)?.and_then(|message| message.text);
        let Some(body) = body.filter(|body| !body.trim().is_empty()) else {
            continue;
        };
        length += body.chars().count();
        letters.push(Letter {
            from: row.from_name.or(row.from_address).unwrap_or_default(),
            date: row.date,
            text: body,
        });
    }
    if letters.is_empty() {
        return Err("There is no text to read in this conversation.".into());
    }
    Ok((me.unwrap_or_default(), subject, letters))
}
