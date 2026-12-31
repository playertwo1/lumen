// Flow dictation: hold a key anywhere, speak, let go, and the words are pasted
// where you type. Port of FlowDictation.swift for Windows and Linux.
//
// One thread owns the dictation: the key's events come in from the OS listener
// (os_windows.rs / os_linux.rs) and the pill's buttons, KeyLogic turns them
// into start / lock / finish / cancel, the microphone is opened on the first
// press, and when you let go the words go to Whisper on this computer, then
// through the dictionary, the snippets and (if turned on) Claude's clean-up,
// and are pasted. The thread sleeps on its channel while nothing happens.

pub mod agente;
pub mod cleanup;
pub mod hush;
mod live_preview;
pub mod logic;
pub mod paste;
pub mod pill;
pub mod store;
pub mod telemetry;
pub mod text;
pub mod transfer;

#[path = "os_windows.rs"]
pub mod os;

use crate::sync_ext::LockExt;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::i18n::t;
use crate::speech::{self, audio, DictationProfile};
use logic::{Action, KeyLogic};
use store::{AppStyle, Entry, Prefs, Store, Words};
use text::Snippet;

/// What reaches the dictation thread.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeyEvent {
    Down,
    Repeat,
    Up,
    /// Another key while the dictation key is held: a shortcut.
    Other,
    Escape,
    /// The pill's microphone: hands-free straight away.
    HandsFree,
    /// The pill's ✓: paste now.
    Finish,
    /// The pill's ✕.
    Cancel,
    Quit,
}

struct MicTest {
    stop: Arc<AtomicBool>,
    stop_capture: Option<Box<dyn FnOnce() + Send>>,
    thread: Option<std::thread::JoinHandle<()>>,
}

impl MicTest {
    fn new(
        stop: Arc<AtomicBool>,
        mut capture: audio::Capture,
        thread: Option<std::thread::JoinHandle<()>>,
    ) -> Self {
        Self {
            stop,
            stop_capture: Some(Box::new(move || capture.stop())),
            thread,
        }
    }

    fn shutdown(mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(stop_capture) = self.stop_capture.take() {
            stop_capture();
        }
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

/// Ephemeral RAM-only buffer holding the most recent failed dictation take for local retry.
/// Never written to disk and never logged.
#[derive(Clone)]
pub(crate) struct LastFailedTake {
    pub samples: Vec<f32>,
    pub seconds: f64,
    pub preview: Option<pill::LivePreview>,
    pub front: Option<(String, String)>,
    pub window: Option<u64>,
    pub selected_text: Option<String>,
}

/// Owner of an active voice-capture microphone session.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum CaptureOwner {
    Dictation,
    Agent,
}

impl CaptureOwner {
    /// Only Flow dictation releases pill keyboard focus when starting a session.
    pub(crate) fn should_release_pill_focus(self) -> bool {
        self == Self::Dictation
    }

    /// Only Flow dictation clears the RAM-buffered failed take on a new capture.
    pub(crate) fn should_clear_last_failed(self) -> bool {
        self == Self::Dictation
    }
}

#[derive(Debug, Default)]
struct ArbiterState {
    active: Option<(CaptureOwner, u64)>,
    next_id: u64,
}

/// Coordinates exclusive voice-capture sessions between Flow dictation and the
/// Right Shift voice agent without holding its lock across I/O or UI events.
#[derive(Debug, Default)]
pub(crate) struct CaptureArbiter {
    state: Mutex<ArbiterState>,
}

/// Exclusive RAII lease token for a voice-capture session.
/// Releases the arbiter slot and clears `listening` on drop only if this token
/// still owns the active lease.
pub(crate) struct CaptureLease {
    arbiter: Arc<CaptureArbiter>,
    owner: CaptureOwner,
    id: u64,
    listening: Arc<AtomicBool>,
    released: bool,
}

impl CaptureArbiter {
    pub(crate) fn new() -> Self {
        Self::default()
    }

    pub(crate) fn try_acquire(
        self: &Arc<Self>,
        owner: CaptureOwner,
        pending: &AtomicUsize,
        pill_focused: bool,
        listening: Arc<AtomicBool>,
    ) -> Option<CaptureLease> {
        let mut state = self.state.lock_or_recover();
        if Self::refusal(state.active, owner, pending, pill_focused).is_some() {
            return None;
        }
        let id = state.next_id;
        state.next_id = state.next_id.wrapping_add(1);
        state.active = Some((owner, id));
        Some(CaptureLease {
            arbiter: Arc::clone(self),
            owner,
            id,
            listening,
            released: false,
        })
    }

    /// Why a capture would be refused now, in words for the log; `None` when it would start.
    /// The single rule `try_acquire` follows, so the log never disagrees with it.
    fn refusal(
        active: Option<(CaptureOwner, u64)>,
        owner: CaptureOwner,
        pending: &AtomicUsize,
        pill_focused: bool,
    ) -> Option<&'static str> {
        if let Some((current, _)) = active {
            return Some(if current == CaptureOwner::Dictation {
                "o ditado está gravando"
            } else {
                "o agente já está gravando"
            });
        }
        if owner == CaptureOwner::Agent {
            if pill_focused {
                return Some("a ilha está com o teclado");
            }
            if pending.load(Ordering::SeqCst) > 0 {
                return Some("um ditado ainda está sendo transcrito");
            }
        }
        None
    }

    pub(crate) fn refusal_now(
        &self,
        owner: CaptureOwner,
        pending: &AtomicUsize,
        pill_focused: bool,
    ) -> Option<&'static str> {
        let active = self.state.lock_or_recover().active;
        Self::refusal(active, owner, pending, pill_focused)
    }

    pub(crate) fn active_owner(&self) -> Option<CaptureOwner> {
        self.state.lock_or_recover().active.map(|(owner, _)| owner)
    }

    #[cfg_attr(not(windows), allow(dead_code))]
    pub(crate) fn owns(&self, lease: &CaptureLease) -> bool {
        !lease.released && self.state.lock_or_recover().active == Some((lease.owner, lease.id))
    }

    fn release(&self, owner: CaptureOwner, id: u64, listening: &AtomicBool) -> bool {
        let mut state = self.state.lock_or_recover();
        if state.active == Some((owner, id)) {
            state.active = None;
            listening.store(false, Ordering::SeqCst);
            true
        } else {
            false
        }
    }

    pub(crate) fn can_reset_pill_to_idle(
        &self,
        owner: CaptureOwner,
        pending: &AtomicUsize,
    ) -> bool {
        match self.active_owner() {
            Some(current) if current != owner => false,
            Some(_) => true,
            None => owner != CaptureOwner::Agent || pending.load(Ordering::SeqCst) == 0,
        }
    }
}

impl CaptureLease {
    pub(crate) fn owner(&self) -> CaptureOwner {
        self.owner
    }

    pub(crate) fn mark_listening(&self) -> bool {
        let state = self.arbiter.state.lock_or_recover();
        if !self.released && state.active == Some((self.owner, self.id)) {
            self.listening.store(true, Ordering::SeqCst);
            true
        } else {
            false
        }
    }

    pub(crate) fn release(&mut self) -> bool {
        if self.released {
            return false;
        }
        self.released = true;
        self.arbiter.release(self.owner, self.id, &self.listening)
    }
}

impl Drop for CaptureLease {
    fn drop(&mut self) {
        self.release();
    }
}

pub struct Flow {
    pub store: Mutex<Store>,
    running: Mutex<Option<Running>>,
    mic_test: Mutex<Option<MicTest>>,
    /// Generation counter incremented on every stop/start to cancel stale async mic-test starts.
    mic_test_gen: AtomicU64,
    /// A cancel makes every dictation still being written out stale (nothing is pasted late).
    epoch: logic::CancelEpoch,
    /// Ephemeral RAM-only buffer of the single most recent failed take.
    last_failed: Mutex<Option<LastFailedTake>>,
    /// Dictations currently being written out (thinking) in worker threads.
    pending: Arc<AtomicUsize>,
    /// True while a dictation microphone session (`Listening`) is active.
    listening: Arc<AtomicBool>,
    /// Exclusive session arbiter coordinating dictation and voice-agent capture.
    capture_arbiter: Arc<CaptureArbiter>,
    /// One-shot custom dictation mode override set by a mode hotkey before starting hands-free dictation.
    active_mode_override: Mutex<Option<store::DictationMode>>,
    /// Active system-wide keyboard snippet auto-expansion listener and worker.
    expander: Mutex<Option<ExpanderHandle>>,
}

struct ExpanderHandle {
    stop: Arc<AtomicBool>,
    _listener: os::ExpansionListener,
}

impl Drop for ExpanderHandle {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
    }
}

/// The shortcuts of Lúmen that hold keys of their own, except the agent's (see `own_shortcuts`).
fn outros_atalhos() -> Vec<(&'static str, Vec<String>)> {
    vec![(
        "clicar através da ilha",
        crate::click_hold::CODES
            .iter()
            .map(|c| c.to_string())
            .collect(),
    )]
}

/// The shortcuts of Lúmen that hold keys of their own, with the agent's keys as they are set now:
/// a cancel key may not collide with them.
fn own_shortcuts() -> Vec<(&'static str, Vec<String>)> {
    let cfg =
        crate::computer_use::autorizacao::carregar_de(&crate::computer_use::autorizacao::arquivo());
    let mut v = vec![("Controle do PC", agente::atalho_em_uso(&cfg))];
    v.extend(atalho_web_se_houver());
    v.extend(outros_atalhos());
    v
}

/// O atalho da Navegação web gravado, quando há um (vazio = desligado, não conflita com nada).
fn atalho_web_se_houver() -> Option<(&'static str, Vec<String>)> {
    let web = crate::web::autorizacao::carregar_de(&crate::web::autorizacao::arquivo());
    let teclas = agente::atalho_web_em_uso(&web);
    (!teclas.is_empty()).then_some(("Navegação web", teclas))
}

/// The agent's shortcut the Hub asks to save: checked against the dictation key, the cancel key and the
/// other Lúmen shortcuts. The keys as they are kept, or the message to show (nothing is saved then).
pub fn checar_atalho_agente(app: &AppHandle, pedido: &[String]) -> Result<Vec<String>, String> {
    let prefs = match get(app) {
        Some(f) => {
            let guardado = f.store.lock_or_recover().prefs.clone();
            guardado
        }
        None => Prefs::default(),
    };
    let ditado = prefs.key.codes(&prefs.key_combo);
    let cancelar = effective_cancel_key(&prefs);
    let mut outros = outros_atalhos();
    outros.extend(atalho_web_se_houver());
    agente::checar_atalho(pedido, &ditado, &cancelar, &outros).map_err(|e| e.mensagem())
}

/// O atalho da Navegação web que o dono pede: o mesmo teste do atalho do PC, contra o ditado, a tecla de cancelar,
/// o clicar-através e o atalho do Controle do PC. Em conflito a mensagem volta e nada é gravado.
pub fn checar_atalho_web(app: &AppHandle, pedido: &[String]) -> Result<Vec<String>, String> {
    let prefs = match get(app) {
        Some(f) => {
            let guardado = f.store.lock_or_recover().prefs.clone();
            guardado
        }
        None => Prefs::default(),
    };
    let ditado = prefs.key.codes(&prefs.key_combo);
    let cancelar = effective_cancel_key(&prefs);
    let cfg =
        crate::computer_use::autorizacao::carregar_de(&crate::computer_use::autorizacao::arquivo());
    let mut outros = vec![("Controle do PC", agente::atalho_em_uso(&cfg))];
    outros.extend(outros_atalhos());
    agente::checar_atalho(pedido, &ditado, &cancelar, &outros).map_err(|e| e.mensagem())
}

/// The cancel key in force: the saved one if valid next to the dictation shortcut, Esc otherwise.
fn effective_cancel_key(prefs: &Prefs) -> String {
    logic::effective_cancel_key(
        &prefs.cancel_key,
        &prefs.key.codes(&prefs.key_combo),
        &own_shortcuts(),
    )
}

fn apply_cancel_key(prefs: &Prefs) {
    os::set_cancel_key(&effective_cancel_key(prefs));
}

struct Running {
    tx: Sender<(KeyEvent, Instant)>,
    /// The OS's key listener (or, on Wayland, the portal's shortcut); dropping it stops it.
    _listener: Option<Box<dyn std::any::Any + Send>>,
}

impl Flow {
    fn send(&self, event: KeyEvent) {
        if let Some(r) = self.running.lock_or_recover().as_ref() {
            let _ = r.tx.send((event, Instant::now()));
        }
    }

    pub(crate) fn set_last_failed(&self, take: LastFailedTake) {
        *self.last_failed.lock_or_recover() = Some(take);
    }

    pub(crate) fn last_failed(&self) -> Option<LastFailedTake> {
        self.last_failed.lock_or_recover().clone()
    }

    pub(crate) fn clear_last_failed(&self) {
        *self.last_failed.lock_or_recover() = None;
    }

    pub(crate) fn try_acquire_capture(
        &self,
        owner: CaptureOwner,
        pill_focused: bool,
    ) -> Option<CaptureLease> {
        self.capture_arbiter
            .try_acquire(owner, &self.pending, pill_focused, self.listening.clone())
    }

    /// Why `try_acquire_capture` would refuse `owner` now (for the log); `None` when it would start.
    pub(crate) fn capture_refusal(
        &self,
        owner: CaptureOwner,
        pill_focused: bool,
    ) -> Option<&'static str> {
        self.capture_arbiter
            .refusal_now(owner, &self.pending, pill_focused)
    }

    pub(crate) fn active_capture_owner(&self) -> Option<CaptureOwner> {
        self.capture_arbiter.active_owner()
    }

    #[cfg_attr(not(windows), allow(dead_code))]
    fn owns_capture(&self, listening: &Listening) -> bool {
        self.capture_arbiter.owns(&listening.lease)
    }

    pub(crate) fn can_reset_pill_to_idle(&self, owner: CaptureOwner) -> bool {
        self.capture_arbiter
            .can_reset_pill_to_idle(owner, &self.pending)
    }

    pub(crate) fn reset_pill_to_idle(&self, app: &AppHandle, owner: CaptureOwner) -> bool {
        if !self.can_reset_pill_to_idle(owner) {
            return false;
        }
        let mut reset = false;
        pill::update(app, |s| {
            if self.can_reset_pill_to_idle(owner) {
                s.phase = "idle".into();
                reset = true;
            }
        });
        reset
    }

    #[cfg(test)]
    pub(crate) fn is_listening(&self) -> bool {
        self.listening.load(Ordering::SeqCst)
    }

    #[cfg(test)]
    pub(crate) fn for_tests() -> Self {
        let dir = std::env::temp_dir().join(format!("lumen-flow-test-{}", std::process::id()));
        Self {
            store: Mutex::new(Store::load_from(dir)),
            running: Mutex::new(None),
            mic_test: Mutex::new(None),
            mic_test_gen: AtomicU64::new(0),
            epoch: logic::CancelEpoch::default(),
            last_failed: Mutex::new(None),
            pending: Arc::new(AtomicUsize::new(0)),
            listening: Arc::new(AtomicBool::new(false)),
            capture_arbiter: Arc::new(CaptureArbiter::new()),
            active_mode_override: Mutex::new(None),
            expander: Mutex::new(None),
        }
    }
}

pub fn get(app: &AppHandle) -> Option<Arc<Flow>> {
    app.try_state::<Arc<Flow>>().map(|s| s.inner().clone())
}

/// A program's name as people know it: "outlook" → "Outlook".
pub fn display_name(stem: &str) -> String {
    let id = stem.to_lowercase();
    if let Some(s) = store::default_app_styles().into_iter().find(|s| s.id == id) {
        return s.name;
    }
    let mut chars = stem.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().chain(chars).collect(),
        None => String::new(),
    }
}

/// Parts of the desktop itself, never a place to dictate into.
pub fn is_shell(id: &str) -> bool {
    matches!(
        id,
        "explorer"
            | "applicationframehost"
            | "textinputhost"
            | "shellexperiencehost"
            | "searchhost"
            | "startmenuexperiencehost"
            | "lockapp"
            | "coucou"
            | "gnome-shell"
            | "plasmashell"
            | "xfdesktop"
    )
}

fn filter_foreground_window(raw_id: Option<&str>, raw_window: Option<u64>) -> Option<u64> {
    if raw_id.is_some_and(|id| is_shell(id) && id != "applicationframehost") {
        None
    } else {
        raw_window
    }
}

/// Filters a raw `(app_id, window)` foreground snapshot using the same shell rules as
/// `filter_foreground_target`:
/// - `app_id` is cleared for any shell process (including `applicationframehost`).
/// - `window` is kept for UWP (`applicationframehost`) and elevated (`None` app) windows
///   so HWND-level focus and elevation guards still run, and cleared for non-UWP desktop shells.
pub(crate) fn filter_foreground_id_target(
    raw_id: Option<String>,
    raw_window: Option<u64>,
) -> (Option<String>, Option<u64>) {
    let window_front = filter_foreground_window(raw_id.as_deref(), raw_window);
    let id_front = raw_id.filter(|id| !is_shell(id));
    (id_front, window_front)
}

/// Filters a raw `(app, window)` foreground snapshot:
/// - `app` is cleared for any shell process (including `applicationframehost`) so style
///   lookup and history do not record a generic host or desktop shell.
/// - `window` is kept for UWP (`applicationframehost`) and elevated (`None` app) windows
///   so HWND-level focus guards still run, and cleared for desktop shells like `explorer`
///   or Coucou itself.
fn filter_foreground_target(
    raw_app: Option<(String, String)>,
    raw_window: Option<u64>,
) -> (Option<(String, String)>, Option<u64>) {
    let window_front =
        filter_foreground_window(raw_app.as_ref().map(|(id, _)| id.as_str()), raw_window);
    let app_front = raw_app.filter(|(id, _)| !is_shell(id));
    (app_front, window_front)
}

pub(crate) fn is_terminal(id: &str) -> bool {
    matches!(
        id.to_ascii_lowercase().as_str(),
        "windowsterminal"
            | "wt"
            | "conhost"
            | "cmd"
            | "powershell"
            | "pwsh"
            | "mintty"
            | "alacritty"
            | "wezterm"
            | "wezterm-gui"
            | "kitty"
            | "hyper"
            | "tabby"
            | "conemu"
            | "conemu64"
            | "conemuc"
            | "cmder"
            | "putty"
            | "puttyng"
            | "teraterm"
            | "ttermpro"
            | "mobaxterm"
            | "git-bash"
            | "bash"
            | "wsl"
            | "ubuntu"
            | "debian"
            | "kali"
            | "gnome-terminal-server"
            | "konsole"
            | "xterm"
            | "rio"
            | "warp"
    )
}

fn paste_uses_shift(_id: &str) -> bool {
    // Windows Terminal, conhost and the rest paste with Ctrl+V.
    false
}

/// Hard total budget (ms) for pre-record selection capture across UI Automation
/// and the clipboard-guarded `Ctrl+C` fallback.
const SELECTION_CAPTURE_BUDGET_MS: u64 = 120;
/// Bounded timeout (ms) for the UI Automation `TextPattern` selection read.
const UIA_SELECTION_TIMEOUT_MS: u64 = 50;
/// Minimum remaining budget (ms) worth attempting the clipboard-guarded `Ctrl+C` probe.
const MIN_CLIPBOARD_PROBE_BUDGET_MS: u64 = 15;

