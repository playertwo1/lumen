// Flow dictation on Windows: the key, through a low-level keyboard hook (it
// only watches, it never swallows a key); the paste, through SendInput; and
// the app in front, from the foreground window's program.

use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc::Sender;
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
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Threading::{
    GetCurrentProcess, GetCurrentThreadId, OpenProcess, OpenProcessToken,
    QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYBD_EVENT_FLAGS,
    KEYEVENTF_KEYUP, VIRTUAL_KEY,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CallNextHookEx, DispatchMessageW, EnumWindows, GetForegroundWindow, GetMessageW,
    GetWindowTextLengthW, GetWindowThreadProcessId, IsWindowVisible, PostThreadMessageW,
    SetWindowsHookExW, TranslateMessage, UnhookWindowsHookEx, KBDLLHOOKSTRUCT, LLKHF_INJECTED, MSG,
    WH_KEYBOARD_LL, WM_KEYDOWN, WM_KEYUP, WM_QUIT, WM_SYSKEYDOWN, WM_SYSKEYUP,
};

use super::logic::{is_modifier_code, mask_step, Combo, ComboEdge, MaskStep};
use super::KeyEvent;

const VK_ESCAPE: u32 = 0x1B;
const VK_V: u16 = 0x56;
const VK_CONTROL: u16 = 0x11;
const VK_SHIFT_KEY: u16 = 0x10;
const VK_LSHIFT: u32 = 0xA0;
const VK_RSHIFT: u32 = 0xA1;
const VK_LCONTROL: u32 = 0xA2;
const VK_RCONTROL: u32 = 0xA3;
const VK_LMENU: u32 = 0xA4;
const VK_RMENU: u32 = 0xA5;
const VK_LWIN: u32 = 0x5B;
const VK_RWIN: u32 = 0x5C;
/// Unassigned: pressed and released by Coucou so a held Alt or Win, once let
/// go, opens neither the app's menu bar nor the Start menu.
const VK_MASK: u16 = 0xE8;
/// How long the mask waits after the Alt or Win went down, for it to reach the app.
const MASK_DELAY_MS: u64 = 50;

/// Modifier keys never count as "another key": AltGr even sends a fake left
/// Ctrl with every right Alt.
fn is_modifier(vk: u32) -> bool {
    matches!(
        vk,
        0x10 | 0x11 | 0x12 | VK_LSHIFT..=VK_RMENU | VK_LWIN | VK_RWIN | 0x14
    )
}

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
/// and which are down.
struct Watch {
    vks: Vec<u32>,
    modifier: Vec<bool>,
    combo: Combo,
    /// It holds Alt or Win: those are masked when it starts.
    masks: bool,
}

/// One watched shortcut with its channel. The dictation key and the "Shift direito" key of the agent
/// each have their own slot, and their own keyboard hook, so one never disturbs the other.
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
/// "Segurar Ctrl+Alt para clicar através da ilha" (click_hold.rs): o terceiro gancho, só enquanto a opção está ligada.
static CLICK_HOLD: Slot = Slot {
    sink: Mutex::new(None),
    watch: Mutex::new(None),
    cancel_vk: AtomicU32::new(VK_ESCAPE),
};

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

/// A Ctrl, Alt (AltGr too) or Win key is down that is not part of the dictation shortcut.
fn foreign_modifier_held(vks: &[u32]) -> bool {
    [
        VK_LCONTROL,
        VK_RCONTROL,
        VK_LMENU,
        VK_RMENU,
        VK_LWIN,
        VK_RWIN,
    ]
    .iter()
    .any(|&vk| !vks.contains(&vk) && (unsafe { GetAsyncKeyState(vk as i32) } as u16) & 0x8000 != 0)
}

fn send(slot: &Slot, event: KeyEvent) {
    if let Some(tx) = slot.sink.lock().unwrap().as_ref() {
        let _ = tx.send((event, Instant::now()));
    }
}

unsafe extern "system" fn hook(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    hook_in(&DICTATION, code, wparam, lparam)
}

unsafe extern "system" fn hook_agent(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    hook_in(&AGENT, code, wparam, lparam)
}

unsafe extern "system" fn hook_click_hold(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    hook_in(&CLICK_HOLD, code, wparam, lparam)
}

