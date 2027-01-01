//! What a synchronization pass and the mailbox actions leave in the store.

use nuvora_core::{
    Address, AttachmentPart, Envelope, Flags, FolderRole, Headers, Mailbox, MessageState,
    ServerConfig,
};
use nuvora_store::{
    ALL, AuthType, Body, FolderRecord, FolderState, MailStore, NewAccount, Operation, SavedFile,
    SearchFilters, StoreError,
};

fn server() -> ServerConfig {
    ServerConfig {
        host: "mail.example.test".into(),
        port: 993,
        implicit_tls: true,
    }
}

fn account(store: &MailStore, email: &str) -> i64 {
    store
        .add_account(&NewAccount {
            email: email.into(),
            display_name: None,
            provider: "imap".into(),
            auth: AuthType::Password,
            incoming: server(),
            smtp: server(),
        })
        .unwrap()
}

fn state(uid_validity: u32, uid_next: u32) -> FolderState {
    FolderState {
        uid_validity,
        uid_next,
        highest_modseq: Some(u64::MAX),
    }
}

fn mailbox(name: &str, role: Option<FolderRole>) -> Mailbox {
    Mailbox {
        name: name.into(),
        role,
    }
}

fn envelope(uid: u32, subject: &str) -> Envelope {
    Envelope {
        uid,
        headers: Headers {
            message_id: Some(format!("<{uid}@example.test>")),
            subject: Some(subject.into()),
            from: vec![Address {
                name: Some("Ann \"Q\"".into()),
                address: "Ann@Example.test".into(),
            }],
            to: vec![Address {
                name: None,
                address: "me@example.test".into(),
            }],
            date: Some(i64::from(uid) * 1000),
            ..Headers::default()
        },
        ..Envelope::default()
    }
}

fn swept(store: &mut MailStore, account: i64, name: &str, uids: &[u32]) -> FolderRecord {
    let role = (name == "Trash").then_some(FolderRole::Trash);
    let folder = store
        .begin_folder_sweep(account, &mailbox(name, role), state(7, 100))
        .unwrap();
    let page: Vec<_> = uids.iter().map(|uid| envelope(*uid, "Hello")).collect();
    store.save_page(&folder, &page, 1).unwrap();
    store.finish_folder_sweep(folder.id).unwrap();
    store.folder(folder.id).unwrap().unwrap()
}

#[test]
fn an_interrupted_sweep_resumes_below_the_cursor_and_keeps_the_first_sync_points() {
    let mut store = MailStore::in_memory().unwrap();
    let account = account(&store, "me@example.test");
    let inbox = mailbox("INBOX", None);
    let folder = store
        .begin_folder_sweep(account, &inbox, state(7, 50))
        .unwrap();
    store
        .save_page(&folder, &[envelope(49, "a"), envelope(48, "b")], 48)
        .unwrap();

    // The app stopped, and one message arrived before it started again.
    let resumed = store
        .begin_folder_sweep(account, &inbox, state(7, 51))
        .unwrap();
    assert_eq!(resumed.sync_cursor, Some(48));
    assert_eq!(resumed.uid_next, Some(50), "UID 50 must still count as new");
    assert!(!resumed.initial_synced);

    // Saving a page twice changes nothing.
    store
        .save_page(&folder, &[envelope(48, "b"), envelope(47, "c")], 47)
        .unwrap();
    assert_eq!(store.folder_uids(folder.id).unwrap().len(), 3);
}

#[test]
fn a_renumbered_folder_forgets_mail_cached_under_the_old_uids() {
    let mut store = MailStore::in_memory().unwrap();
    let account = account(&store, "me@example.test");
    let folder = swept(&mut store, account, "INBOX", &[1, 2]);
    let again = store
        .begin_folder_sweep(account, &mailbox("INBOX", None), state(8, 3))
        .unwrap();
    assert_eq!(again.id, folder.id);
    assert_eq!((again.uid_validity, again.uid_next), (Some(8), Some(3)));
    assert!(store.folder_uids(folder.id).unwrap().is_empty());
}

