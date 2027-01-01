//! The client against a real socket with real TLS and a scripted server.

use nuvora_conformance::{Cut, FakeImap};
use nuvora_core::{Credentials, FolderRole};
use nuvora_imap::{Error, ImapClient, Wake};
use std::time::Duration;

fn password(text: &str) -> Credentials {
    Credentials::Password {
        user: "me@example.test".into(),
        password: text.into(),
    }
}

async fn connect(fake: &FakeImap) -> ImapClient {
    ImapClient::connect(&fake.tls, &fake.server, &password("correct horse"))
        .await
        .unwrap()
}

fn mail(subject: &str) -> String {
    format!(
        "From: Ann <ann@example.test>\r\nSubject: {subject}\r\nMessage-ID: <{subject}@x>\r\n\r\nHello"
    )
}

#[tokio::test]
async fn signs_in_with_a_password_or_a_token_and_reports_a_rejection() {
    let fake = FakeImap::start().await;
    connect(&fake).await.logout().await;
    let token = |text: &str| Credentials::XOAuth2 {
        user: "me@example.test".into(),
        access_token: text.into(),
    };
    assert!(
        ImapClient::connect(&fake.tls, &fake.server, &token("good-token"))
            .await
            .is_ok()
    );
    for wrong in [password("nope"), token("expired")] {
        let result = ImapClient::connect(&fake.tls, &fake.server, &wrong).await;
        assert!(matches!(result, Err(Error::Auth)));
    }
    for (command, right) in [
        ("LOGIN", password("correct horse")),
        ("AUTHENTICATE", token("good-token")),
    ] {
        for why in ["[UNAVAILABLE] down for maintenance", "[INUSE] locked"] {
            fake.state().refuse = Some(command);
            fake.state().refusal = why;
            let result = ImapClient::connect(&fake.tls, &fake.server, &right).await;
            assert!(matches!(result, Err(Error::Busy)), "{command} {why}");
        }
    }
}

#[tokio::test]
async fn refuses_a_server_with_an_untrusted_certificate() {
    let fake = FakeImap::start().await;
    let stranger = FakeImap::start().await;
    let result = ImapClient::connect(&stranger.tls, &fake.server, &password("correct horse")).await;
    assert!(matches!(result, Err(Error::Network(_))));
    assert!(fake.state().log.is_empty(), "no command before trust");
}

#[tokio::test]
async fn lists_folders_with_roles_and_decoded_names() {
    let fake = FakeImap::start().await;
    {
        let mut state = fake.state();
        state.add_folder("&BB0EMAQ0BFYEQQQ7BDAEPQRW-", "\\HasNoChildren \\Sent");
        state.add_folder("[Gmail]", "\\Noselect");
    }
    let folders = connect(&fake).await.list().await.unwrap();
    let names: Vec<_> = folders.iter().map(|f| (f.name.as_str(), f.role)).collect();
    assert_eq!(
        names,
        [("INBOX", None), ("Надіслані", Some(FolderRole::Sent))]
    );
}

#[tokio::test]
async fn reads_envelopes_flags_and_attachments() {
    let fake = FakeImap::start().await;
    {
        let mut state = fake.state();
        state.deliver("INBOX", mail("one"));
        let uid = state.deliver("INBOX", mail("=?UTF-8?B?0LTQstCw?="));
        state.set_flag("INBOX", uid, "\\Seen", true);
        state.folder("INBOX").messages[1].structure = Some(
            "((\"TEXT\" \"PLAIN\" NIL NIL NIL \"7BIT\" 5 1)\
             (\"IMAGE\" \"PNG\" NIL \"<logo@x>\" NIL \"BASE64\" 90 NIL (\"INLINE\" NIL) NIL)\
             (\"APPLICATION\" \"PDF\" (\"NAME\" \"=?UTF-8?B?0LfQstGW0YIucGRm?=\") NIL NIL \"BASE64\" 1200 \
              NIL (\"ATTACHMENT\" NIL) NIL)\
             (\"APPLICATION\" \"PDF\" NIL NIL NIL \"BASE64\" 1200 \
              NIL (\"INLINE\" (\"FILENAME\" \"bill.pdf\")) NIL)\
             (\"IMAGE\" \"PNG\" NIL NIL NIL \"BASE64\" 90 \
              NIL (\"INLINE\" (\"FILENAME\" \"photo.png\")) NIL) \"MIXED\")"
                .into(),
        );
    }
    let mut client = connect(&fake).await;
    let opened = client.examine("INBOX").await.unwrap();
    assert_eq!((opened.uid_validity, opened.uid_next), (1, 3));
    assert!(opened.highest_modseq.is_some());
    assert_eq!(client.uids().await.unwrap(), [1, 2]);

    let mut page = Vec::new();
    client
        .envelopes(&[2, 1, 77], true, &mut page)
        .await
        .unwrap();
    assert_eq!(page.len(), 2);
    assert_eq!(page[0].headers.subject.as_deref(), Some("one"));
    assert!(page[0].headers.date.is_some(), "falls back to INTERNALDATE");
    let second = &page[1];
    assert_eq!(second.headers.subject.as_deref(), Some("два"));
    assert!(second.flags.seen && second.labels.is_none());
    let parts: Vec<_> = second
        .attachments
        .iter()
        .map(|p| (p.part_id.as_deref(), p.filename.as_deref(), p.inline))
        .collect();
    assert_eq!(
        parts,
        [
            (Some("2"), None, true),
            (Some("3"), Some("звіт.pdf"), false),
            (Some("4"), Some("bill.pdf"), false),
            (Some("5"), Some("photo.png"), true)
        ]
    );
}

