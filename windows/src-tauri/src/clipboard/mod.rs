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

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, WebviewWindow};

use history::{
    build_preview, clamp_max_items, History, Kind, KindFilter, StoredHistory, MAX_ITEMS,
    PREVIEW_CHARS,
};

/// What starts the sealed file. The same magic as the dictation history: sealed with the user's DPAPI key.
const SEALED: &[u8] = b"LUMEN-DPAPI-1\n";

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

/// Current OS clipboard sequence number (`GetClipboardSequenceNumber` on Windows).
pub fn sequence() -> Option<u32> {
    Some(watch::sequence())
}

/// How long a deleted item remains recoverable via `clipboard_undo_delete`.
const UNDO_WINDOW_MS: u64 = 8_000;

struct PendingUndo {
    item: history::Item,
    png: Option<Vec<u8>>,
    deleted_at_ms: u64,
}

#[derive(Default)]
struct Service {
    history: History,
    /// Full PNGs by item id (unpinned in memory only; pinned images also sealed on disk).
    images: HashMap<u64, Vec<u8>>,
    /// Content keys of pinned images successfully sealed on disk.
    persisted_image_keys: HashSet<u64>,
    /// Whether `history.bin` is sealable on this platform.
    history_persisted: bool,
    /// Short-lived in-memory slot holding the last deleted item for undo.
    pending_undo: Option<PendingUndo>,
    prefs: Prefs,
    loaded: bool,
}

static SERVICE: Mutex<Option<Service>> = Mutex::new(None);
/// Snapshot of normalized excluded app IDs for lock-free-of-SERVICE checks in `watch.rs`.
static EXCLUDED_APPS: Mutex<Vec<String>> = Mutex::new(Vec::new());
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
        let prefs = load_prefs();
        sync_excluded_apps(&prefs.excluded_apps);
        let dir = folder();
        let (history, images, persisted_image_keys) =
            load_history_from(&dir, prefs.max_items, crate::platform::unprotect_for_user);
        service.prefs = prefs;
        service.history = history;
        service.images = images;
        service.persisted_image_keys = persisted_image_keys;
        service.history_persisted = cfg!(windows);
    }
    f(service)
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

// ── Disk & Preferences ────────────────────────────────────────────────────────

fn folder() -> PathBuf {
    crate::settings::local_dir().join("Clipboard")
}

fn pinned_images_dir(base: &Path) -> PathBuf {
    base.join("pinned-images")
}

fn pinned_image_filename(key: u64) -> String {
    format!("{key:016x}.bin")
}

/// Normalizes an app identifier (process stem or user input) to lowercase without `.exe`.
pub fn normalize_app_id(raw: &str) -> Option<String> {
    let trimmed = raw.trim().to_lowercase();
    let trimmed = trimmed.strip_suffix(".exe").unwrap_or(&trimmed).trim();
    (!trimmed.is_empty()).then(|| trimmed.to_string())
}

/// Normalizes and deduplicates a list of excluded app identifiers while preserving order.
pub fn normalize_excluded_apps(apps: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for raw in apps {
        if let Some(norm) = normalize_app_id(&raw) {
            if seen.insert(norm.clone()) {
                out.push(norm);
            }
        }
    }
    out
}

/// Pure matcher checking whether `app_id` is in `excluded`.
pub fn is_app_excluded_in(app_id: &str, excluded: &[String]) -> bool {
    let Some(norm) = normalize_app_id(app_id) else {
        return false;
    };
    excluded.iter().any(|entry| entry == &norm)
}

#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn is_excluded_app(app_id: &str) -> bool {
    let guard = EXCLUDED_APPS.lock().unwrap_or_else(|e| e.into_inner());
    is_app_excluded_in(app_id, &guard)
}

