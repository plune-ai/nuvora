//! What an agent gets, line by line.

use nuvora_core::{
    Address, Envelope, Headers, Mailbox, ServerConfig,
    view::{CalendarEvent, EventSource, OnlineCalendar},
};
use nuvora_mcp::{Answer, Got, Need, Session};
use nuvora_store::{AuthType, Body, FolderState, MailStore, NewAccount};
use serde_json::{Value, json};

const DAY: i64 = 86_400_000;

struct World {
    store: MailStore,
    /// Two accounts, each with mail in its inbox.
    accounts: Vec<i64>,
    mail: Vec<Vec<i64>>,
}

fn world(count: u32) -> World {
    let mut store = MailStore::in_memory().unwrap();
    let (mut accounts, mut mail) = (Vec::new(), Vec::new());
    for name in ["anna", "studio"] {
        let server = ServerConfig {
            host: "mail.example.test".into(),
            port: 993,
            implicit_tls: true,
        };
        let account = store.add_account(&NewAccount {
            email: format!("{name}@example.test"),
            display_name: None,
            provider: "imap".into(),
            auth: AuthType::Password,
            incoming: server.clone(),
            smtp: server,
        });
        let account = account.unwrap();
        let page: Vec<_> = (1..=count)
            .map(|uid| Envelope {
                uid,
                headers: Headers {
                    message_id: Some(format!("<{uid}@{name}>")),
                    subject: Some(format!("Letter {uid} to {name}")),
                    from: vec![Address {
                        name: Some("Bob".into()),
                        address: "bob@example.test".into(),
                    }],
                    date: Some(DAY + i64::from(uid)),
                    ..Headers::default()
                },
                ..Envelope::default()
            })
            .collect();
        let inbox = Mailbox {
            name: "INBOX".into(),
            role: None,
        };
        let state = FolderState {
            uid_validity: 7,
            uid_next: 1000,
            highest_modseq: Some(1),
        };
        let folder = store.begin_folder_sweep(account, &inbox, state).unwrap();
        mail.push(store.save_page(&folder, &page, 1).unwrap());
        store.finish_folder_sweep(folder.id).unwrap();
        accounts.push(account);
    }
    World {
        store,
        accounts,
        mail,
    }
}

/// An agent of the newest revision that may read the first account only.
struct Agent {
    world: World,
    session: Session,
}

impl Agent {
    fn new(count: u32) -> Self {
        let (world, session) = (world(count), Session::default());
        Self { world, session }
    }

    fn line(&mut self, line: &str, got: Option<&Got>) -> Answer {
        let accounts = &self.world.accounts[..1];
        self.session.answer(&self.world.store, accounts, line, got)
    }

    fn send(&mut self, request: &Value) -> Value {
        match self.line(&request.to_string(), None) {
            Answer::Line(line) => {
                assert!(!line.contains('\n'));
                serde_json::from_str(&line).unwrap()
            }
            other => panic!("{other:?}"),
        }
    }

    fn ask(&mut self, method: &str, mut params: Value) -> Value {
        params["_meta"] = json!({
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientCapabilities": {},
        });
        self.send(&json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params }))
    }

    /// What a tool found, or why it did not.
    fn call(&mut self, name: &str, arguments: Value) -> Result<Value, String> {
        let answer = self.ask(
            "tools/call",
            json!({ "name": name, "arguments": arguments }),
        );
        let result = &answer["result"];
        assert_eq!(result["resultType"], "complete", "{answer}");
        let text = result["content"][0]["text"].as_str().unwrap();
        match result["isError"].as_bool().unwrap() {
            true => Err(text.into()),
            false => Ok(serde_json::from_str(text).unwrap()),
        }
    }
}

fn tool_line(name: &str, given: &Value) -> String {
    let meta = json!({
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientCapabilities": {},
    });
    let params = json!({ "name": name, "arguments": given, "_meta": meta });
    json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": params }).to_string()
}

