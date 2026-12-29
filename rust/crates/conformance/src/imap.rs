use crate::{Cut, HOST, Identity, Wire, identity};
use nuvora_core::ServerConfig;
use nuvora_net::Tls;
use std::{
    collections::BTreeSet,
    sync::{Arc, Mutex, MutexGuard},
};
use tokio::{io::BufReader, net::TcpListener, sync::Notify};

#[derive(Clone, Debug)]
pub struct FakeMessage {
    pub uid: u32,
    pub flags: BTreeSet<String>,
    /// Gmail labels, as they are on the wire.
    pub labels: BTreeSet<String>,
    pub raw: Vec<u8>,
    pub modseq: u64,
    /// The BODYSTRUCTURE to report; plain text when absent.
    pub structure: Option<String>,
}

#[derive(Clone, Debug)]
pub struct FakeFolder {
    /// The name as it is on the wire.
    pub name: String,
    pub attributes: &'static str,
    pub uid_validity: u32,
    pub uid_next: u32,
    pub messages: Vec<FakeMessage>,
}

pub struct ImapState {
    pub user: String,
    pub password: String,
    pub token: String,
    pub capabilities: Vec<&'static str>,
    pub folders: Vec<FakeFolder>,
    /// Cut the connection once, at the first command that starts with this text.
    pub cut: Option<(&'static str, Cut)>,
    /// Leave the first command that starts with this text without an answer, and stay connected.
    pub stall: Option<&'static str>,
    /// Answer NO to commands that start with this text.
    pub refuse: Option<&'static str>,
    /// What follows that NO.
    pub refusal: &'static str,
    /// Commands received, without the tag and without sign-in secrets.
    pub log: Vec<String>,
    pub connections: usize,
    modseq: u64,
}

impl ImapState {
    pub fn folder(&mut self, name: &str) -> &mut FakeFolder {
        self.folders
            .iter_mut()
            .find(|folder| folder.name == name)
            .expect("folder exists")
    }

    pub fn add_folder(&mut self, name: &str, attributes: &'static str) {
        self.folders.push(FakeFolder {
            name: name.into(),
            attributes,
            uid_validity: 1,
            uid_next: 1,
            messages: Vec::new(),
        });
    }

    /// Put a message into a folder and return its UID.
    pub fn deliver(&mut self, folder: &str, raw: impl Into<Vec<u8>>) -> u32 {
        self.modseq += 1;
        let modseq = self.modseq;
        let folder = self.folder(folder);
        let uid = folder.uid_next;
        folder.uid_next += 1;
        folder.messages.push(FakeMessage {
            uid,
            flags: BTreeSet::new(),
            labels: BTreeSet::new(),
            raw: raw.into(),
            modseq,
            structure: None,
        });
        uid
    }

    pub fn set_flag(&mut self, folder: &str, uid: u32, flag: &str, on: bool) {
        self.modseq += 1;
        let modseq = self.modseq;
        let folder = self.folder(folder);
        if let Some(message) = folder.messages.iter_mut().find(|m| m.uid == uid) {
            if on {
                message.flags.insert(flag.into());
            } else {
                message.flags.remove(flag);
            }
            message.modseq = modseq;
        }
    }

    pub fn set_label(&mut self, folder: &str, uid: u32, label: &str, on: bool) {
        self.modseq += 1;
        let modseq = self.modseq;
        let folder = self.folder(folder);
        if let Some(message) = folder.messages.iter_mut().find(|m| m.uid == uid) {
            if on {
                message.labels.insert(label.into());
            } else {
                message.labels.remove(label);
            }
            message.modseq = modseq;
        }
    }

    pub fn uids(&mut self, folder: &str) -> Vec<u32> {
        self.folder(folder).messages.iter().map(|m| m.uid).collect()
    }
}

pub struct FakeImap {
    pub server: ServerConfig,
    pub tls: Tls,
    state: Arc<Mutex<ImapState>>,
    changed: Arc<Notify>,
    pub(crate) acceptor: tokio_rustls::TlsAcceptor,
}

impl FakeImap {
    /// Start a server with an empty INBOX. It stops with the test's runtime.
    pub async fn start() -> Self {
        let Identity { acceptor, client } = identity();
        let listener = TcpListener::bind((HOST, 0)).await.expect("listener");
        let port = listener.local_addr().expect("address").port();
        let mut state = ImapState {
            user: "me@example.test".into(),
            password: "correct horse".into(),
            token: "good-token".into(),
            capabilities: vec!["IMAP4rev1", "IDLE", "MOVE", "UIDPLUS", "CONDSTORE"],
            folders: Vec::new(),
            cut: None,
            stall: None,
            refuse: None,
            refusal: "refused",
            log: Vec::new(),
            connections: 0,
            modseq: 1,
        };
        state.add_folder("INBOX", "");
        let shared_acceptor = acceptor.clone();
        let state = Arc::new(Mutex::new(state));
        let changed = Arc::new(Notify::new());
        let (shared, wakes) = (state.clone(), changed.clone());
        tokio::spawn(async move {
            while let Ok((socket, _)) = listener.accept().await {
                let (acceptor, state, changed) = (acceptor.clone(), shared.clone(), wakes.clone());
                tokio::spawn(async move {
                    if let Ok(stream) = acceptor.accept(socket).await {
                        state.lock().expect("state").connections += 1;
                        let wire = Wire(BufReader::new(stream));
                        Connection {
                            wire,
                            state,
                            changed,
                            selected: None,
                        }
                        .serve()
                        .await;
                    }
                });
            }
        });
        Self {
            server: ServerConfig {
                host: HOST.into(),
                port,
                implicit_tls: true,
            },
            tls: client,
            state,
            changed,
            acceptor: shared_acceptor,
        }
    }

