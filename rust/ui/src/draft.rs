//! A message being written, and how a reply is made from the message it answers. No DOM here, so
//! plain tests cover it.

use nuvora_core::{
    Address, ComposedAttachment, ComposedMessage, StoredDraft,
    view::{PickedFile, ReplyContext, Signature, UnsentSend},
    without_prefixes,
};

const PARTIAL: &str = "The mail server did not answer, so other recipients may be missing. Check \
                       them before you send.";

#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct Draft {
    pub account: Option<i64>,
    pub to: String,
    pub cc: String,
    pub bcc: String,
    pub subject: String,
    pub body: String,
    pub files: Vec<PickedFile>,
    pub in_reply_to: Option<String>,
    pub references: Option<String>,
    pub signature: Signed,
    /// When to remind about the message if nobody has replied.
    pub remind_at: Option<i64>,
    /// Sent later, it stays here if somebody replies first.
    pub unless_reply: bool,
    /// The fields that came with templates and wait for a person: `{month}`.
    pub blanks: Vec<String>,
    /// The stored draft that this message replaces, saved or sent.
    pub origin: Option<StoredDraft>,
    /// What a person should know before they go on.
    pub note: Option<&'static str>,
}

/// Which signature goes under a message.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum Signed {
    /// The default one of the account, whichever account that becomes.
    #[default]
    Default,
    With(i64),
    Without,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Reply {
    Sender,
    All,
    Forward,
}

impl Draft {
    pub fn new(account: Option<i64>) -> Self {
        Self {
            account,
            ..Self::default()
        }
    }

    /// `date` is the original's date as text.
    pub fn answer(original: ReplyContext, reply: Reply, date: Option<String>) -> Self {
        let mut draft = Self::new(Some(original.account_id));
        draft.note = (original.partial && reply == Reply::All).then_some(PARTIAL);
        let subject = original.subject.as_deref().unwrap_or("").trim();
        if reply == Reply::Forward {
            let subject = without_prefixes(subject, &FORWARDS);
            draft.subject = format!("Fwd: {subject}");
            draft.body = forwarded(&original, date);
            return draft;
        }
        draft.subject = format!("Re: {}", without_prefixes(subject, &REPLIES));
        draft.body = quoted(&original, date);
        // Writing again after one's own message is not writing to oneself.
        let own = original.from.iter().any(|from| {
            let me = &original.account_email;
            from.address.eq_ignore_ascii_case(me) && !original.to.is_empty()
        });
        let to = match original.reply_to.is_empty() {
            _ if own => &original.to,
            true => &original.from,
            false => &original.reply_to,
        };
        draft.to = addresses(to);
        if reply == Reply::All {
            let mut known: Vec<_> = to.iter().map(|to| to.address.to_lowercase()).collect();
            known.push(original.account_email.to_lowercase());
            let mut others = Vec::new();
            for other in original.to.iter().chain(&original.cc) {
                let address = other.address.to_lowercase();
                if !known.contains(&address) {
                    known.push(address);
                    others.push(other.clone());
                }
            }
            draft.cc = addresses(&others);
        }
        if let Some(id) = original.message_id.filter(|id| !id.is_empty()) {
            let before = original.references.unwrap_or_default();
            draft.references = Some(format!("{} {id}", before.trim()).trim().to_owned());
            draft.in_reply_to = Some(id);
        }
        draft
    }

    /// Go on with a stored draft.
    pub fn resume(id: i64, stored: ReplyContext, files: Vec<PickedFile>) -> Self {
        Self {
            account: Some(stored.account_id),
            to: addresses(&stored.to),
            cc: addresses(&stored.cc),
            bcc: addresses(&stored.bcc),
            subject: stored.subject.unwrap_or_default(),
            body: stored.body_text.unwrap_or_default(),
            files,
            in_reply_to: stored
                .references
                .as_deref()
                .and_then(|ids| ids.split_whitespace().last())
                .map(str::to_owned),
            references: stored.references,
            // Saving must not replace a draft that could not be read whole.
            origin: (!stored.partial).then_some(StoredDraft {
                id,
                message_id: stored.message_id,
            }),
            note: stored.partial.then_some(PARTIAL),
            signature: Signed::Without,
            remind_at: None,
            unless_reply: false,
            blanks: Vec::new(),
        }
    }

