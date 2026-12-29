// Everything the Coucou window shows and edits about dictation: the history,
// the numbers, the dictionary, the snippets, the styles and the preferences.
// Small JSON files in the app's folder (%LOCALAPPDATA%\Coucou\Flow or
// ~/.local/share/coucou/Flow), on this computer only. Port of FlowStore.swift.

use std::collections::{BTreeMap, HashSet};
use std::path::PathBuf;

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

use super::logic::FlowKey;
use super::text::{self, new_id, Day, Replacement, Snippet};

/// One dictation, kept for the history.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Entry {
    pub id: String,
    /// Milliseconds since 1970.
    pub date: u64,
    pub text: String,
    /// The app it was pasted in ("Slack"), when known.
    #[serde(default)]
    pub app: Option<String>,
    pub words: u64,
    /// How long you spoke.
    pub seconds: f64,
    /// Whether a DPAPI-sealed audio clip exists in `Flow/audio/<id>.bin`.
    #[serde(default, rename = "hasAudio", alias = "has_audio")]
    pub has_audio: bool,
}

/// The numbers of one day. Kept even when the history is emptied.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct DayStats {
    pub words: u64,
    pub seconds: f64,
    pub dictations: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Stats {
    /// "2026-10-14" → that day's numbers.
    pub days: BTreeMap<String, DayStats>,
    /// App name → words dictated in it.
    pub apps: BTreeMap<String, u64>,
}

/// How the words are written in an app, when the clean-up is on.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub enum Style {
    /// Only the dictionary, replacements and snippets: code, terminals, AI chats.
    Verbatim,
    /// Without the "um" and the repeats, punctuation fixed, the tone kept.
    #[default]
    Natural,
    /// Full sentences, for mails.
    Polished,
    /// A custom dictation mode referenced by its `DictationMode.id` (`"mode:<id>"`).
    Custom(String),
}

impl Style {
    pub fn as_str(&self) -> std::borrow::Cow<'_, str> {
        match self {
            Style::Verbatim => std::borrow::Cow::Borrowed("verbatim"),
            Style::Natural => std::borrow::Cow::Borrowed("natural"),
            Style::Polished => std::borrow::Cow::Borrowed("polished"),
            Style::Custom(id) => std::borrow::Cow::Owned(format!("mode:{id}")),
        }
    }

    pub fn parse_str(raw: &str) -> Option<Self> {
        let trimmed = raw.trim();
        match trimmed.to_ascii_lowercase().as_str() {
            "verbatim" => Some(Style::Verbatim),
            "natural" => Some(Style::Natural),
            "polished" => Some(Style::Polished),
            _ => trimmed
                .strip_prefix("mode:")
                .map(str::trim)
                .filter(|id| !id.is_empty())
                .map(|id| Style::Custom(id.to_string())),
        }
    }

    pub fn custom_id(&self) -> Option<&str> {
        match self {
            Style::Custom(id) => Some(id.as_str()),
            _ => None,
        }
    }
}

impl Serialize for Style {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.as_str())
    }
}

impl<'de> Deserialize<'de> for Style {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let raw = String::deserialize(deserializer)?;
        Style::parse_str(&raw)
            .ok_or_else(|| serde::de::Error::custom(format!("invalid style: {raw}")))
    }
}

/// A user-defined dictation mode with custom rewrite prompt, optional translation target,
/// and optional global shortcut.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DictationMode {
    pub id: String,
    pub name: String,
    pub prompt: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub translate_to: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shortcut: Option<String>,
}

/// An app with its own style. `id` is the program's name in lower case
/// ("outlook", "slack", "windowsterminal"), what the foreground window tells.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AppStyle {
    pub id: String,
    pub name: String,
    pub style: Style,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "kebab-case")]
pub enum Edge {
    #[default]
    Bottom,
    BottomLeft,
    BottomRight,
    Left,
    Right,
    Top,
    /// Never shown; the dictation key still works.
    Hidden,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum SummaryEngine {
    #[default]
    Claude,
    #[serde(alias = "openai", alias = "codex")]
    ChatGpt,
    #[serde(alias = "google", alias = "antigravity")]
    Gemini,
    Chat,
    Off,
}

/// Optional visual companion for Windows dictation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PillMascot {
    Caninde,
    Azul,
    Vermelha,
    DeLear,
    Maracana,
    #[default]
    #[serde(other)]
    None,
}

/// The preferences of dictation and of the window.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Prefs {
    /// Hold a key to dictate anywhere. Off until the user turns it on.
    pub enabled: bool,
    pub key: FlowKey,
    /// The keys of a shortcut of the user's own, when `key` is `Custom`: their
    /// KeyboardEvent.code names ("AltLeft", "ShiftLeft", "KeyF").
    pub key_combo: Vec<String>,
    pub edge: Edge,
    /// Where along its edge the pill sits after a drag: 0 = start (left/top), 1 = end, 0.5 = middle.
    pub pill_offset: f64,
    /// Hide the pill while nothing is dictated: it shows only for a dictation, a call being recorded or a message.
    pub hide_pill: bool,
    /// The microphone by name; empty is the system's default.
    pub mic: String,
    /// Days the history is kept: 0 = not kept, -1 = forever.
    pub keep_days: i64,
    /// Keep bounded DPAPI-sealed audio clips for recent dictations (replay and re-transcribe).
    pub keep_audio: bool,
    /// Clean the words with Claude before pasting them (needs the Claude key).
    pub cleanup: bool,
    /// Who cleans the words when `cleanup` is on (the notetaker's engines; Claude by default).
    pub cleanup_engine: SummaryEngine,
    /// The style of the apps that have none of their own.
    pub default_style: Style,
    pub summary_engine: SummaryEngine,
    /// Open the Coucou window when Coucou is opened (not when it starts with the computer).
    pub open_at_launch: bool,
    /// « OK Coucou »: listen for it and answer with Claude (needs the Claude key).
    pub voice: bool,
    /// The other apps' sound is muted while Coucou listens to you (Windows).
    pub mute_others: bool,
    /// How Coucou answers out loud: "system", "elevenlabs" or "off".
    pub voice_output: String,
    /// The ElevenLabs voice: "female" or "male".
    pub voice_gender: String,
    /// J14: o que se diz depois de « OK Coucou » segue o mesmo caminho do chat digitado (mesmas
    /// ferramentas e permissões). Desligado por padrão: o cérebro de voz antigo segue valendo.
    pub voice_via_chat: bool,
    /// One short press of the key starts hands-free dictation, instead of two.
    pub one_tap_hands_free: bool,
    /// Desktop dictation: "whisper" or "arara_pt_br" (local PT-BR profile).
    pub speech_model: String,
    pub live_preview: bool,
    /// Melhorar gravações baixas: eleva só a voz baixa do ditado (prévia e transcrição final). Desligado por padrão.
    pub boost_quiet: bool,
    pub pill_mascot: PillMascot,
    /// The pill's command buttons (mochi/buttons.rs), by id, in order. `None` shows them all; an empty list, none.
    pub command_buttons: Option<Vec<String>>,
    /// The key that cancels a dictation (KeyboardEvent.code). Esc in profiles that never chose.
    pub cancel_key: String,
    /// After pasting, the dictated text stays on the clipboard instead of the previous one coming back.
    pub keep_dictated_copied: bool,
    /// Automatic selection-aware Command Mode: when text is selected in the foreground app,
    /// speaking an edit command transforms and replaces the selection in place.
    pub command_mode: bool,
    /// Global toggle for system-wide keyboard snippet auto-expansion.
    pub auto_expand_snippets: bool,
    /// App process IDs or names where keyboard snippet auto-expansion is paused.
    pub excluded_expansion_apps: Vec<String>,
}

/// Returns `true` when the foreground app matches any entry in `excluded` (case-insensitive,
/// ignoring optional `.exe` suffix).
pub fn is_app_excluded_for_expansion(
    app_id: Option<&str>,
    app_name: Option<&str>,
    excluded: &[String],
) -> bool {
    if excluded.is_empty() {
        return false;
    }
    let norm = |s: &str| {
        let t = s.trim().to_ascii_lowercase();
        t.strip_suffix(".exe").unwrap_or(&t).to_string()
    };
    let id_norm = app_id.map(norm);
    let name_norm = app_name.map(norm);
    excluded.iter().any(|entry| {
        let e = norm(entry);
        if e.is_empty() {
            return false;
        }
        id_norm.as_deref() == Some(e.as_str()) || name_norm.as_deref() == Some(e.as_str())
    })
}

