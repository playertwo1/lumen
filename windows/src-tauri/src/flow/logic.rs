// The key logic of Flow dictation, with nothing from the OS in it. Port of
// FlowKeyLogic.swift.
//
// - Hold the key: Coucou listens. Release it: the words are pasted where you type.
// - Two quick taps: hands-free, until the next tap. With `one_tap` (a Flow
//   setting), one short press is enough.
// - Esc, or another key pressed while the key is held (a shortcut such as
//   Ctrl+C), cancels.
//
// Listening starts on the first press, so a word said right away is not lost; a
// press too short to be a hold waits a moment for the second tap (without
// `one_tap`), and is dropped if none comes.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Phase {
    Idle,
    Holding { since: f64 },
    TapWait { until: f64 },
    Locked,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    None,
    /// Open the microphone and show the pill.
    Start,
    /// Hands-free: keep listening after the key is released.
    Lock,
    /// Stop listening and paste what was said.
    Finish,
    /// Stop listening and paste nothing.
    Cancel,
    /// The last listen was dropped (too short) and a new one begins.
    Restart,
    /// A press after a lost release: the listen so far is pasted, and a new one begins.
    Renew,
}

/// A press shorter than this is a tap.
pub const HOLD_THRESHOLD: f64 = 0.30;
/// The second tap of a double tap comes within this, counted from the first release
/// (Windows' double-click time is 0.5 s from press to press).
pub const DOUBLE_TAP_WINDOW: f64 = 0.50;
/// Autorepeat sends a Down at least every 0.4 s (Windows' slowest rate) and its
/// first one within 1 s. A longer gap means the release was lost.
pub const STUCK_GAP: f64 = 1.5;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct KeyLogic {
    phase: Phase,
    pub one_tap: bool,
    /// The key is down, as far as its events say.
    held: bool,
    /// When its last Down came.
    last_down: f64,
}

impl Default for KeyLogic {
    fn default() -> Self {
        Self {
            phase: Phase::Idle,
            one_tap: false,
            held: false,
            last_down: 0.0,
        }
    }
}

impl KeyLogic {
    #[cfg(test)]
    pub fn phase(&self) -> Phase {
        self.phase
    }

    pub fn is_active(&self) -> bool {
        self.phase != Phase::Idle
    }

    pub fn is_holding(&self) -> bool {
        matches!(self.phase, Phase::Holding { .. })
    }

    pub fn is_locked(&self) -> bool {
        matches!(self.phase, Phase::Locked)
    }

    pub fn key_down(&mut self, t: f64) -> Action {
        // Down again while held: autorepeat, unless the gap says the release was lost.
        let repeat = self.held && t - self.last_down <= STUCK_GAP;
        self.held = true;
        self.last_down = t;
        match self.phase {
            Phase::Idle if repeat => Action::None, // still the key that just finished a listen
            Phase::Idle => {
                self.phase = Phase::Holding { since: t };
                Action::Start
            }
            Phase::Holding { .. } if repeat => Action::None, // key repeat
            Phase::Holding { .. } => {
                self.phase = Phase::Holding { since: t };
                Action::Renew
            }
            Phase::TapWait { until } => {
                if t <= until {
                    self.phase = Phase::Locked;
                    Action::Lock
                } else {
                    // The wait ran out unnoticed: start afresh.
                    self.phase = Phase::Holding { since: t };
                    Action::Restart
                }
            }
            // Held past the press that locked it: the repeats are not a second tap.
            Phase::Locked if repeat => Action::None,
            Phase::Locked => {
                self.phase = Phase::Idle;
                Action::Finish
            }
        }
    }

    /// Autorepeat while the shortcut stays down: keeps `last_down` fresh without
    /// ever starting a dictation from `Idle`.
    pub fn key_repeat(&mut self, t: f64) -> Action {
        if self.held {
            self.last_down = t;
        }
        Action::None
    }

    pub fn key_up(&mut self, t: f64) -> Action {
        self.held = false;
        let Phase::Holding { since } = self.phase else {
            return Action::None;
        };
        if t - since >= HOLD_THRESHOLD {
            self.phase = Phase::Idle;
            return Action::Finish;
        }
        if self.one_tap {
            self.phase = Phase::Locked;
            return Action::Lock;
        }
        self.phase = Phase::TapWait {
            until: t + DOUBLE_TAP_WINDOW,
        };
        Action::None
    }

    /// Another key while the key is held, or between the two taps: it was a
    /// shortcut, not dictation.
    pub fn other_key(&mut self) -> Action {
        match self.phase {
            Phase::Holding { .. } | Phase::TapWait { .. } => {
                self.phase = Phase::Idle;
                self.held = false;
                Action::Cancel
            }
            Phase::Idle | Phase::Locked => Action::None,
        }
    }

    pub fn escape(&mut self) -> Action {
        if self.phase == Phase::Idle {
            return Action::None;
        }
        self.phase = Phase::Idle;
        self.held = false;
        Action::Cancel
    }

    /// Called when the double-tap window may have run out.
    pub fn tick(&mut self, t: f64) -> Action {
        match self.phase {
            Phase::TapWait { until } if t > until => {
                self.phase = Phase::Idle;
                Action::Cancel
            }
            _ => Action::None,
        }
    }

    /// Hands-free straight away (the pill's microphone button).
    pub fn lock(&mut self) {
        self.phase = Phase::Locked;
    }

