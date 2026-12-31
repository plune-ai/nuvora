//! Adding an account, and keeping the ones that are there working.

use crate::{
    agents::AgentsWindow,
    app::{Mail, soon},
    apps::AppsWindow,
    assistant::AssistantWindow,
    contacts::ContactsWindow,
    data::BackupWindow,
    format,
    help::HelpWindow,
    host,
    icons::{Glyph, Icon, IconButton},
    keys::KeysWindow,
    modal::Modal,
    rules::RulesWindow,
    settings::{General, Tabs},
    setup::{self, Field, Form, Origin},
    signatures::SignaturesWindow,
    templates::TemplatesWindow,
    theme::Theme,
};
use leptos::{html, prelude::*, task::spawn_local};
use nuvora_core::view::{Connection, MailAccount};

/// The window over the mail: a tab of the settings, or the new account in the tab of the accounts.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum Window {
    #[default]
    Closed,
    List,
    Add,
    Assistant,
    Agents,
    Keys,
    Signatures,
    Templates,
    Contacts,
    Rules,
    Apps,
    Backup,
    Settings,
    Help,
}

/// The first screen, while there is no account.
#[component]
pub fn Welcome(mail: Mail, theme: RwSignal<Theme>) -> impl IntoView {
    view! {
        <main class="onboarding">
            <button
                type="button"
                class="onboarding__theme"
                on:click=move |_| theme.update(|theme| *theme = theme.next())
            >
                <Glyph icon=Signal::derive(move || theme.get().icon()) size=14 />
                {move || theme.get().label()}
            </button>
            <Wizard mail />
            <button
                type="button"
                class="compose__attach"
                on:click=move |_| mail.window.set(Window::Backup)
            >
                "Restore a backup…"
            </button>
        </main>
    }
}

#[component]
pub fn AccountWindow(
    mail: Mail,
    connection: RwSignal<Connection>,
    theme: RwSignal<Theme>,
) -> impl IntoView {
    let close = move |()| mail.window.set(Window::Closed);
    let content = move || match mail.window.get() {
        Window::Closed => ().into_any(),
        Window::Keys => view! { <KeysWindow mail leave=close /> }.into_any(),
        Window::Signatures => view! { <SignaturesWindow mail leave=close /> }.into_any(),
        Window::Templates => view! { <TemplatesWindow mail leave=close /> }.into_any(),
        Window::Contacts => view! { <ContactsWindow mail leave=close /> }.into_any(),
        Window::Rules => view! { <RulesWindow mail leave=close /> }.into_any(),
        Window::Settings => view! { <General mail theme leave=close /> }.into_any(),
        Window::Assistant => view! { <AssistantWindow mail leave=close /> }.into_any(),
        Window::Agents => view! { <AgentsWindow mail leave=close /> }.into_any(),
        Window::Help => view! { <HelpWindow mail leave=close /> }.into_any(),
        Window::Apps => view! { <AppsWindow mail leave=close /> }.into_any(),
        Window::Backup => view! { <BackupWindow mail leave=close /> }.into_any(),
        Window::Add => view! {
            <Modal title="Add account" class="add-account-modal" leave=close>
                <div class="add-account-modal__body">
                    <div class="onboarding"><Wizard mail /></div>
                </div>
            </Modal>
        }
        .into_any(),
        Window::List => view! {
            <Modal title="Accounts" class="accounts-panel" leave=close>
                <List mail connection />
            </Modal>
        }
        .into_any(),
    };
    let open = Memo::new(move |_| mail.window.get() != Window::Closed);
    // The first screen opens only a backup: without an account there is nothing to set up.
    let first = move || {
        mail.accounts
            .with_untracked(|accounts| accounts.as_ref().is_none_or(Vec::is_empty))
    };
    move || match open.get() {
        false => ().into_any(),
        true if first() => content.into_any(),
        true => view! { <Tabs mail leave=close>{content}</Tabs> }.into_any(),
    }
}

impl Mail {
    /// The account works or works again. The list of accounts takes over from here.
    fn account_ready(self, email: &str) {
        self.notice.set(Some(format!(
            "{email} is connected. Mail arrives as it downloads."
        )));
        self.window.set(Window::Closed);
        self.refresh();
    }
}

