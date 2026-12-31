//! What the sidebar and the lists show.

use nuvora_core::{Address, Envelope, Flags, FolderRole, Headers, Mailbox, ServerConfig};
use nuvora_store::{
    ALL, AuthType, FolderState, InboxRow, Lane, MailStore, NewAccount, Operation, SearchFilters,
};

const DAY: i64 = 86_400_000;

fn account(store: &MailStore, email: &str) -> i64 {
    let server = ServerConfig {
        host: "mail.example.test".into(),
        port: 993,
        implicit_tls: true,
    };
    store
        .add_account(&NewAccount {
            email: email.into(),
            display_name: None,
            provider: "gmail".into(),
            auth: AuthType::Password,
            incoming: server.clone(),
            smtp: server,
        })
        .unwrap()
}

fn mail(uid: u32, subject: &str, change: impl FnOnce(&mut Envelope)) -> Envelope {
    let mut envelope = Envelope {
        uid,
        headers: Headers {
            message_id: Some(format!("<{subject}@x>")),
            subject: Some(subject.into()),
            from: vec![Address {
                name: None,
                address: "ann@example.test".into(),
            }],
            date: Some(DAY + i64::from(uid)),
            ..Headers::default()
        },
        ..Envelope::default()
    };
    change(&mut envelope);
    envelope
}

fn fill(
    store: &mut MailStore,
    account: i64,
    name: &str,
    role: Option<FolderRole>,
    page: &[Envelope],
) -> Vec<i64> {
    let mailbox = Mailbox {
        name: name.into(),
        role,
    };
    let state = FolderState {
        uid_validity: 7,
        uid_next: 100,
        highest_modseq: Some(1),
    };
    let folder = store.begin_folder_sweep(account, &mailbox, state).unwrap();
    let ids = store.save_page(&folder, page, 1).unwrap();
    store.finish_folder_sweep(folder.id).unwrap();
    ids
}

fn subjects(rows: &[InboxRow]) -> Vec<&str> {
    rows.iter()
        .filter_map(|row| row.subject.as_deref())
        .collect()
}

