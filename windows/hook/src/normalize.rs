//! Every agent's hook payload, mapped onto the events and fields the island
//! knows (Claude Code's). Same table as `normalize_event` /
//! `normalize_tool_fields` in the Mac relay (HookServer.swift), plus Cursor's
//! events.

use serde_json::{Map, Value};

/// The canonical name of an agent's event. Unknown names pass through.
pub fn event(name: &str) -> &str {
    match name {
        // Gemini CLI. BeforeToolSelection and AfterModel carry no tool: they pass
        // through under their own names, which the app ignores.
        "BeforeTool" => "PreToolUse",
        "AfterTool" => "PostToolUse",
        "BeforeAgent" => "UserPromptSubmit",
        "AfterAgent" => "Stop",
        "startup" => "SessionStart",
        "exit" => "SessionEnd",
        // Antigravity
        "PreInvocation" => "UserPromptSubmit",
        "PostInvocation" => "PostToolUse",
        // snake_case relays
        "pre_tool_use" => "PreToolUse",
        "post_tool_use" => "PostToolUse",
        "user_prompt_submit" => "UserPromptSubmit",
        "session_start" => "SessionStart",
        "session_end" => "SessionEnd",
        "stop" => "Stop",
        // Copilot CLI (camelCase) — Cursor shares most of these
        "sessionStart" => "SessionStart",
        "userPromptSubmitted" => "UserPromptSubmit",
        "agentStop" => "Stop",
        "notification" => "Notification",
        "preToolUse" => "PreToolUse",
        "postToolUse" => "PostToolUse",
        "permissionRequest" => "PermissionRequest",
        "sessionEnd" => "SessionEnd",
        // Cursor
        "beforeSubmitPrompt" => "UserPromptSubmit",
        "postToolUseFailure" => "PostToolUseFailure",
        "subagentStart" => "SubagentStart",
        "subagentStop" => "SubagentStop",
        other => other,
    }
}

/// Keys of Antigravity's `toolCall.args` the island reads under another name.
const ARG_ALIASES: &[(&str, &str)] = &[
    ("CommandLine", "command"),
    ("FilePath", "file_path"),
    ("Path", "path"),
    ("Url", "url"),
    ("Query", "query"),
    ("Pattern", "pattern"),
];

fn non_empty_str<'a>(map: &'a Map<String, Value>, key: &str) -> Option<&'a str> {
    map.get(key)
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
}

