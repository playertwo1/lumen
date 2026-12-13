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
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, WebviewWindow};

use history::{match_snippet, text_lines, History, Kind, KindFilter, StoredText};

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
#[cfg(windows)]
static TARGET_WINDOW: Mutex<Option<u64>> = Mutex::new(None);
static PASTE_IN_FLIGHT: AtomicBool = AtomicBool::new(false);

struct PasteGuard;

impl PasteGuard {
    fn try_acquire() -> Option<Self> {
        PASTE_IN_FLIGHT
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .ok()
            .map(|_| PasteGuard)
    }
}

impl Drop for PasteGuard {
    fn drop(&mut self) {
        PASTE_IN_FLIGHT.store(false, Ordering::SeqCst);
    }
}

/// Remembers the current external foreground window before the island activates so `clipboard_paste`
/// can verify the exact prior target without ever forcing focus.
pub fn remember_target_window() {
    #[cfg(windows)]
    {
        // `foreground_app()` returns None when the foreground window belongs to this process.
        if crate::flow::os::foreground_app().is_some() {
            if let Some(hwnd) = crate::flow::os::foreground_window() {
                *TARGET_WINDOW.lock().unwrap_or_else(|e| e.into_inner()) = Some(hwnd);
            }
        }
    }
}

#[cfg(windows)]
fn is_valid_target_hwnd(raw: u64) -> bool {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{IsIconic, IsWindow, IsWindowVisible};
    if raw == 0 {
        return false;
    }
    let hwnd = HWND(raw as usize as *mut _);
    unsafe {
        IsWindow(Some(hwnd)).as_bool()
            && IsWindowVisible(hwnd).as_bool()
            && !IsIconic(hwnd).as_bool()
    }
}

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

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchItemView {
    pub id: u64,
    pub kind: Kind,
    pub preview: String,
    pub snippet: String,
    pub chars: usize,
    pub lines: usize,
    pub thumb: String,
    pub width: u32,
    pub height: u32,
    pub pinned: bool,
    pub at_ms: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResult {
    pub enabled: bool,
    pub items: Vec<SearchItemView>,
    pub total_matches: usize,
    pub total_items: usize,
    pub pinned_count: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemDetail {
    pub id: u64,
    pub kind: Kind,
    pub text: String,
    pub chars: usize,
    pub lines: usize,
    pub thumb: String,
    pub width: u32,
    pub height: u32,
    pub pinned: bool,
    pub at_ms: u64,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PasteOutcome {
    pub copied: bool,
    pub pasted: bool,
    pub reason: &'static str,
}

fn preview(text: &str) -> String {
    let mut out: String = text.chars().take(PREVIEW_CHARS).collect();
    if text.chars().count() > PREVIEW_CHARS {
        out.push('…');
    }
    out
}

fn write_item_to_clipboard(id: u64) -> Option<bool> {
    let found = with(|s| {
        let item = s.history.get(id)?;
        Some((item.kind, item.text.clone(), s.images.get(&id).cloned()))
    });
    let (kind, text, png) = found?;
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
    Some(ok)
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

/// Full-text search across stored in-memory items (past the 320-char preview cap), with kind and pinned filters.
#[tauri::command]
pub fn clipboard_search(
    window: WebviewWindow,
    query: Option<String>,
    kind: Option<KindFilter>,
    pinned_only: Option<bool>,
) -> Result<SearchResult, String> {
    island_only(&window)?;
    let query = query.unwrap_or_default();
    let kind = kind.unwrap_or_default();
    let pinned_only = pinned_only.unwrap_or(false);
    Ok(with(|s| {
        let total_items = s.history.items().len();
        let pinned_count = s.history.items().iter().filter(|i| i.pinned).count();
        let matches = s.history.search(&query, kind, pinned_only);
        let total_matches = matches.len();
        let items = matches
            .into_iter()
            .map(|item| SearchItemView {
                id: item.id,
                kind: item.kind,
                preview: preview(&item.text),
                snippet: if item.kind == Kind::Text {
                    match_snippet(&item.text, &query, PREVIEW_CHARS)
                } else {
                    String::new()
                },
                chars: item.text.chars().count(),
                lines: if item.kind == Kind::Text {
                    text_lines(&item.text)
                } else {
                    0
                },
                thumb: item.thumb.clone(),
                width: item.width,
                height: item.height,
                pinned: item.pinned,
                at_ms: item.at_ms,
            })
            .collect();
        SearchResult {
            enabled: s.enabled,
            items,
            total_matches,
            total_items,
            pinned_count,
        }
    }))
}

/// Full text or image metadata of one selected item, loaded on demand for the inline preview drawer.
#[tauri::command]
pub fn clipboard_get_item(window: WebviewWindow, id: u64) -> Result<Option<ItemDetail>, String> {
    island_only(&window)?;
    Ok(with(|s| {
        s.history.get(id).map(|item| ItemDetail {
            id: item.id,
            kind: item.kind,
            text: item.text.clone(),
            chars: item.text.chars().count(),
            lines: if item.kind == Kind::Text {
                text_lines(&item.text)
            } else {
                0
            },
            thumb: item.thumb.clone(),
            width: item.width,
            height: item.height,
            pinned: item.pinned,
            at_ms: item.at_ms,
        })
    }))
}

/// A click on an item: it goes back to the clipboard (and is the newest again).
#[tauri::command]
pub fn clipboard_copy(window: WebviewWindow, id: u64) -> Result<bool, String> {
    island_only(&window)?;
    Ok(write_item_to_clipboard(id).unwrap_or(false))
}

#[cfg(any(windows, test))]
const FOCUS_POLL_ATTEMPTS: usize = 8;
#[cfg(windows)]
const FOCUS_POLL_INTERVAL_MS: u64 = 15;

#[cfg(any(windows, test))]
const PASTE_MODIFIERS: [&str; 8] = [
    "ControlLeft",
    "ControlRight",
    "AltLeft",
    "AltRight",
    "ShiftLeft",
    "ShiftRight",
    "MetaLeft",
    "MetaRight",
];

#[cfg(any(windows, test))]
trait PasteOs {
    fn is_valid_target_hwnd(&self, hwnd: u64) -> bool;
    fn foreground_window(&mut self) -> Option<u64>;
    fn focus_hwnd(&mut self, hwnd: u64) -> bool;
    fn sleep_poll(&mut self);
    fn wait_key_released(&mut self, codes: &[String]) -> bool;
    fn foreground_is_elevated(&mut self) -> bool;
    fn send_paste(&mut self, shift: bool) -> Result<(), String>;
}

#[cfg(windows)]
struct WindowsPasteOs;

#[cfg(windows)]
impl PasteOs for WindowsPasteOs {
    fn is_valid_target_hwnd(&self, hwnd: u64) -> bool {
        is_valid_target_hwnd(hwnd)
    }

    fn foreground_window(&mut self) -> Option<u64> {
        crate::flow::os::foreground_window()
    }

    fn focus_hwnd(&mut self, hwnd: u64) -> bool {
        crate::platform::focus_hwnd(hwnd)
    }

    fn sleep_poll(&mut self) {
        std::thread::sleep(std::time::Duration::from_millis(FOCUS_POLL_INTERVAL_MS));
    }

    fn wait_key_released(&mut self, codes: &[String]) -> bool {
        crate::flow::os::wait_key_released(codes)
    }

    fn foreground_is_elevated(&mut self) -> bool {
        crate::flow::os::foreground_is_elevated()
    }

    fn send_paste(&mut self, shift: bool) -> Result<(), String> {
        crate::flow::os::send_paste(shift)
    }
}

#[cfg(any(windows, test))]
fn execute_windows_paste(
    target_hwnd: Option<u64>,
    island_hwnd: Option<u64>,
    shift: bool,
    os: &mut impl PasteOs,
) -> PasteOutcome {
    let Some(target_hwnd) = target_hwnd else {
        return PasteOutcome {
            copied: true,
            pasted: false,
            reason: "window_changed",
        };
    };
    if island_hwnd == Some(target_hwnd) || !os.is_valid_target_hwnd(target_hwnd) {
        return PasteOutcome {
            copied: true,
            pasted: false,
            reason: "window_changed",
        };
    }

    // Only hand off focus when the Island itself still owns the foreground.
    // Never force focus onto a dead, hidden, minimized, or uncaptured window,
    // and never steal focus if the user switched to another external app.
    let current_fg = os.foreground_window();
    let in_front = if current_fg == Some(target_hwnd) {
        true
    } else if island_hwnd.is_some() && current_fg == island_hwnd {
        let _ = os.focus_hwnd(target_hwnd);
        let mut focused = os.foreground_window() == Some(target_hwnd);
        if !focused {
            for _ in 0..FOCUS_POLL_ATTEMPTS {
                os.sleep_poll();
                if os.foreground_window() == Some(target_hwnd) {
                    focused = true;
                    break;
                }
            }
        }
        focused
    } else {
        false
    };
    if !in_front {
        return PasteOutcome {
            copied: true,
            pasted: false,
            reason: "window_changed",
        };
    }

    let modifiers: Vec<String> = PASTE_MODIFIERS.into_iter().map(String::from).collect();
    if !os.wait_key_released(&modifiers) {
        return PasteOutcome {
            copied: true,
            pasted: false,
            reason: "modifier_held",
        };
    }
    if !os.is_valid_target_hwnd(target_hwnd) || os.foreground_window() != Some(target_hwnd) {
        return PasteOutcome {
            copied: true,
            pasted: false,
            reason: "window_changed",
        };
    }
    if os.foreground_is_elevated() {
        crate::log::line("clipboard: paste skipped, target_elevated=true");
        return PasteOutcome {
            copied: true,
            pasted: false,
            reason: "elevated_target",
        };
    }
    match os.send_paste(shift) {
        Ok(()) => PasteOutcome {
            copied: true,
            pasted: true,
            reason: "pasted",
        },
        Err(_) => PasteOutcome {
            copied: true,
            pasted: false,
            reason: "keystroke_failed",
        },
    }
}

/// Copies the item with `watch::mark_own()`, restores `WS_EX_NOACTIVATE` on the main thread,
/// hands focus back to the validated prior external window only when the island still owns
/// foreground focus, waits off the main thread for modifiers to release, checks UIPI elevation,
/// and sends one `Ctrl+V` or `Ctrl+Shift+V` keystroke.
#[tauri::command]
pub async fn clipboard_paste(
    window: WebviewWindow,
    id: u64,
    shift: Option<bool>,
) -> Result<PasteOutcome, String> {
    island_only(&window)?;
    let Some(_guard) = PasteGuard::try_acquire() else {
        return Ok(PasteOutcome {
            copied: false,
            pasted: false,
            reason: "busy",
        });
    };
    let write_res = tauri::async_runtime::spawn_blocking(move || write_item_to_clipboard(id)).await;
    let ok = match write_res {
        Ok(Some(ok)) => ok,
        Ok(None) => {
            return Ok(PasteOutcome {
                copied: false,
                pasted: false,
                reason: "not_found",
            });
        }
        Err(_) => false,
    };
    if !ok {
        return Ok(PasteOutcome {
            copied: false,
            pasted: false,
            reason: "clipboard_failed",
        });
    }
    let w = window.clone();
    let _ = window.run_on_main_thread(move || {
        crate::platform::set_activating(&w, false);
    });

    #[cfg(windows)]
    {
        let island_hwnd = crate::platform::window_hwnd(&window);
        let shift = shift.unwrap_or(false);
        let outcome = tauri::async_runtime::spawn_blocking(move || {
            let target = *TARGET_WINDOW.lock().unwrap_or_else(|e| e.into_inner());
            let mut os = WindowsPasteOs;
            execute_windows_paste(target, island_hwnd, shift, &mut os)
        })
        .await
        .unwrap_or(PasteOutcome {
            copied: true,
            pasted: false,
            reason: "keystroke_failed",
        });
        Ok(outcome)
    }

    #[cfg(not(windows))]
    {
        let _ = shift;
        Ok(PasteOutcome {
            copied: true,
            pasted: false,
            reason: "unsupported",
        })
    }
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

/// "Limpar histórico": removes only unpinned items, keeping pinned items and their sealed persistence intact.
#[tauri::command]
pub fn clipboard_clear_unpinned(window: WebviewWindow) -> Result<usize, String> {
    island_only(&window)?;
    Ok(with(|s| {
        let removed = s.history.clear_unpinned();
        forget_gone_images(s);
        save_texts(s);
        removed
    }))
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
    fn paste_guard_blocks_concurrent_pastes_and_releases_on_drop() {
        let first = PasteGuard::try_acquire();
        assert!(first.is_some());
        assert!(PasteGuard::try_acquire().is_none());
        drop(first);
        assert!(PasteGuard::try_acquire().is_some());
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

    struct FakePasteOs {
        valid_target: bool,
        valid_after_wait: Option<bool>,
        fg_sequence: std::collections::VecDeque<Option<u64>>,
        last_fg: Option<u64>,
        wait_released: bool,
        elevated: bool,
        send_ok: bool,
        waited: bool,
        events: Vec<&'static str>,
        focused_hwnds: Vec<u64>,
        sent_shifts: Vec<bool>,
        poll_sleeps: usize,
    }

    impl FakePasteOs {
        fn new(fg_sequence: Vec<Option<u64>>) -> Self {
            let last_fg = fg_sequence.last().copied().flatten();
            Self {
                valid_target: true,
                valid_after_wait: None,
                fg_sequence: fg_sequence.into(),
                last_fg,
                wait_released: true,
                elevated: false,
                send_ok: true,
                waited: false,
                events: Vec::new(),
                focused_hwnds: Vec::new(),
                sent_shifts: Vec::new(),
                poll_sleeps: 0,
            }
        }
    }

    impl PasteOs for FakePasteOs {
        fn is_valid_target_hwnd(&self, _hwnd: u64) -> bool {
            if self.waited {
                self.valid_after_wait.unwrap_or(self.valid_target)
            } else {
                self.valid_target
            }
        }

        fn foreground_window(&mut self) -> Option<u64> {
            self.events.push("fg");
            if let Some(next) = self.fg_sequence.pop_front() {
                self.last_fg = next;
                next
            } else {
                self.last_fg
            }
        }

        fn focus_hwnd(&mut self, hwnd: u64) -> bool {
            self.events.push("focus");
            self.focused_hwnds.push(hwnd);
            true
        }

        fn sleep_poll(&mut self) {
            self.events.push("sleep");
            self.poll_sleeps += 1;
        }

        fn wait_key_released(&mut self, _codes: &[String]) -> bool {
            self.events.push("wait");
            self.waited = true;
            self.wait_released
        }

        fn foreground_is_elevated(&mut self) -> bool {
            self.events.push("elevated");
            self.elevated
        }

        fn send_paste(&mut self, shift: bool) -> Result<(), String> {
            self.events.push("send");
            self.sent_shifts.push(shift);
            if self.send_ok {
                Ok(())
            } else {
                Err("refused".into())
            }
        }
    }

    #[test]
    fn windows_paste_hands_focus_from_island_to_target_and_sends_once() {
        let mut os = FakePasteOs::new(vec![Some(200), Some(200), Some(100), Some(100)]);
        let out = execute_windows_paste(Some(100), Some(200), false, &mut os);
        assert_eq!(
            out,
            PasteOutcome {
                copied: true,
                pasted: true,
                reason: "pasted",
            }
        );
        assert_eq!(os.focused_hwnds, vec![100]);
        assert_eq!(os.poll_sleeps, 1);
        assert_eq!(os.sent_shifts, vec![false]);
        assert_eq!(
            os.events,
            vec!["fg", "focus", "fg", "sleep", "fg", "wait", "fg", "elevated", "send"]
        );
    }

    #[test]
    fn windows_paste_skips_focus_hwnd_when_target_already_in_front() {
        let mut os = FakePasteOs::new(vec![Some(100), Some(100)]);
        let out = execute_windows_paste(Some(100), Some(200), true, &mut os);
        assert_eq!(
            out,
            PasteOutcome {
                copied: true,
                pasted: true,
                reason: "pasted",
            }
        );
        assert!(os.focused_hwnds.is_empty());
        assert_eq!(os.poll_sleeps, 0);
        assert_eq!(os.sent_shifts, vec![true]);
        assert_eq!(os.events, vec!["fg", "wait", "fg", "elevated", "send"]);
    }

    #[test]
    fn windows_paste_blocks_elevated_target_after_modifier_wait_and_reverification() {
        let mut os = FakePasteOs::new(vec![Some(200), Some(100), Some(100)]);
        os.elevated = true;
        let out = execute_windows_paste(Some(100), Some(200), false, &mut os);
        assert_eq!(
            out,
            PasteOutcome {
                copied: true,
                pasted: false,
                reason: "elevated_target",
            }
        );
        assert_eq!(os.focused_hwnds, vec![100]);
        assert!(os.sent_shifts.is_empty());
        assert_eq!(
            os.events,
            vec!["fg", "focus", "fg", "wait", "fg", "elevated"]
        );
    }

    #[test]
    fn windows_paste_skips_focus_hwnd_when_user_switched_to_another_external_app() {
        let mut os = FakePasteOs::new(vec![Some(300)]);
        let out = execute_windows_paste(Some(100), Some(200), false, &mut os);
        assert_eq!(
            out,
            PasteOutcome {
                copied: true,
                pasted: false,
                reason: "window_changed",
            }
        );
        assert!(os.focused_hwnds.is_empty());
        assert!(os.sent_shifts.is_empty());
        assert_eq!(os.events, vec!["fg"]);
    }

    #[test]
    fn windows_paste_skips_focus_hwnd_for_missing_or_invalid_target() {
        let mut os = FakePasteOs::new(vec![Some(200)]);
        assert_eq!(
            execute_windows_paste(None, Some(200), false, &mut os),
            PasteOutcome {
                copied: true,
                pasted: false,
                reason: "window_changed",
            }
        );
        assert!(os.focused_hwnds.is_empty());
        assert!(os.events.is_empty());

        os.valid_target = false;
        assert_eq!(
            execute_windows_paste(Some(100), Some(200), false, &mut os),
            PasteOutcome {
                copied: true,
                pasted: false,
                reason: "window_changed",
            }
        );
        assert!(os.focused_hwnds.is_empty());
        assert!(os.events.is_empty());
    }

    #[test]
    fn windows_paste_returns_window_changed_when_focus_handoff_times_out() {
        let mut os = FakePasteOs::new(vec![Some(200)]);
        let out = execute_windows_paste(Some(100), Some(200), false, &mut os);
        assert_eq!(
            out,
            PasteOutcome {
                copied: true,
                pasted: false,
                reason: "window_changed",
            }
        );
        assert_eq!(os.focused_hwnds, vec![100]);
        assert_eq!(os.poll_sleeps, FOCUS_POLL_ATTEMPTS);
        assert!(os.sent_shifts.is_empty());
    }

    #[test]
    fn windows_paste_returns_modifier_held_without_checking_elevation_or_sending() {
        let mut os = FakePasteOs::new(vec![Some(200), Some(100)]);
        os.wait_released = false;
        let out = execute_windows_paste(Some(100), Some(200), false, &mut os);
        assert_eq!(
            out,
            PasteOutcome {
                copied: true,
                pasted: false,
                reason: "modifier_held",
            }
        );
        assert!(os.sent_shifts.is_empty());
        assert_eq!(os.events, vec!["fg", "focus", "fg", "wait"]);
    }

    #[test]
    fn windows_paste_rechecks_target_validity_and_foreground_after_modifier_wait() {
        let mut os = FakePasteOs::new(vec![Some(200), Some(100), Some(300)]);
        let out = execute_windows_paste(Some(100), Some(200), false, &mut os);
        assert_eq!(
            out,
            PasteOutcome {
                copied: true,
                pasted: false,
                reason: "window_changed",
            }
        );
        assert!(os.sent_shifts.is_empty());
        assert_eq!(os.events, vec!["fg", "focus", "fg", "wait", "fg"]);

        let mut os2 = FakePasteOs::new(vec![Some(200), Some(100), Some(100)]);
        os2.valid_after_wait = Some(false);
        let out2 = execute_windows_paste(Some(100), Some(200), false, &mut os2);
        assert_eq!(
            out2,
            PasteOutcome {
                copied: true,
                pasted: false,
                reason: "window_changed",
            }
        );
        assert!(os2.sent_shifts.is_empty());
    }

    #[test]
    fn windows_paste_reports_keystroke_failed_when_send_paste_errors() {
        let mut os = FakePasteOs::new(vec![Some(200), Some(100), Some(100)]);
        os.send_ok = false;
        let out = execute_windows_paste(Some(100), Some(200), false, &mut os);
        assert_eq!(
            out,
            PasteOutcome {
                copied: true,
                pasted: false,
                reason: "keystroke_failed",
            }
        );
        assert_eq!(os.sent_shifts, vec![false]);
    }
}
