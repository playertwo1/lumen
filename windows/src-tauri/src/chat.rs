// The chat, whoever answers it: the conversation, the system prompt, and which
// provider a turn goes to. Each provider's own wire format lives in its module:
// claude.rs (Anthropic), openai_compat.rs (OpenAI, Google AI, OpenRouter) and
// local_chat.rs (Ollama, LM Studio, any OpenAI-compatible server).
//
// API keys never leave the credential store and file bytes never cross the IPC
// boundary: the island sends the question and gets the answer's text back.

use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::AppHandle;

use crate::cli_relay::Cli;
use crate::flow::store::SummaryEngine;
use crate::settings::Settings;
use crate::tasks::model::days_from_civil;
use crate::{claude, claude_code, cli_relay, local_chat, openai_compat, secrets};

pub const ANTHROPIC: &str = "anthropic";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ChatContext {
    File {
        name: String,
        path: String,
    },
    Window {
        app_name: String,
        title: String,
        url: Option<String>,
    },
    /// A screen capture (Ctrl+Alt+P) the user asks about: a PNG in the captures folder.
    Capture {
        name: String,
        path: String,
    },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatReply {
    pub text: String,
}

/// A model a provider offers, for the picker in the chat view.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelInfo {
    pub id: String,
    pub label: String,
}

// ── Conversation ──────────────────────────────────────────────────────────────

/// The conversation is kept twice: in the wire format of the provider that
/// answered last (Claude's carries web search blocks no other provider would
/// understand), and as plain text turns. Switching provider mid-conversation
/// rebuilds the history from the plain turns, so nothing in one provider's
/// format is ever sent to another.
#[derive(Default)]
pub struct Chat {
    inner: Mutex<Conversation>,
    store: Option<Arc<Mutex<crate::chat_threads::ThreadStore>>>,
}

#[derive(Default)]
struct Conversation {
    /// Bumped by every reset or thread switch, so an answer that lands after "New chat" or switch is dropped.
    epoch: u64,
    /// The provider `native` belongs to.
    owner: Option<String>,
    native: Vec<Value>,
    /// `{"role", "content": text}` turns, the same whoever answered.
    plain: Vec<Value>,
    /// Identificador da conversa ativa no armazenamento local cifrado.
    active_thread_id: Option<String>,
}

/// What a provider needs to build one turn.
pub struct Turn {
    epoch: u64,
    provider: String,
    /// No earlier turn: the file or window context rides along with this one.
    pub first: bool,
    /// The earlier turns, in this provider's format.
    pub history: Vec<Value>,
}

fn plain_values_to_turns(plain: &[Value]) -> Vec<crate::chat_threads::PlainTurn> {
    plain
        .iter()
        .filter_map(|v| {
            let role = v.get("role")?.as_str()?.to_string();
            let content = v.get("content")?.as_str()?.to_string();
            Some(crate::chat_threads::PlainTurn { role, content })
        })
        .collect()
}

fn turns_to_plain_values(turns: &[crate::chat_threads::PlainTurn]) -> Vec<Value> {
    turns
        .iter()
        .map(|t| json!({ "role": t.role, "content": t.content }))
        .collect()
}

impl Chat {
    /// Inicia o chat com armazenamento local cifrado e restaura a última conversa ativa.
    pub fn new_persistent() -> Self {
        Self::with_store(crate::chat_threads::ThreadStore::open_default())
    }

    /// Inicia o chat conectado a um `ThreadStore` específico (usado no arranque e em testes).
    pub fn with_store(mut store: crate::chat_threads::ThreadStore) -> Self {
        let mut conv = Conversation::default();
        if let Some(active) = store.load_active_thread() {
            conv.plain = turns_to_plain_values(&active.turns);
            conv.active_thread_id = Some(active.id);
        }
        Self {
            inner: Mutex::new(conv),
            store: Some(Arc::new(Mutex::new(store))),
        }
    }

    pub fn active_thread_id(&self) -> Option<String> {
        self.inner.lock().unwrap().active_thread_id.clone()
    }

    pub fn thread_state(&self) -> crate::chat_threads::ChatThreadState {
        let (active_thread_id, turns) = {
            let c = self.inner.lock().unwrap();
            (c.active_thread_id.clone(), plain_values_to_turns(&c.plain))
        };
        let (ephemeral, notice) = match &self.store {
            Some(store) => {
                let s = store.lock().unwrap();
                (s.is_ephemeral(), s.notice())
            }
            None => (true, None),
        };
        crate::chat_threads::ChatThreadState {
            active_thread_id,
            turns,
            ephemeral,
            notice,
        }
    }

    pub fn list_threads(&self) -> Vec<crate::chat_threads::ThreadSummary> {
        match &self.store {
            Some(store) => store.lock().unwrap().list(),
            None => Vec::new(),
        }
    }

    pub async fn search_threads_async(
        &self,
        query: String,
    ) -> Vec<crate::chat_threads::ThreadSummary> {
        let Some(store) = self.store.as_ref().map(Arc::clone) else {
            return Vec::new();
        };
        tauri::async_runtime::spawn_blocking(move || {
            crate::chat_threads::ThreadStore::search_unlocked(&store, &query)
        })
        .await
        .unwrap_or_default()
    }

    pub fn create_thread(&self) -> crate::chat_threads::ChatThreadState {
        self.reset();
        self.thread_state()
    }

    pub fn load_thread(&self, id: &str) -> Result<crate::chat_threads::LoadedThread, String> {
        let Some(store) = &self.store else {
            return Err("Armazenamento de conversas indisponível.".to_string());
        };
        let thread = store.lock().unwrap().load_thread(id)?;
        {
            let mut c = self.inner.lock().unwrap();
            let epoch = c.epoch + 1;
            *c = Conversation {
                epoch,
                owner: None,
                native: Vec::new(),
                plain: turns_to_plain_values(&thread.turns),
                active_thread_id: Some(thread.id.clone()),
            };
        }
        crate::mochi::previa::ao_recomecar_a_conversa();
        Ok(crate::chat_threads::LoadedThread {
            id: thread.id,
            title: thread.title,
            last_provider: thread.last_provider,
            turns: thread.turns,
        })
    }

    pub fn rename_thread(
        &self,
        id: &str,
        title: &str,
    ) -> Result<crate::chat_threads::ThreadSummary, String> {
        let Some(store) = &self.store else {
            return Err("Armazenamento de conversas indisponível.".to_string());
        };
        store.lock().unwrap().rename_thread(id, title)
    }

    pub fn delete_thread(
        &self,
        id: &str,
    ) -> Result<crate::chat_threads::DeleteThreadResult, String> {
        let Some(store) = &self.store else {
            return Err("Armazenamento de conversas indisponível.".to_string());
        };
        let mut result = store.lock().unwrap().delete_thread(id)?;
        let cleared_in_mem = {
            let mut c = self.inner.lock().unwrap();
            if c.active_thread_id.as_deref() == Some(id) {
                let epoch = c.epoch + 1;
                *c = Conversation {
                    epoch,
                    ..Default::default()
                };
                true
            } else {
                false
            }
        };
        if cleared_in_mem {
            result.cleared_active = true;
            crate::mochi::previa::ao_recomecar_a_conversa();
        }
        Ok(result)
    }

    pub fn reset(&self) {
        {
            let mut c = self.inner.lock().unwrap();
            let epoch = c.epoch + 1;
            *c = Conversation {
                epoch,
                ..Default::default()
            };
        }
        if let Some(store) = &self.store {
            store.lock().unwrap().clear_active_thread();
        }
        // J16.a: os resultados grandes guardados só em memória acabam com a conversa.
        crate::mochi::previa::ao_recomecar_a_conversa();
    }

