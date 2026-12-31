//! Política de silêncio e superfícies de aviso consumidas fora do coordenador pró-ativo.

pub(crate) mod os_quiet;
pub(crate) mod politica;
pub(crate) mod silencio;

pub(crate) use politica::{opaque_target, AlertType};

use std::sync::atomic::Ordering;

use tauri::{AppHandle, Manager};

use crate::cotas::{Clock, SystemClock};
use crate::tasks::model::{local_parts_at, TODO_TIME_ZONE};

/// Superfície escolhida para entregar um aviso (no máximo uma por ciclo, sem duplicar).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Surface {
    Island,
    #[allow(dead_code)]
    SelfChat,
    Toast,
}

impl Surface {
    /// Superfícies desktop interativas onde o dono pode clicar no aviso (contam para pausa automática).
    #[allow(dead_code)]
    pub fn is_interactive_desktop(self) -> bool {
        matches!(self, Surface::Island | Surface::Toast)
    }
}

/// Quais superfícies estão disponíveis neste momento.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct SurfaceAvailability {
    pub island_available: bool,
    pub toast_available: bool,
    pub self_chat_enabled: bool,
    /// O Windows reporta tela bloqueada, tela cheia, apresentação ou "não perturbe".
    pub os_quiet: bool,
}

/// A ilha só está disponível como superfície de entrega quando a janela está visível,
/// não minimizada e não escondida por tela cheia ou perfil "Esconder a ilha".
pub fn island_is_available(
    window_visible: bool,
    window_minimized: bool,
    fullscreen_or_profile_hidden: bool,
) -> bool {
    window_visible && !window_minimized && !fullscreen_or_profile_hidden
}

/// Escolhe uma única superfície para alertas diretos (tarefas e cotas), respeitando pausa,
/// horário de silêncio e estado silencioso do Windows, evitando disparo duplicado (Ilha + Toast).
pub fn pick_direct_surface(
    avail: SurfaceAvailability,
    paused: bool,
    quiet: bool,
) -> Option<Surface> {
    if paused || quiet || avail.os_quiet {
        return None;
    }
    if avail.island_available {
        Some(Surface::Island)
    } else if avail.toast_available {
        Some(Surface::Toast)
    } else {
        None
    }
}

/// Se o horário de silêncio configurado pelo dono vale agora (fonte única em `silencio`).
pub(crate) fn is_quiet_now() -> bool {
    silencio::em_horario_no_app(SystemClock.now_ms())
}

/// Minuto do dia (0..1440) no fuso local de tarefas.
pub(crate) fn minuto_do_dia(now_ms: i64) -> u32 {
    let (_, _, _, hora, minuto) = local_parts_at(now_ms, TODO_TIME_ZONE);
    (hora * 60 + minuto) as u32
}

pub(crate) fn availability_with_os_quiet(app: &AppHandle, os_quiet: bool) -> SurfaceAvailability {
    let (window_visible, window_minimized) = app
        .get_webview_window(crate::island::WINDOW_LABEL)
        .map(|win| {
            (
                win.is_visible().unwrap_or(false),
                win.is_minimized().unwrap_or(false),
            )
        })
        .unwrap_or((false, false));
    let fullscreen_hidden = app
        .try_state::<crate::fullscreen::FullscreenControl>()
        .is_some_and(|fc| fc.is_hidden());
    let island_available = island_is_available(window_visible, window_minimized, fullscreen_hidden);
    let self_chat_enabled = crate::chat_proprio::enabled();
    let toast_available = app
        .try_state::<crate::permission_notifications::PermissionToasts>()
        .is_some();
    SurfaceAvailability {
        island_available,
        toast_available,
        self_chat_enabled,
        os_quiet,
    }
}

pub(crate) fn availability(app: &AppHandle) -> SurfaceAvailability {
    availability_with_os_quiet(app, os_quiet::is_os_quiet())
}

/// Superfície única para alertas diretos (tarefas e cotas), aplicando pausa e horário de silêncio.
pub(crate) fn direct_surface_for_app(app: &AppHandle) -> Option<Surface> {
    let paused = crate::integrations::PAUSED.load(Ordering::Relaxed);
    let quiet = is_quiet_now();
    pick_direct_surface(availability(app), paused, quiet)
}