fn sync_excluded_apps(apps: &[String]) {
    *EXCLUDED_APPS.lock().unwrap_or_else(|e| e.into_inner()) = apps.to_vec();
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Prefs {
    pub enabled: bool,
    pub max_items: usize,
    pub excluded_apps: Vec<String>,
}

impl Default for Prefs {
    fn default() -> Self {
        Prefs {
            enabled: true,
            max_items: MAX_ITEMS,
            excluded_apps: Vec::new(),
        }
    }
}

impl Prefs {
    fn normalized(mut self) -> Self {
        self.max_items = clamp_max_items(self.max_items);
        self.excluded_apps = normalize_excluded_apps(self.excluded_apps);
        self
    }
}

fn load_prefs() -> Prefs {
    std::fs::read_to_string(folder().join("prefs.json"))
        .ok()
        .and_then(|text| serde_json::from_str::<Prefs>(&text).ok())
        .unwrap_or_default()
        .normalized()
}

fn save_prefs(prefs: &Prefs) {
    if let Ok(json) = serde_json::to_vec(prefs) {
        write_file_in(&folder(), "prefs.json", &json);
    }
}

/// Seals raw bytes with the `SEALED` magic header; returns `None` if sealing is unavailable.
fn seal_bytes(plain: &[u8], protect: impl Fn(&[u8]) -> Option<Vec<u8>>) -> Option<Vec<u8>> {
    protect(plain).map(|sealed| [SEALED, &sealed].concat())
}

/// Unseals bytes previously written with `seal_bytes`.
fn unseal_bytes(bytes: &[u8], unprotect: impl Fn(&[u8]) -> Option<Vec<u8>>) -> Option<Vec<u8>> {
    bytes.strip_prefix(SEALED).and_then(unprotect)
}

/// Seals a `StoredHistory` snapshot; returns `None` when the system cannot seal.
fn seal_history(
    stored: &StoredHistory,
    protect: impl Fn(&[u8]) -> Option<Vec<u8>>,
) -> Option<Vec<u8>> {
    let json = serde_json::to_vec(stored).ok()?;
    seal_bytes(&json, protect)
}

/// Unseals a `StoredHistory` (or legacy `Vec<StoredText>`) from sealed bytes.
fn unseal_history(bytes: &[u8], unprotect: impl Fn(&[u8]) -> Option<Vec<u8>>) -> StoredHistory {
    unseal_bytes(bytes, unprotect)
        .and_then(|plain| StoredHistory::from_json_slice(&plain))
        .unwrap_or_default()
}

fn write_file_in(dir: &Path, name: &str, bytes: &[u8]) -> bool {
    if crate::platform::ensure_private_dir(dir).is_err() {
        return false;
    }
    let tmp = dir.join(format!("{name}.tmp"));
    if std::fs::write(&tmp, bytes).is_ok() {
        return std::fs::rename(&tmp, dir.join(name)).is_ok();
    }
    false
}

/// Removes any `.bin` or `.tmp` files in `pinned-images/` whose filename is not in `keep_files`.
fn cleanup_stale_pinned_images(base: &Path, keep_files: &HashSet<String>) {
    let dir = pinned_images_dir(base);
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !keep_files.contains(name) {
            let _ = std::fs::remove_file(path);
        }
    }
}

/// Persists texts, file lists, and DPAPI-sealed pinned images into `base`.
/// Returns `(persisted_image_keys, history_persisted)`.
fn save_history_to(
    base: &Path,
    history: &History,
    images: &HashMap<u64, Vec<u8>>,
    protect: impl Fn(&[u8]) -> Option<Vec<u8>>,
) -> (HashSet<u64>, bool) {
    let mut stored = history.stored_history();
    let img_dir = pinned_images_dir(base);
    let mut persisted_keys = HashSet::new();
    let mut keep_files = HashSet::new();

    for item in history.items() {
        if item.kind == Kind::Image && item.pinned {
            if let Some(png) = images.get(&item.id) {
                let filename = pinned_image_filename(item.key);
                let target = img_dir.join(&filename);
                if target.is_file() {
                    persisted_keys.insert(item.key);
                    keep_files.insert(filename);
                } else if let Some(sealed) = seal_bytes(png, &protect) {
                    if write_file_in(&img_dir, &filename, &sealed) {
                        persisted_keys.insert(item.key);
                        keep_files.insert(filename);
                    }
                }
            }
        }
    }

    // Only reference pinned images that actually exist sealed on disk.
    stored
        .pinned_images
        .retain(|img| persisted_keys.contains(&img.key));
    cleanup_stale_pinned_images(base, &keep_files);

    if stored.is_empty() {
        let _ = std::fs::remove_file(base.join("history.bin"));
        return (persisted_keys, false);
    }

    // Not sealable (Linux): memory only, never plain text on disk.
    let history_persisted = if let Some(bytes) = seal_history(&stored, &protect) {
        write_file_in(base, "history.bin", &bytes)
    } else {
        false
    };
    (persisted_keys, history_persisted)
}

