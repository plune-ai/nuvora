//! The engine against fake servers on real TLS sockets and a profile on disk.

use nuvora_auth::{Auth, Error as AuthError, Secret, SecretStore};
use nuvora_conformance::{Cut, FakeImap, FakePop3, FakeSmtp};
use nuvora_core::{
    ComposedMessage, FolderRole,
    view::{Rule, RuleAction, RuleCondition, RuleField, RuleOperator, RuleValue},
};
use nuvora_store::{AuthType, MailStore, NewAccount, SearchFilters};
use nuvora_sync::{Engine, Event, SendResult};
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

    async fn add(&self, engine: &Engine, email: &str) -> i64 {
        let account = NewAccount {
            email: email.into(),
            display_name: Some("Me".into()),
            provider: "imap".into(),
            auth: AuthType::Password,
            incoming: self.imap.server.clone(),
            smtp: self.smtp.server.clone(),
        };
        engine.add_account(&account, password()).await.unwrap()
    }
}

impl Drop for World {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.directory);
    }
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
            store.list_folder(folder.id).unwrap()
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
            "BEGIN:VCARD\nFN:Zoe\nEMAIL:zoe@example.test\nEND:VCARD".into(),
        ),
        world.directory.join("missing.eml"),
    ];
    let done = engine.import(account, files.clone()).await.unwrap();
    let counts = (done.messages, done.contacts, done.known, done.unreadable);
    assert_eq!(counts, (3, 1, 0, 2));
    let again = engine.import(account, files).await.unwrap();
    assert_eq!((again.messages, again.contacts, again.known), (0, 0, 4));

    let folder = |name: &str| engine.store(|store| store.folder_named(account, name).unwrap());
    let imported = folder("Imported").unwrap();
    let rows = engine.store(|store| store.list_folder(imported.id).unwrap());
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
    let id = engine.store(|store| store.list_folder(projects).unwrap()[0].id);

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

    engine.remove_account(account).await.unwrap();
    assert!(!path.exists());
    assert!(world.secrets.0.lock().unwrap().is_empty());
    assert!(engine.store(|store| store.accounts().unwrap()).is_empty());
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
        store.list_folder(folder.id).unwrap()[0].id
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
    world.imap.state().log.clear();
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert!(world.imap.state().log.len() <= 1);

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
