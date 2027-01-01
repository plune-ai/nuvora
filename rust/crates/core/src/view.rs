//! What the host answers and the interface shows. Both sides compile these types, so a change
//! on one side cannot silently break the other.

use crate::{Address, ComposedMessage};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InboxRow {
    pub id: i64,
    pub account_id: i64,
    pub thread_id: Option<i64>,
    pub subject: Option<String>,
    pub from_name: Option<String>,
    pub from_address: Option<String>,
    /// Only for mail in Sent and Drafts: the names of the people it goes to, or their addresses.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to: Option<Vec<String>>,
    pub date: Option<i64>,
    pub seen: bool,
    pub flagged: bool,
    pub has_attachments: bool,
    pub snippet: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub snooze_until: Option<i64>,
    /// Your own message: when to remind about it if nobody replies.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remind_at: Option<i64>,
    pub labels: Vec<String>,
    /// Only in search results: the text around the match, with `<mark>` and `</mark>` around the
    /// found words. Everything else in it is the sender's text, so it is never HTML.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub highlight: Option<String>,
}

/// An account as the sidebar shows it; no server settings or credentials.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MailAccount {
    pub id: i64,
    pub email: String,
    pub provider: String,
    pub display_name: Option<String>,
    pub unread: i64,
    pub folders: Vec<MailFolder>,
    pub labels: Vec<MailLabel>,
}

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
pub struct MailFolder {
    pub id: i64,
    pub name: String,
    pub unread: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct MailLabel {
    pub id: i64,
    pub name: String,
}

/// The smart lanes of the sidebar, in its order.
#[derive(Clone, Copy, Debug, Deserialize, Eq, Hash, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Lane {
    Inbox,
    Today,
    /// Sent by you, with no answer in the conversation yet.
    Waiting,
    Sent,
    Drafts,
    Snoozed,
    /// Addressed to you directly, not through a list.
    Mentions,
    Attachments,
    Newsletters,
    Purchases,
    Travel,
}

impl Lane {
    pub const ALL: [Self; 11] = [
        Self::Inbox,
        Self::Today,
        Self::Waiting,
        Self::Sent,
        Self::Drafts,
        Self::Snoozed,
        Self::Mentions,
        Self::Attachments,
        Self::Newsletters,
        Self::Purchases,
        Self::Travel,
    ];
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct LocalFlags {
    pub seen: bool,
    pub flagged: bool,
}

/// A request to change flags; `None` leaves the flag alone.
#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
pub struct FlagChanges {
    pub seen: Option<bool>,
    pub flagged: Option<bool>,
}

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentMeta {
    pub id: i64,
    pub filename: Option<String>,
    pub mime_type: Option<String>,
    pub size: Option<i64>,
}

/// Whether a file with this type and this name may be an invitation.
pub fn is_calendar(kind: Option<&str>, name: Option<&str>) -> bool {
    let name = name.unwrap_or_default().to_lowercase();
    kind.is_some_and(|kind| ["text/calendar", "application/ics"].contains(&kind))
        || name.ends_with(".ics")
        || name.ends_with(".ical")
}

/// What a search leaves out. An empty field leaves out nothing.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SearchFilters {
    pub account_id: Option<i64>,
    pub folder_id: Option<i64>,
    pub date_from: Option<i64>,
    pub date_to: Option<i64>,
    pub has_attachments: bool,
}

/// A file found by its name or type, and the message it came with.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentSearchHit {
    pub id: i64,
    pub message_id: i64,
    pub filename: String,
    pub mime_type: Option<String>,
    pub size: Option<i64>,
    /// The file is on this computer.
    pub has_file: bool,
    pub account_id: i64,
    pub subject: Option<String>,
    pub from_name: Option<String>,
    pub from_address: Option<String>,
    pub date: Option<i64>,
}

/// The content of a file as a `data:` address, the only one the window may show it from.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentPreview {
    pub mime_type: String,
    pub data_url: String,
}

/// `mail:write`: a link in a message asks to write to somebody.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct Letter {
    pub to: String,
    pub cc: String,
    pub subject: Option<String>,
}

/// Somebody the mail knows, or somebody a person has added.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Contact {
    /// `None` until it is stored.
    pub id: Option<i64>,
    pub account_id: i64,
    /// In lower case.
    pub email: String,
    pub name: Option<String>,
    pub groups: Vec<String>,
    /// Also in the address book that the account has at its provider.
    pub online: bool,
    /// How much they have written, and when they did last.
    pub messages: i64,
    pub last_seen: Option<i64>,
    /// Lines of a contact file that have no place here. The interface never gets them.
    #[serde(skip)]
    pub details: String,
}

