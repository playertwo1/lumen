//! Sincronização de notas v1.1 (F12-06e; `CONTRATO-SYNC.md`, §9.2, §9.3 e §9.6).
//!
//! O Lumen é a fonte única das notas; o celular apenas lê e comenta.
//! O estado de sync fica em `sync_notes_v11.json` no diretório de sync, sem alterar `note.json`.
//! Erros registrados em `last_error` nunca incluem conteúdo da nota.

use std::collections::{BTreeMap, BTreeSet};
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use serde_json::Map;

use super::sync::new_uuid_v4;
use super::sync_store_common::{
    begin_room_change, load_json_state, persist_json_state, prune_tombstone_map,
};
use super::sync_v11::{EntityHandler, SyncV11Store};
use crate::notes::{Note, Status};
use crate::sync_contract::{
    outgoing_envelopes, ContractError, OriginRole, SyncEnvelopeV11, SyncNote, Tombstone,
};
use crate::whatsapp::gateway::iso_utc;

pub const NOTES_SYNC_SCHEMA_VERSION: u32 = 1;
pub const NOTES_SYNC_FILENAME: &str = "sync_notes_v11.json";
/// §9.6: janela inicial de 30 dias a partir de `start`.
pub const INITIAL_WINDOW_MS: i64 = 30 * 86_400 * 1000;

/// Erro fixo quando uma nota excede 64 partes (sem conteúdo).
const ERROR_NOTE_TOO_LARGE: &str = "Uma nota excedeu o limite de 64 partes para sincronização.";

/// Marca de exclusão curta de nota (§9.3 / §9.6).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct NoteTombstone {
    pub id: String,
    pub version: u32,
    pub deleted_at: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct NoteSyncQueueOutcome {
    pub enqueued_notes: usize,
    pub enqueued_tombstones: usize,
    pub skipped_too_large: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct NotesSyncFileState {
    #[serde(default = "default_schema_version")]
    schema_version: u32,
    #[serde(default)]
    paired_room: Option<String>,
    #[serde(default)]
    versions: BTreeMap<String, u32>,
    #[serde(default)]
    synced_note_ids: BTreeSet<String>,
    #[serde(default)]
    last_payload_hashes: BTreeMap<String, String>,
    #[serde(default)]
    tombstones: BTreeMap<String, NoteTombstone>,
    #[serde(default)]
    last_error: Option<String>,
}

fn default_schema_version() -> u32 {
    NOTES_SYNC_SCHEMA_VERSION
}

impl Default for NotesSyncFileState {
    fn default() -> Self {
        Self {
            schema_version: NOTES_SYNC_SCHEMA_VERSION,
            paired_room: None,
            versions: BTreeMap::new(),
            synced_note_ids: BTreeSet::new(),
            last_payload_hashes: BTreeMap::new(),
            tombstones: BTreeMap::new(),
            last_error: None,
        }
    }
}

fn note_payload_hash(note: &Note) -> Result<String, String> {
    let wire = SyncNote::from_local(note, 0).map_err(|e| e.to_string())?;
    let bytes = serde_json::to_vec(&wire).map_err(|e| e.to_string())?;
    let digest = ring::digest::digest(&ring::digest::SHA256, &bytes);
    let mut hex = String::with_capacity(64);
    for b in digest.as_ref() {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{b:02x}");
    }
    Ok(hex)
}

/// Receptor de `note` no Lumen: como o PC é a fonte única, envelopes remotos são ignorados.
pub struct NoteSyncHandler;

impl EntityHandler for NoteSyncHandler {
    fn entity_type(&self) -> &'static str {
        "note"
    }

    fn apply(
        &self,
        _envelope: &SyncEnvelopeV11,
        _seq: u64,
        _now_ms: i64,
        _store: &mut super::store::TaskStore,
    ) -> Result<bool, String> {
        Ok(false)
    }
}