    pub fn from_queue(send: UnsentSend) -> Self {
        let message = send.message;
        let file = |file: ComposedAttachment| {
            Some(PickedFile {
                path: file.path?,
                filename: file.filename,
                size: None,
            })
        };
        Self {
            account: Some(send.account_id),
            to: message.to.join(", "),
            cc: message.cc.join(", "),
            bcc: message.bcc.join(", "),
            subject: message.subject,
            body: message.text.unwrap_or_default(),
            files: message.attachments.into_iter().filter_map(file).collect(),
            in_reply_to: message.in_reply_to,
            references: message.references,
            origin: message.draft,
            note: None,
            signature: Signed::Without,
            remind_at: message.remind_at,
            unless_reply: message.unless_reply.is_some(),
            blanks: Vec::new(),
        }
    }

    /// Put `text` above what is quoted.
    pub fn with_text(mut self, text: &str) -> Self {
        let text = text.trim();
        if !text.is_empty() {
            self.body = format!("{text}{}", self.body);
        }
        self
    }

    pub fn signature<'a>(&self, known: &'a [Signature]) -> Option<&'a Signature> {
        known.iter().find(|known| match self.signature {
            Signed::Default => known.is_default && Some(known.account_id) == self.account,
            Signed::With(id) => known.id == Some(id),
            Signed::Without => false,
        })
    }

    /// The text of a stored message ends with its signature. Take it out again, so that it can be
    /// changed and is not added twice.
    pub fn unsigned(mut self, known: &[Signature]) -> Self {
        let body = self.body.replace("\r\n", "\n");
        let found = known.iter().find_map(|known| {
            let same = Some(known.account_id) == self.account;
            let end = format!("{SEPARATOR}{}", known.text.replace("\r\n", "\n"));
            let body = body.trim_end().strip_suffix(end.trim_end());
            body.filter(|_| same)
                .map(|body| (body.to_owned(), known.id))
        });
        if let Some((body, Some(id))) = found {
            self.body = body;
            self.signature = Signed::With(id);
        }
        self
    }

    /// The finished message. With a signature it has a formatted form too.
    pub fn message(&self, known: &[Signature]) -> ComposedMessage {
        let signature = self.signature(known);
        let html = signature.map(|signature| {
            let body = self.body.replace('&', "&amp;").replace('<', "&lt;");
            format!("<div>{}</div><br>{}", laid_out(&body), signature.html)
        });
        let text = match signature {
            Some(signature) => format!("{}{SEPARATOR}{}", self.body, signature.text),
            None => self.body.clone(),
        };
        ComposedMessage {
            html,
            to: recipients(&self.to),
            cc: recipients(&self.cc),
            bcc: recipients(&self.bcc),
            subject: self.subject.clone(),
            text: Some(text),
            attachments: self
                .files
                .iter()
                .map(|file| ComposedAttachment {
                    filename: file.filename.clone(),
                    path: Some(file.path.clone()),
                    ..ComposedAttachment::default()
                })
                .collect(),
            in_reply_to: self.in_reply_to.clone(),
            references: self.references.clone(),
            remind_at: self.remind_at,
            // The engine puts the date in.
            unless_reply: self.unless_reply.then_some(0),
            draft: self.origin.clone(),
            ..ComposedMessage::default()
        }
    }

    /// Why this cannot be sent yet. Whether an address is right is for the server to say.
    pub fn problem(&self) -> Option<&'static str> {
        if self.account.is_none() {
            return Some("Choose an account to send from.");
        }
        let lists = [&self.to, &self.cc, &self.bcc];
        lists
            .iter()
            .all(|list| recipients(list).is_empty())
            .then_some("Add at least one recipient.")
    }

    pub fn attach(&mut self, files: Vec<PickedFile>) {
        for file in files {
            if self.files.iter().all(|known| known.path != file.path) {
                self.files.push(file);
            }
        }
    }
}

