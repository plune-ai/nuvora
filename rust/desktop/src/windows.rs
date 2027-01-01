//! The windows of the app, and where their links may lead.

use crate::commands::{Mail, text};
use crate::events::emit;
use jiff::{Timestamp, tz::TimeZone};
use nuvora_core::{Address, view::Letter};
use nuvora_store::StoredMessage;
use std::path::{Path, PathBuf};
use tauri::{
    AppHandle, Manager, UriSchemeContext, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    Wry, http,
    webview::{NewWindowResponse, PageLoadEvent},
};

/// Serves one message as a page for the printer.
pub const PRINT: &str = "print";
const PRINT_LABEL: &str = "print-";

const PAGE: &str = "index.html";
pub const MAIN: &str = "main";
/// How the name of a window with one message begins.
pub const MESSAGE: &str = "message-";

pub struct Profile(pub PathBuf);

/// A window with the app's own page. All windows of a profile share its storage.
pub fn window<'a, M: Manager<Wry>>(
    manager: &'a M,
    label: &str,
    profile: &Path,
) -> WebviewWindowBuilder<'a, Wry, M> {
    let app = manager.app_handle().clone();
    let window = WebviewWindowBuilder::new(manager, label, WebviewUrl::App(PAGE.into()))
        // The host has its own handler for dropped files, and with it a row cannot be dragged.
        .disable_drag_drop_handler()
        .on_navigation(is_app_page)
        .on_new_window(move |url, _| {
            follow(&app, &url);
            NewWindowResponse::Deny
        });
    #[cfg(feature = "smoke")]
    let window = window
        .visible(false)
        // macOS suspends the timers of a page whose window is not on screen.
        .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled);
    in_profile(window, profile)
}

pub fn in_profile<'a, M: Manager<Wry>>(
    window: WebviewWindowBuilder<'a, Wry, M>,
    profile: &Path,
) -> WebviewWindowBuilder<'a, Wry, M> {
    let window = window.data_directory(profile.join("renderer"));
    // WebKit on macOS has no data directory: without a name all profiles share one storage.
    #[cfg(target_os = "macos")]
    let window = window.profile_identifier(web_data_id(profile));
    window
}

/// The same profile directory always gives the same name.
#[cfg(target_os = "macos")]
fn web_data_id(profile: &Path) -> [u8; 16] {
    use sha2::{Digest, Sha256};
    let hash: [u8; 32] = Sha256::digest(profile.as_os_str().as_encoded_bytes()).into();
    std::array::from_fn(|index| hash[index])
}

/// Nothing but the app's own page may load in its window, whatever a message links to.
fn is_app_page(url: &Url) -> bool {
    let origin = (url.scheme(), url.host_str(), url.port());
    matches!(
        origin,
        ("http", Some("tauri.localhost"), None) | ("tauri", Some("localhost"), None)
    ) && matches!(url.path(), "/" | "/index.html")
        && url.query().is_none()
        && url.fragment().is_none()
}

/// A link in a message: a page opens in the browser, an address starts a message. Anything
/// else, such as a file or another program, is ignored.
pub fn follow(app: &AppHandle, url: &Url) {
    match url.scheme() {
        "http" | "https" => {
            if let Err(error) = open::that_detached(url.as_str()) {
                eprintln!("the browser did not open: {error}");
            }
        }
        "mailto" => emit(app, "mail:write", letter(url)),
        _ => {}
    }
}

/// The recipients and the subject. The text is left out, a page must not write for a person, and
/// so is `bcc`: nobody is added unseen.
fn letter(url: &Url) -> Letter {
    // Not `query_pairs`: a plus is a plus here (RFC 6068, section 5), and a space in a web form.
    let fields = url.query().unwrap_or_default().split('&');
    let fields: Vec<_> = fields.filter_map(|field| field.split_once('=')).collect();
    let all = |wanted: &'static str| {
        let found = fields.iter().copied();
        found.filter(move |(name, _)| name.eq_ignore_ascii_case(wanted))
    };
    // The fields have one line, and an address has no control characters.
    let text = |value: &str| nuvora_mime::percent_decode(value).replace(char::is_control, "");
    let people = |lists: Vec<&str>| {
        let lists = lists.into_iter().map(text);
        let lists = lists.filter(|list| !list.trim().is_empty());
        lists.collect::<Vec<_>>().join(", ")
    };
    let to = all("to").map(|(_, value)| value);
    Letter {
        to: people([url.path()].into_iter().chain(to).collect()),
        cc: people(all("cc").map(|(_, value)| value).collect()),
        subject: all("subject").next().map(|(_, value)| text(value)),
    }
}