/// Loads `history.bin` and any valid DPAPI-sealed pinned images from `base`, skipping and cleaning up
/// corrupt or orphaned `.bin` files without blocking text/file history recovery.
fn load_history_from(
    base: &Path,
    max_items: usize,
    unprotect: impl Fn(&[u8]) -> Option<Vec<u8>>,
) -> (History, HashMap<u64, Vec<u8>>, HashSet<u64>) {
    let stored = std::fs::read(base.join("history.bin"))
        .map(|bytes| unseal_history(&bytes, &unprotect))
        .unwrap_or_default();

    enum RestoreEntry {
        Text(history::StoredText),
        Files(history::StoredFiles),
        Image {
            meta: history::StoredPinnedImage,
            png: Vec<u8>,
            width: u32,
            height: u32,
            thumb: String,
        },
    }

    impl RestoreEntry {
        fn at_ms(&self) -> u64 {
            match self {
                RestoreEntry::Text(t) => t.at_ms,
                RestoreEntry::Files(f) => f.at_ms,
                RestoreEntry::Image { meta, .. } => meta.at_ms,
            }
        }
    }

    let img_dir = pinned_images_dir(base);
    let mut entries: Vec<RestoreEntry> = Vec::new();
    for t in stored.texts {
        entries.push(RestoreEntry::Text(t));
    }
    for f in stored.files {
        entries.push(RestoreEntry::Files(f));
    }
    for img in stored.pinned_images {
        let filename = pinned_image_filename(img.key);
        let Ok(raw) = std::fs::read(img_dir.join(&filename)) else {
            continue;
        };
        let Some(png) = unseal_bytes(&raw, &unprotect) else {
            continue;
        };
        if png.is_empty() || png.len() > history::MAX_IMAGE_BYTES {
            continue;
        }
        let Some((width, height)) = image::png_size(&png) else {
            continue;
        };
        if !image::size_ok(width, height) {
            continue;
        }
        let Some(thumb) = image::thumbnail_data_url(&png) else {
            continue;
        };
        entries.push(RestoreEntry::Image {
            meta: img,
            png,
            width,
            height,
            thumb,
        });
    }

    // Sort oldest first so newest items end up at index 0.
    entries.sort_by_key(RestoreEntry::at_ms);

    let limit = clamp_max_items(max_items);
    let mut history = History::with_max_items(limit);
    let mut images = HashMap::new();
    let mut persisted_keys = HashSet::new();
    let mut keep_files = HashSet::new();

    for entry in entries {
        match entry {
            RestoreEntry::Text(t) => {
                if let Some(id) =
                    history.add_text_with_source(&t.text, t.at_ms, t.source_app, t.source_app_id)
                {
                    if t.pinned {
                        history.set_pinned(id, true);
                    }
                }
            }
            RestoreEntry::Files(f) => {
                if let Some(id) = history.add_files(f.files, f.at_ms, f.source_app, f.source_app_id)
                {
                    if f.pinned {
                        history.set_pinned(id, true);
                    }
                }
            }
            RestoreEntry::Image {
                meta,
                png,
                width,
                height,
                thumb,
            } => {
                let bytes = png.len();
                if let Some(id) = history.add_image_with_source(
                    meta.key,
                    bytes,
                    width,
                    height,
                    thumb,
                    meta.at_ms,
                    meta.source_app,
                    meta.source_app_id,
                ) {
                    if history.set_pinned(id, true) {
                        images.insert(id, png);
                        persisted_keys.insert(meta.key);
                        keep_files.insert(pinned_image_filename(meta.key));
                    } else {
                        history.remove(id);
                    }
                }
            }
        }
    }

    // Drop any evicted images and clean up corrupt/orphaned .bin files.
    images.retain(|id, _| history.contains(*id));
    cleanup_stale_pinned_images(base, &keep_files);

    (history, images, persisted_keys)
}

fn save_history(service: &mut Service) {
    let dir = folder();
    let (keys, persisted) = save_history_to(
        &dir,
        &service.history,
        &service.images,
        crate::platform::protect_for_user,
    );
    service.persisted_image_keys = keys;
    service.history_persisted = persisted;
}

fn forget_gone_images(service: &mut Service) {
    let history = &service.history;
    service.images.retain(|id, _| history.contains(*id));
}

fn item_is_persisted(service: &Service, item: &history::Item) -> bool {
    match item.kind {
        Kind::Image => item.pinned && service.persisted_image_keys.contains(&item.key),
        Kind::Text | Kind::Files => service.history_persisted,
    }
}

// ── Recording ─────────────────────────────────────────────────────────────────

fn record(app: &AppHandle, copy: watch::Copied) {
    let changed = with(|s| {
        if !s.prefs.enabled {
            return false;
        }
        let now = now_ms();
        match copy {
            watch::Copied::Text { text, meta } => {
                if s.history
                    .add_text_with_source(&text, now, meta.source_app, meta.source_app_id)
                    .is_none()
                {
                    return false;
                }
                forget_gone_images(s);
                save_history(s);
                true
            }
            watch::Copied::Png { bytes, meta } => {
                let Some((w, h)) = image::png_size(&bytes) else {
                    return false;
                };
                let Some(thumb) = image::thumbnail_data_url(&bytes) else {
                    return false;
                };
                let Some(id) = s.history.add_image_with_source(
                    image::content_key(&bytes),
                    bytes.len(),
                    w,
                    h,
                    thumb,
                    now,
                    meta.source_app,
                    meta.source_app_id,
                ) else {
                    return false;
                };
                s.images.insert(id, bytes);
                forget_gone_images(s);
                true
            }
            watch::Copied::Files { files, meta } => {
                if s.history
                    .add_files(files, now, meta.source_app, meta.source_app_id)
                    .is_none()
                {
                    return false;
                }
                forget_gone_images(s);
                save_history(s);
                true
            }
        }
    });
    if changed {
        let _ = app.emit_to(crate::island::WINDOW_LABEL, "clipboard-changed", ());
        let _ = app.emit_to(crate::HUB_LABEL, "clipboard-changed", ());
    }
}

