//! Motor comum de sync v1.1 (F12-06b; `CONTRATO-SYNC.md`, §9.1, §9.2 e §9.3).
//!
//! Mantém o estado v1.1 em `sync_v11.json`, separado de `sync.json` das tarefas,
//! para que um rollback para versão anterior continue lendo todas as tarefas sem perda.
//! Nenhum erro ou código aqui registra segredos ou conteúdo do usuário.

#![allow(dead_code)]

use std::collections::{BTreeMap, BTreeSet};
use std::path::PathBuf;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::model::TodoItem;
use super::store::TaskStore;
use super::sync::{
    apply_pulled_batch, new_uuid_v4, parse_pulled_json, room_tag, safe_http_error,
    MailboxTransport, PulledItem, SyncCycleOutcome, SyncPauseReason, SyncStore,
    OUTBOX_PERSIST_BATCH_SIZE_V1, PULL_PAGE_LIMIT_V1,
};
use super::sync_store_common::{
    is_within_retention, load_json_state, persist_json_state, RETENTION_90_DAYS_MS,
};
use crate::phone_link::relay_client::{Credentials, MailboxHttpError, Target};
use crate::phone_link::relay_crypto::{k_mailbox, open_mailbox, seal_mailbox, MailboxRole};
use crate::sync_contract::{parse_entity, OriginRole, PeerInfo, SyncEnvelopeV11, SyncPayload};
use crate::whatsapp::gateway::iso_utc;

pub const V11_SYNC_SCHEMA_VERSION: u32 = 1;
pub const V11_SYNC_FILENAME: &str = "sync_v11.json";
/// §9.3: os tipos da v1.1 somam no máximo 200 mensagens pendentes para o par.
pub const V11_MAX_PENDING_MESSAGES: usize = 200;
/// §9.3: os tipos da v1.1 somam no máximo 8 MiB pendentes para o par.
pub const V11_MAX_PENDING_BYTES: usize = 8 * 1024 * 1024;
/// §9.3: pendente zerado em `/stats` só confirma entrega antes de 30 dias do `POST`.
pub const THIRTY_DAYS_MS: i64 = 30 * 86_400 * 1000;

/// Configuração de habilitação por tipo (fatia b: apenas `task` habilitado por padrão).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SyncV11Config {
    pub app: String,
    pub app_version: String,
    pub enabled_types: BTreeSet<String>,
    pub chunks_supported: bool,
    pub initial_sync_done: Option<bool>,
}

impl Default for SyncV11Config {
    fn default() -> Self {
        let mut enabled_types = BTreeSet::new();
        enabled_types.insert("task".to_string());
        Self {
            app: "lumen".to_string(),
            app_version: env!("CARGO_PKG_VERSION").to_string(),
            enabled_types,
            chunks_supported: false,
            initial_sync_done: None,
        }
    }
}

impl SyncV11Config {
    pub fn with_enabled_type(mut self, entity_type: &str) -> Self {
        self.enabled_types.insert(entity_type.to_string());
        self
    }

    #[allow(dead_code)]
    pub fn with_chunks_supported(mut self, supported: bool) -> Self {
        self.chunks_supported = supported;
        self
    }

    #[allow(dead_code)]
    pub fn with_initial_sync_done(mut self, done: Option<bool>) -> Self {
        self.initial_sync_done = done;
        self
    }

    pub fn is_type_enabled(&self, entity_type: &str) -> bool {
        entity_type == "task" || self.enabled_types.contains(entity_type)
    }

