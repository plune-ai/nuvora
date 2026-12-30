//! OAuth for installed apps (RFC 8252): the system browser, PKCE and a loopback redirect.

use crate::Error;
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use reqwest::Url;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{fmt, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::mpsc,
    time::timeout,
};

const CONSENT_TIMEOUT: Duration = Duration::from_secs(180);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_REQUEST: usize = 16 * 1024;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    Google,
    Microsoft,
}

impl Provider {
    pub fn name(self) -> &'static str {
        match self {
            Self::Google => "Google",
            Self::Microsoft => "Microsoft",
        }
    }

    pub fn client_id_variable(self) -> &'static str {
        match self {
            Self::Google => "GOOGLE_OAUTH_CLIENT_ID",
            Self::Microsoft => "MICROSOFT_OAUTH_CLIENT_ID",
        }
    }
}

/// A provider's OAuth client and addresses.
#[derive(Clone, Debug)]
pub struct Endpoints {
    pub client_id: String,
    /// Google issues one to desktop apps and requires it, although RFC 8252 (section 8.5)
    /// treats it as public. PKCE is what protects the exchange.
    pub client_secret: Option<String>,
    pub authorize: String,
    pub token: String,
    /// Where the provider's web API lives.
    pub api: String,
    pub scope: String,
    /// Google accepts only the IP literal here; Microsoft ignores the port only for the name.
    pub redirect_host: String,
}

impl Endpoints {
    /// The client from the environment, or the one compiled into a release build.
    pub fn configured(provider: Provider) -> Option<Self> {
        let pick = |name: &str, built_in: Option<&'static str>| {
            std::env::var(name)
                .ok()
                .or_else(|| built_in.map(str::to_owned))
                .map(|value| value.trim().to_owned())
                .filter(|value| !value.is_empty())
        };
        Some(match provider {
            Provider::Google => Self {
                client_id: pick(
                    "GOOGLE_OAUTH_CLIENT_ID",
                    option_env!("GOOGLE_OAUTH_CLIENT_ID"),
                )?,
                client_secret: pick(
                    "GOOGLE_OAUTH_CLIENT_SECRET",
                    option_env!("GOOGLE_OAUTH_CLIENT_SECRET"),
                ),
                authorize: "https://accounts.google.com/o/oauth2/v2/auth".into(),
                token: "https://oauth2.googleapis.com/token".into(),
                api: "https://www.googleapis.com".into(),
                scope: "https://mail.google.com/ openid email".into(),
                redirect_host: "127.0.0.1".into(),
            },
            Provider::Microsoft => Self {
                client_id: pick(
                    "MICROSOFT_OAUTH_CLIENT_ID",
                    option_env!("MICROSOFT_OAUTH_CLIENT_ID"),
                )?,
                client_secret: None,
                authorize: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize".into(),
                token: "https://login.microsoftonline.com/common/oauth2/v2.0/token".into(),
                api: "https://graph.microsoft.com".into(),
                scope: "https://outlook.office.com/IMAP.AccessAsUser.All \
                        https://outlook.office.com/SMTP.Send offline_access openid email profile"
                    .into(),
                redirect_host: "localhost".into(),
            },
        })
    }

    pub(crate) async fn refresh(
        &self,
        http: &reqwest::Client,
        refresh_token: &str,
    ) -> Result<Tokens, Error> {
        self.request(
            http,
            &[
                ("grant_type", "refresh_token"),
                ("refresh_token", refresh_token),
            ],
        )
        .await
    }

    async fn request(
        &self,
        http: &reqwest::Client,
        fields: &[(&str, &str)],
    ) -> Result<Tokens, Error> {
        let mut form = vec![("client_id", self.client_id.as_str())];
        form.extend(self.client_secret.as_deref().map(|s| ("client_secret", s)));
        form.extend(fields);
        let response = http
            .post(&self.token)
            .form(&form)
            .send()
            .await
            .map_err(|_| Error::Network)?;
        let status = response.status();
        if status.is_success() {
            return response.json().await.map_err(|_| Error::Protocol);
        }
        if status.is_server_error() || status.as_u16() == 429 {
            return Err(Error::Network);
        }
        #[derive(Deserialize)]
        struct Refusal {
            error: String,
        }
        // `invalid_grant` is final: the consent was withdrawn or the refresh token expired.
        // `interaction_required` is how Microsoft asks for the same thing.
        match response.json::<Refusal>().await {
            Ok(refusal)
                if matches!(
                    refusal.error.as_str(),
                    "invalid_grant" | "interaction_required"
                ) =>
            {
                Err(Error::NeedsSignIn)
            }
            _ => Err(Error::Refused),
        }
    }
}

#[derive(Deserialize)]
pub(crate) struct Tokens {
    pub access_token: String,
    pub refresh_token: Option<String>,
    pub expires_in: u64,
    /// What was really allowed: a person can clear a checkbox on the page. Absent when it is
    /// everything that was asked for (RFC 6749, section 5.1).
    pub scope: Option<String>,
    id_token: Option<String>,
}

/// A finished sign-in. `Debug` prints only the address.
pub struct SignedIn {
    pub email: String,
    pub provider: Provider,
    pub(crate) tokens: Tokens,
}

impl fmt::Debug for SignedIn {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SignedIn")
            .field("email", &self.email)
            .finish_non_exhaustive()
    }
}

