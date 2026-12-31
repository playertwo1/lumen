// Windows: Win32 for the island window and the cursor, %APPDATA% for files.

use std::collections::{HashMap, HashSet};
use std::os::windows::io::RawHandle;
use std::os::windows::process::CommandExt;
use std::path::PathBuf;
use std::process::Command;
use std::sync::{Mutex, OnceLock};

use tauri::{AppHandle, Manager, WebviewWindow};

use ::windows::core::{w, BOOL, HSTRING, PCWSTR, PWSTR};
use ::windows::Win32::Foundation::{
    CloseHandle, LocalFree, HANDLE, HLOCAL, HWND, LPARAM, POINT, RPC_E_CHANGED_MODE,
};
use ::windows::Win32::Security::Authorization::{
    ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW,
    SetNamedSecurityInfoW, SDDL_REVISION_1, SE_FILE_OBJECT,
};
use ::windows::Win32::Security::{
    GetSecurityDescriptorDacl, GetTokenInformation, TokenUser, ACL, DACL_SECURITY_INFORMATION,
    PROTECTED_DACL_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES, TOKEN_QUERY,
    TOKEN_USER,
};
use ::windows::Win32::System::Com::{
    CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE,
};
use ::windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use ::windows::Win32::System::Ole::RevokeDragDrop;
use ::windows::Win32::System::Pipes::GetNamedPipeClientProcessId;
use ::windows::Win32::System::Registry::{
    RegGetValueW, HKEY, HKEY_CLASSES_ROOT, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ,
};
use ::windows::Win32::System::SystemInformation::GetLocalTime;
use ::windows::Win32::System::Threading::{
    AttachThreadInput, GetCurrentProcess, GetCurrentThreadId, OpenProcess, OpenProcessToken,
    PROCESS_QUERY_LIMITED_INFORMATION,
};
use ::windows::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, GetKeyboardLayoutList, MapVirtualKeyExW, ToUnicodeEx, HKL, MAPVK_VK_TO_VSC,
    VK_CONTROL, VK_LBUTTON, VK_MENU, VK_SHIFT,
};
use ::windows::Win32::UI::Shell::{
    ShellExecuteExW, SEE_MASK_FLAG_NO_UI, SEE_MASK_NOASYNC, SHELLEXECUTEINFOW,
};
use ::windows::Win32::UI::WindowsAndMessaging::{
    BringWindowToTop, EnumChildWindows, EnumWindows, GetClassNameW, GetCursorPos,
    GetForegroundWindow, GetWindow, GetWindowLongPtrW, GetWindowTextW, GetWindowThreadProcessId,
    IsIconic, IsWindow, IsWindowVisible, SetForegroundWindow, SetWindowLongPtrW, ShowWindow,
    GWL_EXSTYLE, GW_OWNER, SW_RESTORE, SW_SHOW, SW_SHOWMINNOACTIVE, SW_SHOWNORMAL, WS_EX_APPWINDOW,
    WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
};

use super::LocalTime;
use crate::session_window::{self, Proc};

/// File name of the Claude Code relay.
pub const HOOK_EXE: &str = "coucou-hook.exe";
/// Bundled relay name; it is copied to the legacy path above for existing hooks.
pub const HOOK_RESOURCE: &str = "lumen-hook.exe";

/// Environment variable holding the home directory.
pub const HOME_VAR: &str = "USERPROFILE";

/// Keeps spawned helpers from flashing a console window.
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

// ── Files ─────────────────────────────────────────────────────────────────────

/// %APPDATA%\Coucou — preferences.
pub fn config_dir() -> PathBuf {
    let base = std::env::var_os("APPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."));
    base.join("Coucou")
}

/// %LOCALAPPDATA%\Coucou — where coucou-hook.exe, the inbox and the log live.
pub fn local_dir() -> PathBuf {
    let base = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."));
    base.join("Coucou")
}

/// Where a saved image goes, best first: Pictures (also where OneDrive moves
/// it), then Downloads and the profile folder. The caller takes the first one
/// that exists. Read from the environment rather than the Known Folders API: a
/// relocated Pictures folder falls back to Downloads, which is fine for a PNG.
pub fn picture_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    let home = std::env::var_os("USERPROFILE").map(PathBuf::from);
    if let Some(home) = &home {
        dirs.push(home.join("Pictures"));
    }
    if let Some(onedrive) = std::env::var_os("OneDrive").map(PathBuf::from) {
        dirs.push(onedrive.join("Pictures"));
    }
    if let Some(home) = home {
        dirs.push(home.join("Downloads"));
        dirs.push(home);
    }
    dirs
}

/// Creates `dir` and restricts its DACL (no inheritance) to LocalSystem,
/// Administrators, and the current user SID so shared directories cannot be swapped.
pub fn ensure_private_dir(dir: &std::path::Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    // Applied once per folder: the DACL conversion and the security call are not free, and the
    // callers write often. A folder deleted and made again has a new creation time, so it is
    // locked down again.
    let created = std::fs::metadata(dir).and_then(|m| m.created()).ok();
    static DONE: std::sync::OnceLock<std::sync::Mutex<HashMap<PathBuf, std::time::SystemTime>>> =
        std::sync::OnceLock::new();
    let done = DONE.get_or_init(Default::default);
    if let Some(created) = created {
        if done.lock().unwrap_or_else(|e| e.into_inner()).get(dir) == Some(&created) {
            return Ok(());
        }
    }
    apply_private_dacl(dir)?;
    if let Some(created) = created {
        done.lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(dir.to_path_buf(), created);
    }
    Ok(())
}

fn apply_private_dacl(dir: &std::path::Path) -> std::io::Result<()> {
    let Some(sid) = current_user_sid() else {
        return Err(std::io::Error::new(
            std::io::ErrorKind::PermissionDenied,
            "cannot resolve current user SID",
        ));
    };
    let sddl = HSTRING::from(format!(
        "D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;{sid})"
    ));
    let path_wide = HSTRING::from(dir.as_os_str());
    unsafe {
        let mut sd = PSECURITY_DESCRIPTOR::default();
        ConvertStringSecurityDescriptorToSecurityDescriptorW(
            PCWSTR(sddl.as_ptr()),
            SDDL_REVISION_1,
            &mut sd,
            None,
        )
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::PermissionDenied, e.to_string()))?;

        let mut present = BOOL(0);
        let mut dacl: *mut ACL = std::ptr::null_mut();
        let mut defaulted = BOOL(0);
        let res = GetSecurityDescriptorDacl(sd, &mut present, &mut dacl, &mut defaulted);
        let win_err = if res.is_ok() && present.as_bool() && !dacl.is_null() {
            SetNamedSecurityInfoW(
                PCWSTR(path_wide.as_ptr()),
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
                None,
                None,
                Some(dacl),
                None,
            )
        } else {
            let _ = LocalFree(Some(HLOCAL(sd.0)));
            return Err(std::io::Error::new(
                std::io::ErrorKind::PermissionDenied,
                "security descriptor has no DACL",
            ));
        };
        let _ = LocalFree(Some(HLOCAL(sd.0)));
        if win_err.0 != 0 {
            return Err(std::io::Error::from_raw_os_error(win_err.0 as i32));
        }
    }
    Ok(())
}

