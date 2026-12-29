//! The message list. Only the rows on screen exist, so its cost does not grow with the mail.

use crate::{
    app::{Load, Mail, soon},
    format::{self, Local},
    host::{self, Scope},
    icons::{Glyph, Icon},
    select::{Action, Choice, DRAGGED, Menu, READ, UNREAD},
    sidebar::lane_name,
};
use leptos::{ev, html, prelude::*};
use nuvora_core::view::{FlagChanges, InboxRow, Lane};

pub const ROW_HEIGHT: usize = 72;
/// Rows kept ready above and below, so a fast scroll does not show a gap.
const SPARE: usize = 6;
/// How far from the end of the rows the next ones are asked for.
const AHEAD: usize = 100;

/// What an empty list says, and what a person should know about it.
fn empty(scope: Scope) -> (Icon, &'static str, Option<&'static str>) {
    const COMES: Option<&str> = Some("New mail appears here by itself.");
    const KEYWORDS: Option<&str> =
        Some("Matched by English keywords in the subject and sender, on this machine only.");
    let lane = match scope {
        Scope::Inbox(_) => Lane::Inbox,
        Scope::Lane(lane) => lane,
        _ => return (Icon::Folder, "No messages here.", None),
    };
    let (line, detail) = match lane {
        Lane::Inbox => ("The inbox is empty.", COMES),
        Lane::Today => ("Nothing has arrived today.", COMES),
        Lane::Waiting => ("Nothing is waiting on a reply.", None),
        Lane::Sent => ("Nothing sent yet.", None),
        Lane::Drafts => ("No drafts saved.", None),
        Lane::Snoozed => (
            "Nothing is snoozed.",
            Some("A snoozed message waits here until its time comes."),
        ),
        Lane::Mentions => ("No mail addressed directly to you.", None),
        Lane::Attachments => ("No mail with attachments.", None),
        Lane::Newsletters => ("No newsletters yet.", None),
        Lane::Purchases => ("No orders or receipts found.", KEYWORDS),
        Lane::Travel => ("No trips or bookings found.", KEYWORDS),
    };
    (lane_name(lane).1, line, detail)
}

/// The rows to render: `first..last`.
fn window_of(top: usize, height: usize, total: usize) -> (usize, usize) {
    let first = (top / ROW_HEIGHT).saturating_sub(SPARE);
    let last = (top + height).div_ceil(ROW_HEIGHT) + SPARE;
    (first.min(total), last.min(total))
}

#[component]
pub fn MessageList(mail: Mail) -> impl IntoView {
    let filled = Memo::new(move |_| mail.rows.with(|rows| !rows.is_empty()));
    view! {
        <Show when=move || filled.get() fallback=move || view! { <Nothing mail /> }>
            <Rows mail />
        </Show>
    }
}

#[component]
pub fn Nothing(mail: Mail) -> impl IntoView {
    move || {
        if mail.load.get() == Load::Loading {
            return view! {
                <div class="inbox-state" role="status">
                    <span class="inbox-state__spinner" aria-hidden="true"></span>
                    <span>"Loading messages…"</span>
                </div>
            }
            .into_any();
        }
        if let Some(error) = mail.error.get() {
            return view! {
                <div class="inbox-state" role="alert">
                    <span>"Couldn’t load messages."</span>
                    <span class="inbox-state__detail">{error}</span>
                    <button
                        type="button"
                        class="inbox-state__retry"
                        on:click=move |_| {
                            mail.load.set(Load::Loading);
                            mail.load_rows();
                        }
                    >
                        "Try again"
                    </button>
                </div>
            }
            .into_any();
        }
        let (icon, line, detail) = match mail.query.with(String::is_empty) {
            true => empty(mail.scope.get()),
            false => (Icon::Mail, "No results.", None),
        };
        view! {
            <div class="inbox-state">
                <span class="inbox-state__mark">
                    <Glyph icon size=26 />
                </span>
                <span class="inbox-state__line">{line}</span>
                {detail.map(|detail| view! { <span class="inbox-state__detail">{detail}</span> })}
            </div>
        }
        .into_any()
    }
}

