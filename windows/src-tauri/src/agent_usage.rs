// Read the documented token_count records Codex keeps in its local rollouts.
// Other agents do not yet expose a supported, durable local usage format.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex, PoisonError};
use std::time::SystemTime;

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

#[derive(Clone, Default)]
struct ParsedFile {
    id: Option<String>,
    project: Option<(String, String)>,
    last_active: Option<String>,
    model: Option<(String, String)>,
    events: Vec<(String, u64)>,
    last_event: Option<String>,
    marks: Vec<(String, Option<String>, &'static str)>,
    session_cwds: Vec<(String, PathBuf)>,
    partial: bool,
}

#[derive(Default)]
struct CachedFile {
    committed: ParsedFile,
    trailing: Option<ParsedFile>,
    offset: u64,
    len: u64,
    modified: Option<SystemTime>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct RefreshStats {
    partial: bool,
    bytes_read: u64,
}

#[derive(Default)]
struct Reader {
    root: Option<PathBuf>,
    files: HashMap<PathBuf, CachedFile>,
    directories: HashMap<String, PathBuf>,
    last_active_paths: Vec<PathBuf>,
    last_partial: bool,
    last_snapshot: Option<Snapshot>,
    last_active_sessions: usize,
    #[cfg(test)]
    aggregation_runs: usize,
}

static READER: LazyLock<Mutex<Reader>> = LazyLock::new(|| Mutex::new(Reader::default()));

impl Reader {
    fn refresh(&mut self, root: &Path) -> (Vec<PathBuf>, RefreshStats) {
        if self.root.as_deref() != Some(root) {
            *self = Reader {
                root: Some(root.to_path_buf()),
                ..Reader::default()
            };
        }
        let Ok(root_meta) = fs::symlink_metadata(root) else {
            self.files.clear();
            self.directories.clear();
            self.last_active_paths.clear();
            self.last_partial = false;
            self.last_snapshot = None;
            self.last_active_sessions = 0;
            return (Vec::new(), RefreshStats::default());
        };
        if !root_meta.is_dir() || root_meta.file_type().is_symlink() {
            self.files.clear();
            self.directories.clear();
            self.last_active_paths.clear();
            self.last_partial = true;
            self.last_snapshot = None;
            self.last_active_sessions = 0;
            return (
                Vec::new(),
                RefreshStats {
                    partial: true,
                    bytes_read: 0,
                },
            );
        }

        let mut files = Vec::new();
        let mut partial = false;
        collect_files(root, &mut files, &mut partial);
        files.sort();

        let mut total_bytes = 0u64;
        let mut bytes_read = 0u64;
        let mut active_paths = Vec::with_capacity(files.len());
        let mut seen = HashSet::with_capacity(files.len());

        for path in files {
            let Ok(meta) = fs::symlink_metadata(&path) else {
                partial = true;
                continue;
            };
            let len = meta.len();
            if !meta.is_file()
                || len > MAX_FILE_BYTES
                || total_bytes.saturating_add(len) > MAX_TOTAL_BYTES
            {
                partial = true;
                continue;
            }
            total_bytes += len;
            let modified = meta.modified().ok();

            let unchanged = self.files.get(&path).is_some_and(|cached| {
                cached.len == len && cached.modified.is_some() && cached.modified == modified
            });
            if unchanged {
                seen.insert(path.clone());
                active_paths.push(path);
                continue;
            }

            let mut entry = match self.files.remove(&path) {
                Some(cached) if len > cached.len && cached.offset <= len => cached,
                _ => CachedFile::default(),
            };

            match read_file_incremental(&path, &mut entry, len, modified) {
                Ok(read_now) => {
                    bytes_read += read_now;
                    self.files.insert(path.clone(), entry);
                    seen.insert(path.clone());
                    active_paths.push(path);
                }
                Err(_) => {
                    partial = true;
                }
            }
        }

        let prev_file_count = self.files.len();
        self.files.retain(|path, _| seen.contains(path));
        let paths_changed =
            active_paths != self.last_active_paths || self.files.len() != prev_file_count;
        if bytes_read > 0 || paths_changed || self.last_snapshot.is_none() {
            self.directories.clear();
            for path in &active_paths {
                if let Some(cached) = self.files.get(path) {
                    for (id, cwd) in cached.committed.session_cwds.iter().chain(
                        cached
                            .trailing
                            .as_ref()
                            .into_iter()
                            .flat_map(|t| t.session_cwds.iter()),
                    ) {
                        self.directories
                            .entry(id.clone())
                            .or_insert_with(|| cwd.clone());
                    }
                }
            }
            self.last_snapshot = None;
        }

        (
            active_paths,
            RefreshStats {
                partial,
                bytes_read,
            },
        )
    }

