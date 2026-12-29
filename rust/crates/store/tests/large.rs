//! How long the lists take in a mailbox of 40,000 messages (#58):
//! `cargo test --release -p nuvora-store --test large -- --ignored --nocapture`

use nuvora_core::{Address, Envelope, Flags, FolderRole, Headers, Mailbox, ServerConfig};
use nuvora_store::{AuthType, Body, FolderState, Lane, MailStore, NewAccount, SearchFilters};
use std::time::Instant;

const MESSAGES: u32 = 40_000;
/// Every eighth message is one's own.
const SENT: u32 = 8;
/// What the interface asks for at first.
const FIRST: usize = 500;

fn letter(number: u32, uid: u32) -> Envelope {
    let own = number.is_multiple_of(SENT);
    let person = |id: u32| Address {
        name: Some(format!("Person {id}")),
        address: format!("person{id}@example.test"),
    };
    let me = Address {
        name: Some("Me".into()),
        address: "me@example.test".into(),
    };
    let other = person(number % 700);
    let (from, to) = if own { (me, other) } else { (other, me) };
    Envelope {
        uid,
        headers: Headers {
            message_id: Some(format!("<{number}@x>")),
            // Conversations of three.
            in_reply_to: (!number.is_multiple_of(3)).then(|| format!("<{}@x>", number - 1)),
            subject: Some(format!("Plan {} for the autumn catalogue", number / 3)),
            from: vec![from],
            to: vec![to],
            date: Some(1_700_000_000_000 + i64::from(number) * 60_000),
            ..Headers::default()
        },
        flags: Flags {
            seen: own || !number.is_multiple_of(25),
            ..Flags::default()
        },
        ..Envelope::default()
    }
}

fn filled(messages: u32) -> MailStore {
    let mut store = MailStore::in_memory().unwrap();
    let server = ServerConfig {
        host: "mail.example.test".into(),
        port: 993,
        implicit_tls: true,
    };
    let account = store
        .add_account(&NewAccount {
            email: "me@example.test".into(),
            display_name: None,
            provider: "imap".into(),
            auth: AuthType::Password,
            incoming: server.clone(),
            smtp: server,
        })
        .unwrap();
    let state = FolderState {
        uid_validity: 7,
        uid_next: messages + 1,
        ..FolderState::default()
    };
    for (name, role, own) in [
        ("INBOX", None, false),
        ("Sent", Some(FolderRole::Sent), true),
    ] {
        let mailbox = Mailbox {
            name: name.into(),
            role,
        };
        let numbers = (0..messages).filter(|number| number.is_multiple_of(SENT) == own);
        let page: Vec<_> = numbers.map(|number| letter(number, number + 1)).collect();
        let folder = store.begin_folder_sweep(account, &mailbox, state).unwrap();
        for page in page.chunks(200) {
            let ids = store.save_page(&folder, page, 1).unwrap();
            for id in ids.into_iter().step_by(4) {
                let text = format!(
                    "Hello, about number {id}. {}",
                    "Some words follow. ".repeat(150)
                );
                let body = Body {
                    text: Some(text),
                    ..Body::default()
                };
                store.save_body(id, &body, &[]).unwrap();
            }
        }
        store.finish_folder_sweep(folder.id).unwrap();
    }
    store.rebuild_threads(account).unwrap();
    store
}

#[test]
#[ignore = "it measures, so it needs --release"]
fn the_lists_of_a_large_mailbox() {
    let mut store = filled(MESSAGES);
    let account = store.list_accounts().unwrap()[0].id;
    let inbox = store.list_inbox(None).unwrap();
    println!(
        "rows {}, json {} KiB",
        inbox.len(),
        serde_json::to_vec(&inbox).unwrap().len() / 1024
    );
    store.set_follow_up(account, "<0@x>", Some(1)).unwrap();
    let today = store.today_start().unwrap();
    // Milliseconds a list may take on a slow machine. Most need a tenth of that.
    let within = |budget: f64, name: &str, run: &mut dyn FnMut()| {
        let mut times: Vec<_> = (0..5)
            .map(|_| {
                let start = Instant::now();
                run();
                start.elapsed().as_secs_f64() * 1000.0
            })
            .collect();
        times.sort_by(f64::total_cmp);
        // The best one: something else that runs at the same time only makes a list slower.
        println!("{name:20} {:8.1} ms of {budget}", times[0]);
        assert!(times[0] < budget, "{name} is too slow");
    };
    for lane in Lane::ALL {
        // These two look for words in every subject and sender.
        let budget = match lane {
            Lane::Purchases | Lane::Travel => 800.0,
            _ => 100.0,
        };
        within(budget, &format!("{lane:?}"), &mut || {
            let rows = store.list_lane(lane, None, today, FIRST).unwrap();
            assert!(rows.len() <= FIRST + 1);
        });
    }
    within(20.0, "conversation", &mut || {
        assert_eq!(store.thread_messages(inbox[9].id).unwrap().len(), 3);
    });
    within(300.0, "counts", &mut || {
        store.lane_counts(today).unwrap();
    });
    within(100.0, "accounts", &mut || {
        store.list_accounts().unwrap();
    });
    let filters = SearchFilters::default();
    within(1500.0, "search in every one", &mut || {
        assert_eq!(
            store.search_messages("autumn", &filters).unwrap().len(),
            200
        );
    });
    within(100.0, "search", &mut || {
        assert!(
            !store
                .search_messages("plan 77", &filters)
                .unwrap()
                .is_empty()
        );
    });
    within(300.0, "contacts", &mut || {
        store.contacts().unwrap();
    });
    within(20.0, "due reminders", &mut || {
        store.take_due_follow_ups(0).unwrap();
    });
    within(600.0, "conversations anew", &mut || {
        store.rebuild_threads(account).unwrap();
    });
}
