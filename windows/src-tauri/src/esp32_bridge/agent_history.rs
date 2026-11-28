use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::Serialize;
use serde_json::Value;

use super::agent_status::{parse_iso_timestamp_ms, sha256_hex};

const WINDOW_MS: i64 = 86_400_000;
const FILE_LIMIT: usize = 32;
const BYTE_LIMIT: u64 = 256 * 1024;
const RECORD_LIMIT: usize = 64;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
struct Record {
    id: String,
    provider: &'static str,
    state: &'static str,
    ended_at: i64,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
pub(super) struct History {
    partial: bool,
    records: Vec<Record>,
}

fn stamp(value: &Value) -> Option<i64> {
    let n = value.as_i64().or_else(|| value.as_str()?.parse().ok());
    if let Some(n) = n {
        return Some(if n >= 10_000_000_000 {
            n
        } else {
            n.checked_mul(1000)?
        });
    }
    parse_iso_timestamp_ms(value.as_str()?)
}

fn terminal(row: &Value, provider: &'static str) -> Option<(Record, i64)> {
    let kind = row.get("type")?.as_str()?;
    let (session, turn, state, ms) = if provider == "claude" {
        let msg = row.get("message")?;
        if kind != "assistant" || msg.get("stop_reason")?.as_str()? != "end_turn" {
            return None;
        }
        let session = row.get("sessionId")?.as_str()?;
        let turn = msg
            .get("id")
            .and_then(Value::as_str)
            .or_else(|| row.get("uuid")?.as_str())?;
        (session, turn, "done", stamp(row.get("timestamp")?)?)
    } else {
        let p = row.get("payload")?;
        if kind != "event_msg" {
            return None;
        }
        let state = match p.get("type")?.as_str()? {
            "task_complete"
                if p.get("is_error").and_then(Value::as_bool) == Some(true)
                    || p.get("error")
                        .is_some_and(|e| !e.is_null() && e != &Value::Bool(false)) =>
            {
                "error"
            }
            "task_complete" => "done",
            "turn_aborted" => "interrupted",
            _ => return None,
        };
        let ms = p
            .get("completed_at")
            .and_then(stamp)
            .or_else(|| row.get("timestamp").and_then(stamp))?;
        ("codex", p.get("turn_id")?.as_str()?, state, ms)
    };
    if session.is_empty() || turn.is_empty() {
        return None;
    }
    let id = sha256_hex(&format!("{provider}\0{session}\0{turn}"));
    Some((
        Record {
            id: id[..24].to_owned(),
            provider,
            state,
            ended_at: ms / 1000,
        },
        ms,
    ))
}

fn discover(
    path: &Path,
    provider: &str,
    start: i64,
    files: &mut Vec<(i64, PathBuf)>,
    partial: &mut bool,
) {
    let entries = match fs::read_dir(path) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return,
        Err(_) => {
            *partial = true;
            return;
        }
    };
    for entry in entries {
        let Ok(entry) = entry else {
            *partial = true;
            continue;
        };
        let Ok(kind) = entry.file_type() else {
            *partial = true;
            continue;
        };
        let path = entry.path();
        if kind.is_dir() {
            discover(&path, provider, start, files, partial);
        } else if kind.is_file()
            && path.extension().is_some_and(|ext| ext == "jsonl")
            && (provider == "claude" || entry.file_name().to_string_lossy().starts_with("rollout-"))
        {
            if let Some(ms) = entry
                .metadata()
                .ok()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as i64)
            {
                if ms >= start {
                    files.push((ms, path));
                }
            } else {
                *partial = true;
            }
        }
    }
}

fn tail(path: &Path) -> std::io::Result<(Vec<u8>, bool)> {
    let mut file = File::open(path)?;
    let len = file.metadata()?.len();
    let truncated = len > BYTE_LIMIT;
    if truncated {
        file.seek(SeekFrom::Start(len - BYTE_LIMIT))?;
    }
    let mut bytes = Vec::new();
    file.take(BYTE_LIMIT).read_to_end(&mut bytes)?;
    if truncated {
        let first = bytes
            .iter()
            .position(|&b| b == b'\n')
            .map_or(bytes.len(), |n| n + 1);
        bytes.drain(..first);
    }
    Ok((bytes, truncated))
}

