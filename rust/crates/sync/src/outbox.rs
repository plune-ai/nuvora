//! Sending. A message is on disk before the first attempt, and an attempt whose result is
//! unknown is never repeated without a person.

use crate::{Engine, Event, Failure, Result, reader::sender};
use nuvora_core::{ComposedMessage, FolderRole, view::UnsentSend};
use nuvora_imap::{Error as ImapError, ImapClient};
use nuvora_smtp::{Delivery, Outgoing};
use nuvora_store::{AccountSettings, DeliveryOutcome, QueuedSend, SendClaim, StoreError};
use std::{
    collections::HashMap,
    sync::atomic::Ordering,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tokio::{task::JoinSet, time::sleep};

const CHECK: Duration = Duration::from_secs(30);
const RETRY_FIRST: Duration = Duration::from_secs(10);
/// How soon to ask again whether the mailbox was looked at.
const LOOK: Duration = Duration::from_secs(2);
const RETRY_MAX: Duration = Duration::from_secs(15 * 60);
/// What a recipient has at least, when the message left after the time of its reminder.
const TO_ANSWER: i64 = 24 * 60 * 60 * 1000;

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum SendResult {
    Sent,
    /// Not sent yet. It stays queued and goes out when the server can be reached.
    Queued(String),
    /// Not sent, and it will not be without a change.
    Failed(String),
    SignInNeeded(String),
    /// The connection broke at the worst moment: the message may have been delivered.
    Unknown,
}

pub(crate) fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |time| time.as_millis() as i64)
}

impl Engine {
    /// Send now, and wait for the result.
    pub async fn send(&self, account: i64, message: ComposedMessage) -> Result<SendResult> {
        let id = self.queue(account, message, None)?;
        let engine = self.clone();
        // On its own task: closing the window must not cut a delivery in half.
        let sending = tokio::spawn(async move { engine.deliver(account, id).await });
        let result = sending
            .await
            .map_err(|_| Failure::Store("The message could not be sent.".into()))??;
        if matches!(
            result,
            SendResult::Failed(_) | SendResult::SignInNeeded(_) | SendResult::Unknown
        ) {
            // The composer still holds the message and shows the reason.
            self.store(|store| store.delete_send(id))?;
            self.publish_outbox();
        }
        Ok(result)
    }

    /// Send at `send_at` (epoch milliseconds). Returns the id for [`Engine::cancel_send`].
    pub fn schedule(&self, account: i64, message: ComposedMessage, send_at: i64) -> Result<i64> {
        if send_at <= now() {
            return Err(Failure::Refused("Choose a time in the future.".into()));
        }
        // Nobody is looking when it leaves, so a wrong address must be said now.
        nuvora_smtp::check_recipients(&message)
            .map_err(|error| Failure::Refused(error.to_string()))?;
        let id = self.queue(account, message, Some(send_at))?;
        self.0.send.notify_one();
        Ok(id)
    }

    /// Take a message back from the queue. `None` when it is already on its way.
    pub fn cancel_send(&self, id: i64) -> Result<Option<UnsentSend>> {
        let send = self.store(|store| store.take_back_send(id))?;
        self.publish_outbox();
        Ok(send)
    }

    /// Send again what was refused, or what may not have arrived.
    pub fn retry_send(&self, id: i64) -> Result<()> {
        self.store(|store| store.retry_send(id))?;
        self.send_queued();
        Ok(())
    }

    pub(crate) fn queue(
        &self,
        account: i64,
        mut message: ComposedMessage,
        send_at: Option<i64>,
    ) -> Result<i64> {
        let account = self.account(account)?;
        if message.remind_at.is_some() {
            if message.remind_at <= Some(send_at.unwrap_or_else(now)) {
                let why = "Choose a time for the reminder after the message is sent.";
                return Err(Failure::Refused(why.into()));
            }
            let sent = self.store(|store| store.folder_with_role(account.id, FolderRole::Sent))?;
            if sent.is_none() {
                let why = "This account has no Sent folder, so Nuvora cannot see whether \
                           anybody has replied. Send it without the reminder.";
                return Err(Failure::Refused(why.into()));
            }
        }
        // Sent at once, there is nothing to wait for.
        let guarded = message.unless_reply.is_some() && send_at.is_some();
        message.unless_reply = match guarded {
            true => {
                let known = self.store(|store| store.newest_reply(account.id, &message))?;
                Some(known.map_or(0, |(date, _)| date))
            }
            false => None,
        };
        // Fixed before the first attempt, so a repeated one is recognizably the same message.
        message.message_id = Some(message_id(&account.email)?);
        Ok(self.store(|store| store.queue_send(account.id, &message, send_at))?)
    }