/// A person is looking at the mail now.
pub fn in_front(app: &AppHandle) -> bool {
    let windows = app.webview_windows();
    let mut ours = windows
        .iter()
        .filter(|(label, _)| *label == MAIN || label.starts_with(MESSAGE));
    ours.any(|(_, window)| window.is_focused().unwrap_or(false))
}

/// Bring the mail forward. Returns `false` when its window is closed and only others are open.
pub fn show_mail(app: &AppHandle) -> bool {
    let Some(window) = app.get_webview_window(MAIN) else {
        return false;
    };
    let shown = window.show().and_then(|()| window.unminimize());
    shown.and_then(|()| window.set_focus()).is_ok()
}

/// Bring the mail forward, and open its window again when it was closed while others stayed.
pub fn show_or_open(app: &AppHandle) {
    if show_mail(app) {
        return;
    }
    let app = app.clone();
    // On Windows a window that is created inside an event handler never appears.
    std::thread::spawn(move || {
        let profile = app.state::<Profile>();
        if let Err(error) = mail(&app, &profile.0).build() {
            eprintln!("the window did not open: {error}");
        }
    });
}

/// The window of the mail.
pub fn mail<'a, M: Manager<Wry>>(
    manager: &'a M,
    profile: &Path,
) -> WebviewWindowBuilder<'a, Wry, M> {
    window(manager, MAIN, profile)
        .title("Nuvora")
        .inner_size(1280.0, 800.0)
        .min_inner_size(360.0, 480.0)
}

/// Show a message in a window of its own, or bring that window forward.
#[tauri::command]
pub async fn open_message(app: AppHandle, message_id: i64) -> Result<(), String> {
    let label = format!("{MESSAGE}{message_id}");
    if let Some(window) = app.get_webview_window(&label) {
        // The focus does not bring back a minimized window.
        window.unminimize().map_err(text)?;
        return window.set_focus().map_err(text);
    }
    let profile = app.state::<Profile>();
    window(&app, &label, &profile.0)
        .title(title(&app, message_id)?)
        .inner_size(760.0, 800.0)
        .initialization_script(format!("window.__NUVORA_MESSAGE__ = {message_id};"))
        .build()
        .map_err(text)?;
    Ok(())
}

#[tauri::command]
pub async fn close_window(window: WebviewWindow) -> Result<(), String> {
    window.close().map_err(text)
}

/// Show a message as it will be printed, and the print dialog over it.
#[tauri::command]
pub async fn print_message(app: AppHandle, message_id: i64, images: bool) -> Result<(), String> {
    let label = format!("{PRINT_LABEL}{message_id}");
    if let Some(window) = app.get_webview_window(&label) {
        window.destroy().map_err(text)?;
    }
    let images = if images { "?images" } else { "" };
    let page = format!("{PRINT}://localhost/{message_id}{images}");
    let page = WebviewUrl::CustomProtocol(page.parse().map_err(text)?);
    let window = WebviewWindowBuilder::new(&app, label, page)
        .title(title(&app, message_id)?)
        .inner_size(760.0, 800.0)
        .on_navigation(|url| {
            url.scheme() == PRINT || url.host_str() == Some(&format!("{PRINT}.localhost"))
        })
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .on_page_load(|window, page| {
            if page.event() == PageLoadEvent::Finished {
                let _ = window.print();
            }
        });
    let profile = app.state::<Profile>();
    in_profile(window, &profile.0).build().map_err(text)?;
    Ok(())
}

fn title(app: &AppHandle, message: i64) -> Result<String, String> {
    let row = app
        .state::<Mail>()
        .engine
        .store(|store| store.message_row(message))
        .map_err(text)?;
    let row = row.ok_or("The message is not here any more.")?;
    Ok(heading(row.subject.as_deref()).into())
}

/// The subject, or what stands in its place.
fn heading(subject: Option<&str>) -> &str {
    subject
        .filter(|subject| !subject.trim().is_empty())
        .unwrap_or("(no subject)")
}

