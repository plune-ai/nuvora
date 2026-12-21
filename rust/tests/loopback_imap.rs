#![cfg(feature = "demo")]
use nuvora_core::MailStore;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::time::Duration;

fn receive(
    store: &mut MailStore,
    port: u16,
    account: i64,
    folder: i64,
    cursor: u32,
    old_validity: u32,
) -> Result<u32, Box<dyn std::error::Error>> {
    let stream =
        TcpStream::connect_timeout(&(Ipv4Addr::LOCALHOST, port).into(), Duration::from_secs(3))?;
    stream.set_read_timeout(Some(Duration::from_secs(3)))?;
    stream.set_write_timeout(Some(Duration::from_secs(3)))?;
    receive_stream(store, stream, account, folder, cursor, old_validity)
}

fn receive_stream(
    store: &mut MailStore,
    stream: impl Read + Write,
    account: i64,
    folder: i64,
    cursor: u32,
    old_validity: u32,
) -> Result<u32, Box<dyn std::error::Error>> {
    let mut client = imap::Client::new(stream);
    client.read_greeting()?;
    let mut session = client
        .login(format!("synthetic-{account}"), "fixture-only")
        .map_err(|(e, _)| e)?;
    let folder_info = session.examine("INBOX")?;
    let validity = folder_info.uid_validity.ok_or("no UIDVALIDITY")?;
    let reset = validity != old_validity;
    let floor = if reset { 0 } else { cursor };
    let Some(start) = floor.checked_add(1) else {
        return Err("UID cursor exhausted".into());
    };
    let mut expected = session.uid_search(format!("UID {start}:*"))?;
    expected.retain(|uid| *uid > floor);
    if reset && expected.len() != folder_info.exists as usize {
        return Err("incomplete epoch listing".into());
    }
    if expected.len() > 1000 {
        return Err("fixture page too large".into());
    }
    let mut decoded = Vec::new();
    if !expected.is_empty() {
        let uids = expected
            .iter()
            .map(u32::to_string)
            .collect::<Vec<_>>()
            .join(",");
        #[cfg(feature = "mime")]
        let messages = session.uid_fetch(uids, "(UID FLAGS RFC822.SIZE BODY.PEEK[]<0.262145>)")?;
        #[cfg(not(feature = "mime"))]
        let messages = session.uid_fetch(uids, "(UID FLAGS BODY.PEEK[HEADER])")?;
        for message in messages.iter() {
            let uid = message.uid.ok_or("missing UID")?;
            if !expected.remove(&uid) {
                return Err("unexpected or duplicate UID".into());
            }
            #[cfg(feature = "mime")]
            let (subject, body) = {
                let bytes = message.body().ok_or("missing body")?;
                if message.size != u32::try_from(bytes.len()).ok() {
                    return Err("short or oversized literal".into());
                }
                let parsed = nuvora_core::mime::decode_plain(bytes).ok_or("invalid MIME")?;
                (parsed.subject, Some(parsed.text))
            };
            #[cfg(not(feature = "mime"))]
            let (subject, body) = {
                let headers = std::str::from_utf8(message.header().ok_or("missing header")?)?;
                let subject = headers
                    .lines()
                    .find_map(|line| line.strip_prefix("Subject: "))
                    .ok_or("test subject missing")?;
                (subject.to_string(), None)
            };
            decoded.push((
                uid,
                subject,
                message.flags().contains(&imap::types::Flag::Seen),
                message.flags().contains(&imap::types::Flag::Flagged),
                body,
            ));
        }
        if !expected.is_empty() {
            return Err("incomplete UID listing".into());
        }
    }
    if reset {
        return Ok(store.rebuild_uid_epoch(
            account,
            folder,
            (old_validity, cursor),
            nuvora_core::uid_sync::CompleteEpoch {
                validity,
                expected_messages: folder_info.exists as usize,
                rows: &decoded,
            },
        )?);
    }
    Ok(store.apply_uid_page(account, folder, validity, cursor, &decoded)?)
}

fn fixture(
    subject: &'static str,
    uid: u32,
    incomplete: bool,
    validity: u32,
) -> (u16, std::thread::JoinHandle<()>) {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let port = listener.local_addr().unwrap().port();
    let worker = std::thread::spawn(move || {
        let (stream, _) = listener.accept().unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        serve(stream, subject, uid, incomplete, validity);
    });
    (port, worker)
}

