//! `cargo xtask ui`: compile the interface to WebAssembly and put it, with its styles and
//! fonts, where the desktop app embeds it from.

use std::{
    error::Error,
    fs,
    path::{Path, PathBuf},
    process::Command,
};

type Result<T> = std::result::Result<T, Box<dyn Error>>;

const TARGET: &str = "wasm32-unknown-unknown";
/// Shared with the React interface until that one is gone.
const STYLES: [&str; 10] = [
    "assets/fonts.css",
    "assets/tokens.css",
    "assets/main.css",
    "inbox/inbox.css",
    "inbox/calendar.css",
    "inbox/invite-card.css",
    "inbox/reconnect.css",
    "onboarding/onboarding.css",
    "components/sync-status.css",
    "components/sync-progress.css",
];

fn main() -> Result<()> {
    match std::env::args().nth(1).as_deref() {
        Some("ui") => ui(),
        _ => Err("usage: cargo xtask ui".into()),
    }
}

fn ui() -> Result<()> {
    let rust = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .ok_or("no workspace directory")?;
    let status = Command::new(env!("CARGO"))
        .current_dir(rust)
        .args(["build", "--locked", "--package", "nuvora-ui"])
        .args(["--profile", "wasm", "--target", TARGET])
        .status()?;
    if !status.success() {
        return Err("the interface does not compile".into());
    }
    let built = std::env::var_os("CARGO_TARGET_DIR").map_or(rust.join("target"), PathBuf::from);
    let out = rust.join("desktop/renderer-dist/ui");
    if out.exists() {
        fs::remove_dir_all(&out)?;
    }
    fs::create_dir_all(out.join("fonts"))?;
    wasm_bindgen_cli_support::Bindgen::new()
        .input_path(built.join(TARGET).join("wasm/nuvora-ui.wasm"))
        .web(true)?
        .typescript(false)
        .remove_name_section(true)
        .remove_producers_section(true)
        .generate(&out)?;
    for page in ["index.html", "boot.js"] {
        fs::copy(rust.join("ui").join(page), out.join(page))?;
    }
    let source = rust.join("../src/renderer/src");
    for style in STYLES {
        let style = source.join(style);
        let name = style.file_name().ok_or("a style without a name")?;
        fs::copy(&style, out.join(name))?;
    }
    for font in fs::read_dir(source.join("assets/fonts"))? {
        let font = font?;
        fs::copy(font.path(), out.join("fonts").join(font.file_name()))?;
    }
    let size = fs::metadata(out.join("nuvora-ui_bg.wasm"))?.len();
    println!("interface: {} KiB of WebAssembly", size / 1024);
    Ok(())
}
