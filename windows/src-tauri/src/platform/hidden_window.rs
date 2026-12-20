// Auxiliar compartilhado para janelas ocultas Win32 (registro, criação, laço GetMessageW e encerramento).
//
// Usado pelos listeners em thread dedicada que precisam de um HWND próprio:
// - `clipboard::watch` (message-only, reiniciável)
// - `platform::lifecycle` (top-level oculta WS_OVERLAPPED para broadcasts do sistema, reiniciável)
// - `avisos_windows::sys` (message-only, iniciado uma única vez via OnceLock)

use std::sync::atomic::{AtomicBool, AtomicIsize, Ordering};

use windows::core::PCWSTR;
use windows::Win32::Foundation::{HINSTANCE, HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DestroyWindow, DispatchMessageW, GetMessageW, PostMessageW, RegisterClassW,
    TranslateMessage, HWND_MESSAGE, MSG, WINDOW_EX_STYLE, WINDOW_STYLE, WM_CLOSE, WNDCLASSW,
    WS_OVERLAPPED,
};

/// Tipo de janela oculta a criar.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WindowKind {
    /// Janela message-only (`HWND_MESSAGE`, `WINDOW_STYLE(0)`): não recebe broadcasts top-level.
    MessageOnly,
    /// Janela top-level oculta (`parent: None`, `WS_OVERLAPPED`): recebe `WM_POWERBROADCAST` e `WM_DISPLAYCHANGE`.
    HiddenTopLevel,
}

impl WindowKind {
    /// Janela pai passada a `CreateWindowExW`.
    pub fn parent(self) -> Option<HWND> {
        match self {
            WindowKind::MessageOnly => Some(HWND_MESSAGE),
            WindowKind::HiddenTopLevel => None,
        }
    }

    /// Estilo passado a `CreateWindowExW`.
    pub fn style(self) -> WINDOW_STYLE {
        match self {
            WindowKind::MessageOnly => WINDOW_STYLE(0),
            WindowKind::HiddenTopLevel => WS_OVERLAPPED,
        }
    }
}

/// Política ao chamar `RegisterClassW`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RegisterPolicy {
    /// Ignora retorno `0` (por exemplo, classe já registrada em listeners reiniciáveis).
    IgnoreExisting,
    /// Aborta se `RegisterClassW` devolver `0` (listeners iniciados uma única vez).
    RequireSuccess,
}

/// Especificação de uma janela oculta Win32.
pub struct WindowSpec {
    pub class_name: PCWSTR,
    pub title: PCWSTR,
    pub kind: WindowKind,
    pub wnd_proc: unsafe extern "system" fn(HWND, u32, WPARAM, LPARAM) -> LRESULT,
    pub register_policy: RegisterPolicy,
}

/// Motivo de encerramento antecipado de `run_hidden_window`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HiddenWindowError {
    ModuleHandleFailed,
    RegisterClassFailed,
    CreateWindowFailed,
    SetupAborted,
}

/// Registra a classe, cria a janela oculta, executa `setup`, bombeia `GetMessageW` e executa `cleanup`.
///
/// Se `setup` devolver `Err(())`, a janela recém-criada é destruída automaticamente com `DestroyWindow`
/// e nem o laço de mensagens nem `cleanup` são executados.
pub fn run_hidden_window<T, Setup, Cleanup>(
    spec: &WindowSpec,
    setup: Setup,
    cleanup: Cleanup,
) -> Result<(), HiddenWindowError>
where
    Setup: FnOnce(HWND) -> Result<T, ()>,
    Cleanup: FnOnce(HWND, T),
{
    unsafe {
        let Ok(module) = GetModuleHandleW(PCWSTR::null()) else {
            return Err(HiddenWindowError::ModuleHandleFailed);
        };
        let instance = HINSTANCE(module.0);
        let wc = WNDCLASSW {
            lpfnWndProc: Some(spec.wnd_proc),
            hInstance: instance,
            lpszClassName: spec.class_name,
            ..Default::default()
        };
        let atom = RegisterClassW(&wc);
        if atom == 0 && spec.register_policy == RegisterPolicy::RequireSuccess {
            return Err(HiddenWindowError::RegisterClassFailed);
        }
        let Ok(hwnd) = CreateWindowExW(
            WINDOW_EX_STYLE(0),
            spec.class_name,
            spec.title,
            spec.kind.style(),
            0,
            0,
            0,
            0,
            spec.kind.parent(),
            None,
            Some(instance),
            None,
        ) else {
            return Err(HiddenWindowError::CreateWindowFailed);
        };
        let state = match setup(hwnd) {
            Ok(state) => state,
            Err(()) => {
                let _ = DestroyWindow(hwnd);
                return Err(HiddenWindowError::SetupAborted);
            }
        };
        let mut msg = MSG::default();
        while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
        cleanup(hwnd, state);
        Ok(())
    }
}