/// Fills `tool_name`, `tool_input`, `session_id` and `cwd` from wherever the
/// agent put them. A field the payload already has is never overwritten.
/// `env` reads an environment variable (a parameter so tests stay pure).
pub fn fields(map: &mut Map<String, Value>, env: &dyn Fn(&str) -> Option<String>) {
    let tool_call = map.get("toolCall").and_then(Value::as_object).cloned();

    if !map.contains_key("tool_name") {
        // Copilot: toolName. Gemini CLI / Antigravity: toolCall.name. Others: tool.
        let name = non_empty_str(map, "toolName")
            .or_else(|| tool_call.as_ref().and_then(|t| non_empty_str(t, "name")))
            .or_else(|| non_empty_str(map, "tool"))
            .map(str::to_string);
        if let Some(name) = name {
            map.insert("tool_name".into(), Value::String(name));
        }
    }

    if !map.contains_key("tool_input") {
        // Copilot sends toolArgs as an object, or as the JSON text of one.
        let args = match map.get("toolArgs") {
            Some(Value::Object(o)) => Some(o.clone()),
            Some(Value::String(s)) => serde_json::from_str::<Value>(s)
                .ok()
                .and_then(|v| v.as_object().cloned()),
            _ => None,
        };
        let input = args.or_else(|| {
            let mut flat = tool_call.as_ref()?.get("args")?.as_object()?.clone();
            for (from, to) in ARG_ALIASES {
                if let Some(v) = flat.get(*from).cloned() {
                    flat.insert((*to).to_string(), v);
                }
            }
            Some(flat)
        });
        if let Some(input) = input {
            map.insert("tool_input".into(), Value::Object(input));
        }
    }

    if non_empty_str(map, "session_id").is_none() {
        let sid = [
            "conversationId",
            "conversation_id",
            "sessionId",
            "GEMINI_SESSION_ID",
        ]
        .iter()
        .find_map(|k| non_empty_str(map, k))
        .map(str::to_string)
        // Only Gemini's own shell sets it; another agent started inside that
        // shell inherits it and must not be filed under Gemini's session.
        .or_else(|| {
            let agent = non_empty_str(map, "coucou_agent");
            (agent.is_none() || agent == Some("gemini"))
                .then(|| env("GEMINI_SESSION_ID").filter(|s| !s.is_empty()))
                .flatten()
        });
        if let Some(sid) = sid {
            map.insert("session_id".into(), Value::String(sid));
        }
    }

    if non_empty_str(map, "cwd").is_none() {
        // Copilot: workdir. Gemini CLI / Antigravity: workspacePaths. Cursor: workspace_roots.
        let cwd = non_empty_str(map, "workdir")
            .map(str::to_string)
            .or_else(|| {
                ["workspacePaths", "workspace_roots"].iter().find_map(|k| {
                    map.get(*k)?
                        .as_array()?
                        .first()?
                        .as_str()
                        .filter(|s| !s.is_empty())
                        .map(str::to_string)
                })
            });
        if let Some(cwd) = cwd {
            map.insert("cwd".into(), Value::String(cwd));
        }
    }
}

/// Classifies an Antigravity `Stop` payload from `terminationReason`, `fullyIdle`,
/// continuation flags, and contradictory error indicators. Never treats error,
/// step limits, background work, cancellation, or unknown signals as `Stop`.
pub fn classify_antigravity_stop(map: &Map<String, Value>) -> &'static str {
    let reason = map
        .get("terminationReason")
        .and_then(Value::as_str)
        .map(|s| s.trim().to_ascii_lowercase());
    let fully_idle = map.get("fullyIdle").and_then(Value::as_bool);
    let continuation_active = map
        .get("continuationActive")
        .and_then(Value::as_bool)
        .unwrap_or(false)
        || map
            .get("isContinuation")
            .and_then(Value::as_bool)
            .unwrap_or(false);
    let has_error_indicator = map.get("status").and_then(Value::as_str).is_some_and(|s| {
        matches!(
            s.trim().to_ascii_lowercase().as_str(),
            "error" | "failed" | "failure"
        )
    }) || map.get("is_error").and_then(Value::as_bool) == Some(true)
        || map.get("error").is_some_and(|e| {
            !e.is_null()
                && e != &Value::Bool(false)
                && e.as_str().map_or(true, |s| !s.trim().is_empty())
        });

    match reason.as_deref() {
        Some("user_canceled" | "user_cancelled") => {
            if has_error_indicator {
                "StopFailure"
            } else {
                "Interrupt"
            }
        }
        _ if has_error_indicator => "StopFailure",
        Some(
            "error"
            | "max_steps_exceeded"
            | "max_invocations"
            | "max_forced_invocations"
            | "max_token_budget_exceeded",
        ) => "StopFailure",
        _ if continuation_active => "StopPending",
        Some("no_tool_call" | "model_stop") => match fully_idle {
            Some(true) => "Stop",
            Some(false) => "StopPending",
            None => "StopInconclusive",
        },
        _ if fully_idle == Some(false) => "StopPending",
        _ => "StopInconclusive",
    }
}

