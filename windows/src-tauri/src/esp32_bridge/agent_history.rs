use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::agent_status::{is_build_command, parse_iso_timestamp_ms, sha256_hex};
use super::crypto::sealed_mqtt_envelope_len;

const WINDOW_MS: i64 = 86_400_000;
const FILE_LIMIT: usize = 32;
const BYTE_LIMIT: u64 = 256 * 1024;
const RECORD_LIMIT: usize = 64;
pub(super) const MAX_SUMMARY_BYTES: usize = 95;
pub(super) const MAX_ENVELOPE_BYTES: usize = 10_240;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub(super) struct Record {
    id: String,
    provider: &'static str,
    state: &'static str,
    ended_at: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    summary: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub(super) struct History {
    partial: bool,
    records: Vec<Record>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct HistoryStats {
    pub eligible: usize,
    pub enriched: usize,
    pub without_evidence: usize,
    pub omitted_for_budget: usize,
    pub envelope_bytes: usize,
}

#[derive(Clone, Debug)]
enum CommandKind {
    Test,
    Build,
    Shell,
}

#[derive(Clone, Debug)]
enum ActionKind {
    Edit { paths: Vec<String>, noop: bool },
    Read { path: Option<String> },
    Search,
    Command(CommandKind),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum TestOutcome {
    Passed(Option<u32>),
    Failed(Option<u32>),
    Inconclusive,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum CallOutcome {
    Pending,
    Confirmed,
    Failed,
    Test(TestOutcome),
}

#[derive(Clone, Debug)]
struct ToolCall {
    kind: ActionKind,
    outcome: CallOutcome,
}

#[derive(Default)]
struct TurnEvidence {
    has_start: bool,
    ambiguous: bool,
    calls: HashMap<String, ToolCall>,
    call_order: Vec<String>,
    uuids: HashSet<String>,
}

impl TurnEvidence {
    fn record_call(&mut self, call_id: &str, kind: ActionKind, outcome: CallOutcome) {
        if call_id.is_empty() {
            return;
        }
        if let Some(existing) = self.calls.get_mut(call_id) {
            if matches!(existing.outcome, CallOutcome::Pending)
                && !matches!(outcome, CallOutcome::Pending)
            {
                existing.outcome = outcome;
            }
            return;
        }
        self.call_order.push(call_id.to_owned());
        self.calls
            .insert(call_id.to_owned(), ToolCall { kind, outcome });
    }

    fn apply_outcome(&mut self, call_id: &str, outcome: CallOutcome) {
        if let Some(call) = self.calls.get_mut(call_id) {
            // Keep confirmed/test outcome deterministic across duplicate output lines.
            if matches!(call.outcome, CallOutcome::Pending) {
                call.outcome = outcome;
            }
        }
    }

    fn apply_outcome_with_hint(&mut self, call_id: &str, result: &Value, extra: Option<&Value>) {
        let Some(kind) = self.calls.get(call_id).map(|c| c.kind.clone()) else {
            return;
        };
        let outcome = evaluate_outcome(&kind, result, extra);
        self.apply_outcome(call_id, outcome);
    }

    fn build_summary(&self) -> Option<String> {
        if !self.has_start || self.ambiguous {
            return None;
        }

        let mut edited_paths = HashSet::new();
        let mut edited_unpathed = false;
        let mut test_runs: u32 = 0;
        let mut test_passed_runs: u32 = 0;
        let mut test_failed_runs: u32 = 0;
        let mut test_inconclusive_runs: u32 = 0;
        let mut test_passed_cases: Option<u32> = None;
        let mut test_failed_cases: u32 = 0;
        let mut build_runs: u32 = 0;
        let mut cmd_runs: u32 = 0;
        let mut read_paths = HashSet::new();
        let mut read_unpathed: u32 = 0;
        let mut search_runs: u32 = 0;

        for call_id in &self.call_order {
            let Some(call) = self.calls.get(call_id) else {
                continue;
            };
            match (&call.kind, call.outcome) {
                (ActionKind::Edit { paths, noop: false }, CallOutcome::Confirmed) => {
                    if paths.is_empty() {
                        edited_unpathed = true;
                    } else {
                        for p in paths {
                            edited_paths.insert(p.as_str());
                        }
                    }
                }
                (ActionKind::Command(CommandKind::Test), CallOutcome::Test(t_out)) => {
                    test_runs = test_runs.saturating_add(1);
                    match t_out {
                        TestOutcome::Passed(cases) => {
                            test_passed_runs = test_passed_runs.saturating_add(1);
                            if let Some(n) = cases {
                                test_passed_cases =
                                    Some(test_passed_cases.unwrap_or(0).saturating_add(n));
                            }
                        }
                        TestOutcome::Failed(cases) => {
                            test_failed_runs = test_failed_runs.saturating_add(1);
                            test_failed_cases =
                                test_failed_cases.saturating_add(cases.unwrap_or(0));
                        }
                        TestOutcome::Inconclusive => {
                            test_inconclusive_runs = test_inconclusive_runs.saturating_add(1);
                        }
                    }
                }
                (ActionKind::Command(CommandKind::Build), CallOutcome::Confirmed) => {
                    build_runs = build_runs.saturating_add(1);
                }
                (ActionKind::Command(CommandKind::Shell), CallOutcome::Confirmed) => {
                    cmd_runs = cmd_runs.saturating_add(1);
                }
                (ActionKind::Read { path }, CallOutcome::Confirmed) => {
                    if let Some(p) = path.as_deref() {
                        read_paths.insert(p);
                    } else {
                        read_unpathed = read_unpathed.saturating_add(1);
                    }
                }
                (ActionKind::Search, CallOutcome::Confirmed) => {
                    search_runs = search_runs.saturating_add(1);
                }
                _ => {}
            }
        }

        let mut clauses: Vec<String> = Vec::new();

        if !edited_paths.is_empty() || edited_unpathed {
            let clause = if edited_unpathed {
                "editou arquivos".to_owned()
            } else if edited_paths.len() == 1 {
                "editou 1 arquivo".to_owned()
            } else {
                format!("editou {} arquivos", edited_paths.len())
            };
            clauses.push(clause);
        }

        if test_runs > 0 {
            let clause = if test_failed_runs > 0 {
                if test_failed_cases == 1 {
                    "1 teste falhou".to_owned()
                } else if test_failed_cases > 1 {
                    format!("{test_failed_cases} testes falharam")
                } else {
                    "testes falharam".to_owned()
                }
            } else if test_inconclusive_runs == 0 && test_passed_runs == test_runs {
                match test_passed_cases {
                    Some(1) => "1 teste passou".to_owned(),
                    Some(n) => format!("{n} testes passaram"),
                    None => "testes passaram".to_owned(),
                }
            } else if test_runs == 1 {
                "executou testes; resultado não confirmado".to_owned()
            } else {
                format!("executou testes {test_runs} vezes; resultado não confirmado")
            };
            clauses.push(clause);
        }

        if build_runs == 1 {
            clauses.push("executou build".to_owned());
        } else if build_runs > 1 {
            clauses.push(format!("executou build {build_runs} vezes"));
        }

        if cmd_runs == 1 {
            clauses.push("executou 1 comando".to_owned());
        } else if cmd_runs > 1 {
            clauses.push(format!("executou {cmd_runs} comandos"));
        }

        if !read_paths.is_empty() || read_unpathed > 0 {
            let clause = if read_unpathed > 0 {
                "leu arquivos".to_owned()
            } else if read_paths.len() == 1 {
                "leu 1 arquivo".to_owned()
            } else {
                format!("leu {} arquivos", read_paths.len())
            };
            clauses.push(clause);
        }

        if search_runs == 1 {
            clauses.push("fez 1 busca".to_owned());
        } else if search_runs > 1 {
            clauses.push(format!("fez {search_runs} buscas"));
        }

        format_clauses(clauses)
    }
}

fn capitalize_first(s: &str) -> String {
    let mut chars = s.chars();
    let Some(first) = chars.next() else {
        return String::new();
    };
    let mut out = String::with_capacity(s.len());
    for c in first.to_uppercase() {
        out.push(c);
    }
    out.push_str(chars.as_str());
    out
}

fn truncate_utf8(s: &str, max_bytes: usize) -> &str {
    if s.len() <= max_bytes {
        return s;
    }
    let mut end = 0;
    for (idx, ch) in s.char_indices() {
        let next = idx + ch.len_utf8();
        if next > max_bytes {
            break;
        }
        end = next;
    }
    &s[..end]
}

fn format_clauses(mut clauses: Vec<String>) -> Option<String> {
    if clauses.is_empty() {
        return None;
    }
    clauses[0] = capitalize_first(&clauses[0]);
    while clauses.len() > 1 {
        let joined = clauses.join("; ");
        if joined.len() <= MAX_SUMMARY_BYTES {
            return Some(joined);
        }
        clauses.pop();
    }
    let single = &clauses[0];
    if single.len() <= MAX_SUMMARY_BYTES {
        return Some(single.clone());
    }
    let truncated = truncate_utf8(single, MAX_SUMMARY_BYTES).trim_end();
    (!truncated.is_empty()).then(|| truncated.to_owned())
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
            summary: None,
        },
        ms,
    ))
}

fn normalize_local_path(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    Some(trimmed.replace('\\', "/"))
}

fn parse_apply_patch_paths(patch: &str) -> Vec<String> {
    let mut paths = Vec::new();
    for line in patch.lines() {
        let trimmed = line.trim();
        for prefix in [
            "*** Update File: ",
            "*** Add File: ",
            "*** Delete File: ",
            "*** Move to: ",
        ] {
            if let Some(rest) = trimmed.strip_prefix(prefix) {
                if let Some(p) = normalize_local_path(rest) {
                    paths.push(p);
                }
            }
        }
    }
    paths
}

fn extract_command_str(args: Option<&Value>) -> Option<String> {
    let args = args?;
    if let Some(s) = args.get("command").and_then(Value::as_str) {
        return Some(s.to_owned());
    }
    if let Some(arr) = args.get("command").and_then(Value::as_array) {
        let parts: Vec<&str> = arr.iter().filter_map(Value::as_str).collect();
        if !parts.is_empty() {
            return Some(parts.join(" "));
        }
    }
    if let Some(s) = args.get("cmd").and_then(Value::as_str) {
        return Some(s.to_owned());
    }
    if let Some(s) = args.get("script").and_then(Value::as_str) {
        return Some(s.to_owned());
    }
    if let Some(action) = args.get("action") {
        if let Some(s) = extract_command_str(Some(action)) {
            return Some(s);
        }
    }
    None
}

fn is_test_command_any(cmd: &str) -> bool {
    // Compound commands do not prove that the runner was reached.
    if cmd.contains([';', '&', '|', '\n', '\r']) {
        return false;
    }
    let cmd = cmd.trim().to_ascii_lowercase();
    [
        "./test/run.sh",
        "pytest",
        "python -m unittest",
        "python3 -m unittest",
        "npm test",
        "npm run test",
        "cargo test",
        "go test",
        "ctest",
        "pnpm test",
        "pnpm run test",
        "yarn test",
        "bun test",
        "vitest",
        "jest",
        "node --test",
        "flutter test",
        "dotnet test",
    ]
    .iter()
    .any(|pattern| {
        cmd == *pattern
            || cmd
                .strip_prefix(pattern)
                .is_some_and(|rest| rest.starts_with(char::is_whitespace))
    })
}

fn classify_tool(name: &str, args: Option<&Value>) -> Option<ActionKind> {
    let lower = name.to_ascii_lowercase();
    match lower.as_str() {
        "edit" | "write" | "multiedit" | "notebookedit" | "apply_patch" | "edit_file"
        | "write_file" => {
            let mut paths = Vec::new();
            let mut noop = false;
            if let Some(a) = args {
                if lower == "edit" {
                    if let (Some(old), Some(new)) = (
                        a.get("old_string").and_then(Value::as_str),
                        a.get("new_string").and_then(Value::as_str),
                    ) {
                        if old == new {
                            noop = true;
                        }
                    }
                } else if lower == "multiedit" {
                    if let Some(edits) = a.get("edits").and_then(Value::as_array) {
                        let any_change = edits.iter().any(|e| {
                            match (
                                e.get("old_string").and_then(Value::as_str),
                                e.get("new_string").and_then(Value::as_str),
                            ) {
                                (Some(old), Some(new)) => old != new,
                                _ => true,
                            }
                        });
                        if !any_change {
                            noop = true;
                        }
                    }
                }

                for key in ["file_path", "path", "target_file", "notebook_path"] {
                    if let Some(p) = a
                        .get(key)
                        .and_then(Value::as_str)
                        .and_then(normalize_local_path)
                    {
                        paths.push(p);
                    }
                }
                if lower == "apply_patch" {
                    if let Some(patch_str) = a
                        .as_str()
                        .or_else(|| a.get("patch").and_then(Value::as_str))
                        .or_else(|| a.get("input").and_then(Value::as_str))
                    {
                        paths.extend(parse_apply_patch_paths(patch_str));
                    }
                }
            }
            Some(ActionKind::Edit { paths, noop })
        }
        "read" | "read_file" | "view_file" | "view_image" | "list_dir" => {
            let path = args
                .and_then(|a| {
                    a.get("file_path")
                        .or_else(|| a.get("path"))
                        .or_else(|| a.get("target_file"))
                })
                .and_then(Value::as_str)
                .and_then(normalize_local_path);
            Some(ActionKind::Read { path })
        }
        "glob" | "grep" | "grep_search" | "find_by_name" | "websearch" | "web_search" | "web"
        | "web__run" | "find" => Some(ActionKind::Search),
        "bash"
        | "powershell"
        | "execute"
        | "mcp__ide__executecode"
        | "run_shell_command"
        | "shell"
        | "local_shell"
        | "local_shell_call"
        | "exec_command"
        | "exec_cmd"
        | "run_command"
        | "exec"
        | "terminal" => {
            let cmd = extract_command_str(args);
            let kind = match cmd.as_deref() {
                Some(c) if is_test_command_any(c) => CommandKind::Test,
                Some(c) if is_build_command(c) => CommandKind::Build,
                _ => CommandKind::Shell,
            };
            Some(ActionKind::Command(kind))
        }
        _ => None,
    }
}

fn parse_json_value(raw: Option<&Value>) -> Option<Value> {
    let val = raw?;
    if val.is_object() {
        return Some(val.clone());
    }
    val.as_str()
        .and_then(|s| serde_json::from_str::<Value>(s).ok())
        .filter(Value::is_object)
}

fn result_exit_code(obj: &Value, parsed_output: Option<&Value>) -> Option<i64> {
    obj.get("exit_code")
        .and_then(Value::as_i64)
        .or_else(|| {
            obj.get("metadata")
                .and_then(|m| m.get("exit_code"))
                .and_then(Value::as_i64)
        })
        .or_else(|| parsed_output.and_then(|p| p.get("exit_code").and_then(Value::as_i64)))
        .or_else(|| {
            parsed_output
                .and_then(|p| p.get("metadata"))
                .and_then(|m| m.get("exit_code"))
                .and_then(Value::as_i64)
        })
}

fn result_has_error(result: &Value, extra: Option<&Value>, parsed_output: Option<&Value>) -> bool {
    let check_obj = |o: &Value| -> bool {
        if o.get("is_error").and_then(Value::as_bool) == Some(true)
            || o.get("interrupted").and_then(Value::as_bool) == Some(true)
            || o.get("ok").and_then(Value::as_bool) == Some(false)
        {
            return true;
        }
        if o.get("error")
            .is_some_and(|e| !e.is_null() && e != &Value::Bool(false))
        {
            return true;
        }
        if let Some(status) = o.get("status").and_then(Value::as_str) {
            if matches!(
                status.to_ascii_lowercase().as_str(),
                "error" | "failed" | "denied" | "cancelled" | "aborted"
            ) {
                return true;
            }
        }
        false
    };

    if check_obj(result) {
        return true;
    }
    if let Some(ex) = extra {
        if check_obj(ex) {
            return true;
        }
        if ex
            .as_str()
            .is_some_and(|s| s.starts_with("Error:") || s.starts_with("error:"))
        {
            return true;
        }
    }
    if let Some(po) = parsed_output {
        if check_obj(po) {
            return true;
        }
    }
    result_exit_code(result, parsed_output).is_some_and(|code| code != 0)
}

fn has_structured_confirmation(
    result: &Value,
    extra: Option<&Value>,
    parsed_output: Option<&Value>,
) -> bool {
    if extra.is_some_and(Value::is_object) {
        return true;
    }
    if result.get("is_error").and_then(Value::as_bool) == Some(false)
        || result.get("ok").and_then(Value::as_bool) == Some(true)
    {
        return true;
    }
    if let Some(status) = result.get("status").and_then(Value::as_str) {
        if matches!(
            status.to_ascii_lowercase().as_str(),
            "completed" | "success" | "ok"
        ) {
            return true;
        }
    }
    if result_exit_code(result, parsed_output) == Some(0) {
        return true;
    }
    if let Some(content) = result.get("content") {
        if let Some(s) = content.as_str() {
            if !s.trim().is_empty() {
                return true;
            }
        } else if content.as_array().is_some_and(|a| !a.is_empty()) || content.is_object() {
            return true;
        }
    }
    if let Some(output) = result.get("output") {
        if let Some(s) = output.as_str() {
            if !s.trim().is_empty() {
                return true;
            }
        } else if output.is_object() {
            return true;
        }
    }
    false
}

fn find_test_report(obj: &Value) -> Option<&Value> {
    for key in ["test_result", "test_results", "tests", "test_summary"] {
        if let Some(sub) = obj.get(key).filter(|v| v.is_object()) {
            return Some(sub);
        }
    }
    let has_test_keys = [
        "passed",
        "tests_passed",
        "numPassedTests",
        "passed_count",
        "failed",
        "tests_failed",
        "numFailedTests",
        "failed_count",
        "numTotalTests",
        "tests_total",
        "test_runner",
        "suite",
    ]
    .iter()
    .any(|k| obj.get(*k).is_some());
    has_test_keys.then_some(obj)
}

fn u32_field(obj: &Value, keys: &[&str]) -> Option<u32> {
    for key in keys {
        if let Some(n) = obj.get(*key).and_then(Value::as_u64) {
            return Some(n.min(u32::MAX as u64) as u32);
        }
    }
    None
}

fn evaluate_test_outcome(
    result: &Value,
    extra: Option<&Value>,
    parsed_output: Option<&Value>,
    has_error: bool,
    exit_code: Option<i64>,
) -> TestOutcome {
    let report = extra
        .and_then(find_test_report)
        .or_else(|| parsed_output.and_then(find_test_report))
        .or_else(|| find_test_report(result));

    let Some(report) = report else {
        return TestOutcome::Inconclusive;
    };

    let passed = u32_field(
        report,
        &["passed", "tests_passed", "numPassedTests", "passed_count"],
    );
    let failed = u32_field(
        report,
        &["failed", "tests_failed", "numFailedTests", "failed_count"],
    );
    let total = u32_field(
        report,
        &["total", "tests_total", "numTotalTests", "total_count"],
    );
    let status = report
        .get("status")
        .or_else(|| report.get("outcome"))
        .or_else(|| report.get("result"))
        .and_then(Value::as_str)
        .map(str::to_ascii_lowercase);
    let success = report.get("success").and_then(Value::as_bool);

    if failed.is_some_and(|n| n > 0) || matches!(status.as_deref(), Some("failed" | "fail")) {
        return TestOutcome::Failed(failed.filter(|&n| n > 0));
    }

    let explicitly_passed = passed.is_some_and(|n| n > 0)
        || matches!(status.as_deref(), Some("passed" | "pass"))
        || (success == Some(true) && total.is_some_and(|n| n > 0));

    if explicitly_passed && !has_error && exit_code.unwrap_or(0) == 0 && failed.unwrap_or(0) == 0 {
        let count = passed
            .filter(|&n| n > 0)
            .or_else(|| total.filter(|&n| n > 0 && failed == Some(0)));
        return TestOutcome::Passed(count);
    }

    TestOutcome::Inconclusive
}

fn evaluate_outcome(kind: &ActionKind, result: &Value, extra: Option<&Value>) -> CallOutcome {
    let parsed_output = parse_json_value(result.get("output").or_else(|| result.get("content")));
    let has_error = result_has_error(result, extra, parsed_output.as_ref());
    let exit_code = result_exit_code(result, parsed_output.as_ref());

    match kind {
        ActionKind::Command(CommandKind::Test) => CallOutcome::Test(evaluate_test_outcome(
            result,
            extra,
            parsed_output.as_ref(),
            has_error,
            exit_code,
        )),
        ActionKind::Edit { .. } => {
            if !has_error
                && (result.get("is_error").and_then(Value::as_bool) == Some(false)
                    || result.get("ok").and_then(Value::as_bool) == Some(true)
                    || result_exit_code(result, parsed_output.as_ref()) == Some(0)
                    || extra
                        .and_then(|value| value.get("type"))
                        .and_then(Value::as_str)
                        .is_some_and(|kind| matches!(kind, "create" | "update")))
            {
                CallOutcome::Confirmed
            } else {
                CallOutcome::Failed
            }
        }
        _ => {
            if has_error || !has_structured_confirmation(result, extra, parsed_output.as_ref()) {
                CallOutcome::Failed
            } else {
                CallOutcome::Confirmed
            }
        }
    }
}

fn parse_codex_arguments(raw: Option<&Value>) -> Option<Value> {
    let raw = raw?;
    if raw.is_object() {
        return Some(raw.clone());
    }
    if let Some(s) = raw.as_str() {
        if let Ok(parsed) = serde_json::from_str::<Value>(s) {
            return Some(parsed);
        }
        return Some(Value::String(s.to_owned()));
    }
    None
}

fn codex_turn_id(row: &Value, payload: &Value) -> Option<String> {
    payload
        .get("turn_id")
        .and_then(Value::as_str)
        .or_else(|| {
            payload
                .get("internal_chat_message_metadata_passthrough")
                .and_then(|m| m.get("turn_id"))
                .and_then(Value::as_str)
        })
        .or_else(|| row.get("turn_id").and_then(Value::as_str))
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

fn upsert_record(records: &mut HashMap<String, Record>, event: Record) {
    records
        .entry(event.id.clone())
        .and_modify(|existing| {
            if event.ended_at > existing.ended_at
                || (event.ended_at == existing.ended_at
                    && existing.summary.is_none()
                    && event.summary.is_some())
            {
                *existing = event.clone();
            }
        })
        .or_insert(event);
}

fn scan_claude_file(
    bytes: &[u8],
    start: i64,
    now: i64,
    partial: &mut bool,
    reaches_start: &mut bool,
    records: &mut HashMap<String, Record>,
) {
    // Keyed by (sessionId, isSidechain) so concurrent sessions or sidechains never mix.
    let mut active_turns: HashMap<(String, bool), TurnEvidence> = HashMap::new();
    let mut closed_uuids: HashMap<(String, bool), HashSet<String>> = HashMap::new();
    let mut finalized_ids: HashSet<String> = HashSet::new();
    let mut seen_rows = HashSet::new();

    for line in bytes.split(|b| *b == b'\n').filter(|line| !line.is_empty()) {
        let Ok(row) = serde_json::from_slice::<Value>(line) else {
            *partial = true;
            for turn in active_turns.values_mut() {
                turn.ambiguous = true;
            }
            continue;
        };
        *reaches_start |= row
            .get("timestamp")
            .and_then(stamp)
            .is_some_and(|ms| ms <= start);

        let kind = row.get("type").and_then(Value::as_str).unwrap_or("");
        let session = row.get("sessionId").and_then(Value::as_str).unwrap_or("");
        if !session.is_empty() {
            let sidechain = row
                .get("isSidechain")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let key = (session.to_owned(), sidechain);
            let row_uuid = row.get("uuid").and_then(Value::as_str);
            let parent_uuid = row.get("parentUuid").and_then(Value::as_str);
            if !seen_rows.insert(line) {
                continue;
            }

            match kind {
                "user" => {
                    let content = row.get("message").and_then(|m| m.get("content"));
                    let tool_results: Vec<&Value> = content
                        .and_then(Value::as_array)
                        .map(|arr| {
                            arr.iter()
                                .filter(|item| {
                                    item.get("type").and_then(Value::as_str) == Some("tool_result")
                                })
                                .collect()
                        })
                        .unwrap_or_default();

                    if !tool_results.is_empty() {
                        if let Some(turn) = active_turns.get_mut(&key) {
                            let parent_closed = parent_uuid.is_some_and(|p| {
                                closed_uuids.get(&key).is_some_and(|c| c.contains(p))
                            });
                            let parent_unrelated = parent_uuid
                                .is_some_and(|p| !turn.uuids.is_empty() && !turn.uuids.contains(p));
                            if !parent_closed && !parent_unrelated && turn.has_start {
                                if let Some(u) = row_uuid {
                                    turn.uuids.insert(u.to_owned());
                                }
                                // The row-level result cannot be attributed to multiple calls.
                                let extra = (tool_results.len() == 1)
                                    .then(|| row.get("toolUseResult"))
                                    .flatten();
                                for tr in tool_results {
                                    if let Some(call_id) =
                                        tr.get("tool_use_id").and_then(Value::as_str)
                                    {
                                        turn.apply_outcome_with_hint(call_id, tr, extra);
                                    }
                                }
                            }
                        }
                    } else {
                        let is_meta = row.get("isMeta").and_then(Value::as_bool) == Some(true)
                            || row.get("isCompactSummary").and_then(Value::as_bool) == Some(true);
                        if !is_meta {
                            if let Some(prev) = active_turns.remove(&key) {
                                closed_uuids
                                    .entry(key.clone())
                                    .or_default()
                                    .extend(prev.uuids);
                            }
                            let mut fresh = TurnEvidence {
                                has_start: true,
                                ..Default::default()
                            };
                            if let Some(u) = row_uuid {
                                fresh.uuids.insert(u.to_owned());
                            }
                            active_turns.insert(key, fresh);
                        }
                    }
                }
                "assistant" => {
                    let parent_closed = parent_uuid
                        .is_some_and(|p| closed_uuids.get(&key).is_some_and(|c| c.contains(p)));
                    let parent_unrelated = parent_uuid.is_some_and(|p| {
                        active_turns
                            .get(&key)
                            .is_some_and(|t| !t.uuids.is_empty() && !t.uuids.contains(p))
                    });

                    if !parent_closed && !parent_unrelated {
                        if let Some(turn) = active_turns.get_mut(&key) {
                            if turn.has_start {
                                if let Some(u) = row_uuid {
                                    turn.uuids.insert(u.to_owned());
                                }
                                if let Some(content) = row
                                    .get("message")
                                    .and_then(|m| m.get("content"))
                                    .and_then(Value::as_array)
                                {
                                    for item in content {
                                        if item.get("type").and_then(Value::as_str)
                                            == Some("tool_use")
                                        {
                                            let Some(call_id) =
                                                item.get("id").and_then(Value::as_str)
                                            else {
                                                continue;
                                            };
                                            let Some(name) =
                                                item.get("name").and_then(Value::as_str)
                                            else {
                                                continue;
                                            };
                                            if let Some(action) =
                                                classify_tool(name, item.get("input"))
                                            {
                                                turn.record_call(
                                                    call_id,
                                                    action,
                                                    CallOutcome::Pending,
                                                );
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }

                    if let Some((mut event, ms)) = terminal(&row, "claude") {
                        let already_finalized = finalized_ids.contains(&event.id);
                        if !already_finalized && !parent_closed && !parent_unrelated {
                            if let Some(prev) = active_turns.remove(&key) {
                                event.summary = prev.build_summary();
                                closed_uuids.entry(key).or_default().extend(prev.uuids);
                            }
                            finalized_ids.insert(event.id.clone());
                        }
                        if ms > start && ms <= now {
                            upsert_record(records, event);
                        }
                    }
                }
                "progress" | "system" => {
                    if let (Some(u), Some(p)) = (row_uuid, parent_uuid) {
                        if let Some(turn) = active_turns.get_mut(&key) {
                            if turn.uuids.contains(p) {
                                turn.uuids.insert(u.to_owned());
                            }
                        }
                    }
                }
                _ => {}
            }
        }
    }
}

fn scan_codex_file(
    bytes: &[u8],
    start: i64,
    now: i64,
    partial: &mut bool,
    reaches_start: &mut bool,
    records: &mut HashMap<String, Record>,
) {
    let mut active_turns: HashMap<String, TurnEvidence> = HashMap::new();
    let mut finalized_turns: HashSet<String> = HashSet::new();

    for line in bytes.split(|b| *b == b'\n').filter(|line| !line.is_empty()) {
        let Ok(row) = serde_json::from_slice::<Value>(line) else {
            *partial = true;
            for turn in active_turns.values_mut() {
                turn.ambiguous = true;
            }
            continue;
        };
        *reaches_start |= row
            .get("timestamp")
            .and_then(stamp)
            .is_some_and(|ms| ms <= start);

        let kind = row.get("type").and_then(Value::as_str).unwrap_or("");
        let Some(payload) = row.get("payload") else {
            continue;
        };

        match kind {
            "turn_context" => {
                if let Some(tid) = codex_turn_id(&row, payload) {
                    if !finalized_turns.contains(&tid) {
                        let turn = active_turns.entry(tid).or_default();
                        turn.has_start = true;
                    }
                }
            }
            "event_msg" => {
                let msg_type = payload.get("type").and_then(Value::as_str).unwrap_or("");
                if msg_type == "task_started" {
                    if let Some(tid) = codex_turn_id(&row, payload) {
                        if !finalized_turns.contains(&tid) {
                            let turn = active_turns.entry(tid).or_default();
                            turn.has_start = true;
                        }
                    } else {
                        for turn in active_turns.values_mut() {
                            turn.ambiguous = true;
                        }
                    }
                    continue;
                }

                if let Some((mut event, ms)) = terminal(&row, "codex") {
                    let tid = payload.get("turn_id").and_then(Value::as_str).unwrap_or("");
                    if !tid.is_empty() && !finalized_turns.contains(tid) {
                        if let Some(turn) = active_turns.remove(tid) {
                            event.summary = turn.build_summary();
                        }
                        finalized_turns.insert(tid.to_owned());
                    }
                    if ms > start && ms <= now {
                        upsert_record(records, event);
                    }
                }
            }
            "response_item" => {
                let p_type = payload.get("type").and_then(Value::as_str).unwrap_or("");
                let explicit_tid = codex_turn_id(&row, payload);
                let target_turn: Option<&mut TurnEvidence> = if let Some(tid) = explicit_tid {
                    if finalized_turns.contains(&tid) {
                        None
                    } else {
                        let turn = active_turns.entry(tid).or_default();
                        if !turn.has_start {
                            turn.ambiguous = true;
                        }
                        Some(turn)
                    }
                } else if active_turns.len() == 1 {
                    let only = active_turns.values_mut().next();
                    only.filter(|t| t.has_start && !t.ambiguous)
                } else {
                    None
                };

                let Some(turn) = target_turn else {
                    continue;
                };

                let call_id = payload
                    .get("call_id")
                    .and_then(Value::as_str)
                    .or_else(|| payload.get("id").and_then(Value::as_str))
                    .unwrap_or("");
                if call_id.is_empty() {
                    continue;
                }

                match p_type {
                    "function_call" | "custom_tool_call" => {
                        let Some(name) = payload.get("name").and_then(Value::as_str) else {
                            continue;
                        };
                        let args = parse_codex_arguments(
                            payload.get("arguments").or_else(|| payload.get("input")),
                        );
                        if let Some(action) = classify_tool(name, args.as_ref()) {
                            turn.record_call(call_id, action, CallOutcome::Pending);
                        }
                    }
                    "local_shell_call" => {
                        if let Some(action) = classify_tool("local_shell_call", Some(payload)) {
                            let outcome = match payload
                                .get("status")
                                .and_then(Value::as_str)
                                .map(str::to_ascii_lowercase)
                                .as_deref()
                            {
                                Some("completed") => evaluate_outcome(&action, payload, None),
                                Some("failed" | "error") => CallOutcome::Failed,
                                _ => CallOutcome::Pending,
                            };
                            turn.record_call(call_id, action, outcome);
                        }
                    }
                    "web_search_call" => {
                        let outcome = match payload
                            .get("status")
                            .and_then(Value::as_str)
                            .map(str::to_ascii_lowercase)
                            .as_deref()
                        {
                            Some("completed") => CallOutcome::Confirmed,
                            Some("failed" | "error") => CallOutcome::Failed,
                            _ => CallOutcome::Pending,
                        };
                        turn.record_call(call_id, ActionKind::Search, outcome);
                    }
                    "function_call_output"
                    | "custom_tool_call_output"
                    | "local_shell_call_output" => {
                        turn.apply_outcome_with_hint(call_id, payload, None);
                    }
                    _ => {}
                }
            }
            _ => {}
        }
    }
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
        if provider == "claude" {
            scan_claude_file(
                &bytes,
                start,
                now,
                &mut history.partial,
                &mut reaches_start,
                records,
            );
        } else {
            scan_codex_file(
                &bytes,
                start,
                now,
                &mut history.partial,
                &mut reaches_start,
                records,
            );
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

pub fn default_antigravity_history_path() -> PathBuf {
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        PathBuf::from(local)
            .join("Lumen")
            .join("antigravity-history.json")
    } else {
        std::env::temp_dir().join("lumen-antigravity-history.json")
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct StoredAntigravityRecord {
    id: String,
    state: String,
    ended_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    summary: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct AntigravityHistoryDisk {
    v: u32,
    #[serde(default)]
    partial: bool,
    #[serde(default)]
    records: Vec<StoredAntigravityRecord>,
}

#[derive(Default)]
struct AntigravityHistoryInner {
    partial: bool,
    records: Vec<StoredAntigravityRecord>,
}

/// Armazenamento local durável de fins confirmados do Antigravity (janela de 24h,
/// limite de 64 registros, apenas IDs opacos e estado confirmado).
pub struct AntigravityHistoryStore {
    path: PathBuf,
    inner: Mutex<AntigravityHistoryInner>,
}

fn is_valid_hex_24(id: &str) -> bool {
    id.len() == 24
        && id
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

fn canonical_history_state(state: &str) -> Option<&'static str> {
    match state {
        "done" => Some("done"),
        "error" => Some("error"),
        "interrupted" => Some("interrupted"),
        _ => None,
    }
}

impl AntigravityHistoryStore {
    pub fn new(path: PathBuf) -> Self {
        let mut inner = AntigravityHistoryInner::default();
        match fs::read(&path) {
            Ok(bytes) => match serde_json::from_slice::<AntigravityHistoryDisk>(&bytes) {
                Ok(disk) if disk.v == 1 => {
                    inner.partial = disk.partial;
                    let mut seen = HashSet::new();
                    for rec in disk.records {
                        if is_valid_hex_24(&rec.id)
                            && canonical_history_state(&rec.state).is_some()
                            && seen.insert(rec.id.clone())
                        {
                            inner.records.push(rec);
                        } else {
                            inner.partial = true;
                        }
                    }
                }
                _ => {
                    inner.partial = true;
                }
            },
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => {
                inner.partial = true;
            }
        }
        Self {
            path,
            inner: Mutex::new(inner),
        }
    }

    /// Grava um fim de rodada confirmado se ainda não estiver registrado.
    /// Retorna `true` quando inseriu um novo registro.
    pub fn record_confirmed_end(
        &self,
        id: &str,
        state: &str,
        ended_at_ms: i64,
        now_ms: i64,
    ) -> bool {
        if !is_valid_hex_24(id) {
            return false;
        }
        let Some(canonical_state) = canonical_history_state(state) else {
            return false;
        };
        let ended_at = ended_at_ms / 1000;
        let now_sec = now_ms / 1000;
        let start_sec = now_sec - (WINDOW_MS / 1000);
        if ended_at <= start_sec || ended_at > now_sec {
            return false;
        }

        let mut guard = self.inner.lock().unwrap();
        if guard.records.iter().any(|r| r.id == id) {
            return false;
        }

        guard.records.push(StoredAntigravityRecord {
            id: id.to_owned(),
            state: canonical_state.to_owned(),
            ended_at,
            summary: None,
        });
        guard.records.retain(|r| r.ended_at > start_sec);
        guard
            .records
            .sort_unstable_by(|a, b| b.ended_at.cmp(&a.ended_at).then_with(|| a.id.cmp(&b.id)));
        if guard.records.len() > RECORD_LIMIT {
            guard.partial = true;
            guard.records.truncate(RECORD_LIMIT);
        }

        self.save_locked(&guard);
        true
    }

    /// Mescla os registros válidos na janela de 24h no snapshot `History`,
    /// mantendo a ordenação, deduplicação por ID, o limite de 64 e a flag `partial`.
    pub(super) fn merge_into(&self, history: &mut History, now_ms: i64) {
        let now_sec = now_ms / 1000;
        let start_sec = now_sec - (WINDOW_MS / 1000);

        let guard = self.inner.lock().unwrap();
        history.partial |= guard.partial;

        let mut by_id: HashMap<String, Record> = HashMap::with_capacity(history.records.len() + guard.records.len());
        for r in history.records.drain(..) {
            upsert_record(&mut by_id, r);
        }
        for r in &guard.records {
            if r.ended_at <= start_sec || r.ended_at > now_sec {
                continue;
            }
            let Some(state) = canonical_history_state(&r.state) else {
                continue;
            };
            upsert_record(
                &mut by_id,
                Record {
                    id: r.id.clone(),
                    provider: "antigravity",
                    state,
                    ended_at: r.ended_at,
                    summary: r.summary.clone(),
                },
            );
        }

        history.records = by_id.into_values().collect();
        history
            .records
            .sort_unstable_by(|a, b| b.ended_at.cmp(&a.ended_at).then_with(|| a.id.cmp(&b.id)));
        history.partial |= history.records.len() > RECORD_LIMIT;
        history.records.truncate(RECORD_LIMIT);
    }

    fn save_locked(&self, inner: &AntigravityHistoryInner) {
        if let Some(parent) = self.path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let disk = AntigravityHistoryDisk {
            v: 1,
            partial: inner.partial,
            records: inner.records.clone(),
        };
        let Ok(json) = serde_json::to_vec(&disk) else {
            return;
        };
        let tmp = self.path.with_extension("json.tmp");
        if let Ok(mut f) = File::create(&tmp) {
            if f.write_all(&json).is_ok() && f.sync_all().is_ok() {
                drop(f);
                let _ = fs::rename(&tmp, &self.path);
                return;
            }
        }
        let _ = fs::remove_file(&tmp);
    }
}

pub(super) fn payload(history: &History, at: i64) -> String {
    serde_json::json!({
        "v": 1,
        "generated_at": at / 1000,
        "partial": history.partial,
        "records": history.records
    })
    .to_string()
}

/// Ajusta os resumos para caber no envelope MQTT cifrado de 10.240 bytes.
/// Remove apenas resumos dos registros menos prioritários (mais antigos / maior ID),
/// preservando todos os registros e a flag `partial` original.
pub(super) fn prepare_publish(
    history: &mut History,
    at: i64,
) -> Result<(String, HistoryStats), HistoryStats> {
    let eligible = history.records.len();
    let without_evidence = history
        .records
        .iter()
        .filter(|r| r.summary.is_none())
        .count();
    let mut omitted_for_budget = 0;

    let mut plain = payload(history, at);
    let mut envelope_bytes = sealed_mqtt_envelope_len("lumen", plain.len());

    while envelope_bytes > MAX_ENVELOPE_BYTES {
        let Some(pos) = history.records.iter().rposition(|r| r.summary.is_some()) else {
            return Err(HistoryStats {
                eligible,
                enriched: 0,
                without_evidence,
                omitted_for_budget,
                envelope_bytes,
            });
        };
        history.records[pos].summary = None;
        omitted_for_budget += 1;
        plain = payload(history, at);
        envelope_bytes = sealed_mqtt_envelope_len("lumen", plain.len());
    }

    let enriched = history
        .records
        .iter()
        .filter(|r| r.summary.is_some())
        .count();
    Ok((
        plain,
        HistoryStats {
            eligible,
            enriched,
            without_evidence,
            omitted_for_budget,
            envelope_bytes,
        },
    ))
}

#[cfg(test)]
pub(super) fn synthetic_mqtt_payload(now: i64) -> String {
    let mut records = HashMap::new();
    let mut partial = false;
    let mut reaches_start = false;
    let claude = r#"{"type":"user","sessionId":"synthetic-claude","uuid":"u","message":{"content":"private prompt"}}
{"type":"assistant","sessionId":"synthetic-claude","uuid":"a","parentUuid":"u","message":{"content":[{"type":"tool_use","id":"read","name":"Read","input":{"file_path":"private.txt"}}]}}
{"type":"user","sessionId":"synthetic-claude","uuid":"r","parentUuid":"a","message":{"content":[{"type":"tool_result","tool_use_id":"read","content":"private result"}]}}
{"type":"assistant","sessionId":"synthetic-claude","uuid":"end","parentUuid":"r","timestamp":1800000000000,"message":{"stop_reason":"end_turn"}}"#;
    let codex = r#"{"type":"event_msg","payload":{"type":"task_started","turn_id":"synthetic-codex"}}
{"type":"response_item","payload":{"type":"function_call","call_id":"test","name":"exec_command","arguments":{"cmd":"cargo test"}}}
{"type":"response_item","payload":{"type":"function_call_output","call_id":"test","output":{"metadata":{"exit_code":0}}}}
{"type":"event_msg","timestamp":1799999999000,"payload":{"type":"task_complete","turn_id":"synthetic-codex"}}"#;
    scan_claude_file(
        claude.as_bytes(),
        now - WINDOW_MS,
        now,
        &mut partial,
        &mut reaches_start,
        &mut records,
    );
    scan_codex_file(
        codex.as_bytes(),
        now - WINDOW_MS,
        now,
        &mut partial,
        &mut reaches_start,
        &mut records,
    );
    let mut history = History {
        partial,
        records: records.into_values().collect(),
    };
    history
        .records
        .sort_by_key(|record| std::cmp::Reverse(record.ended_at));
    prepare_publish(&mut history, now).unwrap().0
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::esp32_bridge::crypto::{open_mqtt_envelope, seal_mqtt_envelope};
    use serde_json::json;

    struct TempDir(PathBuf);
    impl TempDir {
        fn new(name: &str) -> Self {
            let p = std::env::temp_dir().join(format!(
                "bento-history-{name}-{}-{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            fs::create_dir_all(&p).unwrap();
            Self(p)
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn now_ms() -> i64 {
        std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_millis() as i64
    }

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
        let root = TempDir::new("two-rounds");
        let claude = root.0.join("claude");
        fs::create_dir_all(&claude).unwrap();
        let point = now_ms();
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
        let result = scan(&claude, &root.0.join("codex"), point);
        assert_eq!(result.records.len(), 2);
        assert!(!result.partial);
        assert!(result.records[0].ended_at > result.records[1].ended_at);
        assert!(result.records.iter().all(|r| r.summary.is_none()));
    }

    #[test]
    fn claude_realistic_turns_isolated_simultaneous_and_no_leakage() {
        let root = TempDir::new("claude-turns");
        let claude = root.0.join("claude");
        let codex = root.0.join("codex");
        fs::create_dir_all(&claude).unwrap();
        fs::create_dir_all(&codex).unwrap();

        let now = now_ms();
        let lines = vec![
            // Sessão A, Turno 1: editou 2 arquivos distintos + rodou cargo test (sem resultado estruturado)
            json!({"type":"user","sessionId":"sess-a","uuid":"u1","parentUuid":null,"timestamp":now - 120_000,"message":{"role":"user","content":"SEGREDO prompt privado A"}}),
            json!({"type":"assistant","sessionId":"sess-a","uuid":"a1","parentUuid":"u1","timestamp":now - 115_000,"message":{"stop_reason":"tool_use","content":[
                {"type":"tool_use","id":"c1","name":"Edit","input":{"file_path":"C:\\Users\\x\\repo-secreto\\src\\lib.rs","old_string":"a","new_string":"b"}},
                {"type":"tool_use","id":"c2","name":"Write","input":{"file_path":"C:\\Users\\x\\repo-secreto\\src\\main.rs","content":"fn main(){}"}},
                {"type":"tool_use","id":"c3","name":"Edit","input":{"file_path":"C:\\Users\\x\\repo-secreto\\src\\lib.rs","old_string":"b","new_string":"c"}}
            ]}}),
            json!({"type":"user","sessionId":"sess-a","uuid":"u2","parentUuid":"a1","timestamp":now - 110_000,"toolUseResult":{"type":"update"},"message":{"role":"user","content":[
                {"type":"tool_result","tool_use_id":"c1","is_error":false,"content":"ok"},
                {"type":"tool_result","tool_use_id":"c2","is_error":false,"content":"ok"},
                {"type":"tool_result","tool_use_id":"c3","is_error":false,"content":"ok"}
            ]}}),
            json!({"type":"assistant","sessionId":"sess-a","uuid":"a2","parentUuid":"u2","timestamp":now - 105_000,"message":{"stop_reason":"tool_use","content":[
                {"type":"tool_use","id":"c4","name":"Bash","input":{"command":"cargo test --lib"}}
            ]}}),
            json!({"type":"user","sessionId":"sess-a","uuid":"u3","parentUuid":"a2","timestamp":now - 102_000,"message":{"role":"user","content":[
                {"type":"tool_result","tool_use_id":"c4","is_error":false,"content":"test result: ok. 10 passed"}
            ]}}),
            json!({"type":"assistant","sessionId":"sess-a","uuid":"a3","parentUuid":"u3","timestamp":now - 100_000,"message":{"id":"turn-a1","stop_reason":"end_turn","content":[{"type":"text","text":"RESPOSTA PRIVADA"}]}}),
            // Sessão B simultânea: leu 1 arquivo e fez 1 busca (sem edição!)
            json!({"type":"user","sessionId":"sess-b","uuid":"bu1","timestamp":now - 95_000,"message":{"role":"user","content":"analise"}}),
            json!({"type":"assistant","sessionId":"sess-b","uuid":"ba1","parentUuid":"bu1","timestamp":now - 92_000,"message":{"stop_reason":"tool_use","content":[
                {"type":"tool_use","id":"bc1","name":"Read","input":{"file_path":"/tmp/segredo.txt"}},
                {"type":"tool_use","id":"bc2","name":"Grep","input":{"pattern":"token_secreto"}}
            ]}}),
            json!({"type":"user","sessionId":"sess-b","uuid":"bu2","parentUuid":"ba1","timestamp":now - 91_000,"message":{"role":"user","content":[
                {"type":"tool_result","tool_use_id":"bc1","content":"conteudo"},
                {"type":"tool_result","tool_use_id":"bc2","content":"match"}
            ]}}),
            json!({"type":"assistant","sessionId":"sess-b","uuid":"ba2","parentUuid":"bu2","timestamp":now - 90_000,"message":{"id":"turn-b1","stop_reason":"end_turn","content":[]}}),
            // Sessão A, Turno 2 consecutivo: tentativa de edição falhou + leitura apenas; NÃO herda turno 1!
            json!({"type":"user","sessionId":"sess-a","uuid":"u4","parentUuid":"a3","timestamp":now - 60_000,"message":{"role":"user","content":"tente outro"}}),
            json!({"type":"assistant","sessionId":"sess-a","uuid":"a4","parentUuid":"u4","timestamp":now - 55_000,"message":{"stop_reason":"tool_use","content":[
                {"type":"tool_use","id":"c5","name":"Edit","input":{"file_path":"src/x.rs","old_string":"a","new_string":"b"}},
                {"type":"tool_use","id":"c6","name":"Read","input":{"file_path":"src/y.rs"}}
            ]}}),
            json!({"type":"user","sessionId":"sess-a","uuid":"u5","parentUuid":"a4","timestamp":now - 52_000,"message":{"role":"user","content":[
                {"type":"tool_result","tool_use_id":"c5","is_error":true,"content":"denied"},
                {"type":"tool_result","tool_use_id":"c6","content":"file contents"}
            ]}}),
            json!({"type":"assistant","sessionId":"sess-a","uuid":"a5","parentUuid":"u5","timestamp":now - 50_000,"message":{"id":"turn-a2","stop_reason":"end_turn","content":[]}}),
        ];

        fs::write(
            claude.join("sess.jsonl"),
            lines
                .iter()
                .map(Value::to_string)
                .collect::<Vec<_>>()
                .join("\n")
                + "\n",
        )
        .unwrap();

        let hist = scan(&claude, &codex, now);
        assert_eq!(hist.records.len(), 3);
        assert_eq!(hist.records[0].summary.as_deref(), Some("Leu 1 arquivo"));
        assert_eq!(
            hist.records[1].summary.as_deref(),
            Some("Leu 1 arquivo; fez 1 busca")
        );
        assert_eq!(
            hist.records[2].summary.as_deref(),
            Some("Editou 2 arquivos; executou testes; resultado não confirmado")
        );

        let serialized = payload(&hist, now);
        for forbidden in [
            "SEGREDO",
            "repo-secreto",
            "RESPOSTA PRIVADA",
            "token_secreto",
            "sess-a",
            "turn-a1",
            "lib.rs",
        ] {
            assert!(!serialized.contains(forbidden), "vazou: {forbidden}");
        }
    }

    #[test]
    fn codex_turns_concurrent_unscoped_error_abort_and_structured_tests() {
        let root = TempDir::new("codex-turns");
        let claude = root.0.join("claude");
        let codex = root.0.join("codex");
        fs::create_dir_all(&claude).unwrap();
        fs::create_dir_all(&codex).unwrap();

        let now = now_ms();
        // Arquivo 1: dois turnos simultâneos com turn_id explícito + item ambíguo sem turn_id ignorado
        let lines_concurrent = vec![
            json!({"timestamp":now - 100_000,"type":"turn_context","payload":{"turn_id":"t1","cwd":"C:\\privado\\projeto-x"}}),
            json!({"timestamp":now - 99_000,"type":"event_msg","payload":{"type":"task_started","turn_id":"t2"}}),
            // Item sem turn_id durante 2 turnos simultâneos -> ambíguo, não pode contaminar t1 nem t2!
            json!({"timestamp":now - 98_000,"type":"response_item","payload":{"type":"custom_tool_call","call_id":"amb1","name":"apply_patch","input":"*** Update File: secret.rs\n"}}),
            json!({"timestamp":now - 97_000,"type":"response_item","payload":{"type":"custom_tool_call_output","call_id":"amb1","output":"{\"metadata\":{\"exit_code\":0}}"}}),
            // t1: apply_patch confirmado + teste com resultado estruturado (2 testes passaram)
            json!({"timestamp":now - 96_000,"type":"response_item","payload":{"type":"custom_tool_call","call_id":"p1","name":"apply_patch","turn_id":"t1","input":"*** Update File: a.rs\n*** Add File: b.rs\n"}}),
            json!({"timestamp":now - 95_000,"type":"response_item","payload":{"type":"custom_tool_call_output","call_id":"p1","turn_id":"t1","output":"{\"output\":\"Success\",\"metadata\":{\"exit_code\":0}}"}}),
            json!({"timestamp":now - 94_000,"type":"response_item","payload":{"type":"function_call","call_id":"tst1","name":"exec_command","turn_id":"t1","arguments":"{\"cmd\":\"cargo test\"}"}}),
            json!({"timestamp":now - 93_000,"type":"response_item","payload":{"type":"function_call_output","call_id":"tst1","turn_id":"t1","output":"{\"metadata\":{\"exit_code\":0},\"test_results\":{\"passed\":2,\"failed\":0}}"}}),
            json!({"timestamp":now - 92_000,"type":"event_msg","payload":{"type":"task_complete","turn_id":"t1","last_agent_message":"texto livre nunca exportado"}}),
            // t2: tentativa de edição sem resultado + turn_aborted -> mantém estado interrupted, sem resumo fabricado
            json!({"timestamp":now - 91_000,"type":"response_item","payload":{"type":"custom_tool_call","call_id":"p2","name":"apply_patch","turn_id":"t2","input":"*** Update File: c.rs\n"}}),
            json!({"timestamp":now - 90_000,"type":"event_msg","payload":{"type":"turn_aborted","turn_id":"t2"}}),
        ];

        // Arquivo 2: formato sem turn_id nas ações individuais, único turno ativo, 2 execuções de teste sem confirmação
        let lines_interval = [
            json!({"timestamp":now - 50_000,"type":"event_msg","payload":{"type":"task_started","turn_id":"t3"}}),
            json!({"timestamp":now - 48_000,"type":"response_item","payload":{"type":"function_call","call_id":"e1","name":"exec_command","arguments":"{\"cmd\":\"pytest\"}"}}),
            json!({"timestamp":now - 47_000,"type":"response_item","payload":{"type":"function_call_output","call_id":"e1","output":"{\"metadata\":{\"exit_code\":0}}"}}),
            json!({"timestamp":now - 46_000,"type":"response_item","payload":{"type":"function_call","call_id":"e2","name":"exec_command","arguments":"{\"cmd\":\"pytest -k foo\"}"}}),
            json!({"timestamp":now - 45_000,"type":"response_item","payload":{"type":"function_call_output","call_id":"e2","output":"{\"metadata\":{\"exit_code\":1}}"}}),
            json!({"timestamp":now - 40_000,"type":"event_msg","payload":{"type":"task_complete","turn_id":"t3","is_error":true}}),
        ];

        fs::write(
            codex.join("rollout-1.jsonl"),
            lines_concurrent
                .iter()
                .map(Value::to_string)
                .collect::<Vec<_>>()
                .join("\n")
                + "\n",
        )
        .unwrap();
        fs::write(
            codex.join("rollout-2.jsonl"),
            lines_interval
                .iter()
                .map(Value::to_string)
                .collect::<Vec<_>>()
                .join("\n")
                + "\n",
        )
        .unwrap();

        let hist = scan(&claude, &codex, now);
        assert_eq!(hist.records.len(), 3);
        assert_eq!(hist.records[0].state, "error");
        assert_eq!(
            hist.records[0].summary.as_deref(),
            Some("Executou testes 2 vezes; resultado não confirmado")
        );
        assert_eq!(hist.records[1].state, "interrupted");
        assert_eq!(hist.records[1].summary, None);
        assert_eq!(hist.records[2].state, "done");
        assert_eq!(
            hist.records[2].summary.as_deref(),
            Some("Editou 2 arquivos; 2 testes passaram")
        );

        let serialized = payload(&hist, now);
        for forbidden in [
            "projeto-x",
            "secret.rs",
            "texto livre nunca exportado",
            "a.rs",
            "t1",
            "t2",
            "t3",
        ] {
            assert!(!serialized.contains(forbidden), "vazou: {forbidden}");
        }
    }

    #[test]
    fn missing_start_truncated_file_and_duplicate_lines_are_safe_and_idempotent() {
        let root = TempDir::new("truncated-dups");
        let claude = root.0.join("claude");
        let codex = root.0.join("codex");
        fs::create_dir_all(&claude).unwrap();
        fs::create_dir_all(&codex).unwrap();

        let now = now_ms();
        // Claude: início ausente (sem user prompt antes do primeiro end_turn) + linhas duplicadas no segundo turno
        let mut c_lines = vec![
            json!({"type":"assistant","sessionId":"s1","uuid":"a0","timestamp":now - 200_000,"message":{"stop_reason":"tool_use","content":[{"type":"tool_use","id":"x0","name":"Edit","input":{"file_path":"lost.rs"}}]}}),
            json!({"type":"user","sessionId":"s1","uuid":"u0","timestamp":now - 195_000,"message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"x0","content":"ok"}]}}),
            json!({"type":"assistant","sessionId":"s1","uuid":"a1","timestamp":now - 190_000,"message":{"id":"turn-no-start","stop_reason":"end_turn","content":[]}}),
            // Turno completo depois + linhas duplicadas
            json!({"type":"user","sessionId":"s1","uuid":"u2","parentUuid":"a1","timestamp":now - 100_000,"message":{"role":"user","content":"ok"}}),
            json!({"type":"assistant","sessionId":"s1","uuid":"a2","parentUuid":"u2","timestamp":now - 95_000,"message":{"stop_reason":"tool_use","content":[{"type":"tool_use","id":"x1","name":"Edit","input":{"file_path":"ok.rs"}}]}}),
            json!({"type":"assistant","sessionId":"s1","uuid":"a2","parentUuid":"u2","timestamp":now - 95_000,"message":{"stop_reason":"tool_use","content":[{"type":"tool_use","id":"x1","name":"Edit","input":{"file_path":"ok.rs"}}]}}),
            json!({"type":"user","sessionId":"s1","uuid":"u3","parentUuid":"a2","timestamp":now - 92_000,"message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"x1","is_error":false,"content":"ok"}]}}),
            json!({"type":"user","sessionId":"s1","uuid":"u3","parentUuid":"a2","timestamp":now - 92_000,"message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"x1","is_error":false,"content":"ok"}]}}),
            json!({"type":"assistant","sessionId":"s1","uuid":"a3","parentUuid":"u3","timestamp":now - 90_000,"message":{"id":"turn-ok","stop_reason":"end_turn","content":[]}}),
            json!({"type":"assistant","sessionId":"s1","uuid":"a3","parentUuid":"u3","timestamp":now - 90_000,"message":{"id":"turn-ok","stop_reason":"end_turn","content":[]}}),
        ];
        // A repeated start after the tool result cannot reset the turn.
        c_lines.insert(8, c_lines[3].clone());
        fs::write(
            claude.join("s1.jsonl"),
            c_lines
                .iter()
                .map(Value::to_string)
                .collect::<Vec<_>>()
                .join("\n")
                + "\n",
        )
        .unwrap();

        // Codex arquivo > 256 KiB truncado: primeira metade de turno sem task_started, depois turno completo
        let mut big = String::new();
        for i in 0..3200 {
            big.push_str(&format!("{{\"timestamp\":{},\"type\":\"response_item\",\"payload\":{{\"type\":\"reasoning\",\"id\":\"r{i}\"}}}}\n", now - 300_000 + i));
        }
        big.push_str(&json!({"timestamp":now - 80_000,"type":"response_item","payload":{"type":"custom_tool_call","call_id":"cut1","name":"apply_patch","turn_id":"t-cut","input":"*** Update File: cut.rs\n"}}).to_string());
        big.push('\n');
        big.push_str(&json!({"timestamp":now - 79_000,"type":"response_item","payload":{"type":"custom_tool_call_output","call_id":"cut1","turn_id":"t-cut","output":"{\"metadata\":{\"exit_code\":0}}"}}).to_string());
        big.push('\n');
        big.push_str(&json!({"timestamp":now - 78_000,"type":"event_msg","payload":{"type":"task_complete","turn_id":"t-cut"}}).to_string());
        big.push('\n');
        big.push_str(&json!({"timestamp":now - 40_000,"type":"event_msg","payload":{"type":"task_started","turn_id":"t-full"}}).to_string());
        big.push('\n');
        big.push_str(&json!({"timestamp":now - 35_000,"type":"response_item","payload":{"type":"function_call","call_id":"f1","name":"read","arguments":"{\"file_path\":\"a.rs\"}"}}).to_string());
        big.push('\n');
        big.push_str(&json!({"timestamp":now - 34_000,"type":"response_item","payload":{"type":"function_call_output","call_id":"f1","output":"ok"}}).to_string());
        big.push('\n');
        big.push_str(&json!({"timestamp":now - 30_000,"type":"event_msg","payload":{"type":"task_complete","turn_id":"t-full"}}).to_string());
        big.push('\n');
        assert!(big.len() as u64 > BYTE_LIMIT);
        fs::write(codex.join("rollout-big.jsonl"), big).unwrap();

        let h1 = scan(&claude, &codex, now);
        let h2 = scan(&claude, &codex, now);
        assert_eq!(h1, h2);
        assert!(h1.partial);
        assert_eq!(h1.records.len(), 4);
        assert_eq!(h1.records[0].summary.as_deref(), Some("Leu 1 arquivo")); // t-full
        assert_eq!(h1.records[1].summary, None); // t-cut sem início
        assert_eq!(h1.records[2].summary.as_deref(), Some("Editou 1 arquivo")); // turn-ok (não virou 2 com duplicata)
        assert_eq!(h1.records[3].summary, None); // turn-no-start sem início
    }

    #[test]
    fn summary_respects_95_utf8_bytes_and_never_splits_accents() {
        let clauses = vec![
            "editou 12 arquivos".to_owned(),
            "executou testes 3 vezes; resultado não confirmado".to_owned(),
            "executou build 2 vezes".to_owned(),
            "leu 15 arquivos".to_owned(),
            "fez 4 buscas".to_owned(),
        ];
        let s = format_clauses(clauses).unwrap();
        assert!(s.len() <= MAX_SUMMARY_BYTES, "len={} s={s}", s.len());
        assert!(std::str::from_utf8(s.as_bytes()).is_ok());
        assert!(
            s.starts_with("Editou 12 arquivos; executou testes 3 vezes; resultado não confirmado")
        );
        assert!(!s.contains("fez 4 buscas"));

        // Caso extremo com acento na fronteira de 95 bytes
        let accented = "ã".repeat(60); // 120 bytes UTF-8
        let s2 = format_clauses(vec![accented]).unwrap();
        assert!(s2.len() <= MAX_SUMMARY_BYTES);
        assert_eq!(s2.len() % 2, 0);
        assert!(std::str::from_utf8(s2.as_bytes()).is_ok());
    }

    #[test]
    fn worst_case_64_records_fits_encrypted_mqtt_envelope_10kib() {
        let key = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
        // Pior caso: 95 bytes UTF-8 exatos, com acentos e caracteres escapados em JSON.
        let mut worst_summary = String::from("Executou testes; não confirmado \"ok\" C:\tmp ção ");
        while worst_summary.len() < MAX_SUMMARY_BYTES {
            worst_summary.push('x');
        }
        assert_eq!(worst_summary.len(), MAX_SUMMARY_BYTES);
        let records: Vec<Record> = (0..RECORD_LIMIT)
            .map(|i| Record {
                id: format!("{i:024x}"),
                provider: if i % 2 == 0 { "claude" } else { "codex" },
                state: if i % 3 == 0 { "interrupted" } else { "done" },
                ended_at: 1_800_000_000 - (i as i64 * 60),
                summary: Some(worst_summary.clone()),
            })
            .collect();
        let mut hist = History {
            partial: false,
            records,
        };

        let (plain, stats) = prepare_publish(&mut hist, 1_800_000_000_000).expect("must fit");
        let sealed = seal_mqtt_envelope(key, "lumen", &plain).unwrap();
        let max_sum_bytes = hist
            .records
            .iter()
            .filter_map(|r| r.summary.as_ref().map(|s| s.len()))
            .max()
            .unwrap_or(0);
        eprintln!(
            "METRICS worst64: eligible={} enriched={} omitted={} max_summary_bytes={} envelope_bytes={}",
            stats.eligible, stats.enriched, stats.omitted_for_budget, max_sum_bytes, sealed.len()
        );
        assert_eq!(sealed.len(), stats.envelope_bytes);
        assert!(
            sealed.len() <= MAX_ENVELOPE_BYTES,
            "sealed={} > {MAX_ENVELOPE_BYTES}",
            sealed.len()
        );
        assert_eq!(hist.records.len(), RECORD_LIMIT);
        assert!(hist
            .records
            .iter()
            .filter_map(|r| r.summary.as_deref())
            .all(|s| s == worst_summary));
        assert!(!hist.partial);
        assert!(stats.enriched > 0);
        assert!(stats.omitted_for_budget > 0);
        assert_eq!(stats.enriched + stats.omitted_for_budget, RECORD_LIMIT);

        // Prioridade: os mais recentes têm resumo; após o corte, os mais antigos ficam sem resumo.
        let first_none = hist
            .records
            .iter()
            .position(|r| r.summary.is_none())
            .unwrap();
        assert!(hist.records[..first_none]
            .iter()
            .all(|r| r.summary.is_some()));
        assert!(hist.records[first_none..]
            .iter()
            .all(|r| r.summary.is_none()));

        // A mudança de um resumo com os mesmos registros é detectada por PartialEq.
        let mut without_first = hist.clone();
        without_first.records[0].summary = None;
        assert_ne!(hist, without_first);

        // Decriptação e compatibilidade sem campo summary nos omitidos
        let (_, opened) = open_mqtt_envelope(key, &sealed).unwrap();
        let parsed: Value = serde_json::from_str(&opened).unwrap();
        assert_eq!(parsed["records"].as_array().unwrap().len(), RECORD_LIMIT);
        assert!(parsed["records"][first_none].get("summary").is_none());

        // Se nem o pacote de metadados couber, retorna erro sem descartar registros
        let huge_meta: Vec<Record> = (0..120)
            .map(|i| Record {
                id: format!("{i:024x}"),
                provider: "claude",
                state: "interrupted",
                ended_at: 1_800_000_000 - i as i64,
                summary: None,
            })
            .collect();
        let mut overflow = History {
            partial: false,
            records: huge_meta,
        };
        assert!(prepare_publish(&mut overflow, 1_800_000_000_000).is_err());
        assert_eq!(overflow.records.len(), 120);
    }

    #[test]
    fn free_text_cannot_confirm_an_edit() {
        assert!(!is_test_command_any("echo pytest"));
        assert!(!is_test_command_any("exit 0; cargo test"));
        let action = ActionKind::Edit {
            paths: vec!["example.rs".into()],
            noop: false,
        };
        let result = json!({"output":"Success. Updated example.rs"});
        assert!(matches!(
            evaluate_outcome(&action, &result, None),
            CallOutcome::Failed
        ));
    }

    #[test]
    fn structured_test_results_vs_unconfirmed_and_no_edit_for_reads() {
        let root = TempDir::new("test-evidence");
        let claude = root.0.join("claude");
        let codex = root.0.join("codex");
        fs::create_dir_all(&claude).unwrap();
        fs::create_dir_all(&codex).unwrap();

        let now = now_ms();
        // Turno 1: teste com resultado estruturado (passou 1)
        // Turno 2: teste com resultado estruturado (falharam 2)
        // Turno 3: teste com exit_code 0 genérico (não confirmado)
        // Turno 4: apenas Edit com old_string == new_string (noop -> sem resumo)
        let c_lines = vec![
            json!({"type":"user","sessionId":"s1","uuid":"u1","timestamp":now - 40_000,"message":{"role":"user","content":"t1"}}),
            json!({"type":"assistant","sessionId":"s1","uuid":"a1","parentUuid":"u1","timestamp":now - 39_000,"message":{"stop_reason":"tool_use","content":[{"type":"tool_use","id":"t1","name":"Bash","input":{"command":"npm test"}}]}}),
            json!({"type":"user","sessionId":"s1","uuid":"u2","parentUuid":"a1","timestamp":now - 38_000,"toolUseResult":{"tests":{"passed":1,"failed":0}},"message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t1","is_error":false,"content":"ok"}]}}),
            json!({"type":"assistant","sessionId":"s1","uuid":"a2","parentUuid":"u2","timestamp":now - 37_000,"message":{"id":"m1","stop_reason":"end_turn","content":[]}}),
            json!({"type":"user","sessionId":"s1","uuid":"u3","parentUuid":"a2","timestamp":now - 30_000,"message":{"role":"user","content":"t2"}}),
            json!({"type":"assistant","sessionId":"s1","uuid":"a3","parentUuid":"u3","timestamp":now - 29_000,"message":{"stop_reason":"tool_use","content":[{"type":"tool_use","id":"t2","name":"Bash","input":{"command":"cargo test"}}]}}),
            json!({"type":"user","sessionId":"s1","uuid":"u4","parentUuid":"a3","timestamp":now - 28_000,"toolUseResult":{"tests":{"passed":3,"failed":2}},"message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t2","is_error":true,"content":"fail"}]}}),
            json!({"type":"assistant","sessionId":"s1","uuid":"a4","parentUuid":"u4","timestamp":now - 27_000,"message":{"id":"m2","stop_reason":"end_turn","content":[]}}),
            json!({"type":"user","sessionId":"s1","uuid":"u5","parentUuid":"a4","timestamp":now - 20_000,"message":{"role":"user","content":"t3"}}),
            json!({"type":"assistant","sessionId":"s1","uuid":"a5","parentUuid":"u5","timestamp":now - 19_000,"message":{"stop_reason":"tool_use","content":[{"type":"tool_use","id":"t3","name":"Bash","input":{"command":"pytest"}}]}}),
            json!({"type":"user","sessionId":"s1","uuid":"u6","parentUuid":"a5","timestamp":now - 18_000,"toolUseResult":{"exit_code":0},"message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t3","is_error":false,"content":"3 passed"}]}}),
            json!({"type":"assistant","sessionId":"s1","uuid":"a6","parentUuid":"u6","timestamp":now - 17_000,"message":{"id":"m3","stop_reason":"end_turn","content":[]}}),
            json!({"type":"user","sessionId":"s1","uuid":"u7","parentUuid":"a6","timestamp":now - 10_000,"message":{"role":"user","content":"t4"}}),
            json!({"type":"assistant","sessionId":"s1","uuid":"a7","parentUuid":"u7","timestamp":now - 9_000,"message":{"stop_reason":"tool_use","content":[{"type":"tool_use","id":"t4","name":"Edit","input":{"file_path":"a.rs","old_string":"same","new_string":"same"}}]}}),
            json!({"type":"user","sessionId":"s1","uuid":"u8","parentUuid":"a7","timestamp":now - 8_000,"message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t4","is_error":false,"content":"ok"}]}}),
            json!({"type":"assistant","sessionId":"s1","uuid":"a8","parentUuid":"u8","timestamp":now - 7_000,"message":{"id":"m4","stop_reason":"end_turn","content":[]}}),
        ];
        fs::write(
            claude.join("tests.jsonl"),
            c_lines
                .iter()
                .map(Value::to_string)
                .collect::<Vec<_>>()
                .join("\n")
                + "\n",
        )
        .unwrap();

        let hist = scan(&claude, &codex, now);
        assert_eq!(hist.records.len(), 4);
        assert_eq!(hist.records[0].summary, None);
        assert_eq!(
            hist.records[1].summary.as_deref(),
            Some("Executou testes; resultado não confirmado")
        );
        assert_eq!(
            hist.records[2].summary.as_deref(),
            Some("2 testes falharam")
        );
        assert_eq!(hist.records[3].summary.as_deref(), Some("1 teste passou"));
    }

    #[test]
    fn antigravity_history_records_only_confirmed_ends_persists_dedups_and_prunes() {
        let root = TempDir::new("agy-history");
        let path = root.0.join("antigravity-history.json");
        let now = 1_800_000_000_000;

        let id1 = super::super::agent_status::antigravity_round_id("conv-1", 1);
        let id2 = super::super::agent_status::antigravity_round_id("conv-1", 2);
        let id3 = super::super::agent_status::antigravity_round_id("conv-1", 3);
        let id_old = super::super::agent_status::antigravity_round_id("conv-old", 1);

        let store = AntigravityHistoryStore::new(path.clone());
        assert!(store.record_confirmed_end(&id1, "done", now - 60_000, now));
        // Duplicata exata (reentrega) não grava novamente nem altera o carimbo
        assert!(!store.record_confirmed_end(&id1, "done", now - 10_000, now));
        // Segunda rodada na mesma conversa é gravada com ID distinto
        assert!(store.record_confirmed_end(&id2, "error", now - 30_000, now));
        assert!(store.record_confirmed_end(&id3, "interrupted", now - 10_000, now));
        // Estado não confirmado ou ID inválido nunca entram
        assert!(!store.record_confirmed_end(&id_old, "working", now - 5_000, now));
        assert!(!store.record_confirmed_end(&id_old, "unknown", now - 5_000, now));
        assert!(!store.record_confirmed_end("not-hex", "done", now - 5_000, now));
        // Expirado (> 24h) nunca entra
        assert!(!store.record_confirmed_end(&id_old, "done", now - WINDOW_MS - 1000, now));

        // Reinício: recarrega do disco e mantém deduplicação
        let reloaded = AntigravityHistoryStore::new(path.clone());
        assert!(!reloaded.record_confirmed_end(&id1, "done", now - 1_000, now));

        let mut hist = scan(&root.0.join("claude"), &root.0.join("codex"), now);
        reloaded.merge_into(&mut hist, now);
        assert_eq!(hist.records.len(), 3);
        assert!(!hist.partial);
        assert!(hist.records.iter().all(|r| r.provider == "antigravity"));
        assert_eq!(hist.records[0].id, id3);
        assert_eq!(hist.records[0].state, "interrupted");
        assert_eq!(hist.records[1].id, id2);
        assert_eq!(hist.records[1].state, "error");
        assert_eq!(hist.records[2].id, id1);
        assert_eq!(hist.records[2].state, "done");
        assert_eq!(hist.records[2].ended_at, (now - 60_000) / 1000);

        // Nenhum identificador bruto ou segredo no disco ou no payload MQTT
        let disk_txt = fs::read_to_string(&path).unwrap();
        assert!(!disk_txt.contains("conv-1"));
        let (plain, _) = prepare_publish(&mut hist, now).unwrap();
        assert!(!plain.contains("conv-1"));

        // Avanço de 24h poda registros expirados do snapshot
        let later = now + WINDOW_MS;
        let mut hist_later = scan(&root.0.join("claude"), &root.0.join("codex"), later);
        reloaded.merge_into(&mut hist_later, later);
        assert!(hist_later.records.is_empty());
    }
}
