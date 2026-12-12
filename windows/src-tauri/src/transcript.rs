// What the transcript of a Claude Code session says that no hook does.
//
// 1. The user refused a tool in the terminal's own prompt, or pressed Esc: no
//    hook fires for that, so a permission card on the island would stay up
//    ("ghost card"). While a card is pending, the bytes appended to the
//    session's transcript are followed; a result for the pending call, or an
//    "interrupted by user" line, settles the card as answered in the terminal.
//    Nothing is ever approved by this: the waiting relay is released without a
//    decision, exactly as when the terminal answers first.
// 2. The conversation's own title (`custom-title`, `ai-title`, `summary`), and
//    Codex's `thread_name`, for the session row.
//
// The transcript is one JSON record per line. Its form belongs to Claude Code and
// is promised by nobody, so whatever cannot be read says nothing and the session
// is left to its hooks.
//
// The reading of records (tool_use / tool_result / interrupt marker) and the
// tail that follows the appended lines follow BrimDeck's AgentTranscripts.cs
// (src/BrimDeck.Protocol/AgentTranscripts.cs, Apache-2.0), ported to Rust.
//
// Event-driven in spirit: the follower exists only while a card is pending (at
// most the decision timeout), then it is dropped; with nothing pending nothing
// runs. Title reads happen once per hook event, never on a timer.

use std::collections::HashSet;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::Value;

/// A turn stopped by the user starts its record with this.
pub const INTERRUPT_MARK: &str = "[Request interrupted by user";
/// Most bytes read at once. A record longer than this (a tool's long output) is passed over.
const CHUNK: usize = 1 << 20;
/// How much of the end of the transcript is looked at for calls already made and for titles.
const TAIL_WINDOW: u64 = 256 * 1024;
/// How often the follower looks at the file while a card is up.
const FOLLOW_EVERY: Duration = Duration::from_millis(400);
/// Longest title shown.
const TITLE_MAX: usize = 80;

/// One line as a record; None when it is none.
pub fn record(line: &str) -> Option<Value> {
    let line = line.trim();
    if line.len() < 2 || !line.starts_with('{') {
        return None;
    }
    serde_json::from_str(line).ok()
}

/// The parts of a record's message, when the record is of the given type. A
/// message whose content is a bare string is that one part.
fn parts<'a>(rec: &'a Value, kind: &str) -> Vec<&'a Value> {
    if rec.get("type").and_then(Value::as_str) != Some(kind) {
        return Vec::new();
    }
    match rec.get("message").and_then(|m| m.get("content")) {
        Some(Value::Array(list)) => list.iter().collect(),
        Some(s @ Value::String(_)) => vec![s],
        _ => Vec::new(),
    }
}

fn word<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

/// Whether the record says the user stopped the turn.
pub fn interrupted(rec: &Value) -> bool {
    parts(rec, "user").into_iter().any(|part| {
        let text = match part {
            Value::String(s) => Some(s.as_str()),
            _ if word(part, "type") == Some("text") => word(part, "text"),
            _ => None,
        };
        text.is_some_and(|t| t.starts_with(INTERRUPT_MARK))
    })
}

/// Whether what the relay forwarded of a tool's input (strings cut at a limit and
/// ended with an ellipsis) is what the transcript recorded for the call.
pub fn input_matches(forwarded: &Value, recorded: &Value) -> bool {
    match (forwarded, recorded) {
        (Value::String(a), Value::String(b)) => {
            a == b || a.strip_suffix('…').is_some_and(|head| b.starts_with(head))
        }
        (Value::Object(a), Value::Object(b)) => a
            .iter()
            .all(|(k, v)| b.get(k).is_some_and(|w| input_matches(v, w))),
        (Value::Array(a), Value::Array(b)) => {
            a.len() == b.len() && a.iter().zip(b).all(|(x, y)| input_matches(x, y))
        }
        (a, b) => a == b,
    }
}

/// How a call the card asks about ended in the terminal.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    /// The user stopped the turn (Esc).
    Interrupted,
    /// The call got a result; `error` when it was a refusal or a failure.
    Result { error: bool },
}

/// Follows one tool call through the lines of a transcript.
pub struct Follower {
    tool: String,
    input: Value,
    /// Calls of this tool with this input that have no result yet.
    open: HashSet<String>,
}