#[tokio::test]
async fn asks_only_for_changes_and_never_marks_mail_as_read() {
    let fake = FakeImap::start().await;
    let (first, second) = {
        let mut state = fake.state();
        (
            state.deliver("INBOX", mail("one")),
            state.deliver("INBOX", mail("two")),
        )
    };
    let mut client = connect(&fake).await;
    let modseq = client.examine("INBOX").await.unwrap().highest_modseq;
    assert!(client.states(modseq).await.unwrap().is_empty());
    fake.state().set_flag("INBOX", second, "\\Flagged", true);
    let changed = client.states(modseq).await.unwrap();
    assert_eq!(changed.len(), 1);
    assert!(changed[0].uid == second && changed[0].flags.flagged);

    let body = client.body("INBOX", Some(1), first).await.unwrap().unwrap();
    assert!(body.ends_with(b"Hello"));
    assert_eq!(client.body("INBOX", Some(1), 99).await.unwrap(), None);
    assert!(matches!(
        client.body("INBOX", Some(2), first).await,
        Err(Error::Renumbered)
    ));
    assert!(fake.state().folder("INBOX").messages[0].flags.is_empty());
}

#[tokio::test]
async fn a_move_interrupted_at_any_step_never_loses_the_message() {
    for extensions in [
        vec!["IMAP4rev1", "MOVE", "UIDPLUS"],
        vec!["IMAP4rev1", "UIDPLUS"],
        vec!["IMAP4rev1"],
    ] {
        for step in ["SELECT", "UID MOVE", "UID COPY", "UID STORE", "UID EXPUNGE"] {
            for cut in [Cut::Before, Cut::After] {
                let fake = FakeImap::start().await;
                let neighbour = {
                    let mut state = fake.state();
                    state.capabilities = extensions.clone();
                    state.add_folder("Trash", "\\Trash");
                    let neighbour = state.deliver("INBOX", mail("keep"));
                    state.set_flag("INBOX", neighbour, "\\Deleted", true);
                    state.deliver("INBOX", mail("move"));
                    state.cut = Some((step, cut));
                    neighbour
                };
                let case = format!("{extensions:?} {step} {cut:?}");
                let first = connect(&fake)
                    .await
                    .move_message("INBOX", Some(1), 2, "Trash")
                    .await;
                assert!(!matches!(first, Err(Error::Refused)), "{case}");
                // The queue repeats the command after a reconnect.
                fake.state().cut = None;
                if first.is_err() {
                    connect(&fake)
                        .await
                        .move_message("INBOX", Some(1), 2, "Trash")
                        .await
                        .unwrap();
                }
                let mut state = fake.state();
                assert!(!state.uids("Trash").is_empty(), "{case}: message lost");
                let inbox = &state.folder("INBOX").messages;
                assert!(
                    inbox.iter().any(|m| m.uid == neighbour),
                    "{case}: another message was destroyed"
                );
                assert!(
                    inbox
                        .iter()
                        .all(|m| m.uid == neighbour || m.flags.contains("\\Deleted")),
                    "{case}: the source is still visible"
                );
            }
        }
    }
}

#[tokio::test]
async fn an_interrupted_delete_ends_deleted_and_spares_the_neighbour() {
    for extensions in [vec!["IMAP4rev1", "UIDPLUS"], vec!["IMAP4rev1"]] {
        for step in ["SELECT", "UID STORE", "UID EXPUNGE"] {
            for cut in [Cut::Before, Cut::After] {
                let fake = FakeImap::start().await;
                let neighbour = {
                    let mut state = fake.state();
                    state.capabilities = extensions.clone();
                    let neighbour = state.deliver("INBOX", mail("keep"));
                    state.set_flag("INBOX", neighbour, "\\Deleted", true);
                    state.deliver("INBOX", mail("delete"));
                    state.cut = Some((step, cut));
                    neighbour
                };
                let case = format!("{extensions:?} {step} {cut:?}");
                let mut client = connect(&fake).await;
                let first = client.delete_message("INBOX", Some(1), 2).await;
                fake.state().cut = None;
                if first.is_err() {
                    connect(&fake)
                        .await
                        .delete_message("INBOX", Some(1), 2)
                        .await
                        .unwrap();
                }
                let mut state = fake.state();
                let left = &state.folder("INBOX").messages;
                assert!(left.iter().any(|m| m.uid == neighbour), "{case}: neighbour");
                assert!(
                    left.iter()
                        .all(|m| m.uid == neighbour || m.flags.contains("\\Deleted")),
                    "{case}: still visible"
                );
            }
        }
    }
}

