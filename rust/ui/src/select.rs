//! Several messages at once: choosing them, and what can be done to them.

use crate::{
    app::{Mail, soon},
    format::{self, Local},
    host::{self, Scope},
    icons::{Glyph, Icon, IconButton},
};
use leptos::{html, prelude::*, task::spawn_local};
use nuvora_core::view::{FlagChanges, Lane, MailFolder, UNDO_MS};
use std::{
    collections::{BTreeSet, HashMap},
    sync::Arc,
    time::Duration,
};
use wasm_bindgen::JsCast;

/// Marks a message on its way to a folder, so that a folder ignores any other thing dropped.
pub const DRAGGED: &str = "application/x-nuvora-message";

#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct Selection {
    ids: BTreeSet<i64>,
    /// Where a range starts: the row chosen last without `Shift`.
    anchor: Option<i64>,
}

impl Selection {
    pub fn ids(&self) -> Vec<i64> {
        self.ids.iter().copied().collect()
    }

    pub fn is_empty(&self) -> bool {
        self.ids.is_empty()
    }

    pub fn contains(&self, id: i64) -> bool {
        self.ids.contains(&id)
    }

    fn toggle(&mut self, id: i64) {
        if !self.ids.remove(&id) {
            self.ids.insert(id);
        }
        self.anchor = Some(id);
    }

    /// Add every row between the anchor and `id`, in the order on screen.
    fn extend(&mut self, id: i64, shown: &[i64]) {
        let place = |id| shown.iter().position(|shown| *shown == id);
        match (self.anchor.and_then(place), place(id)) {
            (Some(from), Some(to)) => self.ids.extend(&shown[from.min(to)..=from.max(to)]),
            _ => {
                self.ids.insert(id);
                self.anchor = Some(id);
            }
        }
    }

    /// Forget rows that are not in the list any more. `true` when there were any.
    pub fn retain(&mut self, shown: impl Fn(i64) -> bool) -> bool {
        let before = self.ids.len();
        self.ids.retain(|id| shown(*id));
        self.anchor = self.anchor.filter(|id| shown(*id));
        self.ids.len() != before
    }

    /// What an action on the row `id` is about: the whole selection when the row is in it.
    fn targets(&self, id: i64) -> Vec<i64> {
        match self.contains(id) {
            true => self.ids(),
            false => vec![id],
        }
    }
}

/// What can be done to a message from the list.
#[derive(Clone, Copy)]
pub enum Action {
    Flags(FlagChanges),
    /// `archive` or `trash`.
    Move(&'static str),
    Folder(i64),
    /// Until a moment, or not any more.
    Snooze(Option<i64>),
}

/// The way back for one message.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Back {
    /// To the folder it came from.
    Move(i64, i64),
    /// To the time it was put off to before, if any.
    Snooze(i64, Option<i64>),
}

/// An action that can still be taken back.
#[derive(Clone, Debug, PartialEq)]
pub struct Undo {
    label: String,
    until: i64,
    steps: Vec<Back>,
}

/// What the bar says about an action on messages with these subjects.
fn done(action: Action, count: usize, subject: &str) -> String {
    let done = match action {
        Action::Move("archive") => "Archived",
        Action::Move(_) => "Deleted",
        Action::Snooze(_) => "Snoozed",
        Action::Folder(_) | Action::Flags(_) => "Moved",
    };
    match count {
        1 => format!("{done}: “{subject}”"),
        many => format!("{done} {many} messages"),
    }
}

pub const READ: Action = Action::Flags(FlagChanges {
    seen: Some(true),
    flagged: None,
});
pub const UNREAD: Action = Action::Flags(FlagChanges {
    seen: Some(false),
    flagged: None,
});

impl Mail {
    pub fn choose(self, id: i64, range: bool) {
        let shown = self
            .rows
            .with_untracked(|rows| rows.iter().map(|row| row.id).collect::<Vec<_>>());
        self.selection.update(|selection| match range {
            true => {
                // A range also starts at the open message.
                selection.anchor = selection.anchor.or(self.open.get_untracked());
                selection.extend(id, &shown);
            }
            false => selection.toggle(id),
        });
    }

