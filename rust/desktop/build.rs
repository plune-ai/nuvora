fn main() {
    let manifest = tauri_build::AppManifest::new().commands(&[
        "accounts",
        "folder",
        "inbox",
        "thread",
        "message",
        "search",
        "search_attachments",
        "set_flags",
        "move_local",
        "local_drafts",
        "local_draft",
        "save_local_draft",
        "add_rehearsal_account",
        "scheduled",
        "smoke_result",
        "refresh_fixture",
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
        .expect("build Tauri preview permissions");
}