/// How far the synchronization of an account is.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub account_id: i64,
    /// `None` when the pass is over.
    pub folder: Option<String>,
    pub folder_index: usize,
    pub folder_count: usize,
    /// Messages of this folder stored so far.
    pub stored: usize,
    pub done: bool,
}

/// What a person has chosen in Settings.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    /// Closing the window leaves the app in the tray.
    pub keep_running: bool,
    /// Tell about new mail.
    pub notify: bool,
    /// Ask once a day whether there is a newer version.
    pub updates: bool,
    /// Say once a day what waits for a person.
    pub summary: bool,
    /// When, in minutes after midnight.
    pub summary_at: u32,
    pub assistant: Assistant,
    /// Programs that a person has allowed may read the mail.
    pub agents: bool,
}

/// Which model helps with the mail. The key is not here: it is in the system credential store.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Assistant {
    /// Nothing is asked before a person turns it on.
    pub on: bool,
    pub provider: AssistantProvider,
    /// Of the person's own server.
    pub address: String,
    /// What starts the agent on this computer, as in a terminal.
    pub command: String,
    /// Empty until one is chosen. An agent then takes its own.
    pub model: String,
}

impl Assistant {
    /// Whether it can be asked. `key`: there is one for the provider.
    pub fn ready(&self, key: bool) -> bool {
        self.on
            && match self.provider {
                AssistantProvider::Agent => !self.command.is_empty(),
                AssistantProvider::Own => !self.model.is_empty(),
                _ => key && !self.model.is_empty(),
            }
    }
}

/// An agent that is installed on this computer.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct FoundAgent {
    pub name: String,
    pub command: String,
    /// The npm package that has to be installed first.
    pub needs: Option<String>,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum AssistantProvider {
    #[default]
    Anthropic,
    OpenAi,
    OpenRouter,
    /// Any server with an API like that of OpenAI.
    Own,
    /// A program on this computer, with the sign-in that the person has in it.
    Agent,
}

impl AssistantProvider {
    pub const ALL: [Self; 5] = [
        Self::Anthropic,
        Self::OpenAi,
        Self::OpenRouter,
        Self::Own,
        Self::Agent,
    ];

    pub fn name(self) -> &'static str {
        match self {
            Self::Anthropic => "Anthropic",
            Self::OpenAi => "OpenAI",
            Self::OpenRouter => "OpenRouter",
            Self::Own => "Own server",
            Self::Agent => "Agent on this computer",
        }
    }
}

/// What the assistant writes about a conversation.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum AssistantTask {
    Summary,
    /// An answer to the message. It goes on from what is written, if there is something.
    Reply {
        tone: Tone,
        written: String,
    },
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Tone {
    #[default]
    Neutral,
    Formal,
    Casual,
    Friendly,
    Concise,
}

impl Tone {
    pub const ALL: [Self; 5] = [
        Self::Neutral,
        Self::Formal,
        Self::Casual,
        Self::Friendly,
        Self::Concise,
    ];

    pub fn name(self) -> &'static str {
        match self {
            Self::Neutral => "neutral",
            Self::Formal => "formal",
            Self::Casual => "casual",
            Self::Friendly => "friendly",
            Self::Concise => "concise",
        }
    }
}

/// The next piece of what the assistant writes.
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct AssistantText {
    /// Which of the texts that are being written.
    pub id: u32,
    pub text: String,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            keep_running: false,
            notify: true,
            updates: true,
            summary: false,
            summary_at: 8 * 60 + 30,
            assistant: Assistant::default(),
            agents: false,
        }
    }
}

/// What is known about a newer version of the app.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdate {
    /// The version that runs.
    pub version: String,
    /// When GitHub answered last, in epoch milliseconds.
    pub checked: Option<i64>,
    pub newer: Option<String>,
    /// A person does not want to hear about it until the next check.
    pub later: bool,
    /// This copy can replace itself. A system package cannot.
    pub own: bool,
    pub step: UpdateStep,
}

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum UpdateStep {
    #[default]
    Idle,
    Checking,
    /// The answer did not come.
    Unchecked,
    /// In bytes.
    Downloading {
        done: u64,
        total: Option<u64>,
    },
    /// It is here, and waits for the moment when a restart loses nothing.
    Ready,
    Failed,
}