/// Attempts to capture selected text from the foreground window before opening
/// the microphone, bounded to `SELECTION_CAPTURE_BUDGET_MS` total:
/// 1. Bounded UI Automation `TextPattern` selection read (safe for terminals and non-text clipboards).
/// 2. Clipboard-guarded `Ctrl+C` probe inside the serialized delivery actor for non-terminal apps.
fn capture_foreground_selection(
    app_front: Option<&(String, String)>,
    window_front: Option<u64>,
) -> Option<String> {
    if app_front.is_none() && window_front.is_none() {
        return None;
    }
    let started = Instant::now();
    if let Some(selected) = os::uia_selected_text(Duration::from_millis(UIA_SELECTION_TIMEOUT_MS)) {
        crate::log::line(format!(
            "flow: command mode selection captured via uia in {} ms",
            started.elapsed().as_millis()
        ));
        return Some(selected);
    }
    let terminal = app_front.is_some_and(|(id, _)| is_terminal(id));
    if terminal {
        return None;
    }
    let remaining =
        SELECTION_CAPTURE_BUDGET_MS.saturating_sub(started.elapsed().as_millis() as u64);
    if remaining < MIN_CLIPBOARD_PROBE_BUDGET_MS {
        return None;
    }
    match paste::probe_selection_system(
        app_front.map(|(id, _)| id.as_str()),
        window_front,
        terminal,
        remaining,
    ) {
        paste::SelectionProbe::Captured(selected) => {
            crate::log::line(format!(
                "flow: command mode selection captured via clipboard probe in {} ms",
                started.elapsed().as_millis()
            ));
            Some(selected)
        }
        _ => None,
    }
}

// ── Setup, on and off ─────────────────────────────────────────────────────────

pub fn setup(app: &AppHandle) {
    let flow = Arc::new(Flow {
        store: Mutex::new(Store::empty()),
        running: Mutex::new(None),
        mic_test: Mutex::new(None),
        mic_test_gen: AtomicU64::new(0),
        epoch: logic::CancelEpoch::default(),
        last_failed: Mutex::new(None),
        pending: Arc::new(AtomicUsize::new(0)),
        listening: Arc::new(AtomicBool::new(false)),
        capture_arbiter: Arc::new(CaptureArbiter::new()),
        active_mode_override: Mutex::new(None),
        expander: Mutex::new(None),
    });
    app.manage(flow.clone());
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        // Sound left muted by a Coucou that quit while listening comes back.
        hush::setup();
        let loaded = Store::load();
        let prefs = loaded.prefs.clone();
        *flow.store.lock_or_recover() = loaded;
        pill::update(&app, |s| {
            s.edge = pill::edge_name(prefs.edge).into();
            s.offset = prefs.pill_offset;
            s.mascot = prefs.pill_mascot;
            s.hide_idle = prefs.hide_pill;
            s.key = key_id(prefs.key, &prefs.key_combo);
        });
        if prefs.enabled {
            enable(&app, &flow);
        }
        sync_expander(&app, &flow);
        // A janela pode ter pedido o estado antes desta leitura e recebido as opções vazias.
        let _ = app.emit("flow-prefs", &prefs);
        crate::voice::sync(&app);
        // O Shift direito do agente de PC: o gancho só existe com a opção ligada em Controle do PC.
        agente::sincronizar(&app);
        if prefs.open_at_launch && !crate::launched_at_login() {
            let hub_app = app.clone();
            let _ = app.run_on_main_thread(move || crate::show_hub(&hub_app, None));
        }
    });
}

/// The key as the pages write it ("right_ctrl"…, "custom:AltLeft+ShiftLeft+KeyF"
/// for a shortcut of one's own).
fn key_id(key: logic::FlowKey, combo: &[String]) -> String {
    if key == logic::FlowKey::Custom {
        return format!("custom:{}", key.codes(combo).join("+"));
    }
    serde_json::to_value(key)
        .ok()
        .and_then(|v| v.as_str().map(String::from))
        .unwrap_or_default()
}

fn enable(app: &AppHandle, flow: &Arc<Flow>) {
    let mut running = flow.running.lock_or_recover();
    if running.is_some() {
        return;
    }
    let prefs = flow.store.lock_or_recover().prefs.clone();
    apply_cancel_key(&prefs);
    let (tx, rx) = mpsc::channel::<(KeyEvent, Instant)>();
    let listener: Option<Box<dyn std::any::Any + Send>> = match os::keys_supported() {
        Ok(()) => match os::listen(&prefs.key.codes(&prefs.key_combo), tx.clone()) {
            Ok(l) => Some(Box::new(l)),
            Err(err) => {
                crate::log::line(format!("flow: the key can't be watched: {err}"));
                None
            }
        },
        Err(why) => {
            crate::log::line(format!(
                "flow: no key on this desktop ({why}); the pill's buttons still work"
            ));
            None
        }
    };
    let app2 = app.clone();
    let flow2 = flow.clone();
    std::thread::Builder::new()
        .name("coucou-flow".into())
        .spawn(move || run(app2, flow2, rx))
        .ok();
    *running = Some(Running {
        tx,
        _listener: listener,
    });
    drop(running);
    // No preload here: this runs at every start, and Whisper holds ~1 GB. Holding the key loads it (run()).
    pill::update(app, |s| s.enabled = true);
    crate::log::line(format!(
        "flow dictation on ({})",
        prefs.key.label(&prefs.key_combo)
    ));
}

fn disable(app: &AppHandle, flow: &Arc<Flow>) {
    paste::cancel_pending_restore();
    let running = flow.running.lock_or_recover().take();
    if let Some(r) = running {
        let _ = r.tx.send((KeyEvent::Quit, Instant::now()));
    }
    pill::update(app, |s| {
        s.enabled = false;
        s.phase = "idle".into();
    });
    if !crate::notes::is_recording(app) && !crate::voice::is_listening() {
        speech::unload();
    }
}

// ── The dictation thread ──────────────────────────────────────────────────────

struct Listening {
    capture: audio::Capture,
    /// The other apps are silent while Coucou listens (hush.rs); dropped with it.
    _hush: Option<hush::Guard>,
    take: Arc<Mutex<audio::Take>>,
    started: Instant,
    app: Option<(String, String)>,
    /// The window in front when the key went down (an opaque number).
    window: Option<u64>,
    /// Text highlighted in the foreground window when Command Mode started, if any.
    selected_text: Option<String>,
    /// The model was asked for during this listen.
    preloaded: bool,
    /// The prior failed take and sticky retry banner were cleared for this listen.
    retry_cleared: bool,
    /// Whether the speech model was already loaded in memory when listening began.
    model_warm: bool,
    profile: DictationProfile,
    /// «Melhorar gravações baixas», como estava ao começar a gravação.
    boost: bool,
    preview: Option<live_preview::Preview>,
    /// Exclusive capture lease; dropping releases `flow.listening` only if still owner.
    lease: CaptureLease,
}

impl Drop for Listening {
    fn drop(&mut self) {
        self.lease.release();
    }
}

fn run(app: AppHandle, flow: Arc<Flow>, rx: mpsc::Receiver<(KeyEvent, Instant)>) {
    let epoch = Instant::now();
    let secs = |at: Instant| at.saturating_duration_since(epoch).as_secs_f64();
    let mut logic = KeyLogic::default();
    let mut listening: Option<Listening> = None;
    // Dictations being written out (thinking) in worker threads.
    let pending = flow.pending.clone();
    loop {
        let active = listening.is_some() || logic.is_active();
        let received = if active {
            match rx.recv_timeout(Duration::from_millis(33)) {
                Ok(m) => Some(m),
                Err(RecvTimeoutError::Timeout) => None,
                Err(RecvTimeoutError::Disconnected) => break,
            }
        } else {
            match rx.recv() {
                Ok(m) => Some(m),
                Err(_) => break,
            }
        };
        let was_holding = logic.is_holding();
        let action = match received {
            Some((KeyEvent::Quit, _)) => {
                drop(listening.take());
                break;
            }
            Some((KeyEvent::Down, at)) => logic.key_down(secs(at)),
            Some((KeyEvent::Repeat, at)) => logic.key_repeat(secs(at)),
            Some((KeyEvent::Up, at)) => {
                // Read at each release, so a change in the settings needs no restart of the keyboard hook.
                logic.one_tap = flow.store.lock_or_recover().prefs.one_tap_hands_free;
                logic.key_up(secs(at))
            }
            Some((KeyEvent::Other, _)) => logic.other_key(),
            Some((KeyEvent::Escape, _)) => {
                // The cancel key also ends a dictation already being written out, but only while there is one.
                let action = logic.escape();
                if action == Action::None && pending.load(Ordering::SeqCst) > 0 {
                    user_cancel(&app, &flow);
                    Action::Cancel
                } else {
                    action
                }
            }
            Some((KeyEvent::HandsFree, _)) => {
                if logic.is_active() {
                    Action::None
                } else {
                    logic.lock();
                    if listening.is_none() {
                        listening = begin(&app, &flow, CaptureOwner::Dictation);
                        if listening.is_none() {
                            logic.reset();
                        }
                    }
                    if listening.is_some() {
                        pill::update(&app, |s| s.phase = "locked".into());
                    }
                    Action::None
                }
            }
            Some((KeyEvent::Finish, _)) => {
                if logic.is_active() || listening.is_some() {
                    logic.reset();
                    Action::Finish
                } else {
                    Action::None
                }
            }
            Some((KeyEvent::Cancel, _)) => {
                logic.reset();
                user_cancel(&app, &flow);
                Action::Cancel
            }
            None => logic.tick(secs(Instant::now())),
        };
        let event_at = received.map(|(_, at)| at).unwrap_or_else(Instant::now);
        // Keys' presses and what they decided, never the autorepeat or the other keys.
        if let Some((ev, _)) = received {
            if ev == KeyEvent::Up || action != Action::None {
                crate::log::line(format!("flow: {ev:?} -> {action:?}"));
            }
        }
        match action {
            Action::None => {}
            Action::Start => {
                listening = begin(&app, &flow, CaptureOwner::Dictation);
                if listening.is_none() {
                    logic.reset();
                }
            }
            Action::Restart => {
                drop(listening.take());
                listening = begin(&app, &flow, CaptureOwner::Dictation);
                if listening.is_none() {
                    logic.reset();
                }
            }
            Action::Renew => {
                if let Some(l) = listening.take() {
                    finish(&app, &flow, l, pending.clone(), event_at);
                }
                listening = begin(&app, &flow, CaptureOwner::Dictation);
                if listening.is_none() {
                    logic.reset();
                }
            }
            Action::Lock => pill::update(&app, |s| s.phase = "locked".into()),
            Action::Cancel => {
                // Dropping it stops the microphone and the live preview; the pill goes back to rest
                // (the preview's text and a "thinking" dot included).
                if matches!(received, Some((KeyEvent::Escape, _))) && listening.is_some() {
                    user_cancel(&app, &flow);
                }
                if let Some(l) = listening.take() {
                    if should_record_cancel_telemetry(
                        received.map(|(ev, _)| ev),
                        was_holding,
                        l.started.elapsed().as_secs_f64(),
                    ) {
                        record_cancelled_listening(&flow, &l);
                    }
                }
                if flow.can_reset_pill_to_idle(CaptureOwner::Dictation) {
                    pill::update(&app, |s| {
                        if flow.can_reset_pill_to_idle(CaptureOwner::Dictation) {
                            s.phase = "idle".into();
                            s.live_preview = None;
                        }
                    });
                }
            }
            Action::Finish => {
                if let Some(l) = listening.take() {
                    finish(&app, &flow, l, pending.clone(), event_at);
                } else {
                    flow.reset_pill_to_idle(&app, CaptureOwner::Dictation);
                }
            }
        }
        // Ten minutes heard: the dictation ends there and is written out, with a notice,
        // instead of listening on while nothing more is kept.
        if listening
            .as_ref()
            .is_some_and(|l| take_is_full(l.take.lock_or_recover().samples.len()))
        {
            logic.reset();
            if let Some(l) = listening.take() {
                finish(&app, &flow, l, pending.clone(), Instant::now());
            }
            pill::announce(
                &app,
                "mic",
                "#F7B32B",
                "O ditado chegou ao limite de 10 minutos e foi encerrado.".into(),
                None,
                8,
            );
        }
        // Unrecoverable audio stream error: exit listening right away, restore muted apps,
        // and either finish valid pre-disconnect speech or notify the user in pt-BR.
        if listening.as_ref().is_some_and(|l| l.capture.has_failed()) {
            logic.reset();
            if let Some(l) = listening.take() {
                handle_capture_failure(&app, &flow, l, pending.clone());
            }
        }
        // The pill's dots, about 30 times a second while you speak.
        if let Some(l) = &mut listening {
            let elapsed_secs = l.started.elapsed().as_secs_f64();
            // Held past a tap, it is a dictation and not Alt+Tab: load the model (freed when idle) while the user speaks.
            if !l.preloaded && elapsed_secs >= logic::HOLD_THRESHOLD {
                l.preloaded = true;
                speech::preload_profile(l.profile);
            }
            if !l.retry_cleared
                && l.lease.owner().should_clear_last_failed()
                && should_clear_retry_on_dictation(
                    logic.is_holding(),
                    logic.is_locked(),
                    elapsed_secs,
                )
            {
                l.retry_cleared = true;
                flow.clear_last_failed();
                dismiss_retry_announcement(&app);
            }
            let (preview_enabled, preview_boost) = {
                let store = flow.store.lock_or_recover();
                (
                    cfg!(windows)
                        && store.prefs.live_preview
                        && store.prefs.edge != store::Edge::Hidden,
                    store.prefs.boost_quiet,
                )
            };
            if sync_preview_slot(&mut l.preview, preview_enabled, l.profile, preview_boost) {
                pill::update(&app, |s| s.live_preview = None);
            }
            let (levels, preview_window) = {
                let take = l.take.lock_or_recover();
                let window = if pending.load(Ordering::Relaxed) == 0 {
                    l.preview
                        .as_ref()
                        .and_then(|preview| preview.copy_window(&take.samples))
                } else {
                    None
                };
                (take.meter.levels, window)
            };
            if let (Some(preview), Some(window)) = (&l.preview, preview_window) {
                preview.tick(&app, window);
            }
            let _ = app.emit_to(pill::LABEL, "pill-bands", levels);
            // The Coucou window's bands breathe with the voice while it is on screen.
            if crate::hub_is_shown() {
                let _ = app.emit_to(crate::HUB_LABEL, "flow-bands", levels);
            }
        }
    }
    flow.reset_pill_to_idle(&app, CaptureOwner::Dictation);
}

/// The user cancelled (the cancel key or the pill's ✕): whatever was heard and is still being written
/// out is dropped, so nothing is pasted afterwards. Text already delivered to an app stays there.
fn user_cancel(app: &AppHandle, flow: &Arc<Flow>) {
    flow.epoch.cancel_all();
    pill::update(app, |s| {
        if s.phase == "thinking" {
            s.phase = "idle".into();
        }
        s.live_preview = None;
    });
}

/// Motivo da pausa rápida para o agente (log e ilha dizem a mesma coisa).
pub(crate) const MOTIVO_PAUSA_RAPIDA: &str = "a pausa rápida está ligada";

/// Linha do log para uma recusa do agente: só o motivo, nunca o texto falado.
fn linha_recusa_agente(motivo: &str) -> String {
    format!("agente: não começou: {motivo}")
}

/// Aviso curto da ilha para uma recusa do agente.
fn aviso_recusa_agente(motivo: &str) -> String {
    format!("O Lumen não começou a ouvir: {motivo}.")
}

/// Registra no log e avisa na ilha por que o agente não abriu o microfone.
pub(crate) fn recusa_agente(app: &AppHandle, motivo: &str) {
    crate::log::line(linha_recusa_agente(motivo));
    pill::announce(app, "mic", "#F7B32B", aviso_recusa_agente(motivo), None, 5);
}

/// Opens the microphone. None (and the pill says why) when it can't.
fn begin(app: &AppHandle, flow: &Arc<Flow>, owner: CaptureOwner) -> Option<Listening> {
    // The pill's own flag can outlive its focus (the owner clicked another app with the toolbar
    // open): only a pill really in front holds the keyboard.
    let pill_focused = pill::holds_keyboard(app);
    begin_com_foco(app, flow, owner, pill_focused)
}

/// Abre o microfone para o botão de voz da pílula. O clique põe a pílula na frente, então o foco da pílula não
/// conta aqui (senão a recusa valeria sempre); as outras recusas (outra gravação, `pending > 0`) continuam.
fn begin_botao(app: &AppHandle, flow: &Arc<Flow>) -> Option<Listening> {
    begin_com_foco(app, flow, CaptureOwner::Agent, false)
}

fn begin_com_foco(
    app: &AppHandle,
    flow: &Arc<Flow>,
    owner: CaptureOwner,
    pill_focused: bool,
) -> Option<Listening> {
    let Some(lease) = flow.try_acquire_capture(owner, pill_focused) else {
        if owner == CaptureOwner::Agent {
            let motivo = flow
                .capture_refusal(owner, pill_focused)
                .unwrap_or("outra gravação começou ao mesmo tempo");
            recusa_agente(app, motivo);
        }
        return None;
    };
    // Stop any live microphone test before opening the mic for real dictation.
    stop_mic_test(app, flow);
    let (profile, mic, boost, command_mode_enabled) = {
        let store = flow.store.lock_or_recover();
        (
            DictationProfile::from_pref(&store.prefs.speech_model),
            store.prefs.mic.clone(),
            store.prefs.boost_quiet,
            store.prefs.command_mode,
        )
    };
    let prior_window = if owner.should_release_pill_focus() {
        pill::release_focus(app)
    } else {
        None
    };
    // Capture target app and window atomically before microphone startup so focus
    // cannot drift while the audio device opens and failure telemetry keeps the target bucket.
    let (raw_app, raw_window) = match os::foreground_target() {
        (None, None) => (None, prior_window),
        other => other,
    };
    let (app_front, window_front) = filter_foreground_target(raw_app, raw_window);
    let selected_text = if owner == CaptureOwner::Dictation && command_mode_enabled {
        capture_foreground_selection(app_front.as_ref(), window_front)
    } else {
        None
    };
    if !speech::profile_ready(profile) {
        let event = build_begin_failure_event(
            profile,
            false,
            app_front.as_ref().map(|(id, _)| id.as_str()),
            telemetry::FailureReason::ModelNotLoaded,
            boost,
        );
        record_telemetry(flow, &event);
        crate::log::line("flow: no voice model to listen with");
        pill::announce(
            app,
            "download",
            "#3B9EFF",
            t("Download the voice model first, in Coucou → Settings → Recognition."),
            Some((t("Open Settings"), "openSettings")),
            10,
        );
        return None;
    }
    let take = Arc::new(Mutex::new(audio::Take::default()));
    let sink_take = take.clone();
    let source = audio::Source::Mic(if mic.is_empty() { None } else { Some(mic) });
    let capture = audio::Capture::start(source, move |samples| {
        let mut t = sink_take.lock_or_recover();
        // Ten minutes at most: a dictation left open by mistake stops growing
        // (and the loop in `run` ends it).
        if !take_is_full(t.samples.len()) {
            t.samples.extend_from_slice(samples);
        }
        t.peak = samples.iter().fold(t.peak, |m, &s| m.max(s.abs()));
        t.meter.feed(samples);
    });
    match capture {
        Ok(capture) => {
            crate::log::line("flow: microphone open");
            lease.mark_listening();
            let is_command_mode = selected_text.is_some();
            let active_mode_name = {
                let override_name = flow
                    .active_mode_override
                    .lock_or_recover()
                    .as_ref()
                    .map(|m| m.name.clone());
                override_name.or_else(|| {
                    let store = flow.store.lock_or_recover();
                    let style = store.style_for(app_front.as_ref().map(|(id, _)| id.as_str()));
                    store.mode_for_style(&style).map(|m| m.name)
                })
            };
            pill::update(app, |s| {
                s.phase = "listening".into();
                s.live_preview = None;
                s.command_mode = is_command_mode;
                s.active_mode_name = active_mode_name;
            });
            let (quiet, preview) = {
                let store = flow.store.lock_or_recover();
                (
                    store.prefs.mute_others,
                    cfg!(windows)
                        && store.prefs.live_preview
                        && store.prefs.edge != store::Edge::Hidden,
                )
            };
            let model_warm = speech::profile_is_warm(profile);
            Some(Listening {
                capture,
                _hush: hush::hush(quiet),
                take,
                started: Instant::now(),
                app: app_front,
                window: window_front,
                selected_text,
                preloaded: false,
                retry_cleared: false,
                model_warm,
                profile,
                boost,
                preview: preview.then(|| live_preview::Preview::new(profile, boost)),
                lease,
            })
        }
        Err(err) => {
            let event = build_begin_failure_event(
                profile,
                speech::profile_is_warm(profile),
                app_front.as_ref().map(|(id, _)| id.as_str()),
                telemetry::FailureReason::MicOpenFailed,
                boost,
            );
            record_telemetry(flow, &event);
            crate::log::line(format!("flow: microphone: {err}"));
            pill::update(app, |s| s.phase = "failed".into());
            pill::rest_after(app, "failed", 1800);
            pill::announce(
                app,
                "mic",
                "#FF6B6B",
                t("Coucou can't hear you: the microphone is not allowed or not available."),
                None,
                8,
            );
            None
        }
    }
}

