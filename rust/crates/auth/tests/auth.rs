//! Sign-in and token refresh against a fake OAuth server and an in-memory secret store.

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use nuvora_auth::{Auth, Endpoints, Error, Grant, Keyring, Provider, Secret, SecretStore};
use nuvora_core::Credentials;
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, VecDeque},
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
};

const ME: &str = "me@example.test";

#[derive(Default)]
struct Memory {
    secrets: Mutex<HashMap<String, Secret>>,
    broken: bool,
}

impl SecretStore for Memory {
    fn load(&self, account: &str) -> Result<Option<Secret>, Error> {
        Ok(self.secrets.lock().unwrap().get(account).cloned())
    }
    fn save(&self, account: &str, secret: &Secret) -> Result<(), Error> {
        if self.broken {
            return Err(Error::SecretsUnavailable("no credential store is running"));
        }
        let mut secrets = self.secrets.lock().unwrap();
        secrets.insert(account.into(), secret.clone());
        Ok(())
    }
    fn delete(&self, account: &str) -> Result<(), Error> {
        self.secrets.lock().unwrap().remove(account);
        Ok(())
    }
}

type Form = HashMap<String, String>;

/// Answers requests with the queued replies and records the forms. A request without a form is
/// recorded as its first line and its token.
struct Fake {
    url: String,
    forms: Arc<Mutex<Vec<Form>>>,
}

impl Fake {
    async fn start(replies: Vec<(&'static str, String)>) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let forms: Arc<Mutex<Vec<Form>>> = Arc::default();
        let (seen, mut replies) = (forms.clone(), VecDeque::from(replies));
        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                let (head, body) = request(&mut socket).await;
                let form = reqwest::Url::parse(&format!("http://x/?{body}")).unwrap();
                let mut form: Form = form.query_pairs().into_owned().collect();
                if body.is_empty() {
                    let token = head.lines().find(|line| line.starts_with("authorization:"));
                    form.insert("line".into(), head.lines().next().unwrap().into());
                    form.insert("token".into(), token.unwrap_or_default().into());
                }
                seen.lock().unwrap().push(form);
                // Long enough for concurrent callers to pile up behind the first one.
                tokio::time::sleep(Duration::from_millis(50)).await;
                let (status, body) = replies.pop_front().expect("one more token request");
                let reply = format!(
                    "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\n\
                     Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                socket.write_all(reply.as_bytes()).await.unwrap();
            }
        });
        Self { url, forms }
    }

    fn auth(&self, secrets: Arc<Memory>) -> Auth {
        let url = self.url.clone();
        Auth::with_endpoints(secrets, nuvora_net::http().unwrap(), move |provider| {
            (provider == Provider::Google).then(|| Endpoints {
                client_id: "client".into(),
                client_secret: Some("not-confidential".into()),
                authorize: format!("{url}/authorize"),
                token: format!("{url}/token"),
                api: url.clone(),
                scope: "mail openid".into(),
                redirect_host: "127.0.0.1".into(),
            })
        })
    }

    fn requests(&self) -> usize {
        self.forms.lock().unwrap().len()
    }
}

async fn request(socket: &mut TcpStream) -> (String, String) {
    let mut bytes = Vec::new();
    loop {
        socket.read_buf(&mut bytes).await.unwrap();
        let text = String::from_utf8_lossy(&bytes);
        if let Some((head, body)) = text.split_once("\r\n\r\n") {
            let length = head
                .lines()
                .filter_map(|line| line.split_once(": "))
                .find(|(name, _)| name.eq_ignore_ascii_case("content-length"))
                .map_or(0, |(_, value)| value.parse().unwrap());
            if body.len() >= length {
                return (head.to_owned(), body.to_owned());
            }
        }
    }
}

