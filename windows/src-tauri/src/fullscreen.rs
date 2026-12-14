use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
#[cfg(windows)]
use std::sync::Mutex;
#[cfg(windows)]
use std::thread;

use tauri::AppHandle;
#[cfg(windows)]
use windows::Win32::Foundation::{HWND, LPARAM, RECT, WPARAM};
#[cfg(windows)]
use windows::Win32::Graphics::Gdi::{
    GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
};
#[cfg(windows)]
use windows::Win32::System::Threading::GetCurrentThreadId;
#[cfg(windows)]
use windows::Win32::UI::Accessibility::{SetWinEventHook, UnhookWinEvent, HWINEVENTHOOK};
#[cfg(windows)]
use windows::Win32::UI::WindowsAndMessaging::{
    DispatchMessageW, GetClassNameW, GetForegroundWindow, GetMessageW, GetWindowRect,
    GetWindowThreadProcessId, IsIconic, IsWindowVisible, PostThreadMessageW, TranslateMessage,
    EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_MINIMIZEEND, EVENT_SYSTEM_MINIMIZESTART,
    EVENT_SYSTEM_MOVESIZEEND, EVENT_SYSTEM_SWITCHEND, MSG, WINEVENT_OUTOFCONTEXT,
    WINEVENT_SKIPOWNPROCESS, WM_APP, WM_QUIT,
};

#[cfg(windows)]
use crate::island;

#[derive(Clone, Default)]
pub struct FullscreenControl {
    pending: Arc<AtomicBool>,
    /// O app da frente tem o perfil "Esconder a ilha" (app_profiles.rs): a mesma saída da tela cheia.
    pub profile_hide: Arc<AtomicBool>,
    /// A ilha está escondida neste momento por tela cheia ou perfil "Esconder a ilha".
    hidden: Arc<AtomicBool>,
}

impl FullscreenControl {
    pub fn set_pending(&self, pending: bool) {
        self.pending.store(pending, Ordering::Relaxed);
        recheck();
    }

    #[cfg_attr(not(windows), allow(dead_code))]
    pub fn set_hidden(&self, hidden: bool) {
        self.hidden.store(hidden, Ordering::Relaxed);
    }

    /// Verdadeiro quando a ilha está escondida por tela cheia ou perfil de app (sem aprovação pendente).
    pub fn is_hidden(&self) -> bool {
        self.hidden.load(Ordering::Relaxed)
            || should_hide_island(
                self.profile_hide.load(Ordering::Relaxed),
                self.pending.load(Ordering::Relaxed),
            )
    }
}

#[cfg(windows)]
mod hook {
    use super::*;

    const WM_RECHECK: u32 = WM_APP + 1;

    struct State {
        app: Option<AppHandle>,
        control: Option<FullscreenControl>,
        hidden: bool,
        thread_id: Option<u32>,
    }

    static STATE: Mutex<State> = Mutex::new(State {
        app: None,
        control: None,
        hidden: false,
        thread_id: None,
    });

    fn evaluate() {
        let (app, control, was_hidden) = {
            let guard = STATE.lock().unwrap();
            let (Some(app), Some(control)) = (guard.app.clone(), guard.control.clone()) else {
                return;
            };
            (app, control, guard.hidden)
        };
        let fullscreen = island::window(&app)
            .and_then(|win| {
                let island = win.hwnd().ok()?;
                let foreground = unsafe { GetForegroundWindow() };
                Some(is_fullscreen_on_monitor(foreground, HWND(island.0)))
            })
            .unwrap_or(false);
        let should_hide = should_hide_island(
            hidden_by_context(fullscreen, control.profile_hide.load(Ordering::Relaxed)),
            control.pending.load(Ordering::Relaxed),
        );
        if should_hide != was_hidden {
            if let Some(win) = island::window(&app) {
                let result = if should_hide { win.hide() } else { win.show() };
                if result.is_ok() {
                    STATE.lock().unwrap().hidden = should_hide;
                    control.set_hidden(should_hide);
                }
            }
        }
    }