#[tokio::test]
async fn an_interrupted_folder_delete_can_be_repeated() {
    for cut in [Cut::Before, Cut::After] {
        let fake = FakeImap::start().await;
        fake.state().add_folder("Bills", "");
        fake.state().add_folder("Taxes", "");
        fake.state().cut = Some(("DELETE", cut));
        assert!(connect(&fake).await.delete_folder("Bills").await.is_err());
        fake.state().cut = None;
        let mut client = connect(&fake).await;
        client.delete_folder("Bills").await.unwrap();
        let left: Vec<_> = client.list().await.unwrap();
        assert_eq!(left.len(), 2, "{cut:?}");
        fake.state().refuse = Some("DELETE");
        assert!(matches!(
            client.delete_folder("Taxes").await,
            Err(Error::Refused)
        ));
    }
}

#[tokio::test]
async fn a_renumbered_folder_stops_a_queued_command() {
    let fake = FakeImap::start().await;
    {
        let mut state = fake.state();
        state.add_folder("Trash", "\\Trash");
        state.deliver("INBOX", mail("someone else"));
        state.folder("INBOX").uid_validity = 2;
    }
    let mut client = connect(&fake).await;
    let moved = client.move_message("INBOX", Some(1), 1, "Trash").await;
    assert!(matches!(moved, Err(Error::Renumbered)));
    let seen = ["\\Seen".to_owned()];
    let marked = client.change_flags("INBOX", Some(1), 1, &seen, &[]).await;
    assert!(matches!(marked, Err(Error::Renumbered)));
    assert_eq!(fake.state().uids("INBOX"), [1]);
}

#[tokio::test]
async fn changes_flags_folders_and_uploads() {
    let fake = FakeImap::start().await;
    let uid = fake.state().deliver("INBOX", mail("one"));
    let mut client = connect(&fake).await;
    let flag = |name: &str| vec![name.to_owned()];
    client
        .change_flags("INBOX", None, uid, &flag("\\Seen"), &[])
        .await
        .unwrap();
    assert!(
        fake.state().folder("INBOX").messages[0]
            .flags
            .contains("\\Seen")
    );
    client
        .change_flags("INBOX", None, uid, &[], &flag("\\Seen"))
        .await
        .unwrap();
    assert!(fake.state().folder("INBOX").messages[0].flags.is_empty());

    client.create_folder("Рахунки").await.unwrap();
    client.rename_folder("Рахунки", "Bills").await.unwrap();
    client
        .append("Bills", "(\\Seen)", mail("sent").as_bytes())
        .await
        .unwrap();
    assert_eq!(fake.state().uids("Bills"), [1]);
    client.delete_folder("Bills").await.unwrap();
    assert_eq!(client.list().await.unwrap().len(), 1);

    fake.state().refuse = Some("CREATE");
    assert!(matches!(
        client.create_folder("Bills").await,
        Err(Error::Refused)
    ));
    assert!(
        client.list().await.is_ok(),
        "a refusal keeps the connection"
    );
}

#[tokio::test]
async fn idle_wakes_on_activity_and_the_connection_stays_usable() {
    let fake = FakeImap::start().await;
    let mut client = connect(&fake).await;
    assert!(client.supports_idle());
    client.examine("INBOX").await.unwrap();
    let (client, wake) = client.idle(Duration::from_millis(50)).await.unwrap();
    assert_eq!(wake, Wake::Quiet);

    let waiting = tokio::spawn(client.idle(Duration::from_secs(20)));
    while fake.state().log.iter().filter(|c| *c == "IDLE").count() < 2 {
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    fake.state().deliver("INBOX", mail("new"));
    // Repeated, because the server may not be listening for the first announcement yet.
    let announcer = async {
        loop {
            fake.announce();
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    };
    let (mut client, wake) = tokio::select! {
        result = waiting => result.unwrap().unwrap(),
        () = announcer => unreachable!(),
    };
    assert_eq!(wake, Wake::Activity);
    assert_eq!(client.uids().await.unwrap(), [1]);
}
