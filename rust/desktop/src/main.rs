#![cfg_attr(target_os = "windows", windows_subsystem = "windows")]

mod commands;
mod events;
#[cfg(feature = "smoke")]
mod smoke;

use commands::Mail;
use nuvora_auth::{Auth, SecretStore};
use nuvora_net::Tls;
use nuvora_store::MailStore;
use nuvora_sync::Engine;
use std::{
    error::Error,
    fs::File,
    io::Read,
    path::{Path, PathBuf},
    sync::Arc,
};
use tauri::{Manager, Url, WebviewUrl, WebviewWindowBuilder, webview::NewWindowResponse};

type Window<'a> = WebviewWindowBuilder<'a, tauri::Wry, tauri::App>;

/// What differs between the real app and the smoke run.
struct Setup {
    profile: PathBuf,
    tls: Tls,
    secrets: Arc<dyn SecretStore>,
    window: Box<dyn FnOnce(Window<'_>) -> Window<'_>>,
}

/// The profile belongs to one process: two engines would send queued mail twice.
struct ProfileLock(#[allow(dead_code)] File);

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            commands::autoconfig,
            commands::test_connection,
            commands::add_account,
            commands::connect_provider,
            commands::change_password,
            commands::remove_account,
            commands::list_accounts,
            commands::list_lane,
            commands::list_folder,
            commands::list_label,
            commands::lane_counts,
            commands::search,
            commands::search_attachments,
            commands::thread,
            commands::message_body,
            commands::reply_context,
            commands::download_attachment,
            commands::attachment_bytes,
            commands::export_message,
            commands::send_message,
            commands::pick_attachments,
            commands::draft_files,
            commands::save_draft,
            commands::delete_draft,
            commands::schedule_send,
            commands::list_scheduled,
            commands::cancel_scheduled,
            commands::list_unsent,
            commands::retry_send,
            commands::set_flags,
            commands::set_label,
            commands::snooze,
            commands::move_message,
            commands::move_to_folder,
            commands::create_folder,
            commands::rename_folder,
            commands::delete_folder,
            commands::cancel_sync,
            commands::network_changed,
        ])
        .setup(|app| {
            let started = setup(app).and_then(|setup| start(app, setup));
            if let Err(error) = &started {
                eprintln!("{error}");
                // Without a window this message is the only thing a person would see.
                #[cfg(not(feature = "smoke"))]
                rfd::MessageDialog::new()
                    .set_title("Nuvora")
                    .set_description(error.to_string())
                    .set_level(rfd::MessageLevel::Error)
                    .show();
                std::process::exit(1);
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("the desktop runtime starts");
}

#[cfg(feature = "smoke")]
use smoke::setup;

#[cfg(not(feature = "smoke"))]
fn setup(app: &tauri::App) -> Result<Setup, Box<dyn Error>> {
    Ok(Setup {
        // Another directory is another profile, for trying things without touching real mail.
        profile: match std::env::var_os("NUVORA_PROFILE") {
            Some(directory) => directory.into(),
            None => app.path().app_local_data_dir()?,
        },
        tls: Tls::system()?,
        secrets: Arc::new(nuvora_auth::Keyring::new("Nuvora")),
        window: Box::new(|window| window),
    })
}

fn start(app: &mut tauri::App, setup: Setup) -> Result<(), Box<dyn Error>> {
    let Setup {
        profile,
        tls,
        secrets,
        window,
    } = setup;
    std::fs::create_dir_all(&profile)?;
    let lock = File::create(profile.join("lock"))?;
    lock.try_lock()
        .map_err(|_| "Nuvora is already running with this profile.")?;
    app.manage(ProfileLock(lock));

    let http = nuvora_net::http()?;
    let store = MailStore::open_profile(profile.join("mail.sqlite"))?;
    let engine = Engine::new(
        store,
        tls.clone(),
        Auth::new(secrets, http.clone()),
        profile.join("attachments"),
    );
    app.manage(Mail::new(engine.clone(), tls, http));
    events::forward(app.handle().clone(), &engine);
    tauri::async_runtime::block_on(async { engine.run() })?;

    // The Leptos interface, until it replaces the other one.
    let page = if std::env::args().any(|argument| argument == "--new-ui") {
        "ui/index.html"
    } else {
        "index.html"
    };
    let mut main = WebviewWindowBuilder::new(app, "main", WebviewUrl::App(page.into()))
        .title("Nuvora")
        .inner_size(1280.0, 800.0)
        .data_directory(profile.join("renderer"))
        // The host has its own handler for dropped files, and with it a row cannot be dragged.
        .disable_drag_drop_handler()
        .on_navigation(is_app_page)
        .on_new_window(|_, _| NewWindowResponse::Deny);
    // WebKit on macOS has no data directory: without a name all profiles share one storage.
    #[cfg(target_os = "macos")]
    {
        main = main.profile_identifier(web_data_id(&profile));
    }
    if let Some(script) = legacy_theme_script(&profile) {
        main = main.initialization_script(script);
    }
    window(main).build()?;
    Ok(())
}

/// The same profile directory always gives the same name.
#[cfg(target_os = "macos")]
fn web_data_id(profile: &std::path::Path) -> [u8; 16] {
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
    ) && matches!(url.path(), "/" | "/index.html" | "/ui/index.html")
        && url.query().is_none()
        && url.fragment().is_none()
}

/// The theme of the earlier app, from a small file it exports. Only two exact texts are
/// accepted, so nothing from the file can become script.
fn legacy_theme_script(profile: &Path) -> Option<String> {
    let mut contents = String::new();
    File::open(profile.join("legacy-theme.txt"))
        .ok()?
        .take(65)
        .read_to_string(&mut contents)
        .ok()?;
    let theme = match contents.trim_end_matches(['\r', '\n']) {
        "nuvora-theme-v1=light" => "light",
        "nuvora-theme-v1=dark" => "dark",
        _ => return None,
    };
    Some(format!("window.__NUVORA_LEGACY_THEME__ = '{theme}';"))
}