/// Seals `data` with the current user's DPAPI key: only this Windows user on this machine opens it.
pub fn protect_for_user(data: &[u8]) -> Option<Vec<u8>> {
    use ::windows::Win32::Security::Cryptography::{
        CryptProtectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };
    let input = CRYPT_INTEGER_BLOB {
        cbData: u32::try_from(data.len()).ok()?,
        pbData: data.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB::default();
    unsafe {
        CryptProtectData(
            &input,
            PCWSTR::null(),
            None,
            None,
            None,
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
        .ok()?;
        let sealed = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
        let _ = LocalFree(Some(HLOCAL(output.pbData as *mut _)));
        Some(sealed)
    }
}

/// The reverse of `protect_for_user`; None when it is not ours (another user, another machine, damaged).
pub fn unprotect_for_user(data: &[u8]) -> Option<Vec<u8>> {
    use ::windows::Win32::Security::Cryptography::{
        CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };
    let input = CRYPT_INTEGER_BLOB {
        cbData: u32::try_from(data.len()).ok()?,
        pbData: data.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB::default();
    unsafe {
        CryptUnprotectData(
            &input,
            None,
            None,
            None,
            None,
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
        .ok()?;
        let plain = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
        let _ = LocalFree(Some(HLOCAL(output.pbData as *mut _)));
        Some(plain)
    }
}

/// Nothing to set up before the webview starts.
pub fn prepare_environment() {}

pub fn local_time() -> LocalTime {
    let t = unsafe { GetLocalTime() };
    LocalTime {
        year: t.wYear.into(),
        month: t.wMonth.into(),
        day: t.wDay.into(),
        hour: t.wHour.into(),
        minute: t.wMinute.into(),
        second: t.wSecond.into(),
    }
}

// ── Processes ─────────────────────────────────────────────────────────────────

/// Spawned helpers must never flash a console window.
pub fn no_console(cmd: &mut Command) -> &mut Command {
    cmd.creation_flags(CREATE_NO_WINDOW)
}

pub fn open_url(url: &str) {
    let _ =
        no_console(Command::new("rundll32.exe").args(["url.dll,FileProtocolHandler", url])).spawn();
}

/// Whether an app on this computer registered the URL scheme (`whatsapp`…), so
/// `open_url` on one of its links reaches that app instead of a "pick an app"
/// prompt. Every registered scheme carries an empty "URL Protocol" value; a
/// Microsoft Store app's is written there too, for as long as it is installed.
pub fn handles_scheme(scheme: &str) -> bool {
    let key = HSTRING::from(scheme);
    unsafe {
        RegGetValueW(
            HKEY_CLASSES_ROOT,
            PCWSTR(key.as_ptr()),
            w!("URL Protocol"),
            RRF_RT_REG_SZ,
            None,
            None,
            None,
        )
    }
    .is_ok()
}

pub fn reveal_folder(path: &str) {
    let _ = Command::new("explorer").arg(path).spawn();
}

/// The user's and the machine's PATH as a new terminal gets them, read now.
/// The process keeps the PATH it started with (autostart, an update's relaunch),
/// which misses every CLI installed since — Codex and agy were never found.
fn registry_path() -> Vec<PathBuf> {
    let read = |key: HKEY, sub: PCWSTR| -> Option<String> {
        let mut buf = vec![0u16; 8192];
        for _ in 0..2 {
            let mut size = (buf.len() * 2) as u32;
            // RRF_RT_REG_SZ also takes REG_EXPAND_SZ, expanded (%USERPROFILE%…).
            let res = unsafe {
                RegGetValueW(
                    key,
                    sub,
                    w!("Path"),
                    RRF_RT_REG_SZ,
                    None,
                    Some(buf.as_mut_ptr().cast()),
                    Some(&mut size),
                )
            };
            if res.is_ok() {
                let len = (size as usize / 2).saturating_sub(1).min(buf.len());
                return Some(String::from_utf16_lossy(&buf[..len]));
            }
            buf = vec![0u16; (size as usize).div_ceil(2) + 1];
        }
        None
    };
    [
        read(HKEY_CURRENT_USER, w!("Environment")),
        read(
            HKEY_LOCAL_MACHINE,
            w!(r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment"),
        ),
    ]
    .into_iter()
    .flatten()
    .flat_map(|p| std::env::split_paths(&p).collect::<Vec<_>>())
    .filter(|d| d.is_absolute())
    .collect()
}

/// Our own `where`: walks %PATH% against %PATHEXT%, no shell involved.
/// Rust quotes arguments correctly for `.cmd`/`.bat` targets since 1.77, so
/// spawning `code.cmd` directly is safe.
pub fn find_on_path(stem: &str) -> Option<PathBuf> {
    let exts = std::env::var("PATHEXT").unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".into());
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|p| std::env::split_paths(&p).collect())
        .unwrap_or_default();
    dirs.extend(registry_path());
    for dir in dirs {
        for ext in exts.split(';').filter(|e| !e.is_empty()) {
            let candidate = dir.join(format!("{stem}{}", ext.to_lowercase()));
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

/// Where a CLI such as `codex` or `claude` may be, best first: %PATH% (the
/// .exe or npm's .cmd), then npm's global folder, the Volta / Bun / pnpm ones
/// and the native installers' %USERPROFILE%\.local\bin. Rust quotes arguments
/// safely for a `.cmd` (see find_on_path).
pub fn cli_candidates(name: &str) -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = find_on_path(name).into_iter().collect();
    let var = |k: &str| {
        std::env::var_os(k)
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
    };
    if let Some(appdata) = var("APPDATA") {
        out.push(appdata.join("npm").join(format!("{name}.cmd")));
    }
    if let Some(local) = var("LOCALAPPDATA") {
        out.push(local.join("agy").join("bin").join(format!("{name}.exe")));
        out.push(local.join("Volta").join("bin").join(format!("{name}.exe")));
        out.push(local.join("pnpm").join(format!("{name}.cmd")));
    }
    if let Some(home) = var("USERPROFILE") {
        out.push(home.join(".bun").join("bin").join(format!("{name}.exe")));
        out.push(home.join(".local").join("bin").join(format!("{name}.exe")));
    }
    out.retain(|p| p.is_file());
    out
}

// ── Who we are ────────────────────────────────────────────────────────────────
//
// Named pipes share one machine-wide namespace, so the SID in the name is what
// keeps two accounts on the same machine from ever meeting on `coucou-*`.
// coucou-hook computes the same string (hook/src/win.rs) and additionally checks
// that the process serving the pipe really is us.

/// The SID of the account this process runs as, as `S-1-5-21-…`.
pub fn current_user_sid() -> Option<String> {
    unsafe { process_user_sid(GetCurrentProcess()) }
}

unsafe fn process_user_sid(process: HANDLE) -> Option<String> {
    let mut token = HANDLE::default();
    OpenProcessToken(process, TOKEN_QUERY, &mut token).ok()?;

    // First call sizes the buffer, second fills it.
    let mut needed = 0u32;
    let _ = GetTokenInformation(token, TokenUser, None, 0, &mut needed);
    if needed == 0 {
        let _ = CloseHandle(token);
        return None;
    }
    let mut buf = vec![0u64; (needed as usize).div_ceil(std::mem::size_of::<u64>())];
    let ok = GetTokenInformation(
        token,
        TokenUser,
        Some(buf.as_mut_ptr().cast()),
        needed,
        &mut needed,
    )
    .is_ok();
    let _ = CloseHandle(token);
    if !ok {
        return None;
    }

    let user = &*(buf.as_ptr().cast::<TOKEN_USER>());
    let mut text = PWSTR::null();
    ConvertSidToStringSidW(user.User.Sid, &mut text).ok()?;
    let sid = text.to_string().ok();
    let _ = LocalFree(Some(HLOCAL(text.0 as *mut _)));
    sid
}

// The display name only feeds Mochi's greeting (identity.rs). The calls are
// declared here by hand, with their documented C signatures, so they need no
// extra `windows` crate features.
#[link(name = "secur32")]
extern "system" {
    fn GetUserNameExW(name_format: i32, name_buffer: *mut u16, size: *mut u32) -> u8;
}

#[link(name = "netapi32")]
extern "system" {
    fn NetUserGetInfo(
        server: *const u16,
        user: *const u16,
        level: u32,
        buffer: *mut *mut u8,
    ) -> u32;
    fn NetApiBufferFree(buffer: *mut core::ffi::c_void) -> u32;
}

/// EXTENDED_NAME_FORMAT::NameDisplay.
const NAME_DISPLAY: i32 = 3;

/// The account's display name ("Louis Raille"): the directory's for a domain
/// or Entra account, else the local account's "Full name", else nothing.
pub fn user_full_name() -> Option<String> {
    directory_display_name()
        .or_else(local_full_name)
        .filter(|n| !n.trim().is_empty())
}

fn directory_display_name() -> Option<String> {
    let mut buf = [0u16; 256];
    let mut size = buf.len() as u32;
    // On success `size` is the length copied, without the terminating null.
    let ok = unsafe { GetUserNameExW(NAME_DISPLAY, buf.as_mut_ptr(), &mut size) } != 0;
    if !ok || size as usize > buf.len() {
        return None;
    }
    String::from_utf16(&buf[..size as usize]).ok()
}

fn local_full_name() -> Option<String> {
    let user = std::env::var("USERNAME").ok().filter(|u| !u.is_empty())?;
    let wide: Vec<u16> = user.encode_utf16().chain(std::iter::once(0)).collect();
    let mut info: *mut u8 = std::ptr::null_mut();
    // Level 10 is USER_INFO_10 { name, comment, usr_comment, full_name }, four
    // wide-string pointers; any user may read it about themselves.
    let status = unsafe { NetUserGetInfo(std::ptr::null(), wide.as_ptr(), 10, &mut info) };
    if status != 0 || info.is_null() {
        return None;
    }
    unsafe {
        let full = *(info as *const *const u16).add(3);
        let text = if full.is_null() {
            None
        } else {
            let mut len = 0usize;
            while len < 256 && *full.add(len) != 0 {
                len += 1;
            }
            String::from_utf16(std::slice::from_raw_parts(full, len)).ok()
        };
        NetApiBufferFree(info.cast());
        text
    }
}

// ── Cursor ────────────────────────────────────────────────────────────────────

/// The 60 Hz poll reads the cursor and flips click-through from it.
pub const CURSOR_POLL: bool = true;

/// Cursor position in physical screen pixels.
pub fn cursor_physical() -> Option<(f64, f64)> {
    let mut p = POINT::default();
    unsafe { GetCursorPos(&mut p).ok()? };
    Some((p.x as f64, p.y as f64))
}

/// True while the left mouse button is held — the only signal we get that a
/// drag might be in flight before it reaches the window.
pub fn left_button_down() -> bool {
    unsafe { (GetAsyncKeyState(VK_LBUTTON.0 as i32) as u16 & 0x8000) != 0 }
}

// ── Island window ─────────────────────────────────────────────────────────────

fn hwnd_of(win: &WebviewWindow) -> Option<HWND> {
    let raw = win.hwnd().ok()?.0 as isize;
    if raw == 0 {
        return None;
    }
    Some(HWND(raw as *mut _))
}

/// Keeps the settings window from showing the "no drop" cursor.
///
/// wry installs its drop target by walking the webview's child windows **once**,
/// when the webview is created. WebView2 creates `Chrome_RenderWidgetHostHWND`
/// later and registers its own target on it; being the innermost window, that one
/// wins, and since the page has no HTML5 drop handler it refuses everything.
/// Revoking it makes OLE fall through to wry's target. The island is the other
/// way round: it takes drops through WebView2's own target (see webview_drop.rs),
/// so its windows are left alone.
///
/// Cheap and idempotent, so it is simply re-run whenever a drag might be starting.
pub fn unblock_webview_drops(app: &AppHandle) {
    let Some(win) = app.get_webview_window("settings") else {
        return;
    };
    let Some(hwnd) = hwnd_of(&win) else { return };
    unsafe {
        let _ = EnumChildWindows(Some(hwnd), Some(revoke_render_widget), LPARAM(0));
    }
}

unsafe extern "system" fn revoke_render_widget(hwnd: HWND, _: LPARAM) -> BOOL {
    let mut name = [0u16; 64];
    let len = unsafe { GetClassNameW(hwnd, &mut name) };
    if len > 0 {
        let class = String::from_utf16_lossy(&name[..len as usize]);
        if class == "Chrome_RenderWidgetHostHWND" {
            let _ = unsafe { RevokeDragDrop(hwnd) };
        }
    }
    true.into()
}

/// Window labels that are currently allowed to activate (e.g. when typing in
/// an island text input via `focus_window(true)`).
static ACTIVATING_WINDOWS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();

fn activating_windows() -> &'static Mutex<HashSet<String>> {
    ACTIVATING_WINDOWS.get_or_init(|| Mutex::new(HashSet::new()))
}

fn set_window_activating_state(label: &str, activating: bool) {
    let mut set = activating_windows()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if activating {
        set.insert(label.to_string());
    } else {
        set.remove(label);
    }
}

fn is_window_activating(label: &str) -> bool {
    activating_windows()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .contains(label)
}

/// WS_EX_NOACTIVATE keeps clicks from stealing focus; WS_EX_TOOLWINDOW keeps the
/// island out of Alt-Tab.
pub fn make_non_activating(win: &WebviewWindow) {
    set_window_activating_state(win.label(), false);
    let Some(hwnd) = hwnd_of(win) else { return };
    unsafe {
        let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        let want = overlay_ex_style(ex, false);
        SetWindowLongPtrW(hwnd, GWL_EXSTYLE, want);
    }
}

/// Temporarily allow activation so a text field inside the island can be typed in.
pub fn set_activating(win: &WebviewWindow, activating: bool) {
    set_window_activating_state(win.label(), activating);
    let Some(hwnd) = hwnd_of(win) else { return };
    unsafe {
        let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        let want = overlay_ex_style(ex, activating);
        SetWindowLongPtrW(hwnd, GWL_EXSTYLE, want);
    }
}

/// The native HWND of a Tauri window, as an opaque u64 matching `flow::os::foreground_window`.
pub fn window_hwnd(win: &WebviewWindow) -> Option<u64> {
    hwnd_of(win).map(|h| h.0 as usize as u64)
}

/// Restores foreground focus to a previously captured HWND.
pub fn focus_hwnd(raw: u64) -> bool {
    bring_forward(raw as isize)
}

/// An overlay, not an app: a tool window without WS_EX_APPWINDOW, so no taskbar
/// (Windows' own, or a replacement like Bloom) and no Alt+Tab lists it.
fn overlay_bits(ex: isize) -> isize {
    (ex | WS_EX_TOOLWINDOW.0 as isize) & !(WS_EX_APPWINDOW.0 as isize)
}

/// Overlay extended style: always keeps `WS_EX_TOOLWINDOW` (without `WS_EX_APPWINDOW`),
/// and preserves `WS_EX_NOACTIVATE` unless the window was explicitly marked activating.
fn overlay_ex_style(ex: isize, activating: bool) -> isize {
    let styled = if activating {
        ex & !(WS_EX_NOACTIVATE.0 as isize)
    } else {
        ex | WS_EX_NOACTIVATE.0 as isize
    };
    overlay_bits(styled)
}

/// Click-through on or off. The windowing layer rebuilds the extended style
/// from its own flags when it does this, dropping `WS_EX_TOOLWINDOW` and
/// `WS_EX_NOACTIVATE`, so both the toggle and the style restore run together on
/// the UI thread in one closure.
pub fn set_click_through(win: &WebviewWindow, ignore: bool) {
    let w = win.clone();
    let _ = win.run_on_main_thread(move || {
        let _ = w.set_ignore_cursor_events(ignore);
        let Some(hwnd) = hwnd_of(&w) else { return };
        let activating = is_window_activating(w.label());
        unsafe {
            let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
            let want = overlay_ex_style(ex, activating);
            if want != ex {
                SetWindowLongPtrW(hwnd, GWL_EXSTYLE, want);
            }
        }
    });
}

/// Click-through here is the poll's WS_EX_TRANSPARENT toggle, not a region.
pub fn set_input_region(_win: &WebviewWindow, _rect: Option<(f64, f64, f64, f64)>) {}

/// The cursor poll already parks itself with the island (island.rs): nothing to do.
pub fn set_pointer_watch(_active: bool) {}

/// `set_position` already places a Win32 window on the right display.
pub fn pin_to_monitor(_win: &WebviewWindow, _x: i32, _y: i32) {}

// ── Session windows ("Open terminal") ─────────────────────────────────────────
//
// See session_window.rs: the relay's ancestors lead to the terminal or editor
// window a Claude Code session runs in.

/// The process on the other end of a relay connection.
pub fn pipe_client_pid(handle: RawHandle) -> Option<u32> {
    let mut pid = 0u32;
    unsafe { GetNamedPipeClientProcessId(HANDLE(handle), &mut pid).ok()? };
    (pid != 0).then_some(pid)
}

/// True when the named pipe client belongs to the same user SID as this process.
pub fn pipe_client_is_same_user(handle: RawHandle) -> bool {
    let Some(mine) = current_user_sid() else {
        return false;
    };
    let Some(pid) = pipe_client_pid(handle) else {
        return false;
    };
    unsafe {
        let Ok(process) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else {
            return false;
        };
        let theirs = process_user_sid(process);
        let _ = CloseHandle(process);
        theirs.as_deref() == Some(mine.as_str())
    }
}

/// Creates a named pipe instance with an explicit owner-restricted DACL
/// (`SYSTEM`, `Administrators`, and the current user SID — no `Everyone`).
pub fn create_private_pipe(
    name: &str,
    first_instance: bool,
) -> std::io::Result<tokio::net::windows::named_pipe::NamedPipeServer> {
    let Some(sid) = current_user_sid() else {
        return Err(std::io::Error::new(
            std::io::ErrorKind::PermissionDenied,
            "cannot resolve current user SID",
        ));
    };
    let sddl = HSTRING::from(format!("D:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;GA;;;{sid})"));
    let mut sd = PSECURITY_DESCRIPTOR::default();
    unsafe {
        ConvertStringSecurityDescriptorToSecurityDescriptorW(
            PCWSTR(sddl.as_ptr()),
            SDDL_REVISION_1,
            &mut sd,
            None,
        )
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::PermissionDenied, e.to_string()))?;
    }
    let mut sa = SECURITY_ATTRIBUTES {
        nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: sd.0,
        bInheritHandle: BOOL(0),
    };
    let mut opts = tokio::net::windows::named_pipe::ServerOptions::new();
    opts.first_pipe_instance(first_instance);
    let res = unsafe { opts.create_with_security_attributes_raw(name, (&raw mut sa).cast()) };
    unsafe {
        let _ = LocalFree(Some(HLOCAL(sd.0)));
    }
    res
}

/// Whether a program runs (by its executable's name, any case): the Mail pill asks for
/// OUTLOOK.EXE before it starts PowerShell, so a closed Outlook costs nothing.
pub fn process_running(exe: &str) -> bool {
    process_table()
        .values()
        .any(|p| p.exe.eq_ignore_ascii_case(exe))
}

struct SnapshotGuard(HANDLE);

impl Drop for SnapshotGuard {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseHandle(self.0);
        }
    }
}

/// Decode a UTF-16 buffer up to its first NUL terminator (or the full slice if none).
pub(crate) fn decode_utf16_nul(buf: &[u16]) -> String {
    let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    String::from_utf16_lossy(&buf[..len])
}

/// Walk every running process via a ToolHelp snapshot, yielding `(pid, parent_pid, exe_utf16)`.
pub(crate) fn for_each_process(mut visit: impl FnMut(u32, u32, &[u16])) {
    let Ok(snapshot) = (unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) }) else {
        return;
    };
    let _guard = SnapshotGuard(snapshot);
    let mut entry = PROCESSENTRY32W {
        dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };
    let mut more = unsafe { Process32FirstW(snapshot, &mut entry) }.is_ok();
    while more {
        let len = entry
            .szExeFile
            .iter()
            .position(|&c| c == 0)
            .unwrap_or(entry.szExeFile.len());
        visit(
            entry.th32ProcessID,
            entry.th32ParentProcessID,
            &entry.szExeFile[..len],
        );
        more = unsafe { Process32NextW(snapshot, &mut entry) }.is_ok();
    }
}

