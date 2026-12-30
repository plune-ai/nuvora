//! The icon in the tray, and what happens when the window of the mail is closed.

use crate::{
    commands::{Mail, text},
    windows,
};
use nuvora_core::view::Settings;
use tauri::{
    AppHandle, Manager, State, WindowEvent,
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};

const ID: &str = "nuvora";

/// Put the icon in the tray. A system without a tray is no reason not to start.
pub fn start(app: &AppHandle) {
    if let Err(error) = build(app) {
        eprintln!("tray: {error}");
    }
}

fn build(app: &AppHandle) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, "show", "Show Nuvora", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let mut tray = TrayIconBuilder::with_id(ID)
        .tooltip("Nuvora")
        .menu(&Menu::with_items(app, &[&show, &quit])?)
        .show_menu_on_left_click(cfg!(target_os = "macos"))
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => windows::show_or_open(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            let click = matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
            );
            // On macOS a click opens the menu, as for every other icon there.
            if click && !cfg!(target_os = "macos") {
                windows::show_or_open(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

/// What a person has chosen, and whether this system has a tray.
#[tauri::command(async)]
pub fn settings(app: AppHandle) -> (Settings, bool) {
    (chosen(&app), app.tray_by_id(ID).is_some())
}

#[tauri::command(async)]
pub fn save_settings(mail: State<'_, Mail>, settings: Settings) -> Result<(), String> {
    let saved = mail.engine.store(|store| {
        // These are chosen elsewhere, and maybe since the others were read.
        let Settings {
            assistant, agents, ..
        } = store.settings()?;
        store.save_settings(&Settings {
            assistant,
            agents,
            ..settings
        })
    });
    saved.map_err(text)
}

pub fn chosen(app: &AppHandle) -> Settings {
    let mail = app.state::<Mail>();
    let settings = mail.engine.store(|store| store.settings());
    settings.unwrap_or_default()
}

/// Hide the window of the mail instead of closing it, if a person wants that. Without an icon in
/// the tray there would be no way back to it.
pub fn on_close(app: &AppHandle, event: &WindowEvent) {
    if let WindowEvent::CloseRequested { api, .. } = event
        && chosen(app).keep_running
        && app.tray_by_id(ID).is_some()
        && let Some(window) = app.get_webview_window(windows::MAIN)
        && window.hide().is_ok()
    {
        api.prevent_close();
    }
}
