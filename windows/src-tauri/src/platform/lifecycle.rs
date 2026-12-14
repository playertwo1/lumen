// Ciclo de vida do notebook Windows: energia (sleep/hibernate/wake), troca de monitor/DPI
// e retorno/mudança de conectividade de rede — tudo orientado a eventos do SO (0% CPU em repouso).
//
// Usa uma janela top-level invisível (WS_OVERLAPPED, sem parent, nunca exibida) porque janelas
// message-only (HWND_MESSAGE) não recebem broadcasts como WM_POWERBROADCAST e WM_DISPLAYCHANGE.

use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use tauri::{AppHandle, Emitter};

/// Janela de deduplicação entre `PBT_APMRESUMEAUTOMATIC` e `PBT_APMRESUMESUSPEND`, que o Windows
/// costuma entregar juntos em milissegundos ao acordar.
const WAKE_DEBOUNCE_MS: i64 = 5_000;
/// Janela mínima entre notificações consecutivas de retorno de rede.
const NETWORK_DEBOUNCE_MS: i64 = 2_000;

/// Rastreia suspensão/retomada por relógio de parede (`SystemTime`) e deduplica eventos duplos.
#[derive(Debug, Default)]
pub struct WakeTracker {
    suspend_wall_ms: Option<i64>,
    last_wake_wall_ms: Option<i64>,
}

impl WakeTracker {
    pub const fn new() -> Self {
        Self {
            suspend_wall_ms: None,
            last_wake_wall_ms: None,
        }
    }

    pub fn record_suspend(&mut self, now_wall_ms: i64) {
        self.suspend_wall_ms = Some(now_wall_ms);
    }

    /// Registra uma retomada. Devolve `Some(slept_ms)` se deve disparar a recuperação pós-wake,
    /// ou `None` se for um evento duplicado dentro da janela de debounce.
    pub fn record_resume(&mut self, now_wall_ms: i64) -> Option<i64> {
        if let Some(last) = self.last_wake_wall_ms {
            let since = now_wall_ms.saturating_sub(last);
            if (0..WAKE_DEBOUNCE_MS).contains(&since) {
                return None;
            }
        }
        let slept_ms = self
            .suspend_wall_ms
            .take()
            .map(|s| now_wall_ms.saturating_sub(s).max(0))
            .unwrap_or(0);
        self.last_wake_wall_ms = Some(now_wall_ms);
        Some(slept_ms)
    }
}

/// Evita rajadas de reconexão quando várias interfaces de rede mudam ao mesmo tempo.
#[derive(Debug, Default)]
pub struct NetworkChangeDebouncer {
    last_online_ms: Option<i64>,
}

impl NetworkChangeDebouncer {
    pub const fn new() -> Self {
        Self {
            last_online_ms: None,
        }
    }

    /// Devolve `true` se o retorno de conectividade deve disparar a recuperação de rede agora.
    pub fn should_notify(&mut self, online: bool, now_wall_ms: i64) -> bool {
        if !online {
            return false;
        }
        if let Some(last) = self.last_online_ms {
            let since = now_wall_ms.saturating_sub(last);
            if (0..NETWORK_DEBOUNCE_MS).contains(&since) {
                return false;
            }
        }
        self.last_online_ms = Some(now_wall_ms);
        true
    }
}

#[cfg_attr(not(windows), allow(dead_code))]
fn now_wall_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[cfg_attr(not(windows), allow(dead_code))]
static WAKE_TRACKER: Mutex<WakeTracker> = Mutex::new(WakeTracker::new());
#[cfg_attr(not(windows), allow(dead_code))]
static NET_DEBOUNCER: Mutex<NetworkChangeDebouncer> = Mutex::new(NetworkChangeDebouncer::new());

/// Recuperação unificada após retorno de sleep/hibernação.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn dispatch_system_wake(app: &AppHandle, slept_ms: i64) {
    crate::log::line(format!("lifecycle: retomada pós-sleep ({slept_ms} ms)"));
    crate::island::on_display_change(app);
    crate::fullscreen::recheck();
    crate::tasks::on_system_wake(app, slept_ms);
    crate::whatsapp::on_system_wake();
    crate::orbit::ponte::wake();
    crate::google::wake_scheduler(app);
    crate::vigia::on_system_wake(app);
    crate::rotinas::rearmar(app);
    crate::integrations::on_system_wake();
    let _ = app.emit_to(crate::island::WINDOW_LABEL, "system-wake", slept_ms);
}

