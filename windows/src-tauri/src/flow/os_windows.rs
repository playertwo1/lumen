// Flow dictation on Windows: the key, through a low-level keyboard hook (it
// only watches, it never swallows a key); the paste, through SendInput; and
// the app in front, from the foreground window's program.

use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::mpsc::{self, Sender, SyncSender};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use windows::core::PWSTR;
use windows::Win32::Foundation::{
    CloseHandle, ERROR_ACCESS_DENIED, HANDLE, HWND, LPARAM, LRESULT, WPARAM,
};
use windows::Win32::Security::{
    GetSidSubAuthority, GetSidSubAuthorityCount, GetTokenInformation, TokenElevation,
    TokenIntegrityLevel, TOKEN_ELEVATION, TOKEN_MANDATORY_LABEL, TOKEN_QUERY,
};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED,
};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Threading::{
    GetCurrentProcess, GetCurrentThreadId, OpenProcess, OpenProcessToken,
    QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::UI::Accessibility::{
    CUIAutomation, IUIAutomation, IUIAutomationTextPattern, UIA_ControlTypePropertyId,
    UIA_MenuBarControlTypeId, UIA_MenuControlTypeId, UIA_MenuItemControlTypeId,
    UIA_TabItemControlTypeId, UIA_TextPatternId, UIA_ToolBarControlTypeId, UIA_CONTROLTYPE_ID,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, GetKeyState, GetKeyboardLayout, MapVirtualKeyExW, MapVirtualKeyW, SendInput,
    ToUnicodeEx, HKL, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYBD_EVENT_FLAGS,
    KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, MAPVK_VK_TO_VSC, VIRTUAL_KEY, VK_BACK, VK_CAPITAL,
    VK_CONTROL, VK_MENU, VK_SHIFT,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CallNextHookEx, DispatchMessageW, EnumWindows, GetForegroundWindow, GetGUIThreadInfo,
    GetMessageW, GetWindowTextLengthW, GetWindowThreadProcessId, IsWindowVisible, PeekMessageW,
    PostThreadMessageW, SetWindowsHookExW, TranslateMessage, UnhookWindowsHookEx, GUITHREADINFO,
    GUI_INMENUMODE, GUI_POPUPMENUMODE, GUI_SYSTEMMENUMODE, KBDLLHOOKSTRUCT, LLKHF_INJECTED, MSG,
    PM_NOREMOVE, WH_KEYBOARD_LL, WH_MOUSE_LL, WM_KEYDOWN, WM_KEYUP, WM_LBUTTONDOWN, WM_MBUTTONDOWN,
    WM_QUIT, WM_RBUTTONDOWN, WM_SYSKEYDOWN, WM_SYSKEYUP, WM_USER,
};

use super::logic::{
    is_foreign_modifier_held, is_menu_key, is_modifier_code, mask_step, should_cancel_on_other_key,
    Combo, ComboEdge, MaskStep,
};
use super::KeyEvent;

const VK_ESCAPE: u32 = 0x1B;
const VK_LEFT: u16 = 0x25;
const VK_C: u16 = 0x43;
const VK_V: u16 = 0x56;
const VK_LSHIFT: u32 = 0xA0;
const VK_RSHIFT: u32 = 0xA1;
const VK_LCONTROL: u32 = 0xA2;
const VK_RCONTROL: u32 = 0xA3;
const VK_LMENU: u32 = 0xA4;
const VK_RMENU: u32 = 0xA5;
const VK_LWIN: u32 = 0x5B;
const VK_RWIN: u32 = 0x5C;
/// All hardware modifier virtual keys polled before paste injection.
const ALL_MODIFIER_VKS: [u32; 8] = [
    VK_LCONTROL,
    VK_RCONTROL,
    VK_LMENU,
    VK_RMENU,
    VK_LSHIFT,
    VK_RSHIFT,
    VK_LWIN,
    VK_RWIN,
];
/// Hardware modifier virtual keys that must not be held during `Ctrl+C` copy injection.
const INCOMPATIBLE_COPY_MODIFIER_VKS: [u32; 6] =
    [VK_LSHIFT, VK_RSHIFT, VK_LMENU, VK_RMENU, VK_LWIN, VK_RWIN];
/// Unassigned: pressed and released by Coucou so a held Alt or Win, once let
/// go, opens neither the app's menu bar nor the Start menu.
const VK_MASK: u16 = 0xE8;
/// Minimal dispatch yield so the hardware Alt/Win press leaves the low-level
/// hook and reaches the foreground app before `VK_MASK` is injected.
const MASK_DISPATCH_DELAY_MS: u64 = 3;
/// Hard bound on the paste-time UI Automation focused-control check so a slow
/// or hung app fails open instead of blocking valid pasting.
const UIA_MENU_TIMEOUT: Duration = Duration::from_millis(50);
/// Maximum characters read from a single UI Automation selection range.
const MAX_SELECTION_CHARS: i32 = 16_384;
/// Pacing between modifier down, V press/release, and modifier up in `send_paste`.
const PASTE_STEP_DELAY_MS: u64 = 12;
/// Representative keys that produce a character or dead key under Ctrl+Alt
/// (AltGr) on AltGr layouts (ABNT2, US-International, European layouts) and
/// produce nothing on standard non-AltGr layouts (US QWERTY).
const ALTGR_PROBE_VKS: [u32; 9] = [0x31, 0x32, 0x33, 0x34, 0x41, 0x43, 0x45, 0x51, 0x57];

/// A KeyboardEvent.code name → its virtual key.
pub fn code_vk(code: &str) -> Option<u32> {
    let vk = match code {
        "ControlLeft" => VK_LCONTROL,
        "ControlRight" => VK_RCONTROL,
        "AltLeft" => VK_LMENU,
        "AltRight" => VK_RMENU,
        "ShiftLeft" => VK_LSHIFT,
        "ShiftRight" => VK_RSHIFT,
        "MetaLeft" => VK_LWIN,
        "MetaRight" => VK_RWIN,
        "Space" => 0x20,
        "Backquote" => 0xC0,
        "Insert" => 0x2D,
        "Pause" => 0x13,
        "ScrollLock" => 0x91,
        "CapsLock" => 0x14,
        "ContextMenu" => 0x5D,
        _ => {
            if let Some(c) = code.strip_prefix("Key").filter(|c| c.len() == 1) {
                c.as_bytes()[0] as u32 // 'A'..'Z' are their own virtual keys
            } else if let Some(d) = code.strip_prefix("Digit").filter(|d| d.len() == 1) {
                d.as_bytes()[0] as u32 // '0'..'9' too
            } else {
                let n: u32 = code.strip_prefix('F')?.parse().ok()?;
                if !(1..=24).contains(&n) {
                    return None;
                }
                0x70 + n - 1
            }
        }
    };
    Some(vk)
}

/// The shortcut being watched: its keys' virtual keys, which are modifiers,
/// which are down, and whether the current hold was suppressed by a foreign
/// modifier being held on press.
struct Watch {
    vks: Vec<u32>,
    modifier: Vec<bool>,
    combo: Combo,
    suppressed: bool,
}

/// One watched shortcut with its channel. All active slots share a single
/// `WH_KEYBOARD_LL` hook thread that dispatches every hardware key event in
/// deterministic order so no slot can shadow another's key releases.
struct Slot {
    sink: Mutex<Option<Sender<(KeyEvent, Instant)>>>,
    watch: Mutex<Option<Watch>>,
    /// The virtual key that cancels (Esc unless the user chose another for dictation).
    cancel_vk: AtomicU32,
}

static DICTATION: Slot = Slot {
    sink: Mutex::new(None),
    watch: Mutex::new(None),
    cancel_vk: AtomicU32::new(VK_ESCAPE),
};
static AGENT: Slot = Slot {
    sink: Mutex::new(None),
    watch: Mutex::new(None),
    cancel_vk: AtomicU32::new(VK_ESCAPE),
};
/// O atalho da Navegação web (Lumen na web por voz): outra tecla do gancho compartilhado, sem mexer no do PC.
static AGENT_WEB: Slot = Slot {
    sink: Mutex::new(None),
    watch: Mutex::new(None),
    cancel_vk: AtomicU32::new(VK_ESCAPE),
};
/// "Segurar Ctrl+Alt para clicar através da ilha" (click_hold.rs): terceiro espaço no gancho compartilhado, só enquanto a opção está ligada.
static CLICK_HOLD: Slot = Slot {
    sink: Mutex::new(None),
    watch: Mutex::new(None),
    cancel_vk: AtomicU32::new(VK_ESCAPE),
};
/// Esc para a gravação de um botão de voz da pílula: sem atalho, só cancela. Existe só enquanto a gravação dura.
static BOTAO_ESC: Slot = Slot {
    sink: Mutex::new(None),
    watch: Mutex::new(None),
    cancel_vk: AtomicU32::new(VK_ESCAPE),
};

/// Evento leve e sem bloqueio encaminhado dos ganchos globais ao worker de auto-expansão.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RawExpansionEvent {
    Key {
        vk: u32,
        scan: u32,
        shift: bool,
        ctrl: bool,
        alt: bool,
        win: bool,
        caps: bool,
    },
    MouseClick,
}

