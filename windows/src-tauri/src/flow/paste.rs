// The words go where you type: onto the clipboard (kept out of the clipboard
// history and the cloud), then Ctrl+V in the app in front. They stay on the
// clipboard, so Ctrl+V pastes them again anywhere.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use arboard::Clipboard;

/// One clipboard for the app's whole life: on X11 the text stays served only
/// while its owner lives.
static CLIPBOARD: Mutex<Option<Clipboard>> = Mutex::new(None);

/// Backoff delays (ms) between retries when `arboard::Error::ClipboardOccupied` occurs.
/// First attempt has 0 ms wait; total retry wait is capped at 100 ms (5 attempts total).
const CLIPBOARD_RETRY_BACKOFF_MS: &[u64] = &[10, 15, 25, 50];

#[derive(Debug)]
struct RetryOutcome<T> {
    result: Result<T, arboard::Error>,
    retries: usize,
    waited_ms: u64,
}

fn retry_occupied<T>(
    mut op: impl FnMut() -> Result<T, arboard::Error>,
    mut sleep: impl FnMut(u64),
) -> RetryOutcome<T> {
    let mut retries = 0usize;
    let mut waited_ms = 0u64;
    let mut result = op();
    for &delay in CLIPBOARD_RETRY_BACKOFF_MS {
        if !matches!(result, Err(arboard::Error::ClipboardOccupied)) {
            break;
        }
        sleep(delay);
        waited_ms += delay;
        retries += 1;
        result = op();
    }
    RetryOutcome {
        result,
        retries,
        waited_ms,
    }
}

fn with_clipboard<T>(f: impl FnOnce(&mut Clipboard) -> T) -> Option<T> {
    let mut slot = CLIPBOARD.lock().unwrap_or_else(|e| e.into_inner());
    if slot.is_none() {
        *slot = Clipboard::new().ok();
    }
    slot.as_mut().map(f)
}

fn log_clipboard_retry<T>(phase: &str, outcome: &RetryOutcome<T>) {
    if outcome.retries > 0 || outcome.result.is_err() {
        crate::log::line(format!(
            "flow: clipboard {phase} ok={} retries={} waited_ms={}",
            outcome.result.is_ok(),
            outcome.retries,
            outcome.waited_ms
        ));
    }
}

fn set_text(clipboard: &mut Clipboard, text: &str) -> Result<(), arboard::Error> {
    #[cfg(windows)]
    {
        use arboard::SetExtWindows;
        clipboard
            .set()
            .exclude_from_history()
            .exclude_from_cloud()
            .text(text.to_string())
    }
    #[cfg(target_os = "linux")]
    {
        use arboard::SetExtLinux;
        clipboard
            .set()
            .exclude_from_history()
            .text(text.to_string())
    }
}

fn set_text_system(phase: &str, text: &str) -> bool {
    let ok = with_clipboard(|c| {
        let outcome = retry_occupied(
            || set_text(c, text),
            |ms| std::thread::sleep(Duration::from_millis(ms)),
        );
        log_clipboard_retry(phase, &outcome);
        outcome.result.is_ok()
    })
    .unwrap_or(false);
    if ok {
        crate::clipboard::mark_own();
    }
    ok
}

fn clear_system(phase: &str) -> bool {
    let ok = with_clipboard(|c| {
        let outcome = retry_occupied(
            || c.clear(),
            |ms| std::thread::sleep(Duration::from_millis(ms)),
        );
        log_clipboard_retry(phase, &outcome);
        outcome.result.is_ok()
    })
    .unwrap_or(false);
    if ok {
        crate::clipboard::mark_own();
    }
    ok
}

fn current_text_system(phase: &str) -> Option<String> {
    with_clipboard(|c| {
        let outcome = retry_occupied(
            || c.get_text(),
            |ms| std::thread::sleep(Duration::from_millis(ms)),
        );
        if outcome.retries > 0 {
            log_clipboard_retry(phase, &outcome);
        }
        outcome.result.ok()
    })
    .flatten()
}

/// Copies `text` and leaves it there (the dictation could not be pasted).
pub fn copy(text: &str) -> bool {
    cancel_pending_restore();
    let _guard = crate::clipboard::suppress_watch();
    set_text_system("copy", text)
}

/// What happened to the words.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    Pasted,
    /// On the clipboard only: the keystroke could not be sent.
    Copied,
    Failed,
}

/// Pastes `text` in the app in front. `shift` sends Ctrl+Shift+V (terminals).
pub fn paste(text: &str, shift: bool) -> Outcome {
    cancel_pending_restore();
    let _guard = crate::clipboard::suppress_watch();
    if !set_text_system("paste", text) {
        return Outcome::Failed;
    }
    // Give the clipboard a moment to be announced before the app reads it.
    std::thread::sleep(Duration::from_millis(ANNOUNCE_DELAY_MS));
    if super::os::foreground_is_elevated() {
        crate::log::line("flow: paste skipped, target_elevated=true");
        return Outcome::Copied;
    }
    if let Err(err) = super::os::send_paste(shift) {
        crate::log::line(format!("flow: paste keystroke failed: {err}"));
        return Outcome::Copied;
    }
    Outcome::Pasted
}

// ── Dictation delivery ───────────────────────────────────────────────────────
// Everything the delivery decision touches sits behind `Env`, so the order of
// steps and every refusal are unit-tested with a fake (no real clipboard, no
// real keystrokes).

/// What the clipboard held before the dictation took it over.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Saved {
    Empty,
    Text(String),
    /// Image, files…: cannot be put back, so it is never overwritten silently.
    Other,
}

/// What a deferred clipboard restore needs after `SendInput`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PendingRestore {
    pub saved: Saved,
    pub dictated_text: String,
    /// OS clipboard sequence number recorded immediately after writing `dictated_text`.
    pub seq_after_write: Option<u32>,
    pub delay_ms: u64,
}

/// Coordinates cancellable deferred clipboard restores with a monotonic delivery epoch.
pub struct RestoreCoordinator {
    epoch: AtomicU64,
    cancel_tx: Mutex<Option<mpsc::Sender<()>>>,
}

impl Default for RestoreCoordinator {
    fn default() -> Self {
        Self::new()
    }
}

impl RestoreCoordinator {
    pub const fn new() -> Self {
        Self {
            epoch: AtomicU64::new(0),
            cancel_tx: Mutex::new(None),
        }
    }

    pub fn is_current(&self, token: u64) -> bool {
        self.epoch.load(Ordering::SeqCst) == token
    }

    /// Advances the epoch and wakes any pending restore timer so it exits immediately.
    pub fn cancel(&self) -> u64 {
        let next = self.epoch.fetch_add(1, Ordering::SeqCst) + 1;
        if let Some(tx) = self
            .cancel_tx
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take()
        {
            let _ = tx.send(());
        }
        next
    }

    /// Schedules `on_fire` after `delay_ms` unless cancelled or superseded by a newer epoch.
    pub fn schedule<F>(self: &Arc<Self>, delay_ms: u64, on_fire: F) -> u64
    where
        F: FnOnce(u64) + Send + 'static,
    {
        let token = self.epoch.fetch_add(1, Ordering::SeqCst) + 1;
        let (tx, rx) = mpsc::channel::<()>();
        {
            let mut slot = self.cancel_tx.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(prev) = slot.replace(tx) {
                let _ = prev.send(());
            }
        }
        let coord = Arc::clone(self);
        let _ = std::thread::Builder::new()
            .name("lumen-clipboard-restore".into())
            .spawn(move || {
                match rx.recv_timeout(Duration::from_millis(delay_ms)) {
                    Err(RecvTimeoutError::Timeout) => {
                        if coord.is_current(token) {
                            on_fire(token);
                        }
                    }
                    // Cancelled or superseded before the delay elapsed.
                    Ok(()) | Err(RecvTimeoutError::Disconnected) => {}
                }
            });
        token
    }
}

