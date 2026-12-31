// Coucou for Windows — app wiring and the commands the island calls.

// The lib's own test exe imports TaskDialogIndirect from comctl32, which only
// exists with the Common Controls v6 manifest; tauri-build embeds it in the
// binary only. Without this the exe dies with 0xc0000139 before any test runs.
#[cfg(all(test, target_os = "windows", target_env = "msvc"))]
std::arch::global_asm!(
    ".section .drectve,\"yn\"",
    ".ascii \" /MANIFESTDEPENDENCY:\\\"type='win32' name='Microsoft.Windows.Common-Controls' version='6.0.0.0' processorArchitecture='*' publicKeyToken='6595b64144ccf1df' language='*'\\\" \"",
);

mod action_cards;
mod agenda;
mod agent_hooks;
mod agent_usage;
mod agents;
mod agy_approvals;
mod agy_plan;
mod agy_rules;
mod agy_t3;
mod ajudantes;
mod app_profiles;
mod avisos_windows;
mod backup;
mod calcom;
mod capture;
mod chat;
mod chat_proprio;
mod chat_threads;
mod chatgpt;
mod claude;
mod claude_code;
mod cli_relay;
mod click_hold;
mod clima;
mod clipboard;
mod codex_plan;
mod computer_use;
mod config_file;
mod cotas_openusage;
mod delegar;
mod delegar_contas;
mod delegar_quadro;
mod desktop;
mod falas;
mod files;
mod firefox_instalar;
mod flow;
mod fullscreen;
mod git;
mod github;
mod github_conta;
mod github_drafts;
mod github_prs;
mod github_triagem;
mod google;
mod herdr;
mod hooks;
mod i18n;
mod identity;
mod integrations;
mod island;
mod launch;
mod local_chat;
mod log;
mod mail;
mod mc_delegar;
mod mc_fila;
mod mc_quadro;
mod mochi;
mod music;
mod nanobot;
mod net;
mod notes;
mod ocr;
mod openai_compat;
mod orbit;
mod orca;
mod painel;
mod pausa_global;
mod permission_notifications;
mod phone_link;
mod pipe;
mod platform;
mod prepared_actions;
mod proativo;
mod quicklinks;
mod recap;
mod rotinas;
mod sealed_store;
mod secrets;
mod sessao_agente;
mod session_window;
mod settings;
mod shortcuts;
mod smtc;
mod sounds;
mod speech;
mod spotify;
mod sync_contract;
mod sync_ext;
mod tasks;
mod text_fold;
mod transcript;
mod tray;
mod update;
mod uso_agentes;
mod vigia;
mod vitals;
mod voice;
pub mod voice_control;
mod web;
mod webview_drop;
mod webview_memory;
mod webview_window;
mod whatsapp;
mod window_context;
mod window_guard;

use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindowBuilder};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};

use chat::{Chat, ChatContext, ChatReply, ModelInfo};
use files::DroppedFile;
use hooks::{HookPreview, HookStatus};
use island::{PollGate, ScreenInfo};
use pipe::Pending;
use settings::Settings;

pub const PRODUCT_NAME: &str = "Lumen";

pub struct Shared {
    pub settings: Mutex<Settings>,
    pub gate: Arc<PollGate>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BootInfo {
    settings: Settings,
    screen: ScreenInfo,
    version: String,
    hook_path: String,
    /// False where the OS has no global cursor (Wayland): the page then reports
    /// the cursor from its own mouse events.
    cursor_poll: bool,
}

#[tauri::command]
fn boot(app: AppHandle, shared: State<Shared>) -> BootInfo {
    let mut settings = shared.settings.lock().unwrap().clone();
    // The real state of ~/.claude/settings.json wins over whatever we stored.
    let hooks_status = hooks::status();
    settings.hooks_installed = hooks_status.installed;
    settings.plan_relay_installed = hooks_status.plan_relay_installed;
    let screen = island::screen_info(&app, &settings.screen);
    BootInfo {
        settings,
        screen,
        version: env!("CARGO_PKG_VERSION").to_string(),
        hook_path: settings::hook_exe_path().to_string_lossy().to_string(),
        cursor_poll: platform::CURSOR_POLL,
    }
}

#[tauri::command]
fn save_settings(app: AppHandle, shared: State<Shared>, settings: Settings) {
    let (settings, screen_changed, zoom_changed, autostart_changed, shortcuts_changed) = {
        let mut current = shared.settings.lock().unwrap();
        let mut settings = settings;
        settings.island_zoom = settings::clamp_island_zoom(settings.island_zoom);
        let screen_changed =
            current.screen != settings.screen || current.island_corner != settings.island_corner;
        let zoom_changed = (current.island_zoom - settings.island_zoom).abs() > f64::EPSILON;
        let autostart_changed = current.autostart != settings.autostart;
        let shortcuts_changed = current.shortcuts != settings.shortcuts;
        // Where Mochi sits on the desktop is desktop.rs's to say, not a webview's.
        settings.desktop_mochi = current.desktop_mochi.clone();
        // Same for the phone link: only its own commands turn it on or off.
        settings.phone_link = current.phone_link;
        settings.phone_chat = current.phone_chat;
        settings.phone_details = current.phone_details;
        settings.phone_answers = current.phone_answers;
        settings.phone_diffs = current.phone_diffs;
        settings.phone_usage = current.phone_usage;
        settings.phone_recap = current.phone_recap;
        settings.phone_services = current.phone_services.clone();
        settings.phone_relay = current.phone_relay;
        settings.phone_relay_url = current.phone_relay_url.clone();
        settings.phone_chat_models = current.phone_chat_models.clone();
        // Antigravity approvals: only their own switch changes them (agy_approvals.rs).
        settings.agy_approvals_enabled = current.agy_approvals_enabled;
        // Piloto dos cartões de ação (OpenBot 01): só o settings.json liga; o webview não muda.
        settings.action_cards_pilot = current.action_cards_pilot;
        *current = settings;
        (
            current.clone(),
            screen_changed,
            zoom_changed,
            autostart_changed,
            shortcuts_changed,
        )
    };
    if zoom_changed {
        shared.gate.set_zoom(settings.island_zoom);
    }
    if let Err(err) = settings::save(&settings) {
        log::line(format!("could not save settings: {err}"));
    }
    if autostart_changed {
        let manager = app.autolaunch();
        let result = if settings.autostart {
            manager.enable()
        } else {
            manager.disable()
        };
        if let Err(err) = result {
            eprintln!("[coucou] autostart: {err}");
        }
    }
    if screen_changed || zoom_changed {
        let collapsed = shared.gate.collapsed.load(Ordering::Relaxed);
        let size = *shared.gate.collapsed_size.lock().unwrap();
        island::apply_geometry(&app, &settings.screen, collapsed.then_some(size));
        island::refresh_click_through(&app, &shared.gate);
    }
    integrations::settings_saved(&app, &settings.active_integrations);
    spotify::sync(&app, &settings.active_integrations);
    music::sync(&app, &settings.active_integrations);
    app_profiles::sync(&app, &settings.app_profiles);
    click_hold::sync(&app, settings.click_through_hold);
    whatsapp::sync(&settings.active_integrations);
    vigia::agendador::ensure(&app);
    if shortcuts_changed {
        shortcuts::apply(&app, &settings.shortcuts);
    }
    if i18n::set_picked(&settings.language) {
        language_changed(&app);
    }
    // Keep the other window in step (island ⇄ settings window).
    let _ = app.emit("settings-changed", settings);
}

/// Reloads `settings.json` from disk into `Shared.settings`, synchronizes dependent
/// subsystems, and broadcasts `settings-changed` to all windows (used after Drive restore).
pub(crate) fn reload_settings_from_disk(app: &AppHandle) {
    let Some(shared) = app.try_state::<Shared>() else {
        return;
    };
    let loaded = settings::load();
    let (settings, screen_changed, zoom_changed, shortcuts_changed) = {
        let mut current = shared.settings.lock().unwrap();
        let mut next = loaded;
        next.island_zoom = settings::clamp_island_zoom(next.island_zoom);
        let screen_changed =
            current.screen != next.screen || current.island_corner != next.island_corner;
        let zoom_changed = (current.island_zoom - next.island_zoom).abs() > f64::EPSILON;
        let shortcuts_changed = current.shortcuts != next.shortcuts;
        *current = next;
        (
            current.clone(),
            screen_changed,
            zoom_changed,
            shortcuts_changed,
        )
    };
    if zoom_changed {
        shared.gate.set_zoom(settings.island_zoom);
    }
    if screen_changed || zoom_changed {
        let collapsed = shared.gate.collapsed.load(Ordering::Relaxed);
        let size = *shared.gate.collapsed_size.lock().unwrap();
        island::apply_geometry(app, &settings.screen, collapsed.then_some(size));
        island::refresh_click_through(app, &shared.gate);
    }
    integrations::settings_saved(app, &settings.active_integrations);
    spotify::sync(app, &settings.active_integrations);
    music::sync(app, &settings.active_integrations);
    app_profiles::sync(app, &settings.app_profiles);
    click_hold::sync(app, settings.click_through_hold);
    whatsapp::sync(&settings.active_integrations);
    vigia::agendador::ensure(app);
    if shortcuts_changed {
        shortcuts::apply(app, &settings.shortcuts);
    }
    if i18n::set_picked(&settings.language) {
        language_changed(app);
    }
    let _ = app.emit("settings-changed", settings);
}

/// Where the island touches the screen (the page asks when it loads; then `island-dock` tells it).
#[tauri::command]
fn island_dock() -> island::Dock {
    island::current_dock()
}

#[tauri::command]
fn island_drag_start(app: AppHandle, grab_x: f64, grab_y: f64) {
    island::drag_start(&app, grab_x, grab_y);
}

/// The island was let go: it sticks to the nearest edge, and stays there next time.
#[tauri::command]
fn island_drag_end(app: AppHandle, shared: State<Shared>) {
    let pref = shared.settings.lock().unwrap().screen.clone();
    let spot = island::drag_end(&app, &pref);
    let settings = {
        let mut current = shared.settings.lock().unwrap();
        if let Some(spot) = spot {
            current.island_corner = spot;
        }
        current.clone()
    };
    if let Err(err) = settings::save(&settings) {
        log::line(format!("could not save settings: {err}"));
    }
    let collapsed = shared.gate.collapsed.load(Ordering::Relaxed);
    let size = *shared.gate.collapsed_size.lock().unwrap();
    island::apply_geometry(&app, &settings.screen, collapsed.then_some(size));
    let _ = app.emit("settings-changed", settings);
}

/// The island reports the system's languages at launch, for "System" in
/// Settings → Language (WebView2 and WebKitGTK know them best).
#[tauri::command]
fn set_system_languages(app: AppHandle, languages: Vec<String>) {
    if i18n::set_system(languages) {
        language_changed(&app);
    }
}

/// What Rust labels itself follows the new language: the tray menu and the
/// settings window's title. The webviews switch on their own.
fn language_changed(app: &AppHandle) {
    tray::retitle(app);
    if let Some(window) = app.get_webview_window(HUB_LABEL) {
        let _ = window.set_title(PRODUCT_NAME);
    }
}

/// Hidden island → shrink the window to the invisible wake strip and park the
/// cursor poll; anything else → full panel and 60 Hz polling.
#[tauri::command]
fn set_collapsed(
    app: AppHandle,
    shared: State<Shared>,
    collapsed: bool,
    width: Option<f64>,
    height: Option<f64>,
) {
    let pref = shared.settings.lock().unwrap().screen.clone();
    shared.gate.collapsed.store(collapsed, Ordering::Relaxed);
    // A folded island is never the big panel's: it comes back at the usual size.
    if collapsed {
        island::set_big(false);
    }
    // An older page sends no size: the wake strip, as before.
    let size = island::clamp_collapsed((
        width.unwrap_or(island::STRIP_W),
        height.unwrap_or(island::STRIP_H),
    ));
    *shared.gate.collapsed_size.lock().unwrap() = size;
    // The poll stops first: a tick of it after this could make the closed
    // island click-through again (see spawn_cursor_poll).
    if collapsed {
        shared.gate.set_active(false);
    }
    island::apply_geometry(&app, &pref, collapsed.then_some(size));
    // The closed island must always take the mouse, and a resize invalidates the flag.
    island::refresh_click_through(&app, &shared.gate);
    if let Some(win) = island::window(&app) {
        webview_memory::set_low(&win, collapsed);
    }
    shared.gate.set_active(!collapsed);
    platform::set_pointer_watch(!collapsed);
    if !collapsed {
        mail::island_shown(&app);
    }
}

#[tauri::command]
fn fullscreen_set_pending(state: State<fullscreen::FullscreenControl>, pending: bool) {
    state.set_pending(pending);
}

/// The front end pushes the island shape (in window-logical px); Rust decides click-through from it.
/// The page's "⋯" menu opens or closes: the window grows by `room` px under the island, so the whole
/// menu is inside the window and takes clicks (island::set_menu_room).
#[tauri::command]
fn set_island_menu_room(app: AppHandle, shared: State<Shared>, room: f64) {
    if shared.gate.collapsed.load(Ordering::Relaxed) {
        island::set_menu_room(0.0);
        return;
    }
    island::set_menu_room(room);
    let pref = shared.settings.lock().unwrap().screen.clone();
    island::apply_geometry(&app, &pref, None);
    island::refresh_click_through(&app, &shared.gate);
}

#[tauri::command]
fn set_island_rect(app: AppHandle, shared: State<Shared>, x: f64, y: f64, width: f64, height: f64) {
    if !x.is_finite() || !y.is_finite() || !width.is_finite() || !height.is_finite() {
        return;
    }
    shared.gate.set_rect(island::IslandRect {
        x,
        y,
        w: width.max(0.0),
        h: height.max(0.0),
    });
    // Without the cursor poll the input region is the click-through: it follows the island.
    if !platform::CURSOR_POLL {
        island::refresh_click_through(&app, &shared.gate);
    }
}

#[tauri::command]
fn focus_window(app: AppHandle, focused: bool) {
    let Some(win) = island::window(&app) else {
        return;
    };
    if focused {
        clipboard::remember_target_window();
    }
    platform::set_activating(&win, focused);
    if focused {
        let _ = win.set_focus();
    }
}

#[tauri::command]
fn reposition(app: AppHandle, shared: State<Shared>) {
    let pref = shared.settings.lock().unwrap().screen.clone();
    let collapsed = shared.gate.collapsed.load(Ordering::Relaxed);
    let size = *shared.gate.collapsed_size.lock().unwrap();
    island::apply_geometry(&app, &pref, collapsed.then_some(size));
}

/// The panel is laid out in CSS px against `scale * island_zoom`. If the webview
/// reports a different devicePixelRatio (system text scaling, multi-monitor DPI
/// mismatch, or a changed `island_zoom`), adjust its zoom so 1 CSS px matches
/// `island_zoom` logical px on the active monitor.
#[tauri::command]
fn fit_zoom(app: AppHandle, shared: State<Shared>, dpr: f64) -> bool {
    let Some(win) = island::window(&app) else {
        return false;
    };
    let scale = win.scale_factor().unwrap_or(1.0);
    let island_zoom = settings::clamp_island_zoom(shared.settings.lock().unwrap().island_zoom);
    static ZOOM: std::sync::Mutex<f64> = std::sync::Mutex::new(1.0);
    let mut zoom = ZOOM.lock().unwrap();
    if let Some(new_zoom) = island::calculate_zoom_correction(*zoom, scale, dpr, island_zoom) {
        *zoom = new_zoom;
        log::line(format!(
            "webview dpr {dpr} != target {:.3} (scale {scale} * zoom {island_zoom:.2}) — setting zoom {new_zoom:.3}",
            scale * island_zoom
        ));
        let _ = win.set_zoom(new_zoom);
        true
    } else {
        false
    }
}

/// The displays the island can be pinned to, for Settings.
#[tauri::command]
fn list_monitors(app: AppHandle) -> Vec<island::MonitorChoice> {
    island::monitor_choices(&app)
}

#[tauri::command]
fn open_url(url: String) {
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return;
    }
    platform::open_url(&url);
}