/// Every process, by ID: its parent and its executable's name.
fn process_table() -> HashMap<u32, Proc> {
    let mut out = HashMap::new();
    for_each_process(|pid, parent, exe| {
        out.insert(
            pid,
            Proc {
                parent,
                exe: decode_utf16_nul(exe),
            },
        );
    });
    out
}

/// The ancestors of a process, nearest first, below the desktop shell.
pub fn process_ancestors(pid: u32) -> Vec<u32> {
    session_window::ancestors(&process_table(), pid)
}

/// Visible top-level windows that are nobody's dialog and have a title:
/// (handle, process ID, title).
pub(crate) fn top_windows() -> Vec<(isize, u32, String)> {
    unsafe extern "system" fn collect(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let list = unsafe { &mut *(lparam.0 as *mut Vec<(isize, u32, String)>) };
        unsafe {
            if !IsWindowVisible(hwnd).as_bool() || GetWindow(hwnd, GW_OWNER).is_ok() {
                return true.into();
            }
            let mut pid = 0u32;
            GetWindowThreadProcessId(hwnd, Some(&mut pid as *mut u32));
            let mut text = [0u16; 512];
            let len = GetWindowTextW(hwnd, &mut text);
            if len > 0 {
                list.push((
                    hwnd.0 as isize,
                    pid,
                    String::from_utf16_lossy(&text[..len as usize]),
                ));
            }
        }
        true.into()
    }
    let mut list: Vec<(isize, u32, String)> = Vec::new();
    unsafe {
        let _ = EnumWindows(Some(collect), LPARAM(&mut list as *mut _ as isize));
    }
    list
}

