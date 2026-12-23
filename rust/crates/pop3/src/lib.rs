//! POP3 client (RFC 1939) for reading a mailbox. One value is one signed-in session, and most
//! servers allow only one at a time.
//!
//! There is no way to delete mail here: POP3 has no trash, so the server copy always stays.
//! Errors never contain credentials or server text. After any error except [`Error::Refused`]
//! the connection is in an unknown state and must be dropped.

use base64::{Engine, engine::general_purpose::STANDARD};
use nuvora_core::{Credentials, ServerConfig};
use nuvora_net::{StartTls, Tls, TlsStream};
use std::{fmt, io, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    time::timeout,
};

/// How long the server may stay silent.
const SILENCE: Duration = Duration::from_secs(60);
const MAX_STATUS: usize = 8 * 1024;
/// A listing or a message. Above the size the MIME parser accepts, so that one decides.
const MAX_DATA: usize = 80 * 1024 * 1024;

#[derive(Debug)]
pub enum Error {
    /// Connecting, TLS or the connection itself failed. Trying again later can help.
    Network(io::ErrorKind),
    /// The server rejected the sign-in. Trying again with the same secret cannot help.
    Auth,
    /// Another session holds the mailbox, or the server asks to come back later.
    Busy,
    /// The server understood the command and said no.
    Refused,
    /// The server sent something this client cannot read.
    Protocol,
    /// The response is larger than the client accepts.
    TooLarge,
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Network(kind) => write!(f, "connection to the mail server failed: {kind}"),
            Self::Auth => f.write_str("the mail server rejected the sign-in"),
            Self::Busy => f.write_str("the mailbox is in use, the mail server asks to wait"),
            Self::Refused => f.write_str("the mail server refused the command"),
            Self::Protocol => f.write_str("the mail server sent an unreadable response"),
            Self::TooLarge => f.write_str("the message is too large to open"),
        }
    }
}

impl std::error::Error for Error {}

impl From<io::Error> for Error {
    fn from(error: io::Error) -> Self {
        Self::Network(error.kind())
    }
}

pub type Result<T> = std::result::Result<T, Error>;

pub struct Pop3Client(BufReader<TlsStream>);

impl Pop3Client {
    pub async fn connect(
        tls: &Tls,
        server: &ServerConfig,
        credentials: &Credentials,
    ) -> Result<Self> {
        let mut client = if server.implicit_tls {
            let stream = tls.connect(&server.host, server.port).await?;
            let mut client = Self(BufReader::new(stream));
            let greeting = client.line(MAX_STATUS).await?;
            if !is_ok(&greeting) {
                return Err(refusal(&greeting, Error::Refused));
            }
            client
        } else {
            let stream = tls
                .connect_starttls(&server.host, server.port, StartTls::Pop3)
                .await?;
            Self(BufReader::new(stream))
        };
        let reply = match credentials {
            Credentials::Password { user, password } => {
                let reply = client.command(&format!("USER {user}")).await?;
                if is_ok(&reply) {
                    client.command(&format!("PASS {password}")).await?
                } else {
                    reply
                }
            }
            Credentials::XOAuth2 { user, access_token } => {
                // The token goes on a line of its own: RFC 5034 limits the length of the first.
                let mut reply = client.command("AUTH XOAUTH2").await?;
                if reply.starts_with(b"+") && !is_ok(&reply) {
                    let token = format!("user={user}\x01auth=Bearer {access_token}\x01\x01");
                    reply = client.command(&STANDARD.encode(token)).await?;
                }
                if reply.starts_with(b"+") && !is_ok(&reply) {
                    // The challenge carries the error; an empty answer asks for the final reply.
                    reply = client.command("").await?;
                }
                reply
            }
        };
        if is_ok(&reply) {
            Ok(client)
        } else {
            Err(refusal(&reply, Error::Auth))
        }
    }

    /// The number of every message in this session with its permanent name, oldest first.
    pub async fn names(&mut self) -> Result<Vec<(u32, String)>> {
        self.listing("UIDL").await
    }