    fn read_in(&mut self, root: &Path) -> (Snapshot, RefreshStats) {
        let (active_paths, stats) = self.refresh(root);
        if stats.bytes_read == 0
            && active_paths == self.last_active_paths
            && stats.partial == self.last_partial
        {
            if let Some(cached) = &self.last_snapshot {
                return (cached.clone(), stats);
            }
        }
        #[cfg(test)]
        {
            self.aggregation_runs += 1;
        }
        let mut snapshot = snapshot_from_parsed(active_paths.iter().filter_map(|path| {
            let cached = self.files.get(path)?;
            Some((&cached.committed, cached.trailing.as_ref()))
        }));
        snapshot.partial |= stats.partial;
        self.last_active_sessions = snapshot
            .history
            .iter()
            .filter(|s| s.state == "active")
            .count();
        self.last_active_paths = active_paths;
        self.last_partial = stats.partial;
        self.last_snapshot = Some(snapshot.clone());
        (snapshot, stats)
    }

    fn active_session_count_in(&mut self, root: &Path) -> usize {
        let (active_paths, stats) = self.refresh(root);
        if stats.bytes_read == 0
            && active_paths == self.last_active_paths
            && stats.partial == self.last_partial
            && self.last_snapshot.is_some()
        {
            return self.last_active_sessions;
        }
        #[cfg(test)]
        {
            self.aggregation_runs += 1;
        }
        let mut snapshot = snapshot_from_parsed(active_paths.iter().filter_map(|path| {
            let cached = self.files.get(path)?;
            Some((&cached.committed, cached.trailing.as_ref()))
        }));
        snapshot.partial |= stats.partial;
        let active = snapshot
            .history
            .iter()
            .filter(|s| s.state == "active")
            .count();
        self.last_active_sessions = active;
        self.last_active_paths = active_paths;
        self.last_partial = stats.partial;
        self.last_snapshot = Some(snapshot);
        active
    }

