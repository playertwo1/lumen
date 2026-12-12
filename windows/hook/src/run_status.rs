//! What the relay forwards about a local `npm test` / `cargo build` run: a tiny
//! outcome marker, never the command's output.

use serde_json::{Map, Value};

fn structured_exit_code(value: &Value) -> Option<i64> {
    let object = value.as_object()?;
    object
        .get("exit_code")
        .or_else(|| object.get("exitCode"))
        .and_then(Value::as_i64)
        .or_else(|| object.get("outcome").and_then(structured_exit_code))
        .or_else(|| {
            object
                .get("output")?
                .as_array()?
                .iter()
                .find_map(structured_exit_code)
        })
}

/// Forward only a tiny outcome marker; never retain or parse text command output.
pub fn local_run_status(event: &str, map: &Map<String, Value>) -> Option<u8> {
    let tool = map.get("tool_name").and_then(Value::as_str)?;
    if !["Bash", "PowerShell", "shell", "run_command"].contains(&tool) {
        return None;
    }
    let command = map.get("tool_input")?.get("command")?.as_str()?.trim();
    if command.contains('\n') || command.contains('\r') {
        return None;
    }
    let command = command.split_whitespace().collect::<Vec<_>>().join(" ");
    if command != "npm test" && command != "cargo build" {
        return None;
    }

    if event == "PostToolUseFailure" {
        return Some(
            if map.get("is_interrupt").and_then(Value::as_bool) == Some(true) {
                2
            } else {
                1
            },
        );
    }
    if event != "PostToolUse" {
        return None;
    }

    let response = map.get("tool_response");
    let code = map
        .get("exit_code")
        .or_else(|| map.get("exitCode"))
        .and_then(Value::as_i64)
        .or_else(|| response.and_then(structured_exit_code));
    if let Some(code) = code {
        return Some(if code == 0 { 0 } else { 1 });
    }

    if map
        .get("error")
        .and_then(Value::as_str)
        .is_some_and(|s| !s.is_empty())
        || response
            .and_then(|v| v.get("error"))
            .and_then(Value::as_str)
            .is_some_and(|s| !s.is_empty())
    {
        return Some(1);
    }

    match map.get("coucou_agent").and_then(Value::as_str) {
        // Claude's PostToolUse is emitted only after successful tool execution;
        // Antigravity reports a non-empty `error` for failed calls.
        None | Some("claude-desktop") | Some("antigravity") => Some(0),
        // Codex can emit PostToolUse after nonzero exits; an undocumented shape
        // or provider without an explicit outcome must not appear green.
        _ => Some(3),
    }
}
