//! Keeps the local store and the mail servers in step. Each account has one task that runs
//! queued actions and synchronizes folders, and one that waits for the server to announce new
//! mail. A task can be stopped at any point: every store write is a complete step.

mod caldav;
mod calendar;
mod drive;
mod google_calendar;
mod import;
mod microsoft_calendar;
mod new_event;
mod online;
mod online_calendar;
mod online_contacts;
mod outbox;
mod pop3;
mod reader;
mod sweep;

pub use outbox::{SendResult, message_id};

use nuvora_auth::{Auth, Error as AuthError, Provider, Secret};
use nuvora_core::{Credentials, ServerConfig, view::AccountProblem};
use nuvora_imap::{Error as ImapError, ImapClient, Wake};
use nuvora_net::Tls;
use nuvora_store::{AccountSettings, AuthType, MailStore, NewAccount, OutboxCounts, StoreError};
use std::{
    collections::HashMap,
    fmt,
    path::PathBuf,
    sync::{
        Arc, Mutex, MutexGuard,
        atomic::{AtomicBool, AtomicI64, Ordering},
    },
    time::Duration,
};
use tokio::{
    sync::{Notify, broadcast},
    task::JoinSet,
    time::sleep,
};

/// How often to look for changes outside INBOX, and everywhere when a server cannot push.
const POLL: Duration = Duration::from_secs(5 * 60);
const RETRY_FIRST: Duration = Duration::from_secs(5);
const RETRY_MAX: Duration = Duration::from_secs(5 * 60);
/// Servers may close an idle connection after 30 minutes.
const IDLE_LIMIT: Duration = Duration::from_secs(25 * 60);

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Event {
    Progress {
        account: i64,
        /// `None` when the pass is over.
        folder: Option<String>,
        index: usize,
        count: usize,
        stored: usize,
    },
    /// The combined state of all accounts.
    Connection {
        syncing: bool,
        error: Option<String>,
        /// Why an account does not work, for each that does not.
        problems: Vec<AccountProblem>,
    },
    /// Mail that arrived after the first synchronization.
    NewMail {
        account: i64,
        messages: Vec<i64>,
    },
    /// Something in the account's lists changed.
    Changed {
        account: i64,
    },
    Outbox(OutboxCounts),
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Failure {
    /// Trying again later can help.
    Offline(String),
    /// Only a person can fix it: a new sign-in or an unlocked credential store.
    Blocked(String),
    /// The server or the data does not allow it.
    Refused(String),
    Store(String),
}

impl fmt::Display for Failure {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let (Self::Offline(text) | Self::Blocked(text) | Self::Refused(text) | Self::Store(text)) =
            self;
        f.write_str(text)
    }
}

impl std::error::Error for Failure {}

impl From<StoreError> for Failure {
    fn from(error: StoreError) -> Self {
        Self::Store(error.to_string())
    }
}

impl From<AuthError> for Failure {
    fn from(error: AuthError) -> Self {
        match error {
            AuthError::Network | AuthError::Timeout => Self::Offline(error.to_string()),
            _ => Self::Blocked(error.to_string()),
        }
    }
}

impl From<ImapError> for Failure {
    fn from(error: ImapError) -> Self {
        match error {
            ImapError::Network(_) | ImapError::Protocol | ImapError::Busy => {
                Self::Offline(error.to_string())
            }
            ImapError::Auth => Self::Blocked(error.to_string()),
            _ => Self::Refused(error.to_string()),
        }
    }
}

type Result<T> = std::result::Result<T, Failure>;

#[derive(Clone)]
pub struct Engine(Arc<Inner>);

struct Inner {
    store: Mutex<MailStore>,
    tls: Tls,
    auth: Auth,
    /// Attachment files, one directory per message.
    files: PathBuf,
    events: broadcast::Sender<Event>,
    running: Mutex<HashMap<i64, Running>>,
    health: Mutex<HashMap<i64, Health>>,
    send: Notify,
}

