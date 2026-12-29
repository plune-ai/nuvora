//! The form for a mailbox set up by hand: what it holds, what is wrong with it, and what a
//! failed connection means. No DOM here, so plain tests cover it.

use crate::host::{ConnectionTest, Verdict};
use leptos::prelude::{Get, RwSignal};
use nuvora_core::view::{Autoconfig, ManualAccount, Server};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Field {
    Email,
    Name,
    Username,
    Password,
    ImapHost,
    ImapPort,
    SmtpHost,
    SmtpPort,
}

/// Where the settings of a server came from.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Origin {
    Typed,
    Found,
    Edited,
}

/// No `Debug`: it holds a password.
#[derive(Clone)]
pub struct Form {
    pub pop3: bool,
    pub email: String,
    name: String,
    username: String,
    password: String,
    imap_host: String,
    imap_port: String,
    pub imap_tls: bool,
    smtp_host: String,
    smtp_port: String,
    pub smtp_tls: bool,
}

impl Default for Form {
    fn default() -> Self {
        Self {
            pop3: false,
            email: String::new(),
            name: String::new(),
            username: String::new(),
            password: String::new(),
            imap_host: String::new(),
            imap_port: "993".into(),
            imap_tls: true,
            smtp_host: String::new(),
            smtp_port: "465".into(),
            smtp_tls: true,
        }
    }
}

fn port(text: &str) -> u16 {
    text.trim().parse().unwrap_or(0)
}

impl Form {
    pub fn text(&self, field: Field) -> &str {
        match field {
            Field::Email => &self.email,
            Field::Name => &self.name,
            Field::Username => &self.username,
            Field::Password => &self.password,
            Field::ImapHost => &self.imap_host,
            Field::ImapPort => &self.imap_port,
            Field::SmtpHost => &self.smtp_host,
            Field::SmtpPort => &self.smtp_port,
        }
    }

    pub fn set(&mut self, field: Field, value: String) {
        *match field {
            Field::Email => &mut self.email,
            Field::Name => &mut self.name,
            Field::Username => &mut self.username,
            Field::Password => &mut self.password,
            Field::ImapHost => &mut self.imap_host,
            Field::ImapPort => &mut self.imap_port,
            Field::SmtpHost => &mut self.smtp_host,
            Field::SmtpPort => &mut self.smtp_port,
        } = value;
    }

    /// Another protocol has another port, unless a person chose their own.
    pub fn receive_with(&mut self, pop3: bool) {
        self.pop3 = pop3;
        let ports = [("993", "995"), ("143", "110")];
        for (imap, other) in ports {
            let (from, to) = if pop3 { (imap, other) } else { (other, imap) };
            if self.imap_port.trim() == from {
                self.imap_port = to.into();
                return;
            }
        }
    }

    /// Take over what was found. What a person typed stays; what was found for the address
    /// `before` does not.
    pub fn fill(&mut self, found: &Autoconfig, before: Option<&Autoconfig>) {
        let blank = Self::default();
        let old = before.and_then(|before| before.imap.as_ref());
        if !self.pop3 && old == Some(&self.server(true)) {
            self.imap_host = blank.imap_host;
            self.imap_port = blank.imap_port;
            self.imap_tls = blank.imap_tls;
        }
        let old = before.and_then(|before| before.smtp.as_ref());
        if old == Some(&self.server(false)) {
            self.smtp_host = blank.smtp_host;
            self.smtp_port = blank.smtp_port;
            self.smtp_tls = blank.smtp_tls;
        }
        // The lists know IMAP servers only.
        if let Some(server) = found.imap.as_ref().filter(|_| !self.pop3)
            && self.imap_host.trim().is_empty()
        {
            self.imap_host = server.host.clone();
            self.imap_port = server.port.to_string();
            self.imap_tls = server.secure;
        }
        if let Some(server) = &found.smtp
            && self.smtp_host.trim().is_empty()
        {
            self.smtp_host = server.host.clone();
            self.smtp_port = server.port.to_string();
            self.smtp_tls = server.secure;
        }
    }

    pub fn account(&self) -> ManualAccount {
        let email = self.email.trim();
        let or = |text: &str, other: &str| match text.trim() {
            "" => other.to_owned(),
            text => text.to_owned(),
        };
        ManualAccount {
            email: email.into(),
            display_name: Some(self.name.trim().to_owned()).filter(|name| !name.is_empty()),
            username: or(&self.username, email),
            password: self.password.clone(),
            imap: self.server(true),
            smtp: self.server(false),
            protocol: Some(if self.pop3 { "pop3" } else { "imap" }.into()),
        }
    }