    /// Truncates the conversation to at most `keep_messages` messages, rounded
    /// down to an even user/assistant turn boundary, and bumps `epoch` so any
    /// in-flight turn from before the rewind is dropped.
    pub fn rewind(&self, keep_messages: usize) {
        enum RewindPersist {
            None,
            Clear {
                deleted_id: Option<String>,
            },
            Save {
                id: String,
                owner: Option<String>,
                turns: Vec<crate::chat_threads::PlainTurn>,
            },
        }

        let persist = {
            let mut c = self.inner.lock().unwrap();
            let prev_len = c.plain.len();
            let keep = keep_messages.min(prev_len) & !1;
            c.plain.truncate(keep);
            c.native.truncate(keep);
            c.epoch += 1;
            if keep == 0 {
                c.owner = None;
                let deleted_id = c.active_thread_id.take();
                RewindPersist::Clear { deleted_id }
            } else if keep < prev_len {
                match c.active_thread_id.clone() {
                    Some(id) if self.store.is_some() => RewindPersist::Save {
                        id,
                        owner: c.owner.clone(),
                        turns: plain_values_to_turns(&c.plain),
                    },
                    _ => RewindPersist::None,
                }
            } else {
                RewindPersist::None
            }
        };

        match persist {
            RewindPersist::Clear { deleted_id } => {
                if let Some(store) = &self.store {
                    let mut s = store.lock().unwrap();
                    if let Some(id) = deleted_id {
                        let _ = s.delete_thread(&id);
                    }
                    s.clear_active_thread();
                }
                // J16.a: os resultados grandes guardados só em memória acabam com a conversa.
                crate::mochi::previa::ao_recomecar_a_conversa();
            }
            RewindPersist::Save { id, owner, turns } => {
                if let Some(store) = &self.store {
                    let mut s = store.lock().unwrap();
                    let provider = owner.unwrap_or_else(|| {
                        s.list()
                            .into_iter()
                            .find(|summary| summary.id == id)
                            .map(|summary| summary.last_provider)
                            .unwrap_or_default()
                    });
                    s.save_thread(&id, &provider, &turns);
                }
            }
            RewindPersist::None => {}
        }
    }

    /// Starts a turn with `provider`, converting the history if another
    /// provider answered the previous turns.
    pub fn begin(&self, provider: &str) -> Turn {
        let mut c = self.inner.lock().unwrap();
        if c.owner.as_deref() != Some(provider) {
            c.native = c.plain.clone();
            c.owner = Some(provider.to_string());
        }
        Turn {
            epoch: c.epoch,
            provider: provider.to_string(),
            first: c.plain.is_empty(),
            history: c.native.clone(),
        }
    }

    /// Records a finished turn: the user message and the answer in the
    /// provider's format, and their plain text. Only a successful turn is
    /// recorded, so the history always matches what the model saw.
    pub fn commit(
        &self,
        turn: &Turn,
        user: Value,
        assistant: Value,
        user_text: &str,
        answer: &str,
    ) {
        let to_save = {
            let mut c = self.inner.lock().unwrap();
            if c.epoch != turn.epoch || c.owner.as_deref() != Some(turn.provider.as_str()) {
                return;
            }
            c.native.push(user);
            c.native.push(assistant);
            c.plain
                .push(json!({ "role": "user", "content": user_text }));
            c.plain
                .push(json!({ "role": "assistant", "content": answer }));
            if self.store.is_some() {
                let id = c
                    .active_thread_id
                    .get_or_insert_with(crate::chat_threads::new_thread_id)
                    .clone();
                Some((id, turn.provider.clone(), plain_values_to_turns(&c.plain)))
            } else {
                None
            }
        };
        if let (Some(store), Some((id, provider, turns))) = (&self.store, to_save) {
            store.lock().unwrap().save_thread(&id, &provider, &turns);
        }
    }
}

// ── System prompt ─────────────────────────────────────────────────────────────

/// Mochi's instructions. Greets the user by their first name when the account
/// has one worth using (identity.rs), and only claims web search where the
/// provider runs it (Claude). Adds the local date, weekday, time and UTC offset
/// (so "in 2 hours" and "on Friday" land right), the user's location when
/// they have saved one in Settings → Chat, and personal memory recall ranked
/// for the current turn's `query`.
pub fn system_prompt_for_query(web_search: bool, query: Option<&str>) -> String {
    let now = crate::platform::local_time();
    let offset = utc_offset_minutes(&now, unix_now_secs());
    let location = location_line(&crate::settings::load().chat_location);
    let mut base = with_date_and_location(
        system_prompt_for(crate::identity::first_name(), web_search),
        &now,
        offset,
        location.as_deref(),
    );
    let memoria = crate::proativo::memoria_hub::bloco_para_consulta(query.unwrap_or(""));
    base = with_memory_block(base, memoria.as_deref());
    // The chat's Mail switch is on for this turn: how to write a mail plan.
    if crate::mail::MAIL_TURN.load(std::sync::atomic::Ordering::Relaxed) {
        return base + crate::mail::plan::INSTRUCTIONS;
    }
    base
}

/// Anexa o bloco `<memoria_pessoal>` (estritamente dados contextuais) quando presente.
fn with_memory_block(mut prompt: String, memory_block: Option<&str>) -> String {
    if let Some(block) = memory_block {
        if !block.trim().is_empty() {
            prompt.push_str("\n\n");
            prompt.push_str(block);
        }
    }
    prompt
}

/// System prompt com bloco adicional opcional e recall da memória pessoal para `query`.
pub(crate) fn system_prompt_with_appendix_for_query(
    web_search: bool,
    appendix: Option<&str>,
    query: Option<&str>,
) -> String {
    let mut base = system_prompt_for_query(web_search, query);
    if let Some(extra) = appendix {
        if !extra.trim().is_empty() {
            base.push_str("\n\n");
            base.push_str(extra);
        }
    }
    base
}

const WEEKDAYS: [&str; 7] = [
    "Sunday",
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
];

fn unix_now_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// The offset of the OS local time from UTC, rounded to a quarter hour (the
/// two clocks are read a moment apart). None when it makes no sense (±14 h).
fn utc_offset_minutes(local: &crate::platform::LocalTime, utc_secs: i64) -> Option<i64> {
    let local_secs = days_from_civil(local.year.into(), local.month.into(), local.day.into())
        * 86_400
        + i64::from(local.hour) * 3600
        + i64::from(local.minute) * 60
        + i64::from(local.second);
    let minutes = ((local_secs - utc_secs) as f64 / 900.0).round() as i64 * 15;
    (minutes.abs() <= 14 * 60).then_some(minutes)
}

fn with_date_and_location(
    base: String,
    now: &crate::platform::LocalTime,
    offset_minutes: Option<i64>,
    location: Option<&str>,
) -> String {
    let days = days_from_civil(now.year.into(), now.month.into(), now.day.into());
    // 1970-01-01 was a Thursday.
    let weekday = WEEKDAYS[(days + 4).rem_euclid(7) as usize];
    let zone = match offset_minutes {
        Some(m) => {
            let sign = if m < 0 { '-' } else { '+' };
            format!(" (UTC{sign}{:02}:{:02})", m.abs() / 60, m.abs() % 60)
        }
        None => String::new(),
    };
    let mut prompt = format!(
        "{base} Right now it is {weekday}, {:04}-{:02}-{:02} {:02}:{:02}{zone}, the user's local time: \
use it for relative dates and times (\"in 2 hours\", \"on Friday\", \"tomorrow\"). \
Never say you created a task, reminder or event unless a tool confirmed it.",
        now.year, now.month, now.day, now.hour, now.minute
    );
    if let Some(location) = location {
        prompt.push_str(&format!(" The user's location: {location}."));
    }
    prompt
}

/// The saved location as one short line, so it cannot break out of the prompt.
fn location_line(raw: &str) -> Option<String> {
    let line: String = raw
        .replace(['\r', '\n'], " ")
        .trim()
        .chars()
        .take(120)
        .collect();
    (!line.is_empty()).then_some(line)
}

fn system_prompt_for(first_name: Option<&str>, web_search: bool) -> String {
    let opening = match first_name {
        Some(name) => format!(
            "You are Mochi, {name}'s personal AI assistant living at the top of their screen."
        ),
        None => "You are Mochi, a personal AI assistant living at the top of the user's screen."
            .to_string(),
    };
    let abilities = if web_search {
        "You have web search access and can help with absolutely anything — research, coding, finding places, recommendations, tasks, questions."
    } else {
        "You can help with absolutely anything — research, coding, recommendations, tasks, questions. You have no web access: say so when something needs current information."
    };
    format!(
        "{opening} {abilities} \
Respond in the user's language. Keep replies short and easy to scan: a few lines, under about 120 words, \
unless the user asks for more or the task needs it (code, a list they asked for, a draft). \
Use light Markdown when it helps: short paragraphs, bullet lists, **bold**, `inline code` and fenced code blocks. Avoid tables and big headings: the chat window is small."
    )
}