    pub fn state(&self) -> MutexGuard<'_, ImapState> {
        self.state.lock().expect("state")
    }

    /// Tell connections waiting in IDLE that the mailbox changed.
    pub fn announce(&self) {
        self.changed.notify_waiters();
    }
}

struct Connection {
    wire: Wire,
    state: Arc<Mutex<ImapState>>,
    changed: Arc<Notify>,
    selected: Option<String>,
}

impl Connection {
    async fn serve(mut self) -> Option<()> {
        self.wire.send("* OK ready\r\n").await?;
        loop {
            let line = self.wire.line().await?;
            let (tag, command) = line.split_once(' ')?;
            let (tag, command) = (tag.to_owned(), command.to_owned());
            let secret = command.starts_with("LOGIN") || command.starts_with("AUTHENTICATE");
            let (cut, stall, refusal) = {
                let mut state = self.state.lock().expect("state");
                state.log.push(match secret {
                    true => "SIGN-IN".into(),
                    false => command.clone(),
                });
                let hit = state.cut.filter(|(at, _)| command.starts_with(at));
                if hit.is_some() {
                    state.cut = None;
                }
                let stall = state.stall.take_if(|at| command.starts_with(*at)).is_some();
                let refuse = state.refuse.filter(|at| command.starts_with(at));
                let refusal = refuse.map(|_| state.refusal);
                (hit.map(|(_, when)| when), stall, refusal)
            };
            if stall {
                // Only the client can end this.
                self.wire.line().await;
                return None;
            }
            if cut == Some(Cut::Before) {
                return None;
            }
            if let Some(why) = refusal {
                self.wire.send(format!("{tag} NO {why}\r\n")).await?;
                continue;
            }
            if command == "IDLE" {
                self.idle(&tag).await?;
                continue;
            }
            let reply = self.run(&command).await?;
            if cut == Some(Cut::After) {
                return None;
            }
            self.wire.send(&reply.0).await?;
            self.wire.send(format!("{tag} {}\r\n", reply.1)).await?;
            if command == "LOGOUT" {
                return None;
            }
        }
    }

    async fn idle(&mut self, tag: &str) -> Option<()> {
        self.wire.send("+ idling\r\n").await?;
        let changed = self.changed.clone();
        loop {
            tokio::select! {
                () = changed.notified() => {
                    let exists = self.folder_len()?;
                    self.wire.send(format!("* {exists} EXISTS\r\n")).await?;
                }
                line = self.wire.line() => {
                    line?;
                    return self.wire.send(format!("{tag} OK idle done\r\n")).await;
                }
            }
        }
    }

    /// `None` when the folder is gone, which closes the connection.
    fn folder_len(&self) -> Option<usize> {
        let name = self.selected.as_deref()?;
        let state = self.state.lock().expect("state");
        let mut folders = state.folders.iter();
        let folder = folders.find(|folder| folder.name == name)?;
        Some(folder.messages.len())
    }

