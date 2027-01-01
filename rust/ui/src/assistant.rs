//! The tab that connects a language model. Nothing is asked before a person turns it on.

use crate::{
    app::{Mail, soon},
    format::{self, Local},
    host,
    icons::{Glyph, Icon},
    modal::Modal,
    settings::{Choice, focus},
};
use leptos::{ev::SubmitEvent, html, prelude::*, task::spawn_local};
use nuvora_core::view::{Assistant, AssistantProvider as Provider, FoundAgent};

/// Where Ollama listens.
const LOCAL: &str = "http://localhost:11434/v1";

/// The choice next to the found agents. No command is one capital letter.
const OTHER: &str = "A";

/// The models that came, and when.
type List = host::Answer<(Vec<String>, i64)>;

/// What the row of the connection says.
fn connection(list: Option<&List>, here: bool, now: Local) -> String {
    match list {
        None => "Checking…".into(),
        // An agent may keep its models to itself.
        Some(Ok((models, _))) if models.is_empty() && !here => {
            "Works, but there are no models yet.".into()
        }
        Some(Ok((_, at))) => {
            format!("Works. Checked {}.", format::past_time(Local::at(*at), now))
        }
        Some(Err(why)) => why.clone(),
    }
}

/// The models to choose from. The chosen one stays, although the list may be without it.
fn choices(list: Option<&List>, model: &str) -> Vec<String> {
    let mut models = match list {
        Some(Ok((models, _))) => models.clone(),
        _ => Vec::new(),
    };
    if !model.is_empty() && !models.iter().any(|one| one == model) {
        models.insert(0, model.to_owned());
    }
    models
}

fn now() -> i64 {
    js_sys::Date::now() as i64
}

/// The control that took the place of the one that was used.
fn to_key() {
    soon(|| {
        let first = ".assistant__key :is(input, button)";
        focus(document().query_selector(first).ok().flatten());
    });
}

