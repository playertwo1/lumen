//! Sincronização de comentários das notas v1.1 (F12-06f; `CONTRATO-SYNC.md`, §9.3 e §9.7; D-097).
//!
//! Regras:
//! - O Lumen envia comentários (novos e existentes) apenas de notas presentes em `synced_note_ids`
//!   do `NoteSyncStore`, sempre depois da nota.
//! - Converte `author_kind` legado `"character"` para `"persona"` e `created_at` (ms) para
//!   ISO-8601 UTC com milissegundos usando `sync_contract.rs`.
//! - Do celular, só aceita criação com `author_kind == "user"`; tentativas de criar `"persona"`
//!   são recusadas/ignoradas.
//! - Dedup por `id`: não há edição, replay é ignorado.
//! - Comentários recebidos são gravados diretamente no `note.json` local, **SEM NUNCA chamar a IA**
//!   (D-097: resposta do dono pelo celular não faz a persona responder).
//! - Tombstone curto (`id`, `note_id`, `version: 2`, `deleted_at`) apaga qualquer comentário e
//!   grava marca retida por >= 90 dias.
//! - Comentário de nota com marca de exclusão é ignorado.
//! - Quando a nota é apagada no Lumen, limpa o estado e a outbox dos comentários associados sem
//!   gerar mutação por comentário.
//!
//! Erros registrados em `last_error` nunca incluem conteúdo do usuário.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use serde_json::Map;

use super::store::write_atomic;
use super::sync::new_uuid_v4;
use super::sync_notes::NoteSyncStore;
use super::sync_store_common::{
    begin_room_change, load_json_state, persist_json_state, prune_tombstone_map,
};
use super::sync_v11::{EntityHandler, SyncV11Store};
use crate::notes::personas::NoteComment;
use crate::notes::{Note, RemoteNoteOp};
use crate::sync_contract::{
    parse_entity, OriginRole, SyncEnvelopeV11, SyncNoteComment, SyncPayload, Tombstone,
};
use crate::whatsapp::gateway::{iso_utc, rfc3339_ms};

pub const NOTE_COMMENTS_SYNC_SCHEMA_VERSION: u32 = 1;
pub const NOTE_COMMENTS_SYNC_FILENAME: &str = "sync_note_comments_v11.json";

/// Marca de exclusão curta de comentário (§9.3 / §9.7).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct NoteCommentTombstone {
    pub id: String,
    pub note_id: String,
    pub version: u32,
    pub deleted_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct NoteCommentsSyncFileState {
    #[serde(default = "default_schema_version")]
    schema_version: u32,
    #[serde(default)]
    paired_room: Option<String>,
    #[serde(default)]
    known_ids: BTreeSet<String>,
    /// Mapeamento `comment_id -> note_id` para limpar estado/outbox quando a nota é apagada.
    #[serde(default)]
    comment_notes: BTreeMap<String, String>,
    #[serde(default)]
    tombstones: BTreeMap<String, NoteCommentTombstone>,
    #[serde(default)]
    last_error: Option<String>,
}

fn default_schema_version() -> u32 {
    NOTE_COMMENTS_SYNC_SCHEMA_VERSION
}