fn restore_coordinator() -> &'static Arc<RestoreCoordinator> {
    static RESTORE: OnceLock<Arc<RestoreCoordinator>> = OnceLock::new();
    RESTORE.get_or_init(|| Arc::new(RestoreCoordinator::new()))
}

/// Cancels any pending deferred clipboard restore immediately (e.g. when a new dictation starts or cancels).
pub fn cancel_pending_restore() {
    restore_coordinator().cancel();
}

/// The outside world of one delivery.
pub trait Env {
    /// Called before touching the clipboard so any prior pending restore is cancelled.
    fn begin_delivery(&mut self) {}
    /// Enters a watcher-suppression scope around clipboard operations.
    fn begin_suppress(&mut self) {}
    /// Leaves the watcher-suppression scope.
    fn end_suppress(&mut self) {}
    fn save_clipboard(&mut self) -> Saved;
    fn current_text(&mut self) -> Option<String>;
    /// Lock-free OS clipboard sequence number (`GetClipboardSequenceNumber` on Windows).
    fn clipboard_sequence(&mut self) -> Option<u32> {
        None
    }
    fn set_text(&mut self, text: &str) -> bool;
    fn clear(&mut self) -> bool;
    /// `true` when the dictation keys are up; `false` when the wait ran out.
    fn wait_released(&mut self) -> bool;
    /// Transient id of the app in front (never stored or logged).
    fn front_id(&mut self) -> Option<String>;
    /// Transient id of the window in front (a number, never stored or logged);
    /// `None` when the system cannot tell.
    fn front_window(&mut self) -> Option<u64> {
        None
    }
    /// `true` when the foreground window is elevated above Lumen (Windows UIPI).
    fn target_elevated(&mut self) -> bool {
        false
    }
    /// Transient `(app_id, window_id)` in front, read atomically (never stored or logged).
    fn front_target(&mut self) -> (Option<String>, Option<u64>) {
        (self.front_id(), self.front_window())
    }
    /// Whether delivery requires a known target (`app` or `window`).
    /// `true` on Windows and X11; `false` on Wayland where the desktop hides the active window.
    fn requires_target(&self) -> bool {
        true
    }
    /// `true` when the foreground thread is in a menu mode (menu bar, popup menu,
    /// or system menu) where Ctrl+V would be swallowed.
    fn in_menu_mode(&mut self) -> bool {
        false
    }
    fn send_paste(&mut self, shift: bool) -> Result<(), String>;
    /// The dictation was cancelled: nothing more may be delivered.
    fn cancelled(&mut self) -> bool {
        false
    }
    fn sleep(&mut self, ms: u64);
    /// Schedules clipboard restoration. Returning `None` means restoration was deferred
    /// asynchronously (`Restore::Deferred`); returning `Some(r)` reports a synchronous result.
    fn schedule_restore(&mut self, pending: PendingRestore) -> Option<Restore>
    where
        Self: Sized,
    {
        self.sleep(pending.delay_ms);
        Some(execute_restore(self, &pending))
    }
    /// Timing notes for the log (numbers only); nothing by default.
    fn note(&mut self, _message: &str) {}
}

/// How a dictation delivery ended. Only `Sent` means a keystroke went out
/// (the editor's own insertion is not confirmed); in every other case but
/// `ClipboardFailed` the words stay on the clipboard for a manual Ctrl+V.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Delivery {
    Sent,
    /// Dictation keys still down: no Ctrl+V injected.
    ModifierHeld,
    /// Another app came to the front: nothing pasted there.
    WindowChanged,
    /// The foreground window is elevated: Windows UIPI would drop SendInput.
    ElevatedTarget,
    /// Foreground thread is in menu mode: no Ctrl+V injected.
    MenuActive,
    /// Windows refused the keystrokes.
    KeystrokeFailed,
    ClipboardFailed,
    /// The user cancelled the dictation before the words were delivered.
    Cancelled,
}

/// Time the target gets to read the clipboard before the user's is put back (deferred off-thread).
const RESTORE_DELAY_MS: u64 = 1100;
const ANNOUNCE_DELAY_MS: u64 = 40;

/// What became of the user's own clipboard after a sent paste.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Restore {
    /// The previous text (or the empty clipboard) is back.
    Restored,
    /// Restoration was scheduled off the dictation thread.
    Deferred,
    /// "Manter o texto ditado copiado": the dictated text was left on purpose.
    KeptDictated,
    /// The user copied something meanwhile: it was not touched.
    UserCopyKept,
    /// Image, files or app data was there: it cannot be put back (nor claimed to be).
    Unsupported,
    /// Nothing was pasted, so nothing to put back (the words stay for Ctrl+V).
    NotApplicable,
}

struct SuppressScope<'a, E: Env> {
    env: &'a mut E,
}

impl<'a, E: Env> SuppressScope<'a, E> {
    fn enter(env: &'a mut E) -> Self {
        env.begin_suppress();
        Self { env }
    }
}

impl<E: Env> Drop for SuppressScope<'_, E> {
    fn drop(&mut self) {
        self.env.end_suppress();
    }
}

/// Checks whether the clipboard still holds our dictated text.
/// When a clipboard sequence number is available, compares it without calling `current_text()`
/// (`OpenClipboard`), preventing lock contention and false `Restore::UserCopyKept` results.
fn is_clipboard_still_ours<E: Env>(
    env: &mut E,
    seq_after_write: Option<u32>,
    dictated_text: &str,
) -> bool {
    if let (Some(expected), Some(now)) = (seq_after_write, env.clipboard_sequence()) {
        return now == expected;
    }
    env.current_text().as_deref() == Some(dictated_text)
}

/// Executes a `PendingRestore` against `env`, suppressing the watcher while writing back.
pub fn execute_restore<E: Env>(env: &mut E, pending: &PendingRestore) -> Restore {
    if pending.saved == Saved::Other {
        return Restore::Unsupported;
    }
    let still_ours = is_clipboard_still_ours(env, pending.seq_after_write, &pending.dictated_text);
    if !still_ours {
        return Restore::UserCopyKept;
    }
    let scope = SuppressScope::enter(env);
    let ok = put_back(scope.env, pending.saved.clone());
    drop(scope);
    if ok {
        Restore::Restored
    } else {
        Restore::NotApplicable
    }
}

/// Puts `text` on the clipboard and pastes it once, in the app that was in
/// front (`target`) when the dictation started. The user's clipboard is put
/// back after a sent paste, unless it changed meanwhile or cannot be restored.
#[allow(dead_code)]
pub fn deliver<E: Env>(
    env: &mut E,
    text: &str,
    shift: bool,
    target: Option<&str>,
    window: Option<u64>,
) -> Delivery {
    deliver_ex(env, text, shift, target, window, false).0
}

