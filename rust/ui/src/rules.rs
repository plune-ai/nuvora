//! The window with the inbox rules, and blocked senders, which are rules as well.

use crate::{
    app::Mail,
    format, host,
    icons::{Glyph, Icon, IconButton},
    modal::{Modal, focused},
};
use leptos::{prelude::*, task::spawn_local};
use nuvora_core::view::{
    MailAccount, Rule, RuleAction, RuleCondition, RuleField, RuleOperator, RuleValue,
};

const FIELDS: [(RuleField, &str); 4] = [
    (RuleField::From, "From"),
    (RuleField::To, "To"),
    (RuleField::Subject, "Subject"),
    (RuleField::HasAttachment, "Has attachment"),
];
const ACTIONS: [&str; 4] = [
    "Mark as read",
    "Move to folder",
    "Move to Trash",
    "Add label",
];

impl Mail {
    pub fn load_rules(self) {
        self.run(async move {
            self.rules.set(host::rules().await?);
            Ok(())
        });
    }

    pub fn blocked(self, address: &str) -> bool {
        self.rules
            .with_untracked(|rules| rules.iter().any(|rule| blocks(rule, address)))
    }

    /// Mail from this address goes to Trash from now on, and this message goes there at once.
    pub fn block(self, message: i64, address: String) {
        self.run(async move {
            host::move_to(message, "trash").await?;
            host::save_rule(blocking(&address)).await?;
            self.load_rules();
            self.notice.set(Some(format!(
                "New mail from {address} goes to Trash. The rule for it is in Rules."
            )));
            Ok(())
        });
    }

    pub fn unblock(self, address: String) {
        let rules = self.rules.get_untracked().into_iter();
        let blocking = rules.filter(|rule| blocks(rule, &address));
        let ids: Vec<_> = blocking.filter_map(|rule| rule.id).collect();
        self.run(async move {
            for id in ids {
                host::delete_rule(id).await?;
            }
            self.load_rules();
            Ok(())
        });
    }
}

fn blocking(address: &str) -> Rule {
    Rule {
        name: format!("Blocked: {address}"),
        enabled: true,
        conditions: vec![RuleCondition {
            field: RuleField::From,
            op: RuleOperator::Equals,
            value: RuleValue::Text(address.to_lowercase()),
        }],
        actions: vec![RuleAction::Delete],
        ..Rule::default()
    }
}

/// Whatever the rule is called, it blocks this sender and does nothing else.
fn blocks(rule: &Rule, address: &str) -> bool {
    let wanted = blocking(address);
    rule.enabled
        && rule.account_id.is_none()
        && (&rule.conditions, &rule.actions) == (&wanted.conditions, &wanted.actions)
}

fn condition(field: RuleField) -> RuleCondition {
    let (op, value) = match field {
        RuleField::HasAttachment => (RuleOperator::Is, RuleValue::Flag(true)),
        _ => (RuleOperator::Contains, RuleValue::Text(String::new())),
    };
    RuleCondition { field, op, value }
}

/// Where the action stands in [`ACTIONS`].
fn kind(action: &RuleAction) -> usize {
    match action {
        RuleAction::MarkRead => 0,
        RuleAction::Move { .. } => 1,
        RuleAction::Delete => 2,
        RuleAction::Label { .. } => 3,
    }
}

fn action(kind: usize) -> RuleAction {
    match kind {
        1 => RuleAction::Move { folder_id: 0 },
        2 => RuleAction::Delete,
        3 => RuleAction::Label {
            name: String::new(),
        },
        _ => RuleAction::MarkRead,
    }
}

/// The action as the editor shows it. A folder that is gone, or that belongs to another account
/// than the rule, is not among the choices, so none is chosen.
fn shown(action: RuleAction, accounts: &[MailAccount], account: Option<i64>) -> RuleAction {
    let RuleAction::Move { folder_id } = action else {
        return action;
    };
    let mut known = accounts
        .iter()
        .filter(|known| account.is_none_or(|id| id == known.id))
        .flat_map(|known| &known.folders);
    let folder_id = match known.any(|folder| folder.id == folder_id) {
        true => folder_id,
        false => 0,
    };
    RuleAction::Move { folder_id }
}

