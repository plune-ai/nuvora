//! The interface. It holds no mail of its own: everything comes from the desktop host.

mod accounts;
mod agents;
mod app;
mod apps;
mod assistant;
mod calendar;
mod compose;
mod contacts;
mod data;
mod draft;
mod drive;
mod event;
mod format;
mod help;
mod host;
mod icons;
mod invite;
mod keys;
mod list;
mod modal;
mod online;
mod privacy;
mod progress;
mod question;
mod reading;
mod rules;
mod search;
mod select;
mod settings;
mod setup;
mod sidebar;
mod signatures;
mod speed;
mod templates;
mod theme;
mod tour;
mod updates;
mod writing;

fn main() {
    leptos::mount::mount_to_body(app::App);
}