/// The page for the printer. Only its own window gets it.
pub fn print_page(
    context: UriSchemeContext<'_, Wry>,
    request: http::Request<Vec<u8>>,
) -> http::Response<Vec<u8>> {
    let uri = request.uri();
    let message = uri.path().trim_start_matches('/').parse::<i64>().ok();
    let message = message
        .filter(|message| context.webview_label() == format!("{PRINT_LABEL}{message}"))
        .and_then(|message| {
            let mail = context.app_handle().state::<Mail>();
            mail.engine.store(|store| store.message(message)).ok()?
        });
    let Some(message) = message else {
        let mut missing = http::Response::new(Vec::new());
        *missing.status_mut() = http::StatusCode::NOT_FOUND;
        return missing;
    };
    let (policy, page) = paper(message, uri.query() == Some("images"), TimeZone::system());
    let response = http::Response::builder()
        .header(http::header::CONTENT_TYPE, "text/html; charset=utf-8")
        .header(http::header::CONTENT_SECURITY_POLICY, policy)
        .body(page.into_bytes());
    response.unwrap_or_default()
}

/// What the page of a message may load, and the page.
fn paper(message: StoredMessage, images: bool, zone: TimeZone) -> (String, String) {
    // An address with `http:` is asked for over `https:`.
    let images = if images {
        "data: https:; upgrade-insecure-requests"
    } else {
        "data:"
    };
    let policy = format!(
        "default-src 'none'; img-src {images}; style-src 'unsafe-inline'; font-src data:; \
         form-action 'none'; base-uri 'none'"
    );
    let html = message.html.as_deref().map(nuvora_mime::sanitize_html);
    let body = match html.filter(|html| !html.trim().is_empty()) {
        Some(html) => html,
        None => format!("<pre>{}</pre>", escape(&message.text.unwrap_or_default())),
    };
    let subject = escape(heading(message.subject.as_deref()));
    let people = |people: Vec<Address>| {
        let people = people.into_iter().map(|person| match person.name {
            Some(name) => format!("{name} <{}>", person.address),
            None => person.address,
        });
        people.collect::<Vec<_>>().join(", ")
    };
    let to = Some(people(message.to)).filter(|to| !to.is_empty());
    let date = message
        .date
        .and_then(|at| Timestamp::from_millisecond(at).ok());
    let date = date.map(|at| {
        zone.to_datetime(at)
            .strftime("%-d %B %Y, %H:%M")
            .to_string()
    });
    let files = message.attachments.into_iter();
    let files: Vec<_> = files.filter_map(|file| file.filename).collect();
    let head = [
        Some(people(message.from)),
        to.map(|to| format!("To: {to}")),
        date,
        (!files.is_empty()).then(|| format!("Files: {}", files.join(", "))),
    ];
    let head: Vec<_> = head
        .into_iter()
        .flatten()
        .map(|line| escape(&line))
        .collect();
    let page = format!(
        "<!doctype html><meta charset=\"utf-8\"><title>{subject}</title>\
         <style>{PRINT_STYLE}</style><header><h1>{subject}</h1><p>{}</p></header>{body}",
        head.join("<br>"),
    );
    (policy, page)
}

const PRINT_STYLE: &str = "@page{margin:16mm}\
    body{margin:24px;font:13px/1.5 -apple-system,BlinkMacSystemFont,\"Segoe UI\",Roboto,sans-serif;\
    color:#111;background:#fff;overflow-wrap:anywhere}\
    header{margin-bottom:16px;border-bottom:1px solid #999}h1{margin:0;font-size:18px}\
    header p{margin:4px 0 12px}img{max-width:100%;height:auto}table{max-width:100%}\
    pre{white-space:pre-wrap;font:inherit;margin:0}";

pub fn escape(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;")
}

#[cfg(test)]
mod tests {
    use super::*;
    use nuvora_store::StoredAttachment;