fn serve(
    mut stream: impl Read + Write,
    subject: &str,
    uid: u32,
    incomplete: bool,
    validity: u32,
) -> usize {
    if stream
        .write_all(b"* OK disposable test server\r\n")
        .is_err()
    {
        return 0;
    }
    let mut reader = BufReader::new(stream);
    let mut logins = 0;
    let mut line = String::new();
    while reader.read_line(&mut line).unwrap_or(0) != 0 {
        let (tag, command) = line.trim_end().split_once(' ').unwrap();
        if command.starts_with("LOGIN ") {
            logins += 1;
            write!(reader.get_mut(), "{tag} OK logged in\r\n").unwrap();
        } else if command.starts_with("EXAMINE ") {
            write!(
                    reader.get_mut(),
                    "* 1 EXISTS\r\n* OK [UIDVALIDITY {validity}] epoch\r\n{tag} OK [READ-ONLY] examined\r\n"
                )
                .unwrap();
        } else if command.starts_with("UID SEARCH ") {
            write!(reader.get_mut(), "* SEARCH {uid}\r\n{tag} OK search\r\n").unwrap();
        } else if command.starts_with("UID FETCH ")
            && (command.ends_with("(UID FLAGS BODY.PEEK[HEADER])")
                || command.ends_with("(UID FLAGS RFC822.SIZE BODY.PEEK[]<0.262145>)"))
        {
            if !incomplete {
                let body_query = command.contains("BODY.PEEK[]");
                let header = if body_query {
                    format!(
                        "Subject: {subject}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\nCaf=C3=A9 body"
                    )
                } else {
                    format!("Subject: {subject}\r\n\r\n")
                };
                let section = if body_query {
                    format!("RFC822.SIZE {} BODY[]<0>", header.len())
                } else {
                    "BODY[HEADER]".to_string()
                };
                write!(
                        reader.get_mut(),
                        "* 1 FETCH (UID {uid} FLAGS (\\Seen \\Flagged) {section} {{{}}}\r\n{header})\r\n",
                        header.len()
                    )
                    .unwrap();
            }
            write!(reader.get_mut(), "{tag} OK fetch\r\n").unwrap();
        } else {
            panic!("unexpected fixture command");
        }
        line.clear();
    }

    logins
}
#[test]
fn sync_isolated_loopback_mailboxes_without_replays() {
    let dir = std::env::temp_dir().join(format!(
        "nuvora-imap-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    std::fs::create_dir(&dir).unwrap();
    let path = dir.join("fixture.sqlite");
    let mut store = nuvora_core::demo::open_synthetic_profile(&path).unwrap();
    // The writable profile seeds distinct empty accounts using the same onboarding path.
    for email in ["alpha@example.test", "beta@example.test"] {
        use nuvora_core::onboarding::*;
        let server = || RehearsalServer {
            host: "127.0.0.1".into(),
            port: 1143,
            secure: false,
        };
        store
            .add_rehearsal_account(&RehearsalAccount {
                email: email.into(),
                display_name: None,
                imap: server(),
                smtp: server(),
            })
            .unwrap();
    }
    let inbox = |account| {
        store
            .list_folders(account)
            .unwrap()
            .into_iter()
            .find(|f| f.name == "INBOX")
            .unwrap()
            .id
    };
    let (a, b) = (inbox(3), inbox(4));
    for (account, folder, subject) in [(3, a, "Alpha"), (4, b, "Beta")] {
        let (port, worker) = fixture(subject, 7, false, 77);
        assert_eq!(
            receive(&mut store, port, account, folder, 0, 77).unwrap(),
            7
        );
        worker.join().unwrap();
    }
    let (port, worker) = fixture("Old UID", 7, false, 77);
    assert_eq!(receive(&mut store, port, 3, a, 7, 77).unwrap(), 7);
    worker.join().unwrap();
    let (port, worker) = fixture("Missing fetch", 8, true, 77);
    assert!(receive(&mut store, port, 3, a, 7, 77).is_err());
    worker.join().unwrap();
    assert_eq!(
        store.list_folder(a).unwrap()[0].subject.as_deref(),
        Some("Alpha")
    );
    assert_eq!(
        store.list_folder(b).unwrap()[0].subject.as_deref(),
        Some("Beta")
    );
    assert_eq!(store.list_folder(a).unwrap().len(), 1);
    let (port, worker) = fixture("Retry", 8, false, 77);
    assert_eq!(receive(&mut store, port, 3, a, 7, 77).unwrap(), 8);
    worker.join().unwrap();
    let draft = nuvora_core::drafts::DraftContent {
        to: vec![],
        cc: vec![],
        bcc: vec![],
        subject: "Local draft".into(),
        body_text: "Keep".into(),
        body_html: None,
    };
    let id = store.save_local_draft(3, None, &draft, 1).unwrap().unwrap();
    let (port, worker) = fixture("Missing replacement", 7, true, 78);
    assert!(receive(&mut store, port, 3, a, 8, 77).is_err());
    worker.join().unwrap();
    assert_eq!(store.list_folder(a).unwrap().len(), 2);
    let (port, worker) = fixture("New epoch", 7, false, 78);
    assert_eq!(receive(&mut store, port, 3, a, 8, 77).unwrap(), 7);
    worker.join().unwrap();
    let rows = store.list_folder(a).unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].subject.as_deref(), Some("New epoch"));
    assert!(rows[0].seen && rows[0].flagged);
    assert_eq!(
        store.list_folder(b).unwrap()[0].subject.as_deref(),
        Some("Beta")
    );
    assert_eq!(
        store.read_local_draft(3, id).unwrap().unwrap().content,
        draft
    );
    drop(store);
    std::fs::remove_file(path).unwrap();
    std::fs::remove_dir(dir).unwrap();
}

