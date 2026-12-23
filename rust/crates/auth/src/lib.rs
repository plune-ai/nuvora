//! Signing in: secrets in the system credential store, and OAuth for Google and Microsoft.
//! Access tokens stay in memory. No error or debug output contains a secret.

mod grant;
mod oauth;
mod secrets;

pub use grant::Grant;
pub use oauth::{Endpoints, Provider, SignedIn};
pub use reqwest::Response;
pub use secrets::{Keyring, Secret, SecretStore};

use nuvora_core::Credentials;
use oauth::Tokens;
use std::{
    collections::HashMap,
    fmt,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

/// Refresh this long before a token expires: the clock and the network are not exact.
const SKEW: Duration = Duration::from_secs(60);

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Error {
    /// The credential store does not work, and why.
    SecretsUnavailable(&'static str),
    /// This build has no OAuth client for the provider.
    NotConfigured(Provider),
    /// The person closed or refused the consent page.
    Cancelled,
    Timeout,
    BrowserFailed,
    Network,
    /// The provider answered with something unusable.
    Protocol,
    /// The provider refused the request.
    Refused,
    /// The person finished the page with another account.
    OtherAccount,
    /// The person finished the page without allowing what was asked for.
    NotAllowed,
    /// The stored sign-in is missing, expired or revoked. Only a person can fix it.
    NeedsSignIn,
}

impl Error {
    /// A stable code the interface can react to.
    pub fn code(&self) -> &'static str {
        match self {
            Self::SecretsUnavailable(_) => "SECRETS_UNAVAILABLE",
            Self::NotConfigured(_) => "OAUTH_NOT_CONFIGURED",
            Self::Cancelled => "CANCELLED",
            Self::Timeout => "TIMEOUT",
            Self::BrowserFailed => "BROWSER_FAILED",
            Self::Network => "NETWORK",
            Self::Protocol => "PROTOCOL",
            Self::Refused => "REFUSED",
            Self::OtherAccount => "OTHER_ACCOUNT",
            Self::NotAllowed => "NOT_ALLOWED",
            Self::NeedsSignIn => "NEEDS_REAUTH",
        }
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::SecretsUnavailable(why) => write!(
                f,
                "The system credential store cannot be used: {why}. Nuvora does not save \
                 passwords anywhere else."
            ),
            Self::NotConfigured(provider) => write!(
                f,
                "This build has no {} sign-in. Set {} and start again.",
                provider.name(),
                provider.client_id_variable()
            ),
            Self::Cancelled => f.write_str("The sign-in was cancelled."),
            Self::Timeout => f.write_str("The sign-in page was not completed in time."),
            Self::BrowserFailed => f.write_str("The browser could not be opened."),
            Self::Network => f.write_str("The sign-in server could not be reached."),
            Self::Protocol => f.write_str("The sign-in server sent an unexpected answer."),
            Self::Refused => f.write_str("The sign-in server refused the request."),
            Self::OtherAccount => f.write_str(
                "You signed in with another account. Choose the one that Nuvora asked about.",
            ),
            Self::NotAllowed => {
                f.write_str("The access was not given. Try again and leave the checkbox on.")
            }
            Self::NeedsSignIn => {
                f.write_str("The sign-in has expired or was revoked. Connect the account again.")
            }
        }
    }
}

impl std::error::Error for Error {}

struct Token {
    value: String,
    expires: Instant,
}

/// One account's access token. The lock is held during a refresh, so callers that arrive
/// meanwhile wait for that one request and use its result.
type Slot = Arc<tokio::sync::Mutex<Option<Token>>>;

#[derive(Clone)]
pub struct Auth {
    secrets: Arc<dyn SecretStore>,
    http: reqwest::Client,
    endpoints: Arc<dyn Fn(Provider) -> Option<Endpoints> + Send + Sync>,
    tokens: Arc<Mutex<HashMap<String, Slot>>>,
}

impl Auth {
    pub fn new(secrets: Arc<dyn SecretStore>, http: reqwest::Client) -> Self {
        Self::with_endpoints(secrets, http, Endpoints::configured)
    }

    pub fn with_endpoints(
        secrets: Arc<dyn SecretStore>,
        http: reqwest::Client,
        endpoints: impl Fn(Provider) -> Option<Endpoints> + Send + Sync + 'static,
    ) -> Self {
        Self {
            secrets,
            http,
            endpoints: Arc::new(endpoints),
            tokens: Arc::default(),
        }
    }

    /// Credentials that should work now, refreshing an expired access token first.
    pub async fn credentials(&self, account: &str) -> Result<Credentials, Error> {
        self.resolve(account, None).await
    }