const DEFAULT_GITLAB_URL: &str = "https://gitlab.com";

fn resolve_gitlab_url(configured: Option<String>) -> String {
    configured
        .as_deref()
        .map(str::trim)
        .filter(|url| !url.is_empty())
        .unwrap_or(DEFAULT_GITLAB_URL)
        .to_string()
}

/// Opens the configured GitLab instance (or gitlab.com by default) without
/// exposing the stored URL to the page.
#[tauri::command]
fn open_gitlab() {
    open_url(resolve_gitlab_url(secrets::get("gitlab-url")));
}

/// Opens a GitLab link only when it belongs to the configured instance. This
/// also covers self-hosted installations without exposing their token.
#[tauri::command]
fn open_gitlab_url(url: String) {
    let base = resolve_gitlab_url(secrets::get("gitlab-url"));
    let (Ok(target), Ok(instance)) = (reqwest::Url::parse(&url), reqwest::Url::parse(&base)) else {
        return;
    };
    if is_forge_instance_url(&target, &instance) {
        open_url(url);
    }
}

fn is_forge_instance_url(target: &reqwest::Url, instance: &reqwest::Url) -> bool {
    if !matches!(target.scheme(), "http" | "https")
        || target.scheme() != instance.scheme()
        || target.host_str() != instance.host_str()
        || target.port_or_known_default() != instance.port_or_known_default()
    {
        return false;
    }
    let base = instance.path().trim_end_matches('/');
    base.is_empty() || target.path() == base || target.path().starts_with(&format!("{base}/"))
}

/// The configured Gitea address is a credential-store value, so the island
/// asks Rust to open it instead of ever receiving it.
#[tauri::command]
fn open_gitea() {
    if let Some(url) = secrets::get("gitea-url") {
        open_url(url);
    }
}

#[tauri::command]
fn open_gitea_url(url: String) {
    let (Ok(target), Some(base)) = (reqwest::Url::parse(&url), secrets::get("gitea-url")) else {
        return;
    };
    let Ok(instance) = reqwest::Url::parse(&base) else {
        return;
    };
    if is_forge_instance_url(&target, &instance) {
        open_url(url);
    }
}

/// "Open terminal" opens the working folder in VS Code when `code` is on PATH,
/// and falls back to the file manager otherwise.
#[tauri::command]
fn open_in_vscode(path: Option<String>) -> bool {
    // No shell anywhere near this. The path is a project folder chosen by
    // whoever is using Claude Code, and a shell would happily read `&`, `^`, `%`
    // or `$` in a folder name as syntax. Finding the launcher ourselves and
    // handing the path over as a separate argument keeps it a path.
    let path = path.filter(|p| !p.is_empty());
    // It arrives in a hook payload: only an existing folder, given by its full
    // path, goes any further. `code` would read `--something` as an option, and
    // xdg-open would launch a file with whatever handles its type.
    if let Some(p) = path.as_deref() {
        let p = std::path::Path::new(p);
        if !(p.is_absolute() && p.is_dir()) {
            return false;
        }
    }
    if let Some(code) = platform::find_on_path("code") {
        let mut cmd = Command::new(code);
        if let Some(p) = path.as_deref() {
            cmd.arg(p);
        }
        if platform::no_console(&mut cmd).spawn().is_ok() {
            return true;
        }
    }
    if let Some(p) = path.as_deref() {
        platform::reveal_folder(p);
    }
    false
}

pub(crate) async fn focus_or_open_session(
    session_id: Option<String>,
    path: Option<String>,
) -> bool {
    let in_herdr = session_id.as_deref().is_some_and(herdr::focus);
    let Some(owners) = session_id.as_deref().and_then(session_window::lookup) else {
        return in_herdr || open_in_vscode(path);
    };
    let folder = path
        .as_deref()
        .map(session_window::folder_name)
        .unwrap_or_default()
        .to_string();
    let title = session_id.as_deref().and_then(session_window::title);
    let focused = tauri::async_runtime::spawn_blocking(move || {
        platform::focus_session_window_hinted(&owners, &folder, title.as_deref())
    })
    .await
    .unwrap_or(false);
    if focused || in_herdr {
        return true;
    }
    open_in_vscode(path)
}

/// "Open terminal": brings forward the terminal or editor window the session
/// runs in, when it was found (see session_window.rs); otherwise opens the
/// folder in VS Code, as before. A session in herdr also gets its pane selected,
/// and never falls back to VS Code.
#[tauri::command]
async fn open_session(session_id: Option<String>, path: Option<String>) -> bool {
    focus_or_open_session(session_id, path).await
}