    fn server(&self, incoming: bool) -> Server {
        let (host, port_text, secure) = match incoming {
            true => (&self.imap_host, &self.imap_port, self.imap_tls),
            false => (&self.smtp_host, &self.smtp_port, self.smtp_tls),
        };
        Server {
            host: host.trim().into(),
            port: port(port_text),
            secure,
        }
    }

    pub fn incoming(&self, found: RwSignal<Option<Autoconfig>>) -> Origin {
        let found = found.get().and_then(|found| found.imap);
        origin(found.filter(|_| !self.pop3), self.server(true))
    }

    pub fn outgoing(&self, found: RwSignal<Option<Autoconfig>>) -> Origin {
        origin(found.get().and_then(|found| found.smtp), self.server(false))
    }

    pub fn problems(&self) -> Vec<(Field, String)> {
        let mut problems = Vec::new();
        let mut check = |bad: bool, field, text: &str| {
            if bad {
                problems.push((field, text.to_owned()));
            }
        };
        let good = self
            .email
            .trim()
            .split_once('@')
            .is_some_and(|(user, domain)| {
                !user.is_empty() && domain.contains('.') && !domain.contains('@')
            });
        check(!good, Field::Email, "Enter a valid email address.");
        check(
            self.password.is_empty(),
            Field::Password,
            "Enter the password.",
        );
        for incoming in [true, false] {
            let server = self.server(incoming);
            let (host, port) = match incoming {
                true => (Field::ImapHost, Field::ImapPort),
                false => (Field::SmtpHost, Field::SmtpPort),
            };
            check(server.host.is_empty(), host, "Enter the server name.");
            check(server.port == 0, port, "A number from 1 to 65535.");
        }
        problems
    }
}

fn origin(found: Option<Server>, now: Server) -> Origin {
    match found {
        None => Origin::Typed,
        Some(found) if found == now => Origin::Found,
        Some(_) => Origin::Edited,
    }
}

/// Whether servers were found, and what to tell about it.
pub fn lookup_note(found: &Autoconfig) -> (bool, &'static str) {
    match (found.found, found.source.as_str()) {
        (true, "builtin") => (true, "The servers of this provider are filled in."),
        (true, _) => (
            true,
            "The servers are filled in from the public Thunderbird list.",
        ),
        (false, _) => (
            false,
            "The servers for this domain are not known. Enter them yourself.",
        ),
    }
}

/// The provider's sign-in page, when it has one, and its name.
pub fn provider(id: &str) -> (Option<&'static str>, &'static str) {
    match id {
        "gmail" => (Some("google"), "Google"),
        "outlook" => (Some("microsoft"), "Microsoft"),
        "pop3" => (None, "POP3"),
        _ => (None, "IMAP"),
    }
}

/// What went wrong, what to change, and where.
fn explain(
    name: &str,
    server: &Server,
    failure: &Verdict,
    incoming: bool,
) -> (String, Option<String>, Option<Field>) {
    let (host_field, port_field) = match incoming {
        true => (Field::ImapHost, Field::ImapPort),
        false => (Field::SmtpHost, Field::SmtpPort),
    };
    let (host, port) = (&server.host, server.port);
    let code = failure.code.as_deref().unwrap_or("");
    if code == "AUTH" {
        return (
            format!("{name} rejected the password."),
            Some("Check the password, or use an app password if your provider needs one.".into()),
            Some(Field::Password),
        );
    }
    if code == "ECONNREFUSED" {
        return (
            format!("{host} refused the connection on port {port}."),
            Some("Check the port, or the security setting for it.".into()),
            Some(port_field),
        );
    }
    // The one mistake that can be named exactly, and the most common one.
    let pairs = [(993, 143), (995, 110), (465, 587)];
    for (tls, starttls) in pairs {
        let (wanted, other) = match (port == tls, port == starttls) {
            (true, _) if !server.secure => ("SSL/TLS", starttls),
            (_, true) if server.secure => ("STARTTLS", tls),
            _ => continue,
        };
        return (
            format!("Port {port} expects {wanted}."),
            Some(format!(
                "Switch the security to {wanted}, or use port {other}."
            )),
            Some(port_field),
        );
    }
    if code == "ETIMEDOUT" {
        return (
            format!("{host} did not answer on port {port}."),
            Some("Check the server name and the port, or your network.".into()),
            Some(host_field),
        );
    }
    let why = failure.message.as_deref().unwrap_or("no reason was given");
    let field = (code == "NETWORK").then_some(host_field);
    (format!("{name} did not connect: {why}"), None, field)
}

impl ConnectionTest {
    fn server(&self, form: &Form, incoming: bool) -> (&'static str, &Verdict, Server) {
        let (name, verdict) = match (incoming, form.pop3) {
            (true, false) => ("IMAP", &self.imap),
            (true, true) => ("POP3", &self.imap),
            (false, _) => ("SMTP", &self.smtp),
        };
        (name, verdict, form.server(incoming))
    }

