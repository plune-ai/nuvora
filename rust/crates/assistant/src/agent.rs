//! Asking an agent that is installed on this computer, in the Agent Client Protocol
//! (<https://agentclientprotocol.com>): JSON-RPC, one message a line, over the pipes of the program.
//! The person has signed in to it on their own; nothing here sees how.
//!
//! An agent has tools, and a letter may try to give it orders. So it gets an empty folder and no
//! access from here, it is put into its mode for planning if it has one, and it is stopped as soon
//! as it asks for a permission or reaches for a tool.

use crate::error::{Error, words};
use nuvora_core::view::FoundAgent;
use process_wrap::tokio::{ChildWrapper, CommandWrap, KillOnDrop};
use serde_json::{Value, json};
use std::{
    env,
    ffi::OsString,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::{ChildStdin, ChildStdout},
    runtime::Handle,
    time::timeout,
};

const VERSION: u64 = 1;
/// How long it may be silent. The model may think, and the program may update itself first.
const SILENCE: Duration = Duration::from_secs(120);
const GOODBYE: Duration = Duration::from_secs(5);
const MAX_LINE: u64 = 1024 * 1024;
const MAX_ALL: u64 = 16 * 1024 * 1024;
/// The person has to sign in first.
const SIGN_IN: i64 = -32000;
const UNKNOWN_METHOD: i64 = -32601;

/// The name of an agent and the command that makes it speak the protocol, from
/// <https://agentclientprotocol.com/get-started/registry>.
const KNOWN: [(&str, &str); 16] = [
    ("Antigravity", "agy acp"),
    ("Claude Code", "claude-agent-acp"),
    ("Cline", "cline --acp"),
    ("Codex", "codex-acp"),
    ("Cursor", "cursor-agent acp"),
    ("Gemini CLI", "gemini --acp"),
    ("GitHub Copilot", "copilot --acp --stdio"),
    ("Goose", "goose acp"),
    ("Junie", "junie --acp=true"),
    ("Kilo Code", "kilo acp"),
    ("Kimi", "kimi acp"),
    ("Kiro", "kiro-cli acp"),
    ("Mistral Vibe", "vibe-acp"),
    ("OpenCode", "opencode acp"),
    ("Pi", "pi-acp"),
    ("Qwen Code", "qwen --acp"),
];

/// Agents that speak the protocol only through one more program: how they are called themselves,
/// and the npm package of that program.
const ADAPTERS: [(&str, &str, &str); 3] = [
    (
        "Claude Code",
        "claude",
        "@agentclientprotocol/claude-agent-acp",
    ),
    ("Codex", "codex", "@agentclientprotocol/codex-acp"),
    ("Pi", "pi", "pi-acp"),
];

/// The name of a known agent.
pub fn agent_name(command: &str) -> Option<&'static str> {
    let known = KNOWN.iter().find(|known| known.1 == command)?;
    Some(known.0)
}

/// The known agents that are here. It only looks for the files.
pub fn installed() -> Vec<FoundAgent> {
    let folders = folders();
    let here = |program: &str| find(program, &folders).is_some();
    let known = KNOWN.into_iter().filter_map(|(name, command)| {
        let program = command.split(' ').next()?;
        let needs = match here(program) {
            true => None,
            false => {
                let adapter = ADAPTERS.iter().find(|adapter| adapter.0 == name)?;
                here(adapter.1).then_some(adapter.2)?.into()
            }
        };
        Some(FoundAgent {
            name: name.into(),
            command: command.into(),
            needs: needs.map(str::to_owned),
        })
    });
    known.collect()
}

/// One agent to ask.
#[derive(Clone, Debug)]
pub struct Agent {
    program: PathBuf,
    arguments: Vec<String>,
    folders: Vec<PathBuf>,
    silence: Duration,
}

impl Agent {
    /// `command` as in a terminal. A path with a space stands in quotes.
    pub fn new(command: &str) -> Result<Self, Error> {
        let folders = folders();
        let mut parts = split(command).into_iter();
        let program = parts.next().ok_or(Error::NotInstalled)?;
        Ok(Self {
            program: find(&program, &folders).ok_or(Error::NotInstalled)?,
            arguments: parts.collect(),
            folders,
            silence: SILENCE,
        })
    }

    /// How long it may be silent, if not for two minutes.
    pub fn silence(self, silence: Duration) -> Self {
        Self { silence, ..self }
    }

    /// The models that can be chosen, none if the agent keeps that to itself. No model is asked.
    pub async fn models(&self) -> Result<Vec<String>, Error> {
        let mut running = Running::start(self)?;
        let models = running.models().await;
        running.stop().await;
        models
    }