/// The first of `pids` that owns a window.
pub fn first_with_window(pids: &[u32]) -> Option<u32> {
    let windows = top_windows();
    pids.iter()
        .copied()
        .find(|pid| windows.iter().any(|(_, owner, _)| owner == pid))
}

/// What a session remembers: the ancestor that owns a window, or nothing.
pub fn window_owners(ancestors: &[u32]) -> Vec<u32> {
    first_with_window(ancestors).into_iter().collect()
}

fn bring_forward(raw: isize) -> bool {
    let hwnd = HWND(raw as *mut _);
    unsafe {
        if !IsWindow(Some(hwnd)).as_bool() {
            return false;
        }
        if IsIconic(hwnd).as_bool() {
            let _ = ShowWindow(hwnd, SW_RESTORE);
        } else {
            let _ = ShowWindow(hwnd, SW_SHOW);
        }

        // The island window has WS_EX_NOACTIVATE, so clicks on it do not make Coucou
        // the active foreground window. Windows blocks SetForegroundWindow unless the
        // calling thread is attached to the foreground thread or owns foreground rights.
        let fg_hwnd = GetForegroundWindow();
        if fg_hwnd == hwnd {
            return true;
        }

        let cur_thread = GetCurrentThreadId();
        let fg_thread = if fg_hwnd.0.is_null() {
            0
        } else {
            GetWindowThreadProcessId(fg_hwnd, None)
        };
        let target_thread = GetWindowThreadProcessId(hwnd, None);

        let attached_fg = if fg_thread != 0 && fg_thread != cur_thread {
            AttachThreadInput(cur_thread, fg_thread, true).as_bool()
        } else {
            false
        };

        let attached_target =
            if target_thread != 0 && target_thread != cur_thread && target_thread != fg_thread {
                AttachThreadInput(cur_thread, target_thread, true).as_bool()
            } else {
                false
            };

        let _ = BringWindowToTop(hwnd);
        let ok = SetForegroundWindow(hwnd).as_bool();

        if attached_target {
            let _ = AttachThreadInput(cur_thread, target_thread, false);
        }
        if attached_fg {
            let _ = AttachThreadInput(cur_thread, fg_thread, false);
        }

        ok || GetForegroundWindow() == hwnd
    }
}

/// Brings `pid`'s window forward — the one titled after `folder` if there are several.
pub fn focus_process_window(pid: u32, folder: &str) -> bool {
    let candidates: Vec<(isize, String)> = top_windows()
        .into_iter()
        .filter(|(_, owner, _)| *owner == pid)
        .map(|(hwnd, _, title)| (hwnd, title))
        .collect();
    session_window::pick_window(&candidates, folder).is_some_and(|hwnd| bring_forward(*hwnd))
}

/// Brings forward the window a session remembered (`window_owners`).
pub fn focus_session_window(owners: &[u32], folder: &str) -> bool {
    focus_session_window_hinted(owners, folder, None)
}

/// The same, and in Windows Terminal the tab of the session: found by the
/// conversation's title when the terminal shows it, else by the folder.
pub fn focus_session_window_hinted(owners: &[u32], folder: &str, title: Option<&str>) -> bool {
    let Some(pid) = owners.first().copied() else {
        return false;
    };
    let windows = top_windows();
    if process_table()
        .get(&pid)
        .is_some_and(|proc| proc.exe.eq_ignore_ascii_case("WindowsTerminal.exe"))
    {
        let terminal_windows: Vec<isize> = windows
            .iter()
            .filter(|(_, owner, _)| *owner == pid)
            .map(|(hwnd, _, _)| *hwnd)
            .collect();
        if focus_terminal_tab(&terminal_windows, &[title.unwrap_or_default(), folder]) {
            return true;
        }
    }
    focus_process_window(pid, folder)
}

/// File drops may target a Windows Terminal session only after a unique tab was selected.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DropSessionFocus {
    NotWindowsTerminal,
    ExactTab,
    WindowOnly,
}

impl DropSessionFocus {
    pub fn safe_to_paste(self) -> bool {
        matches!(self, Self::ExactTab)
    }
}

pub fn focus_session_window_for_drop(
    owners: &[u32],
    folder: &str,
    title: Option<&str>,
) -> DropSessionFocus {
    let Some(pid) = owners.first().copied() else {
        return DropSessionFocus::NotWindowsTerminal;
    };
    if !process_table()
        .get(&pid)
        .is_some_and(|proc| proc.exe.eq_ignore_ascii_case("WindowsTerminal.exe"))
    {
        return DropSessionFocus::NotWindowsTerminal;
    }
    let windows = top_windows();
    let terminal_windows: Vec<isize> = windows
        .iter()
        .filter(|(_, owner, _)| *owner == pid)
        .map(|(hwnd, _, _)| *hwnd)
        .collect();
    if focus_terminal_tab(&terminal_windows, &[title.unwrap_or_default(), folder]) {
        return DropSessionFocus::ExactTab;
    }
    let _ = focus_process_window(pid, folder);
    DropSessionFocus::WindowOnly
}

