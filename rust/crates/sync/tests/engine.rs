//! The engine against fake servers on real TLS sockets and a profile on disk.

use nuvora_auth::{Auth, Endpoints, Error as AuthError, Provider, Secret, SecretStore};
use nuvora_conformance::{Cut, FakeImap, FakePop3, FakeSmtp};
use nuvora_core::{
    ComposedAttachment, ComposedMessage, FolderRole, StoredDraft,
    view::{
        CalendarEvent, EventSource, InvitationKind, OnlineCalendar, Rsvp, Rule, RuleAction,
        RuleCondition, RuleField, RuleOperator, RuleValue, SendState, UnsentSend,
    },
};
use nuvora_store::{ALL, AuthType, EventRecord, MailStore, NewAccount, SearchFilters};
use nuvora_sync::{Engine, Event, SendResult};
use std::cell::RefCell;
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        Arc, Mutex,
        atomic::{AtomicU32, Ordering},
    },
    time::Duration,
};
use tokio::{sync::broadcast::Receiver, time::timeout};

#[derive(Default)]
struct Memory(Mutex<HashMap<String, Secret>>);

impl SecretStore for Memory {
    fn load(&self, account: &str) -> Result<Option<Secret>, AuthError> {
        Ok(self.0.lock().unwrap().get(account).cloned())
    }
    fn save(&self, account: &str, secret: &Secret) -> Result<(), AuthError> {
        let mut secrets = self.0.lock().unwrap();
        secrets.insert(account.into(), secret.clone());
        Ok(())
    }
    fn delete(&self, account: &str) -> Result<(), AuthError> {
        self.0.lock().unwrap().remove(account);
        Ok(())
    }
}

struct World {
    imap: FakeImap,
    smtp: FakeSmtp,
    secrets: Arc<Memory>,
    directory: PathBuf,
}

impl World {
    async fn new() -> Self {
        static NEXT: AtomicU32 = AtomicU32::new(0);
        let number = NEXT.fetch_add(1, Ordering::Relaxed);
        let directory =
            std::env::temp_dir().join(format!("nuvora-sync-{}-{number}", std::process::id()));
        std::fs::create_dir_all(&directory).unwrap();
        FOLDERS.with_borrow_mut(|folders| folders.push(Folder(directory.clone())));
        let imap = FakeImap::start().await;
        let smtp = FakeSmtp::beside(&imap).await;
        Self {
            imap,
            smtp,
            secrets: Arc::default(),
            directory,
        }
    }

    /// The app as it starts: the same profile, nothing connected yet.
    fn engine(&self) -> Engine {
        let store = MailStore::open_profile(self.directory.join("mail.sqlite")).unwrap();
        let auth = Auth::new(self.secrets.clone(), nuvora_net::http().unwrap());
        Engine::new(
            store,
            self.imap.tls.clone(),
            auth,
            self.directory.join("files"),
        )
    }

    /// The same, with Google at another address.
    fn engine_with(&self, google: &str) -> Engine {
        let store = MailStore::open_profile(self.directory.join("mail.sqlite")).unwrap();
        let google = google.to_owned();
        let http = nuvora_net::http().unwrap();
        let auth = Auth::with_endpoints(self.secrets.clone(), http, move |_| {
            Some(Endpoints {
                client_id: "client".into(),
                client_secret: None,
                authorize: String::new(),
                token: format!("{google}/token"),
                api: google.clone(),
                scope: String::new(),
                redirect_host: String::new(),
            })
        });
        let files = self.directory.join("files");
        Engine::new(store, self.imap.tls.clone(), auth, files)
    }

    async fn add(&self, engine: &Engine, email: &str) -> i64 {
        self.add_kind(engine, email, "imap").await
    }

    async fn add_kind(&self, engine: &Engine, email: &str, provider: &str) -> i64 {
        let account = NewAccount {
            email: email.into(),
            display_name: Some("Me".into()),
            provider: provider.into(),
            auth: AuthType::Password,
            incoming: self.imap.server.clone(),
            smtp: self.smtp.server.clone(),
        };
        engine.add_account(&account, password()).await.unwrap()
    }
}

/// Removes a test's folder when its thread ends. The background work of the engine keeps
/// the database open until the runtime stops, and Windows does not remove open files.
struct Folder(PathBuf);

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

thread_local! {
    static FOLDERS: RefCell<Vec<Folder>> = const { RefCell::new(Vec::new()) };
}

fn password() -> Secret {
    Secret::Password {
        user: "me@example.test".into(),
        password: "correct horse".into(),
    }
}

fn mail(subject: &str) -> String {
    format!(
        "From: Ann <ann@example.test>\r\nTo: me@example.test\r\nCc: Bob <bob@example.test>\r\n\
         Subject: {subject}\r\nMessage-ID: <{subject}@x>\r\n\r\nBody of {subject}"
    )
}

fn draft(subject: &str) -> ComposedMessage {
    ComposedMessage {
        to: vec!["ann@example.test".into()],
        subject: subject.into(),
        text: Some("Hello".into()),
        ..ComposedMessage::default()
    }
}

async fn wait_for(events: &mut Receiver<Event>, wanted: impl Fn(&Event) -> bool) -> Event {
    timeout(Duration::from_secs(20), async {
        loop {
            match events.recv().await {
                Ok(event) if wanted(&event) => return event,
                Ok(_) => {}
                Err(error) => panic!("{error}"),
            }
        }
    })
    .await
    .expect("the event arrives in time")
}

