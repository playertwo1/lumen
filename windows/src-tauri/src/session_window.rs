// "Open terminal" brings the window a Claude Code session runs in to the front,
// instead of opening its folder in VS Code (Mac 0.1.0: jump to the terminal).
//
// The relay is a grandchild of Claude Code, which runs in a shell, which runs
// in the terminal or editor whose window we want. When the relay connects, its
// process is still alive, so walking up from it finds that window's process.
// What is found is kept per session ID, here in memory only, and looked up when
// the button is clicked. Where nothing is found — a classic console, whose
// window belongs to a conhost that is no ancestor — the island falls back to VS
// Code as before.
//
// The OS calls live in platform/; this file is the logic, tested on fixtures.

use std::collections::HashMap;
use std::sync::Mutex;

/// One process as a snapshot lists it.
#[derive(Debug, Clone)]
pub struct Proc {
    pub parent: u32,
    /// The executable's file name, as the snapshot gives it (`Code.exe`).
    pub exe: String,
}

/// Never the window of a session: the desktop shell and the services that sit
/// at the top of every process tree. Reaching one of them means the terminal
/// window was not an ancestor (a classic console window belongs to conhost).
#[cfg_attr(not(windows), allow(dead_code))]
const WINDOWS_TREE_TOPS: &[&str] = &[
    "explorer.exe",
    "services.exe",
    "wininit.exe",
    "winlogon.exe",
    "svchost.exe",
    "smss.exe",
    "csrss.exe",
    "system",
    "sihost.exe",
    "userinit.exe",
];

/// How far up we look. A session sits a handful of levels below its window.
pub const MAX_DEPTH: usize = 16;

/// The ancestors of `start`, nearest first, stopping before the top of the
/// tree. `start` itself — the relay — is not included. A loop in the parent
/// links (a parent ID reused by a newer process) ends the walk.
pub fn ancestors(procs: &HashMap<u32, Proc>, start: u32) -> Vec<u32> {
    let mut out = Vec::new();
    let mut seen = vec![start];
    let mut current = start;
    while out.len() < MAX_DEPTH {
        let Some(proc) = procs.get(&current) else {
            break;
        };
        let parent = proc.parent;
        if parent == 0 || seen.contains(&parent) {
            break;
        }
        let Some(up) = procs.get(&parent) else { break };
        if WINDOWS_TREE_TOPS.contains(&up.exe.to_ascii_lowercase().as_str()) {
            break;
        }
        out.push(parent);
        seen.push(parent);
        current = parent;
    }
    out
}

/// The nearest ancestor that owns a window: the terminal or the editor. The
/// Windows side walks `ancestors` itself (platform/windows.rs); this states the
/// rule the tests pin down.
#[cfg(test)]
pub fn window_owner(
    procs: &HashMap<u32, Proc>,
    start: u32,
    has_window: impl Fn(u32) -> bool,
) -> Option<u32> {
    ancestors(procs, start)
        .into_iter()
        .find(|pid| has_window(*pid))
}

/// Which of a process's windows to bring forward: the one whose title names
/// the session's folder (an editor with several projects open), else the first.
pub fn pick_window<'a, W>(windows: &'a [(W, String)], folder: &str) -> Option<&'a W> {
    let folder = folder.to_lowercase();
    let named = (!folder.is_empty())
        .then(|| {
            windows
                .iter()
                .find(|(_, title)| title.to_lowercase().contains(&folder))
        })
        .flatten();
    named.or_else(|| windows.first()).map(|(w, _)| w)
}

/// A tab is safe to select only when its title matches the session folder uniquely.
pub fn pick_tab<'a, W>(tabs: &'a [(W, String)], folder: &str) -> Option<&'a W> {
    let folder = folder.to_lowercase();
    if folder.is_empty() {
        return None;
    }
    let mut matches = tabs
        .iter()
        .filter(|(_, title)| title.to_lowercase().contains(&folder));
    let selected = matches.next()?;
    matches.next().is_none().then_some(&selected.0)
}

/// The terminal tab of a session, from the most specific hint to the least: the
/// conversation's own title (the terminal shows it once the agent sets it), then
/// the folder. A hint that matches no tab, or more than one, falls through to the
/// next, so a tab is never picked by a guess. Too short a title would match
/// anything and is not used.
pub fn pick_tab_by_hints<'a, W>(tabs: &'a [(W, String)], hints: &[&str]) -> Option<&'a W> {
    hints
        .iter()
        .map(|h| h.trim())
        .filter(|h| h.chars().count() >= MIN_TAB_HINT)
        .find_map(|hint| pick_tab(tabs, hint))
}

/// A hint shorter than this would match tabs that have nothing to do with the session.
const MIN_TAB_HINT: usize = 3;

/// The last folder name of a path, either separator.
pub fn folder_name(path: &str) -> &str {
    path.trim_end_matches(['/', '\\'])
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or_default()
}

// ── Sessions seen so far ──────────────────────────────────────────────────────