/// At launch: starts the listener when the history is on.
pub fn setup(app: &AppHandle) {
    if with(|s| s.prefs.enabled) {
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

// ── Commands (Island + Hub, with paste restricted to Island) ──────────────────

const CLIPBOARD_WINDOWS: [&str; 2] = [crate::island::WINDOW_LABEL, crate::HUB_LABEL];

fn clipboard_window_guard(window: &WebviewWindow) -> Result<(), String> {
    crate::window_guard::only_any(window, &CLIPBOARD_WINDOWS)
}

fn island_only(window: &WebviewWindow) -> Result<(), String> {
    crate::window_guard::only_window(window, crate::island::WINDOW_LABEL)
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
    pub source_app: Option<String>,
    pub source_app_id: Option<String>,
    pub files: Vec<String>,
    pub persisted: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ListView {
    pub enabled: bool,
    pub items: Vec<ItemView>,
}

#[cfg_attr(test, derive(Debug, PartialEq, Eq))]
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
    pub source_app: Option<String>,
    pub source_app_id: Option<String>,
    pub files: Vec<String>,
    pub persisted: bool,
}

#[cfg_attr(test, derive(Debug, PartialEq, Eq))]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResult {
    pub enabled: bool,
    pub items: Vec<SearchItemView>,
    pub total_matches: usize,
    pub total_items: usize,
    pub pinned_count: usize,
    pub max_items: usize,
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
    pub source_app: Option<String>,
    pub source_app_id: Option<String>,
    pub files: Vec<String>,
    pub persisted: bool,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PasteOutcome {
    pub copied: bool,
    pub pasted: bool,
    pub reason: &'static str,
}

#[cfg_attr(not(test), allow(dead_code))]
fn preview(text: &str) -> String {
    build_preview(text, PREVIEW_CHARS)
}

fn write_item_to_clipboard(id: u64) -> Option<bool> {
    let found = with(|s| {
        let item = s.history.get(id)?;
        Some((
            item.kind,
            item.text.clone(),
            item.files.clone(),
            s.images.get(&id).cloned(),
        ))
    });
    let (kind, text, files, png) = found?;
    let ok = {
        let _guard = suppress_watch();
        let ok = match kind {
            Kind::Text => arboard::Clipboard::new()
                .ok()
                .and_then(|mut c| c.set_text(text).ok())
                .is_some(),
            Kind::Image => png.is_some_and(|bytes| crate::capture::put_png(&bytes)),
            Kind::Files => {
                let joined = files.join("\n");
                !joined.is_empty()
                    && arboard::Clipboard::new()
                        .ok()
                        .and_then(|mut c| c.set_text(joined).ok())
                        .is_some()
            }
        };
        if ok {
            mark_own();
        }
        ok
    };
    if ok {
        with(|s| {
            s.history.touch(id, now_ms());
            save_history(s);
        });
    }
    Some(ok)
}

#[tauri::command]
pub fn clipboard_list(window: WebviewWindow) -> Result<ListView, String> {
    clipboard_window_guard(&window)?;
    Ok(with(|s| ListView {
        enabled: s.prefs.enabled,
        items: s
            .history
            .display_order()
            .into_iter()
            .map(|item| ItemView {
                id: item.id,
                kind: item.kind,
                preview: item.preview.clone(),
                chars: item.char_count,
                thumb: item.thumb.clone(),
                width: item.width,
                height: item.height,
                pinned: item.pinned,
                at_ms: item.at_ms,
                source_app: item.source_app.clone(),
                source_app_id: item.source_app_id.clone(),
                files: item.files.clone(),
                persisted: item_is_persisted(s, item),
            })
            .collect(),
    }))
}

fn build_search_result(
    service: &Service,
    query: &str,
    kind: KindFilter,
    pinned_only: bool,
) -> SearchResult {
    let total_items = service.history.items().len();
    let pinned_count = service.history.items().iter().filter(|i| i.pinned).count();
    let max_items = service.history.max_items();
    let needle = query.trim().to_lowercase();
    let matches = service.history.search(query, kind, pinned_only);
    let total_matches = matches.len();
    let items = matches
        .into_iter()
        .map(|item| SearchItemView {
            id: item.id,
            kind: item.kind,
            preview: item.preview.clone(),
            snippet: item.match_snippet_lower(&needle, PREVIEW_CHARS),
            chars: item.char_count,
            lines: item.line_count,
            thumb: item.thumb.clone(),
            width: item.width,
            height: item.height,
            pinned: item.pinned,
            at_ms: item.at_ms,
            source_app: item.source_app.clone(),
            source_app_id: item.source_app_id.clone(),
            files: item.files.clone(),
            persisted: item_is_persisted(service, item),
        })
        .collect();
    SearchResult {
        enabled: service.prefs.enabled,
        items,
        total_matches,
        total_items,
        pinned_count,
        max_items,
    }
}

/// Full-text search across stored in-memory items (past the 320-char preview cap), with kind and pinned filters.
#[tauri::command]
pub async fn clipboard_search(
    window: WebviewWindow,
    query: Option<String>,
    kind: Option<KindFilter>,
    pinned_only: Option<bool>,
) -> Result<SearchResult, String> {
    clipboard_window_guard(&window)?;
    let query = query.unwrap_or_default();
    let kind = kind.unwrap_or_default();
    let pinned_only = pinned_only.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        with(|s| build_search_result(s, &query, kind, pinned_only))
    })
    .await
    .map_err(|e| format!("clipboard search task failed: {e}"))
}

