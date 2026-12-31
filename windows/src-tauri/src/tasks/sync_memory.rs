//! Espelho somente leitura de memória resumida vinda do celular (`memory_entry`, F12-08; `CONTRATO-SYNC.md` §9).
//!
//! Regras:
//! - O celular é a fonte da verdade; o Lumen só lê.
//! - Entradas por persona (`id = "<character_id>:<label>"`) e resumo do usuário (`id = "user:<label>"`).
//! - Versão mais antiga não sobrescreve versão mais nova.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};

use super::store::TaskStore;
use super::sync_store_common::{begin_room_change, load_json_state, persist_json_state};
use super::sync_v11::EntityHandler;
use crate::sync_contract::SyncEnvelopeV11;

pub const MEMORY_SYNC_SCHEMA_VERSION: u32 = 1;
pub const MEMORY_SYNC_FILENAME: &str = "sync_memory_v11.json";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SyncedMemoryEntry {
    pub id: String,
    #[serde(default)]
    pub character_id: Option<String>,
    pub label: String,
    pub content: String,
    pub salience: f64,
    pub created_at: String,
    pub updated_at: String,
    #[serde(default)]
    pub deleted_at: Option<String>,
    pub version: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct MemorySyncFileState {
    #[serde(default = "default_schema_version")]
    schema_version: u32,
    #[serde(default)]
    paired_room: Option<String>,
    #[serde(default)]
    last_error: Option<String>,
    #[serde(default)]
    entries: BTreeMap<String, SyncedMemoryEntry>,
}

fn default_schema_version() -> u32 {
    MEMORY_SYNC_SCHEMA_VERSION
}

impl Default for MemorySyncFileState {
    fn default() -> Self {
        Self {
            schema_version: MEMORY_SYNC_SCHEMA_VERSION,
            paired_room: None,
            last_error: None,
            entries: BTreeMap::new(),
        }
    }
}

pub struct MemoryEntrySyncStore {
    dir: PathBuf,
    state: MemorySyncFileState,
}

impl MemoryEntrySyncStore {
    pub fn load_at(dir: &Path) -> Self {
        let state = load_json_state(
            dir,
            MEMORY_SYNC_FILENAME,
            MEMORY_SYNC_SCHEMA_VERSION,
            |s: &mut MemorySyncFileState| &mut s.schema_version,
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
        persist_json_state(&self.dir, MEMORY_SYNC_FILENAME, &self.state)
    }

    pub fn on_room_changed(&mut self, room: &str) -> Result<(), String> {
        if !begin_room_change(
            &mut self.state.paired_room,
            &mut self.state.last_error,
            room,
        ) {
            return Ok(());
        }
        self.state.entries.clear();
        self.persist()
    }

    pub fn apply_remote(&mut self, envelope: &SyncEnvelopeV11) -> Result<bool, String> {
        let payload = envelope
            .payload
            .as_object()
            .ok_or_else(|| "payload de memory_entry não é objeto".to_string())?;
        let id = payload
            .get("id")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "id de memory_entry ausente".to_string())?;
        if id != envelope.entity_id {
            return Err("id do memory_entry diverge de entity_id".into());
        }

        if let Some(existing) = self.state.entries.get(id) {
            if envelope.new_version <= existing.version {
                return Ok(false);
            }
        }

        if let Some(deleted_at) = payload.get("deleted_at").and_then(|v| v.as_str()) {
            let entry = SyncedMemoryEntry {
                id: id.to_string(),
                character_id: payload
                    .get("character_id")
                    .and_then(|v| v.as_str())
                    .map(String::from),
                label: payload
                    .get("label")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default()
                    .to_string(),
                content: String::new(),
                salience: 0.0,
                created_at: String::new(),
                updated_at: envelope.updated_at.clone(),
                deleted_at: Some(deleted_at.to_string()),
                version: envelope.new_version,
            };
            self.state.entries.insert(id.to_string(), entry);
            self.persist()?;
            return Ok(true);
        }

        let label = payload
            .get("label")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "label de memory_entry ausente".to_string())?;
        let content = payload
            .get("content")
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| "content de memory_entry ausente".to_string())?;
        let salience = payload
            .get("salience")
            .and_then(|v| v.as_f64())
            .unwrap_or(1.0)
            .clamp(0.0, 1.0);
        let created_at = payload
            .get("created_at")
            .and_then(|v| v.as_str())
            .unwrap_or(&envelope.updated_at)
            .to_string();
        let updated_at = payload
            .get("updated_at")
            .and_then(|v| v.as_str())
            .unwrap_or(&envelope.updated_at)
            .to_string();

        let entry = SyncedMemoryEntry {
            id: id.to_string(),
            character_id: payload
                .get("character_id")
                .and_then(|v| v.as_str())
                .map(String::from),
            label: label.to_string(),
            content: content.to_string(),
            salience,
            created_at,
            updated_at,
            deleted_at: None,
            version: envelope.new_version,
        };
        self.state.entries.insert(id.to_string(), entry);
        self.persist()?;
        Ok(true)
    }

    pub fn active_entries(&self) -> Vec<SyncedMemoryEntry> {
        self.state
            .entries
            .values()
            .filter(|e| e.deleted_at.is_none())
            .cloned()
            .collect()
    }
}

pub struct MemoryEntrySyncHandler {
    store: Arc<Mutex<MemoryEntrySyncStore>>,
}

impl MemoryEntrySyncHandler {
    pub fn new(store: Arc<Mutex<MemoryEntrySyncStore>>) -> Self {
        Self { store }
    }
}

impl EntityHandler for MemoryEntrySyncHandler {
    fn entity_type(&self) -> &'static str {
        "memory_entry"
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
            std::env::temp_dir().join(format!("lumen-f12-08-mem-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn mirrors_upsert_ignores_older_version_and_applies_delete() {
        let dir = temp_dir("mirror");
        let mut store = MemoryEntrySyncStore::load_at(&dir);

        let v2 = SyncEnvelopeV11 {
            contract_version: 1,
            mutation_id: "mut_mem_00000002".into(),
            device_id: "phone-1".into(),
            origin_role: OriginRole::Phone,
            entity_type: "memory_entry".into(),
            entity_id: "char_1:rotina".into(),
            base_version: 1,
            new_version: 2,
            updated_at: "2026-12-28T11:00:00.000Z".into(),
            payload: serde_json::json!({
                "id": "char_1:rotina",
                "character_id": "char_1",
                "label": "rotina",
                "content": "Treina às 7h",
                "salience": 0.9,
                "created_at": "2026-12-28T10:00:00.000Z",
                "updated_at": "2026-12-28T11:00:00.000Z"
            }),
            chunk: None,
        };
        assert!(store.apply_remote(&v2).unwrap());
        assert_eq!(store.active_entries().len(), 1);

        let v1_stale = SyncEnvelopeV11 {
            new_version: 1,
            mutation_id: "mut_mem_00000001".into(),
            ..v2.clone()
        };
        assert!(!store.apply_remote(&v1_stale).unwrap());

        let v3_delete = SyncEnvelopeV11 {
            mutation_id: "mut_mem_00000003".into(),
            base_version: 2,
            new_version: 3,
            updated_at: "2026-12-28T12:00:00.000Z".into(),
            payload: serde_json::json!({
                "id": "char_1:rotina",
                "deleted_at": "2026-12-28T12:00:00.000Z"
            }),
            ..v2
        };
        assert!(store.apply_remote(&v3_delete).unwrap());
        assert!(store.active_entries().is_empty());

        let _ = std::fs::remove_dir_all(dir);
    }
}