/// Text for HTML with its lines and its spaces. HTML shows several spaces as one, and none at the
/// beginning of a line. Every other one stays a plain space, so that a long line can still break.
fn laid_out(text: &str) -> String {
    let lines = text.split('\n').map(|line| {
        let line = match line.strip_prefix(' ') {
            Some(rest) => format!("&nbsp;{rest}"),
            None => line.to_owned(),
        };
        line.replace("  ", " &nbsp;")
    });
    lines.collect::<Vec<_>>().join("<br>")
}

/// How mail programs know a signature (RFC 3676).
const SEPARATOR: &str = "\n\n-- \n";

/// Whether a character ends an entry, asked for one after the other. A comma inside a quoted name
/// does not: `"Lee, Bo" <bo@example.test>`.
pub fn separator() -> impl FnMut(char) -> bool {
    let (mut quoted, mut escaped) = (false, false);
    move |c| {
        let literal = escaped;
        escaped = quoted && !literal && c == '\\';
        quoted ^= c == '"' && !literal;
        matches!(c, ',' | ';') && !quoted || c == '\n'
    }
}

pub fn recipients(list: &str) -> Vec<String> {
    list.split(separator())
        .map(str::trim)
        .filter(|address| !address.is_empty())
        .map(str::to_owned)
        .collect()
}

