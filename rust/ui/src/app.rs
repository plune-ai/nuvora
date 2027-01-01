//! The window: what is shown, and how it stays current.

use crate::{
    accounts::{AccountWindow, Welcome, Window},
    calendar::CalendarPanel,
    compose::{Begun, Composer, Leaving, Outbox, UndoBar},
    draft::Draft,
    format,
    host::{self, Scope},
    icons::{Glyph, Icon, IconButton},
    keys::{self, Keys},
    list::MessageList,
    progress::SyncProgress,
    question::Questions,
    reading::Conversation,
    search::{Files, Filters, Preview},
    select::{BulkBar, ContextMenu, Menu, Selection, SnoozeBar, Undo, UndoAction},
    sidebar::{self, Sidebar},
    theme,
    tour::Tour,
    updates::{self, UpdateBar},
};
use leptos::{ev, html, prelude::*, task::spawn_local};
use nuvora_core::view::{
    AppUnread, AppUpdate, AssistantText, AttachmentSearchHit, Connection, ConnectionState, Contact,
    FlagsChanged, InboxRow, LabelsChanged, Lane, Letter, MailAccount, Removed, Rule, SearchFilters,
    Signature, Template, UnsentSend, WebApp,
};
use serde::de::IgnoredAny;
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    time::Duration,
};
use wasm_bindgen::{JsCast, closure::Closure};

/// How many rows a list has at first.
const PAGE: usize = 500;
/// More than any list has. JavaScript counts exactly up to 2^53, and this is a round number.
const WHOLE: usize = 1_000_000_000;
/// Synchronization reports often. Lists reload at most this often.
const REFRESH: Duration = Duration::from_millis(500);
/// A search starts when the typing pauses.
pub const TYPING: Duration = Duration::from_millis(200);

/// Run `then` once the new elements are on the page. Not an animation frame: a window that is
/// hidden or minimized draws none.
pub fn soon(then: impl FnOnce() + 'static) {
    after(Duration::ZERO, then);
}