fn notice(class: &'static str, icon: Icon, text: String) -> impl IntoView {
    let role = if class.contains("error") {
        "alert"
    } else {
        "status"
    };
    view! {
        <p class=format!("onb-notice {class}") role=role>
            <span class="onb-notice__glyph" aria-hidden="true"><Glyph icon size=15 /></span>
            <span>{text}</span>
        </p>
    }
}

/// Sign in on the provider's page in the browser.
fn sign_in(
    mail: Mail,
    provider: &'static str,
    busy: RwSignal<bool>,
    error: RwSignal<Option<String>>,
) {
    if busy.get_untracked() {
        return;
    }
    busy.set(true);
    error.set(None);
    spawn_local(async move {
        let answer = host::connect_provider(provider).await;
        busy.try_set(false);
        match answer {
            Ok(Some(email)) => mail.account_ready(&email),
            // The person changed their mind in the browser.
            Ok(None) => {}
            Err(why) => {
                error.try_set(Some(why));
            }
        }
    });
}

#[component]
fn Wizard(mail: Mail) -> impl IntoView {
    let manual = RwSignal::new(false);
    let busy = RwSignal::new(false);
    let error = RwSignal::new(None::<String>);
    let row =
        move |mark: AnyView, label: &'static str, hint, button, primary, run: Callback<()>| {
            view! {
                <li>
                    <div class="provider-row">
                        <span class="provider-row__mark" aria-hidden="true">{mark}</span>
                        <span class="provider-row__text">
                            <span class="provider-row__label">{label}</span>
                            <span class="provider-row__hint">{hint}</span>
                        </span>
                        <button
                            type="button"
                            class="provider-row__action"
                            class=("provider-row__action--primary", primary)
                            aria-label=format!("{button}: {label}")
                            disabled=busy
                            on:click=move |_| run.run(())
                        >
                            {button}
                        </button>
                    </div>
                </li>
            }
        };
    let picker = move || {
        view! {
            <div class="onb-head">
                <h1 class="onb-head__title">"Add an account"</h1>
                <p class="onb-head__sub">
                    "Sign in with a provider, or set the servers yourself. You can add more \
                     accounts later."
                </p>
            </div>
            <ul class="provider-list">
                {row(
                    "G".into_any(),
                    "Google",
                    "Gmail and Google Workspace · sign in with Google",
                    "Continue",
                    true,
                    Callback::new(move |()| sign_in(mail, "google", busy, error)),
                )}
                {row(
                    "M".into_any(),
                    "Microsoft",
                    "Outlook.com and Microsoft 365 · sign in with Microsoft",
                    "Continue",
                    true,
                    Callback::new(move |()| sign_in(mail, "microsoft", busy, error)),
                )}
                {row(
                    view! { <Glyph icon=Icon::Mail size=18 /> }.into_any(),
                    "Other mailbox",
                    "IMAP or POP3 with SMTP",
                    "Set up",
                    false,
                    Callback::new(move |()| manual.set(true)),
                )}
            </ul>
            {move || busy.get().then(|| {
                let text = "Finish signing in, in the browser window that just opened.";
                notice("", Icon::Refresh, text.into())
            })}
            {move || error.get().map(|why| notice("onb-notice--error", Icon::Alert, why))}
            <aside class="onb-callout">
                <span class="onb-callout__glyph" aria-hidden="true">
                    <Glyph icon=Icon::Lock size=18 />
                </span>
                <div>
                    <p class="onb-callout__title">"Your data stays on your device."</p>
                    <p class="onb-callout__body">
                        "Mail is stored locally and synced only with the accounts you connect. \
                         Nuvora has no server of its own, no ads, no tracking."
                    </p>
                </div>
            </aside>
        }
    };
    view! {
        <Show when=move || manual.get() fallback=picker>
            <button type="button" class="onb-back" on:click=move |_| manual.set(false)>
                <Glyph icon=Icon::ChevronLeft size=14 />
                "Back"
            </button>
            <div class="onb-head">
                <h1 class="onb-head__title">"Set up your mailbox"</h1>
                <p class="onb-head__sub">
                    "Nuvora fills in the servers it knows for your domain. Change anything that \
                     does not match."
                </p>
            </div>
            <Manual mail />
        </Show>
    }
}

#[derive(Clone, Copy, Eq, PartialEq)]
enum Work {
    None,
    Testing,
    Adding,
}