/// Ten minutes of 16 kHz audio: what one dictation keeps.
const MAX_TAKE_SAMPLES: usize = 16_000 * 600;
/// Minimum captured audio length (0.25 s at 16 kHz) and peak to count as speech.
const MIN_FINISH_SAMPLES: usize = speech::SAMPLE_RATE as usize / 4;
const MIN_FINISH_PEAK: f32 = 0.004;

fn take_is_full(samples: usize) -> bool {
    samples >= MAX_TAKE_SAMPLES
}

fn sync_preview_slot(
    slot: &mut Option<live_preview::Preview>,
    preview_enabled: bool,
    profile: DictationProfile,
    boost: bool,
) -> bool {
    if !preview_enabled {
        return slot.take().is_some();
    }
    if slot.is_none() {
        *slot = Some(live_preview::Preview::new(profile, boost));
    }
    false
}

fn collect_preview_metrics(
    flow: &Arc<Flow>,
    preview: Option<&live_preview::Preview>,
    samples_len: usize,
    cancelled: bool,
) -> telemetry::PreviewMetrics {
    if let Some(p) = preview {
        let mut metrics = p.telemetry_metrics(samples_len);
        if cancelled && metrics.first_emit_ms.is_none() && metrics.suppressed_reason.is_none() {
            metrics.suppressed_reason = Some(telemetry::PreviewSuppressedReason::Cancelled);
        }
        return metrics;
    }
    let (live_preview, edge) = {
        let store = flow.store.lock_or_recover();
        (store.prefs.live_preview, store.prefs.edge)
    };
    let reason = if !cfg!(windows) {
        telemetry::PreviewSuppressedReason::NonWindows
    } else if !live_preview {
        telemetry::PreviewSuppressedReason::PrefOff
    } else if edge == store::Edge::Hidden {
        telemetry::PreviewSuppressedReason::EdgeHidden
    } else if cancelled {
        telemetry::PreviewSuppressedReason::Cancelled
    } else {
        telemetry::PreviewSuppressedReason::PrefOff
    };
    telemetry::PreviewMetrics {
        suppressed_reason: Some(reason),
        ..Default::default()
    }
}

fn record_telemetry(flow: &Arc<Flow>, event: &telemetry::AttemptEvent) {
    let folder = flow.store.lock_or_recover().folder_path().to_path_buf();
    if let Err(err) = telemetry::record(&folder, event) {
        crate::log::line(format!("flow: could not record telemetry: {err}"));
    }
}

fn should_clear_retry_on_dictation(is_holding: bool, is_locked: bool, elapsed_secs: f64) -> bool {
    is_locked || (is_holding && elapsed_secs >= logic::HOLD_THRESHOLD)
}

fn should_record_cancel_telemetry(
    received: Option<KeyEvent>,
    was_holding: bool,
    elapsed_secs: f64,
) -> bool {
    match received {
        Some(KeyEvent::Escape | KeyEvent::Cancel) => true,
        Some(KeyEvent::Other) => was_holding && elapsed_secs >= logic::HOLD_THRESHOLD,
        _ => false,
    }
}

fn build_begin_failure_event(
    profile: DictationProfile,
    model_warm: bool,
    target_app_id: Option<&str>,
    reason: telemetry::FailureReason,
    boost: bool,
) -> telemetry::AttemptEvent {
    telemetry::AttemptEvent::new(
        profile,
        model_warm,
        target_app_id,
        telemetry::OutcomeStage::TranscriptionFailed,
        Some(reason),
        telemetry::StageTimings::default(),
        false,
        boost,
    )
}

fn build_capture_failure_event(
    profile: DictationProfile,
    model_warm: bool,
    target_app_id: Option<&str>,
    audio_duration_ms: u64,
    boost: bool,
) -> telemetry::AttemptEvent {
    telemetry::AttemptEvent::new(
        profile,
        model_warm,
        target_app_id,
        telemetry::OutcomeStage::TranscriptionFailed,
        Some(telemetry::FailureReason::CaptureFailed),
        telemetry::StageTimings {
            audio_duration_ms,
            ..Default::default()
        },
        false,
        boost,
    )
}

#[allow(clippy::too_many_arguments)]
fn build_cleanup_cancelled_event(
    profile: DictationProfile,
    model_warm: bool,
    target_app_id: Option<&str>,
    audio_duration_ms: u64,
    capture_stop_ms: u64,
    transcription_ms: u64,
    cleanup_ms: u64,
    total_post_release_ms: u64,
    boost: bool,
) -> telemetry::AttemptEvent {
    telemetry::AttemptEvent::new(
        profile,
        model_warm,
        target_app_id,
        telemetry::OutcomeStage::Cancelled,
        Some(telemetry::FailureReason::UserCancelled),
        telemetry::StageTimings {
            audio_duration_ms,
            capture_stop_ms,
            transcription_ms,
            cleanup_ms,
            total_post_release_ms,
            ..Default::default()
        },
        true,
        boost,
    )
}

fn record_cancelled_listening(flow: &Arc<Flow>, l: &Listening) {
    let audio_duration_ms = (l.started.elapsed().as_secs_f64() * 1000.0).round() as u64;
    let samples_len = l.take.lock_or_recover().samples.len();
    let preview_metrics = collect_preview_metrics(flow, l.preview.as_ref(), samples_len, true);
    let event = telemetry::AttemptEvent::new(
        l.profile,
        l.model_warm,
        l.app.as_ref().map(|(id, _)| id.as_str()),
        telemetry::OutcomeStage::Cancelled,
        Some(telemetry::FailureReason::UserCancelled),
        telemetry::StageTimings {
            audio_duration_ms,
            ..Default::default()
        },
        false,
        l.boost,
    )
    .with_preview_metrics(preview_metrics);
    record_telemetry(flow, &event);
}

fn has_valid_speech(samples_len: usize, peak: f32) -> bool {
    samples_len >= MIN_FINISH_SAMPLES && peak >= MIN_FINISH_PEAK
}

/// Applies quiet-voice boost (when enabled) and returns the effective samples and peak
/// used by the silence gate in `finish`.
fn prepare_finish_audio(samples: Vec<f32>, peak: f32, boost: bool) -> (Vec<f32>, f32) {
    if !boost {
        return (samples, peak);
    }
    let samples = speech::audio::boost_quiet_voice(&samples);
    let peak = samples.iter().fold(0.0f32, |m, &s| m.max(s.abs()));
    (samples, peak)
}

/// Evaluates whether pre-disconnect audio contains valid speech, applying quiet-voice
/// boost when enabled so disconnect recovery matches `finish`.
fn disconnect_has_valid_speech(samples: &[f32], raw_peak: f32, boost: bool) -> bool {
    let peak = if boost {
        prepare_finish_audio(samples.to_vec(), raw_peak, true).1
    } else {
        raw_peak
    };
    has_valid_speech(samples.len(), peak)
}

/// Handles an unrecoverable capture stream error during dictation: drops `hush::Guard`
/// immediately so muted apps restore, stops capture, and either transcribes valid
/// pre-disconnect speech or shows a pt-BR notice on the pill.
fn handle_capture_failure(
    app: &AppHandle,
    flow: &Arc<Flow>,
    mut l: Listening,
    pending: Arc<AtomicUsize>,
) {
    crate::log::line("flow: capture_failed");
    drop(l._hush.take());
    let (samples_len, raw_peak, boost_samples) = {
        let t = l.take.lock_or_recover();
        (t.samples.len(), t.peak, l.boost.then(|| t.samples.clone()))
    };
    let valid_speech = match boost_samples {
        Some(samples) => disconnect_has_valid_speech(&samples, raw_peak, true),
        None => has_valid_speech(samples_len, raw_peak),
    };
    if valid_speech {
        finish(app, flow, l, pending, Instant::now());
        pill::announce(
            app,
            "mic",
            "#F7B32B",
            "O microfone desconectou. Transcrevendo o que já foi gravado.".into(),
            None,
            6,
        );
    } else {
        let preview_metrics = collect_preview_metrics(flow, l.preview.as_ref(), samples_len, false);
        drop(l.preview.take());
        l.capture.stop();
        let audio_duration_ms = (l.started.elapsed().as_secs_f64() * 1000.0).round() as u64;
        let event = build_capture_failure_event(
            l.profile,
            l.model_warm,
            l.app.as_ref().map(|(id, _)| id.as_str()),
            audio_duration_ms,
            l.boost,
        )
        .with_preview_metrics(preview_metrics);
        record_telemetry(flow, &event);
        pill::update(app, |s| {
            if s.phase != "thinking" {
                s.phase = "idle".into();
            }
            s.live_preview = None;
        });
        pill::announce(
            app,
            "mic",
            "#FF6B6B",
            "O microfone desconectou e não pôde ser reaberto. Confira o microfone em Configurações."
                .into(),
            Some(("Abrir Configurações".into(), "openSettings")),
            8,
        );
    }
}

/// Stops listening and turns what was said into pasted text, on a worker
/// thread so the key works again at once.
fn finish(
    app: &AppHandle,
    flow: &Arc<Flow>,
    mut l: Listening,
    pending: Arc<AtomicUsize>,
    release_at: Instant,
) {
    if !l.retry_cleared && l.lease.owner().should_clear_last_failed() {
        l.retry_cleared = true;
        flow.clear_last_failed();
        dismiss_retry_announcement(app);
    }
    let preview_snapshot = pill::get(app).and_then(|p| p.state().live_preview);
    let samples_len_for_metrics = l.take.lock_or_recover().samples.len();
    let preview_metrics =
        collect_preview_metrics(flow, l.preview.as_ref(), samples_len_for_metrics, false);
    drop(l.preview.take());
    l.capture.stop();
    let seconds = l.started.elapsed().as_secs_f64();
    let (raw_samples, raw_peak) = {
        let mut t = l.take.lock_or_recover();
        (std::mem::take(&mut t.samples), t.peak)
    };
    let boost = l.boost;
    let capture_stop_ms = telemetry::StageTimings::elapsed_ms(release_at);
    let audio_duration_ms = (seconds * 1000.0).round() as u64;
    let (prepared_audio, peak) = if boost {
        let (boosted, peak) = prepare_finish_audio(raw_samples.clone(), raw_peak, true);
        (Some(boosted), peak)
    } else {
        (None, raw_peak)
    };
    crate::log::line(format!("flow: heard {seconds:.2} s, peak {peak:.3}"));
    // Too short or silent: nothing to send to the model, and the pill says why.
    if let Some((outcome, reason)) = telemetry::classify_early_drop(raw_samples.len(), peak) {
        crate::log::line(format!("flow: dropped ({reason:?})"));
        let event = telemetry::AttemptEvent::new(
            l.profile,
            l.model_warm,
            l.app.as_ref().map(|(id, _)| id.as_str()),
            outcome,
            Some(reason),
            telemetry::StageTimings {
                audio_duration_ms,
                capture_stop_ms,
                total_post_release_ms: telemetry::StageTimings::elapsed_ms(release_at),
                ..Default::default()
            },
            false,
            l.boost,
        )
        .with_preview_metrics(preview_metrics);
        record_telemetry(flow, &event);
        let why = if reason == telemetry::FailureReason::Silent {
            "Não ouvi nada. Confira o microfone escolhido em Configurações."
        } else {
            "Segure a tecla um pouco mais enquanto fala."
        };
        pill::announce(app, "mic", "#F7B32B", why.into(), None, 6);
        pill::update(app, |s| {
            if s.phase != "thinking" {
                s.phase = "idle".into();
            }
        });
        return;
    }
    pill::update(app, |s| s.phase = "thinking".into());
    let app = app.clone();
    let flow = flow.clone();
    let front = l.app.clone();
    let window = l.window;
    let selected_text = l.selected_text.take();
    let profile = l.profile;
    let model_warm = l.model_warm;
    let boost = l.boost;
    // Taken now: a cancel from here on makes this dictation stale.
    let token = flow.epoch.token();
    pending.fetch_add(1, Ordering::SeqCst);
    std::thread::spawn(move || {
        let result = process(
            &app,
            &flow,
            &raw_samples,
            prepared_audio.as_deref(),
            front.as_ref(),
            window,
            selected_text,
            seconds,
            profile,
            model_warm,
            boost,
            token,
            preview_snapshot,
            preview_metrics,
            release_at,
            capture_stop_ms,
        );
        if let Err(err) = result {
            crate::log::line(format!("flow: {err}"));
        }
        settle(&app, &pending);
    });
}

/// Back to rest once the last dictation is written out. A pill that shows
/// something else by now (a new listen, a message) is left as it is.
fn settle(app: &AppHandle, pending: &AtomicUsize) {
    if pending.fetch_sub(1, Ordering::SeqCst) == 1 {
        pill::update(app, |s| {
            if s.phase == "thinking" {
                s.phase = "idle".into();
                s.live_preview = None;
            }
        });
    }
}

fn is_retry_announcement(a: &pill::Announcement) -> bool {
    a.action_id.as_deref() == Some("retryLast")
        || a.secondary_action_id.as_deref() == Some("retryLast")
}

fn dismiss_retry_announcement(app: &AppHandle) {
    if let Some(id) = pill::get(app)
        .and_then(|p| p.state().announcement)
        .filter(is_retry_announcement)
        .map(|a| a.id)
    {
        pill::dismiss(app, id);
    }
}