    unsafe extern "system" fn on_win_event(
        _hook: HWINEVENTHOOK,
        _event: u32,
        _hwnd: HWND,
        _id_object: i32,
        _id_child: i32,
        _thread: u32,
        _time: u32,
    ) {
        evaluate();
    }

    pub fn start(app: AppHandle, control: FullscreenControl) {
        {
            let mut guard = STATE.lock().unwrap();
            if guard.thread_id.is_some() {
                return;
            }
            guard.app = Some(app);
            guard.control = Some(control);
            guard.hidden = false;
        }
        let _ = thread::Builder::new()
            .name("lumen-fullscreen-hook".into())
            .spawn(|| unsafe {
                let tid = GetCurrentThreadId();
                STATE.lock().unwrap().thread_id = Some(tid);

                let flags = WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS;
                let hook_fg = SetWinEventHook(
                    EVENT_SYSTEM_FOREGROUND,
                    EVENT_SYSTEM_FOREGROUND,
                    None,
                    Some(on_win_event),
                    0,
                    0,
                    flags,
                );
                let hook_movesize = SetWinEventHook(
                    EVENT_SYSTEM_MOVESIZEEND,
                    EVENT_SYSTEM_MOVESIZEEND,
                    None,
                    Some(on_win_event),
                    0,
                    0,
                    flags,
                );
                let hook_switch_min = SetWinEventHook(
                    EVENT_SYSTEM_SWITCHEND,
                    EVENT_SYSTEM_MINIMIZEEND,
                    None,
                    Some(on_win_event),
                    0,
                    0,
                    flags,
                );
                // Garante que EVENT_SYSTEM_MINIMIZESTART também está coberto (0x15..=0x17).
                let _ = EVENT_SYSTEM_MINIMIZESTART;

                evaluate();

                let mut msg = MSG::default();
                while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                    if msg.message == WM_RECHECK {
                        evaluate();
                        continue;
                    }
                    let _ = TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }

                for h in [hook_fg, hook_movesize, hook_switch_min] {
                    if !h.0.is_null() {
                        let _ = UnhookWinEvent(h);
                    }
                }
                STATE.lock().unwrap().thread_id = None;
            });
    }

    pub fn recheck() {
        let tid = STATE.lock().unwrap().thread_id;
        if let Some(tid) = tid {
            unsafe {
                let _ = PostThreadMessageW(tid, WM_RECHECK, WPARAM(0), LPARAM(0));
            }
        }
    }

    pub fn shutdown() {
        let tid = STATE.lock().unwrap().thread_id.take();
        if let Some(tid) = tid {
            unsafe {
                let _ = PostThreadMessageW(tid, WM_QUIT, WPARAM(0), LPARAM(0));
            }
        }
    }
}

#[cfg(windows)]
pub fn start(app: AppHandle, control: FullscreenControl) {
    hook::start(app, control);
}

#[cfg(not(windows))]
pub fn start(_app: AppHandle, _control: FullscreenControl) {}

#[cfg(windows)]
pub fn recheck() {
    hook::recheck();
}

#[cfg(not(windows))]
pub fn recheck() {}

#[cfg(windows)]
pub fn shutdown() {
    hook::shutdown();
}

#[cfg(not(windows))]
#[allow(dead_code)]
pub fn shutdown() {}

// shortcut: geometry-only detection misses exclusive modes that do not expose a covering foreground window; upgrade if owner tests show misses.
#[cfg(windows)]
fn is_fullscreen_on_monitor(foreground: HWND, island: HWND) -> bool {
    unsafe {
        if foreground.0.is_null() {
            return false;
        }
        let mut class = [0u16; 64];
        let length = GetClassNameW(foreground, &mut class);
        let class = String::from_utf16_lossy(&class[..length.max(0) as usize]);
        if !eligible_window(
            IsWindowVisible(foreground).as_bool(),
            IsIconic(foreground).as_bool(),
            GetWindowThreadProcessId(foreground, None) == std::process::id(),
            &class,
        ) {
            return false;
        }

        let mut window = RECT::default();
        if GetWindowRect(foreground, &mut window).is_err() {
            return false;
        }
        let monitor = MonitorFromWindow(island, MONITOR_DEFAULTTONEAREST);
        if monitor.is_invalid() {
            return false;
        }
        let mut info = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        if !GetMonitorInfoW(monitor, &mut info).as_bool() {
            return false;
        }
        covers(window, info.rcMonitor)
    }
}

