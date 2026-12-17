// A new Claude Code session from the island, and a file dropped on a session —
// ports of LaunchScript.swift, SessionLauncher.swift and SessionDrop.swift.
//
// Launch: the native executable starts in a fresh console in the project with
// the selected CLI and prompt, with argv built by Rust. Npm `.cmd` shims
// resolve to their JS entry point and node.exe, so neither cmd.exe nor a shell
// handles the prompt.
// The session then shows in the island like any other, through the hooks.
//
// Drop: the session's window comes forward (the same lookup as "Open
// terminal", session_window.rs) and the paths are pasted with Flow's paste
// (flow/paste.rs), escaped as a drag onto that terminal would write them.
//
// The command lines are built by the pure functions below, tested here; the
// spawning and the OS calls are the few lines after them.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

use crate::{flow, herdr, platform, session_window};

/// What to start: a program, its arguments, extra environment, its folder.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Spawn {
    pub program: String,
    pub args: Vec<String>,
    pub env: Vec<(String, String)>,
    pub dir: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LaunchAgent {
    Claude,
    Codex,
    Antigravity,
    Hermes,
}

impl LaunchAgent {
    fn binary(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
            Self::Antigravity => "agy",
            Self::Hermes => "hermes",
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Claude => "Claude Code",
            Self::Codex => "Codex",
            Self::Antigravity => "Antigravity",
            Self::Hermes => "Hermes",
        }
    }

    fn prompt_flags(self) -> &'static [&'static str] {
        match self {
            Self::Claude | Self::Codex => &[],
            Self::Antigravity => &["-i"],
            Self::Hermes => &["chat", "-q"],
        }
    }

    fn plan_flags(self) -> Option<&'static [&'static str]> {
        match self {
            Self::Claude => Some(&["--permission-mode", "plan"]),
            Self::Codex => Some(&["--sandbox", "read-only"]),
            Self::Antigravity => Some(&["--mode", "plan"]),
            Self::Hermes => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct LaunchProgram {
    executable: PathBuf,
    prefix_args: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchAgentStatus {
    pub agent: LaunchAgent,
    pub available: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LaunchError {
    InvalidFolder,
    InvalidPrompt,
    AgentUnavailable,
    PlanOnlyUnsupported,
    TerminalStartFailed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchResult {
    pub ok: bool,
    pub error: Option<LaunchError>,
}

fn launch_args(
    agent: LaunchAgent,
    prompt: Option<&str>,
    plan_only: Option<bool>,
) -> Result<Vec<String>, LaunchError> {
    let mut args = Vec::new();
    if plan_only.unwrap_or(false) {
        let flags = agent.plan_flags().ok_or(LaunchError::PlanOnlyUnsupported)?;
        args.extend(flags.iter().map(|arg| (*arg).to_string()));
    }
    if let Some(prompt) = prompt {
        args.extend(agent.prompt_flags().iter().map(|arg| (*arg).to_string()));
        args.push(prompt.to_string());
    }
    Ok(args)
}

fn resume_codex_args(session_id: &str) -> Vec<String> {
    vec!["resume".into(), session_id.into()]
}

fn npm_entrypoint(shim: &Path) -> Option<PathBuf> {
    let body = std::fs::read_to_string(shim).ok()?;
    let parent = shim.parent()?;
    for line in body.lines().filter(|line| line.contains("%_prog%")) {
        let Some((_, suffix)) = ["%dp0%", "%~dp0"].into_iter().find_map(|marker| {
            line.find(marker)
                .map(|at| (marker, &line[at + marker.len()..]))
        }) else {
            continue;
        };
        let relative = suffix
            .split('"')
            .next()?
            .trim_start_matches('\\')
            .trim_start_matches('/');
        if !relative.to_ascii_lowercase().starts_with("node_modules\\")
            || relative.split(['\\', '/']).any(|part| part == "..")
        {
            continue;
        }
        let extension = Path::new(relative).extension()?.to_str()?;
        if !["js", "cjs", "mjs"]
            .iter()
            .any(|allowed| extension.eq_ignore_ascii_case(allowed))
        {
            continue;
        }
        let relative = relative.replace('\\', std::path::MAIN_SEPARATOR_STR);
        let entrypoint = parent.join(relative);
        if entrypoint.is_file() {
            return Some(entrypoint);
        }
    }
    None
}

fn launch_program(agent: LaunchAgent) -> Option<LaunchProgram> {
    let candidates = platform::cli_candidates(agent.binary());
    if let Some(executable) = candidates.iter().find(|path| {
        path.extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("exe"))
    }) {
        return Some(LaunchProgram {
            executable: executable.clone(),
            prefix_args: Vec::new(),
        });
    }
    if let (Some(shim), Some(node)) = (
        candidates.iter().find(|path| {
            path.extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("cmd"))
        }),
        platform::cli_candidates("node").into_iter().find(|path| {
            path.extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("exe"))
        }),
    ) {
        if let Some(entrypoint) = npm_entrypoint(shim) {
            return Some(LaunchProgram {
                executable: node,
                prefix_args: vec![entrypoint.to_string_lossy().into_owned()],
            });
        }
    }
    None
}

/// O programa do CLI e os argumentos que vão antes dos de quem chama (o `node` e o script, no Windows).
pub(crate) fn cli_program(agent: LaunchAgent) -> Option<(PathBuf, Vec<String>)> {
    launch_program(agent).map(|p| (p.executable, p.prefix_args))
}

#[tauri::command]
pub fn launch_agents() -> Vec<LaunchAgentStatus> {
    [
        LaunchAgent::Claude,
        LaunchAgent::Codex,
        LaunchAgent::Antigravity,
        LaunchAgent::Hermes,
    ]
    .into_iter()
    .map(|agent| LaunchAgentStatus {
        agent,
        available: launch_program(agent).is_some(),
    })
    .collect()
}

/// A folder a session may start in: an existing folder given by its full path.
pub fn valid_folder(folder: &str) -> bool {
    let p = Path::new(folder);
    !folder.is_empty() && p.is_absolute() && p.is_dir()
}

/// Where the folder picker opens: the last folder chosen, or, when it was moved or deleted, the
/// nearest folder above it that still exists. None (the system's default) when nothing is left.
pub fn picker_start(last: &str) -> Option<String> {
    let path = Path::new(last.trim());
    if !path.is_absolute() {
        return None;
    }
    path.ancestors()
        .find(|p| p.is_dir())
        .map(|p| p.to_string_lossy().into_owned())
}

// ── Windows ───────────────────────────────────────────────────────────────────

fn windows_agent_spawn(
    folder: &str,
    agent: LaunchAgent,
    program: &LaunchProgram,
    prompt: &str,
    plan_only: Option<bool>,
) -> Result<Spawn, LaunchError> {
    let extra = launch_args(
        agent,
        (!prompt.trim().is_empty()).then_some(prompt),
        plan_only,
    )?;
    Ok(Spawn {
        program: program.executable.to_string_lossy().into_owned(),
        args: program.prefix_args.iter().cloned().chain(extra).collect(),
        env: Vec::new(),
        dir: folder.to_string(),
    })
}

// ── Drop ──────────────────────────────────────────────────────────────────────

/// What a file dropped on a session types into its prompt: the paths as a
/// terminal writes them when files are dragged onto it, then a space. Claude
/// Code takes them as files, an image path as the image. Windows Terminal
/// puts a path with a space in double quotes (a backslash is a separator
/// there); a Linux terminal, like the Mac's, puts a backslash before spaces
/// and shell characters.
pub fn drop_text(paths: &[String], windows: bool) -> String {
    let escaped: Vec<String> = paths
        .iter()
        .map(|path| {
            if windows {
                if path
                    .chars()
                    .any(|c| c == ' ' || "&()[]{}^=;!'+,`~".contains(c))
                {
                    format!("\"{path}\"")
                } else {
                    path.clone()
                }
            } else {
                let special = " ()'\"\\&;|<>*?[]{}$`!#~";
                path.chars()
                    .map(|c| {
                        if special.contains(c) {
                            format!("\\{c}")
                        } else {
                            c.to_string()
                        }
                    })
                    .collect()
            }
        })
        .collect();
    format!("{} ", escaped.join(" "))
}

// ── Commands ──────────────────────────────────────────────────────────────────

fn start(spawn: &Spawn, new_console: bool) -> std::io::Result<()> {
    use std::os::windows::process::CommandExt;
    let mut cmd = Command::new(&spawn.program);
    cmd.args(&spawn.args).current_dir(&spawn.dir);
    // PowerShell on its own needs a console window to show in; wt.exe
    // opens its own window and must not flash one.
    const CREATE_NEW_CONSOLE: u32 = 0x0000_0010;
    if new_console {
        cmd.creation_flags(CREATE_NEW_CONSOLE);
    } else {
        platform::no_console(&mut cmd);
    }
    for (k, v) in &spawn.env {
        cmd.env(k, v);
    }
    cmd.spawn().map(|_| ())
}

fn launch_here(
    folder: &str,
    prompt: &str,
    agent: LaunchAgent,
    plan_only: Option<bool>,
) -> Result<String, LaunchError> {
    if plan_only.unwrap_or(false) && agent.plan_flags().is_none() {
        return Err(LaunchError::PlanOnlyUnsupported);
    }
    let program = launch_program(agent).ok_or(LaunchError::AgentUnavailable)?;
    let spawn = windows_agent_spawn(folder, agent, &program, prompt, plan_only)?;
    start(&spawn, true)
        .map(|_| "console".into())
        .map_err(|err| {
            crate::log::line(format!("launch: couldn't start {}: {err}", agent.label()));
            LaunchError::TerminalStartFailed
        })
}

/// Pasta padrão para abrir um agente CLI sem projeto especificado: home do usuário, com fallback
/// para o diretório atual.
fn default_cli_folder() -> Option<String> {
    let home = platform::home_dir();
    if home.is_absolute() && home.is_dir() {
        return Some(home.to_string_lossy().into_owned());
    }
    std::env::current_dir()
        .ok()
        .filter(|p| p.is_absolute() && p.is_dir())
        .map(|p| p.to_string_lossy().into_owned())
}

/// Abre um agente CLI (como o Claude Code) num terminal novo sem exigir prompt inicial.
/// Devolve o nome do executável iniciado (ex.: `claude.exe` ou `node.exe`) para verificação.
#[cfg_attr(test, allow(dead_code))]
pub(crate) fn open_cli_terminal(agent: LaunchAgent) -> Result<String, LaunchError> {
    let program = launch_program(agent).ok_or(LaunchError::AgentUnavailable)?;
    let folder = default_cli_folder().ok_or(LaunchError::InvalidFolder)?;
    let spawn = windows_agent_spawn(&folder, agent, &program, "", None)?;
    let exe = program
        .executable
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| format!("{}.exe", agent.binary()));
    start(&spawn, true).map(|_| exe).map_err(|err| {
        crate::log::line(format!("launch: couldn't start {}: {err}", agent.label()));
        LaunchError::TerminalStartFailed
    })
}

/// Opens the user's terminal in `folder` with the selected agent and prompt.
#[tauri::command]
pub fn launch_session(
    folder: String,
    prompt: String,
    agent: LaunchAgent,
    plan_only: Option<bool>,
) -> LaunchResult {
    if !valid_folder(&folder) {
        crate::log::line(format!(
            "launch: {} is not an existing folder",
            session_window::folder_name(&folder)
        ));
        return LaunchResult {
            ok: false,
            error: Some(LaunchError::InvalidFolder),
        };
    }
    if prompt.contains('\0') {
        return LaunchResult {
            ok: false,
            error: Some(LaunchError::InvalidPrompt),
        };
    }
    if plan_only.unwrap_or(false) && agent.plan_flags().is_none() {
        crate::log::line(format!(
            "launch: {} does not support plan-only mode",
            agent.label()
        ));
        return LaunchResult {
            ok: false,
            error: Some(LaunchError::PlanOnlyUnsupported),
        };
    }
    let name = session_window::folder_name(&folder).to_string();
    match launch_here(&folder, &prompt, agent, plan_only) {
        Ok(terminal) => {
            crate::log::line(format!(
                "launch: {} in {name} with {terminal}{}",
                agent.label(),
                if plan_only.unwrap_or(false) {
                    " (plan-only)"
                } else {
                    ""
                }
            ));
            LaunchResult {
                ok: true,
                error: None,
            }
        }
        Err(err) => {
            crate::log::line(format!(
                "launch: couldn't start {} in {name}: {err:?}",
                agent.label()
            ));
            LaunchResult {
                ok: false,
                error: Some(err),
            }
        }
    }
}

fn open_codex_session_sync(session_id: &str) -> bool {
    let Some(folder) = crate::agent_usage::session_directory(session_id) else {
        return false;
    };
    let Some(program) = launch_program(LaunchAgent::Codex) else {
        return false;
    };
    let mut args = program.prefix_args;
    args.extend(resume_codex_args(session_id));
    let spawn = Spawn {
        program: program.executable.to_string_lossy().into_owned(),
        args,
        env: Vec::new(),
        dir: folder.to_string_lossy().into_owned(),
    };
    let opened = start(&spawn, true).is_ok();
    crate::log::line(format!(
        "session history: Codex resume {}",
        if opened { "started" } else { "failed" }
    ));
    opened
}

/// Resume a saved local Codex conversation after an explicit history-row click.
#[tauri::command]
pub async fn open_codex_session(session_id: String) -> bool {
    tauri::async_runtime::spawn_blocking(move || open_codex_session_sync(&session_id))
        .await
        .unwrap_or(false)
}

/// "Choose a folder…": the system's folder picker, `start` open in it.
#[tauri::command]
pub async fn pick_folder(app: tauri::AppHandle, start: Option<String>) -> Option<String> {
    let title = crate::i18n::t("Choose a folder…");
    let start = start.as_deref().and_then(picker_start);
    tauri::async_runtime::spawn_blocking(move || {
        platform::pick_folder(&app, start.as_deref(), &title)
    })
    .await
    .ok()
    .flatten()
    .filter(|p| valid_folder(p))
}

/// Brings the session's window forward and pastes the paths into it.
/// "pasted"; "copied" when they could only be put on the clipboard (the
/// window wasn't found, or the keystroke was refused); "failed".
#[tauri::command]
pub async fn drop_into_session(
    session_id: String,
    path: Option<String>,
    paths: Vec<String>,
) -> String {
    let paths: Vec<String> = paths
        .into_iter()
        .filter(|p| Path::new(p).is_absolute())
        .take(32)
        .collect();
    if paths.is_empty() {
        return "failed".into();
    }
    let text = drop_text(&paths, true);
    let folder = path
        .as_deref()
        .map(session_window::folder_name)
        .unwrap_or_default()
        .to_string();
    tauri::async_runtime::spawn_blocking(move || {
        let in_herdr = herdr::focus(&session_id);
        let owners = session_window::lookup(&session_id);
        let focused = match owners.as_deref() {
            Some(owners) => {
                let title = session_window::title(&session_id);
                let terminal_focus =
                    platform::focus_session_window_for_drop(owners, &folder, title.as_deref());
                if terminal_focus == platform::DropSessionFocus::NotWindowsTerminal {
                    platform::focus_session_window(owners, &folder) || in_herdr
                } else {
                    terminal_focus.safe_to_paste()
                }
            }
            None => in_herdr,
        };
        crate::log::line(format!(
            "drop: {} file(s) into a session, target selected: {focused}",
            paths.len()
        ));
        if !focused {
            return if flow::paste::copy(&text) {
                "copied"
            } else {
                "failed"
            }
            .to_string();
        }
        // The window takes a moment to come forward and take the keyboard.
        std::thread::sleep(Duration::from_millis(250));
        // Windows Terminal, VS Code and the console paste with Ctrl+V.
        match flow::paste::paste(&text, false) {
            flow::paste::Outcome::Pasted => "pasted",
            flow::paste::Outcome::Copied => "copied",
            flow::paste::Outcome::Failed => "failed",
        }
        .to_string()
    })
    .await
    .unwrap_or_else(|_| "failed".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(v: &[&str]) -> Vec<String> {
        v.iter().map(|x| x.to_string()).collect()
    }

    #[test]
    fn the_folder_picker_starts_in_the_last_folder_or_the_nearest_one_left() {
        let dir = std::env::temp_dir().join(format!("lumen-picker-{}", std::process::id()));
        let kept = dir.join("kept");
        std::fs::create_dir_all(&kept).unwrap();
        let kept_s = kept.to_string_lossy().into_owned();
        assert_eq!(
            picker_start(&kept_s),
            Some(kept_s.clone()),
            "an existing folder opens as it is"
        );
        let gone = kept.join("gone").join("deeper");
        assert_eq!(
            picker_start(&gone.to_string_lossy()),
            Some(kept_s),
            "a deleted folder opens at the nearest one left"
        );
        assert_eq!(
            picker_start("relative/path"),
            None,
            "a relative path leaves the system's default"
        );
        assert_eq!(picker_start(""), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn each_cli_gets_its_initial_prompt_as_a_separate_literal_argument() {
        let prompt = "first: \"quote\"; & safe\r\nsecond: á你好";
        assert_eq!(
            launch_args(LaunchAgent::Claude, Some(prompt), None).unwrap(),
            vec![prompt]
        );
        assert_eq!(
            launch_args(LaunchAgent::Codex, Some(prompt), None).unwrap(),
            vec![prompt]
        );
        assert_eq!(
            launch_args(LaunchAgent::Antigravity, Some(prompt), None).unwrap(),
            s(&["-i", prompt])
        );
        assert_eq!(
            launch_args(LaunchAgent::Hermes, Some(prompt), None).unwrap(),
            s(&["chat", "-q", prompt])
        );
        for agent in [
            LaunchAgent::Claude,
            LaunchAgent::Codex,
            LaunchAgent::Antigravity,
            LaunchAgent::Hermes,
        ] {
            assert!(launch_args(agent, None, None).unwrap().is_empty());
            assert!(launch_args(agent, None, Some(false)).unwrap().is_empty());
        }
    }

    #[test]
    fn plan_only_prepends_native_flags_and_rejects_hermes() {
        let prompt = "analise a arquitetura";
        assert_eq!(
            launch_args(LaunchAgent::Claude, Some(prompt), Some(true)).unwrap(),
            s(&["--permission-mode", "plan", prompt])
        );
        assert_eq!(
            launch_args(LaunchAgent::Codex, Some(prompt), Some(true)).unwrap(),
            s(&["--sandbox", "read-only", prompt])
        );
        assert_eq!(
            launch_args(LaunchAgent::Antigravity, Some(prompt), Some(true)).unwrap(),
            s(&["--mode", "plan", "-i", prompt])
        );
        assert_eq!(
            launch_args(LaunchAgent::Claude, None, Some(true)).unwrap(),
            s(&["--permission-mode", "plan"])
        );
        assert_eq!(
            launch_args(LaunchAgent::Codex, None, Some(true)).unwrap(),
            s(&["--sandbox", "read-only"])
        );
        assert_eq!(
            launch_args(LaunchAgent::Antigravity, None, Some(true)).unwrap(),
            s(&["--mode", "plan"])
        );
        assert_eq!(
            launch_args(LaunchAgent::Hermes, Some(prompt), Some(true)),
            Err(LaunchError::PlanOnlyUnsupported)
        );
        assert_eq!(
            launch_args(LaunchAgent::Hermes, None, Some(true)),
            Err(LaunchError::PlanOnlyUnsupported)
        );

        let shim = LaunchProgram {
            executable: PathBuf::from("synthetic-node"),
            prefix_args: vec!["entry.js".into()],
        };
        let spawn = windows_agent_spawn(
            r"C:\synthetic\project",
            LaunchAgent::Antigravity,
            &shim,
            prompt,
            Some(true),
        )
        .unwrap();
        assert_eq!(spawn.args, s(&["entry.js", "--mode", "plan", "-i", prompt]));
        assert_eq!(
            windows_agent_spawn(
                r"C:\synthetic\project",
                LaunchAgent::Hermes,
                &shim,
                prompt,
                Some(true),
            ),
            Err(LaunchError::PlanOnlyUnsupported)
        );
    }

    /// J11 (aceite): o pedido delegado chega ao `Command` como um argumento só, sem abrir processo.
    #[test]
    fn delegated_hostile_prompt_reaches_the_command_as_one_literal_argument() {
        let fixture = "aspas \"x\" 'y'; ponto e virgula & | ^ %PATH% $(whoami) `z`
segunda linha 你好";
        let direct = LaunchProgram {
            executable: PathBuf::from("synthetic-agent"),
            prefix_args: Vec::new(),
        };
        let shim = LaunchProgram {
            executable: PathBuf::from("synthetic-node"),
            prefix_args: vec!["entry.js".into()],
        };
        // J11.7: o Antigravity também recebe o pedido como um argumento só, depois do `-i` (a opção dele).
        for agent in [
            LaunchAgent::Claude,
            LaunchAgent::Codex,
            LaunchAgent::Antigravity,
        ] {
            let flags: Vec<String> = agent.prompt_flags().iter().map(|f| f.to_string()).collect();
            let com_flags = |antes: Vec<String>| {
                antes
                    .into_iter()
                    .chain(flags.clone())
                    .chain([fixture.to_string()])
                    .collect::<Vec<String>>()
            };
            for (program, expected) in [
                (&direct, com_flags(Vec::new())),
                (&shim, com_flags(vec!["entry.js".to_string()])),
            ] {
                let spawn =
                    windows_agent_spawn(r"C:\synthetic\project", agent, program, fixture, None)
                        .unwrap();
                assert_eq!(spawn.args, expected);
                assert!(spawn.env.is_empty());
                // O mesmo `Command` que `start` monta: os argumentos saem iguais, sem shell no meio.
                let mut cmd = Command::new(&spawn.program);
                cmd.args(&spawn.args);
                let got: Vec<String> = cmd
                    .get_args()
                    .map(|a| a.to_string_lossy().into_owned())
                    .collect();
                assert_eq!(got, expected);
                let exe = Path::new(&spawn.program)
                    .file_stem()
                    .unwrap()
                    .to_string_lossy()
                    .to_ascii_lowercase();
                assert!(
                    !["cmd", "powershell", "pwsh", "sh", "bash", "wt"].contains(&exe.as_str()),
                    "{exe}"
                );
            }
        }
    }

    #[test]
    fn codex_resume_uses_only_a_validated_session_id_as_a_literal_argument() {
        assert_eq!(
            resume_codex_args("synthetic-session-1"),
            s(&["resume", "synthetic-session-1"])
        );
        assert!(!open_codex_session_sync("--help"));
    }

    #[test]
    fn launch_agent_names_are_stable_for_the_bridge() {
        assert_eq!(
            serde_json::to_string(&LaunchAgent::Claude).unwrap(),
            "\"claude\""
        );
        assert_eq!(
            serde_json::to_string(&LaunchAgent::Codex).unwrap(),
            "\"codex\""
        );
        assert_eq!(
            serde_json::to_string(&LaunchAgent::Antigravity).unwrap(),
            "\"antigravity\""
        );
        assert_eq!(
            serde_json::to_string(&LaunchAgent::Hermes).unwrap(),
            "\"hermes\""
        );
    }

    #[cfg(windows)]
    #[test]
    fn npm_cmd_fixture_resolves_its_javascript_entry_without_running_the_shim() {
        let dir = std::env::temp_dir().join(format!("coucou-launch-shim-{}", std::process::id()));
        let module_dir = dir.join("node_modules").join("@synthetic").join("agent");
        std::fs::create_dir_all(&module_dir).unwrap();
        let shim = dir.join("agent.cmd");
        let entry = module_dir.join("cli.js");
        std::fs::write(&entry, "// synthetic entrypoint").unwrap();
        std::fs::write(
            &shim,
            "@echo off\r\nSET \"dp0=%~dp0\"\r\n\"%_prog%\" \"%dp0%\\node_modules\\@synthetic\\agent\\cli.js\" %*\r\n",
        )
        .unwrap();

        let resolved = npm_entrypoint(&shim);
        let matched = resolved.as_deref() == Some(entry.as_path());
        let _ = std::fs::remove_file(&entry);
        let _ = std::fs::remove_file(&shim);
        let _ = std::fs::remove_dir(&module_dir);
        let _ = std::fs::remove_dir(module_dir.parent().unwrap());
        let _ = std::fs::remove_dir(module_dir.parent().unwrap().parent().unwrap());
        let _ = std::fs::remove_dir(dir.join("node_modules"));
        let _ = std::fs::remove_dir(&dir);
        assert!(matched, "synthetic npm shim entrypoint was not resolved");
    }

    #[cfg(windows)]
    #[test]
    fn native_spawn_preserves_prompt_as_one_argument_for_every_agent() {
        let dir = std::env::temp_dir().join(format!(
            "coucou-launch-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir(&dir).unwrap();
        let capture = dir.join("capture.js");
        let output = dir.join("argv.json");
        let fixture =
            "quote: \"double\"; shell: ; & | ^ %PATH% $HOME ` $(synthetic)\nunicode: áé你好";
        std::fs::write(
            &capture,
            "require('node:fs').writeFileSync(process.env.COUCOU_LAUNCH_ARGV, JSON.stringify(process.argv.slice(2)), 'utf8');",
        )
        .unwrap();
        let node =
            platform::find_on_path("node").expect("synthetic Windows build provides node.exe");
        let program = LaunchProgram {
            executable: node,
            prefix_args: vec![capture.to_string_lossy().into_owned()],
        };
        let expected_args = [
            (LaunchAgent::Claude, vec![fixture.to_string()]),
            (LaunchAgent::Codex, vec![fixture.to_string()]),
            (
                LaunchAgent::Antigravity,
                vec!["-i".to_string(), fixture.to_string()],
            ),
            (
                LaunchAgent::Hermes,
                vec!["chat".to_string(), "-q".to_string(), fixture.to_string()],
            ),
        ];
        for (agent, expected) in expected_args {
            let spawn = windows_agent_spawn(&dir.to_string_lossy(), agent, &program, fixture, None)
                .unwrap();
            let result = Command::new(&spawn.program)
                .args(&spawn.args)
                .current_dir(&spawn.dir)
                .env("COUCOU_LAUNCH_ARGV", &output)
                .output()
                .unwrap();
            let actual = std::fs::read(&output)
                .ok()
                .and_then(|bytes| serde_json::from_slice::<Vec<String>>(&bytes).ok());
            let matched = actual.as_ref().is_some_and(|args| args == &expected);
            let _ = std::fs::remove_file(&output);
            assert!(
                result.status.success(),
                "synthetic native launch failed for {}",
                agent.label()
            );
            assert!(
                matched,
                "native argv did not preserve the synthetic prompt for {}",
                agent.label()
            );
        }
        let _ = std::fs::remove_file(&capture);
        let _ = std::fs::remove_dir(&dir);
    }

    #[test]
    fn invalid_synthetic_input_is_rejected_before_any_process_is_started() {
        let result = launch_session(
            "relative/not-a-folder".into(),
            "request".into(),
            LaunchAgent::Claude,
            None,
        );
        assert_eq!(
            result,
            LaunchResult {
                ok: false,
                error: Some(LaunchError::InvalidFolder)
            }
        );

        let folder = std::env::temp_dir().to_string_lossy().into_owned();
        let result = launch_session(
            folder.clone(),
            "bad\0prompt".into(),
            LaunchAgent::Claude,
            None,
        );
        assert_eq!(
            result,
            LaunchResult {
                ok: false,
                error: Some(LaunchError::InvalidPrompt)
            }
        );

        let result = launch_session(folder, "plan only".into(), LaunchAgent::Hermes, Some(true));
        assert_eq!(
            result,
            LaunchResult {
                ok: false,
                error: Some(LaunchError::PlanOnlyUnsupported)
            }
        );
    }

    #[test]
    fn only_an_existing_absolute_folder_is_a_project() {
        let dir = std::env::temp_dir();
        assert!(valid_folder(&dir.to_string_lossy()));
        assert!(!valid_folder(""));
        assert!(!valid_folder("relative/path"));
        assert!(!valid_folder("/no/such/folder/coucou-xyz"));
        let file = dir.join("coucou-launch-test-file.txt");
        std::fs::write(&file, "x").unwrap();
        assert!(
            !valid_folder(&file.to_string_lossy()),
            "a file is not a folder"
        );
        let _ = std::fs::remove_file(file);
    }

    #[test]
    fn dropped_paths_are_written_as_a_terminal_drag_writes_them() {
        assert_eq!(
            drop_text(&s(&["/tmp/Screenshot 2026-11-06 at 14.03.22.png"]), false),
            r"/tmp/Screenshot\ 2026-11-06\ at\ 14.03.22.png "
        );
        assert_eq!(
            drop_text(&s(&["/a/b.txt", "/c/it's (1).md"]), false),
            r"/a/b.txt /c/it\'s\ \(1\).md "
        );
        assert_eq!(
            drop_text(&s(&[r"C:\Users\me\a.png"]), true),
            r"C:\Users\me\a.png "
        );
        assert_eq!(
            drop_text(&s(&[r"C:\Users\me\My Shots\a.png", r"D:\x.txt"]), true),
            r#""C:\Users\me\My Shots\a.png" D:\x.txt "#
        );
    }

    /// J11.8: o `agy` abre sempre na conta logada no computador. Nenhum agente leva variável de conta
    /// (GEMINI_HOME, HOME, USERPROFILE) nem o armazenamento em arquivo: a abertura é a `agy -i` normal.
    #[test]
    fn nenhum_agente_leva_variavel_de_conta_do_antigravity() {
        let program = LaunchProgram {
            executable: PathBuf::from("C:\\sint\\agy.exe"),
            prefix_args: Vec::new(),
        };
        let proibidas = [
            "GEMINI_HOME",
            "HOME",
            "USERPROFILE",
            "AGY_ACP_FORCE_FILE_STORAGE",
        ];
        for agente in [
            LaunchAgent::Claude,
            LaunchAgent::Codex,
            LaunchAgent::Antigravity,
        ] {
            let spawn =
                windows_agent_spawn("C:\\sint\\site", agente, &program, "corrige o login", None)
                    .unwrap();
            assert!(
                spawn
                    .env
                    .iter()
                    .all(|(k, _)| !proibidas.contains(&k.as_str())),
                "{agente:?}: {:?}",
                spawn.env
            );
        }
        let agy = windows_agent_spawn(
            "C:\\sint\\site",
            LaunchAgent::Antigravity,
            &program,
            "corrige o login",
            None,
        )
        .unwrap();
        assert_eq!(agy.args, ["-i", "corrige o login"]);
    }

    #[test]
    fn claude_code_cli_spawn_works_without_prompt_and_has_default_folder() {
        let native = LaunchProgram {
            executable: PathBuf::from(r"C:\sint\claude.exe"),
            prefix_args: Vec::new(),
        };
        let spawn =
            windows_agent_spawn(r"C:\sint\home", LaunchAgent::Claude, &native, "", None).unwrap();
        assert_eq!(spawn.program, r"C:\sint\claude.exe");
        assert!(spawn.args.is_empty());
        assert_eq!(spawn.dir, r"C:\sint\home");

        let shim = LaunchProgram {
            executable: PathBuf::from(r"C:\sint\node.exe"),
            prefix_args: vec![r"C:\sint\cli.js".into()],
        };
        let shim_spawn =
            windows_agent_spawn(r"C:\sint\home", LaunchAgent::Claude, &shim, "   ", None).unwrap();
        assert_eq!(shim_spawn.program, r"C:\sint\node.exe");
        assert_eq!(shim_spawn.args, vec![r"C:\sint\cli.js"]);

        let folder = default_cli_folder().expect("default CLI folder should exist");
        assert!(valid_folder(&folder));
    }
}
