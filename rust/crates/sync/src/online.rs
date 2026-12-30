//! What the online services share: asking for access, and reading.

use crate::{Engine, Failure, Result};
use nuvora_auth::{Error as AuthError, Grant, Response};
use serde::{Deserialize, de::DeserializeOwned};

pub(crate) struct Service {
    pub grant: Grant,
    /// As people know it.
    pub name: &'static str,
    /// What it means that something is not found.
    pub missing: &'static str,
    /// The most bytes that one answer may have.
    pub limit: usize,
    pub too_large: &'static str,
}

impl Service {
    fn offline(&self) -> Failure {
        Failure::Offline(format!("{} could not be reached.", self.name))
    }

    pub(crate) fn parse<T: DeserializeOwned>(
        &self,
        bytes: &[u8],
    ) -> std::result::Result<T, Problem> {
        let unknown = |_| refused(&format!("{} sent an unknown answer.", self.name));
        serde_json::from_slice(bytes).map_err(unknown)
    }

    pub(crate) async fn finish(
        &self,
        mut answer: Response,
    ) -> std::result::Result<Vec<u8>, Problem> {
        let status = answer.status();
        if status.is_server_error() || status.as_u16() == 429 {
            return Err(self.offline().into());
        }
        if status.as_u16() == 404 {
            return Err(refused(self.missing));
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = answer.chunk().await.map_err(|_| self.offline())? {
            bytes.extend_from_slice(&chunk);
            if bytes.len() > self.limit {
                return Err(refused(self.too_large));
            }
        }
        if !status.is_success() {
            let why = reason(&bytes).unwrap_or_else(|| status.as_u16().to_string());
            return Err(refused(&format!(
                "{} refused the request: {why}",
                self.name
            )));
        }
        Ok(bytes)
    }
}

pub(crate) enum Problem {
    Auth(AuthError),
    Other(Failure),
}

impl From<AuthError> for Problem {
    fn from(error: AuthError) -> Self {
        Self::Auth(error)
    }
}

impl From<Failure> for Problem {
    fn from(failure: Failure) -> Self {
        Self::Other(failure)
    }
}

pub(crate) fn refused(why: &str) -> Problem {
    Failure::Refused(why.into()).into()
}

/// `None` stands for an access that the person has not given yet, or has withdrawn.
pub(crate) fn allowed<T>(
    service: &Service,
    result: std::result::Result<T, Problem>,
) -> Result<Option<T>> {
    match result {
        Ok(value) => Ok(Some(value)),
        Err(Problem::Auth(AuthError::NeedsSignIn)) => Ok(None),
        Err(Problem::Auth(AuthError::Network)) => Err(service.offline()),
        Err(Problem::Auth(error)) => Err(error.into()),
        Err(Problem::Other(failure)) => Err(failure),
    }
}

/// The service's own words for a refusal. They tell an API that is switched off from a company that
/// does not allow the access.
fn reason(body: &[u8]) -> Option<String> {
    #[derive(Deserialize)]
    struct Answer {
        error: Reason,
    }
    #[derive(Deserialize)]
    struct Reason {
        message: String,
    }
    let answer: Answer = serde_json::from_slice(body).ok()?;
    let message = answer.error.message.replace(char::is_control, " ");
    Some(message.chars().take(300).collect())
}

impl Engine {
    /// Ask the person for access on the provider's page. False when they refuse.
    pub async fn allow(
        &self,
        account: i64,
        grant: Grant,
        open: impl FnOnce(&str) -> std::io::Result<()>,
    ) -> Result<bool> {
        let email = self.account(account)?.email;
        match self.0.auth.allow(&email, grant, open).await {
            Ok(()) => Ok(true),
            Err(AuthError::Cancelled) => Ok(false),
            Err(error) => Err(error.into()),
        }
    }

    pub(crate) async fn online_json<T: DeserializeOwned>(
        &self,
        service: &Service,
        email: &str,
        path: &[&str],
        query: &[(&str, &str)],
    ) -> std::result::Result<T, Problem> {
        service.parse(&self.online_bytes(service, email, path, query).await?)
    }

    /// The rest of an answer, from the address that came with its beginning.
    pub(crate) async fn online_next<T: DeserializeOwned>(
        &self,
        service: &Service,
        email: &str,
        link: &str,
    ) -> std::result::Result<T, Problem> {
        let answer = self.0.auth.get_next(email, service.grant, link).await?;
        service.parse(&service.finish(answer).await?)
    }

    pub(crate) async fn online_send(
        &self,
        service: &Service,
        email: &str,
        path: &[&str],
        body: &serde_json::Value,
    ) -> std::result::Result<Response, Problem> {
        let body = body.to_string();
        Ok(self.0.auth.post(email, service.grant, path, body).await?)
    }

    /// Change something there, if it still is `version`.
    pub(crate) async fn online_change(
        &self,
        service: &Service,
        email: &str,
        path: &[&str],
        version: Option<&str>,
        body: &serde_json::Value,
    ) -> std::result::Result<Response, Problem> {
        let body = body.to_string();
        let auth = &self.0.auth;
        Ok(auth
            .patch(email, service.grant, path, version, body)
            .await?)
    }

    pub(crate) async fn online_bytes(
        &self,
        service: &Service,
        email: &str,
        path: &[&str],
        query: &[(&str, &str)],
    ) -> std::result::Result<Vec<u8>, Problem> {
        let answer = self.0.auth.get(email, service.grant, path, query).await?;
        service.finish(answer).await
    }
}