/// `deliver` with the clipboard choice (`keep_dictated`: leave the dictated text
/// there instead of putting the previous one back) and what became of the
/// user's clipboard. A cancel seen by `env.cancelled()` before the text is set,
/// or before the keystroke, delivers nothing.
pub fn deliver_ex<E: Env>(
    env: &mut E,
    text: &str,
    shift: bool,
    target: Option<&str>,
    window: Option<u64>,
    keep_dictated: bool,
) -> (Delivery, Restore) {
    if env.cancelled() {
        return (Delivery::Cancelled, Restore::NotApplicable);
    }
    env.begin_delivery();
    let target_kind = match (target.is_some(), window.is_some()) {
        (true, _) => "some",
        (false, true) => "window_only",
        (false, false) => "none",
    };
    let (saved, seq_after_write, released_after, front_changed) = {
        let scope = SuppressScope::enter(env);
        let saved = scope.env.save_clipboard();
        if !scope.env.set_text(text) {
            return (Delivery::ClipboardFailed, Restore::NotApplicable);
        }
        let seq_after_write = scope.env.clipboard_sequence();
        scope.env.sleep(ANNOUNCE_DELAY_MS);
        let waited = Instant::now();
        if !scope.env.wait_released() {
            return (Delivery::ModifierHeld, Restore::NotApplicable);
        }
        let released_after = waited.elapsed().as_millis();
        // Re-checked right before sending; the old window is never brought back.
        // Same program is not enough: the window (and so the field) must be the same too.
        // Fail closed when both target and window are unknown on platforms that require a target.
        let front_changed = if target.is_none() && window.is_none() {
            scope.env.requires_target()
        } else {
            let (cur_id, cur_win) = scope.env.front_target();
            target.is_some_and(|t| cur_id.as_deref() != Some(t))
                || window.is_some_and(|w| cur_win != Some(w))
        };
        if front_changed {
            scope.env.note(&format!(
                "paste timing: keys released after {released_after} ms, front_changed=true, target={target_kind}"
            ));
            return (Delivery::WindowChanged, Restore::NotApplicable);
        }
        // Cancelled while the clipboard was being prepared: nothing is typed, and our own text goes away.
        if scope.env.cancelled() {
            if is_clipboard_still_ours(scope.env, seq_after_write, text) {
                put_back(scope.env, saved);
            }
            return (Delivery::Cancelled, Restore::NotApplicable);
        }
        if scope.env.target_elevated() {
            scope.env.note(&format!(
                "paste timing: keys released after {released_after} ms, target_elevated=true, front_changed={front_changed}, target={target_kind}"
            ));
            return (Delivery::ElevatedTarget, Restore::NotApplicable);
        }
        if scope.env.in_menu_mode() {
            scope.env.note(&format!(
                "paste timing: keys released after {released_after} ms, in_menu_mode=true, target={target_kind}"
            ));
            return (Delivery::MenuActive, Restore::NotApplicable);
        }
        if scope.env.send_paste(shift).is_err() {
            return (Delivery::KeystrokeFailed, Restore::NotApplicable);
        }
        (saved, seq_after_write, released_after, front_changed)
    };
    if keep_dictated {
        env.note(&format!("paste timing: keys released after {released_after} ms, keeping dictated text, front_changed={front_changed}, target={target_kind}"));
        // An image or files that were there are gone either way: say so, never claim otherwise.
        return (
            Delivery::Sent,
            if saved == Saved::Other {
                Restore::Unsupported
            } else {
                Restore::KeptDictated
            },
        );
    }
    if saved == Saved::Other {
        env.note(&format!("paste timing: keys released after {released_after} ms, non-text clipboard unsupported, front_changed={front_changed}, target={target_kind}"));
        return (Delivery::Sent, Restore::Unsupported);
    }
    let pending = PendingRestore {
        saved,
        dictated_text: text.to_string(),
        seq_after_write,
        delay_ms: RESTORE_DELAY_MS,
    };
    let restore = env.schedule_restore(pending).unwrap_or(Restore::Deferred);
    env.note(&format!("paste timing: keys released after {released_after} ms, restore={restore:?}, front_changed={front_changed}, target={target_kind}"));
    (Delivery::Sent, restore)
}

/// Focus-guarded "Paste again": skips keystroke injection when Lumen itself
/// (`front_id() == None`), Wayland (`None`), or a desktop shell holds focus,
/// copying `text` to the clipboard for a manual Ctrl+V instead. When an
/// external app is active, delegates to `deliver_ex` with its window guard.
pub fn deliver_again<E: Env>(
    env: &mut E,
    text: &str,
    shift: bool,
    keep_dictated: bool,
) -> (Delivery, Restore) {
    let front = env.front_id();
    let Some(target) = front.filter(|id| !super::is_shell(id)) else {
        env.begin_delivery();
        let scope = SuppressScope::enter(env);
        if !scope.env.set_text(text) {
            return (Delivery::ClipboardFailed, Restore::NotApplicable);
        }
        return (Delivery::WindowChanged, Restore::NotApplicable);
    };
    let window = env.front_window();
    deliver_ex(env, text, shift, Some(&target), window, keep_dictated)
}

fn put_back<E: Env>(env: &mut E, saved: Saved) -> bool {
    match saved {
        Saved::Text(prev) => env.set_text(&prev),
        Saved::Empty => env.clear(),
        Saved::Other => false,
    }
}

/// Reads what `get_text` said. arboard answers `ContentNotAvailable` both for
/// an empty clipboard and for one holding an image or files, so that answer is
/// only "empty" when nothing else is there (`other_present`).
fn classify(read: Result<String, arboard::Error>, other_present: impl FnOnce() -> bool) -> Saved {
    match read {
        Ok(t) if t.is_empty() => Saved::Empty,
        Ok(t) => Saved::Text(t),
        Err(arboard::Error::ContentNotAvailable) if !other_present() => Saved::Empty,
        Err(_) => Saved::Other,
    }
}

/// Is any non-text format on the clipboard (image, files, app data)?
fn has_non_text(_c: &mut Clipboard) -> bool {
    #[cfg(windows)]
    {
        // Counts formats without opening the clipboard; text was already ruled out.
        unsafe { windows::Win32::System::DataExchange::CountClipboardFormats() > 0 }
    }
    #[cfg(target_os = "linux")]
    {
        _c.get().file_list().is_ok()
    }
}

/// The real thing: arboard, SendInput, GetForegroundWindow.
pub struct SystemEnv<'a> {
    pub keys: &'a [String],
    /// Says true once the dictation was cancelled.
    pub cancelled: Option<&'a dyn Fn() -> bool>,
    suppression: Option<crate::clipboard::WatchSuppression>,
}

impl<'a> SystemEnv<'a> {
    pub fn new(keys: &'a [String], cancelled: Option<&'a dyn Fn() -> bool>) -> Self {
        Self {
            keys,
            cancelled,
            suppression: None,
        }
    }
}

fn run_deferred_restore(
    coord: &RestoreCoordinator,
    token: u64,
    pending: PendingRestore,
    started: Instant,
) {
    if !coord.is_current(token) {
        return;
    }
    // Check lock-free sequence number first so we skip OpenClipboard if the user copied something.
    if let (Some(expected), Some(now)) = (pending.seq_after_write, crate::clipboard::sequence()) {
        if now != expected {
            crate::log::line(format!(
                "flow: clipboard restore result=UserCopyKept seq_changed=true elapsed_ms={}",
                started.elapsed().as_millis()
            ));
            return;
        }
    }
    let _guard = crate::clipboard::suppress_watch();
    if !coord.is_current(token) {
        return;
    }
    let still_ours = match (pending.seq_after_write, crate::clipboard::sequence()) {
        (Some(expected), Some(now)) => now == expected,
        _ => {
            current_text_system("restore_check").as_deref() == Some(pending.dictated_text.as_str())
        }
    };
    if !still_ours {
        crate::log::line(format!(
            "flow: clipboard restore result=UserCopyKept seq_changed=true elapsed_ms={}",
            started.elapsed().as_millis()
        ));
        return;
    }
    let ok = match pending.saved {
        Saved::Text(prev) => set_text_system("restore_set", &prev),
        Saved::Empty => clear_system("restore_clear"),
        Saved::Other => false,
    };
    let result = if ok {
        Restore::Restored
    } else {
        Restore::NotApplicable
    };
    crate::log::line(format!(
        "flow: clipboard restore result={result:?} seq_changed=false elapsed_ms={}",
        started.elapsed().as_millis()
    ));
}