#[component]
fn Manual(mail: Mail) -> impl IntoView {
    let form = RwSignal::new(Form::default());
    // What the fields are told to show. It changes only when the app fills them in, so typing
    // never writes back into a field.
    let shown = RwSignal::new(Form::default());
    let found = RwSignal::new(None::<nuvora_core::view::Autoconfig>);
    let asked = StoredValue::new(String::new());
    let problems = RwSignal::new(Vec::<(Field, String)>::new());
    let result = RwSignal::new(None::<host::ConnectionTest>);
    let work = RwSignal::new(Work::None);
    let error = RwSignal::new(None::<String>);
    let signing = RwSignal::new(false);
    let busy = Memo::new(move |_| work.get() != Work::None || signing.get());

    let look_up = move || {
        let email = form.with_untracked(|form| form.email.trim().to_owned());
        if !email.contains('@') || asked.with_value(|asked| *asked == email) {
            return;
        }
        asked.set_value(email.clone());
        spawn_local(async move {
            let answer = host::autoconfig(&email).await;
            // The address may have changed, or the form may be gone.
            if asked.try_with_value(|asked| *asked == email) != Some(true) {
                return;
            }
            let Ok(answer) = answer else { return };
            found.with_untracked(|before| {
                form.update(|form| form.fill(&answer, before.as_ref()));
            });
            if problems.with_untracked(|problems| !problems.is_empty()) {
                problems.set(form.with_untracked(Form::problems));
            }
            shown.set(form.get_untracked());
            found.set(Some(answer));
        });
    };
    let checked = move || {
        let wrong = form.with_untracked(Form::problems);
        let good = wrong.is_empty();
        problems.set(wrong);
        error.set(None);
        good && !busy.get_untracked()
    };
    let test = move |_| {
        if !checked() {
            return;
        }
        work.set(Work::Testing);
        result.set(None);
        let input = form.with_untracked(Form::account);
        spawn_local(async move {
            match host::test_connection(input).await {
                Ok(tested) => {
                    // The form may be gone by now.
                    let Some(wrong) = form.try_with_untracked(|form| tested.problems(form)) else {
                        return;
                    };
                    problems.set(wrong);
                    result.set(Some(tested));
                }
                Err(why) => error.set(Some(why)),
            }
            work.set(Work::None);
        });
    };
    let add = move || {
        if !checked() {
            return;
        }
        work.set(Work::Adding);
        let input = form.with_untracked(Form::account);
        spawn_local(async move {
            let email = input.email.clone();
            match host::add_account(input).await {
                Ok(()) => mail.account_ready(&email),
                Err(why) => {
                    error.set(Some(why));
                    work.set(Work::None);
                }
            }
        });
    };

    let problem = move |field: Field| {
        Memo::new(move |_| {
            problems.with(|problems| {
                let mut problems = problems.iter();
                let found = problems.find(|(wrong, _)| *wrong == field);
                found.map(|(_, text)| text.clone())
            })
        })
    };
    let input = move |id: &'static str, label: &'static str, kind: &'static str, field: Field| {
        let problem = problem(field);
        let filled = Memo::new(move |_| {
            let origin = match field {
                Field::ImapHost | Field::ImapPort => form.with(|form| form.incoming(found)),
                Field::SmtpHost | Field::SmtpPort => form.with(|form| form.outgoing(found)),
                _ => Origin::Typed,
            };
            origin == Origin::Found
        });
        let revealed = RwSignal::new(false);
        let input = view! {
                <input
                    id=id
                    type=move || if revealed.get() { "text" } else { kind }
                    class="onb-input"
                    class=("onb-input--filled", filled)
                    class=("onb-input--invalid", move || problem.with(Option::is_some))
                    prop:value=move || shown.with(|form| form.text(field).to_owned())
                    aria-invalid=move || problem.with(Option::is_some).then_some("true")
                    aria-describedby=move || {
                        problem.with(Option::is_some).then(|| format!("{id}-problem"))
                    }
                    on:input:target=move |event| {
                        let value = event.target().value();
                        form.update(|form| form.set(field, value));
                        // What was wrong is being corrected.
                        if problems.with_untracked(|list| list.iter().any(|(at, _)| *at == field)) {
                            problems.update(|list| list.retain(|(at, _)| *at != field));
                        }
                    }
                    on:blur=move |_| if field == Field::Email { look_up() }
                />
        };
        let field = match kind {
            "password" => view! {
                <span class="onb-reveal">
                    {input}
                    <button
                        type="button"
                        class="onb-reveal__btn"
                        aria-label="Show password"
                        aria-pressed=move || revealed.get().to_string()
                        on:click=move |_| revealed.update(|on| *on = !*on)
                    >
                        <Glyph icon=Icon::Eye size=14 />
                    </button>
                </span>
            }
            .into_any(),
            _ => input.into_any(),
        };
        view! {
            <p class="onb-field">
                <label class="onb-field__label" for=id>{label}</label>
                {field}
                {move || problem.get().map(|text| view! {
                    <span class="onb-field__problem" id=format!("{id}-problem")>
                        <span class="onb-field__glyph" aria-hidden="true">
                            <Glyph icon=Icon::Alert size=13 />
                        </span>
                        {text}
                    </span>
                })}
            </p>
        }
    };
    let protocol = move |pop3: bool, name: &'static str, hint: &'static str| {
        let on = Memo::new(move |_| form.with(|form| form.pop3 == pop3));
        view! {
            <button
                type="button"
                role="radio"
                aria-checked=move || on.get().to_string()
                class="onb-protocol__opt"
                class=("onb-protocol__opt--active", on)
                on:click=move |_| {
                    form.update(|form| form.receive_with(pop3));
                    shown.set(form.get_untracked());
                }
            >
                {name}
                <span class="onb-protocol__hint">{hint}</span>
            </button>
        }
    };
    let server = move |incoming: bool| {
        let id = if incoming { "imap" } else { "smtp" };
        let origin = Memo::new(move |_| {
            form.with(|form| match incoming {
                true => form.incoming(found),
                false => form.outgoing(found),
            })
        });
        let caption = move || match (incoming, form.with(|form| form.pop3)) {
            (true, true) => "Incoming · POP3",
            (true, false) => "Incoming · IMAP",
            (false, _) => "Outgoing · SMTP",
        };
        let (host_id, port_id, security) = match incoming {
            true => ("imap-host", "imap-port", "imap-security"),
            false => ("smtp-host", "smtp-port", "smtp-security"),
        };
        let (host_field, port_field) = match incoming {
            true => (Field::ImapHost, Field::ImapPort),
            false => (Field::SmtpHost, Field::SmtpPort),
        };
        let verdict = move || {
            if work.get() == Work::Testing {
                return Some(probe("pending", Icon::Refresh, "Testing…".into(), None));
            }
            let (ok, text, hint) = result.with(|result| {
                form.with_untracked(|form| {
                    result.as_ref().map(|result| result.verdict(form, incoming))
                })
            })?;
            let (kind, icon) = match ok {
                true => ("ok", Icon::Check),
                false => ("error", Icon::Alert),
            };
            Some(probe(kind, icon, text, hint))
        };
        view! {
            <section class="onb-servers" aria-label=caption>
                <div class="onb-servers__head">
                    <h2 class="onb-eyebrow">{caption}</h2>
                    {move || match origin.get() {
                        Origin::Typed => None,
                        Origin::Found => Some((Icon::Check, "Autoconfigured — editable")),
                        Origin::Edited => Some((Icon::Settings, "Edited")),
                    }
                    .map(|(icon, text)| view! {
                        <span class="onb-chip"><Glyph icon size=11 />{text}</span>
                    })}
                </div>
                <div class="onb-servers__grid">
                    {input(host_id, "Host", "text", host_field)}
                    {input(port_id, "Port", "text", port_field)}
                    <p class="onb-field">
                        <label class="onb-field__label" for=security>"Security"</label>
                        <span class="onb-select">
                            <select
                                id=security
                                class="onb-input"
                                prop:value=move || {
                                    let tls = shown.with(|form| match id {
                                        "imap" => form.imap_tls,
                                        _ => form.smtp_tls,
                                    });
                                    if tls { "tls" } else { "starttls" }
                                }
                                on:change:target=move |event| {
                                    let tls = event.target().value() == "tls";
                                    form.update(|form| match incoming {
                                        true => form.imap_tls = tls,
                                        false => form.smtp_tls = tls,
                                    });
                                }
                            >
                                <option value="tls">"SSL/TLS"</option>
                                <option value="starttls">"STARTTLS"</option>
                            </select>
                            <span class="onb-select__glyph" aria-hidden="true">
                                <Glyph icon=Icon::ChevronDown size=14 />
                            </span>
                        </span>
                    </p>
                </div>
                <div role="status">{verdict}</div>
            </section>
        }
    };
    // Some providers take no password at all.
    let provider = move || {
        let found = found.get().filter(|found| found.oauth_required)?;
        let name = found.display_name.unwrap_or_else(|| "This provider".into());
        let sign = match name.as_str() {
            "Gmail" => Some(("google", "Continue with Google")),
            "Outlook" => Some(("microsoft", "Continue with Microsoft")),
            _ => None,
        };
        Some(match sign {
            Some((id, button)) => view! {
                <div class="onb-oauth">
                    <p class="onb-oauth__text">
                        {format!("{name} signs in on its own page. Nuvora does not see the password.")}
                    </p>
                    <button
                        type="button"
                        class="onb-btn onb-btn--primary"
                        disabled=busy
                        on:click=move |_| sign_in(mail, id, signing, error)
                    >
                        {button}
                    </button>
                </div>
            }
            .into_any(),
            None => {
                let text = format!("{name} may refuse a plain password. Try an app password.");
                notice("onb-notice--attention", Icon::Alert, text).into_any()
            }
        })
    };
    view! {
        <form
            class="onb-card onb-form"
            novalidate
            on:submit=move |event| {
                event.prevent_default();
                add();
            }
        >
            <div class="onb-grid">
                {input("email", "Email address", "email", Field::Email)}
                {input("displayName", "Display name (optional)", "text", Field::Name)}
                {input("username", "Username (if not the address)", "text", Field::Username)}
                {input("password", "Password", "password", Field::Password)}
            </div>
            {move || found.with(|found| found.as_ref().map(setup::lookup_note)).map(|(known, text)| {
                notice("", if known { Icon::Check } else { Icon::Info }, text.into())
            })}
            {provider}
            <div class="onb-protocol" role="radiogroup" aria-label="Receive protocol">
                {protocol(false, "IMAP", "recommended — folders, flags, live push")}
                {protocol(true, "POP3", "single inbox, polled every 5 minutes")}
            </div>
            {server(true)}
            {server(false)}
            {move || error.get().map(|why| notice("onb-notice--error", Icon::Alert, why))}
            <div class="onb-form__footer">
                <button type="button" class="onb-btn" disabled=busy on:click=test>
                    {move || match work.get() {
                        Work::Testing => "Testing…",
                        _ => "Test connection",
                    }}
                </button>
                <span class="onb-form__verdict"></span>
                <button type="submit" class="onb-btn onb-btn--primary" disabled=busy>
                    {move || match work.get() {
                        Work::Adding => "Adding…",
                        _ => "Add account",
                    }}
                </button>
            </div>
        </form>
    }
}

