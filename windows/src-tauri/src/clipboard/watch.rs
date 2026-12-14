// Tells when the clipboard changes and reads what was copied. Windows only.
//
// A message-only window listens with AddClipboardFormatListener: Windows wakes it when the clipboard
// changes, nothing polls. A change waits SETTLE_MS (one-shot timer, restarted by a newer change) so the
// app that copied has finished writing, then the clipboard is read once. Copies a password manager marked
// (`history::skip`) are not read at all.
//
// Ported from BrimDeck's src/BrimDeck/Native/ClipboardWatch.cs (Apache-2.0): the message-only window,
// the settle delay, the retry when the clipboard is busy, and the privacy formats. Rewritten in Rust.

use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicU32, Ordering};
use std::sync::OnceLock;

use windows::core::{w, PCWSTR};
use windows::Win32::Foundation::{HANDLE, HGLOBAL, HINSTANCE, HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::System::DataExchange::{
    AddClipboardFormatListener, CloseClipboard, GetClipboardData, GetClipboardSequenceNumber,
    IsClipboardFormatAvailable, OpenClipboard, RegisterClipboardFormatW,
    RemoveClipboardFormatListener,
};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Memory::{GlobalLock, GlobalSize, GlobalUnlock};
use windows::Win32::UI::Shell::{DragQueryFileW, HDROP};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DispatchMessageW, GetMessageW, KillTimer, PostMessageW,
    PostQuitMessage, RegisterClassW, SetTimer, TranslateMessage, HWND_MESSAGE, MSG,
    WINDOW_EX_STYLE, WINDOW_STYLE, WM_CLOSE, WM_DESTROY, WM_TIMER, WNDCLASSW,
};

use super::history::{skip, HistoryMark, Marks, MAX_FILES, MAX_IMAGE_BYTES, MAX_TEXT_CHARS};
use super::image;

const WM_CLIPBOARDUPDATE: u32 = 0x031D;
const TIMER_ID: usize = 1;
const SETTLE_MS: u32 = 80;
const RETRY_MS: u32 = 150;
const MAX_TRIES: u32 = 4;
const CF_UNICODETEXT: u32 = 13;
const CF_DIB: u32 = 8;
const CF_HDROP: u32 = 15;

pub struct CopyMeta {
    pub source_app_id: Option<String>,
    pub source_app: Option<String>,
}

/// What one copy held.
pub enum Copied {
    Text { text: String, meta: CopyMeta },
    Png { bytes: Vec<u8>, meta: CopyMeta },
    Files { files: Vec<String>, meta: CopyMeta },
}

static RUNNING: AtomicBool = AtomicBool::new(false);
static WINDOW: AtomicIsize = AtomicIsize::new(0);
static LAST_SEEN: AtomicU32 = AtomicU32::new(0);
static OWN: AtomicU32 = AtomicU32::new(0);
static TRIES: AtomicU32 = AtomicU32::new(0);
static SINK: OnceLock<Box<dyn Fn(Copied) + Send + Sync>> = OnceLock::new();

pub fn sequence() -> u32 {
    unsafe { GetClipboardSequenceNumber() }
}

/// What this app just put on the clipboard itself: not recorded as a copy.
pub fn mark_own() {
    OWN.store(sequence(), Ordering::Relaxed);
}

/// Starts listening (once); `sink` gets each new copy, on the listener's thread.
pub fn start(sink: impl Fn(Copied) + Send + Sync + 'static) {
    let _ = SINK.set(Box::new(sink));
    if RUNNING.swap(true, Ordering::SeqCst) {
        return;
    }
    std::thread::spawn(|| {
        run();
        WINDOW.store(0, Ordering::SeqCst);
        RUNNING.store(false, Ordering::SeqCst);
    });
}

/// Stops listening; the window and its thread go away.
pub fn stop() {
    let raw = WINDOW.swap(0, Ordering::SeqCst);
    if raw != 0 {
        unsafe {
            let _ = PostMessageW(Some(HWND(raw as *mut _)), WM_CLOSE, WPARAM(0), LPARAM(0));
        }
    }
}