/// The Claude Desktop pill's target: the Claude app (Windows, and Linux with
/// Anthropic's .deb).
#[tauri::command]
fn open_claude_desktop() -> bool {
    platform::open_claude_desktop()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum FocusTargetKind {
    Mail,
    ClaudeDesktop,
    ClaudeCode,
    Codex,
    Antigravity,
    SessionOrFallback,
}

/// Resolve o tipo de abertura do botão ↗ a partir do ID da pílula em foco.
pub(crate) fn resolve_focus_target_kind(pill_id: &str) -> FocusTargetKind {
    match pill_id {
        "integration_mail" => FocusTargetKind::Mail,
        "agent_claude-desktop" => FocusTargetKind::ClaudeDesktop,
        "integration_claude" => FocusTargetKind::ClaudeCode,
        "agent_codex" => FocusTargetKind::Codex,
        "agent_antigravity" => FocusTargetKind::Antigravity,
        _ => FocusTargetKind::SessionOrFallback,
    }
}

/// Botão ↗ do notch aberto: foca ou abre o aplicativo / sessão em foco
/// (MailCraft/Outlook, Codex, Claude Code, Claude Desktop, Antigravity ou outro agente).
#[tauri::command]
async fn open_focus_target(
    pill_id: String,
    session_id: Option<String>,
    path: Option<String>,
) -> bool {
    match resolve_focus_target_kind(&pill_id) {
        FocusTargetKind::Mail => {
            let cfg = mail::mail_config_get();
            tauri::async_runtime::spawn_blocking(move || {
                mail::open_mail_client_sync(&cfg.backend, cfg.port)
            })
            .await
            .unwrap_or(false)
        }
        FocusTargetKind::ClaudeDesktop => {
            tauri::async_runtime::spawn_blocking(platform::open_claude_desktop)
                .await
                .unwrap_or(false)
        }
        FocusTargetKind::Antigravity => {
            if session_id.is_some() && open_session(session_id, path.clone()).await {
                return true;
            }
            tauri::async_runtime::spawn_blocking(move || {
                platform::open_antigravity(path.as_deref())
            })
            .await
            .unwrap_or(false)
        }
        FocusTargetKind::Codex => {
            if let Some(sid) = session_id.as_deref() {
                if let Some(owners) = session_window::lookup(sid) {
                    let folder = path
                        .as_deref()
                        .map(session_window::folder_name)
                        .unwrap_or_default()
                        .to_string();
                    #[cfg(windows)]
                    {
                        let title = session_window::title(sid);
                        if tauri::async_runtime::spawn_blocking(move || {
                            platform::focus_session_window_hinted(
                                &owners,
                                &folder,
                                title.as_deref(),
                            )
                        })
                        .await
                        .unwrap_or(false)
                        {
                            return true;
                        }
                    }
                }
                if herdr::focus(sid) {
                    return true;
                }
            }
            tauri::async_runtime::spawn_blocking(move || platform::open_codex(path.as_deref()))
                .await
                .unwrap_or(false)
        }
        FocusTargetKind::ClaudeCode => {
            if session_id.is_some() && open_session(session_id, path.clone()).await {
                return true;
            }
            tauri::async_runtime::spawn_blocking(move || {
                platform::open_claude_code(path.as_deref())
            })
            .await
            .unwrap_or(false)
        }
        FocusTargetKind::SessionOrFallback => open_session(session_id, path).await,
    }
}

/// The file behind a live diff, if it may be handed to the editor: an existing
/// regular file given by its full path. Anything else — a relative path, a
/// folder, a path `code` could read as an option — goes no further.
fn diff_file(path: &str) -> Option<&std::path::Path> {
    let p = std::path::Path::new(path);
    (p.is_absolute() && p.is_file()).then_some(p)
}

/// The diff card's ↗: opens the edited file in VS Code when `code` is on PATH,
/// otherwise shows its folder. The file itself is never opened by its type —
/// xdg-open or Explorer would run a script that Claude just wrote.
#[tauri::command]
fn open_file_in_vscode(path: String) -> bool {
    let Some(file) = diff_file(&path) else {
        return false;
    };
    if let Some(code) = platform::find_on_path("code") {
        let mut cmd = Command::new(code);
        cmd.arg(file);
        if platform::no_console(&mut cmd).spawn().is_ok() {
            return true;
        }
    }
    if let Some(folder) = file.parent().filter(|d| d.is_dir()) {
        platform::reveal_folder(&folder.to_string_lossy());
    }
    false
}

/// Tray → Pause. Paused means paused: the pollers stop talking to the network,
/// not just the island stopping showing things.
#[tauri::command]
fn set_paused(app: AppHandle, paused: bool) {
    pausa_global::set_paused(&app, paused);
}

// ── Claude Code hooks ─────────────────────────────────────────────────────────

#[tauri::command]
fn hooks_status() -> HookStatus {
    hooks::status()
}

/// Pill ID → whether that agent's hooks reach Coucou. Read-only.
#[tauri::command]
fn agent_hooks_status() -> std::collections::HashMap<String, bool> {
    agent_hooks::status()
}

/// Returns the diff the user has to look at before anything is written.
#[tauri::command]
fn hooks_preview(install: bool) -> Result<HookPreview, String> {
    hooks::preview(install)
}

/// Only ever called from an explicit click in the settings window.
#[tauri::command]
fn hooks_apply(
    app: AppHandle,
    shared: State<Shared>,
    install: bool,
    fingerprint: String,
) -> Result<String, String> {
    // The fingerprint comes from the preview the user actually looked at, so a
    // settings.json that changed in between is refused rather than overwritten.
    let backup = hooks::write(install, &fingerprint)?;
    let updated = {
        let mut current = shared.settings.lock().unwrap();
        current.hooks_installed = install;
        if let Err(err) = settings::save(&current) {
            log::line(format!("could not save settings: {err}"));
        }
        current.clone()
    };
    let _ = app.emit("settings-changed", updated);
    Ok(backup)
}

// ── Other agents' hooks and plugins ──────────────────────────────────────────

#[tauri::command]
fn agent_hooks_list() -> Vec<agents::AgentStatus> {
    agents::list()
}

/// The diff the user has to look at before anything is written.
#[tauri::command]
fn agent_hooks_preview(agent: String, install: bool) -> Result<config_file::Plan, String> {
    agents::preview(&agent, install)
}

/// Only ever called from an explicit click in the settings window, with the
/// fingerprint of the preview the user looked at.
#[tauri::command]
fn agent_hooks_apply(agent: String, install: bool, fingerprint: String) -> Result<String, String> {
    let backups = agents::apply(&agent, install, &fingerprint)?;
    let done = if install { "installed" } else { "removed" };
    log::line(format!("agent hooks {done} for {agent}"));
    Ok(backups)
}

/// The Antigravity accounts T3 Code runs, found on disk when the page opens.
#[tauri::command]
fn agy_t3_accounts() -> Vec<agy_t3::AccountStatus> {
    agy_t3::list()
}

#[tauri::command]
fn agy_t3_preview(folder: String, install: bool) -> Result<config_file::Plan, String> {
    agy_t3::preview(&folder, install)
}

/// Only ever called from an explicit click, with the fingerprint of the preview the user looked at.
#[tauri::command]
fn agy_t3_apply(folder: String, install: bool, fingerprint: String) -> Result<String, String> {
    let backups = agy_t3::apply(&folder, install, &fingerprint)?;
    let done = if install { "installed" } else { "removed" };
    log::line(format!("agent hooks {done} for a T3 Antigravity account"));
    Ok(backups)
}

#[tauri::command]
fn mochi_mcp_status() -> Vec<mochi::mcp_config::McpAgentStatus> {
    mochi::mcp_config::status()
}

#[tauri::command]
fn mochi_mcp_preview(agent: String, install: bool) -> Result<config_file::Plan, String> {
    mochi::mcp_config::preview(&agent, install)
}

#[tauri::command]
fn mochi_mcp_apply(agent: String, install: bool, fingerprint: String) -> Result<String, String> {
    let backups = mochi::mcp_config::apply(&agent, install, &fingerprint)?;
    let done = if install { "installed" } else { "removed" };
    log::line(format!("mochi mcp {done} for {agent}"));
    Ok(backups)
}

// ── Plan usage ────────────────────────────────────────────────────────────────

/// The diff of putting the plan usage relay into (or taking it out of) the
/// status line, before anything is written.
#[tauri::command]
fn status_line_preview(install: bool) -> Result<HookPreview, String> {
    hooks::status_line_preview(install)
}

/// Only ever called from an explicit click in the settings window.
#[tauri::command]
fn status_line_apply(
    app: AppHandle,
    shared: State<Shared>,
    install: bool,
    fingerprint: String,
) -> Result<String, String> {
    let backup = hooks::status_line_write(install, &fingerprint)?;
    let updated = {
        let mut current = shared.settings.lock().unwrap();
        current.plan_relay_installed = install;
        // As on the Mac: taking the relay out turns the pill off with it.
        if !install {
            current.show_plan_in_notch = false;
            current.show_plan_in_compact_island = false;
        }
        if let Err(err) = settings::save(&current) {
            log::line(format!("could not save settings: {err}"));
        }
        current.clone()
    };
    let _ = app.emit("settings-changed", updated);
    Ok(backup)
}

/// Codex plan usage, asked of the Codex CLI (`codex app-server`) when its pill
/// shows. Off the main thread: it can take a few seconds.
#[tauri::command]
async fn codex_plan_usage() -> Option<serde_json::Value> {
    tauri::async_runtime::spawn_blocking(codex_plan::read)
        .await
        .ok()
        .flatten()
}

/// Antigravity plan usage, asked of the Antigravity CLI (`agy /usage`) when its
/// pill shows. Off the main thread: it can take a few seconds.
#[tauri::command]
async fn agy_plan_usage() -> Option<serde_json::Value> {
    tauri::async_runtime::spawn_blocking(agy_plan::read)
        .await
        .ok()
        .flatten()
}

/// As cotas do OpenUsage para a aba Agentes do painel: lidas quando o painel abre, nunca num timer.
#[tauri::command]
async fn openusage_cotas() -> cotas_openusage::Resposta {
    tauri::async_runtime::spawn_blocking(cotas_openusage::ler)
        .await
        .unwrap_or(cotas_openusage::Resposta {
            estado: "indisponivel",
            contas: Vec::new(),
        })
}

/// Read-only token totals from the local Codex rollout history.
#[tauri::command]
async fn agent_usage_read() -> agent_usage::Snapshot {
    tauri::async_runtime::spawn_blocking(agent_usage::read)
        .await
        .unwrap_or_default()
}

/// Today's tokens and estimated cost per model (Claude Code and Codex), read from their local logs
/// and only the bytes appended since the last call. Called when the usage card opens, never on a timer.
#[tauri::command]
async fn usage_today(window: tauri::WebviewWindow) -> Result<uso_agentes::custo::Today, String> {
    if window.label() != island::WINDOW_LABEL {
        return Err("not from this window".into());
    }
    tauri::async_runtime::spawn_blocking(|| uso_agentes::custo::today(tasks::model::now_utc_ms()))
        .await
        .map_err(|_| "Não foi possível ler o uso de hoje.".to_string())
}

#[tauri::command]
fn approval_decision(app: AppHandle, request_id: String, decision: String) -> bool {
    resolve_approval(&app, &request_id, &decision)
}

fn accepts_approval_decision(decision: &str, mochi_allow_always: bool) -> bool {
    match decision {
        "allow" | "deny" => true,
        "always" => mochi_allow_always,
        _ => false,
    }
}

pub(crate) fn resolve_approval(app: &AppHandle, request_id: &str, decision: &str) -> bool {
    let allow_always = pipe::is_mochi_allow_always(app, request_id);
    if !accepts_approval_decision(decision, allow_always) {
        return false;
    }
    let Some(outcome) = pipe::answer_with_outcome(app, request_id, decision) else {
        return false;
    };
    if !outcome.is_mochi {
        recap::record_decision(app, request_id, decision);
    }
    true
}

#[cfg(windows)]
#[tauri::command]
fn permission_toast_show(
    app: AppHandle,
    toasts: State<'_, permission_notifications::PermissionToasts>,
    request_id: String,
    session_id: String,
    agent_id: String,
    was_hidden: bool,
) -> bool {
    permission_notifications::show(&app, &toasts, request_id, session_id, agent_id, was_hidden)
}

#[cfg(windows)]
#[tauri::command]
fn plan_alert_toast_show(
    app: AppHandle,
    toasts: State<'_, permission_notifications::PermissionToasts>,
    provider: String,
    window_key: String,
    title: String,
    body: String,
) -> bool {
    if proativo::broker::direct_surface_for_app(&app) != Some(proativo::broker::Surface::Toast) {
        return false;
    }
    permission_notifications::show_plan_alert(&toasts, provider, window_key, title, body)
}

/// An option picked on the island for a question Claude Code asked.
#[tauri::command]
fn approval_answer(
    app: AppHandle,
    request_id: String,
    answers: std::collections::HashMap<String, serde_json::Value>,
) {
    // An answered question is not an Allow / Deny: nothing for the recap.
    recap::forget_request(&app, &request_id);
    pipe::answer_question(&app, &request_id, &answers);
}

/// The island has the card on screen, so the long wait for a human may begin.
/// Until this arrives the relay only waits a few hundred milliseconds, which is
/// what stops a paused or unresponsive island from freezing Claude Code.
#[tauri::command]
fn approval_ack(app: AppHandle, request_id: String) {
    pipe::acknowledge(&app, &request_id);
}

/// Nobody can act on this request — the island is paused, or another card is
/// already up. Claude Code falls back to asking in the terminal immediately.
#[tauri::command]
fn approval_decline(app: AppHandle, request_id: String) {
    recap::forget_request(&app, &request_id);
    pipe::decline(&app, &request_id);
}

// ── Chat, files and secrets ───────────────────────────────────────────────────

/// The system snip. The island hears the result; this returns at once.
#[tauri::command]
fn capture_begin(app: AppHandle) {
    capture::begin(app);
}

/// Deletes the capture file when it is one of ours.
#[tauri::command]
fn capture_cancel(path: String) -> bool {
    capture::cancel(&path)
}

/// Leaves that PNG on the clipboard.
#[tauri::command]
fn capture_copy(path: String) -> bool {
    capture::copy_png(&path)
}

/// Pastes it into the window that was in front, then restores the old clipboard text.
#[tauri::command]
fn capture_paste(path: String) -> bool {
    capture::paste_png(&path)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ChatSendReply {
    text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    thread_id: Option<String>,
}

/// One chat turn with the provider picked in the chat view. API keys and any
/// file bytes stay on the Rust side.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn chat_send(
    app: AppHandle,
    shared: State<'_, Shared>,
    chat: State<'_, Chat>,
    runtime: State<'_, mochi::MochiRuntime>,
    query: String,
    context: Option<ChatContext>,
    mail: Option<bool>,
    anexo: Option<tasks::ferramentas::AnexoPedido>,
) -> Result<ChatSendReply, String> {
    let settings = shared.settings.lock().unwrap().clone();
    // J10.8: a tarefa ou nota anexada vai delimitada como dado, só nesta pergunta.
    let (query, cortado) = match anexo {
        Some(pedido) => {
            let (bloco, cortado) = tasks::ferramentas::montar_anexo(&app, &pedido)?;
            (format!("{bloco}\n\n{query}"), cortado)
        }
        None => (query, false),
    };
    let mut reply = mochi::chat_bridge::chat_send_with_mochi(
        &app, &chat, &settings, &runtime, query, context, mail,
    )
    .await?;
    if cortado {
        reply.text.push_str(&format!(
            "\n\n_O anexo foi cortado em {} caracteres._",
            tasks::ferramentas::MAX_ANEXO
        ));
    }
    Ok(ChatSendReply {
        text: reply.text,
        thread_id: chat.active_thread_id(),
    })
}

/// J7.7: a resposta do dono (pelo chat próprio do WhatsApp) retoma a tarefa que parou numa pergunta,
/// pelo mesmo caminho do chat do Lumen: `chat_send_with_mochi` vê a tarefa parada e trata `answer`
/// como a resposta dela.
pub(crate) async fn chat_answer_turn(app: &AppHandle, answer: String) -> Result<ChatReply, String> {
    let shared = app.state::<Shared>();
    let chat = app.state::<Chat>();
    let runtime = app.state::<mochi::MochiRuntime>();
    let settings = shared.settings.lock().unwrap().clone();
    mochi::chat_bridge::chat_send_with_mochi(app, &chat, &settings, &runtime, answer, None, None)
        .await
}

/// J14.1: um pedido falado é um turno do chat do Lumen, igual ao digitado: o mesmo `chat_send_with_mochi`,
/// com as mesmas ferramentas, permissões e cartões. Não há caminho próprio para a voz.
pub(crate) async fn chat_voice_turn(app: &AppHandle, text: String) -> Result<ChatReply, String> {
    let shared = app.state::<Shared>();
    let chat = app.state::<Chat>();
    let runtime = app.state::<mochi::MochiRuntime>();
    let settings = shared.settings.lock().unwrap().clone();
    mochi::chat_bridge::chat_send_with_mochi(app, &chat, &settings, &runtime, text, None, None)
        .await
}

#[tauri::command]
fn mochi_pending_questions() -> Vec<mochi::chat_bridge::PendingQuestionView> {
    mochi::chat_bridge::list_pending_questions(whatsapp::gateway::now_ms())
}

#[tauri::command]
async fn mochi_answer_question(
    app: AppHandle,
    shared: State<'_, Shared>,
    chat: State<'_, Chat>,
    runtime: State<'_, mochi::MochiRuntime>,
    question_id: String,
    answer: serde_json::Value,
) -> Result<ChatReply, String> {
    let settings = shared.settings.lock().unwrap().clone();
    mochi::chat_bridge::answer_parked_question(
        &app,
        &chat,
        &settings,
        &runtime,
        &question_id,
        answer,
    )
    .await
}

#[tauri::command]
fn mochi_cancel_question(app: AppHandle, question_id: String) -> bool {
    mochi::chat_bridge::cancel_parked_question(&app, &question_id)
}

/// The models a provider offers, for the picker in the chat view. Only asked
/// once the user picked that provider, and only with its key or address.
#[tauri::command]
async fn chat_models(
    shared: State<'_, Shared>,
    provider: String,
) -> Result<Vec<ModelInfo>, String> {
    let settings = shared.settings.lock().unwrap().clone();
    chat::models(&settings, &provider).await
}

#[tauri::command]
fn chatgpt_status() -> Result<chatgpt::AccountStatus, String> {
    chatgpt::status()
}

#[tauri::command]
async fn chatgpt_sign_in(profile_id: Option<String>) -> Result<chatgpt::AccountStatus, String> {
    chatgpt::sign_in(profile_id).await
}

#[tauri::command]
fn chatgpt_activate(profile_id: String) -> Result<chatgpt::AccountStatus, String> {
    chatgpt::activate(&profile_id)
}

#[tauri::command]
async fn chatgpt_sign_out(profile_id: String) -> Result<chatgpt::SignOutResult, String> {
    chatgpt::sign_out(profile_id).await
}

/// The Claude API settings use their own key even when chat uses a CLI plan.
#[tauri::command]
async fn claude_api_models() -> Result<Vec<ModelInfo>, String> {
    claude::available_models().await
}

/// Settings → Local models → Connect: does the server answer, and with which models?
#[tauri::command]
async fn local_connect(provider: String, url: String) -> Result<local_chat::Connected, String> {
    local_chat::connect(&provider, &url).await
}

/// Stores the custom server's key for the address typed next to it; it is only
/// ever sent to that address.
#[tauri::command]
fn local_set_key(url: String, key: String) -> Result<(), String> {
    local_chat::set_custom_key(&url, &key)
}

#[tauri::command]
fn chat_rewind(chat: State<Chat>, keep_messages: usize) {
    chat.rewind(keep_messages);
}

#[tauri::command]
fn chat_threads_state(chat: State<Chat>) -> chat_threads::ChatThreadState {
    chat.thread_state()
}

#[tauri::command]
fn chat_threads_list(chat: State<Chat>) -> Vec<chat_threads::ThreadSummary> {
    chat.list_threads()
}

#[tauri::command]
async fn chat_threads_search(
    chat: State<'_, Chat>,
    query: String,
) -> Result<Vec<chat_threads::ThreadSummary>, String> {
    Ok(chat.search_threads_async(query).await)
}

#[tauri::command]
fn chat_thread_load(chat: State<Chat>, id: String) -> Result<chat_threads::LoadedThread, String> {
    chat.load_thread(&id)
}

#[tauri::command]
fn chat_thread_create(chat: State<Chat>) -> chat_threads::ChatThreadState {
    chat.create_thread()
}

#[tauri::command]
fn chat_thread_rename(
    chat: State<Chat>,
    id: String,
    title: String,
) -> Result<chat_threads::ThreadSummary, String> {
    chat.rename_thread(&id, &title)
}

#[tauri::command]
fn chat_thread_delete(
    chat: State<Chat>,
    id: String,
) -> Result<chat_threads::DeleteThreadResult, String> {
    chat.delete_thread(&id)
}

/// Copies a dropped file into the inbox and reports its name back.
#[tauri::command]
fn ingest_file(path: String) -> Result<DroppedFile, String> {
    files::ingest(&path)
}

/// The island may only ask whether a key exists — never read it.
#[tauri::command]
fn secret_present(key: String) -> bool {
    secrets::present(&key)
}

/// Whether Claude can answer: an API key, or else the user's own Claude Code.
#[tauri::command]
fn claude_ready() -> bool {
    claude::ready()
}

/// Settings → Chat → Your AI subscriptions: each provider's switch and
/// whether its terminal tool is installed (looked up again on every call).
#[tauri::command]
fn subscription_status(shared: State<Shared>) -> Vec<cli_relay::Status> {
    let settings = shared.settings.lock().unwrap().clone();
    cli_relay::status(&settings)
}

/// Open a terminal to sign in with the provider's CLI (e.g. `codex login`, `agy`).
#[tauri::command]
fn subscription_sign_in(provider: String) -> Result<(), String> {
    cli_relay::launch_sign_in(&provider)
}

/// The diff of switching Gemini / Antigravity between Google OAuth and an API key.
#[tauri::command]
fn gemini_auth_preview(oauth: bool) -> Result<config_file::Plan, String> {
    cli_relay::gemini_auth_preview(oauth)
}

/// Only ever called from an explicit click, with the preview's fingerprint.
#[tauri::command]
fn gemini_auth_apply(oauth: bool, fingerprint: String) -> Result<String, String> {
    cli_relay::gemini_auth_apply(oauth, &fingerprint)
}

/// A switch under "Your AI subscriptions" moved: saved, and both windows told.
#[tauri::command]
fn subscription_set(
    app: AppHandle,
    shared: State<Shared>,
    provider: String,
    on: bool,
) -> Vec<cli_relay::Status> {
    let settings = {
        let mut current = shared.settings.lock().unwrap();
        cli_relay::set(&mut current, &provider, on);
        current.clone()
    };
    if let Err(err) = settings::save(&settings) {
        log::line(format!("could not save settings: {err}"));
    }
    let status = cli_relay::status(&settings);
    let _ = app.emit("settings-changed", settings);
    status
}

#[tauri::command]
fn secret_set(app: AppHandle, key: String, value: String) -> Result<(), String> {
    // Bound to its server's address: only local_set_key may store it.
    if key == local_chat::CUSTOM_KEY {
        return Err("use local_set_key".into());
    }
    let before = (key == "github-token").then(|| secrets::get(&key));
    secrets::set(&key, &value)?;
    if key == claude::KEY {
        voice::sync(&app);
    }
    let github_changed = before.is_some_and(|prev| secrets::get(&key) != prev);
    if key != "github-token" || github_changed {
        integrations::credentials_changed(&app, &key);
    }
    if orbit::ponte::is_config_key(&key) {
        orbit::ponte::wake();
    }
    let _ = app.emit_to(
        island::WINDOW_LABEL,
        "secrets-changed",
        serde_json::json!({ "key": key, "present": !value.is_empty() }),
    );
    Ok(())
}

#[tauri::command]
fn secret_clear(app: AppHandle, key: String) -> Result<(), String> {
    let had = key == "github-token" && secrets::present(&key);
    secrets::clear(&key)?;
    if key == claude::KEY {
        voice::sync(&app);
    }
    if key != "github-token" || had {
        integrations::credentials_changed(&app, &key);
    }
    if orbit::ponte::is_config_key(&key) {
        orbit::ponte::wake();
    }
    let _ = app.emit_to(
        island::WINDOW_LABEL,
        "secrets-changed",
        serde_json::json!({ "key": key, "present": false }),
    );
    Ok(())
}

/// Refresh buttons in the integration cards.
#[tauri::command]
async fn refresh_integration(app: AppHandle, id: String) {
    integrations::poll_once(app, &id).await;
}

/// The GitHub card was opened: refetch its `section` ("pulse" or "activity")
/// if it is stale. The background loops still decline while the pill is off
/// or paused; the GitHub tab of the big panel reads both on its own when
/// an account is connected (`github_refresh_for_panel`).
#[tauri::command]
fn github_refresh(app: tauri::AppHandle, section: String) {
    integrations::github_refresh_for_panel(app, &section);
}

/// Lets the island write to the same log as the Rust side.
#[tauri::command]
fn log_line(message: String) {
    log::line(format!("ui  {message}"));
}

// ── Global shortcuts ──────────────────────────────────────────────────────────

/// How each global shortcut went: registered, taken by another app, and so on.
#[tauri::command]
fn shortcuts_status(app: AppHandle) -> shortcuts::Report {
    shortcuts::status(&app)
}

/// Settings is recording a new combination: let go of ours meanwhile, so the
/// keys reach the recorder instead of running an action. `false` takes them back.
#[tauri::command]
fn shortcuts_suspend(app: AppHandle, shared: State<Shared>, suspended: bool) {
    if suspended {
        shortcuts::suspend(&app);
    } else {
        let stored = shared.settings.lock().unwrap().shortcuts.clone();
        shortcuts::apply(&app, &stored);
    }
}

// ── Settings window ───────────────────────────────────────────────────────────

/// WebView2 allows exactly one browser environment per app, and its options are
/// fixed by whichever webview is created first. Every window must therefore ask
/// for the *same* arguments as the island (see `additionalBrowserArgs` in
/// tauri.conf.json) — a mismatch makes the second window come up blank, with no
/// error anywhere.
// Hardware GPU acceleration enabled for smooth 120 FPS compositing on high-DPI displays.
pub(crate) const BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --autoplay-policy=no-user-gesture-required";

/// The Coucou window (Flow dictation, the Notetaker and every setting of the
/// island), labelled "settings" since it grew out of the settings window.
pub const HUB_LABEL: &str = "settings";

/// The Coucou window is created hidden at launch and only ever shown and
/// hidden afterwards. A WebView2 window created later — on the main thread or
/// not — silently comes up blank in this app, so the window that works is the
/// one that exists before the island's webview does.
fn create_settings_window(app: &AppHandle) {
    let url = webview_window::page_url(app, "settings.html");
    let builder = WebviewWindowBuilder::new(app, HUB_LABEL, url)
        .additional_browser_args(BROWSER_ARGS)
        .title(PRODUCT_NAME)
        .inner_size(1100.0, 720.0)
        .min_inner_size(820.0, 560.0)
        .resizable(true)
        .visible(false)
        .center();
    #[cfg(windows)]
    let builder = builder.disable_drag_drop_handler();
    match builder.build() {
        Ok(win) => {
            #[cfg(windows)]
            webview_drop::install_on_window(app, &win, HUB_LABEL);
            let this = win.clone();
            win.on_window_event(move |event| match event {
                // Closing it must only hide it, or it could never be reopened.
                tauri::WindowEvent::CloseRequested { api, .. } => {
                    api.prevent_close();
                    let _ = this.hide();
                    set_hub_shown(&this, false);
                    webview_memory::set_low(&this, true);
                }
                // Minimised (a 0×0 resize on Windows) or back from it.
                tauri::WindowEvent::Resized(_) | tauri::WindowEvent::Focused(true) => {
                    let on =
                        this.is_visible().unwrap_or(false) && !this.is_minimized().unwrap_or(false);
                    set_hub_shown(&this, on);
                }
                _ => {}
            });
            webview_memory::set_low(&win, true); // created hidden
        }
        Err(err) => log::line(format!("Coucou window failed: {err}")),
    }
}

/// Whether the Coucou window is on screen (shown and not minimised). Its page
/// animates its canvases only then (hub/hero.ts): WebKitGTK can keep
/// `document.visibilityState` at "visible" for a hidden window, and its
/// animation loop then kept a core busy with the window closed (#792).
static HUB_SHOWN: AtomicBool = AtomicBool::new(false);

fn set_hub_shown(win: &tauri::WebviewWindow, shown: bool) {
    if HUB_SHOWN.swap(shown, Ordering::Relaxed) != shown {
        if !shown {
            if let Some(f) = flow::get(win.app_handle()) {
                flow::stop_mic_test(win.app_handle(), &f);
            }
        }
        let _ = win.emit_to(HUB_LABEL, "hub-visible", shown);
    }
}

/// Whether the Coucou window is on screen, for what only it shows.
pub(crate) fn hub_is_shown() -> bool {
    HUB_SHOWN.load(Ordering::Relaxed)
}

/// The page asks once at load, in case it missed the event.
#[tauri::command]
fn hub_shown() -> bool {
    HUB_SHOWN.load(Ordering::Relaxed)
}

/// Lightweight sidebar badge counts for the Hub window: only the five optional
/// positive integer fields, matching `computeSidebarCounts` without assembling
/// full domain snapshots or running OS process scans.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HubSidebarCounts {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kanban: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub avisos: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tasks: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mail_overview: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agents: Option<usize>,
}