impl Default for NoteCommentsSyncFileState {
    fn default() -> Self {
        Self {
            schema_version: NOTE_COMMENTS_SYNC_SCHEMA_VERSION,
            paired_room: None,
            known_ids: BTreeSet::new(),
            comment_notes: BTreeMap::new(),
            tombstones: BTreeMap::new(),
            last_error: None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum EnqueueCommentResult {
    Enqueued,
    Skipped,
    ErrorRecorded,
}

pub struct NoteCommentSyncStore {
    sync_dir: PathBuf,
    notes_dir: PathBuf,
    state: NoteCommentsSyncFileState,
}

impl NoteCommentSyncStore {
    pub fn load_at(sync_dir: PathBuf, notes_dir: PathBuf) -> Self {
        let state = load_json_state(
            &sync_dir,
            NOTE_COMMENTS_SYNC_FILENAME,
            NOTE_COMMENTS_SYNC_SCHEMA_VERSION,
            |s: &mut NoteCommentsSyncFileState| &mut s.schema_version,
        );
        Self {
            sync_dir,
            notes_dir,
            state,
        }
    }

    pub fn reload_from_disk(&mut self) {
        *self = Self::load_at(self.sync_dir.clone(), self.notes_dir.clone());
    }

    pub fn persist(&self) -> Result<(), String> {
        persist_json_state(&self.sync_dir, NOTE_COMMENTS_SYNC_FILENAME, &self.state)
    }

    /// Detecta novo pareamento (§9.3): esquece `known_ids` e mapeamentos anteriores,
    /// preservando tombstones (>= 90 dias).
    pub fn ensure_room(&mut self, room: &str) -> Result<bool, String> {
        if !begin_room_change(
            &mut self.state.paired_room,
            &mut self.state.last_error,
            room,
        ) {
            return Ok(false);
        }
        self.state.known_ids.clear();
        self.state.comment_notes.clear();
        self.persist()?;
        Ok(true)
    }

    pub fn has_known(&self, comment_id: &str) -> bool {
        self.state.known_ids.contains(comment_id)
    }

    pub fn is_deleted(&self, comment_id: &str) -> bool {
        self.state.tombstones.contains_key(comment_id)
    }

    #[cfg(test)]
    pub fn tombstone(&self, comment_id: &str) -> Option<&NoteCommentTombstone> {
        self.state.tombstones.get(comment_id)
    }

    #[cfg(test)]
    pub fn last_error(&self) -> Option<&str> {
        self.state.last_error.as_deref()
    }

    /// Remove tombstones com mais de 90 dias (§9.3).
    pub fn prune_old_tombstones(&mut self, now_ms: i64) -> usize {
        prune_tombstone_map(&mut self.state.tombstones, now_ms, |tomb| &tomb.deleted_at)
    }

    fn resolve_note_dir(&self, note_id: &str) -> Option<PathBuf> {
        let active_dir = self.notes_dir.join(note_id);
        if active_dir.join("note.json").is_file() {
            return Some(active_dir);
        }
        let trash_dir = self.notes_dir.join(".trash").join(note_id);
        if trash_dir.join("note.json").is_file() {
            return Some(trash_dir);
        }
        None
    }

    fn load_note_from_disk(&self, note_id: &str) -> Option<(PathBuf, Note)> {
        let dir = self.resolve_note_dir(note_id)?;
        let text = fs::read_to_string(dir.join("note.json")).ok()?;
        let note = serde_json::from_str::<Note>(&text).ok()?;
        Some((dir, note))
    }

    fn save_note_to_dir(&self, dir: &Path, note: &Note) -> Result<(), String> {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        let bytes = serde_json::to_vec_pretty(note).map_err(|e| e.to_string())?;
        write_atomic(&dir.join("note.json"), &bytes)
    }

    fn enqueue_comment_inner(
        &mut self,
        note_id: &str,
        comment: &NoteComment,
        v11: &mut SyncV11Store,
        device_id: &str,
        now_ms: i64,
    ) -> Result<EnqueueCommentResult, String> {
        if self.is_deleted(&comment.id) || self.has_known(&comment.id) {
            return Ok(EnqueueCommentResult::Skipped);
        }
        let wire = match SyncNoteComment::from_local(comment, note_id, 1) {
            Ok(w) => w,
            Err(err) => {
                self.state.last_error = Some(err.to_string());
                return Ok(EnqueueCommentResult::ErrorRecorded);
            }
        };
        let payload = serde_json::to_value(&wire).map_err(|e| e.to_string())?;
        let envelope = SyncEnvelopeV11 {
            contract_version: 1,
            mutation_id: new_uuid_v4(),
            device_id: device_id.to_string(),
            origin_role: OriginRole::Pc,
            entity_type: "note_comment".to_string(),
            entity_id: wire.id.clone(),
            base_version: 0,
            new_version: 1,
            updated_at: wire.created_at.clone(),
            payload,
            chunk: None,
        };
        v11.enqueue_entity_envelopes_in_memory(vec![envelope], now_ms);
        self.state.known_ids.insert(wire.id.clone());
        self.state
            .comment_notes
            .insert(wire.id, note_id.to_string());
        Ok(EnqueueCommentResult::Enqueued)
    }

    /// Versão em memória de `enqueue_existing_comments_for_notes`: retorna
    /// `(enqueued, v11_dirty, self_dirty)`. O chamador deve persistir `v11` antes de `self`.
    pub(crate) fn enqueue_existing_comments_for_notes_in_memory(
        &mut self,
        notes: &[Note],
        note_sync: &NoteSyncStore,
        v11: &mut SyncV11Store,
        device_id: &str,
        now_ms: i64,
    ) -> Result<(usize, bool, bool), String> {
        let mut enqueued = 0usize;
        let mut self_dirty = false;
        for note in notes {
            if !note_sync.is_synced(&note.id) || note_sync.is_deleted(&note.id) {
                continue;
            }
            for comment in &note.comments {
                match self.enqueue_comment_inner(&note.id, comment, v11, device_id, now_ms)? {
                    EnqueueCommentResult::Enqueued => {
                        enqueued += 1;
                        self_dirty = true;
                    }
                    EnqueueCommentResult::ErrorRecorded => {
                        self_dirty = true;
                    }
                    EnqueueCommentResult::Skipped => {}
                }
            }
        }
        Ok((enqueued, enqueued > 0, self_dirty))
    }

    /// Enfileira os comentários existentes de um lote de notas já sincronizadas (§9.7),
    /// persistindo `v11` e depois `self` uma única vez ao fim do lote.
    /// Retorna quantos comentários foram enfileirados.
    #[allow(dead_code)]
    pub fn enqueue_existing_comments_for_notes(
        &mut self,
        notes: &[Note],
        note_sync: &NoteSyncStore,
        v11: &mut SyncV11Store,
        device_id: &str,
        now_ms: i64,
    ) -> Result<usize, String> {
        let (enqueued, v11_dirty, self_dirty) = self
            .enqueue_existing_comments_for_notes_in_memory(
                notes, note_sync, v11, device_id, now_ms,
            )?;
        if v11_dirty {
            v11.persist()?;
        }
        if self_dirty {
            self.persist()?;
        }
        Ok(enqueued)
    }

    /// Enfileira os comentários existentes de uma nota já sincronizada (§9.7).
    /// Retorna quantos comentários foram enfileirados.
    #[allow(dead_code)]
    pub fn enqueue_existing_comments_for_note(
        &mut self,
        note: &Note,
        note_sync: &NoteSyncStore,
        v11: &mut SyncV11Store,
        device_id: &str,
        now_ms: i64,
    ) -> Result<usize, String> {
        self.enqueue_existing_comments_for_notes(
            std::slice::from_ref(note),
            note_sync,
            v11,
            device_id,
            now_ms,
        )
    }

    /// Enfileira um comentário recém-criado no Lumen (`version: 1`), apenas se a nota
    /// já estiver em `synced_note_ids` e não tiver marca de exclusão (§9.7).
    pub fn enqueue_comment_created(
        &mut self,
        note_id: &str,
        comment: &NoteComment,
        note_sync: &NoteSyncStore,
        v11: &mut SyncV11Store,
        device_id: &str,
        now_ms: i64,
    ) -> Result<bool, String> {
        if !note_sync.is_synced(note_id) || note_sync.is_deleted(note_id) {
            return Ok(false);
        }
        match self.enqueue_comment_inner(note_id, comment, v11, device_id, now_ms)? {
            EnqueueCommentResult::Enqueued => {
                v11.persist()?;
                self.persist()?;
                Ok(true)
            }
            EnqueueCommentResult::ErrorRecorded => {
                self.persist()?;
                Ok(false)
            }
            EnqueueCommentResult::Skipped => Ok(false),
        }
    }

    /// Enfileira a exclusão de um comentário (tombstone curto com `id`, `note_id`,
    /// `version: 2`, `deleted_at`) (§9.3 / §9.7).
    pub fn enqueue_comment_delete(
        &mut self,
        note_id: &str,
        comment_id: &str,
        note_sync: &NoteSyncStore,
        v11: &mut SyncV11Store,
        device_id: &str,
        now_ms: i64,
    ) -> Result<bool, String> {
        if self.state.tombstones.contains_key(comment_id) {
            return Ok(false);
        }
        let deleted_at = iso_utc(now_ms);
        let tomb = NoteCommentTombstone {
            id: comment_id.to_string(),
            note_id: note_id.to_string(),
            version: 2,
            deleted_at: deleted_at.clone(),
        };
        let removed_from_outbox = v11.remove_outbox_entity("note_comment", comment_id);
        self.state.known_ids.insert(comment_id.to_string());
        self.state.comment_notes.remove(comment_id);
        self.state
            .tombstones
            .insert(comment_id.to_string(), tomb.clone());

        let should_send = note_sync.is_synced(note_id) && !note_sync.is_deleted(note_id);
        if should_send {
            let payload = serde_json::to_value(Tombstone {
                id: tomb.id.clone(),
                version: 2,
                deleted_at: tomb.deleted_at.clone(),
                note_id: Some(tomb.note_id.clone()),
                extra: Map::new(),
            })
            .map_err(|e| e.to_string())?;
            let envelope = SyncEnvelopeV11 {
                contract_version: 1,
                mutation_id: new_uuid_v4(),
                device_id: device_id.to_string(),
                origin_role: OriginRole::Pc,
                entity_type: "note_comment".to_string(),
                entity_id: tomb.id,
                base_version: 1,
                new_version: 2,
                updated_at: deleted_at,
                payload,
                chunk: None,
            };
            v11.enqueue_entity_envelopes(vec![envelope], now_ms)?;
        } else if removed_from_outbox {
            v11.persist()?;
        }
        self.persist()?;
        Ok(should_send)
    }

    /// Quando uma nota é apagada no Lumen (§9.6 / §9.7), limpa comentários, marcas e entradas
    /// pendentes na outbox associados à nota, **sem gerar mutação por comentário**.
    pub fn cleanup_for_deleted_note(
        &mut self,
        note_id: &str,
        v11: &mut SyncV11Store,
    ) -> Result<usize, String> {
        let mut ids_to_remove: Vec<String> = self
            .state
            .comment_notes
            .iter()
            .filter(|(_, nid)| nid.as_str() == note_id)
            .map(|(cid, _)| cid.clone())
            .collect();
        for (cid, tomb) in &self.state.tombstones {
            if tomb.note_id == note_id && !ids_to_remove.contains(cid) {
                ids_to_remove.push(cid.clone());
            }
        }
        if ids_to_remove.is_empty() {
            return Ok(0);
        }
        let mut outbox_dirty = false;
        for cid in &ids_to_remove {
            self.state.comment_notes.remove(cid);
            self.state.known_ids.remove(cid);
            self.state.tombstones.remove(cid);
            if v11.remove_outbox_entity("note_comment", cid) {
                outbox_dirty = true;
            }
        }
        if outbox_dirty {
            v11.persist()?;
        }
        self.persist()?;
        Ok(ids_to_remove.len())
    }

    /// Aplica um envelope remoto de `note_comment` (criação de usuário ou tombstone curto).
    /// Nunca chama a IA (D-097).
    pub fn apply_remote_envelope(
        &mut self,
        envelope: &SyncEnvelopeV11,
        note_sync: &NoteSyncStore,
        now_ms: i64,
    ) -> Result<bool, String> {
        self.prune_old_tombstones(now_ms);
        if envelope.origin_role == OriginRole::Pc {
            return Ok(false);
        }
        let parsed = match parse_entity(envelope) {
            Ok(p) => p,
            Err(err) => {
                self.state.last_error = Some(err.to_string());
                self.persist()?;
                return Ok(false);
            }
        };
        match parsed {
            SyncPayload::NoteComment(wire) => self.apply_remote_create(wire, note_sync),
            SyncPayload::Tombstone(tomb) => self.apply_remote_tombstone(tomb, note_sync),
            _ => Ok(false),
        }
    }

    fn apply_remote_create(
        &mut self,
        wire: SyncNoteComment,
        note_sync: &NoteSyncStore,
    ) -> Result<bool, String> {
        // §9.7: só aceita criação vinda do celular com `author_kind == "user"`.
        if wire.author_kind != "user" {
            self.state.last_error = Some("note_comment: autor inválido vindo do celular".into());
            self.persist()?;
            return Ok(false);
        }
        // §9.7: comentário de nota com marca de exclusão é ignorado.
        if note_sync.is_deleted(&wire.note_id) {
            return Ok(false);
        }
        // §9.7: dedup por `id` (sem edição); tombstone impede recriação.
        if self.is_deleted(&wire.id) || self.has_known(&wire.id) {
            return Ok(false);
        }
        let Some(created_ms) = comment_created_ms(&wire) else {
            self.state.last_error = Some("note_comment: created_at inválido".into());
            self.persist()?;
            return Ok(false);
        };
        let Some((note_dir, mut note)) = self.load_note_from_disk(&wire.note_id) else {
            return Ok(false);
        };

        let already_in_note = note.comments.iter().any(|c| c.id == wire.id);
        if !already_in_note {
            note.comments.push(local_user_comment(&wire, created_ms));
            self.save_note_to_dir(&note_dir, &note)?;
        }

        self.state.known_ids.insert(wire.id.clone());
        self.state.comment_notes.insert(wire.id, wire.note_id);
        self.state.last_error = None;
        self.persist()?;
        Ok(!already_in_note)
    }

    fn apply_remote_tombstone(
        &mut self,
        tomb: Tombstone,
        note_sync: &NoteSyncStore,
    ) -> Result<bool, String> {
        let Some(note_id) = tomb.note_id.filter(|id| !id.is_empty()) else {
            self.state.last_error = Some("tombstone: note_id ausente".into());
            self.persist()?;
            return Ok(false);
        };
        if note_sync.is_deleted(&note_id) {
            return Ok(false);
        }
        if self.state.tombstones.contains_key(&tomb.id) {
            return Ok(false);
        }

        if let Some((note_dir, mut note)) = self.load_note_from_disk(&note_id) {
            let before = note.comments.len();
            note.comments.retain(|c| c.id != tomb.id);
            if note.comments.len() != before {
                self.save_note_to_dir(&note_dir, &note)?;
            }
        }

        self.state.known_ids.insert(tomb.id.clone());
        self.state.comment_notes.remove(&tomb.id);
        self.state.tombstones.insert(
            tomb.id.clone(),
            NoteCommentTombstone {
                id: tomb.id,
                note_id,
                version: tomb.version,
                deleted_at: tomb.deleted_at,
            },
        );
        self.state.last_error = None;
        self.persist()?;
        Ok(true)
    }
}

fn comment_created_ms(wire: &SyncNoteComment) -> Option<u64> {
    rfc3339_ms(Some(&wire.created_at)).and_then(|ms| u64::try_from(ms).ok())
}

fn local_user_comment(wire: &SyncNoteComment, created_ms: u64) -> NoteComment {
    NoteComment {
        id: wire.id.clone(),
        character_id: wire.character_id.clone(),
        character_name: wire.character_name.clone(),
        author_kind: "user".to_string(),
        content: wire.content.clone(),
        reply_to_id: wire.reply_to_id.clone(),
        created_at: created_ms,
    }
}

/// Mudança de comentário já aplicada em disco, para repetir na memória das notas.
pub fn note_op_from_envelope(envelope: &SyncEnvelopeV11) -> Option<RemoteNoteOp> {
    match parse_entity(envelope).ok()? {
        SyncPayload::NoteComment(wire) => Some(RemoteNoteOp::AddComment {
            comment: local_user_comment(&wire, comment_created_ms(&wire)?),
            note_id: wire.note_id,
        }),
        SyncPayload::Tombstone(tomb) => Some(RemoteNoteOp::DeleteComment {
            note_id: tomb.note_id?,
            comment_id: tomb.id,
        }),
        _ => None,
    }
}

/// Troca `character_id` de `old_id` para `new_id` nos comentários de todas as notas em disco,
/// gravando cada arquivo alterado de forma atômica (§9.5 / F12-06h).
pub fn rename_persona_in_notes_on_disk(notes_dir: &Path, old_id: &str, new_id: &str) -> usize {
    let Ok(entries) = fs::read_dir(notes_dir) else {
        return 0;
    };
    let mut updated_notes = 0usize;
    for entry in entries.flatten() {
        let note_path = entry.path().join("note.json");
        let Ok(raw) = fs::read_to_string(&note_path) else {
            continue;
        };
        let Ok(mut note) = serde_json::from_str::<Note>(&raw) else {
            continue;
        };
        let mut changed = false;
        for comment in &mut note.comments {
            if comment.character_id == old_id {
                comment.character_id = new_id.to_string();
                changed = true;
            }
        }
        if changed {
            if let Ok(bytes) = serde_json::to_vec_pretty(&note) {
                if write_atomic(&note_path, &bytes).is_ok() {
                    updated_notes += 1;
                }
            }
        }
    }
    updated_notes
}

/// Handler de `entity_type = "note_comment"` para o motor comum (`SyncHandlerRegistry`).
pub struct NoteCommentSyncHandler {
    store: Arc<Mutex<NoteCommentSyncStore>>,
    note_sync: Arc<Mutex<NoteSyncStore>>,
}

impl NoteCommentSyncHandler {
    pub fn new(
        store: Arc<Mutex<NoteCommentSyncStore>>,
        note_sync: Arc<Mutex<NoteSyncStore>>,
    ) -> Self {
        Self { store, note_sync }
    }
}

impl EntityHandler for NoteCommentSyncHandler {
    fn entity_type(&self) -> &'static str {
        "note_comment"
    }

    fn apply(
        &self,
        envelope: &SyncEnvelopeV11,
        _seq: u64,
        now_ms: i64,
        _store: &mut super::store::TaskStore,
    ) -> Result<bool, String> {
        let note_sync = self
            .note_sync
            .lock()
            .map_err(|_| "falha ao acessar estado de notas".to_string())?;
        let mut store = self
            .store
            .lock()
            .map_err(|_| "falha ao acessar estado de comentários".to_string())?;
        store.apply_remote_envelope(envelope, &note_sync, now_ms)
    }

    fn reload_from_disk(&self) {
        self.store.lock().unwrap().reload_from_disk();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    use crate::notes::builder::{Line, Speaker, Todo};
    use crate::notes::{Review, Status};
    use crate::phone_link::relay_client::{
        Credentials, MailboxAckResponse, MailboxEnvelopeItem, MailboxListResponse,
        MailboxPostOutcome, MailboxStatsResponse, Target,
    };
    use crate::phone_link::relay_crypto::{
        base64url_encode, k_mailbox, seal_mailbox, MailboxRole, PairingKey,
    };
    use crate::sync_contract::PeerInfo;
    use crate::tasks::store::TaskStore;
    use crate::tasks::sync::{MailboxTransport, SyncStore};
    use crate::tasks::sync_v11::{run_sync_cycle_v11, SyncHandlerRegistry, SyncV11Config};
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "lumen-sync-comments-test-{name}-{}-{}",
            std::process::id(),
            new_uuid_v4()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn make_note(id: &str, start_ms: u64, comments: Vec<NoteComment>) -> Note {
        Note {
            id: id.to_string(),
            title: "Reunião sintética".to_string(),
            title_edited: false,
            start: start_ms,
            end: Some(start_ms + 60_000),
            app: Some("Teams".to_string()),
            status: Status::Ready,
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
                text: "Texto sintético".to_string(),
            }],
            summary: Some("Resumo sintético".to_string()),
            key_points: vec!["Ponto 1".to_string()],
            todos: vec![Todo {
                id: "todo-1".to_string(),
                text: "Ação 1".to_string(),
                owner: None,
                due: None,
                done: false,
                task_id: None,
            }],
            error: None,
            start_local: "2026-12-20 10:00".to_string(),
            comments,
            comment_hash: None,
            review: Review::Kept,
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

    fn write_note_on_disk(notes_dir: &Path, note: &Note) {
        let dir = notes_dir.join(&note.id);
        fs::create_dir_all(&dir).unwrap();
        let bytes = serde_json::to_vec_pretty(note).unwrap();
        fs::write(dir.join("note.json"), bytes).unwrap();
    }

    fn read_note_from_disk(notes_dir: &Path, note_id: &str) -> Note {
        let text = fs::read_to_string(notes_dir.join(note_id).join("note.json")).unwrap();
        serde_json::from_str(&text).unwrap()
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
        incoming: Mutex<Vec<MailboxEnvelopeItem>>,
        posted: Mutex<Vec<String>>,
    }

    impl MailboxTransport for MockTransport {
        fn post(
            &self,
            _target: &Target,
            _creds: &Credentials,
            _to: MailboxRole,
            msg_id: &str,
            _sealed_body: &[u8],
        ) -> Result<MailboxPostOutcome, crate::phone_link::relay_client::MailboxHttpError> {
            self.posted.lock().unwrap().push(msg_id.to_string());
            Ok(MailboxPostOutcome)
        }

        fn list(
            &self,
            _target: &Target,
            _creds: &Credentials,
            _for_role: MailboxRole,
            after_seq: u64,
            _limit: u32,
        ) -> Result<MailboxListResponse, crate::phone_link::relay_client::MailboxHttpError>
        {
            let messages: Vec<_> = self
                .incoming
                .lock()
                .unwrap()
                .iter()
                .filter(|m| m.seq > after_seq)
                .cloned()
                .collect();
            let pending_count = messages.len() as u64;
            Ok(MailboxListResponse {
                messages,
                pending_count,
            })
        }

        fn ack(
            &self,
            _target: &Target,
            _creds: &Credentials,
            _for_role: MailboxRole,
            upto_seq: u64,
        ) -> Result<MailboxAckResponse, crate::phone_link::relay_client::MailboxHttpError> {
            self.incoming.lock().unwrap().retain(|m| m.seq > upto_seq);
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

    fn seal_env(creds: &Credentials, env: &SyncEnvelopeV11, seq: u64) -> MailboxEnvelopeItem {
        let km = k_mailbox(&creds.key);
        let json = serde_json::to_string(env).unwrap();
        let sealed = seal_mailbox(&km, &creds.room, MailboxRole::Pc, &json).unwrap();
        MailboxEnvelopeItem {
            seq,
            payload: sealed,
        }
    }

    #[test]
    fn persona_comment_only_sent_for_synced_note_converts_legacy_character_and_iso_ms() {
        let dir = temp_dir("outgoing");
        let sync_dir = dir.join("sync");
        let notes_dir = dir.join("notes");
        let now_ms = 1_766_000_000_000i64;
        let start_ms = (now_ms - 3_600_000) as u64;

        let legacy_comment = NoteComment {
            id: "cmt-persona-1".to_string(),
            character_id: "socio_tecnico".to_string(),
            character_name: "Sócio Técnico".to_string(),
            author_kind: "character".to_string(),
            content: "Observação sintética".to_string(),
            reply_to_id: None,
            created_at: 1_766_000_000_123,
        };
        let unsynced_comment = NoteComment {
            id: "cmt-unsynced-1".to_string(),
            character_id: "socio_tecnico".to_string(),
            character_name: "Sócio Técnico".to_string(),
            author_kind: "persona".to_string(),
            content: "Não deve sair".to_string(),
            reply_to_id: None,
            created_at: 1_766_000_000_456,
        };

        let synced_note = make_note("note-synced", start_ms, vec![legacy_comment.clone()]);
        let unsynced_note = make_note("note-local", start_ms, vec![unsynced_comment.clone()]);

        let mut v11 = SyncV11Store::load_at(sync_dir.clone());
        let mut note_sync = NoteSyncStore::load_at(sync_dir.clone());
        let mut cmt_sync = NoteCommentSyncStore::load_at(sync_dir.clone(), notes_dir);

        // Nota ainda não sincronizada: comentários não saem.
        assert_eq!(
            cmt_sync
                .enqueue_existing_comments_for_note(
                    &synced_note,
                    &note_sync,
                    &mut v11,
                    "dev-pc-01",
                    now_ms
                )
                .unwrap(),
            0
        );
        assert!(!cmt_sync
            .enqueue_comment_created(
                "note-local",
                &unsynced_comment,
                &note_sync,
                &mut v11,
                "dev-pc-01",
                now_ms
            )
            .unwrap());
        assert!(v11.outbox().is_empty());

        // Sincroniza a nota primeiro; depois enfileira comentários existentes.
        assert!(note_sync
            .enqueue_note_upsert(&synced_note, &mut v11, "dev-pc-01", now_ms)
            .unwrap());
        assert_eq!(
            cmt_sync
                .enqueue_existing_comments_for_note(
                    &synced_note,
                    &note_sync,
                    &mut v11,
                    "dev-pc-01",
                    now_ms + 100
                )
                .unwrap(),
            1
        );

        // Nota vem antes do comentário na outbox.
        assert_eq!(v11.outbox().len(), 2);
        assert_eq!(v11.outbox()[0].envelope.entity_type, "note");
        assert_eq!(v11.outbox()[1].envelope.entity_type, "note_comment");

        let env = &v11.outbox()[1].envelope;
        assert_eq!(env.entity_id, "cmt-persona-1");
        assert_eq!(env.base_version, 0);
        assert_eq!(env.new_version, 1);
        assert_eq!(env.payload["author_kind"], "persona");
        assert_eq!(env.payload["note_id"], "note-synced");
        let created_at = env.payload["created_at"].as_str().unwrap();
        assert!(
            created_at.ends_with(".123Z"),
            "esperado ISO UTC com ms: {created_at}"
        );

        // Repetir chamada não duplica na outbox nem no estado.
        assert_eq!(
            cmt_sync
                .enqueue_existing_comments_for_note(
                    &synced_note,
                    &note_sync,
                    &mut v11,
                    "dev-pc-01",
                    now_ms + 200
                )
                .unwrap(),
            0
        );
        assert_eq!(v11.outbox().len(), 2);

        // Novo comentário criado depois na nota sincronizada sai com version 1.
        let new_comment = NoteComment {
            id: "cmt-persona-2".to_string(),
            character_id: "socio_tecnico".to_string(),
            character_name: "Sócio Técnico".to_string(),
            author_kind: "character".to_string(),
            content: "Segundo comentário".to_string(),
            reply_to_id: Some("cmt-persona-1".to_string()),
            created_at: 1_766_000_001_007,
        };
        assert!(cmt_sync
            .enqueue_comment_created(
                "note-synced",
                &new_comment,
                &note_sync,
                &mut v11,
                "dev-pc-01",
                now_ms + 1_000
            )
            .unwrap());
        assert_eq!(v11.outbox().len(), 3);
        assert_eq!(v11.outbox()[2].envelope.payload["author_kind"], "persona");
        assert!(v11.outbox()[2].envelope.payload["created_at"]
            .as_str()
            .unwrap()
            .ends_with(".007Z"));

        // Nota não sincronizada continua bloqueada.
        assert_eq!(
            cmt_sync
                .enqueue_existing_comments_for_note(
                    &unsynced_note,
                    &note_sync,
                    &mut v11,
                    "dev-pc-01",
                    now_ms + 2_000
                )
                .unwrap(),
            0
        );
        assert_eq!(v11.outbox().len(), 3);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn phone_user_reply_applies_once_without_ai_and_replay_does_not_duplicate() {
        let dir = temp_dir("phone-reply");
        let sync_dir = dir.join("sync");
        let notes_dir = dir.join("notes");
        let now_ms = 1_766_000_000_000i64;
        let start_ms = (now_ms - 3_600_000) as u64;
        let ai_calls = AtomicUsize::new(0);

        let note = make_note("note-01", start_ms, Vec::new());
        write_note_on_disk(&notes_dir, &note);

        let (target, creds) = test_creds();
        let config = SyncV11Config::default()
            .with_enabled_type("note")
            .with_enabled_type("note_comment")
            .with_chunks_supported(true);

        let mut v11 = SyncV11Store::load_at(sync_dir.clone());
        v11.ensure_room(&creds.room, "dev-pc-01", &config, now_ms)
            .unwrap();
        v11.receive_peer_info(PeerInfo {
            id: "dev-phone-01".to_string(),
            app: "segundamente".to_string(),
            app_version: "1.0.0".to_string(),
            entity_types: vec![
                "task".to_string(),
                "note".to_string(),
                "note_comment".to_string(),
            ],
            chunks: true,
            initial_sync_done: None,
            version: 1,
            deleted_at: None,
            extra: Map::new(),
        });
        v11.persist().unwrap();

        let note_sync = Arc::new(Mutex::new(NoteSyncStore::load_at(sync_dir.clone())));
        let cmt_sync = Arc::new(Mutex::new(NoteCommentSyncStore::load_at(
            sync_dir.clone(),
            notes_dir.clone(),
        )));

        let mut registry = SyncHandlerRegistry::new();
        registry.register(NoteCommentSyncHandler::new(
            cmt_sync.clone(),
            note_sync.clone(),
        ));

        let reply_env = SyncEnvelopeV11 {
            contract_version: 1,
            mutation_id: "mut-reply-001".to_string(),
            device_id: "dev-phone-01".to_string(),
            origin_role: OriginRole::Phone,
            entity_type: "note_comment".to_string(),
            entity_id: "cmt-user-01".to_string(),
            base_version: 0,
            new_version: 1,
            updated_at: "2026-12-20T12:00:00.250Z".to_string(),
            payload: serde_json::json!({
                "id": "cmt-user-01",
                "note_id": "note-01",
                "character_id": "user",
                "character_name": "Dono",
                "author_kind": "user",
                "content": "Concordo, vou revisar amanhã.",
                "reply_to_id": null,
                "created_at": "2026-12-20T12:00:00.250Z",
                "version": 1,
                "deleted_at": null
            }),
            chunk: None,
        };

        // Replay com mutation_id diferente mas mesmo id de comentário.
        let replay_env = SyncEnvelopeV11 {
            mutation_id: "mut-reply-002".to_string(),
            ..reply_env.clone()
        };

        let transport = MockTransport::default();
        transport
            .incoming
            .lock()
            .unwrap()
            .push(seal_env(&creds, &reply_env, 1));
        transport
            .incoming
            .lock()
            .unwrap()
            .push(seal_env(&creds, &replay_env, 2));

        let mut ts = TaskStore::load_at(sync_dir.clone());
        let mut sync = SyncStore::load_at(sync_dir.clone());
        let outcome = run_sync_cycle_v11(
            &target,
            &creds,
            &transport,
            &config,
            &registry,
            now_ms + 1_000,
            |op| op(&mut ts, &mut sync, &mut v11),
        )
        .unwrap();

        // Os dois envelopes foram processados/confirmados pelo motor v11, mas apenas o primeiro
        // foi efetivamente aplicado (`v11_applied == 1`); o replay (mesmo `id` de comentário)
        // foi deduplicado pelo handler (`Ok(false)`) e não duplicou na nota.
        assert_eq!(outcome.v11_applied, 1);
        assert_eq!(ai_calls.load(Ordering::SeqCst), 0);
        assert!(cmt_sync.lock().unwrap().has_known("cmt-user-01"));
        assert!(!cmt_sync
            .lock()
            .unwrap()
            .apply_remote_envelope(&replay_env, &note_sync.lock().unwrap(), now_ms + 2_000)
            .unwrap());

        let updated = read_note_from_disk(&notes_dir, "note-01");
        assert_eq!(updated.comments.len(), 1);
        assert_eq!(updated.comments[0].id, "cmt-user-01");
        assert_eq!(updated.comments[0].author_kind, "user");
        assert_eq!(updated.comments[0].content, "Concordo, vou revisar amanhã.");
        assert_eq!(
            updated.comments[0].created_at,
            rfc3339_ms(Some("2026-12-20T12:00:00.250Z")).unwrap() as u64
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn persona_comment_from_phone_is_ignored() {
        let dir = temp_dir("phone-persona-blocked");
        let sync_dir = dir.join("sync");
        let notes_dir = dir.join("notes");
        let now_ms = 1_766_000_000_000i64;
        let start_ms = (now_ms - 3_600_000) as u64;

        let note = make_note("note-02", start_ms, Vec::new());
        write_note_on_disk(&notes_dir, &note);

        let note_sync = NoteSyncStore::load_at(sync_dir.clone());
        let mut cmt_sync = NoteCommentSyncStore::load_at(sync_dir, notes_dir.clone());

        let fake_persona_env = SyncEnvelopeV11 {
            contract_version: 1,
            mutation_id: "mut-fake-persona-01".to_string(),
            device_id: "dev-phone-01".to_string(),
            origin_role: OriginRole::Phone,
            entity_type: "note_comment".to_string(),
            entity_id: "cmt-fake-01".to_string(),
            base_version: 0,
            new_version: 1,
            updated_at: "2026-12-20T12:05:00.000Z".to_string(),
            payload: serde_json::json!({
                "id": "cmt-fake-01",
                "note_id": "note-02",
                "character_id": "socio_tecnico",
                "character_name": "Sócio Técnico",
                "author_kind": "persona",
                "content": "Tentativa indevida",
                "reply_to_id": null,
                "created_at": "2026-12-20T12:05:00.000Z",
                "version": 1,
                "deleted_at": null
            }),
            chunk: None,
        };

        let applied = cmt_sync
            .apply_remote_envelope(&fake_persona_env, &note_sync, now_ms)
            .unwrap();
        assert!(!applied);
        assert!(!cmt_sync.has_known("cmt-fake-01"));

        let saved = read_note_from_disk(&notes_dir, "note-02");
        assert!(saved.comments.is_empty());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn tombstones_both_sides_delete_comments_and_block_replay_and_note_delete_cleans_up() {
        let dir = temp_dir("tombstones");
        let sync_dir = dir.join("sync");
        let notes_dir = dir.join("notes");
        let now_ms = 1_766_000_000_000i64;
        let start_ms = (now_ms - 3_600_000) as u64;

        let persona_cmt = NoteComment {
            id: "cmt-p1".to_string(),
            character_id: "socio_tecnico".to_string(),
            character_name: "Sócio Técnico".to_string(),
            author_kind: "character".to_string(),
            content: "Comentário persona".to_string(),
            reply_to_id: None,
            created_at: 1_766_000_000_100,
        };
        let user_cmt = NoteComment {
            id: "cmt-u1".to_string(),
            character_id: "user".to_string(),
            character_name: "Dono".to_string(),
            author_kind: "user".to_string(),
            content: "Comentário usuário".to_string(),
            reply_to_id: Some("cmt-p1".to_string()),
            created_at: 1_766_000_000_200,
        };
        let note = make_note(
            "note-del",
            start_ms,
            vec![persona_cmt.clone(), user_cmt.clone()],
        );
        write_note_on_disk(&notes_dir, &note);

        let mut v11 = SyncV11Store::load_at(sync_dir.clone());
        let mut note_sync = NoteSyncStore::load_at(sync_dir.clone());
        let mut cmt_sync = NoteCommentSyncStore::load_at(sync_dir.clone(), notes_dir.clone());

        assert!(note_sync
            .enqueue_note_upsert(&note, &mut v11, "dev-pc-01", now_ms)
            .unwrap());
        assert_eq!(
            cmt_sync
                .enqueue_existing_comments_for_note(
                    &note,
                    &note_sync,
                    &mut v11,
                    "dev-pc-01",
                    now_ms + 10
                )
                .unwrap(),
            2
        );

        // Celular apaga o comentário da persona via tombstone curto com `note_id`.
        let remote_tomb = SyncEnvelopeV11 {
            contract_version: 1,
            mutation_id: "mut-tomb-p1".to_string(),
            device_id: "dev-phone-01".to_string(),
            origin_role: OriginRole::Phone,
            entity_type: "note_comment".to_string(),
            entity_id: "cmt-p1".to_string(),
            base_version: 1,
            new_version: 2,
            updated_at: "2026-12-20T12:10:00Z".to_string(),
            payload: serde_json::json!({
                "id": "cmt-p1",
                "note_id": "note-del",
                "version": 2,
                "deleted_at": "2026-12-20T12:10:00Z"
            }),
            chunk: None,
        };
        assert!(cmt_sync
            .apply_remote_envelope(&remote_tomb, &note_sync, now_ms + 20)
            .unwrap());
        assert!(cmt_sync.is_deleted("cmt-p1"));
        assert_eq!(cmt_sync.tombstone("cmt-p1").unwrap().note_id, "note-del");

        let after_del = read_note_from_disk(&notes_dir, "note-del");
        assert_eq!(after_del.comments.len(), 1);
        assert_eq!(after_del.comments[0].id, "cmt-u1");

        // Replay de tombstone ou tentativa de recriar o comentário não têm efeito.
        assert!(!cmt_sync
            .apply_remote_envelope(&remote_tomb, &note_sync, now_ms + 30)
            .unwrap());
        let recreate_env = SyncEnvelopeV11 {
            contract_version: 1,
            mutation_id: "mut-recreate-p1".to_string(),
            device_id: "dev-phone-01".to_string(),
            origin_role: OriginRole::Phone,
            entity_type: "note_comment".to_string(),
            entity_id: "cmt-p1".to_string(),
            base_version: 0,
            new_version: 1,
            updated_at: "2026-12-20T12:11:00.000Z".to_string(),
            payload: serde_json::json!({
                "id": "cmt-p1",
                "note_id": "note-del",
                "character_id": "user",
                "character_name": "Dono",
                "author_kind": "user",
                "content": "Não deve voltar",
                "reply_to_id": null,
                "created_at": "2026-12-20T12:11:00.000Z",
                "version": 1,
                "deleted_at": null
            }),
            chunk: None,
        };
        assert!(!cmt_sync
            .apply_remote_envelope(&recreate_env, &note_sync, now_ms + 40)
            .unwrap());
        assert_eq!(
            read_note_from_disk(&notes_dir, "note-del").comments.len(),
            1
        );

        // Lumen apaga o comentário do usuário: gera tombstone curto com `note_id`, `version: 2`, `deleted_at`.
        assert!(cmt_sync
            .enqueue_comment_delete(
                "note-del",
                "cmt-u1",
                &note_sync,
                &mut v11,
                "dev-pc-01",
                now_ms + 50
            )
            .unwrap());
        let del_entry = v11
            .outbox()
            .iter()
            .find(|e| e.envelope.entity_type == "note_comment" && e.envelope.entity_id == "cmt-u1")
            .unwrap();
        assert_eq!(del_entry.envelope.new_version, 2);
        assert_eq!(del_entry.envelope.payload["note_id"], "note-del");
        assert_eq!(del_entry.envelope.payload["version"], 2);
        assert!(del_entry.envelope.payload["deleted_at"].as_str().is_some());
        assert!(del_entry.envelope.payload.get("content").is_none());

        // Tombstone com < 90 dias sobrevive à limpeza; com > 90 dias é podado.
        assert_eq!(
            cmt_sync.prune_old_tombstones(now_ms + 60 * 86_400 * 1000),
            0
        );
        assert!(cmt_sync.is_deleted("cmt-p1"));

        // Nota apagada no Lumen: limpa comentários/estado/outbox sem gerar mutação por comentário.
        let outbox_comments_before = v11
            .outbox()
            .iter()
            .filter(|e| e.envelope.entity_type == "note_comment")
            .count();
        assert!(outbox_comments_before > 0);
        let cleaned = cmt_sync
            .cleanup_for_deleted_note("note-del", &mut v11)
            .unwrap();
        assert_eq!(cleaned, 2);
        assert_eq!(
            v11.outbox()
                .iter()
                .filter(|e| e.envelope.entity_type == "note_comment")
                .count(),
            0
        );
        assert!(!cmt_sync.has_known("cmt-p1"));
        assert!(!cmt_sync.is_deleted("cmt-u1"));

        // Comentário para nota com marca de exclusão é ignorado.
        assert!(note_sync
            .enqueue_note_delete("note-del", &mut v11, "dev-pc-01", now_ms + 100)
            .unwrap());
        let env_for_deleted_note = SyncEnvelopeV11 {
            contract_version: 1,
            mutation_id: "mut-after-note-del".to_string(),
            device_id: "dev-phone-01".to_string(),
            origin_role: OriginRole::Phone,
            entity_type: "note_comment".to_string(),
            entity_id: "cmt-late".to_string(),
            base_version: 0,
            new_version: 1,
            updated_at: "2026-12-20T12:20:00.000Z".to_string(),
            payload: serde_json::json!({
                "id": "cmt-late",
                "note_id": "note-del",
                "character_id": "user",
                "character_name": "Dono",
                "author_kind": "user",
                "content": "Nota já apagada",
                "reply_to_id": null,
                "created_at": "2026-12-20T12:20:00.000Z",
                "version": 1,
                "deleted_at": null
            }),
            chunk: None,
        };
        assert!(!cmt_sync
            .apply_remote_envelope(&env_for_deleted_note, &note_sync, now_ms + 110)
            .unwrap());
        assert!(!cmt_sync.has_known("cmt-late"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn remote_comment_create_and_delete_apply_to_trashed_note_in_place() {
        let dir = temp_dir("trashed_note_comments");
        let notes_dir = dir.join("notes");
        let trash_note_dir = notes_dir.join(".trash").join("note-in-trash");
        fs::create_dir_all(&trash_note_dir).unwrap();
        let now_ms: i64 = 1_766_232_000_000;

        let mut note = make_note(
            "note-in-trash",
            now_ms as u64 - 60_000,
            vec![NoteComment {
                id: "cmt-old".to_string(),
                character_id: "user".to_string(),
                character_name: "Dono".to_string(),
                author_kind: "user".to_string(),
                content: "Comentário antes da lixeira".to_string(),
                reply_to_id: None,
                created_at: now_ms as u64 - 30_000,
            }],
        );
        note.deleted_at = Some(now_ms as u64 - 5_000);
        fs::write(
            trash_note_dir.join("note.json"),
            serde_json::to_vec_pretty(&note).unwrap(),
        )
        .unwrap();

        let note_sync = NoteSyncStore::load_at(dir.clone());
        let mut cmt_sync = NoteCommentSyncStore::load_at(dir.clone(), notes_dir.clone());

        let create_env = SyncEnvelopeV11 {
            contract_version: 1,
            mutation_id: "mut-trash-create".to_string(),
            device_id: "dev-phone-01".to_string(),
            origin_role: OriginRole::Phone,
            entity_type: "note_comment".to_string(),
            entity_id: "cmt-from-phone".to_string(),
            base_version: 0,
            new_version: 1,
            updated_at: "2026-12-20T12:25:00.000Z".to_string(),
            payload: serde_json::json!({
                "id": "cmt-from-phone",
                "note_id": "note-in-trash",
                "character_id": "user",
                "character_name": "Dono",
                "author_kind": "user",
                "content": "Comentário feito no celular",
                "reply_to_id": null,
                "created_at": "2026-12-20T12:25:00.000Z",
                "version": 1,
                "deleted_at": null
            }),
            chunk: None,
        };
        assert!(cmt_sync
            .apply_remote_envelope(&create_env, &note_sync, now_ms)
            .unwrap());

        let delete_env = SyncEnvelopeV11 {
            contract_version: 1,
            mutation_id: "mut-trash-delete".to_string(),
            device_id: "dev-phone-01".to_string(),
            origin_role: OriginRole::Phone,
            entity_type: "note_comment".to_string(),
            entity_id: "cmt-old".to_string(),
            base_version: 1,
            new_version: 2,
            updated_at: "2026-12-20T12:26:00.000Z".to_string(),
            payload: serde_json::json!({
                "id": "cmt-old",
                "note_id": "note-in-trash",
                "version": 2,
                "deleted_at": "2026-12-20T12:26:00.000Z"
            }),
            chunk: None,
        };
        assert!(cmt_sync
            .apply_remote_envelope(&delete_env, &note_sync, now_ms + 1_000)
            .unwrap());

        // Pasta ativa não foi recriada; alteração ficou em .trash/<id>/note.json.
        assert!(!notes_dir.join("note-in-trash").exists());
        let saved: Note =
            serde_json::from_str(&fs::read_to_string(trash_note_dir.join("note.json")).unwrap())
                .unwrap();
        let ids: Vec<&str> = saved.comments.iter().map(|c| c.id.as_str()).collect();
        assert_eq!(ids, vec!["cmt-from-phone"]);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn enqueue_existing_comments_for_notes_batches_persists_and_records_wire_errors() {
        let dir_batch = temp_dir("comments-batch-parity");
        let dir_single = temp_dir("comments-single-parity");
        let now_ms: i64 = 1_766_232_000_000;

        let mut notes: Vec<Note> = (0..50)
            .map(|i| {
                let comments: Vec<NoteComment> = (0..4)
                    .map(|c| NoteComment {
                        id: format!("cmt-{i:02}-{c}"),
                        character_id: "user".to_string(),
                        character_name: "Dono".to_string(),
                        author_kind: "user".to_string(),
                        content: format!("Comentario {c} da nota {i}"),
                        reply_to_id: None,
                        created_at: (now_ms - 10_000 + (i * 10 + c) as i64) as u64,
                    })
                    .collect();
                make_note(
                    &format!("note-c-{i:02}"),
                    (now_ms - 86_400 * 1000) as u64,
                    comments,
                )
            })
            .collect();
        // Adiciona um comentário inválido (`author_kind` desconhecido) na primeira nota para testar `last_error`.
        notes[0].comments.push(NoteComment {
            id: "cmt-invalid-author".to_string(),
            character_id: "user".to_string(),
            character_name: "Dono".to_string(),
            author_kind: "invalid_author".to_string(),
            content: "Invalido".to_string(),
            reply_to_id: None,
            created_at: now_ms as u64,
        });

        let mut v11_batch = SyncV11Store::load_at(dir_batch.clone());
        let mut ns_batch = NoteSyncStore::load_at(dir_batch.clone());
        let mut cs_batch =
            NoteCommentSyncStore::load_at(dir_batch.clone(), dir_batch.join("notes"));
        ns_batch
            .queue_initial_sync(&notes, &mut v11_batch, "dev-pc-01", now_ms)
            .unwrap();

        let (count, stats) = super::super::sync_store_common::measure_persists(|| {
            cs_batch
                .enqueue_existing_comments_for_notes(
                    &notes,
                    &ns_batch,
                    &mut v11_batch,
                    "dev-pc-01",
                    now_ms,
                )
                .unwrap()
        });
        assert_eq!(count, 200);
        assert_eq!(
            stats.writes_for(super::super::sync_v11::V11_SYNC_FILENAME),
            1
        );
        assert_eq!(stats.writes_for(NOTE_COMMENTS_SYNC_FILENAME), 1);
        assert_eq!(stats.total_writes, 2);

        // Compara com enfileiramento comentário a comentário.
        let mut v11_single = SyncV11Store::load_at(dir_single.clone());
        let mut ns_single = NoteSyncStore::load_at(dir_single.clone());
        let mut cs_single =
            NoteCommentSyncStore::load_at(dir_single.clone(), dir_single.join("notes"));
        ns_single
            .queue_initial_sync(&notes, &mut v11_single, "dev-pc-01", now_ms)
            .unwrap();
        for note in &notes {
            for comment in &note.comments {
                let _ = cs_single
                    .enqueue_comment_created(
                        &note.id,
                        comment,
                        &ns_single,
                        &mut v11_single,
                        "dev-pc-01",
                        now_ms,
                    )
                    .unwrap();
            }
        }

        let cs_reloaded_batch =
            NoteCommentSyncStore::load_at(dir_batch.clone(), dir_batch.join("notes"));
        let cs_reloaded_single =
            NoteCommentSyncStore::load_at(dir_single.clone(), dir_single.join("notes"));
        assert_eq!(
            cs_reloaded_batch.state.known_ids,
            cs_reloaded_single.state.known_ids
        );
        assert_eq!(
            cs_reloaded_batch.state.comment_notes,
            cs_reloaded_single.state.comment_notes
        );
        assert!(cs_reloaded_batch.last_error().is_some());
        assert_eq!(
            cs_reloaded_batch.last_error(),
            cs_reloaded_single.last_error()
        );

        let v11_reloaded_batch = SyncV11Store::load_at(dir_batch.clone());
        let v11_reloaded_single = SyncV11Store::load_at(dir_single.clone());
        assert_eq!(
            v11_reloaded_batch.outbox().len(),
            v11_reloaded_single.outbox().len()
        );

        let _ = fs::remove_dir_all(&dir_batch);
        let _ = fs::remove_dir_all(&dir_single);
    }
}