fn run() {
    unsafe {
        let Ok(module) = GetModuleHandleW(PCWSTR::null()) else {
            return;
        };
        let instance = HINSTANCE(module.0);
        let class = w!("LumenClipboardWatch");
        let wc = WNDCLASSW {
            lpfnWndProc: Some(proc),
            hInstance: instance,
            lpszClassName: class,
            ..Default::default()
        };
        // Registered again after a restart: "class already exists" is fine.
        RegisterClassW(&wc);
        let Ok(hwnd) = CreateWindowExW(
            WINDOW_EX_STYLE(0),
            class,
            w!(""),
            WINDOW_STYLE(0),
            0,
            0,
            0,
            0,
            Some(HWND_MESSAGE),
            None,
            Some(instance),
            None,
        ) else {
            return;
        };
        if AddClipboardFormatListener(hwnd).is_err() {
            let _ = windows::Win32::UI::WindowsAndMessaging::DestroyWindow(hwnd);
            return;
        }
        // What is on the clipboard now was copied before the history was listening.
        LAST_SEEN.store(sequence(), Ordering::Relaxed);
        WINDOW.store(hwnd.0 as isize, Ordering::SeqCst);
        let mut msg = MSG::default();
        while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }
}

unsafe extern "system" fn proc(
    hwnd: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match message {
        WM_CLIPBOARDUPDATE => {
            let seq = sequence();
            let own = OWN.load(Ordering::Relaxed);
            if super::should_skip_watch_event(super::is_watch_suppressed(), seq, own) {
                LAST_SEEN.store(seq, Ordering::Relaxed);
                return LRESULT(0);
            }
            TRIES.store(0, Ordering::Relaxed);
            SetTimer(Some(hwnd), TIMER_ID, SETTLE_MS, None);
            LRESULT(0)
        }
        WM_TIMER if wparam.0 == TIMER_ID => {
            let _ = KillTimer(Some(hwnd), TIMER_ID);
            read_now(hwnd);
            LRESULT(0)
        }
        WM_DESTROY => {
            let _ = RemoveClipboardFormatListener(hwnd);
            PostQuitMessage(0);
            LRESULT(0)
        }
        _ => DefWindowProcW(hwnd, message, wparam, lparam),
    }
}

enum Read {
    Copied(Copied),
    /// Nothing to keep (private, files, empty, too big).
    Skip,
    /// The clipboard was busy: try again shortly.
    Busy,
}

fn read_now(hwnd: HWND) {
    if super::is_watch_suppressed() {
        LAST_SEEN.store(sequence(), Ordering::Relaxed);
        return;
    }
    let seq = sequence();
    if seq == LAST_SEEN.load(Ordering::Relaxed) {
        return;
    }
    if super::should_skip_watch_event(false, seq, OWN.load(Ordering::Relaxed)) {
        LAST_SEEN.store(seq, Ordering::Relaxed);
        return;
    }
    let retry = |hwnd: HWND| {
        if super::is_watch_suppressed() {
            LAST_SEEN.store(sequence(), Ordering::Relaxed);
            return;
        }
        if TRIES.fetch_add(1, Ordering::Relaxed) + 1 < MAX_TRIES {
            unsafe { SetTimer(Some(hwnd), TIMER_ID, RETRY_MS, None) };
        } else {
            LAST_SEEN.store(sequence(), Ordering::Relaxed);
        }
    };
    match read(hwnd) {
        Read::Busy => retry(hwnd),
        Read::Skip => LAST_SEEN.store(seq, Ordering::Relaxed),
        Read::Copied(copy) => {
            // A newer copy arrived while this one was read: read again for that one.
            if sequence() != seq {
                retry(hwnd);
                return;
            }
            LAST_SEEN.store(seq, Ordering::Relaxed);
            if let Some(sink) = SINK.get() {
                sink(copy);
            }
        }
    }
}

fn format(name: PCWSTR) -> u32 {
    unsafe { RegisterClipboardFormatW(name) }
}

fn read(hwnd: HWND) -> Read {
    let fg = crate::flow::os::foreground_app();
    if let Some((ref app_id, _)) = fg {
        if super::is_excluded_app(app_id) {
            return Read::Skip;
        }
    }
    let meta = match fg {
        Some((id, name)) => CopyMeta {
            source_app_id: Some(id),
            source_app: Some(name),
        },
        None => CopyMeta {
            source_app_id: None,
            source_app: None,
        },
    };
    unsafe {
        if OpenClipboard(Some(hwnd)).is_err() {
            return Read::Busy;
        }
        let out = read_open(meta);
        let _ = CloseClipboard();
        out
    }
}