/// A linha de contexto da janela ativa, sanitizada e envolvida como dado não confiável.
pub fn window_line(app_name: &str, title: &str, url: Option<&str>) -> String {
    let app = crate::mochi::sanitize::sanitize_external_text(app_name, 160);
    let title = crate::mochi::sanitize::sanitize_external_text(title, 300);
    let clean_url = url
        .map(|u| crate::mochi::sanitize::sanitize_external_text(u, 512))
        .filter(|u| !u.is_empty());
    let mut fields = vec![("app", app.as_str()), ("title", title.as_str())];
    if let Some(ref u) = clean_url {
        fields.push(("url", u.as_str()));
    }
    crate::mochi::sanitize::format_untrusted_context("window", &fields)
}

/// Bloco de contexto externo para arquivo anexado, sanitizado como dado não confiável.
pub(crate) fn file_context_block(name: &str, body: Option<&str>) -> String {
    let clean_name = crate::mochi::sanitize::sanitize_external_text(name, 200);
    match body {
        Some(content) => crate::mochi::sanitize::format_untrusted_context(
            "file",
            &[("name", clean_name.as_str()), ("content", content)],
        ),
        None => crate::mochi::sanitize::format_untrusted_context(
            "file",
            &[("name", clean_name.as_str())],
        ),
    }
}

/// Bloco de contexto externo para uma captura de tela. `note` diz por que a imagem não foi.
pub(crate) fn capture_context_block(name: &str, note: Option<&str>) -> String {
    let clean_name = crate::mochi::sanitize::sanitize_external_text(name, 200);
    let mut fields = vec![("name", clean_name.as_str())];
    if let Some(note) = note {
        fields.push(("note", note));
    }
    crate::mochi::sanitize::format_untrusted_context("screen_capture", &fields)
}

/// Why a model that cannot see images only hears about a capture.
pub(crate) const CAPTURE_NOT_READ: &str = "the image can't be read here";

/// A capture rides along only if it is a PNG sitting directly in the captures folder.
pub(crate) fn capture_path_ok(dir: &std::path::Path, path: &str) -> bool {
    let path = std::path::Path::new(path);
    path.extension().and_then(|e| e.to_str()) == Some("png")
        && crate::files::canonical_file_in_dir(dir, path).is_some()
}

/// The context this turn carries: a dropped file only on the first question, a
/// window (Mochi dropped on it) or a screen capture on whichever turn it was sent with.
pub fn for_turn(first: bool, context: Option<&ChatContext>) -> Option<&ChatContext> {
    context
        .filter(|c| first || matches!(c, ChatContext::Window { .. } | ChatContext::Capture { .. }))
}

/// Non-window attachment variants delegated to CLI providers by [`cli_chat_prompt`].
pub(crate) enum CliAttachment<'a> {
    File { name: &'a str, path: &'a str },
    Capture { name: &'a str, path: &'a str },
}

/// Assembles a single-string CLI prompt from conversation history, the turn's
/// context (`Window` formatted with [`window_line`]; `File` and `Capture`
/// formatted by `format_attachment`), and the user's `query`.
pub(crate) fn cli_chat_prompt(
    history: &[Value],
    first: bool,
    context: Option<&ChatContext>,
    query: &str,
    format_attachment: impl FnOnce(CliAttachment<'_>) -> String,
) -> String {
    let mut out = String::new();
    if !history.is_empty() {
        out.push_str("The conversation so far:\n<conversation>\n");
        for turn in history {
            let role = turn.get("role").and_then(Value::as_str).unwrap_or("user");
            let text = turn.get("content").and_then(Value::as_str).unwrap_or("");
            out.push_str(&format!("<{role}>\n{text}\n</{role}>\n"));
        }
        out.push_str("</conversation>\n\nThe user's new message:\n");
    }
    match for_turn(first, context) {
        Some(ChatContext::Window {
            app_name,
            title,
            url,
        }) => {
            out.push_str(&window_line(app_name, title, url.as_deref()));
            out.push_str("\n\n");
        }
        Some(ChatContext::File { name, path }) => {
            out.push_str(&format_attachment(CliAttachment::File { name, path }));
            out.push_str("\n\n");
        }
        Some(ChatContext::Capture { name, path }) => {
            out.push_str(&format_attachment(CliAttachment::Capture { name, path }));
            out.push_str("\n\n");
        }
        None => {}
    }
    out.push_str(query);
    out
}

/// The plain-text record of what the user asked, context included.
pub fn plain_question(first: bool, context: Option<&ChatContext>, query: &str) -> String {
    match for_turn(first, context) {
        Some(ChatContext::File { name, .. }) => {
            format!("{}\n\n{query}", file_context_block(name, None))
        }
        Some(ChatContext::Capture { name, .. }) => {
            format!("{}\n\n{query}", capture_context_block(name, None))
        }
        Some(ChatContext::Window {
            app_name,
            title,
            url,
        }) => {
            format!(
                "{}\n\n{query}",
                window_line(app_name, title, url.as_deref())
            )
        }
        None => query.to_string(),
    }
}

// ── Which provider ────────────────────────────────────────────────────────────

/// The model chosen for `provider`, or its default.
pub fn model_for(settings: &Settings, provider: &str) -> String {
    if provider == ANTHROPIC {
        let m = settings.model.trim();
        return if m.is_empty() {
            claude::DEFAULT_MODEL.to_string()
        } else {
            m.to_string()
        };
    }
    settings
        .chat_models
        .get(provider)
        .map(|m| m.trim().to_string())
        .filter(|m| !m.is_empty())
        .or_else(|| openai_compat::provider(provider).map(|p| p.default_model.to_string()))
        .unwrap_or_default()
}

/// A file rides along only if it is one of Coucou's own copies of a dropped
/// file (files.rs puts them in the inbox). The page names the path, so without
/// this any file the user can read could be sent to a chat provider.
fn checked_context(context: ChatContext) -> Result<ChatContext, String> {
    match context {
        ChatContext::File { name, path } => {
            let inbox = crate::files::inbox_dir();
            if crate::files::canonical_file_in_dir(&inbox, std::path::Path::new(&path)).is_none() {
                return Err(crate::i18n::t(
                    "Only a file dropped on the island can be sent with a question.",
                ));
            }
            Ok(ChatContext::File { name, path })
        }
        ChatContext::Capture { name, path } => {
            if !capture_path_ok(&crate::capture::captures_dir(), &path) {
                return Err(crate::i18n::t(
                    "Only a Lumen screen capture can be sent with a question.",
                ));
            }
            Ok(ChatContext::Capture { name, path })
        }
        other => Ok(other),
    }
}

/// Disponibilidade detectada para cada motor de resumo sem disparar chamadas de rede.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SummaryBackends {
    pub claude: Option<String>,
    pub chatgpt: Option<String>,
    pub gemini: Option<String>,
    pub chat: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SummaryStep {
    ChatGptOAuth,
    ClaudeApi,
    GoogleApi,
    Cli(Cli),
    ActiveChat,
}

#[derive(Debug, Clone, Copy, Default)]
struct SummaryEnv {
    claude_prefer_cli: bool,
    claude_has_key: bool,
    claude_has_cli: bool,
    chatgpt_oauth: bool,
    codex_cli: bool,
    antigravity_cli: bool,
    gemini_cli: bool,
    google_has_key: bool,
}

impl SummaryEnv {
    fn probe(settings: &Settings) -> Self {
        Self {
            claude_prefer_cli: cli_relay::uses_subscription(settings, ANTHROPIC),
            claude_has_key: secrets::present(claude::KEY),
            claude_has_cli: claude_code::available(),
            chatgpt_oauth: crate::chatgpt::has_usable_account(),
            codex_cli: Cli::Codex.exe().is_some(),
            antigravity_cli: Cli::Antigravity.exe().is_some(),
            gemini_cli: Cli::Gemini.exe().is_some(),
            google_has_key: secrets::present("google-api-key"),
        }
    }
}

fn summary_steps(engine: SummaryEngine, env: SummaryEnv) -> Vec<SummaryStep> {
    let mut steps = Vec::new();
    match engine {
        SummaryEngine::Off | SummaryEngine::Chat => {
            steps.push(SummaryStep::ActiveChat);
        }
        SummaryEngine::Claude => {
            if env.claude_prefer_cli {
                if env.claude_has_cli {
                    steps.push(SummaryStep::Cli(Cli::Claude));
                }
                if env.claude_has_key {
                    steps.push(SummaryStep::ClaudeApi);
                }
            } else {
                if env.claude_has_key {
                    steps.push(SummaryStep::ClaudeApi);
                }
                if env.claude_has_cli {
                    steps.push(SummaryStep::Cli(Cli::Claude));
                }
            }
        }
        SummaryEngine::ChatGpt => {
            if env.chatgpt_oauth {
                steps.push(SummaryStep::ChatGptOAuth);
            }
            if env.codex_cli {
                steps.push(SummaryStep::Cli(Cli::Codex));
            }
        }
        SummaryEngine::Gemini => {
            if env.antigravity_cli {
                steps.push(SummaryStep::Cli(Cli::Antigravity));
            }
            if env.gemini_cli {
                steps.push(SummaryStep::Cli(Cli::Gemini));
            }
            if env.google_has_key {
                steps.push(SummaryStep::GoogleApi);
            }
        }
    }
    steps
}

fn summary_step_label(step: SummaryStep) -> &'static str {
    match step {
        SummaryStep::ChatGptOAuth => "ChatGPT OAuth",
        SummaryStep::ClaudeApi => "Chave Anthropic",
        SummaryStep::GoogleApi => "Chave Google AI",
        SummaryStep::Cli(cli) => cli.name(),
        SummaryStep::ActiveChat => "Chat",
    }
}