unsafe fn hook_in(slot: &Slot, code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code >= 0 {
        let info = &*(lparam.0 as *const KBDLLHOOKSTRUCT);
        // Our own Ctrl+V, and other programs' synthetic keys, are not the user's.
        if info.flags.0 & LLKHF_INJECTED.0 == 0 {
            let down = matches!(wparam.0 as u32, WM_KEYDOWN | WM_SYSKEYDOWN);
            let up = matches!(wparam.0 as u32, WM_KEYUP | WM_SYSKEYUP);
            if on_key(slot, info.vkCode, down, up) {
                // A shortcut's own letter (Alt + Shift + F): the app in front
                // never gets it, or it would act on it too.
                return LRESULT(1);
            }
        }
    }
    CallNextHookEx(None, code, wparam, lparam)
}

/// One key; true when the app in front must not get it.
fn on_key(slot: &Slot, vk: u32, down: bool, up: bool) -> bool {
    let mut guard = slot.watch.lock().unwrap();
    let Some(w) = guard.as_mut() else {
        return false;
    };
    if let Some(i) = w.vks.iter().position(|&k| k == vk) {
        if !down && !up {
            return false;
        }
        let was_all = w.combo.all_held();
        let edge = w.combo.key(i, down);
        let masks = w.masks;
        // A key that isn't a modifier is the shortcut's own while it is held:
        // its press (the one that completes it), repeats and release.
        let own = !w.modifier[i]
            && (matches!(edge, ComboEdge::Down | ComboEdge::Repeat) || (up && was_all));
        drop(guard);
        let step = mask_step(edge, masks, vk);
        match edge {
            ComboEdge::Down | ComboEdge::Repeat => send(slot, KeyEvent::Down),
            ComboEdge::Up => send(slot, KeyEvent::Up),
            ComboEdge::Part | ComboEdge::Outside => {}
        }
        // Never from inside the hook: Windows hands it injected keys of its own.
        match step {
            MaskStep::AfterDown => {
                // The Alt is still inside this hook: wait for it to reach the
                // app, or the mask lands before it and the menu still opens.
                std::thread::spawn(|| {
                    std::thread::sleep(Duration::from_millis(MASK_DELAY_MS));
                    mask_menu();
                });
            }
            MaskStep::BeforeUp => {
                // Hold the real release back; mask, then let the key go. The
                // app sees Alt down, mask, Alt up: no menu. Always sent, so
                // the key is never left held.
                std::thread::spawn(move || release_masked(vk as u16));
                return true;
            }
            MaskStep::None => {}
        }
        return own;
    }
    drop(guard);
    if !down {
        return false;
    }
    let cancel_vk = slot.cancel_vk.load(Ordering::SeqCst);
    if vk == cancel_vk {
        // The key is only watched, never swallowed. Esc cancels whatever is held;
        // another key leaves Alt+Tab, AltGr+key and the like to the system.
        let foreign = slot
            .watch
            .lock()
            .unwrap()
            .as_ref()
            .is_some_and(|w| foreign_modifier_held(&w.vks));
        if super::logic::cancel_should_fire(
            if cancel_vk == VK_ESCAPE {
                "Escape"
            } else {
                "other"
            },
            foreign,
        ) {
            send(slot, KeyEvent::Escape);
        }
    } else if !is_modifier(vk) {
        send(slot, KeyEvent::Other);
    }
    false
}

/// A key nobody uses, pressed and released: Windows then reads the held Alt or
/// Win as part of a shortcut, so letting it go opens no menu.
fn mask_menu() {
    let inputs = [key_input(VK_MASK, false), key_input(VK_MASK, true)];
    unsafe {
        SendInput(&inputs, std::mem::size_of::<INPUT>() as i32);
    }
}

/// Releases a held Alt or Win behind a mask (the real release was held back).
fn release_masked(vk: u16) {
    let inputs = [
        key_input(VK_MASK, false),
        key_input(VK_MASK, true),
        key_input(vk, true),
    ];
    unsafe {
        SendInput(&inputs, std::mem::size_of::<INPUT>() as i32);
    }
}

/// The hook's thread; it ends when dropped.
pub struct KeyListener {
    slot: &'static Slot,
    thread_id: u32,
    thread: Option<std::thread::JoinHandle<()>>,
}

impl Drop for KeyListener {
    fn drop(&mut self) {
        unsafe {
            let _ = PostThreadMessageW(self.thread_id, WM_QUIT, WPARAM(0), LPARAM(0));
        }
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
        *self.slot.sink.lock().unwrap() = None;
        *self.slot.watch.lock().unwrap() = None;
    }
}

/// Watches the keys `codes` (KeyboardEvent.code names), held together to dictate.
pub fn listen(codes: &[String], tx: Sender<(KeyEvent, Instant)>) -> Result<KeyListener, String> {
    listen_in(&DICTATION, hook, codes, tx)
}

