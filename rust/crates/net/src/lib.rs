//! Verified connections: TLS streams to mail servers and an HTTPS client. There is no way to
//! get a plaintext mail stream here.

use rustls::{ClientConfig, RootCertStore, pki_types::ServerName};
use std::{io, sync::Arc, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    net::TcpStream,
    time::timeout,
};
use tokio_rustls::TlsConnector;

pub type TlsStream = tokio_rustls::client::TlsStream<TcpStream>;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// A pre-TLS greeting is a few short lines; anything longer is hostile.
const MAX_PLAINTEXT_LINE: usize = 1024;
const MAX_PLAINTEXT_LINES: usize = 64;

/// The plaintext prologue that asks a server to upgrade the connection.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum StartTls {
    Imap,
    Smtp,
    Pop3,
}

#[derive(Clone)]
pub struct Tls(Arc<ClientConfig>);

impl Tls {
    /// Trust what the operating system trusts, including certificates a company installs.
    pub fn system() -> io::Result<Self> {
        use rustls_platform_verifier::BuilderVerifierExt;
        let config = builder()?
            .with_platform_verifier()
            .map_err(io::Error::other)?
            .with_no_client_auth();
        Ok(Self(Arc::new(config)))
    }

    /// Trust only the given roots.
    pub fn with_roots(roots: RootCertStore) -> io::Result<Self> {
        let config = builder()?
            .with_root_certificates(roots)
            .with_no_client_auth();
        Ok(Self(Arc::new(config)))
    }

    /// Connect with TLS from the first byte.
    pub async fn connect(&self, host: &str, port: u16) -> io::Result<TlsStream> {
        within(async { self.upgrade(host, tcp(host, port).await?).await }).await
    }

    /// Connect in plaintext, ask for the upgrade and continue only inside TLS. The caller
    /// starts in the state after the greeting, which the upgrade has already consumed.
    pub async fn connect_starttls(
        &self,
        host: &str,
        port: u16,
        protocol: StartTls,
    ) -> io::Result<TlsStream> {
        within(async {
            let stream = request_upgrade(tcp(host, port).await?, protocol).await?;
            self.upgrade(host, stream).await
        })
        .await
    }

    async fn upgrade(&self, host: &str, stream: TcpStream) -> io::Result<TlsStream> {
        let name = ServerName::try_from(host.to_owned())
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "invalid server name"))?;
        TlsConnector::from(self.0.clone())
            .connect(name, stream)
            .await
    }
}

/// A client for web APIs. Redirects are refused: these requests carry codes and tokens.
pub fn http() -> io::Result<reqwest::Client> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent("Nuvora")
        .build()
        .map_err(io::Error::other)
}

fn builder() -> io::Result<rustls::ConfigBuilder<ClientConfig, rustls::WantsVerifier>> {
    ClientConfig::builder_with_provider(Arc::new(rustls::crypto::aws_lc_rs::default_provider()))
        .with_safe_default_protocol_versions()
        .map_err(io::Error::other)
}

async fn within<T>(work: impl Future<Output = io::Result<T>>) -> io::Result<T> {
    timeout(CONNECT_TIMEOUT, work)
        .await
        .map_err(|_| io::Error::from(io::ErrorKind::TimedOut))?
}

async fn tcp(host: &str, port: u16) -> io::Result<TcpStream> {
    let stream = TcpStream::connect((host, port)).await?;
    stream.set_nodelay(true)?;
    Ok(stream)
}

async fn request_upgrade(stream: TcpStream, protocol: StartTls) -> io::Result<TcpStream> {
    let mut stream = BufReader::new(stream);
    match protocol {
        StartTls::Imap => {
            expect(&mut stream, "* OK").await?;
            stream.write_all(b"a0 STARTTLS\r\n").await?;
            expect(&mut stream, "a0 OK").await?;
        }
        StartTls::Smtp => {
            expect(&mut stream, "220 ").await?;
            stream.write_all(b"EHLO localhost\r\n").await?;
            expect(&mut stream, "250 ").await?;
            stream.write_all(b"STARTTLS\r\n").await?;
            expect(&mut stream, "220 ").await?;
        }
        StartTls::Pop3 => {
            expect(&mut stream, "+OK").await?;
            stream.write_all(b"STLS\r\n").await?;
            expect(&mut stream, "+OK").await?;
        }
    }
    // Bytes already buffered here arrived in plaintext after the server agreed to encrypt.
    // An attacker on the path can inject them, so they must never reach the TLS session.
    if !stream.buffer().is_empty() {
        return Err(refused("the server sent data before the TLS handshake"));
    }
    Ok(stream.into_inner())
}

/// Read lines until the reply that decides the step. `250-…` and `* CAPABILITY` lines are
/// informational; any other final reply means the server refused.
async fn expect(stream: &mut BufReader<TcpStream>, wanted: &str) -> io::Result<()> {
    for _ in 0..MAX_PLAINTEXT_LINES {
        let line = read_line(stream).await?;
        if line.starts_with(wanted) {
            return Ok(());
        }
        let informational = line.as_bytes().get(3) == Some(&b'-')
            || (line.starts_with("* ") && !line.starts_with("* BYE") && !wanted.starts_with('*'));
        if !informational {
            break;
        }
    }
    Err(refused("the server refused to start TLS"))
}

async fn read_line(stream: &mut BufReader<TcpStream>) -> io::Result<String> {
    let mut line = Vec::new();
    loop {
        let chunk = stream.fill_buf().await?;
        if chunk.is_empty() {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
        let end = chunk.iter().position(|byte| *byte == b'\n');
        let taken = end.map_or(chunk.len(), |at| at + 1);
        line.extend_from_slice(&chunk[..taken]);
        stream.consume(taken);
        if line.len() > MAX_PLAINTEXT_LINE {
            return Err(refused("the server greeting is too long"));
        }
        if end.is_some() {
            return Ok(String::from_utf8_lossy(&line).trim_end().to_owned());
        }
    }
}

fn refused(message: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message)
}