    /// Lista ordenada de tipos que este app anuncia saber receber (`task` sempre presente).
    pub fn announced_entity_types(&self) -> Vec<String> {
        let mut set = self.enabled_types.clone();
        set.insert("task".to_string());
        set.into_iter().collect()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct OutboxV11Entry {
    pub envelope: SyncEnvelopeV11,
    pub queued_at: String,
    #[serde(default)]
    pub attempts: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct InFlightV11Entry {
    pub envelope: SyncEnvelopeV11,
    pub posted_at_ms: i64,
    pub size_bytes: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AppliedV11Mutation {
    pub mutation_id: String,
    pub applied_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct SyncV11FileState {
    #[serde(default = "default_v11_schema_version")]
    schema_version: u32,
    #[serde(default)]
    paired_room: Option<String>,
    #[serde(default)]
    remote_peer_info: Option<PeerInfo>,
    #[serde(default)]
    local_peer_info: Option<PeerInfo>,
    #[serde(default)]
    outbox: Vec<OutboxV11Entry>,
    #[serde(default)]
    in_flight: Vec<InFlightV11Entry>,
    #[serde(default)]
    applied_mutations: Vec<AppliedV11Mutation>,
    #[serde(default)]
    last_error: Option<String>,
}

fn default_v11_schema_version() -> u32 {
    V11_SYNC_SCHEMA_VERSION
}

impl Default for SyncV11FileState {
    fn default() -> Self {
        Self {
            schema_version: V11_SYNC_SCHEMA_VERSION,
            paired_room: None,
            remote_peer_info: None,
            local_peer_info: None,
            outbox: Vec::new(),
            in_flight: Vec::new(),
            applied_mutations: Vec::new(),
            last_error: None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct V11StatsOutcome {
    pub confirmed: usize,
    pub requeued_expired: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct QuarantineReplayOutcome {
    pub replayed: usize,
    pub removed_duplicates: usize,
    pub failed: usize,
    pub applied_entities: Vec<(String, String)>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SyncV11CycleOutcome {
    pub base: SyncCycleOutcome,
    pub peer_info_updated: bool,
    pub v11_applied: usize,
    pub v11_sent: usize,
    pub v11_confirmed: usize,
    pub v11_requeued_expired: usize,
    pub quarantine_replayed: usize,
    pub applied_entities: Vec<(String, String)>,
}

/// Handler de aplicação para um `entity_type` v1.1 (exceto `task` e `peer_info`).
/// Deve persistir a entidade de forma idempotente antes de retornar `Ok`.
pub trait EntityHandler: Send + Sync {
    fn entity_type(&self) -> &'static str;
    fn apply(
        &self,
        envelope: &SyncEnvelopeV11,
        seq: u64,
        now_ms: i64,
        store: &mut TaskStore,
    ) -> Result<bool, String>;

    fn on_room_changed(&self, _room: &str) -> Result<(), String> {
        Ok(())
    }

    fn on_peer_initial_sync_done(&self) -> Result<(), String> {
        Ok(())
    }

    fn evicts_outbox_on_apply(&self) -> bool {
        false
    }

    fn reload_from_disk(&self) {}
}

/// Registro de handlers por `entity_type`.
#[derive(Default, Clone)]
pub struct SyncHandlerRegistry {
    handlers: BTreeMap<String, Arc<dyn EntityHandler>>,
}

impl SyncHandlerRegistry {
    pub fn new() -> Self {
        Self {
            handlers: BTreeMap::new(),
        }
    }

    pub fn register<H: EntityHandler + 'static>(&mut self, handler: H) {
        self.handlers
            .insert(handler.entity_type().to_string(), Arc::new(handler));
    }

    #[allow(dead_code)]
    pub fn register_arc(&mut self, handler: Arc<dyn EntityHandler>) {
        self.handlers
            .insert(handler.entity_type().to_string(), handler);
    }

    pub fn get(&self, entity_type: &str) -> Option<&Arc<dyn EntityHandler>> {
        self.handlers.get(entity_type)
    }

    pub fn has(&self, entity_type: &str) -> bool {
        self.handlers.contains_key(entity_type)
    }

    pub fn handlers(&self) -> impl Iterator<Item = &Arc<dyn EntityHandler>> {
        self.handlers.values()
    }
}

pub struct SyncV11Store {
    dir: PathBuf,
    state: SyncV11FileState,
}

impl SyncV11Store {
    pub fn load_at(dir: PathBuf) -> Self {
        let state = load_json_state(
            &dir,
            V11_SYNC_FILENAME,
            V11_SYNC_SCHEMA_VERSION,
            |s: &mut SyncV11FileState| &mut s.schema_version,
        );
        Self { dir, state }
    }

    pub fn persist(&self) -> Result<(), String> {
        persist_json_state(&self.dir, V11_SYNC_FILENAME, &self.state)
    }

    /// Se este PC já trocou dados com algum celular.
    pub fn has_room(&self) -> bool {
        self.state.paired_room.is_some()
    }

    pub fn remote_peer_info(&self) -> Option<&PeerInfo> {
        self.state.remote_peer_info.as_ref()
    }

    #[allow(dead_code)]
    pub fn local_peer_info(&self) -> Option<&PeerInfo> {
        self.state.local_peer_info.as_ref()
    }

    #[allow(dead_code)]
    pub fn outbox(&self) -> &[OutboxV11Entry] {
        &self.state.outbox
    }

    #[allow(dead_code)]
    pub fn in_flight(&self) -> &[InFlightV11Entry] {
        &self.state.in_flight
    }

    pub fn in_flight_counts(&self) -> (usize, usize) {
        let bytes = self.state.in_flight.iter().map(|e| e.size_bytes).sum();
        (self.state.in_flight.len(), bytes)
    }

    #[allow(dead_code)]
    pub fn last_error(&self) -> Option<&str> {
        self.state.last_error.as_deref()
    }

    pub fn has_applied(&self, mutation_id: &str) -> bool {
        self.state
            .applied_mutations
            .iter()
            .any(|m| m.mutation_id == mutation_id)
    }

    pub fn record_applied(&mut self, mutation_id: String, now_ms: i64) {
        if !self.has_applied(&mutation_id) {
            self.state.applied_mutations.push(AppliedV11Mutation {
                mutation_id,
                applied_at: iso_utc(now_ms),
            });
        }
    }

    fn prune_applied_mutations(&mut self, now_ms: i64) {
        self.state
            .applied_mutations
            .retain(|entry| is_within_retention(&entry.applied_at, now_ms, RETENTION_90_DAYS_MS));
    }

    /// Detecta novo pareamento (por hash SHA-256 da sala), limpa o `peer_info` anterior
    /// e o estado da sala antiga, e agenda o anúncio `peer_info` quando necessário.
    pub fn ensure_room(
        &mut self,
        room: &str,
        device_id: &str,
        config: &SyncV11Config,
        now_ms: i64,
    ) -> Result<bool, String> {
        let tag = room_tag(room);
        let had_previous = self.state.paired_room.is_some();
        let room_changed = self.state.paired_room.as_deref() != Some(tag.as_str());
        if room_changed {
            self.state.paired_room = Some(tag);
            if had_previous {
                self.state.remote_peer_info = None;
                self.state.local_peer_info = None;
                self.state.outbox.clear();
                self.state.in_flight.clear();
                self.state.applied_mutations.clear();
                self.state.last_error = None;
            }
        }
        let queued = self.queue_peer_info_if_changed_inner(device_id, config, now_ms);
        if room_changed || queued {
            self.persist()?;
            return Ok(true);
        }
        Ok(false)
    }

    /// Enfileira novo `peer_info` se ainda não foi enviado ou se `entity_types`, `chunks`
    /// ou `initial_sync_done` mudaram (§9.1).
    #[allow(dead_code)]
    pub fn queue_peer_info_if_changed(
        &mut self,
        device_id: &str,
        config: &SyncV11Config,
        now_ms: i64,
    ) -> Result<bool, String> {
        let changed = self.queue_peer_info_if_changed_inner(device_id, config, now_ms);
        if changed {
            self.persist()?;
        }
        Ok(changed)
    }

    fn queue_peer_info_if_changed_inner(
        &mut self,
        device_id: &str,
        config: &SyncV11Config,
        now_ms: i64,
    ) -> bool {
        let entity_types = config.announced_entity_types();
        let unchanged = self.state.local_peer_info.as_ref().is_some_and(|prev| {
            prev.id == device_id
                && prev.entity_types == entity_types
                && prev.chunks == config.chunks_supported
                && prev.initial_sync_done == config.initial_sync_done
        });
        if unchanged {
            return false;
        }
        let prev_version = self
            .state
            .local_peer_info
            .as_ref()
            .map(|p| p.version)
            .unwrap_or(0);
        let new_version = prev_version.saturating_add(1);
        let info = PeerInfo {
            id: device_id.to_string(),
            app: config.app.clone(),
            app_version: config.app_version.clone(),
            entity_types,
            chunks: config.chunks_supported,
            initial_sync_done: config.initial_sync_done,
            version: new_version,
            deleted_at: None,
            extra: serde_json::Map::new(),
        };
        let payload = match serde_json::to_value(&info) {
            Ok(v) => v,
            Err(_) => return false,
        };
        let envelope = SyncEnvelopeV11 {
            contract_version: 1,
            mutation_id: new_uuid_v4(),
            device_id: device_id.to_string(),
            origin_role: OriginRole::Pc,
            entity_type: "peer_info".to_string(),
            entity_id: device_id.to_string(),
            base_version: prev_version,
            new_version,
            updated_at: iso_utc(now_ms),
            payload,
            chunk: None,
        };
        self.state.local_peer_info = Some(info);
        self.push_outbox_entry_in_memory(envelope, now_ms);
        true
    }

    /// Recebe `peer_info` do par (§9.1): vale sempre o de maior `version`.
    pub fn receive_peer_info(&mut self, info: PeerInfo) -> bool {
        let should_accept = match &self.state.remote_peer_info {
            None => true,
            Some(existing) => info.version > existing.version,
        };
        if should_accept {
            self.state.remote_peer_info = Some(info);
            return true;
        }
        false
    }

    /// Indica se o par já enviou `peer_info` com `initial_sync_done: true` (§9.3).
    pub fn peer_initial_sync_done(&self) -> bool {
        self.state
            .remote_peer_info
            .as_ref()
            .and_then(|p| p.initial_sync_done)
            == Some(true)
    }

    /// Remove uma entrada pendente da outbox por `(entity_type, entity_id)`.
    pub fn remove_outbox_entity(&mut self, entity_type: &str, entity_id: &str) -> bool {
        let before = self.state.outbox.len();
        self.state.outbox.retain(|e| {
            !(e.envelope.entity_type == entity_type && e.envelope.entity_id == entity_id)
        });
        self.state.outbox.len() != before
    }

    /// Indica se o envelope pode sair para o par neste momento (§9.1).
    /// `task` e `peer_info` sempre podem sair; outros tipos exigem anúncio do par.
    pub fn peer_supports(&self, entity_type: &str, needs_chunks: bool) -> bool {
        if entity_type == "task" || entity_type == "peer_info" {
            return true;
        }
        let Some(info) = &self.state.remote_peer_info else {
            return false;
        };
        let supports_type = info.entity_types.iter().any(|t| t == entity_type);
        supports_type && (!needs_chunks || info.chunks)
    }

    /// Enfileira mutação v1.1 coalescendo por `(entity_type, entity_id)` (uma versão por entidade).
    /// Para envelopes em partes (`chunk: Some(_)`), todas as partes do mesmo `mutation_id`
    /// coexistem na outbox.
    pub fn enqueue_mutation(
        &mut self,
        envelope: SyncEnvelopeV11,
        now_ms: i64,
    ) -> Result<(), String> {
        self.push_outbox_entry_in_memory(envelope, now_ms);
        self.persist()
    }

    /// Versão em memória de `enqueue_entity_envelopes`: substitui as entradas/partes pendentes
    /// da entidade na `outbox` sem chamar `persist()`. O chamador deve persistir ao fim do lote.
    pub fn enqueue_entity_envelopes_in_memory(
        &mut self,
        envelopes: Vec<SyncEnvelopeV11>,
        now_ms: i64,
    ) {
        if let Some(first) = envelopes.first() {
            let et = first.entity_type.clone();
            let eid = first.entity_id.clone();
            self.state
                .outbox
                .retain(|e| !(e.envelope.entity_type == et && e.envelope.entity_id == eid));
        }
        let queued_at = iso_utc(now_ms);
        for envelope in envelopes {
            self.state.outbox.push(OutboxV11Entry {
                envelope,
                queued_at: queued_at.clone(),
                attempts: 0,
            });
        }
    }

    /// Substitui todas as entradas/partes pendentes de uma entidade pelos novos envelopes
    /// (um envelope inteiro ou o conjunto completo de partes com o mesmo `mutation_id`).
    pub fn enqueue_entity_envelopes(
        &mut self,
        envelopes: Vec<SyncEnvelopeV11>,
        now_ms: i64,
    ) -> Result<(), String> {
        self.enqueue_entity_envelopes_in_memory(envelopes, now_ms);
        self.persist()
    }

    fn push_outbox_entry_in_memory(&mut self, envelope: SyncEnvelopeV11, now_ms: i64) {
        let queued_at = iso_utc(now_ms);
        match &envelope.chunk {
            None => {
                // Envelope inteiro (ou tombstone) substitui qualquer mutação/parte anterior da entidade.
                let mut replaced = false;
                let et = envelope.entity_type.clone();
                let eid = envelope.entity_id.clone();
                self.state.outbox.retain(|e| {
                    if e.envelope.entity_type == et && e.envelope.entity_id == eid {
                        if !replaced {
                            replaced = true;
                            true
                        } else {
                            false
                        }
                    } else {
                        true
                    }
                });
                if let Some(existing) = self
                    .state
                    .outbox
                    .iter_mut()
                    .find(|e| e.envelope.entity_type == et && e.envelope.entity_id == eid)
                {
                    existing.envelope.mutation_id = envelope.mutation_id;
                    existing.envelope.base_version = envelope.base_version;
                    existing.envelope.new_version = envelope.new_version;
                    existing.envelope.updated_at = envelope.updated_at;
                    existing.envelope.payload = envelope.payload;
                    existing.envelope.chunk = None;
                    existing.queued_at = queued_at;
                    existing.attempts = 0;
                } else {
                    self.state.outbox.push(OutboxV11Entry {
                        envelope,
                        queued_at,
                        attempts: 0,
                    });
                }
            }
            Some(new_chunk) => {
                let et = envelope.entity_type.clone();
                let eid = envelope.entity_id.clone();
                let mid = envelope.mutation_id.clone();
                let idx = new_chunk.index;
                // Remove partes ou envelopes anteriores da mesma entidade que sejam de outra mutação.
                self.state.outbox.retain(|e| {
                    !(e.envelope.entity_type == et
                        && e.envelope.entity_id == eid
                        && (e.envelope.chunk.is_none() || e.envelope.mutation_id != mid))
                });
                if let Some(existing) = self.state.outbox.iter_mut().find(|e| {
                    e.envelope.entity_type == et
                        && e.envelope.entity_id == eid
                        && e.envelope.mutation_id == mid
                        && e.envelope.chunk.as_ref().map(|c| c.index) == Some(idx)
                }) {
                    existing.envelope.payload = envelope.payload;
                    existing.envelope.chunk = envelope.chunk;
                    existing.envelope.updated_at = envelope.updated_at;
                    existing.queued_at = queued_at;
                    existing.attempts = 0;
                } else {
                    self.state.outbox.push(OutboxV11Entry {
                        envelope,
                        queued_at,
                        attempts: 0,
                    });
                }
            }
        }
    }

    fn mark_sent_in_memory(
        &mut self,
        mutation_id: &str,
        chunk_index: Option<u32>,
        posted_at_ms: i64,
        size_bytes: usize,
    ) {
        if let Some(idx) = self.state.outbox.iter().position(|e| {
            e.envelope.mutation_id == mutation_id
                && e.envelope.chunk.as_ref().map(|c| c.index) == chunk_index
        }) {
            let entry = self.state.outbox.remove(idx);
            self.state.in_flight.push(InFlightV11Entry {
                envelope: entry.envelope,
                posted_at_ms,
                size_bytes,
            });
        }
    }

    fn increment_attempt(
        &mut self,
        mutation_id: &str,
        chunk_index: Option<u32>,
    ) -> Result<(), String> {
        if let Some(entry) = self.state.outbox.iter_mut().find(|e| {
            e.envelope.mutation_id == mutation_id
                && e.envelope.chunk.as_ref().map(|c| c.index) == chunk_index
        }) {
            entry.attempts = entry.attempts.saturating_add(1);
            self.persist()?;
        }
        Ok(())
    }

    /// Reenfileira entradas `in_flight` cujo `POST` completou 30 dias ou mais (§9.3),
    /// atribuindo um novo `mutation_id`.
    /// As partes de uma mesma mutação voltam juntas, com um único `mutation_id` (§9.2).
    pub fn requeue_expired_in_flight(&mut self, now_ms: i64) -> usize {
        let expired_ids: BTreeSet<String> = self
            .state
            .in_flight
            .iter()
            .filter(|e| now_ms.saturating_sub(e.posted_at_ms) >= THIRTY_DAYS_MS)
            .map(|e| e.envelope.mutation_id.clone())
            .collect();
        let (expired, kept): (Vec<_>, Vec<_>) = self
            .state
            .in_flight
            .drain(..)
            .partition(|e| expired_ids.contains(&e.envelope.mutation_id));
        self.state.in_flight = kept;
        let mut requeued = 0usize;

        let mut sets: Vec<Vec<SyncEnvelopeV11>> = Vec::new();
        for entry in expired {
            match sets
                .iter_mut()
                .find(|s| s[0].mutation_id == entry.envelope.mutation_id)
            {
                Some(set) => {
                    let index = |e: &SyncEnvelopeV11| e.chunk.as_ref().map(|c| c.index);
                    if !set.iter().any(|e| index(e) == index(&entry.envelope)) {
                        set.push(entry.envelope);
                    }
                }
                None => sets.push(vec![entry.envelope]),
            }
        }
        // Uma versão mais nova da mesma entidade, já em voo ou no fim desta lista, basta.
        let same_entity = |a: &SyncEnvelopeV11, b: &SyncEnvelopeV11| {
            a.entity_type == b.entity_type && a.entity_id == b.entity_id
        };
        let current: Vec<bool> = sets
            .iter()
            .enumerate()
            .map(|(i, set)| {
                !sets[i + 1..].iter().any(|s| same_entity(&s[0], &set[0]))
                    && !self
                        .state
                        .in_flight
                        .iter()
                        .any(|e| same_entity(&e.envelope, &set[0]))
            })
            .collect();
        for (set, _) in sets.into_iter().zip(current).filter(|(_, keep)| *keep) {
            let old_id = set[0].mutation_id.clone();
            let superseded = self.state.outbox.iter().any(|o| {
                o.envelope.entity_type == set[0].entity_type
                    && o.envelope.entity_id == set[0].entity_id
                    && o.envelope.mutation_id != old_id
            });
            if superseded {
                continue;
            }
            let still_queued = self
                .state
                .outbox
                .iter()
                .filter(|o| o.envelope.mutation_id == old_id)
                .count();
            let total = set[0].chunk.as_ref().map_or(1, |c| c.count as usize);
            // Se o par já confirmou alguma parte, o conjunto só fecha com o `mutation_id` antigo.
            let renewed = (set.len() + still_queued >= total).then(new_uuid_v4);
            if let Some(id) = &renewed {
                for o in &mut self.state.outbox {
                    if o.envelope.mutation_id == old_id {
                        o.envelope.mutation_id.clone_from(id);
                    }
                }
            }
            for mut env in set {
                // `updated_at` continua o da edição: reenviar não pode vencer uma mudança mais nova.
                if let Some(id) = &renewed {
                    env.mutation_id.clone_from(id);
                }
                self.push_outbox_entry_in_memory(env, now_ms);
                requeued += 1;
            }
        }
        requeued
    }

    /// Tira da fila uma mutação que nunca caberá no relay, para não prender as demais.
    fn drop_unsendable(&mut self, mutation_id: &str) -> Result<(), String> {
        self.state
            .outbox
            .retain(|e| e.envelope.mutation_id != mutation_id);
        self.set_error("Uma mensagem v1.1 excedeu o limite de 64 KiB.".into())
    }

    /// Aplica o resultado de `GET /stats` respeitando a regra de 30 dias (§9.3):
    /// pendente zerado só confirma entrega de envios feitos há menos de 30 dias.
    pub fn apply_stats(
        &mut self,
        pending_phone: u64,
        revoked: bool,
        now_ms: i64,
    ) -> Result<V11StatsOutcome, String> {
        let mut outcome = V11StatsOutcome::default();
        if revoked || pending_phone != 0 {
            return Ok(outcome);
        }
        let had_in_flight = !self.state.in_flight.is_empty();
        let requeued = self.requeue_expired_in_flight(now_ms);
        let confirmed = self.state.in_flight.len();
        self.state.in_flight.clear();
        self.state.last_error = None;
        outcome.confirmed = confirmed;
        outcome.requeued_expired = requeued;
        if had_in_flight || requeued > 0 {
            self.persist()?;
        }
        Ok(outcome)
    }

    fn set_error(&mut self, msg: String) -> Result<(), String> {
        self.state.last_error = Some(msg);
        self.persist()
    }

    fn next_eligible_outbox(
        &self,
        config: &SyncV11Config,
        registry: &SyncHandlerRegistry,
    ) -> Option<OutboxV11Entry> {
        // Prioriza `peer_info` antes dos demais tipos v1.1.
        if let Some(entry) = self
            .state
            .outbox
            .iter()
            .find(|e| e.envelope.entity_type == "peer_info")
        {
            return Some(entry.clone());
        }
        self.state
            .outbox
            .iter()
            .find(|e| {
                let et = e.envelope.entity_type.as_str();
                if (et == "preference" || et == "persona")
                    && registry.has(et)
                    && !self.peer_initial_sync_done()
                {
                    return false;
                }
                config.is_type_enabled(et) && self.peer_supports(et, e.envelope.chunk.is_some())
            })
            .cloned()
    }
}

fn apply_v11_handler_envelope(
    handler: &Arc<dyn EntityHandler>,
    envelope: &SyncEnvelopeV11,
    seq: u64,
    now_ms: i64,
    store: &mut TaskStore,
    v11: &mut SyncV11Store,
) -> Result<bool, String> {
    let applied = handler.apply(envelope, seq, now_ms, store)?;
    if applied && handler.evicts_outbox_on_apply() {
        v11.remove_outbox_entity(&envelope.entity_type, &envelope.entity_id);
    }
    v11.record_applied(envelope.mutation_id.clone(), now_ms);
    Ok(applied)
}

/// Reaplica da quarentena, na ordem original de chegada, os envelopes cujo tipo passou a ser
/// suportado (`peer_info` ou handler registrado e habilitado em `config`).
/// Ignora registros de `mutation_id` feitos apenas pela quarentena em `sync.json` (§9.1).
pub fn replay_quarantine_for_handlers(
    store: &mut TaskStore,
    sync: &mut SyncStore,
    v11: &mut SyncV11Store,
    config: &SyncV11Config,
    registry: &SyncHandlerRegistry,
    now_ms: i64,
) -> Result<QuarantineReplayOutcome, String> {
    let snapshot: Vec<(usize, u64, Value)> = sync
        .quarantined_slice()
        .iter()
        .enumerate()
        .map(|(idx, q)| (idx, q.seq, q.raw.clone()))
        .collect();

    let mut outcome = QuarantineReplayOutcome::default();
    let mut remove_indices = Vec::new();
    let mut v11_dirty = false;
    let local_device_id = sync.device_id_str().to_string();

    for (idx, seq, raw) in snapshot {
        let Some(entity_type) = raw
            .get("entity_type")
            .and_then(Value::as_str)
            .map(str::to_string)
        else {
            continue;
        };
        let cv = raw.get("contract_version").and_then(Value::as_u64);
        if cv != Some(1) {
            continue;
        }
        let Ok(env) = serde_json::from_value::<SyncEnvelopeV11>(raw) else {
            continue;
        };

        if entity_type == "peer_info" {
            if v11.has_applied(&env.mutation_id) || env.device_id == local_device_id {
                outcome.removed_duplicates += 1;
                remove_indices.push(idx);
                continue;
            }
            if let Ok(SyncPayload::PeerInfo(info)) = parse_entity(&env) {
                let was_initial_done = v11.peer_initial_sync_done();
                v11.receive_peer_info(info);
                if !was_initial_done && v11.peer_initial_sync_done() {
                    for handler in registry.handlers() {
                        handler.on_peer_initial_sync_done()?;
                    }
                }
                v11.record_applied(env.mutation_id, now_ms);
                outcome.replayed += 1;
                remove_indices.push(idx);
                v11_dirty = true;
            }
            continue;
        }

        if entity_type == "preference"
            && !is_known_preference_id_str(env.payload.get("id").and_then(Value::as_str))
        {
            continue;
        }
        if !config.is_type_enabled(&entity_type) {
            continue;
        }
        let Some(handler) = registry.get(&entity_type) else {
            continue;
        };
        if v11.has_applied(&env.mutation_id) || env.device_id == local_device_id {
            outcome.removed_duplicates += 1;
            remove_indices.push(idx);
            continue;
        }
        match apply_v11_handler_envelope(handler, &env, seq, now_ms, store, v11) {
            Ok(applied) => {
                if applied {
                    outcome
                        .applied_entities
                        .push((env.entity_type.clone(), env.entity_id.clone()));
                }
                outcome.replayed += 1;
                remove_indices.push(idx);
                v11_dirty = true;
            }
            Err(_) => {
                outcome.failed += 1;
            }
        }
    }

    // Persiste estado v1.1 (com `applied_mutations`) ANTES de remover da quarentena em `sync.json`.
    if v11_dirty {
        v11.prune_applied_mutations(now_ms);
        v11.persist()?;
    }
    if sync.remove_quarantine_indices(&remove_indices) {
        sync.persist()?;
    }
    Ok(outcome)
}

enum PulledV11Item {
    Task(Box<PulledItem>),
    V11 {
        seq: u64,
        envelope: SyncEnvelopeV11,
    },
    Quarantine {
        seq: u64,
        mutation_id: Option<String>,
        raw: Value,
    },
    Poison {
        seq: u64,
    },
}

fn is_known_preference_id_str(id: Option<&str>) -> bool {
    matches!(
        id,
        Some(crate::sync_contract::TODO_SHORTCUTS_ID | crate::sync_contract::COMMENT_SETTINGS_ID)
    )
}

fn decrypt_and_dispatch_batch(
    km: &crate::phone_link::relay_crypto::Secret32,
    room: &str,
    items: Vec<crate::phone_link::relay_client::MailboxEnvelopeItem>,
    config: &SyncV11Config,
    registry: &SyncHandlerRegistry,
) -> Vec<PulledV11Item> {
    let mut out = Vec::with_capacity(items.len());
    for msg in items {
        let Ok(json_text) = open_mailbox(km, room, MailboxRole::Pc, &msg.payload) else {
            out.push(PulledV11Item::Poison { seq: msg.seq });
            continue;
        };
        let Ok(val) = serde_json::from_str::<Value>(&json_text) else {
            out.push(PulledV11Item::Poison { seq: msg.seq });
            continue;
        };
        let Some(cv) = val.get("contract_version").and_then(Value::as_u64) else {
            out.push(PulledV11Item::Poison { seq: msg.seq });
            continue;
        };
        if cv == 0 {
            out.push(PulledV11Item::Poison { seq: msg.seq });
            continue;
        }
        let mutation_id = val
            .get("mutation_id")
            .and_then(Value::as_str)
            .map(str::to_string);
        if cv > 1 {
            out.push(PulledV11Item::Quarantine {
                seq: msg.seq,
                mutation_id,
                raw: val,
            });
            continue;
        }
        let Some(entity_type) = val.get("entity_type").and_then(Value::as_str) else {
            out.push(PulledV11Item::Poison { seq: msg.seq });
            continue;
        };
        if entity_type == "task" {
            out.push(PulledV11Item::Task(Box::new(parse_pulled_json(
                msg.seq, &json_text,
            ))));
            continue;
        }
        let is_unknown_pref = entity_type == "preference"
            && !is_known_preference_id_str(
                val.get("payload")
                    .and_then(|p| p.get("id"))
                    .and_then(Value::as_str),
            );
        if is_unknown_pref {
            out.push(PulledV11Item::Quarantine {
                seq: msg.seq,
                mutation_id,
                raw: val,
            });
            continue;
        }
        let can_dispatch = entity_type == "peer_info"
            || (config.is_type_enabled(entity_type) && registry.has(entity_type));
        if can_dispatch {
            match serde_json::from_value::<SyncEnvelopeV11>(val) {
                Ok(envelope) => out.push(PulledV11Item::V11 {
                    seq: msg.seq,
                    envelope,
                }),
                Err(_) => out.push(PulledV11Item::Poison { seq: msg.seq }),
            }
        } else {
            out.push(PulledV11Item::Quarantine {
                seq: msg.seq,
                mutation_id,
                raw: val,
            });
        }
    }
    out
}

/// Ciclo completo de sync com dispatch por `entity_type` (F12-06b):
/// 1. `ensure_room` em `sync.json` e `sync_v11.json` (+ anúncio `peer_info` se mudou).
/// 2. Reaplicação da quarentena em ordem original para handlers agora registrados.
/// 3. Pull → aplicação persistida → `ack` contíguo (somente após gravar entidade e estado).
/// 4. Push de `task` sempre na frente; só depois push v1.1 (teto 200 msgs / 8 MiB).
/// 5. `GET /stats` com regra de 30 dias para confirmação v1.1.
#[allow(clippy::too_many_arguments)]
pub fn run_sync_cycle_v11<F, R>(
    target: &Target,
    creds: &Credentials,
    transport: &dyn MailboxTransport,
    config: &SyncV11Config,
    registry: &SyncHandlerRegistry,
    now_ms: i64,
    mut with_local: F,
) -> Result<SyncV11CycleOutcome, String>
where
    F: FnMut(
            &mut dyn FnMut(&mut TaskStore, &mut SyncStore, &mut SyncV11Store) -> Result<(), String>,
        ) -> Result<R, String>
        + Sync
        + Send,
{
    let mut after_seq = 0u64;
    let mut already_revoked = false;
    let mut status_changed = false;
    let mut quarantine_replayed = 0usize;
    let mut applied_entities: Vec<(String, String)> = Vec::new();

    with_local(&mut |store, sync, v11| {
        let task_room_changed = sync.ensure_room(&creds.room, store.all_items(), now_ms)?;
        let device_id = sync.device_id_str().to_string();
        let v11_room_changed = v11.ensure_room(&creds.room, &device_id, config, now_ms)?;
        for handler in registry.handlers() {
            handler.on_room_changed(&creds.room)?;
        }
        let replay = replay_quarantine_for_handlers(store, sync, v11, config, registry, now_ms)?;
        quarantine_replayed = replay.replayed;
        applied_entities.extend(replay.applied_entities);
        status_changed = task_room_changed || v11_room_changed || replay.replayed > 0;
        after_seq = sync.last_pc_seq();
        already_revoked = sync.is_revoked();
        Ok(())
    })?;

    if already_revoked {
        return Ok(SyncV11CycleOutcome {
            base: SyncCycleOutcome {
                changed_tasks: false,
                dismiss_ids: Vec::new(),
                pause: Some(SyncPauseReason::Revoked),
                status_changed,
            },
            peer_info_updated: false,
            v11_applied: 0,
            v11_sent: 0,
            v11_confirmed: 0,
            v11_requeued_expired: 0,
            quarantine_replayed,
            applied_entities,
        });
    }

    let km = k_mailbox(&creds.key);
    let mut any_changed_tasks = false;
    let mut all_dismiss_ids = Vec::new();
    let mut peer_info_updated = false;
    let mut v11_applied = 0usize;

    // 1) Pull + aplicação persistida + ack contíguo
    loop {
        let list = match transport.list(
            target,
            creds,
            MailboxRole::Pc,
            after_seq,
            PULL_PAGE_LIMIT_V1,
        ) {
            Ok(resp) => resp,
            Err(err) => {
                let mut res = record_http_error_v11(err, &mut with_local)?;
                res.changed_tasks |= any_changed_tasks;
                res.dismiss_ids.extend(all_dismiss_ids);
                return Ok(SyncV11CycleOutcome {
                    base: res,
                    peer_info_updated,
                    v11_applied,
                    v11_sent: 0,
                    v11_confirmed: 0,
                    v11_requeued_expired: 0,
                    quarantine_replayed,
                    applied_entities,
                });
            }
        };
        if list.messages.is_empty() {
            break;
        }
        let mut sorted = list.messages;
        sorted.sort_by_key(|m| m.seq);
        let count_in_page = sorted.len() as u64;
        let mut dispatched_opt = Some(decrypt_and_dispatch_batch(
            &km,
            &creds.room,
            sorted,
            config,
            registry,
        ));

        let mut max_seq = after_seq;
        let mut batch_changed = false;
        let mut batch_dismiss = Vec::new();
        let mut stop_ack = false;

        with_local(&mut |store, sync, v11| {
            let dispatched = dispatched_opt.take().unwrap_or_default();
            let mut task_items = Vec::new();
            let mut v11_dirty = false;
            let mut sync_dirty = false;
            let local_device_id = sync.device_id_str().to_string();

            for item in dispatched {
                match item {
                    PulledV11Item::Task(t) => task_items.push(*t),
                    PulledV11Item::Poison { seq } => {
                        sync.bump_poison_count();
                        sync_dirty = true;
                        if !stop_ack {
                            max_seq = max_seq.max(seq);
                        }
                    }
                    PulledV11Item::Quarantine {
                        seq,
                        mutation_id,
                        raw,
                    } => {
                        if sync.push_quarantine_without_applied(
                            seq,
                            mutation_id.as_deref(),
                            raw,
                            now_ms,
                        ) {
                            sync_dirty = true;
                        }
                        if !stop_ack {
                            max_seq = max_seq.max(seq);
                        }
                    }
                    PulledV11Item::V11 { seq, envelope } => {
                        if v11.has_applied(&envelope.mutation_id)
                            || envelope.device_id == local_device_id
                        {
                            if !stop_ack {
                                max_seq = max_seq.max(seq);
                            }
                            continue;
                        }
                        if envelope.entity_type == "peer_info" {
                            match parse_entity(&envelope) {
                                Ok(SyncPayload::PeerInfo(info)) => {
                                    let was_initial_done = v11.peer_initial_sync_done();
                                    if v11.receive_peer_info(info) {
                                        peer_info_updated = true;
                                    }
                                    if !was_initial_done && v11.peer_initial_sync_done() {
                                        for handler in registry.handlers() {
                                            handler.on_peer_initial_sync_done()?;
                                        }
                                    }
                                    v11.record_applied(envelope.mutation_id, now_ms);
                                    v11_dirty = true;
                                }
                                _ => {
                                    sync.bump_poison_count();
                                    sync_dirty = true;
                                }
                            }
                            if !stop_ack {
                                max_seq = max_seq.max(seq);
                            }
                        } else if let Some(handler) = registry.get(&envelope.entity_type) {
                            match apply_v11_handler_envelope(
                                handler, &envelope, seq, now_ms, store, v11,
                            ) {
                                Ok(applied) => {
                                    if applied {
                                        v11_applied += 1;
                                        applied_entities.push((
                                            envelope.entity_type.clone(),
                                            envelope.entity_id.clone(),
                                        ));
                                    }
                                    v11_dirty = true;
                                    if !stop_ack {
                                        max_seq = max_seq.max(seq);
                                    }
                                }
                                Err(_) => {
                                    // Não marca como aplicado e para o ack contíguo antes deste seq.
                                    stop_ack = true;
                                }
                            }
                        }
                    }
                }
            }

            if !task_items.is_empty() {
                let outcome = apply_pulled_batch(store, sync, &task_items, now_ms)?;
                if !stop_ack {
                    max_seq = max_seq.max(outcome.max_seq);
                }
                batch_changed = outcome.changed_tasks;
                batch_dismiss = outcome.dismiss_ids;
                sync_dirty = false; // apply_pulled_batch já persistiu sync.json
            }
            if v11_dirty {
                v11.prune_applied_mutations(now_ms);
                v11.persist()?;
            }
            if sync_dirty {
                sync.persist()?;
            }
            Ok(())
        })?;

        if batch_changed {
            any_changed_tasks = true;
        }
        all_dismiss_ids.extend(batch_dismiss);

        if max_seq > after_seq {
            match transport.ack(target, creds, MailboxRole::Pc, max_seq) {
                Ok(_) => {
                    with_local(&mut |_, sync, _| sync.set_last_pc_seq(max_seq))?;
                    after_seq = max_seq;
                }
                Err(err) => {
                    let mut res = record_http_error_v11(err, &mut with_local)?;
                    res.changed_tasks |= any_changed_tasks;
                    res.dismiss_ids.extend(all_dismiss_ids);
                    return Ok(SyncV11CycleOutcome {
                        base: res,
                        peer_info_updated,
                        v11_applied,
                        v11_sent: 0,
                        v11_confirmed: 0,
                        v11_requeued_expired: 0,
                        quarantine_replayed,
                        applied_entities,
                    });
                }
            }
        } else {
            break;
        }

        if stop_ack
            || (count_in_page < u64::from(PULL_PAGE_LIMIT_V1)
                && list.pending_count <= count_in_page)
        {
            break;
        }
    }

    // 2) Push de `task` SEMPRE na frente
    let mut outbox_dirty = false;
    let mut sent_since_persist = 0usize;
    loop {
        let mut front = None;
        with_local(&mut |_, sync, _| {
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
                    with_local(&mut |_, sync, _| sync.persist())?;
                }
                return Err(err.to_string());
            }
        };
        let sealed = match seal_mailbox(&km, &creds.room, MailboxRole::Phone, &json) {
            Ok(bytes) => bytes,
            Err(_) => {
                with_local(&mut |_, sync, _| {
                    sync.increment_outbox_attempt(&entry.envelope.mutation_id)?;
                    sync.set_error(
                        "Uma tarefa excedeu o limite de 64 KiB para sincronização.".into(),
                    )
                })?;
                return Ok(SyncV11CycleOutcome {
                    base: SyncCycleOutcome {
                        changed_tasks: any_changed_tasks,
                        dismiss_ids: all_dismiss_ids,
                        pause: Some(SyncPauseReason::Fatal),
                        status_changed: true,
                    },
                    peer_info_updated,
                    v11_applied,
                    v11_sent: 0,
                    v11_confirmed: 0,
                    v11_requeued_expired: 0,
                    quarantine_replayed,
                    applied_entities,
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
                                with_local(&mut |_, sync, _| sync.persist())?;
                            }
                            return Err(err.to_string());
                        }
                    };
                sent_since_persist += 1;
                let mut flushed = false;
                with_local(&mut |_, sync, _| {
                    sync.mark_outbox_sent_in_memory(&entry.envelope.mutation_id, sent_item.clone());
                    if sent_since_persist >= OUTBOX_PERSIST_BATCH_SIZE_V1
                        && !sync.outbox().is_empty()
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
                with_local(&mut |_, sync, _| {
                    sync.increment_outbox_attempt(&entry.envelope.mutation_id)
                })?;
                let mut res = record_http_error_v11(err, &mut with_local)?;
                res.changed_tasks |= any_changed_tasks;
                res.dismiss_ids.extend(all_dismiss_ids);
                return Ok(SyncV11CycleOutcome {
                    base: res,
                    peer_info_updated,
                    v11_applied,
                    v11_sent: 0,
                    v11_confirmed: 0,
                    v11_requeued_expired: 0,
                    quarantine_replayed,
                    applied_entities,
                });
            }
        }
    }
    if outbox_dirty {
        with_local(&mut |_, sync, _| sync.persist())?;
    }

    // 3) Push v1.1 (somente depois que `task` esvaziou; respeita teto 200 msgs / 8 MiB)
    let mut v11_sent = 0usize;
    let mut v11_sent_since_persist = 0usize;
    let mut v11_outbox_dirty = false;
    loop {
        let mut next: Option<(OutboxV11Entry, usize, usize)> = None;
        with_local(&mut |_, sync, v11| {
            if !sync.is_revoked() {
                if let Some(entry) = v11.next_eligible_outbox(config, registry) {
                    let (count, bytes) = v11.in_flight_counts();
                    next = Some((entry, count, bytes));
                }
            }
            Ok(())
        })?;
        let Some((entry, pending_count, pending_bytes)) = next else {
            break;
        };
        if entry.envelope.entity_type != "peer_info" && pending_count >= V11_MAX_PENDING_MESSAGES {
            break;
        }
        let json = match serde_json::to_string(&entry.envelope) {
            Ok(j) => j,
            Err(err) => {
                if v11_outbox_dirty {
                    with_local(&mut |_, _, v11| v11.persist())?;
                }
                return Err(err.to_string());
            }
        };
        let chunk_index = entry.envelope.chunk.as_ref().map(|c| c.index);
        let sealed = match seal_mailbox(&km, &creds.room, MailboxRole::Phone, &json) {
            Ok(bytes) => bytes,
            Err(_) => {
                with_local(&mut |_, _, v11| v11.drop_unsendable(&entry.envelope.mutation_id))?;
                v11_outbox_dirty = false;
                v11_sent_since_persist = 0;
                continue;
            }
        };
        if entry.envelope.entity_type != "peer_info"
            && pending_bytes.saturating_add(sealed.len()) > V11_MAX_PENDING_BYTES
        {
            break;
        }
        let msg_id = match &entry.envelope.chunk {
            Some(c) => format!("{}_c{}", entry.envelope.mutation_id, c.index),
            None => entry.envelope.mutation_id.clone(),
        };
        match transport.post(target, creds, MailboxRole::Phone, &msg_id, &sealed) {
            Ok(_) => {
                let size = sealed.len();
                v11_sent += 1;
                v11_sent_since_persist += 1;
                let mut flushed = false;
                with_local(&mut |_, _, v11| {
                    v11.mark_sent_in_memory(&entry.envelope.mutation_id, chunk_index, now_ms, size);
                    if v11_sent_since_persist >= OUTBOX_PERSIST_BATCH_SIZE_V1
                        && v11.next_eligible_outbox(config, registry).is_some()
                    {
                        v11.persist()?;
                        flushed = true;
                    }
                    Ok(())
                })?;
                if flushed {
                    v11_outbox_dirty = false;
                    v11_sent_since_persist = 0;
                } else {
                    v11_outbox_dirty = true;
                }
            }
            Err(err) => {
                with_local(&mut |_, _, v11| {
                    v11.increment_attempt(&entry.envelope.mutation_id, chunk_index)?;
                    v11.set_error(safe_http_error(&err))
                })?;
                let mut res = record_http_error_v11(err, &mut with_local)?;
                res.changed_tasks |= any_changed_tasks;
                res.dismiss_ids.extend(all_dismiss_ids);
                return Ok(SyncV11CycleOutcome {
                    base: res,
                    peer_info_updated,
                    v11_applied,
                    v11_sent,
                    v11_confirmed: 0,
                    v11_requeued_expired: 0,
                    quarantine_replayed,
                    applied_entities,
                });
            }
        }
    }
    if v11_outbox_dirty {
        with_local(&mut |_, _, v11| v11.persist())?;
    }

    // 4) Stats com confirmação v1.1 limitada a 30 dias (§9.3)
    match transport.stats(target, creds) {
        Ok(stats) => {
            let mut v11_stats = V11StatsOutcome::default();
            with_local(&mut |_, sync, v11| {
                sync.apply_stats(&stats, now_ms)?;
                v11_stats = v11.apply_stats(stats.pending_phone, stats.revoked, now_ms)?;
                Ok(())
            })?;
            Ok(SyncV11CycleOutcome {
                base: SyncCycleOutcome {
                    changed_tasks: any_changed_tasks,
                    dismiss_ids: all_dismiss_ids,
                    pause: if stats.revoked {
                        Some(SyncPauseReason::Revoked)
                    } else {
                        None
                    },
                    status_changed: true,
                },
                peer_info_updated,
                v11_applied,
                v11_sent,
                v11_confirmed: v11_stats.confirmed,
                v11_requeued_expired: v11_stats.requeued_expired,
                quarantine_replayed,
                applied_entities,
            })
        }
        Err(err) => {
            let mut res = record_http_error_v11(err, &mut with_local)?;
            res.changed_tasks |= any_changed_tasks;
            res.dismiss_ids.extend(all_dismiss_ids);
            Ok(SyncV11CycleOutcome {
                base: res,
                peer_info_updated,
                v11_applied,
                v11_sent,
                v11_confirmed: 0,
                v11_requeued_expired: 0,
                quarantine_replayed,
                applied_entities,
            })
        }
    }
}

fn record_http_error_v11<F, R>(
    err: MailboxHttpError,
    with_local: &mut F,
) -> Result<SyncCycleOutcome, String>
where
    F: FnMut(
        &mut dyn FnMut(&mut TaskStore, &mut SyncStore, &mut SyncV11Store) -> Result<(), String>,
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
    with_local(&mut |_, sync, _| {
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::phone_link::relay_client::{
        MailboxAckResponse, MailboxEnvelopeItem, MailboxListResponse, MailboxPostOutcome,
        MailboxStatsResponse,
    };
    use crate::phone_link::relay_crypto::{base64url_encode, PairingKey};
    use crate::tasks::model::{TodoPriority, TODO_TIME_ZONE};
    use serde_json::json;
    use std::fs;
    use std::sync::Mutex;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "lumen-sync-v11-test-{name}-{}-{}",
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

    fn sample_task(id: &str, text: &str, version: u32) -> TodoItem {
        TodoItem {
            id: id.into(),
            text: text.into(),
            due: String::new(),
            due_date: Some("2026-12-26".into()),
            due_time: Some("10:00".into()),
            time_zone: TODO_TIME_ZONE.into(),
            alert_minutes: 20,
            priority: TodoPriority::Normal,
            tags: Vec::new(),
            subtasks: Vec::new(),
            recurrence: None,
            series_id: None,
            done: false,
            created_at: "2026-12-25T10:00:00Z".into(),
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

    fn sample_peer_info_env(
        device_id: &str,
        version: u32,
        entity_types: Vec<&str>,
        chunks: bool,
        initial_sync_done: Option<bool>,
    ) -> SyncEnvelopeV11 {
        let info = PeerInfo {
            id: device_id.into(),
            app: "segundamente".into(),
            app_version: "1.0.0".into(),
            entity_types: entity_types.into_iter().map(String::from).collect(),
            chunks,
            initial_sync_done,
            version,
            deleted_at: None,
            extra: serde_json::Map::new(),
        };
        SyncEnvelopeV11 {
            contract_version: 1,
            mutation_id: format!("mut-peer-v{version:04}"),
            device_id: device_id.into(),
            origin_role: OriginRole::Phone,
            entity_type: "peer_info".into(),
            entity_id: device_id.into(),
            base_version: version.saturating_sub(1),
            new_version: version,
            updated_at: "2026-12-25T12:00:00Z".into(),
            payload: serde_json::to_value(info).unwrap(),
            chunk: None,
        }
    }

    fn sample_pref_env(
        mutation_id: &str,
        device_id: &str,
        entity_id: &str,
        version: u32,
    ) -> SyncEnvelopeV11 {
        SyncEnvelopeV11 {
            contract_version: 1,
            mutation_id: mutation_id.into(),
            device_id: device_id.into(),
            origin_role: OriginRole::Phone,
            entity_type: "preference".into(),
            entity_id: entity_id.into(),
            base_version: version.saturating_sub(1),
            new_version: version,
            updated_at: "2026-12-25T12:00:00Z".into(),
            payload: json!({
                "id": entity_id,
                "enable_character_comment": true,
                "max_comment_characters": 3,
                "version": version,
                "deleted_at": null
            }),
            chunk: None,
        }
    }

    struct MemMailbox {
        to_pc: Mutex<Vec<MailboxEnvelopeItem>>,
        to_phone: Mutex<Vec<(String, Vec<u8>)>>,
        next_seq: Mutex<u64>,
        acked_pc: Mutex<u64>,
        ack_count: Mutex<u64>,
        fail_ack_once: Mutex<bool>,
        fail_post_507_on: Mutex<Option<usize>>,
        post_attempts: Mutex<usize>,
        pending_phone_override: Mutex<Option<u64>>,
    }

    impl Default for MemMailbox {
        fn default() -> Self {
            Self {
                to_pc: Mutex::new(Vec::new()),
                to_phone: Mutex::new(Vec::new()),
                next_seq: Mutex::new(1),
                acked_pc: Mutex::new(0),
                ack_count: Mutex::new(0),
                fail_ack_once: Mutex::new(false),
                fail_post_507_on: Mutex::new(None),
                post_attempts: Mutex::new(0),
                pending_phone_override: Mutex::new(None),
            }
        }
    }

    impl MemMailbox {
        fn push_for_pc_v11(&self, creds: &Credentials, env: &SyncEnvelopeV11) -> u64 {
            let km = k_mailbox(&creds.key);
            let json = serde_json::to_string(env).unwrap();
            let sealed = seal_mailbox(&km, &creds.room, MailboxRole::Pc, &json).unwrap();
            let mut seq_guard = self.next_seq.lock().unwrap();
            let seq = *seq_guard;
            *seq_guard += 1;
            self.to_pc.lock().unwrap().push(MailboxEnvelopeItem {
                seq,
                payload: sealed,
            });
            seq
        }

        fn decode_sent_entity_types(&self, creds: &Credentials) -> Vec<(String, String)> {
            let km = k_mailbox(&creds.key);
            self.to_phone
                .lock()
                .unwrap()
                .iter()
                .map(|(msg_id, bytes)| {
                    let json = open_mailbox(&km, &creds.room, MailboxRole::Phone, bytes).unwrap();
                    let val: Value = serde_json::from_str(&json).unwrap();
                    let et = val["entity_type"].as_str().unwrap().to_string();
                    (msg_id.clone(), et)
                })
                .collect()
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
            assert_eq!(to, MailboxRole::Phone);
            let mut attempts = self.post_attempts.lock().unwrap();
            *attempts += 1;
            if let Some(fail_at) = *self.fail_post_507_on.lock().unwrap() {
                if *attempts == fail_at {
                    return Err(MailboxHttpError::MailboxFull);
                }
            }
            let mut q = self.to_phone.lock().unwrap();
            if !q.iter().any(|(id, _)| id == msg_id) {
                q.push((msg_id.to_string(), body.to_vec()));
            }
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
            assert_eq!(for_role, MailboxRole::Pc);
            let pending: Vec<MailboxEnvelopeItem> = self
                .to_pc
                .lock()
                .unwrap()
                .iter()
                .filter(|m| m.seq > after_seq)
                .cloned()
                .collect();
            let pending_count = pending.len() as u64;
            Ok(MailboxListResponse {
                messages: pending.into_iter().take(limit as usize).collect(),
                pending_count,
            })
        }

        fn ack(
            &self,
            _target: &Target,
            _creds: &Credentials,
            for_role: MailboxRole,
            upto_seq: u64,
        ) -> Result<MailboxAckResponse, MailboxHttpError> {
            assert_eq!(for_role, MailboxRole::Pc);
            let mut fail_once = self.fail_ack_once.lock().unwrap();
            if *fail_once {
                *fail_once = false;
                return Err(MailboxHttpError::Transport("timeout".into()));
            }
            self.to_pc.lock().unwrap().retain(|m| m.seq > upto_seq);
            *self.acked_pc.lock().unwrap() = upto_seq;
            *self.ack_count.lock().unwrap() += 1;
            Ok(MailboxAckResponse)
        }

        fn stats(
            &self,
            _target: &Target,
            _creds: &Credentials,
        ) -> Result<MailboxStatsResponse, MailboxHttpError> {
            let pending_phone = self
                .pending_phone_override
                .lock()
                .unwrap()
                .unwrap_or_else(|| self.to_phone.lock().unwrap().len() as u64);
            Ok(MailboxStatsResponse {
                pending_phone,
                revoked: false,
            })
        }
    }

    struct RecordingHandler {
        entity_type: &'static str,
        applied: Arc<Mutex<Vec<(String, u64)>>>,
        fail_next: Arc<Mutex<bool>>,
    }

    impl EntityHandler for RecordingHandler {
        fn entity_type(&self) -> &'static str {
            self.entity_type
        }

        fn apply(
            &self,
            envelope: &SyncEnvelopeV11,
            seq: u64,
            _now_ms: i64,
            _store: &mut TaskStore,
        ) -> Result<bool, String> {
            let mut fail = self.fail_next.lock().unwrap();
            if *fail {
                *fail = false;
                return Err("falha simulada".into());
            }
            self.applied
                .lock()
                .unwrap()
                .push((envelope.mutation_id.clone(), seq));
            Ok(true)
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn run_v11(
        store: &mut TaskStore,
        sync: &mut SyncStore,
        v11: &mut SyncV11Store,
        target: &Target,
        creds: &Credentials,
        transport: &dyn MailboxTransport,
        config: &SyncV11Config,
        registry: &SyncHandlerRegistry,
        now_ms: i64,
    ) -> SyncV11CycleOutcome {
        let cell = Mutex::new((store, sync, v11));
        run_sync_cycle_v11(
            target,
            creds,
            transport,
            config,
            registry,
            now_ms,
            |f: &mut dyn FnMut(
                &mut TaskStore,
                &mut SyncStore,
                &mut SyncV11Store,
            ) -> Result<(), String>| {
                let mut g = cell.lock().unwrap();
                let (st, sy, sv) = &mut *g;
                f(st, sy, sv)
            },
        )
        .unwrap()
    }

    #[test]
    fn old_peer_without_peer_info_receives_only_task_and_peer_info() {
        let dir = temp_dir("old-peer");
        let now = 1_798_000_000_000;
        let (target, creds) = test_creds(11);
        let mailbox = MemMailbox::default();
        let mut store = TaskStore::load_at(dir.clone());
        let mut sync = SyncStore::load_at(dir.clone());
        let mut v11 = SyncV11Store::load_at(dir.clone());
        let config = SyncV11Config::default().with_enabled_type("preference");
        let registry = SyncHandlerRegistry::new();

        let task = sample_task("t-1", "Tarefa sintética", 1);
        store.upsert_remote(task.clone()).unwrap();
        sync.enqueue_local_mutation(&task, 0, now).unwrap();
        v11.enqueue_mutation(
            sample_pref_env("mut-pref-001", "pc-dev", "comment.settings", 1),
            now,
        )
        .unwrap();

        let out = run_v11(
            &mut store, &mut sync, &mut v11, &target, &creds, &mailbox, &config, &registry, now,
        );
        assert_eq!(out.base.pause, None);
        let sent = mailbox.decode_sent_entity_types(&creds);
        let types: Vec<&str> = sent.iter().map(|(_, t)| t.as_str()).collect();
        // Sem peer_info do par: só `task` e `peer_info` saem; `preference` fica esperando na outbox.
        assert_eq!(types, vec!["task", "peer_info"]);
        assert_eq!(v11.outbox().len(), 1);
        assert_eq!(v11.outbox()[0].envelope.entity_type, "preference");

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn peer_info_send_receive_version_order_and_reset_on_repair() {
        let dir = temp_dir("peer-info");
        let now = 1_798_000_000_000;
        let (target, creds1) = test_creds(21);
        let (_, creds2) = test_creds(22);
        let mailbox = MemMailbox::default();
        let mut store = TaskStore::load_at(dir.clone());
        let mut sync = SyncStore::load_at(dir.clone());
        let mut v11 = SyncV11Store::load_at(dir.clone());
        let config = SyncV11Config::default();
        let registry = SyncHandlerRegistry::new();

        // Primeiro ciclo envia peer_info v1.
        run_v11(
            &mut store, &mut sync, &mut v11, &target, &creds1, &mailbox, &config, &registry, now,
        );
        assert_eq!(v11.local_peer_info().unwrap().version, 1);

        // Sem mudança de conteúdo: não reenvia.
        assert!(!v11
            .queue_peer_info_if_changed(sync.device_id_str(), &config, now + 1000)
            .unwrap());

        // Mudando conteúdo (`chunks` e `entity_types`): incrementa para v2 e reenvia.
        let config2 = config
            .clone()
            .with_enabled_type("preference")
            .with_chunks_supported(true);
        run_v11(
            &mut store,
            &mut sync,
            &mut v11,
            &target,
            &creds1,
            &mailbox,
            &config2,
            &registry,
            now + 2000,
        );
        assert_eq!(v11.local_peer_info().unwrap().version, 2);

        // Recepção: v3 vence; v2 mais antiga é ignorada.
        mailbox.push_for_pc_v11(
            &creds1,
            &sample_peer_info_env("phone-01", 3, vec!["task", "preference"], true, Some(true)),
        );
        mailbox.push_for_pc_v11(
            &creds1,
            &sample_peer_info_env("phone-01", 2, vec!["task"], false, None),
        );
        let out = run_v11(
            &mut store,
            &mut sync,
            &mut v11,
            &target,
            &creds1,
            &mailbox,
            &config2,
            &registry,
            now + 3000,
        );
        assert!(out.peer_info_updated);
        let remote = v11.remote_peer_info().unwrap();
        assert_eq!(remote.version, 3);
        assert_eq!(remote.entity_types, vec!["task", "preference"]);
        assert!(remote.chunks);

        // Novo pareamento (nova sala): limpa peer_info anterior e reinicia versão local.
        run_v11(
            &mut store,
            &mut sync,
            &mut v11,
            &target,
            &creds2,
            &mailbox,
            &config2,
            &registry,
            now + 4000,
        );
        assert!(v11.remote_peer_info().is_none());
        assert_eq!(v11.local_peer_info().unwrap().version, 1);

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn quarantine_replays_in_order_and_blocks_later_replay() {
        let dir = temp_dir("quarantine-replay");
        let now = 1_798_000_000_000;
        let (target, creds) = test_creds(31);
        let mailbox = MemMailbox::default();
        let mut store = TaskStore::load_at(dir.clone());
        let mut sync = SyncStore::load_at(dir.clone());
        let mut v11 = SyncV11Store::load_at(dir.clone());
        let config_off = SyncV11Config::default();
        let registry_empty = SyncHandlerRegistry::new();

        // Chegam duas preferências enquanto `preference` não está habilitada -> quarentena.
        let p1 = sample_pref_env("mut-pref-q01", "phone-01", "comment.settings", 1);
        let p2 = sample_pref_env("mut-pref-q02", "phone-01", "comment.settings", 2);
        mailbox.push_for_pc_v11(&creds, &p1);
        mailbox.push_for_pc_v11(&creds, &p2);

        run_v11(
            &mut store,
            &mut sync,
            &mut v11,
            &target,
            &creds,
            &mailbox,
            &config_off,
            &registry_empty,
            now,
        );
        assert_eq!(sync.quarantined().len(), 2);
        assert!(!v11.has_applied("mut-pref-q01"));
        assert!(!v11.has_applied("mut-pref-q02"));

        // Agora registramos o handler e habilitamos `preference`.
        let applied = Arc::new(Mutex::new(Vec::new()));
        let mut registry = SyncHandlerRegistry::new();
        registry.register(RecordingHandler {
            entity_type: "preference",
            applied: applied.clone(),
            fail_next: Arc::new(Mutex::new(false)),
        });
        let config_on = SyncV11Config::default().with_enabled_type("preference");

        let out = run_v11(
            &mut store,
            &mut sync,
            &mut v11,
            &target,
            &creds,
            &mailbox,
            &config_on,
            &registry,
            now + 1000,
        );
        assert_eq!(out.quarantine_replayed, 2);
        assert_eq!(sync.quarantined().len(), 0);
        assert!(v11.has_applied("mut-pref-q01"));
        assert!(v11.has_applied("mut-pref-q02"));
        assert_eq!(
            *applied.lock().unwrap(),
            vec![
                ("mut-pref-q01".to_string(), 1),
                ("mut-pref-q02".to_string(), 2)
            ]
        );

        // Replay posterior com mesmo mutation_id é bloqueado.
        mailbox.push_for_pc_v11(&creds, &p1);
        run_v11(
            &mut store,
            &mut sync,
            &mut v11,
            &target,
            &creds,
            &mailbox,
            &config_on,
            &registry,
            now + 2000,
        );
        assert_eq!(applied.lock().unwrap().len(), 2);

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn crash_between_persist_and_ack_does_not_duplicate_or_lose() {
        let dir = temp_dir("crash-ack");
        let now = 1_798_000_000_000;
        let (target, creds) = test_creds(41);
        let mailbox = MemMailbox::default();
        *mailbox.fail_ack_once.lock().unwrap() = true;
        mailbox.push_for_pc_v11(
            &creds,
            &sample_pref_env("mut-pref-ack1", "phone-01", "comment.settings", 1),
        );

        let applied = Arc::new(Mutex::new(Vec::new()));
        let mut registry = SyncHandlerRegistry::new();
        registry.register(RecordingHandler {
            entity_type: "preference",
            applied: applied.clone(),
            fail_next: Arc::new(Mutex::new(false)),
        });
        let config = SyncV11Config::default().with_enabled_type("preference");

        let mut store = TaskStore::load_at(dir.clone());
        let mut sync = SyncStore::load_at(dir.clone());
        let mut v11 = SyncV11Store::load_at(dir.clone());

        // Ciclo 1: aplica e persiste, mas ack falha.
        let out1 = run_v11(
            &mut store, &mut sync, &mut v11, &target, &creds, &mailbox, &config, &registry, now,
        );
        assert_eq!(out1.v11_applied, 1);
        assert_eq!(out1.base.pause, Some(SyncPauseReason::Backoff));
        assert_eq!(*mailbox.acked_pc.lock().unwrap(), 0);
        assert!(v11.has_applied("mut-pref-ack1"));

        // Simula reinício carregando do disco.
        let mut store2 = TaskStore::load_at(dir.clone());
        let mut sync2 = SyncStore::load_at(dir.clone());
        let mut v11_2 = SyncV11Store::load_at(dir.clone());
        let out2 = run_v11(
            &mut store2,
            &mut sync2,
            &mut v11_2,
            &target,
            &creds,
            &mailbox,
            &config,
            &registry,
            now + 1000,
        );
        assert_eq!(out2.base.pause, None);
        assert_eq!(*mailbox.acked_pc.lock().unwrap(), 1);
        // Não duplicou!
        assert_eq!(applied.lock().unwrap().len(), 1);

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn task_priority_v11_limits_507_and_30_day_rule() {
        let dir = temp_dir("limits-30d");
        let now = 1_798_000_000_000;
        let (target, creds) = test_creds(51);
        let mailbox = MemMailbox::default();
        let mut store = TaskStore::load_at(dir.clone());
        let mut sync = SyncStore::load_at(dir.clone());
        let mut v11 = SyncV11Store::load_at(dir.clone());
        let config = SyncV11Config::default().with_enabled_type("preference");
        let registry = SyncHandlerRegistry::new();

        // Pareia e informa que o par aceita `preference` (peer_info já consumido pelo celular).
        *mailbox.pending_phone_override.lock().unwrap() = Some(0);
        run_v11(
            &mut store, &mut sync, &mut v11, &target, &creds, &mailbox, &config, &registry, now,
        );
        assert!(v11.in_flight().is_empty());
        v11.receive_peer_info(PeerInfo {
            id: "phone-01".into(),
            app: "segundamente".into(),
            app_version: "1.0.0".into(),
            entity_types: vec!["task".into(), "preference".into()],
            chunks: false,
            initial_sync_done: None,
            version: 1,
            deleted_at: None,
            extra: serde_json::Map::new(),
        });
        v11.persist().unwrap();

        // Teto de 200 mensagens pendentes: enfileira 205 preferências + 1 tarefa.
        let task = sample_task("t-prio", "Prioritária", 1);
        store.upsert_remote(task.clone()).unwrap();
        sync.enqueue_local_mutation(&task, 0, now).unwrap();
        for i in 0..205u32 {
            v11.enqueue_mutation(
                sample_pref_env(
                    &format!("mut-pref-{i:04}"),
                    sync.device_id_str(),
                    &format!("pref.{i}"),
                    1,
                ),
                now,
            )
            .unwrap();
        }
        *mailbox.pending_phone_override.lock().unwrap() = Some(200);
        let out = run_v11(
            &mut store,
            &mut sync,
            &mut v11,
            &target,
            &creds,
            &mailbox,
            &config,
            &registry,
            now + 1000,
        );
        assert_eq!(out.v11_sent, V11_MAX_PENDING_MESSAGES);
        assert_eq!(v11.outbox().len(), 5);
        // Tarefa foi a primeira a sair!
        let sent = mailbox.decode_sent_entity_types(&creds);
        assert_eq!(sent[1].1, "task"); // sent[0] foi peer_info do primeiro ciclo

        // Regra de 30 dias: pendente zerado APÓS 30 dias não confirma entrega; reenfileira com novo mutation_id.
        let old_mut_id = v11.in_flight()[0].envelope.mutation_id.clone();
        *mailbox.pending_phone_override.lock().unwrap() = Some(0);
        let stats_res = v11
            .apply_stats(0, false, now + 1000 + THIRTY_DAYS_MS)
            .unwrap();
        assert_eq!(stats_res.confirmed, 0);
        assert_eq!(stats_res.requeued_expired, V11_MAX_PENDING_MESSAGES);
        assert!(v11.in_flight().is_empty());
        assert!(!v11
            .outbox()
            .iter()
            .any(|e| e.envelope.mutation_id == old_mut_id));

        // 507 mantém item na outbox e prioriza task na tentativa seguinte.
        let dir2 = temp_dir("limits-507");
        let mailbox2 = MemMailbox::default();
        *mailbox2.fail_post_507_on.lock().unwrap() = Some(1);
        let mut store2 = TaskStore::load_at(dir2.clone());
        let mut sync2 = SyncStore::load_at(dir2.clone());
        let mut v11_2 = SyncV11Store::load_at(dir2.clone());
        store2.upsert_remote(task.clone()).unwrap();
        sync2.enqueue_local_mutation(&task, 0, now).unwrap();
        let out_507 = run_v11(
            &mut store2,
            &mut sync2,
            &mut v11_2,
            &target,
            &creds,
            &mailbox2,
            &config,
            &registry,
            now,
        );
        assert_eq!(out_507.base.pause, Some(SyncPauseReason::Backoff));
        assert_eq!(sync2.outbox().len(), 1);
        let out_retry = run_v11(
            &mut store2,
            &mut sync2,
            &mut v11_2,
            &target,
            &creds,
            &mailbox2,
            &config,
            &registry,
            now + 1000,
        );
        assert_eq!(out_retry.base.pause, None);
        assert!(sync2.outbox().is_empty());

        let _ = fs::remove_dir_all(dir);
        let _ = fs::remove_dir_all(dir2);
    }

    fn sample_chunked_note_envelopes(
        mutation_id: &str,
        device_id: &str,
        entity_id: &str,
        version: u32,
        fill_char: char,
    ) -> (Vec<SyncEnvelopeV11>, Value) {
        let body: String = std::iter::repeat_n(fill_char, 100_000).collect();
        let payload = json!({
            "id": entity_id,
            "title": format!("Nota {entity_id} v{version}"),
            "body": body,
            "version": version,
            "deleted_at": null
        });
        let header = SyncEnvelopeV11 {
            contract_version: 1,
            mutation_id: mutation_id.into(),
            device_id: device_id.into(),
            origin_role: OriginRole::Pc,
            entity_type: "note".into(),
            entity_id: entity_id.into(),
            base_version: version.saturating_sub(1),
            new_version: version,
            updated_at: "2026-12-25T12:00:00Z".into(),
            payload: Value::Null,
            chunk: None,
        };
        let payload_bytes = serde_json::to_vec(&payload).unwrap();
        let chunks = crate::sync_contract::split_payload(&header, &payload_bytes).unwrap();
        assert!(chunks.len() >= 3);
        (chunks, payload)
    }

    #[test]
    fn requeue_expired_chunked_mutation_shares_mutation_id_and_reassembles() {
        let dir = temp_dir("expired-chunks-shared-id");
        let now = 1_798_000_000_000;
        let mut v11 = SyncV11Store::load_at(dir.clone());
        let (chunks, expected_payload) =
            sample_chunked_note_envelopes("mut-note-chunk-01", "pc-01", "note-1", 1, 'a');
        let chunk_count = chunks.len();
        let original_updated_at = chunks[0].updated_at.clone();
        v11.enqueue_entity_envelopes(chunks, now).unwrap();
        for idx in 0..chunk_count {
            v11.mark_sent_in_memory("mut-note-chunk-01", Some(idx as u32), now, 45_000);
        }
        v11.persist().unwrap();
        assert!(v11.outbox().is_empty());
        assert_eq!(v11.in_flight().len(), chunk_count);

        let stats_res = v11.apply_stats(0, false, now + THIRTY_DAYS_MS).unwrap();
        assert_eq!(stats_res.confirmed, 0);
        assert_eq!(stats_res.requeued_expired, chunk_count);
        assert!(v11.in_flight().is_empty());
        assert_eq!(v11.outbox().len(), chunk_count);

        let new_mut_id = v11.outbox()[0].envelope.mutation_id.clone();
        let new_updated_at = v11.outbox()[0].envelope.updated_at.clone();
        assert_ne!(new_mut_id, "mut-note-chunk-01");
        // Reenvio mantém o horário da edição: não pode vencer uma mudança mais nova do par.
        assert_eq!(new_updated_at, original_updated_at);
        for (expected_idx, entry) in v11.outbox().iter().enumerate() {
            assert_eq!(entry.envelope.mutation_id, new_mut_id);
            assert_eq!(entry.envelope.updated_at, new_updated_at);
            assert_eq!(
                entry.envelope.chunk.as_ref().map(|c| c.index),
                Some(expected_idx as u32)
            );
        }

        let mut assembler =
            crate::sync_contract::PartAssembler::new(&v11.outbox()[0].envelope).unwrap();
        for entry in &v11.outbox()[1..] {
            assembler = assembler.add(&entry.envelope).unwrap();
        }
        let reassembled = assembler.finish().unwrap();
        assert_eq!(reassembled.mutation_id, new_mut_id);
        assert_eq!(reassembled.payload, expected_payload);

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn requeue_expired_skips_when_newer_outbox_exists_and_persists_pruned_in_flight() {
        let dir = temp_dir("expired-chunks-newer-outbox");
        let now = 1_798_000_000_000;
        let mut v11 = SyncV11Store::load_at(dir.clone());
        let (old_chunks, _) =
            sample_chunked_note_envelopes("mut-note-old-01", "pc-01", "note-2", 1, 'a');
        let old_count = old_chunks.len();
        v11.enqueue_entity_envelopes(old_chunks, now).unwrap();
        for idx in 0..old_count {
            v11.mark_sent_in_memory("mut-note-old-01", Some(idx as u32), now, 45_000);
        }
        let (new_chunks, _) =
            sample_chunked_note_envelopes("mut-note-new-02", "pc-01", "note-2", 2, 'b');
        let new_count = new_chunks.len();
        v11.enqueue_entity_envelopes(new_chunks, now + 1000)
            .unwrap();

        let stats_res = v11.apply_stats(0, false, now + THIRTY_DAYS_MS).unwrap();
        assert_eq!(stats_res.confirmed, 0);
        assert_eq!(stats_res.requeued_expired, 0);
        assert!(v11.in_flight().is_empty());
        assert_eq!(v11.outbox().len(), new_count);
        assert!(v11
            .outbox()
            .iter()
            .all(|e| e.envelope.mutation_id == "mut-note-new-02"));

        // Recarrega do disco para garantir que as entradas expiradas ignoradas não voltem.
        let reloaded = SyncV11Store::load_at(dir.clone());
        assert!(reloaded.in_flight().is_empty());
        assert_eq!(reloaded.outbox().len(), new_count);
        assert!(reloaded
            .outbox()
            .iter()
            .all(|e| e.envelope.mutation_id == "mut-note-new-02"));

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn requeue_expired_partial_send_rotates_unsent_sibling_chunks_in_outbox() {
        let dir = temp_dir("expired-chunks-partial-send");
        let now = 1_798_000_000_000;
        let mut v11 = SyncV11Store::load_at(dir.clone());
        let (chunks, expected_payload) =
            sample_chunked_note_envelopes("mut-note-part-01", "pc-01", "note-3", 1, 'c');
        let chunk_count = chunks.len();
        let original_updated_at = chunks[0].updated_at.clone();
        v11.enqueue_entity_envelopes(chunks, now).unwrap();
        // Apenas os 2 primeiros chunks foram enviados; o restante ficou na outbox.
        v11.mark_sent_in_memory("mut-note-part-01", Some(0), now, 45_000);
        v11.mark_sent_in_memory("mut-note-part-01", Some(1), now, 45_000);
        v11.persist().unwrap();

        let expiry_ms = now + THIRTY_DAYS_MS;
        let stats_res = v11.apply_stats(0, false, expiry_ms).unwrap();
        assert_eq!(stats_res.confirmed, 0);
        assert_eq!(stats_res.requeued_expired, 2);
        assert!(v11.in_flight().is_empty());
        assert_eq!(v11.outbox().len(), chunk_count);

        let new_mut_id = v11.outbox()[0].envelope.mutation_id.clone();
        // Reenvio mantém o horário da edição: não pode vencer uma mudança mais nova do par.
        assert_ne!(new_mut_id, "mut-note-part-01");
        let mut seen_indices = BTreeSet::new();
        for entry in v11.outbox() {
            assert_eq!(entry.envelope.mutation_id, new_mut_id);
            assert_eq!(entry.envelope.updated_at, original_updated_at);
            seen_indices.insert(entry.envelope.chunk.as_ref().unwrap().index);
        }
        assert_eq!(seen_indices.len(), chunk_count);

        let mut assembler =
            crate::sync_contract::PartAssembler::new(&v11.outbox()[0].envelope).unwrap();
        for entry in &v11.outbox()[1..] {
            assembler = assembler.add(&entry.envelope).unwrap();
        }
        let reassembled = assembler.finish().unwrap();
        assert_eq!(reassembled.mutation_id, new_mut_id);
        assert_eq!(reassembled.payload, expected_payload);

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn requeue_expired_keeps_only_latest_mutation_and_deduplicates_chunks() {
        let dir = temp_dir("expired-chunks-latest-and-dedup");
        let now = 1_798_000_000_000;
        let mut v11 = SyncV11Store::load_at(dir.clone());
        let (v1_chunks, _) =
            sample_chunked_note_envelopes("mut-note-v1-0001", "pc-01", "note-4", 1, 'x');
        let (v2_chunks, expected_v2_payload) =
            sample_chunked_note_envelopes("mut-note-v2-0002", "pc-01", "note-4", 2, 'y');
        let v2_count = v2_chunks.len();

        for env in v1_chunks {
            v11.state.in_flight.push(InFlightV11Entry {
                envelope: env,
                posted_at_ms: now,
                size_bytes: 45_000,
            });
        }
        // Inclui uma cópia duplicada do chunk 0 da v2 para validar deduplicação na contagem.
        v11.state.in_flight.push(InFlightV11Entry {
            envelope: v2_chunks[0].clone(),
            posted_at_ms: now + 1000,
            size_bytes: 45_000,
        });
        for env in v2_chunks {
            v11.state.in_flight.push(InFlightV11Entry {
                envelope: env,
                posted_at_ms: now + 1000,
                size_bytes: 45_000,
            });
        }
        v11.persist().unwrap();

        let stats_res = v11
            .apply_stats(0, false, now + 1000 + THIRTY_DAYS_MS)
            .unwrap();
        assert_eq!(stats_res.confirmed, 0);
        assert_eq!(stats_res.requeued_expired, v2_count);
        assert!(v11.in_flight().is_empty());
        assert_eq!(v11.outbox().len(), v2_count);

        let new_mut_id = v11.outbox()[0].envelope.mutation_id.clone();
        assert!(v11
            .outbox()
            .iter()
            .all(|e| e.envelope.new_version == 2 && e.envelope.mutation_id == new_mut_id));

        let mut assembler =
            crate::sync_contract::PartAssembler::new(&v11.outbox()[0].envelope).unwrap();
        for entry in &v11.outbox()[1..] {
            assembler = assembler.add(&entry.envelope).unwrap();
        }
        let reassembled = assembler.finish().unwrap();
        assert_eq!(reassembled.payload, expected_v2_payload);

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn rollback_keeps_sync_json_intact_without_sync_v11_json() {
        let dir = temp_dir("rollback");
        let now = 1_798_000_000_000;
        let (target, creds) = test_creds(61);
        let mailbox = MemMailbox::default();
        let mut store = TaskStore::load_at(dir.clone());
        let mut sync = SyncStore::load_at(dir.clone());
        let mut v11 = SyncV11Store::load_at(dir.clone());
        let config = SyncV11Config::default().with_enabled_type("preference");
        let registry = SyncHandlerRegistry::new();

        let task = sample_task("t-roll", "Intacta", 1);
        store.upsert_remote(task.clone()).unwrap();
        sync.enqueue_local_mutation(&task, 0, now).unwrap();
        *mailbox.pending_phone_override.lock().unwrap() = Some(0);
        run_v11(
            &mut store, &mut sync, &mut v11, &target, &creds, &mailbox, &config, &registry, now,
        );
        let device_id = sync.device_id_str().to_string();
        assert!(dir.join("sync.json").exists());
        assert!(dir.join(V11_SYNC_FILENAME).exists());

        // Simula rollback apagando `sync_v11.json`.
        fs::remove_file(dir.join(V11_SYNC_FILENAME)).unwrap();
        let reloaded = SyncStore::load_at(dir.clone());
        assert_eq!(reloaded.device_id_str(), device_id);
        assert_eq!(
            reloaded.status(true).state,
            super::super::sync::TaskSyncState::Synced
        );
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn entity_handler_hooks_and_v11_applied_only_count_true_applies() {
        struct HookHandler {
            apply_result: Arc<Mutex<bool>>,
            rooms: Arc<Mutex<Vec<String>>>,
            initial_sync_done_calls: Arc<Mutex<usize>>,
        }

        impl EntityHandler for HookHandler {
            fn entity_type(&self) -> &'static str {
                "preference"
            }

            fn apply(
                &self,
                _envelope: &SyncEnvelopeV11,
                _seq: u64,
                _now_ms: i64,
                _store: &mut TaskStore,
            ) -> Result<bool, String> {
                Ok(*self.apply_result.lock().unwrap())
            }

            fn on_room_changed(&self, room: &str) -> Result<(), String> {
                self.rooms.lock().unwrap().push(room.to_string());
                Ok(())
            }

            fn on_peer_initial_sync_done(&self) -> Result<(), String> {
                *self.initial_sync_done_calls.lock().unwrap() += 1;
                Ok(())
            }

            fn evicts_outbox_on_apply(&self) -> bool {
                true
            }
        }

        let dir = temp_dir("hooks-and-applied");
        let now = 1_798_000_000_000;
        let (target, creds) = test_creds(62);
        let mailbox = MemMailbox::default();
        let mut store = TaskStore::load_at(dir.clone());
        let mut sync = SyncStore::load_at(dir.clone());
        let mut v11 = SyncV11Store::load_at(dir.clone());

        let apply_result = Arc::new(Mutex::new(false));
        let rooms = Arc::new(Mutex::new(Vec::new()));
        let initial_sync_done_calls = Arc::new(Mutex::new(0));
        let mut registry = SyncHandlerRegistry::new();
        registry.register(HookHandler {
            apply_result: apply_result.clone(),
            rooms: rooms.clone(),
            initial_sync_done_calls: initial_sync_done_calls.clone(),
        });
        let config = SyncV11Config::default().with_enabled_type("preference");

        // Handler retorna Ok(false): v11_applied permanece 0 e applied_entities vazio.
        mailbox.push_for_pc_v11(
            &creds,
            &sample_pref_env("mut-hook-false", "phone-01", "todo.shortcuts", 1),
        );
        mailbox.push_for_pc_v11(
            &creds,
            &sample_peer_info_env("phone-01", 1, vec!["task", "preference"], false, Some(true)),
        );
        let out1 = run_v11(
            &mut store, &mut sync, &mut v11, &target, &creds, &mailbox, &config, &registry, now,
        );
        assert_eq!(out1.v11_applied, 0);
        assert!(out1.applied_entities.is_empty());
        assert_eq!(rooms.lock().unwrap().len(), 1);
        assert_eq!(*initial_sync_done_calls.lock().unwrap(), 1);

        // Novo peer_info com initial_sync_done já true não dispara o hook de transição novamente.
        *apply_result.lock().unwrap() = true;
        mailbox.push_for_pc_v11(
            &creds,
            &sample_pref_env("mut-hook-true", "phone-01", "comment.settings", 2),
        );
        mailbox.push_for_pc_v11(
            &creds,
            &sample_peer_info_env("phone-01", 2, vec!["task", "preference"], false, Some(true)),
        );
        let out2 = run_v11(
            &mut store,
            &mut sync,
            &mut v11,
            &target,
            &creds,
            &mailbox,
            &config,
            &registry,
            now + 1000,
        );
        assert_eq!(out2.v11_applied, 1);
        assert_eq!(
            out2.applied_entities,
            vec![("preference".to_string(), "comment.settings".to_string())]
        );
        assert_eq!(*initial_sync_done_calls.lock().unwrap(), 1);

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn step3_delivery_batches_sync_v11_persists_for_120_envelopes() {
        let dir = temp_dir("step3-batch-120");
        let now = 1_798_000_000_000;
        let (target, creds) = test_creds(63);
        let mailbox = MemMailbox::default();
        let mut store = TaskStore::load_at(dir.clone());
        let mut sync = SyncStore::load_at(dir.clone());
        let mut v11 = SyncV11Store::load_at(dir.clone());
        let config = SyncV11Config::default().with_enabled_type("note");
        let registry = SyncHandlerRegistry::new();

        // Primeiro ciclo anuncia capacidade do par para `note` e confirma `peer_info`.
        *mailbox.pending_phone_override.lock().unwrap() = Some(0);
        mailbox.push_for_pc_v11(
            &creds,
            &sample_peer_info_env("phone-01", 1, vec!["task", "note"], true, Some(true)),
        );
        run_v11(
            &mut store, &mut sync, &mut v11, &target, &creds, &mailbox, &config, &registry, now,
        );
        mailbox.to_phone.lock().unwrap().clear();

        // Enfileira 120 envelopes v1.1 em memória e persiste uma vez antes do ciclo de entrega.
        for i in 0..120usize {
            let env = SyncEnvelopeV11 {
                contract_version: 1,
                mutation_id: format!("mut-batch-{i:03}"),
                device_id: "pc-01".to_string(),
                origin_role: OriginRole::Pc,
                entity_type: "note".to_string(),
                entity_id: format!("note-{i:03}"),
                base_version: 0,
                new_version: 1,
                updated_at: iso_utc(now + i as i64),
                payload: serde_json::json!({ "id": format!("note-{i:03}"), "v": 1 }),
                chunk: None,
            };
            v11.enqueue_entity_envelopes_in_memory(vec![env], now);
        }
        v11.persist().unwrap();

        // Mantém pending_phone > 0 para que o passo 4 não confirme e reescreva `sync_v11.json`,
        // isolando exatamente as gravações do passo 3 de entrega.
        *mailbox.pending_phone_override.lock().unwrap() = Some(120);

        let (outcome, stats) = super::super::sync_store_common::measure_persists(|| {
            run_v11(
                &mut store,
                &mut sync,
                &mut v11,
                &target,
                &creds,
                &mailbox,
                &config,
                &registry,
                now + 1_000,
            )
        });

        assert_eq!(outcome.v11_sent, 120);
        assert!(
            stats.writes_for(V11_SYNC_FILENAME) <= 3,
            "esperado no máximo 3 gravações de sync_v11.json para 120 envelopes, obtido {}",
            stats.writes_for(V11_SYNC_FILENAME)
        );
        assert_eq!(mailbox.to_phone.lock().unwrap().len(), 120);

        // Recarrega do disco e verifica que outbox está vazia e in_flight tem os 120 itens.
        let reloaded = SyncV11Store::load_at(dir.clone());
        assert!(reloaded.outbox().is_empty());
        assert_eq!(reloaded.in_flight().len(), 120);

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn step3_mid_batch_crash_recovery_replays_idempotently_without_duplicates() {
        let dir = temp_dir("step3-crash-recovery");
        let now = 1_798_000_000_000;
        let (target, creds) = test_creds(64);
        let mailbox = MemMailbox::default();
        let mut store = TaskStore::load_at(dir.clone());
        let mut sync = SyncStore::load_at(dir.clone());
        let mut v11 = SyncV11Store::load_at(dir.clone());
        let config = SyncV11Config::default().with_enabled_type("note");
        let registry = SyncHandlerRegistry::new();

        *mailbox.pending_phone_override.lock().unwrap() = Some(0);
        mailbox.push_for_pc_v11(
            &creds,
            &sample_peer_info_env("phone-01", 1, vec!["task", "note"], true, Some(true)),
        );
        run_v11(
            &mut store, &mut sync, &mut v11, &target, &creds, &mailbox, &config, &registry, now,
        );
        mailbox.to_phone.lock().unwrap().clear();

        let total = 65usize;
        for i in 0..total {
            let env = SyncEnvelopeV11 {
                contract_version: 1,
                mutation_id: format!("mut-crash-{i:03}"),
                device_id: "pc-01".to_string(),
                origin_role: OriginRole::Pc,
                entity_type: "note".to_string(),
                entity_id: format!("note-crash-{i:03}"),
                base_version: 0,
                new_version: 1,
                updated_at: iso_utc(now + i as i64),
                payload: serde_json::json!({ "id": format!("note-crash-{i:03}"), "v": 1 }),
                chunk: None,
            };
            v11.enqueue_entity_envelopes_in_memory(vec![env], now);
        }
        v11.persist().unwrap();

        // Simula envio de 25 envelopes seguido de queda antes do flush do lote de 50:
        // o relay já recebeu esses 25 `msg_id`s, mas `sync_v11.json` em disco ainda os tem em `outbox`.
        let km = k_mailbox(&creds.key);
        let mut relay_dedup: BTreeSet<String> = BTreeSet::new();
        for entry in v11.outbox().iter().take(25) {
            let json = serde_json::to_string(&entry.envelope).unwrap();
            let sealed = seal_mailbox(&km, &creds.room, MailboxRole::Phone, &json).unwrap();
            mailbox
                .post(
                    &target,
                    &creds,
                    MailboxRole::Phone,
                    &entry.envelope.mutation_id,
                    &sealed,
                )
                .unwrap();
            relay_dedup.insert(entry.envelope.mutation_id.clone());
        }

        // Recarrega stores do disco após a queda simulada e executa o ciclo normal.
        let mut store_reloaded = TaskStore::load_at(dir.clone());
        let mut sync_reloaded = SyncStore::load_at(dir.clone());
        let mut v11_reloaded = SyncV11Store::load_at(dir.clone());
        assert_eq!(v11_reloaded.outbox().len(), total);

        *mailbox.pending_phone_override.lock().unwrap() = Some(total as u64);
        let outcome = run_v11(
            &mut store_reloaded,
            &mut sync_reloaded,
            &mut v11_reloaded,
            &target,
            &creds,
            &mailbox,
            &config,
            &registry,
            now + 2_000,
        );
        assert_eq!(outcome.v11_sent, total);
        assert!(v11_reloaded.outbox().is_empty());
        assert_eq!(v11_reloaded.in_flight().len(), total);

        // Deduplicando por `msg_id` (como faz o relay/celular), todos os 65 envelopes foram
        // entregues exatamente uma vez, sem perda nem duplicação.
        for (msg_id, _) in mailbox.to_phone.lock().unwrap().iter() {
            relay_dedup.insert(msg_id.clone());
        }
        assert_eq!(relay_dedup.len(), total);
        for i in 0..total {
            assert!(relay_dedup.contains(&format!("mut-crash-{i:03}")));
        }

        let _ = fs::remove_dir_all(dir);
    }
}
