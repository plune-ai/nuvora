//! What a person asks for directly: bodies, reply addresses, drafts and folder changes. One
//! connection per account stays open for these, so a message opens without a new sign-in.

use crate::{Engine, Failure, Result};
use nuvora_core::{Address, ComposedMessage, FolderRole, Headers, view::ReplyContext};
use nuvora_imap::{Error as ImapError, ImapClient};
use nuvora_mime::ParsedMessage;
use nuvora_store::{AccountSettings, Body, MessageLocation, SavedFile};
use std::{
    path::PathBuf,
    time::{Duration, Instant},
};

/// A connection unused for longer may be dead without knowing it.
const FRESH: Duration = Duration::from_secs(120);

#[derive(Default)]
pub(crate) struct Reader(tokio::sync::Mutex<Option<(ImapClient, Instant)>>);

/// Run commands on the account's open connection, reconnecting once when it has died. The
/// commands can therefore run twice and must be safe to repeat.
///
/// A macro and not a function: a function would take an async closure that borrows the client,
/// and the compiler cannot prove such a future `Send`, which the desktop commands need.
macro_rules! with_reader {
    ($engine:expr, $account:expr, |$client:ident| $work:expr) => {{
        let signals = $engine.running_signals($account.id)?;
        let mut slot = signals.reader.0.lock().await;
        let cached = slot
            .take()
            .filter(|(_, used)| used.elapsed() < FRESH)
            .map(|(client, _)| client);
        let was_cached = cached.is_some();
        let mut client = match cached {
            Some(client) => client,
            None => $engine.connect(&$account).await?,
        };
        let mut result: nuvora_imap::Result<_> = async {
            let $client = &mut client;
            $work
        }
        .await;
        if was_cached && matches!(result, Err(ImapError::Network(_))) {
            client = $engine.connect(&$account).await?;
            result = async {
                let $client = &mut client;
                $work
            }
            .await;
        }
        if matches!(
            result,
            Ok(_) | Err(ImapError::Refused | ImapError::Renumbered)
        ) {
            *slot = Some((client, Instant::now()));
        }
        result.map_err(Failure::from)
    }};
}

impl Engine {
    fn locate(&self, message: i64) -> Result<Option<(AccountSettings, MessageLocation)>> {
        let Some(place) = self.store(|store| store.locate(message))? else {
            return Ok(None);
        };
        Ok(Some((self.account(place.account_id)?, place)))
    }

    /// The message as the server has it. `None` when it is only local or already gone.
    pub async fn source(&self, message: i64) -> Result<Option<Vec<u8>>> {
        let Some((account, place)) = self.locate(message)? else {
            return Ok(None);
        };
        if account.is_pop3() {
            return self.pop3_source(&account, place.uid).await;
        }
        with_reader!(self, account, |client| client
            .body(&place.folder, place.uid_validity, place.uid)
            .await)
    }

    /// Fetch and cache the body and the attachments, unless they are here already.
    pub async fn fetch_body(&self, message: i64) -> Result<()> {
        let place = self.store(|store| store.locate(message))?;
        if place.is_none_or(|place| place.body_fetched) {
            return Ok(());
        }
        if let Some(raw) = self.source(message).await? {
            let parsed = tokio::task::spawn_blocking(move || nuvora_mime::parse_message(&raw));
            let parsed = parsed
                .await
                .ok()
                .flatten()
                .ok_or_else(|| Failure::Refused("The message could not be read.".into()))?;
            self.save_parts(message, parsed).await?;
        }
        Ok(())
    }

    /// Cache the body and write the attachments to disk.
    pub(crate) async fn save_parts(&self, message: i64, parsed: ParsedMessage) -> Result<()> {
        let directory = self.0.files.join(message.to_string());
        // Writing megabytes would hold up the other accounts.
        let saved = tokio::task::spawn_blocking(move || write_parts(parsed, directory))
            .await
            .map_err(|_| Failure::Refused("The message could not be read.".into()))?;
        let (body, files) = saved?;
        Ok(self.store(|store| store.save_body(message, &body, &files))?)
    }

    /// Who a reply goes to, and what it quotes. `None` when the message is gone.
    ///
    /// Cc, Bcc and Reply-To are not stored, so this asks the server. Offline they stay
    /// empty and the answer is marked as partial.
    pub async fn reply_context(&self, message: i64) -> Result<Option<ReplyContext>> {
        let Some(stored) = self.store(|store| store.message(message))? else {
            return Ok(None);
        };
        let account = self.account(stored.account_id)?;
        let mut context = ReplyContext {
            account_id: account.id,
            account_email: account.email,
            from: stored.from,
            to: stored.to,
            subject: stored.subject,
            date: stored.date,
            message_id: stored.message_id,
            references: stored.references,
            body_text: stored.text,
            ..ReplyContext::default()
        };
        match self.headers(message).await {
            Ok(Some(headers)) => {
                context.reply_to = headers.reply_to;
                context.cc = headers.cc;
                context.bcc = headers.bcc;
            }
            _ => context.partial = true,
        }
        Ok(Some(context))
    }

