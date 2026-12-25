// Claude Code hook installation.
//
// The rule from CLAUDE.md is strict and is followed to the letter:
// read %USERPROFILE%\.claude\settings.json, take a dated backup, merge without
// touching anybody else's hooks, show the diff, and write only after an explicit
// click. Uninstall removes Coucou's entries and nothing else.
//
// The command is only the quoted exe path in forward slashes plus the event name:
// on Windows Claude Code runs hook commands through Git Bash, and anything with
// PowerShell or cmd in it breaks.
//
// Reading, the diff, the backup and the write itself live in config_file.rs,
// shared with every other agent's installer (agents.rs).

use std::path::{Path, PathBuf};

use crate::agents::{self, Shell};
use crate::config_file::{self, FileEdit};
use crate::{platform, settings};
use serde::Serialize;
use serde_json::{json, Map, Value};
use tauri::{AppHandle, Manager};

/// Every event the island reacts to, with the hook timeout written to settings.json.
/// PermissionRequest waits for a human, so it gets the decision timeout + 10 s.
pub const HOOK_EVENTS: &[(&str, u64)] = &[
    ("SessionStart", 10),
    ("SessionEnd", 10),
    ("UserPromptSubmit", 10),
    ("PreToolUse", 10),
    ("PostToolUse", 10),
    ("PostToolUseFailure", 10),
    ("PermissionRequest", 120),
    ("Notification", 10),
    ("Stop", 10),
    ("StopFailure", 10),
    ("SubagentStart", 10),
    ("SubagentStop", 10),
    // Compacting the conversation: the session row says "Trabalhando" meanwhile.
    ("PreCompact", 10),
    ("PostCompact", 10),
];