#[test]
fn every_lane_shows_its_own_mail_and_counts_it() {
    let mut store = MailStore::in_memory().unwrap();
    let mine = account(&store, "Me@example.test");
    let other = account(&store, "other@example.test");
    let to_me = |envelope: &mut Envelope| {
        envelope.headers.to.push(Address {
            name: None,
            address: "me@Example.test".into(),
        });
    };
    let inbox = fill(
        &mut store,
        mine,
        "INBOX",
        None,
        &[
            mail(1, "old", |m| m.headers.date = Some(5)),
            mail(2, "hello", to_me),
            mail(3, "news", |m| m.headers.list_id = Some("list".into())),
            mail(4, "Your ORDER is ready", |m| m.flags.seen = true),
            // Not to me, though the address ends like mine.
            mail(5, "Boarding pass", |m| {
                m.headers.to = vec![Address {
                    name: None,
                    address: "home@example.test".into(),
                }];
            }),
            mail(6, "later", |_| {}),
            mail(7, "answer", |m| {
                m.headers.in_reply_to = Some("<question@x>".into());
            }),
        ],
    );
    let seen = |envelope: &mut Envelope| {
        envelope.flags = Flags {
            seen: true,
            ..Flags::default()
        };
    };
    let to_two = |envelope: &mut Envelope| {
        seen(envelope);
        let person = |name: Option<&str>, address: &str| Address {
            name: name.map(Into::into),
            address: address.into(),
        };
        let people = [person(Some("Ann"), "ann@x"), person(None, "bob@x")];
        envelope.headers.to.extend(people);
    };
    let sent = [mail(1, "question", seen), mail(2, "unanswered", to_two)];
    fill(&mut store, mine, "Sent", Some(FolderRole::Sent), &sent);
    let drafts = [mail(1, "draft", seen)];
    fill(
        &mut store,
        mine,
        "Drafts",
        Some(FolderRole::Drafts),
        &drafts,
    );
    fill(
        &mut store,
        other,
        "INBOX",
        None,
        &[mail(1, "elsewhere", |_| {})],
    );
    store.rebuild_threads(mine).unwrap();
    assert!(store.set_snooze(inbox[5], Some(9 * DAY)).unwrap());

    let lane = |lane| store.list_lane(lane, Some(mine), DAY, ALL).unwrap();
    for (name, expected) in [
        (
            Lane::Today,
            &[
                "answer",
                "Boarding pass",
                "Your ORDER is ready",
                "news",
                "hello",
            ][..],
        ),
        (Lane::Waiting, &["unanswered"]),
        (Lane::Sent, &["unanswered", "question"]),
        (Lane::Drafts, &["draft"]),
        (Lane::Snoozed, &["later"]),
        (Lane::Mentions, &["hello"]),
        (Lane::Attachments, &[]),
        (Lane::Newsletters, &["news"]),
        (Lane::Purchases, &["Your ORDER is ready"]),
        (Lane::Travel, &["Boarding pass"]),
    ] {
        assert_eq!(subjects(&lane(name)), expected, "{name:?}");
    }
    assert_eq!(lane(Lane::Inbox).len(), 6);
    // Your own mail says who it goes to; mail from others does not.
    let to = |name| lane(name).remove(0).to;
    let people = vec!["Ann".to_owned(), "bob@x".to_owned()];
    assert_eq!(to(Lane::Waiting), Some(people.clone()));
    assert_eq!((to(Lane::Drafts), to(Lane::Mentions)), (Some(vec![]), None));
    let found = store
        .search_messages("unanswered", &Default::default())
        .unwrap();
    assert_eq!(found[0].to, Some(people));

    let counts = store.lane_counts(DAY).unwrap();
    assert_eq!(counts.len(), Lane::ALL.len());
    // Unread mail, in every account; the read order confirmation does not count.
    assert_eq!((counts[&Lane::Inbox], counts[&Lane::Purchases]), (6, 0));
    // Outgoing mail is always read, so all of it counts.
    assert_eq!((counts[&Lane::Sent], counts[&Lane::Waiting]), (2, 1));

    let accounts = store.list_accounts().unwrap();
    assert_eq!((accounts[0].unread, accounts[1].unread), (5, 1));
    assert_eq!(accounts[0].folders.len(), 3);
}

#[test]
fn a_lane_looks_for_words_and_not_for_letters_inside_them() {
    let mut store = MailStore::in_memory().unwrap();
    let mine = account(&store, "me@example.test");
    let from = |address: &'static str| {
        move |m: &mut Envelope| {
            m.headers.from = vec![Address {
                name: None,
                address: address.into(),
            }];
        }
    };
    let letters = [
        mail(1, "Your receipt", from("receipts@stripe.com")),
        mail(2, "Your trips", from("a@example.test")),
        mail(3, "Border news", from("b@example.test")),
        mail(4, "Hello", from("orders@example.test")),
    ];
    fill(&mut store, mine, "INBOX", None, &letters);
    let lane = |lane| store.list_lane(lane, None, DAY, ALL).unwrap();
    assert_eq!(subjects(&lane(Lane::Travel)), ["Your trips"]);
    assert_eq!(subjects(&lane(Lane::Purchases)), ["Hello", "Your receipt"]);
}

#[test]
fn today_begins_at_a_local_midnight_less_than_a_day_ago() {
    let store = MailStore::in_memory().unwrap();
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64;
    let age = now - store.today_start().unwrap();
    // A day with a clock change has 25 hours.
    assert!((0..25 * 3_600_000 + 1000).contains(&age), "{age}");
}

#[test]
fn snoozed_mail_leaves_the_inbox_and_comes_back_once() {
    let mut store = MailStore::in_memory().unwrap();
    let mine = account(&store, "me@example.test");
    let ids = fill(
        &mut store,
        mine,
        "INBOX",
        None,
        &[mail(1, "a", |_| {}), mail(2, "b", |_| {})],
    );
    assert!(store.set_snooze(ids[0], Some(500)).unwrap());
    assert_eq!(subjects(&store.list_inbox(None).unwrap()), ["b"]);
    assert!(store.wake_snoozed(499).unwrap().is_empty());
    assert_eq!(store.wake_snoozed(500).unwrap(), [ids[0]]);
    assert!(store.wake_snoozed(500).unwrap().is_empty());
    assert_eq!(store.list_inbox(None).unwrap().len(), 2);
    assert!(!store.set_snooze(ids[0], None).unwrap(), "nothing to undo");
}

