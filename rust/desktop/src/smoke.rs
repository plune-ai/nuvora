//! The smoke run: the real window, engine and profile against mail servers in this process.
//!
//! `drive.js` works the interface as a person would. The first launch adds an account, reads,
//! answers, files and drafts. The second one has no servers at all and proves that everything
//! is still on disk. See `cargo xtask smoke`.

use crate::Setup;
use nuvora_auth::{Error as AuthError, Secret, SecretStore};
use nuvora_conformance::{FakeAi, FakeImap, FakePop3, FakeSmtp, events, whole};
use nuvora_net::Tls;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    error::Error,
    io::Write,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{Arc, Mutex},
};
use tauri::Manager;

/// After it, what a person pastes into the settings of an agent. That one starts now.
const AGENT: &str = "SMOKE AGENT ";
const PASS: &str = "SMOKE PASS";
const FAIL: &str = "SMOKE FAIL ";
const STEP: &str = "SMOKE STEP ";
/// `drive.js` types it.
const KEY: &str = "sk-smoke-only";

/// The argument that makes this program an agent for the assistant.
const AS_AGENT: &str = "smoke-agent";

/// Answer as an agent with a sign-in of its own does. False if this is the app itself.
pub fn agent() -> bool {
    if std::env::args().nth(1).as_deref() != Some(AS_AGENT) {
        return false;
    }
    for line in std::io::stdin().lines().map_while(Result::ok) {
        let asked: Value = serde_json::from_str(&line).unwrap_or_default();
        let result = match asked["method"].as_str() {
            Some("initialize") => json!({ "protocolVersion": 1 }),
            Some("session/new") => json!({
                "sessionId": "smoke",
                "configOptions": [{
                    "id": "model",
                    "category": "model",
                    "options": [{ "value": "smoke-large" }, { "value": "smoke-small" }],
                }],
            }),
            Some("session/prompt") => {
                let text = asked["params"]["prompt"][0]["text"].as_str();
                let known = text.is_some_and(|text| {
                    text.contains("You summarize email") && text.contains("Fetched over POP3.")
                });
                let text = if known {
                    "The agent has read it."
                } else {
                    "What?"
                };
                let update = json!({
                    "sessionUpdate": "agent_message_chunk",
                    "content": { "type": "text", "text": text },
                });
                let update = json!({ "sessionId": "smoke", "update": update });
                println!(
                    "{}",
                    json!({ "jsonrpc": "2.0", "method": "session/update", "params": update })
                );
                json!({ "stopReason": "end_turn" })
            }
            _ => json!({}),
        };
        println!(
            "{}",
            json!({ "jsonrpc": "2.0", "id": asked["id"], "result": result })
        );
    }
    true
}

#[derive(Default)]
struct Memory(Mutex<HashMap<String, Secret>>);

impl Memory {
    fn secrets(&self) -> std::sync::MutexGuard<'_, HashMap<String, Secret>> {
        self.0.lock().unwrap_or_else(|lock| lock.into_inner())
    }
}

impl SecretStore for Memory {
    fn load(&self, account: &str) -> Result<Option<Secret>, AuthError> {
        Ok(self.secrets().get(account).cloned())
    }
    fn save(&self, account: &str, secret: &Secret) -> Result<(), AuthError> {
        self.secrets().insert(account.into(), secret.clone());
        Ok(())
    }
    fn delete(&self, account: &str) -> Result<(), AuthError> {
        self.secrets().remove(account);
        Ok(())
    }
}

struct Servers {
    imap: FakeImap,
    smtp: FakeSmtp,
    pop3: FakePop3,
    ai: FakeAi,
}

fn mail(subject: &str, headers: &str, body: &str) -> String {
    format!(
        "From: Ann Example <ann@example.test>\r\nTo: me@example.test\r\n\
         Date: Mon, 21 Dec 2026 10:00:00 +0000\r\nSubject: {subject}\r\n\
         Message-ID: <{}@example.test>\r\n{headers}\r\n{body}",
        subject.replace(' ', "-")
    )
}