fn active_chat_label(settings: &Settings) -> String {
    let p = settings.chat_provider.as_str();
    match p {
        "" | ANTHROPIC => "Claude".into(),
        "chatgpt" => "ChatGPT OAuth".into(),
        "openai" => {
            if cli_relay::uses_subscription(settings, p) {
                "OpenAI (Codex CLI)".into()
            } else {
                "OpenAI".into()
            }
        }
        "google" => {
            if cli_relay::uses_subscription(settings, p) {
                "Google (Antigravity / Gemini CLI)".into()
            } else {
                "Google AI".into()
            }
        }
        "openrouter" => "OpenRouter".into(),
        "ollama" => "Ollama".into(),
        "lmstudio" => "LM Studio".into(),
        "custom" => "Servidor compatível".into(),
        "cursor" => "Cursor CLI".into(),
        "copilot" => "Copilot CLI".into(),
        other => other.to_string(),
    }
}

pub fn summary_backends(settings: &Settings) -> SummaryBackends {
    let env = SummaryEnv::probe(settings);
    SummaryBackends {
        claude: summary_steps(SummaryEngine::Claude, env)
            .first()
            .map(|&s| summary_step_label(s).to_string()),
        chatgpt: summary_steps(SummaryEngine::ChatGpt, env)
            .first()
            .map(|&s| summary_step_label(s).to_string()),
        gemini: summary_steps(SummaryEngine::Gemini, env)
            .first()
            .map(|&s| summary_step_label(s).to_string()),
        chat: Some(active_chat_label(settings)),
    }
}

/// Whether `engine` has a way to answer now (a key, a login or a CLI). Probes the
/// files and the programs only; no network call.
pub fn summary_ready(settings: &Settings, engine: SummaryEngine) -> bool {
    !summary_steps(engine, SummaryEnv::probe(settings)).is_empty()
}

fn missing_summary_backend_error(engine: SummaryEngine) -> String {
    match engine {
        SummaryEngine::Claude => {
            "Configure uma chave da Anthropic ou instale a CLI do Claude Code em Ajustes → Chat.".into()
        }
        SummaryEngine::ChatGpt => {
            "Conecte sua conta ChatGPT por OAuth em Ajustes → Chat ou instale e entre na CLI do Codex (codex login).".into()
        }
        SummaryEngine::Gemini => {
            "Instale a CLI do Antigravity (agy) ou do Gemini (gemini) com login Google OAuth, ou adicione uma chave Google em Ajustes → Chat.".into()
        }
        SummaryEngine::Chat | SummaryEngine::Off => "Nenhum provedor de chat configurado.".into(),
    }
}

/// Executa o resumo de nota segundo o motor escolhido nas preferências do Anotador,
/// tentando OAuth quando disponível e caindo para CLI quando configurada.
pub async fn complete_summary(
    settings: &Settings,
    engine: SummaryEngine,
    system: &str,
    user: &str,
    max_tokens: u32,
    timeout: std::time::Duration,
) -> Result<String, String> {
    let steps = summary_steps(engine, SummaryEnv::probe(settings));
    if steps.is_empty() {
        return Err(missing_summary_backend_error(engine));
    }
    let mut last_err: Option<String> = None;
    for step in steps {
        let res = match step {
            SummaryStep::ActiveChat => {
                complete_oneshot(settings, system, user, max_tokens, timeout).await
            }
            SummaryStep::ChatGptOAuth => {
                let model = model_for(settings, "chatgpt");
                crate::chatgpt::complete_oneshot(&model, system, user, timeout).await
            }
            SummaryStep::ClaudeApi => {
                let model = model_for(settings, ANTHROPIC);
                claude::complete(&model, system, user, max_tokens, timeout).await
            }
            SummaryStep::GoogleApi => {
                let model = model_for(settings, "google");
                match openai_compat::provider("google") {
                    Some(p) => {
                        openai_compat::complete(p, &model, system, user, max_tokens, timeout).await
                    }
                    None => Err("Provedor Google indisponível.".into()),
                }
            }
            SummaryStep::Cli(cli) => {
                let model = if cli == Cli::Claude {
                    model_for(settings, ANTHROPIC)
                } else {
                    String::new()
                };
                cli_relay::complete_cli(cli, &model, system, user).await
            }
        };
        match res {
            Ok(text) => return Ok(text),
            Err(err) => {
                crate::log::line(format!(
                    "summary: {} failed: {err}",
                    summary_step_label(step)
                ));
                last_err = Some(err);
            }
        }
    }
    Err(last_err.unwrap_or_else(|| missing_summary_backend_error(engine)))
}

/// Limite de lotes concorrentes para chamadas oneshot (ex.: triagem de e-mails) conforme o provedor ativo.
/// APIs remotas permitem até 4 lotes em paralelo; assinaturas CLI e servidores locais ficam limitados
/// para evitar excesso de processos ou sobrecarga local.
pub fn oneshot_batch_concurrency(settings: &Settings) -> usize {
    let provider = settings.chat_provider.as_str();
    if cli_relay::uses_subscription(settings, provider) {
        return 2;
    }
    if provider == "chatgpt"
        || provider == ANTHROPIC
        || provider.is_empty()
        || openai_compat::provider(provider).is_some()
    {
        return 4;
    }
    if local_chat::server(settings, provider).is_some() {
        return 1;
    }
    1
}

/// Executa um prompt único no provedor de chat configurado atualmente (incluindo ChatGPT OAuth).
pub async fn complete_oneshot(
    settings: &Settings,
    system: &str,
    user: &str,
    max_tokens: u32,
    timeout: std::time::Duration,
) -> Result<String, String> {
    let provider = settings.chat_provider.as_str();
    let model = model_for(settings, provider);
    if cli_relay::uses_subscription(settings, provider) {
        return cli_relay::complete(provider, &model, system, user).await;
    }
    if provider == "chatgpt" {
        return crate::chatgpt::complete_oneshot(&model, system, user, timeout).await;
    }
    if provider == ANTHROPIC || provider.is_empty() {
        return claude::complete(&model, system, user, max_tokens, timeout).await;
    }
    if let Some(p) = openai_compat::provider(provider) {
        return openai_compat::complete(p, &model, system, user, max_tokens, timeout).await;
    }
    if let Some(server) = local_chat::server(settings, provider) {
        return local_chat::complete(&server, &model, system, user, max_tokens, timeout).await;
    }
    Err(format!("Unknown chat provider: {provider}"))
}