/// Run something later, also when the component that asked is gone by then. A timer of the
/// framework ends with its component.
pub fn after(wait: Duration, then: impl FnOnce() + 'static) {
    let wait = i32::try_from(wait.as_millis()).unwrap_or(i32::MAX);
    let then = Closure::once_into_js(then);
    let _ =
        window().set_timeout_with_callback_and_timeout_and_arguments_0(then.unchecked_ref(), wait);
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Load {
    Loading,
    Ready,
}

/// What the parts of the window share.
#[derive(Clone, Copy)]
pub struct Mail {
    /// `None` until the host has answered for the first time.
    pub accounts: RwSignal<Option<Vec<MailAccount>>>,
    pub counts: RwSignal<BTreeMap<Lane, i64>>,
    pub scope: RwSignal<Scope>,
    /// While it is not empty, the list shows what was found instead of the scope.
    pub query: RwSignal<String>,
    pub filters: RwSignal<SearchFilters>,
    /// The search looks for files, not for messages.
    pub files: RwSignal<bool>,
    pub hits: RwSignal<Vec<AttachmentSearchHit>>,
    /// The file shown in place of the open message.
    pub preview: RwSignal<Option<AttachmentSearchHit>>,
    pub rows: RwSignal<Vec<InboxRow>>,
    pub load: RwSignal<Load>,
    /// Why the list could not be loaded.
    pub error: RwSignal<Option<String>>,
    /// Why the last action failed. It stays until a person has seen it.
    pub refused: RwSignal<Option<String>>,
    /// Something worth knowing that is not a failure.
    pub notice: RwSignal<Option<String>>,
    /// The row that was chosen in the list.
    pub open: RwSignal<Option<i64>>,
    /// The message whose text is on screen: any one of the conversation.
    pub expanded: RwSignal<Option<i64>>,
    pub selection: RwSignal<Selection>,
    pub menu: RwSignal<Option<Menu>>,
    /// Messages that wait for a person to pick the time they come back.
    pub snoozing: RwSignal<Vec<i64>>,
    /// The last change of labels.
    pub labelled: RwSignal<Option<LabelsChanged>>,
    /// The message to answer below its text, asked for with a key.
    pub replying: RwSignal<Option<i64>>,
    /// Replies that were begun below a message and not sent, by its id.
    pub begun: StoredValue<HashMap<i64, Begun>>,
    pub keys: RwSignal<Keys>,
    pub signatures: RwSignal<Vec<Signature>>,
    pub templates: RwSignal<Vec<Template>>,
    pub contacts: RwSignal<Vec<Contact>>,
    pub rules: RwSignal<Vec<Rule>>,
    pub apps: RwSignal<Vec<WebApp>>,
    /// By the id of the app.
    pub app_unread: RwSignal<BTreeMap<String, i64>>,
    /// The calendar has changed.
    pub events: Trigger,
    /// The message being written.
    pub composing: RwSignal<Option<Draft>>,
    /// The message just sent, while it can be taken back.
    pub leaving: RwSignal<Option<Leaving>>,
    /// The last move or snooze, while it can be taken back.
    pub undo: RwSignal<Option<Undo>>,
    /// Messages that are not delivered.
    pub unsent: RwSignal<Vec<UnsentSend>>,
    pub update: RwSignal<AppUpdate>,
    /// The assistant is on, and there is a model to ask.
    pub assistant: RwSignal<bool>,
    /// The texts it is writing now, by their number.
    pub writing: StoredValue<HashMap<u32, RwSignal<String>>>,
    pub window: RwSignal<Window>,
    /// Which of the first tips is on screen.
    pub tour: RwSignal<Option<usize>>,
    /// The sidebar is open in a narrow window, where it takes the place of everything else.
    pub places: RwSignal<bool>,
    /// The sidebar shows only the icons.
    pub slim: RwSignal<bool>,
    /// The clock of the last reload, so all rows agree on what "today" is.
    pub now: RwSignal<i64>,
    /// How many rows the list asks for. It grows while a person scrolls down.
    limit: StoredValue<usize>,
    /// Counts list requests: an answer to an earlier one is out of date.
    request: StoredValue<u64>,
    /// The same for the state of the assistant.
    asked: StoredValue<u64>,
    /// Counts what the host told about single messages: a list asked for before that is older.
    news: StoredValue<u64>,
    waiting: StoredValue<bool>,
}

impl Mail {
    fn new() -> Self {
        Self {
            accounts: RwSignal::new(None),
            counts: RwSignal::default(),
            scope: RwSignal::new(Scope::Inbox(None)),
            query: RwSignal::default(),
            filters: RwSignal::default(),
            files: RwSignal::new(false),
            hits: RwSignal::default(),
            preview: RwSignal::new(None),
            rows: RwSignal::default(),
            load: RwSignal::new(Load::Loading),
            error: RwSignal::new(None),
            refused: RwSignal::new(None),
            notice: RwSignal::new(None),
            open: RwSignal::new(None),
            expanded: RwSignal::new(None),
            selection: RwSignal::default(),
            menu: RwSignal::new(None),
            snoozing: RwSignal::default(),
            labelled: RwSignal::new(None),
            replying: RwSignal::new(None),
            begun: StoredValue::default(),
            keys: RwSignal::new(keys::load()),
            signatures: RwSignal::default(),
            templates: RwSignal::default(),
            contacts: RwSignal::default(),
            rules: RwSignal::default(),
            apps: RwSignal::default(),
            app_unread: RwSignal::default(),
            events: Trigger::new(),
            composing: RwSignal::new(None),
            leaving: RwSignal::new(None),
            undo: RwSignal::new(None),
            unsent: RwSignal::default(),
            update: RwSignal::default(),
            assistant: RwSignal::new(false),
            writing: StoredValue::default(),
            window: RwSignal::default(),
            tour: RwSignal::new(None),
            places: RwSignal::new(false),
            slim: RwSignal::new(sidebar::load_slim()),
            now: RwSignal::new(js_sys::Date::now() as i64),
            limit: StoredValue::new(PAGE),
            request: StoredValue::new(0),
            asked: StoredValue::new(0),
            news: StoredValue::new(0),
            waiting: StoredValue::new(false),
        }
    }

    pub fn show(self, scope: Scope) {
        self.places.set(false);
        if self.scope.get_untracked() == scope && !self.searching_untracked() {
            return;
        }
        self.limit.set_value(PAGE);
        self.scope.set(scope);
        self.query.set(String::new());
        self.filters.set(SearchFilters::default());
        self.files.set(false);
        self.preview.set(None);
        self.open.set(None);
        self.selection.set(Selection::default());
        self.snoozing.set(Vec::new());
        self.rows.set(Vec::new());
        self.load.set(Load::Loading);
        self.load_rows();
    }

    /// Open what a row stands for: a draft to go on with, or mail to read.
    pub fn open_row(self, id: i64) {
        self.preview.set(None);
        self.replying.set(None);
        if self.in_drafts() {
            self.resume(id);
        } else {
            self.open.set(Some(id));
        }
    }

    /// The Drafts lane, not a search started from it.
    pub fn in_drafts(self) -> bool {
        let searching = self.query.with(|query| !query.is_empty());
        self.scope.get() == Scope::Lane(Lane::Drafts) && !searching
    }

    /// Received mail, where several messages can be chosen and filed.
    pub fn sorting(self) -> bool {
        !matches!(self.scope.get(), Scope::Outbox | Scope::Calendar)
            && self.scope.get() != Scope::Lane(Lane::Drafts)
            && self.query.with(String::is_empty)
    }

    fn finding_files(self) -> bool {
        self.files.get() && self.query.with(|query| !query.is_empty())
    }

    fn searching_untracked(self) -> bool {
        self.query.with_untracked(|query| !query.is_empty())
    }

    fn search(self, text: &str) {
        let text = text.trim();
        if self.query.with_untracked(|query| query == text) {
            return;
        }
        self.query.set(text.to_owned());
        self.load.set(Load::Loading);
        self.selection.set(Selection::default());
        let text = text.to_owned();
        after(TYPING, move || {
            if self.query.with_untracked(|query| *query == text) {
                self.load_rows();
            }
        });
    }

    /// Ask for the list again. What is on screen stays until the answer is here.
    pub fn load_rows(self) {
        spawn_local(self.fetch_rows());
    }

    /// The list may go on after the rows that are here.
    pub fn has_more(self) -> bool {
        let shown = self.rows.with(Vec::len);
        self.query.with(String::is_empty) && shown >= self.limit.get_value()
    }

    /// Ask for more rows, twice as many each time: the end of a long list is a few steps away.
    pub fn load_more(self) {
        let more = self.limit.get_value().saturating_mul(2);
        self.limit.set_value(more);
        self.load_rows();
    }

    /// Every row of the list.
    pub async fn whole_list(self) {
        if untrack(move || self.has_more()) {
            self.limit.set_value(WHOLE);
            self.fetch_rows().await;
        }
    }

    async fn fetch_rows(self) {
        let (scope, query) = (self.scope.get_untracked(), self.query.get_untracked());
        let (filters, files) = (self.filters.get_untracked(), self.files.get_untracked());
        let request = self.request.get_value() + 1;
        self.request.set_value(request);
        let mut hits = Vec::new();
        let answer = loop {
            let news = self.news.get_value();
            let answer = if query.is_empty() {
                host::messages(scope, self.limit.get_value()).await
            } else if files {
                let found = host::search_files(query.clone(), filters.clone()).await;
                found.map(|found| {
                    hits = found;
                    Vec::new()
                })
            } else {
                host::search(query.clone(), filters.clone()).await
            };
            if self.request.get_value() != request {
                return;
            }
            // Else the list would take back for a moment what a person has just done.
            if self.news.get_value() == news {
                break answer;
            }
        };
        self.now.set(js_sys::Date::now() as i64);
        match answer {
            Ok(rows) => {
                self.rows.set(rows);
                self.hits.set(hits);
                self.error.set(None);
                self.forget_gone();
            }
            Err(error) => self.error.set(Some(error)),
        }
        self.load.set(Load::Ready);
    }

    /// A message that left the list is not chosen any more.
    fn forget_gone(self) {
        self.selection.maybe_update(|selection| {
            self.rows.with_untracked(|rows| {
                let shown: BTreeSet<_> = rows.iter().map(|row| row.id).collect();
                selection.retain(|id| shown.contains(&id))
            })
        });
    }

    fn load_accounts(self) {
        spawn_local(async move {
            match host::accounts().await {
                Ok(accounts) => self.accounts.set(Some(accounts)),
                Err(error) => {
                    self.accounts.update(|known| {
                        known.get_or_insert_default();
                    });
                    self.error.set(Some(error));
                }
            }
            if let Ok(counts) = host::lane_counts().await {
                self.counts.set(counts);
            }
            if let Ok(unsent) = host::unsent().await {
                self.unsent.set(unsent);
            }
        });
    }

    pub fn refresh(self) {
        if self.waiting.get_value() {
            return;
        }
        self.waiting.set_value(true);
        after(REFRESH, move || {
            self.waiting.set_value(false);
            self.load_accounts();
            self.load_rows();
        });
    }

    /// Run an action. The host announces what changed, so success needs nothing here.
    pub fn run(self, action: impl Future<Output = host::Answer<()>> + 'static) {
        spawn_local(async move {
            if let Err(error) = action.await {
                self.refused.set(Some(error));
            }
        });
    }

    fn title(self) -> String {
        let named = |find: &dyn Fn(&MailAccount) -> Option<String>| {
            self.accounts
                .with(|accounts| accounts.iter().flatten().find_map(find))
                .unwrap_or_default()
        };
        if self.query.with(|query| !query.is_empty()) {
            return "Search".into();
        }
        match self.scope.get() {
            Scope::Inbox(_) => "Inbox".into(),
            Scope::Lane(lane) => sidebar::lane_name(lane).0.into(),
            Scope::Outbox => "Outbox".into(),
            Scope::Calendar => "Calendar".into(),
            Scope::Folder(id) => named(&|account| {
                let folder = account.folders.iter().find(|folder| folder.id == id)?;
                Some(folder.name.clone())
            }),
            Scope::Label(id) => named(&|account| {
                let label = account.labels.iter().find(|label| label.id == id)?;
                Some(label.name.clone())
            }),
        }
    }

    pub fn load_assistant(self) {
        let asked = self.asked.get_value() + 1;
        self.asked.set_value(asked);
        spawn_local(async move {
            // Why it does not work is told in its settings.
            let ready = host::assistant()
                .await
                .is_ok_and(|(assistant, key)| assistant.ready(key));
            if self.asked.get_value() == asked {
                self.assistant.set(ready);
            }
        });
    }

    /// The account a new message starts from: the one on screen, or the first.
    pub fn sender(self) -> Option<i64> {
        let accounts = self.accounts.get_untracked().unwrap_or_default();
        let shown = match self.scope.get_untracked() {
            Scope::Inbox(account) => account,
            Scope::Folder(id) => accounts
                .iter()
                .find(|account| account.folders.iter().any(|folder| folder.id == id))
                .map(|account| account.id),
            Scope::Label(id) => accounts
                .iter()
                .find(|account| account.labels.iter().any(|label| label.id == id))
                .map(|account| account.id),
            Scope::Lane(_) | Scope::Outbox | Scope::Calendar => None,
        };
        shown.or_else(|| accounts.first().map(|account| account.id))
    }

    /// Whose mail is shown.
    fn owner(self) -> String {
        let id = match self.scope.get() {
            Scope::Inbox(Some(id)) => id,
            _ => return "All accounts".into(),
        };
        self.accounts.with(|accounts| {
            let account = accounts.iter().flatten().find(|account| account.id == id);
            account.map(format::account_name).unwrap_or_default()
        })
    }
}

#[component]
pub fn App() -> impl IntoView {
    let theme = theme::follow();
    let mail = Mail::new();
    let connection = RwSignal::new(Connection::default());
    mail.watch_first_account();

    host::on("sync:progress", move |_: IgnoredAny| mail.refresh());
    host::on("mail:unsnoozed", move |_: IgnoredAny| mail.refresh());
    host::on("outbox:changed", move |_: IgnoredAny| mail.refresh());
    host::on("calendar:changed", move |()| mail.events.notify());
    host::on("app:unread", move |unread: AppUnread| {
        mail.app_unread.update(|all| {
            all.insert(unread.app_id, unread.count);
        });
    });
    host::on("sync:connection", move |state| connection.set(state));
    host::on("mail:flags", move |changed: FlagsChanged| {
        mail.news.update_value(|news| *news += 1);
        mail.rows.update(|rows| {
            if let Some(row) = rows.iter_mut().find(|row| row.id == changed.message_id) {
                row.seen = changed.flags.seen;
                row.flagged = changed.flags.flagged;
            }
        });
        mail.refresh();
    });
    host::on("mail:labels", move |changed: LabelsChanged| {
        mail.news.update_value(|news| *news += 1);
        mail.rows.update(|rows| {
            if let Some(row) = rows.iter_mut().find(|row| row.id == changed.message_id) {
                row.labels.clone_from(&changed.labels);
            }
        });
        mail.labelled.set(Some(changed));
        mail.refresh();
    });
    host::on("mail:removed", move |removed: Removed| {
        mail.news.update_value(|news| *news += 1);
        // Folders, labels and searches show snoozed mail too: there the row stays.
        let inbox = matches!(mail.scope.get_untracked(), Scope::Inbox(_));
        if removed.snoozed && !(inbox && mail.query.with_untracked(String::is_empty)) {
            return mail.refresh();
        }
        let open = mail.open.get_untracked() == Some(removed.message_id);
        let next = open.then(|| mail.after(removed.message_id)).flatten();
        mail.rows
            .update(|rows| rows.retain(|row| row.id != removed.message_id));
        mail.forget_gone();
        if open {
            mail.open.set(next);
            keys::keep_focus();
        }
        mail.refresh();
    });
    let network = |online| {
        spawn_local(async move {
            let _ = host::network_changed(online).await;
        });
    };
    // The window lives as long as the app, so nothing has to stop these.
    let _ = window_event_listener(ev::online, move |_| network(true));
    let _ = window_event_listener(ev::offline, move |_| network(false));
    host::on("mail:write", move |letter: Letter| {
        // Every window hears it; the one with the link has the focus.
        if document().has_focus().unwrap_or(true) {
            mail.compose(Draft {
                to: letter.to,
                cc: letter.cc,
                subject: letter.subject.unwrap_or_default(),
                ..Draft::new(mail.sender())
            });
        }
    });
    host::on("assistant:text", move |piece: AssistantText| {
        let text = mail.writing.with_value(|all| all.get(&piece.id).copied());
        if let Some(text) = text {
            text.try_update(|text| text.push_str(&piece.text));
        }
    });
    mail.load_assistant();
    mail.load_accounts();
    mail.load_signatures();
    mail.load_templates();
    mail.load_rules();
    mail.load_apps();
    let alone = host::lone_message();
    if alone.is_some() {
        mail.open.set(alone);
        // Closing the message closes its window.
        Effect::new(move |_| {
            if mail.open.get().is_none() {
                mail.run(host::close_window());
            }
        });
    } else {
        mail.load_rows();
        updates::follow(mail);
    }

    // A memo: a refresh of the accounts must not build the window again.
    let none = Memo::new(move |_| {
        mail.accounts
            .with(|accounts| accounts.as_ref().map(Vec::is_empty))
    });
    // A window has the attention for itself; the tip is there again when it closes.
    let touring = Memo::new(move |_| {
        mail.tour.get().is_some()
            && mail.window.get() == Window::Closed
            && mail.composing.with(Option::is_none)
    });
    let content = move || match alone.is_none().then(|| none.get()) {
        // It does not wait for the accounts: when they came, it would be built again, and mark its
        // message as read again.
        None => view! { <Alone mail /> }.into_any(),
        Some(None) => ().into_any(),
        Some(Some(true)) => view! { <Welcome mail theme /> }.into_any(),
        Some(Some(false)) => view! {
            <div class="inbox-shell">
                <UpdateBar mail />
                <Inbox mail />
                <Show when=move || touring.get()>
                    <Tour mail />
                </Show>
            </div>
        }
        .into_any(),
    };
    view! {
        {content}
        <AccountWindow mail connection theme />
        {alone.is_none().then(|| view! { <Questions mail /> })}
        {move || mail.composing.get().map(|draft| view! { <Composer mail draft /> })}
        {move || mail.leaving.get().map(|sent| view! { <UndoBar mail sent /> })}
        // It is always there: a screen reader reads what changes in it, not what comes with it.
        <div role="status">
            {move || mail.undo.get().map(|undo| view! { <UndoAction mail undo /> })}
        </div>
        {move || mail.menu.get().map(|menu| view! { <ContextMenu menu open=mail.menu /> })}
        <SyncStatus connection />
        <SyncProgress mail />
    }
}

#[component]
fn Inbox(mail: Mail) -> impl IntoView {
    let open = Memo::new(move |_| mail.open.get());
    let preview = Memo::new(move |_| mail.preview.get());
    let split = Signal::derive(move || open.get().is_some() || preview.get().is_some());
    let calendar = Memo::new(move |_| mail.scope.get() == Scope::Calendar);
    let field = NodeRef::<html::Input>::new();
    keys::listen(mail, field);
    view! {
        <div class="inbox-app">
            <button
                type="button"
                class="inbox-menu"
                aria-expanded=move || mail.places.get().to_string()
                on:click=move |_| mail.places.update(|open| *open = !*open)
            >
                <Glyph icon=Icon::Menu class="sidebar__icon" />
                "Menu"
            </button>
            <Sidebar mail />
            {move || match calendar.get() {
                true => view! { <CalendarPanel mail /> }.into_any(),
                false => view! { <Mails mail field split /> }.into_any(),
            }}
            {move || {
                let pane = match (preview.get(), open.get()) {
                    (Some(file), _) => view! { <Preview mail file /> }.into_any(),
                    (None, Some(message)) => view! { <Conversation mail message /> }.into_any(),
                    (None, None) => return None,
                };
                Some(view! {
                    <aside class="reading-pane">
                        // In a narrow window the message covers the list with its banner.
                        <div class="reading-pane__refused">
                            {move || mail.refused.get().map(|text| view! {
                                <Banner role="alert" text signal=mail.refused />
                            })}
                        </div>
                        {pane}
                    </aside>
                })
            }}
        </div>
    }
}

/// The list of mail with the search over it.
#[component]
fn Mails(mail: Mail, field: NodeRef<html::Input>, split: Signal<bool>) -> impl IntoView {
    let searching = Memo::new(move |_| mail.query.with(|query| !query.is_empty()));
    let files = Memo::new(move |_| mail.finding_files());
    let scheduled =
        Memo::new(move |_| mail.scope.get() == Scope::Outbox && mail.query.with(String::is_empty));
    let choosing =
        Memo::new(move |_| mail.sorting() && mail.selection.with(|chosen| !chosen.is_empty()));
    // Going to another list ends the search.
    Effect::watch(
        move || mail.scope.get(),
        move |_, _, _| {
            if let Some(field) = field.get_untracked() {
                field.set_value("");
            }
        },
        false,
    );
    view! {
        <main class="inbox-main" class=("inbox-main--split", split)>
            <header class="inbox-header">
                <h1 class="inbox-header__title">{move || mail.title()}</h1>
                // The field keeps its own text: writing it back would break an input method
                // in the middle of a word.
                <input
                    type="search"
                    class="inbox-search"
                    placeholder="Search mail…"
                    aria-label="Search mail"
                    node_ref=field
                    on:input:target=move |event| mail.search(&event.target().value())
                />
                <span class="inbox-header__scope">{move || mail.owner()}</span>
                <button
                    type="button"
                    class="inbox-header__compose"
                    on:click=move |_| mail.compose(Draft::new(mail.sender()))
                >
                    "New message"
                </button>
            </header>
            <Show when=move || searching.get()>
                <Filters mail />
            </Show>
            {move || {
                let ids = mail.snoozing.get();
                (!ids.is_empty()).then(|| view! {
                    <SnoozeBar mail ids leave=move |()| mail.snoozing.set(Vec::new()) />
                })
            }}
            <Show when=move || choosing.get()>
                <BulkBar mail />
            </Show>
            {move || mail.refused.get().map(|text| view! {
                <Banner role="alert" text signal=mail.refused />
            })}
            {move || {
                // An empty list shows the error in its own place.
                let listed = mail.rows.with(|rows| !rows.is_empty())
                    || mail.hits.with(|hits| !hits.is_empty())
                    || scheduled.get();
                let error = mail.error.get().filter(|_| listed)?;
                Some(view! { <Banner role="alert" text=error signal=mail.error /> })
            }}
            {move || mail.notice.get().map(|text| view! {
                <Banner role="status" text signal=mail.notice />
            })}
            <div class="msg-list-wrap">
                <Show
                    when=move || scheduled.get()
                    fallback=move || view! {
                        <Show
                            when=move || files.get()
                            fallback=move || view! { <MessageList mail /> }
                        >
                            <Files mail />
                        </Show>
                    }
                >
                    <Outbox mail />
                </Show>
            </div>
        </main>
    }
}

/// One message in a window of its own.
#[component]
fn Alone(mail: Mail) -> impl IntoView {
    view! {
        <main class="inbox-app">
            <div class="reading-pane">
                {move || mail.refused.get().map(|text| view! {
                    <Banner role="alert" text signal=mail.refused />
                })}
                {move || mail.open.get().map(|message| view! { <Conversation mail message /> })}
            </div>
        </main>
    }
}

#[component]
fn Banner(role: &'static str, text: String, signal: RwSignal<Option<String>>) -> impl IntoView {
    view! {
        <div class="msg-body__banner" role=role>
            <span>{text}</span>
            <IconButton tip="Close" icon=Icon::Close on:click=move |_| signal.set(None) />
        </div>
    }
}

#[component]
fn SyncStatus(connection: RwSignal<Connection>) -> impl IntoView {
    let state = move || match connection.with(|connection| connection.state) {
        ConnectionState::Idle => ("sync-status sync-status--idle", "Idle"),
        ConnectionState::Syncing => ("sync-status sync-status--syncing", "Syncing…"),
        ConnectionState::Error => ("sync-status sync-status--error", "Sync error"),
    };
    view! {
        <div
            class=move || state().0
            role="status"
            title=move || {
                connection.with(|connection| connection.detail.clone())
                    .unwrap_or_else(|| state().1.into())
            }
        >
            <span class="sync-status__dot" aria-hidden="true"></span>
            <span class="sync-status__label">{move || state().1}</span>
        </div>
    }
}