    /// Every message of the list, also those that are not on screen.
    pub fn choose_all(self) {
        let scope = self.scope.get_untracked();
        spawn_local(async move {
            self.whole_list().await;
            if self.scope.get_untracked() != scope {
                return;
            }
            let ids = self
                .rows
                .with_untracked(|rows| rows.iter().map(|row| row.id).collect());
            self.selection.update(|selection| selection.ids = ids);
        });
    }

    pub fn targets(self, id: i64) -> Vec<i64> {
        self.selection.with_untracked(|chosen| chosen.targets(id))
    }

    /// Do it to every message. One refusal does not stop the others.
    pub fn apply(self, action: Action, ids: Vec<i64>) {
        // Each message waits from its own move on, so the first one sets the time.
        // ponytail: a very long selection uses some of the time up before the bar is there.
        let until = js_sys::Date::now() as i64 + UNDO_MS;
        // The rows are gone afterwards.
        let known: HashMap<_, _> = self.rows.with_untracked(|rows| {
            let chosen = rows.iter().filter(|row| ids.contains(&row.id));
            chosen
                .map(|row| (row.id, (format::subject(&row.subject), row.snooze_until)))
                .collect()
        });
        self.run(async move {
            let (all, mut refused, mut reason) = (ids.len(), 0, String::new());
            let mut steps = Vec::new();
            let mut subject = String::new();
            for id in ids {
                let (title, before) = known.get(&id).cloned().unwrap_or_default();
                let answer = match action {
                    Action::Flags(changes) => host::set_flags(id, changes).await.map(|()| None),
                    Action::Move(target) => host::move_to(id, target)
                        .await
                        .map(|from| from.map(|from| Back::Move(id, from))),
                    Action::Folder(folder) => host::move_to_folder(id, folder)
                        .await
                        .map(|from| from.map(|from| Back::Move(id, from))),
                    Action::Snooze(at) => host::snooze(id, at)
                        .await
                        .map(|()| at.map(|_| Back::Snooze(id, before))),
                };
                match answer {
                    Ok(None) => {}
                    Ok(Some(back)) => {
                        steps.push(back);
                        subject = title;
                    }
                    Err(error) => {
                        refused += 1;
                        reason = error;
                    }
                }
            }
            if !steps.is_empty() {
                let label = done(action, steps.len(), &subject);
                self.undo.set(Some(Undo {
                    label,
                    until,
                    steps,
                }));
            }
            match refused {
                0 => Ok(()),
                _ if all == 1 => Err(reason),
                _ => Err(format!("{refused} of {all} messages: {reason}")),
            }
        });
    }

    /// Undo the last move or snooze.
    pub fn take_action_back(self) {
        let Some(undo) = self.undo.get_untracked() else {
            return;
        };
        self.undo.set(None);
        self.run(async move {
            let mut answer = Ok(());
            for step in undo.steps {
                let back = match step {
                    Back::Move(id, from) => host::undo_move(id, from).await,
                    Back::Snooze(id, before) => host::snooze(id, before).await,
                };
                answer = answer.and(back);
            }
            answer
        });
    }

    /// When a message may come back. `pick` lets a person choose another time.
    pub fn snooze_choices(
        self,
        prefix: &str,
        ids: Vec<i64>,
        pick: impl Fn() + Send + Sync + 'static,
    ) -> Vec<Choice> {
        let until = |name: String, at| {
            let ids = ids.clone();
            Choice::new(name, move || self.apply(Action::Snooze(at), ids.clone()))
        };
        if self.scope.get_untracked() == Scope::Lane(Lane::Snoozed) {
            return vec![until("Show again now".into(), None)];
        }
        let times = format::snooze_times(js_sys::Date::now() as i64).into_iter();
        let mut choices: Vec<_> = times
            .map(|(name, at)| until(format!("{prefix}{name}"), Some(at)))
            .collect();
        let own = match prefix {
            "" => "Pick a time…".into(),
            prefix => format!("{prefix}pick a time…"),
        };
        choices.push(Choice::new(own, pick));
        choices
    }

    /// Where messages of the account can go. The folder on screen is not one of the places.
    pub fn move_choices(self, account: i64, ids: Vec<i64>) -> Vec<Choice> {
        let here = self.scope.get_untracked();
        let mut folders = untrack(move || self.folders(account));
        folders.retain(|folder| here != Scope::Folder(folder.id));
        let folders = folders.into_iter();
        folders
            .map(|folder| {
                let ids = ids.clone();
                Choice::new(folder.name, move || {
                    self.apply(Action::Folder(folder.id), ids.clone());
                })
            })
            .collect()
    }