/// A web app that opens beside the mail.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebApp {
    /// `None` until it is stored.
    pub id: Option<String>,
    pub name: String,
    pub url: String,
    /// The name of a line icon for the known apps, a letter or an emoji for the others.
    pub icon: String,
    pub enabled: bool,
    /// It comes with Nuvora: it can be switched off, but not changed or deleted.
    pub built_in: bool,
}

/// How much an open app says is unread.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUnread {
    pub app_id: String,
    pub count: i64,
}

/// "When a message matches these conditions, do these things to it." All conditions must hold.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Rule {
    /// `None` until it is stored.
    pub id: Option<i64>,
    /// `None` for every account.
    pub account_id: Option<i64>,
    pub name: String,
    pub enabled: bool,
    pub conditions: Vec<RuleCondition>,
    pub actions: Vec<RuleAction>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct RuleCondition {
    pub field: RuleField,
    pub op: RuleOperator,
    pub value: RuleValue,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum RuleField {
    From,
    To,
    Subject,
    HasAttachment,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum RuleOperator {
    Contains,
    Equals,
    /// For yes and no.
    Is,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(untagged)]
pub enum RuleValue {
    Flag(bool),
    Text(String),
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum RuleAction {
    MarkRead,
    Label {
        name: String,
    },
    Move {
        folder_id: i64,
    },
    /// To Trash, as a person's own Delete.
    Delete,
}

/// A person's answer to an invitation.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Rsvp {
    Accepted,
    Tentative,
    Declined,
}

/// One event in the calendar, or one date of an event that repeats. Times are epoch
/// milliseconds. An event for whole days starts at a local midnight and ends at the midnight
/// after its last day.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CalendarEvent {
    /// `None` until it is stored.
    pub id: Option<i64>,
    pub account_id: i64,
    pub title: String,
    pub description: Option<String>,
    pub location: Option<String>,
    pub start: i64,
    pub end: i64,
    pub all_day: bool,
    pub cancelled: bool,
    /// The name or the address of who invited.
    pub organizer: Option<String>,
    /// Somebody else organizes it and can be sent an answer.
    pub can_answer: bool,
    pub answer: Option<Rsvp>,
    pub remind_at: Option<i64>,
    /// How often it repeats, in words.
    pub repeats: Option<String>,
    /// Set for an event that lives somewhere else and is only shown here.
    pub source: Option<EventSource>,
}

/// Where an account may have a calendar of its own.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum OnlineCalendar {
    Google,
    Microsoft,
    /// A server that a person has added. It belongs to no account.
    CalDav,
}

impl OnlineCalendar {
    /// By the kind of the account.
    pub fn of(provider: &str) -> Option<Self> {
        match provider {
            "gmail" => Some(Self::Google),
            "outlook" => Some(Self::Microsoft),
            _ => None,
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Google => "Google",
            Self::Microsoft => "Microsoft",
            Self::CalDav => "CalDAV",
        }
    }

    /// Whether an address may be opened as the page of an event there.
    pub fn has_page(self, link: &str) -> bool {
        let known: &[&str] = match self {
            Self::Google => &[
                "https://www.google.com/calendar/",
                "https://calendar.google.com/",
            ],
            Self::Microsoft => &[
                "https://outlook.office365.com/",
                "https://outlook.office.com/",
                "https://outlook.live.com/",
            ],
            Self::CalDav => &[],
        };
        known.iter().any(|known| link.starts_with(known))
    }
}

/// A CalDAV server with the calendars that a person has there.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
pub struct CalendarServer {
    /// 0 until it is stored.
    pub id: i64,
    pub address: String,
    pub user: String,
    pub calendars: Vec<ServerCalendar>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct ServerCalendar {
    pub name: String,
    pub url: String,
}

/// Where an event that lives somewhere else comes from.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct EventSource {
    pub calendar: OnlineCalendar,
    /// What tells it from the others there.
    pub key: String,
    /// The address of the account.
    pub account: String,
    /// Its page.
    pub link: Option<String>,
    /// Which version of the event this is. Only for one that Nuvora can change there: the person's
    /// own, without guests, and not one date of many.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
}

impl EventSource {
    /// Whether Nuvora can only show the event.
    pub fn read_only(&self) -> bool {
        self.version.is_none()
    }
}

/// What an invitation in a message asks for.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum InvitationKind {
    /// An answer.
    Answer,
    /// Nothing: it is an event to keep.
    Event,
    /// The account of the message organizes it.
    Own,
    /// The organizer has cancelled it.
    Cancelled,
}

