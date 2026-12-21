// The words go where you type: onto the clipboard (kept out of the clipboard
// history and the cloud), then Ctrl+V in the app in front. They stay on the
// clipboard, so Ctrl+V pastes them again anywhere.

use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use arboard::Clipboard;

/// Backoff delays (ms) between retries when `arboard::Error::ClipboardOccupied` occurs.
/// First attempt has 0 ms wait; total retry wait is capped at 100 ms (5 attempts total).
const CLIPBOARD_RETRY_BACKOFF_MS: &[u64] = &[10, 15, 25, 50];

#[derive(Debug)]
struct RetryOutcome<T> {
    result: Result<T, arboard::Error>,
    retries: usize,
    waited_ms: u64,
}

#[derive(Debug)]
struct GuardedRetryOutcome<T> {
    outcome: RetryOutcome<T>,
    aborted: bool,
}

fn retry_occupied_guarded<T>(
    mut op: impl FnMut() -> Result<T, arboard::Error>,
    mut sleep: impl FnMut(u64),
    mut should_continue: impl FnMut() -> bool,
) -> GuardedRetryOutcome<T> {
    let mut retries = 0usize;
    let mut waited_ms = 0u64;
    if !should_continue() {
        return GuardedRetryOutcome {
            outcome: RetryOutcome {
                result: Err(arboard::Error::ClipboardOccupied),
                retries: 0,
                waited_ms: 0,
            },
            aborted: true,
        };
    }
    let mut result = op();
    for &delay in CLIPBOARD_RETRY_BACKOFF_MS {
        if !matches!(result, Err(arboard::Error::ClipboardOccupied)) {
            break;
        }
        sleep(delay);
        waited_ms += delay;
        if !should_continue() {
            return GuardedRetryOutcome {
                outcome: RetryOutcome {
                    result,
                    retries,
                    waited_ms,
                },
                aborted: true,
            };
        }
        retries += 1;
        result = op();
    }
    GuardedRetryOutcome {
        outcome: RetryOutcome {
            result,
            retries,
            waited_ms,
        },
        aborted: false,
    }
}

fn retry_occupied<T>(
    op: impl FnMut() -> Result<T, arboard::Error>,
    sleep: impl FnMut(u64),
) -> RetryOutcome<T> {
    retry_occupied_guarded(op, sleep, || true).outcome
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
    use arboard::SetExtWindows;
    clipboard
        .set()
        .exclude_from_history()
        .exclude_from_cloud()
        .text(text.to_string())
}

/// Copies `text` and leaves it there (the dictation could not be pasted).
pub fn copy(text: &str) -> bool {
    delivery_actor().copy(text.to_string())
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
    delivery_actor().paste(text.to_string(), shift)
}

/// Callback checked inside the delivery actor before touching the clipboard and right before `send_paste`.
pub type CancelCheck = Arc<dyn Fn() -> bool + Send + Sync>;

/// Submits a dictation delivery to the dedicated serialized delivery actor and awaits its reply.
#[allow(clippy::too_many_arguments)]
pub fn deliver_system(
    text: &str,
    shift: bool,
    target: Option<&str>,
    window: Option<u64>,
    keep_dictated: bool,
    keys: Vec<String>,
    cancelled: Option<CancelCheck>,
    cursor_back: usize,
) -> (Delivery, Restore) {
    delivery_actor().deliver_ex_with_cursor(
        text.to_string(),
        shift,
        target.map(str::to_string),
        window,
        keep_dictated,
        keys,
        cancelled,
        cursor_back,
    )
}

/// Lê o texto atual da área de transferência do usuário reutilizando a sessão ativa do ator de entrega.
pub fn read_clipboard_text_system() -> Option<String> {
    delivery_actor().read_clipboard_text()
}

/// Submits a focus-guarded "Paste again" request to the dedicated serialized delivery actor.
pub fn deliver_again_system(
    text: &str,
    shift: bool,
    keep_dictated: bool,
    keys: Vec<String>,
) -> (Delivery, Restore) {
    delivery_actor().deliver_again(text.to_string(), shift, keep_dictated, keys)
}

/// Submits a clipboard-guarded `Ctrl+C` selection probe to the dedicated serialized delivery actor.
pub fn probe_selection_system(
    target: Option<&str>,
    window: Option<u64>,
    terminal: bool,
    budget_ms: u64,
) -> SelectionProbe {
    delivery_actor().probe_selection(target.map(str::to_string), window, terminal, budget_ms)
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
    /// Clipboard could not be read (e.g. `ClipboardOccupied` after bounded retries).
    /// Kept distinct from `Other` so prior text is not discarded and no false
    /// "image or files" notice is displayed.
    Unknown,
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

/// Tracks the user's original pre-dictation clipboard across chained deliveries
/// inside the dedicated delivery actor thread.
#[derive(Debug, Clone, PartialEq, Eq)]
struct OriginalClipboardSession {
    saved: Saved,
    dictated_text: String,
    seq_after_write: Option<u32>,
    deadline: Instant,
    scheduled_at: Instant,
}

enum ActorCommand {
    DeliverEx {
        text: String,
        shift: bool,
        target: Option<String>,
        window: Option<u64>,
        keep_dictated: bool,
        keys: Vec<String>,
        cancelled: Option<CancelCheck>,
        cursor_back: usize,
        reply: mpsc::Sender<(Delivery, Restore)>,
    },
    DeliverAgain {
        text: String,
        shift: bool,
        keep_dictated: bool,
        keys: Vec<String>,
        reply: mpsc::Sender<(Delivery, Restore)>,
    },
    Paste {
        text: String,
        shift: bool,
        reply: mpsc::Sender<Outcome>,
    },
    Copy {
        text: String,
        reply: mpsc::Sender<bool>,
    },
    ProbeSelection {
        target: Option<String>,
        window: Option<u64>,
        terminal: bool,
        budget_ms: u64,
        reply: mpsc::Sender<SelectionProbe>,
    },
    ReadClipboardText {
        reply: mpsc::Sender<Option<String>>,
    },
    CancelPendingRestore {
        ack: Option<mpsc::Sender<()>>,
    },
}

trait ActorBackend: Env + Send + 'static {
    fn set_request_context(&mut self, _keys: Vec<String>, _cancelled: Option<CancelCheck>) {}
    fn clear_request_context(&mut self) {}
    fn on_deferred_restore(&mut self, _result: Restore, _elapsed_ms: u128) {}
}

struct ActorEnvAdapter<'a, E: Env> {
    inner: &'a mut E,
    session: &'a mut Option<OriginalClipboardSession>,
    restore_delay_ms: u64,
    cancelled: Option<&'a CancelCheck>,
}

impl<E: Env> Env for ActorEnvAdapter<'_, E> {
    fn begin_delivery(&mut self) {
        self.inner.begin_delivery();
    }
    fn begin_suppress(&mut self) {
        self.inner.begin_suppress();
    }
    fn end_suppress(&mut self) {
        self.inner.end_suppress();
    }
    fn save_clipboard(&mut self) -> Saved {
        if let Some(active) = self.session.as_ref() {
            if is_clipboard_still_ours(self.inner, active.seq_after_write, &active.dictated_text) {
                return active.saved.clone();
            }
            // The user modified the clipboard between takes; discard the stale session.
            *self.session = None;
        }
        self.inner.save_clipboard()
    }
    fn current_text(&mut self) -> Option<String> {
        self.inner.current_text()
    }
    fn clipboard_sequence(&mut self) -> Option<u32> {
        self.inner.clipboard_sequence()
    }
    fn set_text(&mut self, text: &str) -> bool {
        let ok = self.inner.set_text(text);
        if ok {
            // Once we overwrite the clipboard, any prior deferred restore is superseded
            // until (and unless) this delivery schedules a refreshed deadline.
            *self.session = None;
        }
        ok
    }
    fn clear(&mut self) -> bool {
        let ok = self.inner.clear();
        if ok {
            *self.session = None;
        }
        ok
    }
    fn restore_clipboard(&mut self, saved: &Saved, expected_seq: Option<u32>) -> Restore {
        self.inner.restore_clipboard(saved, expected_seq)
    }
    fn wait_released(&mut self) -> bool {
        self.inner.wait_released()
    }
    fn front_id(&mut self) -> Option<String> {
        self.inner.front_id()
    }
    fn front_window(&mut self) -> Option<u64> {
        self.inner.front_window()
    }
    fn target_elevated(&mut self) -> bool {
        self.inner.target_elevated()
    }
    fn front_target(&mut self) -> (Option<String>, Option<u64>) {
        self.inner.front_target()
    }
    fn requires_target(&self) -> bool {
        self.inner.requires_target()
    }
    fn in_menu_mode(&mut self) -> bool {
        self.inner.in_menu_mode()
    }
    fn incompatible_copy_modifier_held(&mut self) -> bool {
        self.inner.incompatible_copy_modifier_held()
    }
    fn send_paste(&mut self, shift: bool) -> Result<(), String> {
        self.inner.send_paste(shift)
    }
    fn send_left(&mut self, count: usize) -> Result<(), String> {
        self.inner.send_left(count)
    }
    fn send_copy(&mut self) -> Result<(), String> {
        self.inner.send_copy()
    }
    fn cancelled(&mut self) -> bool {
        self.cancelled.is_some_and(|f| f()) || self.inner.cancelled()
    }
    fn sleep(&mut self, ms: u64) {
        self.inner.sleep(ms);
    }
    fn schedule_restore(&mut self, pending: PendingRestore) -> Option<Restore> {
        let now = Instant::now();
        *self.session = Some(OriginalClipboardSession {
            saved: pending.saved,
            dictated_text: pending.dictated_text,
            seq_after_write: pending.seq_after_write,
            deadline: now + Duration::from_millis(self.restore_delay_ms),
            scheduled_at: now,
        });
        None
    }
    fn note(&mut self, message: &str) {
        self.inner.note(message);
    }
}

fn execute_paste<E: Env>(env: &mut E, text: &str, shift: bool) -> Outcome {
    let scope = SuppressScope::enter(env);
    if !scope.env.set_text(text) {
        return Outcome::Failed;
    }
    // Give the clipboard a moment to be announced before the app reads it.
    scope.env.sleep(ANNOUNCE_DELAY_MS);
    if scope.env.target_elevated() {
        scope.env.note("paste skipped, target_elevated=true");
        return Outcome::Copied;
    }
    if let Err(err) = scope.env.send_paste(shift) {
        scope.env.note(&format!("paste keystroke failed: {err}"));
        return Outcome::Copied;
    }
    Outcome::Pasted
}

fn run_actor_deferred_restore<E: ActorBackend>(env: &mut E, session: OriginalClipboardSession) {
    let pending = PendingRestore {
        saved: session.saved,
        dictated_text: session.dictated_text,
        seq_after_write: session.seq_after_write,
        delay_ms: 0,
    };
    let result = execute_restore(env, &pending);
    env.on_deferred_restore(result, session.scheduled_at.elapsed().as_millis());
}

fn wait_for_paste_settle<E: Env>(
    env: &mut E,
    settle_until: &mut Option<Instant>,
    cancelled: Option<&CancelCheck>,
) -> bool {
    if cancelled.is_some_and(|f| f()) {
        return true;
    }
    let Some(deadline) = *settle_until else {
        return false;
    };
    let started = Instant::now();
    let Some(remaining) = deadline.checked_duration_since(started) else {
        *settle_until = None;
        return false;
    };
    if remaining.is_zero() {
        *settle_until = None;
        return false;
    }

    loop {
        if cancelled.is_some_and(|f| f()) {
            let waited_ms = started.elapsed().as_millis();
            env.note(&format!(
                "paste settle wait waited_ms={waited_ms} cancelled=true"
            ));
            return true;
        }
        let rem = deadline.saturating_duration_since(Instant::now());
        if rem.is_zero() {
            break;
        }
        let slice = if cancelled.is_some() {
            rem.min(Duration::from_millis(SETTLE_CANCEL_POLL_MS))
        } else {
            rem
        };
        std::thread::sleep(slice);
    }

    *settle_until = None;
    let waited_ms = started.elapsed().as_millis();
    env.note(&format!("paste settle wait waited_ms={waited_ms}"));
    cancelled.is_some_and(|f| f())
}