/// The rule in one line: `When Subject contains “invoice”: move to Bills`.
fn describe(rule: &Rule, accounts: &[MailAccount]) -> String {
    if rule.conditions.is_empty() || rule.actions.is_empty() {
        return "This rule cannot be read and does nothing.".into();
    }
    let conditions = rule.conditions.iter().map(|condition| {
        let (_, field) = FIELDS[condition.field as usize];
        match (&condition.value, condition.op) {
            (RuleValue::Flag(true), _) => field.to_owned(),
            (RuleValue::Flag(false), _) => "No attachment".to_owned(),
            (RuleValue::Text(text), RuleOperator::Contains) => format!("{field} contains “{text}”"),
            (RuleValue::Text(text), _) => format!("{field} is “{text}”"),
        }
    });
    let actions = rule.actions.iter().map(|action| match action {
        RuleAction::MarkRead => "mark as read".to_owned(),
        RuleAction::Delete => "move to Trash".to_owned(),
        RuleAction::Label { name } => format!("add label “{name}”"),
        RuleAction::Move { folder_id } => {
            let mut folders = accounts.iter().flat_map(|account| &account.folders);
            let folder = folders.find(|folder| folder.id == *folder_id);
            match folder {
                Some(folder) => format!("move to {}", folder.name),
                None => "move to a folder that is gone".to_owned(),
            }
        }
    });
    let conditions = conditions.collect::<Vec<_>>().join(" and ");
    let actions = actions.collect::<Vec<_>>().join(", ");
    let account = accounts
        .iter()
        .find(|account| Some(account.id) == rule.account_id);
    let account = account.map(|account| format!(" · {}", format::account_name(account)));
    format!(
        "When {conditions}: {actions}{}",
        account.unwrap_or_default()
    )
}

