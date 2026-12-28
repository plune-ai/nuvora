use nuvora_assistant::{Assistant, Error};
use nuvora_conformance::{FakeAi, events, whole};
use nuvora_core::view::AssistantProvider::{self as Provider, Anthropic, OpenAi, OpenRouter, Own};
use std::time::Duration;

const KEY: &str = "sk-secret-1";

fn at(server: &FakeAi, provider: Provider) -> Assistant {
    Assistant::at(provider, &format!("{}/v1", server.address), Some(KEY)).unwrap()
}

/// What came, and how it ended.
async fn ask(assistant: &Assistant) -> (String, Result<(), Error>) {
    let mut text = String::new();
    let end = assistant.write("small", "Be brief.", "Привіт", |more| text += more);
    let end = end.await;
    (text, end)
}

async fn says(provider: Provider, data: &'static [&'static str]) -> (String, Result<(), Error>) {
    let server = FakeAi::start(move |_| events(data)).await;
    ask(&at(&server, provider)).await
}

const ANTHROPIC: [&str; 6] = [
    r#"{"type":"message_start","message":{"content":[]}}"#,
    r#"{"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"hidden"}}"#,
    r#"{"type":"ping"}"#,
    r#"{"type":"content_block_delta","delta":{"type":"text_delta","text":"Добрий "}}"#,
    r#"{"type":"content_block_delta","delta":{"type":"text_delta","text":"день"}}"#,
    r#"{"type":"message_stop"}"#,
];
const OPENAI: [&str; 4] = [
    r#"{"choices":[{"delta":{"role":"assistant","content":""},"finish_reason":null}]}"#,
    r#"{"choices":[{"delta":{"content":"Добрий "},"finish_reason":null}]}"#,
    r#"{"choices":[{"delta":{"content":"день"},"finish_reason":null}]}"#,
    r#"{"choices":[{"delta":{},"finish_reason":"stop"}]}"#,
];

#[tokio::test]
async fn every_provider_is_asked_in_its_own_way() {
    for (provider, data, first, key, limit) in [
        (
            Anthropic,
            &ANTHROPIC[..],
            "POST /v1/messages ",
            "x-api-key: sk-secret-1",
            r#""max_tokens""#,
        ),
        (
            OpenAi,
            &OPENAI[..],
            "POST /v1/chat/completions ",
            "authorization: Bearer sk-secret-1",
            r#""max_completion_tokens""#,
        ),
        (
            OpenRouter,
            &OPENAI[..],
            "POST /v1/chat/completions ",
            "authorization: Bearer sk-secret-1",
            r#""max_tokens""#,
        ),
    ] {
        let server = FakeAi::start(move |_| events(data)).await;
        let (text, end) = ask(&at(&server, provider)).await;
        assert_eq!(
            (text.as_str(), end),
            ("Добрий день", Ok(())),
            "{provider:?}"
        );
        let request = server.state().requests[0].clone();
        assert!(request.starts_with(first), "{request}");
        for part in [key, limit, r#""stream":true"#, "Be brief.", "Привіт"] {
            assert!(request.contains(part), "{provider:?} without {part}");
        }
        let version = request.contains("anthropic-version: ");
        assert_eq!(version, provider == Anthropic);
    }
}

