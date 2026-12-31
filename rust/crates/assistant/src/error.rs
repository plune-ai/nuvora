//! What can go wrong, in words for a person.

use serde_json::Value;

/// The longest explanation of a server that is shown.
const MAX_WORDS: usize = 200;

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Error {
    /// The address is not one of a server.
    Address,
    /// The address of another computer without encryption.
    Unencrypted,
    /// The key is wrong.
    Refused,
    /// The key is right and may not do this.
    Forbidden,
    /// Nothing is left to pay with, or a limit of the person is reached.
    Unpaid,
    TooMany,
    Busy,
    Timeout,
    Network,
    /// The answer is not one of such a server.
    Protocol,
    /// The model did not want to answer.
    Declined,
    /// The answer is longer than allowed. What came is its beginning.
    CutOff,
    Empty,
    /// The agent is not on this computer.
    NotInstalled,
    NotStarted,
    /// The agent ended before its answer did.
    Closed,
    /// The person has not signed in to the agent.
    SignIn,
    /// The agent wanted to do something else than write.
    Tool,
    /// The agent does not have the chosen model any more.
    NoModel,
    /// Something else, with the words of the agent.
    Agent(String),
    /// Something else, with the words of the server.
    Other(u16, String),
}

impl Error {
    /// `who` is the name of the provider.
    pub fn tell(&self, who: &str) -> String {
        match self {
            Self::Address => {
                "Write the whole address, for example http://localhost:11434/v1.".into()
            }
            Self::Unencrypted => {
                "Use https:// for a server on another computer. Without it others \
                                  on the network could read your mail."
                    .into()
            }
            Self::Refused => {
                format!("{who} refused this key. Check that it is copied whole and still active.")
            }
            Self::Forbidden => format!("{who} does not allow this with your key."),
            Self::Unpaid => {
                format!("{who} needs a payment or a higher limit. Look into your account there.")
            }
            Self::TooMany => {
                format!("{who} asks to wait: too many requests. Nothing was lost.")
            }
            Self::Busy => format!("{who} is not working well now. Try again later."),
            Self::Timeout => format!("{who} did not answer in time."),
            Self::Network => {
                format!("The connection to {who} failed. Check the connection and try again.")
            }
            Self::Protocol => format!("{who} sent an answer that Nuvora cannot read."),
            Self::Declined => "The model declined to answer.".into(),
            Self::CutOff => "The answer is too long and was cut off.".into(),
            Self::Empty => "The model sent an empty answer.".into(),
            Self::NotInstalled => format!("{who} is not found on this computer."),
            Self::NotStarted => format!("{who} did not start."),
            Self::Closed => format!("{who} stopped before the answer was ready."),
            Self::SignIn => {
                format!("Sign in to {who} in its own program first, then try again.")
            }
            Self::Tool => format!(
                "{who} wanted to use a tool, so Nuvora stopped it. An agent may only write here."
            ),
            Self::NoModel => format!("{who} does not have the chosen model. Choose another one."),
            Self::Agent(words) if words.is_empty() => format!("{who} could not answer."),
            Self::Agent(words) => format!("{who} could not answer: {words}"),
            Self::Other(status, words) if words.is_empty() => {
                format!("{who} did not accept the request ({status}).")
            }
            Self::Other(status, words) => {
                format!("{who} did not accept the request ({status}): {words}")
            }
        }
    }
}

/// The answer to a request that failed.
pub fn of(status: u16, body: &[u8]) -> Error {
    let body: Value = serde_json::from_slice(body).unwrap_or_default();
    let problem = &body["error"];
    match status {
        401 => Error::Refused,
        402 => Error::Unpaid,
        403 => Error::Forbidden,
        408 | 504 => Error::Timeout,
        // The same number for "wait a second" and for "pay first".
        429 if unpaid(problem) => Error::Unpaid,
        429 => Error::TooMany,
        500.. => Error::Busy,
        // Some servers put only a text there.
        _ => Error::Other(
            status,
            words(problem["message"].as_str().or(problem.as_str())),
        ),
    }
}

/// The same inside an answer that has already begun.
pub fn within(problem: &Value) -> Error {
    if let Some(status) = problem["code"]
        .as_u64()
        .and_then(|code| code.try_into().ok())
        && status >= 400
    {
        return of(
            status,
            &serde_json::json!({ "error": problem })
                .to_string()
                .into_bytes(),
        );
    }
    match problem["type"].as_str() {
        _ if unpaid(problem) => Error::Unpaid,
        Some("authentication_error") => Error::Refused,
        Some("permission_error") => Error::Forbidden,
        Some("rate_limit_error") => Error::TooMany,
        Some("timeout_error") => Error::Timeout,
        _ => Error::Busy,
    }
}

fn unpaid(problem: &Value) -> bool {
    [
        &problem["type"],
        &problem["code"],
        &problem["details"]["error_code"],
    ]
    .into_iter()
    .filter_map(Value::as_str)
    .any(|code| {
        ["quota", "billing", "spend_limit", "usage_limit"]
            .iter()
            .any(|part| code.contains(part))
    })
}

pub fn words(text: Option<&str>) -> String {
    let text = text.unwrap_or_default().trim();
    let mut short: String = text.chars().take(MAX_WORDS).collect();
    if short.len() < text.len() {
        short.push('…');
    }
    short
}
