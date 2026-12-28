//! Formato do contrato de sync v1.1 (F12-06a; `CONTRATO-SYNC.md`, seções 5, 6 e 9): parse,
//! validação, serialização e partes. Nada aqui está ligado ao sync.
//!
//! Os erros só carregam textos fixos: nunca repetem conteúdo do usuário.

// Só os testes usam o módulo por enquanto; o sync passa a usá-lo nas próximas fatias.
#![allow(dead_code)]

use std::collections::BTreeMap;
use std::fmt::{self, Write as _};

use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use base64::Engine;
use ring::digest;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use crate::notes::builder::{Line, Speaker, Todo};
use crate::notes::personas::{CommentSettings, NoteComment, PersonaProfile};
use crate::notes::{Note, Status};
use crate::tasks::model::{TodoDateShortcut, TodoShortcutSettings};
use crate::whatsapp::gateway::{iso_utc, rfc3339_ms};

pub const MAX_ENVELOPE_BYTES: usize = 65_536;
pub const MAX_PART_BYTES: usize = 45_000;
pub const MIN_PARTS: u32 = 2;
pub const MAX_PARTS: u32 = 64;

pub const TODO_SHORTCUTS_ID: &str = "todo.shortcuts";
pub const COMMENT_SETTINGS_ID: &str = "comment.settings";

const DATE_SHORTCUTS: [&str; 4] = ["today", "tomorrow", "inThreeDays", "nextMonday"];

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ContractError {
    /// `contract_version` diferente de 1: quarentena.
    UnsupportedVersion,
    /// `entity_type` desconhecido: quarentena.
    UnknownEntityType,
    /// `preference` com `id` desconhecido: quarentena.
    UnknownPreference,
    /// `task` segue no formato v1, em `tasks/sync.rs`.
    TaskIsV1,
    /// JSON sem a forma esperada (campo ausente ou de tipo errado).
    Malformed(&'static str),
    /// Valor fora da regra.
    Rule {
        entity: &'static str,
        field: &'static str,
    },
    /// Divisão ou montagem de partes (9.2).
    Part(&'static str),
}

impl fmt::Display for ContractError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnsupportedVersion => f.write_str("contract_version não suportada"),
            Self::UnknownEntityType => f.write_str("entity_type desconhecido"),
            Self::UnknownPreference => f.write_str("preference desconhecida"),
            Self::TaskIsV1 => f.write_str("task é tratada pelo sync v1"),
            Self::Malformed(entity) => write!(f, "{entity}: formato inválido"),
            Self::Rule { entity, field } => write!(f, "{entity}: {field} fora da regra"),
            Self::Part(reason) => write!(f, "partes: {reason}"),
        }
    }
}

fn ensure(ok: bool, entity: &'static str, field: &'static str) -> Result<(), ContractError> {
    if ok {
        Ok(())
    } else {
        Err(ContractError::Rule { entity, field })
    }
}

/// ISO-8601 UTC com milissegundos: comentários do mesmo segundo mantêm a ordem.
fn iso_utc_ms(ms: i64) -> String {
    let seconds = iso_utc(ms);
    let seconds = seconds.trim_end_matches('Z');
    format!("{seconds}.{:03}Z", ms.rem_euclid(1000))
}

/// ISO-8601 UTC com `Z`. A fração de segundo é aceita.
fn is_utc_timestamp(text: &str) -> bool {
    text.ends_with('Z')
        && rfc3339_ms(Some(text)).is_some_and(|ms| iso_utc(ms).get(..19) == text.get(..19))
}

/// "AAAA-MM-DD HH:MM".
fn is_local_minute(text: &str) -> bool {
    text.len() == 16
        && text.bytes().enumerate().all(|(i, b)| match i {
            4 | 7 => b == b'-',
            10 => b == b' ',
            13 => b == b':',
            _ => b.is_ascii_digit(),
        })
}

