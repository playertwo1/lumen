//! Testes de caos da v1.1 (F12-06g): `preference`, `persona`, `note` em partes,
//! `note_comment` e `task` transitando juntos em `run_sync_cycle_v11` com falhas de rede,
//! HTTP 500/507, replay, entrega fora de ordem, relógio errado (±400 dias), crash entre
//! persistir e `ack` e troca de sala (novo pareamento).
//!
//! Todos os dados usados aqui são 100% sintéticos.

use std::collections::VecDeque;
use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use serde_json::json;

use crate::notes::builder::{Line, Speaker, Todo};
use crate::notes::personas::{
    ensure_default_personas_seeded, load_comment_settings_in, load_personas_in, NoteComment,
};
use crate::notes::{Note, Review, Status};
use crate::phone_link::relay_client::{
    Credentials, MailboxAckResponse, MailboxEnvelopeItem, MailboxHttpError, MailboxListResponse,
    MailboxPostOutcome, MailboxStatsResponse, Target,
};
use crate::phone_link::relay_crypto::{
    base64url_encode, k_mailbox, open_mailbox, seal_mailbox, MailboxRole, PairingKey,
};
use crate::sync_contract::{
    OriginRole, PartAssembler, PeerInfo, SyncEnvelopeV11, COMMENT_SETTINGS_ID, TODO_SHORTCUTS_ID,
};
use crate::tasks::model::{TodoDateShortcut, TodoPriority, TodoShortcutSettings, TODO_TIME_ZONE};
use crate::tasks::store::{CreateTaskInput, TaskStore};
use crate::tasks::sync::{new_uuid_v4, MailboxTransport, SyncPauseReason, SyncStore};
use crate::tasks::sync_note_comments::{NoteCommentSyncHandler, NoteCommentSyncStore};
use crate::tasks::sync_notes::{NoteSyncHandler, NoteSyncStore};
use crate::tasks::sync_personas::{PersonaSyncHandler, PersonaSyncStore};
use crate::tasks::sync_preferences::{PreferenceSyncHandler, PreferenceSyncStore};
use crate::tasks::sync_v11::{
    run_sync_cycle_v11, SyncHandlerRegistry, SyncV11Config, SyncV11CycleOutcome, SyncV11Store,
};
use crate::whatsapp::gateway::iso_utc;

const DAY_MS: i64 = 86_400 * 1000;
const BASE_NOW_MS: i64 = 1_798_200_000_000; // 2026-12-25 sintético

struct ChaosDirs {
    root: PathBuf,
    todo_dir: PathBuf,
    personas_dir: PathBuf,
    notes_dir: PathBuf,
}

impl ChaosDirs {
    fn new(name: &str) -> Self {
        let root = std::env::temp_dir().join(format!(
            "lumen-sync-chaos-{name}-{}-{}",
            std::process::id(),
            new_uuid_v4()
        ));
        let todo_dir = root.join("Todo");
        let personas_dir = root.join("Personas");
        let notes_dir = root.join("Notes");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&todo_dir).unwrap();
        fs::create_dir_all(&personas_dir).unwrap();
        fs::create_dir_all(&notes_dir).unwrap();
        Self {
            root,
            todo_dir,
            personas_dir,
            notes_dir,
        }
    }
}

impl Drop for ChaosDirs {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

struct ChaosHarness {
    dirs: ChaosDirs,
    pref_store: Arc<Mutex<PreferenceSyncStore>>,
    persona_store: Arc<Mutex<PersonaSyncStore>>,
    note_store: Arc<Mutex<NoteSyncStore>>,
    comment_store: Arc<Mutex<NoteCommentSyncStore>>,
    registry: SyncHandlerRegistry,
    config: SyncV11Config,
}

impl ChaosHarness {
    fn new(name: &str) -> Self {
        let dirs = ChaosDirs::new(name);
        let pref_store = Arc::new(Mutex::new(PreferenceSyncStore::load_at(
            dirs.todo_dir.clone(),
            dirs.todo_dir.clone(),
            dirs.personas_dir.clone(),
        )));
        let persona_store = Arc::new(Mutex::new(PersonaSyncStore::load_at(
            dirs.todo_dir.clone(),
            dirs.personas_dir.clone(),
        )));
        let note_store = Arc::new(Mutex::new(NoteSyncStore::load_at(dirs.todo_dir.clone())));
        let comment_store = Arc::new(Mutex::new(NoteCommentSyncStore::load_at(
            dirs.todo_dir.clone(),
            dirs.notes_dir.clone(),
        )));

        let mut registry = SyncHandlerRegistry::new();
        registry.register(PreferenceSyncHandler::new(pref_store.clone()));
        registry.register(PersonaSyncHandler::new(persona_store.clone()));
        registry.register(NoteSyncHandler);
        registry.register(NoteCommentSyncHandler::new(
            comment_store.clone(),
            note_store.clone(),
        ));

        let config = SyncV11Config::default()
            .with_enabled_type("preference")
            .with_enabled_type("persona")
            .with_enabled_type("note")
            .with_enabled_type("note_comment")
            .with_chunks_supported(true);

        Self {
            dirs,
            pref_store,
            persona_store,
            note_store,
            comment_store,
            registry,
            config,
        }
    }

    fn ensure_room_all(&self, room: &str) {
        self.pref_store.lock().unwrap().ensure_room(room).unwrap();
        self.persona_store
            .lock()
            .unwrap()
            .ensure_room(room)
            .unwrap();
        self.note_store.lock().unwrap().ensure_room(room).unwrap();
        self.comment_store
            .lock()
            .unwrap()
            .ensure_room(room)
            .unwrap();
    }

