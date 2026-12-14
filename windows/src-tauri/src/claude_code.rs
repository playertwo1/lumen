// The Claude Code relay: with no Anthropic API key saved, the chat, Flow's
// clean-up and the notes of a call are answered by the user's own Claude Code
// (`claude -p`), signed in with their own account. Coucou reads no credential
// and makes no network call of its own: Claude Code answers exactly as it does
// in a terminal.
//
// Each run is kept apart from the user's sessions: no settings file is loaded
// (so no hooks: Coucou's own would show the relay's runs as sessions), no MCP
// server, no skill, nothing saved to resume, and it runs in an empty folder of
// Coucou's, so no CLAUDE.md is picked up. It may only use the tools it is
// given: web search for the chat, and reading the one dropped file.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::Value;

use crate::chat::{self, ChatContext, ModelInfo};
use crate::i18n::{t, tf};
use crate::platform;
use crate::platform::subprocess::{RelayOptions, SubprocessError};

/// The models offered in the picker without a key. Claude Code takes these ids
/// as they are, and so does the API once a key is added.
const MODELS: [(&str, &str); 3] = [
    ("claude-opus-5", "Claude Opus 5"),
    ("claude-sonnet-5", "Claude Sonnet 5"),
    ("claude-haiku-4-5", "Claude Haiku 4.5"),
];

/// What one run of `claude -p` is asked.
pub struct Request<'a> {
    pub model: &'a str,
    pub system: &'a str,
    pub prompt: &'a str,
    /// Built-in tools the run may use; none at all when empty.
    pub tools: &'a [&'a str],
    /// A folder the run may read from, besides its own.
    pub read_dir: Option<&'a Path>,
    pub timeout: Duration,
}

/// The Claude Code CLI, when it is installed.
pub fn exe() -> Option<PathBuf> {
    platform::cli_candidates("claude").into_iter().next()
}

pub fn available() -> bool {
    exe().is_some()
}

/// The models offered in the picker when Claude Code answers.
pub fn models() -> Vec<ModelInfo> {
    MODELS
        .iter()
        .map(|(id, label)| ModelInfo {
            id: (*id).into(),
            label: (*label).into(),
        })
        .collect()
}

/// Runs `claude -p` once and returns the text of its answer, or why there is none.
pub async fn ask(request: &Request<'_>) -> Result<String, String> {
    let exe = exe().ok_or_else(|| t("Claude Code is not installed."))?;
    let workdir = platform::subprocess::relay_workdir().map_err(|e| e.to_string())?;
    // The system prompt goes in a file: an npm install is `claude.cmd`, and
    // Windows refuses a batch file's argument that holds a line break.
    let system_file = SystemFile::write(&workdir, request.system)?;

    let output = platform::subprocess::run_relay(
        &exe,
        &args(request, &system_file.0),
        RelayOptions {
            env: &[],
            stdin: Some(request.prompt.as_bytes()),
            timeout: request.timeout,
        },
    )
    .await
    .map_err(|err| match err {
        SubprocessError::Spawn(e) => tf(
            "Could not start Claude Code: {error}",
            &[("error", &e.to_string())],
        ),
        SubprocessError::Timeout => t("Claude Code took too long to answer."),
        SubprocessError::Wait(e) => e.to_string(),
    })?;
    parse(&output.stdout).map_err(|err| {
        let stderr = String::from_utf8_lossy(&output.stderr);
        match stderr.trim() {
            "" => err,
            detail => format!("{err} ({})", detail.lines().last().unwrap_or(detail)),
        }
    })
}

/// The system prompt of one run, on disk while it runs; deleted when dropped.
struct SystemFile(PathBuf);

impl SystemFile {
    fn write(dir: &Path, system: &str) -> Result<SystemFile, String> {
        use std::sync::atomic::{AtomicU64, Ordering};
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let n = NEXT.fetch_add(1, Ordering::Relaxed);
        let path = dir.join(format!("system-{}-{n}.txt", std::process::id()));
        std::fs::write(&path, system).map_err(|e| e.to_string())?;
        Ok(SystemFile(path))
    }
}

impl Drop for SystemFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

fn args(request: &Request<'_>, system_file: &Path) -> Vec<OsString> {
    let mut out: Vec<OsString> = [
        "-p",
        "--output-format",
        "json",
        "--model",
        request.model,
        "--system-prompt-file",
    ]
    .iter()
    .map(OsString::from)
    .collect();
    out.push(system_file.as_os_str().to_owned());
    out.push("--tools".into());
    out.push(request.tools.join(",").into());
    if !request.tools.is_empty() {
        out.push("--allowedTools".into());
        out.push(request.tools.join(",").into());
    }
    if let Some(dir) = request.read_dir {
        out.push("--add-dir".into());
        out.push(dir.as_os_str().to_owned());
    }
    for flag in [
        "--setting-sources",
        "",
        "--strict-mcp-config",
        "--no-session-persistence",
        "--disable-slash-commands",
    ] {
        out.push(flag.into());
    }
    out
}

