//! Access beyond mail. It is asked for when a person first uses the feature, never at sign-in,
//! and is kept as a sign-in of its own next to the one for mail.

use crate::{Auth, Endpoints, Error, Provider, SignedIn, oauth};
use nuvora_core::Credentials;
use reqwest::{Response, StatusCode, Url};
use std::time::Duration;

/// Long enough for a large attachment on a slow line.
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(300);

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Grant {
    /// Read the files in Google Drive.
    Drive,
    /// Read the events in Google Calendar.
    Calendar,
}

impl Grant {
    pub(crate) const ALL: [Self; 2] = [Self::Drive, Self::Calendar];

    fn provider(self) -> Provider {
        match self {
            Self::Drive | Self::Calendar => Provider::Google,
        }
    }

    fn scope(self) -> &'static str {
        match self {
            Self::Drive => "https://www.googleapis.com/auth/drive.readonly",
            Self::Calendar => "https://www.googleapis.com/auth/calendar.events.readonly",
        }
    }

    /// The name of its secret. A domain has no `#`, so it is never the name of an account.
    pub(crate) fn key(self, account: &str) -> String {
        match self {
            Self::Drive => format!("{account}#drive"),
            Self::Calendar => format!("{account}#calendar"),
        }
    }
}

impl Auth {
    /// Ask the person for `grant` on the provider's page, and keep it.
    pub async fn allow(
        &self,
        account: &str,
        grant: Grant,
        open: impl FnOnce(&str) -> std::io::Result<()>,
    ) -> Result<(), Error> {
        let endpoints = Endpoints {
            // The address tells whose files these are.
            scope: format!("{} openid email", grant.scope()),
            ..self.endpoints(grant.provider())?
        };
        let provider = grant.provider();
        let signed_in =
            oauth::sign_in(&endpoints, provider, Some(account), &self.http, open).await?;
        if !signed_in.email.eq_ignore_ascii_case(account) {
            return Err(Error::OtherAccount);
        }
        let given = signed_in.tokens.scope.as_deref();
        if given.is_some_and(|given| !given.split(' ').any(|scope| scope == grant.scope())) {
            return Err(Error::NotAllowed);
        }
        self.remember(SignedIn {
            email: grant.key(account),
            ..signed_in
        })
        .await
    }

    /// Read from the provider's web API. [`Error::NeedsSignIn`] means that the person has to
    /// allow it first, or again. Any other answer of the server is the caller's to judge.
    pub async fn get(
        &self,
        account: &str,
        grant: Grant,
        path: &[&str],
        query: &[(&str, &str)],
    ) -> Result<Response, Error> {
        let mut url =
            Url::parse(&self.endpoints(grant.provider())?.api).map_err(|_| Error::Protocol)?;
        url.path_segments_mut()
            .map_err(|()| Error::Protocol)?
            .extend(path);
        url.query_pairs_mut().extend_pairs(query);
        let key = grant.key(account);
        let ask = async |credentials: &Credentials| match credentials {
            Credentials::XOAuth2 { access_token, .. } => self
                .http
                .get(url.clone())
                .bearer_auth(access_token)
                .timeout(DOWNLOAD_TIMEOUT)
                .send()
                .await
                .map_err(|_| Error::Network),
            Credentials::Password { .. } => Err(Error::NeedsSignIn),
        };
        let credentials = self.credentials(&key).await?;
        let response = ask(&credentials).await?;
        if response.status() != StatusCode::UNAUTHORIZED {
            return Ok(response);
        }
        // The token may have been revoked before it expired: one new token, one retry.
        let response = ask(&self.renew(&key, &credentials).await?).await?;
        match response.status() {
            StatusCode::UNAUTHORIZED => Err(Error::NeedsSignIn),
            _ => Ok(response),
        }
    }
}