    pub(crate) async fn run_outbox(&self) {
        let mut retries: HashMap<i64, (Instant, Duration)> = HashMap::new();
        let mut sending = JoinSet::new();
        loop {
            let mut wait = CHECK;
            let due = self.store(|store| {
                store.release_due_sends(now())?;
                store.scheduled_sends()
            });
            let due = due.and_then(|scheduled| {
                let (held, unsure) = self.settle_guarded(&scheduled)?;
                if held {
                    self.publish_outbox();
                }
                if unsure {
                    wait = LOOK;
                }
                self.store(|store| Ok((store.pending_sends()?, store.scheduled_sends()?)))
            });
            // A locked database is retried at the next check.
            if let Ok((pending, scheduled)) = due {
                // One that is due and still here waits for a look at the mailbox.
                if let Some(next) = scheduled.iter().find(|send| send.send_at > now()) {
                    let left = u64::try_from(next.send_at - now()).unwrap_or(0);
                    wait = wait.min(Duration::from_millis(left));
                }
                retries.retain(|id, _| pending.iter().any(|send| send.id == *id));
                for send in pending {
                    let entry = retries.get(&send.id).copied();
                    if entry.is_some_and(|(at, _)| at > Instant::now()) {
                        continue;
                    }
                    let delay = entry.map_or(RETRY_FIRST, |(_, last)| (last * 2).min(RETRY_MAX));
                    retries.insert(send.id, (Instant::now() + delay, delay));
                    let engine = self.clone();
                    sending.spawn(async move { engine.deliver(send.account_id, send.id).await });
                }
                for (at, _) in retries.values() {
                    wait = wait.min(at.saturating_duration_since(Instant::now()));
                }
            }
            tokio::select! {
                () = sleep(wait.max(Duration::from_millis(50))) => {}
                () = self.0.send.notified() => retries.clear(),
                Some(_) = sending.join_next() => {}
            }
        }
    }

    /// Scheduled messages that a reply stops. Returns whether one was stopped, and whether one is
    /// due while nobody has looked for a reply since: this computer may have been off.
    fn settle_guarded(
        &self,
        scheduled: &[QueuedSend],
    ) -> std::result::Result<(bool, bool), StoreError> {
        let (mut held, mut unsure) = (false, false);
        for send in scheduled {
            let Some(known) = send.message.unless_reply else {
                continue;
            };
            // Read before the store: a reply that a later pass brings is asked for then.
            let signals = self.signals(send.account_id);
            let looked = signals
                .as_ref()
                .is_some_and(|signals| signals.looked.load(Ordering::Relaxed) >= send.send_at);
            let reply = self.store(|store| store.newest_reply(send.account_id, &send.message))?;
            if let Some((date, who)) = reply
                && date > known
            {
                held |= self.store(|store| store.hold_answered(send.id, &who))?;
            } else if send.send_at <= now() {
                if looked {
                    self.store(|store| store.release_unanswered(send.id))?;
                } else {
                    unsure = true;
                    // Asking during a pass would only make it start again. After a failure the
                    // account tries again by itself: a refused sign-in must not be repeated.
                    if self.idle(send.account_id) {
                        self.sync(send.account_id);
                    }
                }
            }
        }
        Ok((held, unsure))
    }

    /// One attempt for one queued message.
    async fn deliver(&self, account: i64, id: i64) -> Result<SendResult> {
        let claimed = self.store(|store| {
            let send = store
                .pending_sends()?
                .into_iter()
                .find(|send| send.id == id);
            Ok::<_, StoreError>((store.claim_send(account, id)?, send))
        })?;
        let (Some(claim), Some(send)) = claimed else {
            return Ok(SendResult::Queued("It is being sent already.".into()));
        };
        self.publish_outbox();
        let result = self.attempt(account, claim, &send.message).await;
        let (outcome, reason) = match &result {
            SendResult::Sent => (DeliveryOutcome::Accepted, None),
            SendResult::Queued(why) => (DeliveryOutcome::ConfirmedUnsentRetryable, Some(why)),
            SendResult::Failed(why) | SendResult::SignInNeeded(why) => {
                (DeliveryOutcome::ConfirmedUnsentPermanent, Some(why))
            }
            SendResult::Unknown => (DeliveryOutcome::Unknown, None),
        };
        self.store(|store| {
            store.record_delivery_outcome(claim, outcome)?;
            if result == SendResult::Sent {
                let message = &send.message;
                // Only now: a message that was taken back must not leave a reminder behind.
                if let (Some(id), Some(at)) = (&message.message_id, message.remind_at) {
                    let at = if at > now() { at } else { now() + TO_ANSWER };
                    store.set_follow_up(account, id, Some(at))?;
                }
                if let Some(before) = &message.in_reply_to {
                    store.end_due_follow_up(account, before)?;
                }
            }
            match reason {
                Some(why) => store.note_send_error(id, why),
                None => Ok(()),
            }
        })?;
        self.publish_outbox();
        if result == SendResult::Sent {
            self.flush(account);
        }
        Ok(result)
    }

