#![cfg_attr(target_os = "windows", windows_subsystem = "windows")]

mod agents;
mod apps;
mod assistant;
mod commands;
mod events;
#[cfg(feature = "smoke")]
mod smoke;
mod tray;
mod updates;
mod windows;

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
    time::Duration,
};
use tauri::{Manager, WebviewWindowBuilder};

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

/// The parser of IMAP answers calls itself for each part inside a part. With the usual 2 MB a
/// message with some 350 levels would end the app, again at each start.
// ponytail: about 5000 levels fit now. A limit inside the parser would be the whole answer.
const STACK: usize = 32 * 1024 * 1024;

fn runtime() -> std::io::Result<tokio::runtime::Runtime> {
    tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .thread_stack_size(STACK)
        .build()
}

fn main() {
    #[cfg(feature = "smoke")]
    if smoke::agent() {
        return;
    }
    let context: tauri::Context<tauri::Wry> = tauri::generate_context!();
    if let Some(code) = agents::relay(&context.config().identifier) {
        // At once: the thread that waits for a next line of the agent would hold the end up.
        std::process::exit(code);
    }
    let runtime = runtime().expect("the runtime starts");
    tauri::async_runtime::set(runtime.handle().clone());
    let builder = tauri::Builder::default();
    // A second start shows the window that is there, which may be hidden. Another profile is
    // another app, and so is the check.
    let alone = cfg!(feature = "smoke") || std::env::var_os("NUVORA_PROFILE").is_some();
    let builder = if alone {
        builder
    } else {
        builder.plugin(tauri_plugin_single_instance::init(|app, _, _| {
            windows::show_or_open(app);
        }))
    };
    builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .on_window_event(|window, event| {
            if window.label() == windows::MAIN {
                tray::on_close(window.app_handle(), event);
            }
        })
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
            commands::connect_drive,
            commands::connect_calendar,
            commands::connect_contacts,
            commands::refresh_contacts,
            commands::disconnect_contacts,
            commands::online_events,
            commands::calendar_servers,
            commands::add_calendar_server,
            commands::remove_calendar_server,
            commands::server_events,
            commands::allow_calendar_changes,
            commands::create_online_event,
            commands::change_online_event,
            commands::create_server_event,
            commands::open_event,
            commands::drive_files,
            commands::attach_drive_file,
            commands::message_files,
            commands::save_draft,
            commands::delete_draft,
            commands::schedule_send,
            commands::list_scheduled,
            commands::cancel_scheduled,
            commands::list_unsent,
            commands::retry_send,
            commands::list_contacts,
            commands::save_contact,
            commands::delete_contact,
            commands::import_files,
            commands::export_contacts,
            commands::back_up,
            commands::restore,
            commands::list_events,
            commands::save_event,
            commands::delete_event,
            commands::answer_event,
            commands::invitation,
            commands::take_invitation,
            agents::agents,
            agents::allow_agents,
            agents::new_agent_key,
            agents::save_agent,
            agents::remove_agent,
            agents::agent_log,
            agents::undo_agent,
            agents::agent_questions,
            agents::answer_agent,
            assistant::assistant,
            assistant::save_assistant,
            assistant::assistant_agents,
            assistant::assistant_models,
            assistant::save_assistant_key,
            assistant::remove_assistant_key,
            assistant::assistant_write,
            assistant::stop_assistant,
            tray::settings,
            tray::save_settings,
            updates::known_update,
            updates::check_update,
            updates::download_update,
            updates::stop_update,
            updates::install_update,
            updates::open_release,
            commands::list_rules,
            commands::save_rule,
            commands::order_rules,
            commands::delete_rule,
            commands::run_rules,
            apps::list_apps,
            apps::save_app,
            apps::delete_app,
            apps::open_app,
            commands::list_signatures,
            commands::save_signature,
            commands::delete_signature,
            commands::list_templates,
            commands::save_template,
            commands::delete_template,
            commands::set_flags,
            commands::set_label,
            commands::snooze,
            commands::remind_about,
            commands::move_message,
            commands::move_to_folder,
            commands::undo_move,
            commands::create_folder,
            commands::rename_folder,
            commands::delete_folder,
            commands::cancel_sync,
            commands::network_changed,
            windows::open_message,
            windows::close_window,
            windows::print_message,
        ])
        .register_uri_scheme_protocol(windows::PRINT, windows::print_page)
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
        .build(context)
        .expect("the desktop runtime starts")
        .run(|_app, _event| {
            // The icon in the Dock is the way back to a hidden window.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = _event {
                windows::show_or_open(_app);
            }
        });
}