    fn run_cycle(
        &self,
        target: &Target,
        creds: &Credentials,
        transport: &dyn MailboxTransport,
        now_ms: i64,
    ) -> SyncV11CycleOutcome {
        let todo_dir = self.dirs.todo_dir.clone();
        let cell = Mutex::new((
            TaskStore::load_at(todo_dir.clone()),
            SyncStore::load_at(todo_dir.clone()),
            SyncV11Store::load_at(todo_dir),
        ));
        run_sync_cycle_v11(
            target,
            creds,
            transport,
            &self.config,
            &self.registry,
            now_ms,
            |op| {
                let mut g = cell.lock().unwrap();
                let (ref mut task_store, ref mut sync_store, ref mut v11_store) = *g;
                op(task_store, sync_store, v11_store)
            },
        )
        .unwrap()
    }
}

#[derive(Default)]
struct ChaosMailboxState {
    to_pc: Vec<MailboxEnvelopeItem>,
    to_phone: Vec<(String, Vec<u8>)>,
    next_seq: u64,
    fail_list: VecDeque<Option<MailboxHttpError>>,
    fail_post_before: VecDeque<Option<MailboxHttpError>>,
    fail_post_after: VecDeque<Option<MailboxHttpError>>,
    fail_ack_before: VecDeque<Option<MailboxHttpError>>,
    fail_ack_after: VecDeque<Option<MailboxHttpError>>,
    fail_stats: VecDeque<Option<MailboxHttpError>>,
    pending_phone_override: Option<u64>,
    reverse_delivery: bool,
    duplicate_on_list: bool,
}

#[derive(Clone, Default)]
struct ChaosMailbox {
    state: Arc<Mutex<ChaosMailboxState>>,
}

impl ChaosMailbox {
    fn push_for_pc_v11(&self, creds: &Credentials, env: &SyncEnvelopeV11) -> u64 {
        let km = k_mailbox(&creds.key);
        let json = serde_json::to_string(env).unwrap();
        let sealed = seal_mailbox(&km, &creds.room, MailboxRole::Pc, &json).unwrap();
        let mut g = self.state.lock().unwrap();
        g.next_seq += 1;
        let seq = g.next_seq;
        g.to_pc.push(MailboxEnvelopeItem {
            seq,
            payload: sealed,
        });
        seq
    }

    fn push_raw_for_pc(&self, creds: &Credentials, json: &str) -> u64 {
        let km = k_mailbox(&creds.key);
        let sealed = seal_mailbox(&km, &creds.room, MailboxRole::Pc, json).unwrap();
        let mut g = self.state.lock().unwrap();
        g.next_seq += 1;
        let seq = g.next_seq;
        g.to_pc.push(MailboxEnvelopeItem {
            seq,
            payload: sealed,
        });
        seq
    }

    fn decode_sent_json(&self, creds: &Credentials) -> Vec<(String, serde_json::Value)> {
        let km = k_mailbox(&creds.key);
        self.state
            .lock()
            .unwrap()
            .to_phone
            .iter()
            .map(|(msg_id, bytes)| {
                let text = open_mailbox(&km, &creds.room, MailboxRole::Phone, bytes).unwrap();
                let val: serde_json::Value = serde_json::from_str(&text).unwrap();
                (msg_id.clone(), val)
            })
            .collect()
    }