#[component]
fn Rows(mail: Mail) -> impl IntoView {
    let list = NodeRef::<html::Div>::new();
    let (top, height) = (RwSignal::new(0_usize), RwSignal::new(0_usize));
    let measure = move || {
        if let Some(list) = list.get_untracked() {
            top.set(usize::try_from(list.scroll_top()).unwrap_or(0));
            height.set(usize::try_from(list.client_height()).unwrap_or(0));
        }
    };
    // The size is known only once the element is on the page.
    list.on_load(move |_| soon(measure));
    let resized = window_event_listener(ev::resize, move |_| measure());
    on_cleanup(move || resized.remove());
    // Another list starts at its top.
    Effect::watch(
        move || (mail.scope.get(), mail.query.get()),
        move |_, _, _| {
            if let Some(list) = list.get_untracked() {
                list.set_scroll_top(0);
            }
        },
        false,
    );

    // Keep the open message in view when the keyboard goes through the list.
    Effect::new(move |_| {
        let (Some(open), Some(list)) = (mail.open.get(), list.get_untracked()) else {
            return;
        };
        let place = |rows: &Vec<InboxRow>| rows.iter().position(|row| row.id == open);
        if let Some(at) = mail.rows.with_untracked(place) {
            let (row, view) = (at * ROW_HEIGHT, list.client_height());
            let row = i32::try_from(row).unwrap_or(i32::MAX);
            let last = row + ROW_HEIGHT as i32 - view;
            let now = list.scroll_top();
            // Upside down when the list is lower than a row; then its start wins.
            let wanted = now.max(last).min(row);
            if wanted != now {
                list.set_scroll_top(wanted);
            }
        }
    });

    let total = Memo::new(move |_| mail.rows.with(Vec::len));
    let shown = Memo::new(move |_| window_of(top.get(), height.get(), total.get()));
    // The next rows are asked for before the last one is on screen.
    Effect::new(move |asked: Option<usize>| {
        let (total, last) = (total.get(), shown.get().1);
        if last + AHEAD > total && asked != Some(total) && mail.has_more() {
            mail.load_more();
            return total;
        }
        asked.unwrap_or(0)
    });
    let visible = move || {
        let (first, last) = shown.get();
        mail.rows.with(|rows| {
            let ids = rows.iter().map(|row| row.id).enumerate();
            ids.skip(first).take(last - first).collect::<Vec<_>>()
        })
    };
    // `Tab` stops once in the list: at the row that had the focus, else at the open message, and
    // at the first row on screen when neither is there.
    let focused = RwSignal::new(None::<i64>);
    let stop = Memo::new(move |_| {
        let (first, last) = shown.get();
        let (focused, open) = (focused.get(), mail.open.get());
        mail.rows.with(|rows| {
            let near = rows.get(first..last).unwrap_or_default();
            let here = |id: &i64| near.iter().any(|row| row.id == *id);
            let top = || rows.get(top.get().div_ceil(ROW_HEIGHT)).map(|row| row.id);
            focused.filter(here).or(open.filter(here)).or_else(top)
        })
    });
    view! {
        <div
            class="msg-list"
            role="list"
            aria-label="Messages"
            tabindex="-1"
            style="height: 100%; overflow-y: auto"
            node_ref=list
            on:scroll=move |_| measure()
        >
            <div style=move || {
                format!("position: relative; height: {}px", total.get() * ROW_HEIGHT)
            }>
                <For each=visible key=|(index, id)| (*index, *id) let:entry>
                    <Row mail index=entry.0 id=entry.1 total stop focused />
                </For>
            </div>
        </div>
    }
}