/// Session ID → the process that owns its window, nearest first. Empty for a
/// session whose window could not be found, so it is not looked for on every
/// event. Small: an old session is dropped once there are more than this many.
pub(crate) const MAX_SESSIONS: usize = 64;

static SESSIONS: Mutex<Vec<(String, Vec<u32>)>> = Mutex::new(Vec::new());

/// A session ID arrives in a hook payload: only what Claude Code sends (a
/// UUID) is kept, at most 128 characters.
pub(crate) fn valid_session(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

pub fn remember(session: &str, mut owners: Vec<u32>) {
    if !valid_session(session) {
        return;
    }
    owners.truncate(MAX_DEPTH);
    let mut list = SESSIONS.lock().unwrap_or_else(|e| e.into_inner());
    list.retain(|(s, _)| s != session);
    list.push((session.to_string(), owners));
    let excess = list.len().saturating_sub(MAX_SESSIONS);
    list.drain(..excess);
}

/// True once the session has been looked at, window found or not.
pub fn known(session: &str) -> bool {
    let list = SESSIONS.lock().unwrap_or_else(|e| e.into_inner());
    list.iter().any(|(s, _)| s == session)
}

/// The processes that may own the session's window, nearest first, if any.
pub fn lookup(session: &str) -> Option<Vec<u32>> {
    let list = SESSIONS.lock().unwrap_or_else(|e| e.into_inner());
    list.iter()
        .find(|(s, _)| s == session)
        .map(|(_, pids)| pids.clone())
        .filter(|pids| !pids.is_empty())
}

pub fn forget(session: &str) {
    SESSIONS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .retain(|(s, _)| s != session);
    TITLES
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .retain(|(s, _)| s != session);
}

/// Session ID → the conversation's title, so "Open terminal" can tell its tab.
/// Memory only, capped like `SESSIONS`.
static TITLES: Mutex<Vec<(String, String)>> = Mutex::new(Vec::new());

pub fn remember_title(session: &str, title: &str) {
    if !valid_session(session) || title.trim().is_empty() {
        return;
    }
    let mut list = TITLES.lock().unwrap_or_else(|e| e.into_inner());
    list.retain(|(s, _)| s != session);
    list.push((session.to_string(), title.trim().to_string()));
    let excess = list.len().saturating_sub(MAX_SESSIONS);
    list.drain(..excess);
}

#[cfg_attr(not(windows), allow(dead_code))]
pub fn title(session: &str) -> Option<String> {
    let list = TITLES.lock().unwrap_or_else(|e| e.into_inner());
    list.iter()
        .find(|(s, _)| s == session)
        .map(|(_, t)| t.clone())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tree(entries: &[(u32, u32, &str)]) -> HashMap<u32, Proc> {
        entries
            .iter()
            .map(|(pid, parent, exe)| {
                (
                    *pid,
                    Proc {
                        parent: *parent,
                        exe: exe.to_string(),
                    },
                )
            })
            .collect()
    }

    #[test]
    fn windows_terminal_is_found_above_the_shells() {
        // WindowsTerminal → pwsh → claude (node) → bash → coucou-hook
        let procs = tree(&[
            (4, 0, "System"),
            (100, 4, "explorer.exe"),
            (200, 100, "WindowsTerminal.exe"),
            (300, 200, "pwsh.exe"),
            (400, 300, "node.exe"),
            (500, 400, "bash.exe"),
            (600, 500, "coucou-hook.exe"),
        ]);
        assert_eq!(ancestors(&procs, 600), [500, 400, 300, 200]);
        assert_eq!(
            window_owner(&procs, 600, |pid| pid == 200 || pid == 100),
            Some(200)
        );
    }

    #[test]
    fn vs_code_is_found_through_its_pty_host() {
        let procs = tree(&[
            (100, 1, "explorer.exe"),
            (210, 100, "Code.exe"),
            (220, 210, "Code.exe"),
            (300, 220, "powershell.exe"),
            (400, 300, "node.exe"),
            (600, 400, "coucou-hook.exe"),
        ]);
        assert_eq!(window_owner(&procs, 600, |pid| pid == 210), Some(210));
    }

    #[test]
    fn a_classic_console_finds_nothing_rather_than_the_desktop() {
        // cmd.exe's window belongs to conhost, which is not an ancestor; the
        // walk must stop at explorer instead of picking the taskbar.
        let procs = tree(&[
            (100, 1, "explorer.exe"),
            (300, 100, "cmd.exe"),
            (400, 300, "node.exe"),
            (600, 400, "coucou-hook.exe"),
        ]);
        assert_eq!(window_owner(&procs, 600, |pid| pid == 100), None);
    }

    #[test]
    fn a_relay_already_gone_or_a_loop_ends_the_walk() {
        assert!(ancestors(&tree(&[]), 600).is_empty());
        let looped = tree(&[(1, 2, "a.exe"), (2, 1, "b.exe"), (3, 1, "coucou-hook.exe")]);
        assert_eq!(ancestors(&looped, 3), [1, 2]);
        let deep: Vec<(u32, u32, &str)> = (1..100).map(|i| (i, i + 1, "x.exe")).collect();
        assert_eq!(ancestors(&tree(&deep), 1).len(), MAX_DEPTH);
    }

    #[test]
    fn the_window_named_after_the_project_wins() {
        let windows = vec![
            (1, "notes — Visual Studio Code".to_string()),
            (2, "app.ts — coucou — Visual Studio Code".to_string()),
        ];
        assert_eq!(pick_window(&windows, "Coucou"), Some(&2));
        assert_eq!(pick_window(&windows, "other"), Some(&1));
        assert_eq!(pick_window(&windows, ""), Some(&1));
        assert_eq!(pick_window::<i32>(&[], "x"), None);
        assert_eq!(folder_name(r"C:\Users\me\coucou\"), "coucou");
        assert_eq!(folder_name("/home/me/proj"), "proj");
    }

    #[test]
    fn a_terminal_tab_is_selected_only_when_the_folder_match_is_unique() {
        let tabs = vec![
            (1, "PowerShell".to_string()),
            (2, "coucou — PowerShell".to_string()),
            (3, "notes — PowerShell".to_string()),
        ];
        assert_eq!(pick_tab(&tabs, "Coucou"), Some(&2));
        assert_eq!(pick_tab(&tabs, "missing"), None);
        assert_eq!(pick_tab(&tabs, ""), None);
        assert_eq!(pick_tab::<i32>(&[], "coucou"), None);

        let duplicate_titles = vec![(1, "coucou".to_string()), (2, "coucou".to_string())];
        assert_eq!(pick_tab(&duplicate_titles, "coucou"), None);
        let overlapping_titles = vec![
            (1, "my-project".to_string()),
            (2, "my-project-old".to_string()),
        ];
        assert_eq!(pick_tab(&overlapping_titles, "project"), None);
        let split_pane_tab = vec![(7, "coucou — PowerShell".to_string())];
        assert_eq!(pick_tab(&split_pane_tab, "coucou"), Some(&7));
        assert_eq!(
            pick_window(&[(7, "coucou — Windows Terminal".into())], "coucou"),
            Some(&7)
        );
    }

    #[test]
    fn the_title_picks_the_tab_and_the_folder_is_the_fallback() {
        let tabs = vec![
            (1, "PowerShell".to_string()),
            (2, "✳ Ajustar a ilha".to_string()),
            (3, "lumen — pwsh".to_string()),
            (4, "lumen — pwsh".to_string()),
        ];
        // The title is unique: it wins over an ambiguous folder.
        assert_eq!(
            pick_tab_by_hints(&tabs, &["Ajustar a ilha", "lumen"]),
            Some(&2)
        );
        // No tab has the title (the terminal did not take it): the folder is tried, and is ambiguous here.
        assert_eq!(pick_tab_by_hints(&tabs, &["Outro título", "lumen"]), None);
        assert_eq!(
            pick_tab_by_hints(&tabs[..3], &["Outro título", "lumen"]),
            Some(&3)
        );
        // Too short a hint matches anything: not used. Empty hints pick nothing.
        assert_eq!(pick_tab_by_hints(&tabs, &["ab", ""]), None);
        assert_eq!(pick_tab_by_hints::<i32>(&[], &["Ajustar a ilha"]), None);
    }

    #[test]
    fn titles_are_remembered_per_session_and_forgotten_with_it() {
        remember_title("s-title-1", "  Ajustar a ilha ");
        assert_eq!(title("s-title-1").as_deref(), Some("Ajustar a ilha"));
        remember_title("s-title-1", "Outro");
        assert_eq!(title("s-title-1").as_deref(), Some("Outro"));
        remember_title("bad id/..", "x");
        assert_eq!(title("bad id/.."), None);
        forget("s-title-1");
        assert_eq!(title("s-title-1"), None);
    }

    #[test]
    fn sessions_are_remembered_by_id_and_only_plausible_ids_are_kept() {
        remember("s-test-1", vec![42]);
        remember("s-test-1", vec![43, 44]);
        assert_eq!(lookup("s-test-1"), Some(vec![43, 44]));
        remember("not a session/../x", vec![7]);
        assert!(!known("not a session/../x"));
        forget("s-test-1");
        assert!(!known("s-test-1"));

        // A session without a window is settled, with nothing to show.
        remember("s-test-2", Vec::new());
        assert!(known("s-test-2"));
        assert_eq!(lookup("s-test-2"), None);
        forget("s-test-2");

        // Only the latest sessions are kept. (One test: the list is shared.)
        for i in 0..(MAX_SESSIONS + 5) {
            remember(&format!("s-cap-{i}"), vec![1]);
        }
        assert!(!known("s-cap-0"));
        assert!(known(&format!("s-cap-{}", MAX_SESSIONS + 4)));
        for i in 0..(MAX_SESSIONS + 5) {
            forget(&format!("s-cap-{i}"));
        }
    }
}
