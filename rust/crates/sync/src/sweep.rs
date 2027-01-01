use crate::{Engine, Event, Failure, Result, Signals, outbox::now};
use nuvora_core::{Envelope, Mailbox};
use nuvora_imap::{Error as ImapError, ImapClient, Opened};
use nuvora_store::{AccountSettings, FolderRecord, FolderState, MailStore, Operation, StoreError};
use std::{collections::HashSet, mem::take, sync::atomic::Ordering};

const PAGE: usize = 200;

impl Engine {
    /// Everything that waits for the server. It selects other folders on this connection.
    pub(crate) async fn run_actions(
        &self,
        account: &AccountSettings,
        client: &mut ImapClient,
        signals: &Signals,
    ) -> Result<()> {
        signals.actions.store(false, Ordering::Relaxed);
        if self.run_operations(account, client).await? {
            signals.request_sweep();
        }
        self.copy_to_sent(account, client).await
    }

    /// Run the queued flag changes, label changes and moves in order. `true` when a move changed folders.
    async fn run_operations(
        &self,
        account: &AccountSettings,
        client: &mut ImapClient,
    ) -> Result<bool> {
        let mut moved = false;
        for queued in self.store(|store| store.pending_operations(account.id))? {
            // It can still be taken back.
            if queued.not_before > now() {
                continue;
            }
            let result = match &queued.operation {
                Operation::Flag {
                    folder,
                    uid,
                    add,
                    remove,
                    uid_validity,
                } => {
                    client
                        .change_flags(folder, *uid_validity, *uid, add, remove)
                        .await
                }
                Operation::Label {
                    folder,
                    uid,
                    add,
                    remove,
                    uid_validity,
                } => {
                    client
                        .change_labels(folder, *uid_validity, *uid, add, remove)
                        .await
                }
                Operation::Move {
                    source_folder,
                    uid,
                    target_folder,
                    uid_validity,
                } => {
                    moved = true;
                    client
                        .move_message(source_folder, *uid_validity, *uid, target_folder)
                        .await
                }
            };
            match result {
                Ok(()) => self.store(|store| store.finish_operation(queued.id))?,
                // Being offline is not the command's fault and does not use up its attempts.
                Err(error @ (ImapError::Network(_) | ImapError::Auth)) => return Err(error.into()),
                Err(error) => {
                    let gone = matches!(error, ImapError::Renumbered);
                    self.store(|store| store.fail_operation(queued.id, &error.to_string(), gone))?;
                    if matches!(error, ImapError::Protocol) {
                        return Err(error.into());
                    }
                }
            }
        }
        Ok(moved)
    }

    /// Bring every folder up to date, INBOX first. When a new pass is asked for during a first
    /// download, this one ends early: the next starts with INBOX and goes on where this stopped.
    // ponytail: opens every folder on every pass; STATUS or NOTIFY can skip the unchanged ones
    // when accounts with hundreds of folders show this.
    pub(crate) async fn sweep(
        &self,
        account: &AccountSettings,
        client: &mut ImapClient,
        signals: &Signals,
    ) -> Result<()> {
        let mut folders = client.list().await?;
        if folders.is_empty() {
            // Every account has an INBOX. Believing an empty list would delete the local mail.
            return Err(Failure::Offline("The server listed no folders.".into()));
        }
        folders.sort_by_key(|folder| !folder.name.eq_ignore_ascii_case("INBOX"));
        let mut changed = false;
        let mut arrived = Vec::new();
        let mut complete = true;
        for (index, mailbox) in folders.iter().enumerate() {
            let progress = |stored| {
                self.emit(Event::Progress {
                    account: account.id,
                    folder: Some(mailbox.name.clone()),
                    index: index + 1,
                    count: folders.len(),
                    stored,
                });
            };
            progress(0);
            if signals.actions.load(Ordering::Relaxed) {
                self.run_actions(account, client, signals).await?;
            }
            let opened = match client.examine(&mailbox.name).await {
                Ok(opened) => opened,
                // One folder without read permission must not stop the others.
                Err(ImapError::Refused) => continue,
                Err(error) => return Err(error.into()),
            };
            let known = self.store(|store| store.folder_named(account.id, &mailbox.name))?;
            match known {
                Some(folder)
                    if folder.initial_synced
                        && folder.uid_validity == Some(opened.uid_validity) =>
                {
                    let (any, new) = self.update_folder(client, &folder, opened).await?;
                    changed |= any;
                    arrived.extend(new);
                }
                _ => {
                    complete = self
                        .fill_folder(account, client, mailbox, opened, progress, signals)
                        .await?;
                    changed = true;
                }
            }
            if !complete {
                break;
            }
            // The other folders can take hours the first time.
            if index == 0 {
                let (changed, arrived) = (take(&mut changed), take(&mut arrived));
                self.announce(account.id, changed, arrived)?;
            }
        }
        changed |= self.store(|store| store.prune_folders(account.id, &folders))? > 0;
        self.announce(account.id, changed, arrived)
    }

