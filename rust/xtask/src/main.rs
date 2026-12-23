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

fn copy_all(from: &Path, to: &Path) -> Result<()> {
    fs::create_dir_all(to)?;
    for file in fs::read_dir(from)? {
        let file = file?;
        fs::copy(file.path(), to.join(file.file_name()))?;
    }
    Ok(())
}