struct Running {
    signals: Arc<Signals>,
    /// Dropping the set stops the account's tasks.
    _tasks: JoinSet<()>,
}

#[derive(Default)]
struct Signals {
    wake: Notify,
    /// The next pass must look at the folders too, not only run queued actions.
    sweep: AtomicBool,
    /// Actions were queued since the last time the queue ran.
    actions: AtomicBool,
    /// When the last pass began that looked everywhere. Zero before the first.
    looked: AtomicI64,
    cancel: Notify,
    /// A pass has signed in, so the watcher may too.
    open: Notify,
    reader: reader::Reader,
    /// Held while a POP3 session is open.
    pop3: tokio::sync::Mutex<()>,
}

impl Signals {
    fn request_sweep(&self) {
        self.sweep.store(true, Ordering::Relaxed);
        self.wake.notify_one();
    }

    fn request_actions(&self) {
        self.actions.store(true, Ordering::Relaxed);
        self.wake.notify_one();
    }
}

#[derive(Default)]
struct Health {
    syncing: bool,
    error: Option<String>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

impl Engine {
    /// `store` must be the only writer of the profile. Nothing connects before [`Engine::run`].
    pub fn new(store: MailStore, tls: Tls, auth: Auth, files: PathBuf) -> Self {
        Self(Arc::new(Inner {
            store: Mutex::new(store),
            tls,
            auth,
            files,
            events: broadcast::channel(256).0,
            running: Mutex::default(),
            health: Mutex::default(),
            send: Notify::new(),
        }))
    }

    pub fn events(&self) -> broadcast::Receiver<Event> {
        self.0.events.subscribe()
    }

    /// Run `work` on the store. It must be short: every account waits for it.
    pub fn store<T>(&self, work: impl FnOnce(&mut MailStore) -> T) -> T {
        work(&mut lock(&self.0.store))
    }

    fn emit(&self, event: Event) {
        // An error only means that nobody listens yet.
        let _ = self.0.events.send(event);
    }

    /// Start every account and the outbox. Call once, inside a Tokio runtime.
    pub fn run(&self) -> Result<()> {
        // Sends that a crash interrupted are settled before any new one can start.
        self.store(|store| store.recover_interrupted_sends())?;
        self.remove_orphaned_files();
        self.remove_used_files();
        for account in self.store(|store| store.accounts())? {
            self.start(account.id);
        }
        let engine = self.clone();
        tokio::spawn(async move { engine.run_outbox().await });
        Ok(())
    }

    fn start(&self, account: i64) {
        let signals = Arc::new(Signals::default());
        signals.sweep.store(true, Ordering::Relaxed);
        let mut tasks = JoinSet::new();
        let (engine, shared) = (self.clone(), signals.clone());
        tasks.spawn(async move { engine.work(account, &shared).await });
        let (engine, shared) = (self.clone(), signals.clone());
        tasks.spawn(async move { engine.watch(account, &shared).await });
        let running = Running {
            signals,
            _tasks: tasks,
        };
        lock(&self.0.running).insert(account, running);
    }

    fn signals(&self, account: i64) -> Option<Arc<Signals>> {
        lock(&self.0.running)
            .get(&account)
            .map(|running| running.signals.clone())
    }

    fn running_signals(&self, account: i64) -> Result<Arc<Signals>> {
        self.signals(account)
            .ok_or_else(|| Failure::Refused("The account is not running.".into()))
    }

    /// Look for changes now.
    pub fn sync(&self, account: i64) {
        if let Some(signals) = self.signals(account) {
            signals.request_sweep();
        }
    }

    /// Run the queued actions now.
    pub fn flush(&self, account: i64) {
        if let Some(signals) = self.signals(account) {
            signals.request_actions();
        }
    }

    pub fn flush_all(&self) {
        for account in lock(&self.0.running).values() {
            account.signals.request_actions();
        }
    }

