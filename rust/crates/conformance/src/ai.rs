//! A server with language models. The test says what it answers, byte for byte.

use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
};

#[derive(Default)]
pub struct AiState {
    /// Every request: its first line, headers and body.
    pub requests: Vec<String>,
    /// How many connections the client has closed.
    pub closed: usize,
}

pub struct FakeAi {
    /// With the scheme and the port, without a path.
    pub address: String,
    state: Arc<Mutex<AiState>>,
}

impl FakeAi {
    /// Without TLS, as such a server on one's own computer.
    pub async fn start(answer: impl Fn(&str) -> String + Send + Sync + 'static) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("a free port");
        let address = format!("http://{}", listener.local_addr().expect("address"));
        let state = Arc::<Mutex<AiState>>::default();
        let (answer, shared) = (Arc::new(answer), state.clone());
        tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                let (answer, state) = (answer.clone(), shared.clone());
                tokio::spawn(async move {
                    serve(stream, answer.as_ref(), &state).await;
                    lock(&state).closed += 1;
                });
            }
        });
        Self { address, state }
    }

    pub fn state(&self) -> MutexGuard<'_, AiState> {
        lock(&self.state)
    }
}

/// A whole answer.
pub fn whole(status: &str, body: &str) -> String {
    format!(
        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
        body.len()
    )
}

/// The beginning of an answer that comes by events, one for each of `data`. It never ends.
pub fn events(data: &[&str]) -> String {
    let mut answer = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n\
                      Transfer-Encoding: chunked\r\n\r\n"
        .to_owned();
    for data in data {
        let event = format!("data: {data}\n\n");
        answer += &format!("{:x}\r\n{event}\r\n", event.len());
    }
    answer
}

fn lock(state: &Mutex<AiState>) -> MutexGuard<'_, AiState> {
    state.lock().unwrap_or_else(PoisonError::into_inner)
}

async fn serve(
    mut stream: TcpStream,
    answer: &(dyn Fn(&str) -> String + Sync),
    state: &Mutex<AiState>,
) {
    let mut came = Vec::new();
    loop {
        while let Some(length) = length(&came) {
            let request = String::from_utf8_lossy(&came[..length]).into_owned();
            came.drain(..length);
            let answer = answer(&request);
            lock(state).requests.push(request);
            if stream.write_all(answer.as_bytes()).await.is_err() {
                return;
            }
        }
        match stream.read_buf(&mut came).await {
            Ok(0) | Err(_) => return,
            Ok(_) => {}
        }
    }
}

/// How long the first request is, when all of it is here.
fn length(came: &[u8]) -> Option<usize> {
    let head = came.windows(4).position(|end| end == b"\r\n\r\n")? + 4;
    let headers = String::from_utf8_lossy(&came[..head]).to_lowercase();
    let body = headers
        .lines()
        .find_map(|line| line.strip_prefix("content-length:")?.trim().parse().ok())
        .unwrap_or(0);
    (came.len() >= head + body).then_some(head + body)
}