#[test]
fn a_label_change_is_local_at_once_and_queued_for_the_server() {
    let mut store = MailStore::in_memory().unwrap();
    let mine = account(&store, "me@example.test");
    let work = |m: &mut Envelope| m.labels = Some(vec!["Work".into(), "\\Inbox".into()]);
    let ids = fill(&mut store, mine, "INBOX", None, &[mail(1, "a", work)]);
    assert_eq!(store.set_label(ids[0], " Work ", true).unwrap(), None);
    assert_eq!(store.set_label(ids[0], "\\Trash", true).unwrap(), None);
    let labels = store.set_label(ids[0], "Bills", true).unwrap().unwrap();
    assert_eq!(labels, ["Bills", "Work"]);
    let labels = store.set_label(ids[0], "Work", false).unwrap().unwrap();
    assert_eq!(labels, ["Bills"]);

    let catalog = &store.list_accounts().unwrap()[0].labels;
    let bills = catalog.iter().find(|label| label.name == "Bills").unwrap();
    assert_eq!(store.list_label(bills.id, ALL).unwrap()[0].id, ids[0]);
    let queue = store.pending_operations(mine).unwrap();
    assert_eq!(queue.len(), 2);
    assert_eq!(
        queue[0].operation,
        Operation::Label {
            folder: "INBOX".into(),
            uid: 1,
            add: vec!["Bills".into()],
            remove: vec![],
            uid_validity: Some(7),
        }
    );
}

#[test]
fn attachment_search_follows_the_message_filters() {
    let mut store = MailStore::in_memory().unwrap();
    let mine = account(&store, "me@example.test");
    let other = account(&store, "other@example.test");
    let file = |name: &str, kind: &str| {
        let part = nuvora_core::AttachmentPart {
            filename: Some(name.into()),
            mime_type: Some(kind.into()),
            ..Default::default()
        };
        move |m: &mut Envelope| m.attachments.push(part)
    };
    let text = mail(1, "a", file("design.txt", "text/plain"));
    let pdf = mail(1, "b", file("studio-design.pdf", "application/pdf"));
    fill(&mut store, mine, "INBOX", None, &[text]);
    fill(&mut store, other, "INBOX", None, &[pdf]);
    let find = |query: &str, account_id| {
        let filters = SearchFilters {
            account_id,
            ..SearchFilters::default()
        };
        let hits = store.search_attachments(query, &filters).unwrap();
        assert!(hits.iter().all(|hit| !hit.has_file));
        hits.into_iter().map(|hit| hit.filename).collect::<Vec<_>>()
    };
    assert_eq!(find("des", None).len(), 2);
    assert_eq!(find("pdf", None), ["studio-design.pdf"]);
    assert_eq!(find("des", Some(mine)), ["design.txt"]);
    assert!(find("pdf", Some(mine)).is_empty());
}

#[test]
fn only_unread_mail_in_the_inbox_is_news() {
    let mut store = MailStore::in_memory().unwrap();
    let me = account(&store, "me@example.test");
    let read = |envelope: &mut Envelope| envelope.flags.seen = true;
    let page = [
        mail(1, "old", |_| {}),
        mail(2, "news", |_| {}),
        mail(3, "read elsewhere", read),
        mail(4, "newest", |_| {}),
    ];
    let mut arrived = fill(&mut store, me, "INBOX", None, &page).split_off(1);
    let copy = [mail(1, "my own", |_| {})];
    let (sent, junk) = (Some(FolderRole::Sent), Some(FolderRole::Junk));
    arrived.extend(fill(&mut store, me, "Sent", sent, &copy));
    arrived.extend(fill(&mut store, me, "Spam", junk, &copy));

    let news = store.unread_in_inbox(&arrived).unwrap();
    assert_eq!(subjects(&news), ["newest", "news"]);
    assert!(store.unread_in_inbox(&[]).unwrap().is_empty());
}