fn scan_provider(
    root: &Path,
    provider: &'static str,
    now: i64,
    history: &mut History,
    records: &mut HashMap<String, Record>,
) {
    let start = now - WINDOW_MS;
    let mut files = Vec::new();
    discover(root, provider, start, &mut files, &mut history.partial);
    files.sort_unstable_by(|a, b| b.cmp(a));
    history.partial |= files.len() > FILE_LIMIT;
    for (_, path) in files.into_iter().take(FILE_LIMIT) {
        let Ok((bytes, truncated)) = tail(&path) else {
            history.partial = true;
            continue;
        };
        let mut reaches_start = false;
        for line in bytes.split(|b| *b == b'\n').filter(|line| !line.is_empty()) {
            let Ok(row) = serde_json::from_slice::<Value>(line) else {
                history.partial = true;
                continue;
            };
            reaches_start |= row
                .get("timestamp")
                .and_then(stamp)
                .is_some_and(|ms| ms <= start);
            let Some((event, ms)) = terminal(&row, provider) else {
                continue;
            };
            if ms <= start || ms > now {
                continue;
            }
            records
                .entry(event.id.clone())
                .and_modify(|existing| {
                    if event.ended_at > existing.ended_at {
                        *existing = event.clone();
                    }
                })
                .or_insert(event);
        }
        history.partial |= truncated && !reaches_start;
    }
}

pub(super) fn scan(claude: &Path, codex: &Path, now: i64) -> History {
    let mut result = History {
        partial: false,
        records: Vec::new(),
    };
    let mut records = HashMap::new();
    scan_provider(claude, "claude", now, &mut result, &mut records);
    scan_provider(codex, "codex", now, &mut result, &mut records);
    result.records = records.into_values().collect();
    result
        .records
        .sort_unstable_by(|a, b| b.ended_at.cmp(&a.ended_at).then_with(|| a.id.cmp(&b.id)));
    result.partial |= result.records.len() > RECORD_LIMIT;
    result.records.truncate(RECORD_LIMIT);
    result
}

pub(super) fn payload(history: &History, at: i64) -> String {
    serde_json::json!({"v":1, "generated_at":at / 1000, "partial":history.partial,
                       "records":history.records})
    .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_explicit_ends_with_source_time_are_reported() {
        let claude = |id: &str, stop: &str| {
            json!({
                "type":"assistant","sessionId":"synthetic","uuid":id,
                "timestamp":"2026-11-28T12:00:00Z",
                "message":{"stop_reason":stop,"content":"never exported"}
            })
        };
        let (first, _) = terminal(&claude("first", "end_turn"), "claude").unwrap();
        let (second, _) = terminal(&claude("second", "end_turn"), "claude").unwrap();
        assert_ne!(first.id, second.id);
        assert!(terminal(&claude("first", "tool_use"), "claude").is_none());
        let row = json!({"type":"event_msg","payload":{"type":"task_complete","turn_id":"test","is_error":true}});
        assert!(terminal(&row, "codex").is_none());
        let mut row = row;
        row["timestamp"] = json!("2026-11-28T12:01:00Z");
        assert_eq!(terminal(&row, "codex").unwrap().0.state, "error");
        row["payload"]["type"] = json!("task_started");
        assert!(terminal(&row, "codex").is_none());
        assert!(!payload(
            &History {
                partial: false,
                records: vec![first]
            },
            1_800_000_000_000
        )
        .contains("never exported"));
    }

    #[test]
    fn scans_two_rounds_deduplicates_and_expires_old_events() {
        let root = std::env::temp_dir().join(format!("bento-history-test-{}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        let claude = root.join("claude");
        fs::create_dir_all(&claude).unwrap();
        let point = std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_millis() as i64;
        let row = |uuid: &str, timestamp: i64| {
            json!({
                "type":"assistant","sessionId":"synthetic","uuid":uuid,"timestamp":timestamp,
                "message":{"stop_reason":"end_turn"}
            })
        };
        let a = row("first", point - 60_000);
        let b = row("second", point - 10_000);
        let expired = row("expired", point - WINDOW_MS - 1);
        fs::write(
            claude.join("fixture.jsonl"),
            format!("{a}\n{b}\n{a}\n{expired}\n"),
        )
        .unwrap();
        let result = scan(&claude, &root.join("codex"), point);
        assert_eq!(result.records.len(), 2);
        assert!(!result.partial);
        assert!(result.records[0].ended_at > result.records[1].ended_at);
        fs::remove_file(claude.join("fixture.jsonl")).unwrap();
        fs::remove_dir(claude).unwrap();
        fs::remove_dir(root).unwrap();
    }
}
