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
        clipboard.set().exclude_from_history().exclude_from_cloud().text(text.to_string())
    }
    #[cfg(target_os = "linux")]
    {
        use arboard::SetExtLinux;
        clipboard.set().exclude_from_history().text(text.to_string())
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
    fn send_paste(&mut self, shift: bool) -> Result<(), String>;
    fn sleep(&mut self, ms: u64);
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
    /// Windows refused the keystrokes.
    KeystrokeFailed,
    ClipboardFailed,
}

/// Time the target gets to read the clipboard before the user's is put back.
const RESTORE_DELAY_MS: u64 = 400;
const ANNOUNCE_DELAY_MS: u64 = 40;

/// Puts `text` on the clipboard and pastes it once, in the app that was in
/// front (`target`) when the dictation started. The user's clipboard is put
/// back after a sent paste, unless it changed meanwhile or cannot be restored.
pub fn deliver<E: Env>(env: &mut E, text: &str, shift: bool, target: Option<&str>) -> Delivery {
    let saved = env.save_clipboard();
    if !env.set_text(text) {
        return Delivery::ClipboardFailed;
    }
    env.sleep(ANNOUNCE_DELAY_MS);
    if !env.wait_released() {
        return Delivery::ModifierHeld;
    }
    if let Some(target) = target {
        // Re-checked right before sending; the old window is never brought back.
        if env.front_id().as_deref() != Some(target) {
            return Delivery::WindowChanged;
        }
    }
    if env.send_paste(shift).is_err() {
        return Delivery::KeystrokeFailed;
    }
    env.sleep(RESTORE_DELAY_MS);
    // Only undo our own write: a copy made in the meantime is not touched.
    if env.current_text().as_deref() == Some(text) {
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
    Delivery::Sent
}

/// The real thing: arboard, SendInput, GetForegroundWindow.
pub struct SystemEnv<'a> {
    pub keys: &'a [String],
}

impl Env for SystemEnv<'_> {
    fn save_clipboard(&mut self) -> Saved {
        with_clipboard(|c| match c.get_text() {
            Ok(t) if t.is_empty() => Saved::Empty,
            Ok(t) => Saved::Text(t),
            Err(arboard::Error::ContentNotAvailable) => Saved::Empty,
            Err(_) => Saved::Other,
        })
        .unwrap_or(Saved::Other)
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
    fn send_paste(&mut self, shift: bool) -> Result<(), String> {
        super::os::send_paste(shift)
    }
    fn sleep(&mut self, ms: u64) {
        std::thread::sleep(Duration::from_millis(ms));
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
        send_ok: bool,
        set_ok: bool,
        /// Text copied by the user while the paste was in flight.
        user_copy: Option<String>,
        log: Vec<String>,
    }
    impl Fake {
        fn new() -> Self {
            Fake { clip: Some("antigo".into()), other: false, released: true, front: Some("chrome".into()), send_ok: true, set_ok: true, user_copy: None, log: vec![] }
        }
    }
    impl Env for Fake {
        fn save_clipboard(&mut self) -> Saved {
            if self.other { Saved::Other } else { self.clip.clone().map_or(Saved::Empty, Saved::Text) }
        }
        fn current_text(&mut self) -> Option<String> { self.clip.clone() }
        fn set_text(&mut self, t: &str) -> bool {
            if !self.set_ok { return false; }
            self.log.push(format!("set:{t}"));
            self.clip = Some(t.into());
            true
        }
        fn clear(&mut self) -> bool { self.log.push("clear".into()); self.clip = None; true }
        fn wait_released(&mut self) -> bool { self.released }
        fn front_id(&mut self) -> Option<String> { self.front.clone() }
        fn send_paste(&mut self, shift: bool) -> Result<(), String> {
            self.log.push(format!("paste:{shift}"));
            if self.send_ok { Ok(()) } else { Err("no".into()) }
        }
        fn sleep(&mut self, ms: u64) {
            if ms == RESTORE_DELAY_MS {
                if let Some(c) = self.user_copy.take() { self.clip = Some(c); }
            }
        }
    }

    #[test]
    fn sends_once_and_restores_previous_text() {
        let mut f = Fake::new();
        assert_eq!(deliver(&mut f, "olá ação", false, Some("chrome")), Delivery::Sent);
        assert_eq!(f.log, ["set:olá ação", "paste:false", "set:antigo"]);
        assert_eq!(f.clip.as_deref(), Some("antigo"));
    }

    #[test]
    fn empty_clipboard_is_cleared_again() {
        let mut f = Fake::new();
        f.clip = None;
        assert_eq!(deliver(&mut f, "x", true, None), Delivery::Sent);
        assert_eq!(f.log, ["set:x", "paste:true", "clear"]);
        assert_eq!(f.clip, None);
    }

    #[test]
    fn non_text_clipboard_is_not_overwritten_afterwards_by_a_guess() {
        let mut f = Fake::new();
        f.other = true;
        assert_eq!(deliver(&mut f, "x", false, None), Delivery::Sent);
        assert_eq!(f.log, ["set:x", "paste:false"]);
    }

    #[test]
    fn a_copy_made_meanwhile_is_kept() {
        let mut f = Fake::new();
        f.user_copy = Some("novo".into());
        assert_eq!(deliver(&mut f, "x", false, None), Delivery::Sent);
        assert_eq!(f.clip.as_deref(), Some("novo"));
    }

    #[test]
    fn held_modifier_sends_nothing_and_keeps_words_on_clipboard() {
        let mut f = Fake::new();
        f.released = false;
        assert_eq!(deliver(&mut f, "x", false, None), Delivery::ModifierHeld);
        assert_eq!(f.log, ["set:x"]);
        assert_eq!(f.clip.as_deref(), Some("x"));
    }

    #[test]
    fn changed_window_sends_nothing_and_keeps_words() {
        let mut f = Fake::new();
        f.front = Some("notepad".into());
        assert_eq!(deliver(&mut f, "x", false, Some("chrome")), Delivery::WindowChanged);
        assert_eq!(f.log, ["set:x"]);
        assert_eq!(f.clip.as_deref(), Some("x"));
    }

    #[test]
    fn no_front_window_counts_as_changed() {
        let mut f = Fake::new();
        f.front = None;
        assert_eq!(deliver(&mut f, "x", false, Some("chrome")), Delivery::WindowChanged);
    }

    #[test]
    fn refused_keystroke_keeps_words_and_does_not_restore() {
        let mut f = Fake::new();
        f.send_ok = false;
        assert_eq!(deliver(&mut f, "x", false, None), Delivery::KeystrokeFailed);
        assert_eq!(f.clip.as_deref(), Some("x"));
    }

    #[test]
    fn clipboard_refusal_sends_nothing() {
        let mut f = Fake::new();
        f.set_ok = false;
        assert_eq!(deliver(&mut f, "x", false, None), Delivery::ClipboardFailed);
        assert!(f.log.is_empty());
    }
}
