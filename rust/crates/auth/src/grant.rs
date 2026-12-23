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
    GoogleCalendar,
    /// Read the events in Outlook, without their texts.
    MicrosoftCalendar,
}

impl Grant {
    pub(crate) const ALL: [Self; 3] = [Self::Drive, Self::GoogleCalendar, Self::MicrosoftCalendar];

    fn provider(self) -> Provider {
        match self {
            Self::Drive | Self::GoogleCalendar => Provider::Google,
            Self::MicrosoftCalendar => Provider::Microsoft,
        }
    }

    fn scope(self) -> &'static str {
        match self {
            Self::Drive => "https://www.googleapis.com/auth/drive.readonly",
            Self::GoogleCalendar => "https://www.googleapis.com/auth/calendar.events.readonly",
            Self::MicrosoftCalendar => "https://graph.microsoft.com/Calendars.ReadBasic",
        }
    }

    /// The name of its secret. A domain has no `#`, so it is never the name of an account.
    pub(crate) fn key(self, account: &str) -> String {
        match self {
            Self::Drive => format!("{account}#drive"),
            Self::GoogleCalendar => format!("{account}#calendar"),
            Self::MicrosoftCalendar => format!("{account}#outlook-calendar"),
        }
    }
}

impl Grant {
    /// What to ask for. The address tells whose files these are, and Microsoft gives a token to
    /// renew the access with only when it is asked to.
    fn request(self) -> String {
        let more = match self.provider() {
            Provider::Google => "openid email",
            Provider::Microsoft => "openid email profile offline_access",
        };
        format!("{} {more}", self.scope())
    }

    /// Whether the answer of the provider has it. Microsoft writes its names in any case, and may
    /// leave out the address before them.
    fn is_in(self, given: &str) -> bool {
        let wanted = self.scope();
        let short = wanted.rsplit('/').next().unwrap_or(wanted);
        given.split(' ').any(|scope| match self.provider() {
            Provider::Google => scope == wanted,
            Provider::Microsoft => {
                scope.eq_ignore_ascii_case(wanted) || scope.eq_ignore_ascii_case(short)
            }
        })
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
            scope: grant.request(),
            ..self.endpoints(grant.provider())?
        };
        let provider = grant.provider();
        let signed_in =
            oauth::sign_in(&endpoints, provider, Some(account), &self.http, open).await?;
        if !signed_in.email.eq_ignore_ascii_case(account) {
            return Err(Error::OtherAccount);
        }
        let given = signed_in.tokens.scope.as_deref();
        if given.is_some_and(|given| !grant.is_in(given)) {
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
        let mut url = self.api(grant)?;
        url.path_segments_mut()
            .map_err(|()| Error::Protocol)?
            .extend(path);
        url.query_pairs_mut().extend_pairs(query);
        self.read(account, grant, url).await
    }

    /// The same for an address that the API itself has given for the rest of an answer. It gets
    /// the token, so it must lead to the same server.
    pub async fn get_next(
        &self,
        account: &str,
        grant: Grant,
        link: &str,
    ) -> Result<Response, Error> {
        let url = Url::parse(link).map_err(|_| Error::Protocol)?;
        if url.origin() != self.api(grant)?.origin() {
            return Err(Error::Protocol);
        }
        self.read(account, grant, url).await
    }

    fn api(&self, grant: Grant) -> Result<Url, Error> {
        let api = self.endpoints(grant.provider())?.api;
        Url::parse(&api).map_err(|_| Error::Protocol)
    }

    async fn read(&self, account: &str, grant: Grant, url: Url) -> Result<Response, Error> {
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn microsoft_may_name_an_access_in_its_own_way() {
        let given = |scope| Grant::MicrosoftCalendar.is_in(scope);
        assert!(given(
            "openid https://graph.microsoft.com/calendars.readbasic"
        ));
        assert!(given("Calendars.ReadBasic profile"));
        assert!(!given("openid profile email"));
        assert!(!Grant::GoogleCalendar.is_in("calendar.events.readonly"));
    }
}
