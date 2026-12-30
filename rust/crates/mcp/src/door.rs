//! The way from an agent to the running app. The mail has one writer, so an agent does not get a
//! process of its own with the mail open: it starts a relay, which only carries lines between the
//! agent and the app. Every rule is checked in the app.
//!
//! The relay says its key first. Nothing goes back to somebody who does not have one.

use crate::{Answer, Got, Need, Session};
use nuvora_store::Access;
use std::{io, path::Path, pin::pin, sync::Arc, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader},
    sync::Semaphore,
    time::{Instant, sleep_until, timeout},
};

/// Where the way in is, inside the profile.
const FOLDER: &str = "agents";
const READY: &str = "ready";
/// The agent will ask nothing more. A pipe of Windows cannot be closed on one side only.
const BYE: &str = "bye";
/// The longest line that is read. A request is much shorter.
const LINE: u64 = 1 << 20;
/// How many relays may be there at once.
const RELAYS: usize = 8;
/// How long somebody may stand there without saying a key.
const KEY_WAIT: Duration = Duration::from_secs(5);
/// More requests than this in a minute have to wait for the next one.
const REQUESTS: u32 = 120;
const MINUTE: Duration = Duration::from_secs(60);

/// The app, as an agent sees it.
pub trait Host: Send + Sync + 'static {
    /// What the owner of this key may do. `None` if there is no such key. It is asked before each
    /// answer, so what a person takes away is gone at once.
    fn access(&self, key: &str) -> Option<Access>;

    /// [`Session::answer`] with the mail.
    fn answer(
        &self,
        session: &mut Session,
        access: &Access,
        line: &str,
        got: Option<&Got>,
    ) -> Answer;

    /// Get or do what an answer needs, as far as that works.
    fn get(&self, access: &Access, need: Need) -> impl Future<Output = Got> + Send;
}

/// Let agents in, until the task is dropped. Only one process at a time may do this for a profile.
pub async fn listen(profile: &Path, host: Arc<impl Host>) -> io::Result<()> {
    let mut entrance = system::Entrance::open(&profile.join(FOLDER))?;
    let room = Arc::new(Semaphore::new(RELAYS));
    loop {
        let place = room.clone().acquire_owned().await;
        let relay = entrance.next().await?;
        let host = host.clone();
        tokio::spawn(async move {
            // When a relay goes away in the middle, there is nobody to tell.
            let _ = serve(relay, &*host).await;
            drop(place);
        });
    }
}

/// One line without its end. `None` at the end, and for a line that is too long.
async fn line(from: &mut (impl AsyncBufReadExt + Unpin)) -> io::Result<Option<String>> {
    let mut line = String::new();
    from.take(LINE).read_line(&mut line).await?;
    let whole = line.strip_suffix('\n');
    Ok(whole.map(|line| line.trim_end_matches('\r').to_owned()))
}

async fn serve(relay: impl AsyncRead + AsyncWrite, host: &impl Host) -> io::Result<()> {
    let (from, mut to) = tokio::io::split(relay);
    let mut from = BufReader::new(from);
    let Ok(Some(key)) = timeout(KEY_WAIT, line(&mut from)).await? else {
        return Ok(());
    };
    if host.access(&key).is_none() {
        return Ok(());
    }
    to.write_all(format!("{READY}\n").as_bytes()).await?;
    let mut session = Session::default();
    let (mut minute, mut count) = (Instant::now(), 0);
    while let Some(line) = line(&mut from).await?.filter(|line| line != BYE) {
        if line.is_empty() {
            continue;
        }
        if minute.elapsed() >= MINUTE {
            (minute, count) = (Instant::now(), 0);
        } else if count >= REQUESTS {
            sleep_until(minute + MINUTE).await;
            (minute, count) = (Instant::now(), 0);
        }
        count += 1;
        let mut got = None;
        loop {
            let Some(access) = host.access(&key) else {
                return Ok(());
            };
            match host.answer(&mut session, &access, &line, got.as_ref()) {
                Answer::Nothing => break,
                Answer::Line(answer) => {
                    to.write_all(format!("{answer}\n").as_bytes()).await?;
                    to.flush().await?;
                    break;
                }
                Answer::Need(need) => got = Some(host.get(&access, need).await),
            }
        }
    }
    Ok(())
}