#[test]
fn a_message_that_gmail_has_in_several_folders_is_shown_once() {
    let mut store = MailStore::in_memory().unwrap();
    let me = account(&store, "me@example.test");
    let file = |m: &mut Envelope| {
        m.labels = Some(vec!["Work".into()]);
        m.attachments.push(nuvora_core::AttachmentPart {
            filename: Some("plan.pdf".into()),
            ..Default::default()
        });
    };
    let question = mail(1, "question", file);
    let answer = mail(2, "answer", |m| {
        m.headers.in_reply_to = Some("<question@x>".into());
    });
    // Another message that only took the Message-ID of the first.
    let mut stranger = question.clone();
    stranger.uid = 3;
    stranger.headers.from[0].address = "eve@example.test".into();
    let everything = [question.clone(), answer.clone(), stranger];
    let (archive, sent) = (Some(FolderRole::Archive), Some(FolderRole::Sent));
    let all = fill(&mut store, me, "[Gmail]/All Mail", archive, &everything);
    let sent = fill(&mut store, me, "[Gmail]/Sent Mail", sent, &[answer]);
    let inbox = fill(&mut store, me, "INBOX", None, &[question]);
    store.rebuild_threads(me).unwrap();
    let ids = |rows: Vec<InboxRow>| {
        let mut ids: Vec<_> = rows.iter().map(|row| row.id).collect();
        ids.sort_unstable();
        ids
    };

    let filters = SearchFilters::default();
    let shown = [all[2], sent[0], inbox[0]];
    assert_eq!(ids(store.thread_messages(inbox[0]).unwrap()), shown);
    let opened = ids(store.thread_messages(all[0]).unwrap());
    assert_eq!(opened, [all[0], all[2], sent[0]]);
    let found = |text| ids(store.search_messages(text, &filters).unwrap());
    assert_eq!(found("answer"), [sent[0]]);
    assert_eq!(found("question"), [all[2], inbox[0]]);
    let files = store.search_attachments("plan", &filters).unwrap();
    let files: Vec<_> = files.iter().map(|hit| hit.message_id).collect();
    assert_eq!(files.len(), 2);
    assert!(files.contains(&inbox[0]) && files.contains(&all[2]));

    let label = store.list_accounts().unwrap()[0].labels[0].id;
    assert_eq!(
        ids(store.list_label(label, ALL).unwrap()),
        [all[2], inbox[0]]
    );
    let lane = store.list_lane(Lane::Attachments, None, 0, ALL).unwrap();
    assert_eq!(ids(lane), [all[2], inbox[0]]);

    let folder = store.list_folders(me).unwrap();
    let folder = folder.iter().find(|f| f.name == "[Gmail]/All Mail");
    assert_eq!(store.list_folder(folder.unwrap().id, ALL).unwrap().len(), 3);
    let only = SearchFilters {
        folder_id: folder.map(|f| f.id),
        ..filters
    };
    assert_eq!(
        ids(store.search_messages("answer", &only).unwrap()),
        [all[1]]
    );
}