#[test]
fn an_incremental_pass_applies_flags_arrivals_and_removals_together() {
    let mut store = MailStore::in_memory().unwrap();
    let account = account(&store, "me@example.test");
    let folder = swept(&mut store, account, "INBOX", &[1, 2, 3]);
    let seen = Flags {
        seen: true,
        ..Flags::default()
    };
    let arrived = store
        .save_changes(
            &folder,
            &[MessageState {
                uid: 1,
                flags: seen,
                labels: None,
            }],
            &[envelope(100, "New")],
            &[2],
            state(7, 101),
        )
        .unwrap();
    assert_eq!(arrived.len(), 1);
    let rows = store.list_folder(folder.id, ALL).unwrap();
    let subjects: Vec<_> = rows.iter().map(|row| (row.date, row.seen)).collect();
    assert_eq!(
        subjects,
        [
            (Some(100_000), false),
            (Some(3000), false),
            (Some(1000), true)
        ]
    );
    let folder = store.folder(folder.id).unwrap().unwrap();
    assert_eq!(folder.highest_modseq, Some(u64::MAX));
    assert_eq!(folder.uid_next, Some(101));
}

#[test]
fn a_new_message_never_gets_the_number_of_one_that_is_gone() {
    let mut store = MailStore::in_memory().unwrap();
    let account = account(&store, "me@example.test");
    let folder = swept(&mut store, account, "INBOX", &[1]);
    let old = store.list_folder(folder.id, ALL).unwrap()[0].id;
    // The newest message was deleted elsewhere while somebody has it open here.
    let arrived = store
        .save_changes(&folder, &[], &[envelope(2, "New")], &[1], state(7, 3))
        .unwrap();
    assert_ne!(arrived, [old]);
    let body = Body {
        text: Some("the old text".into()),
        ..Body::default()
    };
    store.save_body(old, &body, &[]).unwrap();
    let new = store.message(arrived[0]).unwrap().unwrap();
    assert_eq!((new.text, new.fetched), (None, false));
}

#[test]
fn a_flag_change_is_local_at_once_and_queues_only_the_difference() {
    let mut store = MailStore::in_memory().unwrap();
    let account = account(&store, "me@example.test");
    let folder = swept(&mut store, account, "INBOX", &[5]);
    let id = store.list_folder(folder.id, ALL).unwrap()[0].id;

    assert!(store.set_flags(id, Some(true), None).unwrap().is_some());
    assert_eq!(store.set_flags(id, Some(true), None).unwrap(), None);
    assert!(store.list_folder(folder.id, ALL).unwrap()[0].seen);

    let queue = store.pending_operations(account).unwrap();
    assert_eq!(queue.len(), 1);
    assert_eq!(
        queue[0].operation,
        Operation::Flag {
            folder: "INBOX".into(),
            uid: 5,
            add: vec!["\\Seen".into()],
            remove: vec![],
            uid_validity: Some(7),
        }
    );
    store.finish_operation(queue[0].id).unwrap();
    assert!(store.pending_operations(account).unwrap().is_empty());
}

#[test]
fn a_move_leaves_the_list_and_never_crosses_accounts() {
    let mut store = MailStore::in_memory().unwrap();
    let mine = account(&store, "me@example.test");
    let other = account(&store, "other@example.test");
    let inbox = swept(&mut store, mine, "INBOX", &[5]);
    let foreign = swept(&mut store, other, "INBOX", &[]);
    let id = store.list_folder(inbox.id, ALL).unwrap()[0].id;

    assert!(!store.move_to_role(id, FolderRole::Trash).unwrap());
    assert!(!store.move_to_folder(id, foreign.id).unwrap());
    assert!(!store.move_to_folder(id, inbox.id).unwrap());
    assert_eq!(store.list_folder(inbox.id, ALL).unwrap().len(), 1);

    swept(&mut store, mine, "Trash", &[]);
    assert!(store.move_to_role(id, FolderRole::Trash).unwrap());
    assert!(store.list_folder(inbox.id, ALL).unwrap().is_empty());
    assert_eq!(
        store.pending_operations(mine).unwrap()[0].operation,
        Operation::Move {
            source_folder: "INBOX".into(),
            uid: 5,
            target_folder: "Trash".into(),
            uid_validity: Some(7),
        }
    );
}

