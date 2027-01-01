//! The agent of these tests is this file itself, started once more by the client.

use nuvora_assistant::{Agent, Error};
use serde_json::{Value, json};
use std::{
    env, fs,
    io::{Write, stdin, stdout},
    path::Path,
    process::Command,
    thread::sleep,
    time::{Duration, Instant},
};

const MARK: &str = "play:";

fn agent(play: &str, more: &str) -> Agent {
    let this = env::current_exe().unwrap();
    let command = format!(
        "\"{}\" --exact the_agent_itself --nocapture --test-threads=1 {MARK}{play} \"{MARK}{more}\"",
        this.display()
    );
    Agent::new(&command).unwrap()
}

async fn write(play: &str, more: &str, model: &str) -> (String, Result<(), Error>) {
    let mut text = String::new();
    let agent = agent(play, more);
    let end = agent.write(model, "Be brief.", "Привіт\nWorld", |more| {
        text += more
    });
    let end = end.await;
    (text, end)
}

fn say(message: Value) {
    println!("{message}");
    stdout().flush().unwrap();
}

fn update(update: Value) {
    say(
        json!({ "jsonrpc": "2.0", "method": "session/update", "params": { "sessionId": "s", "update": update } }),
    );
}

fn chunk(text: &str) {
    update(
        json!({ "sessionUpdate": "agent_message_chunk", "content": { "type": "text", "text": text } }),
    );
}

/// Does nothing in a usual run.
#[test]
fn the_agent_itself() {
    let mut plays = env::args().filter_map(|one| one.strip_prefix(MARK).map(str::to_owned));
    let (Some(play), Some(more)) = (plays.next(), plays.next()) else {
        return;
    };
    if play == "child" {
        // What an agent has started: it writes on for as long as it lives.
        for beat in 0..600 {
            fs::write(&more, beat.to_string()).unwrap();
            sleep(Duration::from_millis(100));
        }
        return;
    }
    // The test runner has begun a line with the name of this test.
    println!();
    let mut heard = Vec::new();
    let mut lines = stdin().lines();
    while let Some(line) = lines.next() {
        let message: Value = serde_json::from_str(&line.unwrap()).unwrap();
        let method = message["method"].as_str().unwrap_or("answer").to_owned();
        let done = |result| say(json!({ "jsonrpc": "2.0", "id": message["id"], "result": result }));
        heard.push(match method.as_str() {
            "session/set_config_option" => format!("{method} {}", message["params"]["value"]),
            "answer" => format!("{method} {}", message["error"]["code"]),
            "session/delete" => format!("{method} {}", message["params"]["sessionId"]),
            _ => method.clone(),
        });
        if !more.is_empty() && play != "parent" {
            fs::write(&more, heard.join("\n")).unwrap();
        }
        match method.as_str() {
            _ if play == "silent" => {}
            "initialize" => {
                assert_eq!(message["params"]["clientCapabilities"]["terminal"], false);
                let version = if play == "old" { 0 } else { 1 };
                let can = json!({ "sessionCapabilities": { "delete": {} } });
                done(json!({ "protocolVersion": version, "agentCapabilities": can }));
            }
            "session/new" if play == "stranger" => say(json!({ "jsonrpc": "2.0",
                "id": message["id"], "error": { "code": -32000, "message": "Sign in" } })),
            "session/new" => {
                let folder = message["params"]["cwd"].as_str().unwrap();
                assert_eq!(fs::read_dir(folder).unwrap().count(), 0);
                heard.push(folder.to_owned());
                done(json!({ "sessionId": "s", "configOptions": [
                    { "id": "model", "category": "model", "options": [{ "value": "big" }, { "value": "small" }] },
                    { "id": "mode", "category": "mode", "options": [{ "value": "build" }, { "value": "plan" }] },
                ] }));
            }
            "session/prompt" => match play.as_str() {
                "answer" => {
                    let text = message["params"]["prompt"][0]["text"].as_str().unwrap();
                    assert_eq!(text, "Be brief.\n\nПривіт\nWorld");
                    println!("A line that is no message.");
                    update(
                        json!({ "sessionUpdate": "agent_thought_chunk", "content": { "text": "hidden" } }),
                    );
                    chunk("Добрий ");
                    // Files were not offered, so it has to hear no.
                    say(
                        json!({ "jsonrpc": "2.0", "id": 77, "method": "fs/read_text_file", "params": {} }),
                    );
                    let no = lines.next().unwrap().unwrap();
                    assert!(no.contains("-32601") && no.contains("77"), "{no}");
                    chunk("день");
                    done(json!({ "stopReason": "end_turn" }));
                }
                "permission" => {
                    chunk("I will ");
                    say(
                        json!({ "jsonrpc": "2.0", "id": 5, "method": "session/request_permission", "params": {} }),
                    );
                }
                "tool" => {
                    update(
                        json!({ "sessionUpdate": "tool_call", "toolCallId": "1", "kind": "execute" }),
                    );
                }
                "waits" => chunk("One"),
                "gone" => {
                    chunk("Half");
                    return;
                }
                "endless" => {
                    let chunk = "x".repeat(70_000);
                    loop {
                        print!("{chunk}");
                    }
                }
                "parent" => {
                    let this = env::current_exe().unwrap();
                    let same = ["--exact", "the_agent_itself", "--nocapture"];
                    let plays = [format!("{MARK}child"), format!("{MARK}{more}")];
                    Command::new(this).args(same).args(plays).status().unwrap();
                }
                stop => done(json!({ "stopReason": stop })),
            },
            _ => done(json!({})),
        }
    }
}