    /// The listen ended on its own (no microphone, nothing heard…).
    pub fn reset(&mut self) {
        self.phase = Phase::Idle;
        self.held = false;
    }
}

/// The key held to dictate: a modifier on its own (holding it does nothing in
/// any app), Ctrl + Win, or a shortcut of the user's own (`Custom`, the keys in
/// `Prefs::key_combo`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum FlowKey {
    #[default]
    RightCtrl,
    RightAlt,
    RightShift,
    LeftCtrlSuper,
    LeftCtrl,
    LeftAlt,
    LeftShift,
    Custom,
}

/// The most keys a shortcut of one's own may hold.
pub const MAX_COMBO: usize = 4;

impl FlowKey {
    /// The keys to hold together, by their KeyboardEvent.code name
    /// ("ControlRight", "AltLeft", "KeyF"…): the platforms map those to their
    /// own codes. A custom shortcut that can't be used falls back to Right Ctrl.
    pub fn codes(self, combo: &[String]) -> Vec<String> {
        let fixed: &[&str] = match self {
            FlowKey::RightCtrl => &["ControlRight"],
            FlowKey::RightAlt => &["AltRight"],
            FlowKey::RightShift => &["ShiftRight"],
            FlowKey::LeftCtrlSuper => &["ControlLeft", "MetaLeft"],
            FlowKey::LeftCtrl => &["ControlLeft"],
            FlowKey::LeftAlt => &["AltLeft"],
            FlowKey::LeftShift => &["ShiftLeft"],
            FlowKey::Custom => {
                let mut out: Vec<String> = Vec::new();
                for code in combo {
                    if known_code(code) && !out.contains(code) {
                        out.push(code.clone());
                    }
                }
                if out.is_empty() || out.len() > MAX_COMBO {
                    return vec!["ControlRight".into()];
                }
                return out;
            }
        };
        fixed.iter().map(|c| c.to_string()).collect()
    }

    /// How the key is written in the log (the pages write their own).
    pub fn label(self, combo: &[String]) -> String {
        match self {
            FlowKey::RightCtrl => "Right Ctrl".into(),
            FlowKey::RightAlt => "Right Alt".into(),
            FlowKey::RightShift => "Right Shift".into(),
            FlowKey::LeftCtrl => "Left Ctrl".into(),
            FlowKey::LeftAlt => "Left Alt".into(),
            FlowKey::LeftShift => "Left Shift".into(),
            FlowKey::LeftCtrlSuper => if cfg!(windows) {
                "Ctrl + Win"
            } else {
                "Ctrl + Super"
            }
            .into(),
            FlowKey::Custom => self.codes(combo).join(" + "),
        }
    }
}

/// The key names a shortcut may use: modifiers, letters, digits, F1–F24 and
/// a few others every keyboard has in the same place.
pub fn known_code(code: &str) -> bool {
    is_modifier_code(code)
        || code
            .strip_prefix("Key")
            .is_some_and(|c| c.len() == 1 && c.chars().all(|ch| ch.is_ascii_uppercase()))
        || code
            .strip_prefix("Digit")
            .is_some_and(|c| c.len() == 1 && c.chars().all(|ch| ch.is_ascii_digit()))
        || code
            .strip_prefix('F')
            .and_then(|n| n.parse::<u8>().ok())
            .is_some_and(|n| (1..=24).contains(&n))
        || matches!(
            code,
            "Space" | "Backquote" | "Insert" | "Pause" | "ScrollLock" | "CapsLock" | "ContextMenu"
        )
}

pub fn is_modifier_code(code: &str) -> bool {
    matches!(
        code,
        "ControlLeft"
            | "ControlRight"
            | "AltLeft"
            | "AltRight"
            | "ShiftLeft"
            | "ShiftRight"
            | "MetaLeft"
            | "MetaRight"
    )
}

/// What a key going down or up does to a shortcut held to dictate.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ComboEdge {
    /// Not one of its keys.
    Outside,
    /// One of its keys, and nothing changes for dictation.
    Part,
    /// The last of its keys went down: hold to dictate starts.
    Down,
    /// Its keys are all held and one repeats.
    Repeat,
    /// One of its keys came up while all were held: hold to dictate ends.
    Up,
}

/// The keys of a shortcut, which are down: the same on every platform, the
/// platform only says which member a key is.
#[derive(Debug, Clone, Default)]
pub struct Combo {
    held: Vec<bool>,
}

impl Combo {
    pub fn new(len: usize) -> Self {
        Self {
            held: vec![false; len],
        }
    }

    /// Every key is down (Windows reads it to keep a shortcut's own letter).
    #[cfg_attr(not(windows), allow(dead_code))]
    pub fn all_held(&self) -> bool {
        !self.held.is_empty() && self.held.iter().all(|&h| h)
    }

    /// Reconciles cached key state against actual OS key state before applying
    /// a press event, clearing any member whose release was lost.
    #[cfg_attr(not(windows), allow(dead_code))]
    pub fn reconcile(&mut self, mut is_down: impl FnMut(usize) -> bool) {
        for (i, held) in self.held.iter_mut().enumerate() {
            if *held && !is_down(i) {
                *held = false;
            }
        }
    }

