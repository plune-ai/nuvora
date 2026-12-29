//! Light, dark, or whatever the system uses. The choice is stored for the next start.

use crate::icons::Icon;
use leptos::prelude::*;
use wasm_bindgen::prelude::*;

const KEY: &str = "nv-theme";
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
    let paint = move || {
        let name = if dark.get() { "dark" } else { "light" };
        if let Some(root) = document().document_element() {
            let _ = root.set_attribute("data-theme", name);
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
    theme
}