    /// Like [`crate::Assistant::write`]. Without a `model` the agent takes its own.
    pub async fn write(
        &self,
        model: &str,
        system: &str,
        text: &str,
        on_text: impl FnMut(&str),
    ) -> Result<(), Error> {
        // Before `running`, so that the program is stopped first when nobody waits any more.
        let mut left = Left(None);
        let mut running = Running::start(self)?;
        let asking = running.write(model, system, text, on_text, |session| {
            left.0 = session.map(|session| (self.clone(), session));
        });
        let end = asking.await;
        running.stop().await;
        end
    }
}

/// A conversation with mail in it that the agent still has. The program was stopped in the middle
/// of it and must not go on, so it is started once more, only to delete that.
struct Left(Option<(Agent, Value)>);

impl Drop for Left {
    fn drop(&mut self) {
        let (Some((agent, session)), Ok(runtime)) = (self.0.take(), Handle::try_current()) else {
            return;
        };
        runtime.spawn(async move {
            if let Ok(mut running) = Running::start(&agent) {
                if running.hello().await.is_ok() {
                    running.forget(&session).await;
                }
                running.stop().await;
            }
        });
    }
}

/// The program while it runs. Dropping it stops the program and all that it has started.
struct Running {
    child: Box<dyn ChildWrapper>,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
    silence: Duration,
    read: u64,
    last: u64,
    /// The agent can delete a session, so the mail does not stay in its history.
    deletes: bool,
    folder: tempfile::TempDir,
}

impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.child.start_kill();
    }
}

impl Running {
    fn start(agent: &Agent) -> Result<Self, Error> {
        let folder = tempfile::tempdir().map_err(|_| Error::NotStarted)?;
        let path = env::join_paths(&agent.folders).map_err(|_| Error::NotStarted)?;
        let mut command = CommandWrap::with_new(&agent.program, |command| {
            command
                .args(&agent.arguments)
                .current_dir(folder.path())
                .env("PATH", path)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                // It may repeat the mail there.
                .stderr(Stdio::null());
        });
        command.wrap(KillOnDrop);
        #[cfg(unix)]
        command.wrap(process_wrap::tokio::ProcessGroup::leader());
        #[cfg(windows)]
        {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.wrap(process_wrap::tokio::CreationFlags(CREATE_NO_WINDOW));
            command.wrap(process_wrap::tokio::JobObject);
        }
        let mut child = command.spawn().map_err(|_| Error::NotStarted)?;
        let (input, output) = (child.stdin().take(), child.stdout().take());
        let (Some(input), Some(output)) = (input, output) else {
            let _ = child.start_kill();
            return Err(Error::NotStarted);
        };
        Ok(Self {
            child,
            input,
            output: BufReader::new(output),
            silence: agent.silence,
            read: 0,
            last: 0,
            deletes: false,
            folder,
        })
    }

    /// Unlike a drop, this waits for the end: until then Windows keeps the folder.
    async fn stop(mut self) {
        let _ = self.child.start_kill();
        let _ = timeout(GOODBYE, self.child.wait()).await;
    }

    async fn models(&mut self) -> Result<Vec<String>, Error> {
        let session = self.session().await?;
        self.forget(&session).await;
        let models = choices(&session, "model").map(|(_, models)| models);
        let models = models.unwrap_or_default().into_iter();
        Ok(models.map(str::to_owned).collect())
    }

    async fn write(
        &mut self,
        model: &str,
        system: &str,
        text: &str,
        mut on_text: impl FnMut(&str),
        mut left: impl FnMut(Option<Value>),
    ) -> Result<(), Error> {
        let session = self.session().await?;
        self.prepare(&session, model).await?;
        left(self.deletes.then(|| session.clone()));
        let mut empty = true;
        let prompt = json!({
            "sessionId": session["sessionId"],
            "prompt": [{ "type": "text", "text": format!("{system}\n\n{text}") }],
        });
        let end = self.ask("session/prompt", prompt, |text| {
            empty = false;
            on_text(text);
        });
        let end = end.await?;
        self.forget(&session).await;
        left(None);
        match end["stopReason"].as_str() {
            Some("end_turn") if empty => Err(Error::Empty),
            Some("end_turn") => Ok(()),
            Some("max_tokens" | "max_turn_requests") => Err(Error::CutOff),
            Some("refusal") => Err(Error::Declined),
            _ => Err(Error::Protocol),
        }
    }