/// Full text, image, or file metadata of one selected item, loaded on demand for the inline preview drawer.
#[tauri::command]
pub fn clipboard_get_item(window: WebviewWindow, id: u64) -> Result<Option<ItemDetail>, String> {
    clipboard_window_guard(&window)?;
    Ok(with(|s| {
        s.history.get(id).map(|item| ItemDetail {
            id: item.id,
            kind: item.kind,
            text: item.text.clone(),
            chars: item.char_count,
            lines: item.line_count,
            thumb: item.thumb.clone(),
            width: item.width,
            height: item.height,
            pinned: item.pinned,
            at_ms: item.at_ms,
            source_app: item.source_app.clone(),
            source_app_id: item.source_app_id.clone(),
            files: item.files.clone(),
            persisted: item_is_persisted(s, item),
        })
    }))
}

fn get_image_data_url(service: &Service, id: u64) -> Option<String> {
    let item = service.history.get(id)?;
    if item.kind != Kind::Image {
        return None;
    }
    let png = service.images.get(&id)?;
    image::png_data_url(png)
}

/// Full-resolution PNG bytes encoded as a `data:image/png;base64,...` URL on demand.
#[tauri::command]
pub fn clipboard_get_image(window: WebviewWindow, id: u64) -> Result<Option<String>, String> {
    clipboard_window_guard(&window)?;
    Ok(with(|s| get_image_data_url(s, id)))
}

/// A click on an item: it goes back to the clipboard (and is the newest again).
#[tauri::command]
pub fn clipboard_copy(window: WebviewWindow, id: u64) -> Result<bool, String> {
    clipboard_window_guard(&window)?;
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
}

#[tauri::command]
pub fn clipboard_pin(window: WebviewWindow, id: u64, pinned: bool) -> Result<bool, String> {
    clipboard_window_guard(&window)?;
    Ok(with(|s| {
        let ok = s.history.set_pinned(id, pinned);
        if ok {
            save_history(s);
        }
        ok
    }))
}

fn delete_item_with_undo(service: &mut Service, id: u64, now: u64) -> bool {
    let Some(item) = service.history.take(id) else {
        return false;
    };
    let png = service.images.remove(&id);
    service.pending_undo = Some(PendingUndo {
        item,
        png,
        deleted_at_ms: now,
    });
    forget_gone_images(service);
    true
}

fn undo_last_delete(service: &mut Service, now: u64) -> Option<u64> {
    let pending = service.pending_undo.take()?;
    if now.saturating_sub(pending.deleted_at_ms) > UNDO_WINDOW_MS {
        return None;
    }
    let id = pending.item.id;
    let is_image = pending.item.kind == Kind::Image;
    if !service.history.restore(pending.item) {
        return None;
    }
    if is_image {
        if let Some(png) = pending.png {
            if service.history.contains(id) {
                service.images.insert(id, png);
            }
        }
    }
    forget_gone_images(service);
    Some(id)
}

#[tauri::command]
pub fn clipboard_delete(window: WebviewWindow, id: u64) -> Result<bool, String> {
    clipboard_window_guard(&window)?;
    Ok(with(|s| {
        let ok = delete_item_with_undo(s, id, now_ms());
        if ok {
            save_history(s);
        }
        ok
    }))
}

/// Restores the last deleted item (including pin state and PNG bytes) within the 8-second undo window.
#[tauri::command]
pub fn clipboard_undo_delete(window: WebviewWindow) -> Result<bool, String> {
    clipboard_window_guard(&window)?;
    Ok(with(|s| {
        let restored = undo_last_delete(s, now_ms()).is_some();
        if restored {
            save_history(s);
        }
        restored
    }))
}

/// "Limpar tudo": every item, pinned ones too, and all sealed files.
#[tauri::command]
pub fn clipboard_clear(window: WebviewWindow) -> Result<(), String> {
    island_only(&window)?;
    with(|s| {
        s.history.clear();
        s.images.clear();
        s.pending_undo = None;
        save_history(s);
    });
    Ok(())
}