impl Follower {
    pub fn new(tool: &str, input: &Value) -> Self {
        Self {
            tool: tool.to_string(),
            input: input.clone(),
            open: HashSet::new(),
        }
    }

    /// One line. `live` is false while reading what was already there (calls are
    /// noted, and forgotten once they have a result) and true for what is added
    /// after the card came up (a result or an interruption settles it).
    pub fn feed(&mut self, line: &str, live: bool) -> Option<Outcome> {
        let rec = record(line)?;
        for part in parts(&rec, "assistant") {
            if word(part, "type") == Some("tool_use")
                && word(part, "name") == Some(self.tool.as_str())
            {
                let same = part
                    .get("input")
                    .is_some_and(|i| input_matches(&self.input, i));
                if let (true, Some(id)) = (same, word(part, "id").filter(|id| !id.is_empty())) {
                    self.open.insert(id.to_string());
                }
            }
        }
        for part in parts(&rec, "user") {
            if word(part, "type") != Some("tool_result") {
                continue;
            }
            let Some(id) = word(part, "tool_use_id") else {
                continue;
            };
            if !self.open.contains(id) {
                continue;
            }
            if live {
                let error = part
                    .get("is_error")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                return Some(Outcome::Result { error });
            }
            self.open.remove(id);
        }
        (live && interrupted(&rec)).then_some(Outcome::Interrupted)
    }
}

/// The file's length, None when it is not there or cannot be read.
fn length(path: &Path) -> Option<u64> {
    std::fs::metadata(path)
        .ok()
        .filter(|m| m.is_file())
        .map(|m| m.len())
}

/// The bytes between two places of the file, the file shared with the tool that keeps writing it.
fn read_range(path: &Path, from: u64, to: u64) -> Option<Vec<u8>> {
    let mut file = std::fs::File::open(path).ok()?;
    file.seek(SeekFrom::Start(from)).ok()?;
    let mut bytes = Vec::new();
    file.take(to.saturating_sub(from))
        .read_to_end(&mut bytes)
        .ok()?;
    Some(bytes)
}

fn utf8_lines(bytes: &[u8], drop_first: bool) -> Vec<String> {
    let text = String::from_utf8_lossy(bytes);
    text.split('\n')
        .skip(usize::from(drop_first))
        .map(|l| l.trim_end_matches('\r').to_string())
        .collect()
}

/// The whole lines of the end of the file, up to `to`: a line cut by the start of
/// the window is left out.
fn tail_lines(path: &Path, to: u64) -> Vec<String> {
    let from = to.saturating_sub(TAIL_WINDOW);
    read_range(path, from, to)
        .map(|b| utf8_lines(&b, from > 0))
        .unwrap_or_default()
}

/// What is added to a file, from a place in it: the whole lines added since the last read.
pub struct Tail {
    path: PathBuf,
    position: u64,
    /// The rest of a line longer than a chunk is skipped up to its end.
    skipping: bool,
}

impl Tail {
    pub fn new(path: PathBuf, from: u64) -> Self {
        Self {
            path,
            position: from,
            skipping: false,
        }
    }

    pub fn read(&mut self) -> Vec<String> {
        let Some(len) = length(&self.path) else {
            return Vec::new();
        };
        // A file that became shorter was written anew: start over from its end.
        if len < self.position {
            self.position = len;
            self.skipping = false;
            return Vec::new();
        }
        if len == self.position {
            return Vec::new();
        }
        let to = len.min(self.position + CHUNK as u64);
        let Some(bytes) = read_range(&self.path, self.position, to) else {
            return Vec::new();
        };
        let mut lines = Vec::new();
        let mut start = 0;
        for (i, b) in bytes.iter().enumerate() {
            if *b != b'\n' {
                continue;
            }
            if self.skipping {
                self.skipping = false;
            } else {
                lines.push(
                    String::from_utf8_lossy(&bytes[start..i])
                        .trim_end_matches('\r')
                        .to_string(),
                );
            }
            start = i + 1;
        }
        // No line ended in a full chunk: it is longer than one, and is passed over.
        if start == 0 && bytes.len() >= CHUNK {
            self.skipping = true;
            start = bytes.len();
        }
        self.position += start as u64;
        lines
    }
}