/// The same, for the agent's own key (right Shift to ask Lumen): a separate hook, only while the option is on.
pub fn listen_agent(
    codes: &[String],
    tx: Sender<(KeyEvent, Instant)>,
) -> Result<KeyListener, String> {
    listen_in(&AGENT, hook_agent, codes, tx)
}

/// O mesmo, para segurar teclas e deixar o clique atravessar a ilha: Down enquanto estão apertadas, Up ao soltar.
pub fn listen_click_hold(
    codes: &[String],
    tx: Sender<(KeyEvent, Instant)>,
) -> Result<KeyListener, String> {
    listen_in(&CLICK_HOLD, hook_click_hold, codes, tx)
}

type HookProc = unsafe extern "system" fn(i32, WPARAM, LPARAM) -> LRESULT;

fn listen_in(
    slot: &'static Slot,
    proc_: HookProc,
    codes: &[String],
    tx: Sender<(KeyEvent, Instant)>,
) -> Result<KeyListener, String> {
    let vks: Vec<u32> = codes.iter().filter_map(|c| code_vk(c)).collect();
    if vks.is_empty() || vks.len() != codes.len() {
        return Err(format!("unknown keys: {codes:?}"));
    }
    let modifier: Vec<bool> = codes.iter().map(|c| is_modifier_code(c)).collect();
    let masks = vks
        .iter()
        .any(|&v| matches!(v, VK_LMENU | VK_LWIN | VK_RWIN));
    *slot.watch.lock().unwrap() = Some(Watch {
        combo: Combo::new(vks.len()),
        vks,
        modifier,
        masks,
    });
    *slot.sink.lock().unwrap() = Some(tx);
    let (ready_tx, ready_rx) = std::sync::mpsc::channel::<Result<u32, String>>();
    let thread = std::thread::Builder::new()
        .name("coucou-flow-keys".into())
        .spawn(move || unsafe {
            let module = GetModuleHandleW(None).ok();
            let handle =
                match SetWindowsHookExW(WH_KEYBOARD_LL, Some(proc_), module.map(Into::into), 0) {
                    Ok(h) => h,
                    Err(err) => {
                        let _ = ready_tx.send(Err(err.to_string()));
                        return;
                    }
                };
            let _ = ready_tx.send(Ok(GetCurrentThreadId()));
            let mut msg = MSG::default();
            while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
            let _ = UnhookWindowsHookEx(handle);
        })
        .map_err(|e| e.to_string())?;
    match ready_rx.recv_timeout(Duration::from_secs(3)) {
        Ok(Ok(thread_id)) => Ok(KeyListener {
            slot,
            thread_id,
            thread: Some(thread),
        }),
        Ok(Err(err)) => Err(err),
        Err(_) => Err("the keyboard hook did not start".into()),
    }
}

/// Waits (up to a second) until the dictation keys are up, so the paste is a
/// plain Ctrl+V and not Ctrl+Alt+V or Ctrl+Shift+V. `false` when a key was
/// still down at the end: the caller must not inject Ctrl+V then.
pub fn wait_key_released(codes: &[String]) -> bool {
    let vks: Vec<i32> = codes
        .iter()
        .filter_map(|c| code_vk(c))
        .map(|v| v as i32)
        .collect();
    let until = Instant::now() + Duration::from_secs(1);
    while Instant::now() < until {
        let held = vks
            .iter()
            .any(|&vk| (unsafe { GetAsyncKeyState(vk) } as u16) & 0x8000 != 0);
        if !held {
            return true;
        }
        std::thread::sleep(Duration::from_millis(15));
    }
    false
}

fn key_input(vk: u16, up: bool) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: VIRTUAL_KEY(vk),
                wScan: 0,
                dwFlags: if up {
                    KEYEVENTF_KEYUP
                } else {
                    KEYBD_EVENT_FLAGS(0)
                },
                time: 0,
                dwExtraInfo: 0,
            },
        },
    }
}

/// Ctrl+V in the app in front. Ctrl+Shift+V for a terminal that wants it.
pub fn send_paste(shift: bool) -> Result<(), String> {
    let mut inputs = vec![key_input(VK_CONTROL, false)];
    if shift {
        inputs.push(key_input(VK_SHIFT_KEY, false));
    }
    inputs.push(key_input(VK_V, false));
    inputs.push(key_input(VK_V, true));
    if shift {
        inputs.push(key_input(VK_SHIFT_KEY, true));
    }
    inputs.push(key_input(VK_CONTROL, true));
    let sent = unsafe { SendInput(&inputs, std::mem::size_of::<INPUT>() as i32) };
    if sent as usize == inputs.len() {
        Ok(())
    } else {
        Err("Windows refused the keystrokes".into())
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
}