    async fn run(&mut self, command: &str) -> Option<(Vec<u8>, String)> {
        let ok = |data: String| Some((data.into_bytes(), "OK done".to_owned()));
        let words = split(command);
        let word = |at: usize| words.get(at).map(String::as_str).unwrap_or_default();
        if word(0) == "AUTHENTICATE" {
            self.wire.send("+ \r\n").await?;
            let answer = self.wire.line().await?;
            let expected = {
                let state = self.state.lock().expect("state");
                base64(&format!(
                    "user={}\x01auth=Bearer {}\x01\x01",
                    state.user, state.token
                ))
            };
            if answer == expected {
                return ok(String::new());
            }
            // The real exchange: an error challenge, an empty answer, then NO.
            self.wire.send("+ eyJzdGF0dXMiOiI0MDEifQ==\r\n").await?;
            self.wire.line().await?;
            return Some((Vec::new(), "NO invalid credentials".into()));
        }
        if word(0) == "APPEND" {
            let len = command.rsplit_once('{')?.1.trim_end_matches('}').parse();
            self.wire.send("+ go on\r\n").await?;
            let raw = self.wire.bytes(len.ok()?).await?;
            self.wire.line().await?;
            let mut state = self.state.lock().expect("state");
            let uid = state.deliver(word(1), raw);
            for flag in ["\\Seen", "\\Draft"] {
                if command.contains(flag) {
                    state.set_flag(word(1), uid, flag, true);
                }
            }
            return ok(String::new());
        }
        let shared = self.state.clone();
        let mut state = shared.lock().expect("state");
        let state = &mut *state;
        match word(0) {
            "LOGIN" if (word(1), word(2)) == (&*state.user, &*state.password) => ok(String::new()),
            "LOGIN" => Some((Vec::new(), "NO [AUTHENTICATIONFAILED] wrong".into())),
            "CAPABILITY" => ok(format!("* CAPABILITY {}\r\n", state.capabilities.join(" "))),
            "LIST" => ok(state
                .folders
                .iter()
                .map(|f| format!("* LIST ({}) \"/\" \"{}\"\r\n", f.attributes, f.name))
                .collect()),
            "SELECT" | "EXAMINE" => {
                let modseq = state.modseq;
                let condstore = state.capabilities.contains(&"CONDSTORE");
                let Some(folder) = state.folders.iter().find(|f| f.name == word(1)) else {
                    return Some((Vec::new(), "NO no such folder".into()));
                };
                self.selected = Some(folder.name.clone());
                let mut data = format!(
                    "* FLAGS (\\Seen)\r\n* {} EXISTS\r\n* 0 RECENT\r\n\
                     * OK [UIDVALIDITY {}] valid\r\n* OK [UIDNEXT {}] next\r\n",
                    folder.messages.len(),
                    folder.uid_validity,
                    folder.uid_next
                );
                if condstore {
                    data.push_str(&format!("* OK [HIGHESTMODSEQ {modseq}] highest\r\n"));
                }
                ok(data)
            }
            "CREATE" => {
                state.add_folder(word(1), "");
                ok(String::new())
            }
            "RENAME" => {
                state.folder(word(1)).name = word(2).into();
                ok(String::new())
            }
            "DELETE" => {
                if !state.folders.iter().any(|folder| folder.name == word(1)) {
                    return Some((Vec::new(), "NO no such folder".into()));
                }
                state.folders.retain(|folder| folder.name != word(1));
                ok(String::new())
            }
            "UID" => self.run_uid(state, command, &words),
            "NOOP" | "LOGOUT" => ok(String::new()),
            _ => Some((Vec::new(), "BAD unknown command".into())),
        }
    }

    fn run_uid(
        &self,
        state: &mut ImapState,
        command: &str,
        words: &[String],
    ) -> Option<(Vec<u8>, String)> {
        let name = self.selected.as_deref()?;
        // Another connection may have deleted the folder. Then this one is closed.
        state.folders.iter().find(|folder| folder.name == name)?;
        let done = |data: Vec<u8>| Some((data, "OK done".to_owned()));
        if words.get(1)? == "SEARCH" {
            let uids: String = state.uids(name).iter().map(|u| format!(" {u}")).collect();
            return done(format!("* SEARCH{uids}\r\n").into_bytes());
        }
        let picked: Vec<u32> = state
            .uids(name)
            .into_iter()
            .filter(|uid| in_set(*uid, &words[2]))
            .collect();
        match words[1].as_str() {
            "FETCH" => {
                let since = command
                    .split_once("CHANGEDSINCE ")
                    .and_then(|(_, tail)| tail.trim_end_matches(')').parse::<u64>().ok());
                let mut data = Vec::new();
                for (index, message) in state.folder(name).messages.iter().enumerate() {
                    if picked.contains(&message.uid) && since.is_none_or(|at| message.modseq > at) {
                        fetch(&mut data, index + 1, message, command);
                    }
                }
                done(data)
            }
            "STORE" => {
                let on = words[3].starts_with('+');
                let flags = command.split_once('(')?.1.trim_end_matches(')');
                if words[3].ends_with("X-GM-LABELS") {
                    for uid in picked {
                        for label in flags.trim_matches('"').split("\" \"") {
                            state.set_label(name, uid, label, on);
                        }
                    }
                    return done(Vec::new());
                }
                for uid in picked {
                    for flag in flags.split(' ') {
                        state.set_flag(name, uid, flag, on);
                    }
                }
                done(Vec::new())
            }
            action @ ("COPY" | "MOVE") => {
                for uid in picked {
                    let folder = state.folder(name);
                    let at = folder.messages.iter().position(|m| m.uid == uid)?;
                    let copied = folder.messages[at].clone();
                    if action == "MOVE" {
                        folder.messages.remove(at);
                    }
                    state.deliver(&words[3], copied.raw);
                    if let Some(copy) = state.folder(&words[3]).messages.last_mut() {
                        copy.flags = copied.flags;
                        copy.structure = copied.structure;
                    }
                }
                done(Vec::new())
            }
            "EXPUNGE" => {
                state
                    .folder(name)
                    .messages
                    .retain(|m| !(picked.contains(&m.uid) && m.flags.contains("\\Deleted")));
                done(Vec::new())
            }
            _ => Some((Vec::new(), "BAD unknown command".into())),
        }
    }
}

