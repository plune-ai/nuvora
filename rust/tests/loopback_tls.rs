#![cfg(feature = "loopback-tls")]
use nuvora_core::imap_tls::open_verified_loopback;
use rustls::{
    RootCertStore, ServerConfig, ServerConnection, StreamOwned,
    pki_types::{PrivatePkcs8KeyDer, ServerName},
};
use std::{
    io::{Read, Write},
    net::{Ipv4Addr, TcpListener},
    sync::Arc,
    time::Duration,
};

#[test]
fn only_verified_peer_receives_synthetic_login() {
    let fixture = rcgen::generate_simple_self_signed(vec!["imap.fixture.test".into()]).unwrap();
    let certificate = fixture.cert.der().clone();
    let key = PrivatePkcs8KeyDer::from(fixture.signing_key.serialize_der()).into();
    let server = Arc::new(
        ServerConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_no_client_auth()
            .with_single_cert(vec![certificate.clone()], key)
            .unwrap(),
    );
    for (peer, trusted, success) in [
        ("imap.fixture.test", true, true),
        ("wrong.fixture.test", true, false),
        ("imap.fixture.test", false, false),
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
            let mut stream = StreamOwned::new(ServerConnection::new(server).unwrap(), socket);
            let mut received = vec![0; b"A1 LOGIN synthetic fixture-only\r\n".len()];
            if stream.read_exact(&mut received).is_err() {
                return Vec::new();
            }
            stream.write_all(b"OK").unwrap();
            stream.flush().unwrap();
            received
        });
        let mut roots = RootCertStore::empty();
        if trusted {
            roots.add(certificate.clone()).unwrap();
        }
        let stream = open_verified_loopback(address, ServerName::try_from(peer).unwrap(), roots);
        assert_eq!(stream.is_ok(), success, "peer={peer}, trusted={trusted}");
        if let Ok(mut stream) = stream {
            stream
                .write_all(b"A1 LOGIN synthetic fixture-only\r\n")
                .unwrap();
            stream.flush().unwrap();
            let mut ack = [0; 2];
            stream.read_exact(&mut ack).unwrap();
            assert_eq!(&ack, b"OK");
        }
        assert_eq!(
            worker.join().unwrap(),
            if success {
                b"A1 LOGIN synthetic fixture-only\r\n".to_vec()
            } else {
                vec![]
            }
        );
    }
}
