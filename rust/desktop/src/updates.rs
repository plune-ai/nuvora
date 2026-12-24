//! A newer version of the app: ask GitHub about it, download it, and put it in place of this one.

use crate::{
    commands::{Mail, text},
    events::emit,
    windows,
};
use nuvora_core::view::{AppUpdate, UpdateStep};
use semver::Version;
use serde::{Deserialize, Serialize};
use std::{
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{
    AppHandle, Manager, State, Url,
    async_runtime::JoinHandle,
    utils::{config::BundleType, platform::bundle_type},
};
use tauri_plugin_updater::{Error, Update as Found, UpdaterExt};

/// Where people read what is new, and where a system package comes from.
const PAGE: &str = "https://github.com/plune-ai/nuvora/releases/tag/v";
const DAY: i64 = 24 * 60 * 60 * 1000;
/// How often to see whether the day is over. A computer sleeps, so one long wait is not enough.
const LOOK: Duration = Duration::from_secs(60 * 60);
/// How long GitHub may take to say which version is the newest. A download has no limit.
const PATIENCE: Duration = Duration::from_secs(30);

/// What stays for the next start.
#[derive(Clone, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(default)]
struct Kept {
    checked: Option<i64>,
    newer: Option<String>,
    later: bool,
}

impl Kept {
    fn of(update: &AppUpdate) -> Self {
        Self {
            checked: update.checked,
            newer: update.newer.clone(),
            later: update.later,
        }
    }
}

pub struct Updates {
    file: PathBuf,
    known: Mutex<AppUpdate>,
    download: Mutex<Option<JoinHandle<()>>>,
    /// Downloaded, and its signature is checked.
    ready: Mutex<Option<(Found, Vec<u8>)>>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|lock| lock.into_inner())
}

fn now() -> i64 {
    let time = SystemTime::now().duration_since(UNIX_EPOCH);
    time.map_or(0, |time| time.as_millis() as i64)
}

/// A clock that was set back must not stop the checks.
fn due(checked: Option<i64>, now: i64) -> bool {
    checked.is_none_or(|checked| !(checked..checked + DAY).contains(&now))
}

/// Whether `version` is newer than the one that runs. After an update the kept one is not.
fn newer(version: &str, running: &Version) -> bool {
    Version::parse(version).is_ok_and(|version| version > *running)
}

pub fn start(app: &AppHandle, profile: &Path) {
    let file = profile.join("update.json");
    let running = &app.package_info().version;
    let kept = std::fs::read(&file).ok();
    let kept: Kept = kept
        .and_then(|kept| serde_json::from_slice(&kept).ok())
        .unwrap_or_default();
    let known = AppUpdate {
        version: running.to_string(),
        checked: kept.checked,
        newer: kept.newer.filter(|version| newer(version, running)),
        later: kept.later,
        // A file that no installer has made is not replaced either.
        own: matches!(
            bundle_type(),
            Some(BundleType::Nsis | BundleType::App | BundleType::AppImage)
        ),
        step: UpdateStep::Idle,
    };
    app.manage(Updates {
        file,
        known: Mutex::new(known),
        download: Mutex::default(),
        ready: Mutex::default(),
    });
    if cfg!(feature = "smoke") {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if cfg!(feature = "update-now") {
            download(app.clone()).await;
            if let Err(error) = install_update(app.clone()).await {
                eprintln!("update: {error}");
            }
        }
        loop {
            let checked = lock(&app.state::<Updates>().known).checked;
            if due(checked, now()) && crate::tray::chosen(&app).updates {
                check(&app, false).await;
            }
            tokio::time::sleep(LOOK).await;
        }
    });
}

/// Change what is known, keep what has to stay, and tell the window.
fn change(app: &AppHandle, change: impl FnOnce(&mut AppUpdate)) {
    let updates = app.state::<Updates>();
    let known = {
        let mut known = lock(&updates.known);
        let before = Kept::of(&known);
        change(&mut known);
        let kept = Kept::of(&known);
        if kept != before
            && let Err(error) = std::fs::write(&updates.file, serde_json::json!(kept).to_string())
        {
            eprintln!("update: {error}");
        }
        known.clone()
    };
    emit(app, "app:update", known);
}

async fn look(app: &AppHandle) -> Result<Option<Found>, Error> {
    let updater = app.updater_builder().timeout(PATIENCE).build()?;
    updater.check().await
}

/// `asked`: a person wants to know, so a failure is shown.
async fn check(app: &AppHandle, asked: bool) {
    let free = {
        let updates = app.state::<Updates>();
        let step = &lock(&updates.known).step;
        !matches!(
            step,
            UpdateStep::Checking | UpdateStep::Downloading { .. } | UpdateStep::Ready
        )
    };
    if !free {
        return;
    }
    change(app, |known| known.step = UpdateStep::Checking);
    let found = look(app).await;
    change(app, |known| {
        known.step = UpdateStep::Idle;
        match found {
            Ok(found) => {
                known.checked = Some(now());
                known.newer = found.map(|found| found.version);
                known.later &= asked;
            }
            Err(error) => {
                eprintln!("update: {error}");
                if asked {
                    known.step = UpdateStep::Unchecked;
                }
            }
        }
    });
}

