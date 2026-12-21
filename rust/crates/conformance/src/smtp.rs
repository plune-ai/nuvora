use crate::{Cut, FakeImap, HOST, Identity, Wire, identity};
use nuvora_core::ServerConfig;
use nuvora_net::Tls;
use std::sync::{Arc, Mutex, MutexGuard};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt, BufReader},
    net::{TcpListener, TcpStream},
};

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Accepted {
    pub from: String,
    pub to: Vec<String>,
    pub data: Vec<u8>,
}

#[derive(Default)]
pub struct SmtpState {
    /// Messages the server took responsibility for.
    pub accepted: Vec<Accepted>,
    /// Reply with this status line to the first command that starts with the given text.
    /// `"."` stands for the end of the message content.
    pub reply: Option<(&'static str, &'static str)>,
    /// Cut the connection once, before or after that command takes effect.
    pub cut: Option<(&'static str, Cut)>,
    pub sign_ins: Vec<String>,
}

pub struct FakeSmtp {
    pub server: ServerConfig,
    pub tls: Tls,
    state: Arc<Mutex<SmtpState>>,
}

impl FakeSmtp {
    pub async fn start() -> Self {
        Self::listen(None, identity()).await
    }

    /// A server that starts in plaintext. `injected` is what an attacker on the path adds
    /// right behind the server's agreement to encrypt.
    pub async fn starttls(injected: &'static str) -> Self {
        Self::listen(Some(injected), identity()).await
    }

    /// A server with the same certificate as `imap`, for an account that uses both.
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
        let state = Arc::new(Mutex::new(SmtpState::default()));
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

    pub fn state(&self) -> MutexGuard<'_, SmtpState> {
        self.state.lock().expect("state")
    }
}

async fn plaintext(socket: &mut TcpStream, injected: &str) {
    let agreed = format!("220 go ahead\r\n{injected}");
    let _ = socket.write_all(b"220 ready\r\n").await;
    for reply in ["250-fake\r\n250 STARTTLS\r\n", &agreed] {
        let mut command = [0; 64];
        let _ = socket.read(&mut command).await;
        let _ = socket.write_all(reply.as_bytes()).await;
    }
}

async fn serve(mut wire: Wire, state: Arc<Mutex<SmtpState>>, greets: bool) -> Option<()> {
    if greets {
        wire.send("220 ready\r\n").await?;
    }
    let mut mail = Accepted {
        from: String::new(),
        to: Vec::new(),
        data: Vec::new(),
    };
    loop {
        let line = wire.line().await?;
        let (cut, reply) = faults(&state, &line);
        if cut == Some(Cut::Before) {
            return None;
        }
        let normal = if line.starts_with("EHLO") {
            "250-fake\r\n250-8BITMIME\r\n250-SMTPUTF8\r\n250 AUTH PLAIN LOGIN XOAUTH2"
        } else if let Some(sign_in) = line.strip_prefix("AUTH ") {
            state.lock().expect("state").sign_ins.push(sign_in.into());
            "235 welcome"
        } else if let Some(from) = line.strip_prefix("MAIL FROM:") {
            mail.from = address(from);
            "250 ok"
        } else if let Some(to) = line.strip_prefix("RCPT TO:") {
            mail.to.push(address(to));
            "250 ok"
        } else if line == "DATA" {
            "354 go on"
        } else {
            "250 ok"
        };
        if cut == Some(Cut::After) {
            return None;
        }
        wire.send(format!("{}\r\n", reply.unwrap_or(normal)))
            .await?;
        if line == "QUIT" {
            return None;
        }
        if line == "DATA" && reply.is_none() {
            mail.data.clear();
            loop {
                let line = wire.line().await?;
                if line == "." {
                    break;
                }
                let line = line.strip_prefix('.').unwrap_or(&line);
                mail.data.extend_from_slice(line.as_bytes());
                mail.data.extend_from_slice(b"\r\n");
            }
            let (cut, reply) = faults(&state, ".");
            if cut == Some(Cut::Before) {
                return None;
            }
            if reply.is_none() {
                state.lock().expect("state").accepted.push(mail.clone());
            }
            if cut == Some(Cut::After) {
                return None;
            }
            wire.send(format!("{}\r\n", reply.unwrap_or("250 accepted")))
                .await?;
        }
    }
}

fn faults(state: &Mutex<SmtpState>, line: &str) -> (Option<Cut>, Option<&'static str>) {
    let mut state = state.lock().expect("state");
    let cut = state.cut.filter(|(at, _)| line.starts_with(at));
    if cut.is_some() {
        state.cut = None;
    }
    let reply = state.reply.filter(|(at, _)| line.starts_with(at));
    if reply.is_some() {
        state.reply = None;
    }
    (cut.map(|(_, when)| when), reply.map(|(_, text)| text))
}

fn address(text: &str) -> String {
    text.trim_start_matches('<')
        .split('>')
        .next()
        .unwrap_or_default()
        .to_owned()
}