/// Valida `ChatContext` antes de repassar ao provedor ou à ponte de ferramentas.
pub(crate) fn validated_context(
    context: Option<ChatContext>,
) -> Result<Option<ChatContext>, String> {
    context.map(checked_context).transpose()
}

/// One chat turn with the provider chosen in the settings.
pub async fn send(
    app: &AppHandle,
    chat: &Chat,
    settings: &Settings,
    query: String,
    context: Option<ChatContext>,
) -> Result<ChatReply, String> {
    let context = context.map(checked_context).transpose()?;
    let provider = settings.chat_provider.as_str();
    let model = model_for(settings, provider);
    if cli_relay::uses_subscription(settings, provider) {
        return cli_relay::send(chat, provider, &model, query, context).await;
    }
    if provider == "chatgpt" {
        return crate::chatgpt::send(app, chat, &model, query, context).await;
    }
    if provider == ANTHROPIC || provider.is_empty() {
        return claude::send(chat, &model, query, context).await;
    }
    if let Some(p) = openai_compat::provider(provider) {
        return openai_compat::send(chat, p, &model, query, context).await;
    }
    if let Some(server) = local_chat::server(settings, provider) {
        return local_chat::send(app, chat, &server, &model, query, context).await;
    }
    Err(format!("Unknown chat provider: {provider}"))
}

/// One turn of the phone's conversation (phone_link/chat_backend.rs): the same providers as
/// [`send`], with no file or window context and no `AppHandle`. `on_delta` gets the streamed
/// text so far, which only the model servers produce; the cloud providers answer all at once.
pub async fn send_for_phone(
    settings: &Settings,
    chat: &Chat,
    provider: &str,
    model: &str,
    query: String,
    on_delta: impl FnMut(String),
) -> Result<ChatReply, String> {
    if cli_relay::uses_subscription(settings, provider) {
        return cli_relay::send(chat, provider, model, query, None).await;
    }
    if provider == "chatgpt" {
        return crate::chatgpt::send_with(chat, model, query, None, on_delta).await;
    }
    if provider == ANTHROPIC {
        return claude::send(chat, model, query, None).await;
    }
    if let Some(p) = openai_compat::provider(provider) {
        return openai_compat::send(chat, p, model, query, None).await;
    }
    if let Some(server) = local_chat::server(settings, provider) {
        return local_chat::send_with(chat, &server, model, query, None, on_delta).await;
    }
    Err(format!("Unknown chat provider: {provider}"))
}

