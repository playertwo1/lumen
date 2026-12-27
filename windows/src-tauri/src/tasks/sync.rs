//! Motor de sincronização de tarefas v1 (`Todo/sync.json`, caixa `coucou-mailbox/v1`).
//! Implementa outbox local-first com coalescência, pull/ack/push idempotente,
//! quarentena, contagem de mensagens venenosas sem logar segredos/conteúdo e
//! reconciliação simétrica de 3 vias com resolução manual de conflitos de texto livre.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fs;
use std::path::PathBuf;

use ring::digest;
use ring::rand::{SecureRandom, SystemRandom};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::model::{normalize_tags, TodoItem, TodoSubtask, TODO_TIME_ZONE};
use super::store::{write_atomic, TaskStore};
#[cfg(test)]
use crate::phone_link::relay_client::MailboxEnvelopeItem;
use crate::phone_link::relay_client::{
    self, Credentials, MailboxAckResponse, MailboxHttpError, MailboxListResponse,
    MailboxPostOutcome, MailboxStatsResponse, Target,
};
use crate::phone_link::relay_crypto::MailboxRole;
#[cfg(test)]
use crate::phone_link::relay_crypto::{k_mailbox, open_mailbox, seal_mailbox};
use crate::whatsapp::gateway::{iso_utc, rfc3339_ms};

pub const SYNC_SCHEMA_VERSION: u32 = 1;
pub const NINETY_DAYS_MS: i64 = 90 * 86_400 * 1000;
const PULL_PAGE_LIMIT: u32 = 100;
const OUTBOX_PERSIST_BATCH_SIZE: usize = 50;