/// An invitation, read from a file in a message.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Invitation {
    pub kind: InvitationKind,
    /// As the file says it; `id` is set when the calendar has it.
    pub event: CalendarEvent,
    /// Where an answer goes.
    pub organizer_address: Option<String>,
    /// The calendar has the event, but not what this message says about it.
    pub news: bool,
    /// The calendar has a newer version of it.
    pub outdated: bool,
    /// It changes one date of an event that repeats.
    pub one_date: bool,
    /// It repeats in a way that is not known here, so only its first date is taken.
    pub first_only: bool,
}

/// What came out of files from other programs.
#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
pub struct Imported {
    pub messages: usize,
    pub contacts: usize,
    pub events: usize,
    /// Here already.
    pub known: usize,
    /// People in a contact file whom nobody can write to.
    pub no_address: usize,
    /// Neither mail nor a contact, or damaged.
    pub unreadable: usize,
}

/// What the rules did.
#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
pub struct RuleRun {
    pub messages: usize,
    pub actions: usize,
}

/// What a person puts under a message. A signed message has both forms.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Signature {
    /// `None` until it is stored.
    pub id: Option<i64>,
    pub account_id: i64,
    pub name: String,
    pub html: String,
    pub text: String,
    /// New messages of the account start with it.
    pub is_default: bool,
}

/// A text that a person writes once and puts into messages. `{fields}` in it are filled in then.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
pub struct Template {
    /// `None` until it is stored.
    pub id: Option<i64>,
    pub name: String,
    /// For a message that has no subject yet.
    pub subject: String,
    pub text: String,
}

/// A program that may read the mail, as its owner sees it. Its key is not here.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Agent {
    /// `None` until it is stored.
    pub id: Option<i64>,
    pub name: String,
    /// The only ones it sees.
    pub accounts: Vec<i64>,
    #[serde(default)]
    pub rights: Rights,
    /// In epoch milliseconds, to the minute.
    pub used_at: Option<i64>,
}

/// How much an agent may do. Each one has everything of the ones before it.
#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Rights {
    #[default]
    Read,
    /// Marks, labels, folders, snoozing and drafts: all of it can be taken back.
    Organize,
    /// The trash too, and sending, which a person allows each time.
    Everything,
}

/// What an agent wants to change in messages.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum Change {
    Read {
        on: bool,
    },
    Star {
        on: bool,
    },
    Label {
        name: String,
        on: bool,
    },
    Move {
        folder: i64,
        /// For the log: the folder may be gone when somebody reads it.
        name: String,
    },
    Snooze {
        until: Option<i64>,
    },
}

/// A line of the log of agents.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum Deed {
    /// It has searched for `query`, or only looked through lists, and read messages.
    Looked {
        query: Option<String>,
        read: u32,
    },
    Changed {
        change: Change,
        count: usize,
    },
    Drafted {
        subject: String,
    },
    /// It has put an event into the calendar.
    Planned {
        title: String,
        start: i64,
    },
    /// It wanted to do something that others see, and this is what the person said.
    Asked {
        /// Of the message, or the title of the event.
        subject: String,
        reply: Permission,
        #[serde(default)]
        about: About,
    },
}

/// What an agent has asked a person about.
#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum About {
    #[default]
    Message,
    Invitation,
    Event,
}

/// What a person says to an agent that asks.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Permission {
    /// Send it, or make the change.
    Send,
    Refuse,
    /// The person goes on with the message in the composer.
    Edit,
}

/// What an agent wants to do. It waits for a person.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Question {
    pub id: i64,
    /// Its name.
    pub agent: String,
    pub account_id: i64,
    /// The address of the account.
    pub from: String,
    pub wish: Wish,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum Wish {
    Send {
        message: Box<ComposedMessage>,
        /// Addresses that are not in the conversation it replies to.
        strangers: Vec<String>,
    },
    /// Answer an invitation.
    Answer {
        event: Box<CalendarEvent>,
        /// Where the answer goes.
        organizer: String,
        answer: Rsvp,
        /// The invitation.
        file: i64,
    },
    /// Move an event to another time.
    Change {
        before: Box<CalendarEvent>,
        after: Box<CalendarEvent>,
    },
}