    /// Member `i` went down (`down`) or up.
    pub fn key(&mut self, i: usize, down: bool) -> ComboEdge {
        if i >= self.held.len() {
            return ComboEdge::Outside;
        }
        let was_all = self.held.iter().all(|&h| h);
        let was = std::mem::replace(&mut self.held[i], down);
        let now_all = self.held.iter().all(|&h| h);
        match (was_all, now_all) {
            (false, true) => ComboEdge::Down,
            (true, false) => ComboEdge::Up,
            (true, true) if down && was => ComboEdge::Repeat,
            _ => ComboEdge::Part,
        }
    }
}

// ── Cancel key ────────────────────────────────────────────────────────────────

/// The cancel key every profile had before it became a choice.
pub const DEFAULT_CANCEL_KEY: &str = "Escape";

/// Keys that may cancel a dictation: Esc, or a key with no character of its own,
/// so that typing (and AltGr + letter) is never taken for a cancel.
pub fn cancel_code_allowed(code: &str) -> bool {
    code == "Escape"
        || matches!(code, "Pause" | "ScrollLock" | "ContextMenu")
        || code
            .strip_prefix('F')
            .and_then(|n| n.parse::<u8>().ok())
            .is_some_and(|n| (1..=24).contains(&n))
}

/// Why a cancel key was refused (the text is what the settings show).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CancelKeyError {
    NotAllowed,
    SameAsDictation,
    OwnShortcut(String),
}

impl CancelKeyError {
    pub fn message(&self) -> String {
        match self {
            CancelKeyError::NotAllowed => "Essa tecla não pode cancelar: escolha Esc, Pause, Scroll Lock, Menu ou uma tecla F.".into(),
            CancelKeyError::SameAsDictation => "Essa tecla já é usada no atalho do ditado: escolha outra para cancelar.".into(),
            CancelKeyError::OwnShortcut(name) => format!("Essa tecla já é usada por outro atalho do Lúmen ({name}): escolha outra para cancelar."),
        }
    }
}

/// Checks a cancel key against the dictation shortcut (`dictation`, its codes)
/// and the Lúmen shortcuts that hold keys of their own (`own`: name, codes).
pub fn validate_cancel_key(
    code: &str,
    dictation: &[String],
    own: &[(&str, Vec<String>)],
) -> Result<(), CancelKeyError> {
    if !cancel_code_allowed(code) {
        return Err(CancelKeyError::NotAllowed);
    }
    if dictation.iter().any(|c| c == code) {
        return Err(CancelKeyError::SameAsDictation);
    }
    if let Some((name, _)) = own
        .iter()
        .find(|(_, codes)| codes.iter().any(|c| c.as_str() == code))
    {
        return Err(CancelKeyError::OwnShortcut((*name).to_string()));
    }
    Ok(())
}

/// The cancel key to use: the saved one if it is still valid, Esc otherwise
/// (an old or hand-edited profile never ends up with no way to cancel).
pub fn effective_cancel_key(
    saved: &str,
    dictation: &[String],
    own: &[(&str, Vec<String>)],
) -> String {
    if validate_cancel_key(saved, dictation, own).is_ok() {
        saved.to_string()
    } else {
        DEFAULT_CANCEL_KEY.to_string()
    }
}

/// Whether the cancel key, pressed now, cancels. Esc keeps cancelling whatever
/// is held (as it always did). Any other key does not while Ctrl, Alt (AltGr
/// included) or Win is held, unless that modifier is part of the dictation
/// shortcut being held: Alt+Tab, AltGr+key and system shortcuts stay theirs.
pub fn cancel_should_fire(cancel_code: &str, foreign_modifier_held: bool) -> bool {
    cancel_code == DEFAULT_CANCEL_KEY || !foreign_modifier_held
}

/// Which dictations in flight still count. A cancel invalidates every token
/// taken before it, so a slow transcription that finishes afterwards finds its
/// token stale and delivers nothing.
#[derive(Debug, Default)]
pub struct CancelEpoch {
    epoch: std::sync::atomic::AtomicU64,
    notify: tokio::sync::Notify,
}

impl CancelEpoch {
    /// The token of a dictation that starts being written out now.
    pub fn token(&self) -> u64 {
        self.epoch.load(std::sync::atomic::Ordering::SeqCst)
    }
    pub fn cancel_all(&self) {
        self.epoch.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        self.notify.notify_waiters();
    }
    pub fn is_live(&self, token: u64) -> bool {
        self.token() == token
    }
    /// Resolves as soon as `token` is no longer live.
    pub async fn cancelled(&self, token: u64) {
        loop {
            let notified = self.notify.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            if !self.is_live(token) {
                return;
            }
            notified.await;
        }
    }
}

/// Whether a Ctrl, Alt (AltGr included), Shift or Win modifier outside
/// `watched_vks` is currently held. On PT-BR ABNT2 keyboards, Right Alt
/// (AltGr, `0xA5`) emits a paired Left Ctrl (`0xA2`), so `0xA2` is not treated
/// as a foreign modifier when `0xA5` is part of the watched shortcut.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn is_foreign_modifier_held(watched_vks: &[u32], is_down: impl Fn(u32) -> bool) -> bool {
    const VK_LSHIFT: u32 = 0xA0;
    const VK_RSHIFT: u32 = 0xA1;
    const VK_LCONTROL: u32 = 0xA2;
    const VK_RCONTROL: u32 = 0xA3;
    const VK_LMENU: u32 = 0xA4;
    const VK_RMENU: u32 = 0xA5;
    const VK_LWIN: u32 = 0x5B;
    const VK_RWIN: u32 = 0x5C;

    let watches_altgr = watched_vks.contains(&VK_RMENU);
    [
        VK_LSHIFT,
        VK_RSHIFT,
        VK_LCONTROL,
        VK_RCONTROL,
        VK_LMENU,
        VK_RMENU,
        VK_LWIN,
        VK_RWIN,
    ]
    .iter()
    .any(|&vk| {
        if watched_vks.contains(&vk) || (watches_altgr && vk == VK_LCONTROL) {
            return false;
        }
        is_down(vk)
    })
}