fn probe(kind: &str, icon: Icon, text: String, hint: Option<String>) -> impl IntoView + use<> {
    view! {
        <p class=format!("onb-result onb-result--{kind}")>
            <span class="onb-result__glyph" aria-hidden="true"><Glyph icon size=15 /></span>
            <span>
                {text}
                {hint.map(|hint| view! { <span class="onb-result__hint">{hint}</span> })}
            </span>
        </p>
    }
}

#[component]
fn List(mail: Mail, connection: RwSignal<Connection>) -> impl IntoView {
    let ids = Memo::new(move |_| {
        mail.accounts.with(|accounts| {
            let accounts = accounts.iter().flatten();
            accounts.map(|account| account.id).collect::<Vec<_>>()
        })
    });
    view! {
        <div class="compose__form accounts-panel__body">
            <ul class="acct-list">
                <For each=move || ids.get() key=|id| *id let:id>
                    <Entry mail connection id />
                </For>
            </ul>
            <button
                type="button"
                class="acct-btn acct-btn--primary"
                on:click=move |_| mail.window.set(Window::Add)
            >
                "Add account"
            </button>
        </div>
    }
}

/// What a person is doing with an account.
#[derive(Clone, Copy, Eq, PartialEq)]
enum Step {
    None,
    Password,
    Remove,
}

