// A guarda da área de transferência que o ditado usa para colar (`flow::paste`) e que o histórico
// (`clipboard`) respeita:
//
// - `suppress_watch`: enquanto uma transação do Lumen roda, o vigia não agenda nada nem abre o clipboard.
// - `mark_own` e `sequence`: a sequência que o próprio Lumen escreveu, para ela não entrar no histórico, e
//   a sequência atual do sistema para a colagem saber se alguém copiou algo por cima.
// - `remember_target_window`: a janela externa que estava na frente antes de a ilha ativar.
//
// Só guarda números e a janela; nunca o texto copiado. Windows.

use std::sync::atomic::{AtomicU32, AtomicUsize, Ordering};
#[cfg(windows)]
use std::sync::Mutex;

use windows::Win32::System::DataExchange::GetClipboardSequenceNumber;

/// Active watcher-suppression scopes (ref-counted so overlapping transactions stay suppressed).
static WATCH_SUPPRESSED: AtomicUsize = AtomicUsize::new(0);

/// Sequência do clipboard que o próprio Lumen escreveu por último (lida pelo vigia em `clipboard::watch`).
pub(crate) static OWN: AtomicU32 = AtomicU32::new(0);

#[cfg(windows)]
static TARGET_WINDOW: Mutex<Option<u64>> = Mutex::new(None);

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

/// Current OS clipboard sequence number (`GetClipboardSequenceNumber` on Windows).
pub(crate) fn raw_sequence() -> u32 {
    unsafe { GetClipboardSequenceNumber() }
}

/// Marks the current clipboard sequence number as written by Lumen itself so it is not recorded in history.
pub fn mark_own() {
    OWN.store(raw_sequence(), Ordering::Relaxed);
}

/// Current OS clipboard sequence number (`GetClipboardSequenceNumber` on Windows).
pub fn sequence() -> Option<u32> {
    Some(raw_sequence())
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

/// A janela externa guardada por `remember_target_window`, se houver.
#[cfg(windows)]
pub(crate) fn target_window() -> Option<u64> {
    *TARGET_WINDOW.lock().unwrap_or_else(|e| e.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;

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
}