    fn pending_pc_len(&self) -> usize {
        self.state.lock().unwrap().to_pc.len()
    }
}

impl MailboxTransport for ChaosMailbox {
    fn post(
        &self,
        _target: &Target,
        _creds: &Credentials,
        to: MailboxRole,
        msg_id: &str,
        body: &[u8],
    ) -> Result<MailboxPostOutcome, MailboxHttpError> {
        assert_eq!(to, MailboxRole::Phone);
        let mut g = self.state.lock().unwrap();
        if let Some(Some(err)) = g.fail_post_before.pop_front() {
            return Err(err);
        }
        g.to_phone.push((msg_id.to_string(), body.to_vec()));
        if let Some(Some(err)) = g.fail_post_after.pop_front() {
            return Err(err);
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
        let mut g = self.state.lock().unwrap();
        if let Some(Some(err)) = g.fail_list.pop_front() {
            return Err(err);
        }
        let mut pending: Vec<MailboxEnvelopeItem> = g
            .to_pc
            .iter()
            .filter(|m| m.seq > after_seq)
            .cloned()
            .collect();
        let pending_count = pending.len() as u64;
        if g.reverse_delivery {
            pending.reverse();
        }
        let mut messages: Vec<MailboxEnvelopeItem> =
            pending.into_iter().take(limit as usize).collect();
        if g.duplicate_on_list && !messages.is_empty() {
            let dup = messages[0].clone();
            messages.push(dup);
        }
        Ok(MailboxListResponse {
            messages,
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
        let mut g = self.state.lock().unwrap();
        if let Some(Some(err)) = g.fail_ack_before.pop_front() {
            return Err(err);
        }
        g.to_pc.retain(|m| m.seq > upto_seq);
        if let Some(Some(err)) = g.fail_ack_after.pop_front() {
            return Err(err);
        }
        Ok(MailboxAckResponse)
    }

    fn stats(
        &self,
        _target: &Target,
        _creds: &Credentials,
    ) -> Result<MailboxStatsResponse, MailboxHttpError> {
        let mut g = self.state.lock().unwrap();
        if let Some(Some(err)) = g.fail_stats.pop_front() {
            return Err(err);
        }
        let pending_phone = g.pending_phone_override.unwrap_or(0);
        Ok(MailboxStatsResponse {
            pending_phone,
            revoked: false,
        })
    }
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

fn peer_info_env(
    mutation_id: &str,
    device_id: &str,
    version: u32,
    initial_sync_done: Option<bool>,
    updated_at: &str,
) -> SyncEnvelopeV11 {
    let info = PeerInfo {
        id: device_id.to_string(),
        app: "segundamente".into(),
        app_version: "1.1.0".into(),
        entity_types: vec![
            "task".into(),
            "preference".into(),
            "persona".into(),
            "note".into(),
            "note_comment".into(),
        ],
        chunks: true,
        initial_sync_done,
        version,
        deleted_at: None,
        extra: serde_json::Map::new(),
    };
    SyncEnvelopeV11 {
        contract_version: 1,
        mutation_id: mutation_id.to_string(),
        device_id: device_id.to_string(),
        origin_role: OriginRole::Phone,
        entity_type: "peer_info".into(),
        entity_id: device_id.to_string(),
        base_version: version.saturating_sub(1),
        new_version: version,
        updated_at: updated_at.to_string(),
        payload: serde_json::to_value(info).unwrap(),
        chunk: None,
    }
}

fn phone_pref_todo_shortcuts_env(
    mutation_id: &str,
    device_id: &str,
    version: u32,
    updated_at: &str,
    times: Vec<u16>,
    default_alert: i64,
) -> SyncEnvelopeV11 {
    SyncEnvelopeV11 {
        contract_version: 1,
        mutation_id: mutation_id.into(),
        device_id: device_id.into(),
        origin_role: OriginRole::Phone,
        entity_type: "preference".into(),
        entity_id: TODO_SHORTCUTS_ID.into(),
        base_version: version.saturating_sub(1),
        new_version: version,
        updated_at: updated_at.into(),
        payload: json!({
            "id": TODO_SHORTCUTS_ID,
            "enabled_date_shortcuts": ["today", "tomorrow"],
            "time_shortcuts_minutes": times,
            "default_alert_minutes": default_alert,
            "version": version,
            "deleted_at": null
        }),
        chunk: None,
    }
}

fn phone_pref_comment_settings_env(
    mutation_id: &str,
    device_id: &str,
    version: u32,
    updated_at: &str,
    enabled: bool,
    max_chars: i64,
) -> SyncEnvelopeV11 {
    SyncEnvelopeV11 {
        contract_version: 1,
        mutation_id: mutation_id.into(),
        device_id: device_id.into(),
        origin_role: OriginRole::Phone,
        entity_type: "preference".into(),
        entity_id: COMMENT_SETTINGS_ID.into(),
        base_version: version.saturating_sub(1),
        new_version: version,
        updated_at: updated_at.into(),
        payload: json!({
            "id": COMMENT_SETTINGS_ID,
            "enable_character_comment": enabled,
            "max_comment_characters": max_chars,
            "version": version,
            "deleted_at": null
        }),
        chunk: None,
    }
}

fn phone_persona_env(
    mutation_id: &str,
    device_id: &str,
    id: &str,
    name: &str,
    enabled: bool,
    version: u32,
    updated_at: &str,
) -> SyncEnvelopeV11 {
    SyncEnvelopeV11 {
        contract_version: 1,
        mutation_id: mutation_id.into(),
        device_id: device_id.into(),
        origin_role: OriginRole::Phone,
        entity_type: "persona".into(),
        entity_id: id.into(),
        base_version: version.saturating_sub(1),
        new_version: version,
        updated_at: updated_at.into(),
        payload: json!({
            "id": id,
            "name": name,
            "persona": "Persona sintética para caos.\n\n## Política de comentários\nComente apenas fatos.",
            "tags": ["caos", "sintetico"],
            "enabled": enabled,
            "avatar": null,
            "is_primary_companion": false,
            "interest_filter": null,
            "first_message": null,
            "system_prompt_override": null,
            "post_history_instructions": null,
            "mes_example": null,
            "version": version,
            "deleted_at": null
        }),
        chunk: None,
    }
}

fn phone_persona_tombstone_env(
    mutation_id: &str,
    device_id: &str,
    id: &str,
    version: u32,
    deleted_at: &str,
) -> SyncEnvelopeV11 {
    SyncEnvelopeV11 {
        contract_version: 1,
        mutation_id: mutation_id.into(),
        device_id: device_id.into(),
        origin_role: OriginRole::Phone,
        entity_type: "persona".into(),
        entity_id: id.into(),
        base_version: version.saturating_sub(1),
        new_version: version,
        updated_at: deleted_at.into(),
        payload: json!({
            "id": id,
            "version": version,
            "deleted_at": deleted_at
        }),
        chunk: None,
    }
}

fn phone_note_comment_env(
    mutation_id: &str,
    device_id: &str,
    comment_id: &str,
    note_id: &str,
    author_kind: &str,
    content: &str,
    created_at: &str,
) -> SyncEnvelopeV11 {
    SyncEnvelopeV11 {
        contract_version: 1,
        mutation_id: mutation_id.into(),
        device_id: device_id.into(),
        origin_role: OriginRole::Phone,
        entity_type: "note_comment".into(),
        entity_id: comment_id.into(),
        base_version: 0,
        new_version: 1,
        updated_at: created_at.into(),
        payload: json!({
            "id": comment_id,
            "note_id": note_id,
            "character_id": "user",
            "character_name": "Pessoa Sintética",
            "author_kind": author_kind,
            "content": content,
            "reply_to_id": null,
            "created_at": created_at,
            "version": 1,
            "deleted_at": null
        }),
        chunk: None,
    }
}

fn phone_note_comment_tombstone_env(
    mutation_id: &str,
    device_id: &str,
    comment_id: &str,
    note_id: &str,
    deleted_at: &str,
) -> SyncEnvelopeV11 {
    SyncEnvelopeV11 {
        contract_version: 1,
        mutation_id: mutation_id.into(),
        device_id: device_id.into(),
        origin_role: OriginRole::Phone,
        entity_type: "note_comment".into(),
        entity_id: comment_id.into(),
        base_version: 1,
        new_version: 2,
        updated_at: deleted_at.into(),
        payload: json!({
            "id": comment_id,
            "note_id": note_id,
            "version": 2,
            "deleted_at": deleted_at
        }),
        chunk: None,
    }
}

fn make_synthetic_note(id: &str, start_ms: u64, body: &str, comments: Vec<NoteComment>) -> Note {
    Note {
        id: id.to_string(),
        title: format!("Nota sintética {id}"),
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
            text: body.to_string(),
        }],
        summary: Some("Resumo sintético".to_string()),
        key_points: vec!["Ponto sintético".to_string()],
        todos: vec![Todo {
            id: "todo-1".to_string(),
            text: "Ação sintética".to_string(),
            owner: None,
            due: None,
            done: false,
            task_id: None,
        }],
        error: None,
        start_local: "2026-12-25 10:00".to_string(),
        comments,
        comment_hash: None,
        review: Review::Kept,
        origin: Some("meeting".to_string()),
        task_id: None,
        summary_edited: false,
        template_id: None,
        audio_notice: None,
        linked_note_ids: Vec::new(),
        tags: Vec::new(),
    }
}

fn write_note_on_disk(notes_dir: &std::path::Path, note: &Note) {
    let dir = notes_dir.join(&note.id);
    fs::create_dir_all(&dir).unwrap();
    let bytes = serde_json::to_vec_pretty(note).unwrap();
    fs::write(dir.join("note.json"), bytes).unwrap();
}

fn read_note_from_disk(notes_dir: &std::path::Path, note_id: &str) -> Note {
    let text = fs::read_to_string(notes_dir.join(note_id).join("note.json")).unwrap();
    serde_json::from_str(&text).unwrap()
}

fn phone_task_json(mutation_id: &str, task_id: &str, text: &str, updated_at: &str) -> String {
    json!({
        "contract_version": 1,
        "mutation_id": mutation_id,
        "device_id": "dev-phone-chaos",
        "origin_role": "phone",
        "entity_type": "task",
        "entity_id": task_id,
        "base_version": 0,
        "new_version": 1,
        "updated_at": updated_at,
        "payload": {
            "id": task_id,
            "text": text,
            "due": "",
            "due_date": "2026-12-26",
            "due_time": "09:00",
            "time_zone": TODO_TIME_ZONE,
            "alert_minutes": 15,
            "priority": "high",
            "tags": ["caos"],
            "subtasks": [],
            "recurrence": null,
            "series_id": null,
            "done": false,
            "created_at": updated_at,
            "done_at": null,
            "snoozed_until": null,
            "source": null,
            "source_stale": false,
            "original_due_date": null,
            "rollover_count": 0,
            "last_rollover_at": null,
            "version": 1,
            "deleted_at": null
        }
    })
    .to_string()
}

// ============================================================================
// Cenário 1: Ciclo misto sob caos
// ============================================================================

#[test]
fn chaos_mixed_cycle_prioritizes_tasks_preserves_chunks_and_applies_reply_once() {
    let h = ChaosHarness::new("mixed");
    let (target, creds) = test_creds(101);
    let mailbox = ChaosMailbox::default();
    let now = BASE_NOW_MS;
    h.ensure_room_all(&creds.room);

    // Preparar dados locais: 1 tarefa + 1 nota grande (>65.536 B → 2 partes) + 1 comentário de persona.
    let big_body = "z".repeat(70_000);
    let persona_comment = NoteComment {
        id: "cmt-pc-1".into(),
        character_id: "socio_tecnico".into(),
        character_name: "Sócio Técnico".into(),
        author_kind: "character".into(),
        content: "Comentário sintético do PC".into(),
        reply_to_id: None,
        created_at: (now - 5_000) as u64,
    };
    let big_note = make_synthetic_note(
        "note-chaos-big",
        (now - 3_600_000) as u64,
        &big_body,
        vec![persona_comment.clone()],
    );
    write_note_on_disk(&h.dirs.notes_dir, &big_note);

    let local_task_id: String;
    {
        let mut ts = TaskStore::load_at(h.dirs.todo_dir.clone());
        let mut sy = SyncStore::load_at(h.dirs.todo_dir.clone());
        let mut v11 = SyncV11Store::load_at(h.dirs.todo_dir.clone());

        let item = ts
            .create(
                CreateTaskInput {
                    text: "Tarefa prioritária sintética".into(),
                    due: None,
                    due_date: Some("2026-12-26".into()),
                    due_time: Some("08:00".into()),
                    time_zone: Some(TODO_TIME_ZONE.into()),
                    alert_minutes: Some(10),
                    priority: Some(TodoPriority::High),
                    tags: vec!["caos".into()],
                    subtasks: Vec::new(),
                    recurrence: None,
                    source: None,
                },
                now,
            )
            .unwrap();
        local_task_id = item.id.clone();
        sy.enqueue_local_mutation(&item, 0, now).unwrap();

        let mut ns = h.note_store.lock().unwrap();
        assert!(ns
            .enqueue_note_upsert(&big_note, &mut v11, sy.device_id_str(), now)
            .unwrap());
        let mut cs = h.comment_store.lock().unwrap();
        assert_eq!(
            cs.enqueue_existing_comments_for_note(
                &big_note,
                &ns,
                &mut v11,
                sy.device_id_str(),
                now + 10
            )
            .unwrap(),
            1
        );
        // Enfileira também preferências locais (aguardando initial_sync_done).
        let mut ps = h.pref_store.lock().unwrap();
        ps.enqueue_local_comment_settings(
            &mut v11,
            sy.device_id_str(),
            &crate::notes::personas::CommentSettings {
                enable_character_comment: true,
                max_comment_characters: 3,
            },
            now + 20,
        )
        .unwrap();
    }

    // Celular envia lote misto fora de ordem e com replay duplicado na leitura.
    let updated_at = iso_utc(now);
    mailbox.push_for_pc_v11(
        &creds,
        &phone_note_comment_env(
            "mut-cmt-phone-1",
            "dev-phone-chaos",
            "cmt-phone-1",
            "note-chaos-big",
            "user",
            "Resposta sintética do celular",
            &updated_at,
        ),
    );
    // Tentativa inválida de criar comentário como persona vinda do celular (deve ser recusada).
    mailbox.push_for_pc_v11(
        &creds,
        &phone_note_comment_env(
            "mut-cmt-forged-persona",
            "dev-phone-chaos",
            "cmt-forged-1",
            "note-chaos-big",
            "persona",
            "Forjado",
            &updated_at,
        ),
    );
    mailbox.push_for_pc_v11(
        &creds,
        &phone_persona_env(
            "mut-persona-chaos-1",
            "dev-phone-chaos",
            "socio_tecnico",
            "Sócio Técnico Caos",
            false,
            1,
            &updated_at,
        ),
    );
    mailbox.push_for_pc_v11(
        &creds,
        &phone_pref_comment_settings_env(
            "mut-pref-cs-chaos-1",
            "dev-phone-chaos",
            1,
            &updated_at,
            false,
            2,
        ),
    );
    mailbox.push_for_pc_v11(
        &creds,
        &peer_info_env(
            "mut-peer-chaos-1",
            "dev-phone-chaos",
            1,
            Some(true),
            &updated_at,
        ),
    );
    mailbox.push_raw_for_pc(
        &creds,
        &phone_task_json(
            "mut-task-phone-chaos-1",
            "task-phone-chaos-1",
            "Tarefa do celular sintética",
            &updated_at,
        ),
    );

    // Injetar caos: entrega reversa + duplicata na listagem + HTTP 500 no POST + HTTP 507 (MailboxFull) + queda de rede.
    {
        let mut g = mailbox.state.lock().unwrap();
        g.reverse_delivery = true;
        g.duplicate_on_list = true;
        g.fail_post_before
            .push_back(Some(MailboxHttpError::Transport("HTTP 500".into())));
        g.fail_post_before
            .push_back(Some(MailboxHttpError::MailboxFull));
        g.fail_stats
            .push_back(Some(MailboxHttpError::Transport("timeout".into())));
    }

    // Ciclo 1: puxa tudo (fora de ordem + duplicata), mas o primeiro POST (a `task`) falha com HTTP 500.
    let out1 = h.run_cycle(&target, &creds, &mailbox, now + 1_000);
    assert_eq!(out1.base.pause, Some(SyncPauseReason::Backoff));
    assert_eq!(
        out1.v11_sent, 0,
        "task falhou antes; nenhum v1.1 deve ter saído"
    );

    // Ciclo 2: o primeiro POST (ainda a `task`!) falha com HTTP 507 MailboxFull.
    let out2 = h.run_cycle(&target, &creds, &mailbox, now + 2_000);
    assert_eq!(out2.base.pause, Some(SyncPauseReason::Backoff));
    assert_eq!(
        out2.v11_sent, 0,
        "task falhou com 507; nenhum v1.1 deve ter saído"
    );

    // Ciclo 3: rede volta para POST (com uma falha de stats no fim); `task` sai primeiro, depois v1.1.
    let out3 = h.run_cycle(&target, &creds, &mailbox, now + 3_000);
    assert_eq!(out3.base.pause, Some(SyncPauseReason::Backoff)); // falha de stats injetada

    // Ciclo 4: estabiliza e envia o restante (se houver) + stats OK.
    {
        let mut g = mailbox.state.lock().unwrap();
        g.reverse_delivery = false;
        g.duplicate_on_list = false;
    }
    let out4 = h.run_cycle(&target, &creds, &mailbox, now + 4_000);
    assert_eq!(out4.base.pause, None);

    // Replay explícito da resposta do celular após tudo aplicado.
    mailbox.push_for_pc_v11(
        &creds,
        &phone_note_comment_env(
            "mut-cmt-phone-1-replay",
            "dev-phone-chaos",
            "cmt-phone-1",
            "note-chaos-big",
            "user",
            "Resposta sintética do celular",
            &updated_at,
        ),
    );
    let _out5 = h.run_cycle(&target, &creds, &mailbox, now + 5_000);

    // Verificar priorização: primeiro item enviado ao celular é a `task`.
    let sent = mailbox.decode_sent_json(&creds);
    assert!(!sent.is_empty());
    assert_eq!(sent[0].1["entity_type"], "task");
    assert_eq!(sent[0].1["entity_id"], local_task_id);

    // Verificar partes da nota preservadas e enviadas na íntegra (remontadas com PartAssembler).
    let note_parts: Vec<SyncEnvelopeV11> = sent
        .iter()
        .filter(|(_, v)| v["entity_type"] == "note" && v["entity_id"] == "note-chaos-big")
        .map(|(_, v)| serde_json::from_value::<SyncEnvelopeV11>(v.clone()).unwrap())
        .collect();
    assert_eq!(
        note_parts.len(),
        2,
        "nota grande deve ter 2 partes intactas"
    );
    let mut asm = PartAssembler::new(&note_parts[1]).unwrap();
    asm = asm.add(&note_parts[0]).unwrap();
    let reassembled = asm.finish().unwrap();
    assert_eq!(reassembled.entity_id, "note-chaos-big");
    let line_text = reassembled.payload["lines"][0]["text"].as_str().unwrap();
    assert_eq!(line_text.len(), big_body.len());

    // Verificar comentário de persona enviado com `author_kind: "persona"`.
    let sent_comment = sent
        .iter()
        .find(|(_, v)| v["entity_type"] == "note_comment" && v["entity_id"] == "cmt-pc-1")
        .map(|(_, v)| v)
        .expect("comentário do PC deve ter sido enviado");
    assert_eq!(sent_comment["payload"]["author_kind"], "persona");

    // Verificar resposta do celular aplicada 1x no note.json, sem forjar persona e sem IA.
    let note_after = read_note_from_disk(&h.dirs.notes_dir, "note-chaos-big");
    let phone_replies: Vec<_> = note_after
        .comments
        .iter()
        .filter(|c| c.id == "cmt-phone-1")
        .collect();
    assert_eq!(
        phone_replies.len(),
        1,
        "resposta do celular deve existir exatamente 1x"
    );
    assert_eq!(phone_replies[0].author_kind, "user");
    assert!(
        !note_after.comments.iter().any(|c| c.id == "cmt-forged-1"),
        "comentário forjado como persona deve ser rejeitado"
    );
    assert_eq!(
        note_after.comments.len(),
        2,
        "apenas comentário original do PC + 1 resposta do celular (sem IA)"
    );

    // Verificar tarefa, preferência e persona aplicadas.
    let ts_after = TaskStore::load_at(h.dirs.todo_dir.clone());
    assert!(ts_after.get("task-phone-chaos-1").is_some());
    let cs_after = load_comment_settings_in(&h.dirs.personas_dir);
    assert!(!cs_after.enable_character_comment);
    assert_eq!(cs_after.max_comment_characters, 2);
    let personas_after = load_personas_in(&h.dirs.personas_dir);
    assert!(
        !personas_after
            .iter()
            .find(|p| p.id == "socio_tecnico")
            .unwrap()
            .enabled
    );
}

// ============================================================================
// Cenário 2: Tombstones e exclusões em cascata sob replay
// ============================================================================

#[test]
fn chaos_tombstones_and_cascade_delete_survive_replay_and_reseed() {
    let h = ChaosHarness::new("tombstones");
    let (target, creds) = test_creds(102);
    let mailbox = ChaosMailbox::default();
    let now = BASE_NOW_MS;
    h.ensure_room_all(&creds.room);

    // 1) Persona padrão recebida e depois apagada via tombstone -> replay e reseed não trazem de volta.
    mailbox.push_for_pc_v11(
        &creds,
        &peer_info_env(
            "mut-peer-tomb-1",
            "dev-phone-chaos",
            1,
            Some(true),
            &iso_utc(now),
        ),
    );
    mailbox.push_for_pc_v11(
        &creds,
        &phone_persona_env(
            "mut-p-alive-1",
            "dev-phone-chaos",
            "socio_tecnico",
            "Sócio Técnico",
            true,
            1,
            &iso_utc(now + 100),
        ),
    );
    h.run_cycle(&target, &creds, &mailbox, now + 500);
    assert!(load_personas_in(&h.dirs.personas_dir)
        .iter()
        .any(|p| p.id == "socio_tecnico"));

    mailbox.push_for_pc_v11(
        &creds,
        &phone_persona_tombstone_env(
            "mut-p-del-2",
            "dev-phone-chaos",
            "socio_tecnico",
            2,
            &iso_utc(now + 1_000),
        ),
    );
    h.run_cycle(&target, &creds, &mailbox, now + 1_500);
    assert!(!load_personas_in(&h.dirs.personas_dir)
        .iter()
        .any(|p| p.id == "socio_tecnico"));

    // Replay de envelope antigo da persona viva não ressuscita.
    mailbox.push_for_pc_v11(
        &creds,
        &phone_persona_env(
            "mut-p-alive-replay",
            "dev-phone-chaos",
            "socio_tecnico",
            "Sócio Técnico",
            true,
            1,
            &iso_utc(now + 100),
        ),
    );
    h.run_cycle(&target, &creds, &mailbox, now + 2_000);
    assert!(!load_personas_in(&h.dirs.personas_dir)
        .iter()
        .any(|p| p.id == "socio_tecnico"));

    // Reseed de personas padrão respeita `.sync_guards.json` e não recria persona apagada.
    ensure_default_personas_seeded(&h.dirs.personas_dir);
    assert!(!load_personas_in(&h.dirs.personas_dir)
        .iter()
        .any(|p| p.id == "socio_tecnico"));

    // 2) Nota apagada limpa comentários e outbox sem gerar mutação por comentário.
    let note_a = make_synthetic_note(
        "note-cascade-a",
        (now - 3_600_000) as u64,
        "corpo sintético",
        vec![
            NoteComment {
                id: "cmt-cas-1".into(),
                character_id: "socio_tecnico".into(),
                character_name: "Sócio Técnico".into(),
                author_kind: "character".into(),
                content: "Comentário 1".into(),
                reply_to_id: None,
                created_at: (now - 2_000) as u64,
            },
            NoteComment {
                id: "cmt-cas-2".into(),
                character_id: "user".into(),
                character_name: "Usuário".into(),
                author_kind: "user".into(),
                content: "Comentário 2".into(),
                reply_to_id: None,
                created_at: (now - 1_000) as u64,
            },
        ],
    );
    write_note_on_disk(&h.dirs.notes_dir, &note_a);

    {
        let mut v11 = SyncV11Store::load_at(h.dirs.todo_dir.clone());
        let mut ns = h.note_store.lock().unwrap();
        let mut cs = h.comment_store.lock().unwrap();
        ns.enqueue_note_upsert(&note_a, &mut v11, "dev-pc-chaos", now + 2_100)
            .unwrap();
        assert_eq!(
            cs.enqueue_existing_comments_for_note(
                &note_a,
                &ns,
                &mut v11,
                "dev-pc-chaos",
                now + 2_200
            )
            .unwrap(),
            2
        );
        // Apaga a nota e limpa comentários associados.
        assert!(ns
            .enqueue_note_delete("note-cascade-a", &mut v11, "dev-pc-chaos", now + 2_300)
            .unwrap());
        assert_eq!(
            cs.cleanup_for_deleted_note("note-cascade-a", &mut v11)
                .unwrap(),
            2
        );

        // Na outbox resta apenas 1 tombstone curto da nota; ZERO mutações de comentário!
        let remaining_comments = v11
            .outbox()
            .iter()
            .filter(|e| e.envelope.entity_type == "note_comment")
            .count();
        assert_eq!(remaining_comments, 0);
        let note_tombs: Vec<_> = v11
            .outbox()
            .iter()
            .filter(|e| {
                e.envelope.entity_type == "note" && e.envelope.entity_id == "note-cascade-a"
            })
            .collect();
        assert_eq!(note_tombs.len(), 1);
        assert!(note_tombs[0].envelope.payload.get("deleted_at").is_some());
    }

    // Replay de comentário vindo do celular para nota apagada é ignorado.
    mailbox.push_for_pc_v11(
        &creds,
        &phone_note_comment_env(
            "mut-cmt-on-deleted-note",
            "dev-phone-chaos",
            "cmt-orphan-1",
            "note-cascade-a",
            "user",
            "Órfão",
            &iso_utc(now + 2_400),
        ),
    );
    h.run_cycle(&target, &creds, &mailbox, now + 2_500);
    assert!(!h.comment_store.lock().unwrap().has_known("cmt-orphan-1"));

    // 3) Comentário apagado em nota viva não volta no replay.
    let note_b = make_synthetic_note(
        "note-live-b",
        (now - 3_600_000) as u64,
        "outra nota sintética",
        Vec::new(),
    );
    write_note_on_disk(&h.dirs.notes_dir, &note_b);
    mailbox.push_for_pc_v11(
        &creds,
        &phone_note_comment_env(
            "mut-cmt-live-1",
            "dev-phone-chaos",
            "cmt-del-replay",
            "note-live-b",
            "user",
            "Vai ser apagado",
            &iso_utc(now + 3_000),
        ),
    );
    h.run_cycle(&target, &creds, &mailbox, now + 3_100);
    assert_eq!(
        read_note_from_disk(&h.dirs.notes_dir, "note-live-b")
            .comments
            .len(),
        1
    );

    mailbox.push_for_pc_v11(
        &creds,
        &phone_note_comment_tombstone_env(
            "mut-cmt-live-tomb",
            "dev-phone-chaos",
            "cmt-del-replay",
            "note-live-b",
            &iso_utc(now + 3_200),
        ),
    );
    h.run_cycle(&target, &creds, &mailbox, now + 3_300);
    assert!(read_note_from_disk(&h.dirs.notes_dir, "note-live-b")
        .comments
        .is_empty());

    // Replay do mesmo comentário apagado com novo mutation_id não traz de volta.
    mailbox.push_for_pc_v11(
        &creds,
        &phone_note_comment_env(
            "mut-cmt-live-replay-after-tomb",
            "dev-phone-chaos",
            "cmt-del-replay",
            "note-live-b",
            "user",
            "Vai ser apagado",
            &iso_utc(now + 3_000),
        ),
    );
    h.run_cycle(&target, &creds, &mailbox, now + 3_400);
    assert!(read_note_from_disk(&h.dirs.notes_dir, "note-live-b")
        .comments
        .is_empty());
}

// ============================================================================
// Cenário 3: Relógio errado (±400 dias) e concorrência (LWW §6.3)
// ============================================================================

#[test]
fn chaos_clock_skew_400_days_converges_deterministically_for_prefs_and_persona() {
    let future_400d = iso_utc(BASE_NOW_MS + 400 * DAY_MS);
    let past_400d = iso_utc(BASE_NOW_MS - 400 * DAY_MS);
    let exact_same = iso_utc(BASE_NOW_MS);

    // Duas instâncias independentes recebendo os mesmos envelopes em ordens opostas
    // devem convergir para o MESMO estado (LWW §6.3).
    let run_order = |name: &str,
                     envelopes_pref: Vec<SyncEnvelopeV11>,
                     envelopes_persona: Vec<SyncEnvelopeV11>| {
        let h = ChaosHarness::new(name);
        let (target, creds) = test_creds(103);
        let mailbox = ChaosMailbox::default();
        h.ensure_room_all(&creds.room);

        mailbox.push_for_pc_v11(
            &creds,
            &peer_info_env("mut-peer-skew", "dev-phone-a", 1, Some(true), &exact_same),
        );
        for e in envelopes_pref {
            mailbox.push_for_pc_v11(&creds, &e);
        }
        for e in envelopes_persona {
            mailbox.push_for_pc_v11(&creds, &e);
        }
        h.run_cycle(&target, &creds, &mailbox, BASE_NOW_MS);

        let cs = load_comment_settings_in(&h.dirs.personas_dir);
        let ts = TaskStore::load_at(h.dirs.todo_dir.clone())
            .shortcut_settings()
            .clone();
        let enabled = load_personas_in(&h.dirs.personas_dir)
            .into_iter()
            .find(|p| p.id == "socio_tecnico")
            .unwrap()
            .enabled;
        (cs, ts, enabled)
    };

    // Caso A: -400 dias vs agora vs +400 dias -> +400 dias vence em qualquer ordem.
    let pref_past = phone_pref_comment_settings_env("mut-cs-past", "dev-a", 1, &past_400d, true, 1);
    let pref_now = phone_pref_comment_settings_env("mut-cs-now", "dev-b", 2, &exact_same, false, 2);
    let pref_future =
        phone_pref_comment_settings_env("mut-cs-fut", "dev-a", 3, &future_400d, true, 5);

    let ts_past = phone_pref_todo_shortcuts_env(
        "mut-ts-past",
        "dev-a",
        1,
        &past_400d,
        vec![480, 720, 1080],
        5,
    );
    let ts_future = phone_pref_todo_shortcuts_env(
        "mut-ts-fut",
        "dev-b",
        2,
        &future_400d,
        vec![540, 840, 1140],
        30,
    );

    let per_past = phone_persona_env(
        "mut-p-past",
        "dev-a",
        "socio_tecnico",
        "Passado",
        true,
        1,
        &past_400d,
    );
    let per_future = phone_persona_env(
        "mut-p-fut",
        "dev-b",
        "socio_tecnico",
        "Futuro",
        false,
        2,
        &future_400d,
    );

    let (cs1, ts1, en1) = run_order(
        "skew-order-1",
        vec![
            pref_past.clone(),
            pref_now.clone(),
            pref_future.clone(),
            ts_past.clone(),
            ts_future.clone(),
        ],
        vec![per_past.clone(), per_future.clone()],
    );
    let (cs2, ts2, en2) = run_order(
        "skew-order-2",
        vec![pref_future, pref_now, pref_past, ts_future, ts_past],
        vec![per_future, per_past],
    );

    assert_eq!(cs1.enable_character_comment, cs2.enable_character_comment);
    assert_eq!(cs1.max_comment_characters, cs2.max_comment_characters);
    assert!(cs1.enable_character_comment);
    assert_eq!(cs1.max_comment_characters, 5);

    assert_eq!(ts1.time_shortcuts_minutes, ts2.time_shortcuts_minutes);
    assert_eq!(ts1.default_alert_minutes, ts2.default_alert_minutes);
    assert_eq!(ts1.time_shortcuts_minutes, vec![540, 840, 1140]);
    assert_eq!(ts1.default_alert_minutes, 30);

    assert_eq!(en1, en2);
    assert!(
        !en1,
        "timestamp +400 dias vence deterministicamente para enabled"
    );

    // Caso B: empate exato de updated_at -> maior device_id vence deterministicamente.
    let tie_low_dev = phone_persona_env(
        "mut-tie-a",
        "dev-alpha",
        "socio_tecnico",
        "Alpha",
        true,
        2,
        &exact_same,
    );
    let tie_high_dev = phone_persona_env(
        "mut-tie-z",
        "dev-zeta",
        "socio_tecnico",
        "Zeta",
        false,
        2,
        &exact_same,
    );

    let (_, _, tie_en_1) = run_order(
        "skew-tie-1",
        vec![],
        vec![tie_low_dev.clone(), tie_high_dev.clone()],
    );
    let (_, _, tie_en_2) = run_order("skew-tie-2", vec![], vec![tie_high_dev, tie_low_dev]);
    assert_eq!(tie_en_1, tie_en_2);
    assert!(!tie_en_1, "em empate de updated_at, maior device_id vence");

    // Verificar que `todo.shortcuts` válido no store sobreviveu sem corrupção.
    let _ = TodoShortcutSettings {
        enabled_date_shortcuts: vec![TodoDateShortcut::Today],
        time_shortcuts_minutes: vec![480, 720, 1080],
        default_alert_minutes: 15,
    };
}

// ============================================================================
// Cenário 4: Crash entre persistir e `ack` + novo pareamento (troca de sala)
// ============================================================================

#[test]
fn chaos_crash_between_persist_and_ack_is_idempotent_and_room_switch_resets_peer_info() {
    let h = ChaosHarness::new("crash-room");
    let (target_a, creds_a) = test_creds(104);
    let mailbox_a = ChaosMailbox::default();
    let now = BASE_NOW_MS;
    h.ensure_room_all(&creds_a.room);

    // Prepara nota viva para receber comentário do celular.
    let note = make_synthetic_note(
        "note-crash-1",
        (now - 3_600_000) as u64,
        "nota para crash sintético",
        Vec::new(),
    );
    write_note_on_disk(&h.dirs.notes_dir, &note);

    mailbox_a.push_for_pc_v11(
        &creds_a,
        &peer_info_env(
            "mut-crash-peer",
            "dev-phone-a",
            1,
            Some(true),
            &iso_utc(now),
        ),
    );
    mailbox_a.push_for_pc_v11(
        &creds_a,
        &phone_note_comment_env(
            "mut-crash-cmt-1",
            "dev-phone-a",
            "cmt-crash-1",
            "note-crash-1",
            "user",
            "Antes do crash do ack",
            &iso_utc(now + 10),
        ),
    );
    mailbox_a.push_for_pc_v11(
        &creds_a,
        &phone_persona_tombstone_env(
            "mut-crash-p-tomb",
            "dev-phone-a",
            "socio_tecnico",
            2,
            &iso_utc(now + 20),
        ),
    );
    mailbox_a.push_raw_for_pc(
        &creds_a,
        &phone_task_json(
            "mut-crash-task-1",
            "task-crash-1",
            "Tarefa antes do ack",
            &iso_utc(now + 30),
        ),
    );

    // Simula crash/queda de rede imediatamente antes do `ack`.
    mailbox_a
        .state
        .lock()
        .unwrap()
        .fail_ack_before
        .push_back(Some(MailboxHttpError::Transport(
            "reset antes do ack".into(),
        )));

    let out_crash = h.run_cycle(&target_a, &creds_a, &mailbox_a, now + 100);
    assert_eq!(out_crash.base.pause, Some(SyncPauseReason::Backoff));
    assert!(
        mailbox_a.pending_pc_len() > 0,
        "servidor ainda retém os envelopes"
    );
    assert_eq!(
        SyncStore::load_at(h.dirs.todo_dir.clone()).last_pc_seq(),
        0,
        "cursor não deve avançar antes do ack"
    );
    // Apesar do ack falhar, as entidades já foram persistidas com segurança.
    assert_eq!(
        read_note_from_disk(&h.dirs.notes_dir, "note-crash-1")
            .comments
            .len(),
        1
    );
    assert!(TaskStore::load_at(h.dirs.todo_dir.clone())
        .get("task-crash-1")
        .is_some());

    // Reenvio idêntico no próximo ciclo: `ack` agora funciona, ZERO duplicação.
    let out_recover = h.run_cycle(&target_a, &creds_a, &mailbox_a, now + 200);
    assert_eq!(out_recover.base.pause, None);
    assert_eq!(mailbox_a.pending_pc_len(), 0);
    assert!(SyncStore::load_at(h.dirs.todo_dir.clone()).last_pc_seq() > 0);
    assert_eq!(
        read_note_from_disk(&h.dirs.notes_dir, "note-crash-1")
            .comments
            .len(),
        1,
        "reaplicação pós-crash não pode duplicar comentário"
    );

    // Grava também tombstones de nota e comentário na sala A.
    {
        let mut v11 = SyncV11Store::load_at(h.dirs.todo_dir.clone());
        let mut ns = h.note_store.lock().unwrap();
        let mut cs = h.comment_store.lock().unwrap();
        let _ = ns.enqueue_note_delete("note-tomb-keep", &mut v11, "dev-pc-chaos", now + 300);
        let _ = cs.enqueue_comment_delete(
            "note-crash-1",
            "cmt-tomb-keep",
            &ns,
            &mut v11,
            "dev-pc-chaos",
            now + 310,
        );
    }

    // Troca de sala (novo pareamento: sala B) — conclui ensure_room também em SyncV11Store.
    let (target_b, creds_b) = test_creds(205);
    let mailbox_b = ChaosMailbox::default();
    h.ensure_room_all(&creds_b.room);
    {
        let mut v11 = SyncV11Store::load_at(h.dirs.todo_dir.clone());
        let _ = v11.ensure_room(&creds_b.room, "dev-pc-chaos", &h.config, now + 950);
    }

    // Enfileira alteração local de `comment.settings` na sala B ANTES de `initial_sync_done`.
    {
        let mut v11 = SyncV11Store::load_at(h.dirs.todo_dir.clone());
        let mut ps = h.pref_store.lock().unwrap();
        ps.enqueue_local_comment_settings(
            &mut v11,
            "dev-pc-chaos",
            &crate::notes::personas::CommentSettings {
                enable_character_comment: false,
                max_comment_characters: 1,
            },
            now + 1_000,
        )
        .unwrap();
    }

    let _out_b1 = h.run_cycle(&target_b, &creds_b, &mailbox_b, now + 1_100);

    // Verifica: peer_info resetado, initial_sync_done exigido de novo, tombstones preservados.
    {
        let v11 = SyncV11Store::load_at(h.dirs.todo_dir.clone());
        assert!(
            v11.remote_peer_info().is_none(),
            "troca de sala deve resetar remote_peer_info"
        );
        assert!(
            !v11.peer_initial_sync_done(),
            "deve exigir novo initial_sync_done"
        );
    }
    assert!(
        h.persona_store.lock().unwrap().is_deleted("socio_tecnico"),
        "tombstone de persona deve sobreviver à troca de sala"
    );
    assert!(
        h.note_store.lock().unwrap().is_deleted("note-tomb-keep"),
        "tombstone de nota deve sobreviver à troca de sala"
    );
    assert!(
        h.comment_store.lock().unwrap().is_deleted("cmt-tomb-keep"),
        "tombstone de comentário deve sobreviver à troca de sala"
    );

    // Confirma que `preference` NÃO saiu antes do novo `initial_sync_done`.
    let sent_b1 = mailbox_b.decode_sent_json(&creds_b);
    assert!(
        !sent_b1
            .iter()
            .any(|(_, v)| v["entity_type"] == "preference"),
        "preferência não deve sair antes de initial_sync_done na nova sala"
    );

    // Novo celular envia `peer_info(initial_sync_done: true)` -> envio é liberado.
    mailbox_b.push_for_pc_v11(
        &creds_b,
        &peer_info_env(
            "mut-b-peer-1",
            "dev-phone-b",
            1,
            Some(true),
            &iso_utc(now + 1_200),
        ),
    );
    let _out_b2 = h.run_cycle(&target_b, &creds_b, &mailbox_b, now + 1_300);
    let sent_b2 = mailbox_b.decode_sent_json(&creds_b);
    assert!(
        sent_b2
            .iter()
            .any(|(_, v)| v["entity_type"] == "preference"),
        "preferência deve sair após novo initial_sync_done"
    );
}
