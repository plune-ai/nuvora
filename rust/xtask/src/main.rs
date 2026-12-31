//! `cargo xtask ui`: compile the interface to WebAssembly and put it, with its styles and
//! fonts, where the desktop app embeds it from.
//!
//! `cargo xtask smoke [binary]`: open the real app on a disposable profile, driven by
//! `desktop/smoke/drive.js`. The first launch works against mail servers inside the process: it
//! adds accounts, reads, archives, saves a draft and sends. The second launch has no servers and
//! proves that everything is on disk. No real profile or account is touched.

use std::{
    error::Error,
    fs,
    path::{Path, PathBuf},
    process::{Command, ExitStatus},
    thread::sleep,
    time::{Duration, Instant},
};

type Result<T> = std::result::Result<T, Box<dyn Error>>;

const TARGET: &str = "wasm32-unknown-unknown";
// Three times what the slowest launch needs: 88 seconds, on a Linux runner.
const LAUNCH: Duration = Duration::from_secs(270);

fn main() -> Result<()> {
    match std::env::args().nth(1).as_deref() {
        Some("ui") => ui(),
        Some("smoke") => smoke(std::env::args_os().nth(2).map(PathBuf::from)),
        _ => Err("usage: cargo xtask ui | smoke [binary]".into()),
    }
}

fn workspace() -> Result<&'static Path> {
    let rust = Path::new(env!("CARGO_MANIFEST_DIR")).parent();
    rust.ok_or_else(|| "no workspace directory".into())
}

fn target(rust: &Path) -> PathBuf {
    std::env::var_os("CARGO_TARGET_DIR").map_or(rust.join("target"), PathBuf::from)
}

fn ui() -> Result<()> {
    let rust = workspace()?;
    let status = Command::new(env!("CARGO"))
        .current_dir(rust)
        .args(["build", "--locked", "--package", "nuvora-ui"])
        .args(["--profile", "wasm", "--target", TARGET])
        .status()?;
    if !status.success() {
        return Err("the interface does not compile".into());
    }
    let built = target(rust);
    let out = rust.join("desktop/renderer-dist");
    if out.exists() {
        fs::remove_dir_all(&out)?;
    }
    fs::create_dir_all(&out)?;
    wasm_bindgen_cli_support::Bindgen::new()
        .input_path(built.join(TARGET).join("wasm/nuvora-ui.wasm"))
        .web(true)?
        .typescript(false)
        .remove_name_section(true)
        .remove_producers_section(true)
        .generate(&out)?;
    let ui = rust.join("ui");
    for page in ["index.html", "boot.js"] {
        fs::copy(ui.join(page), out.join(page))?;
    }
    copy_all(&ui.join("styles"), &out)?;
    copy_all(&ui.join("fonts"), &out.join("fonts"))?;
    let size = fs::metadata(out.join("nuvora-ui_bg.wasm"))?.len();
    println!("interface: {} KiB of WebAssembly", size / 1024);
    Ok(())
}

fn smoke(binary: Option<PathBuf>) -> Result<()> {
    let binary = match binary {
        Some(binary) => binary,
        None => {
            ui()?;
            let rust = workspace()?;
            let status = Command::new(env!("CARGO"))
                .current_dir(rust)
                .args(["build", "--locked", "--package", "nuvora-desktop"])
                .args(["--features", "smoke"])
                .status()?;
            if !status.success() {
                return Err("the app does not compile".into());
            }
            let name = format!("nuvora-desktop{}", std::env::consts::EXE_SUFFIX);
            target(rust).join("debug").join(name)
        }
    };
    if cfg!(windows) {
        no_console(&fs::read(&binary)?)?;
    }
    let profile = std::env::temp_dir().join(format!("nuvora-smoke-{}", std::process::id()));
    fs::create_dir(&profile)?;
    let result = launches(&binary, &profile);
    // Helpers of the web view may hold the profile for a moment after the window is gone.
    let gone = (0..20).any(|_| {
        fs::remove_dir_all(&profile).is_ok() || {
            sleep(Duration::from_millis(250));
            false
        }
    });
    if !gone {
        eprintln!("left the disposable profile behind: {}", profile.display());
    }
    result?;
    println!("PASS: desktop smoke, two launches");
    Ok(())
}

fn launches(binary: &Path, profile: &Path) -> Result<()> {
    let (report, log) = (profile.join("report.txt"), profile.join("log.txt"));
    fs::write(profile.join("legacy-theme.txt"), "nuvora-theme-v1=dark")?;
    for launch in ["first launch", "second launch, no servers"] {
        fs::write(&report, "")?;
        let status = run(Command::new(binary)
            .env("NUVORA_SMOKE_REPORT", &report)
            .env("NUVORA_SMOKE_PROFILE", profile)
            .stderr(
                fs::OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open(&log)?,
            ))?;
        let result = fs::read_to_string(&report)?;
        if result != "PASS" || !status.is_some_and(|status| status.success()) {
            let ended = status.map_or("it did not end in time".into(), |s| s.to_string());
            let log = fs::read_to_string(&log).unwrap_or_default();
            return Err(format!("smoke failed ({launch}): {ended}. {result}\n{log}").into());
        }
    }
    // The password and the key that `drive.js` types belong to the keychain of the system only.
    for secret in ["correct horse", "sk-smoke-only"] {
        if let Some(file) = holds(profile, secret)? {
            return Err(format!("{} holds a secret", file.display()).into());
        }
    }
    // The model is chosen next to the key, so the search does read what the app writes.
    holds(profile, "smoke-small")?.ok_or("the search for secrets finds nothing at all")?;
    Ok(())
}

/// The first file below `folder` with this text, in UTF-8 or UTF-16.
fn holds(folder: &Path, text: &str) -> Result<Option<PathBuf>> {
    let wide: Vec<u8> = text.encode_utf16().flat_map(u16::to_le_bytes).collect();
    for entry in fs::read_dir(folder)? {
        let path = entry?.path();
        if path.is_dir() {
            if let Some(found) = holds(&path, text)? {
                return Ok(Some(found));
            }
            continue;
        }
        // Helpers of the web view may still hold or remove their own files.
        let Ok(bytes) = fs::read(&path) else { continue };
        let has = |part: &[u8]| bytes.windows(part.len()).any(|window| window == part);
        if has(text.as_bytes()) || has(&wide) {
            return Ok(Some(path));
        }
    }
    Ok(None)
}

/// Wait for a program to end, but not forever. Nothing when it had to be stopped.
fn run(command: &mut Command) -> Result<Option<ExitStatus>> {
    let mut child = command.spawn()?;
    let end = Instant::now() + LAUNCH;
    while Instant::now() < end {
        if let Some(status) = child.try_wait()? {
            return Ok(Some(status));
        }
        sleep(Duration::from_millis(100));
    }
    child.kill()?;
    child.wait()?;
    Ok(None)
}

/// A program for the Windows GUI subsystem opens no console window next to the app.
fn no_console(program: &[u8]) -> Result<()> {
    let bytes = |at: usize, count| program.get(at..at + count).ok_or("not a program");
    let header = u32::from_le_bytes(bytes(0x3c, 4)?.try_into()?) as usize;
    match u16::from_le_bytes(bytes(header + 24 + 68, 2)?.try_into()?) {
        2 => Ok(()),
        _ => Err("the program is not marked as a Windows GUI program".into()),
    }
}

fn copy_all(from: &Path, to: &Path) -> Result<()> {
    fs::create_dir_all(to)?;
    for file in fs::read_dir(from)? {
        let file = file?;
        fs::copy(file.path(), to.join(file.file_name()))?;
    }
    Ok(())
}