static EXPANDER_SINK: Mutex<Option<SyncSender<RawExpansionEvent>>> = Mutex::new(None);

struct SharedHook {
    refs: usize,
    thread_id: u32,
    thread: Option<std::thread::JoinHandle<()>>,
}

static SHARED_HOOK: Mutex<SharedHook> = Mutex::new(SharedHook {
    refs: 0,
    thread_id: 0,
    thread: None,
});

/// The dictation's cancel key (a KeyboardEvent.code name). Anything unknown is Esc.
pub fn set_cancel_key(code: &str) {
    let vk = if code == "Escape" {
        Some(VK_ESCAPE)
    } else {
        code_vk(code)
    };
    DICTATION
        .cancel_vk
        .store(vk.unwrap_or(VK_ESCAPE), Ordering::SeqCst);
}

fn is_vk_down(vk: u32) -> bool {
    (unsafe { GetAsyncKeyState(vk as i32) } as u16) & 0x8000 != 0
}

fn has_incompatible_copy_modifiers_with(is_down: impl Fn(u32) -> bool) -> bool {
    INCOMPATIBLE_COPY_MODIFIER_VKS.iter().any(|&vk| is_down(vk))
}

/// Returns `true` when Shift, Alt/AltGr, or Win is physically held so
/// injecting `Ctrl+C` would merge into an unintended shortcut.
pub fn has_incompatible_copy_modifiers() -> bool {
    has_incompatible_copy_modifiers_with(is_vk_down)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CopyInjectionMode {
    /// No Ctrl or incompatible modifier is held: inject `VK_LCONTROL` down,
    /// `VK_C` down/up, and `VK_LCONTROL` up.
    WithCtrl,
    /// Left or Right Ctrl is already held (and no incompatible modifier is
    /// held): inject only `VK_C` down/up so we never send a premature
    /// `VK_LCONTROL` key-up.
    COnly,
    /// Shift, Alt/AltGr, or Win is held: refuse to inject `Ctrl+C`.
    RefuseIncompatibleModifier,
}

fn copy_injection_mode(is_down: impl Fn(u32) -> bool) -> CopyInjectionMode {
    if has_incompatible_copy_modifiers_with(&is_down) {
        return CopyInjectionMode::RefuseIncompatibleModifier;
    }
    if is_down(VK_LCONTROL) || is_down(VK_RCONTROL) {
        CopyInjectionMode::COnly
    } else {
        CopyInjectionMode::WithCtrl
    }
}

fn send(slot: &Slot, event: KeyEvent) {
    if let Some(tx) = slot.sink.lock().unwrap().as_ref() {
        let _ = tx.send((event, Instant::now()));
    }
}

/// Returns whether `hkl` maps Ctrl+Alt (AltGr) to any character or dead key,
/// without mutating the kernel keyboard dead-key state (flag `0x4`).
fn layout_has_altgr(hkl: HKL) -> bool {
    let mut state = [0u8; 256];
    state[VK_CONTROL.0 as usize] = 0x80;
    state[VK_MENU.0 as usize] = 0x80;
    for vk in ALTGR_PROBE_VKS {
        let scan = unsafe { MapVirtualKeyExW(vk, MAPVK_VK_TO_VSC, Some(hkl)) };
        let mut buf = [0u16; 8];
        let n = unsafe { ToUnicodeEx(vk, scan, &state, &mut buf, 0x4, Some(hkl)) };
        if n < 0 {
            return true;
        }
        if n > 0 {
            let typed = String::from_utf16_lossy(&buf[..(n as usize).min(buf.len())]);
            if typed.chars().any(|c| !c.is_control()) {
                return true;
            }
        }
    }
    false
}

/// Cached AltGr capability for the foreground thread's active keyboard layout.
/// Adapts immediately on layout switches without restarting the keyboard hook.
fn foreground_layout_has_altgr() -> bool {
    static CACHE: Mutex<Option<(isize, bool)>> = Mutex::new(None);
    let hwnd = unsafe { GetForegroundWindow() };
    let tid = if hwnd.0.is_null() {
        0
    } else {
        unsafe { GetWindowThreadProcessId(hwnd, None) }
    };
    let hkl = unsafe { GetKeyboardLayout(tid) };
    if hkl.0.is_null() {
        return false;
    }
    let raw = hkl.0 as isize;
    if let Some((cached_raw, cached_altgr)) = *CACHE.lock().unwrap_or_else(|e| e.into_inner()) {
        if cached_raw == raw {
            return cached_altgr;
        }
    }
    let has_altgr = layout_has_altgr(hkl);
    *CACHE.lock().unwrap_or_else(|e| e.into_inner()) = Some((raw, has_altgr));
    has_altgr
}

/// Retorna se o layout de teclado da janela em foco possui mapeamento AltGr.
pub fn is_foreground_layout_altgr() -> bool {
    foreground_layout_has_altgr()
}

/// Traduz um toque de tecla para texto usando o layout de teclado da janela em foco
/// sem alterar o estado de dead keys do kernel (flag `0x4`).
pub fn translate_key_to_text(
    vk: u32,
    scan: u32,
    shift: bool,
    caps: bool,
    altgr: bool,
) -> Option<String> {
    let hwnd = unsafe { GetForegroundWindow() };
    let tid = if hwnd.0.is_null() {
        0
    } else {
        unsafe { GetWindowThreadProcessId(hwnd, None) }
    };
    let hkl = unsafe { GetKeyboardLayout(tid) };
    if hkl.0.is_null() {
        return None;
    }
    let mut state = [0u8; 256];
    if shift {
        state[VK_SHIFT.0 as usize] = 0x80;
    }
    if caps {
        state[VK_CAPITAL.0 as usize] = 0x01;
    }
    if altgr {
        state[VK_CONTROL.0 as usize] = 0x80;
        state[VK_MENU.0 as usize] = 0x80;
    }
    let mut buf = [0u16; 8];
    let n = unsafe { ToUnicodeEx(vk, scan, &state, &mut buf, 0x4, Some(hkl)) };
    if n <= 0 {
        return None;
    }
    let text = String::from_utf16_lossy(&buf[..(n as usize).min(buf.len())]);
    let clean: String = text.chars().filter(|c| !c.is_control()).collect();
    (!clean.is_empty()).then_some(clean)
}

/// Returns the menu key in `vks` that needs masking on press, if any.
/// `VK_LMENU`, `VK_LWIN`, and `VK_RWIN` always need masking; `VK_RMENU` only
/// needs masking when it is not acting as AltGr (neither paired with
/// `VK_LCONTROL` nor on an AltGr-capable foreground keyboard layout).
fn menu_vk_for_shortcut(
    vks: &[u32],
    paired_lcontrol: bool,
    layout_has_altgr: impl FnOnce() -> bool,
) -> Option<u32> {
    if let Some(vk) = vks.iter().copied().find(|&v| is_menu_key(v, true)) {
        return Some(vk);
    }
    if vks.contains(&VK_RMENU) {
        let has_altgr = (!vks.contains(&VK_LCONTROL) && paired_lcontrol) || layout_has_altgr();
        if is_menu_key(VK_RMENU, has_altgr) {
            return Some(VK_RMENU);
        }
    }
    None
}

/// Persistent worker thread that injects `VK_MASK` after a minimal dispatch
/// yield so `shared_hook` never spawns a thread or blocks on a keypress.
fn mask_worker() -> &'static SyncSender<u32> {
    static TX: OnceLock<SyncSender<u32>> = OnceLock::new();
    TX.get_or_init(|| {
        let (tx, rx) = mpsc::sync_channel::<u32>(8);
        let _ = std::thread::Builder::new()
            .name("coucou-flow-mask".into())
            .spawn(move || {
                while let Ok(menu_vk) = rx.recv() {
                    std::thread::sleep(Duration::from_millis(MASK_DISPATCH_DELAY_MS));
                    mask_menu(menu_vk);
                }
            });
        tx
    })
}

fn schedule_mask(menu_vk: u32) {
    let _ = mask_worker().try_send(menu_vk);
}