/// A transcript is read only inside Claude Code's own folder: the path comes
/// from a hook payload and must never turn the island into a reader of any file.
pub fn trusted(path: &Path, claude_dir: &Path) -> bool {
    let norm = |p: &Path| p.to_string_lossy().replace('\\', "/").to_ascii_lowercase();
    let (file, base) = (norm(path), norm(&claude_dir.join("projects")));
    file.ends_with(".jsonl")
        && !file.split('/').any(|part| part == "..")
        && file.starts_with(&format!("{}/", base.trim_end_matches('/')))
}

/// Resolves when the call the card asks about has been answered in the terminal.
/// Never resolves for a transcript that cannot be read: the card then lives on its own clock.
pub async fn settled_in_terminal(path: PathBuf, tool: String, input: Value) -> Outcome {
    let Some(len) = length(&path) else {
        return std::future::pending().await;
    };
    let mut follower = Follower::new(&tool, &input);
    for line in tail_lines(&path, len) {
        follower.feed(&line, false);
    }
    let mut tail = Tail::new(path, len);
    let mut tick = tokio::time::interval(FOLLOW_EVERY);
    loop {
        tick.tick().await;
        for line in tail.read() {
            if let Some(outcome) = follower.feed(&line, true) {
                return outcome;
            }
        }
    }
}

// ── Title ─────────────────────────────────────────────────────────────────────

fn clean_title(raw: &str) -> Option<String> {
    let one_line = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if one_line.is_empty() {
        return None;
    }
    if one_line.chars().count() <= TITLE_MAX {
        return Some(one_line);
    }
    let cut: String = one_line.chars().take(TITLE_MAX).collect();
    Some(format!("{}…", cut.trim_end()))
}

/// The conversation's own title from lines of a transcript: a name the user gave
/// it (`custom-title`), else the one Claude Code generated (`ai-title`), else its
/// `summary`; in each kind the last one written wins.
pub fn title_of<'a>(lines: impl IntoIterator<Item = &'a str>) -> Option<String> {
    let (mut custom, mut ai, mut summary) = (None, None, None);
    for line in lines {
        let Some(rec) = record(line) else { continue };
        let (slot, key) = match word(&rec, "type") {
            Some("custom-title") => (&mut custom, "customTitle"),
            Some("ai-title") => (&mut ai, "aiTitle"),
            Some("summary") => (&mut summary, "summary"),
            _ => continue,
        };
        if let Some(title) = word(&rec, key).and_then(clean_title) {
            *slot = Some(title);
        }
    }
    custom.or(ai).or(summary)
}

/// The title of a Claude Code session from the end of its transcript.
pub fn read_title(path: &Path) -> Option<String> {
    let lines = tail_lines(path, length(path)?);
    title_of(lines.iter().map(String::as_str))
}