async fn until(what: &str, check: impl Fn() -> bool) {
    for _ in 0..1000 {
        if check() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("never happened: {what}");
}

async fn pass_over(events: &mut Receiver<Event>, id: i64) {
    wait_for(
        events,
        |event| matches!(event, Event::Progress { account, folder: None, .. } if *account == id),
    )
    .await;
}

fn subjects(engine: &Engine, account: i64, folder: &str) -> Vec<String> {
    let mut subjects: Vec<_> = engine
        .store(|store| {
            let folder = store.folder_named(account, folder).unwrap().unwrap();
            store.list_folder(folder.id, ALL).unwrap()
        })
        .into_iter()
        .filter_map(|row| row.subject)
        .collect();
    subjects.sort();
    subjects
}

fn only_message(engine: &Engine, account: i64) -> i64 {
    let rows = engine.store(|store| store.list_inbox(Some(account)).unwrap());
    assert_eq!(rows.len(), 1);
    rows[0].id
}

#[tokio::test(flavor = "multi_thread")]
async fn a_restart_in_the_middle_neither_loses_nor_repeats_mail() {
    let world = World::new().await;
    for number in 0..450 {
        world
            .imap
            .state()
            .deliver("INBOX", mail(&format!("m{number}")));
    }
    let engine = world.engine();
    let mut events = engine.events();
    // The second page fails after the first one is stored.
    world.imap.state().cut = Some(("UID FETCH 51:250", Cut::Before));
    let account = world.add(&engine, "me@example.test").await;
    pass_over(&mut events, account).await;
    let partial = subjects(&engine, account, "INBOX").len();
    assert_eq!(partial, 200);
    drop(engine);

    world.imap.state().log.clear();
    let engine = world.engine();
    let mut events = engine.events();
    engine.run().unwrap();
    pass_over(&mut events, account).await;
    assert_eq!(subjects(&engine, account, "INBOX").len(), 450);
    let log = world.imap.state().log.clone();
    let pages: Vec<_> = log
        .iter()
        .filter(|line| line.contains("BODYSTRUCTURE"))
        .map(|line| line.split(' ').nth(2).unwrap().to_owned())
        .collect();
    assert_eq!(
        pages,
        ["51:250", "1:50"],
        "stored pages are not fetched again"
    );
    let hits = engine.store(|store| store.search_messages("m17", &SearchFilters::default()));
    assert!(!hits.unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn mail_that_comes_during_the_first_download_does_not_wait_for_it() {
    for large in ["INBOX", "Large"] {
        let world = World::new().await;
        {
            let mut state = world.imap.state();
            state.add_folder("Large", "");
            for number in 0..2000 {
                state.deliver(large, mail(&format!("m{number}")));
            }
        }
        let engine = world.engine();
        let mut events = engine.events();
        let account = world.add(&engine, "me@example.test").await;
        wait_for(&mut events, |event| {
            matches!(event, Event::Progress { stored: 200, .. })
        })
        .await;
        world.imap.state().deliver("INBOX", mail("fresh"));
        engine.sync(account);
        let event = wait_for(&mut events, |event| matches!(event, Event::NewMail { .. })).await;
        assert!(matches!(event, Event::NewMail { messages, .. } if messages.len() == 1));
        assert!(subjects(&engine, account, "INBOX").contains(&"fresh".into()));
        assert!(subjects(&engine, account, large).len() < 2000, "{large}");

        until("the rest arrives", || {
            engine.store(|store| {
                let folder = store.folder_named(account, large).unwrap().unwrap();
                folder.initial_synced
            })
        })
        .await;
        let all = 2000 + usize::from(large == "INBOX");
        assert_eq!(subjects(&engine, account, large).len(), all);
        let log = world.imap.state().log.clone();
        let mut pages: Vec<_> = log
            .iter()
            .filter(|line| line.contains("BODYSTRUCTURE"))
            .collect();
        assert_eq!(pages.len(), 11, "{pages:?}");
        pages.sort_unstable();
        pages.dedup();
        assert_eq!(pages.len(), 11, "no page is fetched twice");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn new_mail_does_not_wait_for_many_small_folders() {
    let world = World::new().await;
    let names: Vec<_> = (0..20).map(|number| format!("Small {number}")).collect();
    {
        let mut state = world.imap.state();
        for name in &names {
            state.add_folder(name, "");
            for number in 0..100 {
                state.deliver(name, mail(&format!("m{number}")));
            }
        }
    }
    let engine = world.engine();
    let mut events = engine.events();
    let account = world.add(&engine, "me@example.test").await;
    let filled = || {
        let folder = |name: &String| engine.store(|store| store.folder_named(account, name));
        let done = |name: &&String| folder(name).unwrap().is_some_and(|f| f.initial_synced);
        names.iter().filter(done).count()
    };
    wait_for(&mut events, |event| {
        matches!(event, Event::Progress { stored: 100, .. })
    })
    .await;
    world.imap.state().deliver("INBOX", mail("fresh"));
    engine.sync(account);
    wait_for(&mut events, |event| matches!(event, Event::NewMail { .. })).await;
    assert!(filled() < names.len());
    until("the rest arrives", || filled() == names.len()).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn actions_during_the_first_download_do_not_wait_for_it() {
    let world = World::new().await;
    {
        let mut state = world.imap.state();
        state.add_folder("Large", "");
        for number in 0..2000 {
            state.deliver("Large", mail(&format!("m{number}")));
        }
    }
    let engine = world.engine();
    let mut events = engine.events();
    let account = world.add(&engine, "me@example.test").await;
    wait_for(&mut events, |event| {
        matches!(event, Event::Progress { stored: 200, .. })
    })
    .await;
    let (read, moved) = engine.store(|store| {
        let large = store.folder_named(account, "Large").unwrap().unwrap().id;
        let inbox = store.folder_named(account, "INBOX").unwrap().unwrap().id;
        let rows = store.list_folder(large, ALL).unwrap();
        store.set_flags(rows[0].id, Some(true), None).unwrap();
        assert!(store.move_to_folder(rows[1].id, inbox).unwrap());
        (rows[0].subject.clone(), rows[1].subject.clone().unwrap())
    });
    engine.flush(account);
    wait_for(&mut events, |_| {
        let mut state = world.imap.state();
        let large = &state.folder("Large").messages;
        let seen = large.iter().any(|m| m.flags.contains("\\Seen"));
        seen && large.len() == 1999
    })
    .await;
    assert!(subjects(&engine, account, "Large").len() < 1999);

    until("the rest arrives", || {
        engine.store(|store| {
            let folder = store.folder_named(account, "Large").unwrap().unwrap();
            folder.initial_synced
        })
    })
    .await;
    assert_eq!(subjects(&engine, account, "Large").len(), 1999);
    until("the moved message is in its new folder", || {
        subjects(&engine, account, "INBOX") == [moved.as_str()]
    })
    .await;
    engine.store(|store| {
        let large = store.folder_named(account, "Large").unwrap().unwrap().id;
        let rows = store.list_folder(large, ALL).unwrap();
        assert!(rows.iter().all(|row| row.seen == (row.subject == read)));
    });
    let log = world.imap.state().log.clone();
    let mut pages: Vec<_> = log
        .iter()
        .filter(|line| line.contains("BODYSTRUCTURE"))
        .collect();
    let all = pages.len();
    pages.sort_unstable();
    pages.dedup();
    assert_eq!(pages.len(), all, "no page is fetched twice");
}

#[tokio::test(flavor = "multi_thread")]
async fn pushed_mail_and_changes_from_elsewhere_arrive_for_each_account() {
    let world = World::new().await;
    let gone = world.imap.state().deliver("INBOX", mail("gone"));
    let kept = world.imap.state().deliver("INBOX", mail("kept"));
    let engine = world.engine();
    let mut events = engine.events();
    let first = world.add(&engine, "me@example.test").await;
    let second = world.add(&engine, "other@example.test").await;
    until("both accounts wait for pushes", || {
        let state = world.imap.state();
        state.log.iter().filter(|line| *line == "IDLE").count() == 2
    })
    .await;
    until("both accounts are synchronized", || {
        [first, second].iter().all(|account| {
            let inbox = engine.store(|store| store.folder_named(*account, "INBOX").unwrap());
            inbox.is_some_and(|folder| folder.initial_synced)
        })
    })
    .await;
    {
        let mut state = world.imap.state();
        state.folder("INBOX").messages.retain(|m| m.uid != gone);
        state.set_flag("INBOX", kept, "\\Seen", true);
        state.deliver("INBOX", mail("fresh"));
    }
    world.imap.announce();
    let mut waiting = vec![first, second];
    while !waiting.is_empty() {
        let event = wait_for(&mut events, |event| matches!(event, Event::NewMail { .. })).await;
        let Event::NewMail { account, messages } = event else {
            unreachable!()
        };
        assert_eq!(messages.len(), 1);
        waiting.retain(|id| *id != account);
        assert_eq!(subjects(&engine, account, "INBOX"), ["fresh", "kept"]);
        let rows = engine.store(|store| store.list_inbox(Some(account)).unwrap());
        let seen: Vec<_> = rows
            .iter()
            .map(|row| (row.subject.as_deref(), row.seen))
            .collect();
        assert!(seen.contains(&(Some("kept"), true)) && seen.contains(&(Some("fresh"), false)));
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn rules_sort_the_mail_that_arrives() {
    let world = World::new().await;
    world.imap.state().add_folder("Trash", "\\Trash");
    world.imap.state().deliver("INBOX", mail("spam before"));
    let engine = world.engine();
    let mut events = engine.events();
    let account = world.add(&engine, "me@example.test").await;
    pass_over(&mut events, account).await;
    let rule = Rule {
        enabled: true,
        conditions: vec![RuleCondition {
            field: RuleField::Subject,
            op: RuleOperator::Contains,
            value: RuleValue::Text("spam".into()),
        }],
        actions: vec![RuleAction::Delete],
        ..Rule::default()
    };
    engine.store(|store| store.save_rule(&rule).unwrap());
    {
        let mut state = world.imap.state();
        state.deliver("INBOX", mail("spam now"));
        state.deliver("INBOX", mail("letter"));
    }
    engine.sync(account);
    // Only the letter is announced, and the server has moved the other one.
    let event = wait_for(&mut events, |event| matches!(event, Event::NewMail { .. })).await;
    assert!(matches!(event, Event::NewMail { messages, .. } if messages.len() == 1));
    until("the message is in Trash", || {
        subjects(&engine, account, "Trash") == ["spam now"]
    })
    .await;
    assert_eq!(
        subjects(&engine, account, "INBOX"),
        ["letter", "spam before"]
    );
    assert_eq!(world.imap.state().folder("Trash").messages.len(), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn an_import_that_was_cut_off_is_finished_by_the_next_one() {
    let world = World::new().await;
    let engine = world.engine();
    let mut events = engine.events();
    let account = world.add(&engine, "me@example.test").await;
    pass_over(&mut events, account).await;
    let path = world.directory.join("letter.eml");
    std::fs::write(&path, mail("old one")).unwrap();
    // The app was closed after the first of the two steps.
    let headers = nuvora_mime::parse_headers(mail("old one").as_bytes());
    let half = nuvora_core::Envelope {
        headers,
        ..Default::default()
    };
    let id = engine.store(|store| store.import_message(account, half).unwrap().unwrap());
    let whole = || engine.store(|store| store.message(id).unwrap().unwrap().fetched);
    assert!(!whole());

    for expected in [(1, 0), (0, 1)] {
        let done = engine.import(account, vec![path.clone()]).await.unwrap();
        assert_eq!((done.messages, done.known), expected);
        assert!(whole());
    }
    assert_eq!(subjects(&engine, account, "Imported"), ["old one"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn mail_from_files_stays_here_and_never_reaches_the_server() {
    let world = World::new().await;
    world.imap.state().add_folder("Trash", "\\Trash");
    let engine = world.engine();
    let mut events = engine.events();
    let account = world.add(&engine, "me@example.test").await;
    pass_over(&mut events, account).await;
    let file = |name: &str, content: String| {
        let path = world.directory.join(name);
        std::fs::write(&path, content).unwrap();
        path
    };
    let with_file = "Subject: plan\r\nMessage-ID: <plan@x>\r\nContent-Type: multipart/mixed; boundary=b\r\n\r\n\
        --b\r\n\r\nSee the plan.\r\n--b\r\nContent-Disposition: attachment; filename=plan.txt\r\n\r\nplan\r\n--b--\r\n";
    let files = vec![
        file(
            "a.mbox",
            format!(
                "From x\r\n{}\r\n\r\nFrom y\r\n{}",
                mail("old one"),
                mail("old two")
            ),
        ),
        file("b.eml", with_file.into()),
        file("c.eml", "only words".into()),
        file(
            "d.vcf",
            "BEGIN:VCARD\nFN:Zoe\nEMAIL:zoe@example.test\nEND:VCARD\n\
             BEGIN:VCARD\nFN:Only a phone\nTEL:1\nEND:VCARD"
                .into(),
        ),
        world.directory.join("missing.eml"),
    ];
    let done = engine.import(account, files.clone()).await.unwrap();
    let counts = (done.messages, done.contacts, done.known, done.unreadable);
    assert_eq!(counts, (3, 1, 0, 2));
    assert_eq!(done.no_address, 1);
    let again = engine.import(account, files).await.unwrap();
    assert_eq!((again.messages, again.contacts, again.known), (0, 0, 4));

    let folder = |name: &str| engine.store(|store| store.folder_named(account, name).unwrap());
    let imported = folder("Imported").unwrap();
    let rows = engine.store(|store| store.list_folder(imported.id, ALL).unwrap());
    let plan = rows
        .iter()
        .find(|row| row.subject.as_deref() == Some("plan"))
        .unwrap()
        .id;
    let stored = engine.store(|store| store.message(plan).unwrap()).unwrap();
    assert!(stored.text.unwrap().contains("See the plan.") && stored.seen);
    let path = stored.attachments[0].storage_path.clone().unwrap();
    assert_eq!(std::fs::read_to_string(path).unwrap(), "plan");

    // Changes stay here as well, and the next passes leave the folder alone.
    engine.store(|store| {
        store
            .set_flags(plan, Some(false), Some(true))
            .unwrap()
            .unwrap();
        assert!(store.move_to_role(plan, FolderRole::Trash).unwrap());
        assert!(store.pending_operations(account).unwrap().is_empty());
    });
    engine.sync(account);
    pass_over(&mut events, account).await;
    assert_eq!(subjects(&engine, account, "Trash"), ["plan"]);
    assert_eq!(subjects(&engine, account, "Imported").len(), 2);
    assert!(engine.store(|store| store.move_to_role(plan, FolderRole::Trash).unwrap()));
    assert!(subjects(&engine, account, "Trash").is_empty());
    engine.delete_folder(imported.id).await.unwrap();
    assert!(folder("Imported").is_none());
}

#[tokio::test(flavor = "multi_thread")]
async fn actions_reach_the_server_and_never_bounce_back() {
    let world = World::new().await;
    world.imap.state().add_folder("Archive", "\\Archive");
    world.imap.state().deliver("INBOX", mail("one"));
    let engine = world.engine();
    let mut events = engine.events();
    let account = world.add(&engine, "me@example.test").await;
    pass_over(&mut events, account).await;
    let id = only_message(&engine, account);

    engine.store(|store| store.set_flags(id, Some(true), None).unwrap());
    engine.sync(account);
    until("the server has the flag", || {
        world.imap.state().folder("INBOX").messages[0]
            .flags
            .contains("\\Seen")
    })
    .await;
    pass_over(&mut events, account).await;
    assert!(engine.store(|store| store.list_inbox(Some(account)).unwrap())[0].seen);

    // The server refuses the move for now: the message must stay out of the list.
    world.imap.state().refuse = Some("UID MOVE");
    engine.store(|store| store.move_to_role(id, FolderRole::Archive).unwrap());
    engine.sync(account);
    pass_over(&mut events, account).await;
    assert!(subjects(&engine, account, "INBOX").is_empty());
    world.imap.state().refuse = None;
    engine.flush(account);
    until("the message is in the archive", || {
        engine
            .store(|store| store.folder_named(account, "Archive").unwrap())
            .is_some_and(|_| subjects(&engine, account, "Archive") == ["one"])
    })
    .await;
    assert!(world.imap.state().uids("INBOX").is_empty());
    assert!(
        engine
            .store(|store| store.pending_operations(account).unwrap())
            .is_empty()
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_held_move_waits_for_its_time_and_can_be_taken_back() {
    let world = World::new().await;
    world.imap.state().add_folder("Archive", "\\Archive");
    world.imap.state().deliver("INBOX", mail("one"));
    let engine = world.engine();
    let mut events = engine.events();
    let account = world.add(&engine, "me@example.test").await;
    pass_over(&mut events, account).await;
    let id = only_message(&engine, account);
    let inbox = engine.store(|store| store.folder_of(id).unwrap().unwrap());
    let move_until = |until| {
        engine.store(|store| {
            assert!(store.move_to_role(id, FolderRole::Archive).unwrap());
            store.hold_move(id, until).unwrap();
        });
    };

    // A pass in the meantime neither moves the message nor brings it back into the list.
    move_until(i64::MAX);
    engine.sync(account);
    pass_over(&mut events, account).await;
    assert!(subjects(&engine, account, "INBOX").is_empty());
    assert_eq!(world.imap.state().uids("INBOX").len(), 1);
    assert!(engine.store(|store| store.undo_move(id, inbox, 0).unwrap()));
    assert_eq!(subjects(&engine, account, "INBOX"), ["one"]);

    move_until(1);
    engine.flush(account);
    until("the message is in the archive", || {
        subjects(&engine, account, "Archive") == ["one"]
    })
    .await;
    assert!(world.imap.state().uids("INBOX").is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_folder_is_not_deleted_before_the_mail_moved_out_of_it_has_left() {
    let world = World::new().await;
    world.imap.state().add_folder("Projects", "");
    world.imap.state().deliver("Projects", mail("one"));
    let engine = world.engine();
    let mut events = engine.events();
    let account = world.add(&engine, "me@example.test").await;
    pass_over(&mut events, account).await;
    let folder = |name| engine.store(|store| store.folder_named(account, name).unwrap().unwrap());
    let (projects, inbox) = (folder("Projects").id, folder("INBOX").id);
    let id = engine.store(|store| store.list_folder(projects, ALL).unwrap()[0].id);

    // The list has moved it already, the server has not heard of it yet.
    assert!(engine.store(|store| store.move_to_folder(id, inbox).unwrap()));
    assert!(engine.delete_folder(projects).await.is_err());
    assert!(engine.rename_folder(projects, "Plans").await.is_err());
    assert_eq!(world.imap.state().uids("Projects").len(), 1);

    engine.flush(account);
    until("the message has left the folder", || {
        world.imap.state().uids("INBOX").len() == 1
            && !engine.store(|store| store.folder_has_pending(projects).unwrap())
    })
    .await;
    engine.delete_folder(projects).await.unwrap();
    assert_eq!(world.imap.state().uids("INBOX").len(), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_body_opens_once_from_the_server_and_then_from_disk() {
    let world = World::new().await;
    let raw = "From: ann@example.test\r\nTo: me@example.test\r\nCc: bob@example.test\r\n\
        Reply-To: list@example.test\r\nSubject: files\r\nMIME-Version: 1.0\r\n\
        Content-Type: multipart/mixed; boundary=b\r\n\r\n--b\r\nContent-Type: text/plain\r\n\r\n\
        See the file.\r\n--b\r\nContent-Type: application/octet-stream\r\n\
        Content-Disposition: attachment; filename=\"../../evil.exe\"\r\n\r\npayload\r\n--b--\r\n";
    world.imap.state().deliver("INBOX", raw);
    let engine = world.engine();
    let mut events = engine.events();
    let account = world.add(&engine, "me@example.test").await;
    pass_over(&mut events, account).await;
    let id = only_message(&engine, account);

    let headers = engine.reply_context(id).await.unwrap().unwrap();
    assert_eq!(headers.reply_to[0].address, "list@example.test");
    assert_eq!(headers.cc[0].address, "bob@example.test");
    assert_eq!(headers.account_email, "me@example.test");
    // The open connection dies silently: the person must not notice.
    world.imap.state().cut = Some(("UID FETCH", Cut::Before));
    engine.fetch_body(id).await.unwrap();
    let stored = engine.store(|store| store.message(id).unwrap().unwrap());
    assert!(stored.text.unwrap().contains("See the file."));
    let path = stored.attachments[0].storage_path.clone().unwrap();
    assert!(path.starts_with(world.directory.join("files").join(id.to_string())));
    assert_eq!(std::fs::read(&path).unwrap().trim_ascii(), b"payload");

    world.imap.state().log.clear();
    engine.fetch_body(id).await.unwrap();
    assert!(
        !world
            .imap
            .state()
            .log
            .iter()
            .any(|line| line.contains("BODY.PEEK[]"))
    );

    // A message that takes them along keeps its own, whatever comes to that place.
    let taken = engine.message_files(id).await.unwrap();
    assert_eq!(
        taken[0].size,
        Some(std::fs::metadata(&path).unwrap().len() as i64)
    );
    std::fs::write(&path, "another message").unwrap();

    engine.remove_account(account).await.unwrap();
    assert!(!path.exists());
    let kept = std::fs::read(&taken[0].path).unwrap();
    assert_eq!(kept.trim_ascii(), b"payload");
    assert!(world.secrets.0.lock().unwrap().is_empty());
    assert!(engine.store(|store| store.accounts().unwrap()).is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_refused_copy_in_sent_does_not_stop_new_mail() {
    let world = World::new().await;
    world.imap.state().add_folder("Sent", "\\Sent");
    let engine = world.engine();
    let mut events = engine.events();
    let account = world.add(&engine, "me@example.test").await;
    pass_over(&mut events, account).await;
    // A full mailbox, for one.
    world.imap.state().refuse = Some("APPEND");
    assert_eq!(
        engine.send(account, draft("first")).await.unwrap(),
        SendResult::Sent
    );
    world.imap.state().deliver("INBOX", mail("new"));
    engine.sync(account);
    until("the new message is here", || {
        subjects(&engine, account, "INBOX") == ["new"]
    })
    .await;

    // The copy waits, and is filed once the server takes it.
    world.imap.state().refuse = None;
    engine.sync(account);
    until("the message is filed", || {
        subjects(&engine, account, "Sent") == ["first"]
    })
    .await;
    assert_eq!(world.smtp.state().accepted.len(), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_message_with_unreadable_parts_does_not_stop_the_others() {
    let world = World::new().await;
    // A name that is NIL is against the standard, and the parser of the library gives up on it.
    let odd = "(\"APPLICATION\" \"PDF\" NIL NIL NIL \"BASE64\" 12 \
               NIL (\"ATTACHMENT\" (\"FILENAME\" NIL)) NIL)";
    let deliver = |subject: &str, odd: Option<&str>| {
        let mut state = world.imap.state();
        state.deliver("INBOX", mail(subject));
        let message = state.folder("INBOX").messages.last_mut().unwrap();
        message.structure = odd.map(Into::into);
    };
    deliver("a", None);
    deliver("b", Some(odd));
    deliver("c", None);
    let engine = world.engine();
    let mut events = engine.events();
    let account = world.add(&engine, "me@example.test").await;
    pass_over(&mut events, account).await;
    let sorted = || {
        let mut subjects = subjects(&engine, account, "INBOX");
        subjects.sort();
        subjects.concat()
    };
    until("the first mail is here", || sorted() == "abc").await;

    // Mail that comes later, from a server that always answers like this.
    for subject in ["d", "e", "f", "g", "h"] {
        deliver(subject, Some(odd));
    }
    let before = world.imap.state().connections;
    engine.sync(account);
    until("the new mail is here", || sorted() == "abcdefgh").await;
    assert!(world.imap.state().connections - before <= 5);
}

#[tokio::test(flavor = "multi_thread")]
async fn sent_mail_goes_out_once_and_is_filed() {
    let world = World::new().await;
    world.imap.state().add_folder("Sent", "\\Sent");
    world.imap.state().add_folder("Drafts", "\\Drafts");
    let engine = world.engine();
    let mut events = engine.events();
    let account = world.add(&engine, "me@example.test").await;
    pass_over(&mut events, account).await;
    assert_eq!(
        engine.send(account, draft("first")).await.unwrap(),
        SendResult::Sent
    );
    until("the message is filed", || {
        subjects(&engine, account, "Sent") == ["first"]
    })
    .await;
    assert_eq!(world.smtp.state().accepted.len(), 1);

    // A refusal comes back to the composer and leaves nothing in the queue.
    world.smtp.state().reply = Some(("RCPT", "550 no such user"));
    let refused = engine.send(account, draft("refused")).await.unwrap();
    assert!(matches!(refused, SendResult::Failed(_)), "{refused:?}");
    // "Later" stays queued and goes out by itself.
    world.smtp.state().reply = Some(("RCPT", "451 try later"));
    let later = engine.send(account, draft("later")).await.unwrap();
    assert!(matches!(later, SendResult::Queued(_)), "{later:?}");
    engine.run().unwrap();
    until("the queued message is sent", || {
        world.smtp.state().accepted.len() == 2
    })
    .await;

    engine
        .save_draft(account, &draft("unfinished"), None)
        .await
        .unwrap();
    until("the draft appears", || {
        subjects(&engine, account, "Drafts") == ["unfinished"]
    })
    .await;
    let old = engine.store(|store| {
        let folder = store.folder_named(account, "Drafts").unwrap().unwrap();
        store.list_folder(folder.id, ALL).unwrap()[0].id
    });
    engine
        .save_draft(account, &draft("better"), Some(old))
        .await
        .unwrap();
    until("only the new version remains", || {
        subjects(&engine, account, "Drafts") == ["better"]
    })
    .await;
    assert_eq!(world.imap.state().uids("Drafts").len(), 1);

    // A sent message takes its draft away, but never another message that has the number now.
    let (id, message_id) = engine.store(|store| {
        let folder = store.folder_named(account, "Drafts").unwrap().unwrap();
        let id = store.list_folder(folder.id, ALL).unwrap()[0].id;
        (id, store.message(id).unwrap().unwrap().message_id)
    });
    let finished = |subject: &str, message_id| ComposedMessage {
        draft: Some(StoredDraft { id, message_id }),
        ..draft(subject)
    };
    assert!(message_id.is_some());
    for (subject, message_id, left) in [
        ("other", Some("<other@x>".into()), 1),
        ("unnamed", None, 1),
        ("finished", message_id, 0),
    ] {
        let sent = engine.send(account, finished(subject, message_id)).await;
        assert_eq!(sent.unwrap(), SendResult::Sent);
        until("the message is filed and its draft is looked at", || {
            engine.store(|store| store.delivered_sends(account).unwrap().is_empty())
        })
        .await;
        assert_eq!(world.imap.state().uids("Drafts").len(), left, "{subject}");
    }
    until("the draft is gone here too", || {
        subjects(&engine, account, "Drafts").is_empty()
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_reminder_travels_with_the_message_and_starts_when_it_is_sent() {
    let world = World::new().await;
    let engine = world.engine();
    let mut events = engine.events();
    let account = world.add(&engine, "me@example.test").await;
    pass_over(&mut events, account).await;
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64;
    let reminded = |subject: &str, remind_at| ComposedMessage {
        remind_at: Some(remind_at),
        ..draft(subject)
    };
    let (soon, later) = (now + 1500, now + 60_000);
    let refused = engine.schedule(account, reminded("nowhere", later), soon);
    assert!(refused.unwrap_err().to_string().contains("no Sent folder"));

    world.imap.state().add_folder("Sent", "\\Sent");
    engine.sync(account);
    pass_over(&mut events, account).await;
    engine.run().unwrap();
    let refused = engine.schedule(account, reminded("too early", soon), later);
    assert!(refused.is_err());
    let due = |at| {
        let due = engine.store(|store| store.take_due_follow_ups(at).unwrap());
        let ids = due.into_iter().map(|row| row.subject.unwrap());
        ids.collect::<Vec<_>>()
    };

    // Taken back, it has its reminder still, and leaves none behind.
    let id = engine
        .schedule(account, reminded("taken back", later), now + 30_000)
        .unwrap();
    let back = engine.cancel_send(id).unwrap().unwrap();
    assert_eq!(back.message.remind_at, Some(later));

    engine
        .schedule(account, reminded("quote", later), now + 2000)
        .unwrap();
    until("the message is filed", || {
        subjects(&engine, account, "Sent") == ["quote"]
    })
    .await;
    assert!(due(later - 1).is_empty());
    assert_eq!(due(later), ["quote"]);

    // Writing again is what a person was reminded to do.
    let quote = engine.store(|store| store.unanswered(None).unwrap().remove(0));
    let context = engine.reply_context(quote.id).await.unwrap().unwrap();
    let again = ComposedMessage {
        in_reply_to: context.message_id.clone(),
        references: context.message_id,
        ..draft("again")
    };
    engine.send(account, again).await.unwrap();
    assert!(
        engine
            .store(|store| store.unanswered(None).unwrap())
            .is_empty()
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_reply_that_comes_first_stops_a_scheduled_message() {
    let world = World::new().await;
    // Without IDLE nothing arrives unless this test or the engine asks.
    world.imap.state().capabilities.retain(|c| *c != "IDLE");
    world.imap.state().add_folder("Archive", "\\Archive");
    let letter = |id: &str, from: &str, minute: u32, answers: &str| {
        format!(
            "From: {from}\r\nTo: you@example.test\r\nSubject: {id}\r\nMessage-ID: <{id}@x>\r\n\
             References: <{answers}@x>\r\nDate: Mon, 28 Dec 2026 10:{minute:02}:00 +0000\r\n\r\nText"
        )
    };
    let (ann, me) = ("Ann <ann@example.test>", "Me <ME@example.test>");
    for id in ["quiet", "own", "answered", "offline"] {
        let raw = letter(id, ann, 0, "none");
        world.imap.state().deliver("INBOX", raw);
    }
    let engine = world.engine();
    let mut events = engine.events();
    let account = world.add(&engine, "me@example.test").await;
    pass_over(&mut events, account).await;

    let guarded = |answers: &str| ComposedMessage {
        in_reply_to: Some(format!("<{answers}@x>")),
        unless_reply: Some(0),
        ..draft(&format!("Re: {answers}"))
    };
    let at = |after: i64| {
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH);
        now.unwrap().as_millis() as i64 + after
    };
    let schedule = |id: &str, after| engine.schedule(account, guarded(id), at(after)).unwrap();
    schedule("quiet", 1500);
    schedule("own", 1500);
    schedule("offline", 1500);
    let answered = schedule("answered", 3_600_000);

    // Filed elsewhere it is still the message that was known, and one's own mail is no reply.
    {
        let mut state = world.imap.state();
        let filed = state.folder("INBOX").messages.remove(0);
        state.deliver("Archive", filed.raw);
        state.deliver("INBOX", letter("mine", me, 5, "own"));
        state.deliver("INBOX", letter("reply", ann, 5, "answered"));
    }
    engine.sync(account);
    pass_over(&mut events, account).await;

    // The program is closed when the time comes, and the reply is only on the server.
    drop(engine);
    let late = letter("late", ann, 5, "offline");
    world.imap.state().deliver("INBOX", late);
    tokio::time::sleep(Duration::from_millis(1600)).await;
    let engine = world.engine();
    engine.run().unwrap();
    let states = || {
        let sends = engine.store(|store| store.unsent_sends().unwrap());
        let state = |send: UnsentSend| (send.message.subject, send.state, send.error);
        let mut states: Vec<_> = sends.into_iter().map(state).collect();
        states.sort_by(|a, b| a.0.cmp(&b.0));
        states
    };
    let held = |id: &str| {
        let why = Some("Ann replied first".to_owned());
        (format!("Re: {id}"), SendState::Answered, why)
    };
    until("two are sent and two are held", || {
        states() == [held("answered"), held("offline")]
    })
    .await;
    let count = |id: &str| {
        let subject = format!("Subject: Re: {id}");
        let accepted = &world.smtp.state().accepted;
        let texts = accepted
            .iter()
            .map(|mail| String::from_utf8_lossy(&mail.data));
        texts.filter(|text| text.contains(&subject)).count()
    };
    assert_eq!((count("quiet"), count("own")), (1, 1));
    assert_eq!((count("answered"), count("offline")), (0, 0));

    // A person can send it all the same, or take it back with its text.
    engine.retry_send(answered).unwrap();
    until("it is sent after all", || count("answered") == 1).await;
    let rest = engine.store(|store| store.unsent_sends().unwrap());
    // Its conversation is the one that got the reply.
    let rows = engine.store(|store| store.list_inbox(Some(account)).unwrap());
    let late = rows
        .iter()
        .find(|row| row.subject.as_deref() == Some("late"));
    assert_eq!(rest[0].thread_id, late.unwrap().thread_id);
    assert!(rest[0].thread_id.is_some());
    let back = engine.cancel_send(rest[0].id).unwrap().unwrap();
    assert_eq!(back.message.text.as_deref(), Some("Hello"));
}

/// Every file under the profile, the database and its journal included.
fn files(directory: &std::path::Path) -> Vec<PathBuf> {
    std::fs::read_dir(directory)
        .unwrap()
        .flat_map(|entry| {
            let path = entry.unwrap().path();
            if path.is_dir() {
                files(&path)
            } else {
                vec![path]
            }
        })
        .collect()
}

#[tokio::test(flavor = "multi_thread")]
async fn no_profile_file_or_event_holds_the_password() {
    let world = World::new().await;
    world.imap.state().add_folder("Sent", "\\Sent");
    world.imap.state().deliver("INBOX", mail("one"));
    let engine = world.engine();
    let mut events = engine.events();
    let mut heard = engine.events();
    let account = world.add(&engine, "me@example.test").await;
    pass_over(&mut events, account).await;
    engine
        .fetch_body(only_message(&engine, account))
        .await
        .unwrap();
    engine.run().unwrap();
    engine
        .schedule(account, draft("later"), i64::MAX / 2)
        .unwrap();
    // Errors are where a secret leaks most easily.
    world.imap.state().password = "changed elsewhere".into();
    engine.reconnect();
    wait_for(&mut events, |event| {
        matches!(event, Event::Connection { error: Some(_), .. })
    })
    .await;

    // Plain, and as AUTH PLAIN sends it: base64 of "\0me@example.test\0correct horse".
    let secrets = ["correct horse", "AG1lQGV4YW1wbGUudGVzdABjb3JyZWN0IGhvcnNl"];
    let files = files(&world.directory);
    assert!(files.iter().any(|path| path.ends_with("mail.sqlite")));
    let mut address_seen = false;
    for path in files {
        let bytes = std::fs::read(&path).unwrap();
        let holds = |text: &str| {
            bytes
                .windows(text.len())
                .any(|part| part == text.as_bytes())
        };
        address_seen |= holds("me@example.test");
        for secret in secrets {
            assert!(!holds(secret), "{}", path.display());
        }
    }
    assert!(address_seen, "the search reads what the app writes");
    while let Ok(event) = heard.try_recv() {
        assert!(!format!("{event:?}").contains(secrets[0]));
    }
    assert!(!format!("{:?}", password()).contains(secrets[0]));
}

#[tokio::test(flavor = "multi_thread")]
async fn an_unknown_delivery_is_never_repeated_and_a_schedule_can_be_taken_back() {
    let world = World::new().await;
    let engine = world.engine();
    let account = world.add(&engine, "me@example.test").await;
    engine.run().unwrap();
    world.smtp.state().cut = Some((".", Cut::After));
    let soon = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64
        + 300;
    engine.schedule(account, draft("cut"), soon).unwrap();
    until("the attempt is over", || {
        engine.store(|store| store.outbox_counts().unwrap()).failed == 1
    })
    .await;
    assert_eq!(world.smtp.state().accepted.len(), 1);
    drop(engine);

    let engine = world.engine();
    engine.run().unwrap();
    let id = engine
        .schedule(account, draft("changed my mind"), soon + 3_600_000)
        .unwrap();
    assert!(engine.schedule(account, draft("past"), 1).is_err());
    let wrong = ComposedMessage {
        cc: vec!["ann@".into()],
        ..draft("wrong address")
    };
    assert!(engine.schedule(account, wrong, soon + 3_600_000).is_err());
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(world.smtp.state().accepted.len(), 1, "never sent twice");
    let back = engine.cancel_send(id).unwrap().unwrap();
    assert_eq!(back.message.subject, "changed my mind");
    assert_eq!(engine.cancel_send(id).unwrap(), None);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_server_that_is_down_for_a_moment_does_not_stop_the_account() {
    let world = World::new().await;
    let engine = world.engine();
    let mut events = engine.events();
    let account = world.add(&engine, "me@example.test").await;
    pass_over(&mut events, account).await;

    world.imap.state().refusal = "[UNAVAILABLE] down for maintenance";
    world.imap.state().refuse = Some("LOGIN");
    world.imap.state().deliver("INBOX", mail("waited"));
    engine.reconnect();
    wait_for(&mut events, |event| {
        matches!(event, Event::Connection { error: Some(_), .. })
    })
    .await;
    world.imap.state().refuse = None;
    until("the account tries again by itself", || {
        subjects(&engine, account, "INBOX") == ["waited"]
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_cancelled_pass_keeps_its_pages_and_a_wrong_password_is_not_retried() {
    let world = World::new().await;
    for number in 0..600 {
        world
            .imap
            .state()
            .deliver("INBOX", mail(&format!("m{number}")));
    }
    let engine = world.engine();
    let mut events = engine.events();
    let account = world.add(&engine, "me@example.test").await;
    wait_for(&mut events, |event| {
        matches!(event, Event::Progress { stored: 200, .. })
    })
    .await;
    assert!(engine.cancel(account));
    pass_over(&mut events, account).await;
    let kept = subjects(&engine, account, "INBOX").len();
    assert!(kept >= 200, "{kept}");
    engine.sync(account);
    until("the rest arrives", || {
        subjects(&engine, account, "INBOX").len() == 600
    })
    .await;

    world.imap.state().password = "changed elsewhere".into();
    world.imap.state().log.clear();
    engine.reconnect();
    let event = wait_for(&mut events, |event| {
        matches!(
            event,
            Event::Connection {
                error: Some(_),
                syncing: false,
                ..
            }
        )
    })
    .await;
    assert!(!format!("{event:?}").contains("correct horse"));
    let Event::Connection { problems, .. } = event else {
        unreachable!()
    };
    assert_eq!(problems.len(), 1);
    assert_eq!(problems[0].account_id, account);
    tokio::time::sleep(Duration::from_secs(1)).await;
    let log = world.imap.state().log.clone();
    let tries = log.iter().filter(|line| *line == "SIGN-IN").count();
    assert_eq!(tries, 1, "{log:?}");

    let new = "changed elsewhere".to_owned();
    engine.change_password(account, new).await.unwrap();
    wait_for(&mut events, |event| {
        matches!(
            event,
            Event::Connection {
                error: None,
                syncing: false,
                ..
            }
        )
    })
    .await;
    pass_over(&mut events, account).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn gmail_labels_travel_in_both_directions() {
    let world = World::new().await;
    world.imap.state().capabilities.push("X-GM-EXT-1");
    let uid = world.imap.state().deliver("INBOX", mail("one"));
    let engine = world.engine();
    let mut events = engine.events();
    let account = world.add(&engine, "me@example.test").await;
    pass_over(&mut events, account).await;
    let id = only_message(&engine, account);
    let labels = || engine.store(|store| store.message_row(id).unwrap().unwrap().labels);

    let name = "Say \"hi\" \\ Рахунки";
    engine.store(|store| store.set_label(id, name, true).unwrap());
    engine.flush(account);
    until("the server has the label", || {
        !world.imap.state().folder("INBOX").messages[0]
            .labels
            .is_empty()
    })
    .await;
    pass_over(&mut events, account).await;
    engine.sync(account);
    pass_over(&mut events, account).await;
    assert_eq!(labels(), [name], "the server's answer is the same label");

    // Someone else changes the labels of a message that is already here.
    {
        let mut state = world.imap.state();
        let old = state.folder("INBOX").messages[0].labels.clone();
        for label in old {
            state.set_label("INBOX", uid, &label, false);
        }
        state.set_label("INBOX", uid, "Bills", true);
    }
    engine.sync(account);
    until("the change arrives", || labels() == ["Bills"]).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn an_account_with_unusable_settings_is_never_stored() {
    let world = World::new().await;
    let engine = world.engine();
    let good = NewAccount {
        email: "me@example.test".into(),
        display_name: None,
        provider: "imap".into(),
        auth: AuthType::Password,
        incoming: world.imap.server.clone(),
        smtp: world.smtp.server.clone(),
    };
    for email in [
        "",
        "me",
        "me@localhost",
        "@example.test",
        "a@b@c.test",
        "a b@c.test",
        "a@c.",
    ] {
        let mut account = good.clone();
        account.email = email.into();
        assert!(
            engine.add_account(&account, password()).await.is_err(),
            "{email}"
        );
    }
    let mut account = good.clone();
    account.smtp.host.clear();
    assert!(engine.add_account(&account, password()).await.is_err());
    account = good;
    account.incoming.port = 0;
    assert!(engine.add_account(&account, password()).await.is_err());
    assert!(engine.store(|store| store.accounts().unwrap()).is_empty());
}

async fn add_pop3(world: &World, engine: &Engine, pop3: &FakePop3) -> i64 {
    let account = NewAccount {
        email: "me@example.test".into(),
        display_name: None,
        provider: "pop3".into(),
        auth: AuthType::Password,
        incoming: pop3.server.clone(),
        smtp: world.smtp.server.clone(),
    };
    engine.add_account(&account, password()).await.unwrap()
}

#[tokio::test(flavor = "multi_thread")]
async fn pop3_mail_survives_a_cut_download_and_a_restart_and_stays_on_the_server() {
    let world = World::new().await;
    let pop3 = FakePop3::beside(&world.imap).await;
    for number in 0..6 {
        let raw = mail(&format!("m{number}"));
        pop3.state().deliver(&format!("name-{number}"), raw);
    }
    // Half of the fourth newest message arrives, then the connection breaks.
    pop3.state().cut = Some(("RETR 3", Cut::After));
    let engine = world.engine();
    let mut events = engine.events();
    let account = add_pop3(&world, &engine, &pop3).await;
    pass_over(&mut events, account).await;
    assert_eq!(subjects(&engine, account, "INBOX"), ["m3", "m4", "m5"]);
    drop(engine);

    pop3.state().log.clear();
    let engine = world.engine();
    let mut events = engine.events();
    engine.run().unwrap();
    pass_over(&mut events, account).await;
    assert_eq!(subjects(&engine, account, "INBOX").len(), 6);
    let retrieved = |state: &nuvora_conformance::Pop3State| {
        let log = state.log.iter();
        log.filter(|line| line.starts_with("RETR"))
            .cloned()
            .collect::<Vec<_>>()
    };
    assert_eq!(retrieved(&pop3.state()), ["RETR 3", "RETR 2", "RETR 1"]);
    // Bodies are here already, so the text can be searched and read offline.
    let hits = engine.store(|store| store.search_messages("Body of m2", &SearchFilters::default()));
    assert_eq!(hits.unwrap().len(), 1);

    // A local change stays, and only new mail is announced.
    let rows = engine.store(|store| store.list_inbox(Some(account)).unwrap());
    let read = rows.iter().find(|row| row.subject.as_deref() == Some("m5"));
    let read = read.unwrap().id;
    engine.store(|store| store.set_flags(read, Some(true), Some(true)).unwrap());
    pop3.state().deliver("name-6", mail("m6"));
    engine.sync(account);
    let event = wait_for(&mut events, |event| matches!(event, Event::NewMail { .. })).await;
    assert!(matches!(event, Event::NewMail { messages, .. } if messages.len() == 1));
    pass_over(&mut events, account).await;
    let row = engine
        .store(|store| store.message_row(read).unwrap())
        .unwrap();
    assert!(row.seen && row.flagged);
    let queued = engine.store(|store| store.pending_operations(account).unwrap());
    assert!(queued.is_empty(), "there is no server to tell");

    let context = engine.reply_context(read).await.unwrap().unwrap();
    assert_eq!(context.cc[0].address, "bob@example.test");
    let source = engine.source(read).await.unwrap().unwrap();
    assert!(source.ends_with(b"Body of m5\r\n"));
    assert!(engine.create_folder(account, "Work").await.is_err());

    // Mail that another client removed from the server stays here.
    pop3.state().messages.clear();
    engine.sync(account);
    pass_over(&mut events, account).await;
    assert_eq!(subjects(&engine, account, "INBOX").len(), 7);
    assert!(!pop3.state().log.iter().any(|line| line.starts_with("DELE")));
}

#[tokio::test(flavor = "multi_thread")]
async fn one_bad_pop3_message_does_not_hide_the_others() {
    let world = World::new().await;
    let pop3 = FakePop3::beside(&world.imap).await;
    // Two names with the same hash, and one message the server does not give.
    pop3.state().deliver("costarring", mail("first"));
    pop3.state().deliver("liquid", mail("second"));
    pop3.state().deliver("locked", mail("third"));
    pop3.state().reply = Some(("RETR 3", "-ERR damaged"));
    let engine = world.engine();
    let mut events = engine.events();
    let account = add_pop3(&world, &engine, &pop3).await;
    pass_over(&mut events, account).await;
    assert_eq!(subjects(&engine, account, "INBOX"), ["first", "second"]);

    // The next pass takes it, and never the ones that are here. Too large to download: the
    // list still shows it.
    pop3.state().reply = None;
    pop3.state().size = Some(100 * 1024 * 1024);
    pop3.state().log.clear();
    engine.sync(account);
    pass_over(&mut events, account).await;
    let all = ["first", "second", "third"];
    assert_eq!(subjects(&engine, account, "INBOX"), all);
    assert!(pop3.state().log.contains(&"TOP 3 0".to_owned()));
    assert!(!pop3.state().log.iter().any(|line| line.starts_with("RETR")));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_busy_pop3_mailbox_is_tried_again_and_a_sent_message_leaves_the_queue() {
    let world = World::new().await;
    let pop3 = FakePop3::beside(&world.imap).await;
    pop3.state().deliver("a", mail("hello"));
    pop3.state().reply = Some(("PASS", "-ERR [IN-USE] locked"));
    let engine = world.engine();
    let mut events = engine.events();
    let account = add_pop3(&world, &engine, &pop3).await;
    pass_over(&mut events, account).await;
    pop3.state().reply = None;
    // Nobody asks: the engine comes back by itself.
    pass_over(&mut events, account).await;
    assert_eq!(subjects(&engine, account, "INBOX"), ["hello"]);

    let sent = engine.send(account, draft("answer")).await.unwrap();
    assert_eq!(sent, SendResult::Sent);
    until("the queue is empty", || {
        engine.store(|store| store.delivered_sends(account).unwrap().is_empty())
    })
    .await;
}

fn at(day: i64, hour: i64) -> i64 {
    // From 1 June 2030, which has the same clock as the server in this test: UTC.
    1_906_502_400_000 + (day * 24 + hour) * 3_600_000
}

fn invite(method: &str, body: &str) -> Vec<u8> {
    format!(
        "BEGIN:VCALENDAR\r\nMETHOD:{method}\r\nBEGIN:VEVENT\r\nUID:m1\r\n\
         ORGANIZER;CN=Ann:mailto:ann@example.test\r\nATTENDEE:mailto:Me@example.test\r\n\
         {body}\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n"
    )
    .into_bytes()
}

#[tokio::test(flavor = "multi_thread")]
async fn an_invitation_is_answered_and_its_updates_keep_the_answer() {
    let world = World::new().await;
    world.imap.state().deliver("INBOX", mail("invitation"));
    let engine = world.engine();
    let mut events = engine.events();
    engine.run().unwrap();
    let account = world.add(&engine, "me@example.test").await;
    pass_over(&mut events, account).await;
    let folder = engine.store(|store| store.folder_named(account, "INBOX").unwrap());
    let rows = engine.store(|store| store.list_folder(folder.unwrap().id, ALL).unwrap());
    let message = rows[0].id;
    let look = |raw: &[u8]| engine.invitation(message, raw).unwrap().unwrap();
    let month = || engine.events_between(at(0, 0), at(30, 0)).unwrap();
    let starts = || month().iter().map(|event| event.start).collect::<Vec<_>>();

    let weekly = invite(
        "REQUEST",
        "SEQUENCE:1\r\nSUMMARY:Plan\r\nDTSTART:20300603T090000Z\r\nDTEND:20300603T100000Z\r\n\
         RRULE:FREQ=WEEKLY;COUNT=3",
    );
    let first = look(&weekly);
    assert_eq!((first.kind, first.event.id), (InvitationKind::Answer, None));
    assert!(month().is_empty(), "looking at an invitation adds nothing");
    engine
        .take_invitation(message, &weekly, Some(Rsvp::Accepted))
        .unwrap();
    until("the answer is sent", || {
        world.smtp.state().accepted.len() == 1
    })
    .await;
    let sent = String::from_utf8(world.smtp.state().accepted[0].data.clone()).unwrap();
    assert!(sent.contains("Accepted: Plan"), "{sent}");
    let kind = sent.to_lowercase().replace('"', "");
    assert!(kind.contains("text/calendar; method=reply"), "{sent}");
    assert_eq!(world.smtp.state().accepted[0].to, ["ann@example.test"]);
    assert_eq!(starts(), [at(2, 9), at(9, 9), at(16, 9)]);
    let known = look(&weekly);
    assert_eq!(known.event.answer, Some(Rsvp::Accepted));
    assert!(known.event.id.is_some() && !known.news && !known.outdated);

    // A reminder, then one date moves.
    let mut event = month().remove(0);
    event.remind_at = Some(event.start - 900_000);
    engine.change_event(&event).unwrap();
    let moved = invite(
        "REQUEST",
        "SEQUENCE:2\r\nSUMMARY:Plan B\r\nRECURRENCE-ID:20300610T090000Z\r\n\
         DTSTART:20300611T120000Z\r\nDTEND:20300611T130000Z",
    );
    let update = look(&moved);
    assert!(update.one_date && update.news && update.event.answer.is_none());
    engine
        .take_invitation(message, &moved, Some(Rsvp::Declined))
        .unwrap();
    let update = look(&moved);
    assert!(!update.news && update.event.answer == Some(Rsvp::Declined));
    assert_eq!(starts(), [at(2, 9), at(10, 12), at(16, 9)]);
    let answers: Vec<_> = month().iter().map(|event| event.answer).collect();
    let (yes, no) = (Some(Rsvp::Accepted), Some(Rsvp::Declined));
    assert_eq!(answers, [yes, no, yes]);
    until("the second answer is sent", || {
        world.smtp.state().accepted.len() == 2
    })
    .await;

    // Each reminder comes once, and not for a date that is declined.
    let due = |now| engine.due_reminders(now).unwrap();
    assert_eq!(due(at(2, 8)), None);
    let (_, text) = due(at(2, 9) - 600_000).unwrap();
    assert!(text.starts_with("Plan — "), "{text}");
    assert_eq!(due(at(2, 9) - 600_000), None);
    assert_eq!(due(at(10, 12)), None);
    assert!(due(at(16, 9)).is_some());
    assert_eq!(due(at(29, 0)), None);

    // Somebody else cannot take the event over, and the organizer can cancel it.
    let theirs = |raw: &[u8]| {
        let text = String::from_utf8(raw.to_vec()).unwrap();
        text.replace("ann@", "eve@").into_bytes()
    };
    let cancel = invite(
        "CANCEL",
        "SEQUENCE:3\r\nSUMMARY:Plan\r\nDTSTART:20300603T090000Z",
    );
    assert!(
        engine
            .take_invitation(message, &theirs(&cancel), None)
            .is_err()
    );
    assert!(!month()[0].cancelled);
    let last = look(&cancel);
    assert_eq!((last.kind, last.news), (InvitationKind::Cancelled, true));
    engine.take_invitation(message, &cancel, None).unwrap();
    assert!(month().iter().all(|event| event.cancelled));
    assert!(look(&weekly).outdated);
    engine.delete_event(month()[0].id.unwrap()).unwrap();
    assert!(month().is_empty());
    assert!(engine.take_invitation(message, &cancel, None).is_err());
}

#[tokio::test(flavor = "multi_thread")]
async fn an_event_is_made_changed_and_reminded_of() {
    let world = World::new().await;
    let engine = world.engine();
    let mut events = engine.events();
    let account = world.add(&engine, "me@example.test").await;
    pass_over(&mut events, account).await;
    let event = CalendarEvent {
        account_id: account,
        title: " Lunch\n".into(),
        start: at(1, 12),
        end: at(1, 13),
        remind_at: Some(at(1, 12)),
        ..CalendarEvent::default()
    };
    engine.change_event(&event).unwrap();
    for wrong in [
        CalendarEvent {
            title: " \n".into(),
            ..event.clone()
        },
        CalendarEvent {
            end: at(1, 11),
            ..event.clone()
        },
        CalendarEvent {
            id: Some(99),
            ..event.clone()
        },
        CalendarEvent {
            account_id: 99,
            ..event.clone()
        },
    ] {
        assert!(engine.change_event(&wrong).is_err());
    }
    let day = || engine.events_between(at(1, 0), at(2, 0)).unwrap();
    let mut lunch = day().remove(0);
    assert_eq!((lunch.title.as_str(), lunch.can_answer), ("Lunch", false));
    assert!(
        engine
            .answer_event(lunch.id.unwrap(), lunch.start, Rsvp::Accepted)
            .is_err()
    );
    // It is over: the reminder is used up without a word.
    assert_eq!(engine.due_reminders(at(1, 14)).unwrap(), None);
    (lunch.start, lunch.end) = (at(1, 15), at(1, 16));
    lunch.remind_at = Some(at(1, 15));
    engine.change_event(&lunch).unwrap();
    assert!(engine.due_reminders(at(1, 15)).unwrap().is_some());
    lunch.title = "Dinner".into();
    engine.change_event(&lunch).unwrap();
    assert_eq!(engine.due_reminders(at(1, 15)).unwrap(), None);

    let path = world.directory.join("plan.ics");
    let mine = "BEGIN:VEVENT\nSUMMARY:No identifier\nDTSTART:20300602T100000Z\nEND:VEVENT\n";
    let other = "BEGIN:VEVENT\nUID:x\nDTSTART:20300602T110000Z\nEND:VEVENT\n";
    std::fs::write(
        &path,
        format!("BEGIN:VCALENDAR\n{mine}{other}END:VCALENDAR"),
    )
    .unwrap();
    for expected in [(2, 0, 0), (0, 2, 0)] {
        let done = engine.import(account, vec![path.clone()]).await.unwrap();
        assert_eq!((done.events, done.known, done.unreadable), expected);
    }
    assert_eq!(day().len(), 3);
}

/// Google as far as Drive needs it: tokens, a list, two files.
///
/// A new event is written down next to the addresses. Only the first one gets an answer that it is
/// new.
async fn google(asked: Arc<Mutex<Vec<String>>>) -> String {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move {
        while let Ok((mut socket, _)) = listener.accept().await {
            let mut request = Vec::new();
            while !request.windows(4).any(|end| end == b"\r\n\r\n") {
                socket.read_buf(&mut request).await.unwrap();
            }
            let request = String::from_utf8_lossy(&request).into_owned();
            let target = request.split(' ').nth(1).unwrap().to_owned();
            asked.lock().unwrap().push(target.clone());
            let change = request.starts_with("PATCH");
            if change || request.starts_with("POST") && target.ends_with("/events") {
                let (_, body) = request.split_once("\r\n\r\n").unwrap();
                let mut body = body.to_owned();
                while !body.ends_with("}")
                    || serde_json::from_str::<serde_json::Value>(&body).is_err()
                {
                    let mut more = Vec::new();
                    socket.read_buf(&mut more).await.unwrap();
                    body += &String::from_utf8(more).unwrap();
                }
                let known = asked.lock().unwrap().contains(&body);
                asked.lock().unwrap().push(body);
                let status = match () {
                    () if change && request.contains("if-match: \"old\"") => 412,
                    () if change => 200,
                    () if known => 409,
                    () => 201,
                };
                let answer = format!(
                    "HTTP/1.1 {status} X\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{{}}"
                );
                socket.write_all(answer.as_bytes()).await.unwrap();
                continue;
            }
            let doc =
                r#"{"id":"doc","name":"Plan","mimeType":"application/vnd.google-apps.document"}"#;
            let path = target.split('?').next().unwrap();
            let asked_for_it = {
                let before = asked.lock().unwrap();
                before.iter().filter(|before| **before == target).count()
            };
            let (status, body) = match path {
                // The third time, the rest of an address book does not come.
                "/v1/people/me/connections" | "/v1.0/me/contacts"
                    if asked_for_it > 2 && target.contains("=2") =>
                {
                    (503, "{}".to_owned())
                }
                "/calendar/v3/calendars/primary/events/a" => {
                    (200, r#"{"reminders":{"useDefault":true}}"#.to_owned())
                }
                "/calendar/v3/calendars/primary/events" if target.contains("maxResults=1&") => {
                    let all = r#"[{"method":"popup","minutes":10},{"method":"email","minutes":45}]"#;
                    (200, format!(r#"{{"defaultReminders":{all}}}"#))
                }
                "/v1.0/me/events/a" => (200, r#"{"changeKey":"new"}"#.to_owned()),
                "/token" => (200, r#"{"access_token":"t","expires_in":3600}"#.to_owned()),
                "/drive/v3/files" => (200, format!(r#"{{"files":[{doc}]}}"#)),
                "/drive/v3/files/doc" => (200, doc.to_owned()),
                "/drive/v3/files/doc/export" => (200, "a pdf".to_owned()),
                "/calendar/v3/calendars/primary/events" if target.contains("pageToken=2") => {
                    let event = |id: &str, hour: u8| {
                        format!(
                            r#"{{"id":"{id}","iCalUID":"{id}","summary":"{id}",
                                "start":{{"dateTime":"2030-06-04T{hour:02}:00:00Z"}}}}"#
                        )
                    };
                    let items = [event("plan", 9), event("known", 9), event("known", 11)];
                    (200, format!(r#"{{"items":[{}]}}"#, items.join(",")))
                }
                "/v1.0/me/calendarView" => {
                    let event = |id: &str, hour: u8| {
                        format!(
                            r#"{{"id":"{id}{hour}","subject":"{id}",
                                "start":{{"dateTime":"2030-06-04T{hour:02}:00:00","timeZone":"UTC"}},
                                "end":{{"dateTime":"2030-06-04T{:02}:00:00","timeZone":"UTC"}}}}"#,
                            hour + 1
                        )
                    };
                    let host = request.lines().find_map(|line| line.strip_prefix("host: "));
                    let next = match target.contains("rest=2") {
                        true => String::new(),
                        false => format!(
                            r#","@odata.nextLink":"http://{}/v1.0/me/calendarView?rest=2""#,
                            host.unwrap()
                        ),
                    };
                    let items = match target.contains("rest=2") {
                        true => [event("Plan", 9), event("Known", 9)].join(","),
                        false => String::new(),
                    };
                    (200, format!(r#"{{"value":[{items}]{next}}}"#))
                }
                "/v1/people/me/connections" if target.contains("pageToken=2") => (
                    200,
                    r#"{"connections":[{"names":[{"displayName":"Ann"}],
                        "emailAddresses":[{"value":"Ann@example.test"},{"value":"ann@work.test"}]}]}"#
                        .to_owned(),
                ),
                // Somebody with a telephone only.
                "/v1/people/me/connections" => (
                    200,
                    r#"{"connections":[{"names":[{"displayName":"Tel"}]}],"nextPageToken":"2"}"#
                        .to_owned(),
                ),
                "/v1.0/me/contacts" => {
                    let host = request.lines().find_map(|line| line.strip_prefix("host: "));
                    let body = match target.contains("rest=") {
                        true => r#"{"value":[{"displayName":"","emailAddresses":[
                            {"address":"/o=Example/cn=bo"},{"address":"bo@example.test"}]}]}"#
                            .to_owned(),
                        false => format!(
                            r#"{{"value":[],"@odata.nextLink":"http://{}/v1.0/me/contacts?rest=2"}}"#,
                            host.unwrap()
                        ),
                    };
                    (200, body)
                }
                "/calendar/v3/calendars/primary/events" => {
                    (200, r#"{"items":[],"nextPageToken":"2"}"#.to_owned())
                }
                _ => (404, "{}".to_owned()),
            };
            let answer = format!(
                "HTTP/1.1 {status} X\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            socket.write_all(answer.as_bytes()).await.unwrap();
        }
    });
    url
}

#[tokio::test]
async fn a_file_from_drive_waits_with_its_message_and_leaves_after_it() {
    let world = World::new().await;
    let asked = Arc::default();
    let url = google(Arc::clone(&asked)).await;
    let engine = || world.engine_with(&url);
    let first = engine();
    let account = world.add(&first, "me@example.test").await;
    assert_eq!(first.drive_files(account, "").await.unwrap(), None);
    let access = Secret::OAuth {
        provider: Provider::Google,
        refresh_token: "r".into(),
    };
    world
        .secrets
        .save("me@example.test#drive", &access)
        .unwrap();

    let found = first.drive_files(account, "pl").await.unwrap().unwrap();
    assert_eq!(found[0].saved_as.as_deref(), Some("pdf"));
    let gone = first.drive_file(account, "gone").await.unwrap_err();
    assert_eq!(gone.to_string(), "This file is no longer in Google Drive.");
    let file = first.drive_file(account, "doc").await.unwrap().unwrap();
    let unused = first.drive_file(account, "doc").await.unwrap().unwrap();
    assert_eq!((file.filename.as_str(), file.size), ("Plan.pdf", Some(5)));
    assert_eq!(std::fs::read(&file.path).unwrap(), b"a pdf");
    let export = "/drive/v3/files/doc/export?mimeType=application%2Fpdf";
    assert!(
        asked
            .lock()
            .unwrap()
            .iter()
            .any(|target: &String| target == export)
    );

    let mut message = draft("With a file");
    message.attachments.push(ComposedAttachment {
        filename: file.filename,
        path: Some(file.path.clone()),
        ..ComposedAttachment::default()
    });
    let later = i64::MAX / 2;
    let id = first.schedule(account, message, later).unwrap();
    // The app stops after the server took this one, and before the copy in the Sent folder.
    let sent = first.drive_file(account, "doc").await.unwrap().unwrap();
    let mut message = draft("Sent already");
    message.attachments.push(ComposedAttachment {
        filename: sent.filename,
        path: Some(sent.path.clone()),
        ..ComposedAttachment::default()
    });
    first.store(|store| {
        let id = store.queue_send(account, &message, None).unwrap();
        let claim = store.claim_send(account, id).unwrap().unwrap();
        assert!(store.arm_send_delivery(claim).unwrap());
        let outcome = nuvora_store::DeliveryOutcome::Accepted;
        assert!(store.record_delivery_outcome(claim, outcome).unwrap());
    });
    drop(first);

    // The next start keeps what a message waits for, and nothing else.
    let second = engine();
    second.run().unwrap();
    assert!(std::fs::exists(&file.path).unwrap());
    assert!(std::fs::exists(&sent.path).unwrap());
    assert!(!std::fs::exists(&unused.path).unwrap());
    second.cancel_send(id).unwrap();
    drop(second);
    engine().run().unwrap();
    assert!(!std::fs::exists(&file.path).unwrap());
}

#[tokio::test]
async fn events_at_google_come_from_every_page_and_not_twice() {
    let world = World::new().await;
    let engine = world.engine_with(&google(Arc::default()).await);
    let account = world.add_kind(&engine, "me@example.test", "gmail").await;
    let ask = || engine.online_events(account, at(0, 0), at(30, 0));
    assert_eq!(ask().await.unwrap(), None);
    let access = Secret::OAuth {
        provider: Provider::Google,
        refresh_token: "r".into(),
    };
    let key = "me@example.test#calendar";
    world.secrets.save(key, &access).unwrap();
    // One date of it is here already, from an invitation in the mail.
    let known = EventRecord {
        account_id: account,
        uid: Some("known".into()),
        title: "Known".into(),
        start: at(3, 9),
        end: at(3, 10),
        status: "confirmed".into(),
        attendees: "[]".into(),
        ..EventRecord::default()
    };
    engine.store(|store| store.save_event(&known)).unwrap();
    let events = ask().await.unwrap().unwrap();
    let found: Vec<_> = events
        .iter()
        .map(|event| (event.title.as_str(), event.start))
        .collect();
    assert_eq!(found, [("plan", at(3, 9)), ("known", at(3, 11))]);
    assert_eq!(
        events[0].source.as_ref().unwrap().account,
        "me@example.test"
    );

    engine.remove_account(account).await.unwrap();
    assert!(world.secrets.0.lock().unwrap().is_empty());
}

#[tokio::test]
async fn a_new_event_goes_online_once_and_only_when_it_is_allowed() {
    let world = World::new().await;
    let asked = Arc::default();
    let engine = world.engine_with(&google(Arc::clone(&asked)).await);
    for (kind, provider, key, target) in [
        (
            "gmail",
            Provider::Google,
            "calendar-changes",
            "/calendar/v3/calendars/primary/events",
        ),
        (
            "outlook",
            Provider::Microsoft,
            "outlook-calendar-changes",
            "/v1.0/me/events",
        ),
    ] {
        let email = format!("me@{kind}.test");
        let event = CalendarEvent {
            account_id: world.add_kind(&engine, &email, kind).await,
            title: "Lunch".into(),
            start: at(5, 12),
            end: at(5, 13),
            ..CalendarEvent::default()
        };
        let create = || engine.create_online_event(&event, "00112233445566778899");
        assert!(!create().await.unwrap());
        let access = Secret::OAuth {
            provider,
            refresh_token: "r".into(),
        };
        let key = format!("{email}#{key}");
        world.secrets.save(&key, &access).unwrap();
        assert!(create().await.unwrap());
        let asked: Vec<String> = asked.lock().unwrap().clone();
        assert_eq!(asked[asked.len() - 2], target);
        assert!(asked[asked.len() - 1].contains("Lunch"));
        // The answer was lost, and the person tries again. Google says that it has the event.
        if kind == "gmail" {
            assert!(create().await.unwrap());
        }
    }
}

#[tokio::test]
async fn an_event_online_is_changed_only_if_nobody_did_it_before() {
    let world = World::new().await;
    let asked = Arc::default();
    let engine = world.engine_with(&google(Arc::clone(&asked)).await);
    for (kind, provider, key, calendar, new, target) in [
        (
            "gmail",
            Provider::Google,
            "calendar-changes",
            OnlineCalendar::Google,
            "\"new\"",
            "/calendar/v3/calendars/primary/events/a",
        ),
        (
            "outlook",
            Provider::Microsoft,
            "outlook-calendar-changes",
            OnlineCalendar::Microsoft,
            "new",
            "/v1.0/me/events/a",
        ),
    ] {
        let email = format!("me@{kind}.test");
        let version = |version: Option<&str>| {
            Some(EventSource {
                calendar,
                key: "a".into(),
                account: email.clone(),
                link: None,
                version: version.map(str::to_owned),
            })
        };
        let mut before = CalendarEvent {
            account_id: world.add_kind(&engine, &email, kind).await,
            title: "Dentist".into(),
            location: Some("Main street".into()),
            start: at(5, 12),
            end: at(5, 13),
            source: version(Some(new)),
            ..CalendarEvent::default()
        };
        let after = CalendarEvent {
            title: "Dentist, again".into(),
            ..before.clone()
        };
        assert!(!engine.change_online_event(&before, &after).await.unwrap());
        let access = Secret::OAuth {
            provider,
            refresh_token: "r".into(),
        };
        let key = format!("{email}#{key}");
        world.secrets.save(&key, &access).unwrap();
        assert!(engine.change_online_event(&before, &after).await.unwrap());
        let last = || {
            let asked = asked.lock().unwrap();
            asked[asked.len() - 2..].to_vec()
        };
        // The place is not sent: it has not changed.
        assert_eq!(last()[0], target);
        assert!(last()[1].contains("Dentist, again") && !last()[1].contains("Main street"));

        if kind == "gmail" {
            // The one by email is not shown, and must not get lost.
            let mut after = before.clone();
            after.remind_at = Some(after.start - 30 * 60_000);
            assert!(engine.change_online_event(&before, &after).await.unwrap());
            let sent: serde_json::Value = serde_json::from_str(&last()[1]).unwrap();
            let all = serde_json::json!([
                { "method": "popup", "minutes": 30 },
                { "method": "popup", "minutes": 10 },
                { "method": "email", "minutes": 45 },
            ]);
            assert_eq!(sent["reminders"]["overrides"], all);
            let mut gone = before.clone();
            gone.source.as_mut().unwrap().key = "b".into();
            let refused = engine.change_online_event(&gone, &after).await;
            assert!(refused.unwrap_err().to_string().contains("any more"));
        }

        before.source = version(Some(if kind == "gmail" { "\"old\"" } else { "old" }));
        let refused = engine.change_online_event(&before, &after).await;
        assert!(refused.unwrap_err().to_string().contains("in the meantime"));
        // One with guests, or one date of many, has no version.
        before.source = version(None);
        assert!(engine.change_online_event(&before, &after).await.is_err());
    }
}

#[tokio::test]
async fn events_at_microsoft_follow_the_link_to_the_rest() {
    let world = World::new().await;
    let engine = world.engine_with(&google(Arc::default()).await);
    let account = world.add_kind(&engine, "me@example.test", "outlook").await;
    let access = Secret::OAuth {
        provider: Provider::Microsoft,
        refresh_token: "r".into(),
    };
    let key = "me@example.test#outlook-calendar";
    world.secrets.save(key, &access).unwrap();
    // The same event from an invitation has another name there, but the same title and time.
    let known = EventRecord {
        account_id: account,
        uid: Some("other".into()),
        title: "Known".into(),
        start: at(3, 9),
        end: at(3, 10),
        status: "confirmed".into(),
        attendees: "[]".into(),
        ..EventRecord::default()
    };
    engine.store(|store| store.save_event(&known)).unwrap();
    let events = engine.online_events(account, at(0, 0), at(30, 0)).await;
    let events = events.unwrap().unwrap();
    let found: Vec<_> = events.iter().map(|event| event.title.as_str()).collect();
    assert_eq!(found, ["Plan"]);
    let plain = world.add(&engine, "plain@example.test").await;
    let none = engine.online_events(plain, at(0, 0), at(30, 0)).await;
    assert_eq!(
        none.unwrap_err().to_string(),
        "This account has no online calendar."
    );
}

#[tokio::test]
async fn an_address_book_online_comes_whole_and_leaves_with_its_access() {
    let world = World::new().await;
    let engine = world.engine_with(&google(Arc::default()).await);
    let addresses = |account: i64| -> Vec<String> {
        let list = engine.store(|store| store.contacts()).unwrap();
        let list = list.into_iter().filter(|one| one.account_id == account);
        list.map(|contact| contact.email).collect()
    };
    let cases = [
        (
            "gmail",
            Provider::Google,
            "contacts",
            &["ann@example.test", "ann@work.test"][..],
        ),
        (
            "outlook",
            Provider::Microsoft,
            "outlook-contacts",
            &["bo@example.test"],
        ),
    ];
    for (kind, provider, key, expected) in cases {
        let email = format!("{kind}@example.test");
        let account = world.add_kind(&engine, &email, kind).await;
        assert!(!engine.refresh_contacts(account).await.unwrap());
        let access = Secret::OAuth {
            provider,
            refresh_token: "r".into(),
        };
        let key = format!("{email}#{key}");
        world.secrets.save(&key, &access).unwrap();
        assert!(engine.refresh_contacts(account).await.unwrap());
        assert!(engine.refresh_contacts(account).await.unwrap());
        assert_eq!(addresses(account), expected);
        // Half of the list would say that the others are gone.
        assert!(engine.refresh_contacts(account).await.is_err());
        assert_eq!(addresses(account), expected);
        engine.disconnect_contacts(account).await.unwrap();
        assert!(addresses(account).is_empty());
        assert_eq!(world.secrets.load(&key).unwrap(), None);
        assert!(world.secrets.load(&email).unwrap().is_some());
    }
}

/// A CalDAV server of one person whose password is `secret`: two calendars and a list of tasks.
async fn caldav() -> String {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move {
        while let Ok((mut socket, _)) = listener.accept().await {
            let mut request = Vec::new();
            // A request ends with its XML.
            let ends = ["</propfind>", "</C:calendar-query>", "END:VCALENDAR\r\n"];
            while !ends.iter().any(|end| request.ends_with(end.as_bytes())) {
                socket.read_buf(&mut request).await.unwrap();
            }
            let request = String::from_utf8(request).unwrap();
            let target: Vec<_> = request.split(' ').take(2).collect();
            let depth = request.contains("depth: 1\r\n");
            let resource = |href: &str, inside: &str| {
                format!(
                    "<D:response><D:href>{href}</D:href><D:propstat><D:prop>{inside}</D:prop>\
                     <D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>"
                )
            };
            let calendar = |href: &str, name: &str, kind: &str| {
                let inside = format!(
                    "<D:resourcetype><D:collection/><C:calendar/></D:resourcetype>\
                     <D:displayname>{name}</D:displayname><C:supported-calendar-component-set>\
                     <C:comp name=\"{kind}\"/></C:supported-calendar-component-set>"
                );
                resource(href, &inside)
            };
            let event = |uid: &str, hour: u8| {
                let file = format!(
                    "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:{uid}\r\nSUMMARY:{uid} &amp; co\r\n\
                     DTSTART:20300604T{hour:02}0000Z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n"
                );
                resource(
                    "/e.ics",
                    &format!("<C:calendar-data>{file}</C:calendar-data>"),
                )
            };
            // `me:secret`
            let (status, more, body) = if !request.contains("Basic bWU6c2VjcmV0\r\n") {
                (
                    401,
                    "WWW-Authenticate: Basic realm=\"x\"\r\n",
                    String::new(),
                )
            } else {
                match (target[0], target[1], depth) {
                    ("PROPFIND", "/.well-known/caldav", false) => {
                        (301, "Location: /dav/\r\n", String::new())
                    }
                    ("PROPFIND", "/dav/", false) => {
                        let who = "<D:current-user-principal><D:href>/me/</D:href>\
                                   </D:current-user-principal>";
                        (207, "", resource("/dav/", who))
                    }
                    ("PROPFIND", "/me/", false) => {
                        let home = "<C:calendar-home-set><D:href>/me/home/</D:href>\
                                    </C:calendar-home-set>";
                        (207, "", resource("/me/", home))
                    }
                    ("PROPFIND", "/me/home/", true) => {
                        let all = [
                            resource(
                                "/me/home/",
                                "<D:resourcetype><D:collection/></D:resourcetype>",
                            ),
                            calendar("/me/home/work/", "Work", "VEVENT"),
                            calendar("/me/home/own/", "Own", "VEVENT"),
                            calendar("/me/home/tasks/", "Tasks", "VTODO"),
                        ];
                        (207, "", all.concat())
                    }
                    ("REPORT", "/me/home/work/", true)
                        if request.contains("start=\"20300601T000000Z\"") =>
                    {
                        (207, "", event("plan", 9) + &event("known", 10))
                    }
                    ("REPORT", "/me/home/own/", true) => (207, "", String::new()),
                    ("PUT", "/me/home/work/00112233445566778899.ics", false)
                        if request.contains("if-none-match: *\r\n")
                            && request.contains("SUMMARY:Lunch\\, maybe\r\n") =>
                    {
                        (201, "", String::new())
                    }
                    ("PUT", "/me/home/work/99887766554433221100.ics", false) => {
                        (412, "", String::new())
                    }
                    ("PUT", "/me/home/own/00112233445566778899.ics", false) => {
                        (403, "", String::new())
                    }
                    _ => (404, "", String::new()),
                }
            };
            let body = format!(
                "<D:multistatus xmlns:D=\"DAV:\" xmlns:C=\"urn:ietf:params:xml:ns:caldav\">{body}\
                 </D:multistatus>"
            );
            let answer = format!(
                "HTTP/1.1 {status} X\r\n{more}Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            socket.write_all(answer.as_bytes()).await.unwrap();
        }
    });
    url
}

#[tokio::test]
async fn a_calendar_server_is_found_shown_and_forgotten_with_its_password() {
    let world = World::new().await;
    let engine = world.engine();
    let account = world.add(&engine, "me@example.test").await;
    let url = caldav().await;
    let wrong = engine.add_calendar_server(&url, "me", "other").await;
    let wrong = wrong.unwrap_err().to_string();
    assert_eq!(wrong, "The server refused the user name or the password.");
    assert!(
        engine
            .store(|store| store.calendar_servers())
            .unwrap()
            .is_empty()
    );
    assert_eq!(world.secrets.0.lock().unwrap().len(), 1);

    let server = engine
        .add_calendar_server(&url, "me", "secret")
        .await
        .unwrap();
    let again = engine
        .add_calendar_server(&url, "me", "secret")
        .await
        .unwrap();
    assert_eq!(server, again);
    let names: Vec<_> = server
        .calendars
        .iter()
        .map(|one| one.name.as_str())
        .collect();
    assert_eq!(names, ["Work", "Own"]);

    let known = EventRecord {
        account_id: account,
        uid: Some("known".into()),
        title: "Known".into(),
        start: at(3, 10),
        end: at(3, 10),
        status: "confirmed".into(),
        attendees: "[]".into(),
        ..EventRecord::default()
    };
    engine.store(|store| store.save_event(&known)).unwrap();
    // A calendar that was deleted on the server does not take the others along.
    let mut stale = server.clone();
    let mut gone = stale.calendars[0].clone();
    gone.url = format!("{url}/me/home/gone/");
    stale.calendars.insert(0, gone);
    engine
        .store(|store| store.save_calendar_server(&stale))
        .unwrap();
    let events = engine.server_events(server.id, at(0, 0), at(30, 0)).await;
    let events = events.unwrap();
    assert_eq!(events.len(), 1);
    assert_eq!(
        (events[0].title.as_str(), events[0].start),
        ("plan & co", at(3, 9))
    );
    assert!(events[0].id.is_none() && !events[0].can_answer);

    let lunch = CalendarEvent {
        title: "Lunch, maybe".into(),
        start: at(5, 12),
        end: at(5, 13),
        ..CalendarEvent::default()
    };
    let (work, own) = (&server.calendars[0].url, &server.calendars[1].url);
    let create = |calendar, key| engine.create_server_event(server.id, calendar, &lunch, key);
    create(work, "00112233445566778899").await.unwrap();
    // It is there from an attempt before.
    create(work, "99887766554433221100").await.unwrap();
    let refused = create(own, "00112233445566778899").await.unwrap_err();
    let why = "The server does not let you change this calendar.";
    assert_eq!(refused.to_string(), why);
    let elsewhere = create("https://example.test/", "00112233445566778899").await;
    assert!(elsewhere.is_err());

    engine.remove_calendar_server(server.id).await.unwrap();
    assert!(
        engine
            .store(|store| store.calendar_servers())
            .unwrap()
            .is_empty()
    );
    assert_eq!(world.secrets.0.lock().unwrap().len(), 1);
}