/// Marker that identifies a Coucou entry inside settings.json.
const MARKER: &str = "coucou-hook";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HookStatus {
    pub installed: bool,
    /// Coucou's status line relay (plan usage) is the one in settings.json.
    pub plan_relay_installed: bool,
    pub settings_path: String,
    pub hook_path: String,
    pub hook_ready: bool,
    pub relay_error: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HookPreview {
    pub diff: String,
    pub backup: String,
    pub settings_path: String,
    /// Identifies the bytes this diff was computed from; handed back to `write`
    /// so we only ever apply what the user actually looked at.
    pub fingerprint: String,
}

pub fn settings_path() -> PathBuf {
    claude_dir(std::env::var_os("CLAUDE_CONFIG_DIR"), &platform::home_dir()).join("settings.json")
}

/// Claude Code's own folder: `CLAUDE_CONFIG_DIR` when the user moved it there,
/// as Claude Code itself reads it, otherwise `~/.claude`. Hooks written
/// anywhere else are never run.
fn claude_dir(config_dir: Option<std::ffi::OsString>, home: &std::path::Path) -> PathBuf {
    match config_dir {
        Some(dir) if !dir.is_empty() => PathBuf::from(dir),
        _ => home.join(".claude"),
    }
}

/// The settings as they are, or an empty object when we cannot tell. Only for
/// read-only paths like `status()`, which must never fail loudly; anything that
/// writes goes through `config_file`, which surfaces the error instead.
fn read_settings_lossy_at(path: &Path) -> Value {
    config_file::read(path)
        .ok()
        .and_then(|bytes| config_file::parse_json(bytes.as_deref(), "settings.json").ok())
        .unwrap_or_else(|| json!({}))
}

/// On Windows Claude Code runs hook commands through Git Bash; on Linux through
/// `sh`. Either way the relay path is one quoted shell word.
fn hook_command(event: &str) -> String {
    agents::relay_command(Shell::Sh, event)
}

fn entry_is_ours(entry: &Value) -> bool {
    entry
        .get("hooks")
        .and_then(Value::as_array)
        .map(|hooks| {
            hooks.iter().any(|h| {
                h.get("command")
                    .and_then(Value::as_str)
                    .map(|c| c.contains(MARKER))
                    .unwrap_or(false)
            })
        })
        .unwrap_or(false)
}

/// The status line in settings.json is Coucou's relay (old installs wrote
/// `coucou-hook StatusLine`, new ones `coucou-hook --statusline`; both match).
fn status_line_is_ours(v: &Value) -> bool {
    v.get("command")
        .and_then(Value::as_str)
        .is_some_and(|c| c.contains(MARKER))
}

/// Settings with Coucou's hooks added; everything else is left untouched. A
/// `hooks` (or one of its events) that is not what Claude Code documents is
/// refused rather than replaced.
fn merged(existing: &Value) -> Result<Value, String> {
    let mut root = existing.as_object().cloned().unwrap_or_default();
    let mut hooks = match root.get("hooks") {
        None => Map::new(),
        Some(Value::Object(h)) => h.clone(),
        Some(_) => return Err(unexpected("\"hooks\"")),
    };

    for (event, timeout) in HOOK_EVENTS {
        let mut list = match hooks.get(*event) {
            None => Vec::new(),
            Some(Value::Array(list)) => list.clone(),
            Some(_) => return Err(unexpected(&format!("\"hooks\".\"{event}\""))),
        };
        list.retain(|entry| !entry_is_ours(entry));
        list.push(json!({
            "hooks": [{
                "type": "command",
                "command": hook_command(event),
                "timeout": timeout,
            }]
        }));
        hooks.insert((*event).to_string(), Value::Array(list));
    }

    root.insert("hooks".into(), Value::Object(hooks));
    Ok(Value::Object(root))
}

fn unexpected(what: &str) -> String {
    crate::i18n::tf(
        "settings.json: {what} has an unexpected type — Coucou has not touched it.",
        &[("what", what)],
    )
}

/// Settings with every Coucou entry removed, and nothing else changed.
fn without_ours(existing: &Value) -> Result<Value, String> {
    let mut root = existing.as_object().cloned().unwrap_or_default();
    let hooks = match root.get("hooks") {
        None => return Ok(Value::Object(root)),
        Some(Value::Object(h)) => h.clone(),
        Some(_) => return Err(unexpected("\"hooks\"")),
    };
    let mut out = Map::new();
    for (event, value) in hooks {
        match value.as_array() {
            Some(list) => {
                let kept: Vec<Value> = list.iter().filter(|e| !entry_is_ours(e)).cloned().collect();
                if !kept.is_empty() {
                    out.insert(event, Value::Array(kept));
                }
            }
            None => {
                out.insert(event, value);
            }
        }
    }
    if out.is_empty() {
        root.remove("hooks");
    } else {
        root.insert("hooks".into(), Value::Object(out));
    }
    Ok(Value::Object(root))
}

fn edits_at(path: PathBuf, install: bool) -> Vec<FileEdit<'static>> {
    vec![FileEdit {
        path,
        edit: config_file::json_edit("settings.json".into(), move |current| {
            if install {
                merged(current).map(Some)
            } else {
                without_ours(current).map(Some)
            }
        }),
    }]
}

// ── Public API ────────────────────────────────────────────────────────────────

pub fn status() -> HookStatus {
    status_at(&settings_path())
}

fn status_at(path: &Path) -> HookStatus {
    let current = read_settings_lossy_at(path);
    let installed = current
        .get("hooks")
        .and_then(Value::as_object)
        .map(|hooks| {
            hooks
                .values()
                .filter_map(Value::as_array)
                .flatten()
                .any(entry_is_ours)
        })
        .unwrap_or(false);
    let hook_path = settings::hook_exe_path();
    HookStatus {
        installed,
        plan_relay_installed: plan_relay_installed(&current),
        settings_path: path.to_string_lossy().to_string(),
        hook_ready: hook_path.exists(),
        hook_path: hook_path.to_string_lossy().to_string(),
        relay_error: crate::pipe::relay_error(),
    }
}

pub fn preview(install: bool) -> Result<HookPreview, String> {
    preview_at(settings_path(), install)
}

fn preview_at(path: PathBuf, install: bool) -> Result<HookPreview, String> {
    Ok(plan_to_preview(config_file::preview(&edits_at(
        path, install,
    ))?))
}

fn plan_to_preview(plan: config_file::Plan) -> HookPreview {
    HookPreview {
        diff: plan.diff,
        backup: plan.backup,
        settings_path: plan.path,
        fingerprint: plan.fingerprint,
    }
}