/// The clipboard is open.
unsafe fn read_open(meta: CopyMeta) -> Read {
    let marks = Marks {
        exclude_monitor: IsClipboardFormatAvailable(format(w!(
            "ExcludeClipboardContentFromMonitorProcessing"
        )))
        .is_ok(),
        history: history_mark(),
        has_files: IsClipboardFormatAvailable(CF_HDROP).is_ok(),
    };
    if skip(&marks) {
        return Read::Skip;
    }
    // Text first: a copy from a spreadsheet or a page carries a picture too, and the text is what was meant.
    if IsClipboardFormatAvailable(CF_UNICODETEXT).is_ok() {
        match read_text() {
            Some(text) if !text.trim().is_empty() => {
                return Read::Copied(Copied::Text { text, meta })
            }
            Some(_) => {}
            None => return Read::Skip,
        }
    }
    let png = format(w!("PNG"));
    if IsClipboardFormatAvailable(png).is_ok() {
        if let Some(bytes) = read_bytes(png, MAX_IMAGE_BYTES) {
            if image::png_size(&bytes).is_some_and(|(w, h)| image::size_ok(w, h)) {
                return Read::Copied(Copied::Png { bytes, meta });
            }
        }
        return Read::Skip;
    }
    if IsClipboardFormatAvailable(CF_DIB).is_ok() {
        if let Some(dib) = read_bytes(CF_DIB, 4 * MAX_IMAGE_BYTES) {
            if let Some((rgba, w, h)) = image::dib_to_rgba(&dib) {
                if let Some(bytes) = image::encode_png(&rgba, w, h) {
                    if bytes.len() <= MAX_IMAGE_BYTES {
                        return Read::Copied(Copied::Png { bytes, meta });
                    }
                }
            }
        }
    }
    if marks.has_files {
        if let Some(files) = read_files() {
            return Read::Copied(Copied::Files { files, meta });
        }
    }
    Read::Skip
}

/// Reads copied file paths from `CF_HDROP` (paths only, capped at `MAX_FILES`).
unsafe fn read_files() -> Option<Vec<String>> {
    let handle = GetClipboardData(CF_HDROP).ok()?;
    let hdrop = HDROP(handle.0);
    let count = DragQueryFileW(hdrop, 0xFFFF_FFFF, None);
    if count == 0 {
        return None;
    }
    let limit = (count as usize).min(MAX_FILES);
    let mut out = Vec::with_capacity(limit);
    for i in 0..limit {
        let len = DragQueryFileW(hdrop, i as u32, None);
        if len == 0 {
            continue;
        }
        let mut buf = vec![0u16; (len + 1) as usize];
        let written = DragQueryFileW(hdrop, i as u32, Some(&mut buf));
        if written > 0 {
            let path = String::from_utf16_lossy(&buf[..written as usize]);
            if !path.trim().is_empty() {
                out.push(path);
            }
        }
    }
    (!out.is_empty()).then_some(out)
}

unsafe fn history_mark() -> HistoryMark {
    let id = format(w!("CanIncludeInClipboardHistory"));
    if IsClipboardFormatAvailable(id).is_err() {
        return HistoryMark::Absent;
    }
    let Ok(handle) = GetClipboardData(id) else {
        return HistoryMark::Unreadable;
    };
    let global = HGLOBAL(handle.0);
    if GlobalSize(global) < 4 {
        return HistoryMark::Unreadable;
    }
    let ptr = GlobalLock(global);
    if ptr.is_null() {
        return HistoryMark::Unreadable;
    }
    let value = std::ptr::read_unaligned(ptr.cast::<u32>());
    let _ = GlobalUnlock(global);
    HistoryMark::Value(value)
}

/// `Some(bytes)` of a clipboard format no bigger than `cap`, None when missing or too big.
unsafe fn read_bytes(id: u32, cap: usize) -> Option<Vec<u8>> {
    let handle: HANDLE = GetClipboardData(id).ok()?;
    let global = HGLOBAL(handle.0);
    let size = GlobalSize(global);
    if size == 0 || size > cap {
        return None;
    }
    let ptr = GlobalLock(global);
    if ptr.is_null() {
        return None;
    }
    let out = std::slice::from_raw_parts(ptr.cast::<u8>(), size).to_vec();
    let _ = GlobalUnlock(global);
    Some(out)
}

/// The Unicode text; None when it is too long to keep.
unsafe fn read_text() -> Option<String> {
    let handle = GetClipboardData(CF_UNICODETEXT).ok()?;
    let global = HGLOBAL(handle.0);
    let size = GlobalSize(global);
    // Four bytes per character is the most UTF-16 can take.
    if size > MAX_TEXT_CHARS * 4 + 2 {
        return None;
    }
    let ptr = GlobalLock(global);
    if ptr.is_null() {
        return None;
    }
    let units = std::slice::from_raw_parts(ptr.cast::<u16>(), size / 2);
    let end = units.iter().position(|u| *u == 0).unwrap_or(units.len());
    let text = String::from_utf16_lossy(&units[..end]);
    let _ = GlobalUnlock(global);
    Some(text)
}