unsafe extern "system" fn shared_hook(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code >= 0 {
        let info = &*(lparam.0 as *const KBDLLHOOKSTRUCT);
        // Our own Ctrl+V, and other programs' synthetic keys, are not the user's.
        if info.flags.0 & LLKHF_INJECTED.0 == 0 {
            let down = matches!(wparam.0 as u32, WM_KEYDOWN | WM_SYSKEYDOWN);
            let up = matches!(wparam.0 as u32, WM_KEYUP | WM_SYSKEYUP);
            let mut swallow = false;
            let mut mask_vk = None;
            for slot in [&DICTATION, &AGENT, &AGENT_WEB, &CLICK_HOLD, &BOTAO_ESC] {
                let (own, mask) = on_key(slot, info.vkCode, down, up);
                if own {
                    swallow = true;
                }
                if mask.is_some() {
                    mask_vk = mask;
                }
            }
            // Never inject from inside the hook: Windows hands it injected keys of its own.
            if let Some(vk) = mask_vk {
                schedule_mask(vk);
            }
            if swallow {
                // A shortcut's own non-modifier letter (Alt + Shift + F): the app in front
                // never gets it, or it would act on it too. Hardware modifier releases
                // are never swallowed.
                return LRESULT(1);
            }
            if down {
                if let Ok(guard) = EXPANDER_SINK.try_lock() {
                    if let Some(tx) = guard.as_ref() {
                        let shift = is_vk_down(VK_LSHIFT) || is_vk_down(VK_RSHIFT);
                        let ctrl = is_vk_down(VK_LCONTROL) || is_vk_down(VK_RCONTROL);
                        let alt = is_vk_down(VK_LMENU) || is_vk_down(VK_RMENU);
                        let win = is_vk_down(VK_LWIN) || is_vk_down(VK_RWIN);
                        let caps = (GetKeyState(VK_CAPITAL.0 as i32) as u16) & 0x0001 != 0;
                        let _ = tx.try_send(RawExpansionEvent::Key {
                            vk: info.vkCode,
                            scan: info.scanCode,
                            shift,
                            ctrl,
                            alt,
                            win,
                            caps,
                        });
                    }
                }
            }
        }
    }
    CallNextHookEx(None, code, wparam, lparam)
}

unsafe extern "system" fn shared_mouse_hook(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code >= 0
        && matches!(
            wparam.0 as u32,
            WM_LBUTTONDOWN | WM_RBUTTONDOWN | WM_MBUTTONDOWN
        )
    {
        if let Ok(guard) = EXPANDER_SINK.try_lock() {
            if let Some(tx) = guard.as_ref() {
                let _ = tx.try_send(RawExpansionEvent::MouseClick);
            }
        }
    }
    CallNextHookEx(None, code, wparam, lparam)
}

/// One key for one slot. Returns `(swallow_non_modifier, menu_vk_to_mask)`.
fn on_key(slot: &Slot, vk: u32, down: bool, up: bool) -> (bool, Option<u32>) {
    on_key_with(slot, vk, down, up, is_vk_down, foreground_layout_has_altgr)
}

fn on_key_with(
    slot: &Slot,
    vk: u32,
    down: bool,
    up: bool,
    is_down: impl Fn(u32) -> bool,
    layout_has_altgr: impl FnOnce() -> bool,
) -> (bool, Option<u32>) {
    let mut guard = slot.watch.lock().unwrap();
    let Some(w) = guard.as_mut() else {
        return (false, None);
    };
    if let Some(i) = w.vks.iter().position(|&k| k == vk) {
        if !down && !up {
            return (false, None);
        }
        if down {
            let vks = &w.vks;
            w.combo.reconcile(|j| is_down(vks[j]));
        }
        let was_all = w.combo.all_held();
        let edge = w.combo.key(i, down);
        if edge == ComboEdge::Down {
            if is_foreign_modifier_held(&w.vks, &is_down) {
                w.suppressed = true;
                return (false, None);
            }
            w.suppressed = false;
        } else if w.suppressed {
            if edge == ComboEdge::Up {
                w.suppressed = false;
            }
            return (false, None);
        }
        // A key that isn't a modifier is the shortcut's own while it is held:
        // its press (the one that completes it), repeats and release.
        let own = !w.modifier[i]
            && (matches!(edge, ComboEdge::Down | ComboEdge::Repeat) || (up && was_all));
        let mask_vk = if edge == ComboEdge::Down {
            let candidate = menu_vk_for_shortcut(&w.vks, is_down(VK_LCONTROL), layout_has_altgr);
            (mask_step(edge, candidate.is_some(), vk) == MaskStep::AfterDown)
                .then_some(candidate)
                .flatten()
        } else {
            None
        };
        drop(guard);
        match edge {
            ComboEdge::Down => send(slot, KeyEvent::Down),
            ComboEdge::Repeat => send(slot, KeyEvent::Repeat),
            ComboEdge::Up => send(slot, KeyEvent::Up),
            ComboEdge::Part | ComboEdge::Outside => {}
        }
        return (own, mask_vk);
    }
    if !down {
        return (false, None);
    }
    let cancel_vk = slot.cancel_vk.load(Ordering::SeqCst);
    let event = if vk == cancel_vk {
        // The key is only watched, never swallowed. Esc cancels whatever is held;
        // another key leaves Alt+Tab, AltGr+key and the like to the system.
        let foreign = is_foreign_modifier_held(&w.vks, &is_down);
        super::logic::cancel_should_fire(
            if cancel_vk == VK_ESCAPE {
                "Escape"
            } else {
                "other"
            },
            foreign,
        )
        .then_some(KeyEvent::Escape)
    } else if !w.vks.is_empty() && should_cancel_on_other_key(&w.vks, vk) {
        Some(KeyEvent::Other)
    } else {
        None
    };
    drop(guard);
    if let Some(event) = event {
        send(slot, event);
    }
    (false, None)
}

/// A key nobody uses, pressed and released: Windows then reads the held Alt or
/// Win as part of a shortcut, so letting it go opens no menu.
/// Checks `is_vk_down(menu_vk)` first so a stale mask is never injected after
/// the key has already been released.
fn mask_menu(menu_vk: u32) {
    if !is_vk_down(menu_vk) {
        return;
    }
    let inputs = [key_input(VK_MASK, false), key_input(VK_MASK, true)];
    let sent = unsafe { SendInput(&inputs, std::mem::size_of::<INPUT>() as i32) };
    if sent as usize != inputs.len() {
        crate::log::line(format!(
            "flow: mask_menu SendInput sent {sent}/{}",
            inputs.len()
        ));
    }
}

fn acquire_shared_hook() -> Result<(), String> {
    let mut hook = SHARED_HOOK.lock().unwrap();
    if hook.refs == 0 {
        let (ready_tx, ready_rx) = std::sync::mpsc::channel::<Result<u32, String>>();
        let thread = std::thread::Builder::new()
            .name("coucou-flow-keys".into())
            .spawn(move || unsafe {
                let module = GetModuleHandleW(None).ok();
                let handle = match SetWindowsHookExW(
                    WH_KEYBOARD_LL,
                    Some(shared_hook),
                    module.map(Into::into),
                    0,
                ) {
                    Ok(h) => h,
                    Err(err) => {
                        let _ = ready_tx.send(Err(err.to_string()));
                        return;
                    }
                };
                let mouse_handle = SetWindowsHookExW(
                    WH_MOUSE_LL,
                    Some(shared_mouse_hook),
                    module.map(Into::into),
                    0,
                )
                .ok();
                // Force the thread's message queue to exist before signalling ready,
                // so PostThreadMessageW(WM_QUIT) cannot race with startup.
                let mut msg = MSG::default();
                let _ = PeekMessageW(&mut msg, None, WM_USER, WM_USER, PM_NOREMOVE);
                let _ = ready_tx.send(Ok(GetCurrentThreadId()));
                while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
                    let _ = TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
                if let Some(mh) = mouse_handle {
                    let _ = UnhookWindowsHookEx(mh);
                }
                let _ = UnhookWindowsHookEx(handle);
            })
            .map_err(|e| e.to_string())?;
        match ready_rx.recv_timeout(Duration::from_secs(3)) {
            Ok(Ok(thread_id)) => {
                hook.thread_id = thread_id;
                hook.thread = Some(thread);
            }
            Ok(Err(err)) => return Err(err),
            Err(_) => return Err("the keyboard hook did not start".into()),
        }
    }
    hook.refs += 1;
    Ok(())
}

fn release_shared_hook() {
    let to_stop = {
        let mut hook = SHARED_HOOK.lock().unwrap();
        hook.refs = hook.refs.saturating_sub(1);
        if hook.refs == 0 {
            let tid = hook.thread_id;
            hook.thread_id = 0;
            Some((tid, hook.thread.take()))
        } else {
            None
        }
    };
    if let Some((thread_id, thread)) = to_stop {
        if thread_id != 0 {
            unsafe {
                let _ = PostThreadMessageW(thread_id, WM_QUIT, WPARAM(0), LPARAM(0));
            }
        }
        if let Some(t) = thread {
            let _ = t.join();
        }
    }
}

/// Registration for one slot on the shared keyboard hook; unregisters on drop.
pub struct KeyListener {
    slot: &'static Slot,
}