/// Codex's name for a thread, from the end of its `session_index.jsonl`.
pub fn codex_thread_name(index: &Path, session: &str) -> Option<String> {
    if session.is_empty() {
        return None;
    }
    let lines = tail_lines(index, length(index)?);
    lines
        .iter()
        .filter_map(|l| record(l))
        .filter(|r| word(r, "id") == Some(session))
        .filter_map(|r| word(&r, "thread_name").and_then(clean_title))
        .next_back()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn call(id: &str, tool: &str, input: Value) -> String {
        serde_json::json!({"type":"assistant","message":{"content":[{"type":"tool_use","id":id,"name":tool,"input":input}]}}).to_string()
    }
    fn result(id: &str, error: bool) -> String {
        serde_json::json!({"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":id,"is_error":error,"content":"x"}]}}).to_string()
    }
    fn stopped() -> String {
        serde_json::json!({"type":"user","message":{"content":[{"type":"text","text":"[Request interrupted by user for tool use]"}]}}).to_string()
    }
    fn bash(cmd: &str) -> Value {
        serde_json::json!({ "command": cmd })
    }

    #[test]
    fn a_refusal_in_the_terminal_settles_the_card() {
        let mut f = Follower::new("Bash", &bash("rm -rf build"));
        assert_eq!(
            f.feed(&call("t1", "Bash", bash("rm -rf build")), true),
            None
        );
        assert_eq!(
            f.feed(&result("t1", true), true),
            Some(Outcome::Result { error: true })
        );
    }

    #[test]
    fn an_interruption_settles_the_card_even_before_the_call_is_written() {
        let mut f = Follower::new("Bash", &bash("ls"));
        assert_eq!(f.feed(&stopped(), true), Some(Outcome::Interrupted));
        let mut bare = Follower::new("Bash", &bash("ls"));
        let plain = serde_json::json!({"type":"user","message":{"content":"[Request interrupted by user]"}}).to_string();
        assert_eq!(bare.feed(&plain, true), Some(Outcome::Interrupted));
    }

    #[test]
    fn results_of_other_calls_do_not_settle_it() {
        let mut f = Follower::new("Bash", &bash("npm test"));
        f.feed(&call("a", "Bash", bash("npm test")), false);
        // A parallel call of the same tool with another command, and another tool.
        assert_eq!(f.feed(&call("b", "Bash", bash("git status")), true), None);
        assert_eq!(f.feed(&result("b", true), true), None);
        assert_eq!(
            f.feed(
                &call("c", "Read", serde_json::json!({"file_path":"x"})),
                true
            ),
            None
        );
        assert_eq!(f.feed(&result("c", false), true), None);
        assert_eq!(f.feed("not json", true), None);
        assert_eq!(
            f.feed(&result("a", false), true),
            Some(Outcome::Result { error: false })
        );
    }

    #[test]
    fn an_older_identical_call_that_already_finished_is_not_the_one_waiting() {
        let mut f = Follower::new("Bash", &bash("ls"));
        // Backlog: the same command ran before and has its result.
        f.feed(&call("old", "Bash", bash("ls")), false);
        f.feed(&result("old", false), false);
        // Its result is not repeated, and a late echo of it does nothing.
        assert_eq!(f.feed(&result("old", false), true), None);
        // The call the card is about shows up after the card, then is refused.
        f.feed(&call("new", "Bash", bash("ls")), true);
        assert_eq!(
            f.feed(&result("new", true), true),
            Some(Outcome::Result { error: true })
        );
    }

    #[test]
    fn a_call_written_before_the_card_is_found_in_what_was_already_there() {
        let mut f = Follower::new("Write", &serde_json::json!({"file_path":"a.txt"}));
        f.feed(
            &call(
                "w",
                "Write",
                serde_json::json!({"file_path":"a.txt","content":"hello"}),
            ),
            false,
        );
        assert_eq!(
            f.feed(&result("w", true), true),
            Some(Outcome::Result { error: true })
        );
    }

    #[test]
    fn a_cut_input_still_matches_the_recorded_one() {
        let long = "x".repeat(3000);
        let cut = format!("{}…", &long[..2000]);
        assert!(input_matches(&bash(&cut), &bash(&long)));
        assert!(!input_matches(&bash(&cut), &bash("y")));
        assert!(!input_matches(&bash("ls"), &bash("ls -la")));
        let mut f = Follower::new("Bash", &bash(&cut));
        f.feed(&call("t", "Bash", bash(&long)), false);
        assert_eq!(
            f.feed(&result("t", true), true),
            Some(Outcome::Result { error: true })
        );
    }

    #[test]
    fn only_the_user_stopping_a_turn_counts_as_an_interruption() {
        let said = serde_json::json!({"type":"assistant","message":{"content":[{"type":"text","text":"[Request interrupted by user]"}]}});
        assert!(!interrupted(&said));
        assert!(!interrupted(&record(&result("a", false)).unwrap()));
        assert!(interrupted(&record(&stopped()).unwrap()));
    }

    #[test]
    fn titles_follow_the_users_name_then_the_generated_one_then_the_summary() {
        let ai1 = r#"{"type":"ai-title","aiTitle":"Primeiro título"}"#;
        let ai2 = r#"{"type":"ai-title","aiTitle":"  Ajustar   a ilha\n"}"#;
        let sum = r#"{"type":"summary","summary":"Resumo antigo","leafUuid":"x"}"#;
        let own = r#"{"type":"custom-title","customTitle":"Meu nome"}"#;
        assert_eq!(title_of([sum]).as_deref(), Some("Resumo antigo"));
        assert_eq!(title_of([sum, ai1, ai2]).as_deref(), Some("Ajustar a ilha"));
        assert_eq!(title_of([ai1, own, ai2]).as_deref(), Some("Meu nome"));
        assert_eq!(
            title_of([
                "",
                "garbage",
                r#"{"type":"user"}"#,
                r#"{"type":"ai-title","aiTitle":"   "}"#
            ]),
            None
        );
        let long = format!(r#"{{"type":"ai-title","aiTitle":"{}"}}"#, "ç".repeat(200));
        let cut = title_of([long.as_str()]).unwrap();
        assert_eq!(cut.chars().count(), TITLE_MAX + 1);
        assert!(cut.ends_with('…'));
    }

    #[test]
    fn only_transcripts_inside_claude_codes_folder_are_read() {
        let base = Path::new("C:/Users/me/.claude");
        assert!(trusted(
            Path::new("C:/Users/me/.claude/projects/x/abc.jsonl"),
            base
        ));
        assert!(trusted(
            Path::new(r"C:\Users\ME\.claude\projects\x\abc.jsonl"),
            base
        ));
        assert!(!trusted(
            Path::new("C:/Users/me/.claude/projects/x/abc.txt"),
            base
        ));
        assert!(!trusted(Path::new("C:/Users/me/secrets.jsonl"), base));
        assert!(!trusted(
            Path::new("C:/Users/me/.claude/projects/../../secrets.jsonl"),
            base
        ));
        assert!(!trusted(
            Path::new("C:/Users/me/.claude/projects-evil/a.jsonl"),
            base
        ));
        assert!(!trusted(Path::new("projects/a.jsonl"), base));
    }

    fn scratch(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("lumen-transcript-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn the_tail_returns_only_whole_lines_added_since_the_last_read() {
        use std::io::Write;
        let dir = scratch("tail");
        let file = dir.join("s.jsonl");
        std::fs::write(&file, "old\n").unwrap();
        let mut tail = Tail::new(file.clone(), length(&file).unwrap());
        assert!(tail.read().is_empty());
        let mut f = std::fs::OpenOptions::new()
            .append(true)
            .open(&file)
            .unwrap();
        f.write_all(b"one\ntwo\r\nthr").unwrap();
        assert_eq!(tail.read(), ["one", "two"]);
        f.write_all(b"ee\n").unwrap();
        assert_eq!(tail.read(), ["three"]);
        // A file written anew starts over from its end.
        std::fs::write(&file, "x\n").unwrap();
        assert!(tail.read().is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn the_follower_ends_when_the_terminal_refuses() {
        use std::io::Write;
        let dir = scratch("settle");
        let file = dir.join("s.jsonl");
        std::fs::write(&file, format!("{}\n", call("t9", "Bash", bash("make")))).unwrap();
        let waiting = tokio::spawn(settled_in_terminal(
            file.clone(),
            "Bash".into(),
            bash("make"),
        ));
        tokio::time::sleep(Duration::from_millis(100)).await;
        let mut f = std::fs::OpenOptions::new()
            .append(true)
            .open(&file)
            .unwrap();
        writeln!(f, "{}", result("t9", true)).unwrap();
        let outcome = tokio::time::timeout(Duration::from_secs(5), waiting)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(outcome, Outcome::Result { error: true });
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn codex_thread_names_come_from_the_index_by_session() {
        let dir = scratch("codex");
        let index = dir.join("session_index.jsonl");
        std::fs::write(
            &index,
            "{\"id\":\"a\",\"thread_name\":\"Primeiro\"}\n{\"id\":\"b\",\"thread_name\":\"Outro\"}\n{\"id\":\"a\",\"thread_name\":\"Renomeado\"}\n",
        )
        .unwrap();
        assert_eq!(codex_thread_name(&index, "a").as_deref(), Some("Renomeado"));
        assert_eq!(codex_thread_name(&index, "b").as_deref(), Some("Outro"));
        assert_eq!(codex_thread_name(&index, "zzz"), None);
        assert_eq!(codex_thread_name(&index, ""), None);
        assert_eq!(codex_thread_name(&dir.join("missing.jsonl"), "a"), None);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