    fn folders(self, account: i64) -> Vec<MailFolder> {
        self.accounts.with(|accounts| {
            let mut accounts = accounts.iter().flatten();
            let account = accounts.find(|known| known.id == account);
            account
                .map(|account| account.folders.clone())
                .unwrap_or_default()
        })
    }
}

/// After a bar is gone with the button that had the focus.
fn focus_list() {
    soon(|| {
        let page = document();
        if page.active_element() == page.body().map(Into::into) {
            focus(page.query_selector(".msg-list").ok().flatten());
        }
    });
}

/// Says what was done, and offers the way back.
#[component]
pub fn UndoAction(mail: Mail, undo: Undo) -> impl IntoView {
    let left = undo.until - js_sys::Date::now() as i64;
    let timer = set_timeout_with_handle(
        move || mail.undo.set(None),
        Duration::from_millis(left.max(0) as u64),
    );
    on_cleanup(move || {
        if let Ok(timer) = timer {
            timer.clear();
        }
        focus_list();
    });
    view! {
        <div class="undo-bar">
            <span class="undo-bar__label">{undo.label}</span>
            <button
                type="button"
                class="undo-bar__btn"
                title="Undo (Ctrl+Z)"
                on:click=move |_| mail.take_action_back()
            >
                "Undo"
            </button>
        </div>
    }
}

/// The time to come back, when none of the offered ones fits.
#[component]
pub fn SnoozeBar(mail: Mail, ids: Vec<i64>, #[prop(into)] leave: Callback<()>) -> impl IntoView {
    const HOUR: i64 = 3_600_000;
    let field = NodeRef::<html::Input>::new();
    field.on_load(|field| soon(move || focus(Some(field.into()))));
    on_cleanup(focus_list);
    let now = js_sys::Date::now() as i64;
    let label = match ids.len() {
        1 => "Snooze until".to_owned(),
        many => format!("Snooze {many} messages until"),
    };
    let close = move || leave.run(());
    view! {
        <form
            class="inbox-snoozebar"
            on:submit=move |event| {
                event.prevent_default();
                let value = field.get_untracked().map(|field| field.value());
                // The host refuses a moment that has passed while the bar was open.
                if let Some(at) = value.and_then(|value| format::from_local_input(&value)) {
                    mail.apply(Action::Snooze(Some(at)), ids.clone());
                    close();
                }
            }
            on:keydown=move |event| {
                if event.key() == "Escape" {
                    event.prevent_default();
                    close();
                }
            }
        >
            <label class="inbox-snoozebar__label">
                {label}
                <input
                    type="datetime-local"
                    required
                    min=format::local_input(Local::at(now))
                    value=format::local_input(Local::at(now + HOUR))
                    node_ref=field
                />
            </label>
            <button type="submit" class="inbox-bulkbar__btn">
                "Snooze"
            </button>
            <button type="button" class="inbox-bulkbar__clear" on:click=move |_| close()>
                "Cancel"
            </button>
        </form>
    }
}