    async fn hello(&mut self) -> Result<(), Error> {
        let hello = json!({
            "protocolVersion": VERSION,
            "clientCapabilities": {
                "fs": { "readTextFile": false, "writeTextFile": false },
                "terminal": false,
            },
            "clientInfo": { "name": "nuvora", "title": "Nuvora", "version": env!("CARGO_PKG_VERSION") },
        });
        let hello = self.ask("initialize", hello, |_| ()).await?;
        if hello["protocolVersion"] != VERSION {
            return Err(Error::Protocol);
        }
        self.deletes = hello["agentCapabilities"]["sessionCapabilities"]["delete"].is_object();
        Ok(())
    }

    async fn session(&mut self) -> Result<Value, Error> {
        self.hello().await?;
        let new = json!({ "cwd": self.folder.path(), "mcpServers": [] });
        let session = self.ask("session/new", new, |_| ()).await?;
        match session["sessionId"].is_string() {
            true => Ok(session),
            false => Err(Error::Protocol),
        }
    }

    /// Choose the model, and the mode in which an agent only thinks.
    async fn prepare(&mut self, session: &Value, model: &str) -> Result<(), Error> {
        let id = &session["sessionId"];
        let mut planning = false;
        for (category, wanted) in [("model", model), ("mode", "plan")] {
            let Some((option, values)) = choices(session, category) else {
                continue;
            };
            if values.contains(&wanted) {
                let set = json!({ "sessionId": id, "configId": option, "value": wanted });
                self.ask("session/set_config_option", set, |_| ()).await?;
                planning |= category == "mode";
            } else if category == "model" && !model.is_empty() {
                return Err(Error::NoModel);
            }
        }
        // The older way to say the same.
        let modes = session["modes"]["availableModes"].as_array();
        if !planning && modes.is_some_and(|modes| modes.iter().any(|mode| mode["id"] == "plan")) {
            let set = json!({ "sessionId": id, "modeId": "plan" });
            self.ask("session/set_mode", set, |_| ()).await?;
        }
        Ok(())
    }

    /// The work is done, so nothing that goes wrong here counts.
    async fn forget(&mut self, session: &Value) {
        if self.deletes {
            let session = json!({ "sessionId": session["sessionId"] });
            let _ = timeout(GOODBYE, self.ask("session/delete", session, |_| ())).await;
        }
    }

    /// Send a request and wait for its answer. The text that comes meanwhile goes to `on_text`.
    async fn ask(
        &mut self,
        method: &str,
        params: Value,
        mut on_text: impl FnMut(&str),
    ) -> Result<Value, Error> {
        self.last += 1;
        let id = self.last;
        self.send(json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }))
            .await?;
        loop {
            let mut message = self.next().await?;
            match message["method"].as_str() {
                None if message["id"] == id => {
                    let error = &message["error"];
                    if error.is_null() {
                        return Ok(message["result"].take());
                    }
                    return Err(match error["code"].as_i64() {
                        Some(SIGN_IN) => Error::SignIn,
                        _ => Error::Agent(words(error["message"].as_str())),
                    });
                }
                None => {}
                Some("session/update") => {
                    let update = &message["params"]["update"];
                    match update["sessionUpdate"].as_str() {
                        Some("agent_message_chunk") => {
                            on_text(update["content"]["text"].as_str().unwrap_or_default());
                        }
                        Some("tool_call") if update["kind"] != "think" => return Err(Error::Tool),
                        _ => {}
                    }
                }
                Some("session/request_permission") => return Err(Error::Tool),
                // Nothing else was offered to it.
                Some(_) if !message["id"].is_null() => {
                    let error = json!({ "code": UNKNOWN_METHOD, "message": "Method not found" });
                    let answer = json!({ "jsonrpc": "2.0", "id": message["id"], "error": error });
                    self.send(answer).await?;
                }
                Some(_) => {}
            }
        }
    }

    async fn send(&mut self, message: Value) -> Result<(), Error> {
        let line = format!("{message}\n");
        let sent = async {
            self.input.write_all(line.as_bytes()).await?;
            self.input.flush().await
        };
        match timeout(self.silence, sent).await {
            Ok(sent) => sent.map_err(|_| Error::Closed),
            Err(_) => Err(Error::Timeout),
        }
    }

    /// The next message. A line that is none is skipped: some programs greet first.
    async fn next(&mut self) -> Result<Value, Error> {
        loop {
            let mut line = Vec::new();
            let mut output = (&mut self.output).take(MAX_LINE);
            let read = timeout(self.silence, output.read_until(b'\n', &mut line)).await;
            let read = read.map_err(|_| Error::Timeout)?;
            let read = read.map_err(|_| Error::Closed)? as u64;
            self.read += read;
            if read == 0 {
                return Err(Error::Closed);
            }
            if read == MAX_LINE || self.read > MAX_ALL {
                return Err(Error::Protocol);
            }
            if let Ok(message @ Value::Object(_)) = serde_json::from_slice(&line) {
                return Ok(message);
            }
        }
    }
}