impl Drop for KeyListener {
    fn drop(&mut self) {
        *self.slot.sink.lock().unwrap() = None;
        *self.slot.watch.lock().unwrap() = None;
        release_shared_hook();
    }
}

/// Registration for the background keyboard snippet expansion listener; unregisters on drop.
pub struct ExpansionListener;

impl Drop for ExpansionListener {
    fn drop(&mut self) {
        *EXPANDER_SINK.lock().unwrap() = None;
        release_shared_hook();
    }
}

/// Attaches the keyboard snippet expander to the shared `WH_KEYBOARD_LL` (and `WH_MOUSE_LL`) hook.
pub fn listen_expansion(tx: SyncSender<RawExpansionEvent>) -> Result<ExpansionListener, String> {
    *EXPANDER_SINK.lock().unwrap() = Some(tx);
    if let Err(err) = acquire_shared_hook() {
        *EXPANDER_SINK.lock().unwrap() = None;
        return Err(err);
    }
    Ok(ExpansionListener)
}

/// Watches the keys `codes` (KeyboardEvent.code names), held together to dictate.
pub fn listen(codes: &[String], tx: Sender<(KeyEvent, Instant)>) -> Result<KeyListener, String> {
    listen_in(&DICTATION, codes, tx)
}

/// The same, for the agent's own key (right Shift to ask Lumen): shares the single hook while on.
#[allow(dead_code)]
pub fn listen_agent(
    codes: &[String],
    tx: Sender<(KeyEvent, Instant)>,
) -> Result<KeyListener, String> {
    listen_in(&AGENT, codes, tx)
}

/// O mesmo, para o atalho da Navegação web (o pedido vai ao chat no modo web).
#[allow(dead_code)]
pub fn listen_agent_web(
    codes: &[String],
    tx: Sender<(KeyEvent, Instant)>,
) -> Result<KeyListener, String> {
    listen_in(&AGENT_WEB, codes, tx)
}

/// O mesmo, para segurar teclas e deixar o clique atravessar a ilha: Down enquanto estão apertadas, Up ao soltar.
pub fn listen_click_hold(
    codes: &[String],
    tx: Sender<(KeyEvent, Instant)>,
) -> Result<KeyListener, String> {
    listen_in(&CLICK_HOLD, codes, tx)
}

fn listen_in(
    slot: &'static Slot,
    codes: &[String],
    tx: Sender<(KeyEvent, Instant)>,
) -> Result<KeyListener, String> {
    let vks: Vec<u32> = codes.iter().filter_map(|c| code_vk(c)).collect();
    if vks.is_empty() || vks.len() != codes.len() {
        return Err(format!("unknown keys: {codes:?}"));
    }
    let modifier: Vec<bool> = codes.iter().map(|c| is_modifier_code(c)).collect();
    registrar(slot, vks, modifier, tx)
}

/// Esc, e só Esc, para cancelar a gravação de um botão de voz enquanto ela dura. Usa o gancho compartilhado;
/// soltar o `KeyListener` desfaz o registro (e, sem mais nenhum, para o gancho).
#[allow(dead_code)]
pub fn listen_cancel(tx: Sender<(KeyEvent, Instant)>) -> Result<KeyListener, String> {
    registrar(&BOTAO_ESC, Vec::new(), Vec::new(), tx)
}

fn registrar(
    slot: &'static Slot,
    vks: Vec<u32>,
    modifier: Vec<bool>,
    tx: Sender<(KeyEvent, Instant)>,
) -> Result<KeyListener, String> {
    // Ensure the persistent mask worker thread is ready before the hook runs.
    let _ = mask_worker();
    *slot.watch.lock().unwrap() = Some(Watch {
        combo: Combo::new(vks.len()),
        vks,
        modifier,
        suppressed: false,
    });
    *slot.sink.lock().unwrap() = Some(tx);

    if let Err(err) = acquire_shared_hook() {
        *slot.sink.lock().unwrap() = None;
        *slot.watch.lock().unwrap() = None;
        return Err(err);
    }
    Ok(KeyListener { slot })
}

/// Waits (up to a second) until all modifier keys and the dictation shortcut
/// keys are up, so the paste is a plain Ctrl+V and not Ctrl+Alt+V, AltGr+V,
/// or Ctrl+Shift+V. `false` when any key is still down at the end: the caller
/// must not inject Ctrl+V then.
pub fn wait_key_released(codes: &[String]) -> bool {
    let mut vks: Vec<u32> = ALL_MODIFIER_VKS.to_vec();
    for c in codes {
        if let Some(vk) = code_vk(c) {
            if !vks.contains(&vk) {
                vks.push(vk);
            }
        }
    }
    let until = Instant::now() + Duration::from_secs(1);
    while Instant::now() < until {
        let held = vks.iter().any(|&vk| is_vk_down(vk));
        if !held {
            return true;
        }
        std::thread::sleep(Duration::from_millis(15));
    }
    false
}

fn key_input(vk: u16, up: bool) -> INPUT {
    let scan = unsafe { MapVirtualKeyW(vk as u32, MAPVK_VK_TO_VSC) } as u16;
    let mut flags = KEYBD_EVENT_FLAGS(0);
    if matches!(vk as u32, VK_RCONTROL | VK_RMENU | VK_LWIN | VK_RWIN | 0x25) {
        flags |= KEYEVENTF_EXTENDEDKEY;
    }
    if up {
        flags |= KEYEVENTF_KEYUP;
    }
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: VIRTUAL_KEY(vk),
                wScan: scan,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    }
}

fn send_inputs(inputs: &[INPUT]) -> Result<(), String> {
    let sent = unsafe { SendInput(inputs, std::mem::size_of::<INPUT>() as i32) };
    if sent as usize == inputs.len() {
        Ok(())
    } else {
        Err("Windows refused the keystrokes".into())
    }
}

/// Ctrl+V in the app in front. Ctrl+Shift+V for a terminal that wants it.
/// Uses explicit Left Ctrl / Left Shift with hardware scan codes and paces
/// modifier down, V press/release, and modifier up. Never synthesizes Enter.
pub fn send_paste(shift: bool) -> Result<(), String> {
    let mut mod_down = Vec::with_capacity(if shift { 2 } else { 1 });
    mod_down.push(key_input(VK_LCONTROL as u16, false));
    if shift {
        mod_down.push(key_input(VK_LSHIFT as u16, false));
    }
    send_inputs(&mod_down)?;
    std::thread::sleep(Duration::from_millis(PASTE_STEP_DELAY_MS));

    let v_press = [key_input(VK_V, false), key_input(VK_V, true)];
    let v_res = send_inputs(&v_press);
    std::thread::sleep(Duration::from_millis(PASTE_STEP_DELAY_MS));

    let mut mod_up = Vec::with_capacity(if shift { 2 } else { 1 });
    if shift {
        mod_up.push(key_input(VK_LSHIFT as u16, true));
    }
    mod_up.push(key_input(VK_LCONTROL as u16, true));
    let up_res = send_inputs(&mod_up);

    v_res?;
    up_res
}

/// Move o cursor para a esquerda `count` passos no app em foco usando `VK_LEFT`.
pub fn send_left(count: usize) -> Result<(), String> {
    if count == 0 {
        return Ok(());
    }
    let mut inputs = Vec::with_capacity(count * 2);
    for _ in 0..count {
        inputs.push(key_input(VK_LEFT, false));
        inputs.push(key_input(VK_LEFT, true));
    }
    send_inputs(&inputs)
}

/// Apaga `count` caracteres no app em foco enviando `VK_BACK` sintéticos.
pub fn send_backspaces(count: usize) -> Result<(), String> {
    if count == 0 {
        return Ok(());
    }
    let mut inputs = Vec::with_capacity(count * 2);
    for _ in 0..count {
        inputs.push(key_input(VK_BACK.0, false));
        inputs.push(key_input(VK_BACK.0, true));
    }
    send_inputs(&inputs)
}

/// Ctrl+C in the app in front, used only by the clipboard-guarded selection
/// probe for non-terminal apps. Never synthesizes Enter.
/// Refuses to inject when Shift, Alt/AltGr, or Win is held, and preserves a
/// physically held Ctrl by injecting only `VK_C` down/up.
pub fn send_copy() -> Result<(), String> {
    match copy_injection_mode(is_vk_down) {
        CopyInjectionMode::RefuseIncompatibleModifier => {
            Err("incompatible modifier key held".into())
        }
        CopyInjectionMode::COnly => {
            let c_press = [key_input(VK_C, false), key_input(VK_C, true)];
            send_inputs(&c_press)
        }
        CopyInjectionMode::WithCtrl => {
            let mod_down = [key_input(VK_LCONTROL as u16, false)];
            send_inputs(&mod_down)?;
            std::thread::sleep(Duration::from_millis(PASTE_STEP_DELAY_MS));

            let c_press = [key_input(VK_C, false), key_input(VK_C, true)];
            let c_res = send_inputs(&c_press);
            std::thread::sleep(Duration::from_millis(PASTE_STEP_DELAY_MS));

            let mod_up = [key_input(VK_LCONTROL as u16, true)];
            let up_res = send_inputs(&mod_up);

            c_res?;
            up_res
        }
    }
}