    /// The number of every message in this session with its size in bytes.
    pub async fn sizes(&mut self) -> Result<Vec<(u32, usize)>> {
        self.listing("LIST").await
    }

    /// The whole message.
    pub async fn message(&mut self, number: u32) -> Result<Vec<u8>> {
        self.data(&format!("RETR {number}")).await
    }

    /// Only the header of a message.
    pub async fn header(&mut self, number: u32) -> Result<Vec<u8>> {
        self.data(&format!("TOP {number} 0")).await
    }

    /// End the session, so the server frees the mailbox for the next one.
    pub async fn quit(mut self) {
        let _ = timeout(Duration::from_secs(5), self.command("QUIT")).await;
    }

    async fn listing<T: std::str::FromStr>(&mut self, command: &str) -> Result<Vec<(u32, T)>> {
        let data = self.data(command).await?;
        String::from_utf8_lossy(&data)
            .lines()
            .map(|line| {
                let mut words = line.split_whitespace();
                let number = words.next()?.parse().ok()?;
                Some((number, words.next()?.parse().ok()?))
            })
            .collect::<Option<_>>()
            // Skipping a line would silently hide a message.
            .ok_or(Error::Protocol)
    }

    async fn command(&mut self, text: &str) -> Result<Vec<u8>> {
        // A line break in a password would start a command of its own.
        if text.contains(['\r', '\n', '\0']) {
            return Err(Error::Auth);
        }
        let write = async {
            self.0.write_all(format!("{text}\r\n").as_bytes()).await?;
            self.0.flush().await
        };
        within(write).await?;
        self.line(MAX_STATUS).await
    }

    /// A multi-line response. A connection that ends before the closing dot is an error: half
    /// a message must never pass for a whole one.
    async fn data(&mut self, command: &str) -> Result<Vec<u8>> {
        let status = self.command(command).await?;
        if !is_ok(&status) {
            return Err(refusal(&status, Error::Refused));
        }
        let mut data = Vec::new();
        loop {
            let line = self.line(MAX_DATA - data.len()).await?;
            if line == b"." {
                return Ok(data);
            }
            data.extend_from_slice(line.strip_prefix(b".").unwrap_or(&line));
            data.extend_from_slice(b"\r\n");
            if data.len() >= MAX_DATA {
                return Err(Error::TooLarge);
            }
        }
    }

    /// One line without its line break.
    async fn line(&mut self, limit: usize) -> Result<Vec<u8>> {
        let mut line = Vec::new();
        loop {
            let chunk = within(self.0.fill_buf()).await?;
            if chunk.is_empty() {
                return Err(Error::Network(io::ErrorKind::UnexpectedEof));
            }
            let end = chunk.iter().position(|byte| *byte == b'\n');
            let taken = end.map_or(chunk.len(), |at| at + 1);
            line.extend_from_slice(&chunk[..taken]);
            self.0.consume(taken);
            if line.len() > limit.max(3) {
                return Err(Error::TooLarge);
            }
            if end.is_some() {
                line.pop();
                if line.last() == Some(&b'\r') {
                    line.pop();
                }
                return Ok(line);
            }
        }
    }
}

async fn within<T>(work: impl Future<Output = io::Result<T>>) -> Result<T> {
    match timeout(SILENCE, work).await {
        Ok(result) => Ok(result?),
        Err(_) => Err(Error::Network(io::ErrorKind::TimedOut)),
    }
}

fn is_ok(reply: &[u8]) -> bool {
    reply.starts_with(b"+OK")
}

/// Response codes (RFC 2449, RFC 3206) tell a busy mailbox from a wrong password.
fn refusal(reply: &[u8], otherwise: Error) -> Error {
    let reply = String::from_utf8_lossy(reply).to_ascii_uppercase();
    if !reply.starts_with("-ERR") {
        return Error::Protocol;
    }
    let later = ["[IN-USE]", "[LOGIN-DELAY", "[SYS/TEMP]"];
    if later.iter().any(|code| reply.contains(code)) {
        Error::Busy
    } else {
        otherwise
    }
}