/// Select a uniquely named Windows Terminal tab (by the first hint that names one
/// tab and one only); ambiguity keeps the old window-only fallback.
fn focus_terminal_tab(windows: &[isize], hints: &[&str]) -> bool {
    use windows::core::Interface;
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
        COINIT_MULTITHREADED,
    };
    use windows::Win32::System::Variant::VARIANT;
    use windows::Win32::UI::Accessibility::{
        CUIAutomation, IUIAutomation, IUIAutomationSelectionItemPattern, TreeScope_Descendants,
        UIA_ControlTypePropertyId, UIA_NamePropertyId, UIA_SelectionItemPatternId,
        UIA_TabItemControlTypeId,
    };

    if hints.iter().all(|h| h.trim().is_empty()) || windows.is_empty() {
        return false;
    }
    let initialized = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
    if initialized.is_err() && initialized != RPC_E_CHANGED_MODE {
        return false;
    }
    let selected = unsafe {
        (|| {
            let uia: IUIAutomation =
                CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).ok()?;
            let tab_type = VARIANT::from(UIA_TabItemControlTypeId.0);
            let is_tab = uia
                .CreatePropertyCondition(UIA_ControlTypePropertyId, &tab_type)
                .ok()?;
            let mut tabs = Vec::new();
            for raw in windows {
                let hwnd = HWND(*raw as *mut _);
                let root = uia.ElementFromHandle(hwnd).ok()?;
                let items = root.FindAll(TreeScope_Descendants, &is_tab).ok()?;
                let count = items.Length().ok()?;
                for index in 0..count {
                    let item = items.GetElement(index).ok()?;
                    let name = item
                        .GetCurrentPropertyValue(UIA_NamePropertyId)
                        .ok()?
                        .to_string();
                    tabs.push(((*raw, index), name, item));
                }
            }
            let choices: Vec<((isize, i32), String)> = tabs
                .iter()
                .map(|((hwnd, index), name, _)| ((*hwnd, *index), name.clone()))
                .collect();
            let &(raw, index) = session_window::pick_tab_by_hints(&choices, hints)?;
            let (_, _, item) = tabs
                .iter()
                .find(|((candidate, n), _, _)| *candidate == raw && *n == index)?;
            if !bring_forward(raw) {
                return Some(false);
            }
            let pattern = item.GetCurrentPattern(UIA_SelectionItemPatternId).ok()?;
            let pattern: IUIAutomationSelectionItemPattern = pattern.cast().ok()?;
            pattern.Select().ok()?;
            Some(true)
        })()
    };
    if initialized.is_ok() {
        unsafe { CoUninitialize() };
    }
    selected.unwrap_or(false)
}

/// Traz à frente a janela visível de um aplicativo pelo nome do executável.
pub fn focus_app(exe: &str) -> bool {
    let pids: Vec<u32> = process_table()
        .into_iter()
        .filter(|(_, p)| p.exe.eq_ignore_ascii_case(exe))
        .map(|(pid, _)| pid)
        .collect();
    if pids.is_empty() {
        return false;
    }
    top_windows()
        .into_iter()
        .find(|(_, owner, _)| pids.contains(owner))
        .is_some_and(|(hwnd, _, _)| bring_forward(hwnd))
}

/// Minimiza a janela do aplicativo sem tirar o foco de quem está usando. `false` se ele ainda não tem janela.
pub fn minimize_app(exe: &str) -> bool {
    let pids: Vec<u32> = process_table()
        .into_iter()
        .filter(|(_, p)| p.exe.eq_ignore_ascii_case(exe))
        .map(|(pid, _)| pid)
        .collect();
    let Some((raw, _, _)) = top_windows()
        .into_iter()
        .find(|(_, owner, _)| pids.contains(owner))
    else {
        return false;
    };
    let hwnd = HWND(raw as *mut _);
    unsafe {
        let _ = ShowWindow(hwnd, SW_SHOWMINNOACTIVE);
        IsIconic(hwnd).as_bool()
    }
}

/// Traz à frente a janela cujo título contém `needle` (ignorando janelas do próprio processo).
pub fn focus_window_title(needle: &str) -> bool {
    let needle_low = needle.to_ascii_lowercase();
    let self_pid = std::process::id();
    top_windows()
        .into_iter()
        .find(|(_, owner, title)| {
            *owner != self_pid && title.to_ascii_lowercase().contains(&needle_low)
        })
        .is_some_and(|(hwnd, _, _)| bring_forward(hwnd))
}

fn valid_dir(path: Option<&str>) -> Option<&std::path::Path> {
    let raw = path.map(str::trim).filter(|s| !s.is_empty())?;
    let p = std::path::Path::new(raw);
    (p.is_absolute() && p.is_dir()).then_some(p)
}

pub(crate) fn shell_open_uri(uri: PCWSTR) -> bool {
    unsafe {
        let initialized = CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
        if initialized.is_err() && initialized != RPC_E_CHANGED_MODE {
            return false;
        }
        let mut info = SHELLEXECUTEINFOW {
            cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
            fMask: SEE_MASK_FLAG_NO_UI | SEE_MASK_NOASYNC,
            lpVerb: w!("open"),
            lpFile: uri,
            nShow: SW_SHOWNORMAL.0,
            ..Default::default()
        };
        let opened = ShellExecuteExW(&mut info).is_ok();
        if initialized.is_ok() {
            CoUninitialize();
        }
        opened
    }
}

/// The Claude desktop app: brought forward when it runs (Claude Code's own
/// `claude.exe` has no window of its own, so it is never the one picked),
/// started from the Squirrel path or its registered MSIX protocol otherwise.
pub fn open_claude_desktop() -> bool {
    open_claude_with(
        || focus_app("claude.exe") || focus_window_title("Claude"),
        || {
            std::env::var_os("LOCALAPPDATA").is_some_and(|base| {
                let exe = PathBuf::from(base)
                    .join("AnthropicClaude")
                    .join("claude.exe");
                exe.is_file() && Command::new(exe).spawn().is_ok()
            })
        },
        activate_claude_protocol,
    )
}

/// Foca ou abre o Antigravity (janela em execução, `Antigravity.exe` ou comando `agy`).
pub fn open_antigravity(path: Option<&str>) -> bool {
    if focus_app("Antigravity.exe") || focus_window_title("Antigravity") {
        return true;
    }
    let dir = valid_dir(path);
    if let Some(base) = std::env::var_os("LOCALAPPDATA") {
        let exe = PathBuf::from(base)
            .join("Programs")
            .join("Antigravity")
            .join("Antigravity.exe");
        if exe.is_file() {
            let mut cmd = Command::new(exe);
            if let Some(d) = dir {
                cmd.arg(d);
            }
            if no_console(&mut cmd).spawn().is_ok() {
                return true;
            }
        }
    }
    if let Some(agy) = find_on_path("agy") {
        let mut cmd = Command::new(agy);
        if let Some(d) = dir {
            cmd.arg(d);
        }
        if no_console(&mut cmd).spawn().is_ok() {
            return true;
        }
    }
    false
}

/// Foca ou abre o Codex (app desktop, terminal com Codex ou VS Code/Windows Terminal).
pub fn open_codex(path: Option<&str>) -> bool {
    if focus_app("Codex.exe") || focus_window_title("Codex") {
        return true;
    }
    let dir = valid_dir(path);
    if let (Some(wt), Some(codex)) = (
        windows_terminal(),
        cli_candidates("codex").into_iter().next(),
    ) {
        let mut cmd = Command::new(wt);
        if let Some(d) = dir {
            cmd.arg("-d").arg(d);
        }
        cmd.arg(codex);
        if no_console(&mut cmd).spawn().is_ok() {
            return true;
        }
    }
    focus_app("WindowsTerminal.exe") || focus_app("Code.exe")
}