/// A window's program: "outlook", "Outlook".
pub(crate) fn program_of(hwnd: HWND) -> Option<(String, String)> {
    unsafe {
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut pid as *mut u32));
        if pid == 0 || pid == std::process::id() {
            return None;
        }
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buf = [0u16; 1024];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(
            process,
            PROCESS_NAME_WIN32,
            PWSTR(buf.as_mut_ptr()),
            &mut len,
        )
        .is_ok();
        let _ = CloseHandle(process);
        if !ok {
            return None;
        }
        let path = String::from_utf16_lossy(&buf[..len as usize]);
        let stem = std::path::Path::new(&path)
            .file_stem()?
            .to_string_lossy()
            .to_string();
        Some((stem.to_lowercase(), super::display_name(&stem)))
    }
}

/// The app in front: (id, name), None for Coucou itself or the desktop.
pub fn foreground_app() -> Option<(String, String)> {
    let hwnd = unsafe { GetForegroundWindow() };
    if hwnd.0.is_null() {
        return None;
    }
    program_of(hwnd)
}

/// The window in front, as an opaque number (never logged or stored).
pub fn foreground_window() -> Option<u64> {
    let hwnd = unsafe { GetForegroundWindow() };
    (!hwnd.0.is_null()).then_some(hwnd.0 as usize as u64)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct TokenPrivilege {
    integrity_rid: Option<u32>,
    elevated: Option<bool>,
}

struct OwnedHandle(HANDLE);

impl Drop for OwnedHandle {
    fn drop(&mut self) {
        if !self.0.is_invalid() {
            unsafe {
                let _ = CloseHandle(self.0);
            }
        }
    }
}

fn is_access_denied(err: &windows::core::Error) -> bool {
    err.code() == ERROR_ACCESS_DENIED.to_hresult()
}

fn is_target_higher_privilege(self_priv: TokenPrivilege, target_priv: TokenPrivilege) -> bool {
    if let (Some(self_rid), Some(target_rid)) = (self_priv.integrity_rid, target_priv.integrity_rid)
    {
        if target_rid > self_rid {
            return true;
        }
    }
    matches!(
        (self_priv.elevated, target_priv.elevated),
        (Some(false), Some(true))
    )
}

unsafe fn query_token_integrity_rid(token: HANDLE) -> Result<Option<u32>, windows::core::Error> {
    let mut needed = 0u32;
    if let Err(err) = GetTokenInformation(token, TokenIntegrityLevel, None, 0, &mut needed) {
        if is_access_denied(&err) {
            return Err(err);
        }
    }
    if needed == 0 {
        return Ok(None);
    }
    let mut buf = vec![0u8; needed as usize];
    if let Err(err) = GetTokenInformation(
        token,
        TokenIntegrityLevel,
        Some(buf.as_mut_ptr().cast()),
        needed,
        &mut needed,
    ) {
        return if is_access_denied(&err) {
            Err(err)
        } else {
            Ok(None)
        };
    }
    if (needed as usize) < std::mem::size_of::<TOKEN_MANDATORY_LABEL>() {
        return Ok(None);
    }
    let label = &*(buf.as_ptr() as *const TOKEN_MANDATORY_LABEL);
    let sid = label.Label.Sid;
    if sid.is_invalid() {
        return Ok(None);
    }
    let count_ptr = GetSidSubAuthorityCount(sid);
    if count_ptr.is_null() || *count_ptr == 0 {
        return Ok(None);
    }
    let rid_ptr = GetSidSubAuthority(sid, (*count_ptr - 1) as u32);
    if rid_ptr.is_null() {
        return Ok(None);
    }
    Ok(Some(*rid_ptr))
}

unsafe fn query_token_elevated(token: HANDLE) -> Result<Option<bool>, windows::core::Error> {
    let mut elevation = TOKEN_ELEVATION::default();
    let mut returned = 0u32;
    if let Err(err) = GetTokenInformation(
        token,
        TokenElevation,
        Some((&mut elevation as *mut TOKEN_ELEVATION).cast()),
        std::mem::size_of::<TOKEN_ELEVATION>() as u32,
        &mut returned,
    ) {
        return if is_access_denied(&err) {
            Err(err)
        } else {
            Ok(None)
        };
    }
    Ok(Some(elevation.TokenIsElevated != 0))
}

unsafe fn process_token_privilege(process: HANDLE) -> Result<TokenPrivilege, windows::core::Error> {
    let mut raw_token = HANDLE::default();
    OpenProcessToken(process, TOKEN_QUERY, &mut raw_token)?;
    let token = OwnedHandle(raw_token);
    let integrity_rid = query_token_integrity_rid(token.0)?;
    let elevated = query_token_elevated(token.0)?;
    Ok(TokenPrivilege {
        integrity_rid,
        elevated,
    })
}

fn current_process_privilege() -> TokenPrivilege {
    static SELF_PRIV: OnceLock<TokenPrivilege> = OnceLock::new();
    *SELF_PRIV.get_or_init(|| {
        unsafe { process_token_privilege(GetCurrentProcess()) }.unwrap_or(TokenPrivilege {
            integrity_rid: None,
            elevated: None,
        })
    })
}

/// Whether the foreground window runs at a higher integrity level or elevated
/// relative to Lumen, where Windows UIPI silently drops `SendInput`.
pub fn foreground_is_elevated() -> bool {
    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.0.is_null() {
            return false;
        }
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut pid as *mut u32));
        if pid == 0 || pid == std::process::id() {
            return false;
        }
        let process = match OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) {
            Ok(handle) => OwnedHandle(handle),
            Err(err) => return is_access_denied(&err),
        };
        let target_priv = match process_token_privilege(process.0) {
            Ok(privs) => privs,
            Err(err) => return is_access_denied(&err),
        };
        is_target_higher_privilege(current_process_privilege(), target_priv)
    }
}

/// The app and window in front, captured atomically from a single `GetForegroundWindow` call.
/// Returns `(None, None)` when the foreground HWND is null or belongs to Coucou's own PID.
/// Returns `(program_of(hwnd), Some(hwnd))` for all other windows so UWP and elevated windows
/// still retain their HWND.
pub fn foreground_target() -> (Option<(String, String)>, Option<u64>) {
    let hwnd = unsafe { GetForegroundWindow() };
    if hwnd.0.is_null() {
        return (None, None);
    }
    let mut pid = 0u32;
    unsafe {
        GetWindowThreadProcessId(hwnd, Some(&mut pid as *mut u32));
    }
    if pid == std::process::id() {
        return (None, None);
    }
    (program_of(hwnd), Some(hwnd.0 as usize as u64))
}

/// Whether a UI Automation `UIA_ControlTypePropertyId` value indicates a menu,
/// menu bar, menu item, toolbar, or ribbon tab that would swallow Ctrl+V.
fn is_uia_menu_control_type(control_type: i32) -> bool {
    let id = UIA_CONTROLTYPE_ID(control_type);
    id == UIA_MenuControlTypeId
        || id == UIA_MenuBarControlTypeId
        || id == UIA_MenuItemControlTypeId
        || id == UIA_ToolBarControlTypeId
        || id == UIA_TabItemControlTypeId
}

unsafe fn focused_uia_control_type() -> Option<i32> {
    let hr = CoInitializeEx(None, COINIT_MULTITHREADED);
    let should_uninit = hr.is_ok();
    let result = (|| -> Option<i32> {
        let uia: IUIAutomation =
            CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).ok()?;
        let focused = uia.GetFocusedElement().ok()?;
        let val = focused
            .GetCurrentPropertyValue(UIA_ControlTypePropertyId)
            .ok()?;
        i32::try_from(&val).ok()
    })();
    if should_uninit {
        CoUninitialize();
    }
    result
}

/// Runs a bounded (50 ms) UI Automation focused-element check on a worker
/// thread, reading only numeric `UIA_ControlTypePropertyId`. Fails open
/// (`false`) on timeout or COM error so slow apps do not block valid pasting.
fn uia_focused_element_is_menu() -> bool {
    // Só uma consulta UIA por vez: se uma anterior travou, não empilha threads.
    static UIA_IN_FLIGHT: AtomicBool = AtomicBool::new(false);
    if UIA_IN_FLIGHT
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return false;
    }
    let (tx, rx) = mpsc::channel();
    let spawned = std::thread::Builder::new()
        .name("coucou-flow-uia-menu".into())
        .spawn(move || {
            let result = unsafe { focused_uia_control_type() };
            UIA_IN_FLIGHT.store(false, Ordering::Release);
            let _ = tx.send(result);
        });
    if spawned.is_err() {
        UIA_IN_FLIGHT.store(false, Ordering::Release);
        return false;
    }
    rx.recv_timeout(UIA_MENU_TIMEOUT)
        .ok()
        .flatten()
        .is_some_and(is_uia_menu_control_type)
}

