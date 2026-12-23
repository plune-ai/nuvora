//! The client against a real socket with real TLS and a scripted server.

use nuvora_conformance::{Cut, FakePop3};
use nuvora_core::Credentials;
use nuvora_pop3::{Error, Pop3Client};

fn password(text: &str) -> Credentials {
    Credentials::Password {
        user: "me@example.test".into(),
        password: text.into(),
    }
}

async fn connect(fake: &FakePop3) -> Pop3Client {
    Pop3Client::connect(&fake.tls, &fake.server, &password("correct horse"))
        .await
        .unwrap()
}

#[tokio::test]
async fn signs_in_and_tells_a_wrong_secret_from_a_busy_mailbox() {
    let fake = FakePop3::start().await;
    connect(&fake).await.quit().await;
    let token = |text: &str| Credentials::XOAuth2 {
        user: "me@example.test".into(),
        access_token: text.into(),
    };
    let sign_in = async |credentials| {
        Pop3Client::connect(&fake.tls, &fake.server, &credentials)
            .await
            .map(|_| ())
    };
    assert!(sign_in(token("good-token")).await.is_ok());
    for wrong in [password("nope"), token("expired")] {
        assert!(matches!(sign_in(wrong).await, Err(Error::Auth)));
    }
    for code in [
        "-ERR [IN-USE] locked",
        "-ERR [LOGIN-DELAY 60] wait",
        "-ERR [SYS/TEMP] later",
    ] {
        fake.state().reply = Some(("PASS", code));
        let result = sign_in(password("correct horse")).await;
        assert!(matches!(result, Err(Error::Busy)), "{code}");
    }
}

#[tokio::test]
async fn a_line_break_in_a_password_cannot_add_a_command() {
    let fake = FakePop3::start().await;
    let sneaky = password("correct horse\r\nDELE 1");
    let result = Pop3Client::connect(&fake.tls, &fake.server, &sneaky).await;
    assert!(matches!(result, Err(Error::Auth)));
    assert_eq!(fake.state().log, ["USER me@example.test"]);
}

#[tokio::test]
async fn upgrades_a_plaintext_connection_and_refuses_injected_data() {
    let fake = FakePop3::starttls("").await;
    assert!(connect(&fake).await.names().await.unwrap().is_empty());
    let attacked = FakePop3::starttls("+OK injected\r\n").await;
    let result =
        Pop3Client::connect(&attacked.tls, &attacked.server, &password("correct horse")).await;
    assert!(matches!(result, Err(Error::Network(_))));
    assert!(attacked.state().log.is_empty());
}

#[tokio::test]
async fn reads_exact_bytes_including_lines_that_start_with_a_dot() {
    let fake = FakePop3::start().await;
    let raw = b"Subject: x\r\n\r\n.\r\n..two\r\n\xcf\xf0\xe8\r\nend\r\n";
    fake.state().deliver("first", &raw[..raw.len() - 2]);
    fake.state().deliver("second", "Subject: y\r\n\r\nbody");
    let mut client = connect(&fake).await;
    assert_eq!(
        client.names().await.unwrap(),
        [(1, "first".into()), (2, "second".into())]
    );
    assert_eq!(client.sizes().await.unwrap()[0], (1, raw.len() - 2));
    assert_eq!(client.message(1).await.unwrap(), raw);
    let header = client.header(2).await.unwrap();
    assert!(header.starts_with(b"Subject: y\r\n") && !header.ends_with(b"body\r\n"));
    // A refused command leaves the session usable.
    assert!(matches!(client.message(9).await, Err(Error::Refused)));
    assert_eq!(client.names().await.unwrap().len(), 2);
}

#[tokio::test]
async fn a_cut_or_unreadable_response_is_never_taken_for_a_whole_one() {
    let fake = FakePop3::start().await;
    fake.state()
        .deliver("one", "Subject: x\r\n\r\nline\r\nline\r\nline");
    for command in ["UIDL", "LIST", "RETR", "TOP"] {
        for cut in [Cut::Before, Cut::After] {
            let mut client = connect(&fake).await;
            fake.state().cut = Some((command, cut));
            let result = match command {
                "UIDL" => client.names().await.map(|_| ()),
                "LIST" => client.sizes().await.map(|_| ()),
                "RETR" => client.message(1).await.map(|_| ()),
                _ => client.header(1).await.map(|_| ()),
            };
            assert!(
                matches!(result, Err(Error::Network(_))),
                "{command} {cut:?}"
            );
        }
    }
    let mut client = connect(&fake).await;
    fake.state().messages[0].0 = String::new();
    assert!(matches!(client.names().await, Err(Error::Protocol)));
}
