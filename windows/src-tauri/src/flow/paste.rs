// The words go where you type: onto the clipboard (kept out of the clipboard
// history and the cloud), then Ctrl+V in the app in front. They stay on the
// clipboard, so Ctrl+V pastes them again anywhere.

use std::sync::Mutex;
use std::time::Duration;

use arboard::Clipboard;

/// One clipboard for the app's whole life: on X11 the text stays served only
/// while its owner lives.
static CLIPBOARD: Mutex<Option<Clipboard>> = Mutex::new(None);

fn with_clipboard<T>(f: impl FnOnce(&mut Clipboard) -> T) -> Option<T> {
    let mut slot = CLIPBOARD.lock().unwrap();
    if slot.is_none() {
        *slot = Clipboard::new().ok();
    }
    slot.as_mut().map(f)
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

/// Copies `text` and leaves it there (the dictation could not be pasted).
pub fn copy(text: &str) -> bool {
    with_clipboard(|c| set_text(c, text).is_ok()).unwrap_or(false)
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
    if with_clipboard(|c| set_text(c, text)).map(|r| r.is_ok()) != Some(true) {
        return Outcome::Failed;
    }
    // Give the clipboard a moment to be announced before the app reads it.
    std::thread::sleep(Duration::from_millis(40));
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

/// The outside world of one delivery.
pub trait Env {
    fn save_clipboard(&mut self) -> Saved;
    fn current_text(&mut self) -> Option<String>;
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
    /// Foreground thread is in menu mode: no Ctrl+V injected.
    MenuActive,
    /// Windows refused the keystrokes.
    KeystrokeFailed,
    ClipboardFailed,
    /// The user cancelled the dictation before the words were delivered.
    Cancelled,
}

/// Time the target gets to read the clipboard before the user's is put back.
const RESTORE_DELAY_MS: u64 = 400;
const ANNOUNCE_DELAY_MS: u64 = 40;

/// What became of the user's own clipboard after a sent paste.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Restore {
    /// The previous text (or the empty clipboard) is back.
    Restored,
    /// "Manter o texto ditado copiado": the dictated text was left on purpose.
    KeptDictated,
    /// The user copied something meanwhile: it was not touched.
    UserCopyKept,
    /// Image, files or app data was there: it cannot be put back (nor claimed to be).
    Unsupported,
    /// Nothing was pasted, so nothing to put back (the words stay for Ctrl+V).
    NotApplicable,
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
    let saved = env.save_clipboard();
    if !env.set_text(text) {
        return (Delivery::ClipboardFailed, Restore::NotApplicable);
    }
    env.sleep(ANNOUNCE_DELAY_MS);
    let waited = std::time::Instant::now();
    if !env.wait_released() {
        return (Delivery::ModifierHeld, Restore::NotApplicable);
    }
    let released_after = waited.elapsed().as_millis();
    let target_kind = match (target.is_some(), window.is_some()) {
        (true, _) => "some",
        (false, true) => "window_only",
        (false, false) => "none",
    };
    // Re-checked right before sending; the old window is never brought back.
    // Same program is not enough: the window (and so the field) must be the same too.
    // Fail closed when both target and window are unknown on platforms that require a target.
    let front_changed = if target.is_none() && window.is_none() {
        env.requires_target()
    } else {
        let (cur_id, cur_win) = env.front_target();
        target.is_some_and(|t| cur_id.as_deref() != Some(t))
            || window.is_some_and(|w| cur_win != Some(w))
    };
    if front_changed {
        env.note(&format!(
            "paste timing: keys released after {released_after} ms, front_changed=true, target={target_kind}"
        ));
        return (Delivery::WindowChanged, Restore::NotApplicable);
    }
    // Cancelled while the clipboard was being prepared: nothing is typed, and our own text goes away.
    if env.cancelled() {
        if env.current_text().as_deref() == Some(text) {
            put_back(env, saved);
        }
        return (Delivery::Cancelled, Restore::NotApplicable);
    }
    if env.in_menu_mode() {
        env.note(&format!(
            "paste timing: keys released after {released_after} ms, in_menu_mode=true, target={target_kind}"
        ));
        return (Delivery::MenuActive, Restore::NotApplicable);
    }
    if env.send_paste(shift).is_err() {
        return (Delivery::KeystrokeFailed, Restore::NotApplicable);
    }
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
    env.sleep(RESTORE_DELAY_MS);
    let still_ours = env.current_text().as_deref() == Some(text);
    env.note(&format!("paste timing: keys released after {released_after} ms, clipboard still ours={still_ours}, front_changed={front_changed}, target={target_kind}"));
    // Only undo our own write: a copy made in the meantime is not touched.
    if !still_ours {
        return (Delivery::Sent, Restore::UserCopyKept);
    }
    let restore = if saved == Saved::Other {
        Restore::Unsupported
    } else {
        Restore::Restored
    };
    put_back(env, saved);
    (Delivery::Sent, restore)
}

fn put_back<E: Env>(env: &mut E, saved: Saved) {
    match saved {
        Saved::Text(prev) => {
            env.set_text(&prev);
        }
        Saved::Empty => {
            env.clear();
        }
        Saved::Other => {}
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
}

impl Env for SystemEnv<'_> {
    fn save_clipboard(&mut self) -> Saved {
        with_clipboard(|c| classify(c.get_text(), || has_non_text(c))).unwrap_or(Saved::Other)
    }
    fn current_text(&mut self) -> Option<String> {
        with_clipboard(|c| c.get_text().ok()).flatten()
    }
    fn set_text(&mut self, text: &str) -> bool {
        with_clipboard(|c| set_text(c, text).is_ok()).unwrap_or(false)
    }
    fn clear(&mut self) -> bool {
        with_clipboard(|c| c.clear().is_ok()).unwrap_or(false)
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
        requires_target: bool,
        menu_mode: bool,
        send_ok: bool,
        set_ok: bool,
        /// Text copied by the user while the paste was in flight.
        user_copy: Option<String>,
        log: Vec<String>,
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
                requires_target: true,
                menu_mode: false,
                send_ok: true,
                set_ok: true,
                user_copy: None,
                log: vec![],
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
            let mut env = SystemEnv {
                keys: &[],
                cancelled: None,
            };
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
