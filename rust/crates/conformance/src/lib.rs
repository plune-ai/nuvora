//! Mail servers for tests. They listen on loopback with a certificate made for the test, speak
//! enough of the protocol for the clients in this workspace, and can cut the connection right
//! before or right after a chosen command takes effect. That is how the tests reach the worst
//! interruption of every operation that could lose or duplicate mail.

mod ai;
mod imap;
mod pop3;
mod smtp;

pub use ai::{AiState, FakeAi, events, whole};
pub use imap::{FakeFolder, FakeImap, FakeMessage, ImapState};
pub use pop3::{FakePop3, Pop3State};
pub use smtp::{FakeSmtp, SmtpState};

use nuvora_net::Tls;
use rustls::{RootCertStore, ServerConfig, pki_types::PrivatePkcs8KeyDer};
use std::sync::Arc;
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::TcpStream,
};
use tokio_rustls::{TlsAcceptor, server::TlsStream};

pub const HOST: &str = "localhost";

/// Where a connection is cut, relative to the effect of a command.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Cut {
    /// The command never takes effect.
    Before,
    /// The command takes effect and the reply is lost.
    After,
}

struct Identity {
    acceptor: TlsAcceptor,
    client: Tls,
}

fn identity() -> Identity {
    let made = rcgen::generate_simple_self_signed(vec![HOST.to_owned()]).expect("certificate");
    let certificate = made.cert.der().clone();
    let key = PrivatePkcs8KeyDer::from(made.signing_key.serialize_der()).into();
    let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
    let server = ServerConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .expect("protocol versions")
        .with_no_client_auth()
        .with_single_cert(vec![certificate.clone()], key)
        .expect("server certificate");
    let mut roots = RootCertStore::empty();
    roots.add(certificate).expect("root certificate");
    Identity {
        acceptor: TlsAcceptor::from(Arc::new(server)),
        client: Tls::with_roots(roots).expect("client configuration"),
    }
}

struct Wire(BufReader<TlsStream<TcpStream>>);

impl Wire {
    async fn line(&mut self) -> Option<String> {
        let mut line = Vec::new();
        match self.0.read_until(b'\n', &mut line).await {
            Ok(0) | Err(_) => None,
            Ok(_) => Some(String::from_utf8_lossy(&line).trim_end().to_owned()),
        }
    }

    async fn bytes(&mut self, len: usize) -> Option<Vec<u8>> {
        let mut bytes = vec![0; len];
        self.0.read_exact(&mut bytes).await.ok()?;
        Some(bytes)
    }

    async fn send(&mut self, bytes: impl AsRef<[u8]>) -> Option<()> {
        self.0.write_all(bytes.as_ref()).await.ok()?;
        self.0.flush().await.ok()
    }
}