/// "Remind me if there is no reply": a button with the times, then the time that was chosen.
#[component]
pub fn Reminder(
    #[prop(into)] at: Signal<Option<i64>>,
    #[prop(into)] choose: Callback<Option<i64>>,
    /// What the button says while no time is chosen.
    #[prop(default = "Remind me")]
    name: &'static str,
    #[prop(into, default = Signal::stored(false))] disabled: Signal<bool>,
) -> impl IntoView {
    const HOUR: i64 = 3_600_000;
    let now = || js_sys::Date::now() as i64;
    let time = move |at| format::day_and_hour(Local::at(at), Local::at(now()));
    let menu = RwSignal::new(None::<Menu>);
    let picking = RwSignal::new(false);
    let field = NodeRef::<html::Input>::new();
    field.on_load(|field| soon(move || focus(Some(field.into()))));
    let open = move |event: web_sys::MouseEvent| {
        let times = format::reminder_times(now()).into_iter();
        let mut choices: Vec<_> = times
            .map(|(name, at)| Choice::new(name, move || choose.run(Some(at))).with(time(at)))
            .collect();
        choices.push(Choice::new("Pick a time…", move || picking.set(true)));
        let below = Menu::below(&event, choices);
        menu.set(below.map(|menu| menu.headed("If there is no reply")));
    };
    let set = move || {
        let value = field.get_untracked().map(|field| field.value());
        let at = value.and_then(|value| format::from_local_input(&value));
        if let Some(at) = at.filter(|at| *at > now()) {
            picking.set(false);
            choose.run(Some(at));
        }
    };
    let chosen = move |at| {
        view! {
            <span class="remind remind--on">
                <Glyph icon=Icon::Bell size=13 />
                {format!("If no reply: {}", time(at))}
                <button
                    type="button"
                    class="remind__x"
                    aria-label="Remove the reminder"
                    disabled=disabled
                    on:click=move |_| choose.run(None)
                >
                    <Glyph icon=Icon::Close size=12 />
                </button>
            </span>
        }
    };
    view! {
        {move || match (at.get(), picking.get()) {
            (_, true) => view! {
                <span
                    class="compose__schedule"
                    on:keydown=move |event| {
                        // Not a key for the form around it.
                        match event.key().as_str() {
                            "Enter" => set(),
                            "Escape" => picking.set(false),
                            _ => return,
                        }
                        event.prevent_default();
                        event.stop_propagation();
                    }
                >
                    <input
                        type="datetime-local"
                        aria-label="Remind me if there is no reply until"
                        min=format::local_input(Local::at(now()))
                        value=format::local_input(Local::at(now() + 24 * HOUR))
                        node_ref=field
                    />
                    <button type="button" class="remind" on:click=move |_| set()>"Set"</button>
                    <button type="button" class="remind" on:click=move |_| picking.set(false)>
                        "Cancel"
                    </button>
                </span>
            }
            .into_any(),
            (Some(at), false) => chosen(at).into_any(),
            (None, false) => view! {
                <button
                    type="button"
                    class="remind"
                    aria-haspopup="menu"
                    disabled=disabled
                    on:click=open
                >
                    {(name == "Remind me").then(|| view! { <Glyph icon=Icon::Bell size=13 /> })}
                    {name}
                </button>
            }
            .into_any(),
        }}
        {move || menu.get().map(|shown| view! { <ContextMenu menu=shown open=menu /> })}
    }
}

/// The bar over the list, while something is chosen.
#[component]
pub fn BulkBar(mail: Mail) -> impl IntoView {
    let count = Memo::new(move |_| mail.selection.with(|selection| selection.ids.len()));
    // The account of all chosen messages, when it is one.
    let account = Memo::new(move |_| {
        mail.selection.with(|selection| {
            mail.rows.with(|rows| {
                let mut chosen = rows.iter().filter(|row| selection.contains(row.id));
                let account = chosen.next()?.account_id;
                chosen
                    .all(|row| row.account_id == account)
                    .then_some(account)
            })
        })
    });
    let apply = move |action| {
        let ids = mail.selection.with_untracked(|chosen| chosen.ids.clone());
        mail.apply(action, ids.into_iter().collect());
    };
    on_cleanup(focus_list);
    view! {
        <div class="inbox-bulkbar" role="toolbar" aria-label="Bulk actions">
            <span class="inbox-bulkbar__count" role="status">
                {move || format!("{} selected", count.get())}
            </span>
            <IconButton tip="Mark read" icon=Icon::MailOpen on:click=move |_| apply(READ) />
            <IconButton tip="Mark unread" icon=Icon::Mail on:click=move |_| apply(UNREAD) />
            <IconButton
                tip="Archive"
                icon=Icon::Inbox
                on:click=move |_| apply(Action::Move("archive"))
            />
            <IconButton
                tip="Delete"
                icon=Icon::Trash
                class="icon-btn icon-btn--danger"
                on:click=move |_| apply(Action::Move("trash"))
            />
            {move || account.get().map(|account| view! {
                <IconButton
                    tip="Move to folder"
                    icon=Icon::Folder
                    attr:aria-haspopup="menu"
                    on:click=move |event| {
                        let ids = mail.selection.with_untracked(Selection::ids);
                        mail.menu.set(Menu::below(&event, mail.move_choices(account, ids)));
                    }
                />
            })}
            <IconButton
                tip="Clear"
                icon=Icon::Close
                class="icon-btn inbox-bulkbar__clear"
                on:click=move |_| mail.selection.set(Selection::default())
            />
        </div>
    }
}