    /// The last pass went well, and none is running.
    fn idle(&self, account: i64) -> bool {
        lock(&self.0.health)
            .get(&account)
            .is_some_and(|health| !health.syncing && health.error.is_none())
    }

    /// Stop the current pass. What it already stored stays, and the next pass continues.
    pub fn cancel(&self, account: i64) -> bool {
        let syncing = lock(&self.0.health)
            .get(&account)
            .is_some_and(|health| health.syncing);
        if syncing && let Some(signals) = self.signals(account) {
            signals.cancel.notify_one();
        }
        syncing
    }

    /// The computer woke up or changed networks: old connections are dead even when they do
    /// not know it yet.
    pub fn reconnect(&self) {
        let accounts: Vec<i64> = lock(&self.0.running).keys().copied().collect();
        for account in accounts {
            self.start(account);
        }
        self.0.send.notify_one();
    }

    pub async fn add_account(&self, account: &NewAccount, secret: Secret) -> Result<i64> {
        check_account(account)?;
        // The row comes first: it refuses a second account with the same address, whose
        // secret must not be overwritten.
        let id = self.store(|store| store.add_account(account))?;
        if let Err(error) = self.0.auth.save(&account.email, secret).await {
            self.store(|store| store.remove_account(id))?;
            return Err(error.into());
        }
        self.start(id);
        Ok(id)
    }

    /// Add an account, or repair its sign-in, through the provider's page in the browser.
    pub async fn connect_provider(
        &self,
        provider: Provider,
        open: impl FnOnce(&str) -> std::io::Result<()>,
    ) -> std::result::Result<(i64, String), ConnectError> {
        let signed_in = self.0.auth.sign_in(provider, open).await?;
        let email = signed_in.email.clone();
        self.0.auth.remember(signed_in).await?;
        let known = self
            .store(|store| store.accounts())
            .map_err(Failure::from)?
            .into_iter()
            .find(|account| account.email == email)
            .map(|account| account.id);
        let id = match known {
            Some(id) => id,
            None => self
                .store(|store| store.add_account(&provider_account(provider, &email)))
                .map_err(Failure::from)?,
        };
        self.start(id);
        Ok((id, email))
    }

    /// A new password for an account that signs in with one. Its mail stays.
    pub async fn change_password(&self, id: i64, password: String) -> Result<()> {
        let account = self.account(id)?;
        let user = match self.0.auth.credentials(&account.email).await {
            Ok(Credentials::Password { user, .. }) => user,
            Ok(Credentials::XOAuth2 { .. }) => {
                let why = "This account signs in on the provider's page.";
                return Err(Failure::Refused(why.into()));
            }
            // Nothing is stored, for example after moving the profile to another computer.
            Err(_) => account.email.clone(),
        };
        let secret = Secret::Password { user, password };
        self.0.auth.save(&account.email, secret).await?;
        self.start(id);
        Ok(())
    }

    /// Remove an account with its mail, files and secret. Nothing changes on the server.
    pub async fn remove_account(&self, id: i64) -> Result<()> {
        let Some(account) = self.store(|store| store.account(id))? else {
            return Ok(());
        };
        // First the secret: if the credential store refuses, the account is still there to
        // try again.
        self.0.auth.forget(&account.email).await?;
        lock(&self.0.running).remove(&id);
        lock(&self.0.health).remove(&id);
        self.store(|store| store.remove_account(id))?;
        self.remove_orphaned_files();
        self.publish_health();
        Ok(())
    }

    fn account(&self, id: i64) -> Result<AccountSettings> {
        self.store(|store| store.account(id))?
            .ok_or_else(|| Failure::Refused("The account no longer exists.".into()))
    }