    /// Credentials after a server refused `refused`. A token another caller has replaced
    /// meanwhile is returned as it is; a password cannot be renewed.
    pub async fn renew(&self, account: &str, refused: &Credentials) -> Result<Credentials, Error> {
        match refused {
            Credentials::Password { .. } => Err(Error::NeedsSignIn),
            Credentials::XOAuth2 { access_token, .. } => {
                self.resolve(account, Some(access_token)).await
            }
        }
    }

    async fn resolve(&self, account: &str, refused: Option<&str>) -> Result<Credentials, Error> {
        let slot = self.slot(account);
        let mut token = slot.lock().await;
        let usable = token.as_ref().filter(|token| {
            token.expires > Instant::now() + SKEW && refused != Some(token.value.as_str())
        });
        let access_token = match usable {
            Some(token) => token.value.clone(),
            None => match self.load(account).await?.ok_or(Error::NeedsSignIn)? {
                Secret::Password { user, password } => {
                    return Ok(Credentials::Password { user, password });
                }
                Secret::OAuth {
                    provider,
                    refresh_token,
                } => {
                    let endpoints = self.endpoints(provider)?;
                    let fresh = endpoints.refresh(&self.http, &refresh_token).await?;
                    // Microsoft replaces the refresh token on every use; Google keeps it.
                    if let Some(next) = &fresh.refresh_token
                        && *next != refresh_token
                    {
                        let secret = Secret::OAuth {
                            provider,
                            refresh_token: next.clone(),
                        };
                        self.save(account, secret).await?;
                    }
                    token.insert(fresh.into_token()).value.clone()
                }
            },
        };
        Ok(Credentials::XOAuth2 {
            user: account.to_owned(),
            access_token,
        })
    }

    /// Sign in through the system browser. `open` shows the consent page. Nothing is stored
    /// until the caller saves the result with [`Auth::remember`].
    pub async fn sign_in(
        &self,
        provider: Provider,
        open: impl FnOnce(&str) -> std::io::Result<()>,
    ) -> Result<SignedIn, Error> {
        oauth::sign_in(&self.endpoints(provider)?, provider, None, &self.http, open).await
    }

    /// Store a finished sign-in and use its access token until that expires.
    pub async fn remember(&self, signed_in: SignedIn) -> Result<(), Error> {
        let SignedIn {
            email,
            provider,
            tokens,
        } = signed_in;
        let refresh_token = tokens.refresh_token.clone().ok_or(Error::Protocol)?;
        let slot = self.slot(&email);
        let mut token = slot.lock().await;
        let secret = Secret::OAuth {
            provider,
            refresh_token,
        };
        self.save(&email, secret).await?;
        *token = Some(tokens.into_token());
        Ok(())
    }

    pub async fn save(&self, account: &str, secret: Secret) -> Result<(), Error> {
        self.blocking(account, move |store, account| store.save(account, &secret))
            .await
    }

    /// Forget the account and everything it was allowed besides mail.
    pub async fn forget(&self, account: &str) -> Result<(), Error> {
        for grant in Grant::ALL {
            self.drop_secret(&grant.key(account)).await?;
        }
        self.drop_secret(account).await
    }

    pub(crate) async fn drop_secret(&self, account: &str) -> Result<(), Error> {
        self.tokens
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .remove(account);
        self.blocking(account, |store, account| store.delete(account))
            .await
    }

    async fn load(&self, account: &str) -> Result<Option<Secret>, Error> {
        self.blocking(account, |store, account| store.load(account))
            .await
    }

    /// Credential stores block, and may wait for a person to unlock them.
    async fn blocking<T: Send + 'static>(
        &self,
        account: &str,
        work: impl FnOnce(&dyn SecretStore, &str) -> Result<T, Error> + Send + 'static,
    ) -> Result<T, Error> {
        let (store, account) = (self.secrets.clone(), account.to_owned());
        tokio::task::spawn_blocking(move || work(store.as_ref(), &account))
            .await
            .unwrap_or(Err(Error::SecretsUnavailable("it reported a failure")))
    }

    fn endpoints(&self, provider: Provider) -> Result<Endpoints, Error> {
        (self.endpoints)(provider).ok_or(Error::NotConfigured(provider))
    }

    fn slot(&self, account: &str) -> Slot {
        self.tokens
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .entry(account.to_owned())
            .or_default()
            .clone()
    }
}

impl Tokens {
    fn into_token(self) -> Token {
        Token {
            value: self.access_token,
            expires: Instant::now() + Duration::from_secs(self.expires_in),
        }
    }
}