const KNOWN_TASK_KEYS: &[&str] = &[
    "id",
    "text",
    "due",
    "due_date",
    "due_time",
    "time_zone",
    "alert_minutes",
    "priority",
    "tags",
    "subtasks",
    "recurrence",
    "series_id",
    "done",
    "created_at",
    "done_at",
    "snoozed_until",
    "source",
    "source_stale",
    "original_due_date",
    "rollover_count",
    "last_rollover_at",
    "version",
    "deleted_at",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TaskSyncState {
    LocalOnly,
    SavedOnPc,
    WaitingPhone,
    Synced,
    Revoked,
    Error,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct TaskTextConflict {
    pub id: String,
    pub entity_id: String,
    pub field: String,
    pub local_text: String,
    pub remote_text: String,
    pub winner_side: String,
    pub winner_text: String,
    pub loser_text: String,
    pub local_updated_at: String,
    pub remote_updated_at: String,
    pub conflict_state: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct TaskSyncStatus {
    pub state: TaskSyncState,
    pub paired: bool,
    pub device_id: String,
    pub pending_outbox: usize,
    pub pending_peer: Option<u64>,
    pub last_synced_at: Option<String>,
    pub last_error: Option<String>,
    pub quarantined_count: usize,
    pub poison_count: u32,
    pub revoked: bool,
    pub conflicts: Vec<TaskTextConflict>,
    pub unsynced_item_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SyncEnvelope {
    pub contract_version: u32,
    pub mutation_id: String,
    pub device_id: String,
    pub origin_role: String,
    pub entity_type: String,
    pub entity_id: String,
    pub base_version: u32,
    pub new_version: u32,
    pub updated_at: String,
    pub payload: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct OutboxEntry {
    pub envelope: SyncEnvelope,
    pub queued_at: String,
    #[serde(default)]
    pub attempts: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AppliedMutation {
    pub mutation_id: String,
    pub applied_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct ItemSyncMeta {
    pub last_updated_at: String,
    pub last_device_id: String,
    #[serde(default)]
    pub unsynced: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct QuarantinedEnvelope {
    pub seq: u64,
    pub received_at: String,
    pub raw: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct SyncFileState {
    #[serde(default = "default_schema_version")]
    schema_version: u32,
    #[serde(default)]
    device_id: String,
    #[serde(default)]
    paired_room: Option<String>,
    #[serde(default)]
    last_pc_seq: u64,
    #[serde(default)]
    outbox: Vec<OutboxEntry>,
    #[serde(default)]
    applied_mutations: Vec<AppliedMutation>,
    #[serde(default)]
    base_copies: BTreeMap<String, TodoItem>,
    #[serde(default)]
    extra_fields: BTreeMap<String, BTreeMap<String, Value>>,
    #[serde(default)]
    item_meta: BTreeMap<String, ItemSyncMeta>,
    #[serde(default)]
    conflicts: BTreeMap<String, TaskTextConflict>,
    #[serde(default)]
    quarantine: Vec<QuarantinedEnvelope>,
    #[serde(default)]
    poison_count: u32,
    #[serde(default)]
    pending_peer: Option<u64>,
    #[serde(default)]
    revoked: bool,
    #[serde(default)]
    last_synced_at: Option<String>,
    #[serde(default)]
    last_error: Option<String>,
}

fn default_schema_version() -> u32 {
    SYNC_SCHEMA_VERSION
}

impl SyncFileState {
    fn new_with_device(device_id: String) -> Self {
        Self {
            schema_version: SYNC_SCHEMA_VERSION,
            device_id,
            paired_room: None,
            last_pc_seq: 0,
            outbox: Vec::new(),
            applied_mutations: Vec::new(),
            base_copies: BTreeMap::new(),
            extra_fields: BTreeMap::new(),
            item_meta: BTreeMap::new(),
            conflicts: BTreeMap::new(),
            quarantine: Vec::new(),
            poison_count: 0,
            pending_peer: None,
            revoked: false,
            last_synced_at: None,
            last_error: None,
        }
    }
}

pub struct SyncStore {
    dir: PathBuf,
    state: SyncFileState,
    #[cfg(test)]
    persist_count: std::sync::atomic::AtomicUsize,
}

impl SyncStore {
    pub fn load_at(dir: PathBuf) -> Self {
        let _ = fs::create_dir_all(&dir);
        let path = dir.join("sync.json");
        let mut needs_persist = false;
        let mut state = match fs::read(&path)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<SyncFileState>(&bytes).ok())
        {
            Some(s) => s,
            None => {
                needs_persist = true;
                SyncFileState::new_with_device(new_uuid_v4())
            }
        };
        if state.schema_version == 0 {
            state.schema_version = SYNC_SCHEMA_VERSION;
            needs_persist = true;
        }
        if state.device_id.trim().is_empty() {
            state.device_id = new_uuid_v4();
            needs_persist = true;
        }
        let store = Self {
            dir,
            state,
            #[cfg(test)]
            persist_count: std::sync::atomic::AtomicUsize::new(0),
        };
        if needs_persist {
            let _ = store.persist();
        }
        store
    }

    #[cfg(test)]
    pub fn device_id(&self) -> &str {
        &self.state.device_id
    }

    #[cfg(test)]
    pub fn persist_count(&self) -> usize {
        self.persist_count
            .load(std::sync::atomic::Ordering::Relaxed)
    }

    pub fn last_pc_seq(&self) -> u64 {
        self.state.last_pc_seq
    }

    pub fn is_revoked(&self) -> bool {
        self.state.revoked
    }

    pub fn outbox(&self) -> &[OutboxEntry] {
        &self.state.outbox
    }

    pub fn conflict(&self, conflict_id: &str) -> Option<&TaskTextConflict> {
        self.state.conflicts.get(conflict_id)
    }

    #[cfg(test)]
    pub fn quarantined(&self) -> &[QuarantinedEnvelope] {
        &self.state.quarantine
    }

    #[cfg_attr(not(test), expect(dead_code, reason = "F12-06: só o motor v1.1 usa"))]
    pub fn device_id_str(&self) -> &str {
        &self.state.device_id
    }

    #[cfg_attr(not(test), expect(dead_code, reason = "F12-06: só o motor v1.1 usa"))]
    pub(crate) fn quarantined_slice(&self) -> &[QuarantinedEnvelope] {
        &self.state.quarantine
    }

    /// Adiciona à quarentena sem registrar `mutation_id` em `applied_mutations`
    /// (F12-06b, §9.1: o envelope pode ser reaplicado quando um handler for registrado).
    #[cfg_attr(not(test), expect(dead_code, reason = "F12-06: só o motor v1.1 usa"))]
    pub(crate) fn push_quarantine_without_applied(
        &mut self,
        seq: u64,
        mutation_id: Option<&str>,
        raw: Value,
        now_ms: i64,
    ) -> bool {
        if let Some(mid) = mutation_id {
            let already_quarantined = self
                .state
                .quarantine
                .iter()
                .any(|q| q.raw.get("mutation_id").and_then(Value::as_str) == Some(mid));
            if already_quarantined {
                return false;
            }
        }
        self.state.quarantine.push(QuarantinedEnvelope {
            seq,
            received_at: iso_utc(now_ms),
            raw,
        });
        true
    }

    /// Remove da quarentena as entradas nos índices informados (em qualquer ordem).
    #[cfg_attr(not(test), expect(dead_code, reason = "F12-06: só o motor v1.1 usa"))]
    pub(crate) fn remove_quarantine_indices(&mut self, indices: &[usize]) -> bool {
        if indices.is_empty() {
            return false;
        }
        let drop_set: HashSet<usize> = indices.iter().copied().collect();
        let before = self.state.quarantine.len();
        let mut idx = 0usize;
        self.state.quarantine.retain(|_| {
            let keep = !drop_set.contains(&idx);
            idx += 1;
            keep
        });
        self.state.quarantine.len() != before
    }

    #[cfg_attr(not(test), expect(dead_code, reason = "F12-06: só o motor v1.1 usa"))]
    pub(crate) fn bump_poison_count(&mut self) {
        self.state.poison_count = self.state.poison_count.saturating_add(1);
    }

    pub fn status(&self, paired: bool) -> TaskSyncStatus {
        let mut unsynced: BTreeSet<String> = self
            .state
            .item_meta
            .iter()
            .filter_map(|(id, meta)| meta.unsynced.then_some(id.clone()))
            .collect();
        for entry in &self.state.outbox {
            unsynced.insert(entry.envelope.entity_id.clone());
        }
        let unsynced_item_ids: Vec<String> = unsynced.into_iter().collect();
        let revoked = paired && self.state.revoked;
        let last_error = if paired && !revoked {
            self.state.last_error.clone()
        } else {
            None
        };
        let state = if !paired {
            TaskSyncState::LocalOnly
        } else if revoked {
            TaskSyncState::Revoked
        } else if last_error.is_some() {
            TaskSyncState::Error
        } else if !self.state.outbox.is_empty() {
            TaskSyncState::SavedOnPc
        } else if self.state.pending_peer.is_some_and(|n| n > 0) {
            TaskSyncState::WaitingPhone
        } else if self.state.pending_peer == Some(0) && unsynced_item_ids.is_empty() {
            TaskSyncState::Synced
        } else {
            TaskSyncState::SavedOnPc
        };

        TaskSyncStatus {
            state,
            paired,
            device_id: self.state.device_id.clone(),
            pending_outbox: self.state.outbox.len(),
            pending_peer: if paired {
                self.state.pending_peer
            } else {
                None
            },
            last_synced_at: self.state.last_synced_at.clone(),
            last_error,
            quarantined_count: self.state.quarantine.len(),
            poison_count: self.state.poison_count,
            revoked,
            conflicts: self.state.conflicts.values().cloned().collect(),
            unsynced_item_ids,
        }
    }

    /// Detecta troca de sala/pareamento (armazenando apenas o digest SHA-256 de `room`, nunca a sala em claro)
    /// e enfileira o snapshot das tarefas locais atuais (ou tombstones < 90d) na outbox da nova sala.
    pub fn ensure_room(
        &mut self,
        room: &str,
        all_items: &[TodoItem],
        now_ms: i64,
    ) -> Result<bool, String> {
        let tag = room_tag(room);
        if self.state.paired_room.as_deref() == Some(tag.as_str()) {
            return Ok(false);
        }
        let had_previous = self.state.paired_room.is_some();
        self.state.paired_room = Some(tag);
        self.state.last_pc_seq = 0;
        self.state.revoked = false;
        self.state.pending_peer = None;
        self.state.last_error = None;
        if had_previous {
            self.state.outbox.clear();
            self.state.applied_mutations.clear();
            self.state.base_copies.clear();
            self.state.conflicts.clear();
            self.state.item_meta.clear();
        }
        for item in all_items {
            if !should_sync_in_snapshot(item, now_ms) {
                continue;
            }
            if !had_previous
                && self
                    .state
                    .outbox
                    .iter()
                    .any(|e| e.envelope.entity_id == item.id)
            {
                if let Some(meta) = self.state.item_meta.get_mut(&item.id) {
                    meta.unsynced = true;
                }
                continue;
            }
            self.push_outbox_entry(item, 0, now_ms);
        }
        self.persist()?;
        Ok(true)
    }

    /// Enfileira mutação local na outbox (coalescendo por `entity_id` mantendo o primeiro `base_version`)
    /// e persiste `sync.json` antes de qualquer comunicação de rede.
    pub fn enqueue_local_mutation(
        &mut self,
        item: &TodoItem,
        base_version: u32,
        now_ms: i64,
    ) -> Result<(), String> {
        self.push_outbox_entry(item, base_version, now_ms);
        self.state.pending_peer = None;
        self.persist()
    }

    /// Enfileira várias mutações locais na outbox e persiste `sync.json` uma única vez.
    pub fn enqueue_local_mutations(
        &mut self,
        mutations: &[(u32, TodoItem)],
        now_ms: i64,
    ) -> Result<(), String> {
        if mutations.is_empty() {
            return Ok(());
        }
        for (base_version, item) in mutations {
            self.push_outbox_entry(item, *base_version, now_ms);
        }
        self.state.pending_peer = None;
        self.persist()
    }

    pub fn remove_conflict(&mut self, conflict_id: &str) -> Result<bool, String> {
        let removed = self.state.conflicts.remove(conflict_id).is_some();
        if removed {
            self.persist()?;
        }
        Ok(removed)
    }

    /// J10.7: a lápide fica enquanto está na outbox ou tem conflito aberto.
    pub fn holds_item(&self, entity_id: &str) -> bool {
        self.state
            .outbox
            .iter()
            .any(|e| e.envelope.entity_id == entity_id)
            || self
                .state
                .conflicts
                .values()
                .any(|c| c.entity_id == entity_id)
    }

    /// J10.7: o estado do sync que só servia à lápide que saiu.
    pub fn forget_items(&mut self, ids: &[String]) -> Result<(), String> {
        if ids.is_empty() {
            return Ok(());
        }
        for id in ids {
            self.state.base_copies.remove(id);
            self.state.extra_fields.remove(id);
            self.state.item_meta.remove(id);
        }
        self.persist()
    }

    pub fn clear_conflicts_for_entity(&mut self, entity_id: &str) {
        self.state.conflicts.retain(|_, c| c.entity_id != entity_id);
    }

    fn push_outbox_entry(&mut self, item: &TodoItem, base_version: u32, now_ms: i64) {
        let updated_at = iso_utc(now_ms);
        let payload = serialize_task_payload(item, self.state.extra_fields.get(&item.id));
        let mutation_id = new_uuid_v4();

        if let Some(existing) = self
            .state
            .outbox
            .iter_mut()
            .find(|e| e.envelope.entity_id == item.id)
        {
            existing.envelope.mutation_id = mutation_id;
            existing.envelope.new_version = item.version;
            existing.envelope.updated_at = updated_at.clone();
            existing.envelope.payload = payload;
            existing.queued_at = updated_at.clone();
            existing.attempts = 0;
        } else {
            self.state.outbox.push(OutboxEntry {
                envelope: SyncEnvelope {
                    contract_version: 1,
                    mutation_id,
                    device_id: self.state.device_id.clone(),
                    origin_role: "pc".to_string(),
                    entity_type: "task".to_string(),
                    entity_id: item.id.clone(),
                    base_version,
                    new_version: item.version,
                    updated_at: updated_at.clone(),
                    payload,
                },
                queued_at: updated_at.clone(),
                attempts: 0,
            });
        }

        self.state.item_meta.insert(
            item.id.clone(),
            ItemSyncMeta {
                last_updated_at: updated_at,
                last_device_id: self.state.device_id.clone(),
                unsynced: true,
            },
        );
    }

    fn replace_outbox_with_merged(
        &mut self,
        merged: &TodoItem,
        merged_extras: &BTreeMap<String, Value>,
        base_version: u32,
        now_ms: i64,
    ) {
        self.state
            .outbox
            .retain(|e| e.envelope.entity_id != merged.id);
        self.set_extra_fields(&merged.id, merged_extras.clone());
        self.push_outbox_entry(merged, base_version, now_ms);
    }

    fn set_extra_fields(&mut self, id: &str, extras: BTreeMap<String, Value>) {
        if extras.is_empty() {
            self.state.extra_fields.remove(id);
        } else {
            self.state.extra_fields.insert(id.to_string(), extras);
        }
    }

    fn has_applied(&self, mutation_id: &str) -> bool {
        self.state
            .applied_mutations
            .iter()
            .any(|m| m.mutation_id == mutation_id)
    }

    fn record_applied(&mut self, mutation_id: String, now_ms: i64) {
        if !self.has_applied(&mutation_id) {
            self.state.applied_mutations.push(AppliedMutation {
                mutation_id,
                applied_at: iso_utc(now_ms),
            });
        }
    }

    fn prune_applied_mutations(&mut self, now_ms: i64) {
        self.state.applied_mutations.retain(|entry| {
            rfc3339_ms(Some(&entry.applied_at))
                .map(|ms| now_ms.saturating_sub(ms) <= NINETY_DAYS_MS)
                .unwrap_or(true)
        });
    }

    pub(crate) fn set_last_pc_seq(&mut self, seq: u64) -> Result<(), String> {
        if seq > self.state.last_pc_seq {
            self.state.last_pc_seq = seq;
            self.persist()?;
        }
        Ok(())
    }

    pub(crate) fn mark_outbox_sent_in_memory(&mut self, mutation_id: &str, sent_item: TodoItem) {
        if self
            .state
            .outbox
            .first()
            .is_some_and(|e| e.envelope.mutation_id == mutation_id)
        {
            self.state.outbox.remove(0);
            self.state
                .base_copies
                .insert(sent_item.id.clone(), sent_item);
        } else if let Some(entry) = self
            .state
            .outbox
            .iter_mut()
            .find(|e| e.envelope.entity_id == sent_item.id)
        {
            // Se o usuário editou a mesma tarefa enquanto o POST estava em voo, o próximo envio parte da versão já entregue.
            entry.envelope.base_version = sent_item.version;
            self.state
                .base_copies
                .insert(sent_item.id.clone(), sent_item);
        }
    }

    pub(crate) fn increment_outbox_attempt(&mut self, mutation_id: &str) -> Result<(), String> {
        if let Some(entry) = self
            .state
            .outbox
            .iter_mut()
            .find(|e| e.envelope.mutation_id == mutation_id)
        {
            entry.attempts = entry.attempts.saturating_add(1);
            self.persist()?;
        }
        Ok(())
    }

    pub(crate) fn apply_stats(
        &mut self,
        stats: &MailboxStatsResponse,
        now_ms: i64,
    ) -> Result<(), String> {
        self.state.pending_peer = Some(stats.pending_phone);
        self.state.revoked = stats.revoked;
        self.state.last_error = None;
        if self.state.outbox.is_empty() && stats.pending_phone == 0 && !stats.revoked {
            for meta in self.state.item_meta.values_mut() {
                meta.unsynced = false;
            }
            self.state.last_synced_at = Some(iso_utc(now_ms));
        }
        self.persist()
    }

    pub(crate) fn set_error(&mut self, msg: String) -> Result<(), String> {
        self.state.last_error = Some(msg);
        self.persist()
    }

    pub(crate) fn set_revoked(&mut self) -> Result<(), String> {
        self.state.revoked = true;
        self.state.last_error = None;
        self.persist()
    }

    pub fn persist(&self) -> Result<(), String> {
        #[cfg(test)]
        self.persist_count
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let bytes = serde_json::to_vec_pretty(&self.state).map_err(|e| e.to_string())?;
        write_atomic(&self.dir.join("sync.json"), &bytes)
    }
}

pub trait MailboxTransport: Send + Sync {
    fn post(
        &self,
        target: &Target,
        creds: &Credentials,
        to: MailboxRole,
        msg_id: &str,
        body: &[u8],
    ) -> Result<MailboxPostOutcome, MailboxHttpError>;

    fn list(
        &self,
        target: &Target,
        creds: &Credentials,
        for_role: MailboxRole,
        after_seq: u64,
        limit: u32,
    ) -> Result<MailboxListResponse, MailboxHttpError>;

    fn ack(
        &self,
        target: &Target,
        creds: &Credentials,
        for_role: MailboxRole,
        upto_seq: u64,
    ) -> Result<MailboxAckResponse, MailboxHttpError>;

    fn stats(
        &self,
        target: &Target,
        creds: &Credentials,
    ) -> Result<MailboxStatsResponse, MailboxHttpError>;
}

#[derive(Default, Clone, Copy)]
pub struct RelayMailboxTransport;

impl MailboxTransport for RelayMailboxTransport {
    fn post(
        &self,
        target: &Target,
        creds: &Credentials,
        to: MailboxRole,
        msg_id: &str,
        body: &[u8],
    ) -> Result<MailboxPostOutcome, MailboxHttpError> {
        relay_client::mailbox_post(target, creds, to, msg_id, body)
    }

    fn list(
        &self,
        target: &Target,
        creds: &Credentials,
        for_role: MailboxRole,
        after_seq: u64,
        limit: u32,
    ) -> Result<MailboxListResponse, MailboxHttpError> {
        relay_client::mailbox_list(target, creds, for_role, after_seq, limit)
    }

    fn ack(
        &self,
        target: &Target,
        creds: &Credentials,
        for_role: MailboxRole,
        upto_seq: u64,
    ) -> Result<MailboxAckResponse, MailboxHttpError> {
        relay_client::mailbox_ack(target, creds, for_role, upto_seq)
    }

    fn stats(
        &self,
        target: &Target,
        creds: &Credentials,
    ) -> Result<MailboxStatsResponse, MailboxHttpError> {
        relay_client::mailbox_stats(target, creds)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SyncPauseReason {
    Revoked,
    Fatal,
    Backoff,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SyncCycleOutcome {
    pub changed_tasks: bool,
    pub dismiss_ids: Vec<String>,
    pub pause: Option<SyncPauseReason>,
    pub status_changed: bool,
}

#[cfg_attr(not(test), expect(dead_code, reason = "F12-06: só o motor v1.1 usa"))]
pub(crate) const PULL_PAGE_LIMIT_V1: u32 = PULL_PAGE_LIMIT;
#[cfg_attr(not(test), expect(dead_code, reason = "F12-06: só o motor v1.1 usa"))]
pub(crate) const OUTBOX_PERSIST_BATCH_SIZE_V1: usize = OUTBOX_PERSIST_BATCH_SIZE;

#[allow(clippy::large_enum_variant)]
pub(crate) enum PulledItem {
    Poison {
        seq: u64,
    },
    Quarantine {
        seq: u64,
        mutation_id: Option<String>,
        raw: Value,
    },
    Task {
        seq: u64,
        envelope: SyncEnvelope,
        item: TodoItem,
        extra_fields: BTreeMap<String, Value>,
    },
}

/// Executa um ciclo completo (`pull` → aplicação atômica → `ack` contíguo → `push` FIFO → `stats`),
/// sem nunca manter `local_lock` travado durante chamadas de rede.
#[cfg(test)]
pub fn run_sync_cycle<F, R>(
    target: &Target,
    creds: &Credentials,
    transport: &dyn MailboxTransport,
    now_ms: i64,
    mut with_local: F,
) -> Result<SyncCycleOutcome, String>
where
    F: FnMut(
            &mut dyn FnMut(&mut TaskStore, &mut SyncStore) -> Result<(), String>,
        ) -> Result<R, String>
        + Sync
        + Send,
{
    let mut after_seq = 0u64;
    let mut already_revoked = false;
    let mut status_changed = false;

    with_local(&mut |store, sync| {
        status_changed = sync.ensure_room(&creds.room, store.all_items(), now_ms)?;
        after_seq = sync.last_pc_seq();
        already_revoked = sync.is_revoked();
        Ok(())
    })?;

    if already_revoked {
        return Ok(SyncCycleOutcome {
            changed_tasks: false,
            dismiss_ids: Vec::new(),
            pause: Some(SyncPauseReason::Revoked),
            status_changed,
        });
    }

    let km = k_mailbox(&creds.key);
    let mut any_changed_tasks = false;
    let mut all_dismiss_ids = Vec::new();

    // 1) Pull + aplicação atômica + ack contíguo
    loop {
        let list = match transport.list(target, creds, MailboxRole::Pc, after_seq, PULL_PAGE_LIMIT)
        {
            Ok(resp) => resp,
            Err(err) => {
                let mut res = record_http_error(err, &mut with_local)?;
                res.changed_tasks |= any_changed_tasks;
                res.dismiss_ids.extend(all_dismiss_ids);
                return Ok(res);
            }
        };
        if list.messages.is_empty() {
            break;
        }
        let mut sorted = list.messages;
        sorted.sort_by_key(|m| m.seq);
        let count_in_page = sorted.len() as u64;
        let pulled = decrypt_and_parse_batch(&km, &creds.room, sorted);

        let mut max_seq = after_seq;
        let mut batch_changed = false;
        let mut batch_dismiss = Vec::new();

        with_local(&mut |store, sync| {
            let outcome = apply_pulled_batch(store, sync, &pulled, now_ms)?;
            max_seq = outcome.max_seq.max(after_seq);
            batch_changed = outcome.changed_tasks;
            batch_dismiss = outcome.dismiss_ids;
            Ok(())
        })?;

        if batch_changed {
            any_changed_tasks = true;
        }
        all_dismiss_ids.extend(batch_dismiss);

        if max_seq > after_seq {
            match transport.ack(target, creds, MailboxRole::Pc, max_seq) {
                Ok(_) => {
                    with_local(&mut |_, sync| sync.set_last_pc_seq(max_seq))?;
                    after_seq = max_seq;
                }
                Err(err) => {
                    let mut res = record_http_error(err, &mut with_local)?;
                    res.changed_tasks |= any_changed_tasks;
                    res.dismiss_ids.extend(all_dismiss_ids);
                    return Ok(res);
                }
            }
        } else {
            break;
        }

        if count_in_page < u64::from(PULL_PAGE_LIMIT) && list.pending_count <= count_in_page {
            break;
        }
    }

    // 2) Push FIFO da outbox (persiste em lote a cada 50 itens ou no encerramento/erro)
    let mut outbox_dirty = false;
    let mut sent_since_persist = 0usize;
    loop {
        let mut front: Option<OutboxEntry> = None;
        with_local(&mut |_, sync| {
            if !sync.is_revoked() {
                front = sync.outbox().first().cloned();
            }
            Ok(())
        })?;
        let Some(entry) = front else { break };

        let json = match serde_json::to_string(&entry.envelope) {
            Ok(json) => json,
            Err(err) => {
                if outbox_dirty {
                    with_local(&mut |_, sync| sync.persist())?;
                }
                return Err(err.to_string());
            }
        };
        let sealed = match seal_mailbox(&km, &creds.room, MailboxRole::Phone, &json) {
            Ok(bytes) => bytes,
            Err(_) => {
                with_local(&mut |_, sync| {
                    sync.increment_outbox_attempt(&entry.envelope.mutation_id)?;
                    sync.set_error(
                        "Uma tarefa excedeu o limite de 64 KiB para sincronização.".into(),
                    )
                })?;
                return Ok(SyncCycleOutcome {
                    changed_tasks: any_changed_tasks,
                    dismiss_ids: all_dismiss_ids,
                    pause: Some(SyncPauseReason::Fatal),
                    status_changed: true,
                });
            }
        };

        match transport.post(
            target,
            creds,
            MailboxRole::Phone,
            &entry.envelope.mutation_id,
            &sealed,
        ) {
            Ok(_) => {
                let sent_item: TodoItem =
                    match serde_json::from_value(entry.envelope.payload.clone()) {
                        Ok(item) => item,
                        Err(err) => {
                            if outbox_dirty {
                                with_local(&mut |_, sync| sync.persist())?;
                            }
                            return Err(err.to_string());
                        }
                    };
                sent_since_persist += 1;
                let mut flushed = false;
                with_local(&mut |_, sync| {
                    sync.mark_outbox_sent_in_memory(&entry.envelope.mutation_id, sent_item.clone());
                    if sent_since_persist >= OUTBOX_PERSIST_BATCH_SIZE && !sync.outbox().is_empty()
                    {
                        sync.persist()?;
                        flushed = true;
                    }
                    Ok(())
                })?;
                if flushed {
                    outbox_dirty = false;
                    sent_since_persist = 0;
                } else {
                    outbox_dirty = true;
                }
            }
            Err(err) => {
                with_local(&mut |_, sync| {
                    sync.increment_outbox_attempt(&entry.envelope.mutation_id)
                })?;
                let mut res = record_http_error(err, &mut with_local)?;
                res.changed_tasks |= any_changed_tasks;
                res.dismiss_ids.extend(all_dismiss_ids);
                return Ok(res);
            }
        }
    }

    // 3) Stats para decidir "Sincronizado" estrito
    match transport.stats(target, creds) {
        Ok(stats) => {
            with_local(&mut |_, sync| sync.apply_stats(&stats, now_ms))?;
            Ok(SyncCycleOutcome {
                changed_tasks: any_changed_tasks,
                dismiss_ids: all_dismiss_ids,
                pause: if stats.revoked {
                    Some(SyncPauseReason::Revoked)
                } else {
                    None
                },
                status_changed: true,
            })
        }
        Err(err) => {
            let mut res = record_http_error(err, &mut with_local)?;
            res.changed_tasks |= any_changed_tasks;
            res.dismiss_ids.extend(all_dismiss_ids);
            Ok(res)
        }
    }
}

#[cfg(test)]
fn record_http_error<F, R>(
    err: MailboxHttpError,
    with_local: &mut F,
) -> Result<SyncCycleOutcome, String>
where
    F: FnMut(
        &mut dyn FnMut(&mut TaskStore, &mut SyncStore) -> Result<(), String>,
    ) -> Result<R, String>,
{
    let pause = match &err {
        MailboxHttpError::Revoked => SyncPauseReason::Revoked,
        MailboxHttpError::Unauthorized
        | MailboxHttpError::Forbidden
        | MailboxHttpError::PayloadTooLarge => SyncPauseReason::Fatal,
        MailboxHttpError::RateLimited
        | MailboxHttpError::MailboxFull
        | MailboxHttpError::BadRequest(_)
        | MailboxHttpError::Transport(_) => SyncPauseReason::Backoff,
    };
    with_local(&mut |_, sync| {
        if pause == SyncPauseReason::Revoked {
            sync.set_revoked()
        } else {
            sync.set_error(safe_http_error(&err))
        }
    })?;
    Ok(SyncCycleOutcome {
        changed_tasks: false,
        dismiss_ids: Vec::new(),
        pause: Some(pause),
        status_changed: true,
    })
}

pub fn safe_http_error(err: &MailboxHttpError) -> String {
    match err {
        MailboxHttpError::Unauthorized => "Credencial de acesso ao relay recusada (401).".into(),
        MailboxHttpError::Forbidden => "Chave da sala incompatível com o relay (403).".into(),
        MailboxHttpError::Revoked => "Pareamento revogado na caixa de correio (410).".into(),
        MailboxHttpError::PayloadTooLarge => {
            "Uma tarefa excedeu o limite de 64 KiB da caixa de correio (413).".into()
        }
        MailboxHttpError::MailboxFull => {
            "Caixa de correio cheia no relay (507). Aguarde o celular sincronizar.".into()
        }
        MailboxHttpError::RateLimited => {
            "Muitas requisições ao relay (429). Tentaremos novamente em instantes.".into()
        }
        MailboxHttpError::BadRequest(_) => "Requisição recusada pelo relay (400).".into(),
        MailboxHttpError::Transport(detail) => {
            if detail.contains("timeout") {
                "Tempo esgotado ao conectar ao relay.".into()
            } else if detail.contains("unreachable") {
                "Relay inacessível no momento.".into()
            } else {
                "Erro de comunicação com o relay.".into()
            }
        }
    }
}

#[cfg(test)]
fn decrypt_and_parse_batch(
    km: &crate::phone_link::relay_crypto::Secret32,
    room: &str,
    items: Vec<MailboxEnvelopeItem>,
) -> Vec<PulledItem> {
    let mut out = Vec::with_capacity(items.len());
    for msg in items {
        let Ok(json_text) = open_mailbox(km, room, MailboxRole::Pc, &msg.payload) else {
            out.push(PulledItem::Poison { seq: msg.seq });
            continue;
        };
        out.push(parse_pulled_json(msg.seq, &json_text));
    }
    out
}

pub(crate) fn parse_pulled_json(seq: u64, json_text: &str) -> PulledItem {
    let Ok(val) = serde_json::from_str::<Value>(json_text) else {
        return PulledItem::Poison { seq };
    };
    let Some(obj) = val.as_object() else {
        return PulledItem::Poison { seq };
    };
    let Some(cv) = obj.get("contract_version").and_then(|v| v.as_u64()) else {
        return PulledItem::Poison { seq };
    };
    if cv == 0 {
        return PulledItem::Poison { seq };
    }
    let mutation_id = obj
        .get("mutation_id")
        .and_then(|v| v.as_str())
        .map(str::to_string);
    if cv > 1 {
        return PulledItem::Quarantine {
            seq,
            mutation_id,
            raw: val,
        };
    }
    let Some(entity_type) = obj.get("entity_type").and_then(|v| v.as_str()) else {
        return PulledItem::Poison { seq };
    };
    if entity_type != "task" {
        return PulledItem::Quarantine {
            seq,
            mutation_id,
            raw: val,
        };
    }
    let Ok(envelope) = serde_json::from_value::<SyncEnvelope>(val) else {
        return PulledItem::Poison { seq };
    };
    if envelope.mutation_id.trim().is_empty()
        || envelope.device_id.trim().is_empty()
        || envelope.entity_id.trim().is_empty()
        || envelope.new_version == 0
    {
        return PulledItem::Poison { seq };
    }
    let Some(payload_obj) = envelope.payload.as_object() else {
        return PulledItem::Poison { seq };
    };
    let Ok(mut item) = serde_json::from_value::<TodoItem>(envelope.payload.clone()) else {
        return PulledItem::Poison { seq };
    };
    if item.id != envelope.entity_id || item.version != envelope.new_version {
        return PulledItem::Poison { seq };
    }
    if item.time_zone.trim().is_empty() {
        item.time_zone = TODO_TIME_ZONE.to_string();
    }
    let mut extra_fields = BTreeMap::new();
    for (k, v) in payload_obj {
        if !KNOWN_TASK_KEYS.contains(&k.as_str()) {
            extra_fields.insert(k.clone(), v.clone());
        }
    }
    PulledItem::Task {
        seq,
        envelope,
        item,
        extra_fields,
    }
}

/// Helper puro que decide se um lembrete ativo no PC deve ser dispensado
/// após uma alteração remota puxada da caixa de correio (AC-08 e T05).
pub fn should_dismiss_reminder_on_remote_change(
    old_item: Option<&TodoItem>,
    new_item: &TodoItem,
) -> bool {
    if new_item.done || new_item.is_tombstoned() {
        return true;
    }
    if !new_item.has_alarm_time() {
        return old_item.is_some_and(|o| o.has_alarm_time());
    }
    match old_item {
        None => new_item.snoozed_until.is_some(),
        Some(old) => {
            let became_done = new_item.done && !old.done;
            let became_deleted = new_item.is_tombstoned() && !old.is_tombstoned();
            let snooze_changed = new_item.snoozed_until != old.snoozed_until;
            let schedule_changed = old.has_alarm_time()
                && (new_item.due_date != old.due_date
                    || new_item.due_time != old.due_time
                    || new_item.time_zone != old.time_zone
                    || new_item.alert_minutes != old.alert_minutes);
            became_done || became_deleted || snooze_changed || schedule_changed
        }
    }
}

pub(crate) struct ApplyBatchResult {
    pub(crate) max_seq: u64,
    pub(crate) changed_tasks: bool,
    pub(crate) dismiss_ids: Vec<String>,
}

pub(crate) fn apply_pulled_batch(
    store: &mut TaskStore,
    sync: &mut SyncStore,
    pulled: &[PulledItem],
    now_ms: i64,
) -> Result<ApplyBatchResult, String> {
    let sync_snapshot = sync.state.clone();
    let mut item_indices: HashMap<String, usize> = store
        .all_items()
        .iter()
        .enumerate()
        .map(|(idx, item)| (item.id.clone(), idx))
        .collect();
    let mut outbox_ids: HashSet<String> = sync
        .state
        .outbox
        .iter()
        .map(|e| e.envelope.entity_id.clone())
        .collect();
    let mut max_seq = sync.state.last_pc_seq;
    let mut changed_tasks = false;
    let mut dismiss_ids = Vec::new();
    let mut dirty_store = false;

    for entry in pulled {
        match entry {
            PulledItem::Poison { seq } => {
                sync.state.poison_count = sync.state.poison_count.saturating_add(1);
                max_seq = max_seq.max(*seq);
            }
            PulledItem::Quarantine {
                seq,
                mutation_id,
                raw,
            } => {
                let already = mutation_id
                    .as_deref()
                    .is_some_and(|mid| sync.has_applied(mid));
                if !already {
                    sync.state.quarantine.push(QuarantinedEnvelope {
                        seq: *seq,
                        received_at: iso_utc(now_ms),
                        raw: raw.clone(),
                    });
                    if let Some(mid) = mutation_id {
                        sync.record_applied(mid.clone(), now_ms);
                    }
                }
                max_seq = max_seq.max(*seq);
            }
            PulledItem::Task {
                seq,
                envelope,
                item: remote_item,
                extra_fields: remote_extras,
            } => {
                if sync.has_applied(&envelope.mutation_id)
                    || envelope.device_id == sync.state.device_id
                {
                    max_seq = max_seq.max(*seq);
                    continue;
                }
                let id = &envelope.entity_id;
                let local_idx = item_indices.get(id).copied();
                let local_opt = local_idx
                    .and_then(|idx| store.all_items().get(idx))
                    .cloned();
                let in_outbox = outbox_ids.contains(id);
                let is_unsynced = sync.state.item_meta.get(id).is_some_and(|m| m.unsynced);
                let base_matches_local =
                    sync.state.base_copies.get(id).is_some_and(|b| {
                        local_opt.as_ref().is_some_and(|l| b.version == l.version)
                    });

                // J10.7: tarefa que o PC não conhece com envelope de 90 dias ou mais é a de uma
                // lápide já limpa (ou algo tão velho quanto): não ressuscita.
                if local_opt.is_none()
                    && rfc3339_ms(Some(&envelope.updated_at))
                        .is_some_and(|ms| now_ms.saturating_sub(ms) >= NINETY_DAYS_MS)
                {
                    sync.record_applied(envelope.mutation_id.clone(), now_ms);
                    max_seq = max_seq.max(*seq);
                    continue;
                }

                match local_opt {
                    None => {
                        let new_idx = store.stage_remote_upsert(None, remote_item.clone());
                        item_indices.insert(id.clone(), new_idx);
                        sync.state
                            .base_copies
                            .insert(id.clone(), remote_item.clone());
                        sync.set_extra_fields(id, remote_extras.clone());
                        sync.state.item_meta.insert(
                            id.clone(),
                            ItemSyncMeta {
                                last_updated_at: envelope.updated_at.clone(),
                                last_device_id: envelope.device_id.clone(),
                                unsynced: false,
                            },
                        );
                        sync.clear_conflicts_for_entity(id);
                        if should_dismiss_reminder_on_remote_change(None, remote_item) {
                            dismiss_ids.push(id.clone());
                        }
                        changed_tasks = true;
                        dirty_store = true;
                    }
                    Some(local)
                        if envelope.base_version == local.version
                            && !in_outbox
                            && (!is_unsynced || base_matches_local) =>
                    {
                        let should_dismiss =
                            should_dismiss_reminder_on_remote_change(Some(&local), remote_item);

                        let updated_idx = store.stage_remote_upsert(local_idx, remote_item.clone());
                        item_indices.insert(id.clone(), updated_idx);
                        sync.state
                            .base_copies
                            .insert(id.clone(), remote_item.clone());
                        sync.set_extra_fields(id, remote_extras.clone());
                        sync.state.item_meta.insert(
                            id.clone(),
                            ItemSyncMeta {
                                last_updated_at: envelope.updated_at.clone(),
                                last_device_id: envelope.device_id.clone(),
                                unsynced: false,
                            },
                        );
                        sync.clear_conflicts_for_entity(id);
                        if should_dismiss {
                            dismiss_ids.push(id.clone());
                        }
                        changed_tasks = true;
                        dirty_store = true;
                    }
                    Some(local) => {
                        let base = sync.state.base_copies.get(id);
                        let local_extras = sync.state.extra_fields.get(id);
                        let (local_ts, local_dev) = resolve_local_tiebreak(sync, &local);
                        let merge = reconcile_three_way(
                            base,
                            &local,
                            local_extras,
                            &local_ts,
                            &local_dev,
                            remote_item,
                            remote_extras,
                            &envelope.updated_at,
                            &envelope.device_id,
                            envelope.new_version,
                        );
                        let should_dismiss =
                            should_dismiss_reminder_on_remote_change(Some(&local), &merge.item);

                        let updated_idx = store.stage_remote_upsert(local_idx, merge.item.clone());
                        item_indices.insert(id.clone(), updated_idx);
                        for c in merge.conflicts {
                            sync.state.conflicts.insert(c.id.clone(), c);
                        }
                        if should_dismiss {
                            dismiss_ids.push(id.clone());
                        }
                        let diverges_from_remote =
                            !merge.item.same_content_ignoring_version(remote_item)
                                || merge.extra_fields != *remote_extras;
                        if diverges_from_remote {
                            // Mantém `remote_item` como base comum até a outbox recém-enfileirada ser enviada com sucesso.
                            sync.state
                                .base_copies
                                .insert(id.clone(), remote_item.clone());
                            sync.replace_outbox_with_merged(
                                &merge.item,
                                &merge.extra_fields,
                                envelope.new_version,
                                now_ms,
                            );
                            outbox_ids.insert(id.clone());
                        } else {
                            sync.state.outbox.retain(|e| e.envelope.entity_id != *id);
                            outbox_ids.remove(id);
                            sync.state
                                .base_copies
                                .insert(id.clone(), merge.item.clone());
                            sync.set_extra_fields(id, merge.extra_fields);
                            sync.state.item_meta.insert(
                                id.clone(),
                                ItemSyncMeta {
                                    last_updated_at: envelope.updated_at.clone(),
                                    last_device_id: envelope.device_id.clone(),
                                    unsynced: false,
                                },
                            );
                        }
                        changed_tasks = true;
                        dirty_store = true;
                    }
                }
                sync.record_applied(envelope.mutation_id.clone(), now_ms);
                max_seq = max_seq.max(*seq);
            }
        }
    }

    if dirty_store {
        if let Err(err) = store.persist_staged() {
            sync.state = sync_snapshot;
            return Err(err);
        }
    }
    sync.prune_applied_mutations(now_ms);
    sync.persist()?;
    Ok(ApplyBatchResult {
        max_seq,
        changed_tasks,
        dismiss_ids,
    })
}

fn resolve_local_tiebreak(sync: &SyncStore, local: &TodoItem) -> (String, String) {
    if let Some(entry) = sync
        .state
        .outbox
        .iter()
        .find(|e| e.envelope.entity_id == local.id)
    {
        return (
            entry.envelope.updated_at.clone(),
            entry.envelope.device_id.clone(),
        );
    }
    if let Some(meta) = sync.state.item_meta.get(&local.id) {
        if !meta.last_updated_at.is_empty() {
            return (meta.last_updated_at.clone(), meta.last_device_id.clone());
        }
    }
    let fallback_ts = local
        .deleted_at
        .clone()
        .or_else(|| local.done_at.clone())
        .unwrap_or_else(|| local.created_at.clone());
    (fallback_ts, sync.state.device_id.clone())
}

pub struct ReconcileResult {
    pub item: TodoItem,
    pub extra_fields: BTreeMap<String, Value>,
    pub conflicts: Vec<TaskTextConflict>,
}

/// Reconcilia listas de tags em 3 vias: preserva adições de ambos os lados e aplica remoções
/// explícitas em relação à base, normalizando e limitando a `MAX_TODO_TAGS`.
fn merge_tags(base: Option<&[String]>, local: &[String], remote: &[String]) -> Vec<String> {
    let base_norm = normalize_tags(base.unwrap_or(&[]));
    let local_norm = normalize_tags(local);
    let remote_norm = normalize_tags(remote);
    if local_norm == remote_norm {
        return local_norm;
    }
    if local_norm == base_norm {
        return remote_norm;
    }
    if remote_norm == base_norm {
        return local_norm;
    }
    let base_set: HashSet<&str> = base_norm.iter().map(String::as_str).collect();
    let local_set: HashSet<&str> = local_norm.iter().map(String::as_str).collect();
    let remote_set: HashSet<&str> = remote_norm.iter().map(String::as_str).collect();
    let mut merged = Vec::new();
    for tag in local_norm.iter().chain(remote_norm.iter()) {
        let t = tag.as_str();
        let removed_locally = base_set.contains(t) && !local_set.contains(t);
        let removed_remotely = base_set.contains(t) && !remote_set.contains(t);
        if !removed_locally && !removed_remotely {
            merged.push(tag.clone());
        }
    }
    normalize_tags(merged)
}

#[allow(clippy::too_many_arguments)]
pub fn reconcile_three_way(
    base: Option<&TodoItem>,
    local: &TodoItem,
    local_extras: Option<&BTreeMap<String, Value>>,
    local_ts: &str,
    local_device_id: &str,
    remote: &TodoItem,
    remote_extras: &BTreeMap<String, Value>,
    remote_ts: &str,
    remote_device_id: &str,
    remote_new_version: u32,
) -> ReconcileResult {
    let remote_wins = remote_wins_lww(local_ts, local_device_id, remote_ts, remote_device_id);
    let mut conflicts = Vec::new();

    let (text, text_conflict) = merge_free_text(
        &local.id,
        "text",
        base.map(|b| b.text.as_str()),
        &local.text,
        &remote.text,
        local_ts,
        remote_ts,
        remote_wins,
    );
    if let Some(c) = text_conflict {
        conflicts.push(c);
    }

    let (done, done_at) = merge_done(base, local, remote);
    let deleted_at = merge_deleted_at(
        base.map(|b| &b.deleted_at),
        &local.deleted_at,
        &remote.deleted_at,
        remote_wins,
    );
    let snoozed_until = merge_snoozed_until(
        base.map(|b| &b.snoozed_until),
        &local.snoozed_until,
        &remote.snoozed_until,
        remote_wins,
    );
    let subtasks = merge_subtasks(
        &local.id,
        base.map(|b| b.subtasks.as_slice()),
        &local.subtasks,
        &remote.subtasks,
        local_ts,
        remote_ts,
        remote_wins,
        &mut conflicts,
    );
    let tags = merge_tags(base.map(|b| b.tags.as_slice()), &local.tags, &remote.tags);

    let merged_item = TodoItem {
        id: local.id.clone(),
        text,
        due: merge_field_lww(base.map(|b| &b.due), &local.due, &remote.due, remote_wins),
        due_date: merge_field_lww(
            base.map(|b| &b.due_date),
            &local.due_date,
            &remote.due_date,
            remote_wins,
        ),
        due_time: merge_field_lww(
            base.map(|b| &b.due_time),
            &local.due_time,
            &remote.due_time,
            remote_wins,
        ),
        time_zone: merge_field_lww(
            base.map(|b| &b.time_zone),
            &local.time_zone,
            &remote.time_zone,
            remote_wins,
        ),
        alert_minutes: merge_field_lww(
            base.map(|b| &b.alert_minutes),
            &local.alert_minutes,
            &remote.alert_minutes,
            remote_wins,
        ),
        priority: merge_field_lww(
            base.map(|b| &b.priority),
            &local.priority,
            &remote.priority,
            remote_wins,
        ),
        tags,
        subtasks,
        recurrence: merge_field_lww(
            base.map(|b| &b.recurrence),
            &local.recurrence,
            &remote.recurrence,
            remote_wins,
        ),
        series_id: merge_field_lww(
            base.map(|b| &b.series_id),
            &local.series_id,
            &remote.series_id,
            remote_wins,
        ),
        done,
        created_at: merge_field_lww(
            base.map(|b| &b.created_at),
            &local.created_at,
            &remote.created_at,
            remote_wins,
        ),
        done_at,
        snoozed_until,
        source: merge_field_lww(
            base.map(|b| &b.source),
            &local.source,
            &remote.source,
            remote_wins,
        ),
        source_stale: merge_field_lww(
            base.map(|b| &b.source_stale),
            &local.source_stale,
            &remote.source_stale,
            remote_wins,
        ),
        original_due_date: merge_field_lww(
            base.map(|b| &b.original_due_date),
            &local.original_due_date,
            &remote.original_due_date,
            remote_wins,
        ),
        rollover_count: merge_field_lww(
            base.map(|b| &b.rollover_count),
            &local.rollover_count,
            &remote.rollover_count,
            remote_wins,
        ),
        last_rollover_at: merge_field_lww(
            base.map(|b| &b.last_rollover_at),
            &local.last_rollover_at,
            &remote.last_rollover_at,
            remote_wins,
        ),
        version: local.version.max(remote_new_version).saturating_add(1),
        deleted_at,
    };

    let mut merged_extras = BTreeMap::new();
    let empty_extras = BTreeMap::new();
    let l_extras = local_extras.unwrap_or(&empty_extras);
    for (k, v) in l_extras {
        if !remote_extras.contains_key(k) {
            merged_extras.insert(k.clone(), v.clone());
        }
    }
    for (k, r_val) in remote_extras {
        if let Some(l_val) = l_extras.get(k) {
            if l_val == r_val || remote_wins {
                merged_extras.insert(k.clone(), r_val.clone());
            } else {
                merged_extras.insert(k.clone(), l_val.clone());
            }
        } else {
            merged_extras.insert(k.clone(), r_val.clone());
        }
    }

    ReconcileResult {
        item: merged_item,
        extra_fields: merged_extras,
        conflicts,
    }
}

fn remote_wins_lww(local_ts: &str, local_dev: &str, remote_ts: &str, remote_dev: &str) -> bool {
    match (rfc3339_ms(Some(remote_ts)), rfc3339_ms(Some(local_ts))) {
        (Some(r), Some(l)) if r != l => r > l,
        (Some(_), Some(_)) => remote_dev > local_dev,
        _ => match remote_ts.cmp(local_ts) {
            std::cmp::Ordering::Greater => true,
            std::cmp::Ordering::Less => false,
            std::cmp::Ordering::Equal => remote_dev > local_dev,
        },
    }
}

fn merge_field_lww<T: Clone + PartialEq>(
    base: Option<&T>,
    local: &T,
    remote: &T,
    remote_wins: bool,
) -> T {
    match base {
        Some(b) => {
            let l_changed = local != b;
            let r_changed = remote != b;
            match (l_changed, r_changed) {
                (false, true) => remote.clone(),
                (true, false) | (false, false) => local.clone(),
                (true, true) => {
                    if local == remote || !remote_wins {
                        local.clone()
                    } else {
                        remote.clone()
                    }
                }
            }
        }
        None => {
            if local == remote || !remote_wins {
                local.clone()
            } else {
                remote.clone()
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn merge_free_text(
    entity_id: &str,
    field: &str,
    base: Option<&str>,
    local: &str,
    remote: &str,
    local_ts: &str,
    remote_ts: &str,
    remote_wins: bool,
) -> (String, Option<TaskTextConflict>) {
    let both_diverged = match base {
        Some(b) => local != b && remote != b && local != remote,
        None => local != remote,
    };
    if both_diverged {
        let (winner_side, winner_text, loser_text) = if remote_wins {
            ("remote", remote.to_string(), local.to_string())
        } else {
            ("local", local.to_string(), remote.to_string())
        };
        let conflict = TaskTextConflict {
            id: format!("{entity_id}:{field}"),
            entity_id: entity_id.to_string(),
            field: field.to_string(),
            local_text: local.to_string(),
            remote_text: remote.to_string(),
            winner_side: winner_side.to_string(),
            winner_text: winner_text.clone(),
            loser_text,
            local_updated_at: local_ts.to_string(),
            remote_updated_at: remote_ts.to_string(),
            conflict_state: "pending_review".to_string(),
        };
        return (winner_text, Some(conflict));
    }
    let chosen = match base {
        Some(b) => {
            if local == b && remote != b {
                remote.to_string()
            } else {
                local.to_string()
            }
        }
        None => local.to_string(),
    };
    (chosen, None)
}

fn earlier_opt_iso(a: Option<&String>, b: Option<&String>) -> Option<String> {
    match (a, b) {
        (Some(sa), Some(sb)) => match (rfc3339_ms(Some(sa)), rfc3339_ms(Some(sb))) {
            (Some(ma), Some(mb)) if ma != mb => {
                if ma <= mb {
                    Some(sa.clone())
                } else {
                    Some(sb.clone())
                }
            }
            _ => {
                if sa <= sb {
                    Some(sa.clone())
                } else {
                    Some(sb.clone())
                }
            }
        },
        (Some(sa), None) => Some(sa.clone()),
        (None, Some(sb)) => Some(sb.clone()),
        (None, None) => None,
    }
}

fn later_opt_iso(a: Option<&String>, b: Option<&String>, remote_wins: bool) -> Option<String> {
    match (a, b) {
        (Some(sa), Some(sb)) => match (rfc3339_ms(Some(sa)), rfc3339_ms(Some(sb))) {
            (Some(ma), Some(mb)) if ma != mb => {
                if ma > mb {
                    Some(sa.clone())
                } else {
                    Some(sb.clone())
                }
            }
            _ => {
                if remote_wins {
                    Some(sb.clone())
                } else {
                    Some(sa.clone())
                }
            }
        },
        (Some(sa), None) => Some(sa.clone()),
        (None, Some(sb)) => Some(sb.clone()),
        (None, None) => None,
    }
}

fn merge_done(
    base: Option<&TodoItem>,
    local: &TodoItem,
    remote: &TodoItem,
) -> (bool, Option<String>) {
    if let Some(b) = base {
        let l_changed = local.done != b.done || local.done_at != b.done_at;
        let r_changed = remote.done != b.done || remote.done_at != b.done_at;
        match (l_changed, r_changed) {
            (false, true) => return (remote.done, remote.done_at.clone()),
            (true, false) | (false, false) => return (local.done, local.done_at.clone()),
            (true, true) => {}
        }
    }
    match (local.done, remote.done) {
        (true, true) => (
            true,
            earlier_opt_iso(local.done_at.as_ref(), remote.done_at.as_ref()),
        ),
        (true, false) => (true, local.done_at.clone()),
        (false, true) => (true, remote.done_at.clone()),
        (false, false) => (false, None),
    }
}

fn merge_deleted_at(
    base: Option<&Option<String>>,
    local: &Option<String>,
    remote: &Option<String>,
    remote_wins: bool,
) -> Option<String> {
    if let Some(b) = base {
        if b.is_some() {
            if local == b && remote.is_none() {
                return None;
            }
            if remote == b && local.is_none() {
                return None;
            }
        }
    }
    match (local, remote) {
        (None, None) => None,
        (Some(l), None) => Some(l.clone()),
        (None, Some(r)) => Some(r.clone()),
        (Some(l), Some(r)) => {
            if l == r || !remote_wins {
                Some(l.clone())
            } else {
                Some(r.clone())
            }
        }
    }
}

fn merge_snoozed_until(
    base: Option<&Option<String>>,
    local: &Option<String>,
    remote: &Option<String>,
    remote_wins: bool,
) -> Option<String> {
    if let Some(b) = base {
        let l_changed = local != b;
        let r_changed = remote != b;
        match (l_changed, r_changed) {
            (false, true) => return remote.clone(),
            (true, false) | (false, false) => return local.clone(),
            (true, true) => {}
        }
    }
    later_opt_iso(local.as_ref(), remote.as_ref(), remote_wins)
}

#[allow(clippy::too_many_arguments)]
fn merge_subtasks(
    entity_id: &str,
    base: Option<&[TodoSubtask]>,
    local: &[TodoSubtask],
    remote: &[TodoSubtask],
    local_ts: &str,
    remote_ts: &str,
    remote_wins: bool,
    conflicts: &mut Vec<TaskTextConflict>,
) -> Vec<TodoSubtask> {
    let base_map: BTreeMap<&str, &TodoSubtask> = base
        .unwrap_or(&[])
        .iter()
        .map(|s| (s.id.as_str(), s))
        .collect();
    let local_map: BTreeMap<&str, &TodoSubtask> =
        local.iter().map(|s| (s.id.as_str(), s)).collect();
    let remote_map: BTreeMap<&str, &TodoSubtask> =
        remote.iter().map(|s| (s.id.as_str(), s)).collect();

    let ordered_ids = collect_subtask_order(base, local, remote, remote_wins);
    let mut out = Vec::new();

    for sub_id in ordered_ids {
        let b_sub = base_map.get(sub_id.as_str()).copied();
        let l_sub = local_map.get(sub_id.as_str()).copied();
        let r_sub = remote_map.get(sub_id.as_str()).copied();

        match (b_sub, l_sub, r_sub) {
            (_, Some(l), Some(r)) => {
                let done = match b_sub {
                    Some(b) => {
                        if l.done == b.done && r.done != b.done {
                            r.done
                        } else if r.done == b.done && l.done != b.done {
                            l.done
                        } else {
                            l.done || r.done
                        }
                    }
                    None => l.done || r.done,
                };
                let field = format!("subtasks.{sub_id}.text");
                let (text, conflict) = merge_free_text(
                    entity_id,
                    &field,
                    b_sub.map(|b| b.text.as_str()),
                    &l.text,
                    &r.text,
                    local_ts,
                    remote_ts,
                    remote_wins,
                );
                if let Some(c) = conflict {
                    conflicts.push(c);
                }
                out.push(TodoSubtask {
                    id: sub_id,
                    text,
                    done,
                });
            }
            (Some(b), Some(l), None) => {
                if l != b && !remote_wins {
                    out.push(l.clone());
                }
            }
            (Some(b), None, Some(r)) => {
                if r != b && remote_wins {
                    out.push(r.clone());
                }
            }
            (None, Some(l), None) => out.push(l.clone()),
            (None, None, Some(r)) => out.push(r.clone()),
            _ => {}
        }
    }
    out
}

fn collect_subtask_order(
    base: Option<&[TodoSubtask]>,
    local: &[TodoSubtask],
    remote: &[TodoSubtask],
    remote_wins: bool,
) -> Vec<String> {
    let mut order = Vec::new();
    let mut push_unique = |id: &str| {
        if !order.iter().any(|existing| existing == id) {
            order.push(id.to_string());
        }
    };

    if let Some(b) = base {
        let base_ids: BTreeSet<&str> = b.iter().map(|s| s.id.as_str()).collect();
        let b_existing: Vec<&str> = b
            .iter()
            .filter(|s| local.iter().any(|l| l.id == s.id) && remote.iter().any(|r| r.id == s.id))
            .map(|s| s.id.as_str())
            .collect();
        let l_existing: Vec<&str> = local
            .iter()
            .filter(|s| base_ids.contains(s.id.as_str()) && remote.iter().any(|r| r.id == s.id))
            .map(|s| s.id.as_str())
            .collect();
        let r_existing: Vec<&str> = remote
            .iter()
            .filter(|s| base_ids.contains(s.id.as_str()) && local.iter().any(|l| l.id == s.id))
            .map(|s| s.id.as_str())
            .collect();

        let (first_slice, second_slice) = if r_existing == b_existing && l_existing != b_existing {
            (local, remote)
        } else if (l_existing == b_existing && r_existing != b_existing) || remote_wins {
            (remote, local)
        } else {
            (local, remote)
        };

        for s in first_slice {
            if base_ids.contains(s.id.as_str()) {
                push_unique(&s.id);
            }
        }
        for s in second_slice {
            if base_ids.contains(s.id.as_str()) {
                push_unique(&s.id);
            }
        }
        let (winner, loser) = if remote_wins {
            (remote, local)
        } else {
            (local, remote)
        };
        for s in winner {
            if !base_ids.contains(s.id.as_str()) {
                push_unique(&s.id);
            }
        }
        for s in loser {
            if !base_ids.contains(s.id.as_str()) {
                push_unique(&s.id);
            }
        }
    } else {
        let (winner, loser) = if remote_wins {
            (remote, local)
        } else {
            (local, remote)
        };
        for s in winner {
            push_unique(&s.id);
        }
        for s in loser {
            push_unique(&s.id);
        }
    }

    order
}

/// J10.7: tira as lápides de 90 dias ou mais (menos as presas na outbox ou num conflito aberto) e,
/// na mesma passada, o estado do sync que só servia a elas. Rodar duas vezes não muda nada.
pub fn purge_old_tombstones(
    store: &mut TaskStore,
    sync: &mut SyncStore,
    now_ms: i64,
) -> Result<usize, String> {
    let saem = store.purge_tombstones(now_ms, NINETY_DAYS_MS, |id| sync.holds_item(id))?;
    sync.forget_items(&saem)?;
    Ok(saem.len())
}

fn should_sync_in_snapshot(item: &TodoItem, now_ms: i64) -> bool {
    if !item.is_tombstoned() {
        return true;
    }
    rfc3339_ms(item.deleted_at.as_deref())
        .map(|del_ms| now_ms.saturating_sub(del_ms) < NINETY_DAYS_MS)
        .unwrap_or(true)
}

pub fn serialize_task_payload(item: &TodoItem, extra: Option<&BTreeMap<String, Value>>) -> Value {
    let mut map = match serde_json::to_value(item) {
        Ok(Value::Object(obj)) => obj,
        _ => serde_json::Map::new(),
    };
    if let Some(extras) = extra {
        for (k, v) in extras {
            if !KNOWN_TASK_KEYS.contains(&k.as_str()) && !map.contains_key(k) {
                map.insert(k.clone(), v.clone());
            }
        }
    }
    Value::Object(map)
}

pub(crate) fn room_tag(room: &str) -> String {
    let sum = digest::digest(&digest::SHA256, room.as_bytes());
    sum.as_ref().iter().map(|b| format!("{b:02x}")).collect()
}

pub fn new_uuid_v4() -> String {
    let mut b = [0u8; 16];
    let _ = SystemRandom::new().fill(&mut b);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    format!(
        "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7], b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15]
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::phone_link::relay_crypto::{base64url_encode, PairingKey};
    use crate::tasks::model::{TodoPriority, TODO_TIME_ZONE};
    use crate::tasks::store::CreateTaskInput;
    use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
    use base64::Engine;
    use std::sync::Mutex;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "lumen-sync-test-{name}-{}-{}",
            std::process::id(),
            new_uuid_v4()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn test_creds(seed: u8) -> (Target, Credentials) {
        (
            Target {
                tls: false,
                host: "127.0.0.1".into(),
                port: 8787,
            },
            Credentials {
                room: base64url_encode(&[seed; 16]),
                key: PairingKey::from_bytes([seed.wrapping_add(1); 32]),
                access: base64url_encode(&[seed.wrapping_add(2); 32]),
            },
        )
    }

    fn sample_item(id: &str, text: &str, version: u32) -> TodoItem {
        TodoItem {
            id: id.into(),
            text: text.into(),
            due: String::new(),
            due_date: Some("2026-11-20".into()),
            due_time: Some("10:00".into()),
            time_zone: TODO_TIME_ZONE.into(),
            alert_minutes: 20,
            priority: TodoPriority::Normal,
            tags: Vec::new(),
            subtasks: Vec::new(),
            recurrence: None,
            series_id: None,
            done: false,
            created_at: "2026-11-14T10:00:00Z".into(),
            done_at: None,
            snoozed_until: None,
            source: None,
            source_stale: false,
            original_due_date: None,
            rollover_count: 0,
            last_rollover_at: None,
            version,
            deleted_at: None,
        }
    }

    struct MemMailbox {
        to_pc: Mutex<Vec<MailboxEnvelopeItem>>,
        to_phone: Mutex<Vec<(String, Vec<u8>)>>,
        next_seq: Mutex<u64>,
        acked_pc: Mutex<u64>,
        pending_phone_override: Mutex<Option<u64>>,
        revoked: Mutex<bool>,
        fail_with: Mutex<Option<MailboxHttpError>>,
    }

    impl Default for MemMailbox {
        fn default() -> Self {
            Self {
                to_pc: Mutex::new(Vec::new()),
                to_phone: Mutex::new(Vec::new()),
                next_seq: Mutex::new(1),
                acked_pc: Mutex::new(0),
                pending_phone_override: Mutex::new(None),
                revoked: Mutex::new(false),
                fail_with: Mutex::new(None),
            }
        }
    }

    impl MemMailbox {
        fn push_for_pc_raw(&self, _id: &str, sealed_bytes: Vec<u8>) -> u64 {
            let mut seq_guard = self.next_seq.lock().unwrap();
            let seq = *seq_guard;
            *seq_guard += 1;
            self.to_pc.lock().unwrap().push(MailboxEnvelopeItem {
                seq,
                payload: sealed_bytes,
            });
            seq
        }

        fn push_for_pc_envelope(&self, creds: &Credentials, env: &SyncEnvelope) -> u64 {
            let km = k_mailbox(&creds.key);
            let json = serde_json::to_string(env).unwrap();
            let sealed = seal_mailbox(&km, &creds.room, MailboxRole::Pc, &json).unwrap();
            self.push_for_pc_raw(&env.mutation_id, sealed)
        }
    }

    impl MailboxTransport for MemMailbox {
        fn post(
            &self,
            _target: &Target,
            _creds: &Credentials,
            to: MailboxRole,
            msg_id: &str,
            body: &[u8],
        ) -> Result<MailboxPostOutcome, MailboxHttpError> {
            if let Some(err) = self.fail_with.lock().unwrap().clone() {
                return Err(err);
            }
            if *self.revoked.lock().unwrap() {
                return Err(MailboxHttpError::Revoked);
            }
            assert_eq!(to, MailboxRole::Phone);
            let mut phone_q = self.to_phone.lock().unwrap();
            if phone_q.iter().any(|(id, _)| id == msg_id) {
                return Ok(MailboxPostOutcome);
            }
            phone_q.push((msg_id.to_string(), body.to_vec()));
            Ok(MailboxPostOutcome)
        }

        fn list(
            &self,
            _target: &Target,
            _creds: &Credentials,
            for_role: MailboxRole,
            after_seq: u64,
            limit: u32,
        ) -> Result<MailboxListResponse, MailboxHttpError> {
            if let Some(err) = self.fail_with.lock().unwrap().clone() {
                return Err(err);
            }
            if *self.revoked.lock().unwrap() {
                return Err(MailboxHttpError::Revoked);
            }
            assert_eq!(for_role, MailboxRole::Pc);
            let pending: Vec<MailboxEnvelopeItem> = self
                .to_pc
                .lock()
                .unwrap()
                .iter()
                .filter(|m| m.seq > after_seq)
                .cloned()
                .collect();
            let total_pending = pending.len() as u64;
            let messages: Vec<MailboxEnvelopeItem> =
                pending.into_iter().take(limit as usize).collect();
            Ok(MailboxListResponse {
                messages,
                pending_count: total_pending,
            })
        }

        fn ack(
            &self,
            _target: &Target,
            _creds: &Credentials,
            for_role: MailboxRole,
            upto_seq: u64,
        ) -> Result<MailboxAckResponse, MailboxHttpError> {
            if let Some(err) = self.fail_with.lock().unwrap().clone() {
                return Err(err);
            }
            if *self.revoked.lock().unwrap() {
                return Err(MailboxHttpError::Revoked);
            }
            assert_eq!(for_role, MailboxRole::Pc);
            let mut q = self.to_pc.lock().unwrap();
            q.retain(|m| m.seq > upto_seq);
            *self.acked_pc.lock().unwrap() = upto_seq;
            Ok(MailboxAckResponse)
        }

        fn stats(
            &self,
            _target: &Target,
            _creds: &Credentials,
        ) -> Result<MailboxStatsResponse, MailboxHttpError> {
            if let Some(err) = self.fail_with.lock().unwrap().clone() {
                return Err(err);
            }
            let revoked = *self.revoked.lock().unwrap();
            if revoked {
                return Err(MailboxHttpError::Revoked);
            }
            let pending_phone = self
                .pending_phone_override
                .lock()
                .unwrap()
                .unwrap_or_else(|| self.to_phone.lock().unwrap().len() as u64);
            Ok(MailboxStatsResponse {
                pending_phone,
                revoked,
            })
        }
    }

    fn run_local_sync(
        store: &mut TaskStore,
        sync: &mut SyncStore,
        target: &Target,
        creds: &Credentials,
        transport: &dyn MailboxTransport,
        now_ms: i64,
    ) -> SyncCycleOutcome {
        let cell = Mutex::new((store, sync));
        run_sync_cycle(
            target,
            creds,
            transport,
            now_ms,
            |f: &mut dyn FnMut(&mut TaskStore, &mut SyncStore) -> Result<(), String>| {
                let mut guard = cell.lock().unwrap();
                let (ref mut st, ref mut sy) = *guard;
                f(st, sy)
            },
        )
        .unwrap()
    }

    #[test]
    fn device_id_persists_across_restarts_and_sync_json_contains_no_secrets() {
        let dir = temp_dir("persist");
        let (target, creds) = test_creds(10);
        let first_id = {
            let mut sync = SyncStore::load_at(dir.clone());
            assert_eq!(sync.device_id().len(), 36);
            sync.ensure_room(&creds.room, &[], 1_794_668_400_000)
                .unwrap();
            sync.device_id().to_string()
        };
        let reloaded = SyncStore::load_at(dir.clone());
        assert_eq!(reloaded.device_id(), first_id);

        let raw = fs::read_to_string(dir.join("sync.json")).unwrap();
        assert!(!raw.contains(&creds.room));
        assert!(!raw.contains(&creds.access));
        assert!(!raw.contains(&creds.key.to_base64url()));
        let _ = target;
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn outbox_coalesces_local_mutations_preserving_initial_base_version() {
        let dir = temp_dir("coalesce");
        let now = 1_794_668_400_000;
        let mut store = TaskStore::load_at(dir.clone());
        let mut sync = SyncStore::load_at(dir.clone());

        let created = store
            .create(
                CreateTaskInput {
                    text: "Comprar café".into(),
                    due: None,
                    due_date: None,
                    due_time: None,
                    time_zone: None,
                    alert_minutes: None,
                    priority: None,
                    tags: Vec::new(),
                    subtasks: Vec::new(),
                    recurrence: None,
                    source: None,
                },
                now,
            )
            .unwrap();
        sync.enqueue_local_mutation(&created, 0, now).unwrap();
        let m1 = sync.outbox()[0].envelope.mutation_id.clone();

        let updated = store
            .update(crate::tasks::store::UpdateTaskInput {
                id: created.id.clone(),
                text: Some("Comprar café em grãos".into()),
                due: None,
                due_date: None,
                due_time: None,
                time_zone: None,
                alert_minutes: None,
                priority: Some(TodoPriority::High),
                tags: None,
                recurrence: None,
                clear_snooze: false,
                restore_rollover: None,
            })
            .unwrap();
        sync.enqueue_local_mutation(&updated, created.version, now + 5000)
            .unwrap();

        assert_eq!(sync.outbox().len(), 1);
        let entry = &sync.outbox()[0];
        assert_eq!(entry.envelope.base_version, 0);
        assert_eq!(entry.envelope.new_version, 2);
        assert_ne!(entry.envelope.mutation_id, m1);
        assert_eq!(entry.envelope.payload["text"], "Comprar café em grãos");
        let _ = fs::remove_dir_all(dir);
    }

    // ── J10.7: lápides ───────────────────────────────────────────────────────

    const DIA: i64 = 86_400_000;

    fn lapide(id: &str, apagada_ms: i64) -> TodoItem {
        let mut item = sample_item(id, "Synthetic", 2);
        item.deleted_at = Some(iso_utc(apagada_ms));
        item
    }

    fn com_estado(sync: &mut SyncStore, item: &TodoItem) {
        sync.state.base_copies.insert(item.id.clone(), item.clone());
        sync.state
            .item_meta
            .insert(item.id.clone(), ItemSyncMeta::default());
        let mut extras = BTreeMap::new();
        extras.insert("futuro".to_string(), Value::from(1));
        sync.state.extra_fields.insert(item.id.clone(), extras);
    }

    #[test]
    fn lapides_de_91_dias_saem_e_as_de_89_ficam_com_o_estado_do_sync() {
        let dir = temp_dir("lapides");
        let now = 1_796_569_200_000;
        let mut store = TaskStore::load_at(dir.clone());
        let mut sync = SyncStore::load_at(dir.clone());
        let velha = lapide("velha", now - 91 * DIA);
        let nova = lapide("nova", now - 89 * DIA);
        let viva = sample_item("viva", "Synthetic", 1);
        for item in [&velha, &nova, &viva] {
            store.upsert_remote(item.clone()).unwrap();
            com_estado(&mut sync, item);
        }

        assert_eq!(purge_old_tombstones(&mut store, &mut sync, now).unwrap(), 1);
        assert!(store.find_any("velha").is_none());
        assert!(store.find_any("nova").is_some());
        assert_eq!(store.find_any("viva"), Some(&viva));
        for mapa_tem in [
            sync.state.base_copies.contains_key("velha"),
            sync.state.item_meta.contains_key("velha"),
            sync.state.extra_fields.contains_key("velha"),
        ] {
            assert!(!mapa_tem);
        }
        assert!(sync.state.base_copies.contains_key("nova"));
        assert!(sync.state.base_copies.contains_key("viva"));

        // Rodar de novo, e carregar do disco, não muda nada.
        assert_eq!(purge_old_tombstones(&mut store, &mut sync, now).unwrap(), 0);
        let mut store2 = TaskStore::load_at(dir.clone());
        let mut sync2 = SyncStore::load_at(dir.clone());
        assert_eq!(
            purge_old_tombstones(&mut store2, &mut sync2, now).unwrap(),
            0
        );
        assert_eq!(store2.all_items().len(), 2);
        assert!(!sync2.state.item_meta.contains_key("velha"));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn lapide_na_outbox_ou_com_conflito_aberto_fica() {
        let dir = temp_dir("lapides-presas");
        let now = 1_796_569_200_000;
        let mut store = TaskStore::load_at(dir.clone());
        let mut sync = SyncStore::load_at(dir.clone());
        let na_outbox = lapide("na-outbox", now - 120 * DIA);
        let em_conflito = lapide("em-conflito", now - 120 * DIA);
        for item in [&na_outbox, &em_conflito] {
            store.upsert_remote(item.clone()).unwrap();
        }
        sync.enqueue_local_mutation(&na_outbox, 1, now).unwrap();
        sync.state.conflicts.insert(
            "em-conflito:text".into(),
            TaskTextConflict {
                id: "em-conflito:text".into(),
                entity_id: "em-conflito".into(),
                field: "text".into(),
                local_text: "A".into(),
                remote_text: "B".into(),
                winner_side: "remote".into(),
                winner_text: "B".into(),
                loser_text: "A".into(),
                local_updated_at: iso_utc(now - 120 * DIA),
                remote_updated_at: iso_utc(now - 120 * DIA),
                conflict_state: "open".into(),
            },
        );

        assert_eq!(purge_old_tombstones(&mut store, &mut sync, now).unwrap(), 0);
        assert!(store.find_any("na-outbox").is_some());
        assert!(store.find_any("em-conflito").is_some());
        let _ = fs::remove_dir_all(dir);
    }

    fn envelope_de(item: &TodoItem, updated_ms: i64) -> PulledItem {
        PulledItem::Task {
            seq: 1,
            envelope: SyncEnvelope {
                contract_version: 1,
                mutation_id: new_uuid_v4(),
                device_id: "celular-sintetico".into(),
                origin_role: "phone".into(),
                entity_type: "task".into(),
                entity_id: item.id.clone(),
                base_version: 0,
                new_version: item.version,
                updated_at: iso_utc(updated_ms),
                payload: serialize_task_payload(item, None),
            },
            item: item.clone(),
            extra_fields: BTreeMap::new(),
        }
    }

    #[test]
    fn envelope_remoto_antigo_nao_ressuscita_a_tarefa_limpa() {
        let dir = temp_dir("lapides-ressurreicao");
        let now = 1_796_569_200_000;
        let mut store = TaskStore::load_at(dir.clone());
        let mut sync = SyncStore::load_at(dir.clone());
        store
            .upsert_remote(lapide("limpa", now - 95 * DIA))
            .unwrap();
        assert_eq!(purge_old_tombstones(&mut store, &mut sync, now).unwrap(), 1);

        // A versão viva da tarefa, de antes de ela ser apagada, chega atrasada.
        let viva_antiga = sample_item("limpa", "Synthetic", 1);
        let pulled = vec![envelope_de(&viva_antiga, now - 100 * DIA)];
        let out = apply_pulled_batch(&mut store, &mut sync, &pulled, now).unwrap();
        assert!(!out.changed_tasks);
        assert!(store.find_any("limpa").is_none());
        assert_eq!(out.max_seq, 1);

        // Uma tarefa nova de verdade (envelope recente) continua entrando.
        let nova = sample_item("nova-remota", "Synthetic", 1);
        let out = apply_pulled_batch(&mut store, &mut sync, &[envelope_de(&nova, now - DIA)], now)
            .unwrap();
        assert!(out.changed_tasks);
        assert!(store.find_any("nova-remota").is_some());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn fixture_envelopes_apply_idempotently_and_preserve_tombstone() {
        let dir = temp_dir("fixture");
        let now = 1_794_760_000_000;
        let mut store = TaskStore::load_at(dir.clone());
        let mut sync = SyncStore::load_at(dir.clone());
        let (target, creds) = test_creds(20);
        let mailbox = MemMailbox::default();

        let raw = include_str!("../../tests/fixtures/contrato-sync-v1-task.json");
        let envelopes: Vec<SyncEnvelope> = serde_json::from_str(raw).unwrap();
        for env in &envelopes {
            mailbox.push_for_pc_envelope(&creds, env);
        }
        // Duplicate of env[1] with same mutation_id -> must be ignored idempotently.
        mailbox.push_for_pc_envelope(&creds, &envelopes[1]);

        let out = run_local_sync(&mut store, &mut sync, &target, &creds, &mailbox, now);
        assert!(out.changed_tasks);
        assert!(out.dismiss_ids.contains(&"task-syn-001".to_string()));
        assert_eq!(*mailbox.acked_pc.lock().unwrap(), 4);
        assert_eq!(sync.last_pc_seq(), 4);

        let t1 = store.find_any("task-syn-001").unwrap();
        assert!(t1.done);
        assert_eq!(t1.version, 2);
        let t2 = store.find_any("task-syn-002").unwrap();
        assert!(t2.is_tombstoned());
        assert_eq!(t2.version, 4);

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn unknown_fields_are_preserved_across_roundtrip_and_future_entities_quarantined() {
        let dir = temp_dir("quarantine-extra");
        let now = 1_794_760_000_000;
        let mut store = TaskStore::load_at(dir.clone());
        let mut sync = SyncStore::load_at(dir.clone());
        let (target, creds) = test_creds(30);
        let mailbox = MemMailbox::default();

        let mut env = SyncEnvelope {
            contract_version: 1,
            mutation_id: "mut-extra-001".into(),
            device_id: "dev-phone-01".into(),
            origin_role: "phone".into(),
            entity_type: "task".into(),
            entity_id: "t-extra".into(),
            base_version: 0,
            new_version: 1,
            updated_at: "2026-11-14T12:00:00Z".into(),
            payload: serde_json::json!({
                "id": "t-extra",
                "text": "Com campo futuro",
                "due": "",
                "due_date": null,
                "due_time": null,
                "time_zone": "America/Sao_Paulo",
                "alert_minutes": 20,
                "priority": "normal",
                "subtasks": [],
                "recurrence": null,
                "series_id": null,
                "done": false,
                "created_at": "2026-11-14T12:00:00Z",
                "done_at": null,
                "snoozed_until": null,
                "version": 1,
                "deleted_at": null,
                "future_badge": { "color": "amber" }
            }),
        };
        mailbox.push_for_pc_envelope(&creds, &env);

        // v2 contract envelope -> quarantined
        let env_v2 = serde_json::json!({
            "contract_version": 2,
            "mutation_id": "mut-v2-001",
            "device_id": "dev-phone-01",
            "origin_role": "phone",
            "entity_type": "task",
            "entity_id": "t-v2",
            "payload": { "anything": true }
        });
        let km = k_mailbox(&creds.key);
        mailbox.push_for_pc_raw(
            "mut-v2-001",
            seal_mailbox(&km, &creds.room, MailboxRole::Pc, &env_v2.to_string()).unwrap(),
        );

        // non-task v1.1 envelope -> quarantined
        env.mutation_id = "mut-note-001".into();
        env.entity_type = "note".into();
        mailbox.push_for_pc_envelope(&creds, &env);

        // poison bytes -> poison_count incremented and acked
        mailbox.push_for_pc_raw("mut-poison-001", vec![0x01; 160]);

        run_local_sync(&mut store, &mut sync, &target, &creds, &mailbox, now);
        assert_eq!(sync.quarantined().len(), 2);
        let status = sync.status(true);
        assert_eq!(status.quarantined_count, 2);
        assert_eq!(status.poison_count, 1);
        assert_eq!(status.state, TaskSyncState::Synced);

        // Local update on t-extra preserves `future_badge` in outgoing envelope payload.
        let updated = store
            .update(crate::tasks::store::UpdateTaskInput {
                id: "t-extra".into(),
                text: Some("Com campo futuro editado".into()),
                due: None,
                due_date: None,
                due_time: None,
                time_zone: None,
                alert_minutes: None,
                priority: None,
                tags: None,
                recurrence: None,
                clear_snooze: false,
                restore_rollover: None,
            })
            .unwrap();
        sync.enqueue_local_mutation(&updated, 1, now + 1000)
            .unwrap();
        assert_eq!(
            sync.outbox()[0].envelope.payload["future_badge"],
            serde_json::json!({ "color": "amber" })
        );
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn three_way_merge_handles_tombstone_restore_done_snooze_subtasks_and_text_conflict() {
        let base = TodoItem {
            id: "t-merge".into(),
            text: "Base text".into(),
            due: "".into(),
            due_date: Some("2026-11-20".into()),
            due_time: Some("09:00".into()),
            time_zone: TODO_TIME_ZONE.into(),
            alert_minutes: 20,
            priority: TodoPriority::Normal,
            tags: Vec::new(),
            subtasks: vec![
                TodoSubtask {
                    id: "s1".into(),
                    text: "Sub 1".into(),
                    done: false,
                },
                TodoSubtask {
                    id: "s2".into(),
                    text: "Sub 2".into(),
                    done: false,
                },
            ],
            recurrence: None,
            series_id: None,
            done: false,
            created_at: "2026-11-14T10:00:00Z".into(),
            done_at: None,
            snoozed_until: None,
            source: None,
            source_stale: false,
            original_due_date: None,
            rollover_count: 0,
            last_rollover_at: None,
            version: 1,
            deleted_at: None,
        };

        let mut local = base.clone();
        local.text = "PC text".into();
        local.priority = TodoPriority::Urgent;
        local.snoozed_until = Some("2026-11-14T12:00:00Z".into());
        local.subtasks[0].text = "Sub 1 PC".into();
        // s2 untouched locally; s3 added locally
        local.subtasks.push(TodoSubtask {
            id: "s3".into(),
            text: "Sub 3 PC".into(),
            done: false,
        });
        local.version = 2;

        let mut remote = base.clone();
        remote.text = "Phone text".into();
        remote.done = true;
        remote.done_at = Some("2026-11-14T11:30:00Z".into());
        remote.snoozed_until = Some("2026-11-14T12:15:00Z".into());
        remote.subtasks = vec![
            TodoSubtask {
                id: "s1".into(),
                text: "Sub 1 Phone".into(),
                done: true,
            },
            // s2 removed on phone while untouched on PC
            TodoSubtask {
                id: "s4".into(),
                text: "Sub 4 Phone".into(),
                done: false,
            },
        ];
        remote.version = 2;

        let empty = BTreeMap::new();
        let res = reconcile_three_way(
            Some(&base),
            &local,
            None,
            "2026-11-14T11:00:00Z",
            "dev-pc",
            &remote,
            &empty,
            "2026-11-14T11:05:00Z",
            "dev-phone",
            2,
        );

        // Remote is newer (11:05 > 11:00) -> wins text & subtask text conflicts, but PC priority survives!
        assert_eq!(res.item.text, "Phone text");
        assert_eq!(res.item.priority, TodoPriority::Urgent);
        assert!(res.item.done);
        assert_eq!(res.item.done_at.as_deref(), Some("2026-11-14T11:30:00Z"));
        assert_eq!(
            res.item.snoozed_until.as_deref(),
            Some("2026-11-14T12:15:00Z")
        );
        assert_eq!(res.item.version, 3);
        assert_eq!(res.conflicts.len(), 2);
        assert!(res.conflicts.iter().any(|c| c.id == "t-merge:text"
            && c.winner_side == "remote"
            && c.loser_text == "PC text"));
        assert!(res
            .conflicts
            .iter()
            .any(|c| c.id == "t-merge:subtasks.s1.text" && c.winner_text == "Sub 1 Phone"));
        // s2 removed, s1 done, s4 & s3 added
        let sub_ids: Vec<&str> = res.item.subtasks.iter().map(|s| s.id.as_str()).collect();
        assert_eq!(sub_ids, vec!["s1", "s4", "s3"]);
        assert!(res.item.subtasks[0].done);

        // Explicit restore: B deleted, L unchanged (deleted), R restored -> R wins
        let mut del_base = base.clone();
        del_base.deleted_at = Some("2026-11-14T11:00:00Z".into());
        del_base.version = 3;
        let del_local = del_base.clone();
        let mut restored_remote = del_base.clone();
        restored_remote.deleted_at = None;
        restored_remote.version = 4;
        let restored = reconcile_three_way(
            Some(&del_base),
            &del_local,
            None,
            "2026-11-14T11:00:00Z",
            "dev-pc",
            &restored_remote,
            &empty,
            "2026-11-14T11:10:00Z",
            "dev-phone",
            4,
        );
        assert_eq!(restored.item.deleted_at, None);

        // Concurrent delete vs edit: B alive, L edited, R deleted -> tombstone wins
        let mut del_remote = base.clone();
        del_remote.deleted_at = Some("2026-11-14T11:20:00Z".into());
        del_remote.version = 2;
        let tomb = reconcile_three_way(
            Some(&base),
            &local,
            None,
            "2026-11-14T11:30:00Z",
            "dev-pc",
            &del_remote,
            &empty,
            "2026-11-14T11:20:00Z",
            "dev-phone",
            2,
        );
        assert!(tomb.item.is_tombstoned());
    }

    #[test]
    fn sync_status_distinguishes_saved_on_pc_waiting_phone_synced_revoked_and_error() {
        let dir = temp_dir("status-flow");
        let now = 1_794_668_400_000;
        let mut store = TaskStore::load_at(dir.clone());
        let mut sync = SyncStore::load_at(dir.clone());
        let (target, creds) = test_creds(40);
        let mailbox = MemMailbox::default();

        // Unpaired -> LocalOnly
        assert_eq!(sync.status(false).state, TaskSyncState::LocalOnly);

        let item = store
            .create(
                CreateTaskInput {
                    text: "Sincronizar relatório".into(),
                    due: None,
                    due_date: None,
                    due_time: None,
                    time_zone: None,
                    alert_minutes: None,
                    priority: None,
                    tags: Vec::new(),
                    subtasks: Vec::new(),
                    recurrence: None,
                    source: None,
                },
                now,
            )
            .unwrap();
        sync.enqueue_local_mutation(&item, 0, now).unwrap();
        assert_eq!(sync.status(true).state, TaskSyncState::SavedOnPc);
        assert_eq!(sync.status(true).unsynced_item_ids, vec![item.id.clone()]);

        // Sync while phone still has pending_phone = 1 -> WaitingPhone ("Salvo neste PC · aguardando celular")
        run_local_sync(&mut store, &mut sync, &target, &creds, &mailbox, now + 1000);
        let waiting = sync.status(true);
        assert_eq!(waiting.state, TaskSyncState::WaitingPhone);
        assert_eq!(waiting.pending_outbox, 0);
        assert_eq!(waiting.pending_peer, Some(1));
        assert_eq!(waiting.unsynced_item_ids, vec![item.id.clone()]);

        // Phone drains mailbox -> stats pending_phone = 0 -> Synced!
        mailbox.to_phone.lock().unwrap().clear();
        run_local_sync(&mut store, &mut sync, &target, &creds, &mailbox, now + 2000);
        let synced = sync.status(true);
        assert_eq!(synced.state, TaskSyncState::Synced);
        assert_eq!(synced.pending_peer, Some(0));
        assert!(synced.unsynced_item_ids.is_empty());
        assert!(synced.last_synced_at.is_some());

        // Network error -> Error (never exposes task text or secrets)
        let item2 = store
            .update(crate::tasks::store::UpdateTaskInput {
                id: item.id.clone(),
                text: Some("SEGREDO-DA-TAREFA".into()),
                due: None,
                due_date: None,
                due_time: None,
                time_zone: None,
                alert_minutes: None,
                priority: None,
                tags: None,
                recurrence: None,
                clear_snooze: false,
                restore_rollover: None,
            })
            .unwrap();
        sync.enqueue_local_mutation(&item2, item.version, now + 3000)
            .unwrap();
        *mailbox.fail_with.lock().unwrap() = Some(MailboxHttpError::Unauthorized);
        let err_out = run_local_sync(&mut store, &mut sync, &target, &creds, &mailbox, now + 4000);
        assert_eq!(err_out.pause, Some(SyncPauseReason::Fatal));
        let err_status = sync.status(true);
        assert_eq!(err_status.state, TaskSyncState::Error);
        let err_msg = err_status.last_error.as_deref().unwrap();
        assert!(!err_msg.contains("SEGREDO-DA-TAREFA"));
        assert!(!err_msg.contains(&creds.room));
        assert!(!err_msg.contains(&creds.access));

        // 410 Revoked -> Revoked
        *mailbox.fail_with.lock().unwrap() = None;
        *mailbox.revoked.lock().unwrap() = true;
        let rev_out = run_local_sync(&mut store, &mut sync, &target, &creds, &mailbox, now + 5000);
        assert_eq!(rev_out.pause, Some(SyncPauseReason::Revoked));
        assert_eq!(sync.status(true).state, TaskSyncState::Revoked);

        // New room pairing resets revoked and queues local tasks snapshot
        let (_t2, new_creds) = test_creds(90);
        let new_mailbox = MemMailbox::default();
        run_local_sync(
            &mut store,
            &mut sync,
            &target,
            &new_creds,
            &new_mailbox,
            now + 6000,
        );
        assert!(!sync.is_revoked());
        assert_eq!(sync.status(true).state, TaskSyncState::WaitingPhone);
        assert_eq!(new_mailbox.to_phone.lock().unwrap().len(), 1);

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn end_to_end_http_loopback_with_relay_mailbox_transport() {
        use std::io::{Read, Write};
        use std::net::TcpListener;

        let dir = temp_dir("http-loopback");
        let now = 1_794_668_400_000;
        let mut store = TaskStore::load_at(dir.clone());
        let mut sync = SyncStore::load_at(dir.clone());
        let (_, creds) = test_creds(55);
        let km = k_mailbox(&creds.key);

        let remote_env = SyncEnvelope {
            contract_version: 1,
            mutation_id: "mut-http-phone-1".into(),
            device_id: "dev-phone-http".into(),
            origin_role: "phone".into(),
            entity_type: "task".into(),
            entity_id: "task-http-1".into(),
            base_version: 0,
            new_version: 1,
            updated_at: "2026-11-14T12:00:00Z".into(),
            payload: serde_json::to_value(sample_item("task-http-1", "Tarefa vinda do S25", 1))
                .unwrap(),
        };
        let sealed_for_pc = seal_mailbox(
            &km,
            &creds.room,
            MailboxRole::Pc,
            &serde_json::to_string(&remote_env).unwrap(),
        )
        .unwrap();

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let target = Target {
            tls: false,
            host: "127.0.0.1".into(),
            port,
        };

        let local_item = store
            .create(
                CreateTaskInput {
                    text: "Tarefa local PC".into(),
                    due: None,
                    due_date: None,
                    due_time: None,
                    time_zone: None,
                    alert_minutes: None,
                    priority: None,
                    tags: Vec::new(),
                    subtasks: Vec::new(),
                    recurrence: None,
                    source: None,
                },
                now,
            )
            .unwrap();
        sync.enqueue_local_mutation(&local_item, 0, now).unwrap();

        let server = std::thread::spawn(move || {
            let list_json = serde_json::json!({
                "messages": [{
                    "seq": 1,
                    "id": "mut-http-phone-1",
                    "createdAt": 1794668400000u64,
                    "sizeBytes": sealed_for_pc.len(),
                    "payloadB64": BASE64_STANDARD.encode(&sealed_for_pc),
                }],
                "latestSeq": 1,
                "pendingCount": 1
            })
            .to_string();
            let responses = [
                ("GET /v1/mailbox/", 200, list_json),
                (
                    "POST /v1/mailbox/",
                    200,
                    r#"{"ackedUpto":1,"deleted":1,"remaining":0}"#.to_string(),
                ),
                (
                    "POST /v1/mailbox/",
                    201,
                    r#"{"seq":1,"id":"pc-msg","createdAt":1794668401000,"duplicate":false}"#
                        .to_string(),
                ),
                (
                    "GET /v1/mailbox/",
                    200,
                    r#"{"pendingPc":0,"pendingPhone":0,"storedBytes":0,"revoked":false}"#
                        .to_string(),
                ),
            ];
            for (expected_prefix, code, body) in responses {
                let (mut sock, _) = listener.accept().unwrap();
                let mut buf = Vec::new();
                let mut tmp = [0u8; 4096];
                let head_end = loop {
                    if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                        break pos;
                    }
                    let n = sock.read(&mut tmp).unwrap();
                    assert!(n > 0);
                    buf.extend_from_slice(&tmp[..n]);
                };
                let head = std::str::from_utf8(&buf[..head_end]).unwrap();
                let req_line = head.lines().next().unwrap();
                assert!(req_line.starts_with(expected_prefix), "{req_line}");
                let cl: usize = head
                    .lines()
                    .find_map(|l| {
                        l.split_once(':').and_then(|(k, v)| {
                            k.eq_ignore_ascii_case("content-length")
                                .then(|| v.trim().parse::<usize>().ok())
                                .flatten()
                        })
                    })
                    .unwrap_or(0);
                while buf.len() < head_end + 4 + cl {
                    let n = sock.read(&mut tmp).unwrap();
                    assert!(n > 0);
                    buf.extend_from_slice(&tmp[..n]);
                }
                let resp = format!(
                    "HTTP/1.1 {code} OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                sock.write_all(resp.as_bytes()).unwrap();
            }
        });

        let outcome = run_local_sync(
            &mut store,
            &mut sync,
            &target,
            &creds,
            &RelayMailboxTransport,
            now + 1000,
        );
        server.join().unwrap();

        assert!(outcome.changed_tasks);
        assert!(outcome.pause.is_none());
        assert_eq!(store.active_items().len(), 2);
        assert_eq!(sync.status(true).state, TaskSyncState::Synced);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn remote_done_delete_and_snooze_emit_dismiss_ids_and_update_scheduler() {
        use crate::tasks::model::utc_ms_from_local;
        use crate::tasks::store::UpdateTaskInput;
        use crate::tasks::{due_trigger_with_grace, TRIGGER_GRACE_MS};

        let dir = temp_dir("ac08-dismiss");
        let t_create = utc_ms_from_local(2026, 11, 15, 8, 0, TODO_TIME_ZONE);
        let trigger_09_40 = utc_ms_from_local(2026, 11, 15, 9, 40, TODO_TIME_ZONE);
        let now_alarm = trigger_09_40 + 10_000; // 09:40:10 local
        let snooze_09_55 = utc_ms_from_local(2026, 11, 15, 9, 55, TODO_TIME_ZONE);

        let mut store = TaskStore::load_at(dir.clone());
        let mut sync = SyncStore::load_at(dir.clone());
        let (target, creds) = test_creds(77);
        let mailbox = MemMailbox::default();

        let mk_input = |text: &str| CreateTaskInput {
            text: text.into(),
            due: None,
            due_date: Some("2026-11-15".into()),
            due_time: Some("10:00".into()),
            time_zone: Some(TODO_TIME_ZONE.into()),
            alert_minutes: Some(20),
            priority: None,
            tags: Vec::new(),
            subtasks: Vec::new(),
            recurrence: None,
            source: None,
        };

        let t_done = store
            .create(mk_input("Tarefa concluída no S25"), t_create)
            .unwrap();
        let t_del = store
            .create(mk_input("Tarefa excluída no S25"), t_create)
            .unwrap();
        let t_snooze = store
            .create(mk_input("Tarefa adiada no S25"), t_create)
            .unwrap();
        let t_text = store
            .create(mk_input("Tarefa editada no S25"), t_create)
            .unwrap();
        for item in [&t_done, &t_del, &t_snooze, &t_text] {
            sync.enqueue_local_mutation(item, 0, t_create).unwrap();
            assert_eq!(
                due_trigger_with_grace(item, now_alarm, None, TRIGGER_GRACE_MS),
                Some(trigger_09_40)
            );
        }

        // Sincroniza v1 inicial para estabelecer `base_copies` e limpar a outbox.
        let initial_out = run_local_sync(
            &mut store,
            &mut sync,
            &target,
            &creds,
            &mailbox,
            t_create + 1_000,
        );
        assert!(initial_out.dismiss_ids.is_empty());

        let push_phone_v2 = |item: &TodoItem, mut_id: &str| {
            let env = SyncEnvelope {
                contract_version: 1,
                mutation_id: mut_id.into(),
                device_id: "dev-phone-s25".into(),
                origin_role: "phone".into(),
                entity_type: "task".into(),
                entity_id: item.id.clone(),
                base_version: 1,
                new_version: 2,
                updated_at: iso_utc(now_alarm + 5_000),
                payload: serde_json::to_value(item).unwrap(),
            };
            mailbox.push_for_pc_envelope(&creds, &env);
        };

        let mut r_done = t_done.clone();
        r_done.done = true;
        r_done.done_at = Some(iso_utc(now_alarm + 5_000));
        r_done.version = 2;
        push_phone_v2(&r_done, "mut-phone-done");

        let mut r_del = t_del.clone();
        r_del.deleted_at = Some(iso_utc(now_alarm + 5_000));
        r_del.version = 2;
        push_phone_v2(&r_del, "mut-phone-del");

        let mut r_snooze = t_snooze.clone();
        r_snooze.snoozed_until = Some(iso_utc(snooze_09_55));
        r_snooze.version = 2;
        push_phone_v2(&r_snooze, "mut-phone-snooze");

        let mut r_text = t_text.clone();
        r_text.text = "Tarefa editada no S25 (novo título)".into();
        r_text.priority = TodoPriority::High;
        r_text.version = 2;
        push_phone_v2(&r_text, "mut-phone-text");

        let out = run_local_sync(
            &mut store,
            &mut sync,
            &target,
            &creds,
            &mailbox,
            now_alarm + 10_000,
        );
        assert!(out.changed_tasks);
        assert!(out.dismiss_ids.contains(&t_done.id));
        assert!(out.dismiss_ids.contains(&t_del.id));
        assert!(out.dismiss_ids.contains(&t_snooze.id));
        assert!(!out.dismiss_ids.contains(&t_text.id));

        // Concluída e excluída não disparam nunca mais no scheduler (nem com `last_fired = None`).
        let done_item = store.find_any(&t_done.id).unwrap();
        assert!(done_item.done);
        assert_eq!(
            due_trigger_with_grace(done_item, now_alarm + 20_000, None, TRIGGER_GRACE_MS),
            None
        );
        assert_eq!(
            due_trigger_with_grace(
                done_item,
                utc_ms_from_local(2026, 11, 15, 10, 0, TODO_TIME_ZONE),
                None,
                TRIGGER_GRACE_MS,
            ),
            None
        );

        let del_item = store.find_any(&t_del.id).unwrap();
        assert!(del_item.is_tombstoned());
        assert_eq!(
            due_trigger_with_grace(del_item, now_alarm + 20_000, None, TRIGGER_GRACE_MS),
            None
        );

        // Adiada cancela alerta anterior (não dispara antes das 09:55) e reagenda para `snoozed_until`.
        let snoozed_item = store.find_any(&t_snooze.id).unwrap();
        assert_eq!(
            due_trigger_with_grace(snoozed_item, now_alarm + 20_000, None, TRIGGER_GRACE_MS),
            None
        );
        assert_eq!(
            due_trigger_with_grace(snoozed_item, snooze_09_55 + 5_000, None, TRIGGER_GRACE_MS),
            Some(snooze_09_55)
        );

        // Edição remota só de texto/prioridade não re-dispara alarme já disparado às 09:40.
        let edited_item = store.find_any(&t_text.id).unwrap();
        assert_eq!(edited_item.version, 2);
        assert_eq!(
            due_trigger_with_grace(
                edited_item,
                now_alarm + 20_000,
                Some((1, trigger_09_40)),
                TRIGGER_GRACE_MS
            ),
            None
        );

        // Também em reconciliação concorrente (3 vias): `snoozed_until` ou `done` remoto gera `dismiss_ids`.
        let local_edited = store
            .update(UpdateTaskInput {
                id: t_text.id.clone(),
                text: None,
                due: None,
                due_date: None,
                due_time: None,
                time_zone: None,
                alert_minutes: None,
                priority: Some(TodoPriority::Urgent),
                tags: None,
                recurrence: None,
                clear_snooze: false,
                restore_rollover: None,
            })
            .unwrap();
        sync.enqueue_local_mutation(&local_edited, 2, now_alarm + 25_000)
            .unwrap();

        let snooze_10_05 = utc_ms_from_local(2026, 11, 15, 10, 5, TODO_TIME_ZONE);
        let mut r_concurrent_snooze = r_text.clone();
        r_concurrent_snooze.snoozed_until = Some(iso_utc(snooze_10_05));
        r_concurrent_snooze.version = 3;
        let concurrent_env = SyncEnvelope {
            contract_version: 1,
            mutation_id: "mut-phone-concurrent-snooze".into(),
            device_id: "dev-phone-s25".into(),
            origin_role: "phone".into(),
            entity_type: "task".into(),
            entity_id: t_text.id.clone(),
            base_version: 2,
            new_version: 3,
            updated_at: iso_utc(now_alarm + 30_000),
            payload: serde_json::to_value(&r_concurrent_snooze).unwrap(),
        };
        mailbox.push_for_pc_envelope(&creds, &concurrent_env);

        let concurrent_out = run_local_sync(
            &mut store,
            &mut sync,
            &target,
            &creds,
            &mailbox,
            now_alarm + 35_000,
        );
        assert!(concurrent_out.dismiss_ids.contains(&t_text.id));
        let merged = store.find_any(&t_text.id).unwrap();
        assert_eq!(merged.priority, TodoPriority::Urgent);
        assert_eq!(
            due_trigger_with_grace(
                merged,
                snooze_10_05 + 5_000,
                Some((1, trigger_09_40)),
                TRIGGER_GRACE_MS
            ),
            Some(snooze_10_05)
        );

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn test_should_dismiss_reminder_on_remote_change_cases() {
        let base = sample_item("t-eval-1", "Comprar café", 1);
        assert!(base.has_alarm_time());

        // 1. Conclusão remota (done: true)
        let mut done_item = base.clone();
        done_item.done = true;
        assert!(should_dismiss_reminder_on_remote_change(
            Some(&base),
            &done_item
        ));
        assert!(should_dismiss_reminder_on_remote_change(None, &done_item));

        // 2. Exclusão remota (tombstone)
        let mut tombstoned = base.clone();
        tombstoned.deleted_at = Some("2026-11-15T10:00:00Z".into());
        assert!(should_dismiss_reminder_on_remote_change(
            Some(&base),
            &tombstoned
        ));
        assert!(should_dismiss_reminder_on_remote_change(None, &tombstoned));

        // 3. Perda de alarme (!has_alarm_time)
        let mut no_alarm = base.clone();
        no_alarm.due_date = None;
        no_alarm.due_time = None;
        assert!(!no_alarm.has_alarm_time());
        // Se tinha alarme no PC e perdeu -> deve dispensar
        assert!(should_dismiss_reminder_on_remote_change(
            Some(&base),
            &no_alarm
        ));
        // Se não tinha alarme no PC nem remoto -> false
        let mut base_no_alarm = base.clone();
        base_no_alarm.due_date = None;
        base_no_alarm.due_time = None;
        assert!(!should_dismiss_reminder_on_remote_change(
            Some(&base_no_alarm),
            &no_alarm
        ));
        // Se não havia cópia local e remoto veio sem alarme e sem snooze -> false
        assert!(!should_dismiss_reminder_on_remote_change(None, &no_alarm));

        // 4. Alteração de adiamento (snoozed_until)
        let mut snoozed = base.clone();
        snoozed.snoozed_until = Some("2026-11-20T10:30:00Z".into());
        // Novo item vindo com snooze sem cópia local prévia
        assert!(should_dismiss_reminder_on_remote_change(None, &snoozed));
        // Cópia local sem snooze e remoto com snooze
        assert!(should_dismiss_reminder_on_remote_change(
            Some(&base),
            &snoozed
        ));
        // Ambos com mesmo snooze -> false
        assert!(!should_dismiss_reminder_on_remote_change(
            Some(&snoozed),
            &snoozed
        ));
        // Remoto com snooze diferente
        let mut snoozed_again = snoozed.clone();
        snoozed_again.snoozed_until = Some("2026-11-20T11:00:00Z".into());
        assert!(should_dismiss_reminder_on_remote_change(
            Some(&snoozed),
            &snoozed_again
        ));

        // 5. Reagendamento (T05)
        let mut resched_date = base.clone();
        resched_date.due_date = Some("2026-11-21".into());
        assert!(should_dismiss_reminder_on_remote_change(
            Some(&base),
            &resched_date
        ));

        let mut resched_time = base.clone();
        resched_time.due_time = Some("15:00".into());
        assert!(should_dismiss_reminder_on_remote_change(
            Some(&base),
            &resched_time
        ));

        let mut resched_tz = base.clone();
        resched_tz.time_zone = "UTC".into();
        assert!(should_dismiss_reminder_on_remote_change(
            Some(&base),
            &resched_tz
        ));

        let mut resched_alert = base.clone();
        resched_alert.alert_minutes = 10;
        assert!(should_dismiss_reminder_on_remote_change(
            Some(&base),
            &resched_alert
        ));

        // 6. Edição de título apenas ou prioridade -> false
        let mut text_edit = base.clone();
        text_edit.text = "Comprar café torrado especial".into();
        assert!(!should_dismiss_reminder_on_remote_change(
            Some(&base),
            &text_edit
        ));

        let mut prio_edit = base.clone();
        prio_edit.priority = TodoPriority::Urgent;
        assert!(!should_dismiss_reminder_on_remote_change(
            Some(&base),
            &prio_edit
        ));
    }

    #[test]
    fn sync_module_never_logs_or_prints() {
        let src = include_str!("sync.rs");
        let code = src.split("#[cfg(test)]").next().unwrap();
        for forbidden in ["println!", "eprintln!", "dbg!", "log::", "tracing::"] {
            assert!(
                !code.contains(forbidden),
                "tasks/sync.rs must not use {forbidden}"
            );
        }
    }

    fn make_pulled_task(
        seq: u64,
        mutation_id: &str,
        device_id: &str,
        base_version: u32,
        item: TodoItem,
        updated_at: &str,
    ) -> PulledItem {
        let payload = serde_json::to_value(&item).unwrap();
        let envelope = SyncEnvelope {
            contract_version: 1,
            mutation_id: mutation_id.into(),
            device_id: device_id.into(),
            origin_role: "phone".into(),
            entity_type: "task".into(),
            entity_id: item.id.clone(),
            base_version,
            new_version: item.version,
            updated_at: updated_at.into(),
            payload,
        };
        PulledItem::Task {
            seq,
            envelope,
            item,
            extra_fields: BTreeMap::new(),
        }
    }

    #[test]
    fn apply_pulled_batch_flushes_task_store_once_and_skips_when_not_dirty() {
        let dir = temp_dir("batch-single-flush");
        let mut store = TaskStore::load_at(dir.clone());
        let mut sync = SyncStore::load_at(dir.clone());
        let now = 1_794_744_000_000;

        let pulled = vec![
            make_pulled_task(
                1,
                "m-1",
                "phone-1",
                0,
                sample_item("t-1", "Task 1", 1),
                "2026-11-15T10:00:00Z",
            ),
            make_pulled_task(
                2,
                "m-2",
                "phone-1",
                0,
                sample_item("t-2", "Task 2", 1),
                "2026-11-15T10:01:00Z",
            ),
            make_pulled_task(
                3,
                "m-3",
                "phone-1",
                0,
                sample_item("t-3", "Task 3", 1),
                "2026-11-15T10:02:00Z",
            ),
        ];

        let before_writes = store.persist_count();
        let res = apply_pulled_batch(&mut store, &mut sync, &pulled, now).unwrap();
        assert!(res.changed_tasks);
        assert_eq!(res.max_seq, 3);
        assert_eq!(store.persist_count() - before_writes, 1);
        assert_eq!(store.all_items().len(), 3);

        // A batch with only poison, quarantine, duplicate, and expired (>= 90d) envelopes
        // must not persist TaskStore at all, while still persisting SyncStore.
        let non_dirty = vec![
            PulledItem::Poison { seq: 4 },
            PulledItem::Quarantine {
                seq: 5,
                mutation_id: Some("q-5".into()),
                raw: serde_json::json!({"contract_version": 2}),
            },
            // Duplicate of m-1
            make_pulled_task(
                6,
                "m-1",
                "phone-1",
                0,
                sample_item("t-1", "Duplicate", 1),
                "2026-11-15T10:00:00Z",
            ),
            // Expired (> 90 days old) unknown task
            make_pulled_task(
                7,
                "m-expired",
                "phone-1",
                0,
                sample_item("t-old", "Old Tombstone", 1),
                "2026-01-01T00:00:00Z",
            ),
        ];
        let before_non_dirty = store.persist_count();
        let res2 = apply_pulled_batch(&mut store, &mut sync, &non_dirty, now).unwrap();
        assert!(!res2.changed_tasks);
        assert_eq!(res2.max_seq, 7);
        assert_eq!(store.persist_count(), before_non_dirty);
        assert_eq!(sync.state.poison_count, 1);
        assert_eq!(sync.quarantined().len(), 1);
        assert!(store.find_any("t-old").is_none());

        let reloaded_sync = SyncStore::load_at(dir.clone());
        assert_eq!(reloaded_sync.state.poison_count, 1);
        assert_eq!(reloaded_sync.quarantined().len(), 1);

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn apply_pulled_batch_handles_duplicate_ids_and_outbox_changes_within_one_page() {
        let dir = temp_dir("batch-dup-outbox");
        let mut store = TaskStore::load_at(dir.clone());
        let mut sync = SyncStore::load_at(dir.clone());
        let now = 1_794_744_000_000;

        // Seed task for outbox-addition merge test: local changed priority, remote will change text.
        let base_merge = sample_item("dup-merge", "Original", 1);
        let mut local_merge = base_merge.clone();
        local_merge.priority = TodoPriority::Urgent;
        local_merge.version = 2;
        store.upsert_remote(local_merge.clone()).unwrap();
        sync.state
            .base_copies
            .insert("dup-merge".into(), base_merge);
        sync.state.item_meta.insert(
            "dup-merge".into(),
            ItemSyncMeta {
                last_updated_at: "2026-11-15T09:00:00Z".into(),
                last_device_id: sync.device_id().to_string(),
                unsynced: true,
            },
        );

        // Seed task for outbox-removal merge test: local is in outbox with older timestamp,
        // first remote wins LWW and clears outbox, second remote fast-forwards.
        let base_clear = sample_item("dup-clear", "Base clear", 1);
        let mut local_clear = base_clear.clone();
        local_clear.text = "Local stale".into();
        local_clear.version = 2;
        store.upsert_remote(local_clear.clone()).unwrap();
        sync.state
            .base_copies
            .insert("dup-clear".into(), base_clear);
        sync.enqueue_local_mutation(&local_clear, 1, now - 600_000)
            .unwrap();

        let mut remote_merge_1 = sample_item("dup-merge", "Remote text 1", 2);
        remote_merge_1.priority = TodoPriority::Normal;
        // Second envelope for dup-merge tries to fast-forward from version 3 (the merged version)
        // with Normal priority; because outbox_ids was updated to include dup-merge, it MUST merge
        // and preserve Urgent priority instead of overwriting via fast-forward.
        let mut remote_merge_2 = sample_item("dup-merge", "Remote text 2", 4);
        remote_merge_2.priority = TodoPriority::Normal;

        let remote_clear_1 = sample_item("dup-clear", "Remote newer 1", 2);
        let remote_clear_2 = sample_item("dup-clear", "Remote newer 2", 4);

        let pulled = vec![
            // Duplicate ID: create then update in the same page
            make_pulled_task(
                1,
                "m-dup-1",
                "phone-1",
                0,
                sample_item("dup-create", "V1", 1),
                "2026-11-15T10:00:00Z",
            ),
            make_pulled_task(
                2,
                "m-dup-2",
                "phone-1",
                1,
                sample_item("dup-create", "V2", 2),
                "2026-11-15T10:01:00Z",
            ),
            // Merge that adds to outbox, then second envelope for same ID in same page
            make_pulled_task(
                3,
                "m-merge-1",
                "phone-1",
                1,
                remote_merge_1,
                "2026-11-15T10:02:00Z",
            ),
            make_pulled_task(
                4,
                "m-merge-2",
                "phone-1",
                3,
                remote_merge_2,
                "2026-11-15T10:03:00Z",
            ),
            // Merge that clears outbox, then fast-forward envelope for same ID in same page
            make_pulled_task(
                5,
                "m-clear-1",
                "phone-1",
                1,
                remote_clear_1,
                "2026-11-15T12:10:00Z",
            ),
            make_pulled_task(
                6,
                "m-clear-2",
                "phone-1",
                3,
                remote_clear_2,
                "2026-11-15T12:15:00Z",
            ),
        ];

        let before_writes = store.persist_count();
        apply_pulled_batch(&mut store, &mut sync, &pulled, now).unwrap();
        assert_eq!(store.persist_count() - before_writes, 1);

        // No duplicate entries in store.items
        assert_eq!(
            store
                .all_items()
                .iter()
                .filter(|i| i.id == "dup-create")
                .count(),
            1
        );
        let created = store.find_any("dup-create").unwrap();
        assert_eq!(created.text, "V2");
        assert_eq!(created.version, 2);

        // Outbox addition respected by second envelope in same batch
        let merged = store.find_any("dup-merge").unwrap();
        assert_eq!(merged.priority, TodoPriority::Urgent);
        assert_eq!(merged.text, "Remote text 2");
        assert!(sync
            .outbox()
            .iter()
            .any(|e| e.envelope.entity_id == "dup-merge"));

        // Outbox removal respected by second envelope in same batch (fast-forward v3 -> v4)
        let cleared = store.find_any("dup-clear").unwrap();
        assert_eq!(cleared.text, "Remote newer 2");
        assert_eq!(cleared.version, 4);
        assert!(!sync
            .outbox()
            .iter()
            .any(|e| e.envelope.entity_id == "dup-clear"));
        assert!(!sync
            .state
            .conflicts
            .values()
            .any(|c| c.entity_id == "dup-clear"));

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn apply_pulled_batch_rolls_back_task_store_and_sync_store_on_write_error() {
        let dir = temp_dir("batch-rollback");
        let mut store = TaskStore::load_at(dir.clone());
        let mut sync = SyncStore::load_at(dir.clone());
        let now = 1_794_744_000_000;

        let initial = sample_item("keep-1", "Original", 1);
        store.upsert_remote(initial.clone()).unwrap();
        sync.persist().unwrap();

        let sync_json_before = fs::read(dir.join("sync.json")).unwrap();
        let applied_before = sync.state.applied_mutations.len();
        let poison_before = sync.state.poison_count;

        // Replace todo.json with a non-empty directory so write_atomic's rename fails cross-platform.
        let todo_path = dir.join("todo.json");
        fs::remove_file(&todo_path).unwrap();
        fs::create_dir(&todo_path).unwrap();
        fs::write(todo_path.join("block"), b"x").unwrap();

        let pulled = vec![
            PulledItem::Poison { seq: 1 },
            make_pulled_task(
                2,
                "m-fail-1",
                "phone-1",
                1,
                sample_item("keep-1", "Should Rollback", 2),
                "2026-11-15T10:00:00Z",
            ),
            make_pulled_task(
                3,
                "m-fail-2",
                "phone-1",
                0,
                sample_item("new-fail", "Should Not Exist", 1),
                "2026-11-15T10:01:00Z",
            ),
        ];

        assert!(apply_pulled_batch(&mut store, &mut sync, &pulled, now).is_err());

        // TaskStore rolled back in memory
        assert_eq!(store.all_items().len(), 1);
        assert_eq!(store.find_any("keep-1").unwrap().text, "Original");
        assert!(store.find_any("new-fail").is_none());

        // SyncStore rolled back in memory and untouched on disk
        assert_eq!(sync.state.applied_mutations.len(), applied_before);
        assert_eq!(sync.state.poison_count, poison_before);
        assert!(!sync.has_applied("m-fail-1"));
        assert!(!sync.state.base_copies.contains_key("new-fail"));
        assert_eq!(fs::read(dir.join("sync.json")).unwrap(), sync_json_before);

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn apply_pulled_batch_100_items_over_1000_store_persists_once() {
        let dir = temp_dir("batch-100-over-1000");
        let initial_items: Vec<TodoItem> = (0..1000)
            .map(|i| sample_item(&format!("task-{i:04}"), &format!("Task {i}"), 1))
            .collect();
        let initial_json = serde_json::json!({
            "schema_version": 2,
            "items": initial_items,
        });
        fs::write(
            dir.join("todo.json"),
            serde_json::to_vec_pretty(&initial_json).unwrap(),
        )
        .unwrap();

        let mut store = TaskStore::load_at(dir.clone());
        let mut sync = SyncStore::load_at(dir.clone());
        let now = 1_794_744_000_000;

        let mut pulled = Vec::with_capacity(100);
        for seq in 1..=100u64 {
            let (id, base_v, new_v, text) = if seq <= 50 {
                let idx = 500 + (seq - 1);
                (format!("task-{idx:04}"), 1, 2, format!("Updated {idx}"))
            } else {
                let idx = 1000 + (seq - 51);
                (format!("task-{idx:04}"), 0, 1, format!("Inserted {idx}"))
            };
            pulled.push(make_pulled_task(
                seq,
                &format!("m-perf-{seq}"),
                "phone-1",
                base_v,
                sample_item(&id, &text, new_v),
                "2026-11-15T12:00:00Z",
            ));
        }

        let before_writes = store.persist_count();
        let res = apply_pulled_batch(&mut store, &mut sync, &pulled, now).unwrap();
        assert!(res.changed_tasks);
        assert_eq!(res.max_seq, 100);
        assert_eq!(store.persist_count() - before_writes, 1);
        assert_eq!(store.all_items().len(), 1050);
        assert_eq!(store.find_any("task-0500").unwrap().text, "Updated 500");
        assert_eq!(store.find_any("task-1049").unwrap().text, "Inserted 1049");

        let reloaded = TaskStore::load_at(dir.clone());
        assert_eq!(reloaded.all_items().len(), 1050);
        assert_eq!(reloaded.find_any("task-0500").unwrap().text, "Updated 500");
        assert_eq!(
            reloaded.find_any("task-1049").unwrap().text,
            "Inserted 1049"
        );

        let _ = fs::remove_dir_all(dir);
    }

    fn spawn_keep_alive_relay_mock(
        expected_posts: usize,
    ) -> (
        Target,
        std::sync::Arc<std::sync::atomic::AtomicUsize>,
        std::thread::JoinHandle<()>,
    ) {
        use std::io::{Read, Write};
        use std::net::TcpListener;
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::sync::Arc;

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let accepts = Arc::new(AtomicUsize::new(0));
        let accepts_bg = Arc::clone(&accepts);
        let total_requests = expected_posts + 2; // 1 list + N posts + 1 stats

        let server = std::thread::spawn(move || {
            let mut served = 0usize;
            while served < total_requests {
                let (mut sock, _) = listener.accept().unwrap();
                accepts_bg.fetch_add(1, Ordering::SeqCst);
                let mut buf = Vec::new();
                let mut tmp = [0u8; 4096];

                while served < total_requests {
                    let Some(head_end) = (loop {
                        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                            break Some(pos);
                        }
                        let n = sock.read(&mut tmp).unwrap();
                        if n == 0 {
                            break None;
                        }
                        buf.extend_from_slice(&tmp[..n]);
                    }) else {
                        break;
                    };
                    let head = std::str::from_utf8(&buf[..head_end]).unwrap().to_string();
                    let req_line = head.lines().next().unwrap();
                    let cl: usize = head
                        .lines()
                        .find_map(|l| {
                            l.split_once(':').and_then(|(k, v)| {
                                k.eq_ignore_ascii_case("content-length")
                                    .then(|| v.trim().parse::<usize>().ok())
                                    .flatten()
                            })
                        })
                        .unwrap_or(0);
                    let total_len = head_end + 4 + cl;
                    while buf.len() < total_len {
                        let n = sock.read(&mut tmp).unwrap();
                        assert!(n > 0, "unexpected EOF reading request body");
                        buf.extend_from_slice(&tmp[..n]);
                    }
                    let (code, body) = if req_line.starts_with("GET /v1/mailbox/")
                        && req_line.contains("/messages?")
                    {
                        (
                            200,
                            r#"{"messages":[],"latestSeq":0,"pendingCount":0}"#.to_string(),
                        )
                    } else if req_line.starts_with("POST /v1/mailbox/")
                        && req_line.contains("/messages?")
                    {
                        (
                            201,
                            format!(
                                r#"{{"seq":{},"id":"msg-{}","createdAt":1794668401000,"duplicate":false}}"#,
                                served, served
                            ),
                        )
                    } else if req_line.starts_with("GET /v1/mailbox/")
                        && req_line.contains("/stats")
                    {
                        (
                            200,
                            r#"{"pendingPc":0,"pendingPhone":0,"storedBytes":0,"revoked":false}"#
                                .to_string(),
                        )
                    } else {
                        panic!("unexpected request: {req_line}");
                    };
                    buf.drain(..total_len);
                    let resp = format!(
                        "HTTP/1.1 {code} OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: keep-alive\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    sock.write_all(resp.as_bytes()).unwrap();
                    sock.flush().unwrap();
                    served += 1;
                }
            }
        });

        (
            Target {
                tls: false,
                host: "127.0.0.1".into(),
                port,
            },
            accepts,
            server,
        )
    }

    #[test]
    fn benchmark_outbox_push_50_items_os_thread_and_spawn_blocking() {
        use std::sync::atomic::Ordering;
        use std::time::Instant;

        let n = 50usize;
        let now = 1_794_744_000_000;

        let run_case = |label: &str, inside_tokio: bool| -> (std::time::Duration, usize, usize) {
            let dir = temp_dir(&format!("bench-50-{label}"));
            let mut store = TaskStore::load_at(dir.clone());
            let mut sync = SyncStore::load_at(dir.clone());
            let (_, creds) = test_creds(91);
            sync.ensure_room(&creds.room, store.all_items(), now)
                .unwrap();

            for i in 0..n {
                let item = store
                    .create(
                        CreateTaskInput {
                            text: format!("Bench task {i}"),
                            due: None,
                            due_date: None,
                            due_time: None,
                            time_zone: None,
                            alert_minutes: None,
                            priority: None,
                            tags: Vec::new(),
                            subtasks: Vec::new(),
                            recurrence: None,
                            source: None,
                        },
                        now + i as i64,
                    )
                    .unwrap();
                sync.enqueue_local_mutation(&item, 0, now + i as i64)
                    .unwrap();
            }

            let (target, accepts, server) = spawn_keep_alive_relay_mock(n);
            let writes_before = sync.persist_count();
            let start = Instant::now();

            let (outcome, writes_after, sync_state) = if inside_tokio {
                let rt = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                    .unwrap();
                rt.block_on(async move {
                    tokio::task::spawn_blocking(move || {
                        let outcome = run_local_sync(
                            &mut store,
                            &mut sync,
                            &target,
                            &creds,
                            &RelayMailboxTransport,
                            now + 10_000,
                        );
                        (outcome, sync.persist_count(), sync.status(true).state)
                    })
                    .await
                    .unwrap()
                })
            } else {
                let outcome = run_local_sync(
                    &mut store,
                    &mut sync,
                    &target,
                    &creds,
                    &RelayMailboxTransport,
                    now + 10_000,
                );
                (outcome, sync.persist_count(), sync.status(true).state)
            };

            let elapsed = start.elapsed();
            server.join().unwrap();
            assert!(outcome.pause.is_none());
            assert_eq!(sync_state, TaskSyncState::Synced);
            let accept_count = accepts.load(Ordering::SeqCst);
            let write_count = writes_after - writes_before;
            let _ = fs::remove_dir_all(dir);
            (elapsed, accept_count, write_count)
        };

        let (_os_elapsed, os_accepts, os_writes) = run_case("os-thread", false);
        let (_tokio_elapsed, tokio_accepts, tokio_writes) = run_case("spawn-blocking", true);

        assert_eq!(os_accepts, 1);
        assert_eq!(os_writes, 1);
        assert_eq!(tokio_accepts, 1);
        assert_eq!(tokio_writes, 1);
    }

    #[test]
    fn outbox_push_20_items_persists_once_on_success_and_flushes_on_mid_queue_failure() {
        use std::sync::atomic::{AtomicUsize, Ordering};

        struct FailAfterNPosts {
            inner: MemMailbox,
            fail_on_post_index: usize,
            posts: AtomicUsize,
        }

        impl MailboxTransport for FailAfterNPosts {
            fn post(
                &self,
                target: &Target,
                creds: &Credentials,
                to: MailboxRole,
                msg_id: &str,
                body: &[u8],
            ) -> Result<MailboxPostOutcome, MailboxHttpError> {
                let idx = self.posts.fetch_add(1, Ordering::SeqCst);
                if idx == self.fail_on_post_index {
                    return Err(MailboxHttpError::Transport("relay unreachable".into()));
                }
                self.inner.post(target, creds, to, msg_id, body)
            }

            fn list(
                &self,
                target: &Target,
                creds: &Credentials,
                for_role: MailboxRole,
                after_seq: u64,
                limit: u32,
            ) -> Result<MailboxListResponse, MailboxHttpError> {
                self.inner.list(target, creds, for_role, after_seq, limit)
            }

            fn ack(
                &self,
                target: &Target,
                creds: &Credentials,
                for_role: MailboxRole,
                upto_seq: u64,
            ) -> Result<MailboxAckResponse, MailboxHttpError> {
                self.inner.ack(target, creds, for_role, upto_seq)
            }

            fn stats(
                &self,
                target: &Target,
                creds: &Credentials,
            ) -> Result<MailboxStatsResponse, MailboxHttpError> {
                self.inner.stats(target, creds)
            }
        }

        let now = 1_794_744_000_000;

        // 1) Success path: 20 outbox items -> exactly 1 Todo/sync.json write
        let dir_ok = temp_dir("batch-outbox-20-ok");
        let mut store_ok = TaskStore::load_at(dir_ok.clone());
        let mut sync_ok = SyncStore::load_at(dir_ok.clone());
        let (target, creds) = test_creds(92);
        sync_ok
            .ensure_room(&creds.room, store_ok.all_items(), now)
            .unwrap();
        for i in 0..20 {
            let item = store_ok
                .create(
                    CreateTaskInput {
                        text: format!("Batch ok {i}"),
                        due: None,
                        due_date: None,
                        due_time: None,
                        time_zone: None,
                        alert_minutes: None,
                        priority: None,
                        tags: Vec::new(),
                        subtasks: Vec::new(),
                        recurrence: None,
                        source: None,
                    },
                    now + i as i64,
                )
                .unwrap();
            sync_ok
                .enqueue_local_mutation(&item, 0, now + i as i64)
                .unwrap();
        }
        let mailbox_ok = MemMailbox::default();
        let writes_before = sync_ok.persist_count();
        let outcome_ok = run_local_sync(
            &mut store_ok,
            &mut sync_ok,
            &target,
            &creds,
            &mailbox_ok,
            now + 1000,
        );
        assert!(outcome_ok.pause.is_none());
        assert_eq!(sync_ok.persist_count() - writes_before, 1);
        assert!(sync_ok.outbox().is_empty());

        let reloaded_ok = SyncStore::load_at(dir_ok.clone());
        assert!(reloaded_ok.outbox().is_empty());
        assert_eq!(reloaded_ok.state.base_copies.len(), 20);
        let _ = fs::remove_dir_all(dir_ok);

        // 2) Mid-queue failure path: fails on 11th item -> first 10 persisted as sent, remaining 10 stay queued
        let dir_fail = temp_dir("batch-outbox-20-fail");
        let mut store_fail = TaskStore::load_at(dir_fail.clone());
        let mut sync_fail = SyncStore::load_at(dir_fail.clone());
        sync_fail
            .ensure_room(&creds.room, store_fail.all_items(), now)
            .unwrap();
        for i in 0..20 {
            let item = store_fail
                .create(
                    CreateTaskInput {
                        text: format!("Batch fail {i}"),
                        due: None,
                        due_date: None,
                        due_time: None,
                        time_zone: None,
                        alert_minutes: None,
                        priority: None,
                        tags: Vec::new(),
                        subtasks: Vec::new(),
                        recurrence: None,
                        source: None,
                    },
                    now + i as i64,
                )
                .unwrap();
            sync_fail
                .enqueue_local_mutation(&item, 0, now + i as i64)
                .unwrap();
        }
        let transport_fail = FailAfterNPosts {
            inner: MemMailbox::default(),
            fail_on_post_index: 10,
            posts: AtomicUsize::new(0),
        };
        let outcome_fail = run_local_sync(
            &mut store_fail,
            &mut sync_fail,
            &target,
            &creds,
            &transport_fail,
            now + 1000,
        );
        assert_eq!(outcome_fail.pause, Some(SyncPauseReason::Backoff));
        assert_eq!(sync_fail.outbox().len(), 10);
        assert_eq!(sync_fail.outbox()[0].attempts, 1);

        let reloaded_fail = SyncStore::load_at(dir_fail.clone());
        assert_eq!(reloaded_fail.outbox().len(), 10);
        assert_eq!(reloaded_fail.outbox()[0].attempts, 1);
        assert_eq!(reloaded_fail.state.base_copies.len(), 10);
        let _ = fs::remove_dir_all(dir_fail);
    }

    #[test]
    fn reconcile_three_way_merges_tags_additions_and_removals() {
        let mut base = sample_item("t-tags", "Revisar proposta", 1);
        base.tags = vec!["trabalho".into(), "antiga".into()];
        let mut local = base.clone();
        local.tags = vec!["trabalho".into(), "cliente".into()];
        let mut remote = base.clone();
        remote.tags = vec!["trabalho".into(), "antiga".into(), "urgente".into()];

        let res = reconcile_three_way(
            Some(&base),
            &local,
            None,
            "2026-12-01T10:00:00Z",
            "pc-1",
            &remote,
            &BTreeMap::new(),
            "2026-12-01T10:01:00Z",
            "phone-1",
            2,
        );
        assert_eq!(
            res.item.tags,
            vec![
                "trabalho".to_string(),
                "cliente".to_string(),
                "urgente".to_string()
            ]
        );
    }
}