pub(crate) async fn sign_in(
    endpoints: &Endpoints,
    provider: Provider,
    // The address to offer on the page.
    hint: Option<&str>,
    http: &reqwest::Client,
    open: impl FnOnce(&str) -> std::io::Result<()>,
) -> Result<SignedIn, Error> {
    let (verifier, state) = (random()?, random()?);
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    // Loopback only: nothing outside this computer can reach the listener.
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .await
        .map_err(|_| Error::Network)?;
    let port = listener.local_addr().map_err(|_| Error::Network)?.port();
    let redirect = format!("http://{}:{port}", endpoints.redirect_host);
    let mut page = Url::parse(&endpoints.authorize).map_err(|_| Error::Protocol)?;
    page.query_pairs_mut().extend_pairs([
        ("client_id", endpoints.client_id.as_str()),
        ("redirect_uri", &redirect),
        ("response_type", "code"),
        ("scope", &endpoints.scope),
        ("code_challenge", &challenge),
        ("code_challenge_method", "S256"),
        ("state", &state),
    ]);
    if provider == Provider::Google {
        // Without both, Google leaves out the refresh token when consent already exists.
        page.query_pairs_mut()
            .extend_pairs([("access_type", "offline"), ("prompt", "consent")]);
    } else {
        page.query_pairs_mut()
            .append_pair("prompt", "select_account");
    }
    if let Some(hint) = hint {
        page.query_pairs_mut().append_pair("login_hint", hint);
    }
    open(page.as_str()).map_err(|_| Error::BrowserFailed)?;
    let code = timeout(CONSENT_TIMEOUT, redirected(listener, state))
        .await
        .map_err(|_| Error::Timeout)??;
    let tokens = endpoints
        .request(
            http,
            &[
                ("grant_type", "authorization_code"),
                ("code", &code),
                ("code_verifier", &verifier),
                ("redirect_uri", &redirect),
            ],
        )
        .await?;
    let email = tokens
        .id_token
        .as_deref()
        .and_then(address)
        .ok_or(Error::Protocol)?;
    if tokens.refresh_token.is_none() {
        return Err(Error::Protocol);
    }
    Ok(SignedIn {
        email,
        provider,
        tokens,
    })
}

fn random() -> Result<String, Error> {
    let mut bytes = [0; 32];
    getrandom::fill(&mut bytes).map_err(|_| Error::Protocol)?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

/// The address inside an ID token. The signature is not checked: the token came straight from
/// the provider over TLS, which OpenID Connect Core (section 3.1.3.7) accepts for this flow.
fn address(id_token: &str) -> Option<String> {
    #[derive(Deserialize)]
    struct Claims {
        email: Option<String>,
        preferred_username: Option<String>,
    }
    let payload = id_token.split('.').nth(1)?;
    let claims: Claims =
        serde_json::from_slice(&URL_SAFE_NO_PAD.decode(payload.trim_end_matches('=')).ok()?)
            .ok()?;
    [claims.email, claims.preferred_username]
        .into_iter()
        .flatten()
        .map(|address| address.trim().to_lowercase())
        .find(|address| address.contains('@'))
}

/// Wait for the browser to come back with our `state`. Requests without it are answered and
/// ignored: any web page can call this port, and none may finish or cancel the sign-in.
async fn redirected(listener: TcpListener, state: String) -> Result<String, Error> {
    let (send, mut results) = mpsc::channel(1);
    loop {
        tokio::select! {
            result = results.recv() => return result.unwrap_or(Err(Error::Protocol)),
            accepted = listener.accept() => {
                let Ok((socket, _)) = accepted else { continue };
                let (send, state) = (send.clone(), state.clone());
                // Browsers open spare connections and leave them silent, so each one is
                // served on its own.
                tokio::spawn(async move {
                    if let Ok(Some(result)) = timeout(REQUEST_TIMEOUT, answer(socket, &state)).await {
                        let _ = send.send(result).await;
                    }
                });
            }
        }
    }
}

async fn answer(mut socket: TcpStream, state: &str) -> Option<Result<String, Error>> {
    let mut request = Vec::new();
    while !request.windows(4).any(|end| end == b"\r\n\r\n") {
        if socket.read_buf(&mut request).await.ok()? == 0 || request.len() > MAX_REQUEST {
            return None;
        }
    }
    let line = std::str::from_utf8(request.split(|byte| *byte == b'\r').next()?).ok()?;
    let target = line.strip_prefix("GET ")?.split(' ').next()?;
    let url = Url::parse("http://127.0.0.1").ok()?.join(target).ok()?;
    let value = |name: &str| {
        url.query_pairs()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.into_owned())
    };
    let result = if value("state").as_deref() != Some(state) {
        None
    } else if let Some(code) = value("code") {
        Some(Ok(code))
    } else {
        Some(Err(match value("error")?.as_str() {
            "access_denied" => Error::Cancelled,
            _ => Error::Refused,
        }))
    };
    let (status, text) = match &result {
        Some(Ok(_)) => (
            "200 OK",
            "Signed in. You can close this tab and return to Nuvora.",
        ),
        Some(Err(_)) => ("200 OK", "The sign-in did not finish. Return to Nuvora."),
        None => ("404 Not Found", "Nothing here."),
    };
    let page = format!(
        "<!doctype html><html lang=\"en\"><meta charset=\"utf-8\">\
         <meta name=\"color-scheme\" content=\"light dark\"><title>Nuvora</title>\
         <p style=\"font:16px system-ui;text-align:center;padding:3rem\">{text}"
    );
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\n\
         Cache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n\r\n{page}",
        page.len()
    );
    let _ = socket.write_all(response.as_bytes()).await;
    let _ = socket.shutdown().await;
    result
}
