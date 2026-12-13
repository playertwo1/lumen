// Perfis por app: o que a ilha faz enquanto um programa escolhido está na frente.
//
//  - "hide":   a ilha some (a mesma saída do modo tela cheia, em fullscreen.rs; um pedido de permissão
//              pendente a traz de volta);
//  - "alerts": só avisos importantes: nada abre sozinho, salvo pedidos de permissão (a página cuida disso,
//              ao ouvir o evento `app-profile`).
//
// O programa da frente vem de um gancho de eventos do Windows (EVENT_SYSTEM_FOREGROUND): uma thread parada num
// laço de mensagens, que só acorda quando a janela da frente muda. Sem nenhum perfil, o gancho nem existe.
// A ideia (regras por app, a primeira que vale) vem do BrimDeck (Apache-2.0); o código é daqui.

use std::collections::BTreeMap;

use serde::Serialize;

/// Os dois modos que a pessoa escolhe por app.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    Hide,
    Alerts,
}

impl Mode {
    pub fn parse(raw: &str) -> Option<Mode> {
        match raw {
            "hide" => Some(Mode::Hide),
            "alerts" => Some(Mode::Alerts),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Mode::Hide => "hide",
            Mode::Alerts => "alerts",
        }
    }
}

/// `C:\Programas\Jogo.EXE` ou `Jogo.exe` → `jogo.exe`: só o nome do arquivo, em minúsculas.
pub fn normalise_exe(name: &str) -> String {
    name.trim()
        .rsplit(['\\', '/'])
        .next()
        .unwrap_or("")
        .to_lowercase()
}

/// O modo do programa que está na frente, se a pessoa deu um perfil a ele.
pub fn mode_for(profiles: &BTreeMap<String, String>, exe: &str) -> Option<Mode> {
    let exe = normalise_exe(exe);
    if exe.is_empty() {
        return None;
    }
    profiles
        .iter()
        .find(|(k, _)| normalise_exe(k) == exe)
        .and_then(|(_, v)| Mode::parse(v))
}

/// Os apps recentes: o último na frente, sem repetir, no máximo `max`.
pub fn remember(recent: &mut Vec<String>, exe: &str, max: usize) {
    let exe = normalise_exe(exe);
    if exe.is_empty() {
        return;
    }
    recent.retain(|e| *e != exe);
    recent.insert(0, exe);
    recent.truncate(max);
}

/// Programas que aparecem na frente sem serem "um app": cascas do sistema e hospedeiros de janelas.
pub fn is_system_noise(exe: &str) -> bool {
    matches!(
        normalise_exe(exe).as_str(),
        "explorer.exe"
            | "applicationframehost.exe"
            | "textinputhost.exe"
            | "searchhost.exe"
            | "searchapp.exe"
            | "startmenuexperiencehost.exe"
            | "shellexperiencehost.exe"
            | "lockapp.exe"
            | "systemsettings.exe"
            | "dwm.exe"
            | "csrss.exe"
    )
}

/// `jogo.exe` → `Jogo`; `visual studio.exe` → `Visual studio`.
pub fn display_name(exe: &str) -> String {
    let stem = exe.strip_suffix(".exe").unwrap_or(exe);
    let mut chars = stem.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
        None => String::new(),
    }
}

/// Um app da lista que a pessoa escolhe com cliques.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppChoice {
    pub exe: String,
    pub name: String,
}

/// O aviso que a ilha recebe a cada troca de perfil.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProfilePayload {
    /// "hide", "alerts" ou nulo (sem perfil para o app da frente).
    mode: Option<&'static str>,
}

#[cfg(windows)]
pub use real::sync;

#[cfg(not(windows))]
pub fn sync(_app: &tauri::AppHandle, _profiles: &BTreeMap<String, String>) {}

/// Os apps que a pessoa pode escolher: os que têm janela aberta agora e os que passaram pela frente há pouco.
#[tauri::command]
pub fn app_profiles_candidates() -> Vec<AppChoice> {
    #[cfg(windows)]
    {
        real::candidates()
    }
    #[cfg(not(windows))]
    {
        Vec::new()
    }
}

#[cfg(windows)]
mod real {
    use std::sync::atomic::Ordering;
    use std::sync::Mutex;