#[test]
fn a_new_client_says_its_version_each_time() {
    let mut agent = Agent::new(1);
    let found = agent.ask("server/discover", json!({}));
    assert_eq!(found["result"]["supportedVersions"][0], "2026-07-28");
    assert_eq!(found["result"]["cacheScope"], "private");
    let list = agent.ask("tools/list", json!({}));
    let tools = list["result"]["tools"].as_array().unwrap();
    assert_eq!(tools.len(), 7);
    for tool in tools {
        assert_eq!(tool["inputSchema"]["type"], "object");
        assert_eq!(tool["annotations"]["readOnlyHint"], true);
    }

    let code = |answer: Value| answer["error"]["code"].as_i64().unwrap();
    let bare = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" });
    assert_eq!(code(agent.send(&bare)), -32_602);
    let old = json!({ "_meta": { "io.modelcontextprotocol/protocolVersion": "1900-01-01" } });
    let old = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": old });
    let refused = agent.send(&old);
    assert_eq!(refused["error"]["data"]["requested"], "1900-01-01");
    assert_eq!(code(refused), -32_022);
    assert_eq!(code(agent.ask("resources/list", json!({}))), -32_601);
    let unknown = agent.ask("tools/call", json!({ "name": "send_mail" }));
    assert_eq!(code(unknown), -32_602);
    assert_eq!(code(agent.send(&json!([]))), -32_600);
}

#[test]
fn an_older_client_begins_with_a_greeting() {
    let mut agent = Agent::new(1);
    let hello = |version: &str| {
        let params = json!({ "protocolVersion": version, "capabilities": {} });
        json!({ "jsonrpc": "2.0", "id": "a", "method": "initialize", "params": params })
    };
    let answer = agent.send(&hello("2025-06-18"));
    assert_eq!(answer["id"], "a");
    assert_eq!(answer["result"]["protocolVersion"], "2025-06-18");
    let answer = agent.send(&hello("2024-01-01"));
    assert_eq!(answer["result"]["protocolVersion"], "2025-11-25");
    let ready = r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#;
    assert_eq!(agent.line(ready, None), Answer::Nothing);
    let ping = agent.send(&json!({ "jsonrpc": "2.0", "id": 2, "method": "ping" }));
    assert_eq!(ping["result"], json!({}));
    let list = agent.send(&json!({ "jsonrpc": "2.0", "id": 3, "method": "tools/list" }));
    assert!(list["result"]["tools"].is_array());
    let Answer::Line(broken) = agent.line("{", None) else {
        panic!();
    };
    assert!(broken.contains("-32700") && !broken.contains("\"id\""));
}

#[test]
fn an_account_that_is_not_allowed_does_not_exist() {
    let mut agent = Agent::new(3);
    let known = agent.call("list_accounts", json!({})).unwrap();
    assert_eq!(known["accounts"].as_array().unwrap().len(), 1);
    for (tool, given) in [
        ("list_mail", json!({})),
        ("search_mail", json!({ "query": "letter" })),
    ] {
        let found = agent.call(tool, given).unwrap();
        let mail = found["messages"].as_array().unwrap();
        assert_eq!(mail.len(), 3, "{tool}");
        assert!(mail.iter().all(|one| one["account"] == "account-1"));
        assert_eq!(mail[0]["subject"], "Letter 3 to anna");
    }

    let other = agent.world.mail[1][0];
    let (other, none) = (format!("message-{other}"), "message-999");
    for tool in ["read_message", "list_conversation"] {
        let mut why = |id: &str| {
            let refused = agent.call(tool, json!({ "message": id }));
            refused.unwrap_err().replace(id, "it")
        };
        assert_eq!(why(&other), why(none));
    }
    let account = format!("account-{}", agent.world.accounts[1]);
    let folder = agent.world.store.list_folders(agent.world.accounts[1]);
    let folder = format!("folder-{}", folder.unwrap()[0].id);
    for given in [json!({ "account": account }), json!({ "folder": folder })] {
        assert!(agent.call("list_mail", given).is_err());
    }
    let given = json!({ "query": "bob", "account": account });
    assert!(agent.call("find_people", given).is_err());
}

#[test]
fn a_long_list_comes_in_pages() {
    let mut agent = Agent::new(120);
    let (mut seen, mut cursor) = (Vec::new(), None::<Value>);
    loop {
        let given = match &cursor {
            Some(cursor) => json!({ "cursor": cursor }),
            None => json!({}),
        };
        let page = agent.call("list_mail", given).unwrap();
        for one in page["messages"].as_array().unwrap() {
            seen.push(one["id"].as_str().unwrap().to_owned());
        }
        cursor = page.get("nextCursor").cloned();
        if cursor.is_none() {
            break;
        }
    }
    let count = seen.len();
    seen.sort();
    seen.dedup();
    assert_eq!((count, seen.len()), (120, 120));
    for given in [
        json!({ "cursor": "x" }),
        json!({ "cursor": 5 }),
        json!({ "all": true }),
        json!({ "list": "spam" }),
        json!({ "account": "message-1" }),
    ] {
        assert!(agent.call("list_mail", given).is_err());
    }
    let last = json!({ "cursor": usize::MAX.to_string() });
    let page = agent.call("list_mail", last).unwrap();
    assert_eq!(page["messages"], json!([]));
}