fn positive_count(count: usize) -> Option<usize> {
    (count > 0).then_some(count)
}

fn local_today_iso() -> String {
    let t = platform::local_time();
    format!("{:04}-{:02}-{:02}", t.year, t.month, t.day)
}

fn compose_hub_sidebar_counts(
    open_whatsapp_cards: usize,
    open_mail_cards: usize,
    active_delegated_sessions: usize,
    pending_avisos: usize,
    pending_tasks: usize,
    mail_triage_pending: usize,
    active_codex_sessions: usize,
) -> HubSidebarCounts {
    let open_kanban = open_whatsapp_cards + open_mail_cards + active_delegated_sessions;
    let total_mail = if mail_triage_pending > 0 {
        mail_triage_pending
    } else {
        open_mail_cards
    };
    let total_agents = if active_delegated_sessions > 0 {
        active_delegated_sessions
    } else {
        active_codex_sessions
    };
    HubSidebarCounts {
        kanban: positive_count(open_kanban),
        avisos: positive_count(pending_avisos),
        tasks: positive_count(pending_tasks),
        mail_overview: positive_count(total_mail),
        agents: positive_count(total_agents),
    }
}

#[tauri::command]
async fn hub_sidebar_counts(
    app: AppHandle,
    window: tauri::WebviewWindow,
    today_iso: Option<String>,
) -> Result<HubSidebarCounts, String> {
    window_guard::only_hub(&window)?;
    let today = today_iso
        .filter(|d| tasks::model::is_valid_date(d))
        .unwrap_or_else(local_today_iso);
    let (mail_triage_pending, open_mail_cards) = mail::sidebar_counts();
    let active_delegated_sessions = delegar_quadro::open_session_count();
    let open_whatsapp_cards = whatsapp::kanban::open_whatsapp_card_count();
    let pending_avisos = proativo::sidebar_pending_count();
    let pending_tasks = tasks::sidebar_pending_count(&app, &today);
    let active_codex_sessions = if active_delegated_sessions > 0 {
        0
    } else {
        tauri::async_runtime::spawn_blocking(agent_usage::active_session_count)
            .await
            .unwrap_or(0)
    };
    Ok(compose_hub_sidebar_counts(
        open_whatsapp_cards,
        open_mail_cards,
        active_delegated_sessions,
        pending_avisos,
        pending_tasks,
        mail_triage_pending,
        active_codex_sessions,
    ))
}

