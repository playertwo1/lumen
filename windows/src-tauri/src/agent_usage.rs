// Read the documented token_count records Codex keeps in its local rollouts.
// Other agents do not yet expose a supported, durable local usage format.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

const MAX_FILES: usize = 2048;
const MAX_FILE_BYTES: u64 = 16 * 1024 * 1024;
const MAX_TOTAL_BYTES: u64 = 128 * 1024 * 1024;

#[derive(Clone, Debug, Deserialize)]
struct RolloutLine {
    #[serde(rename = "type")]
    kind: Option<String>,
    timestamp: Option<String>,
    payload: Option<Payload>,
}

#[derive(Clone, Debug, Deserialize)]
struct Payload {
    #[serde(rename = "type")]
    kind: Option<String>,
    id: Option<String>,
    session_id: Option<String>,
    thread_id: Option<String>,
    cwd: Option<String>,
    model: Option<String>,
    info: Option<UsageInfo>,
    turn_id: Option<String>,
    is_error: Option<bool>,
    #[serde(default)]
    error: Option<ErrorFlag>,
}

/// The `error` field is only tested for presence: its content is never kept.
#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(untagged)]
enum ErrorFlag {
    Flag(bool),
    Present(serde::de::IgnoredAny),
}

impl ErrorFlag {
    fn is_set(self) -> bool {
        !matches!(self, ErrorFlag::Flag(false))
    }
}

#[derive(Clone, Debug, Deserialize)]
struct UsageInfo {
    total_token_usage: Option<TokenUsage>,
}

