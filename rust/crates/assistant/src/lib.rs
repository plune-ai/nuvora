//! Asking a language model: Anthropic, OpenAI, OpenRouter, or any server with an API like that of
//! OpenAI, where the person brings the key, or an [`Agent`] on this computer. Nothing here writes a
//! log, and no error holds the key or the text that was sent.

mod agent;
mod answer;
mod error;
mod prompt;

pub use agent::{Agent, agent_name, installed};
pub use error::Error;
pub use prompt::{LIMIT, Letter, prompt};

use answer::{Lines, Step};
use nuvora_core::view::AssistantProvider as Provider;
use reqwest::{RequestBuilder, Response, Url, header::HeaderValue};
use serde::Deserialize;
use serde_json::json;
use std::{net::IpAddr, time::Duration};

const ANTHROPIC_VERSION: &str = "2026-10-21";
/// Some models think before they write, and that counts too.
const MAX_TOKENS: u32 = 8192;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// How long a server may be silent. One on this computer loads the model first.
const SILENCE: Duration = Duration::from_secs(120);
/// For an answer that needs no model.
const LIST_TIMEOUT: Duration = Duration::from_secs(15);
/// The list of OpenRouter describes hundreds of models.
const MAX_LIST: usize = 8 * 1024 * 1024;
const MAX_PROBLEM: usize = 64 * 1024;

/// One place to ask. It has no `Debug`, because it holds the key.
#[derive(Clone)]
pub struct Assistant {
    provider: Provider,
    base: String,
    key: Option<HeaderValue>,
    http: reqwest::Client,
}

impl Assistant {
    /// `address` counts only for [`Provider::Own`].
    pub fn new(provider: Provider, address: &str, key: Option<&str>) -> Result<Self, Error> {
        let base = match provider {
            Provider::Anthropic => "https://api.anthropic.com/v1".into(),
            Provider::OpenAi => "https://api.openai.com/v1".into(),
            Provider::OpenRouter => "https://openrouter.ai/api/v1".into(),
            Provider::Own => self::address(address)?,
            // It has none: see [`Agent`].
            Provider::Agent => return Err(Error::Address),
        };
        Self::at(provider, &base, key)
    }

    /// [`Assistant::new`] with another address.
    pub fn at(provider: Provider, base: &str, key: Option<&str>) -> Result<Self, Error> {
        let base = address(base)?;
        // What cannot be a header cannot be a key either.
        let header = |key: &str| {
            let text = match provider {
                Provider::Anthropic => key.to_owned(),
                _ => format!("Bearer {key}"),
            };
            let mut value = HeaderValue::from_str(&text).map_err(|_| Error::Refused)?;
            value.set_sensitive(true);
            Ok(value)
        };
        let key = key.map(str::trim).filter(|key| !key.is_empty());
        let mut http = reqwest::Client::builder()
            .connect_timeout(CONNECT_TIMEOUT)
            .read_timeout(SILENCE)
            // These requests carry a key and mail.
            .redirect(reqwest::redirect::Policy::none())
            .user_agent("Nuvora");
        if base.starts_with("http:") {
            // A proxy would get it without encryption.
            http = http.no_proxy();
        }
        Ok(Self {
            provider,
            key: key.map(header).transpose()?,
            http: http.build().map_err(|_| Error::Network)?,
            base,
        })
    }

    /// The models that can be asked. It costs nothing, and it is how a key is checked.
    pub async fn models(&self) -> Result<Vec<String>, Error> {
        #[derive(Deserialize)]
        struct List {
            data: Option<Vec<Model>>,
        }
        #[derive(Deserialize)]
        struct Model {
            id: String,
        }
        if self.provider == Provider::OpenRouter {
            // Its list may come without a look at the key.
            let request = self.http.get(format!("{}/key", self.base));
            self.send(request.timeout(LIST_TIMEOUT)).await?;
        }
        let page = match self.provider {
            Provider::Anthropic => "?limit=1000",
            _ => "",
        };
        let request = self.http.get(format!("{}/models{page}", self.base));
        let response = self.send(request.timeout(LIST_TIMEOUT)).await?;
        let body = read(response, MAX_LIST).await?.ok_or(Error::Protocol)?;
        let list: List = serde_json::from_slice(&body).map_err(|_| Error::Protocol)?;
        let models = list.data.unwrap_or_default().into_iter();
        let mut models: Vec<String> = models.map(|model| model.id).collect();
        match self.provider {
            // The newest is first.
            Provider::Anthropic => {}
            Provider::OpenAi => {
                models.retain(|id| writes(id));
                models.sort();
            }
            _ => models.sort(),
        }
        Ok(models)
    }