/// Whether a non-watched key press (`vk`) should emit `KeyEvent::Other` to
/// cancel an active hold or tap-wait. Returns `false` only for the paired Left
/// Ctrl (`0xA2`) emitted alongside Right Alt / AltGr (`0xA5`) on ABNT2 and
/// similar layouts when `0xA5` is in `watched_vks`.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn should_cancel_on_other_key(watched_vks: &[u32], vk: u32) -> bool {
    const VK_LCONTROL: u32 = 0xA2;
    const VK_RMENU: u32 = 0xA5;

    !(vk == VK_LCONTROL && watched_vks.contains(&VK_RMENU))
}

/// Keys that, pressed and let go alone, open a menu: the left Alt (the app's
/// menu bar), the Windows keys (Start), and the right Alt when the active
/// keyboard layout does not use AltGr.
pub fn is_menu_key(vk: u32, layout_has_altgr: bool) -> bool {
    match vk {
        0xA4 | 0x5B | 0x5C => true,
        0xA5 => !layout_has_altgr,
        _ => false,
    }
}

/// When the "mask" key (an unused key that stops a lone Alt or Win from
/// opening a menu) goes in, relative to the shortcut's edges.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MaskStep {
    /// Nothing to mask.
    None,
    /// After the key went down and reached the app (never before it: a mask
    /// ahead of the Alt would not sit between its down and its up).
    AfterDown,
}

/// `masks`: the shortcut holds Alt or Win. `vk`: the key of this event.
/// Real hardware key-ups are never swallowed or delayed.
pub fn mask_step(edge: ComboEdge, masks: bool, _vk: u32) -> MaskStep {
    match edge {
        ComboEdge::Down if masks => MaskStep::AfterDown,
        _ => MaskStep::None,
    }
}

/// Frequency bands for the pill's dots: low notes on the left, high on the right.
pub mod bands {
    pub const COUNT: usize = 9;
    pub const LOW_HZ: f64 = 90.0;
    pub const HIGH_HZ: f64 = 7000.0;

    /// The `count + 1` band edges in Hz, spaced evenly on a log scale.
    pub fn edges(count: usize) -> Vec<f64> {
        (0..=count)
            .map(|i| LOW_HZ * (HIGH_HZ / LOW_HZ).powf(i as f64 / count as f64))
            .collect()
    }

    /// The FFT bins [from, to) of each band, for `fft_size` samples at `sample_rate`.
    /// Each band has at least one bin.
    pub fn bin_ranges(fft_size: usize, sample_rate: f64, count: usize) -> Vec<(usize, usize)> {
        let bin_hz = sample_rate / fft_size as f64;
        let max_bin = fft_size / 2;
        let e = edges(count);
        let mut out = Vec::with_capacity(count);
        let mut last = 1;
        for i in 0..count {
            let from = last.max((e[i] / bin_hz).floor() as usize);
            let to = max_bin.min((from + 1).max((e[i + 1] / bin_hz).ceil() as usize));
            out.push((from, to));
            last = to;
        }
        out
    }