#[component]
pub fn RulesWindow(mail: Mail, #[prop(into)] leave: Callback<()>) -> impl IntoView {
    mail.load_rules();
    let editing = RwSignal::new(None::<Rule>);
    let error = RwSignal::new(None::<String>);
    let status = RwSignal::new(None::<String>);
    let run = move |action: host::Pending| {
        status.set(None);
        spawn_local(async move {
            let done = action.await;
            if done.is_ok() {
                editing.set(None);
            }
            error.set(done.err());
            mail.load_rules();
        });
    };
    let edit = move |rule: Option<Rule>| {
        error.set(None);
        status.set(None);
        editing.set(rule);
    };
    let add = move |_| {
        edit(Some(Rule {
            enabled: true,
            conditions: vec![condition(RuleField::From)],
            actions: vec![RuleAction::MarkRead],
            ..Rule::default()
        }));
    };
    let sort_now = move |_| {
        error.set(None);
        status.set(Some("Running…".into()));
        spawn_local(async move {
            let answer = host::run_rules().await;
            status.set(answer.as_ref().ok().map(|run| match run.messages {
                0 => "Nothing to do.".to_owned(),
                1 => "1 message changed.".to_owned(),
                count => format!("{count} messages changed."),
            }));
            error.set(answer.err());
            mail.refresh();
        });
    };
    let shift = move |from: usize, to: usize| {
        let mut ids = mail.rules.with_untracked(|rules| {
            let ids = rules.iter().filter_map(|rule| rule.id);
            ids.collect::<Vec<_>>()
        });
        ids.swap(from, to);
        run(Box::pin(host::order_rules(ids)));
    };
    let item = move |(index, rule): (usize, Rule)| {
        let last = index + 1 == mail.rules.with_untracked(Vec::len);
        let accounts = mail.accounts.get_untracked().unwrap_or_default();
        let summary = describe(&rule, &accounts);
        let id = rule.id;
        let (switched, edited) = (rule.clone(), rule.clone());
        let name = rule.name.clone();
        view! {
            <li class="rules__item">
                <label class="rules__toggle">
                    <input
                        type="checkbox"
                        aria-label=format!("Use the rule {}", rule.name)
                        prop:checked=rule.enabled
                        on:change=move |_| {
                            let rule = Rule { enabled: !switched.enabled, ..switched.clone() };
                            run(Box::pin(async move { host::save_rule(rule).await }));
                        }
                    />
                </label>
                <span class="rules__item-body">
                    <span class="rules__item-name">{rule.name}</span>
                    <span class="rules__item-summary">{summary}</span>
                </span>
                <span class="rules__item-actions">
                    <IconButton
                        tip="Move up"
                        label=format!("Move {name} up")
                        icon=Icon::ChevronUp
                        disabled=Signal::stored(index == 0)
                        on:click=move |_| shift(index, index - 1)
                    />
                    <IconButton
                        tip="Move down"
                        label=format!("Move {name} down")
                        icon=Icon::ChevronDown
                        disabled=Signal::stored(last)
                        on:click=move |_| shift(index, index + 1)
                    />
                    <IconButton
                        tip="Edit"
                        label=format!("Edit {name}")
                        icon=Icon::Pen
                        on:click=move |_| edit(Some(edited.clone()))
                    />
                    <IconButton
                        tip="Delete"
                        icon=Icon::Trash
                        class="icon-btn icon-btn--danger"
                        label=format!("Delete {name}")
                        on:click=move |_| if let Some(id) = id {
                            run(Box::pin(host::delete_rule(id)));
                        }
                    />
                </span>
            </li>
        }
    };
    view! {
        <Modal title="Inbox rules" class="rules" leave>
            {move || error.get().map(|why| view! {
                <p class="compose__error" role="alert">{why}</p>
            })}
            {move || match editing.get() {
                Some(rule) => view! {
                    <Editor
                        mail
                        rule
                        save=move |rule| {
                            run(Box::pin(async move { host::save_rule(rule).await }));
                        }
                        cancel=move |()| edit(None)
                    />
                }
                .into_any(),
                None => view! {
                    <div class="rules__list-wrap">
                        <ul class="rules__list">
                            {move || {
                                let rules = mail.rules.get();
                                let empty = rules.is_empty().then(|| view! {
                                    <li class="msg-list__empty">"No rules yet."</li>
                                });
                                let items = rules.into_iter().enumerate().map(item);
                                view! { {items.collect_view()} {empty} }
                            }}
                        </ul>
                        <footer class="compose__footer">
                            <button type="button" class="compose__attach" on:click=add>
                                "+ New rule"
                            </button>
                            <button type="button" class="compose__attach" on:click=sort_now>
                                "Run on the inbox"
                            </button>
                            <span class="rules__status" role="status">{move || status.get()}</span>
                        </footer>
                    </div>
                }
                .into_any(),
            }}
        </Modal>
    }
}

/// The lines of a rule. Each has its own signal, so typing in one does not draw the others again.
type Lines<T> = RwSignal<Vec<RwSignal<T>>>;

fn lines<T: Send + Sync + 'static>(items: Vec<T>) -> Lines<T> {
    RwSignal::new(items.into_iter().map(RwSignal::new).collect())
}