    /// Whether the server works, and why not.
    pub fn verdict(&self, form: &Form, incoming: bool) -> (bool, String, Option<String>) {
        let (name, verdict, server) = self.server(form, incoming);
        if verdict.ok {
            return (true, format!("{name} works."), None);
        }
        let (why, hint, _) = explain(name, &server, verdict, incoming);
        (false, why, hint)
    }

    /// The same, next to the fields that cause it.
    pub fn problems(&self, form: &Form) -> Vec<(Field, String)> {
        let mut problems = Vec::new();
        for incoming in [true, false] {
            let (name, verdict, server) = self.server(form, incoming);
            if !verdict.ok
                && let (why, _, Some(field)) = explain(name, &server, verdict, incoming)
            {
                problems.push((field, why));
            }
        }
        problems
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn form() -> Form {
        let mut form = Form::default();
        for (field, value) in [
            (Field::Email, " ann@example.test "),
            (Field::Password, " secret "),
            (Field::ImapHost, "imap.example.test"),
            (Field::SmtpHost, "smtp.example.test"),
        ] {
            form.set(field, value.into());
        }
        form
    }

    fn failed(code: &str) -> Verdict {
        Verdict {
            code: Some(code.into()),
            message: Some("why".into()),
            ..Verdict::default()
        }
    }

    #[test]
    fn every_problem_names_its_field() {
        let empty = Form::default().problems();
        let fields: Vec<_> = empty.iter().map(|(field, _)| *field).collect();
        assert_eq!(
            fields,
            [
                Field::Email,
                Field::Password,
                Field::ImapHost,
                Field::SmtpHost
            ]
        );
        let mut form = form();
        assert!(form.problems().is_empty());
        form.set(Field::SmtpPort, "99999".into());
        assert_eq!(form.problems()[0].0, Field::SmtpPort);
        let account = form.account();
        assert_eq!(account.username, "ann@example.test");
        assert_eq!(account.password, " secret ", "a password is never trimmed");
    }

    #[test]
    fn what_a_person_typed_is_not_overwritten() {
        let server = |host: &str, port| {
            Some(Server {
                host: host.into(),
                port,
                secure: false,
            })
        };
        let found = Autoconfig {
            found: true,
            imap: server("found.example.test", 143),
            smtp: server("found.example.test", 587),
            ..Autoconfig::default()
        };
        let mut form = form();
        form.set(Field::SmtpHost, String::new());
        form.fill(&found, None);
        assert_eq!(form.text(Field::ImapHost), "imap.example.test");
        assert_eq!(form.text(Field::ImapPort), "993");
        assert_eq!(form.text(Field::SmtpHost), "found.example.test");
        assert_eq!(form.text(Field::SmtpPort), "587");
        assert!(!form.smtp_tls);

        form.receive_with(true);
        assert_eq!(form.text(Field::ImapPort), "995");
        form.set(Field::ImapPort, "2995".into());
        form.receive_with(false);
        assert_eq!(form.text(Field::ImapPort), "2995");
    }

    #[test]
    fn a_corrected_address_does_not_keep_the_servers_of_the_first_one() {
        let known = |host: &str| {
            let server = Server {
                host: host.into(),
                port: 143,
                secure: false,
            };
            Autoconfig {
                found: true,
                imap: Some(server.clone()),
                smtp: Some(server),
                ..Autoconfig::default()
            }
        };
        let (first, second) = (known("first.example.test"), known("second.example.test"));
        let mut form = Form::default();
        form.fill(&first, None);
        form.set(Field::SmtpHost, "mine.example.test".into());
        form.fill(&second, Some(&first));
        assert_eq!(form.text(Field::ImapHost), "second.example.test");
        assert_eq!(form.text(Field::SmtpHost), "mine.example.test");

        form.fill(&Autoconfig::default(), Some(&second));
        assert_eq!(form.text(Field::ImapHost), "");
        assert_eq!(form.text(Field::ImapPort), "993");
        assert!(form.imap_tls);
        assert_eq!(form.text(Field::SmtpHost), "mine.example.test");
    }

    #[test]
    fn a_failed_test_says_what_to_change() {
        let mut form = form();
        let test = ConnectionTest {
            imap: failed("AUTH"),
            smtp: failed("NETWORK"),
        };
        form.smtp_tls = false;
        let problems = test.problems(&form);
        assert_eq!(problems[0].0, Field::Password);
        assert_eq!(
            problems[1],
            (Field::SmtpPort, "Port 465 expects SSL/TLS.".into())
        );
        let (ok, _, hint) = test.verdict(&form, false);
        assert!(!ok && hint.unwrap().contains("587"));
        form.smtp_tls = true;
        assert_eq!(test.verdict(&form, false).1, "SMTP did not connect: why");
    }
}