#[cfg(feature = "smoke")]
use smoke::setup;

/// The folder of the versions before the first release.
#[cfg(not(feature = "smoke"))]
const PREVIEW: &str = "ai.plune.nuvora.rust-preview";

/// The mail of a preview version moves to where this one keeps it.
#[cfg(not(feature = "smoke"))]
fn take_over(preview: &Path, profile: &Path) -> Result<(), Box<dyn Error>> {
    if !preview.is_dir() || profile.join(nuvora_store::DATABASE).exists() {
        return Ok(());
    }
    // The lock ends here: Windows does not move a folder with an open file.
    if File::create(preview.join("lock"))?.try_lock().is_err() {
        return Err("Close the other Nuvora first: its mail moves to this version.".into());
    }
    nuvora_store::move_profile(preview, profile)
        .map_err(|error| format!("The mail of the preview version could not be moved. {error}"))?;
    Ok(())
}

#[cfg(not(feature = "smoke"))]
fn setup(app: &tauri::App) -> Result<Setup, Box<dyn Error>> {
    Ok(Setup {
        // Another directory is another profile, for trying things without touching real mail.
        profile: match std::env::var_os("NUVORA_PROFILE") {
            Some(directory) => directory.into(),
            None => {
                let profile = app.path().app_local_data_dir()?;
                take_over(&profile.with_file_name(PREVIEW), &profile)?;
                profile
            }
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
    // After a restore the app starts again while the last one is still closing.
    let free = (0..30).any(|_| {
        lock.try_lock().is_ok() || {
            std::thread::sleep(Duration::from_millis(100));
            false
        }
    });
    if !free {
        return Err("Nuvora is already running with this profile.".into());
    }
    app.manage(ProfileLock(lock));
    nuvora_store::finish_restore(&profile)?;

    let http = nuvora_net::http()?;
    let store = MailStore::open_profile(profile.join(nuvora_store::DATABASE))?;
    store.add_known_apps()?;
    apps::forget_deleted(&profile, &store.web_apps()?);
    let auth = Auth::new(secrets, http.clone());
    app.manage(assistant::Keys(auth.clone()));
    app.manage(assistant::Writing::default());
    let engine = Engine::new(
        store,
        tls.clone(),
        auth,
        profile.join(nuvora_store::ATTACHMENTS),
    );
    app.manage(Mail::new(engine.clone(), tls, http));
    app.manage(agents::Questions::default());
    let entrance = agents::Entrance::default();
    entrance.open(
        app.handle(),
        &profile,
        engine.store(|store| store.settings())?.agents,
    );
    app.manage(entrance);
    events::forward(app.handle().clone(), &engine);
    tauri::async_runtime::block_on(async { engine.run() })?;

    tray::start(app.handle());
    updates::start(app.handle(), &profile);
    let mut main = windows::mail(app, &profile);
    if let Some(script) = legacy_theme_script(&profile) {
        main = main.initialization_script(script);
    }
    window(main).build()?;
    app.manage(windows::Profile(profile));
    Ok(())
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

#[cfg(test)]
mod tests {
    /// How deep a function can call itself on a thread of the app.
    #[test]
    fn a_deeply_nested_message_fits_on_the_stack() {
        fn deep(level: usize) -> usize {
            let here = std::hint::black_box([level as u8; 1024]);
            match level {
                0 => 0,
                _ => deep(level - 1) + usize::from(here[0] == level as u8),
            }
        }
        let runtime = super::runtime().unwrap();
        let task = runtime.spawn(async { deep(10_000) });
        assert_eq!(runtime.block_on(task).unwrap(), 10_000);
    }
}
