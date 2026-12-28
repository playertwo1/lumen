//! Sincronização de notas v1.1 (F12-06e; `CONTRATO-SYNC.md`, §9.2, §9.3 e §9.6).
//!
//! O Lumen é a fonte única das notas; o celular apenas lê e comenta.
//! O estado de sync fica em `sync_notes_v11.json` no diretório de sync, sem alterar `note.json`.
//! Erros registrados em `last_error` nunca incluem conteúdo da nota.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use serde_json::Map;

use super::store::write_atomic;
use super::sync::{new_uuid_v4, room_tag};
use super::sync_v11::{EntityHandler, SyncV11Store};
use crate::notes::{Note, Status};
use crate::sync_contract::{
    outgoing_envelopes, ContractError, OriginRole, SyncEnvelopeV11, SyncNote, Tombstone,
};
use crate::whatsapp::gateway::{iso_utc, rfc3339_ms};

pub const NOTES_SYNC_SCHEMA_VERSION: u32 = 1;
pub const NOTES_SYNC_FILENAME: &str = "sync_notes_v11.json";
/// §9.6: janela inicial de 30 dias a partir de `start`.
pub const INITIAL_WINDOW_MS: i64 = 30 * 86_400 * 1000;
/// §9.3: marcas de exclusão ficam no mínimo 90 dias.
pub const TOMBSTONE_RETENTION_MS: i64 = 90 * 86_400 * 1000;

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

pub struct NoteSyncStore {
    sync_dir: PathBuf,
    state: NotesSyncFileState,
}