/// `Ann <ann@example.test>`. A name with signs that mean something in an address is quoted, or
/// the message could not be sent.
pub fn addresses(list: &[Address]) -> String {
    let one = |person: &Address| match person.name.as_deref().map(str::trim) {
        Some(name) if !name.is_empty() && !name.contains(char::is_control) => {
            let special = |c| r#"()<>[]:;@\,""#.contains(c);
            if name.starts_with('.') || name.contains(special) {
                let name = name.replace('\\', r"\\").replace('"', r#"\""#);
                return format!("\"{name}\" <{}>", person.address);
            }
            format!("{name} <{}>", person.address)
        }
        _ => person.address.clone(),
    };
    list.iter().map(one).collect::<Vec<_>>().join(", ")
}

/// What programs write before the subject: `AW` in German, `SV` in Swedish, Danish and Norwegian.
const REPLIES: [&str; 3] = ["re", "aw", "sv"];
/// `WG` in German.
const FORWARDS: [&str; 4] = ["fwd", "fw", "forward", "wg"];

fn author(original: &ReplyContext) -> String {
    match original.from.is_empty() {
        true => "(unknown sender)".into(),
        false => addresses(&original.from),
    }
}

fn quoted(original: &ReplyContext, date: Option<String>) -> String {
    let who = author(original);
    let when = date.map(|date| format!("On {date}, ")).unwrap_or_default();
    let text = original.body_text.as_deref().unwrap_or("");
    let lines: Vec<_> = text
        .lines()
        .map(|line| match line {
            "" => ">".to_owned(),
            line => format!("> {line}"),
        })
        .collect();
    format!("\n\n{when}{who} wrote:\n{}", lines.join("\n"))
}

fn forwarded(original: &ReplyContext, date: Option<String>) -> String {
    let mut lines = vec![
        "\n\n---------- Forwarded message ----------".to_owned(),
        format!("From: {}", author(original)),
    ];
    lines.extend(date.map(|date| format!("Date: {date}")));
    lines.push(format!(
        "Subject: {}",
        original.subject.as_deref().unwrap_or("")
    ));
    for (name, list) in [("To", &original.to), ("Cc", &original.cc)] {
        if !list.is_empty() {
            lines.push(format!("{name}: {}", addresses(list)));
        }
    }
    let text = original.body_text.as_deref().unwrap_or("");
    format!("{}\n\n{text}", lines.join("\n"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use nuvora_core::view::SendState;

    fn person(name: &str, address: &str) -> Address {
        Address {
            name: Some(name.to_owned()).filter(|name| !name.is_empty()),
            address: address.into(),
        }
    }

    fn original() -> ReplyContext {
        ReplyContext {
            account_id: 7,
            account_email: "me@example.test".into(),
            from: vec![person("Ann", "ann@example.test")],
            to: vec![
                person("", "ME@example.test"),
                person("Lee, Bo", "bo@example.test"),
            ],
            cc: vec![
                person("", "bo@example.test"),
                person("Cy", "cy@example.test"),
            ],
            subject: Some("RE: re: Plan".into()),
            message_id: Some("<2@x>".into()),
            references: Some("<1@x>".into()),
            body_text: Some("One\n\nTwo".into()),
            ..ReplyContext::default()
        }
    }

    #[test]
    fn a_reply_goes_to_the_right_people_and_stays_in_the_thread() {
        let reply = Draft::answer(original(), Reply::Sender, Some("Monday".into()));
        assert_eq!(reply.account, Some(7));
        assert_eq!(reply.to, "Ann <ann@example.test>");
        assert_eq!(reply.cc, "");
        assert_eq!(reply.subject, "Re: Plan");
        assert_eq!(
            reply.body,
            "\n\nOn Monday, Ann <ann@example.test> wrote:\n> One\n>\n> Two"
        );
        assert_eq!(reply.in_reply_to.as_deref(), Some("<2@x>"));
        assert_eq!(reply.references.as_deref(), Some("<1@x> <2@x>"));

        // Not to the person who answers, and to nobody twice.
        let all = Draft::answer(original(), Reply::All, None);
        assert_eq!(
            all.cc,
            r#""Lee, Bo" <bo@example.test>, Cy <cy@example.test>"#
        );

        // Once more after a message of one's own.
        let mine = ReplyContext {
            from: vec![person("", "ME@example.test")],
            ..original()
        };
        let people = addresses(&mine.to);
        let again = Draft::answer(mine, Reply::All, None);
        assert_eq!(again.to, people);
        assert!(!again.cc.contains("me@example.test"), "{}", again.cc);

        let list = ReplyContext {
            reply_to: vec![person("", "list@example.test")],
            partial: true,
            ..original()
        };
        let all = Draft::answer(list, Reply::All, None);
        assert_eq!(all.to, "list@example.test");
        assert!(all.note.is_some());
    }

    #[test]
    fn a_name_with_special_signs_stays_one_recipient() {
        let names = [
            "Lee, Bo",
            "Help (EU)",
            "ann@x.test",
            r#"Bo \ "B;" Lee"#,
            ".NET",
        ];
        let people = names.map(|name| person(name, "a@example.test"));
        let entries = recipients(&addresses(&people));
        // The same texts are read back in the tests of `nuvora-smtp`.
        let expected = [
            r#""Lee, Bo" <a@example.test>"#,
            r#""Help (EU)" <a@example.test>"#,
            r#""ann@x.test" <a@example.test>"#,
            r#""Bo \\ \"B;\" Lee" <a@example.test>"#,
            r#"".NET" <a@example.test>"#,
        ];
        assert_eq!(entries, expected);
        assert_eq!(
            addresses(&[person("J. Ivaş-Li", "a@x.test")]),
            "J. Ivaş-Li <a@x.test>"
        );
    }

    #[test]
    fn a_forward_starts_a_new_thread_without_recipients() {
        let subject = Some("Fw: FWD: Звіт".into());
        let forward = Draft::answer(
            ReplyContext {
                subject,
                ..original()
            },
            Reply::Forward,
            None,
        );
        assert_eq!(forward.subject, "Fwd: Звіт");
        assert_eq!(forward.to, "");
        assert_eq!(forward.in_reply_to, None);
        assert!(forward.body.contains("From: Ann <ann@example.test>\n"));
        assert!(forward.body.ends_with("\n\nOne\n\nTwo"));
        assert_eq!(forward.problem(), Some("Add at least one recipient."));
    }

    #[test]
    fn a_draft_survives_the_way_to_the_queue_and_back() {
        let file = PickedFile {
            path: "/a/b.pdf".into(),
            filename: "b.pdf".into(),
            size: None,
        };
        let mut draft = Draft {
            to: "ann@example.test; Bo <bo@example.test>,, ".into(),
            bcc: "cy@example.test".into(),
            origin: Some(StoredDraft {
                id: 5,
                message_id: Some("<5@x>".into()),
            }),
            remind_at: Some(9),
            unless_reply: true,
            ..Draft::answer(original(), Reply::Sender, None).with_text(" Yes. ")
        };
        draft.attach(vec![file.clone(), file]);
        assert_eq!(draft.files.len(), 1);
        assert_eq!(draft.problem(), None);
        assert!(draft.body.starts_with("Yes.\n\nAnn"));
        draft.signature = Signed::Without;
        let message = draft.message(&[]);
        assert_eq!(message.to, ["ann@example.test", "Bo <bo@example.test>"]);
        let back = Draft::from_queue(UnsentSend {
            id: 1,
            account_id: 7,
            send_at: 0,
            state: SendState::Scheduled,
            error: None,
            thread_id: None,
            message,
        });
        draft.to = "ann@example.test, Bo <bo@example.test>".into();
        assert_eq!(back, draft);
    }

    #[test]
    fn spaces_keep_their_place_in_the_formatted_form() {
        assert_eq!(laid_out("a b\n\nc"), "a b<br><br>c");
        assert_eq!(laid_out("a  b"), "a &nbsp;b");
        assert_eq!(laid_out("x\n    y"), "x<br>&nbsp; &nbsp; y");
        // As many as there were.
        let shown = laid_out("  1   2").replace("&nbsp;", " ");
        assert_eq!(shown, "  1   2");
    }

    #[test]
    fn the_word_before_a_subject_does_not_pile_up() {
        let answer = |subject: &str, kind| {
            let subject = Some(subject.into());
            let original = ReplyContext {
                subject,
                ..original()
            };
            Draft::answer(original, kind, None).subject
        };
        assert_eq!(answer("AW: Re: Plan", Reply::Sender), "Re: Plan");
        assert_eq!(answer("Re[2]: SV:Plan", Reply::All), "Re: Plan");
        assert_eq!(answer("Swap: Monday", Reply::Sender), "Re: Swap: Monday");
        assert_eq!(answer("WG: Fw: Plan", Reply::Forward), "Fwd: Plan");
        assert_eq!(answer("Re: Plan", Reply::Forward), "Fwd: Re: Plan");
    }

    #[test]
    fn a_draft_read_only_in_part_is_not_replaced() {
        let whole = Draft::resume(5, original(), Vec::new());
        let stored = StoredDraft {
            id: 5,
            message_id: Some("<2@x>".into()),
        };
        assert_eq!((whole.origin, whole.note), (Some(stored), None));
        assert_eq!(whole.subject, "RE: re: Plan");
        assert_eq!(whole.in_reply_to.as_deref(), Some("<1@x>"));
        let partial = ReplyContext {
            partial: true,
            ..original()
        };
        let partial = Draft::resume(5, partial, Vec::new());
        assert!(partial.origin.is_none() && partial.note.is_some());
    }

    #[test]
    fn a_signature_goes_out_in_both_forms_and_comes_back_once() {
        let known =
            [(7, 1, true), (8, 1, false), (9, 2, true)].map(|(id, account_id, on)| Signature {
                id: Some(id),
                account_id,
                name: String::new(),
                html: format!("<b>John {id}</b>"),
                text: format!("John {id}"),
                is_default: on,
            });
        let mut draft = Draft::new(Some(1));
        draft.body = "1 < 2\nBye".into();
        let message = draft.message(&known);
        assert_eq!(message.text.unwrap(), "1 < 2\nBye\n\n-- \nJohn 7");
        let html = "<div>1 &lt; 2<br>Bye</div><br><b>John 7</b>";
        assert_eq!(message.html.unwrap(), html);

        // Another account brings its own signature; none means plain text only.
        draft.account = Some(2);
        assert_eq!(draft.signature(&known).unwrap().id, Some(9));
        draft.signature = Signed::Without;
        assert_eq!(draft.message(&known).html, None);

        // A stored draft, with the line ends of mail.
        let mut stored = Draft::new(Some(1));
        stored.signature = Signed::Without;
        stored.body = "1 < 2\r\nBye\r\n\r\n-- \r\nJohn 8\r\n".into();
        let stored = stored.unsigned(&known);
        assert_eq!(stored.body, "1 < 2\nBye");
        assert_eq!(stored.signature, Signed::With(8));
        let foreign = Draft {
            body: "Hi\n\n-- \nJohn 9".into(),
            signature: Signed::Without,
            ..Draft::new(Some(1))
        };
        assert_eq!(foreign.clone().unsigned(&known), foreign);
    }
}