#[tokio::test]
async fn an_own_server_needs_no_key() {
    let server = FakeAi::start(|_| whole("200 OK", r#"{"data":[{"id":"b"},{"id":"a"}]}"#)).await;
    let own = Assistant::new(Own, &format!("{}/v1/", server.address), None).unwrap();
    assert_eq!(own.models().await.unwrap(), ["a", "b"]);
    let request = server.state().requests[0].to_lowercase();
    assert!(request.starts_with("get /v1/models "));
    assert!(!request.contains("authorization"));

    let none = FakeAi::start(|_| whole("200 OK", r#"{"data":null}"#)).await;
    assert!(at(&none, Own).models().await.unwrap().is_empty());
}

#[tokio::test]
async fn the_list_has_what_can_write_and_openrouter_is_asked_about_the_key() {
    let list = r#"{"data":[{"id":"gpt-z"},{"id":"whisper-1"},{"id":"gpt-a"},{"id":"gpt-image"}]}"#;
    let server = FakeAi::start(move |_| whole("200 OK", list)).await;
    assert_eq!(
        at(&server, OpenAi).models().await.unwrap(),
        ["gpt-a", "gpt-z"]
    );
    // The order of Anthropic says which is new.
    assert_eq!(at(&server, Anthropic).models().await.unwrap()[0], "gpt-z");

    let open = FakeAi::start(move |request| match request.starts_with("GET /v1/key ") {
        true => whole("401 Unauthorized", "{}"),
        false => whole("200 OK", list),
    })
    .await;
    assert_eq!(at(&open, OpenRouter).models().await, Err(Error::Refused));
}

#[tokio::test]
async fn a_failure_has_its_own_words_and_never_the_key() {
    for (status, body, expected) in [
        ("401 Unauthorized", "{}", Error::Refused),
        ("402 Payment Required", "{}", Error::Unpaid),
        ("403 Forbidden", "not json", Error::Forbidden),
        (
            "429 Too Many Requests",
            r#"{"error":{"code":"rate_limit_exceeded"}}"#,
            Error::TooMany,
        ),
        (
            "429 Too Many Requests",
            r#"{"error":{"type":"insufficient_quota"}}"#,
            Error::Unpaid,
        ),
        (
            "429 Too Many Requests",
            r#"{"error":{"type":"rate_limit_error","details":{"error_code":"enforced_spend_limit_reached"}}}"#,
            Error::Unpaid,
        ),
        ("529 Overloaded", "{}", Error::Busy),
        ("302 Found", "", Error::Other(302, String::new())),
        (
            "404 Not Found",
            r#"{"error":{"message":"no such model"}}"#,
            Error::Other(404, "no such model".into()),
        ),
    ] {
        let server = FakeAi::start(move |_| whole(status, body)).await;
        let (_, end) = ask(&at(&server, OpenAi)).await;
        assert_eq!(end, Err(expected.clone()), "{status} {body}");
        let told = expected.tell("OpenAI");
        assert!(!told.contains(KEY) && !format!("{expected:?}").contains(KEY));
    }
    assert_eq!(
        Error::Refused.tell("OpenAI"),
        "OpenAI refused this key. Check that it is copied whole and still active."
    );
    let nobody = Assistant::at(Own, "http://127.0.0.1:1/v1", None).unwrap();
    assert_eq!(nobody.models().await, Err(Error::Network));
}

#[tokio::test]
async fn an_answer_that_breaks_off_is_not_a_whole_one() {
    let begun = r#"{"choices":[{"delta":{"content":"Half"}}]}"#;
    let limit = r#"{"choices":[{"delta":{},"finish_reason":"length"}]}"#;
    let error = r#"{"error":{"code":429,"message":"wait"},"choices":[{"finish_reason":"error"}]}"#;
    for (last, expected) in [(limit, Error::CutOff), (error, Error::TooMany)] {
        let server = FakeAi::start(move |_| events(&[begun, last])).await;
        let (text, end) = ask(&at(&server, OpenRouter)).await;
        assert_eq!((text.as_str(), end), ("Half", Err(expected)));
    }
    // The last chunk closes the answer, and nothing in it said that it is over.
    let server = FakeAi::start(move |_| events(&[begun]) + "0\r\n\r\n").await;
    let (text, end) = ask(&at(&server, Own)).await;
    assert_eq!((text.as_str(), end), ("Half", Err(Error::Network)));

    let refusal = &[r#"{"type":"message_delta","delta":{"stop_reason":"refusal"}}"#];
    assert_eq!(says(Anthropic, refusal).await.1, Err(Error::Declined));
    let busy = &[r#"{"type":"error","error":{"type":"overloaded_error"}}"#];
    assert_eq!(says(Anthropic, busy).await.1, Err(Error::Busy));
    assert_eq!(says(Own, &["[DONE]"]).await.1, Err(Error::Empty));
}

#[tokio::test]
async fn stopping_closes_the_connection() {
    // The server has begun and would go on for ever.
    let server = FakeAi::start(|_| events(&OPENAI[..2])).await;
    let assistant = at(&server, OpenAi);
    let (began, mut begun) = tokio::sync::mpsc::unbounded_channel();
    let writing = tokio::spawn(async move {
        let send = |text: &str| began.send(text.to_owned()).unwrap();
        assistant.write("small", "", "Hello", send).await
    });
    assert_eq!(begun.recv().await.unwrap(), "Добрий ");
    assert_eq!(server.state().closed, 0);
    writing.abort();
    tokio::time::timeout(Duration::from_secs(5), async {
        while server.state().closed == 0 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("the connection stays open");
}

#[tokio::test(start_paused = true)]
async fn silence_ends_with_a_timeout() {
    let server = FakeAi::start(|_| String::new()).await;
    let list = at(&server, OpenAi).models().await;
    assert_eq!(list, Err(Error::Timeout));
    let (_, end) = ask(&at(&server, OpenAi)).await;
    assert_eq!(end, Err(Error::Timeout));
}