/// Writes the merged (or cleaned) settings after taking a dated backup, and
/// returns where the backup went ("" when there was no file to back up).
///
/// `fingerprint` is the one the preview was computed from: a settings.json that
/// changed in between is refused rather than overwritten (see config_file).
pub fn write(install: bool, fingerprint: &str) -> Result<String, String> {
    write_at(settings_path(), install, fingerprint)
}

fn write_at(path: PathBuf, install: bool, fingerprint: &str) -> Result<String, String> {
    let backups = config_file::apply(&edits_at(path, install), fingerprint)?;
    Ok(backups
        .first()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default())
}

// ── Status line (plan usage) ──────────────────────────────────────────────────
//
// Claude Code runs one `statusLine` command and hands it the plan limits. Coucou
// puts its relay there; a status line the user already had is kept in
// statusline-previous.json in local_dir() (outside bin/, surviving uninstaller),
// and the relay still runs it, so it keeps working. Installing and removing it
// is separate from the hooks, and goes through the same hardened writer
// (config_file.rs): strict read, diff, fingerprint, dated backup, then the write.

/// Where the user's own status line waits while the relay stands in for it.
pub fn status_line_previous_path() -> PathBuf {
    settings::local_dir().join("statusline-previous.json")
}

/// Where releases up to 0.5.7 kept it: in bin/, which the uninstaller wipes.
fn legacy_status_line_previous_path() -> PathBuf {
    settings::hook_exe_path().with_file_name("statusline-previous.json")
}

fn read_status_line_previous_from(primary: &Path, legacy: &Path) -> Option<Value> {
    let bytes = std::fs::read(primary)
        .or_else(|_| std::fs::read(legacy))
        .ok()?;
    serde_json::from_slice::<Value>(&bytes)
        .ok()
        .filter(Value::is_object)
}

fn read_status_line_previous() -> Option<Value> {
    read_status_line_previous_from(
        &status_line_previous_path(),
        &legacy_status_line_previous_path(),
    )
}

/// Moves a saved status line out of bin/ (#855), so an install made before
/// the move is protected too. Never replaces a copy already at `new`.
fn migrate_status_line_previous(legacy: &Path, new: &Path) {
    if legacy.is_file() && !new.exists() && std::fs::rename(legacy, new).is_ok() {
        crate::log::line("moved statusline-previous.json out of bin/");
    }
}

/// True when the `statusLine` in settings.json is Coucou's relay.
pub fn plan_relay_installed(settings: &Value) -> bool {
    settings.get("statusLine").is_some_and(status_line_is_ours)
}

/// `statusLine` as it reads after installing or removing the relay. `None`: the
/// key goes. Installing swaps only `command`, so `padding`, `refreshInterval`
/// and the rest of the user's status line stay as they were.
fn status_line_after(
    existing: Option<&Value>,
    install: bool,
    previous: Option<&Value>,
) -> Option<Value> {
    if install {
        let mut sl = existing
            .filter(|v| v.is_object())
            .cloned()
            .unwrap_or_else(|| json!({}));
        let obj = sl.as_object_mut().expect("an object");
        obj.entry("type").or_insert_with(|| json!("command"));
        obj.insert("command".into(), json!(hook_command("--statusline")));
        Some(sl)
    } else if existing.is_some_and(status_line_is_ours) {
        previous.cloned()
    } else {
        existing.cloned() // not ours any more (the user changed it): leave it alone
    }
}

fn status_line_settings(
    current: &Value,
    install: bool,
    previous: Option<&Value>,
) -> Result<Value, String> {
    let mut root = current.as_object().cloned().unwrap_or_default();
    // A statusLine that is not an object is something we do not understand:
    // refuse rather than replace it.
    if install && root.get("statusLine").is_some_and(|v| !v.is_object()) {
        return Err(unexpected("\"statusLine\""));
    }
    match status_line_after(root.get("statusLine"), install, previous) {
        Some(sl) => root.insert("statusLine".into(), sl),
        None => root.remove("statusLine"),
    };
    Ok(Value::Object(root))
}

fn ensure_hook_ready_for_install(install: bool, hook_exe: &Path) -> Result<(), String> {
    if install && !hook_exe.exists() {
        return Err(crate::i18n::t(
            "The relay isn't installed yet. Restart Coucou.",
        ));
    }
    Ok(())
}