impl Wish {
    /// For the log.
    pub fn deed(&self, reply: Permission) -> Deed {
        let (about, subject) = match self {
            Self::Send { message, .. } => (About::Message, &message.subject),
            Self::Answer { event, .. } => (About::Invitation, &event.title),
            Self::Change { before, .. } => (About::Event, &before.title),
        };
        Deed::Asked {
            subject: subject.clone(),
            reply,
            about,
        }
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct LogEntry {
    pub id: i64,
    /// Its name.
    pub agent: String,
    pub at: i64,
    pub deed: Deed,
    /// `None` when there is nothing to take back.
    pub undone: Option<bool>,
}

/// Pictures that only tell the sender that the message was opened.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
pub struct Trackers {
    pub pixels: usize,
    /// Whose they are, each once.
    pub hosts: BTreeSet<String>,
}

/// A message as the reading pane shows it. The HTML is sanitized by the host.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageBody {
    pub id: i64,
    pub to: Vec<Address>,
    pub body_html: Option<String>,
    pub body_text: Option<String>,
    pub fetched: bool,
    pub body_unavailable: bool,
    pub attachments: Vec<AttachmentMeta>,
    pub trackers: Trackers,
}

// Events

/// `mail:flags`
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlagsChanged {
    pub message_id: i64,
    #[serde(flatten)]
    pub flags: LocalFlags,
}

/// `mail:labels`: the labels a message has now.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LabelsChanged {
    pub message_id: i64,
    pub labels: Vec<String>,
}

/// How long a move can be taken back, in milliseconds. The host lets the server know of it later
/// than that.
pub const UNDO_MS: i64 = 8_000;

/// `mail:removed`: the message left the list it was in.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Removed {
    pub message_id: i64,
    /// Put off, not gone: only the inbox leaves it out.
    pub snoozed: bool,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ConnectionState {
    #[default]
    Idle,
    Syncing,
    Error,
}

/// `sync:connection`: all accounts together.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
pub struct Connection {
    pub state: ConnectionState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    #[serde(default)]
    pub problems: Vec<AccountProblem>,
}

/// Why an account does not work now.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountProblem {
    pub account_id: i64,
    pub text: String,
}

/// A mail server as a person sets it up.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
pub struct Server {
    pub host: String,
    pub port: u16,
    /// TLS from the first byte; otherwise STARTTLS.
    pub secure: bool,
}

/// The servers found for an address.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Autoconfig {
    pub found: bool,
    pub source: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub imap: Option<Server>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub smtp: Option<Server>,
    pub oauth_required: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub display_name: Option<String>,
}

/// An account set up by hand. No `Debug`: it holds a password.
#[derive(Clone, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ManualAccount {
    pub email: String,
    pub display_name: Option<String>,
    pub username: String,
    pub password: String,
    pub imap: Server,
    pub smtp: Server,
    /// `pop3`, or IMAP.
    #[serde(default)]
    pub protocol: Option<String>,
}

/// `outbox:changed`: messages that are not delivered.
#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
pub struct Outbox {
    pub queued: i64,
    pub sending: i64,
    pub failed: i64,
}

/// What the composer needs to answer a message, or to go on with a draft.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplyContext {
    pub account_id: i64,
    pub account_email: String,
    pub from: Vec<Address>,
    pub reply_to: Vec<Address>,
    pub to: Vec<Address>,
    pub cc: Vec<Address>,
    pub bcc: Vec<Address>,
    pub subject: Option<String>,
    pub date: Option<i64>,
    pub message_id: Option<String>,
    pub references: Option<String>,
    pub body_text: Option<String>,
    /// The server did not answer: Cc, Bcc and Reply-To are unknown.
    #[serde(default)]
    pub partial: bool,
}

/// A file on this computer that may be attached.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct PickedFile {
    pub path: String,
    pub filename: String,
    pub size: Option<i64>,
}

/// A file in Google Drive.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DriveFile {
    pub id: String,
    pub name: String,
    pub size: Option<i64>,
    /// The ending of the file that a Google document becomes.
    pub saved_as: Option<String>,
    pub attachable: bool,
}

/// Where a message that is not delivered stands.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum SendState {
    /// It leaves at `send_at`.
    Scheduled,
    /// It leaves as soon as the server can be reached.
    Waiting,
    /// It is being handed over now.
    Sending,
    /// Somebody replied before its time, so it was not sent.
    Answered,
    /// It was not sent, and will not be without a person.
    Failed,
    /// The connection broke at the worst moment: it may have been delivered.
    Unknown,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnsentSend {
    pub id: i64,
    pub account_id: i64,
    pub send_at: i64,
    pub state: SendState,
    /// Why the last attempt did not work.
    pub error: Option<String>,
    /// Only if a reply stopped it: the conversation that has the reply.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thread_id: Option<i64>,
    pub message: ComposedMessage,
}