    fn announce(&self, account: i64, changed: bool, messages: Vec<i64>) -> Result<()> {
        if changed {
            self.store(|store| store.rebuild_threads(account))?;
            self.emit(Event::Changed { account });
        }
        if !messages.is_empty() {
            self.emit(Event::NewMail { account, messages });
        }
        Ok(())
    }

    /// Rules for mail that has just arrived. Returns what is still news after them. This comes
    /// right after the mail is stored: a pass that stops later must not leave it out.
    pub(crate) fn apply_rules(&self, account: i64, arrived: &[i64]) -> Result<Vec<i64>> {
        let sorted = self.store(|store| store.apply_rules(Some(arrived)))?;
        if sorted.run.actions > 0 {
            self.flush(account);
        }
        Ok(sorted.news)
    }

    /// The first synchronization of a folder, newest mail first, resuming after an interruption.
    /// `false` when a new pass was asked for: the other folders must wait for it.
    async fn fill_folder(
        &self,
        account: &AccountSettings,
        client: &mut ImapClient,
        mailbox: &Mailbox,
        opened: Opened,
        progress: impl Fn(usize),
        signals: &Signals,
    ) -> Result<bool> {
        let folder =
            self.store(|store| store.begin_folder_sweep(account.id, mailbox, state(opened)))?;
        let mut uids = client.uids().await?;
        let inbox = mailbox.name.eq_ignore_ascii_case("INBOX");
        if inbox && folder.sync_cursor.is_some() {
            self.fetch_news(client, &folder, &uids).await?;
        }
        if let Some(cursor) = folder.sync_cursor {
            uids.retain(|uid| *uid < cursor);
        }
        let mut stored = 0;
        for page in uids.rchunks(PAGE) {
            let mut envelopes = self.envelopes(client, &folder, page).await?;
            self.store(|store| {
                let busy = busy_uids(store, &folder)?;
                envelopes.retain(|envelope| !busy.contains(&envelope.uid));
                store.save_page(&folder, &envelopes, page[0])
            })?;
            stored += envelopes.len();
            progress(stored);
            self.emit(Event::Changed {
                account: account.id,
            });
            if page[0] == uids[0] {
                break;
            }
            if signals.actions.load(Ordering::Relaxed) {
                self.run_actions(account, client, signals).await?;
                if client.examine(&mailbox.name).await?.uid_validity != opened.uid_validity {
                    // The numbers of the messages changed: the next pass starts the folder again.
                    signals.request_sweep();
                }
            }
            if signals.sweep.load(Ordering::Relaxed) {
                return Ok(false);
            }
        }
        self.store(|store| store.finish_folder_sweep(folder.id))?;
        Ok(!signals.sweep.load(Ordering::Relaxed))
    }

    /// Envelopes of a page of the open folder. A message whose parts the server describes in an
    /// unreadable way comes without its files, which are found when it is opened. It must not
    /// keep the other mail from coming in.
    async fn envelopes(
        &self,
        client: &mut ImapClient,
        folder: &FolderRecord,
        page: &[u32],
    ) -> Result<Vec<Envelope>> {
        let mut read = Vec::with_capacity(page.len());
        let mut left = page.to_vec();
        left.sort_unstable();
        let mut unreadable = 0;
        loop {
            // A server that always answers like this would cost a sign-in for every message.
            let files = unreadable < 3;
            match client.envelopes(&left, files, &mut read).await {
                Err(ImapError::Protocol) if files => unreadable += 1,
                result => {
                    result?;
                    return Ok(read);
                }
            }
            // The connection is of no use after that. Servers answer in the order of the
            // numbers, so the first message that is missing is the one.
            *client = self.connect(&self.account(folder.account_id)?).await?;
            let opened = client.examine(&folder.name).await?;
            if folder.uid_validity != Some(opened.uid_validity) {
                return Err(ImapError::Renumbered.into());
            }
            let known: HashSet<u32> = read.iter().map(|envelope| envelope.uid).collect();
            left.retain(|uid| !known.contains(uid));
            if !left.is_empty() {
                let first = left.remove(0);
                client.envelopes(&[first], false, &mut read).await?;
            }
        }
    }

