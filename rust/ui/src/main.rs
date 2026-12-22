//! The interface. It holds no mail of its own: everything comes from the desktop host.

mod app;
mod format;
mod host;
mod icons;
mod list;
mod reading;
mod sidebar;
mod theme;

fn main() {
    leptos::mount::mount_to_body(app::App);
}