    fn session_directory_in(&mut self, root: &Path, session_id: &str) -> (Option<PathBuf>, u64) {
        if !valid_history_id(session_id) {
            return (None, 0);
        }
        if self.root.as_deref() == Some(root) {
            if let Some(cwd) = self.directories.get(session_id) {
                return (Some(cwd.clone()).filter(|p| p.is_dir()), 0);
            }
        }
        let (_, stats) = self.refresh(root);
        let dir = self
            .directories
            .get(session_id)
            .cloned()
            .filter(|p| p.is_dir());
        (dir, stats.bytes_read)
    }
}

fn read_file_incremental(
    path: &Path,
    entry: &mut CachedFile,
    expected_len: u64,
    modified: Option<SystemTime>,
) -> std::io::Result<u64> {
    let mut file = File::open(path)?;
    let from = entry.offset;
    let to_read = expected_len.saturating_sub(from);
    file.seek(SeekFrom::Start(from))?;
    let mut buf = Vec::with_capacity(to_read.min(MAX_FILE_BYTES) as usize);
    file.take(to_read).read_to_end(&mut buf)?;
    let bytes_read = buf.len() as u64;

    let complete_end = buf
        .iter()
        .rposition(|&b| b == b'\n')
        .map(|idx| idx + 1)
        .unwrap_or(0);
    let complete_bytes = &buf[..complete_end];
    let trailing_bytes = &buf[complete_end..];

    if !complete_bytes.is_empty() {
        let text = std::str::from_utf8(complete_bytes)
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
        for line in text.lines() {
            parse_rollout_line(&mut entry.committed, line);
        }
        entry.offset = from + complete_end as u64;
    }

    if trailing_bytes.is_empty() {
        entry.trailing = None;
    } else {
        let mut trailing = ParsedFile::default();
        match std::str::from_utf8(trailing_bytes) {
            Ok(line) => parse_rollout_line(&mut trailing, line),
            Err(_) => trailing.partial = true,
        }
        entry.trailing = Some(trailing);
    }

    entry.len = from + bytes_read;
    entry.modified = modified;
    Ok(bytes_read)
}

/// Read the local Codex rollouts; no prompt or response content is returned.
pub fn read() -> Snapshot {
    let root = sessions_root();
    let mut reader = READER.lock().unwrap_or_else(PoisonError::into_inner);
    reader.read_in(&root).0
}

/// Conta apenas as sessões Codex com estado `active`, reutilizando o snapshot em cache
/// quando nenhum rollout mudou.
pub(crate) fn active_session_count() -> usize {
    let root = sessions_root();
    let mut reader = READER.lock().unwrap_or_else(PoisonError::into_inner);
    reader.active_session_count_in(&root)
}

fn sessions_root() -> PathBuf {
    let home = std::env::var_os("CODEX_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| crate::platform::home_dir().join(".codex"));
    home.join("sessions")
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
    cwd.trim_end_matches(['\\', '/'])
        .rsplit(['\\', '/'])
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

fn line_might_be_relevant(line: &str) -> bool {
    line.contains("\"session_meta\"")
        || line.contains("\"turn_context\"")
        || line.contains("\"token_count\"")
        || line.contains("\"task_started\"")
        || line.contains("\"task_complete\"")
        || line.contains("\"turn_aborted\"")
}

fn parse_rollout_line(parsed: &mut ParsedFile, raw_line: &str) {
    let trimmed = raw_line.trim();
    if trimmed.is_empty() {
        return;
    }
    if !(trimmed.starts_with('{') && trimmed.ends_with('}')) {
        parsed.partial = true;
        return;
    }
    if !line_might_be_relevant(trimmed) {
        return;
    }
    let Ok(line) = serde_json::from_str::<RolloutLine>(trimmed) else {
        parsed.partial = true;
        return;
    };
    let Some(payload) = line.payload else {
        return;
    };
    match line.kind.as_deref() {
        Some("session_meta") => {
            let meta_id = payload.session_id.or(payload.id).or(payload.thread_id);
            if let (Some(id), Some(cwd)) = (meta_id.as_ref(), payload.cwd.as_ref()) {
                if valid_history_id(id) {
                    let path = PathBuf::from(cwd);
                    if path.is_absolute()
                        && !parsed
                            .session_cwds
                            .iter()
                            .any(|(existing, _)| existing == id)
                    {
                        parsed.session_cwds.push((id.clone(), path));
                    }
                }
            }
            parsed.id = meta_id.or_else(|| parsed.id.take());
            if let Some(timestamp) = line.timestamp {
                if valid_utc_timestamp(&timestamp) {
                    note_latest(&mut parsed.last_event, &timestamp);
                    parsed.last_active = Some(timestamp.clone());
                    if let Some(cwd) = payload.cwd {
                        parsed.project = project_name(&cwd).map(|name| (timestamp, name));
                    }
                } else {
                    parsed.partial = true;
                }
            }
        }
        Some("turn_context") => {
            if let (Some(timestamp), Some(model)) = (line.timestamp, payload.model) {
                if valid_utc_timestamp(&timestamp) {
                    parsed.model = Some((timestamp, model));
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
                note_latest(&mut parsed.last_event, &timestamp);
                parsed
                    .marks
                    .push((timestamp, payload.turn_id.filter(|id| !id.is_empty()), mark));
            } else {
                parsed.partial = true;
            }
        }
        Some("event_msg") if payload.kind.as_deref() == Some("token_count") => {
            let Some(timestamp) = line.timestamp.filter(|t| valid_utc_timestamp(t)) else {
                parsed.partial = true;
                return;
            };
            note_latest(&mut parsed.last_event, &timestamp);
            if let Some(tokens) = payload
                .info
                .and_then(|i| i.total_token_usage)
                .and_then(|u| u.total_tokens)
            {
                parsed.events.push((timestamp, tokens));
            } else {
                parsed.partial = true;
            }
        }
        _ => {}
    }
}

#[cfg(test)]
fn from_texts(rollouts: impl IntoIterator<Item = String>) -> Snapshot {
    let parsed_files: Vec<ParsedFile> = rollouts
        .into_iter()
        .map(|text| {
            let mut parsed = ParsedFile::default();
            for line in text.lines() {
                parse_rollout_line(&mut parsed, line);
            }
            parsed
        })
        .collect();
    snapshot_from_parsed(parsed_files.iter().map(|parsed| (parsed, None)))
}

fn snapshot_from_parsed<'a>(
    files: impl IntoIterator<Item = (&'a ParsedFile, Option<&'a ParsedFile>)>,
) -> Snapshot {
    let mut sessions = BTreeMap::<String, Session>::new();
    let mut source_available = false;
    let mut partial = false;

    for (committed, trailing) in files {
        source_available = true;
        let file_id = trailing
            .and_then(|t| t.id.as_ref())
            .or(committed.id.as_ref());
        let file_project = trailing
            .and_then(|t| t.project.as_ref())
            .or(committed.project.as_ref());
        let file_last_active = trailing
            .and_then(|t| t.last_active.as_ref())
            .or(committed.last_active.as_ref());
        let file_model = trailing
            .and_then(|t| t.model.as_ref())
            .or(committed.model.as_ref());
        let file_partial = committed.partial || trailing.is_some_and(|t| t.partial);

        let Some(id) = file_id.filter(|id| valid_history_id(id)) else {
            partial = true;
            continue;
        };
        let session = sessions.entry(id.clone()).or_default();
        if let Some(date) = file_last_active {
            if session.last_active.as_ref().is_none_or(|old| date > old) {
                session.last_active = Some(date.clone());
            }
        }
        if let Some(candidate) = file_project {
            if session
                .project
                .as_ref()
                .is_none_or(|current| candidate.0 > current.0)
            {
                session.project = Some(candidate.clone());
            }
        }
        if let Some(candidate) = file_model {
            if session
                .model
                .as_ref()
                .is_none_or(|current| candidate.0 > current.0)
            {
                session.model = Some(candidate.clone());
            }
        }
        if let Some(candidate) = committed.last_event.as_deref() {
            note_latest(&mut session.last_event, candidate);
        }
        if let Some(candidate) = trailing.and_then(|t| t.last_event.as_deref()) {
            note_latest(&mut session.last_event, candidate);
        }
        session.marks.extend(committed.marks.iter().cloned());
        session.events.extend(committed.events.iter().cloned());
        if let Some(t) = trailing {
            session.marks.extend(t.marks.iter().cloned());
            session.events.extend(t.events.iter().cloned());
        }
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
    let mut ended_ids = HashSet::<&str>::new();
    let mut latest_unidentified_end: Option<&str> = None;
    let mut latest_end: Option<(&str, &'static str)> = None;

    for (ts, end_id, kind) in marks.iter().filter(|(_, _, kind)| *kind != "start") {
        let ts = ts.as_str();
        match end_id.as_deref() {
            Some(id) => {
                ended_ids.insert(id);
            }
            None => {
                if latest_unidentified_end.is_none_or(|best| ts > best) {
                    latest_unidentified_end = Some(ts);
                }
            }
        }
        if latest_end.is_none_or(|(best_ts, _)| ts >= best_ts) {
            latest_end = Some((ts, *kind));
        }
    }

    let mut ambiguous = false;
    let mut open = false;
    for (start, id, _) in marks.iter().filter(|(_, _, kind)| *kind == "start") {
        let start = start.as_str();
        let closed = match id.as_deref() {
            Some(id) => ended_ids.contains(id),
            None => latest_unidentified_end.is_some_and(|end| end >= start),
        };
        if closed {
            continue;
        }
        open = true;
        ambiguous |= id.is_some() && latest_unidentified_end.is_some_and(|end| end >= start);
    }
    if open {
        return if ambiguous { "unknown" } else { "active" };
    }
    latest_end.map_or("unknown", |(_, kind)| kind)
}

fn note_latest(slot: &mut Option<String>, timestamp: &str) {
    if slot.as_deref().is_none_or(|current| timestamp > current) {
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
    let root = sessions_root();
    let mut reader = READER.lock().unwrap_or_else(PoisonError::into_inner);
    reader.session_directory_in(&root, session_id).0
}

#[cfg(test)]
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

    fn temp_root(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "lumen-agent-usage-{name}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write_with_distinct_mtime(path: &Path, content: &str) {
        let prev_mtime = fs::metadata(path).ok().and_then(|m| m.modified().ok());
        for _ in 0..50 {
            fs::write(path, content).unwrap();
            let now_mtime = fs::metadata(path).ok().and_then(|m| m.modified().ok());
            if prev_mtime.is_none() || now_mtime != prev_mtime {
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(15));
        }
    }

    #[test]
    fn incremental_reads_skip_unchanged_files_and_read_only_appended_bytes() {
        use std::io::Write;

        let root = temp_root("incremental-append");
        let sessions_dir = root.join("2026").join("11").join("12");
        fs::create_dir_all(&sessions_dir).unwrap();
        let file_path = sessions_dir.join("rollout.jsonl");

        let initial = concat!(
            r#"{"timestamp":"2026-11-12T23:59:00Z","type":"session_meta","payload":{"id":"inc-1","cwd":"/tmp/Garden"}}"#,
            "\n",
            r#"{"timestamp":"2026-11-12T23:59:10Z","type":"response_item","payload":{"type":"message","role":"user","content":"ignored noise"}}"#,
            "\n",
            r#"{"timestamp":"2026-11-12T23:59:30Z","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"total_tokens":100}}}}"#,
            "\n",
        );
        fs::write(&file_path, initial).unwrap();

        let mut reader = Reader::default();
        let (snap1, stats1) = reader.read_in(&root);
        assert!(snap1.source_available);
        assert!(!snap1.partial);
        assert_eq!(snap1.sessions.len(), 1);
        assert_eq!(snap1.sessions[0].tokens, 100);
        assert_eq!(stats1.bytes_read, initial.len() as u64);

        // Second read with no file change skips disk reads completely.
        let (snap2, stats2) = reader.read_in(&root);
        assert_eq!(snap2, snap1);
        assert_eq!(stats2.bytes_read, 0);

        // Append a new token_count line; only the appended bytes are read.
        let appended = concat!(
            r#"{"timestamp":"2026-11-12T23:59:50Z","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"total_tokens":250}}}}"#,
            "\n",
        );
        let mut f = fs::OpenOptions::new()
            .append(true)
            .open(&file_path)
            .unwrap();
        f.write_all(appended.as_bytes()).unwrap();
        f.flush().unwrap();

        let (snap3, stats3) = reader.read_in(&root);
        assert!(!snap3.partial);
        assert_eq!(snap3.sessions[0].tokens, 250);
        assert_eq!(stats3.bytes_read, appended.len() as u64);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn truncated_trailing_line_keeps_partial_without_advancing_offset_until_completed() {
        use std::io::Write;

        let root = temp_root("trailing-line");
        let file_path = root.join("active.jsonl");
        let head = concat!(
            r#"{"timestamp":"2026-11-12T10:00:00Z","type":"session_meta","payload":{"id":"trail-1","cwd":"/tmp/Garden"}}"#,
            "\n",
            r#"{"timestamp":"2026-11-12T10:01:00Z","type":"event_msg","payload":{"type":"task_started","turn_id":"t1"}}"#,
            "\n",
        );
        let half = r#"{"timestamp":"2026-11-12T10:02:00Z","type":"event_msg","payload":{"type":"token_count","#;
        fs::write(&file_path, format!("{head}{half}")).unwrap();

        let mut reader = Reader::default();
        let (snap1, _) = reader.read_in(&root);
        assert!(snap1.partial);
        assert_eq!(snap1.history[0].state, "unknown");
        assert_eq!(reader.files[&file_path].offset, head.len() as u64);

        // Unchanged re-read must NOT falsely clear `partial`.
        let (snap2, stats2) = reader.read_in(&root);
        assert!(snap2.partial);
        assert_eq!(snap2.history[0].state, "unknown");
        assert_eq!(stats2.bytes_read, 0);

        // Complete the trailing line and add a newline + task_complete.
        let rest = concat!(
            r#""info":{"total_token_usage":{"total_tokens":420}}}}"#,
            "\n",
            r#"{"timestamp":"2026-11-12T10:03:00Z","type":"event_msg","payload":{"type":"task_complete","turn_id":"t1"}}"#,
            "\n",
        );
        let mut f = fs::OpenOptions::new()
            .append(true)
            .open(&file_path)
            .unwrap();
        f.write_all(rest.as_bytes()).unwrap();
        f.flush().unwrap();

        let (snap3, stats3) = reader.read_in(&root);
        assert!(!snap3.partial);
        assert_eq!(snap3.sessions[0].tokens, 420);
        assert_eq!(snap3.history[0].state, "done");
        // Re-reads from the saved offset (start of the previously incomplete line).
        assert_eq!(stats3.bytes_read, (half.len() + rest.len()) as u64);
        assert_eq!(
            reader.files[&file_path].offset,
            (head.len() + half.len() + rest.len()) as u64
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn file_truncation_and_in_place_rewrite_reset_cached_entry() {
        let root = temp_root("truncate-rewrite");
        let file_path = root.join("session.jsonl");
        let v1 = concat!(
            r#"{"timestamp":"2026-11-12T10:00:00Z","type":"session_meta","payload":{"id":"trunc-1","cwd":"/tmp/Garden"}}"#,
            "\n",
            r#"{"timestamp":"2026-11-12T10:01:00Z","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"total_tokens":500}}}}"#,
            "\n",
            r#"{"timestamp":"2026-11-12T10:02:00Z","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"total_tokens":900}}}}"#,
            "\n",
        );
        fs::write(&file_path, v1).unwrap();

        let mut reader = Reader::default();
        let (snap1, _) = reader.read_in(&root);
        assert_eq!(snap1.sessions[0].tokens, 900);

        // Shrink the file: cached entry must reset and re-read from offset 0.
        let v2 = concat!(
            r#"{"timestamp":"2026-11-12T10:00:00Z","type":"session_meta","payload":{"id":"trunc-1","cwd":"/tmp/Garden"}}"#,
            "\n",
            r#"{"timestamp":"2026-11-12T10:01:00Z","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"total_tokens":123}}}}"#,
            "\n",
        );
        fs::write(&file_path, v2).unwrap();
        let (snap2, stats2) = reader.read_in(&root);
        assert_eq!(snap2.sessions[0].tokens, 123);
        assert_eq!(stats2.bytes_read, v2.len() as u64);

        // In-place rewrite with identical byte length but updated mtime resets and re-reads.
        let v3 = concat!(
            r#"{"timestamp":"2026-11-12T10:00:00Z","type":"session_meta","payload":{"id":"trunc-1","cwd":"/tmp/Garden"}}"#,
            "\n",
            r#"{"timestamp":"2026-11-12T10:01:00Z","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"total_tokens":789}}}}"#,
            "\n",
        );
        assert_eq!(v2.len(), v3.len());
        write_with_distinct_mtime(&file_path, v3);
        let (snap3, stats3) = reader.read_in(&root);
        assert_eq!(snap3.sessions[0].tokens, 789);
        assert_eq!(stats3.bytes_read, v3.len() as u64);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn deleted_files_are_evicted_from_cache_and_directory_index() {
        let root = temp_root("delete-evict");
        let workdir = root.join("workspace");
        fs::create_dir_all(&workdir).unwrap();
        let cwd_json = serde_json::to_string(&workdir.to_string_lossy()).unwrap();
        let file_path = root.join("gone.jsonl");
        let content = format!(
            "{{\"timestamp\":\"2026-11-12T10:00:00Z\",\"type\":\"session_meta\",\"payload\":{{\"id\":\"del-1\",\"cwd\":{cwd_json}}}}}\n{{\"timestamp\":\"2026-11-12T10:01:00Z\",\"type\":\"event_msg\",\"payload\":{{\"type\":\"token_count\",\"info\":{{\"total_token_usage\":{{\"total_tokens\":50}}}}}}}}\n"
        );
        fs::write(&file_path, content).unwrap();

        let mut reader = Reader::default();
        let (snap1, _) = reader.read_in(&root);
        assert_eq!(snap1.sessions.len(), 1);
        assert_eq!(reader.files.len(), 1);
        assert_eq!(
            reader.session_directory_in(&root, "del-1"),
            (Some(workdir.clone()), 0)
        );

        fs::remove_file(&file_path).unwrap();
        let (snap2, _) = reader.read_in(&root);
        assert!(snap2.sessions.is_empty());
        assert!(snap2.history.is_empty());
        assert!(reader.files.is_empty());
        assert_eq!(reader.session_directory_in(&root, "del-1").0, None);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn session_directory_uses_cached_index_and_refreshes_on_miss_or_root_change() {
        let root_a = temp_root("dir-cache-a");
        let root_b = temp_root("dir-cache-b");
        let project_a = root_a.join("proj_a");
        let project_b = root_b.join("proj_b");
        fs::create_dir_all(&project_a).unwrap();
        fs::create_dir_all(&project_b).unwrap();

        let meta_line = |id: &str, dir: &Path| {
            format!(
                "{{\"timestamp\":\"2026-11-12T10:00:00Z\",\"type\":\"session_meta\",\"payload\":{{\"id\":\"{id}\",\"cwd\":{}}}}}\n",
                serde_json::to_string(&dir.to_string_lossy()).unwrap()
            )
        };
        let file_a = root_a.join("a.jsonl");
        fs::write(&file_a, meta_line("sess-a", &project_a)).unwrap();

        let mut reader = Reader::default();
        // Cold miss refreshes and caches `sess-a`.
        let (found1, bytes1) = reader.session_directory_in(&root_a, "sess-a");
        assert_eq!(found1.as_deref(), Some(project_a.as_path()));
        assert!(bytes1 > 0);

        // Cache hit reads 0 bytes.
        let (found2, bytes2) = reader.session_directory_in(&root_a, "sess-a");
        assert_eq!(found2.as_deref(), Some(project_a.as_path()));
        assert_eq!(bytes2, 0);

        // Adding a second file and querying it triggers incremental refresh (only new file read).
        let file_a2 = root_a.join("a2.jsonl");
        let line_a2 = meta_line("sess-a2", &project_a);
        fs::write(&file_a2, &line_a2).unwrap();
        let (found3, bytes3) = reader.session_directory_in(&root_a, "sess-a2");
        assert_eq!(found3.as_deref(), Some(project_a.as_path()));
        assert_eq!(bytes3, line_a2.len() as u64);

        // Switching root resets the cache so `sess-a` is no longer returned under `root_b`.
        let file_b = root_b.join("b.jsonl");
        fs::write(&file_b, meta_line("sess-b", &project_b)).unwrap();
        assert_eq!(reader.session_directory_in(&root_b, "sess-a").0, None);
        assert_eq!(
            reader.session_directory_in(&root_b, "sess-b"),
            (Some(project_b.clone()), 0)
        );

        let _ = fs::remove_dir_all(&root_a);
        let _ = fs::remove_dir_all(&root_b);
    }

    fn turn_state_reference(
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

    #[test]
    fn turn_state_matches_reference_implementation_and_scales_linearly() {
        let mut cases: Vec<BTreeSet<(String, Option<String>, &'static str)>> = Vec::new();

        // Case 1: 500 closed turns + tie-breaking on identical timestamps.
        let mut c1 = BTreeSet::new();
        for i in 0..500 {
            let ts = format!("2026-11-13T10:{:02}:{:02}Z", i / 60, i % 60);
            c1.insert((ts.clone(), Some(format!("t{i}")), "start"));
            c1.insert((
                ts,
                Some(format!("t{i}")),
                if i % 2 == 0 { "done" } else { "error" },
            ));
        }
        c1.insert(("2026-11-13T23:59:59Z".into(), Some("tie-a".into()), "done"));
        c1.insert((
            "2026-11-13T23:59:59Z".into(),
            Some("tie-b".into()),
            "interrupted",
        ));
        cases.push(c1);

        // Case 2: 500 closed turns + one open turn with no unidentified end -> active.
        let mut c2 = BTreeSet::new();
        for i in 0..500 {
            let ts = format!("2026-11-13T10:{:02}:{:02}Z", i / 60, i % 60);
            c2.insert((ts.clone(), Some(format!("t{i}")), "start"));
            c2.insert((ts, Some(format!("t{i}")), "done"));
        }
        c2.insert(("2026-11-13T12:00:00Z".into(), Some("open".into()), "start"));
        cases.push(c2);

        // Case 3: open id-ed start + unidentified end after it -> unknown (ambiguous).
        let mut c3 = BTreeSet::new();
        c3.insert(("2026-11-13T10:00:00Z".into(), Some("open".into()), "start"));
        c3.insert(("2026-11-13T10:05:00Z".into(), None, "done"));
        cases.push(c3);

        // Case 4: open id-ed start + unidentified end BEFORE it -> active (not ambiguous).
        let mut c4 = BTreeSet::new();
        c4.insert(("2026-11-13T09:55:00Z".into(), None, "done"));
        c4.insert(("2026-11-13T10:00:00Z".into(), Some("open".into()), "start"));
        cases.push(c4);

        // Case 5: unidentified start closed by unidentified end at same timestamp.
        let mut c5 = BTreeSet::new();
        c5.insert(("2026-11-13T10:00:00Z".into(), None, "start"));
        c5.insert(("2026-11-13T10:00:00Z".into(), None, "error"));
        cases.push(c5);

        for marks in &cases {
            for partial in [false, true] {
                assert_eq!(
                    turn_state(marks, partial),
                    turn_state_reference(marks, partial)
                );
            }
        }

        // Large marker set (20,000 markers): O(M) completes in milliseconds.
        let mut large = BTreeSet::new();
        for i in 0..10_000 {
            let ts_start = format!(
                "2026-11-13T{:02}:{:02}:{:02}.{:03}Z",
                (i / 3600) % 24,
                (i / 60) % 60,
                i % 60,
                0
            );
            let ts_end = format!(
                "2026-11-13T{:02}:{:02}:{:02}.{:03}Z",
                (i / 3600) % 24,
                (i / 60) % 60,
                i % 60,
                500
            );
            large.insert((ts_start, Some(format!("turn-{i}")), "start"));
            large.insert((ts_end, Some(format!("turn-{i}")), "done"));
        }
        assert_eq!(turn_state(&large, false), "done");
        large.insert((
            "2026-11-14T00:00:00Z".into(),
            Some("turn-open".into()),
            "start",
        ));
        assert_eq!(turn_state(&large, false), "active");
    }

    #[test]
    fn unchanged_rollouts_reuse_cached_snapshot_without_reaggregating() {
        let dir = std::env::temp_dir().join(format!(
            "lumen-agent-usage-cache-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("rollout-1.jsonl");
        let active_rollout = concat!(
            r#"{"timestamp":"2026-11-12T23:59:00Z","type":"session_meta","payload":{"id":"cached-a","cwd":"C:\\Synthetic\\Cache"}}"#,
            "\n",
            r#"{"timestamp":"2026-11-12T23:59:10Z","type":"event_msg","payload":{"type":"task_started","turn_id":"t1"}}"#,
            "\n",
        );
        fs::write(&file, active_rollout).unwrap();

        let mut reader = Reader::default();
        let (first, first_stats) = reader.read_in(&dir);
        assert!(first_stats.bytes_read > 0);
        assert_eq!(reader.aggregation_runs, 1);
        assert_eq!(first.history.len(), 1);
        assert_eq!(first.history[0].state, "active");

        // Second read with zero modified bytes reuses the cached snapshot without re-aggregating.
        let (second, second_stats) = reader.read_in(&dir);
        assert_eq!(second_stats.bytes_read, 0);
        assert_eq!(reader.aggregation_runs, 1);
        assert_eq!(second, first);

        // active_session_count_in also hits cache without re-aggregating.
        assert_eq!(reader.active_session_count_in(&dir), 1);
        assert_eq!(reader.aggregation_runs, 1);

        // Appending a completion marker invalidates the cache and updates active_session_count.
        let completed = format!(
            "{}{}\n",
            active_rollout,
            r#"{"timestamp":"2026-11-12T23:59:20Z","type":"event_msg","payload":{"type":"task_complete","turn_id":"t1"}}"#
        );
        fs::write(&file, completed).unwrap();
        assert_eq!(reader.active_session_count_in(&dir), 0);
        assert_eq!(reader.aggregation_runs, 2);

        let _ = fs::remove_dir_all(&dir);
    }
}
