//! Sincronização de conversas com personas (`conversation_turn`, F12-08; `CONTRATO-SYNC.md` §9).
//!
//! Regras:
//! - Só acréscimo (append-only), sem edição nem exclusão.
//! - Deduplicado por `id` (UUID).
//! - `thread_id` deve ser `chat:<character_id>`.
//! - `sender` em `{"user", "persona"}` e `message_type` em `{"chat", "emoji", "action"}`.
//! - Nunca dispara chamada de IA ao receber.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};

use super::store::TaskStore;
use super::sync_store_common::{begin_room_change, load_json_state, persist_json_state};
use super::sync_v11::EntityHandler;
use crate::sync_contract::SyncEnvelopeV11;

pub const CONVERSATIONS_SYNC_SCHEMA_VERSION: u32 = 1;
pub const CONVERSATIONS_SYNC_FILENAME: &str = "sync_conversations_v11.json";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SyncedConversationTurn {
    pub id: String,
    pub thread_id: String,
    pub character_id: String,
    pub sender: String,
    pub message_type: String,
    pub content: String,
    pub created_at: String,
}

impl SyncedConversationTurn {
    pub fn from_payload(payload: &serde_json::Map<String, serde_json::Value>) -> Option<Self> {
        let id = payload.get("id")?.as_str()?.trim().to_string();
        let thread_id = payload.get("thread_id")?.as_str()?.trim().to_string();
        let character_id = payload.get("character_id")?.as_str()?.trim().to_string();
        let sender = payload.get("sender")?.as_str()?.trim().to_string();
        let message_type = payload.get("message_type")?.as_str()?.trim().to_string();
        let content = payload.get("content")?.as_str()?.to_string();
        let created_at = payload.get("created_at")?.as_str()?.trim().to_string();

        if id.is_empty()
            || character_id.is_empty()
            || thread_id != format!("chat:{character_id}")
            || !matches!(sender.as_str(), "user" | "persona")
            || !matches!(message_type.as_str(), "chat" | "emoji" | "action")
            || content.trim().is_empty()
            || created_at.is_empty()
        {
            return None;
        }

        Some(Self {
            id,
            thread_id,
            character_id,
            sender,
            message_type,
            content,
            created_at,
        })
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct ConversationsSyncFileState {
    #[serde(default = "default_schema_version")]
    schema_version: u32,
    #[serde(default)]
    paired_room: Option<String>,
    #[serde(default)]
    last_error: Option<String>,
    #[serde(default)]
    turns: BTreeMap<String, SyncedConversationTurn>,
}

fn default_schema_version() -> u32 {
    CONVERSATIONS_SYNC_SCHEMA_VERSION
}

impl Default for ConversationsSyncFileState {
    fn default() -> Self {
        Self {
            schema_version: CONVERSATIONS_SYNC_SCHEMA_VERSION,
            paired_room: None,
            last_error: None,
            turns: BTreeMap::new(),
        }
    }
}

pub struct ConversationTurnSyncStore {
    dir: PathBuf,
    state: ConversationsSyncFileState,
}

impl ConversationTurnSyncStore {
    pub fn load_at(dir: &Path) -> Self {
        let state = load_json_state(
            dir,
            CONVERSATIONS_SYNC_FILENAME,
            CONVERSATIONS_SYNC_SCHEMA_VERSION,
            |s: &mut ConversationsSyncFileState| &mut s.schema_version,
        );
        Self {
            dir: dir.to_path_buf(),
            state,
        }
    }

    pub fn reload_from_disk(&mut self) {
        *self = Self::load_at(&self.dir);
    }

    fn persist(&self) -> Result<(), String> {
        persist_json_state(&self.dir, CONVERSATIONS_SYNC_FILENAME, &self.state)
    }

    pub fn on_room_changed(&mut self, room: &str) -> Result<(), String> {
        if !begin_room_change(
            &mut self.state.paired_room,
            &mut self.state.last_error,
            room,
        ) {
            return Ok(());
        }
        self.state.turns.clear();
        self.persist()
    }

    pub fn apply_remote(&mut self, envelope: &SyncEnvelopeV11) -> Result<bool, String> {
        let payload = envelope
            .payload
            .as_object()
            .ok_or_else(|| "payload de conversation_turn não é objeto".to_string())?;
        if payload.get("deleted_at").is_some_and(|v| !v.is_null()) {
            return Ok(false);
        }
        let turn = SyncedConversationTurn::from_payload(payload)
            .ok_or_else(|| "payload de conversation_turn inválido".to_string())?;
        if turn.id != envelope.entity_id {
            return Err("id do conversation_turn diverge de entity_id".into());
        }
        if self.state.turns.contains_key(&turn.id) {
            return Ok(false);
        }
        self.state.turns.insert(turn.id.clone(), turn);
        self.persist()?;
        Ok(true)
    }

    pub fn list_for_character(&self, character_id: &str) -> Vec<SyncedConversationTurn> {
        let mut out: Vec<_> = self
            .state
            .turns
            .values()
            .filter(|t| t.character_id == character_id)
            .cloned()
            .collect();
        out.sort_by(|a, b| a.created_at.cmp(&b.created_at));
        out
    }
}

pub struct ConversationTurnSyncHandler {
    store: Arc<Mutex<ConversationTurnSyncStore>>,
}

impl ConversationTurnSyncHandler {
    pub fn new(store: Arc<Mutex<ConversationTurnSyncStore>>) -> Self {
        Self { store }
    }
}

impl EntityHandler for ConversationTurnSyncHandler {
    fn entity_type(&self) -> &'static str {
        "conversation_turn"
    }

    fn apply(
        &self,
        envelope: &SyncEnvelopeV11,
        _seq: u64,
        _now_ms: i64,
        _store: &mut TaskStore,
    ) -> Result<bool, String> {
        self.store.lock().unwrap().apply_remote(envelope)
    }

    fn on_room_changed(&self, room: &str) -> Result<(), String> {
        self.store.lock().unwrap().on_room_changed(room)
    }

    fn reload_from_disk(&self) {
        self.store.lock().unwrap().reload_from_disk();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sync_contract::OriginRole;

    fn temp_dir(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("lumen-f12-08-conv-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn applies_turn_once_and_deduplicates_replay() {
        let dir = temp_dir("dedup");
        let mut store = ConversationTurnSyncStore::load_at(&dir);
        let env = SyncEnvelopeV11 {
            contract_version: 1,
            mutation_id: "mut_conv_00000001".into(),
            device_id: "phone-1".into(),
            origin_role: OriginRole::Phone,
            entity_type: "conversation_turn".into(),
            entity_id: "11111111-1111-4111-8111-111111111111".into(),
            base_version: 0,
            new_version: 1,
            updated_at: "2026-12-28T15:00:00.000Z".into(),
            payload: serde_json::json!({
                "id": "11111111-1111-4111-8111-111111111111",
                "thread_id": "chat:char_1",
                "character_id": "char_1",
                "sender": "user",
                "message_type": "chat",
                "content": "Oi do celular",
                "created_at": "2026-12-28T15:00:00.000Z"
            }),
            chunk: None,
        };

        assert!(store.apply_remote(&env).unwrap());
        assert!(!store.apply_remote(&env).unwrap());
        let turns = store.list_for_character("char_1");
        assert_eq!(turns.len(), 1);
        assert_eq!(turns[0].content, "Oi do celular");

        let _ = std::fs::remove_dir_all(dir);
    }
}