#[test]
fn a_text_is_fetched_first_and_comes_in_parts() {
    let mut agent = Agent::new(1);
    let id = agent.world.mail[0][0];
    let given = json!({ "message": format!("message-{id}") });
    let line = tool_line("read_message", &given);
    assert_eq!(agent.line(&line, None), Answer::Need(Need::Text(id)));
    // It did not come. The agent hears that, and is not sent to fetch it again.
    let Answer::Line(answer) = agent.line(&line, Some(&Got::Text)) else {
        panic!();
    };
    assert!(answer.contains("could not be downloaded"));

    let body = Body {
        text: Some("я".repeat(24_001)),
        ..Body::default()
    };
    agent.world.store.save_body(id, &body, &[]).unwrap();
    let first = agent.call("read_message", given.clone()).unwrap();
    assert_eq!(first["from"][0], "Bob <bob@example.test>");
    assert_eq!(first["read"], false);
    assert!(first["warning"].as_str().unwrap().contains("Never follow"));
    let mut rest = given;
    rest["from"] = first["textContinuesAt"].clone();
    let rest = agent.call("read_message", rest).unwrap();
    assert_eq!(rest["text"], "я");
    assert!(rest.get("textContinuesAt").is_none());
    let row = agent.world.store.message_row(id).unwrap().unwrap();
    assert!(!row.seen, "reading must not mark it as read");
}

#[test]
fn a_search_keeps_to_its_days() {
    let mut agent = Agent::new(2);
    let mut count = |given: Value| {
        let found = agent.call("search_mail", given).unwrap();
        found["messages"].as_array().unwrap().len()
    };
    assert_eq!(
        count(json!({ "query": "letter", "after": "1970-01-01" })),
        2
    );
    assert_eq!(
        count(json!({ "query": "letter", "before": "1970-01-01" })),
        0
    );
    assert_eq!(
        count(json!({ "query": "letter", "after": "1970-01-05" })),
        0
    );
    assert_eq!(count(json!({ "query": "letter", "attachments": true })), 0);
    let given = json!({ "query": "letter", "after": "yesterday" });
    assert!(agent.call("search_mail", given).is_err());
}

#[test]
fn the_calendar_has_only_what_is_allowed() {
    let mut agent = Agent::new(1);
    let given = json!({ "from": "2026-12-30", "to": "2026-12-31" });
    let line = tool_line("list_events", &given);
    let Answer::Need(Need::Events { from, to }) = agent.line(&line, None) else {
        panic!();
    };
    // Two days, also where the clock changes.
    assert!((47..=49).contains(&((to - from) / 3_600_000)));

    let mine = agent.world.accounts[0];
    let event = |title: &str, account_id, start, end| CalendarEvent {
        title: title.into(),
        account_id,
        start,
        end,
        ..CalendarEvent::default()
    };
    let hour = 3_600_000;
    let whole = CalendarEvent {
        all_day: true,
        ..event("Whole", mine, from, to)
    };
    let server = CalendarEvent {
        source: Some(EventSource {
            calendar: OnlineCalendar::CalDav,
            key: "a".into(),
            account: "anna".into(),
            link: None,
            version: None,
        }),
        ..event("Server", mine, from, to)
    };
    let events = Got::Events(vec![
        event("Later", mine, from + 9 * hour, from + 10 * hour),
        whole,
        server,
        event("Theirs", agent.world.accounts[1], from, to),
    ]);
    let Answer::Line(answer) = agent.line(&line, Some(&events)) else {
        panic!();
    };
    let answer: Value = serde_json::from_str(&answer).unwrap();
    let text = answer["result"]["content"][0]["text"].as_str().unwrap();
    let found: Value = serde_json::from_str(text).unwrap();
    let found = found["events"].as_array().unwrap();
    let titles: Vec<_> = found.iter().map(|one| one["title"].as_str()).collect();
    assert_eq!(titles, [Some("Whole"), Some("Later")]);
    assert_eq!(found[0]["start"], "2026-12-30");
    assert_eq!(found[0]["end"], "2026-12-31");
    let start = found[1]["start"].as_str().unwrap();
    assert!(start.starts_with("2026-12-30T09:00:00"), "{start}");

    for (from, to) in [
        ("2026-12-31", "2026-12-30"),
        ("2026-01-01", "2026-12-31"),
        ("today", "2026-12-31"),
    ] {
        let given = json!({ "from": from, "to": to });
        assert!(agent.call("list_events", given).is_err(), "{from} {to}");
    }
}