/// Buffers the latest requested Hub page across cold-open or window recreation
/// so `hub/shell.ts` can consume it once on mount instead of losing an early event.
struct PendingHubPage(Mutex<Option<String>>);

pub fn show_settings_window(app: &AppHandle) {
    show_hub(app, Some("general"));
}

/// Shows the Coucou window, on `page` when given ("dictation", "notes",
/// "settings", "general", "shortcuts"…).
pub fn show_hub(app: &AppHandle, page: Option<&str>) {
    if let Some(page) = page {
        if let Some(pending) = app.try_state::<PendingHubPage>() {
            *pending.0.lock().unwrap() = Some(page.to_string());
        }
    }
    let Some(win) = app.get_webview_window(HUB_LABEL) else {
        // Creating it at startup can fail on some machines (WebView2
        // 0x80070578, #775): try again now, on the main thread, where
        // window creation can't deadlock a command.
        log::line("Coucou window missing, creating it again");
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            create_settings_window(&handle);
            if let Some(win) = handle.get_webview_window(HUB_LABEL) {
                webview_memory::set_low(&win, false);
                let _ = win.show();
                let _ = win.set_focus();
                set_hub_shown(&win, true);
            }
        });
        return;
    };
    if let Some(page) = page {
        let _ = win.emit("hub-page", page.to_string());
    }
    webview_memory::set_low(&win, false);
    let _ = win.unminimize();
    let _ = win.show();
    let _ = win.set_focus();
    set_hub_shown(&win, true);
}

#[tauri::command]
fn take_pending_hub_page(pending: State<PendingHubPage>) -> Option<String> {
    pending.0.lock().unwrap().take()
}

/// The argument the login item starts Coucou with.
const AUTOSTART_ARG: &str = "--autostart";

/// Coucou started with the computer, not opened by the user: the window stays hidden.
pub fn launched_at_login() -> bool {
    std::env::args().any(|a| a == AUTOSTART_ARG)
}

#[tauri::command]
fn open_settings_window(app: AppHandle, page: Option<String>) {
    show_hub(&app, Some(page.as_deref().unwrap_or("general")));
}

#[tauri::command]
fn open_hub_palette(app: AppHandle) {
    shortcuts::dispatch(&app, "openPalette");
}

fn allows_triggered_shortcut(action: &str) -> bool {
    matches!(
        action,
        "openMeuDia" | "clipboardHistory" | "openPalette" | "openChat"
    )
}

#[tauri::command]
fn trigger_shortcut(app: AppHandle, action: String) {
    if allows_triggered_shortcut(action.as_str()) {
        shortcuts::dispatch(&app, &action);
    }
}

#[tauri::command]
fn open_chat_with_prompt(
    app: AppHandle,
    window: tauri::WebviewWindow,
    prompt: String,
) -> Result<(), String> {
    window_guard::only_any(&window, &[HUB_LABEL, island::WINDOW_LABEL])?;
    // A pausa global não é levantada por este pedido: com a Lúmen pausada, o chat não abre.
    if pausa_global::is_paused() {
        return Err("A Lúmen está em pausa. Retome para abrir o chat.".into());
    }
    let trimmed = prompt.trim();
    if trimmed.is_empty() || trimmed.chars().count() > 4000 {
        return Err("pedido inválido".into());
    }
    let _ = app.emit_to(
        island::WINDOW_LABEL,
        "open-chat-prompt",
        trimmed.to_string(),
    );
    Ok(())
}