#[allow(clippy::too_many_arguments)]
fn process(
    app: &AppHandle,
    flow: &Arc<Flow>,
    samples: &[f32],
    prepared_audio: Option<&[f32]>,
    front: Option<&(String, String)>,
    window: Option<u64>,
    selected_text: Option<String>,
    seconds: f64,
    profile: DictationProfile,
    model_warm: bool,
    boost: bool,
    token: u64,
    preview: Option<pill::LivePreview>,
    preview_metrics: telemetry::PreviewMetrics,
    release_at: Instant,
    capture_stop_ms: u64,
) -> Result<(), String> {
    let started = Instant::now();
    let audio_duration_ms = (seconds * 1000.0).round() as u64;
    let target = front.map(|(id, _)| id.as_str());
    // Só com «Melhorar gravações baixas» ligada; desligada, o áudio segue exatamente como veio.
    let boosted = if prepared_audio.is_none() && boost {
        Some(speech::audio::boost_quiet_voice(samples))
    } else {
        None
    };
    let audio_for_model = prepared_audio.or(boosted.as_deref()).unwrap_or(samples);
    let transcribe_start = Instant::now();
    let transcript = speech::transcribe_profile(profile, audio_for_model);
    let transcription_ms = telemetry::StageTimings::elapsed_ms(transcribe_start);
    let Some(transcript) = transcript else {
        let event = telemetry::AttemptEvent::new(
            profile,
            model_warm,
            target,
            telemetry::OutcomeStage::TranscriptionFailed,
            Some(telemetry::FailureReason::ModelNotLoaded),
            telemetry::StageTimings {
                audio_duration_ms,
                capture_stop_ms,
                transcription_ms,
                total_post_release_ms: telemetry::StageTimings::elapsed_ms(release_at),
                ..Default::default()
            },
            false,
            boost,
        )
        .with_preview_metrics(preview_metrics);
        record_telemetry(flow, &event);
        flow.set_last_failed(LastFailedTake {
            samples: samples.to_vec(),
            seconds,
            preview,
            front: front.cloned(),
            window,
            selected_text: selected_text.clone(),
        });
        pill::announce_fixo_with_actions(
            app,
            "error",
            "#FF6B6B",
            "Não foi possível transcrever o áudio.".into(),
            Some(("Tentar de novo".into(), "retryLast")),
            Some(("Abrir ajustes".into(), "openSettings")),
        );
        return Err("the voice model is not loaded".into());
    };
    // Cancelled while the model was writing: the late text is dropped, with no notice.
    if !flow.epoch.is_live(token) {
        let event = telemetry::AttemptEvent::new(
            profile,
            model_warm,
            target,
            telemetry::OutcomeStage::Cancelled,
            Some(telemetry::FailureReason::UserCancelled),
            telemetry::StageTimings {
                audio_duration_ms,
                capture_stop_ms,
                transcription_ms,
                total_post_release_ms: telemetry::StageTimings::elapsed_ms(release_at),
                ..Default::default()
            },
            false,
            boost,
        )
        .with_preview_metrics(preview_metrics);
        record_telemetry(flow, &event);
        crate::log::line("flow: cancelled before delivery");
        return Ok(());
    }
    let raw = transcript.text.trim().to_string();
    if raw.is_empty() {
        let event = telemetry::AttemptEvent::new(
            profile,
            model_warm,
            target,
            telemetry::OutcomeStage::TranscriptionFailed,
            Some(telemetry::FailureReason::EmptyTranscript),
            telemetry::StageTimings {
                audio_duration_ms,
                capture_stop_ms,
                transcription_ms,
                total_post_release_ms: telemetry::StageTimings::elapsed_ms(release_at),
                ..Default::default()
            },
            false,
            boost,
        )
        .with_preview_metrics(preview_metrics);
        record_telemetry(flow, &event);
        crate::log::line("flow: empty transcript");
        flow.set_last_failed(LastFailedTake {
            samples: samples.to_vec(),
            seconds,
            preview,
            front: front.cloned(),
            window,
            selected_text: selected_text.clone(),
        });
        pill::announce_fixo_with_actions(
            app,
            "error",
            "#F7B32B",
            "Não entendi nada. Fale mais perto do microfone ou tente de novo.".into(),
            Some(("Tentar de novo".into(), "retryLast")),
            Some(("Abrir ajustes".into(), "openSettings")),
        );
        return Ok(());
    }
    let mode_override = flow.active_mode_override.lock_or_recover().take();
    let (prepared, style, custom_mode, cleanup, engine, words, key, keep_dictated) = {
        let store = flow.store.lock_or_recover();
        let app_id = front.map(|(id, _)| id.as_str());
        let resolved_style = store.style_for(app_id);
        let resolved_mode = mode_override.or_else(|| store.mode_for_style(&resolved_style));
        (
            store.prepare(&raw),
            resolved_style,
            resolved_mode,
            store.prefs.cleanup,
            store.prefs.cleanup_engine,
            store.words.words.clone(),
            store.prefs.key.codes(&store.prefs.key_combo),
            store.prefs.keep_dictated_copied,
        )
    };
    pill::update(app, |s| {
        s.active_mode_name = None;
    });
    let mut cleanup_used = false;
    // Set when the engine had no login: shown in the pill once the words are pasted.
    let mut cleanup_notice: Option<String> = None;
    let cleanup_start = Instant::now();
    let (final_text, cursor_back) = if let Some(selection) = selected_text {
        cleanup_used = true;
        let app_name = front.map(|(_, n)| n.clone());
        let settings = app
            .state::<crate::Shared>()
            .settings
            .lock_or_recover()
            .clone();
        let outcome = tauri::async_runtime::block_on(async {
            tokio::select! {
                biased;
                _ = flow.epoch.cancelled(token) => None,
                outcome = cleanup::transform_selection(
                    &selection,
                    &raw,
                    app_name.as_deref(),
                    &words,
                    engine,
                    &settings,
                ) => Some(outcome),
            }
        });
        let Some(outcome) = outcome else {
            let cleanup_ms = telemetry::StageTimings::elapsed_ms(cleanup_start);
            let event = build_cleanup_cancelled_event(
                profile,
                model_warm,
                target,
                audio_duration_ms,
                capture_stop_ms,
                transcription_ms,
                cleanup_ms,
                telemetry::StageTimings::elapsed_ms(release_at),
                boost,
            )
            .with_preview_metrics(preview_metrics);
            record_telemetry(flow, &event);
            crate::log::line("flow: cancelled during command mode transform");
            return Ok(());
        };
        match outcome {
            cleanup::TransformOutcome::Replaced(transformed) => (transformed, 0),
            cleanup::TransformOutcome::Preserved { notice } => {
                // Preserve the user's highlighted selection without overwriting it.
                pill::announce(app, "error", "#F7B32B", notice, None, 8);
                return Ok(());
            }
        }
    } else {
        let mut written = prepared.text.clone();
        if !prepared.exact
            && profile.permits_cleanup()
            && (cleanup || custom_mode.is_some())
            && (style != store::Style::Verbatim || custom_mode.is_some())
        {
            cleanup_used = true;
            let app_name = front.map(|(_, n)| n.clone());
            let settings = app
                .state::<crate::Shared>()
                .settings
                .lock_or_recover()
                .clone();
            let cleaned = tauri::async_runtime::block_on(async {
                tokio::select! {
                    biased;
                    _ = flow.epoch.cancelled(token) => None,
                    cleaned = cleanup::clean_with_mode(
                        &prepared.text,
                        &style,
                        custom_mode.as_ref(),
                        app_name.as_deref(),
                        &words,
                        engine,
                        &settings,
                    ) => Some(cleaned),
                }
            });
            let Some(cleaned) = cleaned else {
                let cleanup_ms = telemetry::StageTimings::elapsed_ms(cleanup_start);
                let event = build_cleanup_cancelled_event(
                    profile,
                    model_warm,
                    target,
                    audio_duration_ms,
                    capture_stop_ms,
                    transcription_ms,
                    cleanup_ms,
                    telemetry::StageTimings::elapsed_ms(release_at),
                    boost,
                )
                .with_preview_metrics(preview_metrics);
                record_telemetry(flow, &event);
                crate::log::line("flow: cancelled during clean-up");
                return Ok(());
            };
            if text::keeps_marks(&cleaned.text, &prepared.snippets) {
                written = cleaned.text;
            }
            cleanup_notice = cleaned.notice;
        }
        if prepared.snippets.is_empty() {
            (written, 0)
        } else {
            let now = crate::platform::local_time();
            let clipboard = if text::snippets_need_clipboard(&prepared.snippets) {
                paste::read_clipboard_text_system()
            } else {
                None
            };
            let ctx = text::PlaceholderContext {
                year: now.year,
                month: now.month,
                day: now.day,
                hour: now.hour,
                minute: now.minute,
                second: now.second,
                clipboard,
            };
            let finished = text::finish_with_context(&written, &prepared.snippets, &ctx);
            (finished.text, finished.cursor_back)
        }
    };
    let cleanup_ms = if cleanup_used {
        telemetry::StageTimings::elapsed_ms(cleanup_start)
    } else {
        0
    };
    crate::log::line(format!(
        "flow: {} words in {:?}",
        text::word_count(&final_text),
        started.elapsed()
    ));

    let shift = front.is_some_and(|(id, _)| paste_uses_shift(id));
    let flow_cancel = Arc::clone(flow);
    let cancelled: paste::CancelCheck = Arc::new(move || !flow_cancel.epoch.is_live(token));
    let paste_start = Instant::now();
    let (delivery, restore) = paste::deliver_system(
        &final_text,
        shift,
        target,
        window,
        keep_dictated,
        key,
        Some(cancelled),
        cursor_back,
    );
    let paste_delivery_ms = telemetry::StageTimings::elapsed_ms(paste_start);
    let total_post_release_ms = telemetry::StageTimings::elapsed_ms(release_at);
    // Phase codes only: no text, title or clipboard content in the log.
    crate::log::line(format!("flow: paste {delivery:?} {restore:?}"));
    let (telemetry_outcome, telemetry_reason) =
        telemetry::classify_delivery(delivery, front.is_some() || window.is_some());
    let event = telemetry::AttemptEvent::new(
        profile,
        model_warm,
        target,
        telemetry_outcome,
        telemetry_reason,
        telemetry::StageTimings {
            audio_duration_ms,
            capture_stop_ms,
            transcription_ms,
            cleanup_ms,
            paste_delivery_ms,
            total_post_release_ms,
        },
        cleanup_used,
        boost,
    )
    .with_preview_metrics(preview_metrics);
    record_telemetry(flow, &event);
    // Cancelled: nothing was pasted and nothing is recorded or announced.
    if delivery == paste::Delivery::Cancelled {
        return Ok(());
    }
    let (entry, keep_days) = {
        let mut store = flow.store.lock_or_recover();
        let entry = store.record_with_audio(
            &final_text,
            front.map(|(_, n)| n.as_str()),
            seconds,
            store::today(),
            store::now_ms(),
            Some(samples),
        );
        (entry, store.prefs.keep_days)
    };
    flow.clear_last_failed();
    dismiss_retry_announcement(app);
    let _ = app.emit_to(crate::HUB_LABEL, "flow-history", entry);
    let feedback = delivery_feedback(delivery, restore);
    if let Some(phase) = feedback.phase {
        pill::update(app, |s| s.phase = phase.into());
        if let Some(ms) = feedback.rest_after_ms {
            pill::rest_after(app, phase, ms);
        }
    }
    match delivery {
        paste::Delivery::Sent => {
            if let Some(alert) = feedback.announcement {
                pill::announce(app, alert.icon, alert.tint, alert.text, None, alert.seconds);
            } else if let Some(notice) = cleanup_notice {
                pill::announce(app, "error", "#F7B32B", notice, None, 8);
            }
        }
        paste::Delivery::ClipboardFailed => {
            crate::log::line("flow: clipboard refused the text");
            let alert = clipboard_failed_alert(keep_days);
            pill::announce_fixo_with_actions(
                app,
                "error",
                "#FF6B6B",
                alert.text,
                alert.primary,
                alert.secondary,
            );
        }
        paste::Delivery::Cancelled => {}
        _ => {
            let text = feedback.announcement.map(|a| a.text).unwrap_or_else(|| {
                t("Your words are copied: click where you want them and press Ctrl+V.")
            });
            pill::announce_with_actions(
                app,
                "clipboard",
                "#F7B32B",
                text,
                Some(("Copiar de novo".into(), "copyLast")),
                delivery_fallback_secondary(keep_days),
                10,
            );
        }
    }
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ClipboardAlertSpec {
    text: String,
    primary: Option<(String, &'static str)>,
    secondary: Option<(String, &'static str)>,
}

fn clipboard_failed_alert(keep_days: i64) -> ClipboardAlertSpec {
    if keep_days == 0 {
        ClipboardAlertSpec {
            text: "Não foi possível copiar para a área de transferência. O último ditado ficou só na memória até o próximo ditado ou até fechar o Lumen.".into(),
            primary: Some(("Copiar de novo".into(), "copyLast")),
            secondary: None,
        }
    } else {
        ClipboardAlertSpec {
            text: "Não foi possível copiar para a área de transferência. O texto foi salvo no histórico.".into(),
            primary: Some(("Copiar de novo".into(), "copyLast")),
            secondary: Some(("Ver histórico".into(), "openHistory")),
        }
    }
}

fn delivery_fallback_secondary(keep_days: i64) -> Option<(String, &'static str)> {
    (keep_days != 0).then(|| ("Ver histórico".into(), "openHistory"))
}

/// RAII guard for atomically claiming `flow.pending` during `retry_last`.
/// Automatically rolls back `flow.pending` on early return unless disarmed when
/// handing ownership to the worker thread.
struct RetrySlotGuard {
    pending: Arc<AtomicUsize>,
    armed: bool,
}

impl RetrySlotGuard {
    fn claim(flow: &Flow) -> Option<Self> {
        if flow.listening.load(Ordering::SeqCst) || flow.active_capture_owner().is_some() {
            return None;
        }
        if flow
            .pending
            .compare_exchange(0, 1, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return None;
        }
        if flow.listening.load(Ordering::SeqCst) || flow.active_capture_owner().is_some() {
            flow.pending.fetch_sub(1, Ordering::SeqCst);
            return None;
        }
        Some(Self {
            pending: flow.pending.clone(),
            armed: true,
        })
    }

    fn disarm(mut self) {
        self.armed = false;
    }
}

impl Drop for RetrySlotGuard {
    fn drop(&mut self) {
        if self.armed {
            self.pending.fetch_sub(1, Ordering::SeqCst);
        }
    }
}

/// Retries local transcription of the RAM-buffered failed take with current settings.
fn retry_last(app: &AppHandle, flow: &Arc<Flow>) {
    let Some(slot) = RetrySlotGuard::claim(flow) else {
        return;
    };
    let Some(take) = flow.last_failed() else {
        drop(slot);
        pill::announce(
            app,
            "mic",
            "#F7B32B",
            "Não há nenhum áudio pendente para tentar de novo.".into(),
            None,
            5,
        );
        return;
    };
    let (profile, boost) = {
        let store = flow.store.lock_or_recover();
        (
            DictationProfile::from_pref(&store.prefs.speech_model),
            store.prefs.boost_quiet,
        )
    };
    if !speech::profile_ready(profile) {
        drop(slot);
        pill::announce_fixo_with_actions(
            app,
            "error",
            "#FF6B6B",
            "Baixe ou selecione um modelo de voz em Configurações antes de tentar de novo.".into(),
            Some(("Tentar de novo".into(), "retryLast")),
            Some(("Abrir ajustes".into(), "openSettings")),
        );
        return;
    }
    let model_warm = speech::profile_is_warm(profile);
    pill::update(app, |s| {
        s.phase = "thinking".into();
        s.live_preview = take.preview.clone();
    });
    let app = app.clone();
    let flow = flow.clone();
    let pending = flow.pending.clone();
    let token = flow.epoch.token();
    slot.disarm();
    std::thread::spawn(move || {
        let result = process(
            &app,
            &flow,
            &take.samples,
            None,
            take.front.as_ref(),
            take.window,
            take.selected_text,
            take.seconds,
            profile,
            model_warm,
            boost,
            token,
            take.preview,
            telemetry::PreviewMetrics::default(),
            Instant::now(),
            0,
        );
        if let Err(err) = result {
            crate::log::line(format!("flow: {err}"));
        }
        settle(&app, &pending);
    });
}

/// Copies the last recorded dictation from the local store and confirms on the pill.
fn copy_last(app: &AppHandle, flow: &Arc<Flow>) {
    let (text, keep_days) = {
        let store = flow.store.lock_or_recover();
        (store.last_text(), store.prefs.keep_days)
    };
    let Some(text) = text else {
        pill::announce(
            app,
            "clipboard",
            "#F7B32B",
            "Ainda não há nenhum ditado para copiar.".into(),
            None,
            4,
        );
        return;
    };
    if paste::copy(&text) {
        pill::update(app, |s| s.phase = "copied".into());
        pill::rest_after(app, "copied", 1800);
        pill::announce(
            app,
            "check",
            "#34D399",
            "Último ditado copiado. Pressione Ctrl+V para colar.".into(),
            None,
            5,
        );
    } else {
        crate::log::line("flow: clipboard copy_last failed");
        let alert = clipboard_failed_alert(keep_days);
        pill::announce_fixo_with_actions(
            app,
            "error",
            "#FF6B6B",
            alert.text,
            alert.primary,
            alert.secondary,
        );
    }
}

fn run_announcement_action(app: &AppHandle, flow: &Arc<Flow>, action_id: Option<&str>) {
    match action_id {
        Some("openSettings") => crate::show_hub(app, Some("settings")),
        Some("openNotes") => crate::show_hub(app, Some("notes")),
        Some("openComputador") => crate::show_hub(app, Some("computador")),
        Some("stopAgent") => crate::computer_use::acao::cancelar_tarefa(),
        Some("retryLast") => retry_last(app, flow),
        Some("copyLast") => copy_last(app, flow),
        Some("openHistory") => crate::show_hub(app, Some("dictation")),
        _ => {}
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct DeliveryAnnouncement {
    icon: &'static str,
    tint: &'static str,
    text: String,
    seconds: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct DeliveryFeedback {
    phase: Option<&'static str>,
    rest_after_ms: Option<u64>,
    announcement: Option<DeliveryAnnouncement>,
}

/// Maps a dictation delivery result to the user-visible pill phase and announcement.
fn delivery_feedback(delivery: paste::Delivery, restore: paste::Restore) -> DeliveryFeedback {
    match delivery {
        paste::Delivery::Sent => {
            // Never say the old clipboard came back when it could not (image, files).
            let announcement = (restore == paste::Restore::Unsupported).then(|| {
                DeliveryAnnouncement {
                    icon: "clipboard",
                    tint: "#F7B32B",
                    text: "O que estava copiado antes (imagem ou arquivos) não pôde ser restaurado: o texto ditado ficou na área de transferência.".into(),
                    seconds: 8,
                }
            });
            DeliveryFeedback {
                phase: None,
                rest_after_ms: None,
                announcement,
            }
        }
        paste::Delivery::ClipboardFailed => DeliveryFeedback {
            phase: Some("clipboardFailed"),
            rest_after_ms: Some(1800),
            announcement: Some(DeliveryAnnouncement {
                icon: "clipboard",
                tint: "#FF6B6B",
                text: t(
                    "Could not access the clipboard: another app is using it. Try dictating again.",
                ),
                seconds: 8,
            }),
        },
        paste::Delivery::ElevatedTarget => DeliveryFeedback {
            phase: Some("copied"),
            rest_after_ms: Some(1800),
            announcement: Some(DeliveryAnnouncement {
                icon: "clipboard",
                tint: "#F7B32B",
                text: t("Windows blocked automatic paste in this elevated window: your words are copied, press Ctrl+V."),
                seconds: 8,
            }),
        },
        paste::Delivery::Cancelled => DeliveryFeedback {
            phase: None,
            rest_after_ms: None,
            announcement: None,
        },
        _ => DeliveryFeedback {
            phase: Some("copied"),
            rest_after_ms: Some(1800),
            announcement: Some(DeliveryAnnouncement {
                icon: "clipboard",
                tint: "#F7B32B",
                text: t("Your words are copied: click where you want them and press Ctrl+V."),
                seconds: 8,
            }),
        },
    }
}

/// "Paste again": the last dictation, in the app in front now — or copied for manual Ctrl+V
/// when Lumen itself or a desktop shell holds focus.
fn paste_again(app: &AppHandle, flow: &Arc<Flow>) {
    let (text, key, keep_dictated) = {
        let store = flow.store.lock_or_recover();
        let Some(text) = store.last_text() else {
            return;
        };
        (
            text,
            store.prefs.key.codes(&store.prefs.key_combo),
            store.prefs.keep_dictated_copied,
        )
    };
    let shift = os::foreground_app()
        .as_ref()
        .is_some_and(|(id, _)| paste_uses_shift(id));
    let (delivery, restore) = paste::deliver_again_system(&text, shift, keep_dictated, key);
    // Phase codes only: no text, title or clipboard content in the log.
    crate::log::line(format!("flow: paste_again {delivery:?} {restore:?}"));
    let feedback = delivery_feedback(delivery, restore);
    if delivery == paste::Delivery::Sent {
        pill::update(app, |s| s.phase = "pastedAgain".into());
        pill::rest_after(app, "pastedAgain", 1600);
    } else if let Some(phase) = feedback.phase {
        pill::update(app, |s| s.phase = phase.into());
        if let Some(ms) = feedback.rest_after_ms {
            pill::rest_after(app, phase, ms);
        }
    }
    if let Some(alert) = feedback.announcement {
        pill::announce(app, alert.icon, alert.tint, alert.text, None, alert.seconds);
    }
}

// ── Commands ──────────────────────────────────────────────────────────────────

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlowStatus {
    prefs: Prefs,
    models: speech::ModelsStatus,
    /// "ok", or why the key can't be watched here ("wayland", "no-display").
    keys: String,
    has_claude_key: bool,
    summary_backends: crate::chat::SummaryBackends,
    mics: Vec<audio::InputDevice>,
    platform: &'static str,
    /// Coucou started with the computer.
    autostarted: bool,
    /// The user's first name, for "Hello Louis".
    user_name: Option<String>,
}

#[tauri::command]
pub fn flow_status(flow: State<Arc<Flow>>, shared: State<crate::Shared>) -> FlowStatus {
    let settings = shared.settings.lock_or_recover().clone();
    FlowStatus {
        prefs: flow.store.lock_or_recover().prefs.clone(),
        models: speech::status(),
        keys: match os::keys_supported() {
            Ok(()) => "ok".into(),
            Err(why) => why.into(),
        },
        has_claude_key: cleanup::has_key(),
        summary_backends: crate::chat::summary_backends(&settings),
        mics: audio::input_devices(),
        platform: "windows",
        autostarted: crate::launched_at_login(),
        user_name: crate::platform::user_full_name()
            .and_then(|n| n.split_whitespace().next().map(String::from))
            .filter(|n| !n.is_empty()),
    }
}

#[tauri::command]
pub fn flow_set_prefs(app: AppHandle, flow: State<Arc<Flow>>, mut prefs: Prefs) {
    let flow = flow.inner().clone();
    // A cancel key that clashes (or a hand-edited one) falls back to Esc.
    prefs.cancel_key = effective_cancel_key(&prefs);
    let before = {
        let mut store = flow.store.lock_or_recover();
        store.sanitize_default_style(&mut prefs);
        let before = store.prefs.clone();
        store.prefs = prefs.clone();
        store.save_prefs();
        if before.keep_days != prefs.keep_days || before.keep_audio != prefs.keep_audio {
            store.prune(store::now_ms());
        }
        before
    };
    apply_cancel_key(&prefs);
    pill::update(&app, |s| {
        s.edge = pill::edge_name(prefs.edge).into();
        s.offset = prefs.pill_offset;
        s.mascot = prefs.pill_mascot;
        s.hide_idle = prefs.hide_pill;
        s.key = key_id(prefs.key, &prefs.key_combo);
    });
    let restart = before.key != prefs.key || before.key_combo != prefs.key_combo;
    if before.enabled && (!prefs.enabled || restart) {
        disable(&app, &flow);
    }
    if prefs.enabled && (!before.enabled || restart) {
        enable(&app, &flow);
    }
    if before.speech_model != prefs.speech_model {
        let profile = DictationProfile::from_pref(&prefs.speech_model);
        if prefs.enabled {
            speech::preload_profile(profile);
        }
    }
    if before.voice != prefs.voice
        || before.voice_via_chat != prefs.voice_via_chat
        || before.mic != prefs.mic
    {
        if before.mic != prefs.mic {
            stop_mic_test(&app, &flow);
            crate::voice::restart(&app);
        } else {
            crate::voice::sync(&app);
        }
    }
    // A tecla do ditado pode ter passado a ser o Shift direito (ou deixado de ser): o gancho do agente acompanha.
    if restart || before.enabled != prefs.enabled {
        agente::sincronizar(&app);
    }
    if before.auto_expand_snippets != prefs.auto_expand_snippets
        || before.excluded_expansion_apps != prefs.excluded_expansion_apps
    {
        sync_expander(&app, &flow);
    }
    let _ = app.emit("flow-prefs", &prefs);
}

/// Tests a cancel key against the dictation shortcut in use: the message to show, or None when it is fine.
#[tauri::command]
pub fn flow_check_cancel_key(flow: State<Arc<Flow>>, code: String) -> Option<String> {
    let prefs = flow.store.lock_or_recover().prefs.clone();
    logic::validate_cancel_key(&code, &prefs.key.codes(&prefs.key_combo), &own_shortcuts())
        .err()
        .map(|e| e.message())
}

#[tauri::command]
pub fn flow_history(flow: State<Arc<Flow>>) -> Vec<Entry> {
    flow.store.lock_or_recover().history.clone()
}

#[tauri::command]
pub fn flow_delete(flow: State<Arc<Flow>>, id: String) -> Result<(), String> {
    flow.store.lock_or_recover().delete(&id)
}

#[tauri::command]
pub fn flow_restore_entry(flow: State<Arc<Flow>>, entry: Entry) -> Result<(), String> {
    flow.store.lock_or_recover().restore_entry(entry)
}

#[tauri::command]
pub fn flow_purge_entry_audio(flow: State<Arc<Flow>>, id: String) {
    flow.store.lock_or_recover().purge_audio(&id);
}

#[tauri::command]
pub async fn flow_entry_audio(flow: State<'_, Arc<Flow>>, id: String) -> Result<String, String> {
    let audio_path = {
        let store = flow.store.lock_or_recover();
        store.resolve_audio_path(&id)?
    };
    tokio::task::spawn_blocking(move || {
        use base64::Engine as _;
        let pcm = store::read_audio_pcm_at(&audio_path)?;
        let wav = speech::audio::pcm16_to_wav(&pcm);
        Ok(base64::engine::general_purpose::STANDARD.encode(&wav))
    })
    .await
    .map_err(|_| "Falha ao carregar o áudio em segundo plano.".to_string())?
}

#[tauri::command]
pub async fn flow_retranscribe_entry(
    app: AppHandle,
    flow: State<'_, Arc<Flow>>,
    id: String,
    profile: Option<String>,
    style: Option<store::Style>,
) -> Result<Entry, String> {
    let flow = flow.inner().clone();
    let (audio_path, entry_app, target_profile, boost_quiet) = {
        let store = flow.store.lock_or_recover();
        let Some(entry) = store.history.iter().find(|e| e.id == id) else {
            return Err("Ditado não encontrado no histórico.".into());
        };
        let audio_path = store.resolve_audio_path(&id)?;
        let target_profile = profile
            .as_deref()
            .map(DictationProfile::from_pref)
            .unwrap_or_else(|| DictationProfile::from_pref(&store.prefs.speech_model));
        (
            audio_path,
            entry.app.clone(),
            target_profile,
            store.prefs.boost_quiet,
        )
    };

    let transcript =
        tokio::task::spawn_blocking(move || -> Result<Option<speech::Transcript>, String> {
            let samples = store::read_audio_samples_at(&audio_path)?;
            let boosted = if boost_quiet {
                Some(speech::audio::boost_quiet_voice(&samples))
            } else {
                None
            };
            let audio_for_model = boosted.as_deref().unwrap_or(&samples);
            Ok(speech::transcribe_profile_exact(
                target_profile,
                audio_for_model,
            ))
        })
        .await
        .map_err(|_| "Falha ao executar a re-transcrição em segundo plano.".to_string())??
        .ok_or_else(|| "Modelo de voz indisponível no momento.".to_string())?;

    let raw = transcript.text.trim().to_string();
    if raw.is_empty() {
        return Err("Não foi possível reconhecer fala neste áudio.".into());
    }

    let (prepared, target_style, custom_mode, cleanup_enabled, engine, words) = {
        let store = flow.store.lock_or_recover();
        let resolved_style = style.clone().unwrap_or_else(|| {
            entry_app
                .as_deref()
                .and_then(|app_name| {
                    store
                        .app_styles
                        .iter()
                        .find(|s| {
                            s.id.eq_ignore_ascii_case(app_name)
                                || s.name.eq_ignore_ascii_case(app_name)
                        })
                        .map(|s| s.style.clone())
                })
                .unwrap_or_else(|| store.prefs.default_style.clone())
        });
        let resolved_mode = store.mode_for_style(&resolved_style);
        (
            store.prepare(&raw),
            resolved_style,
            resolved_mode,
            store.prefs.cleanup,
            store.prefs.cleanup_engine,
            store.words.words.clone(),
        )
    };

    let mut written = prepared.text.clone();
    if !prepared.exact
        && target_profile.permits_cleanup()
        && (cleanup_enabled || style.is_some() || custom_mode.is_some())
        && (target_style != store::Style::Verbatim || custom_mode.is_some())
    {
        let settings = app
            .state::<crate::Shared>()
            .settings
            .lock_or_recover()
            .clone();
        let cleaned = cleanup::clean_with_mode(
            &prepared.text,
            &target_style,
            custom_mode.as_ref(),
            entry_app.as_deref(),
            &words,
            engine,
            &settings,
        )
        .await;
        if text::keeps_marks(&cleaned.text, &prepared.snippets) {
            written = cleaned.text;
        }
    }
    let final_text = text::finish(&written, &prepared.snippets);

    let updated = flow
        .store
        .lock_or_recover()
        .update_entry_text(&id, &final_text)?;
    let _ = app.emit_to(crate::HUB_LABEL, "flow-history", Some(updated.clone()));
    Ok(updated)
}

#[tauri::command]
pub fn flow_clear(flow: State<Arc<Flow>>, everything: bool) -> Result<(), String> {
    flow.clear_last_failed();
    let mut store = flow.store.lock_or_recover();
    if everything {
        store.clear_everything()
    } else {
        store.clear_history()
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Totals {
    words: u64,
    seconds: f64,
    dictations: u64,
    words_per_minute: u64,
    minutes_saved: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatsView {
    week: Totals,
    month: Totals,
    all: Totals,
    /// The words of the last 30 days, oldest first: ("2026-10-14", words).
    daily: Vec<(String, u64)>,
    apps: std::collections::BTreeMap<String, u64>,
    streak: u32,
}

#[tauri::command]
pub fn flow_stats(flow: State<Arc<Flow>>) -> StatsView {
    let store = flow.store.lock_or_recover();
    let today = store::today();
    let totals = |from: Option<text::Day>| {
        let (words, seconds, dictations) = store.totals(from);
        Totals {
            words,
            seconds,
            dictations,
            words_per_minute: text::words_per_minute(words, seconds),
            minutes_saved: text::minutes_saved(words, seconds),
        }
    };
    let daily = (0..30)
        .rev()
        .map(|back| {
            let key = today.minus(back).key();
            let words = store.stats.days.get(&key).map(|d| d.words).unwrap_or(0);
            (key, words)
        })
        .collect();
    StatsView {
        week: totals(Some(today.minus(6))),
        month: totals(Some(today.minus(29))),
        all: totals(None),
        daily,
        apps: store.stats.apps.clone(),
        streak: store.streak(today),
    }
}

#[tauri::command]
pub fn flow_words(flow: State<Arc<Flow>>) -> Words {
    flow.store.lock_or_recover().words.clone()
}

#[tauri::command]
pub fn flow_set_words(flow: State<Arc<Flow>>, words: Words) -> Result<(), String> {
    flow.store.lock_or_recover().set_words(words)
}

#[tauri::command]
pub fn flow_snippets(flow: State<Arc<Flow>>) -> Vec<Snippet> {
    flow.store.lock_or_recover().snippets.clone()
}

#[tauri::command]
pub fn flow_set_snippets(
    app: AppHandle,
    flow: State<Arc<Flow>>,
    snippets: Vec<Snippet>,
) -> Result<(), String> {
    let flow = flow.inner().clone();
    flow.store.lock_or_recover().set_snippets(snippets)?;
    sync_expander(&app, &flow);
    Ok(())
}

#[tauri::command]
pub fn flow_styles(flow: State<Arc<Flow>>) -> Vec<AppStyle> {
    flow.store.lock_or_recover().app_styles.clone()
}

#[tauri::command]
pub fn flow_set_styles(flow: State<Arc<Flow>>, styles: Vec<AppStyle>) -> Result<(), String> {
    flow.store.lock_or_recover().set_styles(styles)
}

/// Starts hands-free dictation using a specific custom mode triggered by its global shortcut.
pub fn trigger_mode_dictation(app: &AppHandle, mode_id: &str) {
    let Some(flow) = get(app) else {
        return;
    };
    if flow.running.lock_or_recover().is_none() {
        return;
    }
    let mode = flow.store.lock_or_recover().mode_by_id(mode_id);
    let Some(mode) = mode else {
        return;
    };
    *flow.active_mode_override.lock_or_recover() = Some(mode.clone());
    pill::update(app, |s| {
        s.active_mode_name = Some(mode.name.clone());
    });
    flow.send(KeyEvent::HandsFree);
}

#[tauri::command]
pub fn flow_modes_list(flow: State<Arc<Flow>>) -> Vec<store::DictationMode> {
    flow.store.lock_or_recover().modes.clone()
}

#[tauri::command]
pub fn flow_mode_save(
    app: AppHandle,
    flow: State<Arc<Flow>>,
    mode: store::DictationMode,
) -> Result<store::DictationMode, String> {
    let shortcuts_stored = app
        .state::<crate::Shared>()
        .settings
        .lock_or_recover()
        .shortcuts
        .clone();
    if let Some(keys) = mode
        .shortcut
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let existing_modes = flow.store.lock_or_recover().modes.clone();
        crate::shortcuts::validate_mode_shortcut(
            keys,
            &mode.id,
            &shortcuts_stored,
            &existing_modes,
        )?;
    }
    let saved = flow.store.lock_or_recover().upsert_mode(mode)?;
    crate::shortcuts::apply(&app, &shortcuts_stored);
    Ok(saved)
}

#[tauri::command]
pub fn flow_mode_delete(app: AppHandle, flow: State<Arc<Flow>>, id: String) -> Result<(), String> {
    flow.store.lock_or_recover().delete_mode(&id)?;
    let shortcuts_stored = app
        .state::<crate::Shared>()
        .settings
        .lock_or_recover()
        .shortcuts
        .clone();
    crate::shortcuts::apply(&app, &shortcuts_stored);
    Ok(())
}

#[tauri::command]
pub async fn flow_mode_test(
    app: AppHandle,
    flow: State<'_, Arc<Flow>>,
    sample: String,
    mode: store::DictationMode,
) -> Result<String, String> {
    let (engine, words) = {
        let store = flow.store.lock_or_recover();
        (store.prefs.cleanup_engine, store.words.words.clone())
    };
    let settings = app
        .state::<crate::Shared>()
        .settings
        .lock_or_recover()
        .clone();
    cleanup::test_mode(&sample, &mode, &words, engine, &settings).await
}

static PENDING_IMPORT: Mutex<Option<transfer::PendingImport>> = Mutex::new(None);

#[tauri::command]
pub async fn flow_export_assets(
    window: tauri::WebviewWindow,
    app: AppHandle,
    flow: State<'_, Arc<Flow>>,
    kind: transfer::FlowAssetKind,
    format: Option<String>,
) -> Result<Option<transfer::FlowExportResult>, String> {
    crate::window_guard::only_hub(&window)?;
    let prefer_csv = format
        .as_deref()
        .is_some_and(|f| f.eq_ignore_ascii_case("csv"));
    let ext = if prefer_csv { "csv" } else { "json" };
    let suggested = format!("{}.{ext}", kind.default_stem());
    let title = kind.export_title().to_string();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        crate::platform::save_flow_asset_file(&app, &suggested, &title, prefer_csv)
    })
    .await
    .map_err(|_| "Não foi possível abrir o seletor de arquivos.".to_string())?;
    let Some(dest) = picked else {
        return Ok(None);
    };
    let path = std::path::PathBuf::from(&dest);
    let chosen_format = transfer::format_from_path(&path, format.as_deref());
    let (bytes, count) = {
        let store = flow.store.lock_or_recover();
        transfer::serialize_export(kind, chosen_format, &store)?
    };
    let write_path = path.clone();
    tauri::async_runtime::spawn_blocking(move || std::fs::write(&write_path, &bytes))
        .await
        .map_err(|_| "Não consegui salvar o arquivo.".to_string())?
        .map_err(|_| "Não consegui salvar o arquivo.".to_string())?;
    let file_name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    Ok(Some(transfer::FlowExportResult {
        file_name,
        format: chosen_format.to_string(),
        count,
    }))
}

#[tauri::command]
pub async fn flow_preview_import(
    window: tauri::WebviewWindow,
    app: AppHandle,
    flow: State<'_, Arc<Flow>>,
    kind: transfer::FlowAssetKind,
) -> Result<Option<transfer::FlowImportPreview>, String> {
    crate::window_guard::only_hub(&window)?;
    let title = kind.import_title().to_string();
    let shortcuts_stored = app
        .state::<crate::Shared>()
        .settings
        .lock_or_recover()
        .shortcuts
        .clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        crate::platform::pick_flow_asset_file(&app, &title)
    })
    .await
    .map_err(|_| "Não foi possível abrir o seletor de arquivos.".to_string())?;
    let Some(path) = picked else {
        return Ok(None);
    };
    let path_buf = std::path::PathBuf::from(&path);
    let file_name = path_buf
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let bytes = tauri::async_runtime::spawn_blocking(move || transfer::read_import_file(&path_buf))
        .await
        .map_err(|_| "Não consegui ler o arquivo selecionado.".to_string())??;
    let (preview, pending) = {
        let store = flow.store.lock_or_recover();
        transfer::preview_import_bytes_with_shortcuts(
            kind,
            &file_name,
            &bytes,
            &store,
            &shortcuts_stored,
        )?
    };
    *PENDING_IMPORT.lock_or_recover() = Some(pending);
    Ok(Some(preview))
}

#[tauri::command]
pub fn flow_apply_import(
    window: tauri::WebviewWindow,
    app: AppHandle,
    flow: State<Arc<Flow>>,
    kind: transfer::FlowAssetKind,
    resolution: transfer::ConflictResolution,
    preview_id: Option<String>,
) -> Result<transfer::FlowImportApplied, String> {
    crate::window_guard::only_hub(&window)?;
    let pending = PENDING_IMPORT
        .lock_or_recover()
        .clone()
        .ok_or_else(|| "Escolha o arquivo para importar de novo.".to_string())?;
    if pending.kind != kind
        || preview_id
            .as_deref()
            .is_some_and(|id| id != pending.preview_id)
    {
        return Err("A prévia da importação expirou. Escolha o arquivo de novo.".into());
    }
    let shortcuts_stored = app
        .state::<crate::Shared>()
        .settings
        .lock_or_recover()
        .shortcuts
        .clone();
    let applied = {
        let mut store = flow.store.lock_or_recover();
        transfer::apply_import_with_shortcuts(&pending, resolution, &mut store, &shortcuts_stored)?
    };
    *PENDING_IMPORT.lock_or_recover() = None;
    if kind == transfer::FlowAssetKind::Styles {
        crate::shortcuts::apply(&app, &shortcuts_stored);
    }
    Ok(applied)
}

#[tauri::command]
pub fn flow_cancel_import(window: tauri::WebviewWindow) -> Result<(), String> {
    crate::window_guard::only_hub(&window)?;
    *PENDING_IMPORT.lock_or_recover() = None;
    Ok(())
}

#[derive(Serialize, Deserialize)]
pub struct RunningApp {
    id: String,
    name: String,
}

#[tauri::command]
pub async fn flow_running_apps() -> Vec<RunningApp> {
    tauri::async_runtime::spawn_blocking(|| {
        os::running_apps()
            .into_iter()
            .map(|(id, name)| RunningApp { id, name })
            .collect()
    })
    .await
    .unwrap_or_default()
}

async fn run_flow_copy<F>(copy_fn: F) -> bool
where
    F: FnOnce() -> bool + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(copy_fn)
        .await
        .unwrap_or(false)
}

#[tauri::command]
pub async fn flow_copy(text: String) -> bool {
    run_flow_copy(move || paste::copy(&text)).await
}

/// Resultado de `flow_expand_snippet` devolvido ao Hub / Command Palette.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExpandedSnippet {
    pub text: String,
    pub cursor_back: usize,
    pub delivery: String,
}

fn expand_snippet_body(body: &str) -> text::FinishedText {
    let now = crate::platform::local_time();
    let clipboard = if text::snippet_body_needs_clipboard(body) {
        paste::read_clipboard_text_system()
    } else {
        None
    };
    let ctx = text::PlaceholderContext {
        year: now.year,
        month: now.month,
        day: now.day,
        hour: now.hour,
        minute: now.minute,
        second: now.second,
        clipboard,
    };
    text::expand_single_snippet(body, &ctx)
}

fn is_expansion_modifier_vk(vk: u32) -> bool {
    matches!(
        vk,
        0x10..=0x12 | 0x14 | 0x5B | 0x5C | 0xA0..=0xA5
    )
}

fn is_expansion_reset_vk(vk: u32) -> bool {
    // Tab (0x09), Return (0x0D), Escape (0x1B), PageUp/Down/End/Home/Arrows (0x21..=0x28), Delete (0x2E)
    matches!(vk, 0x09 | 0x0D | 0x1B | 0x21..=0x28 | 0x2E)
}

fn should_run_expander(flow: &Flow) -> bool {
    let store = flow.store.lock_or_recover();
    store.prefs.auto_expand_snippets
        && store.snippets.iter().any(|s| {
            s.auto_expand
                && !s.text.is_empty()
                && s.normalized_keyword()
                    .is_some_and(|kw| kw.chars().count() >= 2)
        })
}

fn sync_expander(app: &AppHandle, flow: &Arc<Flow>) {
    let want = should_run_expander(flow);
    let mut slot = flow.expander.lock_or_recover();
    if !want {
        // Dropping the handle unregisters the hook sink and signals the worker to exit,
        // clearing the rolling buffer immediately.
        *slot = None;
        return;
    }
    if slot.is_some() {
        return;
    }
    let (tx, rx) = mpsc::sync_channel::<os::RawExpansionEvent>(128);
    let listener = match os::listen_expansion(tx) {
        Ok(l) => l,
        Err(err) => {
            crate::log::line(format!("flow: expander hook failed: {err}"));
            return;
        }
    };
    let stop = Arc::new(AtomicBool::new(false));
    let stop_worker = Arc::clone(&stop);
    let flow_worker = Arc::clone(flow);
    let app_worker = app.clone();
    let _ = std::thread::Builder::new()
        .name("lumen-snippet-expander".into())
        .spawn(move || {
            expander_worker_loop(&app_worker, &flow_worker, &stop_worker, rx);
        });
    *slot = Some(ExpanderHandle {
        stop,
        _listener: listener,
    });
}

fn expander_worker_loop(
    app: &AppHandle,
    flow: &Arc<Flow>,
    stop: &AtomicBool,
    rx: mpsc::Receiver<os::RawExpansionEvent>,
) {
    let mut buffer = text::ExpansionBuffer::new();
    let mut last_window: Option<u64> = None;

    while let Ok(ev) = rx.recv() {
        if stop.load(Ordering::SeqCst) {
            buffer.clear();
            break;
        }
        match ev {
            os::RawExpansionEvent::MouseClick => {
                buffer.clear();
            }
            os::RawExpansionEvent::Key {
                vk,
                scan,
                shift,
                ctrl,
                alt,
                win,
                caps,
            } => {
                if flow.listening.load(Ordering::SeqCst) || crate::pausa_global::is_paused() {
                    buffer.clear();
                    continue;
                }
                let current_window = os::foreground_window();
                if current_window != last_window {
                    buffer.clear();
                    last_window = current_window;
                }
                if is_expansion_modifier_vk(vk) {
                    continue;
                }
                let is_altgr = ctrl && alt && !win && os::is_foreground_layout_altgr();
                if (ctrl || alt || win) && !is_altgr {
                    buffer.clear();
                    continue;
                }
                if vk == 0x08 {
                    buffer.backspace();
                    continue;
                }
                if is_expansion_reset_vk(vk) {
                    buffer.clear();
                    continue;
                }
                let (enabled, excluded, snippets) = {
                    let store = flow.store.lock_or_recover();
                    (
                        store.prefs.auto_expand_snippets,
                        store.prefs.excluded_expansion_apps.clone(),
                        store.snippets.clone(),
                    )
                };
                if !enabled {
                    buffer.clear();
                    continue;
                }
                let (front, window) = os::foreground_target();
                if store::is_app_excluded_for_expansion(
                    front.as_ref().map(|(id, _)| id.as_str()),
                    front.as_ref().map(|(_, name)| name.as_str()),
                    &excluded,
                ) {
                    buffer.clear();
                    continue;
                }
                let Some(typed) = os::translate_key_to_text(vk, scan, shift, caps, is_altgr) else {
                    continue;
                };
                buffer.push_str(&typed);
                let Some((matched, kw_chars)) = buffer.match_snippet(&snippets) else {
                    continue;
                };
                let snippet_body = matched.text.clone();
                buffer.clear();

                if os::foreground_is_elevated() {
                    pill::announce(
                        app,
                        "bolt",
                        "#F7B32B",
                        "Não foi possível auto-expandir em janela de administrador.".into(),
                        None,
                        5,
                    );
                    continue;
                }
                let finished = expand_snippet_body(&snippet_body);
                if os::send_backspaces(kw_chars).is_err() {
                    pill::announce(
                        app,
                        "bolt",
                        "#F7B32B",
                        "Não foi possível substituir a palavra-chave neste campo.".into(),
                        None,
                        5,
                    );
                    continue;
                }
                let target = front.as_ref().map(|(id, _)| id.as_str());
                let use_shift = front.as_ref().is_some_and(|(id, _)| paste_uses_shift(id));
                let (delivery, _restore) = paste::deliver_system(
                    &finished.text,
                    use_shift,
                    target,
                    window,
                    false,
                    Vec::new(),
                    None,
                    finished.cursor_back,
                );
                if delivery != paste::Delivery::Sent {
                    pill::announce(
                        app,
                        "bolt",
                        "#F7B32B",
                        "Trecho expandido copiado — use Ctrl+V para colar.".into(),
                        None,
                        5,
                    );
                }
            }
        }
    }
    buffer.clear();
}

#[tauri::command]
pub async fn flow_expand_snippet(
    app: AppHandle,
    text: String,
    paste: Option<bool>,
) -> Result<ExpandedSnippet, String> {
    let should_paste = paste.unwrap_or(true);
    let app_clone = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let finished = expand_snippet_body(&text);
        if !should_paste {
            let copied = paste::copy(&finished.text);
            return Ok(ExpandedSnippet {
                text: finished.text,
                cursor_back: finished.cursor_back,
                delivery: if copied { "copied" } else { "failed" }.into(),
            });
        }
        if let Some(hub) = app_clone.get_webview_window(crate::HUB_LABEL) {
            let _ = hub.hide();
            std::thread::sleep(Duration::from_millis(80));
        }
        let (front, window) = os::foreground_target();
        let target = front.as_ref().map(|(id, _)| id.as_str());
        let shift = front.as_ref().is_some_and(|(id, _)| paste_uses_shift(id));
        let (delivery, _restore) = paste::deliver_system(
            &finished.text,
            shift,
            target,
            window,
            false,
            Vec::new(),
            None,
            finished.cursor_back,
        );
        let delivery_str = match delivery {
            paste::Delivery::Sent => "pasted",
            paste::Delivery::ModifierHeld
            | paste::Delivery::WindowChanged
            | paste::Delivery::ElevatedTarget
            | paste::Delivery::MenuActive
            | paste::Delivery::KeystrokeFailed => "copied",
            paste::Delivery::ClipboardFailed | paste::Delivery::Cancelled => "failed",
        };
        Ok(ExpandedSnippet {
            text: finished.text,
            cursor_back: finished.cursor_back,
            delivery: delivery_str.into(),
        })
    })
    .await
    .map_err(|_| "Falha ao expandir trecho em segundo plano.".to_string())?
}