/// Foca ou abre o ambiente de Claude Code (VS Code, Cursor, Windows Terminal ou sessão).
pub fn open_claude_code(path: Option<&str>) -> bool {
    if focus_app("Code.exe") || focus_app("Cursor.exe") || focus_app("WindowsTerminal.exe") {
        return true;
    }
    let dir = valid_dir(path);
    if let Some(code) = find_on_path("code") {
        let mut cmd = Command::new(code);
        if let Some(d) = dir {
            cmd.arg(d);
        }
        if no_console(&mut cmd).spawn().is_ok() {
            return true;
        }
    }
    if let (Some(wt), Some(claude)) = (
        windows_terminal(),
        cli_candidates("claude").into_iter().next(),
    ) {
        let mut cmd = Command::new(wt);
        if let Some(d) = dir {
            cmd.arg("-d").arg(d);
        }
        cmd.arg(claude);
        if no_console(&mut cmd).spawn().is_ok() {
            return true;
        }
    }
    false
}

/// Traz à frente ou abre o Outlook no Windows.
pub fn open_outlook_app() -> bool {
    if focus_app("olk.exe") || focus_app("OUTLOOK.EXE") {
        return true;
    }
    if let Some(outlook) = find_on_path("outlook") {
        if no_console(&mut Command::new(outlook)).spawn().is_ok() {
            return true;
        }
    }
    shell_open_uri(w!("ms-outlook:"))
}

fn open_claude_with(
    focus: impl FnOnce() -> bool,
    squirrel: impl FnOnce() -> bool,
    protocol: impl FnOnce() -> bool,
) -> bool {
    focus() || squirrel() || protocol()
}

/// The MSIX manifest registers `claude`; let Windows resolve its current install.
fn activate_claude_protocol() -> bool {
    shell_open_uri(w!("claude://"))
}

// ── New Claude Code session (launch.rs) ───────────────────────────────────────

/// Windows Terminal's `wt.exe`, when it is installed: on %PATH%, or as the
/// app execution alias the Store package puts in WindowsApps (a reparse point,
/// so it is looked at without being followed).
pub fn windows_terminal() -> Option<PathBuf> {
    find_on_path("wt").or_else(|| {
        let alias = PathBuf::from(std::env::var_os("LOCALAPPDATA")?)
            .join("Microsoft")
            .join("WindowsApps")
            .join("wt.exe");
        std::fs::symlink_metadata(&alias).is_ok().then_some(alias)
    })
}

/// "Choose a folder…": the system's folder picker (IFileOpenDialog with
/// FOS_PICKFOLDERS), over the island, `start` open in it. Runs on a thread of
/// its own, in a single-threaded apartment as the Shell's dialogs want.
pub fn pick_folder(app: &AppHandle, start: Option<&str>, title: &str) -> Option<String> {
    use ::windows::Win32::System::Com::{CoCreateInstance, CoTaskMemFree, CLSCTX_INPROC_SERVER};
    use ::windows::Win32::UI::Shell::{
        FileOpenDialog, IFileOpenDialog, IShellItem, SHCreateItemFromParsingName,
        FOS_FORCEFILESYSTEM, FOS_PICKFOLDERS, SIGDN_FILESYSPATH,
    };

    let owner = app
        .get_webview_window(crate::island::WINDOW_LABEL)
        .and_then(|w| hwnd_of(&w))
        .map(|h| h.0 as isize);
    let start = start.map(HSTRING::from);
    let title = HSTRING::from(title);
    std::thread::spawn(move || unsafe {
        let initialized = CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
        if initialized.is_err() && initialized != RPC_E_CHANGED_MODE {
            return None;
        }
        let picked = (|| -> Option<String> {
            let dialog: IFileOpenDialog =
                CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER).ok()?;
            let options = dialog.GetOptions().ok()?;
            dialog
                .SetOptions(options | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM)
                .ok()?;
            let _ = dialog.SetTitle(&title);
            if let Some(start) = &start {
                if let Ok(folder) = SHCreateItemFromParsingName::<_, _, IShellItem>(start, None) {
                    let _ = dialog.SetFolder(&folder);
                }
            }
            // Cancelled: an error, and nothing picked.
            dialog.Show(owner.map(|raw| HWND(raw as *mut _))).ok()?;
            let item = dialog.GetResult().ok()?;
            let name = item.GetDisplayName(SIGDN_FILESYSPATH).ok()?;
            let path = name.to_string().ok();
            CoTaskMemFree(Some(name.0 as *const _));
            path
        })();
        if initialized.is_ok() {
            CoUninitialize();
        }
        picked
    })
    .join()
    .ok()
    .flatten()
}

/// "Choose a file…" for a `.json` file: the system's file picker, `start` open in it. Same thread
/// and apartment arrangement as `pick_folder`; None when cancelled.
pub fn pick_json_file(app: &AppHandle, start: Option<&str>, title: &str) -> Option<String> {
    use ::windows::Win32::System::Com::{CoCreateInstance, CoTaskMemFree, CLSCTX_INPROC_SERVER};
    use ::windows::Win32::UI::Shell::Common::COMDLG_FILTERSPEC;
    use ::windows::Win32::UI::Shell::{
        FileOpenDialog, IFileOpenDialog, IShellItem, SHCreateItemFromParsingName,
        FOS_FORCEFILESYSTEM, SIGDN_FILESYSPATH,
    };

    let owner = app
        .get_webview_window(crate::island::WINDOW_LABEL)
        .and_then(|w| hwnd_of(&w))
        .map(|h| h.0 as isize);
    let start = start.map(HSTRING::from);
    let title = HSTRING::from(title);
    std::thread::spawn(move || unsafe {
        let initialized = CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
        if initialized.is_err() && initialized != RPC_E_CHANGED_MODE {
            return None;
        }
        let picked = (|| -> Option<String> {
            let dialog: IFileOpenDialog =
                CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER).ok()?;
            let options = dialog.GetOptions().ok()?;
            dialog.SetOptions(options | FOS_FORCEFILESYSTEM).ok()?;
            let _ = dialog.SetTitle(&title);
            let filter = [COMDLG_FILTERSPEC {
                pszName: w!("JSON"),
                pszSpec: w!("*.json"),
            }];
            let _ = dialog.SetFileTypes(&filter);
            if let Some(start) = &start {
                if let Ok(folder) = SHCreateItemFromParsingName::<_, _, IShellItem>(start, None) {
                    let _ = dialog.SetFolder(&folder);
                }
            }
            dialog.Show(owner.map(|raw| HWND(raw as *mut _))).ok()?;
            let item = dialog.GetResult().ok()?;
            let name = item.GetDisplayName(SIGDN_FILESYSPATH).ok()?;
            let path = name.to_string().ok();
            CoTaskMemFree(Some(name.0 as *const _));
            path
        })();
        if initialized.is_ok() {
            CoUninitialize();
        }
        picked
    })
    .join()
    .ok()
    .flatten()
}

/// "Escolher o backup": o seletor do sistema para um `.zip`, sobre a janela do Hub. None se cancelar.
pub fn pick_zip_file(app: &AppHandle, title: &str) -> Option<String> {
    use ::windows::Win32::System::Com::{CoCreateInstance, CoTaskMemFree, CLSCTX_INPROC_SERVER};
    use ::windows::Win32::UI::Shell::Common::COMDLG_FILTERSPEC;
    use ::windows::Win32::UI::Shell::{
        FileOpenDialog, IFileOpenDialog, FOS_FORCEFILESYSTEM, SIGDN_FILESYSPATH,
    };

    let owner = app
        .get_webview_window(crate::HUB_LABEL)
        .and_then(|w| hwnd_of(&w))
        .map(|h| h.0 as isize);
    let title = HSTRING::from(title);
    std::thread::spawn(move || unsafe {
        let initialized = CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
        if initialized.is_err() && initialized != RPC_E_CHANGED_MODE {
            return None;
        }
        let picked = (|| -> Option<String> {
            let dialog: IFileOpenDialog =
                CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER).ok()?;
            let options = dialog.GetOptions().ok()?;
            dialog.SetOptions(options | FOS_FORCEFILESYSTEM).ok()?;
            let _ = dialog.SetTitle(&title);
            let filter = [COMDLG_FILTERSPEC {
                pszName: w!("Backup do Lumen (.zip)"),
                pszSpec: w!("*.zip"),
            }];
            let _ = dialog.SetFileTypes(&filter);
            dialog.Show(owner.map(|raw| HWND(raw as *mut _))).ok()?;
            let item = dialog.GetResult().ok()?;
            let name = item.GetDisplayName(SIGDN_FILESYSPATH).ok()?;
            let path = name.to_string().ok();
            CoTaskMemFree(Some(name.0 as *const _));
            path
        })();
        if initialized.is_ok() {
            CoUninitialize();
        }
        picked
    })
    .join()
    .ok()
    .flatten()
}

