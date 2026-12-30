//! What a send reports for every way it can end, against a server on a real TLS socket.

use nuvora_conformance::{Cut, FakeSmtp};
use nuvora_core::{Address, ComposedAttachment, ComposedMessage, Credentials};
use nuvora_smtp::{ComposeError, Delivery, Outgoing, compose, send};

fn sender() -> Address {
    Address {
        name: Some("Олена".into()),
        address: "me@example.test".into(),
    }
}

fn password() -> Credentials {
    Credentials::Password {
        user: "me@example.test".into(),
        password: "correct horse".into(),
    }
}

fn draft() -> ComposedMessage {
    ComposedMessage {
        to: vec!["Ann <ann@example.test>".into()],
        bcc: vec!["boss@example.test".into()],
        subject: "Звіт".into(),
        text: Some("Рядок\r\n.dot first".into()),
        message_id: Some("<fixed@example.test>".into()),
        ..ComposedMessage::default()
    }
}

async fn built() -> Outgoing {
    compose(&sender(), &draft()).await.unwrap()
}

#[tokio::test]
async fn delivers_the_message_and_keeps_bcc_out_of_it() {
    let fake = FakeSmtp::start().await;
    let result = send(&fake.tls, &fake.server, &password(), &built().await).await;
    assert_eq!(result, Delivery::Accepted);
    let state = fake.state();
    let mail = &state.accepted[0];
    assert_eq!(mail.from, "me@example.test");
    assert_eq!(mail.to, ["ann@example.test", "boss@example.test"]);
    let raw = String::from_utf8_lossy(&mail.data);
    assert!(!raw.to_lowercase().contains("boss"), "{raw}");
    let parsed = nuvora_mime::parse_message(&mail.data).unwrap();
    assert_eq!(parsed.headers.subject.as_deref(), Some("Звіт"));
    assert_eq!(parsed.headers.from[0].name.as_deref(), Some("Олена"));
    assert_eq!(
        parsed.headers.message_id.as_deref(),
        Some("<fixed@example.test>")
    );
    let text = parsed.text.unwrap();
    assert!(
        text.contains("Рядок") && text.contains("\n.dot first"),
        "{text}"
    );
}

#[tokio::test]
async fn an_interruption_before_the_content_is_safe_to_retry_and_after_it_is_unknown() {
    for step in ["EHLO", "AUTH", "MAIL", "RCPT", "DATA", "."] {
        for cut in [Cut::Before, Cut::After] {
            let fake = FakeSmtp::start().await;
            fake.state().cut = Some((step, cut));
            let result = send(&fake.tls, &fake.server, &password(), &built().await).await;
            let accepted = fake.state().accepted.len();
            let case = format!("{step} {cut:?}: {result:?}");
            if step == "." {
                assert_eq!(result, Delivery::Unknown, "{case}");
            } else {
                assert!(matches!(result, Delivery::Retry(_)), "{case}");
                assert_eq!(accepted, 0, "{case}: a retry would duplicate the message");
            }
        }
    }
}

#[tokio::test]
async fn replies_decide_between_retry_rejection_and_sign_in() {
    type Expected = fn(&Delivery) -> bool;
    let retry: Expected = |result| matches!(result, Delivery::Retry(_));
    let rejected: Expected = |result| matches!(result, Delivery::Rejected(_));
    let auth: Expected = |result| *result == Delivery::AuthFailed;
    for (step, reply, expected) in [
        ("RCPT", "451 greylisted, try later", retry),
        ("RCPT TO:<boss", "550 no such user", rejected),
        ("DATA", "452 out of space", retry),
        (".", "451 try later", retry),
        (".", "554 looks like spam", rejected),
        ("AUTH", "535 wrong password", auth),
        ("AUTH", "454 try later", retry),
    ] {
        let fake = FakeSmtp::start().await;
        fake.state().reply = Some((step, reply));
        let result = send(&fake.tls, &fake.server, &password(), &built().await).await;
        assert!(expected(&result), "{step} {reply}: {result:?}");
        assert!(fake.state().accepted.is_empty(), "{step} {reply}");
    }
}

#[tokio::test]
async fn signs_in_with_a_token_and_never_reports_the_secret() {
    let fake = FakeSmtp::start().await;
    let token = Credentials::XOAuth2 {
        user: "me@example.test".into(),
        access_token: "secret-token".into(),
    };
    let result = send(&fake.tls, &fake.server, &token, &built().await).await;
    assert_eq!(result, Delivery::Accepted);
    assert!(fake.state().sign_ins[0].starts_with("XOAUTH2 "));
    fake.state().reply = Some(("AUTH", "535 secret-token is wrong"));
    let result = send(&fake.tls, &fake.server, &token, &built().await).await;
    assert!(!format!("{result:?}").contains("secret-token"));
}