/// "Limpar histórico": removes only unpinned items, keeping pinned items and their sealed persistence intact.
#[tauri::command]
pub fn clipboard_clear_unpinned(window: WebviewWindow) -> Result<usize, String> {
    island_only(&window)?;
    Ok(with(|s| {
        let removed = s.history.clear_unpinned();
        s.pending_undo = None;
        forget_gone_images(s);
        save_history(s);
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
    let prefs = with(|s| {
        s.prefs.enabled = enabled;
        s.prefs.clone()
    });
    save_prefs(&prefs);
    if enabled {
        listen(&app);
    } else {
        watch::stop();
    }
    Ok(enabled)
}

/// Returns the current clipboard preferences (`enabled`, `maxItems`, `excludedApps`).
#[tauri::command]
pub fn clipboard_get_prefs(window: WebviewWindow) -> Result<Prefs, String> {
    island_only(&window)?;
    Ok(with(|s| s.prefs.clone()))
}

/// Updates configurable clipboard preferences (`maxItems` clamped to `[50, 500]`, normalized `excludedApps`).
#[tauri::command]
pub fn clipboard_set_prefs(
    window: WebviewWindow,
    max_items: Option<usize>,
    excluded_apps: Option<Vec<String>>,
) -> Result<Prefs, String> {
    island_only(&window)?;
    let prefs = with(|s| {
        if let Some(limit) = max_items {
            let clamped = clamp_max_items(limit);
            s.prefs.max_items = clamped;
            s.history.set_max_items(clamped);
            forget_gone_images(s);
            save_history(s);
        }
        if let Some(apps) = excluded_apps {
            let normalized = normalize_excluded_apps(apps);
            s.prefs.excluded_apps = normalized;
            sync_excluded_apps(&s.prefs.excluded_apps);
        }
        s.prefs.clone()
    });
    save_prefs(&prefs);
    Ok(prefs)
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::Engine;
    use history::StoredText;

    fn fake_protect(data: &[u8]) -> Option<Vec<u8>> {
        Some(data.iter().map(|b| b ^ 0x5A).collect())
    }

    fn sample_history() -> StoredHistory {
        StoredHistory {
            version: 2,
            texts: vec![StoredText {
                text: "segredo do cliente".into(),
                pinned: true,
                at_ms: 9,
                source_app: Some("VS Code".into()),
                source_app_id: Some("code".into()),
            }],
            pinned_images: Vec::new(),
            files: Vec::new(),
        }
    }

    fn temp_dir(label: &str) -> PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!(
            "lumen-cb-test-{label}-{}-{nanos}",
            std::process::id()
        ));
        let _ = std::fs::create_dir_all(&dir);
        dir
    }

    fn sample_png() -> Vec<u8> {
        let rgba = vec![
            255, 180, 90, 255, 40, 40, 50, 255, 10, 20, 30, 255, 200, 200, 200, 255,
        ];
        image::encode_png(&rgba, 2, 2).expect("valid sample png")
    }

    #[test]
    fn the_saved_file_never_holds_the_text_in_the_clear() {
        let bytes = seal_history(&sample_history(), fake_protect).unwrap();
        assert!(bytes.starts_with(SEALED));
        assert!(!String::from_utf8_lossy(&bytes).contains("segredo"));
    }

    #[test]
    fn where_nothing_can_seal_nothing_is_written() {
        assert!(seal_history(&sample_history(), |_| None).is_none());
    }

    #[test]
    fn a_sealed_file_comes_back_and_a_plain_or_foreign_one_reads_as_empty() {
        let snap = sample_history();
        let bytes = seal_history(&snap, fake_protect).unwrap();
        assert_eq!(unseal_history(&bytes, fake_protect), snap);
        // Plain JSON (never written by this app) is not read.
        assert!(unseal_history(&serde_json::to_vec(&snap).unwrap(), fake_protect).is_empty());
        // Sealed by another user: the system refuses, so it is empty.
        assert!(unseal_history(&bytes, |_| None).is_empty());
        assert!(unseal_history(b"", fake_protect).is_empty());
    }

    #[test]
    fn legacy_vec_stored_text_unseals_cleanly() {
        let legacy = vec![StoredText {
            text: "antigo".into(),
            pinned: true,
            at_ms: 5,
            source_app: None,
            source_app_id: None,
        }];
        let sealed = seal_bytes(&serde_json::to_vec(&legacy).unwrap(), fake_protect).unwrap();
        let restored = unseal_history(&sealed, fake_protect);
        assert_eq!(restored.version, 1);
        assert_eq!(restored.texts.len(), 1);
        assert_eq!(restored.texts[0].text, "antigo");
        assert!(restored.texts[0].pinned);
    }

    #[test]
    fn pinned_images_seal_unseal_and_clean_up_on_unpin_and_clear() {
        let dir = temp_dir("pinned-img");
        let png = sample_png();
        let key = image::content_key(&png);
        let (w, h) = image::png_size(&png).unwrap();
        let thumb = image::thumbnail_data_url(&png).unwrap();

        let mut history = History::new();
        let text_id = history
            .add_text_with_source("olá", 1, Some("Chrome".into()), Some("chrome".into()))
            .unwrap();
        let img_id = history
            .add_image_with_source(
                key,
                png.len(),
                w,
                h,
                thumb,
                2,
                Some("Figma".into()),
                Some("figma".into()),
            )
            .unwrap();
        assert!(history.set_pinned(img_id, true));

        let mut images = HashMap::new();
        images.insert(img_id, png.clone());

        let (persisted_keys, history_persisted) =
            save_history_to(&dir, &history, &images, fake_protect);
        assert!(history_persisted);
        assert!(persisted_keys.contains(&key));

        let bin_path = pinned_images_dir(&dir).join(pinned_image_filename(key));
        assert!(bin_path.is_file());
        let raw_bin = std::fs::read(&bin_path).unwrap();
        assert!(raw_bin.starts_with(SEALED));
        assert!(!raw_bin.windows(8).any(|w| w == b"\x89PNG\r\n\x1a\n"));

        // Plant an orphan corrupt file to verify load skips and cleans it up.
        let orphan_path = pinned_images_dir(&dir).join("deadbeefdeadbeef.bin");
        std::fs::write(&orphan_path, b"corrupt-data").unwrap();

        // Reload from disk.
        let (loaded, loaded_images, loaded_keys) = load_history_from(&dir, 50, fake_protect);
        assert!(!orphan_path.exists(), "orphan .bin file must be cleaned up");
        assert_eq!(loaded.items().len(), 2);
        assert!(loaded_keys.contains(&key));
        let restored_img = loaded
            .items()
            .iter()
            .find(|i| i.kind == Kind::Image)
            .unwrap();
        assert!(restored_img.pinned);
        assert_eq!(restored_img.width, w);
        assert_eq!(restored_img.height, h);
        assert_eq!(restored_img.source_app.as_deref(), Some("Figma"));
        assert!(restored_img.thumb.starts_with("data:image/png;base64,"));
        assert_eq!(loaded_images.get(&restored_img.id), Some(&png));
        assert!(loaded.items().iter().any(|i| i.text == "olá"));
        let _ = text_id;

        // Unpin removes the sealed .bin file on save.
        assert!(history.set_pinned(img_id, false));
        let (after_unpin, _) = save_history_to(&dir, &history, &images, fake_protect);
        assert!(after_unpin.is_empty());
        assert!(!bin_path.exists(), "unpinned image .bin must be deleted");

        // Re-pin, save, then clear removes both history.bin and pinned .bin.
        assert!(history.set_pinned(img_id, true));
        save_history_to(&dir, &history, &images, fake_protect);
        assert!(bin_path.is_file());
        history.clear();
        images.clear();
        save_history_to(&dir, &history, &images, fake_protect);
        assert!(!bin_path.exists());
        assert!(!dir.join("history.bin").exists());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn non_dpapi_system_keeps_pinned_images_in_memory_only() {
        let dir = temp_dir("no-dpapi");
        let png = sample_png();
        let key = image::content_key(&png);
        let mut history = History::new();
        let img_id = history
            .add_image(key, png.len(), 2, 2, "thumb".into(), 1)
            .unwrap();
        assert!(history.set_pinned(img_id, true));
        let mut images = HashMap::new();
        images.insert(img_id, png);

        let (persisted_keys, history_persisted) =
            save_history_to(&dir, &history, &images, |_| None);
        assert!(persisted_keys.is_empty());
        assert!(!history_persisted);
        assert!(!dir.join("history.bin").exists());
        assert!(!pinned_images_dir(&dir)
            .join(pinned_image_filename(key))
            .exists());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn excluded_apps_normalization_and_matching() {
        let excluded = normalize_excluded_apps(vec![
            " KeePassXC.EXE ".into(),
            "1Password".into(),
            "keepassxc".into(),
            "".into(),
            "   ".into(),
        ]);
        assert_eq!(excluded, vec!["keepassxc", "1password"]);
        assert!(is_app_excluded_in("keepassxc", &excluded));
        assert!(is_app_excluded_in("KeePassXC.exe", &excluded));
        assert!(is_app_excluded_in("1PASSWORD", &excluded));
        assert!(!is_app_excluded_in("code", &excluded));
        assert!(!is_app_excluded_in("", &excluded));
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

    #[test]
    fn search_item_view_matches_reference_full_scan_output() {
        let mut service = Service {
            history: History::with_max_items(50),
            history_persisted: true,
            loaded: true,
            ..Service::default()
        };

        let long_ascii = format!(
            "{}DEPLOY_PROD_KEY\nsegunda linha{}",
            "x".repeat(420),
            "y".repeat(40)
        );
        let ascii_id = service
            .history
            .add_text_with_source(&long_ascii, 1, Some("VS Code".into()), Some("code".into()))
            .unwrap();
        let long_ptbr = format!(
            "{}AÇÃO_FINAL_ÉPOCA\n\nOutra linha{}",
            "á".repeat(380),
            "ç".repeat(30)
        );
        let ptbr_id = service
            .history
            .add_text_with_source(
                &long_ptbr,
                2,
                Some("Bloco de Notas".into()),
                Some("notepad".into()),
            )
            .unwrap();
        assert!(service.history.set_pinned(ptbr_id, true));

        let unicode_expand = format!("{}İSTANBUL_MATCH{}", "İ".repeat(360), "k".repeat(40));
        service
            .history
            .add_text_with_source(
                &unicode_expand,
                3,
                Some("Terminal".into()),
                Some("wt".into()),
            )
            .unwrap();

        let img_id = service
            .history
            .add_image_with_source(
                42,
                128,
                1920,
                1080,
                "data:image/png;base64,AA==".into(),
                4,
                Some("Figma".into()),
                Some("figma".into()),
            )
            .unwrap();
        assert!(service.history.set_pinned(img_id, true));
        service.persisted_image_keys.insert(42);

        service
            .history
            .add_files(
                vec![r"C:\Users\Public\Relatório_Final.pdf".into()],
                5,
                Some("Explorer".into()),
                Some("explorer".into()),
            )
            .unwrap();
        let _ = ascii_id;

        let reference_build = |query: &str, kind: KindFilter, pinned_only: bool| -> SearchResult {
            let total_items = service.history.items().len();
            let pinned_count = service.history.items().iter().filter(|i| i.pinned).count();
            let max_items = service.history.max_items();
            let matches = service.history.search(query, kind, pinned_only);
            let total_matches = matches.len();
            let items = matches
                .into_iter()
                .map(|item| SearchItemView {
                    id: item.id,
                    kind: item.kind,
                    preview: preview(&item.text),
                    snippet: if item.kind == Kind::Text {
                        history::match_snippet(&item.text, query, PREVIEW_CHARS)
                    } else {
                        String::new()
                    },
                    chars: item.text.chars().count(),
                    lines: if item.kind == Kind::Text {
                        history::text_lines(&item.text)
                    } else {
                        0
                    },
                    thumb: item.thumb.clone(),
                    width: item.width,
                    height: item.height,
                    pinned: item.pinned,
                    at_ms: item.at_ms,
                    source_app: item.source_app.clone(),
                    source_app_id: item.source_app_id.clone(),
                    files: item.files.clone(),
                    persisted: item_is_persisted(&service, item),
                })
                .collect();
            SearchResult {
                enabled: service.prefs.enabled,
                items,
                total_matches,
                total_items,
                pinned_count,
                max_items,
            }
        };

        for (query, kind, pinned_only) in [
            ("", KindFilter::All, false),
            ("", KindFilter::All, true),
            ("deploy_prod_key", KindFilter::Text, false),
            ("ação_final_época", KindFilter::All, false),
            ("i\u{307}stanbul_match", KindFilter::Text, false),
            ("vs code", KindFilter::All, false),
            ("1920", KindFilter::Image, true),
            ("relatório_final.pdf", KindFilter::Files, false),
        ] {
            let actual = build_search_result(&service, query, kind, pinned_only);
            let expected = reference_build(query, kind, pinned_only);
            assert_eq!(
                actual, expected,
                "SearchResult diverged for query='{query}', kind={kind:?}, pinned_only={pinned_only}"
            );
        }
    }

    #[test]
    fn clipboard_window_guards_allow_hub_for_read_copy_and_block_hub_for_paste() {
        assert_eq!(
            crate::window_guard::check_any_label(crate::island::WINDOW_LABEL, &CLIPBOARD_WINDOWS),
            Ok(())
        );
        assert_eq!(
            crate::window_guard::check_any_label(crate::HUB_LABEL, &CLIPBOARD_WINDOWS),
            Ok(())
        );
        assert_eq!(
            crate::window_guard::check_any_label("unknown", &CLIPBOARD_WINDOWS),
            Err("not from this window".to_string())
        );

        // clipboard_paste stays Island-only.
        assert_eq!(
            crate::window_guard::check_label(
                crate::island::WINDOW_LABEL,
                crate::island::WINDOW_LABEL
            ),
            Ok(())
        );
        assert_eq!(
            crate::window_guard::check_label(crate::HUB_LABEL, crate::island::WINDOW_LABEL),
            Err("not from this window".to_string())
        );
    }

    #[test]
    fn get_image_data_url_returns_full_png_only_for_image_items() {
        let mut service = Service {
            history: History::with_max_items(50),
            loaded: true,
            ..Service::default()
        };
        let png = sample_png();
        let thumb = image::thumbnail_data_url(&png).unwrap();
        let text_id = service.history.add_text("texto", 1).unwrap();
        let img_id = service
            .history
            .add_image(image::content_key(&png), png.len(), 2, 2, thumb, 2)
            .unwrap();
        service.images.insert(img_id, png.clone());

        assert_eq!(get_image_data_url(&service, text_id), None);
        let url = get_image_data_url(&service, img_id).unwrap();
        assert!(url.starts_with("data:image/png;base64,"));
        let decoded = base64::engine::general_purpose::STANDARD
            .decode(&url["data:image/png;base64,".len()..])
            .unwrap();
        assert_eq!(decoded, png);
    }

    #[test]
    fn delete_and_undo_restores_pinned_image_and_expires_after_window() {
        let mut service = Service {
            history: History::with_max_items(50),
            loaded: true,
            ..Service::default()
        };
        let png = sample_png();
        let thumb = image::thumbnail_data_url(&png).unwrap();
        let img_id = service
            .history
            .add_image(image::content_key(&png), png.len(), 2, 2, thumb, 100)
            .unwrap();
        assert!(service.history.set_pinned(img_id, true));
        service.images.insert(img_id, png.clone());

        assert!(delete_item_with_undo(&mut service, img_id, 1_000));
        assert!(!service.history.contains(img_id));
        assert!(!service.images.contains_key(&img_id));

        // Undo within 8 seconds restores item, pin state, and PNG bytes.
        assert_eq!(undo_last_delete(&mut service, 8_999), Some(img_id));
        let restored = service.history.get(img_id).unwrap();
        assert!(restored.pinned);
        assert_eq!(service.images.get(&img_id), Some(&png));

        // Second undo does nothing once consumed.
        assert_eq!(undo_last_delete(&mut service, 9_000), None);

        // Delete again and let the 8-second window expire.
        assert!(delete_item_with_undo(&mut service, img_id, 10_000));
        assert_eq!(undo_last_delete(&mut service, 18_001), None);
        assert!(!service.history.contains(img_id));
    }
}