/// Extracted outcome of a CLI JSON object carrying `result` and `is_error`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum JsonResult {
    /// Non-empty trimmed `result` string with `is_error != true`.
    Ok(String),
    /// `is_error == true`, with the trimmed `result` message if non-empty.
    Error(Option<String>),
    /// `is_error != true` and `result` is missing, non-string, or whitespace-only.
    Empty,
}

/// Reads `result` and `is_error` from a CLI JSON object.
pub(crate) fn extract_json_result(json: &Value) -> JsonResult {
    let result = json
        .get("result")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    if json
        .get("is_error")
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        return JsonResult::Error((!result.is_empty()).then(|| result.to_string()));
    }
    if result.is_empty() {
        JsonResult::Empty
    } else {
        JsonResult::Ok(result.to_string())
    }
}

/// The answer's text from `claude -p --output-format json`.
fn parse(stdout: &[u8]) -> Result<String, String> {
    let json: Value =
        serde_json::from_slice(stdout).map_err(|_| t("Claude Code gave no answer."))?;
    match extract_json_result(&json) {
        JsonResult::Ok(text) => Ok(text),
        JsonResult::Error(Some(why)) => Err(why),
        JsonResult::Error(None) => Err(t("Claude Code could not answer.")),
        JsonResult::Empty => Err(t("No response text.")),
    }
}