/// The event once the payload is known: Antigravity's `Stop` is classified from
/// its structured fields; other agents keep the Cursor `status: "error"` rule.
pub fn refine(event: &str, map: &Map<String, Value>) -> String {
    if event == "Stop" {
        if map
            .get("coucou_agent")
            .and_then(Value::as_str)
            .is_some_and(|a| a.eq_ignore_ascii_case("antigravity"))
        {
            return classify_antigravity_stop(map).into();
        }
        if map.get("status").and_then(Value::as_str) == Some("error") {
            return "StopFailure".into();
        }
    }
    event.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn obj(v: Value) -> Map<String, Value> {
        v.as_object().unwrap().clone()
    }

    fn no_env(_: &str) -> Option<String> {
        None
    }

    #[test]
    fn gemini_session_variable_only_files_gemini_and_untagged_sessions() {
        let env = |k: &str| (k == "GEMINI_SESSION_ID").then(|| "g-1".to_string());
        for (agent, expected) in [
            (None, Some("g-1")),
            (Some("gemini"), Some("g-1")),
            (Some("codex"), None),
        ] {
            let mut m = obj(json!({}));
            if let Some(a) = agent {
                m.insert("coucou_agent".into(), json!(a));
            }
            fields(&mut m, &env);
            assert_eq!(
                m.get("session_id").and_then(Value::as_str),
                expected,
                "{agent:?}"
            );
        }
    }

    #[test]
    fn every_agents_event_names_map_onto_claude_codes() {
        for (raw, canonical) in [
            ("BeforeTool", "PreToolUse"),
            ("BeforeToolSelection", "BeforeToolSelection"),
            ("AfterTool", "PostToolUse"),
            ("AfterModel", "AfterModel"),
            ("BeforeAgent", "UserPromptSubmit"),
            ("AfterAgent", "Stop"),
            ("startup", "SessionStart"),
            ("exit", "SessionEnd"),
            ("PreInvocation", "UserPromptSubmit"),
            ("PostInvocation", "PostToolUse"),
            ("pre_tool_use", "PreToolUse"),
            ("post_tool_use", "PostToolUse"),
            ("user_prompt_submit", "UserPromptSubmit"),
            ("session_start", "SessionStart"),
            ("session_end", "SessionEnd"),
            ("stop", "Stop"),
            ("sessionStart", "SessionStart"),
            ("userPromptSubmitted", "UserPromptSubmit"),
            ("agentStop", "Stop"),
            ("notification", "Notification"),
            ("preToolUse", "PreToolUse"),
            ("postToolUse", "PostToolUse"),
            ("permissionRequest", "PermissionRequest"),
            ("sessionEnd", "SessionEnd"),
            ("beforeSubmitPrompt", "UserPromptSubmit"),
            ("postToolUseFailure", "PostToolUseFailure"),
            ("subagentStart", "SubagentStart"),
            ("subagentStop", "SubagentStop"),
        ] {
            assert_eq!(event(raw), canonical, "{raw}");
        }
        // Claude Code's own names, and anything unknown, pass through.
        for same in [
            "PreToolUse",
            "PermissionRequest",
            "Stop",
            "Interrupt",
            "somethingNew",
        ] {
            assert_eq!(event(same), same);
        }
    }

    #[test]
    fn antigravity_and_gemini_tool_calls_become_tool_name_and_input() {
        let mut m = obj(json!({
            "conversationId": "conv-1",
            "workspacePaths": ["C:\\Projects\\test"],
            "toolCall": { "name": "run_command", "args": { "CommandLine": "cargo check" } }
        }));
        fields(&mut m, &no_env);
        assert_eq!(m["tool_name"], "run_command");
        assert_eq!(m["tool_input"]["command"], "cargo check");
        assert_eq!(m["tool_input"]["CommandLine"], "cargo check");
        assert_eq!(m["session_id"], "conv-1");
        assert_eq!(m["cwd"], "C:\\Projects\\test");
    }

    #[test]
    fn copilot_tool_name_args_and_workdir_are_read() {
        let mut m = obj(json!({
            "toolName": "bash",
            "toolArgs": "{\"command\":\"npm test\"}",
            "sessionId": "s-9",
            "workdir": "/home/me/app"
        }));
        fields(&mut m, &no_env);
        assert_eq!(m["tool_name"], "bash");
        assert_eq!(m["tool_input"]["command"], "npm test");
        assert_eq!(m["session_id"], "s-9");
        assert_eq!(m["cwd"], "/home/me/app");

        let mut m = obj(json!({ "toolName": "edit", "toolArgs": { "path": "a.rs" } }));
        fields(&mut m, &no_env);
        assert_eq!(m["tool_input"]["path"], "a.rs");
    }

    #[test]
    fn cursor_conversation_and_workspace_become_session_and_cwd() {
        let mut m = obj(json!({ "conversation_id": "c-1", "workspace_roots": ["/w/proj"] }));
        fields(&mut m, &no_env);
        assert_eq!(m["session_id"], "c-1");
        assert_eq!(m["cwd"], "/w/proj");
    }

    #[test]
    fn what_the_payload_already_says_is_never_overwritten() {
        let mut m = obj(json!({
            "tool_name": "Bash", "tool_input": { "command": "ls" },
            "session_id": "keep", "cwd": "/keep",
            "toolName": "other", "toolArgs": { "command": "rm" },
            "conversationId": "no", "workdir": "/no"
        }));
        fields(&mut m, &|_| Some("env".into()));
        assert_eq!(m["tool_name"], "Bash");
        assert_eq!(m["tool_input"]["command"], "ls");
        assert_eq!(m["session_id"], "keep");
        assert_eq!(m["cwd"], "/keep");
    }

    #[test]
    fn gemini_session_comes_from_the_environment_last() {
        let mut m = obj(json!({}));
        fields(&mut m, &|k| {
            (k == "GEMINI_SESSION_ID").then(|| "g-7".to_string())
        });
        assert_eq!(m["session_id"], "g-7");
    }

    #[test]
    fn odd_shapes_are_ignored_not_trusted() {
        let mut m = obj(
            json!({ "toolCall": "nope", "toolArgs": "not json", "workspacePaths": "x", "tool": 3 }),
        );
        fields(&mut m, &no_env);
        assert!(!m.contains_key("tool_name"));
        assert!(!m.contains_key("tool_input"));
        assert!(!m.contains_key("cwd"));
    }

    // Real Codex 0.167.0 events (sanitized): already in Claude Code's shape, so nothing changes.
    #[test]
    fn captured_codex_events_pass_through_unchanged() {
        let events: Vec<Value> = serde_json::from_str(include_str!(
            "../../tests/fixtures/codex-0.167.0-events.json"
        ))
        .unwrap();
        assert_eq!(events.len(), 9);
        for original in events {
            let name = original["hook_event_name"].as_str().unwrap();
            assert_eq!(event(name), name);
            let mut m = obj(original.clone());
            fields(&mut m, &no_env);
            assert_eq!(Value::Object(m.clone()), original, "{name}");
            assert_eq!(refine(name, &m), name);
        }
    }

    #[test]
    fn a_stop_with_an_error_status_is_a_failure() {
        assert_eq!(
            refine("Stop", &obj(json!({ "status": "error" }))),
            "StopFailure"
        );
        for status in ["completed", "aborted"] {
            assert_eq!(refine("Stop", &obj(json!({ "status": status }))), "Stop");
        }
        assert_eq!(
            refine("PreToolUse", &obj(json!({ "status": "error" }))),
            "PreToolUse"
        );
    }

    #[test]
    fn antigravity_stop_classifies_success_failure_interrupt_and_inconclusive() {
        // Success: NO_TOOL_CALL or model_stop with fullyIdle: true and no error/continuation
        for reason in ["NO_TOOL_CALL", "model_stop"] {
            assert_eq!(
                refine(
                    "Stop",
                    &obj(json!({
                        "coucou_agent": "antigravity",
                        "conversationId": "conv-1",
                        "executionNum": 1,
                        "terminationReason": reason,
                        "fullyIdle": true
                    }))
                ),
                "Stop",
                "{reason}"
            );
        }

        // Spec fixture-a: error without status -> StopFailure
        assert_eq!(
            refine(
                "Stop",
                &obj(json!({
                    "coucou_agent": "antigravity",
                    "conversationId": "fixture-a",
                    "executionNum": 1,
                    "terminationReason": "error",
                    "fullyIdle": true
                }))
            ),
            "StopFailure"
        );

        // Step / invocation / budget limits -> StopFailure
        for reason in [
            "ERROR",
            "max_steps_exceeded",
            "MAX_INVOCATIONS",
            "MAX_FORCED_INVOCATIONS",
            "MAX_TOKEN_BUDGET_EXCEEDED",
        ] {
            assert_eq!(
                refine(
                    "Stop",
                    &obj(json!({
                        "coucou_agent": "antigravity",
                        "executionNum": 1,
                        "terminationReason": reason,
                        "fullyIdle": true
                    }))
                ),
                "StopFailure",
                "{reason}"
            );
        }

        // Contradictory error indicators override a success terminationReason
        assert_eq!(
            refine(
                "Stop",
                &obj(json!({
                    "coucou_agent": "antigravity",
                    "terminationReason": "NO_TOOL_CALL",
                    "fullyIdle": true,
                    "error": "boom"
                }))
            ),
            "StopFailure"
        );
        assert_eq!(
            refine(
                "Stop",
                &obj(json!({
                    "coucou_agent": "antigravity",
                    "terminationReason": "model_stop",
                    "fullyIdle": true,
                    "status": "error"
                }))
            ),
            "StopFailure"
        );

        // Spec fixture-b: background work (fullyIdle: false) or continuationActive -> StopPending
        assert_eq!(
            refine(
                "Stop",
                &obj(json!({
                    "coucou_agent": "antigravity",
                    "conversationId": "fixture-b",
                    "executionNum": 2,
                    "terminationReason": "model_stop",
                    "fullyIdle": false
                }))
            ),
            "StopPending"
        );
        assert_eq!(
            refine(
                "Stop",
                &obj(json!({
                    "coucou_agent": "antigravity",
                    "terminationReason": "NO_TOOL_CALL",
                    "fullyIdle": true,
                    "continuationActive": true
                }))
            ),
            "StopPending"
        );

        // Explicit cancellation -> Interrupt
        assert_eq!(
            refine(
                "Stop",
                &obj(json!({
                    "coucou_agent": "antigravity",
                    "executionNum": 3,
                    "terminationReason": "USER_CANCELED",
                    "fullyIdle": true
                }))
            ),
            "Interrupt"
        );

        // Unknown terminator or missing critical fields -> StopInconclusive
        for payload in [
            json!({ "coucou_agent": "antigravity", "executionNum": 4 }),
            json!({ "coucou_agent": "antigravity", "terminationReason": "NO_TOOL_CALL" }),
            json!({ "coucou_agent": "antigravity", "terminationReason": "SOMETHING_UNKNOWN", "fullyIdle": true }),
            json!({ "coucou_agent": "antigravity", "terminationReason": "TERMINAL_CUSTOM_HOOK", "fullyIdle": true }),
        ] {
            assert_eq!(
                refine("Stop", &obj(payload.clone())),
                "StopInconclusive",
                "{payload}"
            );
        }

        // Other providers (Claude, Codex, Cursor) are unaffected
        assert_eq!(
            refine("Stop", &obj(json!({ "session_id": "claude-1" }))),
            "Stop"
        );
        assert_eq!(
            refine(
                "Stop",
                &obj(json!({ "coucou_agent": "codex", "session_id": "cx-1" }))
            ),
            "Stop"
        );
    }
}