    async fn headers(&self, message: i64) -> Result<Option<Headers>> {
        let Some((account, place)) = self.locate(message)? else {
            return Ok(None);
        };
        if account.is_pop3() {
            return self.pop3_headers(&account, place.uid).await;
        }
        let page = with_reader!(self, account, |client| {
            let opened = client.examine(&place.folder).await?;
            if place
                .uid_validity
                .is_some_and(|uv| uv != opened.uid_validity)
            {
                return Err(ImapError::Renumbered);
            }
            let mut page = Vec::new();
            client.envelopes(&[place.uid], false, &mut page).await?;
            Ok(page)
        })?;
        Ok(page.into_iter().next().map(|envelope| envelope.headers))
    }

    /// Save a draft on the server, then remove the version it replaces.
    pub async fn save_draft(
        &self,
        account: i64,
        message: &ComposedMessage,
        replaces: Option<i64>,
    ) -> Result<()> {
        let account = self.account(account)?;
        let folder = self
            .store(|store| store.folder_with_role(account.id, FolderRole::Drafts))?
            .ok_or_else(|| Failure::Refused("This account has no Drafts folder yet.".into()))?;
        let raw = nuvora_smtp::compose_draft(&sender(&account), message)
            .await
            .map_err(|error| Failure::Refused(error.to_string()))?;
        // Not repeated after a lost connection: that could leave two copies.
        let mut client = self.connect(&account).await?;
        client
            .append(&folder.name, "(\\Draft \\Seen)", &raw)
            .await?;
        client.logout().await;
        if let Some(old) = replaces {
            self.delete_draft(old).await?;
        }
        self.sync(account.id);
        Ok(())
    }

    /// Delete a draft for good. Anything that is not in a Drafts folder is left alone.
    pub async fn delete_draft(&self, message: i64) -> Result<()> {
        let Some((account, place)) = self.locate(message)? else {
            return Ok(());
        };
        let folder = self.store(|store| store.folder_named(account.id, &place.folder))?;
        if folder.is_none_or(|folder| folder.role.as_deref() != Some("drafts")) {
            return Err(Failure::Refused("This message is not a draft.".into()));
        }
        with_reader!(self, account, |client| client
            .delete_message(&place.folder, place.uid_validity, place.uid)
            .await)?;
        self.sync(account.id);
        Ok(())
    }

    pub async fn create_folder(&self, account: i64, name: &str) -> Result<()> {
        let (account, name) = (self.account(account)?, folder_name(name)?);
        with_reader!(self, account, |client| client.create_folder(name).await)?;
        self.sync(account.id);
        Ok(())
    }

    pub async fn rename_folder(&self, folder: i64, name: &str) -> Result<()> {
        let name = folder_name(name)?;
        let Some(folder) = self.store(|store| store.folder(folder))? else {
            return Ok(());
        };
        if folder.name == name {
            return Ok(());
        }
        if folder.is_local() {
            return Ok(self.store(|store| store.rename_folder(folder.id, name))?);
        }
        self.check_settled(folder.id)?;
        let account = self.account(folder.account_id)?;
        with_reader!(self, account, |client| client
            .rename_folder(&folder.name, name)
            .await)?;
        self.store(|store| store.rename_folder(folder.id, name))?;
        self.sync(account.id);
        Ok(())
    }

    /// A message that was moved out here may still be in the folder on the server. Deleting the
    /// folder now would delete the message, and after a rename its command names nothing.
    fn check_settled(&self, folder: i64) -> Result<()> {
        if self.store(|store| store.folder_has_pending(folder))? {
            let reason = "Changes in this folder are still on their way to the server. \
                          Try again in a moment.";
            return Err(Failure::Refused(reason.into()));
        }
        Ok(())
    }

    pub async fn delete_folder(&self, folder: i64) -> Result<()> {
        let Some(folder) = self.store(|store| store.folder(folder))? else {
            return Ok(());
        };
        if folder.role.is_some() || folder.name.eq_ignore_ascii_case("INBOX") {
            return Err(Failure::Refused("This folder cannot be deleted.".into()));
        }
        if folder.is_local() {
            return Ok(self.store(|store| store.delete_folder(folder.id))?);
        }
        self.check_settled(folder.id)?;
        let account = self.account(folder.account_id)?;
        with_reader!(self, account, |client| client
            .delete_folder(&folder.name)
            .await)?;
        self.sync(account.id);
        Ok(())
    }
}

pub(crate) fn sender(account: &AccountSettings) -> Address {
    Address {
        name: account.display_name.clone(),
        address: account.email.clone(),
    }
}

fn folder_name(name: &str) -> Result<&str> {
    let name = name.trim();
    if name.is_empty() || name.chars().any(char::is_control) {
        return Err(Failure::Refused("This folder name cannot be used.".into()));
    }
    Ok(name)
}

fn write_parts(message: ParsedMessage, directory: PathBuf) -> Result<(Body, Vec<SavedFile>)> {
    let mut files = Vec::new();
    for (index, part) in message
        .attachments
        .into_iter()
        .filter(|part| !part.embedded)
        .enumerate()
    {
        // The name on disk is a number: the sender's file name never becomes a path.
        let path = directory.join(index.to_string());
        std::fs::create_dir_all(&directory)
            .and_then(|()| std::fs::write(&path, &part.content))
            .map_err(|error| {
                Failure::Store(format!(
                    "An attachment could not be saved: {}",
                    error.kind()
                ))
            })?;
        files.push(SavedFile {
            filename: part.filename,
            mime_type: part.mime_type,
            content_id: part.content_id,
            size: part.content.len() as i64,
            path,
        });
    }
    let body = Body {
        text: message.text,
        html: message.html,
        list_id: message.headers.list_id,
    };
    Ok((body, files))
}