impl NoteSyncStore {
    pub fn load_at(sync_dir: PathBuf) -> Self {
        let _ = fs::create_dir_all(&sync_dir);
        let path = sync_dir.join(NOTES_SYNC_FILENAME);
        let mut state = fs::read(&path)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<NotesSyncFileState>(&bytes).ok())
            .unwrap_or_default();
        if state.schema_version == 0 {
            state.schema_version = NOTES_SYNC_SCHEMA_VERSION;
        }
        Self { sync_dir, state }
    }

    pub fn persist(&self) -> Result<(), String> {
        let bytes = serde_json::to_vec_pretty(&self.state).map_err(|e| e.to_string())?;
        write_atomic(&self.sync_dir.join(NOTES_SYNC_FILENAME), &bytes)
    }

    /// Detecta novo pareamento (§9.3): esquece versões e `synced_note_ids` anteriores,
    /// preservando tombstones (>= 90 dias).
    pub fn ensure_room(&mut self, room: &str) -> Result<bool, String> {
        let tag = room_tag(room);
        if self.state.paired_room.as_deref() == Some(tag.as_str()) {
            return Ok(false);
        }
        self.state.paired_room = Some(tag);
        self.state.versions.clear();
        self.state.synced_note_ids.clear();
        self.state.last_payload_hashes.clear();
        self.state.last_error = None;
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
        let before = self.state.tombstones.len();
        self.state.tombstones.retain(|_, tomb| {
            rfc3339_ms(Some(&tomb.deleted_at))
                .map(|ms| now_ms.saturating_sub(ms) <= TOMBSTONE_RETENTION_MS)
                .unwrap_or(true)
        });
        before - self.state.tombstones.len()
    }

    fn enqueue_note_inner(
        &mut self,
        note: &Note,
        v11: &mut SyncV11Store,
        device_id: &str,
        now_ms: i64,
    ) -> Result<bool, String> {
        let payload_hash = match note_payload_hash(note) {
            Ok(h) => h,
            Err(err) => {
                self.state.last_error = Some(err.to_string());
                self.persist()?;
                return Ok(false);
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
            return Ok(false);
        }
        let base_version = self.state.versions.get(&note.id).copied().unwrap_or(0);
        let new_version = base_version.saturating_add(1);
        let wire = match SyncNote::from_local(note, new_version) {
            Ok(w) => w,
            Err(err) => {
                self.state.last_error = Some(err.to_string());
                self.persist()?;
                return Ok(false);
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
                self.persist()?;
                return Ok(false);
            }
            Err(err) => {
                self.state.last_error = Some(err.to_string());
                self.persist()?;
                return Ok(false);
            }
        };
        v11.enqueue_entity_envelopes(envelopes, now_ms)?;
        self.state.versions.insert(note.id.clone(), new_version);
        self.state.synced_note_ids.insert(note.id.clone());
        self.state
            .last_payload_hashes
            .insert(note.id.clone(), payload_hash);
        self.persist()?;
        Ok(true)
    }

    fn enqueue_tombstone_envelope(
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
        v11.enqueue_entity_envelopes(vec![envelope], now_ms)
    }

    /// Envio inicial (§9.6 / D-097):
    /// - Envia notas `ready` (incluindo arquivadas) com `start` nos últimos 30 dias
    ///   (ou já em `synced_note_ids`).
    /// - Envia tombstones guardados.
    pub fn queue_initial_sync(
        &mut self,
        notes: &[Note],
        v11: &mut SyncV11Store,
        device_id: &str,
        now_ms: i64,
    ) -> Result<NoteSyncQueueOutcome, String> {
        self.prune_old_tombstones(now_ms);
        let mut outcome = NoteSyncQueueOutcome::default();
        for note in notes {
            if note.status != Status::Ready || self.is_deleted(&note.id) {
                continue;
            }
            if !is_within_initial_window(note.start, now_ms) && !self.is_synced(&note.id) {
                continue;
            }
            let prev_error = self.state.last_error.clone();
            if self.enqueue_note_inner(note, v11, device_id, now_ms)? {
                outcome.enqueued_notes += 1;
            } else if self.state.last_error.as_deref() == Some(ERROR_NOTE_TOO_LARGE)
                && self.state.last_error != prev_error
            {
                outcome.skipped_too_large += 1;
            }
        }
        let tombs: Vec<NoteTombstone> = self.state.tombstones.values().cloned().collect();
        for tomb in &tombs {
            self.enqueue_tombstone_envelope(tomb, v11, device_id, now_ms)?;
            outcome.enqueued_tombstones += 1;
        }
        self.persist()?;
        Ok(outcome)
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
        self.enqueue_note_inner(note, v11, device_id, now_ms)
    }

    /// Botão de enviar anteriores (D-097): envia notas `ready` que ainda não estão em
    /// `synced_note_ids` (sem tombstone).
    pub fn enqueue_older_notes(
        &mut self,
        notes: &[Note],
        v11: &mut SyncV11Store,
        device_id: &str,
        now_ms: i64,
    ) -> Result<usize, String> {
        let mut enqueued = 0usize;
        for note in notes {
            if note.status != Status::Ready || self.is_deleted(&note.id) || self.is_synced(&note.id)
            {
                continue;
            }
            if self.enqueue_note_inner(note, v11, device_id, now_ms)? {
                enqueued += 1;
            }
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
            self.enqueue_tombstone_envelope(&tomb, v11, device_id, now_ms)?;
        } else if removed {
            v11.persist()?;
        }
        self.persist()?;
        Ok(was_synced)
    }

    /// Remove a marca de exclusão (tombstone) de uma nota restaurada da Lixeira,
    /// cancelando também eventual tombstone pendente na outbox.
    pub fn clear_tombstone(
        &mut self,
        note_id: &str,
        v11: &mut SyncV11Store,
    ) -> Result<bool, String> {
        let had_tombstone = self.state.tombstones.remove(note_id).is_some();
        let removed_outbox = v11.remove_outbox_entity("note", note_id);
        if removed_outbox {
            v11.persist()?;
        }
        if had_tombstone {
            self.persist()?;
        }
        Ok(had_tombstone || removed_outbox)
    }

    /// Restauração de nota da Lixeira:
    /// - Remove o tombstone local (e eventual tombstone pendente na outbox).
    /// - Reenfileira a nota com `version` maior que a do tombstone se ela estiver `Ready`
    ///   e elegível para sync (já sincronizada anteriormente ou dentro da janela de 30 dias).
    pub fn enqueue_note_restore(
        &mut self,
        note: &Note,
        v11: &mut SyncV11Store,
        device_id: &str,
        now_ms: i64,
    ) -> Result<bool, String> {
        self.clear_tombstone(&note.id, v11)?;
        self.enqueue_note_upsert(note, v11, device_id, now_ms)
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

        let _ = run_sync_cycle_v11(
            &target,
            &creds,
            &transport_no_chunks,
            &config,
            &registry,
            now_ms,
            |op| {
                let mut ts = TaskStore::load_at(dir.clone());
                let mut sync = SyncStore::load_at(dir.clone());
                let mut v11_local = SyncV11Store::load_at(dir.clone());
                op(&mut ts, &mut sync, &mut v11_local)
            },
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

        let outcome = run_sync_cycle_v11(
            &target,
            &creds,
            &transport_chunks,
            &config,
            &registry,
            now_ms + 1_000,
            |op| {
                let mut ts = TaskStore::load_at(dir.clone());
                let mut sync = SyncStore::load_at(dir.clone());
                let mut v11_local = SyncV11Store::load_at(dir.clone());
                op(&mut ts, &mut sync, &mut v11_local)
            },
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

    #[test]
    fn restore_clears_tombstone_and_reenqueues_note_with_higher_version() {
        let dir = temp_dir("restore-sync");
        let now_ms = 1_766_000_000_000i64;
        let start_ms = (now_ms - 86_400 * 1000) as u64;
        let note = make_note(
            "note-restore",
            "Nota restaurada",
            start_ms,
            Status::Ready,
            Review::Kept,
            "conteúdo preservado",
        );

        let mut v11 = SyncV11Store::load_at(dir.clone());
        let mut ns = NoteSyncStore::load_at(dir.clone());

        // 1) Envio inicial: version 1.
        assert!(ns
            .enqueue_note_upsert(&note, &mut v11, "dev-pc-01", now_ms)
            .unwrap());
        assert_eq!(v11.outbox().len(), 1);
        assert_eq!(v11.outbox()[0].envelope.new_version, 1);

        // 2) Excluir para a Lixeira grava tombstone version 2.
        assert!(ns
            .enqueue_note_delete("note-restore", &mut v11, "dev-pc-01", now_ms + 1_000)
            .unwrap());
        assert!(ns.is_deleted("note-restore"));
        assert_eq!(v11.outbox().len(), 1);
        assert_eq!(v11.outbox()[0].envelope.new_version, 2);
        assert!(v11.outbox()[0]
            .envelope
            .payload
            .get("deleted_at")
            .and_then(|v| v.as_str())
            .is_some());

        // 3) Restaurar remove o tombstone e reenfileira a nota com version 3 (deleted_at: null).
        assert!(ns
            .enqueue_note_restore(&note, &mut v11, "dev-pc-01", now_ms + 2_000)
            .unwrap());
        assert!(!ns.is_deleted("note-restore"));
        assert_eq!(v11.outbox().len(), 1);
        let restored_env = &v11.outbox()[0].envelope;
        assert_eq!(restored_env.entity_type, "note");
        assert_eq!(restored_env.entity_id, "note-restore");
        assert_eq!(restored_env.base_version, 2);
        assert_eq!(restored_env.new_version, 3);
        assert!(restored_env.payload["deleted_at"].is_null());
        assert_eq!(restored_env.payload["title"], "Nota restaurada");

        // 4) Edição posterior volta a sincronizar normalmente (version 4).
        let mut edited = note.clone();
        edited.title = "Nota restaurada e editada".into();
        assert!(ns
            .enqueue_note_upsert(&edited, &mut v11, "dev-pc-01", now_ms + 3_000)
            .unwrap());
        assert_eq!(v11.outbox().len(), 1);
        assert_eq!(v11.outbox()[0].envelope.new_version, 4);
        assert_eq!(
            v11.outbox()[0].envelope.payload["title"],
            "Nota restaurada e editada"
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn restore_after_sent_tombstone_and_clear_tombstone_when_unpaired() {
        let dir = temp_dir("restore-sent-and-unpaired");
        let now_ms = 1_766_000_000_000i64;
        let old_start_ms = (now_ms - (INITIAL_WINDOW_MS + 5 * 86_400 * 1000)) as u64;
        let old_note = make_note(
            "note-old-synced",
            "Antiga sincronizada",
            old_start_ms,
            Status::Ready,
            Review::Kept,
            "corpo",
        );

        let mut v11 = SyncV11Store::load_at(dir.clone());
        let mut ns = NoteSyncStore::load_at(dir.clone());

        // Nota antiga enviada via enqueue_older_notes (version 1) e depois apagada (version 2).
        assert_eq!(
            ns.enqueue_older_notes(
                std::slice::from_ref(&old_note),
                &mut v11,
                "dev-pc-01",
                now_ms
            )
            .unwrap(),
            1
        );
        assert!(ns
            .enqueue_note_delete("note-old-synced", &mut v11, "dev-pc-01", now_ms + 1_000)
            .unwrap());
        // Simula que o tombstone já foi enviado e removido da outbox.
        assert!(v11.remove_outbox_entity("note", "note-old-synced"));
        assert!(v11.outbox().is_empty());

        // Restaurar deve reenfileirar mesmo sendo > 30 dias (pois já estava em synced_note_ids).
        assert!(ns
            .enqueue_note_restore(&old_note, &mut v11, "dev-pc-01", now_ms + 2_000)
            .unwrap());
        assert!(!ns.is_deleted("note-old-synced"));
        assert_eq!(v11.outbox().len(), 1);
        assert_eq!(v11.outbox()[0].envelope.base_version, 2);
        assert_eq!(v11.outbox()[0].envelope.new_version, 3);
        assert!(v11.outbox()[0].envelope.payload["deleted_at"].is_null());

        // Nota apagada sem estar sincronizada (ex.: antes do pareamento): clear_tombstone limpa a marca.
        assert!(!ns
            .enqueue_note_delete("note-unpaired", &mut v11, "dev-pc-01", now_ms + 3_000)
            .unwrap());
        assert!(ns.is_deleted("note-unpaired"));
        assert!(ns.clear_tombstone("note-unpaired", &mut v11).unwrap());
        assert!(!ns.is_deleted("note-unpaired"));

        let _ = fs::remove_dir_all(&dir);
    }
}