/// Joins non-empty UI Automation selection fragments and returns `None` when
/// the result is empty or pure whitespace.
fn normalize_selection_fragments(fragments: &[String]) -> Option<String> {
    let non_empty: Vec<&str> = fragments
        .iter()
        .map(String::as_str)
        .filter(|s| !s.is_empty())
        .collect();
    if non_empty.is_empty() {
        return None;
    }
    let joined = non_empty.join("\n");
    (!joined.trim().is_empty()).then_some(joined)
}

unsafe fn focused_uia_selection() -> Option<String> {
    let hr = CoInitializeEx(None, COINIT_MULTITHREADED);
    let should_uninit = hr.is_ok();
    let result = (|| -> Option<String> {
        let uia: IUIAutomation =
            CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).ok()?;
        let focused = uia.GetFocusedElement().ok()?;
        let is_menu = focused
            .GetCurrentPropertyValue(UIA_ControlTypePropertyId)
            .ok()
            .and_then(|val| i32::try_from(&val).ok())
            .is_some_and(is_uia_menu_control_type);
        if is_menu {
            return None;
        }
        let pattern: IUIAutomationTextPattern =
            focused.GetCurrentPatternAs(UIA_TextPatternId).ok()?;
        let ranges = pattern.GetSelection().ok()?;
        let len = ranges.Length().ok()?;
        if len <= 0 {
            return None;
        }
        let mut fragments = Vec::new();
        for idx in 0..len.min(16) {
            let text = ranges
                .GetElement(idx)
                .ok()
                .and_then(|range| range.GetText(MAX_SELECTION_CHARS).ok())
                .map(|bstr| bstr.to_string())
                .unwrap_or_default();
            if !text.is_empty() {
                fragments.push(text);
            }
        }
        normalize_selection_fragments(&fragments)
    })();
    if should_uninit {
        CoUninitialize();
    }
    result
}

/// Runs a bounded UI Automation `TextPattern` selection read on a worker thread.
/// Fails closed (`None`) on timeout, COM error, menu focus, or empty selection so
/// microphone startup stays responsive.
pub fn uia_selected_text(timeout: Duration) -> Option<String> {
    if timeout.is_zero() {
        return None;
    }
    // Só uma consulta de seleção UIA por vez: se uma anterior travou, não empilha threads.
    static UIA_SELECTION_IN_FLIGHT: AtomicBool = AtomicBool::new(false);
    if UIA_SELECTION_IN_FLIGHT
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return None;
    }
    let (tx, rx) = mpsc::channel();
    let spawned = std::thread::Builder::new()
        .name("coucou-flow-uia-sel".into())
        .spawn(move || {
            let result = unsafe { focused_uia_selection() };
            UIA_SELECTION_IN_FLIGHT.store(false, Ordering::Release);
            let _ = tx.send(result);
        });
    if spawned.is_err() {
        UIA_SELECTION_IN_FLIGHT.store(false, Ordering::Release);
        return None;
    }
    rx.recv_timeout(timeout).ok().flatten()
}

fn win32_menu_mode_for(hwnd: HWND) -> bool {
    unsafe {
        let thread_id = GetWindowThreadProcessId(hwnd, None);
        if thread_id == 0 {
            return false;
        }
        let mut info = GUITHREADINFO {
            cbSize: std::mem::size_of::<GUITHREADINFO>() as u32,
            ..Default::default()
        };
        if GetGUIThreadInfo(thread_id, &mut info).is_err() {
            return false;
        }
        let menu_flags = GUI_INMENUMODE | GUI_POPUPMENUMODE | GUI_SYSTEMMENUMODE;
        (info.flags & menu_flags).0 != 0
    }
}

/// Whether the foreground window's thread is currently in a menu loop
/// (native Win32 menu flags) or holds UI Automation focus on a custom menu,
/// menu bar, toolbar, or ribbon tab, where Ctrl+V would be swallowed.
pub fn foreground_in_menu_mode() -> bool {
    let hwnd = unsafe { GetForegroundWindow() };
    if hwnd.0.is_null() {
        return false;
    }
    if win32_menu_mode_for(hwnd) {
        return true;
    }
    uia_focused_element_is_menu()
}

/// Apps with a visible window, for "Add an app" in Styles.
pub fn running_apps() -> Vec<(String, String)> {
    unsafe extern "system" fn each(hwnd: HWND, lparam: LPARAM) -> windows::core::BOOL {
        let list = &mut *(lparam.0 as *mut Vec<(String, String)>);
        if IsWindowVisible(hwnd).as_bool() && GetWindowTextLengthW(hwnd) > 0 {
            if let Some(app) = program_of(hwnd) {
                if !list.iter().any(|(id, _)| *id == app.0) && !super::is_shell(&app.0) {
                    list.push(app);
                }
            }
        }
        windows::core::BOOL(1)
    }
    let mut list: Vec<(String, String)> = Vec::new();
    unsafe {
        let _ = EnumWindows(Some(each), LPARAM(&mut list as *mut _ as isize));
    }
    list
}