/// Carry lines between an agent and the app, until the app leaves or the agent has asked
/// everything and has the answers.
pub async fn relay(
    profile: &Path,
    key: &str,
    input: impl AsyncRead,
    output: impl AsyncWrite,
) -> io::Result<()> {
    let closed = |error: io::Error| match error.kind() {
        io::ErrorKind::NotFound | io::ErrorKind::ConnectionRefused => {
            io::Error::new(error.kind(), "Nuvora is not running, or lets no agents in.")
        }
        _ => error,
    };
    let app = system::connect(&profile.join(FOLDER)).await;
    let (from, mut to) = tokio::io::split(app.map_err(closed)?);
    let mut from = BufReader::new(from);
    to.write_all(format!("{}\n", key.trim()).as_bytes()).await?;
    if line(&mut from).await.ok().flatten().as_deref() != Some(READY) {
        let why = "Nuvora does not know this key.";
        return Err(io::Error::new(io::ErrorKind::PermissionDenied, why));
    }
    let (mut input, mut output) = (pin!(input), pin!(output));
    let there = async {
        tokio::io::copy(&mut input, &mut to).await?;
        // The last line of the agent may have no end.
        to.write_all(format!("\n{BYE}\n").as_bytes()).await?;
        to.flush().await
    };
    let mut back = pin!(tokio::io::copy(&mut from, &mut output));
    tokio::select! {
        done = &mut back => done.map(drop),
        done = there => {
            done?;
            back.await.map(drop)
        }
    }
}

/// Windows: a pipe. Its name is new at each start and stands in the profile, so another person on
/// this computer cannot take the name before the app does.
#[cfg(windows)]
mod system {
    use std::{fs, io, path::Path, time::Duration};
    use tokio::net::windows::named_pipe::{
        ClientOptions, NamedPipeClient, NamedPipeServer, ServerOptions,
    };

    const FILE: &str = "pipe";
    /// `ERROR_PIPE_BUSY`: another relay has just come in, and the next place is not ready yet.
    const BUSY: i32 = 231;

    pub(super) struct Entrance {
        name: String,
        next: NamedPipeServer,
    }

    impl Entrance {
        pub(super) fn open(folder: &Path) -> io::Result<Self> {
            let mut random = [0; 16];
            getrandom::fill(&mut random).map_err(io::Error::other)?;
            let name = format!(r"\\.\pipe\nuvora-{:032x}", u128::from_ne_bytes(random));
            // Clients from other computers are refused by default.
            let next = ServerOptions::new()
                .first_pipe_instance(true)
                .create(&name)?;
            fs::create_dir_all(folder)?;
            fs::write(folder.join(FILE), &name)?;
            Ok(Self { name, next })
        }

        pub(super) async fn next(&mut self) -> io::Result<NamedPipeServer> {
            self.next.connect().await?;
            let next = ServerOptions::new().create(&self.name)?;
            Ok(std::mem::replace(&mut self.next, next))
        }
    }

    pub(super) async fn connect(folder: &Path) -> io::Result<NamedPipeClient> {
        let name = fs::read_to_string(folder.join(FILE))?;
        for _ in 0..40 {
            match ClientOptions::new().open(&name) {
                Err(error) if error.raw_os_error() == Some(BUSY) => {
                    tokio::time::sleep(Duration::from_millis(50)).await;
                }
                done => return done,
            }
        }
        Err(io::Error::from_raw_os_error(BUSY))
    }
}

/// Elsewhere: a socket in a folder that only this person can enter.
#[cfg(unix)]
mod system {
    use std::{fs, io, os::unix::fs::DirBuilderExt, path::Path};
    use tokio::net::{UnixListener, UnixStream};

    const FILE: &str = "socket";

    pub(super) struct Entrance(UnixListener);

    impl Entrance {
        pub(super) fn open(folder: &Path) -> io::Result<Self> {
            // What a crash has left. Making the folder anew also makes sure who may enter it.
            match fs::remove_dir_all(folder) {
                Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
                _ => {}
            }
            fs::DirBuilder::new().mode(0o700).create(folder)?;
            UnixListener::bind(folder.join(FILE)).map(Self)
        }

        pub(super) async fn next(&mut self) -> io::Result<UnixStream> {
            Ok(self.0.accept().await?.0)
        }
    }

    pub(super) async fn connect(folder: &Path) -> io::Result<UnixStream> {
        UnixStream::connect(folder.join(FILE)).await
    }
}