/// One line of a menu. It outlives the row that opened it.
#[derive(Clone)]
pub struct Choice {
    label: String,
    /// What stands at the end of the line: when that is.
    aside: String,
    /// The class of a line that looks different.
    look: &'static str,
    /// A thing that is on or off, with the style of its dot. The menu stays open for the next one.
    mark: Option<(String, Signal<bool>)>,
    run: Arc<dyn Fn() + Send + Sync>,
}

impl Choice {
    pub fn new(label: impl Into<String>, run: impl Fn() + Send + Sync + 'static) -> Self {
        Self {
            label: label.into(),
            aside: String::new(),
            look: "",
            mark: None,
            run: Arc::new(run),
        }
    }

    pub fn marked(self, dot: String, on: Signal<bool>) -> Self {
        Self {
            mark: Some((dot, on)),
            ..self
        }
    }

    pub fn with(self, aside: String) -> Self {
        Self { aside, ..self }
    }

    pub fn danger(self) -> Self {
        Self {
            look: "inbox-ctxmenu__item--danger",
            ..self
        }
    }

    /// Not one of the things to choose from, but a way to somewhere else.
    pub fn apart(self) -> Self {
        Self {
            look: "inbox-ctxmenu__item--apart",
            ..self
        }
    }
}

/// A menu at a point of the window.
#[derive(Clone)]
pub struct Menu {
    x: i32,
    y: i32,
    width: i32,
    choices: Vec<Choice>,
    /// What the lines are about.
    head: &'static str,
}

/// The height of a line.
const LINE: i32 = 32;

impl Menu {
    /// In place of the browser's own menu. The menu key sends the same event as the mouse.
    pub fn at(event: &web_sys::MouseEvent, choices: Vec<Choice>) -> Self {
        event.prevent_default();
        Self {
            x: event.client_x(),
            y: event.client_y(),
            width: 240,
            choices,
            head: "",
        }
    }

    /// Under a button, from its right edge to the left. The edge of the window moves it.
    pub fn below(event: &web_sys::MouseEvent, choices: Vec<Choice>) -> Option<Self> {
        let button = event
            .current_target()?
            .dyn_into::<web_sys::Element>()
            .ok()?;
        let (place, width) = (button.get_bounding_client_rect(), 240);
        Some(Self {
            x: place.right() as i32 - width,
            y: place.bottom() as i32 + 4,
            width,
            choices,
            head: "",
        })
    }

    pub fn headed(self, head: &'static str) -> Self {
        Self { head, ..self }
    }

    /// Over an element and as wide as it is.
    pub fn above(element: &web_sys::Element, choices: Vec<Choice>) -> Self {
        let place = element.get_bounding_client_rect();
        Self {
            x: place.left() as i32,
            y: place.top() as i32 - height(&choices),
            width: place.width() as i32,
            choices,
            head: "",
        }
    }
}

fn height(choices: &[Choice]) -> i32 {
    LINE * i32::try_from(choices.len()).unwrap_or(0) + 8
}