    /// The mail that came while the old mail of the folder is still on its way.
    async fn fetch_news(
        &self,
        client: &mut ImapClient,
        folder: &FolderRecord,
        uids: &[u32],
    ) -> Result<()> {
        let (Some(cursor), Some(first_new)) = (folder.sync_cursor, folder.uid_next) else {
            return Ok(());
        };
        let local = self.store(|store| store.folder_uids(folder.id))?;
        let local: HashSet<u32> = local.into_iter().collect();
        let news: Vec<u32> = uids
            .iter()
            .copied()
            .filter(|uid| *uid >= first_new && !local.contains(uid))
            .collect();
        let mut arrived = Vec::new();
        for page in news.chunks(PAGE) {
            let mut envelopes = self.envelopes(client, folder, page).await?;
            let ids = self.store(|store| {
                let busy = busy_uids(store, folder)?;
                envelopes.retain(|envelope| !busy.contains(&envelope.uid));
                store.save_page(folder, &envelopes, cursor)
            })?;
            arrived.extend(self.apply_rules(folder.account_id, &ids)?);
        }
        self.announce(folder.account_id, !news.is_empty(), arrived)
    }

    /// Changes since the last pass: whether there were any, and the messages that are new.
    async fn update_folder(
        &self,
        client: &mut ImapClient,
        folder: &FolderRecord,
        opened: Opened,
    ) -> Result<(bool, Vec<i64>)> {
        let since = folder
            .highest_modseq
            .filter(|_| opened.highest_modseq.is_some());
        let mut states = if since.is_some() && since == opened.highest_modseq {
            Vec::new()
        } else {
            client.states(since).await?
        };
        let server: HashSet<u32> = client.uids().await?.into_iter().collect();
        let local: HashSet<u32> = self
            .store(|store| store.folder_uids(folder.id))?
            .into_iter()
            .collect();
        let missing: Vec<u32> = server.difference(&local).copied().collect();
        let removed: Vec<u32> = local.difference(&server).copied().collect();
        let mut arrived = Vec::new();
        for page in missing.chunks(PAGE) {
            arrived.extend(self.envelopes(client, folder, page).await?);
        }
        let first_new = folder.uid_next.unwrap_or(u32::MAX);
        let (any, ids) = self.store(|store| {
            // An action taken during this pass is newer than what the server just said.
            let busy = busy_uids(store, folder)?;
            states.retain(|state| !busy.contains(&state.uid) && local.contains(&state.uid));
            arrived.retain(|envelope| !busy.contains(&envelope.uid));
            // Old mail that was missing here is stored, but it is not news.
            arrived.sort_by_key(|envelope| envelope.uid >= first_new);
            let old = arrived.partition_point(|envelope| envelope.uid < first_new);
            let ids = store.save_changes(folder, &states, &arrived, &removed, state(opened))?;
            let any = !(states.is_empty() && arrived.is_empty() && removed.is_empty());
            Ok::<_, StoreError>((any, ids[old..].to_vec()))
        })?;
        Ok((any, self.apply_rules(folder.account_id, &ids)?))
    }
}

fn state(opened: Opened) -> FolderState {
    FolderState {
        uid_validity: opened.uid_validity,
        uid_next: opened.uid_next,
        highest_modseq: opened.highest_modseq,
    }
}

/// Messages of a folder with an action that the server has not seen yet.
fn busy_uids(
    store: &MailStore,
    folder: &FolderRecord,
) -> std::result::Result<HashSet<u32>, StoreError> {
    Ok(store
        .pending_operations(folder.account_id)?
        .into_iter()
        .filter_map(|queued| match queued.operation {
            Operation::Flag {
                folder: name, uid, ..
            }
            | Operation::Label {
                folder: name, uid, ..
            }
            | Operation::Move {
                source_folder: name,
                uid,
                ..
            } => (name == folder.name).then_some(uid),
        })
        .collect())
}
