//! Light, dark, or whatever the system uses, and the accent colour. Both are stored for the next
//! start.

use crate::icons::Icon;
use leptos::prelude::*;
use wasm_bindgen::prelude::*;

const KEY: &str = "nv-theme";
const ACCENT: &str = "nv-accent";
/// Set once the theme of the Electron app was looked at, also when there was none.
const IMPORTED: &str = "nv-legacy-theme-initialized-v1";

#[wasm_bindgen]
extern "C" {
    /// The host puts it there from a file that the Electron app exported.
    #[wasm_bindgen(thread_local_v2, js_namespace = window, js_name = __NUVORA_LEGACY_THEME__)]
    static LEGACY: Option<String>;
}

/// Take over the theme of the Electron app, once. A choice made here always wins.
fn import() {
    let Some(storage) = storage() else { return };
    let has = |key| storage.get_item(key).ok().flatten().is_some();
    if has(IMPORTED) {
        return;
    }
    let theme = LEGACY.with(Clone::clone);
    if let Some(theme) = theme.filter(|theme| !has(KEY) && ["light", "dark"].contains(&&**theme)) {
        let _ = storage.set_item(KEY, &theme);
    }
    let _ = storage.set_item(IMPORTED, "1");
}

#[derive(Clone, Copy, Eq, PartialEq)]
pub enum Theme {
    System,
    Light,
    Dark,
}

impl Theme {
    pub fn next(self) -> Self {
        match self {
            Self::System => Self::Light,
            Self::Light => Self::Dark,
            Self::Dark => Self::System,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::System => "Theme: system",
            Self::Light => "Theme: light",
            Self::Dark => "Theme: dark",
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::System => "System",
            Self::Light => "Light",
            Self::Dark => "Dark",
        }
    }

    pub fn icon(self) -> Icon {
        match self {
            Self::System => Icon::Monitor,
            Self::Light => Icon::Sun,
            Self::Dark => Icon::Moon,
        }
    }
}

pub fn storage() -> Option<web_sys::Storage> {
    window().local_storage().ok().flatten()
}

fn load() -> Theme {
    let stored = storage().and_then(|storage| storage.get_item(KEY).ok().flatten());
    match stored.as_deref() {
        Some("light") => Theme::Light,
        Some("dark") => Theme::Dark,
        _ => Theme::System,
    }
}

/// The colour of buttons, links and what is selected: one of [`ACCENTS`], as `tokens.css` names it.
#[derive(Clone, Copy, Eq, PartialEq)]
pub struct Accent(pub &'static str);

/// The first one is there until a person chooses.
pub const ACCENTS: [Accent; 4] = [
    Accent("Blue"),
    Accent("Teal"),
    Accent("Pink"),
    Accent("Graphite"),
];

impl Accent {
    fn named(name: Option<&str>) -> Self {
        let mut known = ACCENTS.into_iter();
        known
            .find(|accent| Some(accent.0) == name)
            .unwrap_or(ACCENTS[0])
    }
}

/// Whether the interface is dark now, by choice or by the system.
#[derive(Clone, Copy)]
pub struct Dark(pub Memo<bool>);

/// Paint in the right colours from the first frame, and keep up with later changes.
pub fn follow() -> RwSignal<Theme> {
    import();
    let theme = RwSignal::new(load());
    let system = window()
        .match_media("(prefers-color-scheme: dark)")
        .ok()
        .flatten();
    let dark = RwSignal::new(
        system
            .as_ref()
            .is_some_and(web_sys::MediaQueryList::matches),
    );
    if let Some(system) = system {
        let query = system.clone();
        let changed = Closure::<dyn FnMut()>::new(move || dark.set(query.matches()));
        system.set_onchange(Some(changed.as_ref().unchecked_ref()));
        changed.forget();
    }
    let dark = Memo::new(move |_| match theme.get() {
        Theme::Light => false,
        Theme::Dark => true,
        Theme::System => dark.get(),
    });
    provide_context(Dark(dark));
    let stored = storage().and_then(|storage| storage.get_item(ACCENT).ok().flatten());
    let accent = RwSignal::new(Accent::named(stored.as_deref()));
    provide_context(accent);
    let paint = move || {
        let name = if dark.get() { "dark" } else { "light" };
        let accent = accent.get().0;
        if let Some(root) = document().document_element() {
            let _ = root.set_attribute("data-theme", name);
            let _ = root.set_attribute("data-accent", accent);
        }
    };
    untrack(paint);
    Effect::new(move |_| paint());
    Effect::watch(
        move || theme.get(),
        |theme, _, _| {
            let Some(storage) = storage() else { return };
            let _ = match theme {
                Theme::System => storage.remove_item(KEY),
                Theme::Light => storage.set_item(KEY, "light"),
                Theme::Dark => storage.set_item(KEY, "dark"),
            };
        },
        false,
    );
    Effect::watch(
        move || accent.get(),
        |accent, _, _| {
            if let Some(storage) = storage() {
                let _ = storage.set_item(ACCENT, accent.0);
            }
        },
        false,
    );
    theme
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_accent_has_its_colours_in_both_themes() {
        let styles = include_str!("../styles/tokens.css");
        for Accent(name) in ACCENTS {
            let blocks = styles
                .matches(&format!("[data-accent='{name}'] {{"))
                .count();
            assert_eq!(blocks, 2, "{name}");
            assert!(Accent::named(Some(name)) == Accent(name));
        }
        assert!(Accent::named(Some("Beige")) == ACCENTS[0] && Accent::named(None) == ACCENTS[0]);
    }
}