impl Env for SystemEnv<'_> {
    fn begin_delivery(&mut self) {
        cancel_pending_restore();
    }
    fn begin_suppress(&mut self) {
        self.suppression = Some(crate::clipboard::suppress_watch());
    }
    fn end_suppress(&mut self) {
        self.suppression = None;
    }
    fn save_clipboard(&mut self) -> Saved {
        with_clipboard(|c| {
            let outcome = retry_occupied(
                || c.get_text(),
                |ms| std::thread::sleep(Duration::from_millis(ms)),
            );
            if outcome.retries > 0 {
                log_clipboard_retry("save", &outcome);
            }
            classify(outcome.result, || has_non_text(c))
        })
        .unwrap_or(Saved::Other)
    }
    fn current_text(&mut self) -> Option<String> {
        current_text_system("current_text")
    }
    fn clipboard_sequence(&mut self) -> Option<u32> {
        crate::clipboard::sequence()
    }
    fn set_text(&mut self, text: &str) -> bool {
        set_text_system("set_text", text)
    }
    fn clear(&mut self) -> bool {
        clear_system("clear")
    }
    fn wait_released(&mut self) -> bool {
        super::os::wait_key_released(self.keys)
    }
    fn front_id(&mut self) -> Option<String> {
        super::os::foreground_app().map(|(id, _)| id)
    }
    fn front_window(&mut self) -> Option<u64> {
        super::os::foreground_window()
    }
    fn target_elevated(&mut self) -> bool {
        super::os::foreground_is_elevated()
    }
    fn front_target(&mut self) -> (Option<String>, Option<u64>) {
        let (app, win) = super::os::foreground_target();
        (app.map(|(id, _)| id), win)
    }
    fn requires_target(&self) -> bool {
        #[cfg(target_os = "linux")]
        {
            !super::os::is_wayland()
        }
        #[cfg(windows)]
        {
            true
        }
    }
    fn in_menu_mode(&mut self) -> bool {
        super::os::foreground_in_menu_mode()
    }
    fn send_paste(&mut self, shift: bool) -> Result<(), String> {
        super::os::send_paste(shift)
    }
    fn cancelled(&mut self) -> bool {
        self.cancelled.is_some_and(|f| f())
    }
    fn sleep(&mut self, ms: u64) {
        std::thread::sleep(Duration::from_millis(ms));
    }
    fn schedule_restore(&mut self, pending: PendingRestore) -> Option<Restore> {
        let coord = Arc::clone(restore_coordinator());
        let started = Instant::now();
        let delay_ms = pending.delay_ms;
        let coord_for_cb = Arc::clone(&coord);
        coord.schedule(delay_ms, move |token| {
            run_deferred_restore(&coord_for_cb, token, pending, started);
        });
        None
    }
    fn note(&mut self, message: &str) {
        crate::log::line(format!("flow: {message}"));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fake {
        clip: Option<String>,
        other: bool,
        released: bool,
        front: Option<String>,
        window: Option<u64>,
        elevated: bool,
        requires_target: bool,
        menu_mode: bool,
        send_ok: bool,
        set_ok: bool,
        /// Text copied by the user while the paste was in flight.
        user_copy: Option<String>,
        log: Vec<String>,
        notes: Vec<String>,
        /// `cancelled()` answers true from this call on (1 = the first check).
        cancel_from_call: Option<u32>,
        calls: u32,
    }
    impl Fake {
        fn new() -> Self {
            Fake {
                clip: Some("antigo".into()),
                other: false,
                released: true,
                front: Some("chrome".into()),
                window: Some(7),
                elevated: false,
                requires_target: true,
                menu_mode: false,
                send_ok: true,
                set_ok: true,
                user_copy: None,
                log: vec![],
                notes: vec![],
                cancel_from_call: None,
                calls: 0,
            }
        }
    }
    impl Env for Fake {
        fn save_clipboard(&mut self) -> Saved {
            if self.other {
                Saved::Other
            } else {
                self.clip.clone().map_or(Saved::Empty, Saved::Text)
            }
        }
        fn current_text(&mut self) -> Option<String> {
            self.clip.clone()
        }
        fn set_text(&mut self, t: &str) -> bool {
            if !self.set_ok {
                return false;
            }
            self.log.push(format!("set:{t}"));
            self.clip = Some(t.into());
            true
        }
        fn clear(&mut self) -> bool {
            self.log.push("clear".into());
            self.clip = None;
            true
        }
        fn wait_released(&mut self) -> bool {
            self.released
        }
        fn front_id(&mut self) -> Option<String> {
            self.front.clone()
        }
        fn front_window(&mut self) -> Option<u64> {
            self.window
        }
        fn target_elevated(&mut self) -> bool {
            self.elevated
        }
        fn front_target(&mut self) -> (Option<String>, Option<u64>) {
            (self.front.clone(), self.window)
        }
        fn requires_target(&self) -> bool {
            self.requires_target
        }
        fn in_menu_mode(&mut self) -> bool {
            self.menu_mode
        }
        fn send_paste(&mut self, shift: bool) -> Result<(), String> {
            self.log.push(format!("paste:{shift}"));
            if self.send_ok {
                Ok(())
            } else {
                Err("no".into())
            }
        }
        fn cancelled(&mut self) -> bool {
            self.calls += 1;
            self.cancel_from_call.is_some_and(|n| self.calls >= n)
        }
        fn sleep(&mut self, ms: u64) {
            if ms == RESTORE_DELAY_MS {
                if let Some(c) = self.user_copy.take() {
                    self.clip = Some(c);
                }
            }
        }
        fn note(&mut self, message: &str) {
            self.notes.push(message.into());
        }
    }

    // ── Cancel and clipboard choice (Fase 4) ─────────────────────────────────
    #[test]
    fn cancelled_before_anything_touches_nothing() {
        let mut f = Fake::new();
        f.cancel_from_call = Some(1); // ASR finished after the user cancelled
        assert_eq!(
            deliver_ex(&mut f, "x", false, Some("chrome"), Some(7), false),
            (Delivery::Cancelled, Restore::NotApplicable)
        );
        assert!(f.log.is_empty());
        assert_eq!(f.clip.as_deref(), Some("antigo"));
    }

    #[test]
    fn cancelled_just_before_the_keystroke_sends_nothing_and_puts_the_old_text_back() {
        let mut f = Fake::new();
        f.cancel_from_call = Some(2);
        assert_eq!(
            deliver_ex(&mut f, "x", false, Some("chrome"), Some(7), false).0,
            Delivery::Cancelled
        );
        assert_eq!(f.log, ["set:x", "set:antigo"]);
        assert_eq!(f.clip.as_deref(), Some("antigo"));
    }

    #[test]
    fn default_choice_restores_the_previous_text() {
        let mut f = Fake::new();
        assert_eq!(
            deliver_ex(&mut f, "x", false, Some("chrome"), Some(7), false),
            (Delivery::Sent, Restore::Restored)
        );
        assert_eq!(f.clip.as_deref(), Some("antigo"));
    }

    #[test]
    fn keeping_the_dictated_text_leaves_it_on_the_clipboard() {
        let mut f = Fake::new();
        assert_eq!(
            deliver_ex(&mut f, "x", false, Some("chrome"), Some(7), true),
            (Delivery::Sent, Restore::KeptDictated)
        );
        assert_eq!(f.log, ["set:x", "paste:false"]);
        assert_eq!(f.clip.as_deref(), Some("x"));
    }

    #[test]
    fn a_new_copy_by_the_user_is_never_overwritten() {
        let mut f = Fake::new();
        f.user_copy = Some("novo".into());
        assert_eq!(
            deliver_ex(&mut f, "x", false, Some("chrome"), Some(7), false),
            (Delivery::Sent, Restore::UserCopyKept)
        );
        assert_eq!(f.clip.as_deref(), Some("novo"));
    }

    #[test]
    fn an_image_or_files_are_never_claimed_restored() {
        for keep in [false, true] {
            let mut f = Fake::new();
            f.other = true;
            assert_eq!(
                deliver_ex(&mut f, "x", false, Some("chrome"), Some(7), keep),
                (Delivery::Sent, Restore::Unsupported)
            );
        }
    }

    #[test]
    fn a_changed_window_or_failed_keystroke_never_reports_sent_in_either_mode() {
        for keep in [false, true] {
            let mut f = Fake::new();
            f.front = Some("notepad".into());
            assert_eq!(
                deliver_ex(&mut f, "x", false, Some("chrome"), None, keep),
                (Delivery::WindowChanged, Restore::NotApplicable)
            );
            let mut f = Fake::new();
            f.send_ok = false;
            assert_eq!(
                deliver_ex(&mut f, "x", false, Some("chrome"), Some(7), keep),
                (Delivery::KeystrokeFailed, Restore::NotApplicable)
            );
            assert_eq!(f.clip.as_deref(), Some("x")); // the words stay for a manual Ctrl+V
        }
    }

    #[test]
    fn an_old_profile_keeps_the_current_behaviour() {
        // A profile saved before the new fields: Esc, and the previous text restored.
        let prefs: crate::flow::store::Prefs =
            serde_json::from_str(r#"{"enabled":true,"key":"left_alt"}"#).unwrap();
        assert_eq!(prefs.cancel_key, "Escape");
        assert!(!prefs.keep_dictated_copied);
        let mut f = Fake::new();
        assert_eq!(
            deliver_ex(
                &mut f,
                "x",
                false,
                Some("chrome"),
                Some(7),
                prefs.keep_dictated_copied,
            )
            .1,
            Restore::Restored
        );
    }

    #[test]
    fn sends_once_and_restores_previous_text() {
        let mut f = Fake::new();
        assert_eq!(
            deliver(&mut f, "olá ação", false, Some("chrome"), None),
            Delivery::Sent
        );
        assert_eq!(f.log, ["set:olá ação", "paste:false", "set:antigo"]);
        assert_eq!(f.clip.as_deref(), Some("antigo"));
    }

    #[test]
    fn empty_clipboard_is_cleared_again() {
        let mut f = Fake::new();
        f.clip = None;
        assert_eq!(
            deliver(&mut f, "x", true, Some("chrome"), Some(7)),
            Delivery::Sent
        );
        assert_eq!(f.log, ["set:x", "paste:true", "clear"]);
        assert_eq!(f.clip, None);
    }

    #[test]
    fn non_text_clipboard_is_not_overwritten_afterwards_by_a_guess() {
        let mut f = Fake::new();
        f.other = true;
        assert_eq!(
            deliver(&mut f, "x", false, Some("chrome"), Some(7)),
            Delivery::Sent
        );
        assert_eq!(f.log, ["set:x", "paste:false"]);
    }

    #[test]
    fn a_copy_made_meanwhile_is_kept() {
        let mut f = Fake::new();
        f.user_copy = Some("novo".into());
        assert_eq!(
            deliver(&mut f, "x", false, Some("chrome"), Some(7)),
            Delivery::Sent
        );
        assert_eq!(f.clip.as_deref(), Some("novo"));
    }

    #[test]
    fn held_modifier_sends_nothing_and_keeps_words_on_clipboard() {
        let mut f = Fake::new();
        f.released = false;
        assert_eq!(
            deliver(&mut f, "x", false, Some("chrome"), Some(7)),
            Delivery::ModifierHeld
        );
        assert_eq!(f.log, ["set:x"]);
        assert_eq!(f.clip.as_deref(), Some("x"));
    }

    #[test]
    fn changed_window_sends_nothing_and_keeps_words() {
        let mut f = Fake::new();
        f.front = Some("notepad".into());
        assert_eq!(
            deliver(&mut f, "x", false, Some("chrome"), None),
            Delivery::WindowChanged
        );
        assert_eq!(f.log, ["set:x"]);
        assert_eq!(f.clip.as_deref(), Some("x"));
    }

    #[test]
    fn same_app_and_same_window_sends() {
        let mut f = Fake::new();
        assert_eq!(
            deliver(&mut f, "x", false, Some("chrome"), Some(7)),
            Delivery::Sent
        );
        assert_eq!(f.log, ["set:x", "paste:false", "set:antigo"]);
    }

    #[test]
    fn same_app_but_another_window_keeps_words_and_sends_nothing() {
        let mut f = Fake::new();
        f.window = Some(8);
        assert_eq!(
            deliver(&mut f, "x", false, Some("chrome"), Some(7)),
            Delivery::WindowChanged
        );
        assert_eq!(f.log, ["set:x"]);
        assert_eq!(f.clip.as_deref(), Some("x"));
    }

    #[test]
    fn another_app_is_changed_even_if_the_window_number_matches() {
        let mut f = Fake::new();
        f.front = Some("notepad".into());
        assert_eq!(
            deliver(&mut f, "x", false, Some("chrome"), Some(7)),
            Delivery::WindowChanged
        );
    }

    #[test]
    fn window_guard_still_applies_without_an_app_target() {
        let mut f = Fake::new();
        f.front = None;
        f.window = Some(7);
        assert_eq!(deliver(&mut f, "x", false, None, Some(7)), Delivery::Sent);

        let mut f = Fake::new();
        f.front = None;
        f.window = Some(99);
        assert_eq!(
            deliver(&mut f, "x", false, None, Some(7)),
            Delivery::WindowChanged
        );
        assert_eq!(f.log, ["set:x"]);
        assert_eq!(f.clip.as_deref(), Some("x"));

        let mut f = Fake::new();
        f.front = None;
        f.window = None;
        assert_eq!(
            deliver(&mut f, "x", false, None, Some(7)),
            Delivery::WindowChanged
        );
    }

    #[test]
    fn missing_target_and_window_aborts_when_target_is_required() {
        let mut f = Fake::new();
        f.requires_target = true;
        assert_eq!(
            deliver_ex(&mut f, "x", false, None, None, false),
            (Delivery::WindowChanged, Restore::NotApplicable)
        );
        assert_eq!(f.log, ["set:x"]);
        assert_eq!(f.clip.as_deref(), Some("x"));
    }

    #[test]
    fn missing_target_and_window_sends_when_target_is_not_required() {
        let mut f = Fake::new();
        f.requires_target = false;
        f.front = None;
        f.window = None;
        assert_eq!(
            deliver_ex(&mut f, "x", false, None, None, false),
            (Delivery::Sent, Restore::Restored)
        );
        assert_eq!(f.log, ["set:x", "paste:false", "set:antigo"]);
        assert_eq!(f.clip.as_deref(), Some("antigo"));
    }

    #[test]
    fn unknown_window_at_start_keeps_the_program_only_check() {
        let mut f = Fake::new();
        f.window = Some(99);
        assert_eq!(
            deliver(&mut f, "x", false, Some("chrome"), None),
            Delivery::Sent
        );
    }

    #[test]
    fn no_front_window_counts_as_changed() {
        let mut f = Fake::new();
        f.front = None;
        assert_eq!(
            deliver(&mut f, "x", false, Some("chrome"), None),
            Delivery::WindowChanged
        );
    }

    #[test]
    fn refused_keystroke_keeps_words_and_does_not_restore() {
        let mut f = Fake::new();
        f.send_ok = false;
        assert_eq!(
            deliver(&mut f, "x", false, Some("chrome"), Some(7)),
            Delivery::KeystrokeFailed
        );
        assert_eq!(f.clip.as_deref(), Some("x"));
    }

    #[test]
    fn active_menu_mode_refuses_paste_and_keeps_words_on_clipboard() {
        for keep in [false, true] {
            let mut f = Fake::new();
            f.menu_mode = true;
            assert_eq!(
                deliver_ex(&mut f, "texto ditado", false, Some("chrome"), Some(7), keep),
                (Delivery::MenuActive, Restore::NotApplicable)
            );
            assert_eq!(f.log, ["set:texto ditado"]);
            assert_eq!(f.clip.as_deref(), Some("texto ditado"));
        }
    }

    #[test]
    fn clipboard_refusal_sends_nothing() {
        let mut f = Fake::new();
        f.set_ok = false;
        assert_eq!(
            deliver(&mut f, "x", false, Some("chrome"), Some(7)),
            Delivery::ClipboardFailed
        );
        assert!(f.log.is_empty());
    }

    // ── deliver_again (focus-guarded "Paste again") ──────────────────────────
    #[test]
    fn deliver_again_copies_without_pasting_when_front_is_none() {
        for keep in [false, true] {
            let mut f = Fake::new();
            f.front = None;
            assert_eq!(
                deliver_again(&mut f, "último ditado", false, keep),
                (Delivery::WindowChanged, Restore::NotApplicable)
            );
            assert_eq!(f.log, ["set:último ditado"]);
            assert_eq!(f.clip.as_deref(), Some("último ditado"));
        }
    }

    #[test]
    fn deliver_again_copies_without_pasting_when_front_is_shell() {
        for shell in ["explorer", "coucou", "gnome-shell", "searchhost"] {
            let mut f = Fake::new();
            f.front = Some(shell.into());
            assert_eq!(
                deliver_again(&mut f, "último ditado", false, false),
                (Delivery::WindowChanged, Restore::NotApplicable)
            );
            assert_eq!(f.log, ["set:último ditado"]);
            assert_eq!(f.clip.as_deref(), Some("último ditado"));
        }
    }

    #[test]
    fn deliver_again_delegates_to_deliver_ex_for_external_app() {
        let mut f = Fake::new();
        assert_eq!(
            deliver_again(&mut f, "último ditado", false, false),
            (Delivery::Sent, Restore::Restored)
        );
        assert_eq!(f.log, ["set:último ditado", "paste:false", "set:antigo"]);
        assert_eq!(f.clip.as_deref(), Some("antigo"));

        let mut f = Fake::new();
        assert_eq!(
            deliver_again(&mut f, "último ditado", true, true),
            (Delivery::Sent, Restore::KeptDictated)
        );
        assert_eq!(f.log, ["set:último ditado", "paste:true"]);
        assert_eq!(f.clip.as_deref(), Some("último ditado"));
    }

    #[test]
    fn deliver_again_respects_modifier_guard_for_external_app() {
        let mut f = Fake::new();
        f.released = false;
        assert_eq!(
            deliver_again(&mut f, "último ditado", false, false),
            (Delivery::ModifierHeld, Restore::NotApplicable)
        );
        assert_eq!(f.log, ["set:último ditado"]);
        assert_eq!(f.clip.as_deref(), Some("último ditado"));
    }

    #[test]
    fn deliver_again_reports_clipboard_failure_for_none_shell_and_external() {
        for front in [None, Some("explorer".into()), Some("chrome".into())] {
            let mut f = Fake::new();
            f.front = front;
            f.set_ok = false;
            assert_eq!(
                deliver_again(&mut f, "último ditado", false, false),
                (Delivery::ClipboardFailed, Restore::NotApplicable)
            );
            assert!(f.log.is_empty());
        }
    }

    #[test]
    fn elevated_target_skips_send_paste_and_keeps_dictated_text() {
        for keep in [false, true] {
            let mut f = Fake::new();
            f.elevated = true;
            assert_eq!(
                deliver_ex(
                    &mut f,
                    "segredo ditado",
                    false,
                    Some("chrome"),
                    Some(7),
                    keep
                ),
                (Delivery::ElevatedTarget, Restore::NotApplicable)
            );
            assert_eq!(f.log, ["set:segredo ditado"]);
            assert_eq!(f.clip.as_deref(), Some("segredo ditado"));
            assert_eq!(f.notes.len(), 1);
            assert!(f.notes[0].contains("target_elevated=true"));
            assert!(!f.notes[0].contains("segredo ditado"));
        }
    }

    #[test]
    fn elevated_target_respects_prior_cancelled_and_window_changed() {
        let mut f = Fake::new();
        f.elevated = true;
        f.cancel_from_call = Some(1);
        assert_eq!(
            deliver_ex(&mut f, "x", false, Some("chrome"), Some(7), false),
            (Delivery::Cancelled, Restore::NotApplicable)
        );
        assert!(f.log.is_empty());
        assert_eq!(f.clip.as_deref(), Some("antigo"));

        let mut f = Fake::new();
        f.elevated = true;
        f.cancel_from_call = Some(2);
        assert_eq!(
            deliver_ex(&mut f, "x", false, Some("chrome"), Some(7), false),
            (Delivery::Cancelled, Restore::NotApplicable)
        );
        assert_eq!(f.log, ["set:x", "set:antigo"]);
        assert_eq!(f.clip.as_deref(), Some("antigo"));

        let mut f = Fake::new();
        f.elevated = true;
        f.front = Some("notepad".into());
        assert_eq!(
            deliver_ex(&mut f, "x", false, Some("chrome"), Some(7), false),
            (Delivery::WindowChanged, Restore::NotApplicable)
        );
        assert_eq!(f.log, ["set:x"]);
        assert_eq!(f.clip.as_deref(), Some("x"));
    }

    #[test]
    fn classify_tells_empty_from_non_text() {
        let na = || Err(arboard::Error::ContentNotAvailable);
        assert_eq!(classify(na(), || false), Saved::Empty);
        assert_eq!(classify(na(), || true), Saved::Other);
        assert_eq!(classify(Ok(String::new()), || true), Saved::Empty);
        assert_eq!(classify(Ok("a".into()), || true), Saved::Text("a".into()));
        assert_eq!(
            classify(Err(arboard::Error::ClipboardOccupied), || false),
            Saved::Other
        );
    }

    // ── Coordinated transaction, bounded retry, sequence guard, deferred restore ──

    #[test]
    fn retry_occupied_has_zero_wait_when_free() {
        let mut sleeps = Vec::new();
        let outcome = retry_occupied(|| Ok::<_, arboard::Error>(42), |ms| sleeps.push(ms));
        assert_eq!(outcome.result.unwrap(), 42);
        assert_eq!(outcome.retries, 0);
        assert_eq!(outcome.waited_ms, 0);
        assert!(sleeps.is_empty());
    }

    #[test]
    fn retry_occupied_succeeds_after_transient_lock_and_bounds_wait() {
        let mut attempts = 0usize;
        let mut sleeps = Vec::new();
        let outcome = retry_occupied(
            || {
                attempts += 1;
                if attempts <= 2 {
                    Err(arboard::Error::ClipboardOccupied)
                } else {
                    Ok("ok")
                }
            },
            |ms| sleeps.push(ms),
        );
        assert_eq!(outcome.result.unwrap(), "ok");
        assert_eq!(outcome.retries, 2);
        assert_eq!(sleeps, [10, 15]);
        assert_eq!(outcome.waited_ms, 25);

        // Persistent lock stops after the bounded ~100 ms backoff schedule.
        let mut all_sleeps = Vec::new();
        let failed = retry_occupied(
            || Err::<(), _>(arboard::Error::ClipboardOccupied),
            |ms| all_sleeps.push(ms),
        );
        assert!(matches!(
            failed.result,
            Err(arboard::Error::ClipboardOccupied)
        ));
        assert_eq!(failed.retries, CLIPBOARD_RETRY_BACKOFF_MS.len());
        assert_eq!(failed.waited_ms, 100);
        assert_eq!(all_sleeps, CLIPBOARD_RETRY_BACKOFF_MS);
    }

    #[test]
    fn retry_occupied_does_not_retry_non_occupied_errors() {
        let mut attempts = 0usize;
        let mut sleeps = Vec::new();
        let outcome = retry_occupied(
            || {
                attempts += 1;
                Err::<String, _>(arboard::Error::ContentNotAvailable)
            },
            |ms| sleeps.push(ms),
        );
        assert!(matches!(
            outcome.result,
            Err(arboard::Error::ContentNotAvailable)
        ));
        assert_eq!(attempts, 1);
        assert_eq!(outcome.retries, 0);
        assert_eq!(outcome.waited_ms, 0);
        assert!(sleeps.is_empty());
    }

    struct CoordinatedFake {
        clip: Option<String>,
        seq: u32,
        suppress_depth: usize,
        suppress_events: Vec<&'static str>,
        current_text_calls: usize,
        fail_current_text: bool,
        sleeps: Vec<u64>,
        pending: Option<PendingRestore>,
        set_ok: bool,
        released: bool,
        front: Option<String>,
        menu_mode: bool,
        send_ok: bool,
        cancel_at: Option<u32>,
        cancel_checks: u32,
        begin_delivery_calls: usize,
    }

    impl CoordinatedFake {
        fn new() -> Self {
            Self {
                clip: Some("anterior".into()),
                seq: 10,
                suppress_depth: 0,
                suppress_events: Vec::new(),
                current_text_calls: 0,
                fail_current_text: false,
                sleeps: Vec::new(),
                pending: None,
                set_ok: true,
                released: true,
                front: Some("chrome".into()),
                menu_mode: false,
                send_ok: true,
                cancel_at: None,
                cancel_checks: 0,
                begin_delivery_calls: 0,
            }
        }

        fn simulate_user_copy(&mut self, text: &str) {
            self.clip = Some(text.into());
            self.seq += 1;
        }
    }

    impl Env for CoordinatedFake {
        fn begin_delivery(&mut self) {
            self.begin_delivery_calls += 1;
        }
        fn begin_suppress(&mut self) {
            self.suppress_depth += 1;
            self.suppress_events.push("begin");
        }
        fn end_suppress(&mut self) {
            self.suppress_depth = self.suppress_depth.saturating_sub(1);
            self.suppress_events.push("end");
        }
        fn save_clipboard(&mut self) -> Saved {
            assert!(
                self.suppress_depth > 0,
                "watcher must be suppressed during save_clipboard"
            );
            self.clip.clone().map_or(Saved::Empty, Saved::Text)
        }
        fn current_text(&mut self) -> Option<String> {
            self.current_text_calls += 1;
            if self.fail_current_text {
                None
            } else {
                self.clip.clone()
            }
        }
        fn clipboard_sequence(&mut self) -> Option<u32> {
            Some(self.seq)
        }
        fn set_text(&mut self, text: &str) -> bool {
            assert!(
                self.suppress_depth > 0,
                "watcher must be suppressed during set_text"
            );
            if !self.set_ok {
                return false;
            }
            self.clip = Some(text.into());
            self.seq += 1;
            true
        }
        fn clear(&mut self) -> bool {
            assert!(
                self.suppress_depth > 0,
                "watcher must be suppressed during clear"
            );
            self.clip = None;
            self.seq += 1;
            true
        }
        fn wait_released(&mut self) -> bool {
            self.released
        }
        fn front_id(&mut self) -> Option<String> {
            self.front.clone()
        }
        fn in_menu_mode(&mut self) -> bool {
            self.menu_mode
        }
        fn send_paste(&mut self, _shift: bool) -> Result<(), String> {
            assert!(
                self.suppress_depth > 0,
                "watcher must be suppressed during send_paste"
            );
            if self.send_ok {
                Ok(())
            } else {
                Err("refused".into())
            }
        }
        fn cancelled(&mut self) -> bool {
            self.cancel_checks += 1;
            self.cancel_at.is_some_and(|n| self.cancel_checks >= n)
        }
        fn sleep(&mut self, ms: u64) {
            self.sleeps.push(ms);
        }
        fn schedule_restore(&mut self, pending: PendingRestore) -> Option<Restore> {
            assert_eq!(
                self.suppress_depth, 0,
                "watcher must be re-enabled before waiting for deferred restore"
            );
            self.pending = Some(pending);
            None
        }
    }

    #[test]
    fn deferred_delivery_skips_sync_restore_sleep_and_balances_watcher_suppression() {
        let mut f = CoordinatedFake::new();
        let (delivery, restore) = deliver_ex(&mut f, "ditado", false, Some("chrome"), None, false);
        assert_eq!(delivery, Delivery::Sent);
        assert_eq!(restore, Restore::Deferred);
        assert_eq!(f.begin_delivery_calls, 1);
        // Only ANNOUNCE_DELAY_MS on the critical path; no synchronous 400/1100 ms sleep.
        assert_eq!(f.sleeps, [ANNOUNCE_DELAY_MS]);
        assert_eq!(f.suppress_depth, 0);
        assert_eq!(f.suppress_events, ["begin", "end"]);
        let pending = f.pending.as_ref().expect("pending restore scheduled");
        assert!(
            (1000..=1200).contains(&pending.delay_ms),
            "restore window must be within 1000..=1200 ms"
        );
        assert_eq!(pending.seq_after_write, Some(11));
    }

    #[test]
    fn watcher_suppression_unwinds_on_every_early_return() {
        // ClipboardFailed
        let mut f = CoordinatedFake::new();
        f.set_ok = false;
        assert_eq!(
            deliver_ex(&mut f, "x", false, None, None, false).0,
            Delivery::ClipboardFailed
        );
        assert_eq!(f.suppress_depth, 0);
        assert_eq!(f.suppress_events, ["begin", "end"]);

        // ModifierHeld
        let mut f = CoordinatedFake::new();
        f.released = false;
        assert_eq!(
            deliver_ex(&mut f, "x", false, None, None, false).0,
            Delivery::ModifierHeld
        );
        assert_eq!(f.suppress_depth, 0);

        // WindowChanged
        let mut f = CoordinatedFake::new();
        f.front = Some("other".into());
        assert_eq!(
            deliver_ex(&mut f, "x", false, Some("chrome"), None, false).0,
            Delivery::WindowChanged
        );
        assert_eq!(f.suppress_depth, 0);

        // MenuActive: skips Ctrl+V and deferred restore, keeps dictated text copied
        let mut f = CoordinatedFake::new();
        f.menu_mode = true;
        assert_eq!(
            deliver_ex(&mut f, "texto ditado", false, Some("chrome"), None, false),
            (Delivery::MenuActive, Restore::NotApplicable)
        );
        assert!(f.pending.is_none(), "deferred restore must be skipped");
        assert_eq!(f.clip.as_deref(), Some("texto ditado"));
        assert_eq!(f.suppress_depth, 0);
        assert_eq!(f.suppress_events, ["begin", "end"]);

        // KeystrokeFailed
        let mut f = CoordinatedFake::new();
        f.send_ok = false;
        assert_eq!(
            deliver_ex(&mut f, "x", false, Some("chrome"), None, false).0,
            Delivery::KeystrokeFailed
        );
        assert_eq!(f.suppress_depth, 0);

        // Cancelled right before paste
        let mut f = CoordinatedFake::new();
        f.cancel_at = Some(2);
        assert_eq!(
            deliver_ex(&mut f, "x", false, Some("chrome"), None, false).0,
            Delivery::Cancelled
        );
        assert_eq!(f.suppress_depth, 0);
        assert_eq!(f.clip.as_deref(), Some("anterior"));
    }

    #[test]
    fn sequence_guard_restores_without_opening_clipboard_and_avoids_false_user_copy() {
        let mut f = CoordinatedFake::new();
        // Even if current_text() would fail (e.g. brief lock), matching sequence restores cleanly.
        f.fail_current_text = true;
        let (delivery, restore) = deliver_ex(&mut f, "ditado", false, Some("chrome"), None, false);
        assert_eq!(delivery, Delivery::Sent);
        assert_eq!(restore, Restore::Deferred);
        let pending = f.pending.take().unwrap();

        assert_eq!(execute_restore(&mut f, &pending), Restore::Restored);
        assert_eq!(f.current_text_calls, 0, "must not open clipboard to read");
        assert_eq!(f.clip.as_deref(), Some("anterior"));
        assert_eq!(f.suppress_depth, 0);
        assert_eq!(f.suppress_events, ["begin", "end", "begin", "end"]);
    }

    #[test]
    fn sequence_guard_skips_open_clipboard_and_preserves_newer_user_copy() {
        let mut f = CoordinatedFake::new();
        let (delivery, restore) = deliver_ex(&mut f, "ditado", false, Some("chrome"), None, false);
        assert_eq!(delivery, Delivery::Sent);
        assert_eq!(restore, Restore::Deferred);
        let pending = f.pending.take().unwrap();

        // User copies new text during the deferred restore window.
        f.simulate_user_copy("copiado pelo usuário");
        assert_eq!(execute_restore(&mut f, &pending), Restore::UserCopyKept);
        assert_eq!(
            f.current_text_calls, 0,
            "changed sequence must skip OpenClipboard"
        );
        assert_eq!(f.clip.as_deref(), Some("copiado pelo usuário"));
        // Watcher was not unnecessarily suppressed when skipping restore.
        assert_eq!(f.suppress_events, ["begin", "end"]);
    }

    #[test]
    fn epoch_cancels_first_restore_when_two_dictations_overlap() {
        let coord = Arc::new(RestoreCoordinator::new());
        let fired = Arc::new(Mutex::new(Vec::<u64>::new()));

        let f1 = Arc::clone(&fired);
        let first_epoch = coord.schedule(80, move |ep| {
            f1.lock().unwrap().push(ep);
        });

        // Second dictation overlaps before the first timer fires.
        let f2 = Arc::clone(&fired);
        let second_epoch = coord.schedule(30, move |ep| {
            f2.lock().unwrap().push(ep);
        });
        assert!(second_epoch > first_epoch);
        assert!(!coord.is_current(first_epoch));
        assert!(coord.is_current(second_epoch));

        std::thread::sleep(Duration::from_millis(120));
        assert_eq!(*fired.lock().unwrap(), vec![second_epoch]);
    }

    #[test]
    fn explicit_cancel_aborts_pending_restore_immediately() {
        let coord = Arc::new(RestoreCoordinator::new());
        let fired = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let flag = Arc::clone(&fired);
        let ep = coord.schedule(60, move |_| {
            flag.store(true, Ordering::SeqCst);
        });
        assert!(coord.is_current(ep));

        coord.cancel();
        assert!(!coord.is_current(ep));

        std::thread::sleep(Duration::from_millis(100));
        assert!(!fired.load(Ordering::SeqCst));
    }

    // ── Real clipboard (Windows, `cargo test -- --include-ignored`) ──────────
    // Never sends keys. The machine's clipboard is put back at the end; when it
    // holds something that cannot be put back (image, files) the test stops.
    #[cfg(windows)]
    mod real {
        use super::*;
        use std::sync::Mutex;

        static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());

        /// Runs `body` with the real clipboard, then restores the original text.
        fn with_original_restored(body: impl FnOnce(&mut SystemEnv<'static>)) {
            let _lock = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
            let mut env = SystemEnv::new(&[], None);
            let original = env.save_clipboard();
            if original == Saved::Other {
                eprintln!("clipboard holds non-text content: test skipped to keep it");
                return;
            }
            body(&mut env);
            match original {
                Saved::Text(t) => assert!(env.set_text(&t)),
                _ => assert!(env.clear()),
            }
        }

        #[test]
        #[ignore = "uses the real clipboard"]
        fn text_is_saved_replaced_and_restored() {
            with_original_restored(|env| {
                assert!(env.set_text("texto sintético ação"));
                assert_eq!(
                    env.save_clipboard(),
                    Saved::Text("texto sintético ação".into())
                );
                assert!(env.set_text("ditado sintético"));
                assert_eq!(env.current_text().as_deref(), Some("ditado sintético"));
                assert!(env.set_text("texto sintético ação"));
                assert_eq!(env.current_text().as_deref(), Some("texto sintético ação"));
            });
        }

        #[test]
        #[ignore = "uses the real clipboard"]
        fn empty_clipboard_stays_empty() {
            with_original_restored(|env| {
                assert!(env.clear());
                assert_eq!(env.save_clipboard(), Saved::Empty);
                assert!(env.set_text("ditado sintético"));
                assert!(env.clear());
                assert_eq!(env.save_clipboard(), Saved::Empty);
                assert_eq!(env.current_text(), None);
            });
        }

        #[test]
        #[ignore = "uses the real clipboard"]
        fn file_list_is_not_taken_for_empty() {
            with_original_restored(|env| {
                let ok = with_clipboard(|c| {
                    let _ = c.clear();
                    c.set().file_list(&[std::env::temp_dir()]).is_ok()
                })
                .unwrap_or(false);
                assert!(ok, "could not put a file list on the clipboard");
                assert_eq!(env.save_clipboard(), Saved::Other);
            });
        }
    }
}