#[component]
fn Editor(
    mail: Mail,
    rule: Rule,
    #[prop(into)] save: Callback<Rule>,
    #[prop(into)] cancel: Callback<()>,
) -> impl IntoView {
    let conditions = lines(rule.conditions.clone());
    let actions = lines(rule.actions.clone());
    let account = RwSignal::new(rule.account_id);
    let name = RwSignal::new(rule.name.clone());
    let accounts = mail.accounts.get_untracked().unwrap_or_default();
    let choices = accounts
        .iter()
        .map(|known| {
            view! {
                <option value=known.id selected=rule.account_id == Some(known.id)>
                    {format::account_name(known)}
                </option>
            }
        })
        .collect_view();
    let accounts = StoredValue::new(accounts);
    let submit = move |event: web_sys::SubmitEvent| {
        event.prevent_default();
        save.run(Rule {
            name: name.get_untracked(),
            account_id: account.get_untracked(),
            conditions: conditions
                .with_untracked(|all| all.iter().map(|line| line.get_untracked()).collect()),
            actions: actions.with_untracked(|all| {
                let account = account.get_untracked();
                let lines = all.iter().map(|line| line.get_untracked());
                accounts
                    .with_value(|known| lines.map(|action| shown(action, known, account)).collect())
            }),
            ..rule.clone()
        });
    };
    view! {
        <form class="rules__editor" on:submit=submit>
            <label class="compose__field">
                <span class="compose__label">"Name"</span>
                <input
                    class="compose__input"
                    placeholder="Untitled rule"
                    value=name.get_untracked()
                    use:focused
                    on:input:target=move |event| name.set(event.target().value())
                />
            </label>
            <label class="compose__field">
                <span class="compose__label">"Account"</span>
                <select
                    class="compose__input"
                    on:change:target=move |event| account.set(event.target().value().parse().ok())
                >
                    <option value="">"All accounts"</option>
                    {choices}
                </select>
            </label>
            <fieldset class="rules__group">
                <legend>"When all of these match"</legend>
                <For each=move || conditions.get() key=|line| *line let:line>
                    <Condition line all=conditions />
                </For>
                <button
                    type="button"
                    class="rules__add"
                    on:click=move |_| conditions.update(|all| {
                        all.push(RwSignal::new(condition(RuleField::From)));
                    })
                >
                    "+ Add condition"
                </button>
            </fieldset>
            <fieldset class="rules__group">
                <legend>"Then"</legend>
                <For each=move || actions.get() key=|line| *line let:line>
                    <ActionLine line all=actions accounts account />
                </For>
                <button
                    type="button"
                    class="rules__add"
                    on:click=move |_| actions.update(|all| {
                        all.push(RwSignal::new(RuleAction::MarkRead));
                    })
                >
                    "+ Add action"
                </button>
            </fieldset>
            <footer class="compose__footer">
                <span class="compose__spacer"></span>
                <button type="button" class="compose__cancel" on:click=move |_| cancel.run(())>
                    "Cancel"
                </button>
                <button type="submit" class="compose__send">"Save rule"</button>
            </footer>
        </form>
    }
}

#[component]
fn Condition(line: RwSignal<RuleCondition>, all: Lines<RuleCondition>) -> impl IntoView {
    let field = Memo::new(move |_| line.with(|line| line.field));
    let first = field.get_untracked();
    let fields = FIELDS.iter().enumerate().map(|(index, (field, name))| {
        view! { <option value=index selected=*field == first>{*name}</option> }
    });
    view! {
        <div class="rules__row">
            <select
                aria-label="Condition field"
                on:change:target=move |event| {
                    let index = event.target().value().parse::<usize>();
                    if let Some((field, _)) = index.ok().and_then(|index| FIELDS.get(index)) {
                        line.set(condition(*field));
                    }
                }
            >
                {fields.collect_view()}
            </select>
            {move || {
                field.track();
                let RuleCondition { op, value, .. } = line.get_untracked();
                match value {
                    RuleValue::Flag(wanted) => view! {
                        <select
                            aria-label="Condition value"
                            on:change:target=move |event| {
                                let wanted = event.target().value() == "yes";
                                line.update(|line| line.value = RuleValue::Flag(wanted));
                            }
                        >
                            <option value="yes">"yes"</option>
                            <option value="no" selected=!wanted>"no"</option>
                        </select>
                    }
                    .into_any(),
                    RuleValue::Text(text) => view! {
                        <select
                            aria-label="Condition operator"
                            on:change:target=move |event| {
                                let op = match event.target().value().as_str() {
                                    "is" => RuleOperator::Equals,
                                    _ => RuleOperator::Contains,
                                };
                                line.update(|line| line.op = op);
                            }
                        >
                            <option value="contains">"contains"</option>
                            <option value="is" selected=op == RuleOperator::Equals>"is"</option>
                        </select>
                        <input
                            aria-label="Condition value"
                            value=text
                            on:input:target=move |event| {
                                let text = event.target().value();
                                line.update(|line| line.value = RuleValue::Text(text));
                            }
                        />
                    }
                    .into_any(),
                }
            }}
            <Remove label="Remove condition" line all />
        </div>
    }
}