fn status_line_edits_at(
    path: PathBuf,
    install: bool,
    previous: Option<Value>,
) -> Vec<FileEdit<'static>> {
    vec![FileEdit {
        path,
        edit: config_file::json_edit("settings.json".into(), move |current| {
            Ok(Some(status_line_settings(
                current,
                install,
                previous.as_ref(),
            )?))
        }),
    }]
}

/// The diff the user has to look at before the relay goes in or out.
pub fn status_line_preview(install: bool) -> Result<HookPreview, String> {
    status_line_preview_at(
        settings_path(),
        &settings::hook_exe_path(),
        install,
        read_status_line_previous(),
    )
}

fn status_line_preview_at(
    path: PathBuf,
    hook_exe: &Path,
    install: bool,
    previous: Option<Value>,
) -> Result<HookPreview, String> {
    ensure_hook_ready_for_install(install, hook_exe)?;
    Ok(plan_to_preview(config_file::preview(
        &status_line_edits_at(path, install, previous),
    )?))
}

/// Installs or removes the relay, after the same backup and fingerprint checks as
/// the hooks. Installing first saves a status line of the user's own, removing
/// puts it back (or removes the key if there was none).
pub fn status_line_write(install: bool, fingerprint: &str) -> Result<String, String> {
    status_line_write_at(
        settings_path(),
        &settings::hook_exe_path(),
        &status_line_previous_path(),
        &legacy_status_line_previous_path(),
        install,
        fingerprint,
    )
}

fn status_line_write_at(
    path: PathBuf,
    hook_exe: &Path,
    previous_path: &Path,
    legacy_previous_path: &Path,
    install: bool,
    fingerprint: &str,
) -> Result<String, String> {
    ensure_hook_ready_for_install(install, hook_exe)?;
    let before = config_file::read(&path)
        .and_then(|bytes| config_file::parse_json(bytes.as_deref(), "settings.json"))?;
    let previous = read_status_line_previous_from(previous_path, legacy_previous_path);
    let own = before
        .get("statusLine")
        .filter(|v| !status_line_is_ours(v))
        .cloned();
    let saved = match (install, own.as_ref()) {
        (true, Some(own)) => {
            save_status_line_previous_to(previous_path, own).map_err(|_| {
                crate::i18n::t("Could not save your current status line next to the relay; nothing was changed.")
            })?;
            true
        }
        _ => false,
    };
    let result = config_file::apply(&status_line_edits_at(path, install, previous), fingerprint);
    match &result {
        // Back in settings.json: the saved copy has done its job.
        Ok(_) if !install => {
            let _ = std::fs::remove_file(previous_path);
            let _ = std::fs::remove_file(legacy_previous_path);
        }
        // Nothing was written: do not leave a stale copy behind.
        Err(_) if saved => {
            let _ = std::fs::remove_file(previous_path);
            let _ = std::fs::remove_file(legacy_previous_path);
        }
        _ => {}
    }
    let backups = result?;
    Ok(backups
        .first()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default())
}

fn save_status_line_previous_to(path: &Path, status_line: &Value) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    config_file::write_like(path, path, config_file::pretty(status_line).as_bytes())
}