/// Retorna `true` se `start_ms` está dentro da janela inicial de 30 dias em relação a `now_ms`.
pub fn is_within_initial_window(start_ms: u64, now_ms: i64) -> bool {
    let start = i64::try_from(start_ms).unwrap_or(i64::MAX);
    now_ms.saturating_sub(start) <= INITIAL_WINDOW_MS
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum EnqueueNoteResult {
    Enqueued,
    Unchanged,
    ErrorRecorded { too_large: bool },
}

pub struct NoteSyncStore {
    sync_dir: PathBuf,
    state: NotesSyncFileState,
}

impl NoteSyncStore {
    pub fn load_at(sync_dir: PathBuf) -> Self {
        let state = load_json_state(
            &sync_dir,
            NOTES_SYNC_FILENAME,
            NOTES_SYNC_SCHEMA_VERSION,
            |s: &mut NotesSyncFileState| &mut s.schema_version,
        );
        Self { sync_dir, state }
    }

    pub fn persist(&self) -> Result<(), String> {
        persist_json_state(&self.sync_dir, NOTES_SYNC_FILENAME, &self.state)
    }

    /// Detecta novo pareamento (§9.3): esquece versões e `synced_note_ids` anteriores,
    /// preservando tombstones (>= 90 dias).
    pub fn ensure_room(&mut self, room: &str) -> Result<bool, String> {
        if !begin_room_change(
            &mut self.state.paired_room,
            &mut self.state.last_error,
            room,
        ) {
            return Ok(false);
        }
        self.state.versions.clear();
        self.state.synced_note_ids.clear();
        self.state.last_payload_hashes.clear();
        self.persist()?;
        Ok(true)
    }

    pub fn count_older_unsynced_notes(&self, notes: &[Note]) -> usize {
        notes
            .iter()
            .filter(|n| {
                n.status == Status::Ready && !self.is_deleted(&n.id) && !self.is_synced(&n.id)
            })
            .count()
    }

    pub fn is_synced(&self, note_id: &str) -> bool {
        self.state.synced_note_ids.contains(note_id)
    }

    pub fn is_deleted(&self, note_id: &str) -> bool {
        self.state.tombstones.contains_key(note_id)
    }

    #[cfg(test)]
    pub fn last_error(&self) -> Option<&str> {
        self.state.last_error.as_deref()
    }

    /// Remove tombstones com mais de 90 dias (§9.3).
    pub fn prune_old_tombstones(&mut self, now_ms: i64) -> usize {
        prune_tombstone_map(&mut self.state.tombstones, now_ms, |tomb| &tomb.deleted_at)
    }

    fn enqueue_note_in_memory(
        &mut self,
        note: &Note,
        v11: &mut SyncV11Store,
        device_id: &str,
        now_ms: i64,
    ) -> Result<EnqueueNoteResult, String> {
        let payload_hash = match note_payload_hash(note) {
            Ok(h) => h,
            Err(err) => {
                self.state.last_error = Some(err);
                return Ok(EnqueueNoteResult::ErrorRecorded { too_large: false });
            }
        };
        if self.state.synced_note_ids.contains(&note.id)
            && self
                .state
                .last_payload_hashes
                .get(&note.id)
                .map(String::as_str)
                == Some(payload_hash.as_str())
        {
            return Ok(EnqueueNoteResult::Unchanged);
        }
        let base_version = self.state.versions.get(&note.id).copied().unwrap_or(0);
        let new_version = base_version.saturating_add(1);
        let wire = match SyncNote::from_local(note, new_version) {
            Ok(w) => w,
            Err(err) => {
                self.state.last_error = Some(err.to_string());
                return Ok(EnqueueNoteResult::ErrorRecorded { too_large: false });
            }
        };
        let payload = serde_json::to_value(&wire).map_err(|e| e.to_string())?;
        let envelope = SyncEnvelopeV11 {
            contract_version: 1,
            mutation_id: new_uuid_v4(),
            device_id: device_id.to_string(),
            origin_role: OriginRole::Pc,
            entity_type: "note".to_string(),
            entity_id: note.id.clone(),
            base_version,
            new_version,
            updated_at: iso_utc(now_ms),
            payload,
            chunk: None,
        };
        let envelopes = match outgoing_envelopes(envelope) {
            Ok(list) => list,
            Err(ContractError::Part(_)) => {
                self.state.last_error = Some(ERROR_NOTE_TOO_LARGE.to_string());
                return Ok(EnqueueNoteResult::ErrorRecorded { too_large: true });
            }
            Err(err) => {
                self.state.last_error = Some(err.to_string());
                return Ok(EnqueueNoteResult::ErrorRecorded { too_large: false });
            }
        };
        v11.enqueue_entity_envelopes_in_memory(envelopes, now_ms);
        self.state.versions.insert(note.id.clone(), new_version);
        self.state.synced_note_ids.insert(note.id.clone());
        self.state
            .last_payload_hashes
            .insert(note.id.clone(), payload_hash);
        Ok(EnqueueNoteResult::Enqueued)
    }

    fn enqueue_tombstone_envelope_in_memory(
        &self,
        tomb: &NoteTombstone,
        v11: &mut SyncV11Store,
        device_id: &str,
        now_ms: i64,
    ) -> Result<(), String> {
        let base_version = tomb.version.saturating_sub(1);
        let payload = serde_json::to_value(Tombstone {
            id: tomb.id.clone(),
            version: tomb.version,
            deleted_at: tomb.deleted_at.clone(),
            note_id: None,
            extra: Map::new(),
        })
        .map_err(|e| e.to_string())?;
        let envelope = SyncEnvelopeV11 {
            contract_version: 1,
            mutation_id: new_uuid_v4(),
            device_id: device_id.to_string(),
            origin_role: OriginRole::Pc,
            entity_type: "note".to_string(),
            entity_id: tomb.id.clone(),
            base_version,
            new_version: tomb.version,
            updated_at: tomb.deleted_at.clone(),
            payload,
            chunk: None,
        };
        v11.enqueue_entity_envelopes_in_memory(vec![envelope], now_ms);
        Ok(())
    }

    /// Versão em memória de `queue_initial_sync`: retorna `(outcome, v11_dirty, self_dirty)`.
    /// O chamador deve persistir `v11` antes de `self` ao fim do lote.
    pub(crate) fn queue_initial_sync_in_memory(
        &mut self,
        notes: &[Note],
        v11: &mut SyncV11Store,
        device_id: &str,
        now_ms: i64,
    ) -> Result<(NoteSyncQueueOutcome, bool, bool), String> {
        let pruned = self.prune_old_tombstones(now_ms);
        let mut outcome = NoteSyncQueueOutcome::default();
        let mut v11_dirty = false;
        let mut self_dirty = pruned > 0;
        for note in notes {
            if note.status != Status::Ready || self.is_deleted(&note.id) {
                continue;
            }
            if !is_within_initial_window(note.start, now_ms) && !self.is_synced(&note.id) {
                continue;
            }
            match self.enqueue_note_in_memory(note, v11, device_id, now_ms)? {
                EnqueueNoteResult::Enqueued => {
                    outcome.enqueued_notes += 1;
                    v11_dirty = true;
                    self_dirty = true;
                }
                EnqueueNoteResult::ErrorRecorded { too_large } => {
                    self_dirty = true;
                    if too_large {
                        outcome.skipped_too_large += 1;
                    }
                }
                EnqueueNoteResult::Unchanged => {}
            }
        }
        let tombs: Vec<NoteTombstone> = self.state.tombstones.values().cloned().collect();
        for tomb in &tombs {
            self.enqueue_tombstone_envelope_in_memory(tomb, v11, device_id, now_ms)?;
            outcome.enqueued_tombstones += 1;
            v11_dirty = true;
        }
        Ok((outcome, v11_dirty, self_dirty))
    }

    /// Envio inicial (§9.6 / D-097):
    /// - Envia notas `ready` (incluindo arquivadas) com `start` nos últimos 30 dias
    ///   (ou já em `synced_note_ids`).
    /// - Envia tombstones guardados.
    #[allow(dead_code)]
    pub fn queue_initial_sync(
        &mut self,
        notes: &[Note],
        v11: &mut SyncV11Store,
        device_id: &str,
        now_ms: i64,
    ) -> Result<NoteSyncQueueOutcome, String> {
        let (outcome, v11_dirty, self_dirty) =
            self.queue_initial_sync_in_memory(notes, v11, device_id, now_ms)?;
        if v11_dirty {
            v11.persist()?;
        }
        if self_dirty {
            self.persist()?;
        }
        Ok(outcome)
    }

    /// Versão em memória para enfileirar em lote notas `ready` ainda não sincronizadas dentro da
    /// janela inicial de 30 dias. Retorna `(enqueued, v11_dirty, self_dirty)`.
    pub(crate) fn enqueue_unsynced_window_notes_in_memory(
        &mut self,
        notes: &[Note],
        v11: &mut SyncV11Store,
        device_id: &str,
        now_ms: i64,
    ) -> Result<(usize, bool, bool), String> {
        let mut enqueued = 0usize;
        let mut self_dirty = false;
        for note in notes {
            if note.status != Status::Ready
                || self.is_deleted(&note.id)
                || self.is_synced(&note.id)
                || !is_within_initial_window(note.start, now_ms)
            {
                continue;
            }
            match self.enqueue_note_in_memory(note, v11, device_id, now_ms)? {
                EnqueueNoteResult::Enqueued => {
                    enqueued += 1;
                    self_dirty = true;
                }
                EnqueueNoteResult::ErrorRecorded { .. } => {
                    self_dirty = true;
                }
                EnqueueNoteResult::Unchanged => {}
            }
        }
        Ok((enqueued, enqueued > 0, self_dirty))
    }

    /// Enfileira em lote notas `ready` ainda não sincronizadas dentro da janela inicial de 30 dias
    /// (ciclo normal sem troca de sala), persistindo `v11` e depois `self` uma única vez.
    #[allow(dead_code)]
    pub fn enqueue_unsynced_window_notes(
        &mut self,
        notes: &[Note],
        v11: &mut SyncV11Store,
        device_id: &str,
        now_ms: i64,
    ) -> Result<usize, String> {
        let (enqueued, v11_dirty, self_dirty) =
            self.enqueue_unsynced_window_notes_in_memory(notes, v11, device_id, now_ms)?;
        if v11_dirty {
            v11.persist()?;
        }
        if self_dirty {
            self.persist()?;
        }
        Ok(enqueued)
    }

    /// Enfileira criação ou edição de uma nota (§9.6 / D-097):
    /// - Só sai nota com `status == Ready` e sem tombstone.
    /// - Nota fora da janela de 30 dias continua fora mesmo se editada, até ser enviada
    ///   explicitamente por `enqueue_older_notes`.
    /// - Nota já presente em `synced_note_ids` sempre envia edições.
    pub fn enqueue_note_upsert(
        &mut self,
        note: &Note,
        v11: &mut SyncV11Store,
        device_id: &str,
        now_ms: i64,
    ) -> Result<bool, String> {
        if note.status != Status::Ready || self.is_deleted(&note.id) {
            return Ok(false);
        }
        if !self.is_synced(&note.id) && !is_within_initial_window(note.start, now_ms) {
            return Ok(false);
        }
        match self.enqueue_note_in_memory(note, v11, device_id, now_ms)? {
            EnqueueNoteResult::Enqueued => {
                v11.persist()?;
                self.persist()?;
                Ok(true)
            }
            EnqueueNoteResult::ErrorRecorded { .. } => {
                self.persist()?;
                Ok(false)
            }
            EnqueueNoteResult::Unchanged => Ok(false),
        }
    }

    /// Versão em memória de `enqueue_older_notes`: retorna `(enqueued, v11_dirty, self_dirty)`.
    /// O chamador deve persistir `v11` antes de `self` ao fim do lote.
    pub(crate) fn enqueue_older_notes_in_memory(
        &mut self,
        notes: &[Note],
        v11: &mut SyncV11Store,
        device_id: &str,
        now_ms: i64,
    ) -> Result<(usize, bool, bool), String> {
        let mut enqueued = 0usize;
        let mut self_dirty = false;
        for note in notes {
            if note.status != Status::Ready || self.is_deleted(&note.id) || self.is_synced(&note.id)
            {
                continue;
            }
            match self.enqueue_note_in_memory(note, v11, device_id, now_ms)? {
                EnqueueNoteResult::Enqueued => {
                    enqueued += 1;
                    self_dirty = true;
                }
                EnqueueNoteResult::ErrorRecorded { .. } => {
                    self_dirty = true;
                }
                EnqueueNoteResult::Unchanged => {}
            }
        }
        Ok((enqueued, enqueued > 0, self_dirty))
    }

    /// Enfileira em lote notas `ready` recém-importadas (inclusive com data de frontmatter
    /// anterior à janela inicial de 30 dias), persistindo `SyncV11Store` e `NoteSyncStore`
    /// uma única vez ao final do lote.
    pub fn enqueue_imported_notes(
        &mut self,
        notes: &[Note],
        v11: &mut SyncV11Store,
        device_id: &str,
        now_ms: i64,
    ) -> Result<usize, String> {
        let mut enqueued = 0usize;
        let mut note_store_dirty = false;
        for note in notes {
            if note.status != Status::Ready || self.is_deleted(&note.id) {
                continue;
            }
            match self.enqueue_note_in_memory(note, v11, device_id, now_ms)? {
                EnqueueNoteResult::Unchanged => {}
                EnqueueNoteResult::ErrorRecorded { .. } => {
                    note_store_dirty = true;
                }
                EnqueueNoteResult::Enqueued => {
                    enqueued += 1;
                    note_store_dirty = true;
                }
            }
        }
        if enqueued > 0 {
            v11.persist()?;
        }
        if note_store_dirty {
            self.persist()?;
        }
        Ok(enqueued)
    }

    /// Botão de enviar anteriores (D-097): envia notas `ready` que ainda não estão em
    /// `synced_note_ids` (sem tombstone).
    #[allow(dead_code)]
    pub fn enqueue_older_notes(
        &mut self,
        notes: &[Note],
        v11: &mut SyncV11Store,
        device_id: &str,
        now_ms: i64,
    ) -> Result<usize, String> {
        let (enqueued, v11_dirty, self_dirty) =
            self.enqueue_older_notes_in_memory(notes, v11, device_id, now_ms)?;
        if v11_dirty {
            v11.persist()?;
        }
        if self_dirty {
            self.persist()?;
        }
        Ok(enqueued)
    }

    /// Exclusão de nota (§9.6):
    /// - Grava tombstone curto (`id`, `version`, `deleted_at`, retido >= 90d).
    /// - Remove partes/envelopes anteriores da nota na outbox.
    /// - Enfileira o tombstone apenas se a nota já estava em `synced_note_ids`.
    pub fn enqueue_note_delete(
        &mut self,
        note_id: &str,
        v11: &mut SyncV11Store,
        device_id: &str,
        now_ms: i64,
    ) -> Result<bool, String> {
        if self.state.tombstones.contains_key(note_id) {
            return Ok(false);
        }
        let was_synced = self.state.synced_note_ids.contains(note_id);
        let base_version = self.state.versions.get(note_id).copied().unwrap_or(0);
        let new_version = base_version.saturating_add(1);
        let tomb = NoteTombstone {
            id: note_id.to_string(),
            version: new_version,
            deleted_at: iso_utc(now_ms),
        };
        let removed = v11.remove_outbox_entity("note", note_id);
        self.state.versions.insert(note_id.to_string(), new_version);
        self.state.last_payload_hashes.remove(note_id);
        self.state
            .tombstones
            .insert(note_id.to_string(), tomb.clone());
        if was_synced {
            self.enqueue_tombstone_envelope_in_memory(&tomb, v11, device_id, now_ms)?;
            v11.persist()?;
        } else if removed {
            v11.persist()?;
        }
        self.persist()?;
        Ok(was_synced)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::notes::builder::{Line, Speaker, Todo};
    use crate::notes::Review;
    use crate::phone_link::relay_client::{
        Credentials, MailboxAckResponse, MailboxEnvelopeItem, MailboxListResponse,
        MailboxPostOutcome, MailboxStatsResponse, Target,
    };
    use crate::phone_link::relay_crypto::{base64url_encode, MailboxRole, PairingKey};
    use crate::sync_contract::{PartAssembler, PeerInfo, MAX_PART_BYTES};
    use crate::tasks::store::TaskStore;
    use crate::tasks::sync::{MailboxTransport, SyncStore};
    use crate::tasks::sync_v11::{run_sync_cycle_v11, SyncHandlerRegistry, SyncV11Config};
    use std::fs;
    use std::sync::Mutex;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "lumen-sync-notes-test-{name}-{}-{}",
            std::process::id(),
            new_uuid_v4()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn make_note(
        id: &str,
        title: &str,
        start_ms: u64,
        status: Status,
        review: Review,
        body: &str,
    ) -> Note {
        Note {
            id: id.to_string(),
            title: title.to_string(),
            title_edited: false,
            start: start_ms,
            end: Some(start_ms + 60_000),
            app: Some("Teams".to_string()),
            status,
            speakers: vec![Speaker {
                id: "spk-1".to_string(),
                name: "Pessoa A".to_string(),
                color: 0,
                is_me: true,
            }],
            lines: vec![Line {
                id: "line-1".to_string(),
                speaker: "spk-1".to_string(),
                start: 0.0,
                end: 1.5,
                text: body.to_string(),
            }],
            summary: Some("Resumo sintético".to_string()),
            key_points: vec!["Ponto 1".to_string()],
            todos: vec![Todo {
                id: "todo-1".to_string(),
                text: "Fazer algo".to_string(),
                owner: None,
                due: None,
                done: false,
                task_id: None,
            }],
            error: None,
            start_local: "2026-12-20 10:00".to_string(),
            comments: Vec::new(),
            comment_hash: None,
            review,
            origin: Some("meeting".to_string()),
            tags: Vec::new(),
            task_id: None,
            summary_edited: false,
            template_id: None,
            audio_notice: None,
            linked_note_ids: Vec::new(),
            deleted_at: None,
        }
    }

    fn test_creds() -> (Target, Credentials) {
        let target = Target::parse("wss://relay.example.test").unwrap();
        let creds = Credentials {
            room: base64url_encode(&[0x11u8; 16]),
            key: PairingKey::from_bytes([0x22u8; 32]),
            access: base64url_encode(&[0x33u8; 32]),
        };
        (target, creds)
    }

    #[derive(Default)]
    struct MockTransport {
        posted: Mutex<Vec<(String, Vec<u8>)>>,
    }

    impl MailboxTransport for MockTransport {
        fn post(
            &self,
            _target: &Target,
            _creds: &Credentials,
            _to: MailboxRole,
            msg_id: &str,
            sealed_body: &[u8],
        ) -> Result<MailboxPostOutcome, crate::phone_link::relay_client::MailboxHttpError> {
            self.posted
                .lock()
                .unwrap()
                .push((msg_id.to_string(), sealed_body.to_vec()));
            Ok(MailboxPostOutcome)
        }

        fn list(
            &self,
            _target: &Target,
            _creds: &Credentials,
            _for_role: MailboxRole,
            _after_seq: u64,
            _limit: u32,
        ) -> Result<MailboxListResponse, crate::phone_link::relay_client::MailboxHttpError>
        {
            Ok(MailboxListResponse {
                messages: Vec::<MailboxEnvelopeItem>::new(),
                pending_count: 0,
            })
        }

        fn ack(
            &self,
            _target: &Target,
            _creds: &Credentials,
            _for_role: MailboxRole,
            _upto_seq: u64,
        ) -> Result<MailboxAckResponse, crate::phone_link::relay_client::MailboxHttpError> {
            Ok(MailboxAckResponse)
        }

        fn stats(
            &self,
            _target: &Target,
            _creds: &Credentials,
        ) -> Result<MailboxStatsResponse, crate::phone_link::relay_client::MailboxHttpError>
        {
            Ok(MailboxStatsResponse {
                pending_phone: 0,
                revoked: false,
            })
        }
    }

    #[test]
    fn initial_window_30_days_archived_and_older_notes_button() {
        let dir = temp_dir("window");
        let now_ms = 1_766_000_000_000i64;
        let recent_start = (now_ms - 2 * 86_400 * 1000) as u64;
        let old_start = (now_ms - 31 * 86_400 * 1000) as u64;

        let recent = make_note(
            "note-recent",
            "Recente",
            recent_start,
            Status::Ready,
            Review::Kept,
            "oi",
        );
        let archived = make_note(
            "note-arch",
            "Arquivada",
            recent_start,
            Status::Ready,
            Review::Archived,
            "arq",
        );
        let old = make_note(
            "note-old",
            "Antiga",
            old_start,
            Status::Ready,
            Review::Kept,
            "velha",
        );
        let processing = make_note(
            "note-proc",
            "Processando",
            recent_start,
            Status::Processing,
            Review::None,
            "proc",
        );
        let failed = make_note(
            "note-fail",
            "Falhou",
            recent_start,
            Status::Failed,
            Review::None,
            "fail",
        );
        let notes = vec![
            recent.clone(),
            archived.clone(),
            old.clone(),
            processing,
            failed,
        ];

        let mut v11 = SyncV11Store::load_at(dir.clone());
        let mut ns = NoteSyncStore::load_at(dir.clone());
        let outcome = ns
            .queue_initial_sync(&notes, &mut v11, "dev-pc-01", now_ms)
            .unwrap();
        assert_eq!(outcome.enqueued_notes, 2);
        assert_eq!(outcome.enqueued_tombstones, 0);
        assert!(ns.is_synced("note-recent"));
        assert!(ns.is_synced("note-arch"));
        assert!(!ns.is_synced("note-old"));
        assert!(!ns.is_synced("note-proc"));
        assert!(!ns.is_synced("note-fail"));

        // Nota arquivada saiu, mas sem campo `review`.
        let arch_env = v11
            .outbox()
            .iter()
            .find(|e| e.envelope.entity_id == "note-arch")
            .unwrap();
        assert!(arch_env.envelope.payload.get("review").is_none());

        // Editar nota antiga fora da janela não a envia.
        let mut old_edited = old.clone();
        old_edited.title = "Antiga editada".to_string();
        assert!(!ns
            .enqueue_note_upsert(&old_edited, &mut v11, "dev-pc-01", now_ms + 1_000)
            .unwrap());
        assert!(!ns.is_synced("note-old"));

        // Editar nota não-ready nunca a envia.
        let proc_note = make_note(
            "note-proc-2",
            "Proc",
            recent_start,
            Status::Recording,
            Review::None,
            "p",
        );
        assert!(!ns
            .enqueue_note_upsert(&proc_note, &mut v11, "dev-pc-01", now_ms + 2_000)
            .unwrap());

        // Botão de enviar anteriores inclui a nota antiga.
        let sent_older = ns
            .enqueue_older_notes(&[old_edited], &mut v11, "dev-pc-01", now_ms + 3_000)
            .unwrap();
        assert_eq!(sent_older, 1);
        assert!(ns.is_synced("note-old"));
        assert!(v11
            .outbox()
            .iter()
            .any(|e| e.envelope.entity_id == "note-old"));

        // Persistência em `sync_notes_v11.json`.
        let reloaded = NoteSyncStore::load_at(dir.clone());
        assert!(reloaded.is_synced("note-recent"));
        assert!(reloaded.is_synced("note-arch"));
        assert!(reloaded.is_synced("note-old"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn large_note_chunks_coexist_in_outbox_and_require_peer_chunks_flag() {
        let dir = temp_dir("chunks");
        let now_ms = 1_766_000_000_000i64;
        let start_ms = (now_ms - 86_400 * 1000) as u64;
        let body = "a".repeat(MAX_PART_BYTES + 25_000);
        let note = make_note(
            "note-big",
            "Grande",
            start_ms,
            Status::Ready,
            Review::Kept,
            &body,
        );

        let mut v11 = SyncV11Store::load_at(dir.clone());
        let mut ns = NoteSyncStore::load_at(dir.clone());
        assert!(ns
            .enqueue_note_upsert(&note, &mut v11, "dev-pc-01", now_ms)
            .unwrap());

        let parts: Vec<_> = v11
            .outbox()
            .iter()
            .filter(|e| e.envelope.entity_id == "note-big")
            .collect();
        assert_eq!(parts.len(), 2);
        let mid = parts[0].envelope.mutation_id.clone();
        assert_eq!(parts[1].envelope.mutation_id, mid);
        assert_eq!(parts[0].envelope.chunk.as_ref().unwrap().index, 0);
        assert_eq!(parts[1].envelope.chunk.as_ref().unwrap().index, 1);

        // Reconstrói com PartAssembler.
        let mut asm = PartAssembler::new(&parts[1].envelope).unwrap();
        asm = asm.add(&parts[0].envelope).unwrap();
        let assembled = asm.finish().unwrap();
        assert_eq!(assembled.entity_id, "note-big");

        // Peer anuncia `note`, mas com `chunks: false`: NÃO envia.
        let (target, creds) = test_creds();
        let config = SyncV11Config::default()
            .with_enabled_type("note")
            .with_chunks_supported(true);
        let mut registry = SyncHandlerRegistry::new();
        registry.register(NoteSyncHandler);

        let transport_no_chunks = MockTransport::default();
        v11.ensure_room(&creds.room, "dev-pc-01", &config, now_ms)
            .unwrap();
        v11.receive_peer_info(PeerInfo {
            id: "dev-phone-01".to_string(),
            app: "segundamente".to_string(),
            app_version: "1.0.0".to_string(),
            entity_types: vec!["task".to_string(), "note".to_string()],
            chunks: false,
            initial_sync_done: None,
            version: 1,
            deleted_at: None,
            extra: Map::new(),
        });
        v11.persist().unwrap();

        let mut ts_no_chunks = TaskStore::load_at(dir.clone());
        let mut sync_no_chunks = SyncStore::load_at(dir.clone());
        let _ = run_sync_cycle_v11(
            &target,
            &creds,
            &transport_no_chunks,
            &config,
            &registry,
            now_ms,
            |op| op(&mut ts_no_chunks, &mut sync_no_chunks, &mut v11),
        )
        .unwrap();
        // Só o peer_info local deve ter saído; as partes da nota ficaram na outbox.
        let posted_no_chunks: Vec<String> = transport_no_chunks
            .posted
            .lock()
            .unwrap()
            .iter()
            .map(|(id, _)| id.clone())
            .collect();
        assert!(!posted_no_chunks
            .iter()
            .any(|id| id.contains("_c0") || id.contains("_c1")));

        // Peer atualiza anúncio com `chunks: true`: envia todas as partes com `_c0`, `_c1`.
        let transport_chunks = MockTransport::default();
        let mut v11_upd = SyncV11Store::load_at(dir.clone());
        v11_upd.receive_peer_info(PeerInfo {
            id: "dev-phone-01".to_string(),
            app: "segundamente".to_string(),
            app_version: "1.0.0".to_string(),
            entity_types: vec!["task".to_string(), "note".to_string()],
            chunks: true,
            initial_sync_done: None,
            version: 2,
            deleted_at: None,
            extra: Map::new(),
        });
        v11_upd.persist().unwrap();

        let mut ts_chunks = TaskStore::load_at(dir.clone());
        let mut sync_chunks = SyncStore::load_at(dir.clone());
        let outcome = run_sync_cycle_v11(
            &target,
            &creds,
            &transport_chunks,
            &config,
            &registry,
            now_ms + 1_000,
            |op| op(&mut ts_chunks, &mut sync_chunks, &mut v11_upd),
        )
        .unwrap();
        assert_eq!(outcome.v11_sent, 2);
        let posted_ids: Vec<String> = transport_chunks
            .posted
            .lock()
            .unwrap()
            .iter()
            .map(|(id, _)| id.clone())
            .collect();
        assert_eq!(posted_ids, vec![format!("{mid}_c0"), format!("{mid}_c1")]);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn note_over_64_parts_is_blocked_and_records_safe_error() {
        let dir = temp_dir("too-large");
        let now_ms = 1_766_000_000_000i64;
        let start_ms = (now_ms - 86_400 * 1000) as u64;
        let secret_marker = "CONTEUDO_CONFIDENCIAL_NAO_VAZAR";
        let body = format!("{secret_marker}{}", "x".repeat(65 * MAX_PART_BYTES));
        let note = make_note(
            "note-huge",
            "Titulo secreto",
            start_ms,
            Status::Ready,
            Review::Kept,
            &body,
        );

        let mut v11 = SyncV11Store::load_at(dir.clone());
        let mut ns = NoteSyncStore::load_at(dir.clone());
        assert!(!ns
            .enqueue_note_upsert(&note, &mut v11, "dev-pc-01", now_ms)
            .unwrap());
        assert!(v11.outbox().is_empty());
        assert!(!ns.is_synced("note-huge"));
        let err = ns.last_error().expect("erro esperado");
        assert!(err.contains("64 partes"));
        assert!(!err.contains(secret_marker));
        assert!(!err.contains("Titulo secreto"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn tombstone_clears_pending_chunks_and_queues_short_delete_for_synced_note() {
        let dir = temp_dir("tombstone");
        let now_ms = 1_766_000_000_000i64;
        let start_ms = (now_ms - 86_400 * 1000) as u64;
        let body = "b".repeat(MAX_PART_BYTES + 25_000);
        let note = make_note(
            "note-del",
            "Apagar",
            start_ms,
            Status::Ready,
            Review::Kept,
            &body,
        );

        let mut v11 = SyncV11Store::load_at(dir.clone());
        let mut ns = NoteSyncStore::load_at(dir.clone());
        assert!(ns
            .enqueue_note_upsert(&note, &mut v11, "dev-pc-01", now_ms)
            .unwrap());
        assert_eq!(v11.outbox().len(), 2);

        // Excluir remove as 2 partes pendentes e enfileira tombstone curto.
        assert!(ns
            .enqueue_note_delete("note-del", &mut v11, "dev-pc-01", now_ms + 5_000)
            .unwrap());
        assert_eq!(v11.outbox().len(), 1);
        let env = v11.outbox()[0].envelope.clone();
        assert_eq!(env.entity_type, "note");
        assert_eq!(env.entity_id, "note-del");
        assert!(env.chunk.is_none());
        assert_eq!(env.new_version, 2);
        assert!(env
            .payload
            .get("deleted_at")
            .and_then(|v| v.as_str())
            .is_some());
        assert!(env.payload.get("title").is_none());
        assert!(env.payload.get("lines").is_none());
        assert!(ns.is_deleted("note-del"));

        // Nota nunca sincronizada: grava tombstone local, mas não envia nada.
        assert!(!ns
            .enqueue_note_delete("note-never", &mut v11, "dev-pc-01", now_ms + 6_000)
            .unwrap());
        assert!(ns.is_deleted("note-never"));
        assert_eq!(v11.outbox().len(), 1);

        // Receptor de `note` no Lumen ignora sem erro nem alteração.
        let handler = NoteSyncHandler;
        let mut task_store = crate::tasks::store::TaskStore::load_at(dir.clone());
        assert_eq!(handler.entity_type(), "note");
        assert!(!handler.apply(&env, 1, now_ms, &mut task_store).unwrap());

        let _ = fs::remove_dir_all(&dir);
    }

    /// Simula o receptor do celular (`note_sync_handler.dart` / `CONTRATO-SYNC.md`):
    /// uma vez recebida a marca de exclusão (`deleted_at`), qualquer upsert futuro daquela
    /// nota é ignorado de forma definitiva, seja qual for a versão.
    #[derive(Default)]
    struct StrictPhoneNoteReceiver {
        notes: BTreeMap<String, (u32, String)>,
        tombstones: BTreeSet<String>,
    }

    impl StrictPhoneNoteReceiver {
        fn deliver_outbox(&mut self, v11: &mut SyncV11Store) -> usize {
            let envelopes: Vec<SyncEnvelopeV11> = v11
                .outbox()
                .iter()
                .filter(|item| item.envelope.entity_type == "note")
                .map(|item| item.envelope.clone())
                .collect();
            let mut applied = 0usize;
            for env in envelopes {
                v11.remove_outbox_entity("note", &env.entity_id);
                if self.apply(&env) {
                    applied += 1;
                }
            }
            applied
        }

        fn apply(&mut self, env: &SyncEnvelopeV11) -> bool {
            if self.tombstones.contains(&env.entity_id) {
                return false;
            }
            if env
                .payload
                .get("deleted_at")
                .and_then(|v| v.as_str())
                .is_some()
            {
                self.notes.remove(&env.entity_id);
                self.tombstones.insert(env.entity_id.clone());
                return true;
            }
            let current_version = self.notes.get(&env.entity_id).map(|(v, _)| *v).unwrap_or(0);
            if env.new_version <= current_version {
                return false;
            }
            let title = env
                .payload
                .get("title")
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .to_string();
            self.notes
                .insert(env.entity_id.clone(), (env.new_version, title));
            true
        }
    }

    #[test]
    fn trash_and_restore_keep_receiver_accepting_note_until_permanent_delete() {
        let dir = temp_dir("trash-restore-receiver");
        let now_ms = 1_766_000_000_000i64;
        let start_ms = (now_ms - 86_400 * 1000) as u64;
        let note = make_note(
            "note-trash-flow",
            "Nota sincronizada",
            start_ms,
            Status::Ready,
            Review::Kept,
            "conteúdo inicial",
        );

        let mut v11 = SyncV11Store::load_at(dir.clone());
        let mut ns = NoteSyncStore::load_at(dir.clone());
        let mut phone = StrictPhoneNoteReceiver::default();

        // 1) Envio inicial da nota e entrega ao receptor (version 1).
        assert!(ns
            .enqueue_note_upsert(&note, &mut v11, "dev-pc-01", now_ms)
            .unwrap());
        assert_eq!(phone.deliver_outbox(&mut v11), 1);
        assert_eq!(
            phone.notes.get("note-trash-flow"),
            Some(&(1, "Nota sincronizada".to_string()))
        );
        assert!(!phone.tombstones.contains("note-trash-flow"));

        // 2) Mover para a Lixeira (`notes_delete`) não enfileira tombstone.
        assert!(!ns.is_deleted("note-trash-flow"));
        assert!(v11.outbox().is_empty());
        assert_eq!(phone.deliver_outbox(&mut v11), 0);
        assert!(!phone.tombstones.contains("note-trash-flow"));

        // 3) Restaurar (`notes_restore` chama `enqueue_note_upsert`) e editar em seguida:
        //    o receptor continua aceitando a nota e suas edições futuras.
        assert!(!ns
            .enqueue_note_upsert(&note, &mut v11, "dev-pc-01", now_ms + 1_000)
            .unwrap());
        let mut edited = note.clone();
        edited.title = "Nota restaurada e editada".into();
        assert!(ns
            .enqueue_note_upsert(&edited, &mut v11, "dev-pc-01", now_ms + 2_000)
            .unwrap());
        assert_eq!(phone.deliver_outbox(&mut v11), 1);
        assert_eq!(
            phone.notes.get("note-trash-flow"),
            Some(&(2, "Nota restaurada e editada".to_string()))
        );

        // 4) Saída definitiva da Lixeira (purga, esvaziar ou expiração de 30 dias)
        //    enfileira o tombstone definitivo e o receptor remove a nota.
        assert!(ns
            .enqueue_note_delete("note-trash-flow", &mut v11, "dev-pc-01", now_ms + 3_000)
            .unwrap());
        assert!(ns.is_deleted("note-trash-flow"));
        assert_eq!(phone.deliver_outbox(&mut v11), 1);
        assert!(!phone.notes.contains_key("note-trash-flow"));
        assert!(phone.tombstones.contains("note-trash-flow"));

        // 5) Confirma a regra do contrato: após tombstone entregue, o receptor ignora upserts.
        let late_upsert = SyncEnvelopeV11 {
            contract_version: 1,
            mutation_id: new_uuid_v4(),
            device_id: "dev-pc-01".into(),
            origin_role: OriginRole::Pc,
            entity_type: "note".into(),
            entity_id: "note-trash-flow".into(),
            base_version: 3,
            new_version: 4,
            updated_at: iso_utc(now_ms + 4_000),
            payload: serde_json::json!({ "title": "Não deve reviver" }),
            chunk: None,
        };
        assert!(!phone.apply(&late_upsert));
        assert!(!phone.notes.contains_key("note-trash-flow"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn batched_note_sync_matches_per_item_state_and_persists_once_per_store() {
        let dir_batch = temp_dir("batch-parity");
        let dir_single = temp_dir("single-parity");
        let now_ms = 1_766_000_000_000i64;
        let recent_ms = (now_ms - 2 * 86_400 * 1000) as u64;
        let old_ms = (now_ms - 60 * 86_400 * 1000) as u64;

        let mut notes: Vec<Note> = (0..50)
            .map(|i| {
                make_note(
                    &format!("note-b-{i:02}"),
                    &format!("Nota {i}"),
                    recent_ms + i as u64 * 1_000,
                    Status::Ready,
                    Review::Kept,
                    &format!("Conteudo sintetico da nota {i}"),
                )
            })
            .collect();
        // Inclui uma nota gigante (> 64 partes) para garantir persistência de `last_error` no lote.
        let huge_body = "x".repeat(MAX_PART_BYTES * 66);
        notes.push(make_note(
            "note-b-huge",
            "Grande demais",
            recent_ms,
            Status::Ready,
            Review::Kept,
            &huge_body,
        ));

        let mut v11_batch = SyncV11Store::load_at(dir_batch.clone());
        let mut ns_batch = NoteSyncStore::load_at(dir_batch.clone());
        let (outcome, stats) = super::super::sync_store_common::measure_persists(|| {
            ns_batch
                .queue_initial_sync(&notes, &mut v11_batch, "dev-pc-01", now_ms)
                .unwrap()
        });
        assert_eq!(outcome.enqueued_notes, 50);
        assert_eq!(outcome.skipped_too_large, 1);
        assert_eq!(
            stats.writes_for(super::super::sync_v11::V11_SYNC_FILENAME),
            1
        );
        assert_eq!(stats.writes_for(NOTES_SYNC_FILENAME), 1);
        assert_eq!(stats.total_writes, 2);

        // Compara com enfileiramento item a item.
        let mut v11_single = SyncV11Store::load_at(dir_single.clone());
        let mut ns_single = NoteSyncStore::load_at(dir_single.clone());
        for note in &notes {
            let _ = ns_single
                .enqueue_note_upsert(note, &mut v11_single, "dev-pc-01", now_ms)
                .unwrap();
        }

        let reloaded_batch = NoteSyncStore::load_at(dir_batch.clone());
        let reloaded_single = NoteSyncStore::load_at(dir_single.clone());
        assert_eq!(
            reloaded_batch.state.versions,
            reloaded_single.state.versions
        );
        assert_eq!(
            reloaded_batch.state.synced_note_ids,
            reloaded_single.state.synced_note_ids
        );
        assert_eq!(
            reloaded_batch.state.last_payload_hashes,
            reloaded_single.state.last_payload_hashes
        );
        assert_eq!(reloaded_batch.last_error(), Some(ERROR_NOTE_TOO_LARGE));
        assert_eq!(reloaded_batch.last_error(), reloaded_single.last_error());

        let v11_reloaded_batch = SyncV11Store::load_at(dir_batch.clone());
        let v11_reloaded_single = SyncV11Store::load_at(dir_single.clone());
        assert_eq!(v11_reloaded_batch.outbox().len(), 50);
        assert_eq!(
            v11_reloaded_batch.outbox().len(),
            v11_reloaded_single.outbox().len()
        );

        // Testa também `enqueue_older_notes` em lote: no máximo 2 gravações (v11 + notes).
        let older_notes: Vec<Note> = (0..20)
            .map(|i| {
                make_note(
                    &format!("note-old-{i:02}"),
                    &format!("Antiga {i}"),
                    old_ms + i as u64 * 1_000,
                    Status::Ready,
                    Review::Kept,
                    &format!("Conteudo antigo {i}"),
                )
            })
            .collect();
        let (older_count, older_stats) = super::super::sync_store_common::measure_persists(|| {
            ns_batch
                .enqueue_older_notes(&older_notes, &mut v11_batch, "dev-pc-01", now_ms + 1_000)
                .unwrap()
        });
        assert_eq!(older_count, 20);
        assert_eq!(older_stats.total_writes, 2);

        let _ = fs::remove_dir_all(&dir_batch);
        let _ = fs::remove_dir_all(&dir_single);
    }

    #[test]
    fn crash_between_v11_persist_and_note_store_persist_recovers_idempotently() {
        let dir = temp_dir("crash-between-stores");
        let now_ms = 1_766_000_000_000i64;
        let recent_ms = (now_ms - 86_400 * 1000) as u64;
        let notes: Vec<Note> = (0..10)
            .map(|i| {
                make_note(
                    &format!("note-crash-{i:02}"),
                    &format!("Nota crash {i}"),
                    recent_ms + i as u64 * 1_000,
                    Status::Ready,
                    Review::Kept,
                    &format!("Corpo {i}"),
                )
            })
            .collect();

        // Simula queda exatamente após `v11.persist()` e antes de `note_store.persist()`.
        {
            let mut v11 = SyncV11Store::load_at(dir.clone());
            let mut ns = NoteSyncStore::load_at(dir.clone());
            let (outcome, v11_dirty, _notes_dirty) = ns
                .queue_initial_sync_in_memory(&notes, &mut v11, "dev-pc-01", now_ms)
                .unwrap();
            assert_eq!(outcome.enqueued_notes, 10);
            assert!(v11_dirty);
            v11.persist().unwrap();
            // Intencionalmente NÃO chama `ns.persist()`.
        }

        // Reinício após queda: `v11` tem os 10 envelopes; `ns` ainda não tem `synced_note_ids`.
        let mut v11_reloaded = SyncV11Store::load_at(dir.clone());
        let mut ns_reloaded = NoteSyncStore::load_at(dir.clone());
        assert_eq!(v11_reloaded.outbox().len(), 10);
        assert!(!ns_reloaded.is_synced("note-crash-00"));

        // Novo ciclo reenfileira idempotentemente (substituindo por `(entity_type, entity_id)`),
        // sem duplicar entradas na outbox.
        let outcome2 = ns_reloaded
            .queue_initial_sync(&notes, &mut v11_reloaded, "dev-pc-01", now_ms + 1_000)
            .unwrap();
        assert_eq!(outcome2.enqueued_notes, 10);
        assert_eq!(v11_reloaded.outbox().len(), 10);
        for i in 0..10 {
            assert!(ns_reloaded.is_synced(&format!("note-crash-{i:02}")));
        }

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn enqueue_imported_notes_includes_historical_dates_and_deduplicates_batch() {
        let dir = temp_dir("imported-batch");
        let now_ms = 1_766_000_000_000i64;
        let recent_start = (now_ms - 2 * 86_400 * 1000) as u64;
        let historical_start = (now_ms - 120 * 86_400 * 1000) as u64;

        let mut recent = make_note(
            "imp-recent",
            "Import recente",
            recent_start,
            Status::Ready,
            Review::Pending,
            "corpo recente",
        );
        recent.origin = Some("import".to_string());

        let mut historical = make_note(
            "imp-historical",
            "Import histórico",
            historical_start,
            Status::Ready,
            Review::Pending,
            "corpo histórico",
        );
        historical.origin = Some("import".to_string());

        let processing = make_note(
            "imp-proc",
            "Ainda processando",
            recent_start,
            Status::Processing,
            Review::None,
            "proc",
        );

        let mut v11 = SyncV11Store::load_at(dir.clone());
        let mut ns = NoteSyncStore::load_at(dir.clone());

        // Lote inclui nota recente, nota histórica (> 30d), duplicata da histórica e nota não-ready.
        let count = ns
            .enqueue_imported_notes(
                &[
                    recent.clone(),
                    historical.clone(),
                    historical.clone(),
                    processing,
                ],
                &mut v11,
                "dev-pc-01",
                now_ms,
            )
            .unwrap();
        assert_eq!(count, 2);
        assert!(ns.is_synced("imp-recent"));
        assert!(ns.is_synced("imp-historical"));
        assert!(!ns.is_synced("imp-proc"));
        assert_eq!(v11.outbox().len(), 2);

        // Repetir o mesmo lote deduplica por hash e não gera novas entradas na outbox.
        let repeat = ns
            .enqueue_imported_notes(&[recent, historical.clone()], &mut v11, "dev-pc-01", now_ms)
            .unwrap();
        assert_eq!(repeat, 0);
        assert_eq!(v11.outbox().len(), 2);

        // Persistência única em disco sobrevive a recarga de ambos os stores.
        let reloaded_ns = NoteSyncStore::load_at(dir.clone());
        let reloaded_v11 = SyncV11Store::load_at(dir.clone());
        assert!(reloaded_ns.is_synced("imp-recent"));
        assert!(reloaded_ns.is_synced("imp-historical"));
        assert_eq!(reloaded_v11.outbox().len(), 2);

        // Regra dos 30 dias continua valendo para notas antigas pré-existentes via upsert.
        let pre_existing_old = make_note(
            "old-non-import",
            "Antiga local",
            historical_start,
            Status::Ready,
            Review::Kept,
            "antiga",
        );
        assert!(!ns
            .enqueue_note_upsert(&pre_existing_old, &mut v11, "dev-pc-01", now_ms + 1_000)
            .unwrap());
        assert!(!ns.is_synced("old-non-import"));

        // Edição posterior de nota histórica importada já sincronizada continua saindo normalmente.
        let mut historical_edited = historical;
        historical_edited.title = "Import histórico editado".to_string();
        assert!(ns
            .enqueue_note_upsert(&historical_edited, &mut v11, "dev-pc-01", now_ms + 2_000)
            .unwrap());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn enqueue_imported_notes_records_oversized_error_without_blocking_smaller_notes() {
        let dir = temp_dir("imported-oversized");
        let now_ms = 1_766_000_000_000i64;
        let historical_start = (now_ms - 90 * 86_400 * 1000) as u64;
        let secret_marker = "SEGREDO_IMPORT_NAO_VAZAR";

        let small_before = make_note(
            "imp-small-1",
            "Pequena 1",
            historical_start,
            Status::Ready,
            Review::Pending,
            "conteúdo curto 1",
        );
        let huge = make_note(
            "imp-huge",
            "notas-importadas/arquivo-secreto.md",
            historical_start,
            Status::Ready,
            Review::Pending,
            &format!("{secret_marker}{}", "z".repeat(65 * MAX_PART_BYTES)),
        );
        let small_after = make_note(
            "imp-small-2",
            "Pequena 2",
            historical_start,
            Status::Ready,
            Review::Pending,
            "conteúdo curto 2",
        );

        let mut v11 = SyncV11Store::load_at(dir.clone());
        let mut ns = NoteSyncStore::load_at(dir.clone());
        let count = ns
            .enqueue_imported_notes(
                &[small_before, huge, small_after],
                &mut v11,
                "dev-pc-01",
                now_ms,
            )
            .unwrap();
        assert_eq!(count, 2);
        assert!(ns.is_synced("imp-small-1"));
        assert!(!ns.is_synced("imp-huge"));
        assert!(ns.is_synced("imp-small-2"));
        assert_eq!(v11.outbox().len(), 2);

        let err = ns.last_error().expect("erro esperado para nota gigante");
        assert!(err.contains("64 partes"));
        assert!(!err.contains(secret_marker));
        assert!(!err.contains("arquivo-secreto.md"));

        let reloaded_ns = NoteSyncStore::load_at(dir.clone());
        assert_eq!(reloaded_ns.last_error(), Some(ERROR_NOTE_TOO_LARGE));
        assert!(reloaded_ns.is_synced("imp-small-1"));
        assert!(reloaded_ns.is_synced("imp-small-2"));

        let _ = fs::remove_dir_all(&dir);
    }
}