#[component]
fn ActionLine(
    line: RwSignal<RuleAction>,
    all: Lines<RuleAction>,
    accounts: StoredValue<Vec<MailAccount>>,
    account: RwSignal<Option<i64>>,
) -> impl IntoView {
    let chosen = Memo::new(move |_| line.with(kind));
    let first = chosen.get_untracked();
    // Only Gmail has labels.
    let labels = accounts.with_value(|all| all.iter().any(|known| known.provider == "gmail"));
    let kinds = ACTIONS.iter().enumerate();
    let kinds = kinds.filter(|(index, _)| *index != 3 || labels || first == 3);
    let kinds = kinds.map(|(index, name)| {
        view! { <option value=index selected=index == first>{*name}</option> }
    });
    let folders = move |current: i64| {
        let groups = accounts.get_value().into_iter();
        let groups = groups.filter(|known| account.get().is_none_or(|id| id == known.id));
        let groups = groups.map(|known| {
            let folders = known.folders.iter().map(|folder| {
                view! {
                    <option value=folder.id selected=folder.id == current>
                        {folder.name.clone()}
                    </option>
                }
            });
            view! {
                <optgroup label=format::account_name(&known)>{folders.collect_view()}</optgroup>
            }
        });
        groups.collect_view()
    };
    view! {
        <div class="rules__row">
            <select
                aria-label="Action"
                on:change:target=move |event| {
                    line.set(action(event.target().value().parse().unwrap_or(0)));
                }
            >
                {kinds.collect_view()}
            </select>
            {move || {
                chosen.track();
                match line.get_untracked() {
                    RuleAction::Label { name } => view! {
                        <input
                            aria-label="Label name"
                            value=name
                            on:input:target=move |event| {
                                line.set(RuleAction::Label { name: event.target().value() });
                            }
                        />
                    }
                    .into_any(),
                    RuleAction::Move { folder_id } => view! {
                        <select
                            aria-label="Folder"
                            on:change:target=move |event| {
                                let folder_id = event.target().value().parse().unwrap_or(0);
                                line.set(RuleAction::Move { folder_id });
                            }
                        >
                            <option value="0">"Choose a folder…"</option>
                            {folders(folder_id)}
                        </select>
                    }
                    .into_any(),
                    RuleAction::MarkRead | RuleAction::Delete => ().into_any(),
                }
            }}
            <Remove label="Remove action" line all />
        </div>
    }
}

#[component]
fn Remove<T: Send + Sync + 'static>(
    label: &'static str,
    line: RwSignal<T>,
    all: Lines<T>,
) -> impl IntoView {
    view! {
        <button
            type="button"
            aria-label=label
            on:click=move |_| all.update(|all| all.retain(|known| *known != line))
        >
            <Glyph icon=Icon::Close size=14 />
        </button>
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_folder_that_is_not_shown_is_not_chosen() {
        let account = |id, folder| MailAccount {
            id,
            folders: vec![nuvora_core::view::MailFolder {
                id: folder,
                ..Default::default()
            }],
            ..MailAccount::default()
        };
        let accounts = [account(1, 10), account(2, 20)];
        let to = |folder_id| RuleAction::Move { folder_id };
        assert_eq!(shown(to(10), &accounts, Some(1)), to(10));
        assert_eq!(shown(to(10), &accounts, Some(2)), to(0));
        assert_eq!(shown(to(10), &accounts, None), to(10));
        assert_eq!(shown(to(99), &accounts, None), to(0));
        assert_eq!(shown(RuleAction::Delete, &[], None), RuleAction::Delete);
    }

    #[test]
    fn a_blocked_sender_is_a_rule_that_can_be_found_again() {
        let rule = blocking("Ann@Example.test");
        assert!(blocks(&rule, "ann@example.test"));
        assert!(!blocks(&rule, "joann@example.test"));
        let paused = Rule {
            enabled: false,
            ..rule.clone()
        };
        assert!(!blocks(&paused, "ann@example.test"));
        let text = "When From is “ann@example.test”: move to Trash";
        assert_eq!(describe(&rule, &[]), text);
        for (index, (field, _)) in FIELDS.into_iter().enumerate() {
            assert_eq!(field as usize, index);
        }
        for index in 0..ACTIONS.len() {
            assert_eq!(kind(&action(index)), index);
        }
    }
}