/// The models `provider` offers. Asked only when the user opens the picker on
/// that provider, and only once it has a key (or, for a local server, an
/// address): nothing is sent anywhere before that.
pub async fn models(settings: &Settings, provider: &str) -> Result<Vec<ModelInfo>, String> {
    let no_key = || crate::i18n::t("No API key — add it in Settings.");
    if cli_relay::uses_subscription(settings, provider) {
        return Ok(cli_relay::models(provider));
    }
    if provider == "chatgpt" {
        return crate::chatgpt::models().await;
    }
    if provider == ANTHROPIC {
        return claude::available_models().await;
    }
    if let Some(p) = openai_compat::provider(provider) {
        let key = secrets::get(p.key).ok_or_else(no_key)?;
        return openai_compat::models(p, &key).await;
    }
    if let Some(server) = local_chat::server(settings, provider) {
        return local_chat::models(&server).await;
    }
    Err(format!("Unknown chat provider: {provider}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn turn_texts(history: &[Value]) -> Vec<(String, Value)> {
        history
            .iter()
            .map(|m| {
                (
                    m["role"].as_str().unwrap().to_string(),
                    m["content"].clone(),
                )
            })
            .collect()
    }

    #[test]
    fn a_turn_is_recorded_only_once_it_succeeds() {
        let chat = Chat::default();
        let t = chat.begin("anthropic");
        assert!(t.first);
        assert!(t.history.is_empty());
        // A failed turn records nothing: the next one is still the first.
        let t = chat.begin("anthropic");
        assert!(t.first);
        chat.commit(
            &t,
            json!({"role":"user","content":[{"type":"text","text":"hi"}]}),
            json!({"role":"assistant","content":[{"type":"text","text":"hello"}]}),
            "hi",
            "hello",
        );
        let t = chat.begin("anthropic");
        assert!(!t.first);
        assert_eq!(t.history.len(), 2);
        assert!(t.history[0]["content"].is_array());
    }

    #[test]
    fn switching_provider_never_sends_claude_blocks_to_another_one() {
        let chat = Chat::default();
        let t = chat.begin("anthropic");
        let blocks = json!([
            {"type":"server_tool_use","id":"srvtoolu_1","name":"web_search","input":{"query":"x"}},
            {"type":"web_search_tool_result","tool_use_id":"srvtoolu_1","content":[]},
            {"type":"text","text":"Found it."}
        ]);
        chat.commit(
            &t,
            json!({"role":"user","content":[{"type":"text","text":"look"}]}),
            json!({"role":"assistant","content":blocks}),
            "look",
            "Found it.",
        );

        let t = chat.begin("openai");
        assert!(!t.first);
        assert_eq!(
            turn_texts(&t.history),
            vec![
                ("user".into(), json!("look")),
                ("assistant".into(), json!("Found it."))
            ]
        );
        let raw = serde_json::to_string(&t.history).unwrap();
        assert!(!raw.contains("web_search"), "{raw}");

        // And back: Claude gets the plain turns too, including OpenAI's answer.
        chat.commit(
            &t,
            json!({"role":"user","content":"more"}),
            json!({"role":"assistant","content":"Sure."}),
            "more",
            "Sure.",
        );
        let t = chat.begin("anthropic");
        assert_eq!(t.history.len(), 4);
        assert_eq!(t.history[3], json!({"role":"assistant","content":"Sure."}));
        assert!(!serde_json::to_string(&t.history)
            .unwrap()
            .contains("web_search"));
    }

    #[test]
    fn an_answer_that_lands_after_a_reset_or_a_switch_is_dropped() {
        let chat = Chat::default();
        let t = chat.begin("openai");
        chat.reset();
        chat.commit(
            &t,
            json!({"role":"user","content":"q"}),
            json!({"role":"assistant","content":"a"}),
            "q",
            "a",
        );
        assert!(chat.begin("openai").first);

        let t = chat.begin("openai");
        let _other = chat.begin("google");
        chat.commit(
            &t,
            json!({"role":"user","content":"q"}),
            json!({"role":"assistant","content":"a"}),
            "q",
            "a",
        );
        assert!(chat.begin("google").first);
    }

    #[test]
    fn rewind_truncates_to_even_boundary_and_clamps() {
        let chat = Chat::default();
        let t1 = chat.begin("openai");
        chat.commit(
            &t1,
            json!({"role":"user","content":"q1"}),
            json!({"role":"assistant","content":"a1"}),
            "q1",
            "a1",
        );
        let t2 = chat.begin("openai");
        chat.commit(
            &t2,
            json!({"role":"user","content":"q2"}),
            json!({"role":"assistant","content":"a2"}),
            "q2",
            "a2",
        );

        // Clamping above len keeps all 4 messages.
        chat.rewind(10);
        let after_clamp = chat.begin("openai");
        assert!(!after_clamp.first);
        assert_eq!(after_clamp.history.len(), 4);

        // Odd count rounds down to the preceding even turn boundary (2).
        chat.rewind(3);
        let after_odd = chat.begin("openai");
        assert!(!after_odd.first);
        assert_eq!(
            turn_texts(&after_odd.history),
            vec![
                ("user".into(), json!("q1")),
                ("assistant".into(), json!("a1")),
            ]
        );

        // Odd count 1 rounds down to 0 and marks the conversation as first again.
        chat.rewind(1);
        let after_one = chat.begin("openai");
        assert!(after_one.first);
        assert!(after_one.history.is_empty());
    }

    #[test]
    fn rewind_invalidates_in_flight_commit() {
        let chat = Chat::default();
        let t1 = chat.begin("openai");
        chat.commit(
            &t1,
            json!({"role":"user","content":"q1"}),
            json!({"role":"assistant","content":"a1"}),
            "q1",
            "a1",
        );

        let in_flight = chat.begin("openai");
        chat.rewind(2);
        chat.commit(
            &in_flight,
            json!({"role":"user","content":"stale"}),
            json!({"role":"assistant","content":"dropped"}),
            "stale",
            "dropped",
        );

        let next = chat.begin("openai");
        assert_eq!(
            turn_texts(&next.history),
            vec![
                ("user".into(), json!("q1")),
                ("assistant".into(), json!("a1")),
            ]
        );
    }

    #[test]
    fn rewind_to_zero_clears_owner_and_resets_conversation() {
        let chat = Chat::default();
        let t1 = chat.begin("anthropic");
        chat.commit(
            &t1,
            json!({"role":"user","content":[{"type":"text","text":"hi"}]}),
            json!({"role":"assistant","content":[{"type":"text","text":"hello"}]}),
            "hi",
            "hello",
        );

        chat.rewind(0);
        {
            let c = chat.inner.lock().unwrap();
            assert!(c.owner.is_none());
            assert!(c.plain.is_empty());
            assert!(c.native.is_empty());
        }

        let next = chat.begin("anthropic");
        assert!(next.first);
        assert!(next.history.is_empty());
    }

    #[test]
    fn rewind_preserves_cross_provider_switching() {
        let chat = Chat::default();
        let t1 = chat.begin("anthropic");
        let blocks = json!([
            {"type":"server_tool_use","id":"srvtoolu_1","name":"web_search","input":{"query":"x"}},
            {"type":"web_search_tool_result","tool_use_id":"srvtoolu_1","content":[]},
            {"type":"text","text":"First answer."}
        ]);
        chat.commit(
            &t1,
            json!({"role":"user","content":[{"type":"text","text":"q1"}]}),
            json!({"role":"assistant","content":blocks}),
            "q1",
            "First answer.",
        );
        let t2 = chat.begin("anthropic");
        chat.commit(
            &t2,
            json!({"role":"user","content":[{"type":"text","text":"q2"}]}),
            json!({"role":"assistant","content":[{"type":"text","text":"Second answer."}]}),
            "q2",
            "Second answer.",
        );

        chat.rewind(2);
        let switched = chat.begin("openai");
        assert!(!switched.first);
        assert_eq!(
            turn_texts(&switched.history),
            vec![
                ("user".into(), json!("q1")),
                ("assistant".into(), json!("First answer.")),
            ]
        );
        let raw = serde_json::to_string(&switched.history).unwrap();
        assert!(!raw.contains("web_search"), "{raw}");
    }

    #[test]
    fn rewind_persists_truncated_turns_and_updates_store_search() {
        let dir =
            std::env::temp_dir().join(format!("lumen-chat-rewind-persist-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let key = [0x41u8; 32];

        let chat = Chat::with_store(crate::chat_threads::ThreadStore::open_with_key(
            dir.clone(),
            Some(key),
        ));
        let t1 = chat.begin("openai");
        chat.commit(
            &t1,
            json!({"role":"user","content":"pergunta alpha_keep"}),
            json!({"role":"assistant","content":"resposta alpha_keep"}),
            "pergunta alpha_keep",
            "resposta alpha_keep",
        );
        let t2 = chat.begin("openai");
        chat.commit(
            &t2,
            json!({"role":"user","content":"pergunta beta_drop"}),
            json!({"role":"assistant","content":"resposta beta_drop"}),
            "pergunta beta_drop",
            "resposta beta_drop",
        );
        let thread_id = chat.active_thread_id().expect("thread ativo após commit");

        // Rewind para o primeiro turno deve persistir imediatamente e atualizar o search_cache.
        chat.rewind(2);

        assert_eq!(chat.active_thread_id().as_deref(), Some(thread_id.as_str()));
        let state = chat.thread_state();
        assert_eq!(state.turns.len(), 2);
        assert_eq!(state.turns[0].content, "pergunta alpha_keep");
        assert_eq!(state.turns[1].content, "resposta alpha_keep");

        let list = chat.list_threads();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].id, thread_id);
        assert_eq!(list[0].message_count, 2);
        assert_eq!(list[0].last_provider, "openai");

        // Busca em memória no store atual não deve mais encontrar o turno removido.
        {
            let store = chat.store.as_ref().unwrap();
            let mut guard = store.lock().unwrap();
            assert_eq!(guard.search("alpha_keep").len(), 1);
            assert!(guard.search("beta_drop").is_empty());
        }

        // Clamping acima do tamanho atual mantém o turno salvo sem perder dados.
        chat.rewind(10);

        // Reabrir do disco deve refletir apenas o turno mantido.
        let mut reopened_store =
            crate::chat_threads::ThreadStore::open_with_key(dir.clone(), Some(key));
        assert_eq!(reopened_store.search("alpha_keep").len(), 1);
        assert!(reopened_store.search("beta_drop").is_empty());
        let loaded = reopened_store
            .load_active_thread()
            .expect("thread ativo preservado em disco");
        assert_eq!(loaded.id, thread_id);
        assert_eq!(loaded.turns.len(), 2);
        assert_eq!(loaded.turns[1].content, "resposta alpha_keep");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn rewind_to_zero_deletes_active_thread_and_clears_active_id() {
        let dir =
            std::env::temp_dir().join(format!("lumen-chat-rewind-zero-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let key = [0x42u8; 32];

        let chat = Chat::with_store(crate::chat_threads::ThreadStore::open_with_key(
            dir.clone(),
            Some(key),
        ));
        let t1 = chat.begin("anthropic");
        chat.commit(
            &t1,
            json!({"role":"user","content":"mensagem unica_apagar"}),
            json!({"role":"assistant","content":"resposta unica_apagar"}),
            "mensagem unica_apagar",
            "resposta unica_apagar",
        );
        assert!(chat.active_thread_id().is_some());
        assert_eq!(chat.list_threads().len(), 1);

        chat.rewind(0);

        assert!(chat.active_thread_id().is_none());
        assert!(chat.list_threads().is_empty());
        assert!(chat.thread_state().turns.is_empty());
        {
            let store = chat.store.as_ref().unwrap();
            let mut guard = store.lock().unwrap();
            assert!(guard.active_thread_id().is_none());
            assert!(guard.search("unica_apagar").is_empty());
        }

        // Reabrir do disco não deve restaurar a conversa apagada.
        let mut reopened_store =
            crate::chat_threads::ThreadStore::open_with_key(dir.clone(), Some(key));
        assert!(reopened_store.active_thread_id().is_none());
        assert!(reopened_store.load_active_thread().is_none());
        assert!(reopened_store.list().is_empty());
        assert!(reopened_store.search("unica_apagar").is_empty());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn rewind_after_reload_preserves_last_provider_when_owner_is_none() {
        let dir =
            std::env::temp_dir().join(format!("lumen-chat-rewind-reload-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let key = [0x43u8; 32];

        let thread_id = {
            let chat = Chat::with_store(crate::chat_threads::ThreadStore::open_with_key(
                dir.clone(),
                Some(key),
            ));
            let t1 = chat.begin("anthropic");
            chat.commit(
                &t1,
                json!({"role":"user","content":"turno um"}),
                json!({"role":"assistant","content":"resp um"}),
                "turno um",
                "resp um",
            );
            let t2 = chat.begin("anthropic");
            chat.commit(
                &t2,
                json!({"role":"user","content":"turno dois"}),
                json!({"role":"assistant","content":"resp dois"}),
                "turno dois",
                "resp dois",
            );
            chat.active_thread_id().expect("thread ativo salvo")
        };

        // Simula reinício do app: Chat::with_store restaura active_thread_id com owner = None.
        let reloaded = Chat::with_store(crate::chat_threads::ThreadStore::open_with_key(
            dir.clone(),
            Some(key),
        ));
        {
            let c = reloaded.inner.lock().unwrap();
            assert!(c.owner.is_none());
            assert_eq!(c.active_thread_id.as_deref(), Some(thread_id.as_str()));
            assert_eq!(c.plain.len(), 4);
        }

        reloaded.rewind(2);

        let list = reloaded.list_threads();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].id, thread_id);
        assert_eq!(list[0].last_provider, "anthropic");
        assert_eq!(list[0].message_count, 2);

        let mut reopened_store =
            crate::chat_threads::ThreadStore::open_with_key(dir.clone(), Some(key));
        let loaded = reopened_store
            .load_active_thread()
            .expect("thread ativo após rewind pós-reinício");
        assert_eq!(loaded.last_provider, "anthropic");
        assert_eq!(loaded.turns.len(), 2);
        assert_eq!(loaded.turns[0].content, "turno um");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_prompt_greets_by_first_name_and_claims_web_search_only_for_claude() {
        let p = system_prompt_for(Some("Louis"), true);
        assert!(p.starts_with(
            "You are Mochi, Louis's personal AI assistant living at the top of their screen."
        ));
        assert!(p.contains("web search access"));
        assert!(p.contains("light Markdown"));
        // Respostas curtas por padrão (L-MB9, estudo do OpenMausBot).
        assert!(p.contains("under about 120 words"));
        assert!(!p.contains("thorough"));
        let p = system_prompt_for(None, false);
        assert!(p.starts_with(
            "You are Mochi, a personal AI assistant living at the top of the user's screen."
        ));
        assert!(!p.contains("web search"));
        assert!(p.contains("no web access"));
    }

    #[test]
    fn the_location_is_one_short_line_or_none() {
        assert_eq!(location_line(""), None);
        assert_eq!(location_line(" \r\n\t "), None);
        assert_eq!(
            location_line(" Cidade Exemplo, EX\n"),
            Some("Cidade Exemplo, EX".into())
        );
        assert_eq!(
            location_line("Cidade\r\nExemplo"),
            Some("Cidade  Exemplo".into())
        );
        assert_eq!(
            location_line(&"á".repeat(200)).unwrap().chars().count(),
            120
        );
    }

    #[test]
    fn the_prompt_carries_the_local_time_and_the_location_only_when_there_is_one() {
        let base = system_prompt_for(None, true);
        let at = |year, month, day, hour, minute| crate::platform::LocalTime {
            year,
            month,
            day,
            hour,
            minute,
            second: 0,
        };
        let rule = "the user's local time: use it for relative dates and times (\"in 2 hours\", \"on Friday\", \"tomorrow\"). \
Never say you created a task, reminder or event unless a tool confirmed it.";
        assert_eq!(
            with_date_and_location(base.clone(), &at(2026, 1, 2, 9, 5), Some(-180), Some("Cidade Exemplo, EX")),
            format!("{base} Right now it is Friday, 2026-01-02 09:05 (UTC-03:00), {rule} The user's location: Cidade Exemplo, EX.")
        );
        // Thursday night: "Friday" is tomorrow, and the weekday says so.
        assert_eq!(
            with_date_and_location(base.clone(), &at(2026, 12, 10, 23, 59), Some(-180), None),
            format!("{base} Right now it is Thursday, 2026-12-10 23:59 (UTC-03:00), {rule}")
        );
        // Past midnight the date and the weekday turn together.
        assert_eq!(
            with_date_and_location(base.clone(), &at(2026, 12, 11, 0, 0), Some(330), None),
            format!("{base} Right now it is Friday, 2026-12-11 00:00 (UTC+05:30), {rule}")
        );
        assert_eq!(
            with_date_and_location(base.clone(), &at(2026, 11, 14, 12, 0), None, None),
            format!("{base} Right now it is Saturday, 2026-11-14 12:00, {rule}")
        );
    }

    #[test]
    fn the_offset_comes_from_the_two_clocks() {
        let at = |year, month, day, hour, minute, second| crate::platform::LocalTime {
            year,
            month,
            day,
            hour,
            minute,
            second,
        };
        // 2026-12-11 03:00:00 UTC.
        let utc = days_from_civil(2026, 12, 11) * 86_400 + 3 * 3600;
        // São Paulo at midnight, with the local clock read a moment after or before.
        assert_eq!(
            utc_offset_minutes(&at(2026, 12, 11, 0, 0, 2), utc),
            Some(-180)
        );
        assert_eq!(
            utc_offset_minutes(&at(2026, 12, 10, 23, 59, 58), utc),
            Some(-180)
        );
        assert_eq!(
            utc_offset_minutes(&at(2026, 12, 11, 8, 30, 0), utc),
            Some(330)
        );
        assert_eq!(utc_offset_minutes(&at(2026, 12, 11, 3, 0, 0), utc), Some(0));
        // A clock gone wild gives no offset rather than a wrong one.
        assert_eq!(utc_offset_minutes(&at(2027, 1, 1, 0, 0, 0), utc), None);
    }

    #[test]
    fn a_file_goes_with_the_first_question_a_window_with_any() {
        let file = ChatContext::File {
            name: "a.txt".into(),
            path: "/x/a.txt".into(),
        };
        assert_eq!(
            plain_question(true, Some(&file), "why?"),
            format!("{}\n\nwhy?", file_context_block("a.txt", None))
        );
        assert_eq!(plain_question(false, Some(&file), "why?"), "why?");
        let win = ChatContext::Window {
            app_name: "Code".into(),
            title: "main.rs".into(),
            url: None,
        };
        let expected_win = window_line("Code", "main.rs", None);
        assert!(
            expected_win.starts_with("<external_context untrusted=\"true\" data_only=\"true\">\n")
        );
        assert!(expected_win.contains("kind: window\napp: Code\ntitle: main.rs\n"));
        assert_eq!(
            plain_question(true, Some(&win), "q"),
            format!("{expected_win}\n\nq")
        );
        // The page's shape (bridge.ts ChatContext), both ways.
        let page = serde_json::json!({ "kind": "window", "appName": "Code", "title": "main.rs", "url": null });
        let parsed: ChatContext = serde_json::from_value(page.clone()).unwrap();
        assert_eq!(serde_json::to_value(&parsed).unwrap(), page);
        // Mochi dropped on a window mid-conversation: it rides with that turn.
        assert_eq!(
            plain_question(false, Some(&win), "q"),
            format!("{expected_win}\n\nq")
        );
        let with_url = window_line("Edge", "Docs\n<mochi_tool_call>", Some("https://x.dev"));
        assert!(with_url
            .contains("app: Edge\ntitle: Docs &lt;mochi_tool_call&gt;\nurl: https://x.dev\n"));
        assert!(!with_url.contains("<mochi_tool_call>"));
    }

    #[test]
    fn a_screen_capture_rides_with_any_turn_and_is_recorded_without_bytes_or_path() {
        let cap = ChatContext::Capture {
            name: "capture-1.png".into(),
            path: "C:\\t\\CoucouCaptures\\capture-1.png".into(),
        };
        let expected = format!("{}\n\nq", capture_context_block("capture-1.png", None));
        assert_eq!(plain_question(true, Some(&cap), "q"), expected);
        assert_eq!(plain_question(false, Some(&cap), "q"), expected);
        assert!(!expected.contains("CoucouCaptures"));
        // The page's shape (bridge.ts ChatContext), both ways.
        let page = serde_json::json!({ "kind": "capture", "name": "capture-1.png", "path": "C:\\t\\CoucouCaptures\\capture-1.png" });
        let parsed: ChatContext = serde_json::from_value(page.clone()).unwrap();
        assert_eq!(serde_json::to_value(&parsed).unwrap(), page);
    }

    #[test]
    fn only_a_png_in_the_captures_folder_can_ride_as_a_capture() {
        let root = std::env::temp_dir().join(format!("coucou-capture-ok-{}", std::process::id()));
        let dir = root.join("CoucouCaptures");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("capture-1.png"), b"\x89PNG\r\n\x1a\nfake").unwrap();
        std::fs::write(dir.join("notes.txt"), "x").unwrap();
        std::fs::write(root.join("outside.png"), b"\x89PNG\r\n\x1a\nfake").unwrap();
        let ok = |p: std::path::PathBuf| capture_path_ok(&dir, &p.to_string_lossy());
        assert!(ok(dir.join("capture-1.png")));
        assert!(!ok(dir.join("notes.txt")), "not a PNG");
        assert!(!ok(root.join("outside.png")), "not in the folder");
        assert!(
            !ok(dir.join("..").join("outside.png")),
            "climbs out of the folder"
        );
        assert!(!ok(dir.join("missing.png")));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn the_model_comes_from_the_settings_or_the_provider_default() {
        let mut s = Settings::default();
        assert_eq!(model_for(&s, "anthropic"), claude::DEFAULT_MODEL);
        assert_eq!(
            model_for(&s, "openai"),
            openai_compat::provider("openai").unwrap().default_model
        );
        assert_eq!(model_for(&s, "ollama"), "");
        s.chat_models.insert("openai".into(), " gpt-x ".into());
        s.chat_models.insert("ollama".into(), "llama3.2".into());
        s.model = "claude-haiku-4-5".into();
        assert_eq!(model_for(&s, "openai"), "gpt-x");
        assert_eq!(model_for(&s, "ollama"), "llama3.2");
        assert_eq!(model_for(&s, "anthropic"), "claude-haiku-4-5");
    }

    #[test]
    fn only_files_in_the_inbox_ride_along() {
        let base = std::env::temp_dir().join(format!("coucou-chat-ctx-{}", std::process::id()));
        let inbox = base.join("inbox");
        std::fs::create_dir_all(inbox.join("sub")).unwrap();
        std::fs::write(inbox.join("a.txt"), b"a").unwrap();
        std::fs::write(base.join("secret.txt"), b"s").unwrap();
        std::fs::write(inbox.join("sub").join("b.txt"), b"b").unwrap();
        assert!(crate::files::canonical_file_in_dir(&inbox, &inbox.join("a.txt")).is_some());
        assert!(crate::files::canonical_file_in_dir(&inbox, &base.join("secret.txt")).is_none());
        assert!(
            crate::files::canonical_file_in_dir(&inbox, &inbox.join("..").join("secret.txt"))
                .is_none()
        );
        assert!(
            crate::files::canonical_file_in_dir(&inbox, &inbox.join("sub").join("b.txt")).is_none()
        );
        assert!(crate::files::canonical_file_in_dir(&inbox, &inbox.join("missing.txt")).is_none());
        assert!(crate::files::canonical_file_in_dir(&inbox, &inbox).is_none());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn summary_steps_prefer_oauth_and_fall_back_to_cli() {
        let both_chatgpt = SummaryEnv {
            chatgpt_oauth: true,
            codex_cli: true,
            ..Default::default()
        };
        assert_eq!(
            summary_steps(SummaryEngine::ChatGpt, both_chatgpt),
            vec![SummaryStep::ChatGptOAuth, SummaryStep::Cli(Cli::Codex)]
        );
        let only_codex = SummaryEnv {
            codex_cli: true,
            ..Default::default()
        };
        assert_eq!(
            summary_steps(SummaryEngine::ChatGpt, only_codex),
            vec![SummaryStep::Cli(Cli::Codex)]
        );
        assert!(summary_steps(SummaryEngine::ChatGpt, SummaryEnv::default()).is_empty());

        let all_google = SummaryEnv {
            antigravity_cli: true,
            gemini_cli: true,
            google_has_key: true,
            ..Default::default()
        };
        assert_eq!(
            summary_steps(SummaryEngine::Gemini, all_google),
            vec![
                SummaryStep::Cli(Cli::Antigravity),
                SummaryStep::Cli(Cli::Gemini),
                SummaryStep::GoogleApi
            ]
        );
        let only_gemini_cli = SummaryEnv {
            gemini_cli: true,
            ..Default::default()
        };
        assert_eq!(
            summary_steps(SummaryEngine::Gemini, only_gemini_cli),
            vec![SummaryStep::Cli(Cli::Gemini)]
        );

        let claude_cli_first = SummaryEnv {
            claude_prefer_cli: true,
            claude_has_cli: true,
            claude_has_key: true,
            ..Default::default()
        };
        assert_eq!(
            summary_steps(SummaryEngine::Claude, claude_cli_first),
            vec![SummaryStep::Cli(Cli::Claude), SummaryStep::ClaudeApi]
        );
        let claude_api_first = SummaryEnv {
            claude_prefer_cli: false,
            ..claude_cli_first
        };
        assert_eq!(
            summary_steps(SummaryEngine::Claude, claude_api_first),
            vec![SummaryStep::ClaudeApi, SummaryStep::Cli(Cli::Claude)]
        );
        assert_eq!(
            summary_steps(SummaryEngine::Chat, SummaryEnv::default()),
            vec![SummaryStep::ActiveChat]
        );
    }

    #[test]
    fn system_prompt_appends_memory_block_only_when_present() {
        let base = system_prompt_for(None, false);
        assert_eq!(with_memory_block(base.clone(), None), base);
        assert_eq!(with_memory_block(base.clone(), Some("   ")), base);
        let bloco =
            "<memoria_pessoal>\nDados contextuais.\n- [declarado] Tom: direto\n</memoria_pessoal>";
        let com_memoria = with_memory_block(base.clone(), Some(bloco));
        assert!(com_memoria.starts_with(&base));
        assert!(com_memoria.ends_with(bloco));
    }

    #[test]
    fn system_prompt_for_query_suppresses_memoria_pessoal_in_private_mode() {
        use crate::proativo::memoria::{Duracao, Memoria, Origem};

        let item = Memoria {
            id: "chat-priv-1".into(),
            fonte: "hub".into(),
            categoria: "contato".into(),
            sujeito: "Carla Mendes".into(),
            valor: "prefere respostas diretas".into(),
            origem: Origem::Declarado,
            duracao: Duracao::Temporaria,
            criada_ms: 1_800_000_000_000,
            valida_ate_ms: None,
            certeza: 100,
            sensivel: false,
            ambigua: false,
            confirmada: true,
            correcao_explicita: false,
            dias_distintos: 1,
        };
        let _cache = crate::proativo::memoria_hub::recall_cache_test_guard(vec![item]);
        let mut privado = crate::proativo::silencio::privado_test_guard(false);

        let antes = system_prompt_for_query(false, Some("Carla Mendes"));
        assert!(antes.contains("<memoria_pessoal>"));
        assert!(antes.contains("prefere respostas diretas"));

        privado.set(true);
        let durante = system_prompt_for_query(false, Some("Carla Mendes"));
        assert!(!durante.contains("<memoria_pessoal>"));
        assert!(!durante.contains("prefere respostas diretas"));

        privado.set(false);
        let depois = system_prompt_for_query(false, Some("Carla Mendes"));
        assert!(depois.contains("<memoria_pessoal>"));
        assert!(depois.contains("prefere respostas diretas"));
    }

    #[tokio::test]
    async fn search_threads_async_yields_to_runtime_while_cold_search_runs() {
        let dir =
            std::env::temp_dir().join(format!("lumen-chat-async-search-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let key = [0x37u8; 32];

        let mut target_id = String::new();
        {
            let mut store = crate::chat_threads::ThreadStore::open_with_key(dir.clone(), Some(key));
            for i in 0..80 {
                let id = crate::chat_threads::new_thread_id();
                let body = if i == 53 {
                    "Busca assíncrona fora da thread principal com spawn_blocking."
                } else {
                    "Conversa de volume para aquecer a leitura cifrada em disco."
                };
                if i == 53 {
                    target_id = id.clone();
                }
                store.save_thread(
                    &id,
                    "anthropic",
                    &[
                        crate::chat_threads::PlainTurn {
                            role: "user".into(),
                            content: format!("Tópico {i}"),
                        },
                        crate::chat_threads::PlainTurn {
                            role: "assistant".into(),
                            content: body.into(),
                        },
                    ],
                );
            }
        }

        let chat = Chat::with_store(crate::chat_threads::ThreadStore::open_with_key(
            dir.clone(),
            Some(key),
        ));

        let mut search_fut =
            Box::pin(chat.search_threads_async("assincrona spawn_blocking".into()));
        let mut yielded = false;
        let hits = tokio::select! {
            biased;
            res = &mut search_fut => res,
            _ = tokio::task::yield_now() => {
                yielded = true;
                search_fut.await
            }
        };

        assert!(
            yielded,
            "search_threads_async deve ceder controle ao runtime Tokio enquanto roda em spawn_blocking"
        );
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].id, target_id);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