#[test]
fn a_command_that_keeps_failing_stops_being_retried() {
    let mut store = MailStore::in_memory().unwrap();
    let account = account(&store, "me@example.test");
    let folder = swept(&mut store, account, "INBOX", &[5]);
    let id = store.list_folder(folder.id, ALL).unwrap()[0].id;
    store.set_flags(id, None, Some(true)).unwrap();
    let mut attempts = 0;
    while let Some(queued) = store.pending_operations(account).unwrap().pop() {
        assert_eq!(queued.attempts, attempts);
        store.fail_operation(queued.id, "offline", false).unwrap();
        attempts += 1;
    }
    assert_eq!(attempts, 8);
}

#[test]
fn a_body_becomes_searchable_and_a_new_envelope_keeps_downloaded_files() {
    let mut store = MailStore::in_memory().unwrap();
    let account = account(&store, "me@example.test");
    let folder = swept(&mut store, account, "INBOX", &[]);
    let mut with_file = envelope(9, "Report");
    with_file.attachments = vec![AttachmentPart {
        filename: Some("report.pdf".into()),
        part_id: Some("2".into()),
        ..AttachmentPart::default()
    }];
    let id = store
        .save_page(&folder, std::slice::from_ref(&with_file), 9)
        .unwrap()[0];
    let attachment = store.attachments(id).unwrap()[0].id;
    let body = Body {
        text: Some("  Quarterly \n numbers ".into()),
        html: None,
        list_id: None,
    };
    let path = std::path::Path::new("files/1");
    let file = |name: &str| SavedFile {
        filename: Some(name.into()),
        mime_type: None,
        content_id: None,
        size: 3,
        path: path.into(),
    };
    store
        .save_body(id, &body, &[file("extra.txt"), file("report.pdf")])
        .unwrap();
    let rows = store.attachments(id).unwrap();
    assert_eq!(rows.len(), 2);
    let report = rows.iter().find(|row| row.id == attachment).unwrap();
    assert_eq!(report.filename.as_deref(), Some("report.pdf"));

    let hits = store
        .search_messages("quarterly", &SearchFilters::default())
        .unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].snippet.as_deref(), Some("Quarterly numbers"));

    store.save_page(&folder, &[with_file], 9).unwrap();
    let stored = store.message(id).unwrap().unwrap();
    assert!(stored.fetched, "a repeated envelope must not drop the body");
    assert_eq!(stored.attachments[0].storage_path.as_deref(), Some(path));
}

#[test]
fn folders_gone_from_the_server_are_pruned_and_accounts_are_unique() {
    let mut store = MailStore::in_memory().unwrap();
    let id = account(&store, "me@example.test");
    swept(&mut store, id, "INBOX", &[1]);
    swept(&mut store, id, "Old", &[2]);
    let listed = [mailbox("INBOX", None)];
    assert_eq!(store.prune_folders(id, &listed).unwrap(), 1);
    assert_eq!(store.list_folders(id).unwrap().len(), 1);

    let twin = store.account(id).unwrap().unwrap();
    let again = NewAccount {
        email: twin.email,
        display_name: None,
        provider: twin.provider,
        auth: twin.auth,
        incoming: twin.incoming,
        smtp: twin.smtp,
    };
    assert!(matches!(
        store.add_account(&again),
        Err(StoreError::DuplicateAccount)
    ));
    assert!(store.remove_account(id).unwrap());
    assert!(store.list_inbox(None).unwrap().is_empty());
}

#[test]
fn a_label_goes_when_neither_a_message_nor_the_server_has_it() {
    let mut store = MailStore::in_memory().unwrap();
    let id = account(&store, "me@example.test");
    let folder = swept(&mut store, id, "INBOX", &[]);
    let labelled = |uid, labels: &[&str]| Envelope {
        labels: Some(labels.iter().map(|&label| label.into()).collect()),
        ..envelope(uid, "a")
    };
    let mut save = |labels| {
        store.save_page(&folder, &[labelled(1, labels)], 1).unwrap();
        let listed = [mailbox("INBOX", None), mailbox("Empty", None)];
        store.prune_folders(id, &listed).unwrap();
        let account = store.list_accounts().unwrap().remove(0);
        let names = account.labels.into_iter().map(|label| label.name);
        names.collect::<Vec<_>>()
    };
    let all = ["Empty", "Gone", "Hidden"];
    assert_eq!(save(&all), all);
    assert_eq!(save(&["Hidden"]), ["Empty", "Hidden"]);
}