    /// A band's power in dB → 0…1 for the dot's height: silence stays low, a
    /// normal voice fills it.
    pub fn level(db: f64) -> f64 {
        let (floor, ceiling) = (-78.0, -30.0);
        ((db - floor) / (ceiling - floor)).clamp(0.0, 1.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_keys_of_each_choice() {
        assert_eq!(FlowKey::RightCtrl.codes(&[]), ["ControlRight"]);
        assert_eq!(
            FlowKey::LeftCtrlSuper.codes(&[]),
            ["ControlLeft", "MetaLeft"]
        );
        assert_eq!(FlowKey::LeftAlt.codes(&[]), ["AltLeft"]);
        let combo: Vec<String> = ["AltLeft", "ShiftLeft", "KeyF"].map(String::from).to_vec();
        assert_eq!(FlowKey::Custom.codes(&combo), combo);
        assert_eq!(FlowKey::Custom.label(&combo), "AltLeft + ShiftLeft + KeyF");
        // Nothing usable, unknown names, doubles, too many: Right Ctrl, or what is left.
        assert_eq!(FlowKey::Custom.codes(&[]), ["ControlRight"]);
        assert_eq!(
            FlowKey::Custom.codes(&["Hyper".into(), "KeyF".into(), "KeyF".into()]),
            ["KeyF"]
        );
        let five: Vec<String> = ["ControlLeft", "AltLeft", "ShiftLeft", "MetaLeft", "KeyF"]
            .map(String::from)
            .to_vec();
        assert_eq!(FlowKey::Custom.codes(&five), ["ControlRight"]);
        // The other keys' names, written to the prefs, are kept as they come.
        assert_eq!(
            serde_json::to_string(&FlowKey::LeftShift).unwrap(),
            "\"left_shift\""
        );
        assert_eq!(
            serde_json::from_str::<FlowKey>("\"custom\"").unwrap(),
            FlowKey::Custom
        );
    }

    #[test]
    fn a_shortcut_starts_when_its_last_key_goes_down_and_ends_with_the_first_up() {
        let mut c = Combo::new(3); // Alt, Shift, F
        assert_eq!(c.key(0, true), ComboEdge::Part);
        assert_eq!(c.key(1, true), ComboEdge::Part);
        assert_eq!(c.key(2, true), ComboEdge::Down);
        assert_eq!(c.key(2, true), ComboEdge::Repeat);
        assert!(c.all_held());
        assert_eq!(c.key(1, false), ComboEdge::Up);
        assert_eq!(c.key(2, false), ComboEdge::Part);
        assert_eq!(c.key(0, false), ComboEdge::Part);
        assert_eq!(c.key(7, true), ComboEdge::Outside);
        // Any order.
        assert_eq!(c.key(2, true), ComboEdge::Part);
        assert_eq!(c.key(0, true), ComboEdge::Part);
        assert_eq!(c.key(1, true), ComboEdge::Down);
        assert_eq!(c.key(0, false), ComboEdge::Up);
        assert!(!c.all_held());
        // One key on its own.
        let mut one = Combo::new(1);
        assert_eq!(one.key(0, true), ComboEdge::Down);
        assert_eq!(one.key(0, true), ComboEdge::Repeat);
        assert_eq!(one.key(0, false), ComboEdge::Up);
    }

    #[test]
    fn a_left_alt_is_masked_after_its_down_and_never_swallowed_on_up() {
        let left_alt = 0xA4;
        let right_alt = 0xA5;
        assert_eq!(
            mask_step(ComboEdge::Down, true, left_alt),
            MaskStep::AfterDown
        );
        // Hardware key-up always passes through without BeforeUp swallowing.
        assert_eq!(mask_step(ComboEdge::Up, true, left_alt), MaskStep::None);
        assert_eq!(mask_step(ComboEdge::Repeat, true, left_alt), MaskStep::None);
        // Win keys too: masked on down, never swallowed on up.
        assert_eq!(mask_step(ComboEdge::Down, true, 0x5B), MaskStep::AfterDown);
        assert_eq!(mask_step(ComboEdge::Up, true, 0x5B), MaskStep::None);
        assert!(is_menu_key(left_alt, false));
        assert!(is_menu_key(left_alt, true));
        assert!(is_menu_key(0x5B, false));
        assert!(is_menu_key(0x5B, true));
        assert!(is_menu_key(0x5C, false));
        assert!(is_menu_key(0x5C, true));
        // Right Alt is a menu key on non-AltGr layouts (e.g. US), but not on AltGr layouts (e.g. ABNT2).
        assert!(is_menu_key(right_alt, false));
        assert!(!is_menu_key(right_alt, true));
        // Non-menu keys are never masked regardless of layout.
        assert!(!is_menu_key(0xA2, false));
        assert!(!is_menu_key(0xA2, true));
        assert!(!is_menu_key(0xA3, false));
        assert!(!is_menu_key(0x70, false));
        assert_eq!(
            mask_step(ComboEdge::Down, is_menu_key(right_alt, false), right_alt),
            MaskStep::AfterDown
        );
        assert_eq!(
            mask_step(ComboEdge::Up, is_menu_key(right_alt, false), right_alt),
            MaskStep::None
        );
        let masks = is_menu_key(right_alt, true);
        assert_eq!(mask_step(ComboEdge::Down, masks, right_alt), MaskStep::None);
        assert_eq!(mask_step(ComboEdge::Up, masks, right_alt), MaskStep::None);
        assert_eq!(mask_step(ComboEdge::Down, masks, 0x70), MaskStep::None);
        assert_eq!(mask_step(ComboEdge::Up, masks, 0x70), MaskStep::None);
        assert_eq!(mask_step(ComboEdge::Up, true, 0x46), MaskStep::None);
        assert_eq!(mask_step(ComboEdge::Part, true, left_alt), MaskStep::None);
    }

    #[test]
    fn altgr_paired_left_ctrl_is_not_treated_as_foreign_modifier() {
        let vk_lshift = 0xA0;
        let vk_rshift = 0xA1;
        let vk_lcontrol = 0xA2;
        let vk_rcontrol = 0xA3;
        let vk_lmenu = 0xA4;
        let vk_rmenu = 0xA5;
        let vk_lwin = 0x5B;

        // Watching Right Alt (AltGr): both VK_RMENU and paired VK_LCONTROL are held.
        assert!(!is_foreign_modifier_held(&[vk_rmenu], |vk| {
            vk == vk_rmenu || vk == vk_lcontrol
        }));
        // Custom cancel key (e.g. F8) fires while AltGr + paired VK_LCONTROL are down.
        let foreign =
            is_foreign_modifier_held(&[vk_rmenu], |vk| vk == vk_rmenu || vk == vk_lcontrol);
        assert!(cancel_should_fire("F8", foreign));

        // Another real foreign modifier (e.g. Left Win, Left Shift, Right Shift) still blocks.
        assert!(is_foreign_modifier_held(&[vk_rmenu], |vk| {
            vk == vk_rmenu || vk == vk_lcontrol || vk == vk_lwin
        }));
        assert!(is_foreign_modifier_held(&[vk_rmenu], |vk| {
            vk == vk_rmenu || vk == vk_lcontrol || vk == vk_lshift
        }));
        assert!(is_foreign_modifier_held(&[vk_rmenu], |vk| {
            vk == vk_rmenu || vk == vk_lcontrol || vk == vk_rshift
        }));

        // Watching Left Alt: VK_LCONTROL, VK_LSHIFT, and VK_RSHIFT are all foreign.
        assert!(is_foreign_modifier_held(&[vk_lmenu], |vk| {
            vk == vk_lmenu || vk == vk_lcontrol
        }));
        assert!(is_foreign_modifier_held(&[vk_lmenu], |vk| {
            vk == vk_lmenu || vk == vk_lshift
        }));
        assert!(is_foreign_modifier_held(&[vk_lmenu], |vk| {
            vk == vk_lmenu || vk == vk_rshift
        }));

        // Watching a combo that includes Left Shift does not treat Left Shift as foreign,
        // but still treats Right Shift as foreign.
        assert!(!is_foreign_modifier_held(&[vk_lmenu, vk_lshift], |vk| {
            vk == vk_lmenu || vk == vk_lshift
        }));
        assert!(is_foreign_modifier_held(&[vk_lmenu, vk_lshift], |vk| {
            vk == vk_lmenu || vk == vk_lshift || vk == vk_rshift
        }));
        // Watching Right Shift does not treat Right Shift as foreign, but treats Left Shift as foreign.
        assert!(!is_foreign_modifier_held(&[vk_rshift], |vk| {
            vk == vk_rshift
        }));
        assert!(is_foreign_modifier_held(&[vk_rshift], |vk| {
            vk == vk_rshift || vk == vk_lshift
        }));

        // should_cancel_on_other_key: only exempts VK_LCONTROL when VK_RMENU is watched.
        assert!(!should_cancel_on_other_key(&[vk_rmenu], vk_lcontrol));
        assert!(should_cancel_on_other_key(&[vk_rmenu], vk_lshift));
        assert!(should_cancel_on_other_key(&[vk_rmenu], vk_rshift));
        assert!(should_cancel_on_other_key(&[vk_rmenu], vk_rcontrol));
        assert!(should_cancel_on_other_key(&[vk_rmenu], vk_lwin));
        assert!(should_cancel_on_other_key(&[vk_rmenu], 0x56)); // 'V'

        // When watching Left Alt (not AltGr), VK_LCONTROL and Shift cancel holds.
        assert!(should_cancel_on_other_key(&[vk_lmenu], vk_lcontrol));
        assert!(should_cancel_on_other_key(&[vk_lmenu], vk_lshift));
        assert!(should_cancel_on_other_key(&[vk_lmenu], vk_rshift));
        assert!(should_cancel_on_other_key(&[vk_lmenu], 0x56));
    }

    #[test]
    fn cancel_or_reset_clears_held_so_next_press_starts_immediately() {
        // Cancel via other_key without a key_up, then press again within STUCK_GAP (1.5s).
        let mut k = KeyLogic::default();
        assert_eq!(k.key_down(0.0), Action::Start);
        assert_eq!(k.other_key(), Action::Cancel);
        assert_eq!(k.key_down(0.5), Action::Start);

        // Cancel via escape without a key_up, then press again within STUCK_GAP.
        assert_eq!(k.escape(), Action::Cancel);
        assert_eq!(k.key_down(1.0), Action::Start);

        // Reset without a key_up, then press again within STUCK_GAP.
        k.reset();
        assert_eq!(k.key_down(1.4), Action::Start);
    }

    #[test]
    fn combo_reconcile_recovers_from_lost_key_release() {
        // Single-key shortcut: lost release is reconciled to a fresh Down, not Repeat.
        let mut single = Combo::new(1);
        assert_eq!(single.key(0, true), ComboEdge::Down);
        // Real autorepeat while key is still physically down stays Repeat.
        single.reconcile(|_| true);
        assert_eq!(single.key(0, true), ComboEdge::Repeat);
        // Lost release: OS reports key is physically up before new press.
        single.reconcile(|_| false);
        assert_eq!(single.key(0, true), ComboEdge::Down);

        // Multi-key shortcut (e.g. Ctrl+Alt): lost release of Ctrl prevents Alt alone from triggering Down.
        let mut pair = Combo::new(2);
        assert_eq!(pair.key(0, true), ComboEdge::Part); // Ctrl down
                                                        // Ctrl up was lost; OS reports Ctrl is up when Alt goes down.
        pair.reconcile(|i| match i {
            0 => false,
            _ => false,
        });
        assert_eq!(pair.key(1, true), ComboEdge::Part);
        assert!(!pair.all_held());
    }

    #[test]
    fn hold_then_release_pastes() {
        let mut k = KeyLogic::default();
        assert_eq!(k.key_down(0.0), Action::Start);
        assert_eq!(k.key_down(0.1), Action::None); // key repeat
        assert_eq!(k.key_up(1.2), Action::Finish);
        assert!(!k.is_active());
    }

    #[test]
    fn two_quick_taps_go_hands_free_and_a_third_pastes() {
        let mut k = KeyLogic::default();
        assert_eq!(k.key_down(0.0), Action::Start);
        assert_eq!(k.key_up(0.1), Action::None);
        assert_eq!(k.key_down(0.3), Action::Lock);
        assert_eq!(k.key_up(0.35), Action::None);
        assert_eq!(k.phase(), Phase::Locked);
        assert_eq!(k.key_down(5.0), Action::Finish);
    }

    #[test]
    fn a_lone_tap_is_dropped_once_the_window_runs_out() {
        let mut k = KeyLogic::default();
        k.key_down(0.0);
        k.key_up(0.1);
        assert_eq!(k.tick(0.3), Action::None);
        assert_eq!(k.tick(0.6), Action::None); // the window ends at 0.1 + 0.5
        assert_eq!(k.tick(0.65), Action::Cancel);
        assert!(!k.is_active());
        // A press after an unnoticed timeout starts afresh.
        let mut k = KeyLogic::default();
        k.key_down(0.0);
        k.key_up(0.1);
        assert_eq!(k.key_down(2.0), Action::Restart);
    }

    #[test]
    fn with_one_tap_a_short_press_goes_hands_free() {
        let mut k = KeyLogic {
            one_tap: true,
            ..Default::default()
        };
        assert_eq!(k.key_down(0.0), Action::Start);
        assert_eq!(k.key_up(0.1), Action::Lock);
        assert_eq!(k.phase(), Phase::Locked);
        assert_eq!(k.key_down(5.0), Action::Finish);
        assert_eq!(k.key_up(5.1), Action::None);
        assert!(!k.is_active());
        // A hold stays push-to-talk.
        assert_eq!(k.key_down(6.0), Action::Start);
        assert_eq!(k.key_up(7.0), Action::Finish);
        // A shortcut while the key is held still cancels.
        k.key_down(8.0);
        assert_eq!(k.other_key(), Action::Cancel);
        assert!(!k.is_active());
    }

    #[test]
    fn a_shortcut_or_esc_cancels() {
        let mut k = KeyLogic::default();
        k.key_down(0.0);
        assert_eq!(k.other_key(), Action::Cancel);
        let mut k = KeyLogic::default();
        k.lock();
        assert_eq!(k.other_key(), Action::None); // typing while hands-free is fine
        assert_eq!(k.escape(), Action::Cancel);
        assert_eq!(k.escape(), Action::None);
    }

    #[test]
    fn a_lost_release_does_not_hold_the_next_press() {
        let mut k = KeyLogic::default();
        assert_eq!(k.key_down(0.0), Action::Start);
        // The Up never came. The next press, seconds later, pastes the listen so far and starts again.
        assert_eq!(k.key_down(4.0), Action::Renew);
        assert_eq!(k.key_up(4.5), Action::Finish);
        assert!(!k.is_active());
    }

    #[test]
    fn autorepeat_while_held_is_not_a_new_press() {
        let mut k = KeyLogic::default();
        assert_eq!(k.key_down(0.0), Action::Start);
        // The first repeat after 0.5 s, then one every 0.4 s, the slowest rate.
        for i in 0..30 {
            assert_eq!(k.key_down(0.5 + i as f64 * 0.4), Action::None);
        }
        assert_eq!(k.key_up(13.0), Action::Finish);
        assert!(!k.is_active());
    }

    #[test]
    fn alt_tab_cancels_and_the_release_after_it_does_nothing() {
        let mut k = KeyLogic::default();
        assert_eq!(k.key_down(0.0), Action::Start); // Alt
        assert_eq!(k.other_key(), Action::Cancel); // Tab
        assert_eq!(k.key_up(0.2), Action::None); // Alt let go
        assert!(!k.is_active());
        // A new press after that starts a new dictation, not a Renew.
        assert_eq!(k.key_down(1.0), Action::Start);
    }

    #[test]
    fn a_second_tap_within_half_a_second_of_the_first_release_locks() {
        let mut k = KeyLogic::default();
        k.key_down(0.0);
        k.key_up(0.1);
        // 0.45 s after the first release: inside the window.
        assert_eq!(k.key_down(0.55), Action::Lock);
        k.key_up(0.6);
        assert_eq!(k.phase(), Phase::Locked);
        // Outside it: the first tap was not a double tap, and the press starts a listen.
        let mut k = KeyLogic::default();
        k.key_down(0.0);
        k.key_up(0.1);
        assert_eq!(k.key_down(0.7), Action::Restart);
    }

    #[test]
    fn a_held_second_tap_does_not_finish_at_its_first_repeat() {
        let mut k = KeyLogic::default();
        k.key_down(0.0);
        k.key_up(0.1);
        assert_eq!(k.key_down(0.25), Action::Lock);
        // The second press stays down: Windows repeats it after its delay.
        for t in [0.8, 1.2, 1.6, 2.0] {
            assert_eq!(k.key_down(t), Action::None);
        }
        assert_eq!(k.key_up(2.1), Action::None);
        assert!(k.is_active());
        // The next tap finishes; the key let go afterwards starts nothing.
        assert_eq!(k.key_down(3.0), Action::Finish);
        assert_eq!(k.key_up(3.1), Action::None);
        assert!(!k.is_active());
    }

    #[test]
    fn a_finishing_press_held_down_does_not_start_again() {
        let mut k = KeyLogic::default();
        k.key_down(0.0);
        k.key_up(0.1);
        k.key_down(0.25); // hands-free
        k.key_up(0.3);
        assert_eq!(k.key_down(3.0), Action::Finish);
        // Still held, repeating: no new dictation.
        assert_eq!(k.key_down(3.4), Action::None);
        assert_eq!(k.key_down(3.8), Action::None);
        assert!(!k.is_active());
        assert_eq!(k.key_up(4.0), Action::None);
        // A fresh press does start one.
        assert_eq!(k.key_down(5.0), Action::Start);
    }

    #[test]
    fn with_one_tap_the_next_tap_pastes_hands_free() {
        let mut k = KeyLogic {
            one_tap: true,
            ..Default::default()
        };
        assert_eq!(k.key_down(0.0), Action::Start);
        assert_eq!(k.key_up(0.1), Action::Lock);
        assert_eq!(k.key_down(4.0), Action::Finish);
        assert_eq!(k.key_up(4.1), Action::None);
        assert!(!k.is_active());
    }

    #[test]
    fn the_cancel_key_is_esc_unless_a_valid_other_one_was_chosen() {
        let alt: Vec<String> = vec!["AltLeft".into()];
        assert_eq!(effective_cancel_key("Escape", &alt, &[]), "Escape");
        assert_eq!(effective_cancel_key("F8", &alt, &[]), "F8");
        // Hand-edited or conflicting: back to Esc.
        assert_eq!(effective_cancel_key("KeyA", &alt, &[]), "Escape");
        assert_eq!(effective_cancel_key("", &alt, &[]), "Escape");
        let f8: Vec<String> = vec!["F8".into()];
        assert_eq!(effective_cancel_key("F8", &f8, &[]), "Escape");
    }

    #[test]
    fn a_cancel_key_that_clashes_is_refused_with_a_message() {
        let combo: Vec<String> = vec!["AltLeft".into(), "F9".into()];
        assert_eq!(
            validate_cancel_key("F9", &combo, &[]),
            Err(CancelKeyError::SameAsDictation)
        );
        assert!(CancelKeyError::SameAsDictation
            .message()
            .contains("atalho do ditado"));
        let own: [(&str, Vec<String>); 1] = [("agente", vec!["F5".to_string()])];
        assert_eq!(
            validate_cancel_key("F5", &combo, &own),
            Err(CancelKeyError::OwnShortcut("agente".into()))
        );
        assert!(validate_cancel_key("F5", &combo, &own)
            .unwrap_err()
            .message()
            .contains("agente"));
        // Letters and modifiers type or shift: not allowed.
        assert_eq!(
            validate_cancel_key("KeyQ", &combo, &[]),
            Err(CancelKeyError::NotAllowed)
        );
        assert_eq!(
            validate_cancel_key("AltRight", &combo, &[]),
            Err(CancelKeyError::NotAllowed)
        );
        assert_eq!(
            validate_cancel_key("Tab", &combo, &[]),
            Err(CancelKeyError::NotAllowed)
        );
        assert_eq!(validate_cancel_key("F10", &combo, &[]), Ok(()));
        assert_eq!(validate_cancel_key("Escape", &combo, &[]), Ok(()));
    }

    #[test]
    fn a_custom_cancel_key_leaves_system_shortcuts_alone() {
        // Esc: as before. Another key: not with Ctrl/Alt/AltGr/Win held.
        assert!(cancel_should_fire("Escape", true));
        assert!(cancel_should_fire("F8", false));
        assert!(!cancel_should_fire("F8", true));
    }

    #[test]
    fn a_cancel_makes_a_late_transcription_stale() {
        let epoch = CancelEpoch::default();
        let first = epoch.token();
        assert!(epoch.is_live(first));
        epoch.cancel_all(); // the user cancels while the model is still writing
        assert!(!epoch.is_live(first)); // its late result is dropped
        let second = epoch.token(); // a new dictation after the cancel is fine
        assert!(epoch.is_live(second));
    }

    #[test]
    fn cancel_epoch_wakes_waiters_immediately() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .build()
            .unwrap();
        rt.block_on(async {
            let epoch = std::sync::Arc::new(CancelEpoch::default());
            let already_stale = epoch.token();
            epoch.cancel_all();
            tokio::time::timeout(
                std::time::Duration::from_millis(50),
                epoch.cancelled(already_stale),
            )
            .await
            .expect("already-cancelled token resolves immediately");

            let live = epoch.token();
            let trigger = std::sync::Arc::clone(&epoch);
            let waiter = tokio::spawn(async move {
                epoch.cancelled(live).await;
            });
            tokio::task::yield_now().await;
            trigger.cancel_all();
            tokio::time::timeout(std::time::Duration::from_millis(200), waiter)
                .await
                .expect("waiter wakes promptly on cancel_all")
                .unwrap();
        });
    }

    #[test]
    fn a_cancel_while_listening_still_works_with_the_state_machine() {
        let mut k = KeyLogic::default();
        k.key_down(0.0);
        assert_eq!(k.key_up(1.0), Action::Finish);
        assert_eq!(k.escape(), Action::None); // nothing listening: nothing to cancel here
        k.lock();
        assert_eq!(k.escape(), Action::Cancel);
        assert!(!k.is_active());
    }

    #[test]
    fn bands_cover_the_voice_from_low_to_high() {
        let e = bands::edges(9);
        assert_eq!(e.len(), 10);
        assert!((e[0] - 90.0).abs() < 1e-9 && (e[9] - 7000.0).abs() < 1e-6);
        let r = bands::bin_ranges(512, 16000.0, 9);
        assert_eq!(r.len(), 9);
        for (i, (from, to)) in r.iter().enumerate() {
            assert!(to > from, "band {i} is empty");
            if i > 0 {
                assert_eq!(*from, r[i - 1].1);
            }
        }
        assert_eq!(bands::level(-100.0), 0.0);
        assert_eq!(bands::level(0.0), 1.0);
    }
}
