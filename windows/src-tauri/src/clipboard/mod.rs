// The clipboard history ("Área de transferência"): the last 50 texts and pictures copied, in the island.
//
// - `history`: the list and its rules (pure).
// - `image`: PNG, bitmap and preview helpers (pure).
// - `watch`: the message-only window that hears the clipboard change (Windows). No polling.
//
// Texts are kept sealed with the user's DPAPI key, like the dictation history (flow/store.rs): never as plain
// text on disk, and where the system cannot seal (Linux) they stay in memory only. Pictures stay in memory
// only: the list shows their preview, the full PNG goes back to the clipboard on a click.
// Copies a password manager marked are never read; what Lumen itself puts on the clipboard is not recorded.
// No network, no telemetry.

pub mod history;
pub mod image;
#[cfg(windows)]
mod watch;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, WebviewWindow};

use history::{History, Kind, StoredText};

/// What starts the sealed file. The same magic as the dictation history: sealed with the user's DPAPI key.
const SEALED: &[u8] = b"LUMEN-DPAPI-1\n";
/// Characters of a text the list shows; the whole text is copied back.
const PREVIEW_CHARS: usize = 320;

/// Active watcher-suppression scopes (ref-counted so overlapping transactions stay suppressed).
static WATCH_SUPPRESSED: AtomicUsize = AtomicUsize::new(0);

/// Keeps the clipboard watcher from scheduling timers or calling `OpenClipboard`
/// while Lumen is performing a coordinated clipboard transaction.
#[must_use = "dropping WatchSuppression immediately re-enables the clipboard watcher"]
pub struct WatchSuppression {
    _private: (),
}

impl Drop for WatchSuppression {
    fn drop(&mut self) {
        WATCH_SUPPRESSED.fetch_sub(1, Ordering::SeqCst);
    }
}

/// Suppresses the clipboard watcher until the returned guard is dropped.
pub fn suppress_watch() -> WatchSuppression {
    WATCH_SUPPRESSED.fetch_add(1, Ordering::SeqCst);
    WatchSuppression { _private: () }
}

/// Whether one or more clipboard transactions currently suppress the watcher.
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
pub fn is_watch_suppressed() -> bool {
    WATCH_SUPPRESSED.load(Ordering::SeqCst) > 0
}

/// Pure gate used by the watcher before scheduling a settle/retry timer or opening the clipboard.
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
pub(crate) fn should_skip_watch_event(suppressed: bool, seq: u32, own: u32) -> bool {
    suppressed || (seq != 0 && seq == own)
}

/// Marks the current clipboard sequence number as written by Lumen itself so it is not recorded in history.
pub fn mark_own() {
    watch::mark_own();
}

/// Current OS clipboard sequence number (`GetClipboardSequenceNumber` on Windows, `None` elsewhere).
pub fn sequence() -> Option<u32> {
    #[cfg(windows)]
    {
        Some(watch::sequence())
    }
    #[cfg(not(windows))]
    {
        None
    }
}