/// Estado atômico compartilhado para listeners reiniciáveis com instância única e encerramento via `WM_CLOSE`.
pub struct WindowSlot {
    running: AtomicBool,
    hwnd: AtomicIsize,
}

impl WindowSlot {
    pub const fn new() -> Self {
        Self {
            running: AtomicBool::new(false),
            hwnd: AtomicIsize::new(0),
        }
    }

    /// Garante inicialização única; ao soltar o guarda retornado, limpa o handle e libera o slot.
    pub fn try_acquire(&self) -> Option<WindowSlotGuard<'_>> {
        if self.running.swap(true, Ordering::SeqCst) {
            return None;
        }
        Some(WindowSlotGuard { slot: self })
    }

    /// Publica o `HWND` da janela ativa para que `request_close` possa enviar `WM_CLOSE`.
    pub fn publish(&self, hwnd: HWND) {
        self.hwnd.store(hwnd.0 as isize, Ordering::SeqCst);
    }

    /// Retira o `HWND` publicado de forma atômica, devolvendo-o no máximo uma vez.
    pub fn take_hwnd(&self) -> Option<HWND> {
        let raw = self.hwnd.swap(0, Ordering::SeqCst);
        (raw != 0).then_some(HWND(raw as *mut _))
    }

    /// Solicita o fechamento da janela publicada enviando `WM_CLOSE`.
    pub fn request_close(&self) {
        if let Some(hwnd) = self.take_hwnd() {
            unsafe {
                let _ = PostMessageW(Some(hwnd), WM_CLOSE, WPARAM(0), LPARAM(0));
            }
        }
    }

    /// Limpa o `HWND` e marca o slot como livre.
    pub fn reset(&self) {
        self.hwnd.store(0, Ordering::SeqCst);
        self.running.store(false, Ordering::SeqCst);
    }

    #[cfg(test)]
    fn is_running(&self) -> bool {
        self.running.load(Ordering::SeqCst)
    }

    #[cfg(test)]
    fn raw_hwnd(&self) -> isize {
        self.hwnd.load(Ordering::SeqCst)
    }
}

impl Default for WindowSlot {
    fn default() -> Self {
        Self::new()
    }
}

/// Guarda RAII que chama `WindowSlot::reset` quando a thread do listener termina.
pub struct WindowSlotGuard<'a> {
    slot: &'a WindowSlot,
}

impl Drop for WindowSlotGuard<'_> {
    fn drop(&mut self) {
        self.slot.reset();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn window_kind_maps_parent_and_style() {
        assert_eq!(WindowKind::MessageOnly.parent(), Some(HWND_MESSAGE));
        assert_eq!(WindowKind::MessageOnly.style(), WINDOW_STYLE(0));
        assert_eq!(WindowKind::HiddenTopLevel.parent(), None);
        assert_eq!(WindowKind::HiddenTopLevel.style(), WS_OVERLAPPED);
    }

    #[test]
    fn window_slot_guards_single_instance_and_resets_on_drop() {
        let slot = WindowSlot::new();
        assert!(!slot.is_running());
        assert_eq!(slot.raw_hwnd(), 0);

        let guard = slot.try_acquire().expect("first acquire should succeed");
        assert!(slot.is_running());
        assert!(slot.try_acquire().is_none());

        slot.publish(HWND(0x1234 as *mut _));
        assert_eq!(slot.raw_hwnd(), 0x1234);

        drop(guard);
        assert!(!slot.is_running());
        assert_eq!(slot.raw_hwnd(), 0);

        let guard2 = slot
            .try_acquire()
            .expect("acquire after drop should succeed");
        assert!(slot.is_running());
        drop(guard2);
        assert!(!slot.is_running());
    }

    #[test]
    fn window_slot_take_hwnd_is_one_shot() {
        let slot = WindowSlot::new();
        assert_eq!(slot.take_hwnd(), None);

        let fake = HWND(0x5678 as *mut _);
        slot.publish(fake);
        assert_eq!(slot.take_hwnd(), Some(fake));
        assert_eq!(slot.take_hwnd(), None);
        assert_eq!(slot.raw_hwnd(), 0);
    }
}
