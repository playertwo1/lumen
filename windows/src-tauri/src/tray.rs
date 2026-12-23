// Notification-area icon: Open, Weekly recap, Wardrobe, Settings, Pause, Quit.
// "Update Coucou to X…" shows under Open only while a new version is out
// (update.rs). While one waits, the tray Mochi turns blue like the island's.

use std::sync::Mutex;

#[cfg(windows)]
use std::os::windows::ffi::OsStrExt;
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Emitter, Manager, Wry};

use crate::i18n::{n_, t, tf};
use crate::island::WINDOW_LABEL;

/// The menu's items, id and English label, in order. The labels are shown in
/// the interface language (i18n.rs) and follow it when it changes.
const ITEMS: [(&str, &str); 7] = [
    ("open", n_("Open Coucou")),
    ("meu-dia", n_("My Day")),
    ("recap", n_("Weekly recap")),
    (
        "wardrobe",
        if cfg!(windows) {
            "Detalhes da bússola"
        } else {
            n_("Wardrobe…")
        },
    ),
    ("settings", n_("Settings…")),
    ("pause", n_("Pause")),
    ("quit", n_("Quit")),
];

/// Kept so a language change relabels the menu without rebuilding the tray.
struct Items(Vec<(&'static str, &'static str, MenuItem<Wry>)>);

fn pause_label_key(paused: bool) -> &'static str {
    if paused {
        n_("Resume")
    } else {
        n_("Pause")
    }
}

/// "Update Coucou to X…": in the menu only while `version` is set.
struct UpdateItem {
    menu: Menu<Wry>,
    item: MenuItem<Wry>,
    version: Mutex<Option<String>>,
}

fn update_label(version: &str) -> String {
    tf("Update Coucou to {version}…", &[("version", version)])
}

#[cfg(windows)]
fn refresh_start_menu_icons() {
    use std::{env, path::PathBuf};
    use windows::Win32::UI::Shell::{SHChangeNotify, SHCNE_UPDATEITEM, SHCNF_PATHW};

    for root in [env::var_os("APPDATA"), env::var_os("PROGRAMDATA")]
        .into_iter()
        .flatten()
    {
        let shortcut = PathBuf::from(root)
            .join("Microsoft/Windows/Start Menu/Programs")
            .join(format!("{}.lnk", crate::PRODUCT_NAME));
        if !shortcut.is_file() {
            continue;
        }
        let path: Vec<u16> = shortcut.as_os_str().encode_wide().chain(Some(0)).collect();
        // The Windows shell can keep an old image cached for the Start entry and launch surface.
        unsafe {
            SHChangeNotify(
                SHCNE_UPDATEITEM,
                SHCNF_PATHW,
                Some(path.as_ptr().cast()),
                None,
            );
        }
    }
}

pub fn build(app: &AppHandle) -> tauri::Result<()> {
    #[cfg(windows)]
    refresh_start_menu_icons();

    let paused = crate::pausa_global::is_paused();
    let mut items = Vec::new();
    for (id, label) in ITEMS {
        let text_key = if id == "pause" {
            pause_label_key(paused)
        } else {
            label
        };
        items.push((
            id,
            label,
            MenuItem::with_id(app, id, t(text_key), true, None::<&str>)?,
        ));
    }
    let [open, meu_dia, recap, wardrobe, settings, pause, quit] =
        [0, 1, 2, 3, 4, 5, 6].map(|i| &items[i].2);
    let sep1 = PredefinedMenuItem::separator(app)?;
    let sep2 = PredefinedMenuItem::separator(app)?;

    let menu = Menu::with_items(
        app,
        &[
            open, meu_dia, recap, &sep1, wardrobe, settings, pause, &sep2, quit,
        ],
    )?;
    app.manage(Items(items));
    // Its click goes to the island like the others (id "update"): it opens the update card.
    let update = MenuItem::with_id(app, "update", "", true, None::<&str>)?;
    app.manage(UpdateItem {
        menu: menu.clone(),
        item: update,
        version: Mutex::new(None),
    });

    let tray_icon = Image::from_bytes(include_bytes!("../icons/lumen/tray.png"))?;
    let builder = TrayIconBuilder::with_id("coucou")
        .tooltip(crate::PRODUCT_NAME)
        .icon(tray_icon)
        .menu(&menu)
        .on_menu_event(|app: &AppHandle, event| match event.id.as_ref() {
            "quit" => app.exit(0),
            "settings" => {
                crate::pausa_global::set_paused(app, false);
                crate::show_settings_window(app);
            }
            // The Coucou window: dictation, notes and every setting.
            "open" => {
                crate::pausa_global::set_paused(app, false);
                crate::show_hub(app, None);
            }
            id => {
                let _ = app.emit_to(WINDOW_LABEL, "tray", id.to_string());
            }
        });

    builder.build(app)?;
    Ok(())
}