#[derive(Clone, Debug, Deserialize)]
struct TokenUsage {
    total_tokens: Option<u64>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionUsage {
    pub date: String,
    pub project: Option<String>,
    pub model: Option<String>,
    pub tokens: u64,
    pub cost_usd: Option<f64>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistorySession {
    pub session_id: String,
    pub date: String,
    pub project: Option<String>,
    /// Only Codex keeps a durable local history today.
    pub agent: &'static str,
    /// `active` (a turn started and no marker of that turn ended it), `done`, `error`,
    /// `interrupted`, or `unknown` when the source cannot support a state.
    pub state: &'static str,
    /// Latest valid UTC instant read for the session; `None` when there is none.
    pub last_active_at: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DailyUsage {
    pub date: String,
    pub tokens: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectUsage {
    pub project: String,
    pub tokens: u64,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub source_available: bool,
    pub partial: bool,
    pub sessions: Vec<SessionUsage>,
    pub history: Vec<HistorySession>,
    pub daily: Vec<DailyUsage>,
    pub projects: Vec<ProjectUsage>,
    pub cost_usd: Option<f64>,
}

#[derive(Default)]
struct Session {
    project: Option<(String, String)>,
    last_active: Option<String>,
    model: Option<(String, String)>,
    events: BTreeSet<(String, u64)>,
    last_event: Option<String>,
    /// Explicit turn markers: (time, turn id when present, `start` or the end state).
    marks: BTreeSet<(String, Option<String>, &'static str)>,
    partial: bool,
}

/// Read the local Codex rollouts; no prompt or response content is returned.
pub fn read() -> Snapshot {
    let (texts, partial) = read_texts(&sessions_root());
    let mut snapshot = from_texts(texts);
    snapshot.partial |= partial;
    snapshot
}

fn sessions_root() -> PathBuf {
    let home = std::env::var_os("CODEX_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| crate::platform::home_dir().join(".codex"));
    home.join("sessions")
}

fn read_texts(root: &Path) -> (Vec<String>, bool) {
    let Ok(root_meta) = fs::symlink_metadata(root) else {
        return (Vec::new(), false);
    };
    if !root_meta.is_dir() || root_meta.file_type().is_symlink() {
        return (Vec::new(), true);
    }
    let mut files = Vec::new();
    let mut partial = false;
    collect_files(root, &mut files, &mut partial);
    files.sort();

    let mut total_bytes = 0u64;
    let texts = files
        .into_iter()
        .filter_map(|path| {
            let Ok(meta) = fs::symlink_metadata(&path) else {
                partial = true;
                return None;
            };
            if !meta.is_file()
                || meta.len() > MAX_FILE_BYTES
                || total_bytes.saturating_add(meta.len()) > MAX_TOTAL_BYTES
            {
                partial = true;
                return None;
            }
            total_bytes += meta.len();
            let Ok(text) = fs::read_to_string(&path) else {
                partial = true;
                return None;
            };
            Some(text)
        })
        .collect();
    (texts, partial)
}

fn collect_files(dir: &Path, files: &mut Vec<PathBuf>, partial: &mut bool) {
    let Ok(entries) = fs::read_dir(dir) else {
        *partial = true;
        return;
    };
    for entry in entries {
        let Ok(entry) = entry else {
            *partial = true;
            continue;
        };
        let path = entry.path();
        let Ok(kind) = entry.file_type() else {
            *partial = true;
            continue;
        };
        if kind.is_symlink() {
            continue;
        }
        if kind.is_dir() {
            collect_files(&path, files, partial);
        } else if kind.is_file() {
            if path.extension().is_some_and(|ext| ext == "zst") {
                *partial = true;
            } else if path.extension().is_some_and(|ext| ext == "jsonl") {
                if files.len() == MAX_FILES {
                    *partial = true;
                    return;
                }
                files.push(path);
            }
        }
    }
}

fn project_name(cwd: &str) -> Option<String> {
    cwd.trim_end_matches(|c| c == '\\' || c == '/')
        .rsplit(|c| c == '\\' || c == '/')
        .next()
        .filter(|name| !name.is_empty())
        .map(str::to_owned)
}

fn valid_utc_timestamp(timestamp: &str) -> bool {
    let Some(date) = timestamp.get(..10) else {
        return false;
    };
    let bytes = date.as_bytes();
    timestamp.ends_with('Z')
        && bytes.len() == 10
        && bytes[0..4].iter().all(u8::is_ascii_digit)
        && bytes[4] == b'-'
        && bytes[5..7].iter().all(u8::is_ascii_digit)
        && bytes[7] == b'-'
        && bytes[8..10].iter().all(u8::is_ascii_digit)
}

fn from_texts(rollouts: impl IntoIterator<Item = String>) -> Snapshot {
    let mut sessions = BTreeMap::<String, Session>::new();
    let mut source_available = false;
    let mut partial = false;

    for text in rollouts {
        source_available = true;
        let mut file_id = None;
        let mut file_project = None;
        let mut file_last_active = None;
        let mut file_model = None;
        let mut file_events = Vec::new();
        let mut file_last_event: Option<String> = None;
        let mut file_marks = Vec::new();
        let mut file_partial = false;

        for line in text.lines() {
            let Ok(line) = serde_json::from_str::<RolloutLine>(line) else {
                file_partial = true;
                continue;
            };
            let Some(payload) = line.payload else {
                continue;
            };
            match line.kind.as_deref() {
                Some("session_meta") => {
                    file_id = payload
                        .session_id
                        .or(payload.id)
                        .or(payload.thread_id)
                        .or(file_id);
                    if let Some(timestamp) = line.timestamp {
                        if valid_utc_timestamp(&timestamp) {
                            note_latest(&mut file_last_event, &timestamp);
                            file_last_active = Some(timestamp.clone());
                            if let Some(cwd) = payload.cwd {
                                file_project = project_name(&cwd).map(|name| (timestamp, name));
                            }
                        } else {
                            file_partial = true;
                        }
                    }
                }
                Some("turn_context") => {
                    if let (Some(timestamp), Some(model)) = (line.timestamp, payload.model) {
                        if valid_utc_timestamp(&timestamp) {
                            file_model = Some((timestamp, model));
                        }
                    }
                }
                Some("event_msg")
                    if matches!(
                        payload.kind.as_deref(),
                        Some("task_started" | "task_complete" | "turn_aborted")
                    ) =>
                {
                    if let Some(timestamp) = line.timestamp.filter(|t| valid_utc_timestamp(t)) {
                        let mark = match payload.kind.as_deref() {
                            Some("task_started") => "start",
                            Some("turn_aborted") => "interrupted",
                            _ if payload.is_error == Some(true)
                                || payload.error.is_some_and(ErrorFlag::is_set) =>
                            {
                                "error"
                            }
                            _ => "done",
                        };
                        note_latest(&mut file_last_event, &timestamp);
                        file_marks.push((
                            timestamp,
                            payload.turn_id.filter(|id| !id.is_empty()),
                            mark,
                        ));
                    } else {
                        file_partial = true;
                    }
                }
                Some("event_msg") if payload.kind.as_deref() == Some("token_count") => {
                    let Some(timestamp) = line.timestamp.filter(|t| valid_utc_timestamp(t)) else {
                        file_partial = true;
                        continue;
                    };
                    note_latest(&mut file_last_event, &timestamp);
                    if let Some(tokens) = payload
                        .info
                        .and_then(|i| i.total_token_usage)
                        .and_then(|u| u.total_tokens)
                    {
                        file_events.push((timestamp, tokens));
                    } else {
                        file_partial = true;
                    }
                }
                _ => {}
            }
        }

        let Some(id) = file_id.filter(|id| valid_history_id(id)) else {
            partial = true;
            continue;
        };
        let session = sessions.entry(id).or_default();
        if file_last_active
            .as_ref()
            .is_some_and(|date| session.last_active.as_ref().map_or(true, |old| date > old))
        {
            session.last_active = file_last_active;
        }
        if file_project.as_ref().is_some_and(|candidate| {
            session
                .project
                .as_ref()
                .map_or(true, |current| candidate.0 > current.0)
        }) {
            session.project = file_project;
        }
        if file_model.as_ref().is_some_and(|candidate| {
            session
                .model
                .as_ref()
                .map_or(true, |current| candidate.0 > current.0)
        }) {
            session.model = file_model;
        }
        if let Some(candidate) = file_last_event {
            note_latest(&mut session.last_event, &candidate);
        }
        session.marks.extend(file_marks);
        session.events.extend(file_events);
        session.partial |= file_partial;
    }

    let mut snapshot = Snapshot {
        source_available,
        partial,
        ..Snapshot::default()
    };
    snapshot.history = sessions
        .iter()
        .filter_map(|(session_id, session)| {
            Some(HistorySession {
                session_id: session_id.clone(),
                date: session.last_active.as_ref()?.get(..10)?.to_string(),
                project: session.project.as_ref().map(|(_, project)| project.clone()),
                agent: "codex",
                state: turn_state(&session.marks, session.partial),
                last_active_at: session.last_event.clone(),
            })
        })
        .collect();
    snapshot
        .history
        .sort_by(|a, b| b.date.cmp(&a.date).then_with(|| a.project.cmp(&b.project)));
    let mut daily = BTreeMap::<String, u64>::new();
    let mut projects = BTreeMap::<String, u64>::new();

    for (_, session) in sessions {
        snapshot.partial |= session.partial;
        let mut previous = 0u64;
        let mut total = 0u64;
        let mut latest_date = String::new();
        for (timestamp, tokens) in &session.events {
            let date = &timestamp[..10];
            let delta = tokens.saturating_sub(previous);
            let daily_total = daily.entry(date.to_owned()).or_default();
            *daily_total = daily_total.saturating_add(delta);
            previous = previous.max(*tokens);
            total = total.max(*tokens);
            latest_date = date.to_owned();
        }
        if session.events.is_empty() {
            continue;
        }
        if let Some((_, name)) = &session.project {
            let project_total = projects.entry(name.clone()).or_default();
            *project_total = project_total.saturating_add(total);
        }
        snapshot.sessions.push(SessionUsage {
            date: latest_date,
            project: session.project.map(|(_, name)| name),
            model: session.model.map(|(_, model)| model),
            tokens: total,
            cost_usd: None,
        });
    }

    snapshot
        .sessions
        .sort_by(|a, b| b.date.cmp(&a.date).then_with(|| a.project.cmp(&b.project)));
    snapshot.daily = daily
        .into_iter()
        .map(|(date, tokens)| DailyUsage { date, tokens })
        .collect();
    snapshot.projects = projects
        .into_iter()
        .map(|(project, tokens)| ProjectUsage { project, tokens })
        .collect();
    snapshot.projects.sort_by(|a, b| {
        b.tokens
            .cmp(&a.tokens)
            .then_with(|| a.project.cmp(&b.project))
    });
    snapshot
}

/// The state of a session from its explicit turn markers only. A turn is open when it has a
/// `start` and no end carrying the same turn id (or, without ids on both, an end at or after
/// the start). An end for another turn, even one read later, never closes it. Anything the
/// source cannot back up (lost lines, an end without an id that could belong to an id-ed start)
/// is `unknown`.
fn turn_state(
    marks: &BTreeSet<(String, Option<String>, &'static str)>,
    partial: bool,
) -> &'static str {
    if partial {
        return "unknown";
    }
    let ends = || marks.iter().filter(|(_, _, kind)| *kind != "start");
    let mut ambiguous = false;
    let mut open = false;
    for (start, id, _) in marks.iter().filter(|(_, _, kind)| *kind == "start") {
        let closed = match id {
            Some(id) => ends().any(|(_, end_id, _)| end_id.as_ref() == Some(id)),
            None => ends().any(|(end, end_id, _)| end_id.is_none() && end >= start),
        };
        if closed {
            continue;
        }
        open = true;
        ambiguous |=
            id.is_some() && ends().any(|(end, end_id, _)| end_id.is_none() && end >= start);
    }
    if open {
        return if ambiguous { "unknown" } else { "active" };
    }
    ends()
        .max_by(|a, b| a.0.cmp(&b.0))
        .map_or("unknown", |(_, _, kind)| *kind)
}

fn note_latest(slot: &mut Option<String>, timestamp: &str) {
    if slot.as_deref().map_or(true, |current| timestamp > current) {
        *slot = Some(timestamp.to_owned());
    }
}

fn valid_history_id(id: &str) -> bool {
    !id.is_empty()
        && !id.starts_with('-')
        && id.len() <= 128
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

pub fn session_directory(session_id: &str) -> Option<PathBuf> {
    if !valid_history_id(session_id) {
        return None;
    }
    let (texts, _) = read_texts(&sessions_root());
    session_directory_from_texts(session_id, texts).filter(|cwd| cwd.is_dir())
}

fn session_directory_from_texts(
    session_id: &str,
    texts: impl IntoIterator<Item = String>,
) -> Option<PathBuf> {
    for text in texts {
        for line in text.lines() {
            let Ok(line) = serde_json::from_str::<RolloutLine>(line) else {
                continue;
            };
            if line.kind.as_deref() != Some("session_meta") {
                continue;
            }
            let Some(payload) = line.payload else {
                continue;
            };
            let id = payload.session_id.or(payload.id).or(payload.thread_id);
            if id.as_deref() != Some(session_id) {
                continue;
            }
            let Some(cwd) = payload.cwd else { continue };
            let cwd = PathBuf::from(cwd);
            if cwd.is_absolute() {
                return Some(cwd);
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    const ROLLOUT: &str = concat!(
        r#"{"timestamp":"2026-11-12T23:59:00Z","type":"session_meta","payload":{"id":"synthetic-a","cwd":"C:\\Synthetic\\Garden","base_instructions":{"text":"must not be retained"}}}"#,
        "\n",
        r#"{"timestamp":"2026-11-12T23:59:30Z","type":"turn_context","payload":{"model":"synthetic-no-price"}}"#,
        "\n",
        r#"{"timestamp":"2026-11-12T23:59:59Z","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":80,"output_tokens":20,"total_tokens":100}}}}"#,
        "\n",
        r#"{"timestamp":"2026-11-13T00:01:00Z","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":120,"output_tokens":30,"total_tokens":150}}}}"#,
        "\n",
    );

    #[test]
    fn totals_are_deduplicated_and_daily_usage_uses_cumulative_deltas() {
        let snapshot = from_texts([ROLLOUT.into(), ROLLOUT.into()]);
        assert!(snapshot.source_available);
        assert!(!snapshot.partial);
        assert_eq!(snapshot.sessions.len(), 1);
        assert_eq!(snapshot.sessions[0].tokens, 150);
        assert_eq!(snapshot.sessions[0].project.as_deref(), Some("Garden"));
        assert_eq!(
            snapshot.sessions[0].model.as_deref(),
            Some("synthetic-no-price")
        );
        assert_eq!(snapshot.sessions[0].cost_usd, None);
        assert_eq!(
            snapshot.history,
            [HistorySession {
                session_id: "synthetic-a".into(),
                date: "2026-11-12".into(),
                project: Some("Garden".into()),
                agent: "codex",
                state: "unknown",
                last_active_at: Some("2026-11-13T00:01:00Z".into()),
            }]
        );
        assert_eq!(
            snapshot.projects,
            [ProjectUsage {
                project: "Garden".into(),
                tokens: 150
            }]
        );
        assert_eq!(
            snapshot.daily,
            [
                DailyUsage {
                    date: "2026-11-12".into(),
                    tokens: 100
                },
                DailyUsage {
                    date: "2026-11-13".into(),
                    tokens: 50
                },
            ]
        );
    }

    #[test]
    fn truncated_lines_mark_partial_without_turning_missing_cost_into_zero() {
        let text = format!("{ROLLOUT}{{\"timestamp\":\"2026-11-13T00:02:00Z\",\"type\":");
        let snapshot = from_texts([text]);
        assert!(snapshot.partial);
        assert_eq!(snapshot.sessions[0].tokens, 150);
        assert_eq!(snapshot.sessions[0].cost_usd, None);
    }

    #[test]
    fn absent_source_or_project_stays_unknown() {
        let empty = from_texts(std::iter::empty::<String>());
        assert!(!empty.source_available);
        assert!(empty.sessions.is_empty());
        assert!(empty.history.is_empty());

        let no_project = concat!(
            r#"{"timestamp":"2026-11-13T12:00:00Z","type":"session_meta","payload":{"id":"synthetic-no-project"}}"#,
            "\n",
            r#"{"timestamp":"2026-11-13T12:01:00Z","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"total_tokens":7}}}}"#,
            "\n",
        );
        let snapshot = from_texts([no_project.into()]);
        assert_eq!(snapshot.sessions[0].project, None);
        assert_eq!(snapshot.history.len(), 1);
        assert_eq!(snapshot.history[0].session_id, "synthetic-no-project");
        assert!(snapshot.projects.is_empty());
        assert_eq!(snapshot.sessions[0].tokens, 7);
    }

    #[test]
    fn session_directory_is_resolved_only_from_matching_safe_metadata() {
        // A drive path is absolute only on Windows; Linux needs a rooted path or `is_absolute` rejects it.
        let cwd = if cfg!(windows) {
            r"C:\Synthetic\Garden"
        } else {
            "/tmp/Synthetic/Garden"
        };
        let rollout = format!(
            r#"{{"timestamp":"2026-11-13T12:00:00Z","type":"session_meta","payload":{{"id":"synthetic-a","cwd":{}}}}}"#,
            serde_json::to_string(cwd).unwrap()
        );
        assert_eq!(
            session_directory_from_texts("synthetic-a", [rollout.clone()]),
            Some(PathBuf::from(cwd))
        );
        assert_eq!(
            session_directory_from_texts("other-session", [rollout.clone()]),
            None
        );
        assert_eq!(session_directory_from_texts("--help", [rollout]), None);
        assert!(!valid_history_id("--help"));
        let relative = format!(
            r#"{{"timestamp":"2026-11-13T12:00:00Z","type":"session_meta","payload":{{"id":"synthetic-a","cwd":{}}}}}"#,
            serde_json::to_string("Synthetic/Garden").unwrap()
        );
        assert_eq!(
            session_directory_from_texts("synthetic-a", [relative]),
            None
        );
    }

    #[test]
    fn history_state_comes_only_from_explicit_terminal_markers() {
        let meta = r#"{"timestamp":"2026-11-13T10:00:00Z","type":"session_meta","payload":{"id":"synthetic-state","cwd":"C:\\Synthetic\\Garden"}}"#;
        let started = r#"{"timestamp":"2026-11-13T10:01:00Z","type":"event_msg","payload":{"type":"task_started","turn_id":"t1"}}"#;
        let done = r#"{"timestamp":"2026-11-13T10:02:00Z","type":"event_msg","payload":{"type":"task_complete","turn_id":"t1"}}"#;
        let failed = r#"{"timestamp":"2026-11-13T10:03:00Z","type":"event_msg","payload":{"type":"task_complete","turn_id":"t2","is_error":true}}"#;
        let aborted = r#"{"timestamp":"2026-11-13T10:04:00Z","type":"event_msg","payload":{"type":"turn_aborted","turn_id":"t3"}}"#;
        let state_of = |lines: &[&str]| {
            let snapshot = from_texts([lines.join("\n")]);
            (
                snapshot.history[0].state,
                snapshot.history[0].last_active_at.clone(),
            )
        };
        // A started turn with no end is active, never "done" from an earlier turn.
        assert_eq!(
            state_of(&[meta, started]),
            ("active", Some("2026-11-13T10:01:00Z".into()))
        );
        assert_eq!(
            state_of(&[meta, started, done]),
            ("done", Some("2026-11-13T10:02:00Z".into()))
        );
        assert_eq!(state_of(&[meta, started, done, failed]).0, "error");
        assert_eq!(state_of(&[meta, done, failed, aborted]).0, "interrupted");
        // The latest marker wins even when it is read first.
        assert_eq!(state_of(&[aborted, meta, done]).0, "interrupted");
        // No terminal marker and no other record: unknown, and the time is the session start.
        assert_eq!(
            state_of(&[meta]),
            ("unknown", Some("2026-11-13T10:00:00Z".into()))
        );
    }

    #[test]
    fn open_turns_stay_active_and_ids_decide_which_end_closes_which_start() {
        let line = |ts: &str, kind: &str, turn: Option<&str>, extra: &str| {
            let turn = turn.map_or(String::new(), |t| format!(r#","turn_id":"{t}""#));
            format!(
                r#"{{"timestamp":"2026-11-13T{ts}Z","type":"event_msg","payload":{{"type":"{kind}"{turn}{extra}}}}}"#
            )
        };
        let meta = r#"{"timestamp":"2026-11-13T10:00:00Z","type":"session_meta","payload":{"id":"synthetic-turns","cwd":"C:\\Synthetic\\Garden"}}"#.to_string();
        let broken = r#"{"timestamp":"#.to_string();
        let state_of = |lines: Vec<String>| from_texts([lines.join("\n")]).history[0].state;
        let start = |ts: &str, id: Option<&str>| line(ts, "task_started", id, "");
        let end = |ts: &str, kind: &str, id: Option<&str>| line(ts, kind, id, "");

        // The previous turn's end does not hide a newer open turn.
        assert_eq!(
            state_of(vec![
                meta.clone(),
                start("10:01:00", Some("a")),
                end("10:02:00", "task_complete", Some("a")),
                start("10:03:00", Some("b"))
            ]),
            "active"
        );
        // An old end read after a newer start (other turn id) does not close it either.
        assert_eq!(
            state_of(vec![
                meta.clone(),
                start("10:03:00", Some("b")),
                start("10:01:00", Some("a")),
                end("10:02:00", "task_complete", Some("a"))
            ]),
            "active"
        );
        // Concurrent turns: one ended and one open is active; both ended picks the latest end.
        assert_eq!(
            state_of(vec![
                meta.clone(),
                start("10:01:00", Some("a")),
                start("10:01:30", Some("b")),
                end("10:02:00", "task_complete", Some("a"))
            ]),
            "active"
        );
        assert_eq!(
            state_of(vec![
                meta.clone(),
                start("10:01:00", Some("a")),
                start("10:01:30", Some("b")),
                end("10:02:00", "task_complete", Some("a")),
                end("10:03:00", "turn_aborted", Some("b"))
            ]),
            "interrupted"
        );
        // The matching end closes its own turn.
        assert_eq!(
            state_of(vec![
                meta.clone(),
                start("10:01:00", Some("a")),
                end("10:02:00", "task_complete", Some("a"))
            ]),
            "done"
        );
        // Without ids, an end at or after the start closes it; an older end does not.
        assert_eq!(
            state_of(vec![
                meta.clone(),
                start("10:01:00", None),
                end("10:02:00", "task_complete", None)
            ]),
            "done"
        );
        assert_eq!(
            state_of(vec![
                meta.clone(),
                end("10:01:00", "task_complete", None),
                start("10:02:00", None)
            ]),
            "active"
        );
        // An end without an id cannot be tied to an id-ed start: unknown.
        assert_eq!(
            state_of(vec![
                meta.clone(),
                start("10:01:00", Some("a")),
                end("10:02:00", "task_complete", None)
            ]),
            "unknown"
        );
        // Lost lines (partial source) never support a state.
        assert_eq!(
            state_of(vec![
                meta.clone(),
                start("10:01:00", Some("a")),
                broken.clone()
            ]),
            "unknown"
        );
        assert_eq!(
            state_of(vec![
                meta.clone(),
                end("10:02:00", "task_complete", Some("a")),
                broken
            ]),
            "unknown"
        );
        // Duplicate rollouts of one session change nothing; two sessions stay separate.
        let one = [meta.clone(), start("10:01:00", Some("a"))].join("\n");
        assert_eq!(from_texts([one.clone(), one.clone()]).history.len(), 1);
        let other = [
            r#"{"timestamp":"2026-11-13T09:00:00Z","type":"session_meta","payload":{"id":"synthetic-other"}}"#.to_string(),
            end("09:01:00", "task_complete", Some("z")),
        ].join("\n");
        let snapshot = from_texts([one, other]);
        assert_eq!(
            snapshot
                .history
                .iter()
                .map(|h| (h.session_id.as_str(), h.state))
                .collect::<Vec<_>>(),
            [("synthetic-other", "done"), ("synthetic-turns", "active")]
        );
        // The error field is only tested for presence: null and false are not errors, anything else is.
        for (extra, expected) in [
            (r#","error":null"#, "done"),
            (r#","error":false"#, "done"),
            (r#","error":{"message":"x"}"#, "error"),
            (r#","error":"boom""#, "error"),
            (r#","error":true"#, "error"),
        ] {
            assert_eq!(
                state_of(vec![
                    meta.clone(),
                    line("10:02:00", "task_complete", Some("a"), extra)
                ]),
                expected,
                "{extra}"
            );
        }
    }

    #[test]
    fn history_rows_carry_no_prompt_or_full_path() {
        let rollout = concat!(
            r#"{"timestamp":"2026-11-13T10:00:00Z","type":"session_meta","payload":{"id":"synthetic-row","cwd":"C:\\Synthetic\\Garden"}}"#,
            "\n",
            r#"{"timestamp":"2026-11-13T10:01:00Z","type":"response_item","payload":{"type":"message","role":"user","content":"private synthetic prompt"}}"#,
            "\n",
            r#"{"timestamp":"2026-11-13T10:02:00Z","type":"event_msg","payload":{"type":"task_complete","turn_id":"t1","last_agent_message":"private synthetic answer"}}"#,
            "\n",
        );
        let json = serde_json::to_string(&from_texts([rollout.into()]).history).unwrap();
        assert!(json.contains("\"state\":\"done\""));
        assert!(!json.contains("private") && !json.contains("Synthetic\\"));
    }

    #[test]
    fn only_the_documented_local_codex_records_are_aggregated() {
        let prompt_only = r#"{"timestamp":"2026-11-13T12:00:00Z","type":"response_item","payload":{"type":"message","role":"user","content":"private synthetic prompt"}}"#;
        let snapshot = from_texts([prompt_only.into()]);
        assert!(snapshot.sessions.is_empty());
        assert!(snapshot.daily.is_empty());
    }
}