#[tokio::test]
async fn an_answer_comes_in_parts_and_nothing_stays_with_the_agent() {
    let folder = tempfile::tempdir().unwrap();
    let heard = folder.path().join("heard");
    let (text, end) = write("answer", heard.to_str().unwrap(), "small").await;
    assert_eq!((text.as_str(), end), ("Добрий день", Ok(())));
    let heard = fs::read_to_string(heard).unwrap();
    let mut heard: Vec<_> = heard.lines().collect();
    assert!(!Path::new(heard.remove(2)).exists());
    assert_eq!(
        heard.join("\n"),
        "initialize\nsession/new\nsession/set_config_option \"small\"\n\
         session/set_config_option \"plan\"\nsession/prompt\nsession/delete \"s\""
    );
}

/// The one that was stopped does not hear it: it could go on with a tool.
#[tokio::test]
async fn a_stopped_agent_is_started_again_to_forget_the_mail() {
    for play in ["tool", "gone", "waits"] {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("heard");
        let agent = agent(play, file.to_str().unwrap());
        let came = tokio::sync::Notify::new();
        tokio::select! {
            end = agent.write("", "", "", |_| came.notify_one()) => assert!(end.is_err(), "{play}"),
            // The person stops it.
            () = came.notified(), if play == "waits" => {}
        }
        let end = Instant::now() + Duration::from_secs(30);
        let heard = || fs::read_to_string(&file).unwrap_or_default();
        while heard() != "initialize\nsession/delete \"s\"" {
            assert!(Instant::now() < end, "{play}: {}", heard());
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }
}

#[tokio::test]
async fn the_models_are_those_of_the_agent() {
    assert_eq!(
        agent("end_turn", "").models().await.unwrap(),
        ["big", "small"]
    );
}

#[tokio::test]
async fn every_other_end_has_its_reason() {
    for (play, model, text, reason) in [
        ("stranger", "", "", Error::SignIn),
        ("old", "", "", Error::Protocol),
        ("permission", "", "I will ", Error::Tool),
        ("tool", "", "", Error::Tool),
        ("gone", "", "Half", Error::Closed),
        ("endless", "", "", Error::Protocol),
        ("end_turn", "", "", Error::Empty),
        ("max_tokens", "", "", Error::CutOff),
        ("refusal", "", "", Error::Declined),
        ("end_turn", "gone", "", Error::NoModel),
    ] {
        let (came, end) = write(play, "", model).await;
        assert_eq!((came.as_str(), end), (text, Err(reason)), "{play} {model}");
    }
}

#[tokio::test]
async fn an_agent_that_says_nothing_is_not_waited_for_without_end() {
    let agent = agent("silent", "").silence(Duration::from_millis(300));
    let end = agent.write("", "", "", |_| ()).await;
    assert_eq!(end, Err(Error::Timeout));
}

/// The last number that the program of the agent wrote.
fn beat(file: &Path) -> Option<u32> {
    fs::read_to_string(file).ok()?.parse().ok()
}

#[tokio::test]
async fn stopping_stops_what_the_agent_has_started_too() {
    let folder = tempfile::tempdir().unwrap();
    let file = folder.path().join("beat");
    let agent = agent("parent", file.to_str().unwrap());
    let work = agent.write("", "", "", |_| ());
    let alive = async {
        let end = Instant::now() + Duration::from_secs(30);
        while beat(&file).is_none_or(|beat| beat < 2) {
            assert!(Instant::now() < end, "it never started");
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    };
    tokio::select! {
        end = work => panic!("it ended: {end:?}"),
        () = alive => {}
    }
    tokio::time::sleep(Duration::from_millis(500)).await;
    let last = fs::read_to_string(&file).unwrap();
    tokio::time::sleep(Duration::from_millis(1000)).await;
    assert_eq!(fs::read_to_string(&file).unwrap(), last);
}