/// Updates the Pause/Resume menu item label to match the global pause state.
pub fn set_paused(app: &AppHandle, paused: bool) {
    let Some(items) = app.try_state::<Items>() else {
        return;
    };
    if let Some((_, _, item)) = items.0.iter().find(|(id, _, _)| *id == "pause") {
        let _ = item.set_text(t(pause_label_key(paused)));
    }
}

/// Relabels the menu in the current language.
pub fn retitle(app: &AppHandle) {
    let Some(items) = app.try_state::<Items>() else {
        return;
    };
    let paused = crate::pausa_global::is_paused();
    for (id, label, item) in &items.0 {
        let text_key = if *id == "pause" {
            pause_label_key(paused)
        } else {
            *label
        };
        let _ = item.set_text(t(text_key));
    }
    if let Some(update) = app.try_state::<UpdateItem>() {
        // Copied out first: the menu calls wait for the main thread, never under the lock.
        let version = update.version.lock().unwrap().clone();
        if let Some(version) = version {
            let _ = update.item.set_text(update_label(&version));
        }
    }
}

/// Shows "Update Coucou to `version`…" right under Open, or takes it out (None).
pub fn set_update(app: &AppHandle, version: Option<&str>) {
    let Some(update) = app.try_state::<UpdateItem>() else {
        return;
    };
    let was_shown = {
        let mut shown = update.version.lock().unwrap();
        if shown.as_deref() == version {
            return;
        }
        let was = shown.is_some();
        *shown = version.map(str::to_string);
        was
    };
    match version {
        Some(v) => {
            let _ = update.item.set_text(update_label(v));
            if !was_shown {
                let _ = update.menu.insert(&update.item, 1);
            }
        }
        None => {
            let _ = update.menu.remove(&update.item);
        }
    }
}

/// Coucou's update blue, #3B82F6, the colour of Mochi while a new version waits.
const UPDATE_BLUE: [f32; 3] = [59.0, 130.0, 246.0];

/// The tray Mochi in the update blue: the light body takes the blue and keeps its
/// shading, the dark outline and eyes stay as they are, transparency untouched.
pub fn tint_blue(rgba: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(rgba.len());
    for p in rgba.as_chunks::<4>().0 {
        let light = (0.2126 * p[0] as f32 + 0.7152 * p[1] as f32 + 0.0722 * p[2] as f32) / 255.0;
        // 0 for the outline and eyes, 1 for the white body.
        let body = ((light - 0.35) / 0.65).clamp(0.0, 1.0);
        for (i, blue) in UPDATE_BLUE.iter().enumerate() {
            let shaded = blue * (0.8 + 0.2 * light);
            out.push(
                (p[i] as f32 * (1.0 - body) + shaded * body)
                    .round()
                    .clamp(0.0, 255.0) as u8,
            );
        }
        out.push(p[3]);
    }
    out
}

/// The island says whether a new version waits (consent, newer, not put off with
/// Later): blue Lumen crystal in the tray, or the usual one.
#[tauri::command]
pub fn tray_update_hint(app: AppHandle, on: bool) {
    let Some(tray) = app.tray_by_id("coucou") else {
        return;
    };
    let Ok(base) = Image::from_bytes(include_bytes!("../icons/lumen/tray.png")) else {
        return;
    };
    let icon = if on {
        Image::new_owned(tint_blue(base.rgba()), base.width(), base.height())
    } else {
        base
    };
    let _ = tray.set_icon(Some(icon));
}

#[cfg(test)]
mod tests {
    use super::{pause_label_key, tint_blue};

    #[test]
    fn pause_label_key_switches_between_pause_and_resume() {
        assert_eq!(pause_label_key(false), "Pause");
        assert_eq!(pause_label_key(true), "Resume");
    }

    #[test]
    fn the_body_turns_blue_the_outline_stays() {
        let px = [
            245, 240, 235, 255, // the off-white body
            10, 10, 10, 255, // the outline
            250, 250, 250, 0, // transparent around Mochi
        ];
        let out = tint_blue(&px);
        let body = &out[0..4];
        assert!(
            body[2] > 220 && body[0] < 80 && body[1] > 100 && body[1] < 150,
            "body {body:?}"
        );
        assert_eq!(&out[4..8], &[10, 10, 10, 255], "the outline stays dark");
        assert_eq!(out[11], 0, "transparency is kept");
        assert_eq!(out.len(), px.len());
    }
}
