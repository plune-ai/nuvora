use crate::{Cut, FakeImap, HOST, Identity, Wire, identity};
use nuvora_core::ServerConfig;
use nuvora_net::Tls;
use std::sync::{Arc, Mutex, MutexGuard};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt, BufReader},
    net::{TcpListener, TcpStream},
};

type Message = (String, Vec<u8>);

#[derive(Default)]
pub struct Pop3State {
    /// The permanent name and the raw bytes of every message, oldest first.
    pub messages: Vec<Message>,
    /// Every command, without passwords and tokens.
    pub log: Vec<String>,
    /// Reply with this line to every command that starts with the given text.
    pub reply: Option<(&'static str, &'static str)>,
    /// Cut the connection once. After a multi-line command half of the content is sent.
    pub cut: Option<(&'static str, Cut)>,
    /// Announce this size for every message instead of the real one.
    pub size: Option<usize>,
}

impl Pop3State {
    pub fn deliver(&mut self, name: &str, raw: impl Into<Vec<u8>>) {
        self.messages.push((name.into(), raw.into()));
    }
}

/// Accepts the password `correct horse` and the token `good-token`.
pub struct FakePop3 {
    pub server: ServerConfig,
    pub tls: Tls,
    state: Arc<Mutex<Pop3State>>,
}

impl FakePop3 {
    pub async fn start() -> Self {
        Self::listen(None, identity()).await
    }

    /// A server that starts in plaintext. `injected` is what an attacker on the path adds
    /// right behind the server's agreement to encrypt.
    pub async fn starttls(injected: &'static str) -> Self {
        Self::listen(Some(injected), identity()).await
    }

    /// A server with the same certificate as `imap`.
    pub async fn beside(imap: &FakeImap) -> Self {
        let identity = Identity {
            acceptor: imap.acceptor.clone(),
            client: imap.tls.clone(),
        };
        Self::listen(None, identity).await
    }

    async fn listen(starttls: Option<&'static str>, identity: Identity) -> Self {
        let Identity { acceptor, client } = identity;
        let listener = TcpListener::bind((HOST, 0)).await.expect("listener");
        let port = listener.local_addr().expect("address").port();
        let state = Arc::new(Mutex::new(Pop3State::default()));
        let shared = state.clone();
        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                let (acceptor, state) = (acceptor.clone(), shared.clone());
                tokio::spawn(async move {
                    if let Some(injected) = starttls {
                        plaintext(&mut socket, injected).await;
                    }
                    if let Ok(stream) = acceptor.accept(socket).await {
                        let greets = starttls.is_none();
                        serve(Wire(BufReader::new(stream)), state, greets).await;
                    }
                });
            }
        });
        Self {
            server: ServerConfig {
                host: HOST.into(),
                port,
                implicit_tls: starttls.is_none(),
            },
            tls: client,
            state,
        }
    }

    pub fn state(&self) -> MutexGuard<'_, Pop3State> {
        self.state.lock().expect("state")
    }
}

async fn plaintext(socket: &mut TcpStream, injected: &str) {
    let _ = socket.write_all(b"+OK ready\r\n").await;
    let mut command = [0; 64];
    let _ = socket.read(&mut command).await;
    let agreed = format!("+OK go ahead\r\n{injected}");
    let _ = socket.write_all(agreed.as_bytes()).await;
}

async fn serve(mut wire: Wire, state: Arc<Mutex<Pop3State>>, greets: bool) -> Option<()> {
    if greets {
        wire.send("+OK ready\r\n").await?;
    }
    loop {
        let line = wire.line().await?;
        let logged = if line.starts_with("PASS") {
            "PASS"
        } else {
            &line
        };
        let (cut, reply) = {
            let mut state = state.lock().expect("state");
            state.log.push(logged.to_owned());
            let cut = state.cut.filter(|(at, _)| line.starts_with(at));
            if cut.is_some() {
                state.cut = None;
            }
            let reply = state.reply.filter(|(at, _)| line.starts_with(at));
            (cut.map(|(_, when)| when), reply.map(|(_, text)| text))
        };
        if cut == Some(Cut::Before) {
            return None;
        }
        let answer = match reply {
            Some(text) => format!("{text}\r\n").into_bytes(),
            None if line == "AUTH XOAUTH2" => {
                wire.send("+ \r\n").await?;
                // base64 of "user=me@example.test\x01auth=Bearer good-token\x01\x01"
                let good = "dXNlcj1tZUBleGFtcGxlLnRlc3QBYXV0aD1CZWFyZXIgZ29vZC10b2tlbgEB";
                if wire.line().await? == good {
                    b"+OK welcome\r\n".to_vec()
                } else {
                    wire.send("+ eyJzdGF0dXMiOiI0MDAifQ==\r\n").await?;
                    wire.line().await?;
                    b"-ERR rejected\r\n".to_vec()
                }
            }
            None => answer(&state.lock().expect("state"), &line),
        };
        if cut == Some(Cut::After) {
            wire.send(&answer[..answer.len() / 2]).await?;
            return None;
        }
        wire.send(answer).await?;
        if line == "QUIT" {
            return None;
        }
    }
}

fn answer(state: &Pop3State, line: &str) -> Vec<u8> {
    let mut words = line.split(' ');
    let command = words.next().unwrap_or_default();
    let message = words
        .next()
        .and_then(|number| number.parse::<usize>().ok()?.checked_sub(1))
        .and_then(|index| state.messages.get(index));
    let list = |entry: &dyn Fn(&Message) -> String| {
        let mut out = "+OK\r\n".to_owned();
        for (index, message) in state.messages.iter().enumerate() {
            out.push_str(&format!("{} {}\r\n", index + 1, entry(message)));
        }
        (out + ".\r\n").into_bytes()
    };
    let stuffed = |raw: &[u8]| {
        let mut out = b"+OK\r\n".to_vec();
        for line in raw.split(|byte| *byte == b'\n') {
            if line.starts_with(b".") {
                out.push(b'.');
            }
            out.extend_from_slice(line.strip_suffix(b"\r").unwrap_or(line));
            out.extend_from_slice(b"\r\n");
        }
        out.extend_from_slice(b".\r\n");
        out
    };
    match (command, message) {
        ("USER" | "QUIT", _) => b"+OK\r\n".to_vec(),
        ("PASS", _) if line == "PASS correct horse" => b"+OK\r\n".to_vec(),
        ("UIDL", _) => list(&|(name, _)| name.clone()),
        ("LIST", _) => list(&|(_, raw)| state.size.unwrap_or(raw.len()).to_string()),
        ("RETR", Some((_, raw))) => stuffed(raw),
        ("TOP", Some((_, raw))) => {
            let end = raw.windows(4).position(|four| four == b"\r\n\r\n");
            stuffed(&raw[..end.map_or(raw.len(), |at| at + 2)])
        }
        _ => b"-ERR no\r\n".to_vec(),
    }
}