#[cfg_attr(not(windows), allow(dead_code))]
fn eligible_window(visible: bool, minimized: bool, own_process: bool, class: &str) -> bool {
    visible
        && !minimized
        && !own_process
        && !matches!(
            class,
            "Progman" | "WorkerW" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd"
        )
}

#[cfg(windows)]
fn covers(window: RECT, monitor: RECT) -> bool {
    window.left < window.right
        && window.top < window.bottom
        && monitor.left < monitor.right
        && monitor.top < monitor.bottom
        && window.left <= monitor.left
        && window.top <= monitor.top
        && window.right >= monitor.right
        && window.bottom >= monitor.bottom
}

/// A tela cheia e o perfil "Esconder a ilha" de um app pedem a mesma coisa: ilha escondida.
#[cfg_attr(not(windows), allow(dead_code))]
fn hidden_by_context(fullscreen: bool, profile_hide: bool) -> bool {
    fullscreen || profile_hide
}

#[cfg_attr(not(windows), allow(dead_code))]
fn should_hide_island(fullscreen: bool, has_pending_approval: bool) -> bool {
    fullscreen && !has_pending_approval
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    fn rect(left: i32, top: i32, right: i32, bottom: i32) -> RECT {
        RECT {
            left,
            top,
            right,
            bottom,
        }
    }

    #[cfg(windows)]
    #[test]
    fn synthetic_window_must_cover_the_entire_island_monitor() {
        let monitor = rect(-1920, 0, 0, 1080);
        assert!(covers(rect(-1920, 0, 0, 1080), monitor));
        assert!(covers(rect(-2000, -20, 20, 1100), monitor));
        assert!(!covers(rect(-1919, 0, 0, 1080), monitor));
        assert!(!covers(rect(-1920, 0, 0, 1079), monitor));
        assert!(!covers(rect(0, 0, 0, 1080), monitor));
    }

    #[test]
    fn synthetic_fullscreen_policy_restores_for_pending_approval() {
        assert!(!should_hide_island(false, false));
        assert!(should_hide_island(true, false));
        assert!(!should_hide_island(true, true));
        assert!(!should_hide_island(false, true));
    }

    #[test]
    fn an_app_profile_hides_the_island_like_fullscreen_and_still_yields_to_approvals() {
        assert!(should_hide_island(hidden_by_context(false, true), false));
        assert!(!should_hide_island(hidden_by_context(false, true), true));
        assert!(!should_hide_island(hidden_by_context(false, false), false));
    }

    #[test]
    fn fullscreen_control_reports_hidden_state_for_broker_fallback() {
        let ctrl = FullscreenControl::default();
        assert!(!ctrl.is_hidden());
        ctrl.set_hidden(true);
        assert!(ctrl.is_hidden());
        ctrl.set_hidden(false);
        assert!(!ctrl.is_hidden());

        ctrl.profile_hide.store(true, Ordering::Relaxed);
        assert!(ctrl.is_hidden());
        ctrl.set_pending(true);
        assert!(!ctrl.is_hidden());
    }

    #[test]
    fn synthetic_non_app_surfaces_do_not_hide_the_island() {
        assert!(!eligible_window(true, false, false, "Progman"));
        assert!(!eligible_window(true, false, false, "Shell_TrayWnd"));
        assert!(!eligible_window(
            true,
            false,
            true,
            "ApplicationFrameWindow"
        ));
        assert!(!eligible_window(false, false, false, "GameWindow"));
        assert!(!eligible_window(true, true, false, "GameWindow"));
        assert!(eligible_window(true, false, false, "GameWindow"));
    }
}