/// One chat turn as a single prompt: the earlier plain turns, the context the
/// first question carries, then the question.
pub fn chat_prompt(
    history: &[Value],
    first: bool,
    context: Option<&ChatContext>,
    query: &str,
) -> String {
    chat::cli_chat_prompt(history, first, context, query, |attachment| {
        // Claude Code opens the file or image itself, with Read.
        let (kind, name, path) = match attachment {
            chat::CliAttachment::File { name, path } => ("file", name, path),
            chat::CliAttachment::Capture { name, path } => ("screen_capture", name, path),
        };
        let clean_name = crate::mochi::sanitize::sanitize_external_text(name, 200);
        let clean_path = crate::mochi::sanitize::sanitize_external_text(path, 512);
        crate::mochi::sanitize::format_untrusted_context(
            kind,
            &[("name", clean_name.as_str()), ("path", clean_path.as_str())],
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn strings(args: &[OsString]) -> Vec<String> {
        args.iter()
            .map(|a| a.to_string_lossy().into_owned())
            .collect()
    }

    #[test]
    fn a_run_loads_no_settings_and_only_the_tools_it_is_given() {
        let request = Request {
            model: "claude-x",
            system: "line one\nline \"two\" 100%",
            prompt: "hi",
            tools: &[],
            read_dir: None,
            timeout: Duration::from_secs(1),
        };
        let file = PathBuf::from("/tmp/system-1.txt");
        let a = strings(&args(&request, &file));
        assert_eq!(
            &a[..8],
            [
                "-p",
                "--output-format",
                "json",
                "--model",
                "claude-x",
                "--system-prompt-file",
                "/tmp/system-1.txt",
                "--tools"
            ]
        );
        // A batch file (`claude.cmd`) can't take an argument with a line break.
        assert!(a.iter().all(|x| !x.contains(['\n', '\r'])), "{a:?}");
        assert_eq!(a[8], "");
        assert!(!a.contains(&"--allowedTools".to_string()));
        assert!(!a.contains(&"--add-dir".to_string()));
        let sources = a.iter().position(|x| x == "--setting-sources").unwrap();
        assert_eq!(a[sources + 1], "");
        for flag in [
            "--strict-mcp-config",
            "--no-session-persistence",
            "--disable-slash-commands",
        ] {
            assert!(a.contains(&flag.to_string()), "{flag}");
        }

        let inbox = PathBuf::from("/tmp/inbox");
        let request = Request {
            tools: &["WebSearch", "Read"],
            read_dir: Some(&inbox),
            ..request
        };
        let a = strings(&args(&request, &file));
        assert_eq!(a[8], "WebSearch,Read");
        let allowed = a.iter().position(|x| x == "--allowedTools").unwrap();
        assert_eq!(a[allowed + 1], "WebSearch,Read");
        let dir = a.iter().position(|x| x == "--add-dir").unwrap();
        assert_eq!(a[dir + 1], "/tmp/inbox");
    }

    #[test]
    fn the_system_file_is_written_then_removed() {
        let dir = std::env::temp_dir().join(format!("coucou-sysfile-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = {
            let f = SystemFile::write(&dir, "a\nb").unwrap();
            assert_eq!(std::fs::read_to_string(&f.0).unwrap(), "a\nb");
            f.0.clone()
        };
        assert!(!path.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// With Claude Code installed and signed in: a multi-line system prompt
    /// reaches it (it used to fail with "batch file arguments are invalid").
    /// `cargo test --lib a_real_run -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn a_real_run_takes_a_multi_line_system_prompt() {
        let request = Request {
            model: "claude-haiku-4-5",
            system: "Answer with the single word: pong.\nNothing else, \"no\" punctuation, 100%.",
            prompt: "ping",
            tools: &[],
            read_dir: None,
            timeout: Duration::from_secs(60),
        };
        let answer = tauri::async_runtime::block_on(ask(&request)).unwrap();
        println!("{answer}");
        assert!(answer.to_lowercase().contains("pong"), "{answer}");
    }

    #[test]
    fn extract_json_result_distinguishes_ok_error_and_empty() {
        assert_eq!(
            extract_json_result(&json!({"is_error": false, "result": "  Hello  "})),
            JsonResult::Ok("Hello".into())
        );
        assert_eq!(
            extract_json_result(&json!({"result": "No flag"})),
            JsonResult::Ok("No flag".into())
        );
        assert_eq!(
            extract_json_result(&json!({"is_error": true, "result": "  Rate limit  "})),
            JsonResult::Error(Some("Rate limit".into()))
        );
        assert_eq!(
            extract_json_result(&json!({"is_error": true, "result": "   "})),
            JsonResult::Error(None)
        );
        assert_eq!(
            extract_json_result(&json!({"is_error": true})),
            JsonResult::Error(None)
        );
        assert_eq!(
            extract_json_result(&json!({"is_error": false, "result": "  "})),
            JsonResult::Empty
        );
        assert_eq!(extract_json_result(&json!({})), JsonResult::Empty);
    }

    #[test]
    fn the_answer_or_the_error_comes_from_the_result_field() {
        assert_eq!(
            parse(br#"{"type":"result","is_error":false,"result":" Hi "}"#).unwrap(),
            "Hi"
        );
        assert_eq!(
            parse(br#"{"is_error":true,"result":"Not logged in"}"#).unwrap_err(),
            "Not logged in"
        );
        assert_eq!(
            parse(br#"{"is_error":true}"#).unwrap_err(),
            "Claude Code could not answer."
        );
        assert_eq!(
            parse(br#"{"is_error":false,"result":"  "}"#).unwrap_err(),
            "No response text."
        );
        assert_eq!(
            parse(b"[claude-code:unrecognized_model]").unwrap_err(),
            "Claude Code gave no answer."
        );
    }

    #[test]
    fn the_prompt_carries_the_history_then_the_context_then_the_question() {
        assert_eq!(chat_prompt(&[], true, None, "q"), "q");
        let history = vec![
            json!({"role":"user","content":"a"}),
            json!({"role":"assistant","content":"b"}),
        ];
        let p = chat_prompt(&history, false, None, "c");
        assert_eq!(
            p,
            "The conversation so far:\n<conversation>\n<user>\na\n</user>\n<assistant>\nb\n</assistant>\n</conversation>\n\nThe user's new message:\nc"
        );
        let file = ChatContext::File {
            name: "a.pdf".into(),
            path: "/inbox/a.pdf".into(),
        };
        let expected_file = "<external_context untrusted=\"true\" data_only=\"true\">\nkind: file\nname: a.pdf\npath: /inbox/a.pdf\n</external_context>\n\nwhy?";
        assert_eq!(chat_prompt(&[], true, Some(&file), "why?"), expected_file);
        assert!(chat_prompt(&history, false, Some(&file), "why?").ends_with("message:\nwhy?"));
        let win = ChatContext::Window {
            app_name: "Code".into(),
            title: "main.rs".into(),
            url: None,
        };
        let expected_win = format!("{}\n\nq", chat::window_line("Code", "main.rs", None));
        assert_eq!(chat_prompt(&[], true, Some(&win), "q"), expected_win);
        assert!(chat_prompt(&history, false, Some(&win), "q")
            .ends_with(&format!("message:\n{expected_win}")));
    }

    #[test]
    fn the_picker_offers_the_same_models_as_the_settings() {
        let ids: Vec<String> = models().into_iter().map(|m| m.id).collect();
        assert_eq!(
            ids,
            ["claude-opus-5", "claude-sonnet-5", "claude-haiku-4-5"]
        );
    }
}