#[component]
fn Row(
    mail: Mail,
    index: usize,
    id: i64,
    total: Memo<usize>,
    stop: Memo<Option<i64>>,
    focused: RwSignal<Option<i64>>,
) -> impl IntoView {
    let tab = move || if stop.get() == Some(id) { "0" } else { "-1" };
    // Only this row runs again when its message changes. While the list is being replaced the
    // place may hold another message for a moment; the row keeps its own until it is gone.
    let row = Memo::new(move |previous: Option<&Option<InboxRow>>| {
        let current = mail.rows.with(|rows| rows.get(index).cloned());
        let current = current.filter(|row| row.id == id);
        current.or_else(|| previous.cloned().flatten())
    });
    let get = move |read: fn(&InboxRow) -> String| {
        move || row.with(|row| row.as_ref().map(read).unwrap_or_default())
    };
    let is = move |read: fn(&InboxRow) -> bool| {
        Memo::new(move |_| row.with(|row| row.as_ref().is_some_and(read)))
    };
    let (seen, flagged) = (is(|row| row.seen), is(|row| row.flagged));
    let attached = is(|row| row.has_attachments);
    let selected = Memo::new(move |_| mail.open.get() == Some(id));
    let colour = move || {
        let account = row.with(|row| row.as_ref().map_or(0, |row| row.account_id));
        format::account_colour(account)
    };
    let time = move || {
        let now = Local::at(mail.now.get());
        row.with(|row| {
            let row = row.as_ref()?;
            Some(match (row.snooze_until, row.date) {
                (Some(until), _) => format::future_time(Local::at(until), now),
                (None, Some(date)) => format::message_time(Local::at(date), now),
                (None, None) => String::new(),
            })
        })
    };
    let snoozed = is(|row| row.snooze_until.is_some());
    let unanswered = Memo::new(move |_| {
        let at = row.with(|row| row.as_ref().and_then(|row| row.remind_at));
        at.is_some_and(|at| at <= mail.now.get())
    });
    // Unread and starred are only colours on screen, so the name says them.
    let name = move || {
        let mut parts = Vec::new();
        if !seen.get() {
            parts.push("Unread".to_owned());
        }
        if flagged.get() {
            parts.push("Starred".to_owned());
        }
        parts.extend([
            get(format::correspondent)(),
            get(|row| format::subject(&row.subject))(),
        ]);
        parts.extend(time());
        if unanswered.get() {
            parts.push("No reply yet".to_owned());
        }
        parts.join(", ")
    };
    let labels = move || {
        let labels = row.with(|row| row.as_ref().map(|row| row.labels.clone()));
        labels.filter(|labels| !labels.is_empty()).map(|labels| {
            view! { <span class="msg-row__labels"><Chips labels /></span> }
        })
    };
    let snippet = move || {
        let (snippet, found) = row.with(|row| {
            let row = row.as_ref();
            row.map(|row| (row.snippet.clone(), row.highlight.clone()))
        })?;
        let text = match found {
            Some(found) => view! { <Found text=found /> }.into_any(),
            None => snippet?.into_any(),
        };
        Some(view! { <span class="msg-row__snippet">{text}</span> })
    };
    let sorting = Memo::new(move |_| mail.sorting());
    let chosen = Memo::new(move |_| mail.selection.with(|chosen| chosen.contains(id)));
    let menu = move |event: web_sys::MouseEvent| {
        let choice =
            |label: &str, action| Choice::new(label, move || mail.apply(action, mail.targets(id)));
        let star = Action::Flags(FlagChanges {
            flagged: Some(!flagged.get_untracked()),
            ..FlagChanges::default()
        });
        let mut choices = vec![
            match seen.get_untracked() {
                true => choice("Mark as unread", UNREAD),
                false => choice("Mark as read", READ),
            },
            choice(
                if flagged.get_untracked() {
                    "Remove star"
                } else {
                    "Star"
                },
                star,
            ),
            choice("Archive", Action::Move("archive")),
        ];
        choices.extend(mail.snooze_choices("Snooze: ", mail.targets(id), move || {
            mail.snoozing.set(mail.targets(id));
        }));
        let sender = row.with_untracked(|row| row.as_ref()?.from_address.clone());
        let own = mail.accounts.with_untracked(|accounts| {
            let mut accounts = accounts.iter().flatten();
            accounts.any(|account| Some(&account.email) == sender.as_ref())
        });
        if let Some(sender) = sender.filter(|_| !own) {
            choices.push(match mail.blocked(&sender) {
                true => Choice::new("Unblock sender", move || mail.unblock(sender.clone())),
                false => {
                    Choice::new("Block sender", move || mail.block(id, sender.clone())).danger()
                }
            });
        }
        choices.push(choice("Delete", Action::Move("trash")).danger());
        mail.menu.set(Some(Menu::at(&event, choices)));
    };
    let flag = move |changes| mail.run(host::set_flags(id, changes));
    let star = move || if flagged.get() { "Remove star" } else { "Star" };
    let read = move || {
        if seen.get() {
            "Mark as unread"
        } else {
            "Mark as read"
        }
    };
    view! {
        <div
            class="msg-row"
            class=("msg-row--unread", move || !seen.get())
            class=("msg-row--selected", selected)
            class=("msg-row--checked", chosen)
            style=format!(
                "top: {}px; height: {}px",
                index * ROW_HEIGHT + 1,
                ROW_HEIGHT - 2,
            )
            role="listitem"
            aria-label=name
            aria-posinset=index + 1
            // -1 is "not known yet": there are more rows than are here.
            aria-setsize=move || match mail.has_more() {
                true => -1,
                false => i64::try_from(total.get()).unwrap_or(-1),
            }
            aria-current=move || selected.get().then_some("true")
            tabindex=tab
            on:focusin=move |_| focused.set(Some(id))
            draggable=move || sorting.get().to_string()
            on:dragstart=move |event| {
                if let Some(data) = event.data_transfer() {
                    let _ = data.set_data(DRAGGED, &id.to_string());
                    data.set_effect_allowed("move");
                }
            }
            on:contextmenu=move |event| {
                if sorting.get_untracked() {
                    menu(event);
                }
            }
            on:click=move |event| {
                let range = event.shift_key();
                if sorting.get_untracked() && (range || event.ctrl_key() || event.meta_key()) {
                    mail.choose(id, range);
                } else {
                    mail.open_row(id);
                }
            }
            on:keydown=move |event| {
                // A key pressed on a button inside the row belongs to that button.
                let own = event.target() == event.current_target();
                if own && matches!(event.key().as_str(), "Enter" | " ") {
                    event.prevent_default();
                    mail.open_row(id);
                }
            }
        >
            <span class="msg-row__face">
                <span class="msg-row__avatar" style=colour aria-hidden="true">
                    {get(format::row_initial)}
                </span>
                <Show when=move || sorting.get()>
                <input
                    type="checkbox"
                    class="msg-row__select"
                    tabindex=tab
                    title="Select"
                    aria-label=move || {
                        format!("Select {}", get(|row| format::subject(&row.subject))())
                    }
                    prop:checked=chosen
                    on:click:target=move |event| {
                        event.stop_propagation();
                        mail.choose(id, event.shift_key());
                        // The browser has turned it over; a range may have left it chosen.
                        event.target().set_checked(chosen.get_untracked());
                    }
                />
                </Show>
            </span>
            <span class="msg-row__body">
                <span class="msg-row__top">
                    <Show when=move || !seen.get()>
                        <span class="msg-row__dot"></span>
                    </Show>
                    <span class="msg-row__sender">{get(format::correspondent)}</span>
                    <Show when=move || flagged.get()>
                        <Glyph icon=Icon::Star size=13 class="msg-row__star" />
                    </Show>
                    <Show when=move || attached.get()>
                        <span
                            class="msg-row__attach"
                            title="Has attachments"
                            role="img"
                            aria-label="Has attachments"
                        >
                            <Glyph icon=Icon::Paperclip size=13 />
                        </span>
                    </Show>
                    <span class="msg-row__time">
                        <Show when=move || snoozed.get()>
                            <Glyph icon=Icon::Clock size=12 />
                        </Show>
                        {time}
                    </span>
                </span>
                <span class="msg-row__subjectline">
                    <span class="msg-row__subject">
                        {get(|row| format::subject(&row.subject))}
                    </span>
                    <Show when=move || unanswered.get()>
                        <span class="msg-row__unanswered">
                            <Glyph icon=Icon::Bell size=12 />
                            "No reply yet"
                        </span>
                    </Show>
                    {labels}
                </span>
                {snippet}
            </span>
            // The row opens on a click; its buttons do not.
            <span class="msg-row__actions" on:click=move |event| event.stop_propagation()>
                <button
                    type="button"
                    class="msg-row__action"
                    class=("msg-row__action--on", flagged)
                    tabindex=tab
                    aria-label=star
                    title=star
                    on:click=move |_| flag(FlagChanges {
                        flagged: Some(!flagged.get_untracked()),
                        ..FlagChanges::default()
                    })
                >
                    <Glyph icon=Icon::Star />
                </button>
                <button
                    type="button"
                    class="msg-row__action"
                    tabindex=tab
                    aria-label=read
                    title=read
                    on:click=move |_| flag(FlagChanges {
                        seen: Some(!seen.get_untracked()),
                        ..FlagChanges::default()
                    })
                >
                    <Glyph icon=Signal::derive(move || match seen.get() {
                        true => Icon::Mail,
                        false => Icon::MailOpen,
                    }) />
                </button>
                <Show when=move || !mail.in_drafts()>
                    <button
                        type="button"
                        class="msg-row__action"
                        tabindex=tab
                        aria-label="Archive"
                        title="Archive"
                        on:click=move |_| mail.apply(Action::Move("archive"), vec![id])
                    >
                        <Glyph icon=Icon::Inbox />
                    </button>
                </Show>
                <button
                    type="button"
                    class="msg-row__action"
                    tabindex=tab
                    aria-label="Delete"
                    title="Delete"
                    on:click=move |_| mail.apply(Action::Move("trash"), vec![id])
                >
                    <Glyph icon=Icon::Trash />
                </button>
            </span>
        </div>
    }
}

/// A search excerpt. The sender's words become text nodes, never markup.
#[component]
fn Found(text: String) -> impl IntoView {
    format::marked(&text)
        .into_iter()
        .map(|(part, hit)| match hit {
            true => view! { <mark>{part}</mark> }.into_any(),
            false => part.into_any(),
        })
        .collect_view()
}

#[component]
pub fn Chips(labels: Vec<String>) -> impl IntoView {
    labels
        .into_iter()
        .map(|name| {
            view! {
                <span class="label-chip" style=format::label_colour(&name)>
                    {name.clone()}
                </span>
            }
        })
        .collect_view()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn renders_the_screen_and_a_little_more_and_never_past_the_end() {
        assert_eq!(window_of(0, 720, 10_000), (0, 16));
        assert_eq!(window_of(7200, 720, 10_000), (94, 116));
        assert_eq!(window_of(719_280, 720, 10_000), (9984, 10_000));
        assert_eq!(window_of(719_280, 720, 3), (3, 3));
    }
}