fn tokens(access: &str, refresh: Option<&str>, expires_in: u64) -> String {
    let claims = URL_SAFE_NO_PAD.encode(r#"{"email":"Me@Example.test"}"#);
    let refresh = refresh.map_or(String::new(), |token| {
        format!(r#""refresh_token":"{token}","#)
    });
    format!(
        r#"{{"access_token":"{access}",{refresh}"expires_in":{expires_in},"id_token":"h.{claims}.s"}}"#
    )
}

fn stored(refresh_token: &str) -> Arc<Memory> {
    let memory = Memory::default();
    memory
        .save(
            ME,
            &Secret::OAuth {
                provider: Provider::Google,
                refresh_token: refresh_token.into(),
            },
        )
        .unwrap();
    Arc::new(memory)
}

fn access(credentials: Credentials) -> String {
    match credentials {
        Credentials::XOAuth2 { user, access_token } => {
            assert_eq!(user, ME);
            access_token
        }
        Credentials::Password { .. } => panic!("expected a token"),
    }
}

async fn visit(url: String) -> String {
    let address = url
        .strip_prefix("http://")
        .unwrap()
        .split(['/', '?'])
        .next()
        .unwrap();
    let mut socket = TcpStream::connect(address).await.unwrap();
    let target = url.split_once(address).unwrap().1;
    let request = format!(
        "GET /{} HTTP/1.1\r\nHost: x\r\n\r\n",
        target.trim_start_matches('/')
    );
    socket.write_all(request.as_bytes()).await.unwrap();
    let mut page = String::new();
    socket.read_to_string(&mut page).await.unwrap();
    page
}

/// Play the browser: read the consent address and come back with `reply` to the redirect.
fn browser(
    page: &str,
    reply: impl FnOnce(&HashMap<String, String>) -> Vec<String> + Send + 'static,
) -> HashMap<String, String> {
    let query: HashMap<String, String> = reqwest::Url::parse(page)
        .unwrap()
        .query_pairs()
        .into_owned()
        .collect();
    let sent = query.clone();
    tokio::spawn(async move {
        for answer in reply(&sent) {
            visit(format!("{}/?{answer}", sent["redirect_uri"])).await;
        }
    });
    query
}

#[tokio::test]
async fn signs_in_with_pkce_and_ignores_callbacks_from_strangers() {
    let fake = Fake::start(vec![("200", tokens("first", Some("refresh"), 3600))]).await;
    let secrets = Arc::new(Memory::default());
    let auth = fake.auth(secrets.clone());
    let mut asked = HashMap::new();
    let signed_in = auth
        .sign_in(Provider::Google, |page| {
            asked = browser(page, |query| {
                vec![
                    "code=forged&state=guess".into(),
                    "error=access_denied".into(),
                    format!("code=real&state={}", query["state"]),
                ]
            });
            Ok(())
        })
        .await
        .unwrap();
    assert_eq!(signed_in.email, ME);
    assert!(secrets.secrets.lock().unwrap().is_empty());
    auth.remember(signed_in).await.unwrap();
    assert_eq!(access(auth.credentials(ME).await.unwrap()), "first");

    let forms = fake.forms.lock().unwrap();
    assert_eq!(forms.len(), 1);
    assert_eq!(forms[0]["code"], "real");
    assert_eq!(forms[0]["redirect_uri"], asked["redirect_uri"]);
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(forms[0]["code_verifier"].as_bytes()));
    assert_eq!(challenge, asked["code_challenge"]);
    assert_eq!(asked["access_type"], "offline");
}

#[tokio::test]
async fn a_refused_consent_and_a_missing_refresh_token_are_errors() {
    let fake = Fake::start(vec![("200", tokens("short-lived", None, 3600))]).await;
    let auth = fake.auth(Arc::default());
    let denied = auth.sign_in(Provider::Google, |page| {
        browser(page, |query| {
            vec![format!("error=access_denied&state={}", query["state"])]
        });
        Ok(())
    });
    assert_eq!(denied.await.unwrap_err(), Error::Cancelled);
    let incomplete = auth.sign_in(Provider::Google, |page| {
        browser(page, |query| {
            vec![format!("code=c&state={}", query["state"])]
        });
        Ok(())
    });
    assert_eq!(incomplete.await.unwrap_err(), Error::Protocol);
    let missing = auth.sign_in(Provider::Microsoft, |_| Ok(()));
    assert_eq!(
        missing.await.unwrap_err(),
        Error::NotConfigured(Provider::Microsoft)
    );
}

#[tokio::test]
async fn concurrent_callers_share_one_refresh_and_keep_a_rotated_token() {
    let fake = Fake::start(vec![
        ("200", tokens("one", Some("rotated"), 3600)),
        ("200", tokens("two", None, 3600)),
    ])
    .await;
    let secrets = stored("original");
    let auth = fake.auth(secrets.clone());
    let (a, b, c) = tokio::join!(
        auth.credentials(ME),
        auth.credentials(ME),
        auth.credentials(ME)
    );
    let refused = a.unwrap();
    assert_eq!([b.unwrap(), c.unwrap()], [refused.clone(), refused.clone()]);
    assert_eq!(fake.requests(), 1);

    // Two connections refused with the same token: again one request.
    let (a, b) = tokio::join!(auth.renew(ME, &refused), auth.renew(ME, &refused));
    assert_eq!(access(a.unwrap()), "two");
    assert_eq!(access(b.unwrap()), "two");
    let forms = fake.forms.lock().unwrap();
    assert_eq!(forms.len(), 2);
    assert_eq!(forms[0]["refresh_token"], "original");
    assert_eq!(forms[1]["refresh_token"], "rotated");
}

#[tokio::test]
async fn an_expiring_token_is_replaced_and_a_revoked_one_asks_for_a_new_sign_in() {
    let fake = Fake::start(vec![
        ("200", tokens("expires-soon", None, 30)),
        ("503", "busy".into()),
        ("400", r#"{"error":"invalid_grant"}"#.into()),
    ])
    .await;
    let auth = fake.auth(stored("refresh"));
    assert_eq!(access(auth.credentials(ME).await.unwrap()), "expires-soon");
    assert_eq!(auth.credentials(ME).await.unwrap_err(), Error::Network);
    assert_eq!(auth.credentials(ME).await.unwrap_err(), Error::NeedsSignIn);
}

#[tokio::test]
async fn passwords_are_returned_as_they_are_and_forgetting_removes_the_secret() {
    let fake = Fake::start(vec![]).await;
    let secrets = Arc::new(Memory::default());
    let auth = fake.auth(secrets.clone());
    let secret = Secret::Password {
        user: "login".into(),
        password: "hunter2".into(),
    };
    assert!(!format!("{secret:?}").contains("hunter2"));
    auth.save(ME, secret).await.unwrap();
    let credentials = auth.credentials(ME).await.unwrap();
    assert_eq!(credentials.user(), "login");
    assert_eq!(
        auth.renew(ME, &credentials).await.unwrap_err(),
        Error::NeedsSignIn
    );
    auth.forget(ME).await.unwrap();
    assert!(secrets.secrets.lock().unwrap().is_empty());
    assert_eq!(auth.credentials(ME).await.unwrap_err(), Error::NeedsSignIn);

    let broken = fake.auth(Arc::new(Memory {
        broken: true,
        ..Memory::default()
    }));
    let secret = Secret::Password {
        user: "login".into(),
        password: "hunter2".into(),
    };
    let error = broken.save(ME, secret).await.unwrap_err();
    assert_eq!(error.code(), "SECRETS_UNAVAILABLE");
    assert!(!error.to_string().contains("hunter2"));
}

const DRIVE: &str = "https://www.googleapis.com/auth/drive.readonly";

fn given(tokens: String, scope: &str) -> String {
    tokens.replacen('{', &format!(r#"{{"scope":"{scope}","#), 1)
}

async fn allow(auth: &Auth, account: &str) -> (Result<(), Error>, HashMap<String, String>) {
    let mut asked = HashMap::new();
    let answer = auth.allow(account, Grant::Drive, |page| {
        asked = browser(page, |query| {
            vec![format!("code=c&state={}", query["state"])]
        });
        Ok(())
    });
    (answer.await, asked)
}

#[tokio::test]
async fn access_beyond_mail_is_asked_for_apart_and_leaves_the_sign_in_alone() {
    let fake = Fake::start(vec![
        (
            "200",
            given(
                tokens("drive-1", Some("d"), 3600),
                &format!("openid {DRIVE}"),
            ),
        ),
        ("401", "{}".into()),
        ("200", tokens("drive-2", None, 3600)),
        ("200", "files".into()),
        ("401", "{}".into()),
        ("400", r#"{"error":"invalid_grant"}"#.into()),
    ])
    .await;
    let secrets = stored("mail");
    let auth = fake.auth(secrets.clone());
    let path = ["files", "a/b?"];
    let get = || auth.get(ME, Grant::Drive, &path, &[("q", "x y")]);
    // Nothing is asked before a person wants it.
    assert_eq!(get().await.unwrap_err(), Error::NeedsSignIn);
    assert_eq!(fake.requests(), 0);

    let (answer, asked) = allow(&auth, ME).await;
    answer.unwrap();
    assert_eq!(asked["scope"], format!("{DRIVE} openid email"));
    assert_eq!(asked["login_hint"], ME);
    let mail = secrets.load(ME).unwrap();
    assert_eq!(mail, stored("mail").load(ME).unwrap());

    // The first token was revoked early: one new token and one more try.
    assert_eq!(get().await.unwrap().text().await.unwrap(), "files");
    {
        let forms = fake.forms.lock().unwrap();
        assert_eq!(forms[1]["line"], "GET /files/a%2Fb%3F?q=x+y HTTP/1.1");
        assert_eq!(forms[1]["token"], "authorization: Bearer drive-1");
        assert_eq!(forms[3]["token"], "authorization: Bearer drive-2");
    }
    // The rest of an answer is read only from the same server.
    let foreign = auth.get_next(ME, Grant::Drive, "https://example.test/files?page=2");
    assert_eq!(foreign.await.unwrap_err(), Error::Protocol);
    // The person took the access back.
    assert_eq!(get().await.unwrap_err(), Error::NeedsSignIn);

    auth.forget(ME).await.unwrap();
    assert!(secrets.secrets.lock().unwrap().is_empty());
}

#[tokio::test]
async fn a_cleared_checkbox_and_another_account_give_no_access() {
    let answer = || given(tokens("t", Some("r"), 3600), "openid email");
    let fake = Fake::start(vec![("200", answer()), ("200", answer())]).await;
    let secrets = Arc::new(Memory::default());
    let auth = fake.auth(secrets.clone());
    let (cleared, _) = allow(&auth, ME).await;
    assert_eq!(cleared.unwrap_err(), Error::NotAllowed);
    let (other, _) = allow(&auth, "other@example.test").await;
    assert_eq!(other.unwrap_err(), Error::OtherAccount);
    assert!(secrets.secrets.lock().unwrap().is_empty());
}

/// The real credential store. Linux build machines have none, so this runs where it exists.
#[test]
#[cfg_attr(target_os = "linux", ignore = "needs a running Secret Service")]
fn the_system_credential_store_keeps_and_deletes_a_long_secret() {
    let store = Keyring::new(format!("nuvora-test-{}", std::process::id()));
    let secret = Secret::OAuth {
        provider: Provider::Microsoft,
        refresh_token: "r".repeat(2000),
    };
    assert_eq!(store.load(ME).unwrap(), None);
    store.save(ME, &secret).unwrap();
    let loaded = store.load(ME);
    store.delete(ME).unwrap();
    store.delete(ME).unwrap();
    assert_eq!(loaded.unwrap(), Some(secret));
    assert_eq!(store.load(ME).unwrap(), None);
}