    use tauri::{AppHandle, Emitter, Manager};
    use windows::core::{BOOL, PWSTR};
    use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, WPARAM};
    use windows::Win32::System::Threading::{
        GetCurrentThreadId, OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows::Win32::UI::Accessibility::{SetWinEventHook, UnhookWinEvent, HWINEVENTHOOK};
    use windows::Win32::UI::WindowsAndMessaging::{
        DispatchMessageW, EnumWindows, GetForegroundWindow, GetMessageW, GetWindow, GetWindowLongW,
        GetWindowTextLengthW, GetWindowThreadProcessId, IsWindowVisible, PostThreadMessageW,
        TranslateMessage, EVENT_SYSTEM_FOREGROUND, GWL_EXSTYLE, GW_OWNER, MSG,
        WINEVENT_OUTOFCONTEXT, WINEVENT_SKIPOWNPROCESS, WM_QUIT, WS_EX_TOOLWINDOW,
    };

    use super::*;
    use crate::fullscreen::FullscreenControl;

    const RECENT_MAX: usize = 20;

    struct Inner {
        app: Option<AppHandle>,
        profiles: BTreeMap<String, String>,
        recent: Vec<String>,
        /// A thread do gancho: id (para o WM_QUIT) e o handle.
        thread: Option<(u32, std::thread::JoinHandle<()>)>,
        /// O último modo avisado, para não repetir o evento.
        last: Option<Option<Mode>>,
    }

    static INNER: Mutex<Inner> = Mutex::new(Inner {
        app: None,
        profiles: BTreeMap::new(),
        recent: Vec::new(),
        thread: None,
        last: None,
    });

    /// O nome do programa dono da janela, em minúsculas.
    fn exe_of(hwnd: HWND) -> Option<String> {
        if hwnd.0.is_null() {
            return None;
        }
        unsafe {
            let mut pid = 0u32;
            GetWindowThreadProcessId(hwnd, Some(&mut pid));
            if pid == 0 {
                return None;
            }
            let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
            let mut buf = [0u16; 1024];
            let mut len = buf.len() as u32;
            let named = QueryFullProcessImageNameW(
                process,
                PROCESS_NAME_WIN32,
                PWSTR(buf.as_mut_ptr()),
                &mut len,
            );
            let _ = CloseHandle(process);
            named.ok()?;
            Some(normalise_exe(&String::from_utf16_lossy(
                &buf[..len as usize],
            )))
        }
    }

    /// A janela da frente mudou (ou o gancho acabou de ligar): decide o modo e avisa.
    fn on_foreground(hwnd: HWND) {
        let exe = exe_of(hwnd).unwrap_or_default();
        let (app, mode, changed) = {
            let mut inner = INNER.lock().unwrap();
            let Some(app) = inner.app.clone() else { return };
            if !exe.is_empty() && !is_system_noise(&exe) {
                remember(&mut inner.recent, &exe, RECENT_MAX);
            }
            let mode = mode_for(&inner.profiles, &exe);
            let changed = inner.last != Some(mode);
            inner.last = Some(mode);
            (app, mode, changed)
        };
        if !changed {
            return;
        }
        if let Some(control) = app.try_state::<FullscreenControl>() {
            control
                .profile_hide
                .store(mode == Some(Mode::Hide), Ordering::Relaxed);
            crate::fullscreen::recheck();
        }
        let _ = app.emit_to(
            crate::island::WINDOW_LABEL,
            "app-profile",
            ProfilePayload {
                mode: mode.map(Mode::as_str),
            },
        );
    }

    unsafe extern "system" fn foreground_changed(
        _hook: HWINEVENTHOOK,
        _event: u32,
        hwnd: HWND,
        _id_object: i32,
        _id_child: i32,
        _thread: u32,
        _time: u32,
    ) {
        on_foreground(hwnd);
    }

    fn start_thread() -> Option<(u32, std::thread::JoinHandle<()>)> {
        let (ready_tx, ready_rx) = std::sync::mpsc::channel::<Option<u32>>();
        let handle = std::thread::Builder::new()
            .name("lumen-app-profiles".into())
            .spawn(move || unsafe {
                let hook = SetWinEventHook(
                    EVENT_SYSTEM_FOREGROUND,
                    EVENT_SYSTEM_FOREGROUND,
                    None,
                    Some(foreground_changed),
                    0,
                    0,
                    WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS,
                );
                if hook.0.is_null() {
                    let _ = ready_tx.send(None);
                    return;
                }
                let _ = ready_tx.send(Some(GetCurrentThreadId()));
                // Parada aqui até chegar um evento ou o WM_QUIT.
                let mut msg = MSG::default();
                while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                    let _ = TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
                let _ = UnhookWinEvent(hook);
            })
            .ok()?;
        match ready_rx.recv_timeout(std::time::Duration::from_secs(3)) {
            Ok(Some(id)) => Some((id, handle)),
            _ => None,
        }
    }

    /// Liga o gancho com os perfis da pessoa, ou o desliga quando não há nenhum. Chamado ao abrir o app e a cada
    /// vez que as configurações são salvas.
    pub fn sync(app: &AppHandle, profiles: &BTreeMap<String, String>) {
        let wanted: BTreeMap<String, String> = profiles
            .iter()
            .filter(|(_, v)| Mode::parse(v).is_some())
            .map(|(k, v)| (normalise_exe(k), v.clone()))
            .filter(|(k, _)| !k.is_empty())
            .collect();
        let (to_stop, start) = {
            let mut inner = INNER.lock().unwrap();
            inner.app = Some(app.clone());
            inner.profiles = wanted.clone();
            // Os perfis mudaram: o modo do app da frente é decidido de novo.
            inner.last = None;
            if wanted.is_empty() {
                (inner.thread.take(), false)
            } else {
                (None, inner.thread.is_none())
            }
        };
        if let Some((id, handle)) = to_stop {
            unsafe {
                let _ = PostThreadMessageW(id, WM_QUIT, WPARAM(0), LPARAM(0));
            }
            let _ = handle.join();
            if let Some(control) = app.try_state::<FullscreenControl>() {
                control.profile_hide.store(false, Ordering::Relaxed);
                crate::fullscreen::recheck();
            }
            let _ = app.emit_to(
                crate::island::WINDOW_LABEL,
                "app-profile",
                ProfilePayload { mode: None },
            );
            return;
        }
        if start {
            match start_thread() {
                Some(thread) => INNER.lock().unwrap().thread = Some(thread),
                None => {
                    crate::log::line("perfis por app: o gancho de janela da frente não ligou");
                    return;
                }
            }
        }
        if !wanted.is_empty() {
            on_foreground(unsafe { GetForegroundWindow() });
        }
    }

    unsafe extern "system" fn collect(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let list = &mut *(lparam.0 as *mut Vec<String>);
        if !IsWindowVisible(hwnd).as_bool() || GetWindowTextLengthW(hwnd) == 0 {
            return true.into();
        }
        // Janelas de ferramenta e as que têm dono não são "o app".
        if GetWindowLongW(hwnd, GWL_EXSTYLE) as u32 & WS_EX_TOOLWINDOW.0 != 0 {
            return true.into();
        }
        if GetWindow(hwnd, GW_OWNER).is_ok_and(|owner| !owner.0.is_null()) {
            return true.into();
        }
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid != std::process::id() {
            if let Some(exe) = exe_of(hwnd) {
                list.push(exe);
            }
        }
        true.into()
    }

    pub fn candidates() -> Vec<AppChoice> {
        let mut running: Vec<String> = Vec::new();
        unsafe {
            let _ = EnumWindows(
                Some(collect),
                LPARAM(&mut running as *mut Vec<String> as isize),
            );
        }
        let recent = INNER.lock().unwrap().recent.clone();
        let mut seen: Vec<String> = Vec::new();
        for exe in recent.into_iter().chain(running) {
            if !exe.is_empty() && !is_system_noise(&exe) && !seen.contains(&exe) {
                seen.push(exe);
            }
        }
        seen.into_iter()
            .map(|exe| AppChoice {
                name: display_name(&exe),
                exe,
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn profiles() -> BTreeMap<String, String> {
        BTreeMap::from([
            ("Jogo.exe".to_string(), "hide".to_string()),
            ("chrome.exe".to_string(), "alerts".to_string()),
            ("estranho.exe".to_string(), "outra-coisa".to_string()),
        ])
    }

    #[test]
    fn exe_names_are_compared_without_path_or_case() {
        assert_eq!(normalise_exe(r"C:\Games\Jogo.EXE"), "jogo.exe");
        assert_eq!(normalise_exe("  Chrome.exe "), "chrome.exe");
        assert_eq!(normalise_exe("/usr/bin/App"), "app");
        assert_eq!(normalise_exe(""), "");
    }

    #[test]
    fn the_foreground_app_gets_its_mode() {
        let p = profiles();
        assert_eq!(mode_for(&p, "jogo.exe"), Some(Mode::Hide));
        assert_eq!(mode_for(&p, r"C:\x\JOGO.exe"), Some(Mode::Hide));
        assert_eq!(mode_for(&p, "chrome.exe"), Some(Mode::Alerts));
    }

    #[test]
    fn an_app_without_profile_or_with_an_unknown_mode_changes_nothing() {
        let p = profiles();
        assert_eq!(mode_for(&p, "code.exe"), None);
        assert_eq!(mode_for(&p, "estranho.exe"), None);
        assert_eq!(mode_for(&p, ""), None);
        assert_eq!(mode_for(&BTreeMap::new(), "jogo.exe"), None);
    }

    #[test]
    fn recent_apps_keep_the_latest_first_without_repeats_and_capped() {
        let mut recent = Vec::new();
        for exe in ["a.exe", "b.exe", "C.exe", "a.exe"] {
            remember(&mut recent, exe, 3);
        }
        assert_eq!(recent, ["a.exe", "c.exe", "b.exe"]);
        remember(&mut recent, "d.exe", 3);
        assert_eq!(recent, ["d.exe", "a.exe", "c.exe"]);
        remember(&mut recent, "", 3);
        assert_eq!(recent.len(), 3);
    }

    #[test]
    fn system_shells_are_not_offered_and_names_are_readable() {
        assert!(is_system_noise("Explorer.exe"));
        assert!(is_system_noise(r"C:\Windows\ApplicationFrameHost.exe"));
        assert!(!is_system_noise("chrome.exe"));
        assert_eq!(display_name("jogo.exe"), "Jogo");
        assert_eq!(display_name("code.exe"), "Code");
        assert_eq!(display_name(""), "");
    }
}