    async fn connect(&self, account: &AccountSettings) -> Result<ImapClient> {
        if account.is_pop3() {
            let why = "A POP3 account has only an inbox on the server.";
            return Err(Failure::Refused(why.into()));
        }
        let credentials = self.0.auth.credentials(&account.email).await?;
        let connect = |credentials| async move {
            ImapClient::connect(&self.0.tls, &account.incoming, &credentials).await
        };
        match connect(credentials.clone()).await {
            // The token may have been revoked before it expired: one new token, one retry.
            Err(ImapError::Auth) => {
                let renewed = self.0.auth.renew(&account.email, &credentials).await?;
                Ok(connect(renewed).await?)
            }
            result => Ok(result?),
        }
    }

    /// The account's main loop: a pass now, then again when asked, on a timer or after a failure.
    async fn work(&self, id: i64, signals: &Signals) {
        let mut retry = RETRY_FIRST;
        loop {
            self.set_health(id, |health| health.syncing = true);
            let (began, look) = (outbox::now(), signals.sweep.load(Ordering::Relaxed));
            let result = tokio::select! {
                result = self.pass(id, signals) => {
                    // Asked for again meanwhile, the pass may have ended before its last folder.
                    if look && result.is_ok() && !signals.sweep.load(Ordering::Relaxed) {
                        signals.looked.store(began, Ordering::Relaxed);
                    }
                    result
                }
                () = signals.cancel.notified() => Ok(()),
            };
            let wait = match &result {
                Ok(()) => {
                    retry = RETRY_FIRST;
                    Some(POLL)
                }
                // Asking again with a refused sign-in can lock the account.
                Err(Failure::Blocked(_)) => None,
                Err(_) => {
                    let wait = retry;
                    retry = (retry * 2).min(RETRY_MAX);
                    Some(wait)
                }
            };
            self.set_health(id, |health| {
                health.syncing = false;
                health.error = result.err().map(|error| error.to_string());
            });
            self.emit(Event::Progress {
                account: id,
                folder: None,
                index: 0,
                count: 0,
                stored: 0,
            });
            let timer = async {
                match wait {
                    Some(wait) => sleep(wait).await,
                    None => std::future::pending().await,
                }
                signals.sweep.store(true, Ordering::Relaxed);
            };
            tokio::select! {
                () = signals.wake.notified() => {}
                () = timer => {}
            }
        }
    }

    async fn pass(&self, id: i64, signals: &Signals) -> Result<()> {
        let account = self.account(id)?;
        if account.is_pop3() {
            return self.pop3_pass(&account, signals).await;
        }
        let mut client = self.connect(&account).await?;
        signals.open.notify_one();
        // Queued actions go first: otherwise the server's older state would undo them here.
        self.run_actions(&account, &mut client, signals).await?;
        if signals.sweep.swap(false, Ordering::Relaxed) {
            let done = self.sweep(&account, &mut client, signals).await;
            if done.is_err() {
                signals.sweep.store(true, Ordering::Relaxed);
            }
            done?;
        }
        client.logout().await;
        Ok(())
    }

    /// Wait in IDLE on INBOX and ask for a pass when something happens there.
    async fn watch(&self, id: i64, signals: &Signals) {
        // One refused sign-in is enough: two at once count twice against the account.
        signals.open.notified().await;
        let mut retry = RETRY_FIRST;
        loop {
            match self.watch_once(id, signals, &mut retry).await {
                Ok(()) => return, // No IDLE here; the timer covers it.
                Err(Failure::Blocked(_)) => return,
                Err(_) => {}
            }
            sleep(retry).await;
            retry = (retry * 2).min(RETRY_MAX);
        }
    }