pub fn run() {
    // COM may launch the registered local server for an old toast after Coucou exits.
    // The class is only available in the live process; a new process must not open the app.
    if std::env::args_os().any(|arg| arg == "--toast-activation") {
        return;
    }
    #[cfg(windows)]
    if let Err(err) = permission_notifications::set_process_app_id() {
        log::line(format!("could not set toast app identity: {err}"));
    }
    platform::prepare_environment();
    // Os auxiliares do Lumen (ponte do WhatsApp, MCP, CLIs de chat) morrem com ele.
    platform::job::init();
    let loaded = settings::load();
    i18n::set_picked(&loaded.language);
    let gate = Arc::new(PollGate::new());
    gate.set_zoom(loaded.island_zoom);

    let mut builder = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            if argv.iter().any(|arg| arg == "--toast-activation") {
                return;
            }
            // `coucou --shortcut <action>`: what a desktop's own keyboard
            // settings run where we can't listen for keys ourselves (Wayland).
            match shortcuts::from_args(&argv) {
                Some(action) => shortcuts::dispatch(app, action),
                // Opening Coucou again (its shortcut, the Start menu) shows its window.
                None => show_hub(app, None),
            }
        }))
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec![AUTOSTART_ARG]),
        ));
    // Where no global shortcut can work, the plugin isn't even started.
    if platform::global_shortcuts_blocked().is_none() {
        builder = builder.plugin(shortcuts::plugin());
    }

    builder
        .manage(Shared {
            settings: Mutex::new(loaded.clone()),
            gate: gate.clone(),
        })
        .manage(Pending::default())
        .manage(PendingHubPage(Mutex::new(None)))
        .manage(Chat::new_persistent())
        .manage(shortcuts::Registry::default())
        .manage(recap::load())
        .manage(mochi::MochiRuntime::new_default())
        .invoke_handler(tauri::generate_handler![
            boot,
            vitals::vitals_read,
            capture_begin,
            capture_cancel,
            capture_copy,
            capture_paste,
            clipboard::clipboard_search,
            clipboard::clipboard_get_item,
            clipboard::clipboard_get_image,
            clipboard::clipboard_copy,
            clipboard::clipboard_paste,
            clipboard::clipboard_pin,
            clipboard::clipboard_delete,
            clipboard::clipboard_undo_delete,
            clipboard::clipboard_clear,
            clipboard::clipboard_clear_unpinned,
            clipboard::clipboard_set_enabled,
            clipboard::clipboard_get_prefs,
            clipboard::clipboard_set_prefs,
            ocr::ocr_begin,
            ocr::ocr_copy,
            mail::mail_refresh,
            mail::mail_more,
            mail::mail_search,
            mail::mail_detail,
            mail::mail_open,
            mail::mail_draft,
            mail::mail_act,
            mail::mail_config_get,
            mail::mail_config_set,
            mail::mail_test_connection,
            mail::mail_open_mailcraft,
            mail::mail_restart_mailcraft,
            mail::mail_summarize_inbox,
            mail::mail_classify,
            mail::mail_prepare_draft,
            mail::mail_triage,
            mail::mail_triage_set,
            mail::mail_rule_propose,
            mail::mail_journal_clear,
            mail::mail_undo,
            mail::mail_newsletters,
            mail::mail_unsubscribe_bulk,
            mail::mail_unsubscribe_undo,
            mail::mail_plan_show,
            mail::mail_plan_test,
            mail::mail_plan_start,
            mail::mail_plan_cancel,
            mail::nativo::mail_contas,
            mail::nativo::mail_conectar_outlook,
            mail::nativo::mail_conectar_gmail,
            mail::nativo::mail_desconectar,
            save_settings,
            island_drag_start,
            island_drag_end,
            island_dock,
            set_system_languages,
            set_collapsed,
            fullscreen_set_pending,
            set_island_rect,
            set_island_menu_room,
            focus_window,
            reposition,
            fit_zoom,
            hub_shown,
            hub_sidebar_counts,
            list_monitors,
            open_url,
            quicklinks::list_quicklinks,
            quicklinks::save_quicklink,
            quicklinks::delete_quicklink,
            quicklinks::open_quicklink,
            open_gitlab,
            open_gitlab_url,
            open_gitea,
            open_gitea_url,
            open_in_vscode,
            open_session,
            launch::launch_agents,
            launch::launch_session,
            delegar::delegar_projetos_sincronizar,
            computer_use::computador_config,
            computer_use::computador_estado,
            computer_use::computador_ligar,
            computer_use::computador_apps,
            computer_use::computador_todos_apps,
            computer_use::computador_aprovacao,
            computer_use::computador_shift_direito,
            computer_use::computador_atalho_agente,
            computer_use::computador_modo_agente,
            computer_use::computador_diagnostico,
            web::web_config,
            web::web_estado,
            web::web_ligar,
            web::web_atalho_definir,
            web::web_modo_atalho_definir,
            web::web_dominios,
            web::web_todos_sites,
            web::web_radar_config,
            web::web_radar_config_salvar,
            web::web_diagnostico,
            web::web_abrir_navegador,
            web::web_navegador,
            web::web_navegador_definir,
            web::web_abrir_inspecao,
            web::web_firefox_conectar,
            web::web_firefox_estado,
            web::web_firefox_permitir,
            web::web_firefox_instalar,
            ajudantes::ajudantes_listar,
            ajudantes::ajudantes_gravar,
            ajudantes::ajudantes_remover,
            ajudantes::ajudantes_pastas,
            ajudantes::ajudantes_associar,
            ajudantes::ajudantes_escolher_pasta,
            ajudantes::ajudantes_atividade,
            ajudantes::ajudantes_propostas,
            ajudantes::ajudantes_descartar,
            ajudantes::ajudantes_publicar,
            ajudantes::ajudantes_abrir_pr,
            ajudantes::ajudantes_rodar_agora,
            launch::open_codex_session,
            launch::pick_folder,
            launch::drop_into_session,
            open_claude_desktop,
            open_focus_target,
            open_file_in_vscode,
            git::git_status,
            git::git_diff,
            hooks_status,
            agent_hooks_status,
            hooks_preview,
            hooks_apply,
            agent_hooks_list,
            agent_hooks_preview,
            agent_hooks_apply,
            agy_t3_accounts,
            agy_t3_preview,
            agy_t3_apply,
            status_line_preview,
            status_line_apply,
            codex_plan_usage,
            agy_plan_usage,
            agent_usage_read,
            openusage_cotas,
            approval_decision,
            #[cfg(windows)]
            permission_toast_show,
            #[cfg(windows)]
            plan_alert_toast_show,
            approval_answer,
            approval_ack,
            approval_decline,
            agy_approvals::agy_approvals_status,
            agy_approvals::agy_approvals_set_enabled,
            orca::orca_state,
            orca::orca_focus_terminal,
            log_line,
            chat_send,
            mochi_pending_questions,
            mochi_answer_question,
            mochi_cancel_question,
            chat_models,
            chatgpt_status,
            chatgpt_sign_in,
            chatgpt_activate,
            chatgpt_sign_out,
            google::google_status,
            google::google_save_client_config,
            google::google_pick_client_file,
            google::google_find_client_download,
            google::google_import_client_file,
            google::google_clear_client_config,
            google::google_sign_in,
            google::google_sign_out,
            google::google_set_weekly_backup,
            google::google_backup_now,
            google::google_restore_backup,
            google::google_agenda_snapshot,
            google::google_calendar_create_from_task,
            claude_api_models,
            local_connect,
            local_set_key,
            chat_rewind,
            chat_threads_state,
            chat_threads_list,
            chat_threads_search,
            chat_thread_load,
            chat_thread_create,
            chat_thread_rename,
            chat_thread_delete,
            ingest_file,
            secret_present,
            claude_ready,
            subscription_status,
            subscription_set,
            subscription_sign_in,
            gemini_auth_preview,
            gemini_auth_apply,
            secret_set,
            secret_clear,
            refresh_integration,
            github_refresh,
            backup::backup_criar,
            backup::backup_abrir,
            backup::backup_cancelar,
            backup::backup_restaurar,
            github_conta::github_conta_estado,
            github_conta::github_conta_repos,
            github_conta::github_conta_inventario,
            github_conta::github_conta_usar_gh,
            github_conta::github_conta_desconectar,
            github_conta::github_conta_entrar,
            github_prs::github_prs_abertas,
            github_prs::github_pr_pasta,
            github_prs::github_pr_agente,
            github_triagem::github_triagem_ler,
            mc_quadro::mc_quadro_ler,
            mc_quadro::mc_quadro_salvar_projeto,
            mc_quadro::mc_quadro_salvar_tarefa,
            mc_quadro::mc_quadro_reservar,
            mc_quadro::mc_quadro_liberar,
            mc_quadro::mc_quadro_dispensar_dep,
            mc_quadro::mc_quadro_marcar_revisao,
            mc_quadro::mc_quadro_marcar_testes_locais,
            mc_quadro::mc_quadro_aprovar_aceite,
            mc_quadro::mc_quadro_reabrir_aceite,
            mc_quadro::mc_quadro_marcar_release,
            mc_quadro::mc_quadro_marcar_teste_real,
            mc_quadro::mc_quadro_vincular_pr,
            mc_quadro::mc_quadro_concluir,
            mc_quadro::mc_quadro_solicitar_merge,
            mc_delegar::mc_delegar_listar,
            mc_delegar::mc_delegar_preparar,
            mc_delegar::mc_delegar_confirmar,
            mc_delegar::mc_delegar_reconciliar,
            mc_delegar::mc_delegar_preparar_transferencia,
            mc_delegar::mc_delegar_confirmar_transferencia,
            mc_delegar::mc_delegar_congelar,
            mc_delegar::mc_delegar_descongelar,
            mc_fila::mc_fila_ler,
            mc_fila::mc_fila_salvar_config,
            github_drafts::github_draft_repositories,
            github_drafts::github_create_draft,
            open_settings_window,
            take_pending_hub_page,
            open_hub_palette,
            trigger_shortcut,
            open_chat_with_prompt,
            set_paused,
            shortcuts_status,
            shortcuts_suspend,
            phone_link::phone_link_status,
            phone_link::phone_link_set_enabled,
            phone_link::phone_link_pairing,
            phone_link::phone_link_new_pairing,
            phone_link::phone_link_publish,
            phone_link::phone_link_publish_question,
            phone_link::phone_link_publish_prefs,
            phone_link::phone_answers_status,
            phone_link::phone_answers_set_enabled,
            phone_link::phone_diffs_status,
            phone_link::phone_diffs_set_enabled,
            phone_link::phone_link_send_diff,
            phone_link::phone_usage_status,
            phone_link::phone_usage_set_enabled,
            phone_link::phone_recap_status,
            phone_link::phone_recap_set_enabled,
            phone_link::phone_relay_status,
            phone_link::phone_relay_set,
            phone_link::phone_relay_set_access,
            phone_link::phone_link_publish_usage,
            phone_link::phone_link_publish_recap,
            phone_link::phone_services_status,
            phone_link::phone_services_set,
            phone_link::phone_link_publish_services,
            phone_link::phone_details_status,
            phone_link::phone_details_set_enabled,
            phone_link::phone_chat_status,
            phone_link::phone_chat_set_enabled,
            phone_link::phone_chat_set_models,
            recap::recap_history,
            recap::recap_prefs,
            recap::recap_set_enabled,
            recap::recap_set_hide_projects,
            recap::recap_mark_shown,
            recap::recap_clear,
            recap::recap_save_png,
            recap::recap_reveal_saved,
            desktop::desktop_mochi_info,
            desktop::desktop_mochi_pick_up,
            desktop::desktop_mochi_carry,
            desktop::desktop_mochi_carry_end,
            desktop::desktop_mochi_drag_begin,
            desktop::desktop_mochi_fly_out,
            desktop::desktop_mochi_fly_home,
            desktop::desktop_mochi_set_asleep,
            desktop::desktop_mochi_move_step,
            desktop::desktop_mochi_set_popover_open,
            sounds::custom_sounds,
            sounds::custom_sound,
            sounds::reveal_sounds_folder,
            sounds::reload_sounds,
            spotify::spotify_refresh,
            spotify::spotify_control,
            spotify::spotify_open,
            spotify::spotify_installed,
            avisos_windows::avisos_windows_island,
            avisos_windows::avisos_windows_settings,
            avisos_windows::avisos_windows_request_access,
            avisos_windows::avisos_windows_open_privacy,
            avisos_windows::avisos_windows_set_options,
            avisos_windows::avisos_windows_set_app,
            avisos_windows::avisos_windows_dismiss,
            avisos_windows::avisos_windows_copy,
            avisos_windows::avisos_quiet_state,
            music::music_refresh,
            music::music_control,
            music::music_lyrics,
            app_profiles::app_profiles_candidates,
            whatsapp::whatsapp_island,
            whatsapp::whatsapp_open,
            whatsapp::whatsapp_mark_all_read,
            whatsapp::whatsapp_close,
            whatsapp::whatsapp_open_app,
            whatsapp::whatsapp_send,
            whatsapp::whatsapp_ignore,
            whatsapp::whatsapp_ignored,
            whatsapp::whatsapp_unignore,
            whatsapp::whatsapp_settings,
            whatsapp::whatsapp_set_options,
            whatsapp::whatsapp_set_silence,
            whatsapp::whatsapp_save_gateway,
            whatsapp::whatsapp_test,
            whatsapp::whatsapp_install,
            whatsapp::pessoal::pessoal_settings,
            whatsapp::pessoal::pessoal_save,
            whatsapp::pessoal::pessoal_set_group,
            whatsapp::pessoal::pessoal_set_no_read,
            whatsapp::pessoal::pessoal_erase_all,
            whatsapp::pessoal::pessoal_test,
            whatsapp::pessoal::pessoal_qr,
            chat_proprio::chat_proprio_settings,
            chat_proprio::chat_proprio_set_enabled,
            chat_proprio::chat_proprio_set_pin,
            chat_proprio::chat_proprio_clear_pin,
            chat_proprio::chat_proprio_unlock,
            usage_today,
            agenda::agenda_view,
            agenda::agenda_island,
            agenda::agenda_join,
            clima::clima_estado,
            clima::clima_buscar,
            clima::clima_escolher,
            clima::clima_unidade,
            clima::clima_desligar,
            clima::clima_ler,
            agenda::agenda_proposals,
            agenda::agenda_propose_text,
            agenda::agenda_detect,
            agenda::agenda_dismiss,
            agenda::agenda_create,
            agenda::agenda_plan,
            agenda::agenda_plan_accept,
            orbit::orbit_board,
            orbit::orbit_set_root,
            orbit::orbit_detect,
            orbit::orbit_clients,
            orbit::orbit_open,
            orbit::orbit_complete,
            orbit::orbit_create,
            proativo::proativo_view,
            proativo::proativo_open_promises_summary,
            proativo::proativo_em_silencio,
            proativo::proativo_observacao,
            proativo::proativo_observacao_ligar,
            proativo::proativo_observacao_encerrar,
            proativo::proativo_observacao_abrir_pauta,
            proativo::broker::proativo_briefing_entregue,
            proativo::broker::proativo_marcar_briefing,
            proativo::broker::proativo_compromisso_entregue,
            proativo::broker::proativo_marcar_compromisso,
            proativo::broker::proativo_confirmar_entrega,
            proativo::broker::proativo_confirmacoes,
            proativo::broker::proativo_responder,
            proativo::permissoes::proativo_permissoes,
            proativo::permissoes::proativo_permitir_canal,
            proativo::proativo_dismiss,
            proativo::proativo_followup_draft,
            proativo::proativo_propose_routine,
            proativo::proativo_registrar,
            proativo::proativo_pode_avisar,
            proativo::proativo_regras,
            proativo::proativo_outcome_summary_7d,
            proativo::proativo_apagar_regra,
            proativo::proativo_religar,
            proativo::proativo_release_held,
            proativo::proativo_resume,
            proativo::proativo_promise_close,
            proativo::proativo_promise_date,
            proativo::proativo_promise_prepare_reply,
            proativo::proativo_open_promise,
            proativo::proativo_set_limit,
            proativo::proativo_set_followup_days,
            proativo::proativo_feedback,
            proativo::silencio::proativo_silencio_estado,
            proativo::silencio::proativo_silencio_definir,
            proativo::silencio::proativo_previa,
            proativo::missao::proativo_missoes,
            proativo::missao::proativo_missao_acao,
            proativo::missao::proativo_missao_de_rotina,
            proativo::proposta_hub::proativo_propostas,
            proativo::proposta_hub::proativo_proposta_editar,
            proativo::proposta_hub::proativo_proposta_aprovar,
            proativo::proposta_hub::proativo_proposta_recusar,
            proativo::proposta_hub::proativo_proposta_simular,
            proativo::proposta_hub::proativo_proposta_versoes,
            proativo::proposta_hub::proativo_proposta_comparar,
            proativo::proposta_hub::proativo_proposta_restaurar,
            proativo::memoria_hub::proativo_memoria,
            proativo::memoria_hub::proativo_memoria_celular,
            proativo::memoria_hub::proativo_memoria_criar,
            proativo::memoria_hub::proativo_memoria_corrigir,
            proativo::memoria_hub::proativo_memoria_confirmar,
            proativo::memoria_hub::proativo_memoria_esquecer,
            proativo::memoria_hub::proativo_memoria_esquecer_criterio,
            proativo::memoria_hub::proativo_memoria_esquecer_tudo,
            proativo::memoria_hub::proativo_memoria_fontes,
            proativo::memoria_hub::proativo_memoria_fonte_definir,
            proativo::escolha_hub::proativo_escolha,
            proativo::escolha_hub::proativo_escolha_fixar,
            proativo::escolha_hub::proativo_escolha_configurar,
            proativo::escolha_hub::proativo_conta_sugerida,
            proativo::escolha_hub::proativo_reserva,
            proativo::escolha_hub::proativo_reserva_definir,
            vigia::vigia_view,
            vigia::interesses::vigia_interesses,
            vigia::interesses::vigia_interesse_criar,
            vigia::interesses::vigia_interesse_acao,
            vigia::vigia_radar_amostra,
            vigia::vigia_set_summary,
            vigia::vigia_set_before,
            vigia::vigia_set_after,
            vigia::vigia_set_mc_resumo_pausado,
            vigia::vigia_add,
            vigia::vigia_update,
            vigia::vigia_set_enabled,
            vigia::vigia_set_interval,
            vigia::vigia_remove,
            vigia::vigia_check_now,
            vigia::vigia_test,
            vigia::vigia_summary_now,
            vigia::vigia_note_build,
            vigia::vigia_pauta_do_dia,
            vigia::vigia_pauta_cobrar_email,
            rotinas::rotinas_view,
            rotinas::rotinas_ler_frase,
            rotinas::rotinas_salvar,
            rotinas::rotinas_aprovar,
            rotinas::rotinas_apagar,
            rotinas::rotinas_proposta_aprovar,
            rotinas::rotinas_proposta_descartar,
            rotinas::rotinas_rodar,
            whatsapp::kanban::kanban_board,
            whatsapp::kanban::kanban_move,
            whatsapp::kanban::kanban_approve,
            delegar_quadro::kanban_open_session,
            painel::painel_expandir,
            painel::painel_tamanho,
            painel::painel_recolher,
            painel::painel_board,
            painel::painel_messages,
            painel::painel_wa_media,
            painel::painel_wa_live_media,
            painel::painel_wa_save_document,
            painel::painel_wa_avatar,
            painel::painel_wa_chats,
            painel::painel_wa_conversation,
            painel::painel_wa_generate,
            painel::painel_approve,
            painel::painel_move,
            painel::painel_orbit_cards,
            painel::painel_orbit_complete,
            painel::painel_orbit_reschedule,
            mail::painel::painel_mail_state,
            mail::painel::painel_mail_detail,
            mail::painel::painel_mail_reply,
            mail::painel::painel_mail_open,
            mail::painel::painel_mail_delete,
            mail::painel::painel_mail_desfazer,
            mail::quadro::kanban_mail_accounts,
            mail::quadro::kanban_mail_set_personal,
            mail::quadro::kanban_mail_reply,
            mail::quadro::kanban_mail_prepare_draft,
            mail::quadro::kanban_mail_cleanup,
            mail::quadro::kanban_mail_archive,
            mail::quadro::kanban_mail_undo,
            flow::flow_status,
            flow::flow_set_prefs,
            flow::flow_history,
            flow::flow_delete,
            flow::flow_restore_entry,
            flow::flow_purge_entry_audio,
            flow::flow_entry_audio,
            flow::flow_retranscribe_entry,
            flow::flow_clear,
            flow::flow_stats,
            flow::flow_words,
            flow::flow_set_words,
            flow::flow_snippets,
            flow::flow_set_snippets,
            flow::flow_styles,
            flow::flow_set_styles,
            flow::flow_modes_list,
            flow::flow_mode_save,
            flow::flow_mode_delete,
            flow::flow_mode_test,
            flow::flow_export_assets,
            flow::flow_preview_import,
            flow::flow_apply_import,
            flow::flow_cancel_import,
            flow::flow_running_apps,
            flow::flow_copy,
            flow::flow_expand_snippet,
            flow::flow_paste_again,
            flow::flow_check_cancel_key,
            flow::flow_mic_test_start,
            flow::flow_mic_test_stop,
            flow::flow_models_download,
            flow::flow_models_remove,
            flow::flow_models_cancel,
            flow::flow_models_diagnostic,
            flow::flow_dictation_diagnostic,
            flow::pill_state,
            flow::pill_hot,
            flow::pill_hover,
            flow::pill_drag_start,
            flow::pill_drag_end,
            flow::pill_set_edge,
            flow::pill_focus,
            flow::pill_action,
            notes::notes_state,
            notes::notes_list,
            notes::notes_get,
            notes::notes_search,
            notes::notes_start,
            notes::notes_idea,
            notes::notes_stop,
            notes::notes_create_text,
            notes::notes_add_comment,
            notes::notes_delete_comment,
            notes::notes_sync_older_status,
            notes::notes_enqueue_older_notes,
            notes::notes_generate_comments,
            notes::personas_state,
            notes::personas_import,
            notes::personas_toggle,
            notes::personas_delete,
            notes::personas_set_primary,
            notes::personas_set_comment_settings,
            notes::personas_reset_defaults,
            notes::personas_sync_adb,
            notes::notes_rename,
            notes::notes_rename_speaker,
            notes::notes_update_summary,
            notes::notes_update_key_points,
            notes::notes_add_todo,
            notes::notes_update_todo,
            notes::notes_delete_todo,
            notes::notes_update_line,
            notes::notes_templates_list,
            notes::notes_templates_save,
            notes::notes_templates_delete,
            notes::notes_toggle_todo,
            notes::notes_virar_tarefa,
            notes::notes_set_review,
            notes::notes_to_task,
            notes::notes_link,
            notes::notes_unlink,
            notes::notes_delete,
            notes::notes_restore,
            notes::notes_purge,
            notes::notes_empty_trash,
            notes::notes_summarize,
            notes::notes_retry,
            notes::notes_markdown,
            notes::notes_export,
            notes::notes_import_files,
            tasks::tasks_state,
            tasks::tasks_synced_conversations,
            tasks::ferramentas::chat_anexaveis,
            tasks::tasks_propose_from_text,
            tasks::tasks_voice_start,
            tasks::tasks_voice_stop,
            tasks::tasks_voice_cancel,
            tasks::tasks_confirm_proposal,
            tasks::tasks_update,
            tasks::tasks_toggle_done,
            tasks::tasks_snooze,
            tasks::tasks_delete,
            tasks::tasks_restore,
            tasks::tasks_bulk_reschedule,
            tasks::tasks_bulk_delete,
            tasks::tasks_bulk_restore,
            tasks::tasks_undo_complete,
            tasks::tasks_add_subtask,
            tasks::tasks_toggle_subtask,
            tasks::tasks_remove_subtask,
            tasks::tasks_save_shortcut_settings,
            tasks::tasks_open_page,
            tasks::tasks_preview_reminder,
            tasks::tasks_sync_now,
            tasks::tasks_resolve_conflict,
            voice::voice_done,
            voice::command::voice_command,
            voice::voice_stop,
            voice::voice_stop_fala,
            voice::voice_say_native,
            voice::voice_say_fala,
            falas::falas_instrucao_rodar,
            falas::falas_briefing_sintetizar,
            update::update_status,
            update::update_set_consent,
            update::update_check,
            update::update_shown,
            update::update_show,
            update::update_later,
            tray::tray_update_hint,
            update::update_dismiss,
            update::update_install,
            update::update_open_page,
            mochi::mochi_permissions_status,
            mochi::mochi_permissions_revoke,
            mochi::mochi_permissions_reset_default,
            mochi::mochi_audit_list,
            mochi::buttons::mochi_buttons,
            mochi::buttons::mochi_button_run,
            mochi::buttons::mochi_button_catalog,
            action_cards::action_cards_enabled,
            action_cards::action_cards_ci,
            action_cards::action_cards_demo_propose,
            action_cards::action_cards_get,
            action_cards::action_cards_decide,
            action_cards::action_cards_open_link,
            prepared_actions::prepared_actions_list,
            prepared_actions::prepared_actions_execute,
            prepared_actions::prepared_actions_dismiss,
            prepared_actions::prepared_actions_snooze,
            prepared_actions::prepared_actions_reprepare,
            prepared_actions::prepared_actions_confirm_task,
            mochi::mochi_audit_clear,
            mochi::mochi_cancel_execution,
            mochi::mochi_enqueue_message,
            mochi::mochi_remove_queued_message,
            mochi::mochi_interrupt_run,
            mochi_mcp_status,
            mochi_mcp_preview,
            mochi_mcp_apply,
            nanobot::nanobot_state,
            nanobot::nanobot_send,
            nanobot::nanobot_stop,
            nanobot::nanobot_clear,
            nanobot::nanobot_set_model,
            nanobot::nanobot_save_key,
            nanobot::nanobot_delete_key,
            nanobot::nanobot_login,
        ])
        .setup(move |app| {
            let handle = app.handle().clone();
            #[cfg(windows)]
            app.manage(permission_notifications::start(handle.clone()));
            #[cfg(windows)]
            app.manage(fullscreen::FullscreenControl::default());
            app.manage(nanobot::Nanobot::new());
            secrets::warm_up();
            // AP05: o silêncio salvo (concentração, privado, pausa global, retidos) volta na partida.
            proativo::silencio::carregar_na_partida();
            pausa_global::restore_on_startup();
            proativo::missao::carregar_na_partida();
            // AP02: os interesses do radar (e a fila retida) voltam na partida.
            vigia::interesses::carregar_na_partida();
            // NW-A.8: com o Firefox escolhido e o host registrado, o canal do Firefox volta sem UI.
            web::firefox_na_partida();
            // Uma vez: tira do cofre o que a placa ESP32 (removida) deixou. Fora da abertura, sem atrasá-la.
            std::thread::spawn(secrets::clear_esp32_leftovers_once);
            app.manage(phone_link::PhoneLink::new(handle.clone()));
            // Antes das janelas: a ilha pede as tarefas assim que carrega.
            tasks::setup(&handle);
            tray::build(&handle)?;
            // Before the island: see create_settings_window.
            create_settings_window(&handle);
            // Same rule for Mochi's desktop window and the dictation pill.
            desktop::setup(&handle);
            flow::pill::setup(&handle);

            if let Some(win) = island::window(&handle) {
                // Where Tauri takes the drop itself (Linux), its paths are the
                // ones ingest_file may copy (files.rs).
                let island_app = handle.clone();
                win.on_window_event(move |event| match event {
                    tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) => {
                        files::allow_dropped(paths.iter().map(|p| p.to_string_lossy().to_string()));
                    }
                    tauri::WindowEvent::ScaleFactorChanged { .. } => {
                        island::on_display_change(&island_app);
                    }
                    tauri::WindowEvent::Focused(true) => {
                        let app_focus = island_app.clone();
                        tauri::async_runtime::spawn(async move {
                            let _ = proativo::broker::flush_held_routine_notices(&app_focus).await;
                        });
                    }
                    _ => {}
                });
                platform::make_non_activating(&win);
                #[cfg(windows)]
                webview_drop::install(&handle);
                island::apply_geometry(&handle, &loaded.screen, None);
                let _ = win.show();
                #[cfg(windows)]
                fullscreen::start(
                    handle.clone(),
                    handle
                        .state::<fullscreen::FullscreenControl>()
                        .inner()
                        .clone(),
                );
            }
            gate.collapsed.store(false, Ordering::Relaxed);
            // Nothing drawn yet, so nothing takes the mouse until the page
            // reports the island's shape.
            if !platform::CURSOR_POLL {
                island::refresh_click_through(&handle, &gate);
            }
            gate.set_active(true);
            island::spawn_cursor_poll(handle.clone(), gate.clone());

            log::line(format!(
                "--- Coucou {} started ---",
                env!("CARGO_PKG_VERSION")
            ));
            flow::setup(&handle);
            notes::setup(&handle);
            google::setup(&handle);
            mochi::setup(&handle);
            rotinas::start(&handle);
            delegar::setup(&handle);
            computer_use::acao::setup(&handle);
            uso_agentes::setup(&handle);
            clipboard::setup(&handle);
            {
                let hook_handle = handle.clone();
                tauri::async_runtime::spawn_blocking(move || hooks::ensure_hook_exe(&hook_handle));
            }
            pipe::start(handle.clone());
            phone_link::start_if_enabled(&handle);
            integrations::start(handle.clone());
            mail::start(handle.clone());
            // Resumo e vigias (J9): o agendador só sobe se o dono deixou algo ligado.
            vigia::start(&handle);
            // Ponte do Orbit com a placa pelo relay: só trabalha com as quatro chaves salvas.
            orbit::ponte::start();
            spotify::sync(&handle, &loaded.active_integrations);
            music::sync(&handle, &loaded.active_integrations);
            app_profiles::sync(&handle, &loaded.app_profiles);
            click_hold::sync(&handle, loaded.click_through_hold);
            // WhatsApp (experimental): nothing runs unless it is turned on and its pill is active.
            whatsapp::start(&handle, &loaded.active_integrations);
            // Avisos do Windows: só lê depois do "Permitir" e com a leitura ligada; parado não gasta CPU.
            avisos_windows::start(&handle);
            shortcuts::apply(&handle, &loaded.shortcuts);
            // Hooks nativos do Windows (energia/wake, display/DPI e rede).
            platform::lifecycle::start(handle.clone());
            // New versions: nothing goes to GitHub until the user agrees (update.rs).
            update::start(handle.clone());
            if loaded.autostart {
                let manager = handle.autolaunch();
                if !manager.is_enabled().unwrap_or(false) {
                    // Login items written before 0.5 start Coucou without --autostart:
                    // writing it again adds it, so the window stays hidden at login.
                    let _ = manager.enable();
                }
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Coucou")
        .run(|app, event| {
            // Withdraw the phone link's announcement on the local network before the process ends.
            if let tauri::RunEvent::Exit = event {
                #[cfg(windows)]
                if let Some(toasts) = app.try_state::<permission_notifications::PermissionToasts>()
                {
                    permission_notifications::shutdown(&toasts);
                }
                platform::lifecycle::shutdown();
                #[cfg(windows)]
                fullscreen::shutdown();
                phone_link::stop_on_exit(app);
                mochi::shutdown(app);
                // Fechando o app: espera a limpeza, senão o texto da conversa ficaria no disco.
                sessao_agente::shutdown_all();
                if let Some(limpeza) = nanobot::shutdown(app) {
                    let _ = limpeza.join();
                }
                google::shutdown(app);
                notes::shutdown(app);
                tasks::shutdown(app);
                // GOWA started by Coucou stops with it; the conversations were only in memory.
                whatsapp::shutdown();
                mail::shutdown();
                clipboard::shutdown();
                proativo::silencio::shutdown();
                log::flush();
            }
        });
}

#[cfg(test)]
mod tests {
    use super::{diff_file, is_forge_instance_url, resolve_gitlab_url};

    #[test]
    fn resolve_gitlab_url_trims_and_falls_back_to_default() {
        assert_eq!(resolve_gitlab_url(None), "https://gitlab.com");
        assert_eq!(
            resolve_gitlab_url(Some(String::new())),
            "https://gitlab.com"
        );
        assert_eq!(
            resolve_gitlab_url(Some("   \t\n  ".into())),
            "https://gitlab.com"
        );
        assert_eq!(
            resolve_gitlab_url(Some("  https://git.example.com/team  ".into())),
            "https://git.example.com/team"
        );
    }

    #[test]
    fn forge_links_stay_on_the_configured_instance() {
        let instance = reqwest::Url::parse("https://git.example.com/team/").unwrap();
        assert!(is_forge_instance_url(
            &reqwest::Url::parse("https://git.example.com/team/me/project").unwrap(),
            &instance,
        ));
        assert!(!is_forge_instance_url(
            &reqwest::Url::parse("https://git.example.com/other/project").unwrap(),
            &instance,
        ));
        assert!(!is_forge_instance_url(
            &reqwest::Url::parse("https://evil.example/team/me/project").unwrap(),
            &instance,
        ));
    }

    #[test]
    fn only_an_existing_file_by_its_full_path_reaches_the_editor() {
        let dir = std::env::temp_dir().join(format!("coucou-diff-file-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("edited.ts");
        std::fs::write(&file, "x").unwrap();

        assert!(diff_file(&file.to_string_lossy()).is_some());
        // A folder, a missing file, a relative path or an option never pass.
        assert!(diff_file(&dir.to_string_lossy()).is_none());
        assert!(diff_file(&dir.join("missing.ts").to_string_lossy()).is_none());
        assert!(diff_file("edited.ts").is_none());
        assert!(diff_file("--help").is_none());
        assert!(diff_file("").is_none());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn resolve_focus_target_kind_maps_all_primary_pills() {
        assert_eq!(
            super::resolve_focus_target_kind("integration_mail"),
            super::FocusTargetKind::Mail
        );
        assert_eq!(
            super::resolve_focus_target_kind("agent_codex"),
            super::FocusTargetKind::Codex
        );
        assert_eq!(
            super::resolve_focus_target_kind("integration_claude"),
            super::FocusTargetKind::ClaudeCode
        );
        assert_eq!(
            super::resolve_focus_target_kind("agent_claude-desktop"),
            super::FocusTargetKind::ClaudeDesktop
        );
        assert_eq!(
            super::resolve_focus_target_kind("agent_antigravity"),
            super::FocusTargetKind::Antigravity
        );
        assert_eq!(
            super::resolve_focus_target_kind("agent_cursor"),
            super::FocusTargetKind::SessionOrFallback
        );
    }

    #[test]
    fn accepts_approval_decision_permits_always_only_when_mochi_allows_it() {
        assert!(super::accepts_approval_decision("allow", false));
        assert!(super::accepts_approval_decision("deny", false));
        assert!(!super::accepts_approval_decision("always", false));
        assert!(super::accepts_approval_decision("always", true));
        assert!(!super::accepts_approval_decision("other", true));
    }

    #[test]
    fn allows_triggered_shortcut_accepts_allowlisted_actions_and_rejects_unknown() {
        assert!(super::allows_triggered_shortcut("openMeuDia"));
        assert!(super::allows_triggered_shortcut("clipboardHistory"));
        assert!(super::allows_triggered_shortcut("openPalette"));
        assert!(super::allows_triggered_shortcut("openChat"));
        assert!(!super::allows_triggered_shortcut(""));
        assert!(!super::allows_triggered_shortcut("unknownAction"));
        assert!(!super::allows_triggered_shortcut("open-chat"));
    }

    #[test]
    fn browser_args_match_tauri_conf() {
        let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json"))
            .expect("valid tauri.conf.json");
        let windows = conf["app"]["windows"]
            .as_array()
            .expect("app.windows array in tauri.conf.json");
        assert!(
            !windows.is_empty(),
            "expected at least one window in tauri.conf.json"
        );
        for win in windows {
            let label = win["label"].as_str().unwrap_or("<unnamed>");
            let args = win["additionalBrowserArgs"]
                .as_str()
                .unwrap_or_else(|| panic!("window {label} missing additionalBrowserArgs"));
            assert_eq!(
                args,
                super::BROWSER_ARGS,
                "window {label} additionalBrowserArgs must match lib::BROWSER_ARGS"
            );
        }
    }

    #[test]
    fn hub_sidebar_counts_omits_zeros_and_matches_fallback_and_precedence_rules() {
        // All zeros serialize to an empty JSON object.
        let empty = super::compose_hub_sidebar_counts(0, 0, 0, 0, 0, 0, 0);
        assert_eq!(serde_json::to_value(&empty).unwrap(), serde_json::json!({}));

        // Kanban mail fallback when triage is 0, and delegated sessions take precedence over Codex history.
        let with_fallback = super::compose_hub_sidebar_counts(1, 2, 1, 3, 4, 0, 5);
        assert_eq!(
            serde_json::to_value(&with_fallback).unwrap(),
            serde_json::json!({
                "kanban": 4,
                "avisos": 3,
                "tasks": 4,
                "mailOverview": 2,
                "agents": 1
            })
        );

        // Mail triage count takes precedence over open mail cards; Codex active sessions used when no delegated sessions.
        let with_triage_and_codex = super::compose_hub_sidebar_counts(0, 1, 0, 0, 0, 3, 2);
        assert_eq!(
            serde_json::to_value(&with_triage_and_codex).unwrap(),
            serde_json::json!({
                "kanban": 1,
                "mailOverview": 3,
                "agents": 2
            })
        );
    }

    #[test]
    fn hub_sidebar_counts_task_deduplication_matches_compute_sidebar_counts() {
        use crate::tasks::model::{TodoItem, TodoPriority};

        let make_task =
            |id: &str, due_date: Option<&str>, priority: TodoPriority, done: bool| TodoItem {
                id: id.into(),
                text: "tarefa".into(),
                due: String::new(),
                due_date: due_date.map(str::to_string),
                due_time: None,
                time_zone: "America/Sao_Paulo".into(),
                alert_minutes: 0,
                priority,
                tags: Vec::new(),
                subtasks: Vec::new(),
                recurrence: None,
                series_id: None,
                done,
                created_at: "2026-12-14T08:00:00Z".into(),
                done_at: None,
                snoozed_until: None,
                source: None,
                source_stale: false,
                original_due_date: None,
                rollover_count: 0,
                last_rollover_at: None,
                version: 1,
                deleted_at: None,
            };

        let mut tombstoned =
            make_task("t-deleted", Some("2026-12-14"), TodoPriority::Urgent, false);
        tombstoned.deleted_at = Some("2026-12-14T09:00:00Z".into());

        let items = vec![
            // Overdue + urgent -> counted once.
            make_task("t1", Some("2026-12-13"), TodoPriority::Urgent, false),
            // Today + urgent -> counted once.
            make_task("t2", Some("2026-12-14"), TodoPriority::Urgent, false),
            // Unscheduled urgent -> counted once.
            make_task("t3", None, TodoPriority::Urgent, false),
            // Future normal -> excluded.
            make_task("t4", Some("2026-12-20"), TodoPriority::Normal, false),
            // Done today + urgent -> excluded.
            make_task("t5", Some("2026-12-14"), TodoPriority::Urgent, true),
            // Invalid due_date normal -> excluded.
            make_task("t6", Some("not-a-date"), TodoPriority::Normal, false),
            // Tombstoned -> excluded.
            tombstoned,
        ];

        assert_eq!(crate::tasks::count_pending_tasks(&items, "2026-12-14"), 3);
    }

    #[test]
    fn open_chat_with_prompt_respeita_pausa_global_sem_levantar_a_pausa() {
        let codigo = include_str!("lib.rs");
        let prod = codigo.split("#[cfg(test)]").next().unwrap_or(codigo);
        let corpo = prod
            .split("fn open_chat_with_prompt(")
            .nth(1)
            .expect("comando open_chat_with_prompt presente")
            .split("\npub fn run()")
            .next()
            .unwrap_or_default();
        assert!(
            corpo.contains("pausa_global::is_paused()"),
            "open_chat_with_prompt deve recusar com a Lúmen pausada"
        );
        assert!(
            !corpo.contains("set_paused"),
            "open_chat_with_prompt não pode levantar a pausa global"
        );
    }
}
