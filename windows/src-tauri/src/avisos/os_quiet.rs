//! Estado de silêncio do sistema operacional (tela cheia, apresentação, não perturbe).
//! Sem leitura das notificações do Windows — apenas `SHQueryUserNotificationState` sob demanda.

use serde::Serialize;
use tauri::WebviewWindow;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuietView {
    pub locked: bool,
    /// `"tela-cheia"`, `"apresentacao"` ou `"nao-perturbe"`.
    pub busy: Option<&'static str>,
}

/// O código de `SHQueryUserNotificationState` em "o que impede de aparecer".
pub fn ocupado_do_codigo(codigo: i32) -> Option<&'static str> {
    match codigo {
        2 | 3 => Some("tela-cheia"),
        4 => Some("apresentacao"),
        6 => Some("nao-perturbe"),
        _ => None,
    }
}

/// Combina bloqueio de tela e estado de "ocupado" do Windows (`tela-cheia`, `apresentacao`, `nao-perturbe`).
pub(crate) fn os_quiet_from(locked: bool, busy: Option<&str>) -> bool {
    locked || busy.is_some()
}

/// O estado de ocupado do Windows (`"tela-cheia"`, `"apresentacao"`, `"nao-perturbe"` ou `None`).
pub(crate) fn ocupado() -> Option<&'static str> {
    #[cfg(windows)]
    {
        use windows::Win32::UI::Shell::SHQueryUserNotificationState;
        unsafe { SHQueryUserNotificationState() }
            .ok()
            .and_then(|estado| ocupado_do_codigo(estado.0))
    }
    #[cfg(not(windows))]
    {
        None
    }
}

/// Se o Windows reporta silêncio neste instante (tela cheia, apresentação ou "não perturbe").
/// Perguntado sob demanda, sem timer nem laço.
pub(crate) fn is_os_quiet() -> bool {
    os_quiet_from(false, ocupado())
}

/// Em que estado o Windows está agora: a página pergunta quando chega algo e enquanto há fila.
#[tauri::command]
pub fn avisos_quiet_state(window: WebviewWindow) -> Result<QuietView, String> {
    crate::window_guard::only_window(&window, crate::island::WINDOW_LABEL)?;
    Ok(QuietView {
        locked: false,
        busy: ocupado(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_notification_state_codes() {
        assert_eq!(ocupado_do_codigo(2), Some("tela-cheia"));
        assert_eq!(ocupado_do_codigo(3), Some("tela-cheia"));
        assert_eq!(ocupado_do_codigo(4), Some("apresentacao"));
        assert_eq!(ocupado_do_codigo(6), Some("nao-perturbe"));
        assert_eq!(ocupado_do_codigo(5), None);
        assert_eq!(ocupado_do_codigo(1), None);
    }

    #[test]
    fn os_quiet_when_locked_or_busy() {
        assert!(!os_quiet_from(false, None));
        assert!(os_quiet_from(true, None));
        assert!(os_quiet_from(false, Some("tela-cheia")));
    }
}