#[tauri::command]
pub fn flow_paste_again(app: AppHandle, flow: State<Arc<Flow>>) {
    let flow = flow.inner().clone();
    std::thread::spawn(move || paste_again(&app, &flow));
}

fn stop_mic_test_inner(flow: &Flow) -> (u64, bool) {
    let (generation, active) = {
        let mut slot = flow.mic_test.lock_or_recover();
        let generation = flow
            .mic_test_gen
            .fetch_add(1, Ordering::SeqCst)
            .wrapping_add(1);
        (generation, slot.take())
    };
    if let Some(test) = active {
        test.shutdown();
        (generation, true)
    } else {
        (generation, false)
    }
}

fn stop_mic_test_with_reset(flow: &Flow, on_reset: impl FnOnce()) -> u64 {
    let (generation, had_active) = stop_mic_test_inner(flow);
    if had_active {
        on_reset();
    }
    generation
}

fn finish_mic_test_start(flow: &Flow, generation: u64, test: MicTest) -> bool {
    let mut slot = flow.mic_test.lock_or_recover();
    if flow.mic_test_gen.load(Ordering::SeqCst) != generation {
        drop(slot);
        test.shutdown();
        return false;
    }
    let previous = slot.replace(test);
    drop(slot);
    if let Some(prev) = previous {
        prev.shutdown();
    }
    true
}