/// A native popover: `Escape` and a click elsewhere close it, and the focus goes back.
#[component]
pub fn ContextMenu(menu: Menu, open: RwSignal<Option<Menu>>) -> impl IntoView {
    let popover = NodeRef::<html::Div>::new();
    popover.on_load(|popover| {
        soon(move || {
            let _ = popover.show_popover();
            focus(popover.first_element_child());
        });
    });
    let edge = |size: Result<wasm_bindgen::JsValue, _>| {
        size.ok().and_then(|size| size.as_f64()).unwrap_or(0.0) as i32
    };
    let width = menu.width;
    let left = menu.x.min(edge(window().inner_width()) - width).max(0);
    let head = if menu.head.is_empty() { 0 } else { LINE };
    let top = edge(window().inner_height()) - height(&menu.choices) - head;
    let top = menu.y.min(top).max(0);
    let close = move || {
        if let Some(popover) = popover.get_untracked() {
            let _ = popover.hide_popover();
        }
    };
    view! {
        <div
            class="inbox-ctxmenu"
            role="menu"
            // The style sheet draws it: only the lines are children, for the arrow keys.
            aria-label=(head > 0).then_some(menu.head)
            data-head=(head > 0).then_some(menu.head)
            popover="auto"
            style=format!("inset: auto; left: {left}px; top: {top}px; width: {width}px")
            node_ref=popover
            on:toggle=move |_| {
                let gone = popover.get_untracked().is_some_and(|popover| {
                    popover.is_connected() && !popover.matches(":popover-open").unwrap_or(true)
                });
                if gone {
                    open.set(None);
                }
            }
            on:keydown=move |event| {
                let Some(popover) = popover.get_untracked() else { return };
                let now = document().active_element();
                let next = match event.key().as_str() {
                    "ArrowDown" => now
                        .and_then(|now| now.next_element_sibling())
                        .or_else(|| popover.first_element_child()),
                    "ArrowUp" => now
                        .and_then(|now| now.previous_element_sibling())
                        .or_else(|| popover.last_element_child()),
                    "Home" => popover.first_element_child(),
                    "End" => popover.last_element_child(),
                    "Tab" => {
                        event.prevent_default();
                        return close();
                    }
                    _ => return,
                };
                event.prevent_default();
                focus(next);
            }
        >
            {menu
                .choices
                .into_iter()
                .map(|choice| {
                    let on = choice.mark.as_ref().map(|(_, on)| *on);
                    let role = if on.is_some() { "menuitemcheckbox" } else { "menuitem" };
                    view! {
                        <button
                            type="button"
                            role=role
                            aria-checked=move || on.map(|on| on.get().to_string())
                            tabindex="-1"
                            class=format!("inbox-ctxmenu__item {}", choice.look)
                            on:click=move |_| {
                                if on.is_none() {
                                    close();
                                }
                                (choice.run)();
                            }
                        >
                            {choice.mark.map(|(dot, on)| view! {
                                <span class="inbox-ctxmenu__dot" style=dot></span>
                                <Show when=move || on.get()>
                                    <Glyph icon=Icon::Check size=14 class="inbox-ctxmenu__check" />
                                </Show>
                            })}
                            {choice.label}
                            {(!choice.aside.is_empty()).then(|| view! {
                                <span class="inbox-ctxmenu__aside">{choice.aside}</span>
                            })}
                        </button>
                    }
                })
                .collect_view()}
        </div>
    }
}

fn focus(element: Option<web_sys::Element>) {
    if let Some(element) = element {
        let _ = element.unchecked_into::<web_sys::HtmlElement>().focus();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_range_follows_the_order_on_screen_and_keeps_its_start() {
        let shown = [50, 40, 30, 20, 10];
        let mut selection = Selection::default();
        selection.extend(40, &shown);
        assert_eq!(selection.ids(), [40]);
        selection.extend(20, &shown);
        assert_eq!(selection.ids(), [20, 30, 40]);
        selection.extend(50, &shown);
        assert_eq!(selection.ids(), [20, 30, 40, 50]);
        selection.toggle(30);
        assert_eq!(selection.ids(), [20, 40, 50]);
    }

    #[test]
    fn the_bar_names_the_message_or_counts_them() {
        let label = |action, count| done(action, count, "Design review");
        assert_eq!(
            label(Action::Move("archive"), 1),
            "Archived: “Design review”"
        );
        assert_eq!(label(Action::Move("trash"), 3), "Deleted 3 messages");
        assert_eq!(label(Action::Snooze(Some(1)), 2), "Snoozed 2 messages");
    }

    #[test]
    fn an_action_never_reaches_a_message_that_left_the_list() {
        let mut selection = Selection::default();
        selection.toggle(1);
        selection.toggle(2);
        assert!(selection.retain(|id| id != 2));
        assert!(!selection.retain(|_| true));
        assert_eq!(selection.targets(1), [1]);
        assert_eq!(selection.targets(2), [2]);
        // The start of the range left too, so the next one starts anew.
        selection.extend(3, &[1, 3]);
        assert_eq!(selection.ids(), [1, 3]);
        assert_eq!(selection.targets(3), [1, 3]);
    }
}
