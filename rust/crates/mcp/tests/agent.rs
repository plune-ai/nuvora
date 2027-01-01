//! What an agent gets, line by line.

use nuvora_core::{
    Address, Envelope, FolderRole, Headers, Mailbox, ServerConfig,
    view::{CalendarEvent, Change, EventSource, OnlineCalendar, Rights, Rsvp},
};
use nuvora_mcp::{Answer, Got, Need, Session};
use nuvora_store::{Access, AuthType, Body, FolderState, Look, MailStore, NewAccount, SavedFile};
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
    rights: Rights,
    world: World,
    session: Session,
}

impl Agent {
    fn new(count: u32) -> Self {
        let (world, session) = (world(count), Session::default());
        Self {
            rights: Rights::Read,
            world,
            session,
        }
    }

    fn line(&mut self, line: &str, got: Option<&Got>) -> Answer {
        let access = Access {
            name: "One".into(),
            accounts: self.world.accounts[..1].to_vec(),
            rights: self.rights,
        };
        self.session.answer(&self.world.store, &access, line, got)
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

#[test]
fn an_agent_that_only_reads_is_not_told_of_more() {
    let mut agent = Agent::new(1);
    let given = json!({ "messages": ["message-1"], "as": "read" });
    let answer = agent.ask(
        "tools/call",
        json!({ "name": "mark_messages", "arguments": given }),
    );
    assert_eq!(answer["error"]["message"], "Unknown tool: mark_messages");
    agent.rights = Rights::Organize;
    let list = agent.ask("tools/list", json!({}));
    let tools = list["result"]["tools"].as_array().unwrap();
    assert_eq!(tools.len(), 13);
    for tool in &tools[7..11] {
        assert_eq!(tool["annotations"]["readOnlyHint"], false);
        assert_eq!(tool["inputSchema"]["required"][0], "messages");
    }
}

#[test]
fn an_agent_may_organize_what_it_sees() {
    let mut agent = Agent::new(3);
    agent.rights = Rights::Organize;
    let name = |id: i64| format!("message-{id}");
    let (own, foreign) = (agent.world.mail[0].clone(), agent.world.mail[1][0]);
    let mut folder = |account: usize, name: &str, role| {
        let folder = Mailbox {
            name: name.into(),
            role,
        };
        let state = FolderState {
            uid_validity: 7,
            uid_next: 1,
            highest_modseq: None,
        };
        let account = agent.world.accounts[account];
        let store = &mut agent.world.store;
        store
            .begin_folder_sweep(account, &folder, state)
            .unwrap()
            .id
    };
    let receipts = folder(0, "Receipts", None);
    let trash = folder(0, "Trash", Some(FolderRole::Trash));
    let theirs = folder(1, "Receipts", None);

    let given = json!({ "messages": [name(own[0]), name(own[1]), name(own[0])], "as": "unread" });
    let line = tool_line("mark_messages", &given);
    let change = Change::Read { on: false };
    let messages = own[..2].to_vec();
    assert_eq!(
        agent.line(&line, None),
        Answer::Need(Need::Change { messages, change })
    );
    let got = Got::Changed {
        count: 1,
        problem: None,
    };
    let Answer::Line(answer) = agent.line(&line, Some(&got)) else {
        panic!("no answer");
    };
    assert!(answer.contains(r#"\"changed\":1"#), "{answer}");
    assert_eq!(agent.session.look(), None);

    let to =
        |folder: i64| json!({ "messages": [name(own[0])], "folder": format!("folder-{folder}") });
    assert_eq!(
        agent.line(&tool_line("move_messages", &to(receipts)), None),
        Answer::Need(Need::Change {
            messages: vec![own[0]],
            change: Change::Move {
                folder: receipts,
                name: "Receipts".into(),
            },
        })
    );
    let mut refused = |tool: &str, given: Value| agent.call(tool, given).unwrap_err();
    assert_eq!(
        refused("move_messages", to(trash)),
        "You may not delete mail."
    );
    let nowhere = refused("move_messages", to(theirs));
    assert!(
        nowhere.ends_with(&format!("has no folder-{theirs}.")),
        "{nowhere}"
    );
    assert_eq!(
        refused(
            "mark_messages",
            json!({ "messages": [name(own[0]), name(foreign)], "as": "read" })
        ),
        format!("There is no message-{foreign}.")
    );
    let many = vec![name(own[0]); 101];
    for (tool, given) in [
        ("mark_messages", json!({ "messages": [], "as": "read" })),
        ("mark_messages", json!({ "messages": many, "as": "read" })),
        (
            "mark_messages",
            json!({ "messages": [name(own[0])], "as": "gone" }),
        ),
        (
            "label_messages",
            json!({ "messages": [name(own[0])], "label": "Work" }),
        ),
        (
            "snooze_messages",
            json!({ "messages": [name(own[0])], "until": "2020-01-01T09:00" }),
        ),
        (
            "snooze_messages",
            json!({ "messages": [name(own[0])], "until": "tomorrow" }),
        ),
    ] {
        refused(tool, given);
    }
}

#[test]
fn the_log_hears_how_an_agent_looks() {
    let mut agent = Agent::new(1);
    let id = format!("message-{}", agent.world.mail[0][0]);
    agent
        .call("search_mail", json!({ "query": " letter " }))
        .unwrap();
    assert_eq!(agent.session.look(), Some(Look::Search("letter".into())));
    agent
        .call("search_mail", json!({ "query": "x", "cursor": "?" }))
        .unwrap_err();
    assert_eq!(agent.session.look(), None);
    agent.call("list_mail", json!({})).unwrap();
    assert_eq!(agent.session.look(), Some(Look::Lists));
    let line = tool_line("read_message", &json!({ "message": id }));
    assert_eq!(
        agent.line(&line, None),
        Answer::Need(Need::Text(agent.world.mail[0][0]))
    );
    assert_eq!(agent.session.look(), None);
    agent.line(&line, Some(&Got::Text));
    assert_eq!(agent.session.look(), Some(Look::Message));
}

#[test]
fn an_agent_may_add_an_event_for_nobody_else() {
    let mut agent = Agent::new(1);
    let plan =
        |start: &str, end: &str| json!({ "title": " Studio\nvisit ", "start": start, "end": end });
    let params = json!({ "name": "add_event", "arguments": plan("2027-01-06", "2027-01-06") });
    let unknown = agent.ask("tools/call", params);
    assert_eq!(unknown["error"]["message"], "Unknown tool: add_event");

    agent.rights = Rights::Organize;
    let mut asked = |given: &Value| match agent.line(&tool_line("add_event", given), None) {
        Answer::Need(Need::Event(event)) => *event,
        other => panic!("{other:?}"),
    };
    let one = asked(&plan("2027-01-06T10:00:00Z", "2027-01-06T11:00:00Z"));
    assert_eq!((one.title.as_str(), one.all_day), ("Studio visit", false));
    assert_eq!(one.end - one.start, 3_600_000);
    let days = asked(&plan("2027-01-06", "2027-01-07"));
    assert!(days.all_day);
    assert_eq!(days.end - days.start, 2 * 86_400_000, "the last day too");

    let account = agent.world.accounts[0];
    assert_eq!((one.account_id, days.account_id), (account, account));
    let mut foreign = plan("2027-01-06", "2027-01-06");
    foreign["account"] = json!(format!("account-{}", agent.world.accounts[1]));
    let mut guests = plan("2027-01-06", "2027-01-06");
    guests["guests"] = json!(["bob@example.test"]);
    for (why, given) in [
        ("not its account", foreign),
        ("guests", guests),
        ("backwards", plan("2027-01-07", "2027-01-06")),
        ("backwards", plan("2027-01-06T11:00", "2027-01-06T10:00")),
        ("a day and a time", plan("2027-01-06", "2027-01-06T10:00")),
        ("no day", plan("tomorrow", "tomorrow")),
        (
            "no title",
            json!({ "title": " ", "start": "2027-01-06", "end": "2027-01-06" }),
        ),
    ] {
        assert!(agent.call("add_event", given).is_err(), "{why}");
    }
}

#[test]
fn an_agent_asks_to_move_an_event_of_the_person() {
    let mut agent = Agent::new(1);
    let [mine, theirs] = agent.world.accounts[..] else {
        panic!();
    };
    let at = 1_800_000_000_000;
    let hour = 3_600_000;
    let plain = CalendarEvent {
        id: Some(4),
        account_id: mine,
        title: "Studio visit".into(),
        location: Some("Room 2".into()),
        start: at,
        end: at + hour,
        remind_at: Some(at - hour),
        ..CalendarEvent::default()
    };
    let online = |key: &str, version: Option<&str>| CalendarEvent {
        id: None,
        source: Some(EventSource {
            calendar: OnlineCalendar::Google,
            key: key.into(),
            account: "anna".into(),
            link: None,
            version: version.map(str::to_owned),
        }),
        ..plain.clone()
    };
    let series = CalendarEvent {
        repeats: Some("Every day".into()),
        ..plain.clone()
    };
    let invited = CalendarEvent {
        organizer: Some("Bob".into()),
        ..plain.clone()
    };
    let foreign = CalendarEvent {
        id: Some(5),
        account_id: theirs,
        ..plain.clone()
    };
    let all = [
        plain.clone(),
        online("a-b", Some("1")),
        online("shown", None),
        series,
        invited,
        foreign,
    ];
    let events = Got::Events(all.to_vec());

    agent.rights = Rights::Everything;
    let answer = |answer: Answer| -> Value {
        let Answer::Line(line) = answer else {
            panic!("{answer:?}");
        };
        serde_json::from_str::<Value>(&line).unwrap()["result"].clone()
    };
    let list = tool_line(
        "list_events",
        &json!({ "from": "2027-01-15", "to": "2027-01-15" }),
    );
    let list = answer(agent.line(&list, Some(&events)));
    let list: Value = serde_json::from_str(list["content"][0]["text"].as_str().unwrap()).unwrap();
    let ids = list["events"].as_array().unwrap().iter();
    let ids: Vec<_> = ids
        .map(|one| one["id"].as_str().unwrap_or("none"))
        .collect();
    let there = format!("event-{at}-{mine}-a-b");
    let here = format!("event-{at}-4");
    assert_eq!(ids, [&here, &there, "none", "none", "none"]);

    let given = |id: &str| json!({ "event": id, "start": "2027-02-01T09:00:00Z", "end": "2027-02-01T10:00:00Z" });
    for (id, before) in [(&here, &all[0]), (&there, &all[1])] {
        let line = tool_line("change_event", &given(id));
        let Answer::Need(Need::Events { from, to }) = agent.line(&line, None) else {
            panic!("it is looked up first");
        };
        assert!(from < at && at < to);
        let Answer::Need(Need::Move { before: old, after }) = agent.line(&line, Some(&events))
        else {
            panic!("the person is asked");
        };
        assert_eq!(*old, *before);
        let expected = CalendarEvent {
            start: after.start,
            end: after.start + hour,
            remind_at: Some(after.start - hour),
            ..before.clone()
        };
        assert_eq!(*after, expected, "the rest stays");
        assert_ne!(after.start, at);
    }
    let foreign = format!("event-{at}-5");
    let shown = format!("event-{at}-{mine}-shown");
    for id in [
        foreign.as_str(),
        &shown,
        "event-1-4",
        "event-4",
        "message-1",
    ] {
        let line = tool_line("change_event", &given(id));
        let refused = answer(agent.line(&line, Some(&events)));
        assert_eq!(refused["isError"], true, "{id}");
    }

    agent.rights = Rights::Organize;
    let params = json!({ "name": "change_event", "arguments": given(&here) });
    let unknown = agent.ask("tools/call", params);
    assert_eq!(unknown["error"]["message"], "Unknown tool: change_event");
}

#[test]
fn an_agent_asks_to_answer_an_invitation() {
    let mut agent = Agent::new(2);
    agent.rights = Rights::Everything;
    let [with, without] = agent.world.mail[0][..] else {
        panic!();
    };
    let given = |id: i64| json!({ "message": format!("message-{id}"), "answer": "tentative" });
    let line = tool_line("answer_invitation", &given(with));
    assert_eq!(agent.line(&line, None), Answer::Need(Need::Text(with)));

    let file = SavedFile {
        filename: Some("invite.ics".into()),
        mime_type: None,
        content_id: None,
        size: 1,
        path: "invite.ics".into(),
    };
    let store = &mut agent.world.store;
    store.save_body(with, &Body::default(), &[file]).unwrap();
    store.save_body(without, &Body::default(), &[]).unwrap();
    let Answer::Need(Need::Answer { answer, .. }) = agent.line(&line, None) else {
        panic!("the person is asked");
    };
    assert_eq!(answer, Rsvp::Tentative);

    let mut wrong = given(with);
    wrong["answer"] = json!("yes");
    let foreign = given(agent.world.mail[1][0]);
    for (why, given) in [
        ("no invitation", given(without)),
        ("not its account", foreign),
        ("no answer", wrong),
    ] {
        assert!(agent.call("answer_invitation", given).is_err(), "{why}");
    }
}

#[test]
fn an_agent_writes_drafts_and_asks_to_send() {
    let mut agent = Agent::new(1);
    let own = agent.world.mail[0][0];
    let account = agent.world.accounts[0];
    let reply = json!({
        "to": ["bob@example.test"], "text": "Yes.", "subject": "Other",
        "reply_to": format!("message-{own}"),
    });
    agent.rights = Rights::Organize;
    let Answer::Need(Need::Draft(written)) = agent.line(&tool_line("save_draft", &reply), None)
    else {
        panic!("no draft");
    };
    assert_eq!((written.account, written.replies), (account, Some(own)));
    let message = &written.message;
    assert_eq!(
        message.subject, "Re: Letter 1 to anna",
        "not the one it gave"
    );
    assert_eq!(message.in_reply_to.as_deref(), Some("<1@anna>"));
    assert_eq!(message.references.as_deref(), Some("<1@anna>"));
    let given = json!({ "name": "send_message", "arguments": reply });
    let unknown = agent.ask("tools/call", given);
    assert_eq!(unknown["error"]["message"], "Unknown tool: send_message");

    agent.rights = Rights::Everything;
    let list = agent.ask("tools/list", json!({}));
    assert_eq!(list["result"]["tools"].as_array().unwrap().len(), 16);
    let line = tool_line("send_message", &reply);
    assert_eq!(
        agent.line(&line, None),
        Answer::Need(Need::Send(written)),
        "nothing goes out by itself"
    );
    let got = Got::Written {
        state: "refused",
        note: None,
    };
    let Answer::Line(answer) = agent.line(&line, Some(&got)) else {
        panic!("no answer");
    };
    assert!(answer.contains(r#"\"state\":\"refused\""#), "{answer}");

    let foreign = format!("message-{}", agent.world.mail[1][0]);
    let new = |to: &str| json!({ "to": [to], "text": "x", "subject": "x" });
    for (to, given) in [
        ("a name", new("bob@example.test <eve@example.test>")),
        ("two", new("bob@example.test,eve@example.test")),
        ("a line", new("bob@example.test\nBcc:eve@example.test")),
        ("turned", new("bob\u{202e}moc@example.test")),
        ("not drawn", new("bob\u{200b}@example.test")),
        ("joined", new("bob\u{200d}@example.test")),
        (
            "a hidden word",
            json!({ "to": ["a@b.c"], "text": "Hi\u{e0041}", "subject": "x" }),
        ),
        (
            "a turned subject",
            json!({ "to": ["a@b.c"], "text": "x", "subject": "a\u{202e}b" }),
        ),
        ("nobody", json!({ "to": [], "text": "x", "subject": "x" })),
        (
            "no subject",
            json!({ "to": ["a@b.c"], "text": "x", "subject": " \n" }),
        ),
        (
            "not its message",
            json!({ "to": ["a@b.c"], "text": "x", "reply_to": foreign }),
        ),
        (
            "not its account",
            json!({ "to": ["a@b.c"], "text": "x", "subject": "x",
            "account": format!("account-{}", agent.world.accounts[1]) }),
        ),
        (
            "a file",
            json!({ "to": ["a@b.c"], "text": "x", "subject": "x", "attachments": ["/etc/passwd"] }),
        ),
    ] {
        assert!(agent.call("send_message", given).is_err(), "{to}");
    }
    // A family, a heart, Persian and an address in Ukrainian.
    let text = "👨\u{200d}👩\u{200d}👧 ❤\u{fe0f}\n\tمی\u{200c}خواهم";
    let given = json!({ "account": format!("account-{account}"), "to": ["пошта@example.test"],
        "text": text, "subject": "Привіт" });
    let line = tool_line("send_message", &given);
    assert!(matches!(
        agent.line(&line, None),
        Answer::Need(Need::Send(_))
    ));
}