/// Copies the relay into the legacy path in the local data dir's
/// bin/ on launch. In a bundled install it comes from the app resources; in
/// `tauri dev` it sits next to the app binary in the workspace target directory.
///
/// Every candidate is tried rather than just the first, because getting this
/// wrong is silent and fatal: `resources` used to be a glob, which made NSIS
/// mirror the source path into `_up_\target\release\`, no candidate matched, and
/// the relay was simply never installed. It only looked healthy on a developer
/// machine, where a leftover copy from `tauri dev` was already sitting in bin/.
pub fn ensure_hook_exe(app: &AppHandle) {
    let dest = settings::hook_exe_path();
    let Some(dir) = dest.parent() else { return };
    // Nobody else may swap the relay Claude Code runs: its folder is ours only.
    if platform::ensure_private_dir(&settings::local_dir()).is_err()
        || platform::ensure_private_dir(dir).is_err()
    {
        return;
    }
    migrate_status_line_previous(
        &legacy_status_line_previous_path(),
        &status_line_previous_path(),
    );

    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(p) = app.path().resolve(
        platform::HOOK_RESOURCE,
        tauri::path::BaseDirectory::Resource,
    ) {
        candidates.push(p);
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            candidates.push(parent.join(platform::HOOK_RESOURCE));
            // Installed build, then `tauri dev` (target/debug) next to the
            // release hook the pre-build step produces.
            candidates.push(parent.join(platform::HOOK_EXE));
            candidates.push(parent.join("../release").join(platform::HOOK_RESOURCE));
            candidates.push(parent.join("../release").join(platform::HOOK_EXE));
            // Belt and braces: where the old glob form used to land it.
            candidates.push(
                parent
                    .join("_up_/target/release")
                    .join(platform::HOOK_RESOURCE),
            );
            candidates.push(parent.join("_up_/target/release").join(platform::HOOK_EXE));
        }
    }

    let tried: Vec<String> = candidates.iter().map(|p| p.display().to_string()).collect();
    let Some(src) = candidates.into_iter().find(|p| p.exists()) else {
        crate::log::line(format!(
            "{} not found — Claude Code hooks cannot work. Looked in: {}",
            platform::HOOK_EXE,
            tried.join(", ")
        ));
        return;
    };
    install_relay(&src, &dest);
}

fn file_sha256(path: &Path) -> Option<[u8; 32]> {
    use std::io::Read;
    let mut file = std::fs::File::open(path).ok()?;
    let mut ctx = ring::digest::Context::new(&ring::digest::SHA256);
    let mut buf = [0u8; 8192];
    loop {
        let n = file.read(&mut buf).ok()?;
        if n == 0 {
            break;
        }
        ctx.update(&buf[..n]);
    }
    let mut out = [0u8; 32];
    out.copy_from_slice(ctx.finish().as_ref());
    Some(out)
}

fn install_relay(src: &Path, dest: &Path) {
    let same = matches!((file_sha256(src), file_sha256(dest)), (Some(a), Some(b)) if a == b);
    remove_old_relays(dest);
    if same || std::fs::copy(src, dest).is_ok() {
        return;
    }
    // A relay in use cannot be overwritten — every agent session keeps its
    // `--mcp` one running — but Windows lets it be renamed. The new one is
    // written beside it, the old one steps aside and the new one takes its name.
    let temp = dest.with_extension(format!("new-{}", std::process::id()));
    let old = dest.with_extension(format!("old-{}", std::process::id()));
    let result = std::fs::copy(src, &temp).and_then(|_| {
        if dest.exists() {
            std::fs::rename(dest, &old)?;
        }
        std::fs::rename(&temp, dest).inspect_err(|_| {
            let _ = std::fs::rename(&old, dest);
        })
    });
    if let Err(err) = result {
        let _ = std::fs::remove_file(&temp);
        crate::log::line(format!("could not install {}: {err}", platform::HOOK_EXE));
    }
}