async fn run_mic_test_start<R, F>(flow: Arc<Flow>, on_reset: R, open_test: F) -> Result<(), String>
where
    R: FnOnce() + Send + 'static,
    F: FnOnce(u64) -> Result<Option<MicTest>, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(move || {
        let generation = stop_mic_test_with_reset(&flow, on_reset);
        if flow.mic_test_gen.load(Ordering::SeqCst) != generation {
            return Ok(());
        }
        if let Some(test) = open_test(generation)? {
            finish_mic_test_start(&flow, generation, test);
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("mic test start task failed: {e}"))?
}

async fn run_mic_test_stop(flow: Arc<Flow>, on_reset: impl FnOnce() + Send + 'static) {
    let _ = tauri::async_runtime::spawn_blocking(move || {
        stop_mic_test_with_reset(&flow, on_reset);
    })
    .await;
}

/// Stops an active live microphone test and resets the Hub level meter.
pub fn stop_mic_test(app: &AppHandle, flow: &Arc<Flow>) {
    stop_mic_test_with_reset(flow, || {
        let _ = app.emit_to(
            crate::HUB_LABEL,
            "flow-bands",
            [0.0f32; logic::bands::COUNT],
        );
    });
}

/// Starts a local-only microphone level test that streams `flow-bands` to the Hub
/// without buffering samples or writing anything to disk.
#[tauri::command]
pub async fn flow_mic_test_start(
    app: AppHandle,
    flow: State<'_, Arc<Flow>>,
    mic: Option<String>,
) -> Result<(), String> {
    let flow = flow.inner().clone();
    let app_for_stop = app.clone();
    let flow_for_open = flow.clone();
    run_mic_test_start(
        flow,
        move || {
            let _ = app_for_stop.emit_to(
                crate::HUB_LABEL,
                "flow-bands",
                [0.0f32; logic::bands::COUNT],
            );
        },
        move |generation| {
            let chosen_mic = mic.filter(|s| !s.trim().is_empty()).or_else(|| {
                let saved = flow_for_open.store.lock_or_recover().prefs.mic.clone();
                if saved.trim().is_empty() {
                    None
                } else {
                    Some(saved)
                }
            });
            let meter = Arc::new(Mutex::new(audio::BandMeter::default()));
            let feed_meter = meter.clone();
            let mut capture =
                audio::Capture::start(audio::Source::Mic(chosen_mic), move |samples| {
                    feed_meter.lock_or_recover().feed(samples);
                })?;
            if flow_for_open.mic_test_gen.load(Ordering::SeqCst) != generation {
                capture.stop();
                return Ok(None);
            }
            let stop = Arc::new(AtomicBool::new(false));
            let stop_flag = stop.clone();
            let app_emit = app.clone();
            let thread = std::thread::Builder::new()
                .name("lumen-mic-test".into())
                .spawn(move || {
                    while !stop_flag.load(Ordering::Relaxed) {
                        let levels = meter.lock_or_recover().levels;
                        if crate::hub_is_shown() {
                            let _ = app_emit.emit_to(crate::HUB_LABEL, "flow-bands", levels);
                        }
                        std::thread::sleep(Duration::from_millis(33));
                    }
                })
                .ok();
            Ok(Some(MicTest::new(stop, capture, thread)))
        },
    )
    .await
}

/// Stops any active microphone level test.
#[tauri::command]
pub async fn flow_mic_test_stop(app: AppHandle, flow: State<'_, Arc<Flow>>) -> Result<(), String> {
    let flow = flow.inner().clone();
    run_mic_test_stop(flow, move || {
        let _ = app.emit_to(
            crate::HUB_LABEL,
            "flow-bands",
            [0.0f32; logic::bands::COUNT],
        );
    })
    .await;
    Ok(())
}

#[tauri::command]
pub fn flow_models_download(app: AppHandle, model: Option<String>) {
    speech::download(app, model.as_deref().unwrap_or("whisper"));
}

#[tauri::command]
pub fn flow_models_remove(app: AppHandle, model: Option<String>) {
    speech::remove(&app, model.as_deref().unwrap_or("whisper"));
}

#[tauri::command]
pub fn flow_models_cancel() {
    speech::cancel_download();
}

/// Copyable text about the last failed model download, without URL, query, credentials or user path.
#[tauri::command]
pub fn flow_models_diagnostic() -> Option<String> {
    speech::download_diagnostic()
}

/// Privacy-safe aggregate dictation diagnostic summary (numeric counts and timings only).
#[tauri::command]
pub fn flow_dictation_diagnostic(flow: State<Arc<Flow>>) -> String {
    let folder = flow.store.lock_or_recover().folder_path().to_path_buf();
    dictation_diagnostic_for_folder(&folder)
}

pub(crate) fn dictation_diagnostic_for_folder(folder: &std::path::Path) -> String {
    let events = telemetry::read_events(folder);
    let summary = telemetry::summarize(&events);
    telemetry::format_diagnostic_text(&summary)
}

// ── The pill's page ───────────────────────────────────────────────────────────

#[tauri::command]
pub fn pill_state(app: AppHandle) -> Option<pill::PillState> {
    pill::get(&app).map(|p| p.state())
}

#[tauri::command]
pub fn pill_hot(app: AppHandle, rects: Vec<(f64, f64, f64, f64)>) {
    pill::set_hot(&app, rects);
}

#[tauri::command]
pub fn pill_hover(app: AppHandle, inside: bool) {
    if let Some(p) = pill::get(&app) {
        p.hovered.store(inside, Ordering::Relaxed);
    }
}

#[tauri::command]
pub fn pill_drag_start(app: AppHandle, grab_x: f64, grab_y: f64) {
    pill::drag_start(&app, grab_x, grab_y);
}

/// The pill was let go: it sticks to the nearest edge, and stays there next time.
#[tauri::command]
pub fn pill_drag_end(app: AppHandle, flow: State<Arc<Flow>>) {
    let Some((edge, offset)) = pill::drag_end(&app) else {
        return;
    };
    let prefs = {
        let mut store = flow.store.lock_or_recover();
        store.prefs.edge = edge;
        store.prefs.pill_offset = offset;
        store.save_prefs();
        store.prefs.clone()
    };
    pill::update(&app, |s| {
        s.edge = pill::edge_name(edge).into();
        s.offset = offset;
    });
    pill::reposition(&app);
    let _ = app.emit("flow-prefs", &prefs);
}

/// Moves the pill to a preset screen edge without pointer dragging (WCAG 2.2 SC 2.5.7).
#[tauri::command]
pub fn pill_set_edge(app: AppHandle, flow: State<Arc<Flow>>, edge: store::Edge) {
    if edge == store::Edge::Hidden {
        return;
    }
    let offset = 0.5;
    let prefs = {
        let mut store = flow.store.lock_or_recover();
        store.prefs.edge = edge;
        store.prefs.pill_offset = offset;
        store.save_prefs();
        store.prefs.clone()
    };
    pill::update(&app, |s| {
        s.edge = pill::edge_name(edge).into();
        s.offset = offset;
    });
    pill::reposition(&app);
    let _ = app.emit("flow-prefs", &prefs);
}

/// Enables or disables on-demand keyboard activation on the pill window.
#[tauri::command]
pub fn pill_focus(app: AppHandle, focused: bool, restore_prior: Option<bool>) {
    pill::set_focus(&app, focused, restore_prior.unwrap_or(true));
}

#[tauri::command]
pub fn pill_action(app: AppHandle, flow: State<Arc<Flow>>, action: String, id: Option<u64>) {
    pill::set_focus(&app, false, action != "hub");
    let flow = flow.inner().clone();
    match action.as_str() {
        "dictate" => {
            if flow.running.lock_or_recover().is_none() {
                // Dictation off: the pill only shows for a call or a message.
                return;
            }
            flow.send(KeyEvent::HandsFree);
        }
        "finish" => {
            flow.send(KeyEvent::Finish);
            agente::terminar_botao();
        }
        "cancel" => {
            flow.send(KeyEvent::Cancel);
            agente::cancelar_botao();
            agente::cancelar_atalho();
        }
        "note" => crate::notes::toggle(&app),
        "noteIdea" => crate::notes::toggle_mode(&app, crate::notes::CaptureMode::Idea),
        "stopNote" => crate::notes::stop(&app),
        "hub" => crate::show_hub(&app, None),
        "retryLast" => retry_last(&app, &flow),
        "copyLast" => copy_last(&app, &flow),
        "openHistory" => crate::show_hub(&app, Some("dictation")),
        "announcement" | "announcementSecondary" | "dismiss" => {
            let state = pill::get(&app).map(|p| p.state());
            let current = state
                .and_then(|s| s.announcement)
                .filter(|a| Some(a.id) == id);
            if let Some(a) = current {
                pill::dismiss(&app, a.id);
                match action.as_str() {
                    "announcement" => run_announcement_action(&app, &flow, a.action_id.as_deref()),
                    "announcementSecondary" => {
                        run_announcement_action(&app, &flow, a.secondary_action_id.as_deref())
                    }
                    "dismiss" if is_retry_announcement(&a) => flow.clear_last_failed(),
                    _ => {}
                }
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod take_tests {
    use super::*;

    fn test_flow() -> Flow {
        Flow::for_tests()
    }

    #[test]
    fn a_take_ends_at_ten_minutes() {
        assert!(!take_is_full(16_000 * 600 - 1));
        assert!(take_is_full(16_000 * 600));
    }

    #[test]
    fn last_failed_take_holds_only_the_most_recent_take_and_clears_immediately() {
        let flow = test_flow();
        assert!(flow.last_failed().is_none());

        flow.set_last_failed(LastFailedTake {
            samples: vec![0.1, -0.2, 0.3],
            seconds: 1.5,
            preview: Some(pill::LivePreview {
                confirmed: "Primeiro teste".into(),
                provisional: String::new(),
                ..Default::default()
            }),
            front: Some(("notepad".into(), "Notepad".into())),
            window: Some(42),
            selected_text: None,
        });
        let first = flow.last_failed().expect("first failed take stored");
        assert_eq!(first.samples.len(), 3);
        assert_eq!(first.seconds, 1.5);
        assert_eq!(first.window, Some(42));

        // Replacing overwrites the single in-memory slot.
        flow.set_last_failed(LastFailedTake {
            samples: vec![0.5, 0.6],
            seconds: 2.25,
            preview: None,
            front: None,
            window: None,
            selected_text: None,
        });
        let second = flow.last_failed().expect("second failed take stored");
        assert_eq!(second.samples, vec![0.5, 0.6]);
        assert!(second.preview.is_none());

        flow.clear_last_failed();
        assert!(flow.last_failed().is_none());
    }

    #[test]
    fn retry_announcement_detection_matches_primary_or_secondary_action() {
        let primary_retry = pill::Announcement {
            id: 1,
            icon: "error".into(),
            tint: "#FF6B6B".into(),
            text: "Não foi possível transcrever o áudio.".into(),
            action: Some("Tentar de novo".into()),
            action_id: Some("retryLast".into()),
            secondary_action: Some("Abrir ajustes".into()),
            secondary_action_id: Some("openSettings".into()),
        };
        assert!(is_retry_announcement(&primary_retry));

        let copy_only = pill::Announcement {
            id: 2,
            icon: "error".into(),
            tint: "#FF6B6B".into(),
            text: "Não foi possível copiar.".into(),
            action: Some("Copiar de novo".into()),
            action_id: Some("copyLast".into()),
            secondary_action: Some("Ver histórico".into()),
            secondary_action_id: Some("openHistory".into()),
        };
        assert!(!is_retry_announcement(&copy_only));
    }

    #[test]
    fn key_up_release_instant_drives_capture_stop_and_total_post_release_ms() {
        let release_at = Instant::now() - Duration::from_millis(45);
        let capture_stop_ms = telemetry::StageTimings::elapsed_ms(release_at);
        std::thread::sleep(Duration::from_millis(10));
        let total_post_release_ms = telemetry::StageTimings::elapsed_ms(release_at);
        assert!(capture_stop_ms >= 40, "got {capture_stop_ms}");
        assert!(
            total_post_release_ms >= capture_stop_ms,
            "total ({total_post_release_ms}) must be >= capture_stop ({capture_stop_ms})"
        );
    }

    #[test]
    fn dictation_diagnostic_for_folder_aggregates_stage_codes_without_leaking_text() {
        let dir = std::env::temp_dir().join(format!(
            "lumen-flow-diag-{}-{}",
            std::process::id(),
            text::new_id()
        ));
        std::fs::create_dir_all(&dir).unwrap();

        let cases = [
            (
                telemetry::OutcomeStage::InsertedSent,
                None,
                true,
                Some("code"),
                320,
            ),
            (
                telemetry::OutcomeStage::TranscriptionFailed,
                Some(telemetry::FailureReason::Silent),
                true,
                Some("code"),
                12,
            ),
            (
                telemetry::OutcomeStage::TranscriptionFailed,
                Some(telemetry::FailureReason::TooShort),
                true,
                Some("winword"),
                15,
            ),
            (
                telemetry::OutcomeStage::TranscriptionFailed,
                Some(telemetry::FailureReason::EmptyTranscript),
                false,
                Some("chatgpt"),
                900,
            ),
            (
                telemetry::OutcomeStage::FocusFailed,
                Some(telemetry::FailureReason::WindowChanged),
                true,
                Some("winword"),
                410,
            ),
            (
                telemetry::OutcomeStage::PasteFailed,
                Some(telemetry::FailureReason::ModifierHeld),
                true,
                Some("code"),
                1100,
            ),
        ];

        for (outcome, reason, warm, app_id, total_ms) in cases {
            let ev = telemetry::AttemptEvent::new(
                DictationProfile::Whisper,
                warm,
                app_id,
                outcome,
                reason,
                telemetry::StageTimings {
                    audio_duration_ms: 1000,
                    capture_stop_ms: 10,
                    transcription_ms: 200,
                    cleanup_ms: 0,
                    paste_delivery_ms: 40,
                    total_post_release_ms: total_ms,
                },
                false,
                false,
            );
            telemetry::record(&dir, &ev).unwrap();
        }

        let diag = dictation_diagnostic_for_folder(&dir);
        assert!(diag.contains("Tentativas: 6 | Enviadas: 1"));
        assert!(diag.contains("Falhas: foco=1, transcricao=3, colagem=1"));
        assert!(!diag.contains("winword"));
        assert!(!diag.contains("chatgpt"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn clipboard_failed_triggers_localized_pill_alert_instead_of_silent_error() {
        let fb = delivery_feedback(
            paste::Delivery::ClipboardFailed,
            paste::Restore::NotApplicable,
        );
        assert_eq!(fb.phase, Some("clipboardFailed"));
        assert_eq!(fb.rest_after_ms, Some(1800));
        let alert = fb
            .announcement
            .expect("ClipboardFailed must show a user-visible pill alert");
        assert_eq!(alert.icon, "clipboard");
        assert_eq!(alert.tint, "#FF6B6B");
        assert_eq!(alert.seconds, 8);
        assert!(!alert.text.trim().is_empty());
    }

    #[test]
    fn sent_with_deferred_restore_has_no_warning_and_unsupported_keeps_notice() {
        let deferred = delivery_feedback(paste::Delivery::Sent, paste::Restore::Deferred);
        assert_eq!(deferred.phase, None);
        assert!(deferred.announcement.is_none());

        let unsupported = delivery_feedback(paste::Delivery::Sent, paste::Restore::Unsupported);
        assert_eq!(unsupported.phase, None);
        let alert = unsupported
            .announcement
            .expect("Saved::Other must still warn the user");
        assert_eq!(alert.icon, "clipboard");
    }

    #[test]
    fn uwp_host_clears_app_metadata_but_keeps_window_handle() {
        let (app, win) = filter_foreground_target(
            Some(("applicationframehost".into(), "Applicationframehost".into())),
            Some(42),
        );
        assert_eq!(app, None);
        assert_eq!(win, Some(42));
    }

    #[test]
    fn desktop_shells_drop_both_app_and_window_handle() {
        for shell in ["explorer", "coucou", "searchhost", "shellexperiencehost"] {
            let (app, win) = filter_foreground_target(Some((shell.into(), shell.into())), Some(42));
            assert_eq!(app, None, "app should be None for {shell}");
            assert_eq!(win, None, "window should be None for {shell}");
        }
    }

    #[test]
    fn elevated_window_without_app_keeps_window_handle() {
        let (app, win) = filter_foreground_target(None, Some(99));
        assert_eq!(app, None);
        assert_eq!(win, Some(99));
    }

    #[test]
    fn regular_app_keeps_both_app_and_window_handle() {
        let (app, win) =
            filter_foreground_target(Some(("chrome".into(), "Chrome".into())), Some(7));
        assert_eq!(app, Some(("chrome".into(), "Chrome".into())));
        assert_eq!(win, Some(7));
    }

    #[test]
    fn valid_speech_requires_minimum_length_and_peak() {
        assert!(!has_valid_speech(MIN_FINISH_SAMPLES - 1, 0.2));
        assert!(!has_valid_speech(MIN_FINISH_SAMPLES, 0.003));
        assert!(has_valid_speech(MIN_FINISH_SAMPLES, MIN_FINISH_PEAK));
    }

    #[test]
    fn resetting_key_logic_while_held_ignores_autorepeat_until_release() {
        let mut combo = logic::Combo::new(1);
        assert_eq!(combo.key(0, true), logic::ComboEdge::Down);
        let mut logic = KeyLogic::default();
        assert_eq!(logic.key_down(1.0), Action::Start);
        assert!(logic.is_active());
        // Simulate unrecoverable capture error while the key is still held.
        logic.reset();
        assert!(!logic.is_active());
        // Autorepeat while still held emits ComboEdge::Repeat -> KeyEvent::Repeat,
        // which must not restart listening.
        assert_eq!(combo.key(0, true), logic::ComboEdge::Repeat);
        assert_eq!(logic.key_repeat(1.2), Action::None);
        assert!(!logic.is_active());
        // Releasing the key returns cleanly to idle, and a fresh press starts again.
        assert_eq!(combo.key(0, false), logic::ComboEdge::Up);
        assert_eq!(logic.key_up(1.4), Action::None);
        assert_eq!(combo.key(0, true), logic::ComboEdge::Down);
        assert_eq!(logic.key_down(2.0), Action::Start);
    }

    #[test]
    fn finish_boosts_quiet_speech_before_peak_gate() {
        // Peak 0.0035 (< 0.004) with RMS 0.0035 (>= BOOST_FLOOR_RMS 0.003) for > 160 ms.
        let quiet = vec![0.0035f32; 8_000];
        let (_, unboosted_peak) = prepare_finish_audio(quiet.clone(), 0.0035, false);
        assert!(unboosted_peak < MIN_FINISH_PEAK);

        let (boosted, boosted_peak) = prepare_finish_audio(quiet, 0.0035, true);
        assert_eq!(boosted.len(), 8_000);
        assert!(boosted_peak >= MIN_FINISH_PEAK);
    }

    #[test]
    fn finish_rejects_short_background_hum_even_with_boost() {
        // Only 3 frames (60 ms) above BOOST_FLOOR_RMS (< BOOST_MIN_VOICE_FRAMES = 8).
        let mut hum = vec![0.0f32; 8_000];
        for s in &mut hum[..3 * 320] {
            *s = 0.0035;
        }
        let (_, peak) = prepare_finish_audio(hum, 0.0035, true);
        assert!(peak < MIN_FINISH_PEAK);
    }

    #[test]
    fn begin_and_user_cancel_do_not_eagerly_cancel_pending_restore() {
        let src = include_str!("mod.rs");
        let disable_body = src
            .split("fn disable(")
            .nth(1)
            .and_then(|s| s.split("struct Listening").next())
            .expect("disable body");
        assert!(
            disable_body.contains("paste::cancel_pending_restore()"),
            "disable must still clear pending clipboard restore"
        );

        let user_cancel_body = src
            .split("fn user_cancel(")
            .nth(1)
            .and_then(|s| s.split("fn begin(").next())
            .expect("user_cancel body");
        assert!(
            !user_cancel_body.contains("paste::cancel_pending_restore()"),
            "user_cancel must not abandon pending clipboard restore"
        );

        let begin_body = src
            .split("fn begin(")
            .nth(1)
            .and_then(|s| s.split("const MAX_TAKE_SAMPLES").next())
            .expect("begin body");
        assert!(
            !begin_body.contains("paste::cancel_pending_restore()"),
            "begin must not abandon pending clipboard restore"
        );
    }

    #[test]
    fn cancel_telemetry_suppresses_alt_tab_and_short_taps_but_records_explicit_cancels() {
        // Alt+Tab (< HOLD_THRESHOLD while holding) must emit zero Cancelled events.
        assert!(!should_record_cancel_telemetry(
            Some(KeyEvent::Other),
            true,
            0.05
        ));
        // Brief Alt tap expiring in TapWait (None tick) must emit zero Cancelled events,
        // even though elapsed exceeds HOLD_THRESHOLD after DOUBLE_TAP_WINDOW.
        assert!(!should_record_cancel_telemetry(None, false, 0.65));
        // Other key pressed during TapWait (not holding) must emit zero Cancelled events.
        assert!(!should_record_cancel_telemetry(
            Some(KeyEvent::Other),
            false,
            0.40
        ));
        // Explicit Escape and pill Cancel always emit Cancelled telemetry.
        assert!(should_record_cancel_telemetry(
            Some(KeyEvent::Escape),
            true,
            0.05
        ));
        assert!(should_record_cancel_telemetry(
            Some(KeyEvent::Cancel),
            false,
            0.05
        ));
        // Holding past HOLD_THRESHOLD then aborting with another key records Cancelled.
        assert!(should_record_cancel_telemetry(
            Some(KeyEvent::Other),
            true,
            logic::HOLD_THRESHOLD
        ));
    }

    #[test]
    fn silent_failure_paths_build_structured_attempt_events() {
        let missing = build_begin_failure_event(
            DictationProfile::AraraPtBr,
            false,
            Some("winword"),
            telemetry::FailureReason::ModelNotLoaded,
            false,
        );
        assert_eq!(
            missing.outcome,
            telemetry::OutcomeStage::TranscriptionFailed
        );
        assert_eq!(
            missing.reason,
            Some(telemetry::FailureReason::ModelNotLoaded)
        );
        assert_eq!(missing.target_bucket, telemetry::TargetBucket::Word);

        let mic_err = build_begin_failure_event(
            DictationProfile::Whisper,
            true,
            Some("code"),
            telemetry::FailureReason::MicOpenFailed,
            true,
        );
        assert_eq!(
            mic_err.outcome,
            telemetry::OutcomeStage::TranscriptionFailed
        );
        assert_eq!(
            mic_err.reason,
            Some(telemetry::FailureReason::MicOpenFailed)
        );
        assert_eq!(mic_err.target_bucket, telemetry::TargetBucket::Vscode);
        assert!(mic_err.model_warm);
        assert!(mic_err.boost_used);

        let capture_err = build_capture_failure_event(
            DictationProfile::Whisper,
            true,
            Some("chatgpt"),
            420,
            false,
        );
        assert_eq!(
            capture_err.outcome,
            telemetry::OutcomeStage::TranscriptionFailed
        );
        assert_eq!(
            capture_err.reason,
            Some(telemetry::FailureReason::CaptureFailed)
        );
        assert_eq!(capture_err.audio_duration_ms, 420);
        assert_eq!(capture_err.target_bucket, telemetry::TargetBucket::Chatgpt);

        let cleanup_cancel = build_cleanup_cancelled_event(
            DictationProfile::Whisper,
            true,
            Some("code"),
            1200,
            15,
            280,
            90,
            390,
            false,
        );
        assert_eq!(cleanup_cancel.outcome, telemetry::OutcomeStage::Cancelled);
        assert_eq!(
            cleanup_cancel.reason,
            Some(telemetry::FailureReason::UserCancelled)
        );
        assert!(cleanup_cancel.cleanup_used);
        assert_eq!(cleanup_cancel.cleanup_ms, 90);
        assert_eq!(cleanup_cancel.total_post_release_ms, 390);
    }

    #[test]
    fn disconnect_preserves_quiet_speech_when_boost_is_enabled() {
        // Peak 0.0035 (< MIN_FINISH_PEAK 0.004) with RMS 0.0035 (>= BOOST_FLOOR_RMS 0.003) for 0.5 s.
        let quiet = vec![0.0035f32; 8_000];
        assert!(!disconnect_has_valid_speech(&quiet, 0.0035, false));
        assert!(disconnect_has_valid_speech(&quiet, 0.0035, true));

        // Short background hum (< BOOST_MIN_VOICE_FRAMES) is still rejected with boost enabled.
        let mut hum = vec![0.0f32; 8_000];
        for s in &mut hum[..3 * 320] {
            *s = 0.0035;
        }
        assert!(!disconnect_has_valid_speech(&hum, 0.0035, true));
    }

    #[test]
    fn retry_slot_guard_blocks_while_listening_or_pending_and_releases_on_early_drop() {
        let flow = test_flow();
        assert!(!flow.is_listening());
        assert_eq!(flow.pending.load(Ordering::SeqCst), 0);

        // Active listening blocks retry without mutating pending.
        flow.listening.store(true, Ordering::SeqCst);
        assert!(flow.is_listening());
        assert!(RetrySlotGuard::claim(&flow).is_none());
        assert_eq!(flow.pending.load(Ordering::SeqCst), 0);

        // Once listening ends, a retry can claim the slot atomically.
        flow.listening.store(false, Ordering::SeqCst);
        let guard = RetrySlotGuard::claim(&flow).expect("idle flow must allow retry claim");
        assert_eq!(flow.pending.load(Ordering::SeqCst), 1);

        // A second concurrent retry attempt is rejected while the first holds the slot.
        assert!(RetrySlotGuard::claim(&flow).is_none());
        assert_eq!(flow.pending.load(Ordering::SeqCst), 1);

        // Dropping the guard on early return releases pending back to 0.
        drop(guard);
        assert_eq!(flow.pending.load(Ordering::SeqCst), 0);

        // Subsequent retry succeeds after rollback.
        let second = RetrySlotGuard::claim(&flow).expect("slot must be reusable after rollback");
        assert_eq!(flow.pending.load(Ordering::SeqCst), 1);
        second.disarm();
        // Disarmed guard keeps pending at 1 for the worker thread to settle.
        assert_eq!(flow.pending.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn retry_slot_guard_allows_only_one_winner_under_contention() {
        use std::sync::Barrier;

        let flow = Arc::new(test_flow());
        let threads = 8;
        let barrier = Arc::new(Barrier::new(threads));
        let winners = Arc::new(AtomicUsize::new(0));

        let handles: Vec<_> = (0..threads)
            .map(|_| {
                let flow = flow.clone();
                let barrier = barrier.clone();
                let winners = winners.clone();
                std::thread::spawn(move || {
                    barrier.wait();
                    if let Some(guard) = RetrySlotGuard::claim(&flow) {
                        winners.fetch_add(1, Ordering::SeqCst);
                        guard.disarm();
                    }
                })
            })
            .collect();

        for h in handles {
            h.join().unwrap();
        }

        assert_eq!(winners.load(Ordering::SeqCst), 1);
        assert_eq!(flow.pending.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn begin_does_not_eagerly_clear_last_failed() {
        let src = include_str!("mod.rs");
        let begin_body = src
            .split("fn begin(")
            .nth(1)
            .and_then(|s| s.split("const MAX_TAKE_SAMPLES").next())
            .expect("begin body");
        assert!(
            !begin_body.contains("clear_last_failed"),
            "begin must not clear last_failed before dictation confirms"
        );
    }

    #[test]
    fn retry_clearing_preserves_buffer_across_alt_tab_and_tap_wait_and_clears_on_confirm() {
        // Alt+Tab: key_down starts Holding, other_key cancels before HOLD_THRESHOLD.
        let mut logic = KeyLogic::default();
        assert_eq!(logic.key_down(0.0), Action::Start);
        assert!(logic.is_holding());
        assert!(!logic.is_locked());
        assert!(!should_clear_retry_on_dictation(
            logic.is_holding(),
            logic.is_locked(),
            0.05
        ));
        assert_eq!(logic.other_key(), Action::Cancel);
        assert!(!logic.is_holding());
        assert!(!logic.is_locked());

        // Brief tap entering TapWait: elapsed exceeds HOLD_THRESHOLD during DOUBLE_TAP_WINDOW,
        // but is_holding is false so retry buffer stays intact until TapWait expires.
        let mut logic = KeyLogic::default();
        assert_eq!(logic.key_down(0.0), Action::Start);
        assert_eq!(logic.key_up(0.1), Action::None);
        assert!(!logic.is_holding());
        assert!(!logic.is_locked());
        assert!(!should_clear_retry_on_dictation(
            logic.is_holding(),
            logic.is_locked(),
            logic::HOLD_THRESHOLD + 0.15
        ));
        assert_eq!(logic.tick(0.65), Action::Cancel);

        // Unconfirmed Restart after an expired TapWait starts a new Holding phase below threshold.
        let mut logic = KeyLogic::default();
        assert_eq!(logic.key_down(0.0), Action::Start);
        assert_eq!(logic.key_up(0.1), Action::None);
        assert_eq!(logic.key_down(2.0), Action::Restart);
        assert!(logic.is_holding());
        assert!(!logic.is_locked());
        assert!(!should_clear_retry_on_dictation(
            logic.is_holding(),
            logic.is_locked(),
            0.05
        ));

        // Confirmed hold: Holding at or past HOLD_THRESHOLD clears retry state.
        let mut logic = KeyLogic::default();
        assert_eq!(logic.key_down(0.0), Action::Start);
        assert!(!should_clear_retry_on_dictation(
            logic.is_holding(),
            logic.is_locked(),
            logic::HOLD_THRESHOLD - 0.01
        ));
        assert!(should_clear_retry_on_dictation(
            logic.is_holding(),
            logic.is_locked(),
            logic::HOLD_THRESHOLD
        ));

        // Hands-free lock via double-tap clears retry state immediately.
        let mut logic = KeyLogic::default();
        assert_eq!(logic.key_down(0.0), Action::Start);
        assert_eq!(logic.key_up(0.1), Action::None);
        assert_eq!(logic.key_down(0.2), Action::Lock);
        assert!(!logic.is_holding());
        assert!(logic.is_locked());
        assert!(should_clear_retry_on_dictation(
            logic.is_holding(),
            logic.is_locked(),
            0.2
        ));

        // Hands-free lock via one_tap clears retry state immediately.
        let mut logic = KeyLogic::default();
        logic.one_tap = true;
        assert_eq!(logic.key_down(0.0), Action::Start);
        assert_eq!(logic.key_up(0.1), Action::Lock);
        assert!(logic.is_locked());
        assert!(should_clear_retry_on_dictation(
            logic.is_holding(),
            logic.is_locked(),
            0.1
        ));

        // Direct hands-free lock (pill mic button) clears retry state immediately.
        let mut logic = KeyLogic::default();
        logic.lock();
        assert!(logic.is_locked());
        assert!(should_clear_retry_on_dictation(
            logic.is_holding(),
            logic.is_locked(),
            0.0
        ));
    }

    #[test]
    fn capture_arbiter_enforces_bidirectional_exclusion_and_pending_guard() {
        let flow = test_flow();
        assert_eq!(flow.active_capture_owner(), None);

        // Dictation acquires lease; Agent is rejected while Dictation holds it.
        let dict_lease = flow
            .try_acquire_capture(CaptureOwner::Dictation, false)
            .expect("idle flow must grant Dictation lease");
        assert_eq!(dict_lease.owner(), CaptureOwner::Dictation);
        assert_eq!(flow.active_capture_owner(), Some(CaptureOwner::Dictation));
        assert!(dict_lease.mark_listening());
        assert!(flow.is_listening());

        assert!(flow
            .try_acquire_capture(CaptureOwner::Agent, false)
            .is_none());
        assert!(flow.is_listening());
        assert_eq!(flow.active_capture_owner(), Some(CaptureOwner::Dictation));

        // Dropping Dictation lease clears listening and releases the slot.
        drop(dict_lease);
        assert!(!flow.is_listening());
        assert_eq!(flow.active_capture_owner(), None);

        // Agent acquires lease; Dictation is rejected while Agent holds it.
        let agent_lease = flow
            .try_acquire_capture(CaptureOwner::Agent, false)
            .expect("idle flow must grant Agent lease");
        assert_eq!(agent_lease.owner(), CaptureOwner::Agent);
        assert!(agent_lease.mark_listening());
        assert!(flow.is_listening());
        assert!(flow
            .try_acquire_capture(CaptureOwner::Dictation, false)
            .is_none());
        assert!(RetrySlotGuard::claim(&flow).is_none());

        drop(agent_lease);
        assert!(!flow.is_listening());
        assert_eq!(flow.active_capture_owner(), None);

        // Non-zero pending blocks Agent, while Dictation can still start a new take.
        flow.pending.store(1, Ordering::SeqCst);
        assert!(flow
            .try_acquire_capture(CaptureOwner::Agent, false)
            .is_none());
        let dict_while_pending = flow
            .try_acquire_capture(CaptureOwner::Dictation, false)
            .expect("Dictation must still acquire while previous take is pending");
        drop(dict_while_pending);
    }

    #[test]
    fn capture_refusal_names_why_and_agrees_with_try_acquire() {
        let flow = test_flow();
        // Free: the agent starts, and there is no reason to log.
        assert_eq!(flow.capture_refusal(CaptureOwner::Agent, false), None);

        // Each reason, and try_acquire refuses exactly then.
        assert_eq!(
            flow.capture_refusal(CaptureOwner::Agent, true),
            Some("a ilha está com o teclado")
        );
        assert!(flow
            .try_acquire_capture(CaptureOwner::Agent, true)
            .is_none());

        flow.pending.store(1, Ordering::SeqCst);
        assert_eq!(
            flow.capture_refusal(CaptureOwner::Agent, false),
            Some("um ditado ainda está sendo transcrito")
        );
        assert!(flow
            .try_acquire_capture(CaptureOwner::Agent, false)
            .is_none());
        // Dictation is never held back by a pending take.
        assert_eq!(flow.capture_refusal(CaptureOwner::Dictation, false), None);
        flow.pending.store(0, Ordering::SeqCst);

        let dict = flow
            .try_acquire_capture(CaptureOwner::Dictation, false)
            .expect("dictation starts");
        assert_eq!(
            flow.capture_refusal(CaptureOwner::Agent, false),
            Some("o ditado está gravando")
        );
        drop(dict);

        // The take written out, the agent starts right after a dictation.
        assert_eq!(flow.capture_refusal(CaptureOwner::Agent, false), None);
        let agent = flow
            .try_acquire_capture(CaptureOwner::Agent, false)
            .expect("agent starts once the dictation is done");
        assert_eq!(
            flow.capture_refusal(CaptureOwner::Agent, false),
            Some("o agente já está gravando")
        );
        drop(agent);
    }

    #[test]
    fn recusa_do_agente_leva_o_motivo_ao_log_e_a_ilha_em_todos_os_casos() {
        let flow = test_flow();
        // Os quatro motivos que o arbitro devolve, com o estado real de cada um.
        let mut motivos = vec![flow
            .capture_refusal(CaptureOwner::Agent, true)
            .expect("ilha com o teclado")];
        flow.pending.store(1, Ordering::SeqCst);
        motivos.push(
            flow.capture_refusal(CaptureOwner::Agent, false)
                .expect("ditado transcrevendo"),
        );
        flow.pending.store(0, Ordering::SeqCst);
        let dict = flow
            .try_acquire_capture(CaptureOwner::Dictation, false)
            .expect("ditado começa");
        motivos.push(
            flow.capture_refusal(CaptureOwner::Agent, false)
                .expect("ditado gravando"),
        );
        drop(dict);
        let agent = flow
            .try_acquire_capture(CaptureOwner::Agent, false)
            .expect("agente começa");
        motivos.push(
            flow.capture_refusal(CaptureOwner::Agent, false)
                .expect("agente já gravando"),
        );
        drop(agent);
        // A pausa rápida não passa pelo arbitro: vem da checagem de `agente.rs`.
        motivos.push(MOTIVO_PAUSA_RAPIDA);

        for &motivo in &motivos {
            assert!(linha_recusa_agente(motivo).starts_with("agente: não começou: "));
            assert!(linha_recusa_agente(motivo).ends_with(motivo));
            assert!(aviso_recusa_agente(motivo).starts_with("O Lumen não começou a ouvir: "));
            assert!(aviso_recusa_agente(motivo).ends_with('.'));
        }
        assert_eq!(
            linha_recusa_agente(MOTIVO_PAUSA_RAPIDA),
            "agente: não começou: a pausa rápida está ligada"
        );
        assert_eq!(
            aviso_recusa_agente(MOTIVO_PAUSA_RAPIDA),
            "O Lumen não começou a ouvir: a pausa rápida está ligada."
        );
    }

    #[test]
    fn sem_modelo_de_voz_o_agente_ja_tem_log_e_aviso_na_ilha() {
        // Teste de contrato: `speech::profile_ready` lê o modelo instalado, que o teste não controla.
        let src = include_str!("mod.rs").replace("\r\n", "\n");
        let corpo = src
            .split("fn begin_com_foco(")
            .nth(1)
            .and_then(|s| s.split("\n}\n").next())
            .expect("begin_com_foco body");
        let ramo = corpo
            .split("if !speech::profile_ready(profile) {")
            .nth(1)
            .and_then(|s| s.split("return None;").next())
            .expect("ramo do modelo ausente");
        assert!(ramo.contains("crate::log::line(\"flow: no voice model to listen with\")"));
        assert!(ramo.contains("pill::announce("));
        assert!(ramo.contains("Download the voice model first"));
    }

    #[test]
    fn begin_asks_whether_the_pill_really_holds_the_keyboard() {
        let src = include_str!("mod.rs").replace("\r\n", "\n");
        let begin = src
            .split("fn begin(app: &AppHandle")
            .nth(1)
            .and_then(|s| s.split("\n}\n").next())
            .expect("begin body");
        assert!(begin.contains("pill::holds_keyboard(app)"));
        assert!(!begin.contains("pill::is_focused(app)"));
        // O motivo da recusa é registrado em `begin_com_foco`, que `begin` e `begin_botao` dividem.
        let com_foco = src
            .split("fn begin_com_foco(")
            .nth(1)
            .and_then(|s| s.split("\n}\n").next())
            .expect("begin_com_foco body");
        assert!(com_foco.contains("recusa_agente(app, motivo)"));
        // O botão da pílula passa `pill_focused = false`; o atalho continua passando o foco real.
        let botao = src
            .split("fn begin_botao(")
            .nth(1)
            .and_then(|s| s.split("\n}\n").next())
            .expect("begin_botao body");
        assert!(botao.contains("begin_com_foco(app, flow, CaptureOwner::Agent, false)"));
    }

    #[test]
    fn o_x_da_pilula_alcanca_os_ganchos_do_atalho_do_agente() {
        // pill_action("cancel") manda o ✕ também aos ganchos do atalho (ATIVO_PC/ATIVO_WEB), além do ditado e do botão.
        let src = include_str!("mod.rs").replace("\r\n", "\n");
        let corpo = src
            .split("pub fn pill_action(")
            .nth(1)
            .and_then(|s| s.split("\n}\n").next())
            .expect("pill_action body");
        let cancel = corpo
            .split("\"cancel\" => {")
            .nth(1)
            .and_then(|s| s.split('}').next())
            .expect("cancel arm");
        assert!(cancel.contains("flow.send(KeyEvent::Cancel)"));
        assert!(cancel.contains("agente::cancelar_botao()"));
        assert!(cancel.contains("agente::cancelar_atalho()"));
    }

    #[test]
    fn capture_arbiter_rejects_agent_when_pill_focused_but_allows_dictation() {
        let flow = test_flow();
        assert!(flow
            .try_acquire_capture(CaptureOwner::Agent, true)
            .is_none());
        assert_eq!(flow.active_capture_owner(), None);
        assert!(!flow.is_listening());

        let dict_lease = flow
            .try_acquire_capture(CaptureOwner::Dictation, true)
            .expect("Dictation must still acquire when pill is focused");
        assert_eq!(flow.active_capture_owner(), Some(CaptureOwner::Dictation));
        drop(dict_lease);
    }

    #[test]
    fn capture_lease_drop_only_clears_listening_when_still_active_owner() {
        let flow = test_flow();
        let dict_lease = flow
            .try_acquire_capture(CaptureOwner::Dictation, false)
            .expect("Dictation lease");
        assert!(dict_lease.mark_listening());
        assert!(flow.is_listening());

        // Synthesize a stale non-owning Agent lease pointing at the same arbiter and flag.
        let stale_agent_lease = CaptureLease {
            arbiter: flow.capture_arbiter.clone(),
            owner: CaptureOwner::Agent,
            id: 999,
            listening: flow.listening.clone(),
            released: false,
        };
        assert!(!stale_agent_lease.mark_listening());
        drop(stale_agent_lease);

        // Active Dictation lease and shared flow.listening must remain intact.
        assert!(flow.is_listening());
        assert_eq!(flow.active_capture_owner(), Some(CaptureOwner::Dictation));

        // Dropping the real Dictation lease clears both.
        drop(dict_lease);
        assert!(!flow.is_listening());
        assert_eq!(flow.active_capture_owner(), None);
    }

    #[test]
    fn capture_owner_role_policy_preserves_last_failed_and_pill_focus_for_agent() {
        assert!(CaptureOwner::Dictation.should_release_pill_focus());
        assert!(CaptureOwner::Dictation.should_clear_last_failed());
        assert!(!CaptureOwner::Agent.should_release_pill_focus());
        assert!(!CaptureOwner::Agent.should_clear_last_failed());

        // Simulate a failed dictation take followed by an Agent lease lifecycle:
        // last_failed must stay available for retry_last.
        let flow = test_flow();
        flow.set_last_failed(LastFailedTake {
            samples: vec![0.1, 0.2, 0.3],
            seconds: 1.0,
            preview: None,
            front: None,
            window: None,
            selected_text: None,
        });

        let agent_lease = flow
            .try_acquire_capture(CaptureOwner::Agent, false)
            .expect("Agent lease");
        if agent_lease.owner().should_clear_last_failed() {
            flow.clear_last_failed();
        }
        assert!(agent_lease.mark_listening());
        drop(agent_lease);

        assert!(flow.last_failed().is_some());
        let retry = RetrySlotGuard::claim(&flow)
            .expect("retry_last must be claimable after Agent short tap");
        drop(retry);
    }

    #[test]
    fn arbiter_gates_pill_idle_reset_by_owner_and_pending() {
        let flow = test_flow();
        assert!(flow.can_reset_pill_to_idle(CaptureOwner::Dictation));
        assert!(flow.can_reset_pill_to_idle(CaptureOwner::Agent));

        // While Dictation owns capture, Agent cannot reset pill to idle.
        let dict_lease = flow
            .try_acquire_capture(CaptureOwner::Dictation, false)
            .expect("Dictation lease");
        assert!(flow.can_reset_pill_to_idle(CaptureOwner::Dictation));
        assert!(!flow.can_reset_pill_to_idle(CaptureOwner::Agent));
        drop(dict_lease);

        // While Dictation has pending work ("thinking"), Agent cannot reset pill to idle.
        flow.pending.store(1, Ordering::SeqCst);
        assert!(flow.can_reset_pill_to_idle(CaptureOwner::Dictation));
        assert!(!flow.can_reset_pill_to_idle(CaptureOwner::Agent));
        flow.pending.store(0, Ordering::SeqCst);

        // While Agent owns capture, Dictation cannot reset pill to idle.
        let agent_lease = flow
            .try_acquire_capture(CaptureOwner::Agent, false)
            .expect("Agent lease");
        assert!(flow.can_reset_pill_to_idle(CaptureOwner::Agent));
        assert!(!flow.can_reset_pill_to_idle(CaptureOwner::Dictation));
        drop(agent_lease);
    }

    #[test]
    fn flow_copy_yields_on_current_thread_runtime_while_actor_blocks() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("current-thread tokio runtime");

        rt.block_on(async {
            let (started_tx, started_rx) = tokio::sync::oneshot::channel::<()>();
            let (release_tx, release_rx) = mpsc::channel::<()>();

            let copy_task = tokio::spawn(run_flow_copy(move || {
                let _ = started_tx.send(());
                release_rx.recv().is_ok()
            }));

            // Wait until the blocking copy worker is actively blocked.
            started_rx.await.expect("blocking copy worker started");

            // Another task on the same current-thread runtime must run immediately
            // without waiting for the blocked copy call to return.
            let progressed = Arc::new(AtomicBool::new(false));
            let progressed_flag = progressed.clone();
            let ui_task = tokio::spawn(async move {
                progressed_flag.store(true, Ordering::SeqCst);
            });
            ui_task.await.expect("concurrent UI task must not starve");
            assert!(progressed.load(Ordering::SeqCst));
            assert!(!copy_task.is_finished());

            release_tx.send(()).expect("release blocked copy worker");
            assert!(copy_task.await.expect("copy task join"));

            // Join errors (e.g. panic in blocking worker) resolve safely to false.
            let panicked = run_flow_copy(|| panic!("simulated clipboard worker panic")).await;
            assert!(!panicked);
        });
    }

    #[test]
    fn overlapping_mic_test_stop_cancels_pending_start_without_storing_stale_test() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("current-thread tokio runtime");

        rt.block_on(async {
            let flow = Arc::new(test_flow());
            let (open_started_tx, open_started_rx) = tokio::sync::oneshot::channel::<()>();
            let (release_open_tx, release_open_rx) = mpsc::channel::<()>();
            let shutdown_called = Arc::new(AtomicBool::new(false));
            let shutdown_flag = shutdown_called.clone();

            let start_task = tokio::spawn(run_mic_test_start(
                flow.clone(),
                || {},
                move |_generation| {
                    let _ = open_started_tx.send(());
                    let _ = release_open_rx.recv();
                    Ok(Some(MicTest {
                        stop: Arc::new(AtomicBool::new(false)),
                        stop_capture: Some(Box::new(move || {
                            shutdown_flag.store(true, Ordering::SeqCst);
                        })),
                        thread: None,
                    }))
                },
            ));

            // Wait until the blocking Capture::start worker is in flight.
            open_started_rx.await.expect("mic open worker started");
            assert!(!start_task.is_finished());

            // An overlapping stop must run immediately on the current-thread runtime
            // while the start worker is blocked, advancing the generation counter.
            let gen_before_stop = flow.mic_test_gen.load(Ordering::SeqCst);
            run_mic_test_stop(flow.clone(), || {}).await;
            assert_eq!(
                flow.mic_test_gen.load(Ordering::SeqCst),
                gen_before_stop.wrapping_add(1)
            );

            // Release the blocked open worker: it must shut down the stale MicTest
            // immediately and leave flow.mic_test empty.
            release_open_tx.send(()).expect("release mic open worker");
            assert_eq!(start_task.await.expect("start task join"), Ok(()));
            assert!(
                shutdown_called.load(Ordering::SeqCst),
                "stale MicTest capture must be shut down when generation changed"
            );
            assert!(
                flow.mic_test.lock_or_recover().is_none(),
                "stale MicTest must not be stored after overlapping stop"
            );
        });
    }

    #[test]
    fn is_terminal_excludes_windows_and_common_terminals_from_ctrl_c_probe() {
        for app in [
            "windowsterminal",
            "WindowsTerminal",
            "wt",
            "conhost",
            "cmd",
            "powershell",
            "pwsh",
            "alacritty",
            "wezterm-gui",
            "mintty",
            "git-bash",
            "wsl",
            "kitty",
            "warp",
        ] {
            assert!(is_terminal(app), "expected terminal: {app}");
            assert!(!paste_uses_shift(app), "Windows paste stays Ctrl+V: {app}");
        }
        for app in [
            "notepad", "chrome", "msedge", "slack", "outlook", "code", "discord",
        ] {
            assert!(!is_terminal(app), "expected non-terminal: {app}");
        }
    }

    #[test]
    fn b1_clipboard_failed_and_fallback_omit_history_when_keep_days_is_zero() {
        let zero = clipboard_failed_alert(0);
        assert_eq!(
            zero.text,
            "Não foi possível copiar para a área de transferência. O último ditado ficou só na memória até o próximo ditado ou até fechar o Lumen."
        );
        assert_eq!(zero.primary, Some(("Copiar de novo".into(), "copyLast")));
        assert_eq!(zero.secondary, None);
        assert_eq!(delivery_fallback_secondary(0), None);

        for keep_days in [-1, 30] {
            let kept = clipboard_failed_alert(keep_days);
            assert_eq!(
                kept.text,
                "Não foi possível copiar para a área de transferência. O texto foi salvo no histórico."
            );
            assert_eq!(kept.primary, Some(("Copiar de novo".into(), "copyLast")));
            assert_eq!(
                kept.secondary,
                Some(("Ver histórico".into(), "openHistory"))
            );
            assert_eq!(
                delivery_fallback_secondary(keep_days),
                Some(("Ver histórico".into(), "openHistory"))
            );
        }
    }

    #[test]
    fn b5a_sync_preview_slot_instantiates_when_enabled_mid_dictation_and_clears_when_disabled() {
        let mut slot: Option<live_preview::Preview> = None;
        assert!(!sync_preview_slot(
            &mut slot,
            true,
            DictationProfile::Whisper,
            false
        ));
        assert!(slot.is_some());

        // Calling again while already enabled preserves existing preview instance.
        assert!(!sync_preview_slot(
            &mut slot,
            true,
            DictationProfile::Whisper,
            false
        ));
        assert!(slot.is_some());

        // Disabling clears the slot and tells caller to clear pill live_preview.
        assert!(sync_preview_slot(
            &mut slot,
            false,
            DictationProfile::Whisper,
            false
        ));
        assert!(slot.is_none());
    }

    #[test]
    fn audio_path_resolution_releases_store_lock_before_blocking_io() {
        let dir = std::env::temp_dir().join(format!(
            "lumen-flow-lock-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let store_mutex = Arc::new(Mutex::new(Store::load_from(dir.clone())));
        let audio_path = {
            let guard = store_mutex.lock_or_recover();
            guard.resolve_audio_path("entry-concurrent").unwrap()
        };
        // Another thread can immediately acquire the store lock while blocking read executes.
        let store_clone = Arc::clone(&store_mutex);
        let handle = std::thread::spawn(move || {
            let guard = store_clone
                .try_lock()
                .expect("flow.store mutex should not be held during blocking audio I/O");
            guard.audio_dir()
        });
        let err = store::read_audio_pcm_at(&audio_path).unwrap_err();
        assert_eq!(err, "Áudio não encontrado para este ditado.");
        assert_eq!(handle.join().unwrap(), dir.join("audio"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