#[cfg(not(windows))]
mod watch {
    pub enum Copied {
        Text(String),
        Png { bytes: Vec<u8> },
    }
    pub fn start(_sink: impl Fn(Copied) + Send + Sync + 'static) {}
    pub fn stop() {}
    pub fn mark_own() {}
}

#[derive(Default)]
struct Service {
    history: History,
    /// Full PNGs by item id (memory only).
    images: HashMap<u64, Vec<u8>>,
    enabled: bool,
    loaded: bool,
}

static SERVICE: Mutex<Option<Service>> = Mutex::new(None);

fn with<T>(f: impl FnOnce(&mut Service) -> T) -> T {
    let mut guard = SERVICE.lock().unwrap_or_else(|e| e.into_inner());
    let service = guard.get_or_insert_with(Service::default);
    if !service.loaded {
        service.loaded = true;
        service.enabled = load_prefs();
        service.history = History::from_stored(load_texts());
    }
    f(service)
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

// ── Disk ──────────────────────────────────────────────────────────────────────

fn folder() -> PathBuf {
    crate::settings::local_dir().join("Clipboard")
}

#[derive(Serialize, Deserialize)]
#[serde(default)]
struct Prefs {
    enabled: bool,
}

impl Default for Prefs {
    fn default() -> Self {
        Prefs { enabled: true }
    }
}

fn load_prefs() -> bool {
    std::fs::read_to_string(folder().join("prefs.json"))
        .ok()
        .and_then(|text| serde_json::from_str::<Prefs>(&text).ok())
        .unwrap_or_default()
        .enabled
}

/// The bytes of the saved texts: sealed, or None when the system cannot seal (nothing is written then).
fn seal_texts(texts: &[StoredText], protect: impl Fn(&[u8]) -> Option<Vec<u8>>) -> Option<Vec<u8>> {
    let json = serde_json::to_vec(texts).ok()?;
    protect(&json).map(|sealed| [SEALED, &sealed].concat())
}

/// The saved texts out of a file's bytes; anything that is not sealed by us reads as empty.
fn unseal_texts(bytes: &[u8], unprotect: impl Fn(&[u8]) -> Option<Vec<u8>>) -> Vec<StoredText> {
    bytes
        .strip_prefix(SEALED)
        .and_then(unprotect)
        .and_then(|plain| serde_json::from_slice(&plain).ok())
        .unwrap_or_default()
}

fn load_texts() -> Vec<StoredText> {
    std::fs::read(folder().join("history.bin"))
        .map(|bytes| unseal_texts(&bytes, crate::platform::unprotect_for_user))
        .unwrap_or_default()
}

fn write_file(name: &str, bytes: &[u8]) {
    let dir = folder();
    if crate::platform::ensure_private_dir(&dir).is_err() {
        return;
    }
    let tmp = dir.join(format!("{name}.tmp"));
    if std::fs::write(&tmp, bytes).is_ok() {
        let _ = std::fs::rename(&tmp, dir.join(name));
    }
}

fn save_texts(service: &Service) {
    let texts = service.history.stored_texts();
    if texts.is_empty() {
        let _ = std::fs::remove_file(folder().join("history.bin"));
        return;
    }
    // Not sealable (Linux): memory only, never plain text on disk.
    if let Some(bytes) = seal_texts(&texts, crate::platform::protect_for_user) {
        write_file("history.bin", &bytes);
    }
}

fn forget_gone_images(service: &mut Service) {
    let history = &service.history;
    service.images.retain(|id, _| history.contains(*id));
}

// ── Recording ─────────────────────────────────────────────────────────────────

fn record(app: &AppHandle, copy: watch::Copied) {
    let changed = with(|s| {
        if !s.enabled {
            return false;
        }
        let now = now_ms();
        match copy {
            watch::Copied::Text(text) => {
                if s.history.add_text(&text, now).is_none() {
                    return false;
                }
                forget_gone_images(s);
                save_texts(s);
                true
            }
            watch::Copied::Png { bytes } => {
                let Some((w, h)) = image::png_size(&bytes) else {
                    return false;
                };
                let Some(thumb) = image::thumbnail_data_url(&bytes) else {
                    return false;
                };
                let Some(id) =
                    s.history
                        .add_image(image::content_key(&bytes), bytes.len(), w, h, thumb, now)
                else {
                    return false;
                };
                s.images.insert(id, bytes);
                forget_gone_images(s);
                true
            }
        }
    });
    if changed {
        let _ = app.emit_to(crate::island::WINDOW_LABEL, "clipboard-changed", ());
    }
}

/// At launch: starts the listener when the history is on.
pub fn setup(app: &AppHandle) {
    if with(|s| s.enabled) {
        listen(app);
    }
}

fn listen(app: &AppHandle) {
    let app = app.clone();
    watch::start(move |copy| record(&app, copy));
}

// ── What Lumen puts on the clipboard itself ───────────────────────────────────

/// Text on the clipboard that is not recorded in the history (a copied code, a read text).
pub fn write_text_own(text: &str) -> bool {
    let _guard = suppress_watch();
    let ok = arboard::Clipboard::new()
        .ok()
        .and_then(|mut c| c.set_text(text).ok())
        .is_some();
    if ok {
        mark_own();
    }
    ok
}

// ── Commands (the island only) ────────────────────────────────────────────────

fn island_only(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == crate::island::WINDOW_LABEL {
        Ok(())
    } else {
        Err("not from this window".into())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemView {
    pub id: u64,
    pub kind: Kind,
    /// The start of a text.
    pub preview: String,
    pub chars: usize,
    /// A picture's small preview (a `data:` address).
    pub thumb: String,
    pub width: u32,
    pub height: u32,
    pub pinned: bool,
    pub at_ms: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ListView {
    pub enabled: bool,
    pub items: Vec<ItemView>,
}

fn preview(text: &str) -> String {
    let mut out: String = text.chars().take(PREVIEW_CHARS).collect();
    if text.chars().count() > PREVIEW_CHARS {
        out.push('…');
    }
    out
}

#[tauri::command]
pub fn clipboard_list(window: WebviewWindow) -> Result<ListView, String> {
    island_only(&window)?;
    Ok(with(|s| ListView {
        enabled: s.enabled,
        items: s
            .history
            .display_order()
            .into_iter()
            .map(|item| ItemView {
                id: item.id,
                kind: item.kind,
                preview: preview(&item.text),
                chars: item.text.chars().count(),
                thumb: item.thumb.clone(),
                width: item.width,
                height: item.height,
                pinned: item.pinned,
                at_ms: item.at_ms,
            })
            .collect(),
    }))
}

/// A click on an item: it goes back to the clipboard (and is the newest again).
#[tauri::command]
pub fn clipboard_copy(window: WebviewWindow, id: u64) -> Result<bool, String> {
    island_only(&window)?;
    let found = with(|s| {
        let item = s.history.get(id)?;
        Some((item.kind, item.text.clone(), s.images.get(&id).cloned()))
    });
    let Some((kind, text, png)) = found else {
        return Ok(false);
    };
    let ok = {
        let _guard = suppress_watch();
        let ok = match kind {
            Kind::Text => arboard::Clipboard::new()
                .ok()
                .and_then(|mut c| c.set_text(text).ok())
                .is_some(),
            Kind::Image => png.is_some_and(|bytes| crate::capture::put_png(&bytes)),
        };
        if ok {
            mark_own();
        }
        ok
    };
    if ok {
        with(|s| {
            s.history.touch(id, now_ms());
            save_texts(s);
        });
    }
    Ok(ok)
}

#[tauri::command]
pub fn clipboard_pin(window: WebviewWindow, id: u64, pinned: bool) -> Result<bool, String> {
    island_only(&window)?;
    Ok(with(|s| {
        let ok = s.history.set_pinned(id, pinned);
        if ok {
            save_texts(s);
        }
        ok
    }))
}

#[tauri::command]
pub fn clipboard_delete(window: WebviewWindow, id: u64) -> Result<bool, String> {
    island_only(&window)?;
    Ok(with(|s| {
        let ok = s.history.remove(id);
        forget_gone_images(s);
        save_texts(s);
        ok
    }))
}

/// "Limpar tudo": every item, pinned ones too, and the sealed file.
#[tauri::command]
pub fn clipboard_clear(window: WebviewWindow) -> Result<(), String> {
    island_only(&window)?;
    with(|s| {
        s.history.clear();
        s.images.clear();
        save_texts(s);
    });
    Ok(())
}

/// The switch. Off: the listener closes and nothing new is recorded (what was kept stays until cleared).
#[tauri::command]
pub fn clipboard_set_enabled(
    window: WebviewWindow,
    app: AppHandle,
    enabled: bool,
) -> Result<bool, String> {
    island_only(&window)?;
    with(|s| s.enabled = enabled);
    if let Ok(json) = serde_json::to_vec(&Prefs { enabled }) {
        write_file("prefs.json", &json);
    }
    if enabled {
        listen(&app);
    } else {
        watch::stop();
    }
    Ok(enabled)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fake_protect(data: &[u8]) -> Option<Vec<u8>> {
        Some(data.iter().map(|b| b ^ 0x5A).collect())
    }

    fn sample() -> Vec<StoredText> {
        vec![StoredText {
            text: "segredo do cliente".into(),
            pinned: true,
            at_ms: 9,
        }]
    }

    #[test]
    fn the_saved_file_never_holds_the_text_in_the_clear() {
        let bytes = seal_texts(&sample(), fake_protect).unwrap();
        assert!(bytes.starts_with(SEALED));
        assert!(!String::from_utf8_lossy(&bytes).contains("segredo"));
    }

    #[test]
    fn where_nothing_can_seal_nothing_is_written() {
        assert!(seal_texts(&sample(), |_| None).is_none());
    }

    #[test]
    fn a_sealed_file_comes_back_and_a_plain_or_foreign_one_reads_as_empty() {
        let bytes = seal_texts(&sample(), fake_protect).unwrap();
        assert_eq!(unseal_texts(&bytes, fake_protect), sample());
        // Plain JSON (never written by this app) is not read.
        assert!(unseal_texts(&serde_json::to_vec(&sample()).unwrap(), fake_protect).is_empty());
        // Sealed by another user: the system refuses, so it is empty.
        assert!(unseal_texts(&bytes, |_| None).is_empty());
        assert!(unseal_texts(b"", fake_protect).is_empty());
    }

    #[test]
    fn the_preview_cuts_a_long_text_and_marks_it() {
        assert_eq!(preview("curto"), "curto");
        let long = "a".repeat(PREVIEW_CHARS + 10);
        let shown = preview(&long);
        assert_eq!(shown.chars().count(), PREVIEW_CHARS + 1);
        assert!(shown.ends_with('…'));
    }

    #[test]
    fn watch_suppression_guard_is_scoped_and_ref_counted() {
        assert!(!is_watch_suppressed());
        let first = suppress_watch();
        assert!(is_watch_suppressed());
        {
            let second = suppress_watch();
            assert!(is_watch_suppressed());
            drop(second);
        }
        // Still suppressed until the outer guard drops.
        assert!(is_watch_suppressed());
        drop(first);
        assert!(!is_watch_suppressed());
    }

    #[test]
    fn watcher_gate_skips_when_suppressed_or_own_sequence() {
        assert!(should_skip_watch_event(true, 10, 0));
        assert!(should_skip_watch_event(true, 10, 9));
        assert!(should_skip_watch_event(false, 42, 42));
        // Sequence 0 (uninitialized / failed GetClipboardSequenceNumber) is not treated as own.
        assert!(!should_skip_watch_event(false, 0, 0));
        // A different sequence while not suppressed is handled normally.
        assert!(!should_skip_watch_event(false, 43, 42));
    }
}
