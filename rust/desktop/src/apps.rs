//! Web apps in windows of their own. Such a page is a stranger here: it has its own cookies,
//! the host answers none of its calls because no capability names its window, and nothing but
//! notifications is granted to it.

use crate::{
    commands::{Mail, text},
    events::emit,
    windows::{Profile, follow, in_profile},
};
use nuvora_core::view::{AppUnread, WebApp};
use std::path::{Path, PathBuf};
use tauri::{
    AppHandle, Manager, State, Url, WebviewUrl, WebviewWindowBuilder, WindowEvent,
    webview::{NewWindowResponse, PermissionKind, PermissionResponse},
};

fn label(id: &str) -> String {
    format!("app-{id}")
}

fn directory(profile: &Path) -> PathBuf {
    profile.join("apps")
}

/// The address of an app as a person writes it. Only `https`: anybody on the way could read
/// and change a page without it.
fn address(text: &str) -> Result<Url, String> {
    let text = text.trim();
    let url = match text.contains("://") {
        true => Url::parse(text),
        false => Url::parse(&format!("https://{text}")),
    };
    url.ok()
        .filter(|url| url.scheme() == "https" && url.has_host())
        .ok_or_else(|| "The address must start with https://".into())
}

/// Where the window of an app may go. The last two are parts of a page it already shows.
fn may_open(url: &Url) -> bool {
    matches!(url.scheme(), "https" | "about" | "blob")
}

/// `(3) Slack`: web apps say in the title how much is unread.
fn unread(title: &str) -> i64 {
    let count = title.trim().strip_prefix('(');
    let count = count.and_then(|rest| rest.split_once(')'));
    count.map_or(0, |(count, _)| {
        count.trim_end_matches('+').parse().unwrap_or(0).max(0)
    })
}

#[tauri::command(async)]
pub fn list_apps(mail: State<'_, Mail>) -> Result<Vec<WebApp>, String> {
    mail.engine.store(|store| store.web_apps()).map_err(text)
}

#[tauri::command(async)]
pub fn save_app(host: AppHandle, mail: State<'_, Mail>, mut app: WebApp) -> Result<(), String> {
    app.name = app.name.trim().into();
    if app.name.is_empty() {
        return Err("Give the app a name.".into());
    }
    app.url = address(&app.url)?.into();
    app.icon = app.icon.trim().into();
    let address = || {
        let apps = mail.engine.store(|store| store.web_apps()).map_err(text)?;
        let known = apps.into_iter().find(|known| known.id == app.id);
        Ok::<_, String>(known.map(|known| known.url))
    };
    let before = address()?;
    mail.engine
        .store(|store| store.save_web_app(&app))
        .map_err(text)?;
    let moved = address()? != before;
    match app.id {
        // It must not go on running where nobody can reach it, or at the old address.
        Some(id) if !app.enabled || moved => close(&host, &id),
        _ => Ok(()),
    }
}

#[tauri::command(async)]
pub fn delete_app(host: AppHandle, mail: State<'_, Mail>, app_id: String) -> Result<(), String> {
    mail.engine
        .store(|store| store.delete_web_app(&app_id))
        .map_err(text)?;
    close(&host, &app_id)
}

fn close(host: &AppHandle, id: &str) -> Result<(), String> {
    match host.get_webview_window(&label(id)) {
        Some(window) => window.destroy().map_err(text),
        None => Ok(()),
    }
}

/// Show an app, or bring its window forward.
#[tauri::command]
pub async fn open_app(host: AppHandle, app_id: String) -> Result<(), String> {
    let label = label(&app_id);
    if let Some(window) = host.get_webview_window(&label) {
        window.unminimize().map_err(text)?;
        return window.set_focus().map_err(text);
    }
    let apps = host.state::<Mail>().engine.store(|store| store.web_apps());
    let app = apps.map_err(text)?.into_iter();
    let app = app.filter(|app| app.enabled);
    let app = app.into_iter().find(|app| app.id.as_ref() == Some(&app_id));
    let app = app.ok_or("The app is not here any more.")?;

    let page = WebviewUrl::External(address(&app.url)?);
    let links = host.clone();
    let id = app_id.clone();
    let window = WebviewWindowBuilder::new(&host, label, page)
        .title(app.name)
        .inner_size(1000.0, 760.0)
        // Files are dropped on the page, not on the host.
        .disable_drag_drop_handler()
        .on_navigation(may_open)
        .on_new_window(move |url, _| {
            follow(&links, &url);
            NewWindowResponse::Deny
        })
        .on_permission_request(|_, kind| match kind {
            PermissionKind::Notifications => PermissionResponse::Allow,
            _ => PermissionResponse::Deny,
        })
        .on_document_title_changed(move |window, title| {
            let app_id = id.clone();
            let count = unread(&title);
            emit(
                window.app_handle(),
                "app:unread",
                AppUnread { app_id, count },
            );
        });
    let profile = host.state::<Profile>();
    let window = in_profile(window, &directory(&profile.0).join(&app_id));
    let window = window.build().map_err(text)?;
    window.on_window_event(move |event| {
        if let WindowEvent::Destroyed = event {
            let app_id = app_id.clone();
            emit(&host, "app:unread", AppUnread { app_id, count: 0 });
        }
    });
    Ok(())
}

/// At the start, delete the cookies of apps that are deleted: while a window closes, its files
/// are still in use. WebKit on macOS keeps them elsewhere, and there they stay.
pub fn forget_deleted(profile: &Path, apps: &[WebApp]) {
    let Ok(found) = std::fs::read_dir(directory(profile)) else {
        return;
    };
    for entry in found.flatten() {
        let name = entry.file_name();
        if !apps.iter().any(|app| app.id.as_deref() == name.to_str()) {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_app_is_a_page_on_https() {
        let address = |text| address(text).map(String::from);
        assert_eq!(
            address(" chat.example.test/a ").unwrap(),
            "https://chat.example.test/a"
        );
        for bad in [
            "http://a.test",
            "file:///c:/x",
            "javascript:x",
            "",
            "https://",
        ] {
            assert!(address(bad).is_err(), "{bad}");
        }
        let may = |url: &str| may_open(&url.parse().unwrap());
        assert!(may("https://a.test/") && may("about:blank"));
        assert!(!may("http://tauri.localhost/index.html"));
        assert!(!may("tauri://localhost/") && !may("file:///c:/x"));
    }

    #[test]
    fn the_title_says_how_much_is_unread() {
        assert_eq!(unread("(3) Slack | general"), 3);
        assert_eq!(unread(" (99+) Chat"), 99);
        assert_eq!(unread("WhatsApp"), 0);
        assert_eq!(unread("(new) Chat"), 0);
        assert_eq!(unread("(-4) Chat"), 0);
    }
}