#[cfg(feature = "loopback-tls")]
#[test]
fn read_only_sync_over_verified_tls() {
    use nuvora_core::{
        demo::open_synthetic_profile, imap_tls::open_verified_loopback, onboarding::*,
    };
    use rustls::{
        RootCertStore, ServerConfig, ServerConnection, StreamOwned,
        pki_types::{PrivatePkcs8KeyDer, ServerName},
    };
    use std::sync::Arc;
    let dir = std::env::temp_dir().join(format!(
        "nuvora-tls-sync-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    std::fs::create_dir(&dir).unwrap();
    let file = dir.join("fixture.sqlite");
    let mut store = open_synthetic_profile(&file).unwrap();
    let endpoint = || RehearsalServer {
        host: "127.0.0.1".into(),
        port: 1993,
        secure: true,
    };
    let account = store
        .add_rehearsal_account(&RehearsalAccount {
            email: "tls@example.test".into(),
            display_name: None,
            imap: endpoint(),
            smtp: endpoint(),
        })
        .unwrap();
    let folder = store
        .list_folders(account)
        .unwrap()
        .into_iter()
        .find(|f| f.name == "INBOX")
        .unwrap()
        .id;
    let issued = rcgen::generate_simple_self_signed(vec!["imap.fixture.test".into()]).unwrap();
    let cert = issued.cert.der().clone();
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let server = Arc::new(
        ServerConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_no_client_auth()
            .with_single_cert(
                vec![cert.clone()],
                PrivatePkcs8KeyDer::from(issued.signing_key.serialize_der()).into(),
            )
            .unwrap(),
    );
    let mut cursor = 0;
    for (name, trusted, accepted) in [
        ("imap.fixture.test", true, true),
        ("wrong.fixture.test", true, false),
        ("imap.fixture.test", false, false),
        ("imap.fixture.test", true, true),
    ] {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let address = listener.local_addr().unwrap();
        let server = server.clone();
        let worker = std::thread::spawn(move || {
            let (socket, _) = listener.accept().unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            socket
                .set_write_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            serve(
                StreamOwned::new(ServerConnection::new(server).unwrap(), socket),
                "TLS test header",
                7,
                false,
                77,
            )
        });
        let mut roots = RootCertStore::empty();
        if trusted {
            roots.add(cert.clone()).unwrap();
        }
        let outcome = open_verified_loopback(address, ServerName::try_from(name).unwrap(), roots)
            .map_err(|e| -> Box<dyn std::error::Error> { Box::new(e) })
            .and_then(|stream| receive_stream(&mut store, stream, account, folder, cursor, 77));
        assert_eq!(outcome.is_ok(), accepted);
        if let Ok(committed) = outcome {
            cursor = committed;
        }
        assert_eq!(worker.join().unwrap(), usize::from(accepted));
    }
    drop(store);
    let store = open_synthetic_profile(&file).unwrap();
    let messages = store.list_folder(folder).unwrap();
    assert_eq!(messages.len(), 1);
    assert_eq!(messages[0].subject.as_deref(), Some("TLS test header"));
    assert!(messages[0].seen && messages[0].flagged);
    #[cfg(feature = "mime")]
    assert_eq!(
        store
            .read_plain_message(account, messages[0].id)
            .unwrap()
            .unwrap()
            .body_text
            .as_deref(),
        Some("Café body")
    );
    drop(store);
    std::fs::remove_file(file).unwrap();
    std::fs::remove_dir(dir).unwrap();
}