    /// Ask `model` and give its answer to `on_text` as it comes. Dropping the future stops it and
    /// closes the connection. After an error the text that came is not the whole answer.
    pub async fn write(
        &self,
        model: &str,
        system: &str,
        text: &str,
        mut on_text: impl FnMut(&str),
    ) -> Result<(), Error> {
        let question = json!({ "role": "user", "content": text });
        let (path, body) = match self.provider {
            Provider::Anthropic => (
                "messages",
                json!({
                    "model": model, "max_tokens": MAX_TOKENS, "stream": true,
                    "system": system, "messages": [question],
                }),
            ),
            _ => {
                // OpenAI has renamed the limit, and the others know the old name.
                let limit = match self.provider {
                    Provider::OpenAi => "max_completion_tokens",
                    _ => "max_tokens",
                };
                let system = json!({ "role": "system", "content": system });
                (
                    "chat/completions",
                    json!({
                        "model": model, limit: MAX_TOKENS, "stream": true,
                        "messages": [system, question],
                    }),
                )
            }
        };
        let request = self.http.post(format!("{}/{path}", self.base)).json(&body);
        let mut response = self.send(request).await?;
        let mut lines = Lines::default();
        let mut empty = true;
        while let Some(chunk) = response.chunk().await.map_err(lost)? {
            lines.add(&chunk);
            while let Some(line) = lines.next()? {
                let Step { text, end } = answer::step(self.provider, &line)?;
                if !text.is_empty() {
                    empty = false;
                    on_text(&text);
                }
                match end {
                    Some(Ok(())) if empty => return Err(Error::Empty),
                    Some(end) => return end,
                    None => {}
                }
            }
        }
        // It ended without saying so.
        Err(Error::Network)
    }

    async fn send(&self, request: RequestBuilder) -> Result<Response, Error> {
        let request = match self.provider {
            Provider::Anthropic => request.header("anthropic-version", ANTHROPIC_VERSION),
            _ => request,
        };
        let name = match self.provider {
            Provider::Anthropic => "x-api-key",
            _ => "authorization",
        };
        let request = match &self.key {
            Some(key) => request.header(name, key.clone()),
            None => request,
        };
        let response = request.send().await.map_err(lost)?;
        let status = response.status();
        if status.is_success() {
            return Ok(response);
        }
        let body = read(response, MAX_PROBLEM).await.ok().flatten();
        Err(error::of(status.as_u16(), &body.unwrap_or_default()))
    }
}

/// The address of a person's own server as it is used. Only this computer may be asked without
/// encryption: on the way to any other one the mail could be read.
pub fn address(text: &str) -> Result<String, Error> {
    let url = Url::parse(text.trim()).map_err(|_| Error::Address)?;
    let host = url.host_str().unwrap_or_default();
    let bare = host.trim_start_matches('[').trim_end_matches(']');
    let here = host == "localhost" || bare.parse::<IpAddr>().is_ok_and(|ip| ip.is_loopback());
    let more = !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some();
    match url.scheme() {
        _ if host.is_empty() || more => Err(Error::Address),
        "https" => Ok(()),
        "http" if here => Ok(()),
        "http" => Err(Error::Unencrypted),
        _ => Err(Error::Address),
    }?;
    Ok(url.as_str().trim_end_matches('/').to_owned())
}

/// The list of OpenAI also has models for sound, pictures and search, and nothing in it tells
/// them apart but the name.
fn writes(id: &str) -> bool {
    const OTHERS: [&str; 11] = [
        "audio",
        "dall-e",
        "embedding",
        "image",
        "instruct",
        "moderation",
        "realtime",
        "sora",
        "transcribe",
        "tts",
        "whisper",
    ];
    !OTHERS.iter().any(|other| id.contains(other))
}

/// `None` when it is longer than `limit`.
async fn read(mut response: Response, limit: usize) -> Result<Option<Vec<u8>>, Error> {
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(lost)? {
        body.extend_from_slice(&chunk);
        if body.len() > limit {
            return Ok(None);
        }
    }
    Ok(Some(body))
}

fn lost(error: reqwest::Error) -> Error {
    match error.is_timeout() {
        true => Error::Timeout,
        false => Error::Network,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_this_computer_is_asked_without_encryption() {
        for (typed, used) in [
            (" http://localhost:11434/v1/ ", "http://localhost:11434/v1"),
            ("http://127.0.0.1:1234/v1", "http://127.0.0.1:1234/v1"),
            ("http://[::1]:1234/v1", "http://[::1]:1234/v1"),
            ("https://ai.example.test", "https://ai.example.test"),
        ] {
            assert_eq!(address(typed), Ok(used.into()), "{typed}");
        }
        for open in [
            "http://192.168.1.5:11434/v1",
            "http://ai.example.test/v1",
            "http://localhost.example.test/v1",
        ] {
            assert_eq!(address(open), Err(Error::Unencrypted), "{open}");
        }
        for wrong in [
            "",
            "localhost:11434/v1",
            "file:///etc/hosts",
            "https://me:secret@ai.example.test/v1",
            "https://ai.example.test/v1?key=1",
        ] {
            assert_eq!(address(wrong), Err(Error::Address), "{wrong}");
        }
    }

    #[test]
    fn a_key_with_a_line_break_is_refused_before_it_is_sent() {
        let made = Assistant::new(Provider::OpenAi, "", Some("sk\nx"));
        assert_eq!(made.err(), Some(Error::Refused));
    }
}