/// The option of a session for `category`, with its values. They may stand in groups.
fn choices<'a>(session: &'a Value, category: &str) -> Option<(&'a str, Vec<&'a str>)> {
    let options = session["configOptions"].as_array()?;
    let option = options.iter().find(|one| one["category"] == category)?;
    let values = option["options"].as_array()?.iter();
    let values = values.flat_map(|one| match one["options"].as_array() {
        Some(group) => group.iter().collect(),
        None => vec![one],
    });
    let values = values.filter_map(|one| one["value"].as_str()).collect();
    Some((option["id"].as_str()?, values))
}

/// Where programs are. An app that was opened with a click does not get what a terminal has, so
/// the usual places come after it.
fn folders() -> Vec<PathBuf> {
    let path = env::var_os("PATH").unwrap_or_default();
    let mut folders: Vec<PathBuf> = env::split_paths(&path).collect();
    if let Some(home) = env::home_dir() {
        let usual = [
            ".local/bin",
            ".bun/bin",
            ".cargo/bin",
            ".npm-global/bin",
            ".opencode/bin",
            ".volta/bin",
        ];
        folders.extend(usual.map(|folder| home.join(folder)));
    }
    if cfg!(unix) {
        folders.extend(["/opt/homebrew/bin", "/usr/local/bin"].map(PathBuf::from));
    }
    // Not the folder where the app happens to be.
    folders.retain(|folder| folder.is_absolute());
    folders
}

fn find(program: &str, folders: &[PathBuf]) -> Option<PathBuf> {
    let path = Path::new(program);
    if path.is_absolute() {
        return runs(path).then(|| path.to_owned());
    }
    if path.components().count() != 1 {
        return None;
    }
    let endings: &[&str] = match cfg!(windows) && path.extension().is_none() {
        // npm puts a file without an ending there too, which Windows cannot start.
        true => &[".exe", ".cmd", ".bat"],
        false => &[""],
    };
    let files = folders.iter().flat_map(|folder| {
        endings.iter().map(|ending| {
            let mut name = OsString::from(program);
            name.push(ending);
            folder.join(name)
        })
    });
    files.into_iter().find(|file| runs(file))
}

#[cfg(unix)]
fn runs(file: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    file.metadata()
        .is_ok_and(|file| file.is_file() && file.permissions().mode() & 0o111 != 0)
}

#[cfg(not(unix))]
fn runs(file: &Path) -> bool {
    file.is_file()
}

/// The words of a command. No shell reads it, so nothing in it but quotes has a meaning.
fn split(command: &str) -> Vec<String> {
    let (mut parts, mut part, mut quoted) = (Vec::new(), None::<String>, false);
    for c in command.chars() {
        match c {
            '"' => {
                quoted = !quoted;
                part.get_or_insert_default();
            }
            c if c.is_whitespace() && !quoted => parts.extend(part.take()),
            c => part.get_or_insert_default().push(c),
        }
    }
    parts.extend(part);
    parts
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_command_is_split_like_in_a_terminal() {
        assert_eq!(split("  opencode  acp "), ["opencode", "acp"]);
        assert_eq!(
            split(r#""C:\Program Files\x\a.exe" --say "" $HOME;ls"#),
            [r"C:\Program Files\x\a.exe", "--say", "", "$HOME;ls"]
        );
        assert!(split(" ").is_empty());
    }

    #[test]
    fn only_a_program_in_a_known_place_is_found() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder
            .path()
            .join(if cfg!(windows) { "agent.cmd" } else { "agent" });
        std::fs::write(&file, "").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(find("agent", &[folder.path().into()]), None);
            std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let folders = [folder.path().to_owned()];
        assert_eq!(find("agent", &folders), Some(file.clone()));
        assert_eq!(find(file.to_str().unwrap(), &[]), Some(file));
        assert_eq!(find("other", &folders), None);
        assert_eq!(find("./agent", &folders), None);
        assert!(matches!(Agent::new(" "), Err(Error::NotInstalled)));
    }

    #[test]
    fn values_in_groups_are_found_too() {
        let session = json!({ "configOptions": [
            { "id": "m", "category": "model", "options": [
                { "group": "a", "name": "A", "options": [{ "value": "a/1", "name": "1" }] },
                { "value": "b/2", "name": "2" },
            ] },
        ] });
        assert_eq!(choices(&session, "model"), Some(("m", vec!["a/1", "b/2"])));
        assert_eq!(choices(&session, "mode"), None);
    }
}