fn run_delivery_actor_loop<E: ActorBackend>(
    mut env: E,
    rx: mpsc::Receiver<ActorCommand>,
    restore_delay_ms: u64,
    post_paste_settle_ms: u64,
) {
    let mut session: Option<OriginalClipboardSession> = None;
    let mut settle_until: Option<Instant> = None;
    loop {
        let cmd = match session.as_ref() {
            Some(active) => {
                let now = Instant::now();
                match active.deadline.checked_duration_since(now) {
                    Some(remaining) if !remaining.is_zero() => match rx.recv_timeout(remaining) {
                        Ok(cmd) => cmd,
                        Err(RecvTimeoutError::Timeout) => {
                            if let Some(expired) = session.take() {
                                run_actor_deferred_restore(&mut env, expired);
                            }
                            continue;
                        }
                        Err(RecvTimeoutError::Disconnected) => break,
                    },
                    _ => {
                        if let Some(expired) = session.take() {
                            run_actor_deferred_restore(&mut env, expired);
                        }
                        continue;
                    }
                }
            }
            None => match rx.recv() {
                Ok(cmd) => cmd,
                Err(_) => break,
            },
        };

        match cmd {
            ActorCommand::DeliverEx {
                text,
                shift,
                target,
                window,
                keep_dictated,
                keys,
                cancelled,
                cursor_back,
                reply,
            } => {
                if wait_for_paste_settle(&mut env, &mut settle_until, cancelled.as_ref()) {
                    let _ = reply.send((Delivery::Cancelled, Restore::NotApplicable));
                    continue;
                }
                env.set_request_context(keys, cancelled.clone());
                let res = {
                    let mut adapter = ActorEnvAdapter {
                        inner: &mut env,
                        session: &mut session,
                        restore_delay_ms,
                        cancelled: cancelled.as_ref(),
                    };
                    deliver_ex_with_cursor(
                        &mut adapter,
                        &text,
                        shift,
                        target.as_deref(),
                        window,
                        keep_dictated,
                        cursor_back,
                    )
                };
                env.clear_request_context();
                let _ = reply.send(res);
                if res.0 == Delivery::Sent && post_paste_settle_ms > 0 {
                    settle_until =
                        Some(Instant::now() + Duration::from_millis(post_paste_settle_ms));
                }
            }
            ActorCommand::DeliverAgain {
                text,
                shift,
                keep_dictated,
                keys,
                reply,
            } => {
                wait_for_paste_settle(&mut env, &mut settle_until, None);
                env.set_request_context(keys, None);
                let res = {
                    let mut adapter = ActorEnvAdapter {
                        inner: &mut env,
                        session: &mut session,
                        restore_delay_ms,
                        cancelled: None,
                    };
                    deliver_again(&mut adapter, &text, shift, keep_dictated)
                };
                env.clear_request_context();
                let _ = reply.send(res);
                if res.0 == Delivery::Sent && post_paste_settle_ms > 0 {
                    settle_until =
                        Some(Instant::now() + Duration::from_millis(post_paste_settle_ms));
                }
            }
            ActorCommand::Paste { text, shift, reply } => {
                wait_for_paste_settle(&mut env, &mut settle_until, None);
                session = None;
                let res = execute_paste(&mut env, &text, shift);
                let _ = reply.send(res);
                if res == Outcome::Pasted && post_paste_settle_ms > 0 {
                    settle_until =
                        Some(Instant::now() + Duration::from_millis(post_paste_settle_ms));
                }
            }
            ActorCommand::Copy { text, reply } => {
                wait_for_paste_settle(&mut env, &mut settle_until, None);
                session = None;
                let scope = SuppressScope::enter(&mut env);
                let ok = scope.env.set_text(&text);
                drop(scope);
                let _ = reply.send(ok);
            }
            ActorCommand::ProbeSelection {
                target,
                window,
                terminal,
                budget_ms,
                reply,
            } => {
                if settle_until.is_some_and(|deadline| Instant::now() < deadline) {
                    let _ = reply.send(SelectionProbe::SkippedTimeout);
                    continue;
                }
                let res = {
                    let mut adapter = ActorEnvAdapter {
                        inner: &mut env,
                        session: &mut session,
                        restore_delay_ms,
                        cancelled: None,
                    };
                    probe_selection_ex(&mut adapter, target.as_deref(), window, terminal, budget_ms)
                };
                let _ = reply.send(res);
            }
            ActorCommand::ReadClipboardText { reply } => {
                let mut adapter = ActorEnvAdapter {
                    inner: &mut env,
                    session: &mut session,
                    restore_delay_ms,
                    cancelled: None,
                };
                let text = match adapter.save_clipboard() {
                    Saved::Text(t) => Some(t),
                    Saved::Empty | Saved::Other | Saved::Unknown => None,
                };
                let _ = reply.send(text);
            }
            ActorCommand::CancelPendingRestore { ack } => {
                session = None;
                if let Some(ack) = ack {
                    let _ = ack.send(());
                }
            }
        }
    }
}

/// Handle to the single dedicated delivery and clipboard transaction actor thread.
struct DeliveryActor {
    tx: mpsc::Sender<ActorCommand>,
}

impl DeliveryActor {
    fn spawn_named<E: ActorBackend>(
        name: &str,
        env: E,
        restore_delay_ms: u64,
        post_paste_settle_ms: u64,
    ) -> Self {
        let (tx, rx) = mpsc::channel();
        let _ = std::thread::Builder::new()
            .name(name.into())
            .spawn(move || {
                run_delivery_actor_loop(env, rx, restore_delay_ms, post_paste_settle_ms)
            });
        Self { tx }
    }

    #[cfg(test)]
    #[allow(clippy::too_many_arguments)]
    fn deliver_ex(
        &self,
        text: String,
        shift: bool,
        target: Option<String>,
        window: Option<u64>,
        keep_dictated: bool,
        keys: Vec<String>,
        cancelled: Option<CancelCheck>,
    ) -> (Delivery, Restore) {
        self.deliver_ex_with_cursor(
            text,
            shift,
            target,
            window,
            keep_dictated,
            keys,
            cancelled,
            0,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn deliver_ex_with_cursor(
        &self,
        text: String,
        shift: bool,
        target: Option<String>,
        window: Option<u64>,
        keep_dictated: bool,
        keys: Vec<String>,
        cancelled: Option<CancelCheck>,
        cursor_back: usize,
    ) -> (Delivery, Restore) {
        let (reply_tx, reply_rx) = mpsc::channel();
        if self
            .tx
            .send(ActorCommand::DeliverEx {
                text,
                shift,
                target,
                window,
                keep_dictated,
                keys,
                cancelled,
                cursor_back,
                reply: reply_tx,
            })
            .is_err()
        {
            return (Delivery::ClipboardFailed, Restore::NotApplicable);
        }
        reply_rx
            .recv()
            .unwrap_or((Delivery::ClipboardFailed, Restore::NotApplicable))
    }

    fn read_clipboard_text(&self) -> Option<String> {
        let (reply_tx, reply_rx) = mpsc::channel();
        if self
            .tx
            .send(ActorCommand::ReadClipboardText { reply: reply_tx })
            .is_err()
        {
            return None;
        }
        reply_rx.recv().ok().flatten()
    }

    fn deliver_again(
        &self,
        text: String,
        shift: bool,
        keep_dictated: bool,
        keys: Vec<String>,
    ) -> (Delivery, Restore) {
        let (reply_tx, reply_rx) = mpsc::channel();
        if self
            .tx
            .send(ActorCommand::DeliverAgain {
                text,
                shift,
                keep_dictated,
                keys,
                reply: reply_tx,
            })
            .is_err()
        {
            return (Delivery::ClipboardFailed, Restore::NotApplicable);
        }
        reply_rx
            .recv()
            .unwrap_or((Delivery::ClipboardFailed, Restore::NotApplicable))
    }

    fn paste(&self, text: String, shift: bool) -> Outcome {
        let (reply_tx, reply_rx) = mpsc::channel();
        if self
            .tx
            .send(ActorCommand::Paste {
                text,
                shift,
                reply: reply_tx,
            })
            .is_err()
        {
            return Outcome::Failed;
        }
        reply_rx.recv().unwrap_or(Outcome::Failed)
    }

    fn copy(&self, text: String) -> bool {
        let (reply_tx, reply_rx) = mpsc::channel();
        if self
            .tx
            .send(ActorCommand::Copy {
                text,
                reply: reply_tx,
            })
            .is_err()
        {
            return false;
        }
        reply_rx.recv().unwrap_or(false)
    }

    fn probe_selection(
        &self,
        target: Option<String>,
        window: Option<u64>,
        terminal: bool,
        budget_ms: u64,
    ) -> SelectionProbe {
        let (reply_tx, reply_rx) = mpsc::channel();
        if self
            .tx
            .send(ActorCommand::ProbeSelection {
                target,
                window,
                terminal,
                budget_ms,
                reply: reply_tx,
            })
            .is_err()
        {
            return SelectionProbe::Empty;
        }
        reply_rx.recv().unwrap_or(SelectionProbe::Empty)
    }

    fn cancel_pending_restore(&self) {
        let _ = self
            .tx
            .send(ActorCommand::CancelPendingRestore { ack: None });
    }

    #[cfg(test)]
    fn cancel_pending_restore_sync(&self) {
        let (ack_tx, ack_rx) = mpsc::channel();
        if self
            .tx
            .send(ActorCommand::CancelPendingRestore { ack: Some(ack_tx) })
            .is_ok()
        {
            let _ = ack_rx.recv();
        }
    }
}

fn delivery_actor() -> &'static DeliveryActor {
    static ACTOR: OnceLock<DeliveryActor> = OnceLock::new();
    ACTOR.get_or_init(|| {
        DeliveryActor::spawn_named(
            "lumen-delivery-actor",
            ActorSystemEnv::new(),
            RESTORE_DELAY_MS,
            POST_PASTE_SETTLE_MS,
        )
    })
}

/// Clears any pending deferred clipboard restore (used on `disable`).
pub fn cancel_pending_restore() {
    delivery_actor().cancel_pending_restore();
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
    /// Writes `saved` back to the clipboard during deferred restore, re-verifying
    /// `expected_seq` before every `ClipboardOccupied` retry when supported.
    fn restore_clipboard(&mut self, saved: &Saved, expected_seq: Option<u32>) -> Restore {
        if let (Some(expected), Some(now)) = (expected_seq, self.clipboard_sequence()) {
            if now != expected {
                return Restore::UserCopyKept;
            }
        }
        let ok = match saved {
            Saved::Text(prev) => self.set_text(prev),
            Saved::Empty => self.clear(),
            Saved::Other => return Restore::Unsupported,
            Saved::Unknown => return Restore::NotApplicable,
        };
        if ok {
            Restore::Restored
        } else {
            Restore::NotApplicable
        }
    }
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
    /// `true` when Shift, Alt/AltGr, or Win is held so `Ctrl+C` must not be injected.
    fn incompatible_copy_modifier_held(&mut self) -> bool {
        false
    }
    fn send_paste(&mut self, shift: bool) -> Result<(), String>;
    /// Move o cursor para a esquerda `count` passos após colar um trecho com `{cursor}`.
    fn send_left(&mut self, _count: usize) -> Result<(), String> {
        Ok(())
    }
    /// Sends `Ctrl+C` to copy the current selection during a guarded selection probe.
    fn send_copy(&mut self) -> Result<(), String> {
        Err("copy not supported".into())
    }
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

/// Observable evidence of whether a delivery attempt actually landed in the target field.
///
/// `Delivery::Sent` proves only that the keystroke was sent without an OS API error;
/// it does not prove that the target app inserted the text into its field.
#[allow(dead_code)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DeliveryEvidence {
    /// Observable evidence confirms the text appeared in the authorized target field.
    Confirmed,
    /// Keystroke was sent, but the target app does not expose safe verification
    /// (UI should display: `"Colagem enviada, confira o campo"`).
    Unverifiable,
    /// No keystroke was sent.
    NotSent,
}

/// Maps a `Delivery` status and an optional field observation (`observed_match`)
/// into `DeliveryEvidence`.
#[allow(dead_code)]
pub fn delivery_evidence_for(delivery: Delivery, observed_match: Option<bool>) -> DeliveryEvidence {
    if delivery != Delivery::Sent {
        return DeliveryEvidence::NotSent;
    }
    match observed_match {
        Some(true) => DeliveryEvidence::Confirmed,
        Some(false) | None => DeliveryEvidence::Unverifiable,
    }
}

/// Time the target gets to read the clipboard before the user's is put back (deferred off-thread).
const RESTORE_DELAY_MS: u64 = 1100;
/// Minimum time the target gets to read `CF_UNICODETEXT` after `SendInput` releases Ctrl+V
/// before a subsequent clipboard write runs on the delivery actor.
const POST_PASTE_SETTLE_MS: u64 = 150;
/// Poll slice while waiting for `POST_PASTE_SETTLE_MS` on a cancellable delivery.
const SETTLE_CANCEL_POLL_MS: u64 = 10;
/// Poll slice while waiting for `GetClipboardSequenceNumber` to advance after `Ctrl+C`.
const PROBE_POLL_STEP_MS: u64 = 10;
const ANNOUNCE_DELAY_MS: u64 = 40;
/// Pausa curta após `send_paste` antes de mover o cursor com `VK_LEFT`.
const CURSOR_MOVE_DELAY_MS: u64 = 20;
/// Limite máximo de passos `VK_LEFT` enviados após colar um trecho com `{cursor}`.
pub const MAX_CURSOR_BACK_STEPS: usize = 256;

/// Outcome of the clipboard-guarded `Ctrl+C` selection probe.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SelectionProbe {
    /// Selected text was captured and the user's previous clipboard was restored.
    Captured(String),
    /// No selection was copied (clipboard sequence did not advance or selection was whitespace).
    Empty,
    /// Skipped because the foreground app is a terminal (never send `Ctrl+C`).
    SkippedTerminal,
    /// Skipped because the foreground target is missing (Lumen/desktop) or changed.
    SkippedTarget,
    /// Skipped because the foreground window is elevated.
    SkippedElevated,
    /// Skipped because the foreground thread is in menu mode.
    SkippedMenu,
    /// Skipped because an incompatible modifier (Shift, Alt/AltGr, or Win) is held.
    SkippedModifierHeld,
    /// Skipped because the clipboard holds non-text data (`Saved::Other`).
    SkippedNonTextClipboard,
    /// Skipped because the capture budget was exhausted or a prior paste was still settling.
    SkippedTimeout,
    /// Sending `Ctrl+C` failed.
    KeystrokeFailed,
}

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
    match pending.saved {
        Saved::Other => return Restore::Unsupported,
        Saved::Unknown => return Restore::NotApplicable,
        Saved::Empty | Saved::Text(_) => {}
    }
    let still_ours = is_clipboard_still_ours(env, pending.seq_after_write, &pending.dictated_text);
    if !still_ours {
        return Restore::UserCopyKept;
    }
    let scope = SuppressScope::enter(env);
    let result = scope
        .env
        .restore_clipboard(&pending.saved, pending.seq_after_write);
    drop(scope);
    result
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
    deliver_ex_with_cursor(env, text, shift, target, window, keep_dictated, 0)
}