/// Recuperação unificada quando a conectividade de rede volta/muda para online.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn dispatch_network_online(app: &AppHandle) {
    crate::log::line("lifecycle: conectividade de rede disponível");
    crate::orbit::ponte::wake();
    crate::tasks::wake_sync(app);
    crate::whatsapp::on_network_online();
    crate::google::wake_scheduler(app);
    let _ = app.emit_to(crate::island::WINDOW_LABEL, "network-online", ());
}

#[cfg(windows)]
pub use real::{shutdown, start};

#[cfg(not(windows))]
pub fn start(_app: AppHandle) {}

#[cfg(not(windows))]
pub fn shutdown() {}

#[cfg(windows)]
mod real {
    use std::ffi::c_void;
    use std::sync::atomic::{AtomicBool, AtomicIsize, Ordering};
    use std::sync::OnceLock;

    use tauri::AppHandle;
    use windows::core::{w, PCWSTR};
    use windows::Win32::Foundation::{HANDLE, HINSTANCE, HWND, LPARAM, LRESULT, WPARAM};
    use windows::Win32::NetworkManagement::IpHelper::{
        CancelMibChangeNotify2, NotifyNetworkConnectivityHintChange,
    };
    use windows::Win32::Networking::WinSock::{
        NetworkConnectivityLevelHintNone, NL_NETWORK_CONNECTIVITY_HINT,
    };
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::System::Power::{
        RegisterSuspendResumeNotification, UnregisterSuspendResumeNotification, HPOWERNOTIFY,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetMessageW,
        PostMessageW, PostQuitMessage, RegisterClassW, TranslateMessage, MSG,
        PBT_APMRESUMEAUTOMATIC, PBT_APMRESUMESUSPEND, PBT_APMSUSPEND, REGISTER_NOTIFICATION_FLAGS,
        WINDOW_EX_STYLE, WM_CLOSE, WM_DESTROY, WM_DISPLAYCHANGE, WM_DPICHANGED, WM_POWERBROADCAST,
        WNDCLASSW, WS_OVERLAPPED,
    };

    use super::{
        dispatch_network_online, dispatch_system_wake, now_wall_ms, NET_DEBOUNCER, WAKE_TRACKER,
    };

    /// `DEVICE_NOTIFY_WINDOW_HANDLE` = 0 na Win32 API.
    const DEVICE_NOTIFY_WINDOW_HANDLE: REGISTER_NOTIFICATION_FLAGS = REGISTER_NOTIFICATION_FLAGS(0);

    static RUNNING: AtomicBool = AtomicBool::new(false);
    static WINDOW: AtomicIsize = AtomicIsize::new(0);
    static APP: OnceLock<AppHandle> = OnceLock::new();

    pub fn start(app: AppHandle) {
        let _ = APP.set(app);
        if RUNNING.swap(true, Ordering::SeqCst) {
            return;
        }
        let _ = std::thread::Builder::new()
            .name("lumen-lifecycle".into())
            .spawn(|| {
                run();
                WINDOW.store(0, Ordering::SeqCst);
                RUNNING.store(false, Ordering::SeqCst);
            });
    }

    pub fn shutdown() {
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
            let class = w!("LumenLifecycleWindow");
            let wc = WNDCLASSW {
                lpfnWndProc: Some(wnd_proc),
                hInstance: instance,
                lpszClassName: class,
                ..Default::default()
            };
            RegisterClassW(&wc);
            // Janela top-level oculta (sem parent = None) para receber broadcasts do sistema.
            let Ok(hwnd) = CreateWindowExW(
                WINDOW_EX_STYLE(0),
                class,
                w!(""),
                WS_OVERLAPPED,
                0,
                0,
                0,
                0,
                None,
                None,
                Some(instance),
                None,
            ) else {
                crate::log::line("lifecycle: falha ao criar janela oculta de eventos");
                return;
            };
            WINDOW.store(hwnd.0 as isize, Ordering::SeqCst);

            let power_handle: Option<HPOWERNOTIFY> =
                RegisterSuspendResumeNotification(HANDLE(hwnd.0), DEVICE_NOTIFY_WINDOW_HANDLE).ok();

            let mut net_handle = HANDLE::default();
            let net_registered = NotifyNetworkConnectivityHintChange(
                Some(on_network_connectivity_change),
                None,
                false,
                &mut net_handle,
            )
            .is_ok();

            let mut msg = MSG::default();
            while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }

            if net_registered && !net_handle.is_invalid() {
                let _ = CancelMibChangeNotify2(net_handle);
            }
            if let Some(h) = power_handle {
                let _ = UnregisterSuspendResumeNotification(h);
            }
        }
    }

    unsafe extern "system" fn on_network_connectivity_change(
        _caller_context: *const c_void,
        hint: NL_NETWORK_CONNECTIVITY_HINT,
    ) {
        let online = hint.ConnectivityLevel != NetworkConnectivityLevelHintNone;
        let should = NET_DEBOUNCER
            .lock()
            .map(|mut d| d.should_notify(online, now_wall_ms()))
            .unwrap_or(false);
        if !should {
            return;
        }
        if let Some(app) = APP.get().cloned() {
            tauri::async_runtime::spawn(async move {
                dispatch_network_online(&app);
            });
        }
    }

    unsafe extern "system" fn wnd_proc(
        hwnd: HWND,
        message: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        match message {
            WM_POWERBROADCAST => {
                let event = wparam.0 as u32;
                if event == PBT_APMSUSPEND {
                    if let Ok(mut tracker) = WAKE_TRACKER.lock() {
                        tracker.record_suspend(now_wall_ms());
                    }
                } else if event == PBT_APMRESUMEAUTOMATIC || event == PBT_APMRESUMESUSPEND {
                    let slept = WAKE_TRACKER
                        .lock()
                        .ok()
                        .and_then(|mut tracker| tracker.record_resume(now_wall_ms()));
                    if let (Some(slept_ms), Some(app)) = (slept, APP.get().cloned()) {
                        tauri::async_runtime::spawn(async move {
                            dispatch_system_wake(&app, slept_ms);
                        });
                    }
                }
                LRESULT(1)
            }
            WM_DISPLAYCHANGE | WM_DPICHANGED => {
                if let Some(app) = APP.get().cloned() {
                    let handle = app.clone();
                    let _ = app.run_on_main_thread(move || {
                        crate::island::on_display_change(&handle);
                        crate::fullscreen::recheck();
                    });
                }
                LRESULT(0)
            }
            WM_CLOSE => {
                let _ = DestroyWindow(hwnd);
                LRESULT(0)
            }
            WM_DESTROY => {
                PostQuitMessage(0);
                LRESULT(0)
            }
            _ => DefWindowProcW(hwnd, message, wparam, lparam),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wake_tracker_measures_sleep_duration_and_deduplicates_double_resume() {
        let mut tracker = WakeTracker::new();
        tracker.record_suspend(1_000_000);
        // PBT_APMRESUMEAUTOMATIC 20 minutos depois
        assert_eq!(
            tracker.record_resume(1_000_000 + 20 * 60_000),
            Some(20 * 60_000)
        );
        // PBT_APMRESUMESUSPEND 50 ms depois é deduplicado
        assert_eq!(tracker.record_resume(1_000_000 + 20 * 60_000 + 50), None);
        // Outro ciclo de sleep/wake mais tarde dispara normalmente
        tracker.record_suspend(5_000_000);
        assert_eq!(tracker.record_resume(5_030_000), Some(30_000));
    }

    #[test]
    fn wake_tracker_handles_resume_without_suspend_and_backwards_clock() {
        let mut tracker = WakeTracker::new();
        assert_eq!(tracker.record_resume(10_000), Some(0));
        tracker.record_suspend(50_000);
        // Relógio ajustado para trás durante o sleep nunca gera duração negativa
        assert_eq!(tracker.record_resume(40_000), Some(0));
    }

    #[test]
    fn network_debouncer_ignores_offline_and_coalesces_bursts() {
        let mut d = NetworkChangeDebouncer::new();
        assert!(!d.should_notify(false, 1_000));
        assert!(d.should_notify(true, 1_000));
        assert!(!d.should_notify(true, 1_500));
        assert!(d.should_notify(true, 3_500));
    }
}