/// Seção 5: `[A-Za-z0-9_-]{8,48}`.
fn is_mutation_id(text: &str) -> bool {
    (8..=48).contains(&text.len())
        && text
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn is_sha256_hex(text: &str) -> bool {
    text.len() == 64 && text.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(64);
    for byte in digest::digest(&digest::SHA256, bytes).as_ref() {
        let _ = write!(out, "{byte:02x}");
    }
    out
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EntityType {
    Task,
    PeerInfo,
    Preference,
    Persona,
    Note,
    NoteComment,
}

impl EntityType {
    pub fn from_wire(text: &str) -> Option<Self> {
        match text {
            "task" => Some(Self::Task),
            "peer_info" => Some(Self::PeerInfo),
            "preference" => Some(Self::Preference),
            "persona" => Some(Self::Persona),
            "note" => Some(Self::Note),
            "note_comment" => Some(Self::NoteComment),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OriginRole {
    Pc,
    Phone,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Chunk {
    pub index: u32,
    pub count: u32,
    pub sha256: String,
}

/// Envelope da seção 5, com o `chunk` opcional da 9.2.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SyncEnvelopeV11 {
    pub contract_version: u32,
    pub mutation_id: String,
    pub device_id: String,
    pub origin_role: OriginRole,
    pub entity_type: String,
    pub entity_id: String,
    pub base_version: u32,
    pub new_version: u32,
    pub updated_at: String,
    pub payload: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chunk: Option<Chunk>,
}

impl SyncEnvelopeV11 {
    /// Regras do envelope, sem olhar o payload.
    pub fn validate(&self) -> Result<EntityType, ContractError> {
        if self.contract_version != 1 {
            return Err(ContractError::UnsupportedVersion);
        }
        let kind =
            EntityType::from_wire(&self.entity_type).ok_or(ContractError::UnknownEntityType)?;
        ensure(is_mutation_id(&self.mutation_id), "envelope", "mutation_id")?;
        ensure(!self.device_id.is_empty(), "envelope", "device_id")?;
        ensure(!self.entity_id.is_empty(), "envelope", "entity_id")?;
        ensure(is_utc_timestamp(&self.updated_at), "envelope", "updated_at")?;
        ensure(
            self.new_version > self.base_version,
            "envelope",
            "new_version",
        )?;
        Ok(kind)
    }

    /// Os campos comuns, sem `payload` nem `chunk`.
    fn header(&self) -> Self {
        Self {
            contract_version: self.contract_version,
            mutation_id: self.mutation_id.clone(),
            device_id: self.device_id.clone(),
            origin_role: self.origin_role,
            entity_type: self.entity_type.clone(),
            entity_id: self.entity_id.clone(),
            base_version: self.base_version,
            new_version: self.new_version,
            updated_at: self.updated_at.clone(),
            payload: Value::Null,
            chunk: None,
        }
    }
}

/// 9.1. Tipos desconhecidos em `entity_types` ficam na lista; quem usa os ignora.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PeerInfo {
    pub id: String,
    pub app: String,
    pub app_version: String,
    pub entity_types: Vec<String>,
    pub chunks: bool,
    /// O celular envia `true` ao terminar o envio inicial (9.3). Ausente vale `false`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub initial_sync_done: Option<bool>,
    pub version: u32,
    #[serde(default)]
    pub deleted_at: Option<String>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

impl PeerInfo {
    pub fn validate(&self) -> Result<(), ContractError> {
        ensure(
            matches!(self.app.as_str(), "segundamente" | "lumen"),
            "peer_info",
            "app",
        )?;
        ensure(
            self.entity_types.iter().any(|t| t == "task"),
            "peer_info",
            "entity_types",
        )?;
        ensure(self.deleted_at.is_none(), "peer_info", "deleted_at")
    }
}

/// 9.4, `todo.shortcuts`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TodoShortcutsPreference {
    pub id: String,
    pub enabled_date_shortcuts: Vec<String>,
    pub time_shortcuts_minutes: Vec<u16>,
    pub default_alert_minutes: u32,
    pub version: u32,
    #[serde(default)]
    pub deleted_at: Option<String>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

impl TodoShortcutsPreference {
    pub fn from_local(
        settings: &TodoShortcutSettings,
        version: u32,
    ) -> Result<Self, ContractError> {
        let enabled_date_shortcuts = settings
            .enabled_date_shortcuts
            .iter()
            .map(|shortcut| {
                match shortcut {
                    TodoDateShortcut::Today => "today",
                    TodoDateShortcut::Tomorrow => "tomorrow",
                    TodoDateShortcut::InThreeDays => "inThreeDays",
                    TodoDateShortcut::NextMonday => "nextMonday",
                }
                .to_string()
            })
            .collect();
        let default_alert_minutes =
            u32::try_from(settings.default_alert_minutes).map_err(|_| ContractError::Rule {
                entity: "preference",
                field: "default_alert_minutes",
            })?;
        let preference = Self {
            id: TODO_SHORTCUTS_ID.to_string(),
            enabled_date_shortcuts,
            time_shortcuts_minutes: settings.time_shortcuts_minutes.clone(),
            default_alert_minutes,
            version,
            deleted_at: None,
            extra: Map::new(),
        };
        preference.validate()?;
        Ok(preference)
    }

    pub fn validate(&self) -> Result<(), ContractError> {
        ensure(self.id == TODO_SHORTCUTS_ID, "preference", "id")?;
        ensure(
            self.enabled_date_shortcuts
                .iter()
                .all(|s| DATE_SHORTCUTS.contains(&s.as_str())),
            "preference",
            "enabled_date_shortcuts",
        )?;
        let times = &self.time_shortcuts_minutes;
        ensure(
            times.len() == 3
                && times.windows(2).all(|pair| pair[0] < pair[1])
                && times.iter().all(|&minute| minute <= 1439),
            "preference",
            "time_shortcuts_minutes",
        )?;
        ensure(self.deleted_at.is_none(), "preference", "deleted_at")
    }
}

/// 9.4, `comment.settings`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CommentSettingsPreference {
    pub id: String,
    pub enable_character_comment: bool,
    /// Quantidade de personas que comentam, de 1 a 15.
    pub max_comment_characters: u32,
    pub version: u32,
    #[serde(default)]
    pub deleted_at: Option<String>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

impl CommentSettingsPreference {
    pub fn from_local(settings: &CommentSettings, version: u32) -> Result<Self, ContractError> {
        let max_comment_characters =
            u32::try_from(settings.max_comment_characters).map_err(|_| ContractError::Rule {
                entity: "preference",
                field: "max_comment_characters",
            })?;
        let preference = Self {
            id: COMMENT_SETTINGS_ID.to_string(),
            enable_character_comment: settings.enable_character_comment,
            max_comment_characters,
            version,
            deleted_at: None,
            extra: Map::new(),
        };
        preference.validate()?;
        Ok(preference)
    }

    pub fn validate(&self) -> Result<(), ContractError> {
        ensure(self.id == COMMENT_SETTINGS_ID, "preference", "id")?;
        ensure(
            (1..=15).contains(&self.max_comment_characters),
            "preference",
            "max_comment_characters",
        )?;
        ensure(self.deleted_at.is_none(), "preference", "deleted_at")
    }
}

/// 9.5. `role`, `identity`, `user_profile`, `rules` e `color` são opcionais, próprios do Lumen.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SyncPersona {
    pub id: String,
    pub name: String,
    pub persona: String,
    pub tags: Vec<String>,
    pub enabled: bool,
    #[serde(default)]
    pub avatar: Option<String>,
    pub is_primary_companion: bool,
    #[serde(default)]
    pub interest_filter: Option<String>,
    #[serde(default)]
    pub first_message: Option<String>,
    #[serde(default)]
    pub system_prompt_override: Option<String>,
    #[serde(default)]
    pub post_history_instructions: Option<String>,
    #[serde(default)]
    pub mes_example: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub role: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub identity: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user_profile: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rules: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    pub version: u32,
    #[serde(default)]
    pub deleted_at: Option<String>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

fn is_asset_uri(text: &str) -> bool {
    text.strip_prefix("asset://")
        .is_some_and(|path| !path.is_empty())
}

impl SyncPersona {
    /// Retrato que não seja `asset://` (foto) sai como `null`.
    pub fn from_local(persona: &PersonaProfile, version: u32) -> Result<Self, ContractError> {
        let wire = Self {
            id: persona.id.clone(),
            name: persona.name.clone(),
            persona: persona.persona.clone(),
            tags: persona.tags.clone(),
            enabled: persona.enabled,
            avatar: persona.avatar.clone().filter(|a| is_asset_uri(a)),
            is_primary_companion: persona.is_primary_companion,
            interest_filter: persona.interest_filter.clone(),
            first_message: persona.first_message.clone(),
            system_prompt_override: persona.system_prompt_override.clone(),
            post_history_instructions: persona.post_history_instructions.clone(),
            mes_example: persona.mes_example.clone(),
            role: persona.role.clone(),
            identity: Some(persona.identity.clone()),
            user_profile: Some(persona.user_profile.clone()),
            rules: Some(persona.rules.clone()),
            color: Some(persona.color.clone()),
            version,
            deleted_at: None,
            extra: Map::new(),
        };
        wire.validate()?;
        Ok(wire)
    }

    pub fn validate(&self) -> Result<(), ContractError> {
        ensure(
            self.avatar.as_deref().is_none_or(is_asset_uri),
            "persona",
            "avatar",
        )?;
        ensure(self.deleted_at.is_none(), "persona", "deleted_at")
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SyncSpeaker {
    pub id: String,
    pub name: String,
    pub color: usize,
    pub is_me: bool,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

impl From<&Speaker> for SyncSpeaker {
    fn from(speaker: &Speaker) -> Self {
        Self {
            id: speaker.id.clone(),
            name: speaker.name.clone(),
            color: speaker.color,
            is_me: speaker.is_me,
            extra: Map::new(),
        }
    }
}

/// `start` e `end` em segundos.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SyncLine {
    pub id: String,
    pub speaker: String,
    pub start: f64,
    pub end: f64,
    pub text: String,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

impl From<&Line> for SyncLine {
    fn from(line: &Line) -> Self {
        Self {
            id: line.id.clone(),
            speaker: line.speaker.clone(),
            start: line.start,
            end: line.end,
            text: line.text.clone(),
            extra: Map::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SyncTodo {
    pub id: String,
    pub text: String,
    #[serde(default)]
    pub owner: Option<String>,
    #[serde(default)]
    pub due: Option<String>,
    pub done: bool,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// O `task_id` do item é local e não sai.
impl From<&Todo> for SyncTodo {
    fn from(todo: &Todo) -> Self {
        Self {
            id: todo.id.clone(),
            text: todo.text.clone(),
            owner: todo.owner.clone(),
            due: todo.due.clone(),
            done: todo.done,
            extra: Map::new(),
        }
    }
}

/// 9.6.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SyncNote {
    pub id: String,
    pub title: String,
    pub title_edited: bool,
    /// Milissegundos desde 1970.
    pub start: u64,
    #[serde(default)]
    pub end: Option<u64>,
    pub start_local: String,
    #[serde(default)]
    pub app: Option<String>,
    pub status: String,
    pub speakers: Vec<SyncSpeaker>,
    pub lines: Vec<SyncLine>,
    #[serde(default)]
    pub summary: Option<String>,
    pub key_points: Vec<String>,
    pub todos: Vec<SyncTodo>,
    pub version: u32,
    #[serde(default)]
    pub deleted_at: Option<String>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

impl SyncNote {
    /// Só nota pronta. Os campos locais da 9.6 e os comentários ficam de fora.
    pub fn from_local(note: &Note, version: u32) -> Result<Self, ContractError> {
        ensure(matches!(note.status, Status::Ready), "note", "status")?;
        let wire = Self {
            id: note.id.clone(),
            title: note.title.clone(),
            title_edited: note.title_edited,
            start: note.start,
            end: note.end,
            start_local: note.start_local.clone(),
            app: note.app.clone(),
            status: "ready".to_string(),
            speakers: note.speakers.iter().map(SyncSpeaker::from).collect(),
            lines: note.lines.iter().map(SyncLine::from).collect(),
            summary: note.summary.clone(),
            key_points: note.key_points.clone(),
            todos: note.todos.iter().map(SyncTodo::from).collect(),
            version,
            deleted_at: None,
            extra: Map::new(),
        };
        wire.validate()?;
        Ok(wire)
    }

    pub fn validate(&self) -> Result<(), ContractError> {
        ensure(self.status == "ready", "note", "status")?;
        // Nota antiga pode não ter a hora local.
        ensure(
            self.start_local.is_empty() || is_local_minute(&self.start_local),
            "note",
            "start_local",
        )?;
        // NaN e infinito virariam `null` no JSON.
        ensure(
            self.lines
                .iter()
                .all(|l| l.start.is_finite() && l.end.is_finite()),
            "note",
            "lines",
        )?;
        ensure(self.deleted_at.is_none(), "note", "deleted_at")
    }
}

/// 9.7.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SyncNoteComment {
    pub id: String,
    pub note_id: String,
    pub character_id: String,
    pub character_name: String,
    pub author_kind: String,
    pub content: String,
    #[serde(default)]
    pub reply_to_id: Option<String>,
    pub created_at: String,
    pub version: u32,
    #[serde(default)]
    pub deleted_at: Option<String>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

impl SyncNoteComment {
    /// O valor antigo `character` sai como `persona`.
    pub fn from_local(
        comment: &NoteComment,
        note_id: &str,
        version: u32,
    ) -> Result<Self, ContractError> {
        let author_kind = match comment.author_kind.as_str() {
            "character" | "persona" => "persona",
            "user" => "user",
            _ => {
                return Err(ContractError::Rule {
                    entity: "note_comment",
                    field: "author_kind",
                })
            }
        };
        let created_ms = i64::try_from(comment.created_at).map_err(|_| ContractError::Rule {
            entity: "note_comment",
            field: "created_at",
        })?;
        let wire = Self {
            id: comment.id.clone(),
            note_id: note_id.to_string(),
            character_id: comment.character_id.clone(),
            character_name: comment.character_name.clone(),
            author_kind: author_kind.to_string(),
            content: comment.content.clone(),
            reply_to_id: comment.reply_to_id.clone(),
            created_at: iso_utc_ms(created_ms),
            version,
            deleted_at: None,
            extra: Map::new(),
        };
        wire.validate()?;
        Ok(wire)
    }

    pub fn validate(&self) -> Result<(), ContractError> {
        ensure(
            matches!(self.author_kind.as_str(), "persona" | "user"),
            "note_comment",
            "author_kind",
        )?;
        ensure(
            is_utc_timestamp(&self.created_at),
            "note_comment",
            "created_at",
        )?;
        ensure(self.version == 1, "note_comment", "version")?;
        ensure(self.deleted_at.is_none(), "note_comment", "deleted_at")
    }
}

/// Exclusão curta (9.3) de `persona`, `note` ou `note_comment`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Tombstone {
    pub id: String,
    pub version: u32,
    pub deleted_at: String,
    /// Obrigatório na exclusão de comentário.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note_id: Option<String>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

impl Tombstone {
    pub fn validate(&self, kind: EntityType) -> Result<(), ContractError> {
        ensure(
            is_utc_timestamp(&self.deleted_at),
            "tombstone",
            "deleted_at",
        )?;
        if kind != EntityType::NoteComment {
            return Ok(());
        }
        ensure(self.version == 2, "tombstone", "version")?;
        ensure(
            self.note_id.as_deref().is_some_and(|id| !id.is_empty()),
            "tombstone",
            "note_id",
        )
    }
}

/// O payload v1.1 já no tipo certo. Serializa como o próprio conteúdo.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(untagged)]
pub enum SyncPayload {
    PeerInfo(PeerInfo),
    TodoShortcuts(TodoShortcutsPreference),
    CommentSettings(CommentSettingsPreference),
    Persona(SyncPersona),
    Note(SyncNote),
    NoteComment(SyncNoteComment),
    Tombstone(Tombstone),
}

impl SyncPayload {
    pub fn id(&self) -> &str {
        match self {
            Self::PeerInfo(p) => &p.id,
            Self::TodoShortcuts(p) => &p.id,
            Self::CommentSettings(p) => &p.id,
            Self::Persona(p) => &p.id,
            Self::Note(p) => &p.id,
            Self::NoteComment(p) => &p.id,
            Self::Tombstone(p) => &p.id,
        }
    }

    pub fn version(&self) -> u32 {
        match self {
            Self::PeerInfo(p) => p.version,
            Self::TodoShortcuts(p) => p.version,
            Self::CommentSettings(p) => p.version,
            Self::Persona(p) => p.version,
            Self::Note(p) => p.version,
            Self::NoteComment(p) => p.version,
            Self::Tombstone(p) => p.version,
        }
    }

    pub fn to_value(&self) -> Result<Value, ContractError> {
        serde_json::to_value(self).map_err(|_| ContractError::Malformed("payload"))
    }
}

fn decode<'de, T: Deserialize<'de>>(
    entity: &'static str,
    payload: &'de Value,
) -> Result<T, ContractError> {
    T::deserialize(payload).map_err(|_| ContractError::Malformed(entity))
}

/// Lê e valida o payload de um `entity_type` da v1.1.
pub fn parse_payload(kind: EntityType, payload: &Value) -> Result<SyncPayload, ContractError> {
    let deleted = payload.get("deleted_at").is_some_and(|v| !v.is_null());
    let parsed = match kind {
        EntityType::Task => return Err(ContractError::TaskIsV1),
        EntityType::PeerInfo => SyncPayload::PeerInfo(decode("peer_info", payload)?),
        EntityType::Preference => match payload.get("id").and_then(Value::as_str) {
            Some(TODO_SHORTCUTS_ID) => SyncPayload::TodoShortcuts(decode("preference", payload)?),
            Some(COMMENT_SETTINGS_ID) => {
                SyncPayload::CommentSettings(decode("preference", payload)?)
            }
            Some(_) => return Err(ContractError::UnknownPreference),
            None => return Err(ContractError::Malformed("preference")),
        },
        EntityType::Persona | EntityType::Note | EntityType::NoteComment if deleted => {
            SyncPayload::Tombstone(decode("tombstone", payload)?)
        }
        EntityType::Persona => SyncPayload::Persona(decode("persona", payload)?),
        EntityType::Note => SyncPayload::Note(decode("note", payload)?),
        EntityType::NoteComment => SyncPayload::NoteComment(decode("note_comment", payload)?),
    };
    match &parsed {
        SyncPayload::PeerInfo(p) => p.validate(),
        SyncPayload::TodoShortcuts(p) => p.validate(),
        SyncPayload::CommentSettings(p) => p.validate(),
        SyncPayload::Persona(p) => p.validate(),
        SyncPayload::Note(p) => p.validate(),
        SyncPayload::NoteComment(p) => p.validate(),
        SyncPayload::Tombstone(p) => p.validate(kind),
    }?;
    Ok(parsed)
}

/// Envelope inteiro (sem partes): valida e confere que ele combina com o payload.
pub fn parse_entity(envelope: &SyncEnvelopeV11) -> Result<SyncPayload, ContractError> {
    let kind = envelope.validate()?;
    if envelope.chunk.is_some() {
        return Err(ContractError::Part("a parte precisa ser montada antes"));
    }
    let payload = parse_payload(kind, &envelope.payload)?;
    ensure(payload.id() == envelope.entity_id, "envelope", "entity_id")?;
    ensure(
        payload.version() == envelope.new_version,
        "envelope",
        "new_version",
    )?;
    if kind == EntityType::PeerInfo {
        ensure(payload.id() == envelope.device_id, "peer_info", "id")?;
    }
    if let SyncPayload::NoteComment(comment) = &payload {
        // Só o Lumen gera comentário de persona (9.7).
        ensure(
            comment.author_kind == "user" || envelope.origin_role == OriginRole::Pc,
            "note_comment",
            "origin_role",
        )?;
    }
    Ok(payload)
}

/// Devolve o próprio envelope, ou as partes quando o JSON passaria de 65.536 bytes.
pub fn outgoing_envelopes(
    envelope: SyncEnvelopeV11,
) -> Result<Vec<SyncEnvelopeV11>, ContractError> {
    let malformed = |_| ContractError::Malformed("envelope");
    // Os bytes do payload são gerados uma vez e valem para o tamanho, o hash e as fatias.
    let payload = serde_json::to_vec(&envelope.payload).map_err(malformed)?;
    let header = envelope.header();
    let header_len = serde_json::to_vec(&header).map_err(malformed)?.len() - "null".len();
    if header_len + payload.len() <= MAX_ENVELOPE_BYTES {
        return Ok(vec![envelope]);
    }
    split_payload(&header, &payload)
}

/// Divide os bytes do payload em fatias de até 45.000 bytes (9.2). `envelope` dá os campos comuns.
pub fn split_payload(
    envelope: &SyncEnvelopeV11,
    payload: &[u8],
) -> Result<Vec<SyncEnvelopeV11>, ContractError> {
    if envelope.validate()? == EntityType::Task {
        return Err(ContractError::Part("task nunca vai em partes"));
    }
    let count = u32::try_from(payload.len().div_ceil(MAX_PART_BYTES)).unwrap_or(u32::MAX);
    if !(MIN_PARTS..=MAX_PARTS).contains(&count) {
        return Err(ContractError::Part("quantidade fora de 2 a 64"));
    }
    let sha256 = sha256_hex(payload);
    Ok((0..count)
        .zip(payload.chunks(MAX_PART_BYTES))
        .map(|(index, slice)| SyncEnvelopeV11 {
            payload: json!({ "part": BASE64_STANDARD.encode(slice) }),
            chunk: Some(Chunk {
                index,
                count,
                sha256: sha256.clone(),
            }),
            ..envelope.header()
        })
        .collect())
}

/// Junta as partes de uma mutação. `add` consome o conjunto: um `Err` o descarta (9.2).
#[derive(Debug)]
pub struct PartAssembler {
    header: SyncEnvelopeV11,
    count: u32,
    sha256: String,
    parts: BTreeMap<u32, Vec<u8>>,
}

impl PartAssembler {
    /// Começa o conjunto com a primeira parte recebida, que pode ter qualquer índice.
    pub fn new(first: &SyncEnvelopeV11) -> Result<Self, ContractError> {
        if first.validate()? == EntityType::Task {
            return Err(ContractError::Part("task nunca vai em partes"));
        }
        let chunk = first
            .chunk
            .as_ref()
            .ok_or(ContractError::Part("envelope sem chunk"))?;
        if !(MIN_PARTS..=MAX_PARTS).contains(&chunk.count) {
            return Err(ContractError::Part("quantidade fora de 2 a 64"));
        }
        if !is_sha256_hex(&chunk.sha256) {
            return Err(ContractError::Part("sha256 mal formado"));
        }
        Self {
            header: first.header(),
            count: chunk.count,
            sha256: chunk.sha256.clone(),
            parts: BTreeMap::new(),
        }
        .add(first)
    }

    /// Aceita em qualquer ordem; índice repetido com o mesmo conteúdo é ignorado.
    pub fn add(mut self, part: &SyncEnvelopeV11) -> Result<Self, ContractError> {
        let chunk = part
            .chunk
            .as_ref()
            .ok_or(ContractError::Part("envelope sem chunk"))?;
        if part.header() != self.header {
            return Err(ContractError::Part("campos do envelope diferentes"));
        }
        if chunk.count != self.count {
            return Err(ContractError::Part("count diferente"));
        }
        if chunk.sha256 != self.sha256 {
            return Err(ContractError::Part("sha256 diferente"));
        }
        if chunk.index >= self.count {
            return Err(ContractError::Part("índice fora do intervalo"));
        }
        let encoded = part
            .payload
            .get("part")
            .and_then(Value::as_str)
            .ok_or(ContractError::Part("payload sem part"))?;
        let bytes = BASE64_STANDARD
            .decode(encoded)
            .map_err(|_| ContractError::Part("base64 inválido"))?;
        match self.parts.get(&chunk.index) {
            Some(seen) if *seen != bytes => {
                return Err(ContractError::Part("índice repetido com outro conteúdo"))
            }
            Some(_) => {}
            None => {
                self.parts.insert(chunk.index, bytes);
            }
        }
        Ok(self)
    }

    pub fn is_complete(&self) -> bool {
        self.parts.len() == self.count as usize
    }

    /// O envelope inteiro, só com todas as partes e o SHA-256 conferindo.
    pub fn finish(&self) -> Result<SyncEnvelopeV11, ContractError> {
        if !self.is_complete() {
            return Err(ContractError::Part("conjunto incompleto"));
        }
        let bytes: Vec<u8> = self.parts.values().flatten().copied().collect();
        if sha256_hex(&bytes) != self.sha256 {
            return Err(ContractError::Part("sha256 não confere"));
        }
        let payload =
            serde_json::from_slice(&bytes).map_err(|_| ContractError::Malformed("payload"))?;
        Ok(SyncEnvelopeV11 {
            payload,
            ..self.header.header()
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::notes::Review;

    fn fixture() -> Vec<Value> {
        let raw = include_str!("../tests/fixtures/contrato-sync-v1.1.json");
        serde_json::from_str(raw).unwrap()
    }

    fn envelope(index: usize) -> SyncEnvelopeV11 {
        serde_json::from_value(fixture()[index].clone()).unwrap()
    }

    fn payload(index: usize) -> Value {
        fixture()[index]["payload"].clone()
    }

    fn assemble(parts: &[&SyncEnvelopeV11]) -> Result<SyncEnvelopeV11, ContractError> {
        let mut set = PartAssembler::new(parts[0])?;
        for part in &parts[1..] {
            set = set.add(part)?;
        }
        set.finish()
    }

    #[test]
    fn every_fixture_envelope_round_trips() {
        let fixture = fixture();
        assert_eq!(fixture.len(), 14);
        let mut parts = Vec::new();
        let mut kinds = Vec::new();
        for raw in &fixture {
            let env: SyncEnvelopeV11 = serde_json::from_value(raw.clone()).unwrap();
            assert_eq!(&serde_json::to_value(&env).unwrap(), raw);
            if env.chunk.is_some() {
                parts.push(env);
                continue;
            }
            let parsed = parse_entity(&env).unwrap();
            assert_eq!(parsed.to_value().unwrap(), raw["payload"]);
            kinds.push(match parsed {
                SyncPayload::PeerInfo(_) => "peer_info",
                SyncPayload::TodoShortcuts(_) => "todo",
                SyncPayload::CommentSettings(_) => "comments",
                SyncPayload::Persona(_) => "persona",
                SyncPayload::Note(_) => "note",
                SyncPayload::NoteComment(_) => "note_comment",
                SyncPayload::Tombstone(_) => "tombstone",
            });
        }
        assert_eq!(
            kinds,
            [
                "peer_info",
                "peer_info",
                "todo",
                "comments",
                "persona",
                "persona",
                "tombstone",
                "note",
                "note_comment",
                "note_comment",
                "tombstone",
                "tombstone",
            ]
        );
        let whole = assemble(&[&parts[0], &parts[1]]).unwrap();
        let parsed = parse_entity(&whole).unwrap();
        assert!(matches!(parsed, SyncPayload::Note(_)));
        assert_eq!(parsed.to_value().unwrap(), whole.payload);
    }

    #[test]
    fn fixture_parts_rebuild_in_any_order_and_with_repeats() {
        let (first, second) = (envelope(8), envelope(9));
        let expected = assemble(&[&first, &second]).unwrap();
        assert_eq!(expected.payload["id"], "note-syn-002");
        assert!(expected.chunk.is_none());
        for order in [
            vec![&second, &first],
            vec![&first, &first, &second],
            vec![&second, &second, &first, &first],
        ] {
            assert_eq!(assemble(&order).unwrap(), expected);
        }
    }

    #[test]
    fn incomplete_or_inconsistent_parts_are_refused() {
        let (first, second) = (envelope(8), envelope(9));
        let refused = |env: &SyncEnvelopeV11| assemble(&[&first, env]).unwrap_err();
        let changed = |change: &dyn Fn(&mut SyncEnvelopeV11)| {
            let mut env = second.clone();
            change(&mut env);
            env
        };
        fn chunk(env: &mut SyncEnvelopeV11) -> &mut Chunk {
            env.chunk.as_mut().unwrap()
        }

        // Parte faltando, mesmo com a outra repetida.
        let incomplete = ContractError::Part("conjunto incompleto");
        assert_eq!(assemble(&[&first]).unwrap_err(), incomplete);
        assert_eq!(assemble(&[&second, &second]).unwrap_err(), incomplete);

        assert_eq!(
            refused(&changed(&|e| chunk(e).count = 3)),
            ContractError::Part("count diferente")
        );
        assert_eq!(
            refused(&changed(&|e| chunk(e).sha256 = "0".repeat(64))),
            ContractError::Part("sha256 diferente")
        );
        assert_eq!(
            refused(&changed(&|e| chunk(e).index = 2)),
            ContractError::Part("índice fora do intervalo")
        );
        assert_eq!(
            refused(&changed(&|e| e.new_version = 7)),
            ContractError::Part("campos do envelope diferentes")
        );
        assert_eq!(
            refused(&changed(&|e| e.payload = json!({ "part": "%%%" }))),
            ContractError::Part("base64 inválido")
        );
        // O hash declarado é o mesmo, mas os bytes não.
        assert_eq!(
            refused(&changed(&|e| e.payload = json!({ "part": "eH19" }))),
            ContractError::Part("sha256 não confere")
        );
        // As duas partes concordam num hash errado.
        let (mut a, mut b) = (first.clone(), second.clone());
        chunk(&mut a).sha256 = "0".repeat(64);
        chunk(&mut b).sha256 = "0".repeat(64);
        assert_eq!(
            assemble(&[&a, &b]).unwrap_err(),
            ContractError::Part("sha256 não confere")
        );

        for count in [0, 1, 65] {
            let mut env = first.clone();
            chunk(&mut env).count = count;
            assert!(PartAssembler::new(&env).is_err());
        }
        let mut upper = first.clone();
        chunk(&mut upper).sha256 = chunk(&mut upper).sha256.to_uppercase();
        assert!(PartAssembler::new(&upper).is_err());
        let mut task = first.clone();
        task.entity_type = "task".into();
        assert!(PartAssembler::new(&task).is_err());
        assert!(parse_entity(&first).is_err());
    }

    #[test]
    fn large_note_is_split_under_the_envelope_limit() {
        let mut env = envelope(7);
        assert_eq!(outgoing_envelopes(env.clone()).unwrap(), vec![env.clone()]);

        let line = env.payload["lines"][0].clone();
        env.payload["lines"] = (0..900)
            .map(|i| {
                let mut line = line.clone();
                line["id"] = json!(format!("l{i}"));
                line["text"] = json!("reunião sintética, ção ".repeat(8));
                line
            })
            .collect();
        assert!(serde_json::to_vec(&env).unwrap().len() > MAX_ENVELOPE_BYTES);

        let parts = outgoing_envelopes(env.clone()).unwrap();
        assert!(parts.len() >= 3);
        for part in &parts {
            assert!(serde_json::to_vec(part).unwrap().len() <= MAX_ENVELOPE_BYTES);
            assert_eq!(part.mutation_id, env.mutation_id);
            let encoded = part.payload["part"].as_str().unwrap();
            assert!(BASE64_STANDARD.decode(encoded).unwrap().len() <= MAX_PART_BYTES);
        }
        let reversed: Vec<&SyncEnvelopeV11> = parts.iter().rev().collect();
        for order in [parts.iter().collect(), reversed] {
            let whole = assemble(&order).unwrap();
            assert_eq!(whole, env);
            assert_eq!(
                parse_entity(&whole).unwrap().to_value().unwrap(),
                env.payload
            );
        }

        let huge = vec![b' '; MAX_PART_BYTES * MAX_PARTS as usize + 1];
        assert!(split_payload(&env, &huge).is_err());
        assert!(split_payload(&env, &huge[1..]).is_ok());
    }

    #[test]
    fn envelope_size_boundary_is_exact() {
        let mut env = envelope(10);
        env.payload["content"] = json!("");
        let room = MAX_ENVELOPE_BYTES - serde_json::to_vec(&env).unwrap().len();
        env.payload["content"] = json!("a".repeat(room));
        assert_eq!(serde_json::to_vec(&env).unwrap().len(), MAX_ENVELOPE_BYTES);
        assert_eq!(outgoing_envelopes(env.clone()).unwrap().len(), 1);
        env.payload["content"] = json!("a".repeat(room + 1));
        assert_eq!(outgoing_envelopes(env).unwrap().len(), 2);
    }

    #[test]
    fn values_outside_section_9_are_refused_without_echoing_them() {
        // (índice no fixture, campo do payload, valor inválido)
        let cases: Vec<(usize, &str, Value)> = vec![
            (3, "max_comment_characters", json!(0)),
            (3, "max_comment_characters", json!(16)),
            (2, "time_shortcuts_minutes", json!([540, 840])),
            (2, "time_shortcuts_minutes", json!([540, 540, 840])),
            (2, "time_shortcuts_minutes", json!([840, 540, 1200])),
            (2, "time_shortcuts_minutes", json!([540, 840, 1440])),
            (2, "enabled_date_shortcuts", json!(["SEGREDO"])),
            (2, "default_alert_minutes", json!(-1)),
            (2, "deleted_at", json!("2027-01-10T12:00:00Z")),
            (2, "id", json!("SEGREDO")),
            (0, "app", json!("SEGREDO")),
            (4, "avatar", json!("https://SEGREDO.invalid/a.png")),
            (4, "avatar", json!("asset://")),
            (4, "enabled", json!("SEGREDO")),
            (7, "status", json!("SEGREDO")),
            (7, "start_local", json!("SEGREDO")),
            (10, "author_kind", json!("character")),
            (10, "author_kind", json!("SEGREDO")),
            (10, "created_at", json!("2027-02-30T13:00:00Z")),
            (10, "created_at", json!("2027-01-10T13:00:00+03:00")),
            (12, "deleted_at", json!("SEGREDO")),
        ];
        for (index, field, value) in cases {
            let mut env = envelope(index);
            env.payload[field] = value.clone();
            let Err(error) = parse_entity(&env) else {
                panic!("aceitou {field} = {value}");
            };
            assert!(!format!("{error} {error:?}").contains("SEGREDO"), "{field}");
        }
    }

    #[test]
    fn utc_timestamps_accept_a_fraction() {
        let mut env = envelope(11);
        env.payload["created_at"] = json!("2027-01-10T13:10:00.123456Z");
        let parsed = parse_entity(&env).unwrap();
        assert_eq!(parsed.to_value().unwrap(), env.payload);
    }

    #[test]
    fn absent_nullable_fields_read_as_null_and_the_others_are_required() {
        for (index, field) in [
            (2, "deleted_at"),
            (4, "avatar"),
            (4, "mes_example"),
            (7, "end"),
            (7, "summary"),
            (10, "reply_to_id"),
        ] {
            let mut env = envelope(index);
            env.payload.as_object_mut().unwrap().remove(field);
            let sent = parse_entity(&env).unwrap().to_value().unwrap();
            assert_eq!(sent.get(field), Some(&Value::Null), "{field}");
        }
        for (index, field) in [
            (0, "chunks"),
            (4, "enabled"),
            (4, "tags"),
            (7, "lines"),
            (10, "content"),
            (12, "note_id"),
        ] {
            let mut env = envelope(index);
            env.payload.as_object_mut().unwrap().remove(field);
            assert!(parse_entity(&env).is_err(), "{field}");
        }
    }

    #[test]
    fn both_apps_agree_on_the_edge_rules() {
        // Chave desconhecida no envelope é ignorada.
        let mut raw = fixture()[3].clone();
        raw["future_key"] = json!(1);
        let env: SyncEnvelopeV11 = serde_json::from_value(raw).unwrap();
        assert_eq!(serde_json::to_value(&env).unwrap(), fixture()[3]);

        let mut unknown = envelope(3);
        unknown.payload["id"] = json!("outra.chave");
        assert_eq!(
            parse_entity(&unknown).unwrap_err(),
            ContractError::UnknownPreference
        );

        let mut done = envelope(1);
        done.payload["initial_sync_done"] = json!(true);
        let SyncPayload::PeerInfo(info) = parse_entity(&done).unwrap() else {
            panic!("tipo errado");
        };
        assert_eq!(info.initial_sync_done, Some(true));

        let mut no_task = envelope(0);
        no_task.payload["entity_types"] = json!(["note"]);
        assert!(parse_entity(&no_task).is_err());

        let mut old_note = envelope(7);
        old_note.payload["start_local"] = json!("");
        assert!(parse_entity(&old_note).is_ok());

        let mut from_phone = envelope(10);
        from_phone.origin_role = OriginRole::Phone;
        assert!(parse_entity(&from_phone).is_err());

        let mut stale = envelope(3);
        stale.base_version = stale.new_version;
        assert!(parse_entity(&stale).is_err());

        let first = envelope(8);
        let mut other = first.clone();
        other.payload = json!({ "part": "eH19" });
        assert_eq!(
            assemble(&[&first, &other]).unwrap_err(),
            ContractError::Part("índice repetido com outro conteúdo")
        );
    }

    #[test]
    fn unknown_fields_are_preserved() {
        for index in [0, 2, 3, 4, 6, 7, 10, 12] {
            let mut env = envelope(index);
            env.payload["campo_futuro"] = json!({ "a": [1, null, 2.5] });
            if index == 7 {
                for list in ["speakers", "lines", "todos"] {
                    env.payload[list][0]["campo_futuro"] = json!(true);
                }
            }
            let parsed = parse_entity(&env).unwrap();
            assert_eq!(parsed.to_value().unwrap(), env.payload, "{index}");
        }
    }

    #[test]
    fn envelope_rules_are_checked() {
        let base = envelope(4);
        let with = |change: &dyn Fn(&mut SyncEnvelopeV11)| {
            let mut env = base.clone();
            change(&mut env);
            parse_entity(&env).unwrap_err()
        };
        assert_eq!(
            with(&|e| e.contract_version = 2),
            ContractError::UnsupportedVersion
        );
        assert_eq!(
            with(&|e| e.entity_type = "conversation_turn".into()),
            ContractError::UnknownEntityType
        );
        assert_eq!(
            with(&|e| e.entity_type = "task".into()),
            ContractError::TaskIsV1
        );
        with(&|e| e.mutation_id = "curto".into());
        with(&|e| e.entity_id = "outro".into());
        with(&|e| e.new_version = 9);
        with(&|e| e.updated_at = "ontem".into());
    }

    #[test]
    fn local_note_converts_without_local_fields() {
        let mut note = Note {
            id: "note-syn-009".into(),
            title: "Reunião sintética".into(),
            title_edited: true,
            start: 1_799_582_400_000,
            end: None,
            app: Some("Teams".into()),
            status: Status::Ready,
            speakers: vec![Speaker {
                id: "s1".into(),
                name: "Eu".into(),
                color: 0,
                is_me: true,
            }],
            lines: vec![Line {
                id: "l1".into(),
                speaker: "s1".into(),
                start: 0.0,
                end: 2.5,
                text: "Começo.".into(),
            }],
            summary: None,
            key_points: vec!["Ponto".into()],
            todos: vec![Todo {
                id: "td1".into(),
                text: "Marcar".into(),
                owner: None,
                due: None,
                done: false,
                task_id: Some("task-local".into()),
            }],
            error: Some("local".into()),
            start_local: "2027-01-10 09:00".into(),
            comments: vec![local_comment("persona")],
            comment_hash: Some("local".into()),
            review: Review::Pending,
            origin: Some("meeting".into()),
            tags: vec!["local-tag".into()],
            task_id: Some("task-local".into()),
            summary_edited: true,
            template_id: Some("local".into()),
            audio_notice: Some("local".into()),
            linked_note_ids: vec!["note-local".into()],
            deleted_at: None,
        };
        let wire = SyncNote::from_local(&note, 3).unwrap();
        let value = serde_json::to_value(&wire).unwrap();
        // Igualdade exata: nenhum campo local aparece.
        assert_eq!(
            value,
            json!({
                "id": "note-syn-009", "title": "Reunião sintética", "title_edited": true,
                "start": 1_799_582_400_000_u64, "end": null,
                "start_local": "2027-01-10 09:00", "app": "Teams", "status": "ready",
                "speakers": [{ "id": "s1", "name": "Eu", "color": 0, "is_me": true }],
                "lines": [{ "id": "l1", "speaker": "s1", "start": 0.0, "end": 2.5,
                            "text": "Começo." }],
                "summary": null, "key_points": ["Ponto"],
                "todos": [{ "id": "td1", "text": "Marcar", "owner": null, "due": null,
                            "done": false }],
                "version": 3, "deleted_at": null
            })
        );
        assert_eq!(
            parse_payload(EntityType::Note, &value).unwrap(),
            SyncPayload::Note(wire)
        );

        for status in [Status::Recording, Status::Processing, Status::Failed] {
            note.status = status;
            assert!(SyncNote::from_local(&note, 3).is_err());
        }
        note.status = Status::Ready;
        note.lines[0].end = f64::NAN;
        assert!(SyncNote::from_local(&note, 3).is_err());
    }

    fn local_comment(author_kind: &str) -> NoteComment {
        NoteComment {
            id: "com-syn-009".into(),
            character_id: "socio_tecnico".into(),
            character_name: "Sócio técnico".into(),
            author_kind: author_kind.into(),
            content: "Quem decide?".into(),
            reply_to_id: None,
            created_at: 1_799_586_120_456,
        }
    }

    #[test]
    fn local_comment_converts_time_and_author() {
        for (local, wire) in [
            ("character", "persona"),
            ("persona", "persona"),
            ("user", "user"),
        ] {
            let comment =
                SyncNoteComment::from_local(&local_comment(local), "note-syn-001", 1).unwrap();
            assert_eq!(
                serde_json::to_value(&comment).unwrap(),
                json!({
                    "id": "com-syn-009", "note_id": "note-syn-001",
                    "character_id": "socio_tecnico", "character_name": "Sócio técnico",
                    "author_kind": wire, "content": "Quem decide?", "reply_to_id": null,
                    "created_at": "2027-01-10T13:02:00.456Z", "version": 1, "deleted_at": null
                })
            );
        }
        assert!(SyncNoteComment::from_local(&local_comment("robot"), "n", 1).is_err());
    }

    #[test]
    fn local_persona_converts_to_snake_case_and_drops_photo_avatar() {
        let mut local: PersonaProfile = serde_json::from_value(json!({
            "id": "p1", "name": "Persona", "identity": "Id", "persona": "Texto",
            "isPrimaryCompanion": true, "avatar": "C:/fotos/retrato.png"
        }))
        .unwrap();
        let wire = SyncPersona::from_local(&local, 2).unwrap();
        let value = serde_json::to_value(&wire).unwrap();
        assert_eq!(
            value,
            json!({
                "id": "p1", "name": "Persona", "persona": "Texto", "tags": [],
                "enabled": true, "avatar": null, "is_primary_companion": true,
                "interest_filter": null, "first_message": null,
                "system_prompt_override": null, "post_history_instructions": null,
                "mes_example": null, "identity": "Id", "user_profile": "", "rules": "",
                "color": local.color.clone(), "version": 2, "deleted_at": null
            })
        );
        assert_eq!(
            parse_payload(EntityType::Persona, &value).unwrap(),
            SyncPayload::Persona(wire)
        );
        local.avatar = Some("asset://characters/p1.png".into());
        let wire = SyncPersona::from_local(&local, 2).unwrap();
        assert_eq!(wire.avatar, local.avatar);
    }

    #[test]
    fn local_preferences_convert_or_are_refused() {
        let mut shortcuts = TodoShortcutSettings::default();
        let wire = TodoShortcutsPreference::from_local(&shortcuts, 1).unwrap();
        assert_eq!(
            serde_json::to_value(&wire).unwrap(),
            json!({
                "id": "todo.shortcuts",
                "enabled_date_shortcuts": ["today", "tomorrow", "inThreeDays", "nextMonday"],
                "time_shortcuts_minutes": [540, 840, 1200],
                "default_alert_minutes": shortcuts.default_alert_minutes,
                "version": 1, "deleted_at": null
            })
        );
        shortcuts.enabled_date_shortcuts.clear();
        assert!(TodoShortcutsPreference::from_local(&shortcuts, 1).is_ok());
        shortcuts.default_alert_minutes = -1;
        assert!(TodoShortcutsPreference::from_local(&shortcuts, 1).is_err());
        shortcuts.default_alert_minutes = 0;
        for times in [
            vec![],
            vec![540, 840],
            vec![1, 2, 3, 4],
            vec![540, 540, 840],
        ] {
            shortcuts.time_shortcuts_minutes = times;
            assert!(TodoShortcutsPreference::from_local(&shortcuts, 1).is_err());
        }

        let mut comments = CommentSettings::default();
        let wire = CommentSettingsPreference::from_local(&comments, 4).unwrap();
        assert_eq!(
            serde_json::to_value(&wire).unwrap(),
            json!({
                "id": "comment.settings", "enable_character_comment": true,
                "max_comment_characters": 15, "version": 4, "deleted_at": null
            })
        );
        for max in [0, 16] {
            comments.max_comment_characters = max;
            assert!(CommentSettingsPreference::from_local(&comments, 4).is_err());
        }
    }
}