#[component]
pub fn AssistantWindow(mail: Mail, #[prop(into)] leave: Callback<()>) -> impl IntoView {
    // With it, whether there is a key.
    let known = RwSignal::new(None::<(Assistant, bool)>);
    let list = RwSignal::new(None::<List>);
    let agents = RwSignal::new(None::<Vec<FoundAgent>>);
    // "Another program" is chosen, although there is no command yet.
    let another = RwSignal::new(false);
    let error = RwSignal::new(None::<String>);
    let refused = RwSignal::new(None::<String>);
    let replacing = RwSignal::new(false);
    let busy = RwSignal::new(false);
    // Only the answer to the last question counts.
    let asked = StoredValue::new(0);

    let on = Memo::new(move |_| known.with(|known| known.as_ref().is_some_and(|known| known.0.on)));
    let provider = Memo::new(move |_| {
        known.with(|known| {
            known
                .as_ref()
                .map(|known| known.0.provider)
                .unwrap_or_default()
        })
    });
    let own = move || provider.get() == Provider::Own;
    let key = Memo::new(move |_| known.with(|known| known.as_ref().is_some_and(|known| known.1)));
    let model = Memo::new(move |_| {
        known.with(|known| {
            known
                .as_ref()
                .map(|known| known.0.model.clone())
                .unwrap_or_default()
        })
    });
    let here = move || provider.get() == Provider::Agent;
    let command = Memo::new(move |_| {
        known.with(|known| {
            known
                .as_ref()
                .map(|known| known.0.command.clone())
                .unwrap_or_default()
        })
    });
    let agent = Memo::new(move |_| {
        agents.with(|agents| {
            let mut agents = agents.iter().flatten();
            command.with(|command| agents.find(|agent| agent.command == *command).cloned())
        })
    });
    let other = Memo::new(move |_| {
        let none = agents.with(|agents| agents.as_ref().map(Vec::is_empty));
        none.is_some_and(|none| {
            agent.with(Option::is_none)
                && (none || another.get() || command.with(|command| !command.is_empty()))
        })
    });
    let ready = Memo::new(move |_| {
        on.get()
            && match provider.get() {
                Provider::Own => true,
                Provider::Agent => command.with(|command| !command.is_empty()),
                _ => key.get(),
            }
    });

    let check = move || {
        asked.update_value(|asked| *asked += 1);
        // The window may be closed by now.
        let Some(this) = asked.try_get_value() else {
            return;
        };
        list.set(None);
        let look = on.get_untracked() && provider.get_untracked() == Provider::Agent;
        let ready = ready.get_untracked();
        spawn_local(async move {
            if look {
                let found = host::assistant_agents().await.unwrap_or_default();
                if asked.try_get_value() != Some(this) {
                    return;
                }
                agents.set(Some(found));
            }
            if !ready {
                return;
            }
            let answer = host::assistant_models().await;
            if asked.try_get_value() == Some(this) {
                list.set(Some(answer.map(|models| (models, now()))));
            }
        });
    };
    spawn_local(async move {
        match host::assistant().await {
            Ok(assistant) => {
                known.set(Some(assistant));
                check();
            }
            Err(why) => error.set(Some(why)),
        }
    });
    let save = move |change: Box<dyn FnOnce(&mut Assistant)>| {
        let Some((before, _)) = known.get_untracked() else {
            return;
        };
        let mut assistant = before.clone();
        change(&mut assistant);
        busy.set(true);
        error.set(None);
        refused.set(None);
        spawn_local(async move {
            let answer = host::save_assistant(assistant).await;
            mail.load_assistant();
            match answer {
                Ok(saved) => {
                    let same = Assistant {
                        model: before.model.clone(),
                        ..saved.0.clone()
                    } == before;
                    known.set(Some(saved));
                    if !same {
                        replacing.set(false);
                        check();
                    }
                }
                Err(why) => {
                    // The control goes back to what counts. A typed address stays to be mended.
                    known.update(|_| {});
                    error.set(Some(why));
                }
            }
            busy.set(false);
        });
    };

    let field = NodeRef::<html::Input>::new();
    let save_key = move |event: SubmitEvent| {
        event.prevent_default();
        let Some(field) = field.get_untracked().filter(|_| !busy.get_untracked()) else {
            return;
        };
        let typed = field.value();
        busy.set(true);
        refused.set(None);
        asked.update_value(|asked| *asked += 1);
        spawn_local(async move {
            let answer = host::save_assistant_key(typed).await;
            mail.load_assistant();
            match answer {
                Ok(models) => {
                    replacing.set(false);
                    list.set(Some(Ok((models, now()))));
                    known.update(|known| {
                        if let Some(known) = known {
                            known.1 = true;
                        }
                    });
                }
                Err(why) => refused.set(Some(why)),
            }
            busy.set(false);
            to_key();
        });
    };
    let remove_key = move |_| {
        busy.set(true);
        refused.set(None);
        spawn_local(async move {
            let answer = host::remove_assistant_key().await;
            mail.load_assistant();
            match answer {
                Ok(()) => {
                    known.update(|known| {
                        if let Some(known) = known {
                            known.1 = false;
                        }
                    });
                    check();
                }
                Err(why) => refused.set(Some(why)),
            }
            busy.set(false);
            to_key();
        });
    };

    let entering = Memo::new(move |_| !key.get() || replacing.get());
    let key_row = move || {
        let control = match entering.get() {
            true => view! {
                <form class="assistant__control assistant__key" on:submit=save_key>
                    <input
                        type="password"
                        class="compose__input"
                        aria-label="API key"
                        aria-invalid=move || refused.with(Option::is_some).to_string()
                        aria-describedby="assistant-refused"
                        autocomplete="off"
                        placeholder=move || if own() { "Optional" } else { "" }
                        readonly=busy
                        node_ref=field
                    />
                    <button type="submit" class="cal-btn cal-btn--primary" disabled=busy>
                        "Save"
                    </button>
                </form>
            }
            .into_any(),
            false => view! {
                <div class="assistant__key">
                    <span class="assistant__saved">"Saved"</span>
                    <button
                        type="button"
                        class="cal-btn"
                        disabled=busy
                        on:click=move |_| {
                            replacing.set(true);
                            to_key();
                        }
                    >
                        "Replace"
                    </button>
                    <button
                        type="button"
                        class="cal-btn assistant__remove"
                        disabled=busy
                        on:click=remove_key
                    >
                        "Remove"
                    </button>
                </div>
            }
            .into_any(),
        };
        let text = move || match entering.get() {
            false => "Saved in the password store of this computer.",
            true if own() => "Leave it empty if the server does not ask for one.",
            true => "It goes to the password store of this computer, not to a file.",
        };
        view! {
            <Row name="API key" text=Signal::derive(move || text().to_owned())>{control}</Row>
            {move || refused.get().map(|why| view! { <Refusal id="assistant-refused" why /> })}
        }
    };
    let address_row =
        move || {
            own().then(|| view! {
            <hr class="settings-modal__line" />
            <Row name="Address" text="Ollama and LM Studio run on this computer.".to_owned()>
                <input
                    type="url"
                    class="compose__input assistant__control"
                    aria-label="Address"
                    spellcheck="false"
                    readonly=busy
                    prop:value=known.with_untracked(|known| {
                        known.as_ref().map(|known| known.0.address.clone()).unwrap_or_default()
                    })
                    on:change:target=move |event| {
                        let address = event.target().value();
                        save(Box::new(move |assistant| assistant.address = address));
                    }
                />
            </Row>
        })
        };
    let agent_options = move || {
        let chosen = agent.get();
        let other = other.get();
        view! {
            {(chosen.is_none() && !other).then(|| view! {
                <option value="" disabled selected=true>"Choose an agent"</option>
            })}
            {agents
                .get()
                .into_iter()
                .flatten()
                .map(|one| {
                    let selected = chosen.as_ref() == Some(&one);
                    view! { <option value=one.command selected=selected>{one.name}</option> }
                })
                .collect_view()}
            <option value=OTHER selected=other>"Another program"</option>
        }
    };
    let choose_agent = move |event: web_sys::Event| {
        let value = event_target_value(&event);
        another.set(value == OTHER);
        save(Box::new(move |assistant| {
            assistant.command = if value == OTHER { String::new() } else { value };
        }));
    };
    let agent_row = move || {
        here().then(|| view! {
            <hr class="settings-modal__line" />
            <Row
                name="Agent"
                text="Those that Nuvora has found on this computer, or another program.".to_owned()
            >
                <span class="onb-select assistant__control">
                    <select
                        class="compose__input"
                        aria-label="Agent"
                        disabled=move || busy.get() || agents.with(Option::is_none)
                        on:change=choose_agent
                    >
                        {agent_options}
                    </select>
                    <span class="onb-select__glyph"><Glyph icon=Icon::ChevronDown size=16 /></span>
                </span>
            </Row>
            {move || other.get().then(|| view! {
                <hr class="settings-modal__line" />
                <Row
                    name="Command"
                    text="As in a terminal. It has to speak the Agent Client Protocol.".to_owned()
                >
                    <input
                        type="text"
                        class="compose__input assistant__control"
                        aria-label="Command"
                        autocomplete="off"
                        autocapitalize="off"
                        spellcheck="false"
                        readonly=busy
                        prop:value=command.get_untracked()
                        on:change:target=move |event| {
                            let command = event.target().value();
                            save(Box::new(move |assistant| assistant.command = command));
                        }
                    />
                </Row>
            })}
        })
    };
    let models = move || {
        let chosen = model.get();
        let here = here();
        let models = list.with(|list| choices(list.as_ref(), &chosen));
        view! {
            <option value="" disabled=!here selected=chosen.is_empty()>
                {if here { "As set in the agent" } else { "Choose a model" }}
            </option>
            {models
                .into_iter()
                .map(|model| {
                    let selected = model == chosen;
                    view! { <option value=model.clone() selected=selected>{model.clone()}</option> }
                })
                .collect_view()}
        }
    };
    let failed = move || list.with(|list| matches!(list, Some(Err(_))));
    let model_row = move || {
        // Without its other program the agent cannot say anything.
        let whole = agent.with(|agent| agent.as_ref().is_none_or(|agent| agent.needs.is_none()));
        (whole || !here()).then(|| view! {
            <hr class="settings-modal__line" />
            <Row name="Model" text=Signal::derive(move || {
                let from = match provider.get() {
                    Provider::Own => "server",
                    Provider::Agent => "agent",
                    _ => "provider",
                };
                format!("The list comes from the {from}.")
            })>
                <span class="onb-select assistant__control">
                    <select
                        class="compose__input"
                        aria-label="Model"
                        disabled=busy
                        on:change:target=move |event| {
                            let model = event.target().value();
                            save(Box::new(move |assistant| assistant.model = model));
                        }
                    >
                        {models}
                    </select>
                    <span class="onb-select__glyph"><Glyph icon=Icon::ChevronDown size=16 /></span>
                </span>
            </Row>
        })
    };
    let rest = move || {
        ready.get().then(|| view! {
            {model_row}
            <hr class="settings-modal__line" />
            <div class="assistant__row assistant__row--short">
                <div class="settings-modal__copy">
                    <span class="settings-modal__name">"Connection"</span>
                    <span
                        class="settings-modal__text"
                        class=("assistant__failed", failed)
                        role="status"
                    >
                        {move || list.with(|list| connection(list.as_ref(), here(), Local::at(now())))}
                    </span>
                </div>
                <button
                    type="button"
                    class="cal-btn"
                    disabled=move || busy.get() || list.with(Option::is_none)
                    on:click=move |_| check()
                >
                    "Check"
                </button>
            </div>
            <p class="settings-modal__note assistant__note" role="note">
                <Glyph icon=Icon::Lock size=16 />
                <span>{move || match provider.get() {
                    Provider::Own => "The text of the conversation goes to the server at this \
                                      address. What happens to it there depends on the server and \
                                      the model.".to_owned(),
                    Provider::Agent => format!(
                        "The text of the conversation goes to {} and on to the service it uses. \
                         Check that the terms of that service allow this.",
                        agent.get().map_or("this program".into(), |agent| agent.name)
                    ),
                    provider => format!(
                        "When you press an assistant button, the text of that conversation goes to \
                         {}. Attachments never do.",
                        provider.name()
                    ),
                }}</span>
            </p>
        })
    };
    let choose_provider = move |event: web_sys::Event| {
        let name = event_target_value(&event);
        let Some(provider) = Provider::ALL.into_iter().find(|one| one.name() == name) else {
            return;
        };
        another.set(false);
        save(Box::new(move |assistant| {
            assistant.provider = provider;
            if provider == Provider::Own && assistant.address.is_empty() {
                assistant.address = LOCAL.into();
            }
        }));
    };
    view! {
        <Modal title="Assistant" class="settings-modal" leave>
            <div class="compose__form settings-modal__body">
                <Choice
                    name="AI assistant"
                    text=Signal::derive(move || match on.get() {
                        true => "Summarizes conversations and drafts replies, only when you ask.",
                        false => "It is off. Nuvora sends nothing to an AI provider, and no \
                                  assistant buttons are shown.",
                    })
                    on=on
                    disabled=Signal::derive(move || {
                        busy.get() || known.with(Option::is_none)
                    })
                    choose=move |on| save(Box::new(move |assistant| assistant.on = on))
                />
                {move || on.get().then(|| view! {
                    <hr class="settings-modal__line" />
                    <Row name="Provider" text=Signal::derive(move || match provider.get() {
                        Provider::Own => "A model on this computer, or any server with an \
                                          OpenAI-compatible API.".to_owned(),
                        Provider::Agent => "An agent that you have installed, with your own \
                                            sign-in or subscription.".to_owned(),
                        _ => "You use your own account there. The provider may charge you."
                            .to_owned(),
                    })>
                        <span class="onb-select assistant__control">
                            <select
                                class="compose__input"
                                aria-label="Provider"
                                disabled=busy
                                prop:value=move || {
                                    known.track();
                                    provider.get().name()
                                }
                                on:change=choose_provider
                            >
                                {Provider::ALL.map(|one| view! {
                                    <option
                                        value=one.name()
                                        selected=one == provider.get_untracked()
                                    >
                                        {one.name()}
                                    </option>
                                }).collect_view()}
                            </select>
                            <span class="onb-select__glyph">
                                <Glyph icon=Icon::ChevronDown size=16 />
                            </span>
                        </span>
                    </Row>
                    {address_row}
                    {agent_row}
                    {move || error.get().map(|why| view! { <Refusal id="assistant-error" why /> })}
                    {move || (!here()).then(|| view! {
                        <hr class="settings-modal__line" />
                        {key_row}
                    })}
                    {rest}
                })}
                {move || (!on.get()).then(|| error.get()).flatten().map(|why| view! {
                    <Refusal id="assistant-error" why />
                })}
            </div>
        </Modal>
    }
}

