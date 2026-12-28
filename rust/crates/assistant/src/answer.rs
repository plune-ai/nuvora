//! The answer as it comes: server-sent events with JSON in them.

use crate::{Error, error};
use nuvora_core::view::AssistantProvider as Provider;
use serde_json::Value;

/// A line is a few words of the answer.
const MAX_LINE: usize = 1024 * 1024;

/// The bytes that came, given back by whole lines: a chunk may end inside a letter.
#[derive(Default)]
pub struct Lines(Vec<u8>);

impl Lines {
    pub fn add(&mut self, chunk: &[u8]) {
        self.0.extend_from_slice(chunk);
    }

    pub fn next(&mut self) -> Result<Option<String>, Error> {
        let Some(end) = self.0.iter().position(|byte| *byte == b'\n') else {
            return match self.0.len() > MAX_LINE {
                true => Err(Error::Protocol),
                false => Ok(None),
            };
        };
        let line: Vec<u8> = self.0.drain(..=end).collect();
        Ok(Some(String::from_utf8_lossy(&line).trim_end().to_owned()))
    }
}

/// What one line says.
#[derive(Debug, Default, Eq, PartialEq)]
pub struct Step {
    pub text: String,
    /// The answer is over, and how.
    pub end: Option<Result<(), Error>>,
}

/// Each of these servers puts one whole JSON into one `data` line. Everything else in the stream
/// is a name, a comment or an empty line.
pub fn step(provider: Provider, line: &str) -> Result<Step, Error> {
    let Some(data) = line.strip_prefix("data:").map(str::trim) else {
        return Ok(Step::default());
    };
    if data == "[DONE]" {
        return Ok(Step {
            end: Some(Ok(())),
            ..Step::default()
        });
    }
    let data: Value = serde_json::from_str(data).map_err(|_| Error::Protocol)?;
    if !data["error"].is_null() {
        return Err(error::within(&data["error"]));
    }
    let text = |value: &Value| value.as_str().unwrap_or_default().to_owned();
    Ok(match provider {
        Provider::Anthropic => match data["type"].as_str() {
            Some("content_block_delta") if data["delta"]["type"] == "text_delta" => Step {
                text: text(&data["delta"]["text"]),
                end: None,
            },
            Some("message_delta") => Step {
                end: match data["delta"]["stop_reason"].as_str() {
                    Some("refusal") => Some(Err(Error::Declined)),
                    Some("max_tokens" | "model_context_window_exceeded") => {
                        Some(Err(Error::CutOff))
                    }
                    _ => None,
                },
                ..Step::default()
            },
            Some("message_stop") => Step {
                end: Some(Ok(())),
                ..Step::default()
            },
            _ => Step::default(),
        },
        _ => {
            let choice = &data["choices"][0];
            Step {
                text: text(&choice["delta"]["content"]),
                end: match choice["finish_reason"].as_str() {
                    None | Some("") => None,
                    Some("length") => Some(Err(Error::CutOff)),
                    Some("content_filter") => Some(Err(Error::Declined)),
                    Some(_) => Some(Ok(())),
                },
            }
        }
    })
}