fn fetch(data: &mut Vec<u8>, sequence: usize, message: &FakeMessage, command: &str) {
    let flags: Vec<_> = message.flags.iter().map(String::as_str).collect();
    let mut head = format!(
        "* {sequence} FETCH (UID {} FLAGS ({})",
        message.uid,
        flags.join(" ")
    );
    if command.contains("X-GM-LABELS") {
        let labels: Vec<_> = message.labels.iter().map(|l| format!("\"{l}\"")).collect();
        head.push_str(&format!(" X-GM-LABELS ({})", labels.join(" ")));
    }
    if command.contains("INTERNALDATE") {
        head.push_str(" INTERNALDATE \"21-Dec-2026 10:00:00 +0000\"");
    }
    if command.contains("RFC822.SIZE") {
        head.push_str(&format!(" RFC822.SIZE {}", message.raw.len()));
    }
    if command.contains("BODYSTRUCTURE") {
        let plain = "(\"TEXT\" \"PLAIN\" (\"CHARSET\" \"UTF-8\") NIL NIL \"7BIT\" 5 1)";
        let structure = message.structure.as_deref().unwrap_or(plain);
        head.push_str(&format!(" BODYSTRUCTURE {structure}"));
    }
    data.extend_from_slice(head.as_bytes());
    let mut literal = |label: &str, bytes: &[u8]| {
        data.extend_from_slice(format!(" {label} {{{}}}\r\n", bytes.len()).as_bytes());
        data.extend_from_slice(bytes);
    };
    if let Some((_, fields)) = command.split_once("HEADER.FIELDS (") {
        let fields = fields.split(')').next().unwrap_or_default();
        let end = message
            .raw
            .windows(4)
            .position(|window| window == b"\r\n\r\n")
            .map_or(message.raw.len(), |at| at + 4);
        literal(
            &format!("BODY[HEADER.FIELDS ({fields})]"),
            &message.raw[..end],
        );
    }
    if let Some((_, range)) = command.split_once("BODY.PEEK[]<0.") {
        let limit: usize = range
            .split('>')
            .next()
            .unwrap_or_default()
            .parse()
            .unwrap_or(0);
        literal("BODY[]<0>", &message.raw[..message.raw.len().min(limit)]);
    }
    data.extend_from_slice(b")\r\n");
}

/// Split into words, keeping a quoted string together and dropping its quotes.
fn split(command: &str) -> Vec<String> {
    let mut words = vec![String::new()];
    let (mut quoted, mut escaped) = (false, false);
    for c in command.chars() {
        match c {
            _ if escaped => {
                words.last_mut().expect("a word").push(c);
                escaped = false;
            }
            '\\' if quoted => escaped = true,
            '"' => quoted = !quoted,
            ' ' if !quoted => words.push(String::new()),
            _ => words.last_mut().expect("a word").push(c),
        }
    }
    words
}

fn in_set(uid: u32, set: &str) -> bool {
    set.split(',').any(|range| match range.split_once(':') {
        Some((first, "*")) => first.parse().is_ok_and(|first: u32| uid >= first),
        Some((first, last)) => matches!(
            (first.parse::<u32>(), last.parse::<u32>()),
            (Ok(first), Ok(last)) if (first..=last).contains(&uid)
        ),
        None => range.parse() == Ok(uid),
    })
}

fn base64(text: &str) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for chunk in text.as_bytes().chunks(3) {
        let bits = chunk
            .iter()
            .fold(0_u32, |bits, byte| bits << 8 | u32::from(*byte))
            << (8 * (3 - chunk.len()));
        for index in 0..4 {
            out.push(if index <= chunk.len() {
                ALPHABET[(bits >> (18 - 6 * index) & 63) as usize] as char
            } else {
                '='
            });
        }
    }
    out
}