/// The server with models. It writes only about the message it is asked about.
fn answer(request: &str) -> String {
    const END: &str = r#"{"choices":[{"delta":{},"finish_reason":"stop"}]}"#;
    let piece = |text| format!(r#"{{"choices":[{{"delta":{{"content":"{text}"}}}}]}}"#);
    if !request.contains(&format!("Bearer {KEY}\r\n")) {
        return whole("401 Unauthorized", "{}");
    }
    if request.starts_with("GET ") {
        let models = r#"{"data":[{"id":"smoke-large"},{"id":"smoke-small"}]}"#;
        return whole("200 OK", models);
    }
    if !request.contains("smoke-small") || !request.contains("Please review the layout.") {
        return whole("400 Bad Request", "{}");
    }
    if request.contains("Summarize this email thread") {
        return events(&[&piece("Ann asks "), &piece("for a review."), END]);
    }
    if request.contains("in a formal tone") {
        return whole("429 Too Many Requests", "{}");
    }
    if request.contains("Continue this half-written reply") {
        // It would go on for ever.
        return events(&[&piece("will look")]);
    }
    events(&[&piece("Hi Ann,"), &piece("\\n\\nLooks good."), END])
}

async fn servers() -> Servers {
    let imap = FakeImap::start().await;
    let smtp = FakeSmtp::beside(&imap).await;
    let pop3 = FakePop3::beside(&imap).await;
    let ai = FakeAi::start(answer).await;
    let mixed = "MIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=b\r\n";
    // Every day, so that it is on screen in whatever week this runs.
    let old = "--b\r\nContent-Type: text/plain\r\n\r\nFetched over POP3.\r\n\
               --b\r\nContent-Type: text/calendar; method=REQUEST\r\n\r\n\
               BEGIN:VCALENDAR\r\nMETHOD:REQUEST\r\nBEGIN:VEVENT\r\nUID:stand-up\r\n\
               SUMMARY:Stand-up\r\nORGANIZER:mailto:ann@example.test\r\n\
               DTSTART;TZID=Europe/Kyiv:20260101T120000\r\n\
               DTEND;TZID=Europe/Kyiv:20260101T121500\r\nRRULE:FREQ=DAILY\r\n\
               END:VEVENT\r\nEND:VCALENDAR\r\n--b--\r\n";
    let old = mail("Old mailbox", mixed, old);
    pop3.state().deliver("old-1", old);
    {
        let mut state = imap.state();
        state.add_folder("Sent", "\\Sent");
        state.add_folder("Drafts", "\\Drafts");
        state.add_folder("Archive", "\\Archive");
        let html = "<p>Please review the layout.</p><script>document.title='x'</script>\
                    <img src='https://t.example.test/open.gif' width=1 height=1>";
        let html_type = "MIME-Version: 1.0\r\nContent-Type: text/html; charset=utf-8\r\n";
        state.deliver("INBOX", mail("Design review", html_type, html));
        let notes = "--b\r\nContent-Type: text/plain\r\n\r\nThe notes are here.\r\n\
                     --b\r\nContent-Type: text/plain; charset=windows-1251; name=plan.txt\r\n\
                     Content-Transfer-Encoding: base64\r\n\
                     Content-Disposition: attachment; filename=plan.txt\r\n\r\n\
                     U2hpcCB0aGUgc2VhcmNoLiDH7eDp5Ogu\r\n\
                     --b\r\nContent-Type: text/calendar; method=REQUEST\r\n\r\n\
                     BEGIN:VCALENDAR\r\nMETHOD:REQUEST\r\nBEGIN:VEVENT\r\nUID:visit\r\n\
                     SUMMARY:Studio visit\r\nORGANIZER:mailto:ann@example.test\r\n\
                     DTSTART:20300603T090000Z\r\nDTEND:20300603T100000Z\r\n\
                     END:VEVENT\r\nEND:VCALENDAR\r\n--b--\r\n";
        state.deliver("INBOX", mail("Roadmap notes", mixed, notes));
        let notes = state.folder("INBOX").messages.last_mut();
        notes.expect("just delivered").structure = Some(
            r#"(("TEXT" "PLAIN" NIL NIL NIL "7BIT" 19 1 NIL NIL NIL NIL)("TEXT" "PLAIN" ("NAME" "plan.txt") NIL NIL "7BIT" 16 1 NIL ("ATTACHMENT" ("FILENAME" "plan.txt")) NIL NIL)("TEXT" "CALENDAR" ("METHOD" "REQUEST") NIL NIL "7BIT" 200 9 NIL NIL NIL NIL) "MIXED" ("BOUNDARY" "b") NIL NIL NIL)"#.into(),
        );
        // One message more than a page. The page with the oldest one never comes, so that there
        // is a download to stop; a later pass brings it.
        state.add_folder("Letters", "");
        state.deliver("Letters", mail("The beginning", "", "The oldest letter."));
        for number in 1..=200 {
            // Every one answers the one before it.
            let before = format!("In-Reply-To: <Letter-{}@example.test>\r\n", number - 1);
            state.deliver(
                "Letters",
                mail(&format!("Letter {number}"), &before, "Hello."),
            );
        }
        state.stall = Some("UID FETCH 1 (UID FLAGS");
    }
    Servers {
        imap,
        smtp,
        pop3,
        ai,
    }
}

pub fn setup(_app: &tauri::App) -> Result<Setup, Box<dyn Error>> {
    let path = |name| std::env::var_os(name).map(PathBuf::from).ok_or(name);
    let profile = path("NUVORA_SMOKE_PROFILE")?;
    let report = path("NUVORA_SMOKE_REPORT")?;
    let first = !profile.join("mail.sqlite").exists();
    let servers = first.then(|| tauri::async_runtime::block_on(servers()));
    let (tls, ports) = match &servers {
        Some(servers) => (
            servers.imap.tls.clone(),
            format!(
                "[{}, {}, {}, '{}/v1']",
                servers.imap.server.port,
                servers.smtp.server.port,
                servers.pop3.server.port,
                servers.ai.address
            ),
        ),
        None => (Tls::system()?, "null".into()),
    };
    let agent = std::env::current_exe()?;
    let agent = json!(format!("\"{}\" {AS_AGENT}", agent.display()));
    let script = format!(
        "window.__SMOKE_PORTS__ = {ports};\nwindow.__SMOKE_AGENT__ = {agent};\n{}",
        include_str!("../smoke/drive.js")
    );
    let files = profile.clone();
    let agent = Mutex::new(None::<std::thread::JoinHandle<Result<(), String>>>);
    Ok(Setup {
        profile,
        tls,
        secrets: Arc::<Memory>::default(),
        window: Box::new(move |window| {
            window
                .initialization_script(script)
                // The page reports through its title: a test needs no command of its own.
                .on_document_title_changed(move |window, title| {
                    // A run that hangs is stopped from outside; this says where it was.
                    if let Some(step) = title.strip_prefix(STEP) {
                        let _ = std::fs::write(&report, format!("Last step: {step}"));
                        return;
                    }
                    let mut agent = agent.lock().unwrap_or_else(|agent| agent.into_inner());
                    if let Some(settings) = title.strip_prefix(AGENT) {
                        let (settings, files) = (settings.to_owned(), files.clone());
                        *agent = Some(std::thread::spawn(move || {
                            let done = asked(&settings, &files);
                            done.map_err(|why| format!("the agent: {why}"))
                                .inspect_err(|why| eprintln!("{why}"))
                        }));
                        return;
                    }
                    let result = if let Some(reason) = title.strip_prefix(FAIL) {
                        Err(reason.to_owned())
                    } else if title == PASS {
                        servers.as_ref().map_or(Ok(()), |servers| {
                            let agent = agent.take().ok_or("no agent came")?;
                            agent.join().map_err(|_| "the agent broke")??;
                            delivered(servers, &files)
                        })
                    } else {
                        return;
                    };
                    let code = i32::from(result.is_err());
                    let text = result.err().unwrap_or_else(|| "PASS".into());
                    let _ = std::fs::write(&report, text);
                    let app = window.app_handle().clone();
                    // Not from inside the window's own callback.
                    std::thread::spawn(move || app.exit(code));
                })
        }),
    })
}

/// What the servers must hold after the first launch.
fn delivered(servers: &Servers, profile: &Path) -> Result<(), String> {
    if holds(profile, KEY.as_bytes()) {
        return Err("the key of the assistant is in a file".into());
    }
    // The message, the answer to the invitation, and the message and the answer of the agent.
    let expected = 4;
    let accepted = || servers.smtp.state().accepted.len();
    for _ in 0..100 {
        if accepted() < expected {
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
    }
    let accepted = accepted();
    if accepted != expected {
        return Err(format!(
            "{accepted} messages were sent instead of {expected}"
        ));
    }
    if servers.pop3.state().messages.len() != 1 {
        return Err("the POP3 server lost its copy".into());
    }
    let mut imap = servers.imap.state();
    for (folder, count) in [("INBOX", 1), ("Archive", 1), ("Sent", 3), ("Drafts", 1)] {
        let found = imap.uids(folder).len();
        if found != count {
            return Err(format!("{folder} holds {found} messages on the server"));
        }
    }
    if !imap.folder("INBOX").messages[0].flags.contains("\\Seen") {
        return Err("the opened message is unread on the server".into());
    }
    Ok(())
}

/// Start what the settings of an agent name, and ask as an agent does. It was let in when there
/// was one account; the one that came later is not for it.
fn asked(settings: &str, profile: &Path) -> Result<(), Box<dyn Error>> {
    let settings: Value = serde_json::from_str(settings)?;
    let own = &settings["nuvora"];
    let key = own["env"]["NUVORA_KEY"].as_str().ok_or("no key")?;
    if holds(profile, key.as_bytes()) {
        return Err("its key is in a file".into());
    }
    let ask = |key: &str, tool: &str, given: Value| -> Result<Value, Box<dyn Error>> {
        let mut relay = Command::new(own["command"].as_str().ok_or("no command")?)
            .arg(own["args"][0].as_str().ok_or("no argument")?)
            .env("NUVORA_KEY", key)
            .env("NUVORA_PROFILE", profile)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()?;
        let lines = [
            r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"smoke","version":"1"}}}"#,
            r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#,
            &json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": { "name": tool, "arguments": given },
            })
            .to_string(),
        ];
        let mut input = relay.stdin.take().ok_or("no input")?;
        // With a wrong key it may be gone before it has read everything.
        let _ = writeln!(input, "{}", lines.join("\n"));
        drop(input);
        let output = String::from_utf8(relay.wait_with_output()?.stdout)?;
        let Some(last) = output.lines().last() else {
            return Ok(Value::Null);
        };
        let last: Value = serde_json::from_str(last)?;
        let text = &last["result"]["content"][0]["text"];
        let text = text.as_str().ok_or_else(|| last.to_string())?;
        Ok(serde_json::from_str(text).map_err(|_| text)?)
    };
    let answer = ask(key, "list_accounts", json!({}))?.to_string();
    if !answer.contains("me@example.test") || answer.contains("old@example.test") {
        return Err(format!("it was told {answer:?}").into());
    }
    let wrong = format!("nva_{}", "0".repeat(64));
    if !ask(&wrong, "list_accounts", json!({}))?.is_null() {
        return Err("a wrong key was let in".into());
    }
    // The second launch takes this back.
    let found = ask(key, "search_mail", json!({ "query": "layout" }))?;
    let given = json!({ "messages": [found["messages"][0]["id"]], "as": "unstarred" });
    let changed = ask(key, "mark_messages", given)?;
    if changed["changed"] != 1 {
        return Err(format!("it was told {changed}").into());
    }
    // Far away, so that it is not in the week on the screen. The second launch takes it back.
    let given = json!({ "title": "Smoke plan", "start": "2030-05-06", "end": "2030-05-07" });
    let added = ask(key, "add_event", given)?;
    let there = json!({ "from": "2030-05-07", "to": "2030-05-07" });
    let there = ask(key, "list_events", there)?;
    if added["state"] != "added" || there["events"][0]["end"] != "2030-05-07" {
        return Err(format!("the event: {added}, {there}").into());
    }
    // The person refuses the first one and allows the second one.
    for (to, state) in [
        ("stranger@example.test", "refused"),
        ("ann@example.test", "sent"),
    ] {
        let given = json!({
            "to": [to],
            "text": "Hi Ann,\n\nThe layout is fine.",
            "reply_to": found["messages"][0]["id"],
        });
        let answer = ask(key, "send_message", given)?;
        if answer["state"] != state {
            return Err(format!("the message to {to}: {answer}").into());
        }
    }
    let found = ask(key, "search_mail", json!({ "query": "notes" }))?;
    let given = json!({ "message": found["messages"][0]["id"], "answer": "accepted" });
    let answer = ask(key, "answer_invitation", given)?;
    if answer["state"] != "sent" {
        return Err(format!("the invitation: {answer}").into());
    }
    let given = json!({ "title": "Smoke move", "start": "2030-07-01", "end": "2030-07-01" });
    ask(key, "add_event", given)?;
    let on = |day: &str| ask(key, "list_events", json!({ "from": day, "to": day }));
    let event = on("2030-07-01")?["events"][0]["id"].take();
    let given = json!({ "event": event, "start": "2030-07-04", "end": "2030-07-05" });
    let answer = ask(key, "change_event", given)?;
    let (old, new) = (on("2030-07-01")?, on("2030-07-05")?);
    let moved = new["events"][0]["title"] == "Smoke move" && old["events"] == json!([]);
    if answer["state"] != "changed" || !moved {
        return Err(format!("the move: {answer}, {old}, {new}").into());
    }
    Ok(())
}

/// Whether some file in `folder` has these bytes. A file that is in use elsewhere is left out.
fn holds(folder: &Path, bytes: &[u8]) -> bool {
    let entries = std::fs::read_dir(folder).into_iter().flatten().flatten();
    entries
        .map(|entry| entry.path())
        .any(|path| match path.is_dir() {
            true => holds(&path, bytes),
            false => std::fs::read(&path)
                .is_ok_and(|content| content.windows(bytes.len()).any(|part| part == bytes)),
        })
}
