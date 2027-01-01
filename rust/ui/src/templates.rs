//! Templates: the window that keeps them, and how one becomes a part of a message.

use crate::{
    app::Mail,
    draft::{Draft, recipients},
    host,
    icons::{Glyph, Icon, IconButton},
    modal::{Modal, focused},
};
use leptos::{html, prelude::*, task::spawn_local};
use nuvora_core::view::{Contact, Template};

/// The fields that the app fills in, and what they are called.
const FIELDS: [(&str, &str); 3] = [
    ("{first_name}", "First name"),
    ("{full_name}", "Full name"),
    ("{my_name}", "My name"),
];

impl Mail {
    pub fn load_templates(self) {
        self.run(async move {
            self.templates.set(host::templates().await?);
            Ok(())
        });
    }
}

/// Every `{field}` of a text, with its braces. Other braces are only text.
fn fields(text: &str) -> Vec<String> {
    let field = |rest: &str| {
        let (name, _) = rest.split_once('}')?;
        let word = !name.is_empty() && name.chars().all(|c| c.is_alphanumeric() || c == '_');
        word.then(|| format!("{{{name}}}"))
    };
    text.split('{').skip(1).filter_map(field).collect()
}

/// The name of the only recipient. With several there is no name that is right for all of them.
fn recipient(to: &str, contacts: &[Contact]) -> Option<String> {
    let [person] = <[String; 1]>::try_from(recipients(to)).ok()?;
    let (name, address) = match person.rsplit_once('<') {
        Some((name, address)) => (name, address.trim_end_matches('>')),
        None => ("", person.as_str()),
    };
    let known = || {
        let address = address.trim().to_lowercase();
        let known = contacts.iter().filter(|known| known.email == address);
        known.filter_map(|known| known.name.as_deref()).next()
    };
    let name = Some(name.trim()).filter(|name| !name.is_empty());
    let name = name.or_else(known)?.trim().trim_matches('"').trim();
    let name = name.replace(r#"\""#, "\"").replace(r"\\", r"\");
    // Many programs give the address as the name.
    (!name.is_empty() && !name.contains('@')).then_some(name)
}

/// The words a name may begin with, which are not the name itself.
const TITLES: [&str; 17] = [
    "mr", "mrs", "ms", "miss", "mx", "dr", "prof", "engr", "chief", "sir", "madam", "rev",
    "pastor", "imam", "alhaji", "alhaja", "hon",
];

fn is_title(word: &str) -> bool {
    let word = word.trim_end_matches('.').to_ascii_lowercase();
    TITLES.contains(&word.as_str())
}

/// The words that join two people named together, as in `Mr. and Mrs. Lee`.
fn is_joiner(word: &str) -> bool {
    matches!(
        word.trim_end_matches('.').to_ascii_lowercase().as_str(),
        "and" | "&"
    )
}

/// What to call somebody by. `Lee, Bo` has the family name first. A comma after several words can be
/// before a title or a kind of company too, and then only a person knows.
fn first_name(full: &str) -> Option<&str> {
    let (family, rest) = match full.split_once(',') {
        Some((family, rest)) => (family.trim(), rest),
        None => ("", full),
    };
    if family.contains(char::is_whitespace) {
        return None;
    }
    let mut words = rest.split_whitespace();
    let mut name = words.next()?;
    let mut skipped = false;
    while is_title(name) || (skipped && is_joiner(name)) {
        skipped = true;
        name = words.next()?;
    }
    // A title and a family name alone ("Dr. Lee", "Mr. and Mrs. Lee") leave the first name unknown,
    // as with no title.
    if skipped && family.is_empty() && words.next().is_none() {
        return None;
    }
    Some(name)
}

impl Draft {
    /// Fill a template in for this message. The subject takes its place at once when there is
    /// none yet; the text is the answer, because only the field knows where it goes.
    pub fn fill(&mut self, template: &Template, me: Option<&str>, contacts: &[Contact]) -> String {
        let full = recipient(&self.to, contacts);
        let first = full.as_deref().and_then(first_name);
        let known = [first, full.as_deref(), me];
        let known = FIELDS.iter().map(|(field, _)| *field).zip(known);
        let known: Vec<_> = known
            .filter_map(|(field, value)| Some((field, value?)))
            .collect();
        let mut filled = |text: &str| {
            let blank = fields(text).into_iter();
            let blank = blank.filter(|field| known.iter().all(|(known, _)| known != field));
            self.blanks.extend(blank);
            known.iter().fold(text.to_owned(), |text, (field, value)| {
                text.replace(field, value)
            })
        };
        let text = filled(&template.text);
        if self.subject.trim().is_empty() {
            self.subject = filled(&template.subject);
        }
        text
    }

    /// A stored draft does not say which fields came from a template, but the templates know.
    pub fn expect_fields(&mut self, templates: &[Template]) {
        let texts = templates
            .iter()
            .flat_map(|known| [&known.subject, &known.text]);
        self.blanks = texts.flat_map(|text| fields(text)).collect();
    }

    /// The fields that a person still has to fill in. Braces that came from no template are only
    /// text.
    pub fn unfilled(&self) -> Vec<String> {
        let mut left: Vec<String> = Vec::new();
        for blank in &self.blanks {
            let here = self.subject.contains(blank) || self.body.contains(blank);
            if here && !left.contains(blank) {
                left.push(blank.clone());
            }
        }
        left
    }
}

/// Put `text` where the cursor is. The answer is the whole text of the field.
pub fn insert(field: &web_sys::HtmlTextAreaElement, text: &str) -> String {
    let start = field.selection_start().ok().flatten().unwrap_or(0);
    let _ = field.set_range_text(text);
    select(field, start + length(text), 0);
    field.value()
}

/// Show a person where `text` is.
pub fn point_at(field: &web_sys::HtmlTextAreaElement, text: &str) {
    let value = field.value();
    if let Some((before, _)) = value.split_once(text) {
        select(field, length(before), length(text));
    }
}

fn select(field: &web_sys::HtmlTextAreaElement, start: u32, length: u32) {
    let _ = field.focus();
    let _ = field.set_selection_range(start, start + length);
}

/// The browser counts in UTF-16.
fn length(text: &str) -> u32 {
    text.encode_utf16().count().try_into().unwrap_or(u32::MAX)
}

#[component]
pub fn TemplatesWindow(mail: Mail, #[prop(into)] leave: Callback<()>) -> impl IntoView {
    let editing = RwSignal::new(None::<Template>);
    let error = RwSignal::new(None::<String>);
    let run = move |action: host::Pending| {
        spawn_local(async move {
            let done = action.await;
            if done.is_ok() {
                editing.set(None);
            }
            error.set(done.err());
            mail.load_templates();
        });
    };
    let edit = move |template: Option<Template>| {
        error.set(None);
        editing.set(template);
    };
    let title = Signal::derive(move || match editing.get() {
        None => "Templates",
        Some(Template { id: None, .. }) => "New template",
        Some(_) => "Edit template",
    });
    let item = move |template: Template| {
        let id = template.id;
        let name = template.name.clone();
        view! {
            <li class="rules__item">
                <span class="rules__item-body">
                    <span class="rules__item-name">{name.clone()}</span>
                    <span class="rules__item-summary">{template.text.clone()}</span>
                </span>
                <span class="rules__item-actions">
                    <IconButton
                        tip="Edit"
                        icon=Icon::Pen
                        label=format!("Edit {name}")
                        on:click=move |_| edit(Some(template.clone()))
                    />
                    <IconButton
                        tip="Delete"
                        icon=Icon::Trash
                        class="icon-btn icon-btn--danger"
                        label=format!("Delete {name}")
                        on:click=move |_| if let Some(id) = id {
                            run(Box::pin(host::delete_template(id)));
                        }
                    />
                </span>
            </li>
        }
    };
    let list = move || {
        let list = mail.templates.get();
        if list.is_empty() {
            return view! {
                <li class="templates__empty">
                    <span class="rules__item-name">"No templates yet."</span>
                    <span class="rules__item-summary">
                        "A template is a text that you write once and put into messages."
                    </span>
                </li>
            }
            .into_any();
        }
        list.into_iter().map(item).collect_view().into_any()
    };
    // From the editor the way out is the list.
    let back = move |()| match editing.with_untracked(Option::is_some) {
        true => edit(None),
        false => leave.run(()),
    };
    view! {
        <Modal title class="rules templates" leave=back>
            {move || error.get().map(|why| view! {
                <p class="compose__error" role="alert">{why}</p>
            })}
            {move || match editing.get() {
                Some(template) => view! {
                    <Editor
                        template
                        save=move |template| run(Box::pin(host::save_template(template)))
                        cancel=move |()| edit(None)
                    />
                }
                .into_any(),
                None => view! {
                    <div class="rules__list-wrap">
                        <ul class="rules__list">{list}</ul>
                        <footer class="compose__footer">
                            <button
                                type="button"
                                class="compose__attach templates__new"
                                on:click=move |_| edit(Some(Template::default()))
                            >
                                <Glyph icon=Icon::Plus size=14 />
                                "New template"
                            </button>
                        </footer>
                    </div>
                }
                .into_any(),
            }}
        </Modal>
    }
}

#[component]
fn Editor(
    template: Template,
    #[prop(into)] save: Callback<Template>,
    #[prop(into)] cancel: Callback<()>,
) -> impl IntoView {
    let text = NodeRef::<html::Textarea>::new();
    let first = template.clone();
    let draft = RwSignal::new(template);
    let fields = FIELDS.map(|(field, name)| {
        let add = move |_| {
            if let Some(text) = text.get_untracked() {
                let text = insert(&text, field);
                draft.update(|draft| draft.text = text);
            }
        };
        view! {
            <button type="button" class="templates__field" on:click=add>{name}</button>
        }
    });
    view! {
        <form
            class="rules__editor templates__editor"
            on:submit=move |event| {
                event.prevent_default();
                save.run(draft.get_untracked());
            }
        >
            <label>
                <span>"Name"</span>
                <input
                    type="text"
                    class="compose__input"
                    placeholder="Untitled template"
                    value=first.name
                    use:focused
                    on:input:target=move |event| {
                        let name = event.target().value();
                        draft.update(|draft| draft.name = name);
                    }
                />
            </label>
            <label>
                <span>"Subject"</span>
                <input
                    type="text"
                    class="compose__input"
                    aria-describedby="template-subject-hint"
                    value=first.subject
                    on:input:target=move |event| {
                        let subject = event.target().value();
                        draft.update(|draft| draft.subject = subject);
                    }
                />
            </label>
            <p id="template-subject-hint" class="templates__hint">
                "Used only when the message has no subject yet."
            </p>
            <label>
                <span>"Text"</span>
                <textarea
                    class="compose__body"
                    aria-describedby="template-text-hint"
                    prop:value=first.text
                    node_ref=text
                    on:input:target=move |event| {
                        let text = event.target().value();
                        draft.update(|draft| draft.text = text);
                    }
                ></textarea>
            </label>
            <div class="templates__fields" role="group" aria-label="Insert">
                <span class="templates__hint">"Insert:"</span>
                {fields.into_iter().collect_view()}
            </div>
            <p id="template-text-hint" class="templates__hint">
                "Nuvora fills these in. You can write others, for example {month}, and fill them \
                 in yourself."
            </p>
            <footer class="compose__footer">
                <span class="compose__spacer"></span>
                <button type="button" class="compose__cancel" on:click=move |_| cancel.run(())>
                    "Cancel"
                </button>
                <button type="submit" class="compose__send">"Save"</button>
            </footer>
        </form>
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn invoice() -> Template {
        Template {
            id: Some(1),
            name: "Invoice sent".into(),
            subject: "Invoice for {month}".into(),
            text: "Hello {first_name},\nthe invoice for {month} is attached.\n{my_name}".into(),
        }
    }

    #[test]
    fn a_template_is_filled_in_and_says_what_is_left() {
        let mut draft = Draft::new(Some(1));
        draft.to = "Ann Example <ann@example.test>".into();
        draft.body = draft.fill(&invoice(), Some("John Doe"), &[]);
        assert_eq!(
            draft.body,
            "Hello Ann,\nthe invoice for {month} is attached.\nJohn Doe"
        );
        assert_eq!(draft.subject, "Invoice for {month}");
        assert_eq!(draft.unfilled(), ["{month}"]);

        draft.body = draft.body.replace("{month}", "May");
        assert_eq!(draft.unfilled(), ["{month}"]);
        draft.subject = "Yours".into();
        assert!(draft.unfilled().is_empty());

        // A subject that is there stays, and its fields are nobody's.
        draft.fill(&invoice(), None, &[]);
        assert_eq!(draft.subject, "Yours");
        // Braces that a person has written themselves stop nothing.
        draft.body = "fn main() {} and {other}".into();
        assert!(draft.unfilled().is_empty());
    }

    #[test]
    fn a_stored_draft_still_knows_its_fields() {
        let mut draft = Draft::new(Some(1));
        draft.body = "For {month} and {year}".into();
        draft.expect_fields(&[invoice()]);
        assert_eq!(draft.unfilled(), ["{month}"]);
    }

    #[test]
    fn nobody_is_called_by_a_wrong_name() {
        let contacts = [Contact {
            email: "bo@example.test".into(),
            name: Some("Bo Lee".into()),
            ..Contact::default()
        }];
        let name = |to| recipient(to, &contacts);
        assert_eq!(name("Bo@example.test").as_deref(), Some("Bo Lee"));
        assert_eq!(
            name(r#""Lee, \"Bo\" <EU>" <bo@example.test>"#).as_deref(),
            Some(r#"Lee, "Bo" <EU>"#)
        );
        assert_eq!(
            name("\"Ann E\" <ann@example.test>").as_deref(),
            Some("Ann E")
        );
        assert_eq!(name("cy@example.test"), None);
        assert_eq!(name("cy@example.test <cy@example.test>"), None);
        assert_eq!(name("Ann <ann@example.test>, bo@example.test"), None);
        assert_eq!(name(""), None);
    }

    #[test]
    fn a_first_name_can_come_last() {
        for (full, first) in [
            ("Ann Example", Some("Ann")),
            ("Ann", Some("Ann")),
            ("Lee, Bo", Some("Bo")),
            ("Коваль, Олена Іванівна", Some("Олена")),
            ("John Doe, Jr.", None),
            ("Example,", None),
            ("Dr. Ann Lee", Some("Ann")),
            ("Dr. Lee", None),
            ("Mr. Bo Lee", Some("Bo")),
            ("Mrs Ola", None),
            ("Ms. Ada Nwosu", Some("Ada")),
            ("Miss Chi Obi", Some("Chi")),
            ("Mx. Sam Dee", Some("Sam")),
            ("Prof. Ada Obi", Some("Ada")),
            ("Engr. Emeka Obi", Some("Emeka")),
            ("Chief Bola Obi", Some("Bola")),
            ("Sir Kemi Obi", Some("Kemi")),
            ("Madam Ngozi Obi", Some("Ngozi")),
            ("Rev. John Obi", Some("John")),
            ("Pastor Grace Obi", Some("Grace")),
            ("Imam Musa Obi", Some("Musa")),
            ("Alhaji Bello Obi", Some("Bello")),
            ("Alhaja Titi Obi", Some("Titi")),
            ("Hon. Ruth Obi", Some("Ruth")),
            // Two people named together, or a title and a conjunction, leave no first name to find.
            ("Mr. & Mrs. Lee", None),
            ("Mr. and Mrs. Lee", None),
            ("Mr. and Mrs. Bo Lee", Some("Bo")),
        ] {
            assert_eq!(first_name(full), first, "{full}");
        }
        let mut draft = Draft::new(Some(1));
        draft.to = "\"Lee, Bo\" <bo@example.test>".into();
        assert!(draft.fill(&invoice(), None, &[]).starts_with("Hello Bo,"));
    }

    #[test]
    fn only_words_in_braces_are_fields() {
        let found = fields("{a} {} { b } {місяць} {c_1}} {open {d}");
        assert_eq!(found, ["{a}", "{місяць}", "{c_1}", "{d}"]);
    }
}