    async fn attempt(
        &self,
        account: i64,
        claim: SendClaim,
        message: &ComposedMessage,
    ) -> SendResult {
        // Armed at once: from here a crash leaves the row as "may have been sent". That is
        // too careful for the first seconds, and never wrong.
        match self.store(|store| store.arm_send_delivery(claim)) {
            Ok(true) => {}
            _ => return SendResult::Queued("It is being sent already.".into()),
        }
        let prepared = async {
            let account = self.account(account)?;
            let outgoing = nuvora_smtp::compose(&sender(&account), message)
                .await
                .map_err(|error| Failure::Refused(error.to_string()))?;
            Ok::<_, Failure>((account, outgoing))
        };
        let (account, outgoing) = match prepared.await {
            Ok(prepared) => prepared,
            Err(error) => return SendResult::Failed(error.to_string()),
        };
        self.transmit(&account, &outgoing).await
    }

    async fn transmit(&self, account: &AccountSettings, outgoing: &Outgoing) -> SendResult {
        let refused = |error: nuvora_auth::Error| match Failure::from(error) {
            Failure::Offline(why) => SendResult::Queued(why),
            other => SendResult::SignInNeeded(other.to_string()),
        };
        let mut credentials = match self.0.auth.credentials(&account.email).await {
            Ok(credentials) => credentials,
            Err(error) => return refused(error),
        };
        let mut renewed = false;
        loop {
            let result =
                nuvora_smtp::send(&self.0.tls, &account.smtp, &credentials, outgoing).await;
            return match result {
                Delivery::Accepted => SendResult::Sent,
                Delivery::Retry(why) => SendResult::Queued(why),
                Delivery::Rejected(why) => SendResult::Failed(why),
                Delivery::Unknown => SendResult::Unknown,
                Delivery::AuthFailed if !renewed => {
                    renewed = true;
                    match self.0.auth.renew(&account.email, &credentials).await {
                        Ok(next) => credentials = next,
                        Err(error) => return refused(error),
                    }
                    continue;
                }
                Delivery::AuthFailed => {
                    SendResult::SignInNeeded("The mail server refused the sign-in.".into())
                }
            };
        }
    }

    /// Put delivered messages into the Sent folder, then drop them from the queue. A copy that the
    /// server refuses (a full mailbox, a folder that is gone) waits for the next pass: it must not
    /// keep new mail from coming in.
    // ponytail: a crash between the copy and the delete stores a second copy in Sent; look the
    // Message-ID up there first if that ever happens to someone.
    pub(crate) async fn copy_to_sent(
        &self,
        account: &AccountSettings,
        client: &mut ImapClient,
    ) -> Result<()> {
        // Gmail and Outlook file sent mail themselves.
        let automatic = matches!(account.provider.as_str(), "gmail" | "outlook");
        let mut refused = 0;
        for send in self.store(|store| store.delivered_sends(account.id))? {
            let folder =
                self.store(|store| store.folder_with_role(account.id, FolderRole::Sent))?;
            if !automatic && let Some(folder) = folder {
                // A file that was attached may be gone by now; the message itself was sent.
                if let Ok(outgoing) = nuvora_smtp::compose(&sender(account), &send.message).await {
                    let copied = client.append(&folder.name, "(\\Seen)", &outgoing.raw).await;
                    match copied {
                        Ok(()) => {}
                        Err(error @ (ImapError::Network(_) | ImapError::Auth)) => {
                            return Err(error.into());
                        }
                        Err(_) => {
                            // The server may still wait for the text of the message, and would
                            // take the next command for it: go on with a new connection.
                            *client = self.connect(account).await?;
                            refused += 1;
                            // ponytail: three messages that are never taken hold up the copies
                            // after them; count the attempts of each if that ever happens.
                            if refused == 3 {
                                break;
                            }
                            continue;
                        }
                    }
                }
            }
            // After the copy, which may need the files of the draft.
            self.drop_draft(&send.message).await;
            self.store(|store| store.delete_send(send.id))?;
            self.sync(account.id);
        }
        Ok(())
    }

    /// The draft of a message that was sent. One that is a different message by now stays.
    // ponytail: without a connection at this moment the draft stays and a person deletes it.
    pub(crate) async fn drop_draft(&self, message: &ComposedMessage) {
        let Some(draft) = &message.draft else {
            return;
        };
        let stored = self.store(|store| store.message(draft.id));
        let same = stored.is_ok_and(|stored| {
            stored.is_some_and(|stored| {
                stored.message_id.is_some() && stored.message_id == draft.message_id
            })
        });
        if same {
            let _ = self.delete_draft(draft.id).await;
        }
    }

    /// Something was put into the outbox: show it, and try to send it.
    pub(crate) fn send_queued(&self) {
        self.publish_outbox();
        self.0.send.notify_one();
    }

    fn publish_outbox(&self) {
        if let Ok(counts) = self.store(|store| store.outbox_counts()) {
            self.emit(Event::Outbox(counts));
        }
    }
}

/// A random id under the sender's domain. It names neither this computer nor the time.
pub fn message_id(email: &str) -> Result<String> {
    let mut bytes = [0_u8; 16];
    getrandom::fill(&mut bytes)
        .map_err(|_| Failure::Store("The system has no random numbers.".into()))?;
    let random: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
    let domain = email.rsplit('@').next().unwrap_or("localhost");
    Ok(format!("<{random}@{domain}>"))
}