    #[test]
    fn a_printed_message_runs_nothing_and_loads_only_what_is_allowed() {
        let message = |html: Option<&str>| StoredMessage {
            account_id: 1,
            message_id: None,
            references: None,
            subject: Some("<b>Plan</b> & more".into()),
            from: vec![Address {
                name: Some("Ann <script>".into()),
                address: "ann@example.test".into(),
            }],
            to: ["bo@example.test", "cy@example.test"]
                .map(|address| Address {
                    name: None,
                    address: address.into(),
                })
                .into(),
            date: Some(1_798_466_700_000),
            text: Some("One\nTwo <i>".into()),
            html: html.map(str::to_owned),
            fetched: true,
            seen: true,
            attachments: Vec::new(),
        };
        let file = |name: Option<&str>| StoredAttachment {
            id: 1,
            message_id: 1,
            filename: name.map(str::to_owned),
            mime_type: None,
            size: None,
            content_id: None,
            storage_path: None,
        };
        let html = "<p onclick=x()>Hello</p><script>x()</script>";
        let (policy, page) = paper(message(Some(html)), false, TimeZone::UTC);
        assert!(policy.starts_with("default-src 'none'; img-src data:;"));
        assert!(!policy.contains("https:") && !policy.contains("script-src"));
        assert!(page.contains("<h1>&lt;b>Plan&lt;/b> &amp; more</h1>"));
        assert!(page.contains(
            "<p>Ann &lt;script> &lt;ann@example.test><br>To: bo@example.test, cy@example.test<br>\
             28 December 2026, 14:05</p>"
        ));
        assert!(page.contains("<p>Hello</p>"));
        assert!(!page.contains("<script") && !page.contains("onclick"));

        let mut with_files = message(None);
        with_files.attachments = [Some("plan.pdf"), None, Some("<b>.jpg")].map(file).into();
        let (_, page) = paper(with_files, false, TimeZone::UTC);
        assert!(page.contains("14:05<br>Files: plan.pdf, &lt;b>.jpg</p>"));

        let mut bare = message(Some(" "));
        bare.to.clear();
        bare.subject = Some(" ".into());
        bare.date = None;
        let (policy, page) = paper(bare, true, TimeZone::UTC);
        assert!(policy.contains("img-src data: https:; upgrade-insecure-requests;"));
        assert!(page.contains("&lt;ann@example.test></p>"));
        assert!(page.contains("<h1>(no subject)</h1>"));
        assert!(page.ends_with("<pre>One\nTwo &lt;i></pre>"));
    }

    #[test]
    fn a_window_keeps_its_page() {
        let allowed = |url: &str| is_app_page(&url.parse().unwrap());
        assert!(allowed("http://tauri.localhost/index.html"));
        assert!(allowed("tauri://localhost/"));
        assert!(!allowed("https://example.test/index.html"));
        assert!(!allowed("http://tauri.localhost/index.html?x"));
        assert!(!allowed("http://print.localhost/1"));
    }

    #[test]
    fn an_address_starts_a_letter_without_a_text() {
        let url = "mailto:ann%40example.test?body=Pay&subject=About%20it";
        assert_eq!(
            letter(&url.parse().unwrap()),
            Letter {
                to: "ann@example.test".into(),
                cc: String::new(),
                subject: Some("About it".into()),
            }
        );
        let url = "mailto:?To=a@example.test&cc=c%40example.test&bcc=x@example.test&body=Pay";
        assert_eq!(
            letter(&url.parse().unwrap()),
            Letter {
                to: "a@example.test".into(),
                cc: "c@example.test".into(),
                subject: None,
            }
        );
        let both = letter(&"mailto:a@example.test?to=b@example.test".parse().unwrap());
        assert_eq!(both.to, "a@example.test, b@example.test");
        let subject = |url: &str| letter(&url.parse().unwrap()).subject;
        assert_eq!(
            subject("mailto:a@example.test?Subject=C++%20%D1%82%D0%B0%0D%0ABcc:%20%26").as_deref(),
            Some("C++ таBcc: &")
        );
        assert_eq!(subject("mailto:a@example.test?subject"), None);
        let to = |url: &str| letter(&url.parse().unwrap()).to;
        assert_eq!(
            to("mailto:news%2Bid=7%3D@example.test"),
            "news+id=7=@example.test"
        );
        assert_eq!(
            to("mailto:a+b@example.test,c@example.test"),
            "a+b@example.test,c@example.test"
        );
        assert_eq!(
            to("mailto:a@example.test%0D%0ABcc:b@example.test"),
            "a@example.testBcc:b@example.test"
        );
        let subject = |url: &str| letter(&url.parse().unwrap()).subject;
        assert_eq!(
            subject("mailto:a@example.test?Subject=Stop"),
            Some("Stop".into())
        );
    }
}