/// "Fazer backup": o seletor do sistema para salvar um `.zip` com `suggested` como nome, sobre a janela do
/// Hub. O sistema pergunta se quer sobrescrever um arquivo que já existe. None se cancelar.
pub fn save_zip_file(app: &AppHandle, suggested: &str, title: &str) -> Option<String> {
    use ::windows::Win32::System::Com::{CoCreateInstance, CoTaskMemFree, CLSCTX_INPROC_SERVER};
    use ::windows::Win32::UI::Shell::Common::COMDLG_FILTERSPEC;
    use ::windows::Win32::UI::Shell::{
        FileSaveDialog, IFileSaveDialog, FOS_FORCEFILESYSTEM, FOS_OVERWRITEPROMPT,
        SIGDN_FILESYSPATH,
    };

    let owner = app
        .get_webview_window(crate::HUB_LABEL)
        .and_then(|w| hwnd_of(&w))
        .map(|h| h.0 as isize);
    let title = HSTRING::from(title);
    let suggested = HSTRING::from(suggested);
    std::thread::spawn(move || unsafe {
        let initialized = CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
        if initialized.is_err() && initialized != RPC_E_CHANGED_MODE {
            return None;
        }
        let picked = (|| -> Option<String> {
            let dialog: IFileSaveDialog =
                CoCreateInstance(&FileSaveDialog, None, CLSCTX_INPROC_SERVER).ok()?;
            let options = dialog.GetOptions().ok()?;
            dialog
                .SetOptions(options | FOS_FORCEFILESYSTEM | FOS_OVERWRITEPROMPT)
                .ok()?;
            let _ = dialog.SetTitle(&title);
            let filter = [COMDLG_FILTERSPEC {
                pszName: w!("Backup do Lumen (.zip)"),
                pszSpec: w!("*.zip"),
            }];
            let _ = dialog.SetFileTypes(&filter);
            let _ = dialog.SetDefaultExtension(w!("zip"));
            let _ = dialog.SetFileName(&suggested);
            dialog.Show(owner.map(|raw| HWND(raw as *mut _))).ok()?;
            let item = dialog.GetResult().ok()?;
            let name = item.GetDisplayName(SIGDN_FILESYSPATH).ok()?;
            let path = name.to_string().ok();
            CoTaskMemFree(Some(name.0 as *const _));
            path
        })();
        if initialized.is_ok() {
            CoUninitialize();
        }
        picked
    })
    .join()
    .ok()
    .flatten()
}

/// Seletor nativo para importar CSV ou JSON nas telas de Dicionário, Trechos e Estilos.
pub fn pick_flow_asset_file(app: &AppHandle, title: &str) -> Option<String> {
    use ::windows::Win32::System::Com::{CoCreateInstance, CoTaskMemFree, CLSCTX_INPROC_SERVER};
    use ::windows::Win32::UI::Shell::Common::COMDLG_FILTERSPEC;
    use ::windows::Win32::UI::Shell::{
        FileOpenDialog, IFileOpenDialog, FOS_FORCEFILESYSTEM, SIGDN_FILESYSPATH,
    };

    let owner = app
        .get_webview_window(crate::HUB_LABEL)
        .and_then(|w| hwnd_of(&w))
        .map(|h| h.0 as isize);
    let title = HSTRING::from(title);
    std::thread::spawn(move || unsafe {
        let initialized = CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
        if initialized.is_err() && initialized != RPC_E_CHANGED_MODE {
            return None;
        }
        let picked = (|| -> Option<String> {
            let dialog: IFileOpenDialog =
                CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER).ok()?;
            let options = dialog.GetOptions().ok()?;
            dialog.SetOptions(options | FOS_FORCEFILESYSTEM).ok()?;
            let _ = dialog.SetTitle(&title);
            let filter = [
                COMDLG_FILTERSPEC {
                    pszName: w!("CSV ou JSON (*.csv;*.json)"),
                    pszSpec: w!("*.csv;*.json"),
                },
                COMDLG_FILTERSPEC {
                    pszName: w!("CSV (*.csv)"),
                    pszSpec: w!("*.csv"),
                },
                COMDLG_FILTERSPEC {
                    pszName: w!("JSON (*.json)"),
                    pszSpec: w!("*.json"),
                },
            ];
            let _ = dialog.SetFileTypes(&filter);
            dialog.Show(owner.map(|raw| HWND(raw as *mut _))).ok()?;
            let item = dialog.GetResult().ok()?;
            let name = item.GetDisplayName(SIGDN_FILESYSPATH).ok()?;
            let path = name.to_string().ok();
            CoTaskMemFree(Some(name.0 as *const _));
            path
        })();
        if initialized.is_ok() {
            CoUninitialize();
        }
        picked
    })
    .join()
    .ok()
    .flatten()
}

/// Seletor nativo para exportar Dicionário, Trechos ou Estilos em JSON ou CSV.
pub fn save_flow_asset_file(
    app: &AppHandle,
    suggested: &str,
    title: &str,
    prefer_csv: bool,
) -> Option<String> {
    use ::windows::Win32::System::Com::{CoCreateInstance, CoTaskMemFree, CLSCTX_INPROC_SERVER};
    use ::windows::Win32::UI::Shell::Common::COMDLG_FILTERSPEC;
    use ::windows::Win32::UI::Shell::{
        FileSaveDialog, IFileSaveDialog, FOS_FORCEFILESYSTEM, FOS_OVERWRITEPROMPT,
        SIGDN_FILESYSPATH,
    };

    let owner = app
        .get_webview_window(crate::HUB_LABEL)
        .and_then(|w| hwnd_of(&w))
        .map(|h| h.0 as isize);
    let title = HSTRING::from(title);
    let suggested = HSTRING::from(suggested);
    std::thread::spawn(move || unsafe {
        let initialized = CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
        if initialized.is_err() && initialized != RPC_E_CHANGED_MODE {
            return None;
        }
        let picked = (|| -> Option<String> {
            let dialog: IFileSaveDialog =
                CoCreateInstance(&FileSaveDialog, None, CLSCTX_INPROC_SERVER).ok()?;
            let options = dialog.GetOptions().ok()?;
            dialog
                .SetOptions(options | FOS_FORCEFILESYSTEM | FOS_OVERWRITEPROMPT)
                .ok()?;
            let _ = dialog.SetTitle(&title);
            let json_spec = COMDLG_FILTERSPEC {
                pszName: w!("JSON (*.json)"),
                pszSpec: w!("*.json"),
            };
            let csv_spec = COMDLG_FILTERSPEC {
                pszName: w!("CSV (*.csv)"),
                pszSpec: w!("*.csv"),
            };
            let filter = if prefer_csv {
                [csv_spec, json_spec]
            } else {
                [json_spec, csv_spec]
            };
            let _ = dialog.SetFileTypes(&filter);
            let _ = dialog.SetDefaultExtension(if prefer_csv { w!("csv") } else { w!("json") });
            let _ = dialog.SetFileName(&suggested);
            dialog.Show(owner.map(|raw| HWND(raw as *mut _))).ok()?;
            let item = dialog.GetResult().ok()?;
            let name = item.GetDisplayName(SIGDN_FILESYSPATH).ok()?;
            let path = name.to_string().ok();
            CoTaskMemFree(Some(name.0 as *const _));
            path
        })();
        if initialized.is_ok() {
            CoUninitialize();
        }
        picked
    })
    .join()
    .ok()
    .flatten()
}

#[cfg(test)]
mod path_tests {
    #[test]
    fn the_registry_path_is_read_expanded() {
        let dirs = super::registry_path();
        assert!(
            dirs.iter().any(|d| d
                .to_string_lossy()
                .to_ascii_lowercase()
                .ends_with(r"\system32")
                && d.is_dir()),
            "{dirs:?}"
        );
        assert!(
            dirs.iter().all(|d| !d.to_string_lossy().contains('%')),
            "{dirs:?}"
        );
    }
}

#[cfg(test)]
mod claude_launch_tests {
    use super::open_claude_with;
    use std::cell::RefCell;