#[test]
fn a_reply_joins_the_conversation_and_counts_unread_mail() {
    let mut store = MailStore::in_memory().unwrap();
    let account = account(&store, "me@example.test");
    let folder = swept(&mut store, account, "INBOX", &[]);
    let mut reply = envelope(2, "Different");
    reply.headers.in_reply_to = Some("<1@example.test>".into());
    store
        .save_page(&folder, &[envelope(1, "Hello"), reply], 1)
        .unwrap();
    assert_eq!(store.rebuild_threads(account).unwrap(), 1);
    assert_eq!(store.rebuild_threads(account).unwrap(), 1);
    let first = store.list_folder(folder.id, ALL).unwrap()[0].id;
    assert_eq!(store.thread_messages(first).unwrap().len(), 2);
}

#[test]
fn a_held_move_can_be_taken_back_with_everything_the_message_had() {
    let mut store = MailStore::in_memory().unwrap();
    let mine = account(&store, "me@example.test");
    let inbox = swept(&mut store, mine, "INBOX", &[5]);
    swept(&mut store, mine, "Trash", &[]);
    let id = store.list_folder(inbox.id, ALL).unwrap()[0].id;
    store.set_flags(id, Some(true), Some(true)).unwrap();
    let before = store.message_row(id).unwrap();

    assert!(store.move_to_role(id, FolderRole::Trash).unwrap());
    store.hold_move(id, 1_000).unwrap();
    assert!(store.list_folder(inbox.id, ALL).unwrap().is_empty());
    let held = store.pending_operations(mine).unwrap().pop().unwrap();
    assert_eq!(held.not_before, 1_000);
    // A second action on a message that is on its way does nothing.
    assert!(!store.move_to_role(id, FolderRole::Trash).unwrap());

    assert!(store.undo_move(id, inbox.id, 999).unwrap());
    assert_eq!(store.message_row(id).unwrap(), before);
    assert_eq!(store.pending_operations(mine).unwrap().len(), 1);

    // The time is over: the server may have moved it.
    store.move_to_role(id, FolderRole::Trash).unwrap();
    store.hold_move(id, 1_000).unwrap();
    assert!(!store.undo_move(id, inbox.id, 1_000).unwrap());
    let queued = store.pending_operations(mine).unwrap().pop().unwrap();
    store.finish_operation(queued.id).unwrap();
    assert_eq!(store.folder_of(id).unwrap(), None);
}

#[test]
fn a_message_the_server_does_not_move_comes_back() {
    let mut store = MailStore::in_memory().unwrap();
    let mine = account(&store, "me@example.test");
    let inbox = swept(&mut store, mine, "INBOX", &[5]);
    swept(&mut store, mine, "Trash", &[]);
    let id = store.list_folder(inbox.id, ALL).unwrap()[0].id;
    store.move_to_role(id, FolderRole::Trash).unwrap();
    let queued = store.pending_operations(mine).unwrap().pop().unwrap();
    store.fail_operation(queued.id, "refused", false).unwrap();
    assert!(store.list_folder(inbox.id, ALL).unwrap().is_empty());
    store.fail_operation(queued.id, "refused", true).unwrap();
    assert_eq!(store.list_folder(inbox.id, ALL).unwrap().len(), 1);
}

#[test]
fn spam_adds_no_contacts() {
    let mut store = MailStore::in_memory().unwrap();
    let id = account(&store, "me@example.test");
    let junk = mailbox("Spam", Some(FolderRole::Junk));
    let folder = store.begin_folder_sweep(id, &junk, state(7, 9)).unwrap();
    store.save_page(&folder, &[envelope(1, "a")], 1).unwrap();
    assert!(store.contacts().unwrap().is_empty());
    swept(&mut store, id, "INBOX", &[2]);
    assert_eq!(store.contacts().unwrap().len(), 2);
}
