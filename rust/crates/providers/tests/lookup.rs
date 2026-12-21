use nuvora_providers::{Source, resolve_at};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
};

async fn serve(status: &'static str, body: String) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/", listener.local_addr().unwrap());
    tokio::spawn(async move {
        while let Ok((mut socket, _)) = listener.accept().await {
            let _ = socket.read(&mut [0; 4096]).await;
            let head = format!(
                "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body.len()
            );
            let _ = socket.write_all(head.as_bytes()).await;
            let _ = socket.write_all(body.as_bytes()).await;
        }
    });
    url
}

#[tokio::test]
async fn an_unknown_domain_is_looked_up_and_every_failure_leaves_manual_entry() {
    let http = nuvora_net::http().unwrap();
    let entry = "<c><incomingServer type=\"imap\"><hostname>imap.example.test</hostname>\
                 <port>993</port><socketType>SSL</socketType></incomingServer></c>";
    let good = serve("200 OK", entry.into()).await;
    let settings = resolve_at(&http, &good, "ann@example.test").await.unwrap();
    assert_eq!(settings.source, Source::Ispdb);
    assert_eq!(settings.imap.unwrap().host, "imap.example.test");
    assert_eq!(settings.smtp, None);

    let missing = serve("404 Not Found", entry.into()).await;
    let huge = serve("200 OK", format!("<c>{}</c>", " ".repeat(300 * 1024))).await;
    for url in [&missing, &huge, "http://127.0.0.1:1/"] {
        assert_eq!(resolve_at(&http, url, "ann@example.test").await, None);
    }
    // The database is down, and a known provider still resolves.
    let known = resolve_at(&http, "http://127.0.0.1:1/", "ann@gmail.com").await;
    assert_eq!(known.unwrap().source, Source::BuiltIn);
}