    #[test]
    fn tries_launchers_in_order_and_stops_after_success() {
        for (focus, squirrel, protocol, expected, calls) in [
            (true, true, true, true, vec!["focus"]),
            (false, true, true, true, vec!["focus", "squirrel"]),
            (
                false,
                false,
                true,
                true,
                vec!["focus", "squirrel", "protocol"],
            ),
            (
                false,
                false,
                false,
                false,
                vec!["focus", "squirrel", "protocol"],
            ),
        ] {
            let seen = RefCell::new(Vec::new());
            let result = open_claude_with(
                || {
                    seen.borrow_mut().push("focus");
                    focus
                },
                || {
                    seen.borrow_mut().push("squirrel");
                    squirrel
                },
                || {
                    seen.borrow_mut().push("protocol");
                    protocol
                },
            );
            assert_eq!(result, expected);
            assert_eq!(seen.into_inner(), calls);
        }
    }
}

#[cfg(test)]
mod terminal_drop_tests {
    use super::DropSessionFocus;

    #[test]
    fn only_a_uniquely_selected_terminal_tab_is_a_drop_target() {
        assert!(DropSessionFocus::ExactTab.safe_to_paste());
        assert!(!DropSessionFocus::WindowOnly.safe_to_paste());
        assert!(!DropSessionFocus::NotWindowsTerminal.safe_to_paste());
    }
}

// ── Global shortcuts ──────────────────────────────────────────────────────────

/// RegisterHotKey works in every Windows session.
pub fn global_shortcuts_blocked() -> Option<&'static str> {
    None
}

/// The character Ctrl+Alt(+Shift)+`vk` types on one of the installed keyboard
/// layouts, if any. Windows reads Ctrl+Alt as AltGr, so registering such a
/// combination as a global shortcut would stop the user typing that character
/// (AltGr+E is € on most European layouts, AltGr+A is ą in Polish).
pub fn ctrl_alt_types(vk: u16, shift: bool) -> Option<String> {
    let mut layouts = [HKL::default(); 32];
    let count = unsafe { GetKeyboardLayoutList(Some(&mut layouts[..])) };
    let count = usize::try_from(count).unwrap_or(0).min(layouts.len());

    let mut state = [0u8; 256];
    state[VK_CONTROL.0 as usize] = 0x80;
    state[VK_MENU.0 as usize] = 0x80;
    if shift {
        state[VK_SHIFT.0 as usize] = 0x80;
    }
    for &layout in &layouts[..count] {
        let scan = unsafe { MapVirtualKeyExW(u32::from(vk), MAPVK_VK_TO_VSC, Some(layout)) };
        let mut buf = [0u16; 8];
        // Flag 0x4: leave the keyboard state alone, so a dead key met here
        // doesn't change what the user types next (Windows 10 1607 and later).
        let n = unsafe { ToUnicodeEx(u32::from(vk), scan, &state, &mut buf, 0x4, Some(layout)) };
        let typed = match n {
            // A dead key (´ ^ ¨…) is still something the user types with it.
            n if n < 0 => String::from_utf16_lossy(&buf[..1]),
            0 => continue,
            n => String::from_utf16_lossy(&buf[..(n as usize).min(buf.len())]),
        };
        if typed.chars().any(|c| !c.is_control()) {
            return Some(typed);
        }
    }
    None
}

// ── Desktop Mochi window ──────────────────────────────────────────────────────

/// Windows places a window wherever it is asked, and the cursor poll is there.
pub fn desktop_mode() -> super::DesktopMode {
    super::DesktopMode::Poll
}

/// Same window styles as the island: never takes focus, never in Alt-Tab (it
/// is created without a taskbar button).
#[allow(dead_code)]
pub fn prepare_desktop_window(win: &WebviewWindow, _mode: super::DesktopMode) -> bool {
    make_non_activating(win);
    true
}

/// The cursor poll toggles WS_EX_TRANSPARENT from the body hit test instead.
#[allow(dead_code)]
pub fn set_desktop_shape(_win: &WebviewWindow, _shape: super::MouseShape) {}

/// Layer-shell only (Linux).
#[allow(dead_code)]
pub fn set_layer_margins(_win: &WebviewWindow, _x: f64, _y: f64) {}

/// Layer-shell only (Linux).
#[allow(dead_code)]
pub fn set_layer_overlay(_win: &WebviewWindow, _on: bool) {}

/// Layer-shell only (Linux): the logical size of the display the island is on.
#[allow(dead_code)]
pub fn layer_display(_island: &WebviewWindow, _mochi: &WebviewWindow) -> Option<(f64, f64)> {
    None
}

// ── Flow dictation's pill ─────────────────────────────────────────────────────
// On Windows the pill is placed with set_position and a cursor poll decides
// click-through (flow/pill.rs), like the island.

pub fn prepare_pill_window(win: &WebviewWindow, _mode: super::DesktopMode) -> bool {
    make_non_activating(win);
    set_click_through(win, true);
    true
}

pub fn set_pill_edge(_win: &WebviewWindow, _edge: &str) {}

pub fn set_pill_input(_win: &WebviewWindow, _rects: Vec<(f64, f64, f64, f64)>) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ensure_private_dir_applies_protected_owner_dacl() {
        use ::windows::Win32::Security::Authorization::GetNamedSecurityInfoW;
        use ::windows::Win32::Security::{GetSecurityDescriptorControl, SE_DACL_PROTECTED};

        let dir = std::env::temp_dir().join(format!("coucou-acl-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        ensure_private_dir(&dir).unwrap();

        let path_wide = HSTRING::from(dir.as_os_str());
        let mut sd = PSECURITY_DESCRIPTOR::default();
        let err = unsafe {
            GetNamedSecurityInfoW(
                PCWSTR(path_wide.as_ptr()),
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION,
                None,
                None,
                None,
                None,
                &mut sd,
            )
        };
        assert_eq!(err.0, 0);
        let mut ctrl = 0u16;
        let mut rev = 0u32;
        unsafe {
            GetSecurityDescriptorControl(sd, &mut ctrl, &mut rev).unwrap();
            let _ = LocalFree(Some(HLOCAL(sd.0)));
        }
        assert_ne!(
            ctrl & SE_DACL_PROTECTED.0,
            0,
            "DACL inheritance should be disabled"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn private_pipe_authenticates_same_user_client() {
        use std::os::windows::io::AsRawHandle;

        let name = format!(r"\\.\pipe\coucou-sec-test-{}", std::process::id());
        let server = create_private_pipe(&name, true).unwrap();
        let client = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(&name)
            .unwrap();
        assert!(pipe_client_is_same_user(server.as_raw_handle()));
        drop(client);
        drop(server);
    }

    #[test]
    fn overlay_ex_style_preserves_noactivate_unless_activating() {
        let base = WS_EX_APPWINDOW.0 as isize;

        let non_activating = overlay_ex_style(base, false);
        assert_ne!(non_activating & WS_EX_TOOLWINDOW.0 as isize, 0);
        assert_ne!(non_activating & WS_EX_NOACTIVATE.0 as isize, 0);
        assert_eq!(non_activating & WS_EX_APPWINDOW.0 as isize, 0);

        let activating = overlay_ex_style(non_activating, true);
        assert_ne!(activating & WS_EX_TOOLWINDOW.0 as isize, 0);
        assert_eq!(activating & WS_EX_NOACTIVATE.0 as isize, 0);
        assert_eq!(activating & WS_EX_APPWINDOW.0 as isize, 0);
    }

    #[test]
    fn activation_state_is_tracked_per_window_label() {
        let label = format!("test-overlay-{}", std::process::id());
        assert!(!is_window_activating(&label));

        set_window_activating_state(&label, true);
        assert!(is_window_activating(&label));

        set_window_activating_state(&label, false);
        assert!(!is_window_activating(&label));
    }

    #[test]
    fn decode_utf16_nul_stops_at_first_nul() {
        let buf: Vec<u16> = "code.exe\0trailing.exe".encode_utf16().collect();
        assert_eq!(decode_utf16_nul(&buf), "code.exe");
    }

    #[test]
    fn decode_utf16_nul_decodes_full_buffer_without_nul() {
        let buf: Vec<u16> = "lumen.exe".encode_utf16().collect();
        assert_eq!(decode_utf16_nul(&buf), "lumen.exe");
    }

    #[test]
    fn decode_utf16_nul_handles_empty_and_leading_nul() {
        assert_eq!(decode_utf16_nul(&[]), "");
        assert_eq!(decode_utf16_nul(&[0, b'a' as u16]), "");
    }

    #[test]
    fn decode_utf16_nul_replaces_invalid_surrogates() {
        let buf = [b'a' as u16, 0xD800, b'b' as u16, 0, b'c' as u16];
        assert_eq!(decode_utf16_nul(&buf), "a\u{FFFD}b");
    }
}