    async fn watch_once(&self, id: i64, signals: &Signals, retry: &mut Duration) -> Result<()> {
        let account = self.account(id)?;
        if account.is_pop3() {
            return Ok(());
        }
        let mut client = self.connect(&account).await?;
        if !client.supports_idle() {
            client.logout().await;
            return Ok(());
        }
        loop {
            // Mail that arrived while nobody was waiting is not announced again.
            let now = client.examine("INBOX").await?;
            let known = self.store(|store| store.folder_named(id, "INBOX"))?;
            if known.is_some_and(|folder| {
                folder.initial_synced && folder.uid_next != Some(now.uid_next)
            }) {
                signals.request_sweep();
            }
            let (next, wake) = client.idle(IDLE_LIMIT).await?;
            client = next;
            *retry = RETRY_FIRST;
            if wake == Wake::Activity {
                signals.request_sweep();
            }
        }
    }

    fn set_health(&self, account: i64, change: impl FnOnce(&mut Health)) {
        change(lock(&self.0.health).entry(account).or_default());
        self.publish_health();
    }

    fn publish_health(&self) {
        let health = lock(&self.0.health);
        let mut problems: Vec<_> = health
            .iter()
            .filter_map(|(id, health)| {
                let text = health.error.clone()?;
                let account_id = *id;
                Some(AccountProblem { account_id, text })
            })
            .collect();
        problems.sort_by_key(|problem| problem.account_id);
        let event = Event::Connection {
            syncing: health.values().any(|health| health.syncing),
            error: problems.first().map(|problem| problem.text.clone()),
            problems,
        };
        drop(health);
        self.emit(event);
    }

    /// Delete attachment files whose message is gone.
    fn remove_orphaned_files(&self) {
        let Ok(entries) = std::fs::read_dir(&self.0.files) else {
            return;
        };
        for entry in entries.flatten() {
            let id = entry
                .file_name()
                .to_str()
                .and_then(|name| name.parse().ok());
            // A directory this engine did not name is not its to delete.
            if let Some(id) = id
                && let Ok(None) = self.store(|store| store.message(id))
            {
                let _ = std::fs::remove_dir_all(entry.path());
            }
        }
    }
}

/// The settings come from a form. Whether they work, only a sign-in can tell.
fn check_account(account: &NewAccount) -> Result<()> {
    let refused = |why: &str| Err(Failure::Refused(why.into()));
    let valid = |email: &str| {
        email.split_once('@').is_some_and(|(user, domain)| {
            !user.is_empty()
                && !domain.contains('@')
                && !domain.starts_with('.')
                && !domain.ends_with('.')
                && domain.contains('.')
        }) && !email.contains(|c: char| c.is_whitespace() || c.is_control())
    };
    if !valid(&account.email) {
        return refused("Enter a valid email address.");
    }
    let incoming = if account.provider == "pop3" {
        "POP3"
    } else {
        "IMAP"
    };
    for (name, server) in [(incoming, &account.incoming), ("SMTP", &account.smtp)] {
        if server.host.is_empty() || server.port == 0 {
            return refused(&format!("Enter the {name} host and port."));
        }
    }
    Ok(())
}

/// Why a provider sign-in did not produce an account.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ConnectError {
    Auth(AuthError),
    Other(Failure),
}

impl From<AuthError> for ConnectError {
    fn from(error: AuthError) -> Self {
        Self::Auth(error)
    }
}

impl From<Failure> for ConnectError {
    fn from(error: Failure) -> Self {
        Self::Other(error)
    }
}

fn provider_account(provider: Provider, email: &str) -> NewAccount {
    let server = |host: &str, port, implicit_tls| ServerConfig {
        host: host.into(),
        port,
        implicit_tls,
    };
    let (name, incoming, smtp) = match provider {
        Provider::Google => (
            "gmail",
            server("imap.gmail.com", 993, true),
            server("smtp.gmail.com", 465, true),
        ),
        Provider::Microsoft => (
            "outlook",
            server("outlook.office365.com", 993, true),
            server("smtp.office365.com", 587, false),
        ),
    };
    NewAccount {
        email: email.into(),
        display_name: None,
        provider: name.into(),
        auth: AuthType::OAuth2,
        incoming,
        smtp,
    }
}