impl Default for Prefs {
    fn default() -> Self {
        Self {
            enabled: false,
            key: FlowKey::default(),
            key_combo: Vec::new(),
            edge: Edge::Bottom,
            pill_offset: 0.5,
            hide_pill: false,
            mic: String::new(),
            keep_days: 30,
            keep_audio: true,
            cleanup: false,
            cleanup_engine: SummaryEngine::Claude,
            default_style: Style::Natural,
            summary_engine: SummaryEngine::Claude,
            open_at_launch: true,
            voice: false,
            mute_others: true,
            voice_output: "system".into(),
            voice_gender: "female".into(),
            voice_via_chat: false,
            one_tap_hands_free: false,
            speech_model: "whisper".into(),
            live_preview: false,
            boost_quiet: false,
            pill_mascot: PillMascot::None,
            command_buttons: None,
            cancel_key: super::logic::DEFAULT_CANCEL_KEY.into(),
            keep_dictated_copied: false,
            command_mode: true,
            auto_expand_snippets: true,
            excluded_expansion_apps: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Words {
    pub words: Vec<String>,
    pub replacements: Vec<Replacement>,
}

/// Apps that get a style from the start: mails polished, chats natural, code
/// and AI chats as said.
pub fn default_app_styles() -> Vec<AppStyle> {
    let s = |id: &str, name: &str, style| AppStyle {
        id: id.into(),
        name: name.into(),
        style,
    };
    vec![
        s("outlook", "Outlook", Style::Polished),
        s("olk", "Outlook (new)", Style::Polished),
        s("thunderbird", "Thunderbird", Style::Polished),
        s("slack", "Slack", Style::Natural),
        s("discord", "Discord", Style::Natural),
        s("whatsapp", "WhatsApp", Style::Natural),
        s("telegram", "Telegram", Style::Natural),
        s("teams", "Microsoft Teams", Style::Natural),
        s("claude", "Claude", Style::Verbatim),
        s("windowsterminal", "Windows Terminal", Style::Verbatim),
        s("code", "Visual Studio Code", Style::Verbatim),
        s("cursor", "Cursor", Style::Verbatim),
        s("gnome-terminal-server", "Terminal", Style::Verbatim),
        s("konsole", "Konsole", Style::Verbatim),
        s("kitty", "kitty", Style::Verbatim),
    ]
}

pub struct Store {
    pub history: Vec<Entry>,
    pub stats: Stats,
    pub words: Words,
    pub snippets: Vec<Snippet>,
    pub app_styles: Vec<AppStyle>,
    pub modes: Vec<DictationMode>,
    pub prefs: Prefs,
    /// When the history is not kept, the last dictation still waits here
    /// (memory only) for "paste again".
    last_unkept: Option<String>,
    folder: PathBuf,
}

fn load<T: DeserializeOwned>(folder: &std::path::Path, name: &str) -> Option<T> {
    let text = std::fs::read_to_string(folder.join(name)).ok()?;
    serde_json::from_str(&text).ok()
}

/// What starts a sealed history file: the dictated text is work and client talk, so on Windows it
/// is kept sealed with the user's DPAPI key, never as plain text.
const SEALED: &[u8] = b"LUMEN-DPAPI-1\n";

/// Maximum number of DPAPI-sealed dictation audio clips retained in `Flow/audio/`.
pub const AUDIO_MAX_CLIPS: usize = 50;
/// Maximum total disk budget (in bytes) for `Flow/audio/`.
pub const AUDIO_MAX_BYTES: u64 = 50 * 1024 * 1024;

/// Converts 16 kHz mono float samples (`-1.0..=1.0`) to 16-bit signed little-endian PCM bytes.
pub fn samples_to_pcm16_le(samples: &[f32]) -> Vec<u8> {
    let mut out = Vec::with_capacity(samples.len().saturating_mul(2));
    for &s in samples {
        let v = (s.clamp(-1.0, 1.0) * 32767.0) as i16;
        out.extend_from_slice(&v.to_le_bytes());
    }
    out
}

/// Converts 16-bit signed little-endian PCM bytes back into normalized float samples.
pub fn pcm16_le_to_samples(pcm: &[u8]) -> Vec<f32> {
    pcm.as_chunks::<2>()
        .0
        .iter()
        .map(|&b| i16::from_le_bytes(b) as f32 / 32768.0)
        .collect()
}

fn is_safe_entry_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// The history, plain (older versions) or sealed. True when it was read as plain and can be sealed now.
fn load_history(folder: &std::path::Path) -> (Vec<Entry>, bool) {
    let Ok(bytes) = std::fs::read(folder.join("history.json")) else {
        return (Vec::new(), false);
    };
    match bytes.strip_prefix(SEALED) {
        Some(sealed) => {
            let list = crate::platform::unprotect_for_user(sealed)
                .and_then(|plain| serde_json::from_slice(&plain).ok());
            (list.unwrap_or_default(), false)
        }
        None => match serde_json::from_slice::<Vec<Entry>>(&bytes) {
            Ok(list) => (list, true),
            Err(_) => (Vec::new(), false),
        },
    }
}

/// The bytes of `history.json`: sealed when the system can, plain JSON otherwise.
fn history_bytes(history: &[Entry]) -> std::io::Result<Vec<u8>> {
    let json = serde_json::to_vec(history).map_err(std::io::Error::other)?;
    Ok(match crate::platform::protect_for_user(&json) {
        Some(sealed) => [SEALED, &sealed].concat(),
        None => json,
    })
}

pub fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn today() -> Day {
    let t = crate::platform::local_time();
    Day {
        year: t.year as i32,
        month: t.month,
        day: t.day,
    }
}

impl Store {
    pub fn folder() -> PathBuf {
        crate::settings::local_dir().join("Flow")
    }

    pub fn folder_path(&self) -> &std::path::Path {
        &self.folder
    }

    pub fn empty() -> Store {
        Store {
            history: Vec::new(),
            stats: Stats::default(),
            words: Words::default(),
            snippets: Vec::new(),
            app_styles: default_app_styles(),
            modes: Vec::new(),
            prefs: Prefs::default(),
            last_unkept: None,
            folder: Self::folder(),
        }
    }

    pub fn load() -> Store {
        Self::load_from(Self::folder())
    }

    pub fn load_from(folder: PathBuf) -> Store {
        let (history, migrate) = load_history(&folder);
        let mut prefs: Prefs = load(&folder, "prefs.json").unwrap_or_default();
        prefs.speech_model = crate::speech::DictationProfile::from_pref(&prefs.speech_model)
            .as_pref()
            .into();
        let mut store = Store {
            history,
            stats: load(&folder, "stats.json").unwrap_or_default(),
            words: load(&folder, "words.json").unwrap_or_default(),
            snippets: load(&folder, "snippets.json").unwrap_or_default(),
            app_styles: load(&folder, "styles.json").unwrap_or_else(default_app_styles),
            modes: load(&folder, "modes.json").unwrap_or_default(),
            prefs,
            last_unkept: None,
            folder,
        };
        let pruned = store.prune_quiet(now_ms());
        store.sweep_orphan_audio();
        // An older plain history is sealed on the first read (when sealing works here).
        if pruned || (migrate && crate::platform::protect_for_user(b"[]").is_some()) {
            store.save_history();
        }
        store
    }

    pub fn audio_dir(&self) -> PathBuf {
        self.folder.join("audio")
    }

    fn audio_path(&self, id: &str) -> Option<PathBuf> {
        if !is_safe_entry_id(id) {
            return None;
        }
        Some(self.audio_dir().join(format!("{id}.bin")))
    }

    /// Seals 16 kHz mono 16-bit PCM bytes with Windows DPAPI and writes `Flow/audio/<id>.bin`.
    /// Never writes plaintext audio; returns `false` if DPAPI sealing is unavailable or I/O fails.
    fn write_audio_blob(&self, id: &str, samples: &[f32]) -> bool {
        if samples.is_empty() {
            return false;
        }
        let Some(path) = self.audio_path(id) else {
            return false;
        };
        let pcm = samples_to_pcm16_le(samples);
        if pcm.is_empty() || (pcm.len() as u64) > AUDIO_MAX_BYTES {
            return false;
        }
        let Some(sealed) = crate::platform::protect_for_user(&pcm) else {
            return false;
        };
        let audio_dir = self.audio_dir();
        if let Err(err) = crate::platform::ensure_private_dir(&audio_dir) {
            crate::log::line(format!("flow: could not prepare audio folder: {err}"));
            return false;
        }
        let bytes = [SEALED, &sealed].concat();
        if (bytes.len() as u64) > AUDIO_MAX_BYTES {
            return false;
        }
        let tmp = audio_dir.join(format!("{id}.bin.tmp"));
        if let Err(err) = std::fs::write(&tmp, &bytes).and_then(|()| std::fs::rename(&tmp, &path)) {
            let _ = std::fs::remove_file(&tmp);
            crate::log::line(format!("flow: could not save sealed audio clip: {err}"));
            return false;
        }
        true
    }

    pub fn resolve_audio_path(&self, id: &str) -> Result<PathBuf, String> {
        self.audio_path(id)
            .ok_or_else(|| "Identificador de ditado inválido.".to_string())
    }

    /// Reads and unseals `Flow/audio/<id>.bin` as normalized 16 kHz mono float samples.
    #[cfg(test)]
    pub fn read_audio_samples(&self, id: &str) -> Result<Vec<f32>, String> {
        let path = self.resolve_audio_path(id)?;
        read_audio_samples_at(&path)
    }

    fn delete_audio_blob(&self, id: &str) {
        if let Some(path) = self.audio_path(id) {
            let _ = std::fs::remove_file(&path);
            let tmp = self.audio_dir().join(format!("{id}.bin.tmp"));
            let _ = std::fs::remove_file(tmp);
        }
    }

    /// Deletes a deleted entry's audio blob once the undo window closes, only if not restored.
    pub fn purge_audio(&self, id: &str) {
        if self.history.iter().any(|e| e.id == id) {
            return;
        }
        self.delete_audio_blob(id);
    }

    /// Removes all files under `Flow/audio/` and clears `has_audio` on all entries.
    fn clear_all_audio(&mut self) -> bool {
        let audio_dir = self.audio_dir();
        if let Ok(read_dir) = std::fs::read_dir(&audio_dir) {
            for item in read_dir.flatten() {
                let path = item.path();
                if path.is_file() {
                    let _ = std::fs::remove_file(path);
                } else if path.is_dir() {
                    let _ = std::fs::remove_dir_all(path);
                }
            }
        }
        let mut changed = false;
        for entry in &mut self.history {
            if entry.has_audio {
                entry.has_audio = false;
                changed = true;
            }
        }
        changed
    }

    /// Startup sweep: removes any orphan `.bin`/`.tmp` files in `Flow/audio/` not referenced in history.
    fn sweep_orphan_audio(&self) {
        let audio_dir = self.audio_dir();
        let Ok(read_dir) = std::fs::read_dir(&audio_dir) else {
            return;
        };
        let active: HashSet<&str> = self
            .history
            .iter()
            .filter(|e| e.has_audio)
            .map(|e| e.id.as_str())
            .collect();
        for item in read_dir.flatten() {
            let path = item.path();
            if !path.is_file() {
                continue;
            }
            let keep = path.extension().and_then(|e| e.to_str()) == Some("bin")
                && path
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .is_some_and(|stem| active.contains(stem));
            if !keep {
                let _ = std::fs::remove_file(path);
            }
        }
    }

    /// Enforces `AUDIO_MAX_CLIPS` and `AUDIO_MAX_BYTES` newest-first, evicting oldest audio blobs
    /// first and setting their `has_audio` to `false` while keeping text entries intact.
    fn enforce_audio_caps(&mut self) -> bool {
        if self.prefs.keep_days == 0 || !self.prefs.keep_audio {
            return self.clear_all_audio();
        }
        let audio_dir = self.audio_dir();
        let mut changed = false;
        let mut kept_clips: usize = 0;
        let mut kept_bytes: u64 = 0;
        for entry in &mut self.history {
            if !entry.has_audio {
                continue;
            }
            if !is_safe_entry_id(&entry.id) {
                entry.has_audio = false;
                changed = true;
                continue;
            }
            let path = audio_dir.join(format!("{}.bin", entry.id));
            let Some(file_len) = std::fs::metadata(&path).ok().map(|m| m.len()) else {
                entry.has_audio = false;
                changed = true;
                continue;
            };
            let exceeds_clips = kept_clips >= AUDIO_MAX_CLIPS;
            let exceeds_bytes = kept_bytes.saturating_add(file_len) > AUDIO_MAX_BYTES;
            if exceeds_clips || exceeds_bytes {
                let _ = std::fs::remove_file(&path);
                let _ = std::fs::remove_file(audio_dir.join(format!("{}.bin.tmp", entry.id)));
                entry.has_audio = false;
                changed = true;
            } else {
                kept_clips += 1;
                kept_bytes = kept_bytes.saturating_add(file_len);
            }
        }
        changed
    }

    fn write<T: Serialize>(&self, value: &T, name: &str) -> std::io::Result<()> {
        let text = serde_json::to_string_pretty(value).map_err(std::io::Error::other)?;
        self.write_bytes(text.as_bytes(), name)
    }

    fn write_bytes(&self, bytes: &[u8], name: &str) -> std::io::Result<()> {
        crate::platform::ensure_private_dir(&self.folder)?;
        let tmp = self.folder.join(format!("{name}.tmp"));
        std::fs::write(&tmp, bytes)?;
        std::fs::rename(&tmp, self.folder.join(name))
    }

    fn write_history(&self, history: &[Entry]) -> std::io::Result<()> {
        self.write_bytes(&history_bytes(history)?, "history.json")
    }

    fn save<T: Serialize>(&self, value: &T, name: &str) {
        if let Err(err) = self.write(value, name) {
            crate::log::line(format!("flow: could not save {name}: {err}"));
        }
    }

    pub fn save_prefs(&self) {
        self.save(&self.prefs, "prefs.json");
    }
    pub fn set_words(&mut self, words: Words) -> Result<(), String> {
        self.write(&words, "words.json")
            .map_err(|e| format!("Could not save dictionary: {e}"))?;
        self.words = words;
        Ok(())
    }
    pub fn set_snippets(&mut self, snippets: Vec<Snippet>) -> Result<(), String> {
        text::validate_snippets(&snippets)?;
        self.write(&snippets, "snippets.json")
            .map_err(|e| format!("Could not save snippets: {e}"))?;
        self.snippets = snippets;
        Ok(())
    }
    pub fn set_styles(&mut self, styles: Vec<AppStyle>) -> Result<(), String> {
        self.write(&styles, "styles.json")
            .map_err(|e| format!("Could not save app styles: {e}"))?;
        self.app_styles = styles;
        Ok(())
    }

    pub fn set_modes(&mut self, modes: Vec<DictationMode>) -> Result<(), String> {
        self.write(&modes, "modes.json")
            .map_err(|e| format!("Could not save dictation modes: {e}"))?;
        self.modes = modes;
        Ok(())
    }

    pub fn upsert_mode(&mut self, mut mode: DictationMode) -> Result<DictationMode, String> {
        mode.name = mode.name.trim().to_string();
        mode.prompt = mode.prompt.trim().to_string();
        mode.translate_to = mode
            .translate_to
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        mode.shortcut = mode
            .shortcut
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        if mode.name.is_empty() {
            return Err("Informe um nome para o modo de ditado.".into());
        }
        if mode.prompt.is_empty() && mode.translate_to.is_none() {
            return Err("Informe instruções ou um idioma de tradução para o modo.".into());
        }
        if mode.id.trim().is_empty() {
            mode.id = new_id();
        }
        let mut next = self.modes.clone();
        if let Some(existing) = next.iter_mut().find(|m| m.id == mode.id) {
            *existing = mode.clone();
        } else {
            next.push(mode.clone());
        }
        self.set_modes(next)?;
        Ok(mode)
    }

    pub fn delete_mode(&mut self, id: &str) -> Result<(), String> {
        let next: Vec<DictationMode> = self.modes.iter().filter(|m| m.id != id).cloned().collect();
        self.set_modes(next)?;
        // Clear dangling references in app_styles and default_style.
        let mut styles_changed = false;
        let mut next_styles = self.app_styles.clone();
        for s in &mut next_styles {
            if s.style.custom_id() == Some(id) {
                s.style = Style::Natural;
                styles_changed = true;
            }
        }
        if styles_changed {
            let _ = self.set_styles(next_styles);
        }
        if self.prefs.default_style.custom_id() == Some(id) {
            self.prefs.default_style = Style::Natural;
            self.save_prefs();
        }
        Ok(())
    }

    pub fn mode_by_id(&self, id: &str) -> Option<DictationMode> {
        self.modes.iter().find(|m| m.id == id).cloned()
    }

    pub fn mode_for_style(&self, style: &Style) -> Option<DictationMode> {
        style.custom_id().and_then(|id| self.mode_by_id(id))
    }

    /// Resets `prefs.default_style` to `Style::Natural` if it references a missing custom mode.
    pub fn sanitize_default_style(&self, prefs: &mut Prefs) {
        if let Some(mode_id) = prefs.default_style.custom_id() {
            if self.mode_by_id(mode_id).is_none() {
                prefs.default_style = Style::Natural;
            }
        }
    }

    fn save_history(&self) {
        if let Err(err) = self.write_history(&self.history) {
            crate::log::line(format!("flow: could not save history.json: {err}"));
        }
    }
    fn save_stats(&self) {
        self.save(&self.stats, "stats.json");
    }

    /// The words with the replacements and the dictionary's spelling, snippets set aside.
    pub fn prepare(&self, raw: &str) -> text::Prepared {
        text::prepare(
            raw,
            &self.words.words,
            &self.words.replacements,
            &self.snippets,
        )
    }

    pub fn style_for(&self, app: Option<&str>) -> Style {
        app.and_then(|id| self.app_styles.iter().find(|s| s.id == id))
            .map(|s| s.style.clone())
            .unwrap_or_else(|| self.prefs.default_style.clone())
    }

    /// The last thing dictated, for "paste again".
    pub fn last_text(&self) -> Option<String> {
        self.history
            .first()
            .map(|e| e.text.clone())
            .or_else(|| self.last_unkept.clone())
    }

    #[cfg(test)]
    pub fn record(
        &mut self,
        text: &str,
        app: Option<&str>,
        seconds: f64,
        day: Day,
        now: u64,
    ) -> Option<Entry> {
        self.record_with_audio(text, app, seconds, day, now, None)
    }

    pub fn record_with_audio(
        &mut self,
        text: &str,
        app: Option<&str>,
        seconds: f64,
        day: Day,
        now: u64,
        audio_samples: Option<&[f32]>,
    ) -> Option<Entry> {
        let count = text::word_count(text) as u64;
        if count == 0 {
            return None;
        }
        let d = self.stats.days.entry(day.key()).or_default();
        d.words += count;
        d.seconds += seconds;
        d.dictations += 1;
        if let Some(app) = app.filter(|a| !a.is_empty()) {
            *self.stats.apps.entry(app.to_string()).or_default() += count;
        }
        self.save_stats();
        if self.prefs.keep_days == 0 {
            self.last_unkept = Some(text.to_string());
            return None;
        }
        let id = new_id();
        let has_audio = if self.prefs.keep_audio {
            audio_samples.is_some_and(|samples| self.write_audio_blob(&id, samples))
        } else {
            false
        };
        let entry = Entry {
            id,
            date: now,
            text: text.to_string(),
            app: app.map(String::from),
            words: count,
            seconds,
            has_audio,
        };
        self.history.insert(0, entry);
        // One write for the history, whatever the prune and audio-cap eviction did.
        self.prune_quiet(now);
        self.save_history();
        self.history.first().cloned()
    }

    /// Updates the text and word count of an existing history entry in place and persists.
    pub fn update_entry_text(&mut self, id: &str, new_text: &str) -> Result<Entry, String> {
        let mut next = self.history.clone();
        let Some(entry) = next.iter_mut().find(|e| e.id == id) else {
            return Err("Ditado não encontrado no histórico.".to_string());
        };
        entry.text = new_text.to_string();
        entry.words = text::word_count(new_text) as u64;
        let updated = entry.clone();
        self.set_history(next)?;
        Ok(updated)
    }

    fn set_history(&mut self, history: Vec<Entry>) -> Result<(), String> {
        self.write_history(&history)
            .map_err(|e| format!("Could not update dictation history: {e}"))?;
        self.history = history;
        Ok(())
    }

    /// Removes the entry from history while keeping its audio blob on disk for the short undo window.
    /// Call `purge_audio` when the undo banner closes (or let startup sweep remove orphans).
    pub fn delete(&mut self, id: &str) -> Result<(), String> {
        self.set_history(
            self.history
                .iter()
                .filter(|e| e.id != id)
                .cloned()
                .collect(),
        )
    }

    /// Re-inserts a previously deleted entry in descending timestamp order and re-seals history.json.
    pub fn restore_entry(&mut self, mut entry: Entry) -> Result<(), String> {
        if entry.has_audio {
            let exists = self.prefs.keep_days != 0
                && self.prefs.keep_audio
                && self.audio_path(&entry.id).is_some_and(|p| p.is_file());
            if !exists {
                entry.has_audio = false;
            }
        }
        let mut next = self.history.clone();
        if let Some(existing) = next.iter_mut().find(|e| e.id == entry.id) {
            *existing = entry;
        } else {
            let pos = next
                .iter()
                .position(|e| e.date < entry.date)
                .unwrap_or(next.len());
            next.insert(pos, entry);
        }
        self.set_history(next)?;
        if self.enforce_audio_caps() {
            self.save_history();
        }
        Ok(())
    }

    /// Empties the history and deletes all sealed audio blobs; the numbers stay.
    pub fn clear_history(&mut self) -> Result<(), String> {
        self.set_history(Vec::new())?;
        self.last_unkept = None;
        self.clear_all_audio();
        Ok(())
    }

    /// Empties the history, audio blobs, statistics, and local dictation telemetry.
    pub fn clear_everything(&mut self) -> Result<(), String> {
        self.clear_history()?;
        let stats = Stats::default();
        self.write(&stats, "stats.json")
            .map_err(|e| format!("History erased; could not erase statistics: {e}"))?;
        self.stats = stats;
        super::telemetry::clear(&self.folder).map_err(|e| {
            format!("History and statistics erased; could not erase telemetry: {e}")
        })?;
        Ok(())
    }

    pub fn prune(&mut self, now: u64) {
        if self.prune_quiet(now) {
            self.save_history();
        }
    }

    /// Drops what is past `keep_days` and enforces bounded audio ring-buffer caps;
    /// returns true when `self.history` changed (nothing is written).
    fn prune_quiet(&mut self, now: u64) -> bool {
        let before = self.history.len();
        if self.prefs.keep_days == 0 {
            self.history.clear();
            self.clear_all_audio();
            return before != 0;
        }
        let mut expired_ids = Vec::new();
        if self.prefs.keep_days > 0 {
            let limit = now.saturating_sub(self.prefs.keep_days as u64 * 86_400_000);
            self.history.retain(|e| {
                let keep = e.date >= limit;
                if !keep && e.has_audio {
                    expired_ids.push(e.id.clone());
                }
                keep
            });
        }
        for id in expired_ids {
            self.delete_audio_blob(&id);
        }
        let history_pruned = self.history.len() != before;
        let audio_evicted = self.enforce_audio_caps();
        history_pruned || audio_evicted
    }

    pub fn streak(&self, today: Day) -> u32 {
        let days: HashSet<String> = self
            .stats
            .days
            .iter()
            .filter(|(_, d)| d.words > 0)
            .map(|(k, _)| k.clone())
            .collect();
        text::streak(&days, today)
    }

    /// Words, seconds and dictations since `from` (None: everything).
    pub fn totals(&self, from: Option<Day>) -> (u64, f64, u64) {
        let from = from.map(Day::key);
        let mut out = (0, 0.0, 0);
        for (key, d) in &self.stats.days {
            if from.as_ref().is_none_or(|f| key >= f) {
                out.0 += d.words;
                out.1 += d.seconds;
                out.2 += d.dictations;
            }
        }
        out
    }
}

/// Reads and unseals an audio blob at `path`, returning raw 16 kHz mono 16-bit PCM bytes.
/// Runs lock-free so callers can drop the `flow.store` mutex before disk I/O and DPAPI decryption.
pub fn read_audio_pcm_at(path: &std::path::Path) -> Result<Vec<u8>, String> {
    let bytes =
        std::fs::read(path).map_err(|_| "Áudio não encontrado para este ditado.".to_string())?;
    let sealed = bytes
        .strip_prefix(SEALED)
        .ok_or_else(|| "Arquivo de áudio inválido ou corrompido.".to_string())?;
    crate::platform::unprotect_for_user(sealed)
        .ok_or_else(|| "Não foi possível abrir o áudio selado neste usuário.".to_string())
}

/// Reads and unseals an audio blob at `path` as normalized 16 kHz mono float samples.
pub fn read_audio_samples_at(path: &std::path::Path) -> Result<Vec<f32>, String> {
    let pcm = read_audio_pcm_at(path)?;
    if pcm.len() < 2 {
        return Err("Áudio vazio para este ditado.".to_string());
    }
    Ok(pcm16_le_to_samples(&pcm))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn boost_quiet_is_off_for_old_settings() {
        let old: Prefs = serde_json::from_str(r#"{"livePreview":true}"#).unwrap();
        assert!(!old.boost_quiet);
        let on: Prefs = serde_json::from_str(r#"{"boostQuiet":true}"#).unwrap();
        assert!(on.boost_quiet);
        assert_eq!(serde_json::to_value(on).unwrap()["boostQuiet"], true);
    }

    #[test]
    fn mascot_preference_round_trips_and_old_settings_default_to_none() {
        let old: Prefs = serde_json::from_str("{}").unwrap();
        assert_eq!(old.pill_mascot, PillMascot::None);
        let prefs: Prefs =
            serde_json::from_str(r#"{"pillMascot":"de_lear","livePreview":false}"#).unwrap();
        assert_eq!(prefs.pill_mascot, PillMascot::DeLear);
        assert_eq!(
            serde_json::to_value(prefs).unwrap()["pillMascot"],
            "de_lear"
        );
        let unknown: Prefs = serde_json::from_str(r#"{"pillMascot":"unknown"}"#).unwrap();
        assert_eq!(unknown.pill_mascot, PillMascot::None);
    }

    #[test]
    fn legacy_unknown_speech_model_falls_back_to_whisper_on_load() {
        let dir =
            std::env::temp_dir().join(format!("coucou-flow-{}-{}", std::process::id(), new_id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join("prefs.json"),
            r#"{"speechModel":"legacy_removed_engine"}"#,
        )
        .unwrap();
        let store = Store::load_from(dir.clone());
        assert_eq!(store.prefs.speech_model, "whisper");
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn temp_store() -> (Store, PathBuf) {
        let dir =
            std::env::temp_dir().join(format!("coucou-flow-{}-{}", std::process::id(), new_id()));
        (Store::load_from(dir.clone()), dir)
    }

    #[test]
    fn clear_everything_removes_dictation_telemetry_alongside_stats_and_history() {
        let (mut store, path) = temp_store();
        store
            .record("teste curto", Some("code"), 1.0, today(), now_ms())
            .unwrap();
        let ev = super::super::telemetry::AttemptEvent::new(
            crate::speech::DictationProfile::Whisper,
            true,
            Some("code"),
            super::super::telemetry::OutcomeStage::InsertedSent,
            None,
            super::super::telemetry::StageTimings::default(),
            false,
            false,
        );
        super::super::telemetry::record(&path, &ev).unwrap();
        assert!(super::super::telemetry::active_path(&path).exists());

        store.clear_everything().unwrap();
        assert!(store.history.is_empty());
        assert!(store.stats.days.is_empty());
        assert!(
            !super::super::telemetry::active_path(&path).exists(),
            "dictation-telemetry.jsonl must be removed by clear_everything"
        );
        let _ = std::fs::remove_dir_all(&path);
    }

    #[cfg(windows)]
    #[test]
    fn the_history_is_sealed_on_disk_and_read_back() {
        let (mut store, path) = temp_store();
        store
            .record(
                "segredo do cliente zeta",
                Some("app.exe"),
                1.0,
                today(),
                now_ms(),
            )
            .unwrap();
        let bytes = std::fs::read(path.join("history.json")).unwrap();
        assert!(bytes.starts_with(SEALED));
        assert!(
            !String::from_utf8_lossy(&bytes).contains("zeta"),
            "no plain text on disk"
        );
        let again = Store::load_from(path.clone());
        assert_eq!(again.history.len(), 1);
        assert_eq!(again.history[0].text, "segredo do cliente zeta");
        for name in ["history.json", "stats.json"] {
            std::fs::remove_file(path.join(name)).unwrap();
        }
        std::fs::remove_dir(path).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn an_older_plain_history_is_read_and_sealed_on_first_load() {
        let (mut store, path) = temp_store();
        let entry = store
            .record("texto antigo", None, 1.0, today(), now_ms())
            .unwrap();
        // The file as older versions wrote it: plain JSON.
        std::fs::write(
            path.join("history.json"),
            serde_json::to_vec(&vec![entry]).unwrap(),
        )
        .unwrap();
        let again = Store::load_from(path.clone());
        assert_eq!(again.history.len(), 1);
        assert_eq!(again.history[0].text, "texto antigo");
        assert!(
            std::fs::read(path.join("history.json"))
                .unwrap()
                .starts_with(SEALED),
            "migrated"
        );
        for name in ["history.json", "stats.json"] {
            std::fs::remove_file(path.join(name)).unwrap();
        }
        std::fs::remove_dir(path).unwrap();
    }

    #[test]
    fn a_dictation_writes_the_history_once_and_the_prune_does_not_add_a_second() {
        let (mut store, path) = temp_store();
        store.prefs.keep_days = 1;
        let now = now_ms();
        store.history.push(Entry {
            id: "old".into(),
            date: now - 5 * 86_400_000,
            text: "velho".into(),
            app: None,
            words: 1,
            seconds: 1.0,
            has_audio: false,
        });
        store
            .record("novo ditado", None, 1.0, today(), now)
            .unwrap();
        assert_eq!(store.history.len(), 1, "the old one went");
        assert_eq!(Store::load_from(path.clone()).history.len(), 1);
        for name in ["history.json", "stats.json"] {
            std::fs::remove_file(path.join(name)).unwrap();
        }
        std::fs::remove_dir(path).unwrap();
    }

    #[test]
    fn dictionary_edits_are_durable_and_failed_writes_keep_the_live_and_saved_words() {
        let (mut store, path) = temp_store();
        let words = Words {
            words: vec!["Coucou".into()],
            replacements: vec![Replacement {
                id: "one".into(),
                from: "cloud code".into(),
                to: "Claude Code".into(),
            }],
        };
        store.set_words(words.clone()).unwrap();
        assert_eq!(Store::load_from(path.clone()).words, words);
        let before = std::fs::read(path.join("words.json")).unwrap();
        std::fs::create_dir(path.join("words.json.tmp")).unwrap();
        assert!(store.set_words(Words::default()).is_err());
        assert_eq!(store.words, words);
        assert_eq!(std::fs::read(path.join("words.json")).unwrap(), before);
        assert_eq!(
            store.prepare("coucou cloud code").text,
            "Coucou Claude Code"
        );
        std::fs::remove_dir(path.join("words.json.tmp")).unwrap();
        store.set_words(Words::default()).unwrap();
        assert_eq!(Store::load_from(path.clone()).words, Words::default());
        std::fs::remove_file(path.join("words.json")).unwrap();
        std::fs::remove_dir(path).unwrap();
    }

    #[test]
    fn snippet_modes_survive_restart_legacy_files_load_and_a_bad_list_is_rejected_whole() {
        use super::text::SnippetMode;
        let (mut store, path) = temp_store();
        std::fs::create_dir_all(&path).unwrap();
        std::fs::write(
            path.join("snippets.json"),
            r#"[{"id":"old","trigger":"ma signature","text":"Louis"}]"#,
        )
        .unwrap();
        let legacy = Store::load_from(path.clone());
        assert_eq!(legacy.snippets[0].mode, SnippetMode::Inside);
        let good = vec![
            Snippet {
                id: "a".into(),
                trigger: "prompt revisão".into(),
                text: "Linha 1\n\nLinha ã ç".into(),
                mode: SnippetMode::Exact,
                keyword: None,
                auto_expand: false,
            },
            Snippet {
                id: "b".into(),
                trigger: "assinatura".into(),
                text: "Louis".into(),
                mode: SnippetMode::Inside,
                keyword: None,
                auto_expand: false,
            },
        ];
        store.set_snippets(good.clone()).unwrap();
        assert_eq!(Store::load_from(path.clone()).snippets, good);
        let bad = vec![
            good[1].clone(),
            good[0].clone(),
            Snippet {
                id: "c".into(),
                trigger: "Prompt, revisão!".into(),
                text: "x".into(),
                mode: SnippetMode::Exact,
                keyword: None,
                auto_expand: false,
            },
        ];
        let err = store.set_snippets(bad).unwrap_err();
        assert!(err.contains("Nada foi salvo"));
        assert_eq!(
            store.snippets, good,
            "os outros trechos continuam como estavam"
        );
        assert_eq!(Store::load_from(path.clone()).snippets, good);
        assert!(store
            .set_snippets(vec![Snippet {
                id: "d".into(),
                trigger: " ".into(),
                text: "x".into(),
                mode: SnippetMode::Inside,
                keyword: None,
                auto_expand: false,
            }])
            .is_err());
        assert_eq!(store.snippets, good);
        let p = store.prepare("Prompt revisão!");
        assert!(p.exact);
        assert_eq!(p.snippets.values().next().unwrap(), "Linha 1\n\nLinha ã ç");
        std::fs::remove_file(path.join("snippets.json")).unwrap();
        std::fs::remove_dir(path).unwrap();
    }

    #[test]
    fn snippet_edits_are_durable_and_failed_writes_keep_the_live_and_saved_snippets() {
        let (mut store, path) = temp_store();
        let snippets = vec![Snippet {
            id: "one".into(),
            trigger: "signature".into(),
            text: "Hello world".into(),
            mode: Default::default(),
            keyword: None,
            auto_expand: false,
        }];
        store.set_snippets(snippets.clone()).unwrap();
        assert_eq!(Store::load_from(path.clone()).snippets, snippets);
        let before = std::fs::read(path.join("snippets.json")).unwrap();
        std::fs::create_dir(path.join("snippets.json.tmp")).unwrap();
        assert!(store.set_snippets(vec![]).is_err());
        assert_eq!(store.snippets, snippets);
        assert_eq!(std::fs::read(path.join("snippets.json")).unwrap(), before);
        assert_eq!(
            store.prepare("signature").snippets.values().next().unwrap(),
            "Hello world"
        );
        std::fs::remove_dir(path.join("snippets.json.tmp")).unwrap();
        store.set_snippets(vec![]).unwrap();
        assert!(Store::load_from(path.clone()).snippets.is_empty());
        std::fs::remove_file(path.join("snippets.json")).unwrap();
        std::fs::remove_dir(path).unwrap();
    }

    #[test]
    fn style_edits_are_durable_and_failed_writes_keep_the_live_and_saved_styles() {
        let (mut store, path) = temp_store();
        let styles = vec![AppStyle {
            id: "mail".into(),
            name: "Mail".into(),
            style: Style::Polished,
        }];
        store.set_styles(styles.clone()).unwrap();
        assert_eq!(Store::load_from(path.clone()).app_styles, styles);
        let before = std::fs::read(path.join("styles.json")).unwrap();
        std::fs::create_dir(path.join("styles.json.tmp")).unwrap();
        assert!(store.set_styles(vec![]).is_err());
        assert_eq!(store.app_styles, styles);
        assert_eq!(std::fs::read(path.join("styles.json")).unwrap(), before);
        assert_eq!(store.style_for(Some("mail")), Style::Polished);
        std::fs::remove_dir(path.join("styles.json.tmp")).unwrap();
        store.set_styles(vec![]).unwrap();
        assert!(Store::load_from(path.clone()).app_styles.is_empty());
        std::fs::remove_file(path.join("styles.json")).unwrap();
        std::fs::remove_dir(path).unwrap();
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn locked_editor_files_reject_replacement_without_changing_live_values() {
        use std::os::windows::fs::OpenOptionsExt;
        let (mut store, path) = temp_store();
        store.set_words(Words::default()).unwrap();
        store.set_snippets(vec![]).unwrap();
        store.set_styles(vec![]).unwrap();
        let locks: Vec<_> = ["words", "snippets", "styles"]
            .iter()
            .map(|name| {
                std::fs::OpenOptions::new()
                    .read(true)
                    .share_mode(0)
                    .open(path.join(format!("{name}.json")))
                    .unwrap()
            })
            .collect();
        assert!(store
            .set_words(Words {
                words: vec!["unsaved".into()],
                replacements: vec![]
            })
            .is_err());
        assert!(store
            .set_snippets(vec![Snippet {
                id: "one".into(),
                trigger: "unsaved".into(),
                text: "unsaved".into(),
                mode: Default::default(),
                keyword: None,
                auto_expand: false,
            }])
            .is_err());
        assert!(store.set_styles(default_app_styles()).is_err());
        assert!(store.words.words.is_empty());
        assert!(store.snippets.is_empty());
        assert!(store.app_styles.is_empty());
        drop(locks);
        let again = Store::load_from(path.clone());
        assert!(again.words.words.is_empty());
        assert!(again.snippets.is_empty());
        assert!(again.app_styles.is_empty());
        for name in ["words", "snippets", "styles"] {
            std::fs::remove_file(path.join(format!("{name}.json"))).unwrap();
            std::fs::remove_file(path.join(format!("{name}.json.tmp"))).unwrap();
        }
        std::fs::remove_dir(path).unwrap();
    }

    #[test]
    fn failed_history_deletion_keeps_live_and_saved_entries_until_retry() {
        let (mut store, path) = temp_store();
        let entry = store
            .record("saved dictation", None, 1.0, today(), now_ms())
            .unwrap();
        let before = std::fs::read(path.join("history.json")).unwrap();
        std::fs::create_dir(path.join("history.json.tmp")).unwrap();
        assert!(store.delete(&entry.id).is_err());
        assert_eq!(store.history.len(), 1);
        assert_eq!(store.history[0].id, entry.id);
        assert_eq!(std::fs::read(path.join("history.json")).unwrap(), before);
        std::fs::remove_dir(path.join("history.json.tmp")).unwrap();
        store.delete(&entry.id).unwrap();
        assert!(store.history.is_empty());
        assert!(Store::load_from(path.clone()).history.is_empty());
        assert_eq!(store.totals(None).0, 2);
        for name in ["history.json", "stats.json"] {
            std::fs::remove_file(path.join(name)).unwrap();
        }
        std::fs::remove_dir(path).unwrap();
    }

    #[test]
    fn failed_history_clear_keeps_the_last_dictation_and_statistics() {
        let (mut store, path) = temp_store();
        store
            .record("saved dictation", None, 1.0, today(), now_ms())
            .unwrap();
        store.last_unkept = Some("memory dictation".into());
        std::fs::create_dir(path.join("history.json.tmp")).unwrap();
        assert!(store.clear_everything().is_err());
        assert_eq!(store.history.len(), 1);
        assert_eq!(store.last_unkept.as_deref(), Some("memory dictation"));
        assert_eq!(store.totals(None).0, 2);
        let again = Store::load_from(path.clone());
        assert_eq!(again.history.len(), 1);
        assert_eq!(again.totals(None).0, 2);
        std::fs::remove_dir(path.join("history.json.tmp")).unwrap();
        store.clear_history().unwrap();
        assert!(store.history.is_empty());
        assert!(store.last_unkept.is_none());
        assert_eq!(store.totals(None).0, 2);
        for name in ["history.json", "stats.json"] {
            std::fs::remove_file(path.join(name)).unwrap();
        }
        std::fs::remove_dir(path).unwrap();
    }

    #[test]
    fn a_failed_statistics_erase_keeps_live_and_saved_counts_and_can_be_retried() {
        let (mut store, path) = temp_store();
        store
            .record("saved dictation", None, 1.0, today(), now_ms())
            .unwrap();
        std::fs::create_dir(path.join("stats.json.tmp")).unwrap();
        assert!(store
            .clear_everything()
            .unwrap_err()
            .contains("History erased; could not erase statistics"));
        // History is already durably erased; the statistics remain until their write succeeds.
        assert!(store.history.is_empty());
        assert_eq!(store.totals(None).0, 2);
        let again = Store::load_from(path.clone());
        assert!(again.history.is_empty());
        assert_eq!(again.totals(None).0, 2);
        std::fs::remove_dir(path.join("stats.json.tmp")).unwrap();
        store.clear_everything().unwrap();
        assert_eq!(store.totals(None).0, 0);
        assert_eq!(Store::load_from(path.clone()).totals(None).0, 0);
        for name in ["history.json", "stats.json"] {
            std::fs::remove_file(path.join(name)).unwrap();
        }
        std::fs::remove_dir(path).unwrap();
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn locked_history_and_statistics_files_report_failed_replacements() {
        use std::os::windows::fs::OpenOptionsExt;
        let (mut store, path) = temp_store();
        let entry = store
            .record("saved dictation", None, 1.0, today(), now_ms())
            .unwrap();
        let history_lock = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(path.join("history.json"))
            .unwrap();
        assert!(store.delete(&entry.id).is_err());
        assert!(store.clear_everything().is_err());
        assert_eq!(store.history.len(), 1);
        assert_eq!(store.totals(None).0, 2);
        drop(history_lock);
        assert_eq!(Store::load_from(path.clone()).history.len(), 1);

        let stats_lock = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(path.join("stats.json"))
            .unwrap();
        assert!(store
            .clear_everything()
            .unwrap_err()
            .contains("History erased; could not erase statistics"));
        assert!(store.history.is_empty());
        assert_eq!(store.totals(None).0, 2);
        drop(stats_lock);
        assert_eq!(Store::load_from(path.clone()).totals(None).0, 2);
        store.clear_everything().unwrap();
        let again = Store::load_from(path.clone());
        assert!(again.history.is_empty());
        assert_eq!(again.totals(None).0, 0);
        for name in ["history.json", "stats.json"] {
            std::fs::remove_file(path.join(name)).unwrap();
        }
        std::fs::remove_dir(path).unwrap();
    }

    #[test]
    fn a_dictation_counts_and_is_kept_for_the_chosen_days() {
        let (mut s, dir) = temp_store();
        let day = Day {
            year: 2026,
            month: 10,
            day: 14,
        };
        let now = 1_800_000_000_000;
        s.record("bonjour à tous", Some("slack"), 2.0, day, now)
            .unwrap();
        s.record("?", None, 1.0, day, now);
        assert_eq!(s.history.len(), 1);
        assert_eq!(s.stats.days["2026-10-14"].words, 3);
        assert_eq!(s.stats.apps["slack"], 3);
        assert_eq!(s.streak(day), 1);
        assert_eq!(s.totals(None), (3, 2.0, 1));
        // Older than 30 days: gone from the history, still in the numbers.
        s.prune(now + 31 * 86_400_000);
        assert!(s.history.is_empty());
        assert_eq!(s.totals(Some(day)).0, 3);
        // Not kept: the last one still waits for "paste again".
        s.prefs.keep_days = 0;
        assert!(s.record("encore un mot", None, 1.0, day, now).is_none());
        assert_eq!(s.last_text().as_deref(), Some("encore un mot"));
        // Saved on disk and read back.
        let again = Store::load_from(dir.clone());
        assert_eq!(again.stats.days["2026-10-14"].dictations, 2);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn styles_follow_the_app_or_the_default() {
        let (mut s, dir) = temp_store();
        assert_eq!(s.style_for(Some("outlook")), Style::Polished);
        assert_eq!(s.style_for(Some("code")), Style::Verbatim);
        assert_eq!(s.style_for(Some("notepad")), Style::Natural);
        s.prefs.default_style = Style::Polished;
        assert_eq!(s.style_for(None), Style::Polished);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn edge_serialization_round_trips_all_positions() {
        for (edge, s) in [
            (Edge::Bottom, "\"bottom\""),
            (Edge::BottomLeft, "\"bottom-left\""),
            (Edge::BottomRight, "\"bottom-right\""),
            (Edge::Left, "\"left\""),
            (Edge::Right, "\"right\""),
            (Edge::Top, "\"top\""),
            (Edge::Hidden, "\"hidden\""),
        ] {
            assert_eq!(serde_json::to_string(&edge).unwrap(), s);
            assert_eq!(serde_json::from_str::<Edge>(s).unwrap(), edge);
        }
    }

    #[test]
    fn prefs_read_from_an_older_file_keep_their_defaults() {
        let p: Prefs = serde_json::from_str(r#"{"enabled":true,"key":"right_alt"}"#).unwrap();
        assert!(p.enabled);
        assert_eq!(p.key, FlowKey::RightAlt);
        assert_eq!(p.keep_days, 30);
        assert!(p.open_at_launch);
        assert_eq!(p.summary_engine, SummaryEngine::Claude);
        assert_eq!(p.cleanup_engine, SummaryEngine::Claude);
    }

    #[test]
    fn cleanup_engine_is_read_from_its_own_key() {
        let p: Prefs = serde_json::from_str(r#"{"cleanup":true,"cleanupEngine":"codex"}"#).unwrap();
        assert!(p.cleanup);
        assert_eq!(p.cleanup_engine, SummaryEngine::ChatGpt);
        assert_eq!(p.summary_engine, SummaryEngine::Claude);
    }

    #[test]
    fn summary_engine_round_trips_and_accepts_provider_aliases() {
        for (engine, wire) in [
            (SummaryEngine::Claude, "\"claude\""),
            (SummaryEngine::ChatGpt, "\"chatgpt\""),
            (SummaryEngine::Gemini, "\"gemini\""),
            (SummaryEngine::Chat, "\"chat\""),
            (SummaryEngine::Off, "\"off\""),
        ] {
            assert_eq!(serde_json::to_string(&engine).unwrap(), wire);
            assert_eq!(serde_json::from_str::<SummaryEngine>(wire).unwrap(), engine);
        }
        assert_eq!(
            serde_json::from_str::<SummaryEngine>("\"openai\"").unwrap(),
            SummaryEngine::ChatGpt
        );
        assert_eq!(
            serde_json::from_str::<SummaryEngine>("\"codex\"").unwrap(),
            SummaryEngine::ChatGpt
        );
        assert_eq!(
            serde_json::from_str::<SummaryEngine>("\"google\"").unwrap(),
            SummaryEngine::Gemini
        );
        assert_eq!(
            serde_json::from_str::<SummaryEngine>("\"antigravity\"").unwrap(),
            SummaryEngine::Gemini
        );
    }

    #[test]
    fn restore_entry_reinserts_in_timestamp_order_and_persists() {
        let dir =
            std::env::temp_dir().join(format!("lumen-flow-restore-entry-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let mut store = Store::load_from(dir.clone());
        let day = today();
        let base = now_ms();
        let first = store
            .record("primeiro ditado", Some("Slack"), 1.0, day, base - 2_000)
            .unwrap();
        let second = store
            .record("segundo ditado", Some("Slack"), 1.0, day, base - 1_000)
            .unwrap();
        let third = store
            .record("terceiro ditado", Some("Slack"), 1.0, day, base)
            .unwrap();
        store.delete(&second.id).unwrap();
        assert_eq!(
            store
                .history
                .iter()
                .map(|e| e.id.as_str())
                .collect::<Vec<_>>(),
            vec![third.id.as_str(), first.id.as_str()]
        );

        store.restore_entry(second.clone()).unwrap();
        assert_eq!(
            store
                .history
                .iter()
                .map(|e| e.id.as_str())
                .collect::<Vec<_>>(),
            vec![third.id.as_str(), second.id.as_str(), first.id.as_str()]
        );

        // Reload from disk to confirm history.json was persisted cleanly.
        let reloaded = Store::load_from(dir.clone());
        assert_eq!(
            reloaded
                .history
                .iter()
                .map(|e| e.id.as_str())
                .collect::<Vec<_>>(),
            vec![third.id.as_str(), second.id.as_str(), first.id.as_str()]
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn command_mode_pref_defaults_to_true_and_can_be_disabled() {
        let defaults: Prefs = serde_json::from_str("{}").unwrap();
        assert!(defaults.command_mode);

        let disabled: Prefs = serde_json::from_str(r#"{"commandMode": false}"#).unwrap();
        assert!(!disabled.command_mode);
        let serialized = serde_json::to_value(&disabled).unwrap();
        assert_eq!(serialized["commandMode"], false);
    }

    #[test]
    fn legacy_entry_without_has_audio_deserializes_as_false() {
        let old: Entry = serde_json::from_str(
            r#"{"id":"e1","date":1700000000000,"text":"olá mundo","app":null,"words":2,"seconds":1.2}"#,
        )
        .unwrap();
        assert!(!old.has_audio);
        let with_camel: Entry = serde_json::from_str(
            r#"{"id":"e2","date":1700000000000,"text":"olá","words":1,"seconds":0.5,"hasAudio":true}"#,
        )
        .unwrap();
        assert!(with_camel.has_audio);
        let serialized = serde_json::to_value(&with_camel).unwrap();
        assert_eq!(serialized["hasAudio"], true);
    }

    #[test]
    fn keep_audio_pref_defaults_to_true_and_round_trips() {
        let defaults: Prefs = serde_json::from_str("{}").unwrap();
        assert!(defaults.keep_audio);

        let disabled: Prefs = serde_json::from_str(r#"{"keepAudio": false}"#).unwrap();
        assert!(!disabled.keep_audio);
        assert_eq!(serde_json::to_value(&disabled).unwrap()["keepAudio"], false);
    }

    #[test]
    fn pcm16_round_trip_preserves_sample_range() {
        let samples = vec![-1.0_f32, -0.5, 0.0, 0.5, 1.0];
        let pcm = samples_to_pcm16_le(&samples);
        assert_eq!(pcm.len(), samples.len() * 2);
        let restored = pcm16_le_to_samples(&pcm);
        assert_eq!(restored.len(), samples.len());
        for (a, b) in samples.iter().zip(restored.iter()) {
            assert!((a - b).abs() < 0.001, "expected {a} ~= {b}");
        }
    }

    #[cfg(windows)]
    #[test]
    fn audio_ring_buffer_seals_replays_evicts_and_clears() {
        let (mut store, path) = temp_store();
        let day = today();
        let base = now_ms();
        let clip: Vec<f32> = (0..1600).map(|i| ((i as f32) * 0.01).sin() * 0.4).collect();

        // Record 52 clips -> oldest 2 audio blobs evicted while all 52 text entries remain.
        let mut ids = Vec::new();
        for i in 0..(AUDIO_MAX_CLIPS + 2) {
            let entry = store
                .record_with_audio(
                    &format!("ditado numero {i}"),
                    Some("Slack"),
                    0.5,
                    day,
                    base + (i as u64) * 1000,
                    Some(&clip),
                )
                .unwrap();
            ids.push(entry.id);
        }
        assert_eq!(store.history.len(), AUDIO_MAX_CLIPS + 2);
        let with_audio = store.history.iter().filter(|e| e.has_audio).count();
        assert_eq!(with_audio, AUDIO_MAX_CLIPS);
        // Oldest two entries lost audio, newest retained it.
        assert!(!store.history.last().unwrap().has_audio);
        assert!(!store.history[AUDIO_MAX_CLIPS].has_audio);
        assert!(store.history[0].has_audio);
        assert!(!store.audio_dir().join(format!("{}.bin", ids[0])).exists());
        assert!(!store.audio_dir().join(format!("{}.bin", ids[1])).exists());

        // Sealed file on disk has DPAPI header and round-trips cleanly.
        let newest_id = store.history[0].id.clone();
        let raw_disk = std::fs::read(store.audio_dir().join(format!("{newest_id}.bin"))).unwrap();
        assert!(raw_disk.starts_with(SEALED));
        let restored = store.read_audio_samples(&newest_id).unwrap();
        assert_eq!(restored.len(), clip.len());

        // Delete keeps audio for undo; restore brings it back; delete + purge removes it.
        let deleted = store.history[0].clone();
        store.delete(&deleted.id).unwrap();
        assert!(store
            .audio_dir()
            .join(format!("{}.bin", deleted.id))
            .exists());
        store.restore_entry(deleted.clone()).unwrap();
        assert!(store.history[0].has_audio);
        store.delete(&deleted.id).unwrap();
        store.purge_audio(&deleted.id);
        assert!(!store
            .audio_dir()
            .join(format!("{}.bin", deleted.id))
            .exists());

        // Turning off keep_audio deletes all audio blobs immediately while keeping text.
        store.prefs.keep_audio = false;
        store.prune(base + 100_000);
        assert!(store.history.iter().all(|e| !e.has_audio));
        let remaining_files = std::fs::read_dir(store.audio_dir())
            .map(|d| d.count())
            .unwrap_or(0);
        assert_eq!(remaining_files, 0);

        let _ = std::fs::remove_dir_all(&path);
    }

    #[cfg(windows)]
    #[test]
    fn startup_sweep_removes_orphan_audio_blobs_and_clear_wipes_all() {
        let (mut store, path) = temp_store();
        let clip = vec![0.1_f32; 320];
        let entry = store
            .record_with_audio(
                "ditado com audio",
                None,
                0.2,
                today(),
                now_ms(),
                Some(&clip),
            )
            .unwrap();
        assert!(entry.has_audio);
        // Simulate app closing during undo window: entry deleted from history, blob still on disk.
        store.delete(&entry.id).unwrap();
        assert!(store.audio_dir().join(format!("{}.bin", entry.id)).exists());
        let _reloaded = Store::load_from(path.clone());
        assert!(!store.audio_dir().join(format!("{}.bin", entry.id)).exists());

        // Re-record and verify clear_history leaves zero blobs.
        let mut store2 = Store::load_from(path.clone());
        let entry2 = store2
            .record_with_audio("segundo ditado", None, 0.2, today(), now_ms(), Some(&clip))
            .unwrap();
        assert!(store2
            .audio_dir()
            .join(format!("{}.bin", entry2.id))
            .exists());
        store2.clear_history().unwrap();
        let remaining = std::fs::read_dir(store2.audio_dir())
            .map(|d| d.count())
            .unwrap_or(0);
        assert_eq!(remaining, 0);

        let _ = std::fs::remove_dir_all(&path);
    }

    #[test]
    fn resolve_audio_path_rejects_unsafe_ids_and_read_helpers_preserve_errors() {
        let (store, path) = temp_store();
        assert_eq!(
            store.resolve_audio_path("../escape").unwrap_err(),
            "Identificador de ditado inválido."
        );
        assert_eq!(
            store.resolve_audio_path("").unwrap_err(),
            "Identificador de ditado inválido."
        );

        let valid_path = store.resolve_audio_path("entry-123").unwrap();
        assert_eq!(valid_path, store.audio_dir().join("entry-123.bin"));

        // Missing file error.
        assert_eq!(
            read_audio_pcm_at(&valid_path).unwrap_err(),
            "Áudio não encontrado para este ditado."
        );

        // Corrupt header error.
        std::fs::create_dir_all(store.audio_dir()).unwrap();
        std::fs::write(&valid_path, b"NOT_SEALED_HEADER").unwrap();
        assert_eq!(
            read_audio_pcm_at(&valid_path).unwrap_err(),
            "Arquivo de áudio inválido ou corrompido."
        );
        assert_eq!(
            read_audio_samples_at(&valid_path).unwrap_err(),
            "Arquivo de áudio inválido ou corrompido."
        );

        let _ = std::fs::remove_dir_all(&path);
    }

    #[test]
    fn sanitize_default_style_resets_missing_custom_mode_to_natural() {
        let (mut store, path) = temp_store();
        let saved = store
            .upsert_mode(DictationMode {
                id: "formal-mail".into(),
                name: "Email formal".into(),
                prompt: "Reescreva como e-mail formal.".into(),
                translate_to: None,
                shortcut: None,
            })
            .unwrap();

        let mut prefs = Prefs {
            default_style: Style::Custom(saved.id.clone()),
            ..Prefs::default()
        };
        store.sanitize_default_style(&mut prefs);
        assert_eq!(prefs.default_style, Style::Custom("formal-mail".into()));

        // Delete mode and verify stale prefs payload resets to Natural.
        store.delete_mode(&saved.id).unwrap();
        let mut stale_prefs = Prefs {
            default_style: Style::Custom(saved.id),
            ..Prefs::default()
        };
        store.sanitize_default_style(&mut stale_prefs);
        assert_eq!(stale_prefs.default_style, Style::Natural);

        // Built-in styles remain untouched.
        let mut polished = Prefs {
            default_style: Style::Polished,
            ..Prefs::default()
        };
        store.sanitize_default_style(&mut polished);
        assert_eq!(polished.default_style, Style::Polished);

        let _ = std::fs::remove_dir_all(&path);
    }
}