/// Como `deliver_ex`, mas opcionalmente recua o cursor `cursor_back` passos (limitado a
/// `MAX_CURSOR_BACK_STEPS`) quando `shift` é falso. Falha em `send_left` não impede a restauração.
pub fn deliver_ex_with_cursor<E: Env>(
    env: &mut E,
    text: &str,
    shift: bool,
    target: Option<&str>,
    window: Option<u64>,
    keep_dictated: bool,
    cursor_back: usize,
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
        if saved == Saved::Unknown {
            scope
                .env
                .note("paste aborted: clipboard unreadable/occupied before write");
            return (Delivery::ClipboardFailed, Restore::NotApplicable);
        }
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
        // Single-shot keystroke dispatch: never auto-retry `send_paste` on failure or
        // on any post-send restoration error (avoids duplicate insertion on uncertain delivery).
        if scope.env.send_paste(shift).is_err() {
            return (Delivery::KeystrokeFailed, Restore::NotApplicable);
        }
        if cursor_back > 0 && !shift {
            let steps = cursor_back.min(MAX_CURSOR_BACK_STEPS);
            scope.env.sleep(CURSOR_MOVE_DELAY_MS);
            if let Err(err) = scope.env.send_left(steps) {
                scope
                    .env
                    .note(&format!("paste cursor move failed steps={steps}: {err}"));
            }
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

/// Focus-guarded "Paste again": captures `(app, window)` atomically via
/// `front_target()` and applies the same shell filtering as normal dictation.
/// Skips keystroke injection when both filtered `target` and `window` are
/// `None` (Lumen itself, Wayland, non-UWP desktop shells, or UWP without a
/// window), copying `text` to the clipboard for a manual Ctrl+V instead.
/// Otherwise delegates to `deliver_ex` (including UWP `applicationframehost`
/// and elevated `None`-app windows) with its focus and elevation guards.
pub fn deliver_again<E: Env>(
    env: &mut E,
    text: &str,
    shift: bool,
    keep_dictated: bool,
) -> (Delivery, Restore) {
    let (raw_id, raw_window) = env.front_target();
    let (target, window) = super::filter_foreground_id_target(raw_id, raw_window);
    if target.is_none() && window.is_none() {
        env.begin_delivery();
        let scope = SuppressScope::enter(env);
        if !scope.env.set_text(text) {
            return (Delivery::ClipboardFailed, Restore::NotApplicable);
        }
        return (Delivery::WindowChanged, Restore::NotApplicable);
    }
    deliver_ex(env, text, shift, target.as_deref(), window, keep_dictated)
}

/// Clipboard-guarded `Ctrl+C` selection probe: reads highlighted text from a non-terminal
/// foreground window using `SuppressScope`, `save_clipboard`, and `GetClipboardSequenceNumber`,
/// restoring the user's previous clipboard immediately before returning.
pub fn probe_selection_ex<E: Env>(
    env: &mut E,
    target: Option<&str>,
    window: Option<u64>,
    terminal: bool,
    budget_ms: u64,
) -> SelectionProbe {
    if terminal {
        return SelectionProbe::SkippedTerminal;
    }
    if budget_ms == 0 {
        return SelectionProbe::SkippedTimeout;
    }
    if env.incompatible_copy_modifier_held() {
        return SelectionProbe::SkippedModifierHeld;
    }
    if target.is_none() && window.is_none() {
        return SelectionProbe::SkippedTarget;
    }
    let (cur_id, cur_win) = env.front_target();
    let front_changed = target.is_some_and(|t| cur_id.as_deref() != Some(t))
        || window.is_some_and(|w| cur_win != Some(w));
    if front_changed {
        return SelectionProbe::SkippedTarget;
    }
    if env.target_elevated() {
        return SelectionProbe::SkippedElevated;
    }
    if env.in_menu_mode() {
        return SelectionProbe::SkippedMenu;
    }
    let scope = SuppressScope::enter(env);
    let saved = scope.env.save_clipboard();
    if saved == Saved::Other {
        return SelectionProbe::SkippedNonTextClipboard;
    }
    if saved == Saved::Unknown {
        return SelectionProbe::SkippedTimeout;
    }
    let seq_before = scope.env.clipboard_sequence();
    if scope.env.send_copy().is_err() {
        return SelectionProbe::KeystrokeFailed;
    }
    let mut waited = 0u64;
    let mut changed = false;
    while waited < budget_ms {
        let step = PROBE_POLL_STEP_MS.min(budget_ms - waited);
        scope.env.sleep(step);
        waited += step;
        match (seq_before, scope.env.clipboard_sequence()) {
            (Some(before), Some(now)) if now != before => {
                changed = true;
                break;
            }
            (Some(_), Some(_)) => {}
            _ => {
                changed = true;
                break;
            }
        }
    }
    if !changed {
        if let (Some(before), Some(now)) = (seq_before, scope.env.clipboard_sequence()) {
            if now != before {
                let _ = put_back(scope.env, saved);
            }
        }
        return SelectionProbe::Empty;
    }
    let copied = scope.env.current_text();
    let _ = put_back(scope.env, saved);
    match copied {
        Some(text) if !text.trim().is_empty() => SelectionProbe::Captured(text),
        _ => SelectionProbe::Empty,
    }
}

fn put_back<E: Env>(env: &mut E, saved: Saved) -> bool {
    match saved {
        Saved::Text(prev) => env.set_text(&prev),
        Saved::Empty => env.clear(),
        Saved::Other | Saved::Unknown => false,
    }
}

/// Reads what `get_text` said. arboard answers `ContentNotAvailable` both for
/// an empty clipboard and for one holding an image or files, so that answer is
/// only "empty" when nothing else is there (`other_present`).
/// `ClipboardOccupied` (or other read errors) becomes `Saved::Unknown` so it
/// is never mistaken for `Saved::Other`.
fn classify(read: Result<String, arboard::Error>, other_present: impl FnOnce() -> bool) -> Saved {
    match read {
        Ok(t) if t.is_empty() => Saved::Empty,
        Ok(t) => Saved::Text(t),
        Err(arboard::Error::ContentNotAvailable) if !other_present() => Saved::Empty,
        Err(arboard::Error::ContentNotAvailable) => Saved::Other,
        Err(arboard::Error::ClipboardOccupied) | Err(_) => Saved::Unknown,
    }
}

/// Is any non-text format on the clipboard (image, files, app data)?
fn has_non_text(_c: &mut Clipboard) -> bool {
    // Counts formats without opening the clipboard; text was already ruled out.
    unsafe { windows::Win32::System::DataExchange::CountClipboardFormats() > 0 }
}

/// The real OS environment, owned exclusively by the dedicated delivery actor thread:
/// arboard `Clipboard` (one instance for the app's whole life), `SendInput`, and `GetForegroundWindow`.
struct ActorSystemEnv {
    clipboard: Option<Clipboard>,
    keys: Vec<String>,
    cancelled: Option<CancelCheck>,
    suppression: Option<crate::clipboard::WatchSuppression>,
}

impl ActorSystemEnv {
    fn new() -> Self {
        Self {
            clipboard: None,
            keys: Vec::new(),
            cancelled: None,
            suppression: None,
        }
    }

    fn with_clipboard<T>(&mut self, f: impl FnOnce(&mut Clipboard) -> T) -> Option<T> {
        if self.clipboard.is_none() {
            self.clipboard = Clipboard::new().ok();
        }
        self.clipboard.as_mut().map(f)
    }

    fn set_text_phase(&mut self, phase: &str, text: &str) -> bool {
        let ok = self
            .with_clipboard(|c| {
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

    fn clear_phase(&mut self, phase: &str) -> bool {
        let ok = self
            .with_clipboard(|c| {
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

    fn restore_guarded_op(
        &mut self,
        phase: &str,
        expected_seq: Option<u32>,
        mut op: impl FnMut(&mut Clipboard) -> Result<(), arboard::Error>,
    ) -> Restore {
        let Some(guarded) = self.with_clipboard(|c| {
            let guarded = retry_occupied_guarded(
                || op(c),
                |ms| std::thread::sleep(Duration::from_millis(ms)),
                || match (expected_seq, crate::clipboard::sequence()) {
                    (Some(expected), Some(now)) => now == expected,
                    _ => true,
                },
            );
            if !guarded.aborted {
                log_clipboard_retry(phase, &guarded.outcome);
            }
            guarded
        }) else {
            return Restore::NotApplicable;
        };
        if guarded.aborted {
            return Restore::UserCopyKept;
        }
        if guarded.outcome.result.is_ok() {
            crate::clipboard::mark_own();
            Restore::Restored
        } else {
            Restore::NotApplicable
        }
    }
}

impl ActorBackend for ActorSystemEnv {
    fn set_request_context(&mut self, keys: Vec<String>, cancelled: Option<CancelCheck>) {
        self.keys = keys;
        self.cancelled = cancelled;
    }

    fn clear_request_context(&mut self) {
        self.keys.clear();
        self.cancelled = None;
    }

    fn on_deferred_restore(&mut self, result: Restore, elapsed_ms: u128) {
        let seq_changed = result == Restore::UserCopyKept;
        crate::log::line(format!(
            "flow: clipboard restore result={result:?} seq_changed={seq_changed} elapsed_ms={elapsed_ms}"
        ));
    }
}

impl Env for ActorSystemEnv {
    fn begin_suppress(&mut self) {
        self.suppression = Some(crate::clipboard::suppress_watch());
    }
    fn end_suppress(&mut self) {
        self.suppression = None;
    }
    fn save_clipboard(&mut self) -> Saved {
        self.with_clipboard(|c| {
            let outcome = retry_occupied(
                || c.get_text(),
                |ms| std::thread::sleep(Duration::from_millis(ms)),
            );
            if outcome.retries > 0 {
                log_clipboard_retry("save", &outcome);
            }
            classify(outcome.result, || has_non_text(c))
        })
        .unwrap_or(Saved::Unknown)
    }
    fn current_text(&mut self) -> Option<String> {
        self.with_clipboard(|c| {
            let outcome = retry_occupied(
                || c.get_text(),
                |ms| std::thread::sleep(Duration::from_millis(ms)),
            );
            if outcome.retries > 0 {
                log_clipboard_retry("current_text", &outcome);
            }
            outcome.result.ok()
        })
        .flatten()
    }
    fn clipboard_sequence(&mut self) -> Option<u32> {
        crate::clipboard::sequence()
    }
    fn set_text(&mut self, text: &str) -> bool {
        self.set_text_phase("set_text", text)
    }
    fn clear(&mut self) -> bool {
        self.clear_phase("clear")
    }
    fn restore_clipboard(&mut self, saved: &Saved, expected_seq: Option<u32>) -> Restore {
        match saved {
            Saved::Text(prev) => {
                self.restore_guarded_op("restore_set", expected_seq, |c| set_text(c, prev))
            }
            Saved::Empty => self.restore_guarded_op("restore_clear", expected_seq, |c| c.clear()),
            Saved::Other => Restore::Unsupported,
            Saved::Unknown => Restore::NotApplicable,
        }
    }
    fn wait_released(&mut self) -> bool {
        super::os::wait_key_released(&self.keys)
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
        true
    }
    fn in_menu_mode(&mut self) -> bool {
        super::os::foreground_in_menu_mode()
    }
    fn incompatible_copy_modifier_held(&mut self) -> bool {
        super::os::has_incompatible_copy_modifiers()
    }
    fn send_paste(&mut self, shift: bool) -> Result<(), String> {
        super::os::send_paste(shift)
    }
    fn send_left(&mut self, count: usize) -> Result<(), String> {
        super::os::send_left(count)
    }
    fn send_copy(&mut self) -> Result<(), String> {
        super::os::send_copy()
    }
    fn cancelled(&mut self) -> bool {
        self.cancelled.as_ref().is_some_and(|f| f())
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
        elevated: bool,
        requires_target: bool,
        menu_mode: bool,
        send_ok: bool,
        send_left_ok: bool,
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
                send_left_ok: true,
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
        fn send_left(&mut self, count: usize) -> Result<(), String> {
            self.log.push(format!("left:{count}"));
            if self.send_left_ok {
                Ok(())
            } else {
                Err("left failed".into())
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
            f.window = None;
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
        for shell in [
            "explorer",
            "coucou",
            "gnome-shell",
            "searchhost",
            "shellexperiencehost",
        ] {
            let mut f = Fake::new();
            f.front = Some(shell.into());
            f.window = Some(42);
            assert_eq!(
                deliver_again(&mut f, "último ditado", false, false),
                (Delivery::WindowChanged, Restore::NotApplicable)
            );
            assert_eq!(f.log, ["set:último ditado"]);
            assert_eq!(f.clip.as_deref(), Some("último ditado"));
        }
    }

    #[test]
    fn deliver_again_pastes_into_uwp_applicationframehost_with_window() {
        let mut f = Fake::new();
        f.front = Some("applicationframehost".into());
        f.window = Some(42);
        assert_eq!(
            deliver_again(&mut f, "último ditado", false, false),
            (Delivery::Sent, Restore::Restored)
        );
        assert_eq!(f.log, ["set:último ditado", "paste:false", "set:antigo"]);
        assert_eq!(f.clip.as_deref(), Some("antigo"));
    }

    #[test]
    fn deliver_again_copies_without_pasting_for_uwp_without_window() {
        let mut f = Fake::new();
        f.front = Some("applicationframehost".into());
        f.window = None;
        assert_eq!(
            deliver_again(&mut f, "último ditado", false, false),
            (Delivery::WindowChanged, Restore::NotApplicable)
        );
        assert_eq!(f.log, ["set:último ditado"]);
        assert_eq!(f.clip.as_deref(), Some("último ditado"));
    }

    #[test]
    fn deliver_again_reports_elevated_target_when_front_app_is_none_with_window() {
        for keep in [false, true] {
            let mut f = Fake::new();
            f.front = None;
            f.window = Some(99);
            f.elevated = true;
            assert_eq!(
                deliver_again(&mut f, "último ditado", false, keep),
                (Delivery::ElevatedTarget, Restore::NotApplicable)
            );
            assert_eq!(f.log, ["set:último ditado"]);
            assert_eq!(f.clip.as_deref(), Some("último ditado"));
            assert_eq!(f.notes.len(), 1);
            assert!(f.notes[0].contains("target_elevated=true"));
            assert!(f.notes[0].contains("target=window_only"));
        }
    }

    #[test]
    fn deliver_again_captures_front_target_atomically_across_focus_changes() {
        struct AtomicTargetEnv {
            inner: Fake,
            snapshots: std::collections::VecDeque<(Option<String>, Option<u64>)>,
            front_target_calls: usize,
            separate_calls: usize,
        }
        impl Env for AtomicTargetEnv {
            fn save_clipboard(&mut self) -> Saved {
                self.inner.save_clipboard()
            }
            fn current_text(&mut self) -> Option<String> {
                self.inner.current_text()
            }
            fn set_text(&mut self, t: &str) -> bool {
                self.inner.set_text(t)
            }
            fn clear(&mut self) -> bool {
                self.inner.clear()
            }
            fn wait_released(&mut self) -> bool {
                self.inner.wait_released()
            }
            fn front_id(&mut self) -> Option<String> {
                self.separate_calls += 1;
                Some("stale-id".into())
            }
            fn front_window(&mut self) -> Option<u64> {
                self.separate_calls += 1;
                Some(999)
            }
            fn front_target(&mut self) -> (Option<String>, Option<u64>) {
                self.front_target_calls += 1;
                self.snapshots
                    .pop_front()
                    .unwrap_or_else(|| self.inner.front_target())
            }
            fn send_paste(&mut self, shift: bool) -> Result<(), String> {
                self.inner.send_paste(shift)
            }
            fn sleep(&mut self, ms: u64) {
                self.inner.sleep(ms)
            }
            fn note(&mut self, message: &str) {
                self.inner.note(message)
            }
        }

        // Stable atomic snapshots: deliver_again uses front_target() (never separate front_id/front_window).
        let mut stable = AtomicTargetEnv {
            inner: Fake::new(),
            snapshots: std::collections::VecDeque::from([
                (Some("chrome".into()), Some(7)),
                (Some("chrome".into()), Some(7)),
            ]),
            front_target_calls: 0,
            separate_calls: 0,
        };
        assert_eq!(
            deliver_again(&mut stable, "último ditado", false, false),
            (Delivery::Sent, Restore::Restored)
        );
        assert_eq!(stable.front_target_calls, 2);
        assert_eq!(stable.separate_calls, 0);

        // Focus changes between deliver_again's atomic capture and deliver_ex's pre-paste check.
        let mut drifted = AtomicTargetEnv {
            inner: Fake::new(),
            snapshots: std::collections::VecDeque::from([
                (Some("chrome".into()), Some(7)),
                (Some("notepad".into()), Some(88)),
            ]),
            front_target_calls: 0,
            separate_calls: 0,
        };
        assert_eq!(
            deliver_again(&mut drifted, "último ditado", false, false),
            (Delivery::WindowChanged, Restore::NotApplicable)
        );
        assert_eq!(drifted.front_target_calls, 2);
        assert_eq!(drifted.separate_calls, 0);
        assert_eq!(drifted.inner.log, ["set:último ditado"]);
        assert_eq!(drifted.inner.clip.as_deref(), Some("último ditado"));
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
            Saved::Unknown
        );
        assert_eq!(
            classify(Err(arboard::Error::ClipboardOccupied), || true),
            Saved::Unknown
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

    // ── Dedicated delivery actor tests ───────────────────────────────────────

    struct SharedActorState {
        clip: Option<String>,
        other: bool,
        seq: u32,
        events: Vec<String>,
        event_times: Vec<(String, Instant)>,
        notes: Vec<String>,
        restores: Vec<Restore>,
        in_flight: usize,
        max_in_flight: usize,
        step_delay_ms: u64,
        target_elevated: bool,
        /// When set, the first restore attempt returns ClipboardOccupied and simulates an external user copy.
        user_copy_on_restore_occupied: Option<String>,
    }

    impl SharedActorState {
        fn new(initial_clip: Option<&str>) -> Arc<std::sync::Mutex<Self>> {
            Arc::new(std::sync::Mutex::new(Self {
                clip: initial_clip.map(str::to_string),
                other: false,
                seq: 10,
                events: Vec::new(),
                event_times: Vec::new(),
                notes: Vec::new(),
                restores: Vec::new(),
                in_flight: 0,
                max_in_flight: 0,
                step_delay_ms: 0,
                target_elevated: false,
                user_copy_on_restore_occupied: None,
            }))
        }

        fn record_event(&mut self, event: String) {
            self.event_times.push((event.clone(), Instant::now()));
            self.events.push(event);
        }

        fn event_time(&self, event: &str) -> Option<Instant> {
            self.event_times
                .iter()
                .find(|(e, _)| e == event)
                .map(|(_, ts)| *ts)
        }
    }

    struct ActorFakeEnv {
        state: Arc<std::sync::Mutex<SharedActorState>>,
        front: Option<String>,
        window: Option<u64>,
        restore_signal: Option<mpsc::Sender<Restore>>,
    }

    impl ActorFakeEnv {
        fn new(
            state: Arc<std::sync::Mutex<SharedActorState>>,
            restore_signal: Option<mpsc::Sender<Restore>>,
        ) -> Self {
            Self {
                state,
                front: Some("chrome".into()),
                window: Some(7),
                restore_signal,
            }
        }
    }

    impl ActorBackend for ActorFakeEnv {
        fn on_deferred_restore(&mut self, result: Restore, _elapsed_ms: u128) {
            self.state.lock().unwrap().restores.push(result);
            if let Some(tx) = &self.restore_signal {
                let _ = tx.send(result);
            }
        }
    }

    impl Env for ActorFakeEnv {
        fn save_clipboard(&mut self) -> Saved {
            let mut s = self.state.lock().unwrap();
            s.events.push("save".into());
            if s.other {
                Saved::Other
            } else {
                s.clip.clone().map_or(Saved::Empty, Saved::Text)
            }
        }
        fn current_text(&mut self) -> Option<String> {
            self.state.lock().unwrap().clip.clone()
        }
        fn clipboard_sequence(&mut self) -> Option<u32> {
            Some(self.state.lock().unwrap().seq)
        }
        fn set_text(&mut self, text: &str) -> bool {
            let delay = {
                let mut s = self.state.lock().unwrap();
                s.in_flight += 1;
                s.max_in_flight = s.max_in_flight.max(s.in_flight);
                s.record_event(format!("set_start:{text}"));
                s.clip = Some(text.into());
                s.seq += 1;
                s.step_delay_ms
            };
            if delay > 0 {
                std::thread::sleep(Duration::from_millis(delay));
            }
            let mut s = self.state.lock().unwrap();
            s.record_event(format!("set_end:{text}"));
            s.in_flight -= 1;
            true
        }
        fn clear(&mut self) -> bool {
            let mut s = self.state.lock().unwrap();
            s.events.push("clear".into());
            s.clip = None;
            s.seq += 1;
            true
        }
        fn restore_clipboard(&mut self, saved: &Saved, expected_seq: Option<u32>) -> Restore {
            let mut first_attempt = true;
            let state = Arc::clone(&self.state);
            let guarded = retry_occupied_guarded(
                || {
                    let mut s = state.lock().unwrap();
                    if first_attempt {
                        first_attempt = false;
                        if let Some(user_text) = s.user_copy_on_restore_occupied.take() {
                            // Another app holds the clipboard and completes a user copy before retry.
                            s.clip = Some(user_text);
                            s.seq += 1;
                            return Err(arboard::Error::ClipboardOccupied);
                        }
                    }
                    match saved {
                        Saved::Text(prev) => {
                            s.events.push(format!("restore_set:{prev}"));
                            s.clip = Some(prev.clone());
                            s.seq += 1;
                            Ok(())
                        }
                        Saved::Empty => {
                            s.events.push("restore_clear".into());
                            s.clip = None;
                            s.seq += 1;
                            Ok(())
                        }
                        Saved::Other | Saved::Unknown => Err(arboard::Error::ContentNotAvailable),
                    }
                },
                |_| {},
                || {
                    let s = state.lock().unwrap();
                    expected_seq.is_none_or(|expected| s.seq == expected)
                },
            );
            if matches!(saved, Saved::Other) {
                Restore::Unsupported
            } else if matches!(saved, Saved::Unknown) {
                Restore::NotApplicable
            } else if guarded.aborted {
                Restore::UserCopyKept
            } else if guarded.outcome.result.is_ok() {
                Restore::Restored
            } else {
                Restore::NotApplicable
            }
        }
        fn wait_released(&mut self) -> bool {
            true
        }
        fn front_id(&mut self) -> Option<String> {
            self.front.clone()
        }
        fn front_window(&mut self) -> Option<u64> {
            self.window
        }
        fn target_elevated(&mut self) -> bool {
            self.state.lock().unwrap().target_elevated
        }
        fn send_paste(&mut self, shift: bool) -> Result<(), String> {
            let delay = {
                let mut s = self.state.lock().unwrap();
                s.in_flight += 1;
                s.max_in_flight = s.max_in_flight.max(s.in_flight);
                let cur = s.clip.clone().unwrap_or_default();
                s.record_event(format!("paste_start:{cur}:{shift}"));
                s.step_delay_ms
            };
            if delay > 0 {
                std::thread::sleep(Duration::from_millis(delay));
            }
            let mut s = self.state.lock().unwrap();
            let cur = s.clip.clone().unwrap_or_default();
            s.record_event(format!("paste_end:{cur}:{shift}"));
            s.in_flight -= 1;
            Ok(())
        }
        fn sleep(&mut self, _ms: u64) {}
        fn note(&mut self, message: &str) {
            self.state.lock().unwrap().notes.push(message.to_string());
        }
    }

    #[test]
    fn simultaneous_deliveries_serialize_with_zero_interleaving() {
        let state = SharedActorState::new(Some("original"));
        state.lock().unwrap().step_delay_ms = 15;
        let actor = Arc::new(DeliveryActor::spawn_named(
            "test-actor-concurrent",
            ActorFakeEnv::new(Arc::clone(&state), None),
            500,
            0,
        ));

        let barrier = Arc::new(std::sync::Barrier::new(2));
        let mut handles = Vec::new();
        for text in ["frase um", "frase dois"] {
            let a = Arc::clone(&actor);
            let b = Arc::clone(&barrier);
            handles.push(std::thread::spawn(move || {
                b.wait();
                a.deliver_ex(
                    text.into(),
                    false,
                    Some("chrome".into()),
                    Some(7),
                    false,
                    vec![],
                    None,
                )
            }));
        }

        for h in handles {
            assert_eq!(h.join().unwrap(), (Delivery::Sent, Restore::Deferred));
        }

        let s = state.lock().unwrap();
        assert_eq!(
            s.max_in_flight, 1,
            "clipboard writes and send_paste must never overlap"
        );
        // Verify each take completed set_start -> set_end -> paste_start -> paste_end contiguously.
        let non_save: Vec<&str> = s
            .events
            .iter()
            .map(String::as_str)
            .filter(|e| *e != "save")
            .collect();
        assert_eq!(non_save.len(), 8);
        let (chunks, remainder) = non_save.as_chunks::<4>();
        assert!(remainder.is_empty());
        for chunk in chunks {
            let word = chunk[0]
                .strip_prefix("set_start:")
                .expect("expected set_start");
            assert_eq!(chunk[1], format!("set_end:{word}"));
            assert_eq!(chunk[2], format!("paste_start:{word}:false"));
            assert_eq!(chunk[3], format!("paste_end:{word}:false"));
        }
    }

    #[test]
    fn chained_deliveries_preserve_original_text_and_restore_once_after_last_take() {
        let state = SharedActorState::new(Some("link original"));
        let (restore_tx, restore_rx) = mpsc::channel();
        let actor = DeliveryActor::spawn_named(
            "test-actor-chain-text",
            ActorFakeEnv::new(Arc::clone(&state), Some(restore_tx)),
            90,
            0,
        );

        assert_eq!(
            actor.deliver_ex(
                "primeira frase".into(),
                false,
                Some("chrome".into()),
                Some(7),
                false,
                vec![],
                None,
            ),
            (Delivery::Sent, Restore::Deferred)
        );

        // Second dictation arrives before the 90 ms restore deadline expires.
        std::thread::sleep(Duration::from_millis(25));
        assert_eq!(
            actor.deliver_ex(
                "segunda frase".into(),
                false,
                Some("chrome".into()),
                Some(7),
                false,
                vec![],
                None,
            ),
            (Delivery::Sent, Restore::Deferred)
        );

        let result = restore_rx
            .recv_timeout(Duration::from_secs(1))
            .expect("deferred restore must fire once after quiet window");
        assert_eq!(result, Restore::Restored);

        // Ensure no second restore fires afterwards.
        assert!(restore_rx.recv_timeout(Duration::from_millis(120)).is_err());

        let s = state.lock().unwrap();
        assert_eq!(s.clip.as_deref(), Some("link original"));
        assert_eq!(s.restores, vec![Restore::Restored]);
        assert_eq!(
            s.events.iter().filter(|e| *e == "save").count(),
            1,
            "second chained delivery should reuse OriginalClipboardSession without re-saving"
        );
    }

    #[test]
    fn chained_deliveries_preserve_empty_clipboard_and_clear_once_after_last_take() {
        let state = SharedActorState::new(None);
        let (restore_tx, restore_rx) = mpsc::channel();
        let actor = DeliveryActor::spawn_named(
            "test-actor-chain-empty",
            ActorFakeEnv::new(Arc::clone(&state), Some(restore_tx)),
            90,
            0,
        );

        assert_eq!(
            actor.deliver_ex(
                "primeira".into(),
                false,
                Some("chrome".into()),
                Some(7),
                false,
                vec![],
                None,
            ),
            (Delivery::Sent, Restore::Deferred)
        );
        std::thread::sleep(Duration::from_millis(20));
        assert_eq!(
            actor.deliver_ex(
                "segunda".into(),
                false,
                Some("chrome".into()),
                Some(7),
                false,
                vec![],
                None,
            ),
            (Delivery::Sent, Restore::Deferred)
        );

        let result = restore_rx
            .recv_timeout(Duration::from_secs(1))
            .expect("deferred restore must clear empty clipboard");
        assert_eq!(result, Restore::Restored);
        assert!(restore_rx.recv_timeout(Duration::from_millis(120)).is_err());

        let s = state.lock().unwrap();
        assert_eq!(s.clip, None);
        assert_eq!(s.restores, vec![Restore::Restored]);
        assert_eq!(s.events.iter().filter(|e| *e == "restore_clear").count(), 1);
    }

    #[test]
    fn explicit_cancel_and_copy_clear_pending_restore_while_epoch_cancel_preserves_it() {
        // 1. Explicit cancel_pending_restore (used by `disable`) aborts pending restore.
        let state = SharedActorState::new(Some("original"));
        let (restore_tx, restore_rx) = mpsc::channel();
        let actor = DeliveryActor::spawn_named(
            "test-actor-explicit-cancel",
            ActorFakeEnv::new(Arc::clone(&state), Some(restore_tx)),
            70,
            0,
        );
        assert_eq!(
            actor.deliver_ex(
                "ditado".into(),
                false,
                Some("chrome".into()),
                Some(7),
                false,
                vec![],
                None,
            ),
            (Delivery::Sent, Restore::Deferred)
        );
        actor.cancel_pending_restore_sync();
        assert!(restore_rx.recv_timeout(Duration::from_millis(130)).is_err());
        assert_eq!(state.lock().unwrap().clip.as_deref(), Some("ditado"));

        // 2. Explicit copy clears pending restore and leaves copied text intact.
        let state2 = SharedActorState::new(Some("original"));
        let (restore_tx2, restore_rx2) = mpsc::channel();
        let actor2 = DeliveryActor::spawn_named(
            "test-actor-copy-clears",
            ActorFakeEnv::new(Arc::clone(&state2), Some(restore_tx2)),
            70,
            0,
        );
        assert_eq!(
            actor2.deliver_ex(
                "ditado".into(),
                false,
                Some("chrome".into()),
                Some(7),
                false,
                vec![],
                None,
            ),
            (Delivery::Sent, Restore::Deferred)
        );
        assert!(actor2.copy("copiado".into()));
        assert!(restore_rx2
            .recv_timeout(Duration::from_millis(130))
            .is_err());
        assert_eq!(state2.lock().unwrap().clip.as_deref(), Some("copiado"));

        // 3. CancelEpoch::cancel_all() (used by `user_cancel`) does NOT cancel an already-pending restore.
        let state3 = SharedActorState::new(Some("original"));
        let (restore_tx3, restore_rx3) = mpsc::channel();
        let actor3 = DeliveryActor::spawn_named(
            "test-actor-epoch-cancel",
            ActorFakeEnv::new(Arc::clone(&state3), Some(restore_tx3)),
            70,
            0,
        );
        let epoch = Arc::new(crate::flow::logic::CancelEpoch::default());
        let token = epoch.token();
        let epoch_cb = Arc::clone(&epoch);
        assert_eq!(
            actor3.deliver_ex(
                "ditado".into(),
                false,
                Some("chrome".into()),
                Some(7),
                false,
                vec![],
                Some(Arc::new(move || !epoch_cb.is_live(token))),
            ),
            (Delivery::Sent, Restore::Deferred)
        );
        // Simulate Escape / user_cancel right after paste completed.
        epoch.cancel_all();
        let result = restore_rx3
            .recv_timeout(Duration::from_secs(1))
            .expect("user_cancel must not abandon pending restore");
        assert_eq!(result, Restore::Restored);
        assert_eq!(state3.lock().unwrap().clip.as_deref(), Some("original"));
    }

    #[test]
    fn sequence_change_during_retry_occupied_aborts_restore_and_keeps_user_copy() {
        // Direct unit test of retry_occupied_guarded.
        let mut attempts = 0usize;
        let seq = std::cell::Cell::new(10u32);
        let guarded = retry_occupied_guarded(
            || {
                attempts += 1;
                if attempts == 1 {
                    // External user copy completes while clipboard was occupied.
                    seq.set(seq.get() + 1);
                    Err(arboard::Error::ClipboardOccupied)
                } else {
                    Ok(())
                }
            },
            |_| {},
            || seq.get() == 10,
        );
        assert!(guarded.aborted);
        assert_eq!(attempts, 1, "must abort before second write attempt");

        // End-to-end actor deferred restore test.
        let state = SharedActorState::new(Some("original"));
        state.lock().unwrap().user_copy_on_restore_occupied = Some("nova copia do usuario".into());
        let (restore_tx, restore_rx) = mpsc::channel();
        let actor = DeliveryActor::spawn_named(
            "test-actor-retry-abort",
            ActorFakeEnv::new(Arc::clone(&state), Some(restore_tx)),
            50,
            0,
        );
        assert_eq!(
            actor.deliver_ex(
                "ditado".into(),
                false,
                Some("chrome".into()),
                Some(7),
                false,
                vec![],
                None,
            ),
            (Delivery::Sent, Restore::Deferred)
        );

        let result = restore_rx
            .recv_timeout(Duration::from_secs(1))
            .expect("deferred restore must run");
        assert_eq!(result, Restore::UserCopyKept);
        assert_eq!(
            state.lock().unwrap().clip.as_deref(),
            Some("nova copia do usuario")
        );
    }

    #[test]
    fn cancelled_queued_delivery_exits_without_modifying_clipboard_or_pasting() {
        let state = SharedActorState::new(Some("original"));
        state.lock().unwrap().step_delay_ms = 35;
        let (restore_tx, restore_rx) = mpsc::channel();
        let actor = Arc::new(DeliveryActor::spawn_named(
            "test-actor-cancelled-queue",
            ActorFakeEnv::new(Arc::clone(&state), Some(restore_tx)),
            80,
            0,
        ));

        let cancelled_flag = Arc::new(std::sync::atomic::AtomicBool::new(false));

        let a1 = Arc::clone(&actor);
        let t1 = std::thread::spawn(move || {
            a1.deliver_ex(
                "take um".into(),
                false,
                Some("chrome".into()),
                Some(7),
                false,
                vec![],
                None,
            )
        });

        // Wait briefly so take 1 is executing on the actor thread, then queue take 2 and cancel it.
        std::thread::sleep(Duration::from_millis(10));
        let a2 = Arc::clone(&actor);
        let flag_for_actor = Arc::clone(&cancelled_flag);
        let t2 = std::thread::spawn(move || {
            a2.deliver_ex(
                "take dois cancelado".into(),
                false,
                Some("chrome".into()),
                Some(7),
                false,
                vec![],
                Some(Arc::new(move || {
                    flag_for_actor.load(std::sync::atomic::Ordering::SeqCst)
                })),
            )
        });
        cancelled_flag.store(true, std::sync::atomic::Ordering::SeqCst);

        assert_eq!(t1.join().unwrap(), (Delivery::Sent, Restore::Deferred));
        assert_eq!(
            t2.join().unwrap(),
            (Delivery::Cancelled, Restore::NotApplicable)
        );

        // Take 1's pending restore must still fire and restore "original".
        let result = restore_rx
            .recv_timeout(Duration::from_secs(1))
            .expect("take 1 pending restore must still complete");
        assert_eq!(result, Restore::Restored);

        let s = state.lock().unwrap();
        assert_eq!(s.clip.as_deref(), Some("original"));
        assert!(
            !s.events.iter().any(|e| e.contains("take dois cancelado")),
            "cancelled queued take must not touch clipboard or send Ctrl+V"
        );
    }

    #[test]
    fn back_to_back_deliver_ex_enforces_settle_window_in_both_keep_dictated_modes() {
        let settle_ms = 60;
        let min_gap = Duration::from_millis(settle_ms - 5);

        for keep_dictated in [false, true] {
            let state = SharedActorState::new(Some("original"));
            let (restore_tx, restore_rx) = mpsc::channel();
            let actor = DeliveryActor::spawn_named(
                "test-actor-settle-deliver-ex",
                ActorFakeEnv::new(Arc::clone(&state), Some(restore_tx)),
                200,
                settle_ms,
            );

            let expected_restore = if keep_dictated {
                Restore::KeptDictated
            } else {
                Restore::Deferred
            };

            assert_eq!(
                actor.deliver_ex(
                    "frase um".into(),
                    false,
                    Some("chrome".into()),
                    Some(7),
                    keep_dictated,
                    vec![],
                    None,
                ),
                (Delivery::Sent, expected_restore)
            );
            assert_eq!(
                actor.deliver_ex(
                    "frase dois".into(),
                    false,
                    Some("chrome".into()),
                    Some(7),
                    keep_dictated,
                    vec![],
                    None,
                ),
                (Delivery::Sent, expected_restore)
            );

            if !keep_dictated {
                let result = restore_rx
                    .recv_timeout(Duration::from_secs(1))
                    .expect("deferred restore must still fire after chained takes");
                assert_eq!(result, Restore::Restored);
            }

            let s = state.lock().unwrap();
            let paste_end_1 = s
                .event_time("paste_end:frase um:false")
                .expect("expected paste_end for take 1");
            let set_start_2 = s
                .event_time("set_start:frase dois")
                .expect("expected set_start for take 2");
            let gap = set_start_2.duration_since(paste_end_1);
            assert!(
                gap >= min_gap,
                "keep_dictated={keep_dictated}: expected paste_end(1)->set_start(2) >= {min_gap:?}, got {gap:?}"
            );

            let settle_notes: Vec<&String> = s
                .notes
                .iter()
                .filter(|n| n.starts_with("paste settle wait "))
                .collect();
            assert_eq!(
                settle_notes.len(),
                1,
                "expected exactly one settle wait note for back-to-back delivery"
            );
            assert!(
                !settle_notes[0].contains("frase") && !settle_notes[0].contains("original"),
                "settle wait log must never include dictated text or clipboard contents"
            );

            if !keep_dictated {
                assert_eq!(s.clip.as_deref(), Some("original"));
                assert_eq!(
                    s.events.iter().filter(|e| *e == "save").count(),
                    1,
                    "chained delivery with settle window must still reuse OriginalClipboardSession"
                );
            }
        }
    }

    #[test]
    fn deliver_ex_followed_by_copy_enforces_settle_window() {
        let settle_ms = 60;
        let min_gap = Duration::from_millis(settle_ms - 5);
        let state = SharedActorState::new(Some("original"));
        let actor = DeliveryActor::spawn_named(
            "test-actor-settle-copy",
            ActorFakeEnv::new(Arc::clone(&state), None),
            200,
            settle_ms,
        );

        assert_eq!(
            actor.deliver_ex(
                "frase um".into(),
                false,
                Some("chrome".into()),
                Some(7),
                false,
                vec![],
                None,
            ),
            (Delivery::Sent, Restore::Deferred)
        );
        assert!(actor.copy("copia manual".into()));

        let s = state.lock().unwrap();
        let paste_end_1 = s
            .event_time("paste_end:frase um:false")
            .expect("expected paste_end for take 1");
        let set_start_copy = s
            .event_time("set_start:copia manual")
            .expect("expected set_start for copy");
        let gap = set_start_copy.duration_since(paste_end_1);
        assert!(
            gap >= min_gap,
            "expected paste_end(1)->set_start(copy) >= {min_gap:?}, got {gap:?}"
        );
        assert_eq!(s.clip.as_deref(), Some("copia manual"));
    }

    #[test]
    fn isolated_utterances_incur_zero_settle_wait() {
        let settle_ms = 120;
        let state = SharedActorState::new(Some("original"));
        let actor = DeliveryActor::spawn_named(
            "test-actor-settle-isolated",
            ActorFakeEnv::new(Arc::clone(&state), None),
            500,
            settle_ms,
        );

        let started_1 = Instant::now();
        assert_eq!(
            actor.deliver_ex(
                "isolada um".into(),
                false,
                Some("chrome".into()),
                Some(7),
                false,
                vec![],
                None,
            ),
            (Delivery::Sent, Restore::Deferred)
        );
        let elapsed_1 = started_1.elapsed();
        assert!(
            elapsed_1 < Duration::from_millis(settle_ms / 2),
            "single utterance must return immediately without settle latency, took {elapsed_1:?}"
        );

        // Wait past the settle window before submitting the next isolated utterance.
        std::thread::sleep(Duration::from_millis(settle_ms + 25));

        let started_2 = Instant::now();
        assert_eq!(
            actor.deliver_ex(
                "isolada dois".into(),
                false,
                Some("chrome".into()),
                Some(7),
                false,
                vec![],
                None,
            ),
            (Delivery::Sent, Restore::Deferred)
        );
        let elapsed_2 = started_2.elapsed();
        assert!(
            elapsed_2 < Duration::from_millis(settle_ms / 2),
            "utterance arriving after settle window must incur zero settle wait, took {elapsed_2:?}"
        );

        let s = state.lock().unwrap();
        assert!(
            !s.notes.iter().any(|n| n.starts_with("paste settle wait")),
            "isolated utterances must not trigger any settle wait"
        );
    }

    #[test]
    fn cancelled_queued_delivery_exits_promptly_and_preserves_settle_deadline() {
        let settle_ms = 90;
        let min_gap = Duration::from_millis(settle_ms - 5);
        let state = SharedActorState::new(Some("original"));
        let actor = Arc::new(DeliveryActor::spawn_named(
            "test-actor-settle-cancel",
            ActorFakeEnv::new(Arc::clone(&state), None),
            500,
            settle_ms,
        ));

        // Take 1 sends Ctrl+V and arms settle_until.
        assert_eq!(
            actor.deliver_ex(
                "take um".into(),
                false,
                Some("chrome".into()),
                Some(7),
                false,
                vec![],
                None,
            ),
            (Delivery::Sent, Restore::Deferred)
        );

        // Pre-cancelled DeliverEx skips the settle wait completely.
        let started_pre = Instant::now();
        assert_eq!(
            actor.deliver_ex(
                "cancelado antes".into(),
                false,
                Some("chrome".into()),
                Some(7),
                false,
                vec![],
                Some(Arc::new(|| true)),
            ),
            (Delivery::Cancelled, Restore::NotApplicable)
        );
        assert!(
            started_pre.elapsed() < Duration::from_millis(settle_ms / 2),
            "already-cancelled DeliverEx must skip settle wait"
        );

        // DeliverEx cancelled mid-settle-wait exits promptly without touching clipboard.
        let mid_flag = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let mid_flag_actor = Arc::clone(&mid_flag);
        let actor_for_mid = Arc::clone(&actor);
        let started_mid = Instant::now();
        let mid_handle = std::thread::spawn(move || {
            actor_for_mid.deliver_ex(
                "cancelado durante".into(),
                false,
                Some("chrome".into()),
                Some(7),
                false,
                vec![],
                Some(Arc::new(move || {
                    mid_flag_actor.load(std::sync::atomic::Ordering::SeqCst)
                })),
            )
        });
        std::thread::sleep(Duration::from_millis(15));
        mid_flag.store(true, std::sync::atomic::Ordering::SeqCst);
        assert_eq!(
            mid_handle.join().unwrap(),
            (Delivery::Cancelled, Restore::NotApplicable)
        );
        assert!(
            started_mid.elapsed() < Duration::from_millis(settle_ms),
            "mid-settle cancelled DeliverEx must abort before full settle window"
        );

        // Live take 2 still respects take 1's remaining settle window.
        assert_eq!(
            actor.deliver_ex(
                "take dois".into(),
                false,
                Some("chrome".into()),
                Some(7),
                false,
                vec![],
                None,
            ),
            (Delivery::Sent, Restore::Deferred)
        );

        let s = state.lock().unwrap();
        assert!(!s.events.iter().any(|e| e.contains("cancelado")));
        let paste_end_1 = s
            .event_time("paste_end:take um:false")
            .expect("expected paste_end for take 1");
        let set_start_2 = s
            .event_time("set_start:take dois")
            .expect("expected set_start for take 2");
        let gap = set_start_2.duration_since(paste_end_1);
        assert!(
            gap >= min_gap,
            "cancelled takes must not clear settle_until; expected gap >= {min_gap:?}, got {gap:?}"
        );
    }

    #[test]
    fn non_pasting_outcomes_and_cancel_pending_restore_do_not_block_or_arm_settle() {
        let settle_ms = 100;
        let state = SharedActorState::new(Some("original"));
        let actor = DeliveryActor::spawn_named(
            "test-actor-settle-non-pasting",
            ActorFakeEnv::new(Arc::clone(&state), None),
            500,
            settle_ms,
        );

        // 1. Delivery::WindowChanged does not arm settle_until.
        assert_eq!(
            actor.deliver_ex(
                "janela mudou".into(),
                false,
                Some("other-app".into()),
                Some(99),
                false,
                vec![],
                None,
            ),
            (Delivery::WindowChanged, Restore::NotApplicable)
        );
        let started_after_wc = Instant::now();
        assert!(actor.copy("apos janela mudou".into()));
        assert!(
            started_after_wc.elapsed() < Duration::from_millis(settle_ms / 2),
            "WindowChanged must not arm settle_until"
        );

        // 2. Paste returning Outcome::Copied (elevated target) does not arm settle_until.
        state.lock().unwrap().target_elevated = true;
        assert_eq!(actor.paste("elevado".into(), false), Outcome::Copied);
        state.lock().unwrap().target_elevated = false;
        let started_after_copied = Instant::now();
        assert!(actor.copy("apos copied".into()));
        assert!(
            started_after_copied.elapsed() < Duration::from_millis(settle_ms / 2),
            "Outcome::Copied must not arm settle_until"
        );

        // 3. CancelPendingRestore skips an active settle window immediately.
        assert_eq!(
            actor.deliver_ex(
                "enviado".into(),
                false,
                Some("chrome".into()),
                Some(7),
                false,
                vec![],
                None,
            ),
            (Delivery::Sent, Restore::Deferred)
        );
        let started_cancel_restore = Instant::now();
        actor.cancel_pending_restore_sync();
        assert!(
            started_cancel_restore.elapsed() < Duration::from_millis(settle_ms / 2),
            "CancelPendingRestore must not wait for settle_until"
        );
    }

    // ── Clipboard-guarded Ctrl+C selection probe ─────────────────────────────

    struct ProbeFake {
        clip: Option<String>,
        other: bool,
        seq: u32,
        front: Option<String>,
        window: Option<u64>,
        elevated: bool,
        menu_mode: bool,
        incompatible_modifier: bool,
        copy_result: Option<String>,
        copy_delay_sleeps: usize,
        sleeps_since_copy: usize,
        seq_polls: usize,
        late_copy_on_seq_poll: Option<(usize, String)>,
        copy_sent: bool,
        copy_fail: bool,
        suppress_depth: usize,
        max_suppress_depth: usize,
        slept_ms: u64,
    }

    impl ProbeFake {
        fn new() -> Self {
            Self {
                clip: Some("original clipboard".into()),
                other: false,
                seq: 10,
                front: Some("chrome".into()),
                window: Some(42),
                elevated: false,
                menu_mode: false,
                incompatible_modifier: false,
                copy_result: Some("highlighted text".into()),
                copy_delay_sleeps: 1,
                sleeps_since_copy: 0,
                seq_polls: 0,
                late_copy_on_seq_poll: None,
                copy_sent: false,
                copy_fail: false,
                suppress_depth: 0,
                max_suppress_depth: 0,
                slept_ms: 0,
            }
        }
    }

    impl Env for ProbeFake {
        fn begin_suppress(&mut self) {
            self.suppress_depth += 1;
            self.max_suppress_depth = self.max_suppress_depth.max(self.suppress_depth);
        }
        fn end_suppress(&mut self) {
            self.suppress_depth = self.suppress_depth.saturating_sub(1);
        }
        fn save_clipboard(&mut self) -> Saved {
            if self.other {
                Saved::Other
            } else if let Some(t) = &self.clip {
                Saved::Text(t.clone())
            } else {
                Saved::Empty
            }
        }
        fn current_text(&mut self) -> Option<String> {
            self.clip.clone()
        }
        fn clipboard_sequence(&mut self) -> Option<u32> {
            self.seq_polls += 1;
            if let Some((target_poll, late_text)) = self.late_copy_on_seq_poll.as_ref() {
                if self.seq_polls == *target_poll {
                    self.clip = Some(late_text.clone());
                    self.seq += 1;
                }
            }
            Some(self.seq)
        }
        fn set_text(&mut self, text: &str) -> bool {
            self.clip = Some(text.to_string());
            self.other = false;
            self.seq += 1;
            true
        }
        fn clear(&mut self) -> bool {
            self.clip = None;
            self.other = false;
            self.seq += 1;
            true
        }
        fn wait_released(&mut self) -> bool {
            true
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
        fn in_menu_mode(&mut self) -> bool {
            self.menu_mode
        }
        fn incompatible_copy_modifier_held(&mut self) -> bool {
            self.incompatible_modifier
        }
        fn send_paste(&mut self, _shift: bool) -> Result<(), String> {
            Ok(())
        }
        fn send_copy(&mut self) -> Result<(), String> {
            if self.copy_fail {
                return Err("SendInput failed".into());
            }
            self.copy_sent = true;
            self.sleeps_since_copy = 0;
            Ok(())
        }
        fn sleep(&mut self, ms: u64) {
            self.slept_ms += ms;
            if self.copy_sent {
                self.sleeps_since_copy += 1;
                if let Some(sel) = self
                    .copy_result
                    .as_ref()
                    .filter(|_| self.sleeps_since_copy == self.copy_delay_sleeps)
                    .cloned()
                {
                    self.clip = Some(sel);
                    self.seq += 1;
                }
            }
        }
    }

    #[test]
    fn probe_selection_captures_text_and_restores_previous_clipboard() {
        let mut env = ProbeFake::new();
        let res = probe_selection_ex(&mut env, Some("chrome"), Some(42), false, 60);
        assert_eq!(res, SelectionProbe::Captured("highlighted text".into()));
        assert!(env.copy_sent);
        assert_eq!(env.clip.as_deref(), Some("original clipboard"));
        assert_eq!(env.suppress_depth, 0);
        assert_eq!(env.max_suppress_depth, 1);
        assert!(env.slept_ms <= 60);
    }

    #[test]
    fn probe_selection_restores_empty_clipboard() {
        let mut env = ProbeFake::new();
        env.clip = None;
        let res = probe_selection_ex(&mut env, Some("chrome"), Some(42), false, 60);
        assert_eq!(res, SelectionProbe::Captured("highlighted text".into()));
        assert_eq!(env.clip, None);
    }

    #[test]
    fn probe_selection_returns_empty_when_sequence_does_not_advance() {
        let mut env = ProbeFake::new();
        env.copy_result = None;
        let res = probe_selection_ex(&mut env, Some("chrome"), Some(42), false, 40);
        assert_eq!(res, SelectionProbe::Empty);
        assert!(env.copy_sent);
        assert_eq!(env.clip.as_deref(), Some("original clipboard"));
        assert_eq!(env.seq, 10);
        assert_eq!(env.slept_ms, 40);
    }

    #[test]
    fn probe_selection_skips_terminal_and_never_sends_ctrl_c() {
        let mut env = ProbeFake::new();
        let res = probe_selection_ex(&mut env, Some("windowsterminal"), Some(42), true, 60);
        assert_eq!(res, SelectionProbe::SkippedTerminal);
        assert!(!env.copy_sent);
        assert_eq!(env.clip.as_deref(), Some("original clipboard"));
    }

    #[test]
    fn probe_selection_skips_non_text_clipboard_without_sending_ctrl_c() {
        let mut env = ProbeFake::new();
        env.clip = None;
        env.other = true;
        let res = probe_selection_ex(&mut env, Some("chrome"), Some(42), false, 60);
        assert_eq!(res, SelectionProbe::SkippedNonTextClipboard);
        assert!(!env.copy_sent);
        assert!(env.other);
        assert_eq!(env.suppress_depth, 0);
    }

    #[test]
    fn probe_selection_skips_elevated_menu_missing_and_changed_targets() {
        let mut env = ProbeFake::new();
        env.elevated = true;
        assert_eq!(
            probe_selection_ex(&mut env, Some("chrome"), Some(42), false, 60),
            SelectionProbe::SkippedElevated
        );
        assert!(!env.copy_sent);

        let mut env = ProbeFake::new();
        env.menu_mode = true;
        assert_eq!(
            probe_selection_ex(&mut env, Some("chrome"), Some(42), false, 60),
            SelectionProbe::SkippedMenu
        );
        assert!(!env.copy_sent);

        let mut env = ProbeFake::new();
        assert_eq!(
            probe_selection_ex(&mut env, None, None, false, 60),
            SelectionProbe::SkippedTarget
        );
        assert!(!env.copy_sent);

        let mut env = ProbeFake::new();
        env.window = Some(99);
        assert_eq!(
            probe_selection_ex(&mut env, Some("chrome"), Some(42), false, 60),
            SelectionProbe::SkippedTarget
        );
        assert!(!env.copy_sent);
    }

    #[test]
    fn probe_selection_skips_when_incompatible_modifier_held() {
        let mut env = ProbeFake::new();
        env.incompatible_modifier = true;
        let res = probe_selection_ex(&mut env, Some("chrome"), Some(42), false, 60);
        assert_eq!(res, SelectionProbe::SkippedModifierHeld);
        assert!(!env.copy_sent);
        assert_eq!(env.max_suppress_depth, 0);
        assert_eq!(env.clip.as_deref(), Some("original clipboard"));
    }

    #[test]
    fn probe_selection_skips_modifier_held_through_actor_env_adapter() {
        let mut inner = ProbeFake::new();
        inner.incompatible_modifier = true;
        let mut session = None;
        let mut adapter = ActorEnvAdapter {
            inner: &mut inner,
            session: &mut session,
            restore_delay_ms: RESTORE_DELAY_MS,
            cancelled: None,
        };
        let res = probe_selection_ex(&mut adapter, Some("chrome"), Some(42), false, 60);
        assert_eq!(res, SelectionProbe::SkippedModifierHeld);
        assert!(!inner.copy_sent);
        assert_eq!(inner.max_suppress_depth, 0);
    }

    #[test]
    fn probe_selection_restores_clipboard_when_delayed_copy_lands_at_timeout() {
        // budget_ms=40 with PROBE_POLL_STEP_MS=10 => 1 initial seq read + 4 poll reads = 5,
        // so poll #6 is the post-loop timeout re-check.
        let mut env = ProbeFake::new();
        env.copy_result = None;
        env.late_copy_on_seq_poll = Some((6, "late selection".into()));
        let res = probe_selection_ex(&mut env, Some("chrome"), Some(42), false, 40);
        assert_eq!(res, SelectionProbe::Empty);
        assert!(env.copy_sent);
        assert_eq!(env.slept_ms, 40);
        assert_eq!(env.clip.as_deref(), Some("original clipboard"));
        assert_eq!(env.suppress_depth, 0);

        // Same timeout-boundary restore when the previous clipboard was empty.
        let mut empty_env = ProbeFake::new();
        empty_env.clip = None;
        empty_env.copy_result = None;
        empty_env.late_copy_on_seq_poll = Some((6, "late selection".into()));
        let res = probe_selection_ex(&mut empty_env, Some("chrome"), Some(42), false, 40);
        assert_eq!(res, SelectionProbe::Empty);
        assert_eq!(empty_env.clip, None);
        assert_eq!(empty_env.suppress_depth, 0);
    }

    #[test]
    fn deliver_ex_with_cursor_moves_left_and_caps_at_256() {
        let mut f = Fake::new();
        assert_eq!(
            deliver_ex_with_cursor(&mut f, "()", false, Some("chrome"), Some(7), false, 1),
            (Delivery::Sent, Restore::Restored)
        );
        assert_eq!(f.log, ["set:()", "paste:false", "left:1", "set:antigo"]);

        let mut capped = Fake::new();
        assert_eq!(
            deliver_ex_with_cursor(&mut capped, "x", false, Some("chrome"), Some(7), false, 500),
            (Delivery::Sent, Restore::Restored)
        );
        assert_eq!(
            capped.log,
            ["set:x", "paste:false", "left:256", "set:antigo"]
        );
    }

    #[test]
    fn deliver_ex_with_cursor_skips_left_for_terminals_and_zero_steps() {
        let mut term = Fake::new();
        term.front = Some("wt".into());
        term.window = Some(9);
        assert_eq!(
            deliver_ex_with_cursor(&mut term, "cmd", true, Some("wt"), Some(9), false, 4),
            (Delivery::Sent, Restore::Restored)
        );
        assert_eq!(term.log, ["set:cmd", "paste:true", "set:antigo"]);

        let mut zero = Fake::new();
        assert_eq!(
            deliver_ex_with_cursor(&mut zero, "plain", false, Some("chrome"), Some(7), false, 0),
            (Delivery::Sent, Restore::Restored)
        );
        assert_eq!(zero.log, ["set:plain", "paste:false", "set:antigo"]);
    }

    #[test]
    fn deliver_ex_with_cursor_still_restores_clipboard_when_send_left_fails() {
        let mut f = Fake::new();
        f.send_left_ok = false;
        assert_eq!(
            deliver_ex_with_cursor(&mut f, "()", false, Some("chrome"), Some(7), false, 2),
            (Delivery::Sent, Restore::Restored)
        );
        assert_eq!(f.log, ["set:()", "paste:false", "left:2", "set:antigo"]);
        assert_eq!(f.clip.as_deref(), Some("antigo"));
        assert!(f
            .notes
            .iter()
            .any(|n| n.contains("paste cursor move failed")));
    }

    #[test]
    fn actor_read_clipboard_text_reuses_original_session_and_handles_empty_or_other() {
        let state = SharedActorState::new(Some("original-user-copy"));
        let actor = DeliveryActor::spawn_named(
            "test-read-clip",
            ActorFakeEnv::new(Arc::clone(&state), None),
            500,
            0,
        );

        assert_eq!(
            actor.read_clipboard_text().as_deref(),
            Some("original-user-copy")
        );

        let (delivery, restore) = actor.deliver_ex_with_cursor(
            "ditado-anterior".into(),
            false,
            Some("chrome".into()),
            Some(7),
            false,
            vec![],
            None,
            0,
        );
        assert_eq!((delivery, restore), (Delivery::Sent, Restore::Deferred));
        // Enquanto a restauração adiada está ativa, {clipboard} lê o texto original do usuário.
        assert_eq!(
            actor.read_clipboard_text().as_deref(),
            Some("original-user-copy")
        );

        actor.cancel_pending_restore_sync();
        {
            let mut st = state.lock().unwrap();
            st.clip = None;
            st.other = false;
        }
        assert_eq!(actor.read_clipboard_text(), None);

        {
            let mut st = state.lock().unwrap();
            st.clip = None;
            st.other = true;
        }
        assert_eq!(actor.read_clipboard_text(), None);
    }

    // ── AV5a: B6 ClipboardOccupied, DeliveryEvidence, and no-duplication ─────

    struct Av5aFake {
        inner: Fake,
        saved_override: Option<Saved>,
        seq: u32,
        paste_calls: usize,
        fail_restore: bool,
        user_copy_during_restore_delay: Option<String>,
    }

    impl Av5aFake {
        fn new() -> Self {
            Self {
                inner: Fake::new(),
                saved_override: None,
                seq: 100,
                paste_calls: 0,
                fail_restore: false,
                user_copy_during_restore_delay: None,
            }
        }
    }

    impl Env for Av5aFake {
        fn save_clipboard(&mut self) -> Saved {
            if let Some(saved) = &self.saved_override {
                return saved.clone();
            }
            self.inner.save_clipboard()
        }
        fn current_text(&mut self) -> Option<String> {
            self.inner.current_text()
        }
        fn clipboard_sequence(&mut self) -> Option<u32> {
            Some(self.seq)
        }
        fn set_text(&mut self, text: &str) -> bool {
            if self.inner.set_text(text) {
                self.seq += 1;
                true
            } else {
                false
            }
        }
        fn clear(&mut self) -> bool {
            if self.inner.clear() {
                self.seq += 1;
                true
            } else {
                false
            }
        }
        fn restore_clipboard(&mut self, saved: &Saved, expected_seq: Option<u32>) -> Restore {
            if let (Some(expected), Some(now)) = (expected_seq, self.clipboard_sequence()) {
                if now != expected {
                    return Restore::UserCopyKept;
                }
            }
            if self.fail_restore {
                return Restore::NotApplicable;
            }
            match saved {
                Saved::Text(prev) if self.set_text(prev) => Restore::Restored,
                Saved::Empty if self.clear() => Restore::Restored,
                Saved::Other => Restore::Unsupported,
                _ => Restore::NotApplicable,
            }
        }
        fn wait_released(&mut self) -> bool {
            self.inner.wait_released()
        }
        fn front_id(&mut self) -> Option<String> {
            self.inner.front_id()
        }
        fn front_window(&mut self) -> Option<u64> {
            self.inner.front_window()
        }
        fn target_elevated(&mut self) -> bool {
            self.inner.target_elevated()
        }
        fn front_target(&mut self) -> (Option<String>, Option<u64>) {
            self.inner.front_target()
        }
        fn requires_target(&self) -> bool {
            self.inner.requires_target()
        }
        fn in_menu_mode(&mut self) -> bool {
            self.inner.in_menu_mode()
        }
        fn send_paste(&mut self, shift: bool) -> Result<(), String> {
            self.paste_calls += 1;
            self.inner.send_paste(shift)
        }
        fn cancelled(&mut self) -> bool {
            self.inner.cancelled()
        }
        fn sleep(&mut self, ms: u64) {
            if ms == RESTORE_DELAY_MS {
                if let Some(copy) = self.user_copy_during_restore_delay.take() {
                    self.inner.clip = Some(copy);
                    self.seq += 1;
                }
            }
            self.inner.sleep(ms);
        }
        fn note(&mut self, message: &str) {
            self.inner.note(message);
        }
    }

    #[test]
    fn b6_clipboard_occupied_on_read_preserves_text_and_never_reports_other() {
        // 1. classify() separates persistent ClipboardOccupied from Saved::Other (image/files).
        let occupied = classify(Err(arboard::Error::ClipboardOccupied), || true);
        assert_eq!(occupied, Saved::Unknown);
        assert_ne!(occupied, Saved::Other);

        let non_text = classify(Err(arboard::Error::ContentNotAvailable), || true);
        assert_eq!(non_text, Saved::Other);

        // 2. When save_clipboard() returns Saved::Unknown (occupied after retries), deliver_ex
        // aborts before overwriting the user's text clipboard and never returns Restore::Unsupported.
        for keep_dictated in [false, true] {
            let mut env = Av5aFake::new();
            env.inner.clip = Some("texto importante do usuario".into());
            env.saved_override = Some(occupied.clone());

            let res = deliver_ex(
                &mut env,
                "ditado novo",
                false,
                Some("chrome"),
                Some(7),
                keep_dictated,
            );
            assert_eq!(res, (Delivery::ClipboardFailed, Restore::NotApplicable));
            assert_eq!(env.paste_calls, 0);
            assert!(env.inner.log.is_empty());
            assert_eq!(
                env.inner.clip.as_deref(),
                Some("texto importante do usuario")
            );
            assert_eq!(
                delivery_evidence_for(res.0, None),
                DeliveryEvidence::NotSent
            );
        }

        // 3. Contrast with genuine non-text clipboard (Saved::Other: image/files).
        let mut img_env = Av5aFake::new();
        img_env.inner.other = true;
        let img_res = deliver_ex(
            &mut img_env,
            "ditado novo",
            false,
            Some("chrome"),
            Some(7),
            false,
        );
        assert_eq!(img_res, (Delivery::Sent, Restore::Unsupported));
        assert_eq!(img_env.paste_calls, 1);

        // 4. Selection probe also skips without sending Ctrl+C when clipboard read is Saved::Unknown.
        let mut probe_env = Av5aFake::new();
        probe_env.saved_override = Some(Saved::Unknown);
        assert_eq!(
            probe_selection_ex(&mut probe_env, Some("chrome"), Some(7), false, 40),
            SelectionProbe::SkippedTimeout
        );
    }

    #[test]
    fn delivery_evidence_for_distinguishes_confirmed_unverifiable_and_not_sent() {
        assert_eq!(
            delivery_evidence_for(Delivery::Sent, Some(true)),
            DeliveryEvidence::Confirmed
        );
        assert_eq!(
            delivery_evidence_for(Delivery::Sent, None),
            DeliveryEvidence::Unverifiable
        );
        assert_eq!(
            delivery_evidence_for(Delivery::Sent, Some(false)),
            DeliveryEvidence::Unverifiable
        );

        for not_sent in [
            Delivery::ModifierHeld,
            Delivery::WindowChanged,
            Delivery::ElevatedTarget,
            Delivery::MenuActive,
            Delivery::KeystrokeFailed,
            Delivery::ClipboardFailed,
            Delivery::Cancelled,
        ] {
            for observed in [None, Some(false), Some(true)] {
                assert_eq!(
                    delivery_evidence_for(not_sent, observed),
                    DeliveryEvidence::NotSent
                );
            }
        }
    }

    #[test]
    fn av5a_window_change_between_capture_and_delivery_sends_zero_pastes() {
        // App changed
        let mut env = Av5aFake::new();
        env.inner.front = Some("notepad".into());
        let res = deliver_ex(&mut env, "texto", false, Some("chrome"), Some(7), false);
        assert_eq!(res, (Delivery::WindowChanged, Restore::NotApplicable));
        assert_eq!(env.paste_calls, 0);
        assert_eq!(env.inner.clip.as_deref(), Some("texto"));
        assert_eq!(
            delivery_evidence_for(res.0, None),
            DeliveryEvidence::NotSent
        );

        // Same app, window handle changed
        let mut env_win = Av5aFake::new();
        env_win.inner.window = Some(999);
        let res_win = deliver_ex(&mut env_win, "texto", false, Some("chrome"), Some(7), false);
        assert_eq!(res_win, (Delivery::WindowChanged, Restore::NotApplicable));
        assert_eq!(env_win.paste_calls, 0);
        assert_eq!(env_win.inner.clip.as_deref(), Some("texto"));
        assert_eq!(
            delivery_evidence_for(res_win.0, Some(false)),
            DeliveryEvidence::NotSent
        );
    }

    #[test]
    fn av5a_cancellation_before_send_paste_performs_zero_insertions() {
        // Cancel before touching clipboard
        let mut env_early = Av5aFake::new();
        env_early.inner.cancel_from_call = Some(1);
        let res_early = deliver_ex(
            &mut env_early,
            "texto",
            false,
            Some("chrome"),
            Some(7),
            false,
        );
        assert_eq!(res_early, (Delivery::Cancelled, Restore::NotApplicable));
        assert_eq!(env_early.paste_calls, 0);
        assert!(env_early.inner.log.is_empty());
        assert_eq!(env_early.inner.clip.as_deref(), Some("antigo"));
        assert_eq!(
            delivery_evidence_for(res_early.0, None),
            DeliveryEvidence::NotSent
        );

        // Cancel right before send_paste (after clipboard write and modifier release)
        let mut env_late = Av5aFake::new();
        env_late.inner.cancel_from_call = Some(2);
        let res_late = deliver_ex(
            &mut env_late,
            "texto",
            false,
            Some("chrome"),
            Some(7),
            false,
        );
        assert_eq!(res_late, (Delivery::Cancelled, Restore::NotApplicable));
        assert_eq!(env_late.paste_calls, 0);
        assert_eq!(env_late.inner.clip.as_deref(), Some("antigo"));
        assert_eq!(
            delivery_evidence_for(res_late.0, None),
            DeliveryEvidence::NotSent
        );
    }

    #[test]
    fn av5a_concurrent_user_copy_during_restore_delay_keeps_user_copy() {
        let mut env = Av5aFake::new();
        env.user_copy_during_restore_delay = Some("copia concorrente".into());

        let res = deliver_ex(&mut env, "ditado", false, Some("chrome"), Some(7), false);
        assert_eq!(res, (Delivery::Sent, Restore::UserCopyKept));
        assert_eq!(env.paste_calls, 1);
        assert_eq!(env.inner.clip.as_deref(), Some("copia concorrente"));
    }

    #[test]
    fn av5a_post_send_failure_never_duplicates_send_paste() {
        // 1. Synchronous Env: send_paste succeeded (uncertain delivery), post-send restore fails.
        let mut env = Av5aFake::new();
        env.fail_restore = true;
        let res = deliver_ex(&mut env, "ditado", false, Some("chrome"), Some(7), false);
        assert_eq!(res, (Delivery::Sent, Restore::NotApplicable));
        assert_eq!(
            env.paste_calls, 1,
            "must never retry send_paste on restore failure"
        );
        assert_eq!(
            delivery_evidence_for(res.0, None),
            DeliveryEvidence::Unverifiable
        );

        // 2. DeliveryActor: deferred restore fails after RESTORE_DELAY_MS; paste runs once.
        let state = SharedActorState::new(Some("original"));
        let (restore_tx, restore_rx) = mpsc::channel();

        struct FailingRestoreActorEnv {
            inner: ActorFakeEnv,
        }
        impl ActorBackend for FailingRestoreActorEnv {
            fn on_deferred_restore(&mut self, result: Restore, elapsed_ms: u128) {
                self.inner.on_deferred_restore(result, elapsed_ms);
            }
        }
        impl Env for FailingRestoreActorEnv {
            fn save_clipboard(&mut self) -> Saved {
                self.inner.save_clipboard()
            }
            fn current_text(&mut self) -> Option<String> {
                self.inner.current_text()
            }
            fn clipboard_sequence(&mut self) -> Option<u32> {
                self.inner.clipboard_sequence()
            }
            fn set_text(&mut self, text: &str) -> bool {
                self.inner.set_text(text)
            }
            fn clear(&mut self) -> bool {
                self.inner.clear()
            }
            fn restore_clipboard(&mut self, _saved: &Saved, _expected_seq: Option<u32>) -> Restore {
                Restore::NotApplicable
            }
            fn wait_released(&mut self) -> bool {
                self.inner.wait_released()
            }
            fn front_id(&mut self) -> Option<String> {
                self.inner.front_id()
            }
            fn front_window(&mut self) -> Option<u64> {
                self.inner.front_window()
            }
            fn send_paste(&mut self, shift: bool) -> Result<(), String> {
                self.inner.send_paste(shift)
            }
            fn sleep(&mut self, ms: u64) {
                self.inner.sleep(ms)
            }
        }

        let actor = DeliveryActor::spawn_named(
            "test-actor-post-send-no-dup",
            FailingRestoreActorEnv {
                inner: ActorFakeEnv::new(Arc::clone(&state), Some(restore_tx)),
            },
            40,
            0,
        );
        let res = actor.deliver_ex(
            "ditado unico".into(),
            false,
            Some("chrome".into()),
            Some(7),
            false,
            vec![],
            None,
        );
        assert_eq!(res, (Delivery::Sent, Restore::Deferred));
        let deferred_restore = restore_rx
            .recv_timeout(Duration::from_secs(1))
            .expect("deferred restore must run once");
        assert_eq!(deferred_restore, Restore::NotApplicable);

        let s = state.lock().unwrap();
        let paste_count = s
            .events
            .iter()
            .filter(|e| e.starts_with("paste_start:"))
            .count();
        assert_eq!(
            paste_count, 1,
            "deferred post-send restore failure must never duplicate send_paste"
        );
        assert_eq!(s.restores, vec![Restore::NotApplicable]);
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
        fn with_original_restored(body: impl FnOnce(&mut ActorSystemEnv)) {
            let _lock = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
            let mut env = ActorSystemEnv::new();
            let original = env.save_clipboard();
            if matches!(original, Saved::Other | Saved::Unknown) {
                eprintln!("clipboard holds non-text or occupied content: test skipped to keep it");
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
                let ok = env
                    .with_clipboard(|c| {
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