#[test]
fn a_message_without_a_reply_comes_back_until_somebody_replies() {
    let mut store = MailStore::in_memory().unwrap();
    let mine = account(&store, "me@example.test");
    let sent = Some(FolderRole::Sent);
    // Set while the message is written: its copy in Sent comes later.
    store.set_follow_up(mine, "<quote@x>", Some(500)).unwrap();
    assert!(store.take_due_follow_ups(900).unwrap().is_empty());
    let page = [mail(1, "quote", |_| {}), mail(2, "visit", |_| {})];
    let ids = fill(&mut store, mine, "Sent", sent, &page);
    let news = [mail(9, "news", |_| {})];
    let inbox = fill(&mut store, mine, "INBOX", None, &news);
    store.rebuild_threads(mine).unwrap();
    assert!(store.remind_about(ids[1], Some(1000)).unwrap());
    assert!(
        !store.remind_about(inbox[0], Some(1000)).unwrap(),
        "not yours"
    );

    let due = |store: &MailStore, now| store.take_due_follow_ups(now).unwrap();
    let shown = |store: &MailStore| {
        let rows = store.list_inbox(None).unwrap();
        subjects(&rows).join(", ")
    };
    assert!(due(&store, 499).is_empty());
    assert_eq!(shown(&store), "news");
    assert_eq!(subjects(&due(&store, 999)), ["quote"]);
    assert!(due(&store, 999).is_empty(), "told once");
    assert_eq!(
        shown(&store),
        "quote, news",
        "it is older, and stands first"
    );
    assert_eq!(store.list_inbox(None).unwrap()[0].remind_at, Some(500));

    // Later, then due again.
    assert!(store.remind_about(ids[0], Some(2000)).unwrap());
    assert_eq!(shown(&store), "news");
    assert_eq!(subjects(&due(&store, 2000)), ["quote", "visit"]);

    // Snoozed, it is out of the way for a while.
    store.set_snooze(ids[0], Some(9000)).unwrap();
    assert_eq!(shown(&store), "visit, news");
    store.set_snooze(ids[0], None).unwrap();

    // Writing again ends what is due, and nothing that is still ahead.
    assert!(store.remind_about(ids[1], Some(3000)).unwrap());
    for id in ["<quote@x>", "<visit@x>"] {
        store.end_due_follow_up(mine, id).unwrap();
    }
    assert_eq!(shown(&store), "news");
    assert_eq!(subjects(&due(&store, 3000)), ["visit"]);
    assert!(store.remind_about(ids[0], Some(3000)).unwrap());
    assert_eq!(subjects(&due(&store, 3000)), ["quote"]);

    // No longer waiting for one, and a reply to the other.
    assert!(store.remind_about(ids[1], None).unwrap());
    assert_eq!(shown(&store), "quote, news");
    let reply = mail(10, "re", |m| {
        m.headers.in_reply_to = Some("<quote@x>".into());
    });
    fill(&mut store, mine, "INBOX", None, &[news[0].clone(), reply]);
    store.rebuild_threads(mine).unwrap();
    assert_eq!(shown(&store), "re, news");
    assert!(due(&store, 9000).is_empty());
    assert_eq!(store.message_row(ids[0]).unwrap().unwrap().remind_at, None);
}

#[test]
fn a_conversation_keeps_its_place_when_mail_comes_in() {
    let mut store = MailStore::in_memory().unwrap();
    let mine = account(&store, "me@example.test");
    let reply = |uid, subject: &str, to: &str| {
        mail(uid, subject, |m| {
            m.headers.in_reply_to = Some(format!("<{to}@x>"));
        })
    };
    let mut page = vec![
        mail(1, "one", |_| {}),
        reply(2, "two", "one"),
        mail(3, "three", |_| {}),
    ];
    let threads = |store: &MailStore| {
        let mut rows = store.list_inbox(None).unwrap();
        rows.sort_by_key(|row| row.date);
        rows.iter()
            .map(|row| row.thread_id.unwrap())
            .collect::<Vec<_>>()
    };
    fill(&mut store, mine, "INBOX", None, &page);
    assert_eq!(store.rebuild_threads(mine).unwrap(), 2);
    let before = threads(&store);
    assert!(before[0] == before[1] && before[1] != before[2]);
    store.rebuild_threads(mine).unwrap();
    assert_eq!(threads(&store), before);

    // One message joins the two conversations: one of them is left.
    page.push(mail(4, "four", |m| {
        m.headers.references = Some("<two@x> <three@x>".into());
    }));
    fill(&mut store, mine, "INBOX", None, &page);
    assert_eq!(store.rebuild_threads(mine).unwrap(), 1);
    assert_eq!(threads(&store), [before[0]; 4]);
    assert_eq!(store.list_lane(Lane::Inbox, None, 0, 2).unwrap().len(), 2);

    // Without the message that joined them they are two again.
    let folder = store.folder_named(mine, "INBOX").unwrap().unwrap();
    store
        .save_changes(&folder, &[], &[], &[4], FolderState::default())
        .unwrap();
    assert_eq!(store.rebuild_threads(mine).unwrap(), 2);
    let after = threads(&store);
    assert!(after[0] == after[1] && after[1] != after[2]);
}