async fn download(app: AppHandle) {
    let begun = UpdateStep::Downloading {
        done: 0,
        total: None,
    };
    change(&app, |known| known.step = begun);
    match fetch(&app).await {
        Ok(Some(ready)) => {
            *lock(&app.state::<Updates>().ready) = Some(ready);
            change(&app, |known| known.step = UpdateStep::Ready);
        }
        Ok(None) => change(&app, |known| {
            known.newer = None;
            known.step = UpdateStep::Idle;
        }),
        Err(error) => failed(&app, &error),
    }
}

/// Asks again first: the version on screen may be from yesterday.
async fn fetch(app: &AppHandle) -> Result<Option<(Found, Vec<u8>)>, Error> {
    let Some(found) = look(app).await? else {
        return Ok(None);
    };
    change(app, |known| known.newer = Some(found.version.clone()));
    let (mut done, mut shown) = (0, 0);
    let progress = |bytes: usize, total: Option<u64>| {
        done += bytes as u64;
        // A hundred steps are enough for the eye.
        if done - shown >= total.unwrap_or(100 << 20) / 100 {
            shown = done;
            change(app, |known| {
                known.step = UpdateStep::Downloading { done, total };
            });
        }
    };
    let bytes = found.download(progress, || {}).await?;
    Ok(Some((found, bytes)))
}

fn failed(app: &AppHandle, error: &Error) {
    eprintln!("update: {error}");
    change(app, |known| known.step = UpdateStep::Failed);
}

/// A restart now would lose something: a message is on its way, or is open in its own window.
fn busy(app: &AppHandle) -> bool {
    let sending = app.state::<Mail>().engine.store(|store| {
        let counts = store.outbox_counts();
        counts.is_ok_and(|counts| counts.sending > 0)
    });
    sending
        || app
            .webview_windows()
            .keys()
            .any(|label| label.starts_with(windows::MESSAGE))
}

#[tauri::command(async)]
pub fn known_update(updates: State<'_, Updates>) -> AppUpdate {
    lock(&updates.known).clone()
}

#[tauri::command]
pub async fn check_update(app: AppHandle) {
    check(&app, true).await;
}

#[tauri::command(async)]
pub fn download_update(app: AppHandle, updates: State<'_, Updates>) -> Result<(), String> {
    let mut running = lock(&updates.download);
    {
        let known = lock(&updates.known);
        if !known.own {
            return Err("This copy of Nuvora cannot replace itself.".into());
        }
        if matches!(
            known.step,
            UpdateStep::Downloading { .. } | UpdateStep::Ready
        ) {
            return Ok(());
        }
    }
    *running = Some(tauri::async_runtime::spawn(download(app)));
    Ok(())
}

/// Stop the download, or put the notice away until the next check.
#[tauri::command(async)]
pub fn stop_update(app: AppHandle, updates: State<'_, Updates>, later: bool) {
    if let Some(download) = lock(&updates.download).take() {
        download.abort();
    }
    lock(&updates.ready).take();
    change(&app, |known| {
        known.step = UpdateStep::Idle;
        known.later |= later;
    });
}

/// Replace the app and start the new one. False when it has to wait. The window asks again.
#[tauri::command]
pub async fn install_update(app: AppHandle) -> Result<bool, String> {
    if busy(&app) {
        return Ok(false);
    }
    let Some((found, bytes)) = lock(&app.state::<Updates>().ready).take() else {
        return Ok(false);
    };
    // On Windows the app ends inside this call, and the installer starts the new one.
    let work = move || found.install(bytes);
    match tokio::task::spawn_blocking(work).await.map_err(text)? {
        Ok(()) => app.request_restart(),
        Err(error) => failed(&app, &error),
    }
    Ok(true)
}

/// The page about the newer version, in the browser.
#[tauri::command(async)]
pub fn open_release(app: AppHandle, updates: State<'_, Updates>) {
    let version = lock(&updates.known).newer.clone();
    if let Some(page) = version.and_then(|version| Url::parse(&format!("{PAGE}{version}")).ok()) {
        windows::follow(&app, &page);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_check_is_due_after_a_day() {
        assert!(due(None, 5));
        assert!(!due(Some(1000), 1000));
        assert!(!due(Some(1000), 999 + DAY));
        assert!(due(Some(1000), 1000 + DAY));
        assert!(due(Some(1000), 999));
    }

    #[test]
    fn only_a_newer_version_is_offered() {
        let running = Version::new(0, 1, 10);
        assert!(newer("0.1.11", &running));
        assert!(!newer("0.1.10", &running));
        assert!(!newer("0.1.9", &running));
        assert!(!newer("damaged", &running));
    }
}