#[component]
fn Entry(mail: Mail, connection: RwSignal<Connection>, id: i64) -> impl IntoView {
    let account = mail.accounts.with_untracked(|accounts| {
        let mut accounts = accounts.iter().flatten();
        accounts.find(|account| account.id == id).cloned()
    });
    let account: MailAccount = account?;
    let (provider, name) = setup::provider(&account.provider);
    let folders = match account.folders.len() {
        1 => "1 folder".to_owned(),
        count => format!("{count} folders"),
    };
    let problem = Memo::new(move |_| {
        connection.with(|connection| {
            let mut problems = connection.problems.iter();
            let found = problems.find(|problem| problem.account_id == id);
            found.map(|problem| problem.text.clone())
        })
    });
    let step = RwSignal::new(Step::None);
    let busy = RwSignal::new(false);
    let error = RwSignal::new(None::<String>);
    let password = RwSignal::new(String::new());
    let field = NodeRef::<html::Input>::new();
    field.on_load(|field| {
        soon(move || {
            let _ = field.focus();
        });
    });
    let run = move |action: host::Pending| {
        busy.set(true);
        spawn_local(async move {
            let done = action.await;
            busy.try_set(false);
            match done {
                Ok(()) => {
                    step.try_set(Step::None);
                    mail.refresh();
                }
                Err(why) => {
                    error.try_set(Some(why));
                }
            }
        });
    };
    let email = account.email.clone();
    let repair = match provider {
        Some(provider) => view! {
            <button
                type="button"
                class="acct-btn"
                aria-label=format!("Sign in again: {email}")
                disabled=busy
                on:click=move |_| sign_in(mail, provider, busy, error)
            >
                "Sign in again"
            </button>
        }
        .into_any(),
        None => view! {
            <IconButton
                tip="Change password"
                icon=Icon::Lock
                label=format!("Change the password: {email}")
                disabled=busy
                on:click=move |_| {
                    // The field comes up empty.
                    password.set(String::new());
                    step.set(Step::Password);
                }
            />
        }
        .into_any(),
    };
    let form = {
        let email = email.clone();
        move || match step.get() {
            Step::None => ().into_any(),
            Step::Password => view! {
                <form
                    class="acct-row__form"
                    on:submit=move |event| {
                        event.prevent_default();
                        let password = password.get_untracked();
                        if !password.is_empty() {
                            run(Box::pin(host::change_password(id, password)));
                        }
                    }
                >
                    <input
                        type="password"
                        class="compose__input"
                        aria-label="New password"
                        placeholder="New password"
                        autocomplete="off"
                        node_ref=field
                        on:input:target=move |event| password.set(event.target().value())
                    />
                    <button type="submit" class="acct-btn acct-btn--primary" disabled=busy>
                        "Save"
                    </button>
                    <button type="button" class="acct-btn" on:click=move |_| step.set(Step::None)>
                        "Cancel"
                    </button>
                </form>
            }
            .into_any(),
            Step::Remove => view! {
                <div class="acct-row__form" role="alert">
                    <span>
                        {format!(
                            "Remove {email} from this computer? Its mail here and its messages \
                             that wait for sending are deleted. The mail server keeps its copy.",
                        )}
                    </span>
                    <button
                        type="button"
                        class="acct-btn acct-btn--primary"
                        disabled=busy
                        on:click=move |_| run(Box::pin(host::remove_account(id)))
                    >
                        "Remove"
                    </button>
                    <button type="button" class="acct-btn" on:click=move |_| step.set(Step::None)>
                        "Keep"
                    </button>
                </div>
            }
            .into_any(),
        }
    };
    Some(view! {
        <li class="acct-row" class=("acct-row--attention", move || problem.with(Option::is_some))>
            <div class="acct-row__top">
                <span class="acct-row__mark" aria-hidden="true">{format::initial(name)}</span>
                <span class="acct-row__body">
                    <span class="acct-row__head">
                        <span class="acct-row__email">{email.clone()}</span>
                        <Show when=move || problem.with(Option::is_some)>
                            <span class="acct-chip acct-chip--attention">
                                <Glyph icon=Icon::Alert size=12 />
                                "Not working"
                            </span>
                        </Show>
                    </span>
                    <span class="acct-row__meta">{format!("{name} · {folders}")}</span>
                </span>
                {repair}
                <IconButton
                    tip="Remove"
                    icon=Icon::Trash
                    label=format!("Remove {email}")
                    disabled=busy
                    on:click=move |_| step.set(Step::Remove)
                />
            </div>
            {move || problem.get().map(|text| view! { <p class="acct-row__hint">{text}</p> })}
            {form}
            {move || error.get().map(|why| view! {
                <p class="compose__error" role="alert">{why}</p>
            })}
        </li>
    })
}