/// Whether the platform can listen for the key at all.
pub fn keys_supported() -> Result<(), &'static str> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn target_higher_privilege_detects_higher_integrity_or_elevation() {
        let medium = TokenPrivilege {
            integrity_rid: Some(0x2000),
            elevated: Some(false),
        };
        let high = TokenPrivilege {
            integrity_rid: Some(0x3000),
            elevated: Some(true),
        };
        let low = TokenPrivilege {
            integrity_rid: Some(0x1000),
            elevated: Some(false),
        };
        let system = TokenPrivilege {
            integrity_rid: Some(0x4000),
            elevated: Some(true),
        };
        let elevated_medium = TokenPrivilege {
            integrity_rid: Some(0x2000),
            elevated: Some(true),
        };

        assert!(is_target_higher_privilege(medium, high));
        assert!(is_target_higher_privilege(medium, elevated_medium));
        assert!(!is_target_higher_privilege(medium, medium));
        assert!(!is_target_higher_privilege(medium, low));
        assert!(!is_target_higher_privilege(high, high));
        assert!(is_target_higher_privilege(high, system));
    }

    #[test]
    fn uia_menu_control_type_classifies_menus_toolbars_ribbons_and_edits() {
        use windows::Win32::UI::Accessibility::{
            UIA_ButtonControlTypeId, UIA_DocumentControlTypeId, UIA_EditControlTypeId,
        };

        assert!(is_uia_menu_control_type(UIA_MenuControlTypeId.0));
        assert!(is_uia_menu_control_type(UIA_MenuBarControlTypeId.0));
        assert!(is_uia_menu_control_type(UIA_MenuItemControlTypeId.0));
        assert!(is_uia_menu_control_type(UIA_ToolBarControlTypeId.0));
        assert!(is_uia_menu_control_type(UIA_TabItemControlTypeId.0));

        assert!(!is_uia_menu_control_type(UIA_EditControlTypeId.0));
        assert!(!is_uia_menu_control_type(UIA_DocumentControlTypeId.0));
        assert!(!is_uia_menu_control_type(UIA_ButtonControlTypeId.0));
    }

    #[test]
    fn normalize_selection_fragments_ignores_whitespace_and_joins_ranges() {
        assert_eq!(normalize_selection_fragments(&[]), None);
        assert_eq!(normalize_selection_fragments(&["   \r\n\t ".into()]), None);
        assert_eq!(
            normalize_selection_fragments(&["hello world".into()]),
            Some("hello world".into())
        );
        assert_eq!(
            normalize_selection_fragments(&["first".into(), "".into(), "second".into()]),
            Some("first\nsecond".into())
        );
    }

    #[test]
    fn menu_vk_for_shortcut_respects_altgr_and_paired_lcontrol() {
        // Left Alt and Win keys always need masking without querying the layout.
        assert_eq!(
            menu_vk_for_shortcut(&[VK_LMENU], false, || panic!("should not query layout")),
            Some(VK_LMENU)
        );
        assert_eq!(
            menu_vk_for_shortcut(&[VK_LCONTROL, VK_LWIN], true, || panic!(
                "should not query layout"
            )),
            Some(VK_LWIN)
        );

        // Right Alt on non-AltGr layout (US QWERTY): masked.
        assert_eq!(
            menu_vk_for_shortcut(&[VK_RMENU], false, || false),
            Some(VK_RMENU)
        );

        // Right Alt on AltGr layout (detected via layout query): not masked.
        assert_eq!(menu_vk_for_shortcut(&[VK_RMENU], false, || true), None);

        // Right Alt with paired VK_LCONTROL (ABNT2 AltGr): not masked, no layout query needed.
        assert_eq!(
            menu_vk_for_shortcut(&[VK_RMENU], true, || panic!("should not query layout")),
            None
        );

        // Non-menu shortcuts never mask.
        assert_eq!(
            menu_vk_for_shortcut(&[VK_RCONTROL], false, || panic!("should not query layout")),
            None
        );
    }

    fn make_test_slot(codes: &[&str]) -> (Slot, mpsc::Receiver<(KeyEvent, Instant)>) {
        let (tx, rx) = mpsc::channel();
        let vks: Vec<u32> = codes.iter().map(|c| code_vk(c).unwrap()).collect();
        let modifier: Vec<bool> = codes.iter().map(|c| is_modifier_code(c)).collect();
        let slot = Slot {
            sink: Mutex::new(Some(tx)),
            watch: Mutex::new(Some(Watch {
                combo: Combo::new(vks.len()),
                vks,
                modifier,
                suppressed: false,
            })),
            cancel_vk: AtomicU32::new(VK_ESCAPE),
        };
        (slot, rx)
    }

    fn drain_events(rx: &mpsc::Receiver<(KeyEvent, Instant)>) -> Vec<KeyEvent> {
        let mut out = Vec::new();
        while let Ok((ev, _)) = rx.try_recv() {
            out.push(ev);
        }
        out
    }

    fn step_logic(
        logic: &mut super::super::logic::KeyLogic,
        ev: KeyEvent,
        t: f64,
    ) -> super::super::logic::Action {
        match ev {
            KeyEvent::Down => logic.key_down(t),
            KeyEvent::Repeat => logic.key_repeat(t),
            KeyEvent::Up => logic.key_up(t),
            KeyEvent::Other => logic.other_key(),
            KeyEvent::Escape => logic.escape(),
            _ => super::super::logic::Action::None,
        }
    }

    #[test]
    fn ctrl_alt_v_does_not_start_dictation_mask_menu_or_swallow() {
        use super::super::logic::{Action, KeyLogic, Phase};

        let (slot, rx) = make_test_slot(&["AltLeft"]);
        let mut logic = KeyLogic::default();
        let mut held: Vec<u32> = Vec::new();

        // Ctrl down
        held.push(VK_LCONTROL);
        assert_eq!(
            on_key_with(
                &slot,
                VK_LCONTROL,
                true,
                false,
                |vk| held.contains(&vk),
                || false
            ),
            (false, None)
        );
        // Alt down while Ctrl is held: suppressed, no Down, no VK_MASK.
        held.push(VK_LMENU);
        assert_eq!(
            on_key_with(
                &slot,
                VK_LMENU,
                true,
                false,
                |vk| held.contains(&vk),
                || false
            ),
            (false, None)
        );
        // V down and up
        held.push(VK_V as u32);
        assert_eq!(
            on_key_with(
                &slot,
                VK_V as u32,
                true,
                false,
                |vk| held.contains(&vk),
                || false
            ),
            (false, None)
        );
        held.retain(|&vk| vk != VK_V as u32);
        assert_eq!(
            on_key_with(
                &slot,
                VK_V as u32,
                false,
                true,
                |vk| held.contains(&vk),
                || false
            ),
            (false, None)
        );
        // Alt up while suppressed: clears suppressed without emitting Up.
        held.retain(|&vk| vk != VK_LMENU);
        assert_eq!(
            on_key_with(
                &slot,
                VK_LMENU,
                false,
                true,
                |vk| held.contains(&vk),
                || false
            ),
            (false, None)
        );
        // Ctrl up
        held.retain(|&vk| vk != VK_LCONTROL);
        assert_eq!(
            on_key_with(
                &slot,
                VK_LCONTROL,
                false,
                true,
                |vk| held.contains(&vk),
                || false
            ),
            (false, None)
        );

        let events = drain_events(&rx);
        assert!(!events.contains(&KeyEvent::Down));
        assert!(!events.contains(&KeyEvent::Up));
        for (idx, ev) in events.into_iter().enumerate() {
            assert_eq!(step_logic(&mut logic, ev, idx as f64 * 0.1), Action::None);
        }
        assert_eq!(logic.phase(), Phase::Idle);
    }

    #[test]
    fn esc_do_botao_so_cancela_e_nao_vira_atalho_nem_outra_tecla() {
        // O gancho de Esc da gravação de um botão não tem atalho: só Esc chega ao canal.
        let (tx, rx) = mpsc::channel();
        let botao = Slot {
            sink: Mutex::new(Some(tx)),
            watch: Mutex::new(Some(Watch {
                vks: Vec::new(),
                modifier: Vec::new(),
                combo: Combo::new(0),
                suppressed: false,
            })),
            cancel_vk: AtomicU32::new(VK_ESCAPE),
        };
        let held: Vec<u32> = Vec::new();
        for vk in [0x41, VK_LCONTROL] {
            on_key_with(&botao, vk, true, false, |v| held.contains(&v), || false);
            on_key_with(&botao, vk, false, true, |v| held.contains(&v), || false);
        }
        assert!(drain_events(&rx).is_empty(), "letra e Ctrl não chegam");
        on_key_with(
            &botao,
            VK_ESCAPE,
            true,
            false,
            |v| held.contains(&v),
            || false,
        );
        assert_eq!(drain_events(&rx), vec![KeyEvent::Escape]);
    }

    #[test]
    fn ctrl_alt_click_through_works_while_left_alt_dictation_stays_suppressed() {
        let (dictation, dict_rx) = make_test_slot(&["AltLeft"]);
        let (click_hold, click_rx) = make_test_slot(&["ControlLeft", "AltLeft"]);
        let mut held: Vec<u32> = Vec::new();

        // Ctrl down
        held.push(VK_LCONTROL);
        assert_eq!(
            on_key_with(
                &dictation,
                VK_LCONTROL,
                true,
                false,
                |vk| held.contains(&vk),
                || false
            ),
            (false, None)
        );
        assert_eq!(
            on_key_with(
                &click_hold,
                VK_LCONTROL,
                true,
                false,
                |vk| held.contains(&vk),
                || false
            ),
            (false, None)
        );

        // Alt down: dictation is suppressed (no mask), click_hold activates (masks Left Alt).
        held.push(VK_LMENU);
        assert_eq!(
            on_key_with(
                &dictation,
                VK_LMENU,
                true,
                false,
                |vk| held.contains(&vk),
                || false
            ),
            (false, None)
        );
        assert_eq!(
            on_key_with(
                &click_hold,
                VK_LMENU,
                true,
                false,
                |vk| held.contains(&vk),
                || false
            ),
            (false, Some(VK_LMENU))
        );

        // Alt up: dictation stays silent, click_hold ends.
        held.retain(|&vk| vk != VK_LMENU);
        assert_eq!(
            on_key_with(
                &dictation,
                VK_LMENU,
                false,
                true,
                |vk| held.contains(&vk),
                || false
            ),
            (false, None)
        );
        assert_eq!(
            on_key_with(
                &click_hold,
                VK_LMENU,
                false,
                true,
                |vk| held.contains(&vk),
                || false
            ),
            (false, None)
        );

        // Ctrl up
        held.retain(|&vk| vk != VK_LCONTROL);
        assert_eq!(
            on_key_with(
                &dictation,
                VK_LCONTROL,
                false,
                true,
                |vk| held.contains(&vk),
                || false
            ),
            (false, None)
        );
        assert_eq!(
            on_key_with(
                &click_hold,
                VK_LCONTROL,
                false,
                true,
                |vk| held.contains(&vk),
                || false
            ),
            (false, None)
        );

        let dict_events = drain_events(&dict_rx);
        assert!(!dict_events.contains(&KeyEvent::Down));
        assert!(!dict_events.contains(&KeyEvent::Up));
        assert_eq!(drain_events(&click_rx), vec![KeyEvent::Down, KeyEvent::Up]);
    }

    #[test]
    fn alt_shift_hold_and_one_tap_do_not_finish_or_lock() {
        use super::super::logic::{Action, KeyLogic, Phase};

        // Case 1: Shift held first, then Alt pressed, Shift released before Alt, Alt repeats & releases.
        for one_tap in [false, true] {
            let (slot, rx) = make_test_slot(&["AltLeft"]);
            let mut logic = KeyLogic::default();
            logic.one_tap = one_tap;
            let mut held: Vec<u32> = Vec::new();

            held.push(VK_LSHIFT);
            assert_eq!(
                on_key_with(
                    &slot,
                    VK_LSHIFT,
                    true,
                    false,
                    |vk| held.contains(&vk),
                    || false
                ),
                (false, None)
            );
            held.push(VK_LMENU);
            assert_eq!(
                on_key_with(
                    &slot,
                    VK_LMENU,
                    true,
                    false,
                    |vk| held.contains(&vk),
                    || false
                ),
                (false, None)
            );
            // Release Shift before Alt: suppressed hold must still ignore Repeat and Up.
            held.retain(|&vk| vk != VK_LSHIFT);
            assert_eq!(
                on_key_with(
                    &slot,
                    VK_LSHIFT,
                    false,
                    true,
                    |vk| held.contains(&vk),
                    || false
                ),
                (false, None)
            );
            assert_eq!(
                on_key_with(
                    &slot,
                    VK_LMENU,
                    true,
                    false,
                    |vk| held.contains(&vk),
                    || false
                ),
                (false, None)
            );
            held.retain(|&vk| vk != VK_LMENU);
            assert_eq!(
                on_key_with(
                    &slot,
                    VK_LMENU,
                    false,
                    true,
                    |vk| held.contains(&vk),
                    || false
                ),
                (false, None)
            );

            let events = drain_events(&rx);
            assert!(!events.contains(&KeyEvent::Down));
            assert!(!events.contains(&KeyEvent::Repeat));
            assert!(!events.contains(&KeyEvent::Up));
            for (idx, ev) in events.into_iter().enumerate() {
                assert_eq!(step_logic(&mut logic, ev, idx as f64 * 0.5), Action::None);
            }
            assert_eq!(logic.phase(), Phase::Idle);
        }

        // Case 2: Alt pressed first, then Shift pressed during hold (cancels for both hold and one_tap).
        for one_tap in [false, true] {
            let (slot, rx) = make_test_slot(&["AltLeft"]);
            let mut logic = KeyLogic::default();
            logic.one_tap = one_tap;
            let mut held: Vec<u32> = Vec::new();

            held.push(VK_LMENU);
            assert_eq!(
                on_key_with(
                    &slot,
                    VK_LMENU,
                    true,
                    false,
                    |vk| held.contains(&vk),
                    || false
                ),
                (false, Some(VK_LMENU))
            );
            held.push(VK_LSHIFT);
            assert_eq!(
                on_key_with(
                    &slot,
                    VK_LSHIFT,
                    true,
                    false,
                    |vk| held.contains(&vk),
                    || false
                ),
                (false, None)
            );
            held.retain(|&vk| vk != VK_LMENU);
            assert_eq!(
                on_key_with(
                    &slot,
                    VK_LMENU,
                    false,
                    true,
                    |vk| held.contains(&vk),
                    || false
                ),
                (false, None)
            );
            held.retain(|&vk| vk != VK_LSHIFT);
            assert_eq!(
                on_key_with(
                    &slot,
                    VK_LSHIFT,
                    false,
                    true,
                    |vk| held.contains(&vk),
                    || false
                ),
                (false, None)
            );

            let events = drain_events(&rx);
            assert_eq!(events, vec![KeyEvent::Down, KeyEvent::Other, KeyEvent::Up]);
            assert_eq!(step_logic(&mut logic, events[0], 0.0), Action::Start);
            assert_eq!(step_logic(&mut logic, events[1], 0.05), Action::Cancel);
            assert_eq!(step_logic(&mut logic, events[2], 0.1), Action::None);
            assert_eq!(logic.phase(), Phase::Idle);
        }
    }

    #[test]
    fn reverse_order_alt_then_ctrl_cancels_active_hold() {
        use super::super::logic::{Action, KeyLogic, Phase};

        let (slot, rx) = make_test_slot(&["AltLeft"]);
        let mut logic = KeyLogic::default();
        let mut held: Vec<u32> = Vec::new();

        // Alt down starts hold
        held.push(VK_LMENU);
        assert_eq!(
            on_key_with(
                &slot,
                VK_LMENU,
                true,
                false,
                |vk| held.contains(&vk),
                || false
            ),
            (false, Some(VK_LMENU))
        );
        // Ctrl down while Alt is held sends Other and cancels hold
        held.push(VK_LCONTROL);
        assert_eq!(
            on_key_with(
                &slot,
                VK_LCONTROL,
                true,
                false,
                |vk| held.contains(&vk),
                || false
            ),
            (false, None)
        );
        // Alt up after long hold must not Finish
        held.retain(|&vk| vk != VK_LMENU);
        assert_eq!(
            on_key_with(
                &slot,
                VK_LMENU,
                false,
                true,
                |vk| held.contains(&vk),
                || false
            ),
            (false, None)
        );

        let events = drain_events(&rx);
        assert_eq!(events, vec![KeyEvent::Down, KeyEvent::Other, KeyEvent::Up]);
        assert_eq!(step_logic(&mut logic, events[0], 0.0), Action::Start);
        assert_eq!(step_logic(&mut logic, events[1], 0.1), Action::Cancel);
        assert_eq!(step_logic(&mut logic, events[2], 0.8), Action::None);
        assert_eq!(logic.phase(), Phase::Idle);
    }

    #[test]
    fn abnt2_altgr_dictation_still_starts_and_finishes_without_mask() {
        use super::super::logic::{Action, KeyLogic, Phase};

        let (slot, rx) = make_test_slot(&["AltRight"]);
        let mut logic = KeyLogic::default();
        let mut held: Vec<u32> = Vec::new();

        // Windows sends paired VK_LCONTROL before VK_RMENU on ABNT2 AltGr.
        held.push(VK_LCONTROL);
        assert_eq!(
            on_key_with(
                &slot,
                VK_LCONTROL,
                true,
                false,
                |vk| held.contains(&vk),
                || true
            ),
            (false, None)
        );
        held.push(VK_RMENU);
        assert_eq!(
            on_key_with(
                &slot,
                VK_RMENU,
                true,
                false,
                |vk| held.contains(&vk),
                || true
            ),
            (false, None)
        );
        // Autorepeat on AltGr
        assert_eq!(
            on_key_with(
                &slot,
                VK_RMENU,
                true,
                false,
                |vk| held.contains(&vk),
                || true
            ),
            (false, None)
        );
        // Release paired VK_LCONTROL then VK_RMENU
        held.retain(|&vk| vk != VK_LCONTROL);
        assert_eq!(
            on_key_with(
                &slot,
                VK_LCONTROL,
                false,
                true,
                |vk| held.contains(&vk),
                || true
            ),
            (false, None)
        );
        held.retain(|&vk| vk != VK_RMENU);
        assert_eq!(
            on_key_with(
                &slot,
                VK_RMENU,
                false,
                true,
                |vk| held.contains(&vk),
                || true
            ),
            (false, None)
        );

        let events = drain_events(&rx);
        assert_eq!(events, vec![KeyEvent::Down, KeyEvent::Repeat, KeyEvent::Up]);
        assert_eq!(step_logic(&mut logic, events[0], 0.0), Action::Start);
        assert_eq!(step_logic(&mut logic, events[1], 0.3), Action::None);
        assert_eq!(step_logic(&mut logic, events[2], 0.8), Action::Finish);
        assert_eq!(logic.phase(), Phase::Idle);
    }

    #[test]
    fn copy_injection_mode_selects_with_ctrl_when_no_modifiers_held() {
        assert!(!has_incompatible_copy_modifiers_with(|_| false));
        assert_eq!(copy_injection_mode(|_| false), CopyInjectionMode::WithCtrl);
    }

    #[test]
    fn copy_injection_mode_selects_c_only_when_ctrl_held() {
        for held in [
            vec![VK_LCONTROL],
            vec![VK_RCONTROL],
            vec![VK_LCONTROL, VK_RCONTROL],
        ] {
            assert!(!has_incompatible_copy_modifiers_with(
                |vk| held.contains(&vk)
            ));
            assert_eq!(
                copy_injection_mode(|vk| held.contains(&vk)),
                CopyInjectionMode::COnly,
                "expected COnly for held={held:?}"
            );
        }
    }

    #[test]
    fn copy_injection_mode_refuses_every_incompatible_modifier_alone_and_with_ctrl() {
        for incompatible in INCOMPATIBLE_COPY_MODIFIER_VKS {
            assert!(
                has_incompatible_copy_modifiers_with(|vk| vk == incompatible),
                "expected incompatible for vk=0x{incompatible:X}"
            );
            assert_eq!(
                copy_injection_mode(|vk| vk == incompatible),
                CopyInjectionMode::RefuseIncompatibleModifier,
                "expected RefuseIncompatibleModifier for vk=0x{incompatible:X}"
            );
            for ctrl in [VK_LCONTROL, VK_RCONTROL] {
                let held = [ctrl, incompatible];
                assert!(has_incompatible_copy_modifiers_with(|vk| held.contains(&vk)));
                assert_eq!(
                    copy_injection_mode(|vk| held.contains(&vk)),
                    CopyInjectionMode::RefuseIncompatibleModifier,
                    "expected RefuseIncompatibleModifier for chord={held:?}"
                );
            }
        }
    }
}