/// Relays set aside by earlier updates; one still running stays until next launch.
fn remove_old_relays(dest: &Path) {
    let (Some(dir), Some(stem)) = (dest.parent(), dest.file_stem().and_then(|s| s.to_str())) else {
        return;
    };
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let prefix = format!("{stem}.old-");
    for entry in entries.flatten() {
        if entry
            .file_name()
            .to_str()
            .is_some_and(|n| n.starts_with(&prefix))
        {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn a_relay_that_is_running_is_still_replaced() {
        let dir = std::env::temp_dir().join(format!("coucou-relay-swap-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let dest = dir.join("coucou-hook.exe");
        let src = dir.join("new-relay.exe");
        let system =
            std::path::PathBuf::from(std::env::var("SystemRoot").unwrap()).join("System32");
        std::fs::copy(system.join("ping.exe"), &dest).unwrap();
        std::fs::copy(system.join("whoami.exe"), &src).unwrap();
        // The old relay is running, as the agents' `--mcp` ones always are.
        let mut running = std::process::Command::new(&dest)
            .args(["-n", "30", "127.0.0.1"])
            .stdout(std::process::Stdio::null())
            .spawn()
            .unwrap();
        install_relay(&src, &dest);
        let swapped = std::fs::read(&dest).unwrap() == std::fs::read(&src).unwrap();
        let _ = running.kill();
        let _ = running.wait();
        assert!(
            swapped,
            "the new relay must take the name while the old one runs"
        );
        // Once nothing runs it, the set-aside copy goes on the next launch.
        install_relay(&src, &dest);
        let left: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name())
            .collect();
        assert_eq!(left.len(), 2, "{left:?}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_saved_status_line_moves_out_of_bin_without_replacing_a_newer_one() {
        let dir =
            std::env::temp_dir().join(format!("coucou-statusline-migrate-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("bin")).unwrap();
        let (legacy, new) = (
            dir.join("bin").join("statusline-previous.json"),
            dir.join("statusline-previous.json"),
        );
        std::fs::write(&legacy, b"{\"command\":\"old\"}").unwrap();
        migrate_status_line_previous(&legacy, &new);
        assert!(!legacy.exists());
        assert_eq!(std::fs::read(&new).unwrap(), b"{\"command\":\"old\"}");
        // A copy already outside bin/ wins: the legacy one is left alone.
        std::fs::write(&legacy, b"{\"command\":\"stale\"}").unwrap();
        migrate_status_line_previous(&legacy, &new);
        assert_eq!(std::fs::read(&new).unwrap(), b"{\"command\":\"old\"}");
        assert!(legacy.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_hooks_leave_the_status_line_alone() {
        let theirs = json!({ "statusLine": { "type": "command", "command": "~/bin/my-line" } });
        assert_eq!(merged(&theirs).unwrap()["statusLine"], theirs["statusLine"]);
        assert_eq!(
            without_ours(&theirs).unwrap()["statusLine"],
            theirs["statusLine"]
        );
        assert!(merged(&json!({})).unwrap().get("statusLine").is_none());
    }

    #[test]
    fn the_relay_takes_the_status_line_and_keeps_the_users_other_fields() {
        // None yet: ours is added.
        let fresh = status_line_settings(&json!({ "model": "opus" }), true, None).unwrap();
        assert!(status_line_is_ours(&fresh["statusLine"]));
        assert_eq!(fresh["statusLine"]["type"], "command");
        assert_eq!(fresh["model"], "opus");

        // Their own: only the command is swapped; padding and refresh stay.
        let own = json!({ "statusLine": { "type": "command", "command": "~/bin/my-line", "padding": 2, "refreshInterval": 5 } });
        let taken = status_line_settings(&own, true, None).unwrap();
        assert!(status_line_is_ours(&taken["statusLine"]));
        assert_eq!(taken["statusLine"]["padding"], 2);
        assert_eq!(taken["statusLine"]["refreshInterval"], 5);

        // Installing again keeps ours and its extra fields.
        let again = status_line_settings(&taken, true, None).unwrap();
        assert_eq!(again["statusLine"]["padding"], 2);
        assert!(status_line_is_ours(&again["statusLine"]));
    }

    #[test]
    fn removing_the_relay_restores_what_was_there_and_never_touches_anything_else() {
        let previous = json!({ "type": "command", "command": "~/bin/my-line", "padding": 2 });
        let ours = status_line_settings(&json!({}), true, None).unwrap();

        // There was one before: it comes back exactly.
        assert_eq!(
            status_line_settings(&ours, false, Some(&previous)).unwrap()["statusLine"],
            previous
        );
        // There was none: the key goes.
        assert!(status_line_settings(&ours, false, None)
            .unwrap()
            .get("statusLine")
            .is_none());
        // The user changed it since: not ours, so untouched.
        let theirs = json!({ "statusLine": { "type": "command", "command": "~/bin/other" } });
        assert_eq!(
            status_line_settings(&theirs, false, Some(&previous)).unwrap()["statusLine"],
            theirs["statusLine"]
        );
        // A statusLine we do not understand is refused, never replaced.
        assert!(status_line_settings(&json!({ "statusLine": "echo hi" }), true, None).is_err());
    }

    #[test]
    fn status_line_install_requires_hook_exe_but_uninstall_still_works() {
        let tmp = std::env::temp_dir().join(format!(
            "coucou-statusline-hook-ready-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(tmp.join(".claude")).unwrap();

        let path = tmp.join(".claude").join("settings.json");
        let missing_hook = tmp.join("bin").join("coucou-hook.exe");
        let prev_path = tmp.join("statusline-previous.json");
        let legacy_prev_path = tmp.join("bin").join("statusline-previous.json");
        let original = r#"{"statusLine":{"type":"command","command":"~/bin/my-line"}}"#;
        std::fs::write(&path, original).unwrap();

        let expected_err = crate::i18n::t("The relay isn't installed yet. Restart Coucou.");
        let preview_err =
            status_line_preview_at(path.clone(), &missing_hook, true, None).unwrap_err();
        assert_eq!(preview_err, expected_err);

        let write_err = status_line_write_at(
            path.clone(),
            &missing_hook,
            &prev_path,
            &legacy_prev_path,
            true,
            "any-fingerprint",
        )
        .unwrap_err();
        assert_eq!(write_err, expected_err);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), original);
        assert!(!prev_path.exists());

        // Once the relay exists, install preview and write succeed.
        std::fs::create_dir_all(missing_hook.parent().unwrap()).unwrap();
        std::fs::write(&missing_hook, b"relay").unwrap();
        let install_plan = status_line_preview_at(path.clone(), &missing_hook, true, None).unwrap();
        status_line_write_at(
            path.clone(),
            &missing_hook,
            &prev_path,
            &legacy_prev_path,
            true,
            &install_plan.fingerprint,
        )
        .unwrap();
        let after_install: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert!(plan_relay_installed(&after_install));

        // Even if the relay binary is later removed, uninstall preview and write still work.
        std::fs::remove_file(&missing_hook).unwrap();
        let saved_prev = read_status_line_previous_from(&prev_path, &legacy_prev_path);
        let uninstall_plan =
            status_line_preview_at(path.clone(), &missing_hook, false, saved_prev).unwrap();
        status_line_write_at(
            path.clone(),
            &missing_hook,
            &prev_path,
            &legacy_prev_path,
            false,
            &uninstall_plan.fingerprint,
        )
        .unwrap();
        let after_uninstall: Value =
            serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert!(!plan_relay_installed(&after_uninstall));
        assert_eq!(
            after_uninstall["statusLine"]["command"],
            json!("~/bin/my-line")
        );

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn merging_keeps_every_other_setting_and_every_foreign_hook() {
        let existing = serde_json::json!({
            "model": "claude-opus-5",
            "theme": "dark",
            "enabledPlugins": ["a", "b"],
            "hooks": {
                "PreToolUse": [
                    { "hooks": [{ "type": "command", "command": "someone-elses-tool.exe" }] }
                ],
                "SomeEventWeDoNotTouch": [
                    { "hooks": [{ "type": "command", "command": "keep-me.exe" }] }
                ]
            }
        });

        let after = merged(&existing).unwrap();
        assert_eq!(after["model"], "claude-opus-5");
        assert_eq!(after["theme"], "dark");
        assert_eq!(after["enabledPlugins"], serde_json::json!(["a", "b"]));

        let pre = after["hooks"]["PreToolUse"].as_array().unwrap();
        assert!(
            pre.iter().any(|e| serde_json::to_string(e)
                .unwrap()
                .contains("someone-elses-tool.exe")),
            "another tool's hook was dropped"
        );
        assert!(pre.iter().any(entry_is_ours), "our own hook was not added");
        assert!(after["hooks"]["SomeEventWeDoNotTouch"].is_array());

        // Installing twice still leaves one entry of ours per event. (Compared
        // by count: another test points HOME elsewhere meanwhile, which moves
        // the relay path.)
        let twice = merged(&after).unwrap();
        assert_eq!(
            twice["hooks"]["PreToolUse"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|e| entry_is_ours(e))
                .count(),
            1
        );

        // And removing ours puts it back exactly as it was.
        let cleaned = without_ours(&after).unwrap();
        assert_eq!(cleaned, existing);
    }

    #[test]
    fn values_of_an_unexpected_type_are_refused_not_replaced() {
        for odd in [
            json!({ "hooks": "a string" }),
            json!({ "hooks": [1, 2] }),
            json!({ "hooks": { "PreToolUse": { "not": "a list" } } }),
        ] {
            assert!(merged(&odd).is_err(), "{odd}");
        }
        assert!(without_ours(&json!({ "hooks": 3 })).is_err());
        // An event we do not install stays as it is, whatever its shape.
        let kept = json!({ "hooks": { "Custom": "anything" } });
        assert_eq!(without_ours(&kept).unwrap(), kept);
    }

    #[test]
    fn a_moved_claude_folder_is_where_the_settings_are() {
        let home = std::path::Path::new("C:/Users/me");
        assert_eq!(claude_dir(None, home), home.join(".claude"));
        assert_eq!(claude_dir(Some("".into()), home), home.join(".claude"));
        assert_eq!(
            claude_dir(Some("E:/Claude/data".into()), home),
            PathBuf::from("E:/Claude/data")
        );
    }

    #[test]
    fn writing_backs_up_preserves_and_refuses_a_changed_file() {
        let tmp = std::env::temp_dir().join(format!("coucou-hooks-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(tmp.join(".claude")).unwrap();

        let path = claude_dir(None, &tmp).join("settings.json");
        assert!(
            path.starts_with(&tmp),
            "the test must not touch the real home"
        );

        // A real-shaped file, written the way PowerShell 5 would: UTF-8 with BOM.
        let original = r#"{"model":"claude-opus-5","theme":"dark","tui":{"x":1},"hooks":{"PreToolUse":[{"hooks":[{"type":"command","command":"other-tool.exe"}]}]}}"#;
        let mut bytes = vec![0xEF, 0xBB, 0xBF];
        bytes.extend_from_slice(original.as_bytes());
        std::fs::write(&path, &bytes).unwrap();

        // Install.
        let plan = preview_at(path.clone(), true).expect("a BOM must not stop the preview");
        assert!(
            plan.diff.contains("coucou-hook"),
            "the diff must show what changes"
        );
        let backup =
            write_at(path.clone(), true, &plan.fingerprint).expect("install should succeed");

        // The backup holds the original bytes, BOM and all.
        assert_eq!(std::fs::read(&backup).unwrap(), bytes);

        // Everything else survived, and so did the other tool's hook.
        let after: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(after["model"], "claude-opus-5");
        assert_eq!(after["theme"], "dark");
        assert_eq!(after["tui"]["x"], 1);
        let pre = after["hooks"]["PreToolUse"].as_array().unwrap();
        assert!(pre
            .iter()
            .any(|e| serde_json::to_string(e).unwrap().contains("other-tool.exe")));
        assert!(status_at(&path).installed);

        // A file that moved since the preview is refused, and left alone.
        let stale = preview_at(path.clone(), false).unwrap();
        std::fs::write(&path, br#"{"model":"someone-else-edited-this"}"#).unwrap();
        let err = write_at(path.clone(), false, &stale.fingerprint).unwrap_err();
        assert!(err.contains("changed since the preview"), "got: {err}");
        let untouched: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(untouched["model"], "someone-else-edited-this");

        // Content we cannot parse is refused before anything is written.
        std::fs::write(&path, b"{ broken").unwrap();
        assert!(preview_at(path.clone(), true).is_err());
        assert!(write_at(path.clone(), true, "whatever").is_err());
        assert_eq!(std::fs::read(&path).unwrap(), b"{ broken");

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[cfg(windows)]
    #[test]
    fn install_relay_replaces_same_size_and_mtime_file_with_different_hash() {
        let dir = std::env::temp_dir().join(format!("coucou-relay-hash-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let src = dir.join("src.exe");
        let dest = dir.join("dest.exe");
        std::fs::write(&src, b"coucou-relay-v2!").unwrap();
        std::fs::write(&dest, b"tampered-payload").unwrap(); // exact same length (16 bytes)
        let src_mtime = std::fs::metadata(&src).unwrap().modified().unwrap();
        std::fs::File::options()
            .write(true)
            .open(&dest)
            .unwrap()
            .set_modified(src_mtime)
            .unwrap();

        install_relay(&src, &dest);
        assert_eq!(std::fs::read(&dest).unwrap(), b"coucou-relay-v2!");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