#[component]
pub fn Row(
    name: &'static str,
    #[prop(into)] text: Signal<String>,
    /// What is on the right stays there in a narrow window.
    #[prop(optional)]
    short: bool,
    children: Children,
) -> impl IntoView {
    view! {
        <div class="assistant__row" class:assistant__row--short=short>
            <div class="settings-modal__copy">
                <span class="settings-modal__name">{name}</span>
                <span class="settings-modal__text">{text}</span>
            </div>
            {children()}
        </div>
    }
}

#[component]
pub fn Refusal(id: &'static str, why: String) -> impl IntoView {
    view! {
        <p id=id class="settings-modal__note assistant__refusal" role="alert">
            <Glyph icon=Icon::Alert size=16 />
            <span>{why}</span>
        </p>
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_chosen_model_stays_when_the_list_does_not_have_it() {
        let list = Ok((vec!["a".to_owned(), "b".to_owned()], 0));
        assert_eq!(choices(Some(&list), "b"), ["a", "b"]);
        assert_eq!(choices(Some(&list), "old"), ["old", "a", "b"]);
        assert_eq!(choices(Some(&list), ""), ["a", "b"]);
        assert_eq!(choices(Some(&Err("no".into())), "b"), ["b"]);
        assert!(choices(None, "").is_empty());
    }
}
