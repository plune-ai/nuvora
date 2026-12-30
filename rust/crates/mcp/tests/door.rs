//! An agent, the relay and the app, over the real pipe or socket of the system.

use nuvora_mcp::{Answer, Got, Host, Need, Session, listen, relay};
use nuvora_store::{Access, MailStore};
use std::{
    io::ErrorKind,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, DuplexStream, Lines, ReadHalf};

const KEY: &str = "right";
const PING: &str = r#"{"jsonrpc":"2.0","id":1,"method":"ping"}"#;

struct App {
    store: Mutex<MailStore>,
    known: Mutex<bool>,
    fetched: Mutex<Vec<i64>>,
}

impl Host for App {
    fn access(&self, key: &str) -> Option<Access> {
        (key == KEY && *self.known.lock().unwrap()).then(Access::default)
    }

    fn answer(
        &self,
        session: &mut Session,
        access: &Access,
        line: &str,
        got: Option<&Got>,
    ) -> Answer {
        if line == "fetch" && got.is_none() {
            return Answer::Need(Need::Text(7));
        }
        session.answer(&self.store.lock().unwrap(), access, line, got)
    }

    async fn get(&self, _: &Access, need: Need) -> Got {
        tokio::time::sleep(Duration::from_millis(100)).await;
        if let Need::Text(message) = need {
            self.fetched.lock().unwrap().push(message);
        }
        Got::Text
    }
}

struct Profile(PathBuf);

impl Drop for Profile {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// Short: the path of a socket may have about a hundred letters.
fn profile(name: &str) -> Profile {
    let folder = std::env::temp_dir().join(format!("nv-{name}-{}", std::process::id()));
    std::fs::create_dir_all(&folder).unwrap();
    Profile(folder)
}

async fn app(profile: &Profile) -> Arc<App> {
    let app = Arc::new(App {
        store: Mutex::new(MailStore::in_memory().unwrap()),
        known: Mutex::new(true),
        fetched: Mutex::default(),
    });
    let (folder, host) = (profile.0.clone(), app.clone());
    tokio::spawn(async move { listen(&folder, host).await });
    for file in ["pipe", "socket"].iter().cycle().take(200) {
        if profile.0.join("agents").join(file).exists() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    app
}

struct Agent {
    to: tokio::io::WriteHalf<DuplexStream>,
    from: Lines<BufReader<ReadHalf<DuplexStream>>>,
}

fn agent(profile: &Profile) -> Agent {
    let (here, there) = tokio::io::duplex(1 << 16);
    let folder = profile.0.clone();
    tokio::spawn(async move {
        let (input, output) = tokio::io::split(there);
        relay(&folder, KEY, input, output).await
    });
    let (from, to) = tokio::io::split(here);
    let from = BufReader::new(from).lines();
    Agent { to, from }
}

impl Agent {
    async fn ask(&mut self, line: &str) -> Option<String> {
        self.to
            .write_all(format!("{line}\n").as_bytes())
            .await
            .unwrap();
        let answer = tokio::time::timeout(Duration::from_secs(10), self.from.next_line());
        answer.await.expect("an answer or the end").unwrap()
    }
}

#[tokio::test]
async fn lines_go_there_and_back_for_several_agents() {
    let profile = profile("several");
    let app = app(&profile).await;
    let mut agents: Vec<_> = (0..3).map(|_| agent(&profile)).collect();
    for agent in &mut agents {
        for _ in 0..2 {
            let answer = agent.ask(PING).await.unwrap();
            assert!(answer.contains(r#""result":{}"#), "{answer}");
        }
    }
    // A text is fetched once, and then the same line is answered.
    let answer = agents[0].ask("fetch").await.unwrap();
    assert!(answer.contains("-32700"));
    assert_eq!(*app.fetched.lock().unwrap(), [7]);
}

#[tokio::test]
async fn what_was_asked_before_the_input_ends_is_answered() {
    let profile = profile("last");
    let _app = app(&profile).await;
    let asked = format!("fetch\n{PING}");
    let mut answers = Vec::new();
    let done = relay(&profile.0, KEY, asked.as_bytes(), &mut answers);
    let done = tokio::time::timeout(Duration::from_secs(10), done).await;
    done.expect("an end").unwrap();
    let answers = String::from_utf8(answers).unwrap();
    let answers: Vec<_> = answers.lines().collect();
    assert_eq!(answers.len(), 2, "{answers:?}");
    assert!(answers[1].contains(r#""result":{}"#), "{answers:?}");
}

#[tokio::test]
async fn a_key_that_is_taken_away_ends_the_conversation() {
    let profile = profile("taken");
    let app = app(&profile).await;
    let mut agent = agent(&profile);
    assert!(agent.ask(PING).await.is_some());
    *app.known.lock().unwrap() = false;
    assert_eq!(agent.ask(PING).await, None);
}

#[tokio::test]
async fn a_wrong_key_and_a_closed_app_are_said() {
    let profile = profile("wrong");
    let come = async |key: &str| {
        let come = relay(&profile.0, key, tokio::io::empty(), tokio::io::sink());
        come.await
    };
    assert_eq!(come(KEY).await.unwrap_err().kind(), ErrorKind::NotFound);
    let _app = app(&profile).await;
    let refused = come("wrong").await.unwrap_err();
    assert_eq!(refused.kind(), ErrorKind::PermissionDenied);
    come(KEY).await.unwrap();
}