#[tokio::test]
async fn builds_rich_mail_with_files_and_refuses_bad_input() {
    let file = std::env::temp_dir().join(format!("nuvora-compose-{}.txt", std::process::id()));
    std::fs::write(&file, b"file body").unwrap();
    let mut rich = draft();
    rich.html = Some("<p>Hi</p><img src=\"cid:logo\">".into());
    rich.in_reply_to = Some("<a@x>\r\nBcc: victim@example.test".into());
    rich.attachments = vec![
        ComposedAttachment {
            filename: "logo.png".into(),
            content: Some("png".into()),
            content_type: Some("image/png".into()),
            cid: Some("logo".into()),
            ..ComposedAttachment::default()
        },
        ComposedAttachment {
            filename: "звіт.txt".into(),
            path: Some(file.to_string_lossy().into_owned()),
            content_type: Some("text/plain".into()),
            ..ComposedAttachment::default()
        },
    ];
    let raw = compose(&sender(), &rich).await.unwrap().raw;
    std::fs::remove_file(&file).unwrap();
    assert!(!String::from_utf8_lossy(&raw).contains("\r\nBcc:"));
    let parsed = nuvora_mime::parse_message(&raw).unwrap();
    assert!(parsed.html.unwrap().contains("data:image/png;base64,"));
    let names: Vec<_> = parsed
        .attachments
        .iter()
        .filter(|part| !part.embedded)
        .map(|part| (part.filename.as_deref(), part.content.as_slice()))
        .collect();
    assert_eq!(names, [(Some("звіт.txt"), &b"file body"[..])]);

    assert_eq!(
        compose(&sender(), &rich).await.unwrap_err(),
        ComposeError::MissingFile("звіт.txt".into())
    );
    let mut wrong = draft();
    wrong.to = vec!["not an address".into()];
    assert_eq!(
        compose(&sender(), &wrong).await.unwrap_err(),
        ComposeError::InvalidAddress("not an address".into())
    );
    let empty = ComposedMessage::default();
    assert_eq!(
        compose(&sender(), &empty).await.unwrap_err(),
        ComposeError::NoRecipients
    );
}

#[tokio::test]
async fn an_attached_file_arrives_as_it_is_and_with_its_type() {
    let folder = std::env::temp_dir().join(format!("nuvora-files-{}", std::process::id()));
    std::fs::create_dir_all(&folder).unwrap();
    // A line break of Linux may not stand alone in a message.
    let text = b"one\ntwo\n.\nthree\r\n";
    let mut message = draft();
    for name in ["table.CSV", "notes", "photo.png", "letter.eml"] {
        let path = folder.join(name);
        std::fs::write(&path, text).unwrap();
        message.attachments.push(ComposedAttachment {
            filename: name.into(),
            path: Some(path.to_string_lossy().into_owned()),
            ..ComposedAttachment::default()
        });
    }
    let raw = compose(&sender(), &message).await.unwrap().raw;
    std::fs::remove_dir_all(&folder).unwrap();
    let alone = raw
        .windows(2)
        .filter(|pair| pair[1] == b'\n' && pair[0] != b'\r');
    assert_eq!(alone.count(), 0);
    let parsed = nuvora_mime::parse_message(&raw).unwrap();
    assert!(parsed.attachments.iter().all(|part| part.content == text));
    let kinds = parsed
        .attachments
        .iter()
        .map(|part| part.mime_type.as_deref());
    let unknown = Some("application/octet-stream");
    assert_eq!(
        kinds.collect::<Vec<_>>(),
        [
            Some("text/csv;charset=utf-8"),
            unknown,
            Some("image/png"),
            unknown
        ]
    );
}

#[tokio::test]
async fn starttls_sends_nothing_private_before_encryption() {
    let fake = FakeSmtp::starttls("").await;
    let result = send(&fake.tls, &fake.server, &password(), &built().await).await;
    assert_eq!(result, Delivery::Accepted);
    assert_eq!(fake.state().accepted.len(), 1);

    let attacked = FakeSmtp::starttls("250 injected\r\n").await;
    let result = send(&attacked.tls, &attacked.server, &password(), &built().await).await;
    assert!(matches!(result, Delivery::Retry(_)), "{result:?}");
    assert!(attacked.state().sign_ins.is_empty());

    // A TLS-only server never offers the plaintext prologue, so nothing is sent to it.
    let mut wrong = FakeSmtp::start().await;
    wrong.server.implicit_tls = false;
    let result = send(&wrong.tls, &wrong.server, &password(), &built().await).await;
    assert!(matches!(result, Delivery::Retry(_)), "{result:?}");
    assert!(wrong.state().sign_ins.is_empty());
}
