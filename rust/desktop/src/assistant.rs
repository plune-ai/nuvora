//! The settings of the assistant. The key goes to the system credential store and never comes back
//! to the page: it learns only that there is one.

use crate::commands::{Mail, text};
use nuvora_auth::{Auth, Error as AuthError, Secret};
use nuvora_core::{
    Credentials,
    view::{Assistant, AssistantProvider as Provider},
};
use tauri::State;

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
        }
    }

    async fn load(&self, provider: Provider) -> Result<Option<String>> {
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
fn who(provider: Provider) -> &'static str {
    match provider {
        Provider::Own => "The server",
        provider => provider.name(),
    }
}

async fn models(assistant: &Assistant, key: Option<&str>) -> Result<Vec<String>> {
    if !assistant.on {
        return Err("The assistant is off.".into());
    }
    let provider = assistant.provider;
    let tell = |error: nuvora_assistant::Error| error.tell(who(provider));
    nuvora_assistant::Assistant::new(provider, &assistant.address, key)
        .map_err(tell)?
        .models()
        .await
        .map_err(tell)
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
            .map_err(|error| error.tell(who(Provider::Own)))?;
    } else {
        assistant.address.clone_from(&before.address);
    }
    let moved = assistant.address != before.address;
    if moved && !before.address.is_empty() {
        // The key belongs to the server it was typed for.
        keys.remove(Provider::Own).await?;
    }
    if moved || assistant.provider != before.provider {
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
