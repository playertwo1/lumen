//! Testes de integração da ligação real do sync v1.1 no Lumen (F12-06h).
//!
//! Exercitam EXATAMENTE a montagem de produção (`SyncV11Bundle` + `execute_sync_cycle_v11`)
//! com transporte em memória e diretórios temporários, usando apenas dados sintéticos.

use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::notes::builder::{Line, Speaker, Todo};
use crate::notes::personas::{
    append_persona_memory_in, ensure_default_personas_seeded, load_personas_in,
    load_sync_guards_in, merge_imported_with_guards, reset_default_personas_in, save_personas_in,
    save_sync_guards_in, NoteComment, PersonaProfile, PersonaSyncGuards,
};
use crate::notes::{Note, RemoteNoteOp, Review, Status};
use crate::phone_link::relay_client::{
    Credentials, MailboxAckResponse, MailboxEnvelopeItem, MailboxHttpError, MailboxListResponse,
    MailboxPostOutcome, MailboxStatsResponse, Target,
};
use crate::phone_link::relay_crypto::{
    base64url_encode, k_mailbox, open_mailbox, seal_mailbox, MailboxRole, PairingKey,
};
use crate::sync_contract::{OriginRole, PeerInfo, SyncEnvelopeV11, TODO_SHORTCUTS_ID};
use crate::tasks::model::{TodoDateShortcut, TodoPriority, TodoShortcutSettings};
use crate::tasks::store::{CreateTaskInput, TaskStore};
use crate::tasks::sync::{new_uuid_v4, MailboxTransport, SyncPauseReason, SyncStore};
use crate::tasks::sync_v11::SyncV11Store;
use crate::tasks::{LocalState, SyncGate, SyncV11Bundle, SyncV11CycleOutcome, SyncV11DirtyFlags};
use crate::whatsapp::gateway::iso_utc;

/// Ciclo de produção, juntando o que cada lote publicou.
fn execute_sync_cycle_v11(
    local: &Mutex<LocalState>,
    bundle: &SyncV11Bundle,
    target: &Target,
    creds: &Credentials,
    transport: &dyn MailboxTransport,
    notes: &[Note],
    now_ms: i64,
) -> Result<(SyncV11CycleOutcome, SyncV11DirtyFlags), String> {
    let all = Mutex::new(SyncV11DirtyFlags::default());
    let publish = |dirty: SyncV11DirtyFlags| {
        let mut all = all.lock().unwrap();
        all.shortcuts_changed |= dirty.shortcuts_changed;
        all.personas_changed |= dirty.personas_changed;
        all.conversations_changed |= dirty.conversations_changed;
        all.memory_changed |= dirty.memory_changed;
        all.note_ops.extend(dirty.note_ops);
    };
    let outcome = crate::tasks::execute_sync_cycle_v11(
        local, bundle, target, creds, transport, notes, now_ms, &publish,
    )?;
    let dirty = all.lock().unwrap().clone();
    Ok((outcome, dirty))
}

const DAY_MS: i64 = 86_400 * 1000;
const NOW_MS: i64 = 1_798_200_000_000; // 2026-12-25 sintético

struct TestDirs {
    root: PathBuf,
    todo_dir: PathBuf,
    personas_dir: PathBuf,
    notes_dir: PathBuf,
}

impl TestDirs {
    fn new(name: &str) -> Self {
        let root = std::env::temp_dir().join(format!(
            "lumen-f12-06h-{name}-{}-{}",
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

impl Drop for TestDirs {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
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

#[derive(Default)]
struct FakeMailboxState {
    to_pc: Vec<MailboxEnvelopeItem>,
    to_phone: Vec<(String, Vec<u8>)>,
    next_seq: u64,
    revoked: bool,
    fail_stats_once: bool,
    acks: Vec<u64>,
}

#[derive(Clone, Default)]
struct FakeMailbox {
    state: Arc<Mutex<FakeMailboxState>>,
}

impl FakeMailbox {
    fn push_to_pc(&self, creds: &Credentials, env: &SyncEnvelopeV11) {
        let km = k_mailbox(&creds.key);
        let json = serde_json::to_string(env).unwrap();
        let sealed = seal_mailbox(&km, &creds.room, MailboxRole::Pc, &json).unwrap();
        let mut s = self.state.lock().unwrap();
        s.next_seq += 1;
        let seq = s.next_seq;
        s.to_pc.push(MailboxEnvelopeItem {
            seq,
            payload: sealed,
        });
    }

    fn take_sent_to_phone(&self, creds: &Credentials) -> Vec<Value> {
        let km = k_mailbox(&creds.key);
        let raw = std::mem::take(&mut self.state.lock().unwrap().to_phone);
        raw.into_iter()
            .map(|(_, bytes)| {
                let text = open_mailbox(&km, &creds.room, MailboxRole::Phone, &bytes).unwrap();
                serde_json::from_str::<Value>(&text).unwrap()
            })
            .collect()
    }

    fn sent_to_phone_peek(&self, creds: &Credentials) -> Vec<Value> {
        let km = k_mailbox(&creds.key);
        let raw = self.state.lock().unwrap().to_phone.clone();
        raw.into_iter()
            .map(|(_, bytes)| {
                let text = open_mailbox(&km, &creds.room, MailboxRole::Phone, &bytes).unwrap();
                serde_json::from_str::<Value>(&text).unwrap()
            })
            .collect()
    }
}

impl MailboxTransport for FakeMailbox {
    fn post(
        &self,
        _target: &Target,
        _creds: &Credentials,
        _to: MailboxRole,
        msg_id: &str,
        body: &[u8],
    ) -> Result<MailboxPostOutcome, MailboxHttpError> {
        let mut s = self.state.lock().unwrap();
        if s.revoked {
            return Err(MailboxHttpError::Revoked);
        }
        s.to_phone.push((msg_id.to_string(), body.to_vec()));
        Ok(MailboxPostOutcome)
    }

    fn list(
        &self,
        _target: &Target,
        _creds: &Credentials,
        _for_role: MailboxRole,
        after_seq: u64,
        _limit: u32,
    ) -> Result<MailboxListResponse, MailboxHttpError> {
        let s = self.state.lock().unwrap();
        if s.revoked {
            return Err(MailboxHttpError::Revoked);
        }
        let messages: Vec<_> = s
            .to_pc
            .iter()
            .filter(|m| m.seq > after_seq)
            .cloned()
            .collect();
        Ok(MailboxListResponse {
            messages,
            pending_count: 0,
        })
    }

    fn ack(
        &self,
        _target: &Target,
        _creds: &Credentials,
        _for_role: MailboxRole,
        upto_seq: u64,
    ) -> Result<MailboxAckResponse, MailboxHttpError> {
        self.state.lock().unwrap().acks.push(upto_seq);
        Ok(MailboxAckResponse)
    }

    fn stats(
        &self,
        _target: &Target,
        _creds: &Credentials,
    ) -> Result<MailboxStatsResponse, MailboxHttpError> {
        let mut s = self.state.lock().unwrap();
        if s.fail_stats_once {
            s.fail_stats_once = false;
            return Err(MailboxHttpError::Transport("timeout simulado".into()));
        }
        if s.revoked {
            return Ok(MailboxStatsResponse {
                pending_phone: 0,
                revoked: true,
            });
        }
        Ok(MailboxStatsResponse {
            pending_phone: 0,
            revoked: false,
        })
    }
}

fn peer_info_env(
    version: u32,
    entity_types: &[&str],
    chunks: bool,
    initial_sync_done: Option<bool>,
) -> SyncEnvelopeV11 {
    let info = PeerInfo {
        id: "phone-synth-1".into(),
        app: "segundamente".into(),
        app_version: "1.1.0".into(),
        entity_types: entity_types.iter().map(|s| s.to_string()).collect(),
        chunks,
        initial_sync_done,
        version,
        deleted_at: None,
        extra: serde_json::Map::new(),
    };
    SyncEnvelopeV11 {
        contract_version: 1,
        mutation_id: new_uuid_v4(),
        device_id: "phone-synth-1".into(),
        origin_role: OriginRole::Phone,
        entity_type: "peer_info".into(),
        entity_id: "phone-synth-1".into(),
        base_version: version.saturating_sub(1),
        new_version: version,
        updated_at: iso_utc(NOW_MS),
        payload: serde_json::to_value(info).unwrap(),
        chunk: None,
    }
}

fn make_note(id: &str, start_ms: u64, review: Review, comments: Vec<NoteComment>) -> Note {
    Note {
        id: id.into(),
        title: format!("Reunião sintética {id}"),
        title_edited: false,
        start: start_ms,
        end: Some(start_ms + 60_000),
        app: Some("Meet".into()),
        status: Status::Ready,
        speakers: vec![Speaker {
            id: "s1".into(),
            name: "Pessoa A".into(),
            color: 0,
            is_me: true,
        }],
        lines: vec![Line {
            id: "l1".into(),
            speaker: "s1".into(),
            start: 0.0,
            end: 2.0,
            text: "Texto sintético de teste.".into(),
        }],
        summary: Some("Resumo sintético.".into()),
        key_points: vec!["Ponto 1".into()],
        todos: vec![Todo {
            id: "t1".into(),
            text: "Ação sintética".into(),
            owner: None,
            due: None,
            done: false,
            task_id: None,
        }],
        error: None,
        start_local: "2026-12-25 10:00".into(),
        comments,
        comment_hash: None,
        review,
        origin: Some("meeting".into()),
        tags: Vec::new(),
        task_id: None,
        summary_edited: false,
        template_id: None,
        audio_notice: None,
        linked_note_ids: Vec::new(),
        deleted_at: None,
    }
}

fn write_note_to_disk(notes_dir: &std::path::Path, note: &Note) {
    let dir = notes_dir.join(&note.id);
    fs::create_dir_all(&dir).unwrap();
    let bytes = serde_json::to_vec_pretty(note).unwrap();
    fs::write(dir.join("note.json"), bytes).unwrap();
}

fn synth_persona(id: &str, name: &str, enabled: bool, primary: bool) -> PersonaProfile {
    PersonaProfile {
        id: id.into(),
        name: name.into(),
        role: Some("papel sintético".into()),
        identity: "Identidade sintética.".into(),
        user_profile: String::new(),
        rules: "Regras sintéticas.".into(),
        persona: "Personalidade sintética.".into(),
        system_prompt_override: None,
        post_history_instructions: None,
        mes_example: None,
        tags: vec!["teste".into()],
        interest_filter: None,
        avatar: None,
        first_message: None,
        is_primary_companion: primary,
        enabled,
        color: "#6C5CE7".into(),
    }
}

fn phone_persona_env(
    id: &str,
    name: &str,
    version: u32,
    enabled: bool,
    updated_ms: i64,
) -> SyncEnvelopeV11 {
    SyncEnvelopeV11 {
        contract_version: 1,
        mutation_id: new_uuid_v4(),
        device_id: "phone-synth-1".into(),
        origin_role: OriginRole::Phone,
        entity_type: "persona".into(),
        entity_id: id.into(),
        base_version: version.saturating_sub(1),
        new_version: version,
        updated_at: iso_utc(updated_ms),
        payload: json!({
            "id": id,
            "name": name,
            "persona": "Texto vindo do celular.",
            "tags": ["celular"],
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

fn build_prod_pair(dirs: &TestDirs) -> (Mutex<LocalState>, SyncV11Bundle) {
    let local = Mutex::new(LocalState {
        store: TaskStore::load_at(dirs.todo_dir.clone()),
        sync: SyncStore::load_at(dirs.todo_dir.clone()),
        v11: SyncV11Store::load_at(dirs.todo_dir.clone()),
    });
    let bundle = SyncV11Bundle::load_at(
        dirs.todo_dir.clone(),
        dirs.todo_dir.clone(),
        dirs.personas_dir.clone(),
        dirs.notes_dir.clone(),
    );
    (local, bundle)
}

#[test]
fn wiring_initial_notes_and_comments_order_and_payload_dedup() {
    let dirs = TestDirs::new("initial-notes");
    let (target, creds) = test_creds(11);
    let (local, bundle) = build_prod_pair(&dirs);
    let mailbox = FakeMailbox::default();

    // Par anuncia suporte completo (inclusive `note` e `note_comment`).
    mailbox.push_to_pc(
        &creds,
        &peer_info_env(
            1,
            &["task", "preference", "persona", "note", "note_comment"],
            true,
            Some(true),
        ),
    );

    let recent = make_note(
        "note-recent",
        (NOW_MS - 5 * DAY_MS) as u64,
        Review::Pending,
        vec![NoteComment {
            id: "c-persona-1".into(),
            character_id: "socio_tecnico".into(),
            character_name: "Sócio Técnico".into(),
            author_kind: "character".into(), // legado -> deve sair como "persona"
            content: "Comentário sintético.".into(),
            reply_to_id: None,
            created_at: (NOW_MS - 4 * DAY_MS) as u64,
        }],
    );
    let old = make_note(
        "note-old",
        (NOW_MS - 45 * DAY_MS) as u64,
        Review::Kept,
        Vec::new(),
    );
    write_note_to_disk(&dirs.notes_dir, &recent);
    write_note_to_disk(&dirs.notes_dir, &old);

    let (outcome, _dirty) = execute_sync_cycle_v11(
        &local,
        &bundle,
        &target,
        &creds,
        &mailbox,
        &[recent.clone(), old],
        NOW_MS,
    )
    .unwrap();

    assert!(outcome.peer_info_updated);
    let sent = mailbox.take_sent_to_phone(&creds);
    let types: Vec<&str> = sent
        .iter()
        .map(|v| v["entity_type"].as_str().unwrap())
        .collect();
    assert_eq!(types, vec!["peer_info", "note", "note_comment"]);
    assert_eq!(sent[1]["entity_id"], "note-recent");
    assert_eq!(sent[2]["entity_id"], "c-persona-1");
    assert_eq!(sent[2]["payload"]["author_kind"], "persona");

    // Mudança apenas em campos locais (§9.6) não pode reenviar a nota.
    let mut local_only_edited = recent;
    local_only_edited.review = Review::Archived;
    local_only_edited.comment_hash = Some("hash-novo".into());
    {
        let mut l = local.lock().unwrap();
        let LocalState { sync, v11, .. } = &mut *l;
        let dev_id = sync.device_id_str().to_string();
        let mut ns = bundle.note_store.lock().unwrap();
        let enqueued = ns
            .enqueue_note_upsert(&local_only_edited, v11, &dev_id, NOW_MS + 1000)
            .unwrap();
        assert!(
            !enqueued,
            "campo local não deve gerar novo envelope de nota"
        );
    }
}

#[test]
fn wiring_pc_waits_for_peer_initial_sync_done_before_sending_preference_and_persona() {
    let dirs = TestDirs::new("wait-initial");
    let (target, creds) = test_creds(12);
    let (local, bundle) = build_prod_pair(&dirs);
    let mailbox = FakeMailbox::default();

    // Par anuncia preference/persona, mas ainda com initial_sync_done = false.
    mailbox.push_to_pc(
        &creds,
        &peer_info_env(1, &["task", "preference", "persona"], true, Some(false)),
    );
    execute_sync_cycle_v11(&local, &bundle, &target, &creds, &mailbox, &[], NOW_MS).unwrap();
    let _ = mailbox.take_sent_to_phone(&creds);

    // Enfileira alteração local de todo.shortcuts enquanto initial_sync_done é false.
    {
        let mut l = local.lock().unwrap();
        let LocalState { sync, v11, .. } = &mut *l;
        let dev_id = sync.device_id_str().to_string();
        let mut pref = bundle.pref_store.lock().unwrap();
        pref.enqueue_local_todo_shortcuts(
            v11,
            &dev_id,
            &TodoShortcutSettings {
                enabled_date_shortcuts: vec![TodoDateShortcut::Today],
                time_shortcuts_minutes: vec![540, 840, 1200],
                default_alert_minutes: 15,
            },
            NOW_MS + 1000,
        )
        .unwrap();
    }

    // Ciclo 2: ainda sem initial_sync_done = true -> preference NÃO sai.
    execute_sync_cycle_v11(
        &local,
        &bundle,
        &target,
        &creds,
        &mailbox,
        &[],
        NOW_MS + 2000,
    )
    .unwrap();
    assert!(mailbox.take_sent_to_phone(&creds).is_empty());

    // Ciclo 3: celular sinaliza initial_sync_done = true -> agora preference pode sair.
    mailbox.push_to_pc(
        &creds,
        &peer_info_env(2, &["task", "preference", "persona"], true, Some(true)),
    );
    execute_sync_cycle_v11(
        &local,
        &bundle,
        &target,
        &creds,
        &mailbox,
        &[],
        NOW_MS + 3000,
    )
    .unwrap();
    let sent = mailbox.take_sent_to_phone(&creds);
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0]["entity_type"], "preference");
    assert_eq!(sent[0]["entity_id"], TODO_SHORTCUTS_ID);
}

#[test]
fn wiring_persona_toggle_sends_once_no_echo_and_local_only_never_leaves() {
    let dirs = TestDirs::new("persona-toggle");
    let (target, creds) = test_creds(13);
    let (local, bundle) = build_prod_pair(&dirs);
    let mailbox = FakeMailbox::default();

    // Cria persona local exclusiva antes do pareamento.
    save_personas_in(
        &dirs.personas_dir,
        &[synth_persona("local-only-x", "Local X", true, false)],
    )
    .unwrap();

    // Celular anuncia initial_sync_done = true e envia persona "p-phone".
    mailbox.push_to_pc(
        &creds,
        &peer_info_env(1, &["task", "persona"], true, Some(true)),
    );
    mailbox.push_to_pc(
        &creds,
        &phone_persona_env("p-phone", "Persona Celular", 1, true, NOW_MS),
    );
    let (_, dirty) =
        execute_sync_cycle_v11(&local, &bundle, &target, &creds, &mailbox, &[], NOW_MS).unwrap();
    assert!(dirty.personas_changed);

    // Recebimento do celular NÃO pode gerar eco de persona!
    let sent1 = mailbox.take_sent_to_phone(&creds);
    assert!(
        sent1.iter().all(|v| v["entity_type"] != "persona"),
        "receber persona não pode gerar eco"
    );

    // Alternar persona local_only não gera envelope.
    {
        let mut l = local.lock().unwrap();
        let LocalState { sync, v11, .. } = &mut *l;
        let dev_id = sync.device_id_str().to_string();
        let mut ps = bundle.persona_store.lock().unwrap();
        let env = ps
            .set_enabled_and_enqueue(v11, &dev_id, "local-only-x", false, NOW_MS + 1000)
            .unwrap();
        assert!(env.is_none());
    }

    // Alternar persona sincronizada gera exatamente um envelope; repetir mesmo valor não duplica.
    {
        let mut l = local.lock().unwrap();
        let LocalState { sync, v11, .. } = &mut *l;
        let dev_id = sync.device_id_str().to_string();
        let mut ps = bundle.persona_store.lock().unwrap();
        let first = ps
            .set_enabled_and_enqueue(v11, &dev_id, "p-phone", false, NOW_MS + 2000)
            .unwrap();
        assert!(first.is_some());
        let dup = ps
            .set_enabled_and_enqueue(v11, &dev_id, "p-phone", false, NOW_MS + 2500)
            .unwrap();
        assert!(dup.is_none());
    }

    execute_sync_cycle_v11(
        &local,
        &bundle,
        &target,
        &creds,
        &mailbox,
        &[],
        NOW_MS + 3000,
    )
    .unwrap();
    let sent2 = mailbox.take_sent_to_phone(&creds);
    let persona_msgs: Vec<_> = sent2
        .iter()
        .filter(|v| v["entity_type"] == "persona")
        .collect();
    assert_eq!(persona_msgs.len(), 1);
    assert_eq!(persona_msgs[0]["entity_id"], "p-phone");
    assert_eq!(persona_msgs[0]["payload"]["enabled"], false);
}

#[test]
fn wiring_persona_collision_renames_comments_and_files_atomically() {
    let dirs = TestDirs::new("collision");
    let (target, creds) = test_creds(14);
    let (local, bundle) = build_prod_pair(&dirs);
    let mailbox = FakeMailbox::default();

    // Persona local não padrão com id "colide-1", memória e comentário numa nota em disco.
    let local_p = synth_persona("colide-1", "Local Colide", true, false);
    save_personas_in(&dirs.personas_dir, &[local_p]).unwrap();
    append_persona_memory_in(&dirs.personas_dir, "colide-1", "fato sintético").unwrap();

    let note = make_note(
        "note-col",
        (NOW_MS - 2 * DAY_MS) as u64,
        Review::None,
        vec![NoteComment {
            id: "c-col".into(),
            character_id: "colide-1".into(),
            character_name: "Local Colide".into(),
            author_kind: "persona".into(),
            content: "Comentário local".into(),
            reply_to_id: None,
            created_at: NOW_MS as u64,
        }],
    );
    write_note_to_disk(&dirs.notes_dir, &note);

    mailbox.push_to_pc(
        &creds,
        &peer_info_env(1, &["task", "persona"], true, Some(true)),
    );
    mailbox.push_to_pc(
        &creds,
        &phone_persona_env("colide-1", "Celular Colide", 1, true, NOW_MS),
    );

    let (_, dirty) =
        execute_sync_cycle_v11(&local, &bundle, &target, &creds, &mailbox, &[], NOW_MS).unwrap();

    assert!(dirty.personas_changed);
    assert_eq!(dirty.note_ops.len(), 1);
    let RemoteNoteOp::RenamePersona { old_id, new_id } = &dirty.note_ops[0] else {
        panic!("esperava a troca de persona");
    };
    assert_eq!(old_id, "colide-1");
    assert!(new_id.starts_with("pc-"));

    // Comentário na nota em disco deve apontar para pc-<uuid>.
    let raw_note = fs::read_to_string(dirs.notes_dir.join("note-col/note.json")).unwrap();
    let reloaded: Note = serde_json::from_str(&raw_note).unwrap();
    assert_eq!(reloaded.comments[0].character_id, *new_id);

    // Arquivo de memória da persona renomeada deve ter header atualizado para @pc-<uuid>.
    let mem_path = dirs
        .personas_dir
        .join("agents")
        .join(new_id)
        .join("MEMORY.md");
    let mem_text = fs::read_to_string(mem_path).unwrap();
    assert!(mem_text.contains(&format!("@{new_id}")));
    assert!(!mem_text.contains("@colide-1"));
}

#[test]
fn wiring_legacy_peer_receives_only_task_and_peer_info() {
    let dirs = TestDirs::new("legacy-peer");
    let (target, creds) = test_creds(15);
    let (local, bundle) = build_prod_pair(&dirs);
    let mailbox = FakeMailbox::default();

    // Cria tarefa v1, nota recente e preferência local.
    {
        let mut l = local.lock().unwrap();
        l.create_and_enqueue(
            CreateTaskInput {
                text: "Tarefa para par antigo".into(),
                due: None,
                due_date: None,
                due_time: None,
                time_zone: None,
                alert_minutes: None,
                priority: Some(TodoPriority::Normal),
                tags: Vec::new(),
                subtasks: Vec::new(),
                recurrence: None,
                source: None,
            },
            NOW_MS,
        )
        .unwrap();
        let LocalState { sync, v11, .. } = &mut *l;
        let dev_id = sync.device_id_str().to_string();
        bundle
            .pref_store
            .lock()
            .unwrap()
            .enqueue_local_todo_shortcuts(
                v11,
                &dev_id,
                &TodoShortcutSettings {
                    enabled_date_shortcuts: vec![TodoDateShortcut::Today],
                    time_shortcuts_minutes: vec![540, 840, 1200],
                    default_alert_minutes: 20,
                },
                NOW_MS,
            )
            .unwrap();
    }
    let note = make_note("note-legacy", NOW_MS as u64, Review::Pending, Vec::new());

    // Sem peer_info do celular -> só task e peer_info saem.
    execute_sync_cycle_v11(&local, &bundle, &target, &creds, &mailbox, &[note], NOW_MS).unwrap();
    let sent = mailbox.take_sent_to_phone(&creds);
    let types: Vec<&str> = sent
        .iter()
        .map(|v| v["entity_type"].as_str().unwrap())
        .collect();
    assert!(types.contains(&"task"));
    assert!(types.contains(&"peer_info"));
    assert!(types.iter().all(|t| *t == "task" || *t == "peer_info"));
}

#[test]
fn wiring_v1_tasks_keep_revoked_and_backoff_semantics() {
    let dirs = TestDirs::new("tasks-v1");
    let (target, creds) = test_creds(16);
    let (local, bundle) = build_prod_pair(&dirs);
    let mailbox = FakeMailbox::default();

    mailbox.state.lock().unwrap().fail_stats_once = true;
    let (o1, _) =
        execute_sync_cycle_v11(&local, &bundle, &target, &creds, &mailbox, &[], NOW_MS).unwrap();
    assert_eq!(o1.base.pause, Some(SyncPauseReason::Backoff));

    mailbox.state.lock().unwrap().revoked = true;
    let (o2, _) = execute_sync_cycle_v11(
        &local,
        &bundle,
        &target,
        &creds,
        &mailbox,
        &[],
        NOW_MS + 1000,
    )
    .unwrap();
    assert_eq!(o2.base.pause, Some(SyncPauseReason::Revoked));
}

#[test]
fn wiring_import_reset_and_seed_protect_synced_and_deleted_personas() {
    let dirs = TestDirs::new("persona-guards");
    let synced = synth_persona("socio_tecnico", "Sócio do Celular", false, true);
    let local_p = synth_persona("local-custom", "Local Custom", true, false);
    save_personas_in(&dirs.personas_dir, &[synced.clone(), local_p]).unwrap();
    save_sync_guards_in(
        &dirs.personas_dir,
        &PersonaSyncGuards {
            synced_ids: ["socio_tecnico".to_string()].into_iter().collect(),
            deleted_ids: ["mentor_cético".to_string(), "excluida-id".to_string()]
                .into_iter()
                .collect(),
        },
    )
    .unwrap();

    // Importação tentando sobrescrever persona sincronizada, roubar primary e recriar deletada.
    let guards = load_sync_guards_in(&dirs.personas_dir);
    let imported = vec![
        synth_persona("socio_tecnico", "SOBRESCRITO", true, true),
        synth_persona("excluida-id", "Voltou", true, false),
        synth_persona("nova-local", "Nova Local", true, true),
    ];
    let merged =
        merge_imported_with_guards(load_personas_in(&dirs.personas_dir), imported, &guards);
    let socio = merged.iter().find(|p| p.id == "socio_tecnico").unwrap();
    assert_eq!(socio.name, "Sócio do Celular");
    assert!(!socio.enabled);
    assert!(socio.is_primary_companion);
    assert!(merged.iter().all(|p| p.id != "excluida-id"));
    let nova = merged.iter().find(|p| p.id == "nova-local").unwrap();
    assert!(!nova.is_primary_companion);

    // Reset padrão preserva sincronizada e não recria deletada.
    let reset = reset_default_personas_in(&dirs.personas_dir).unwrap();
    let socio_after_reset = reset
        .personas
        .iter()
        .find(|p| p.id == "socio_tecnico")
        .unwrap();
    assert_eq!(socio_after_reset.name, "Sócio do Celular");
    assert!(!socio_after_reset.enabled);
    assert!(reset.personas.iter().all(|p| p.id != "excluida-id"));

    // Semente não recria deletada nem altera sincronizada.
    let seeded = ensure_default_personas_seeded(&dirs.personas_dir);
    assert!(seeded
        .iter()
        .any(|p| p.id == "socio_tecnico" && p.name == "Sócio do Celular"));
    assert!(seeded.iter().all(|p| p.id != "excluida-id"));
}

/// A resposta do celular sai do ciclo como operação para a memória, sem eco para o celular.
#[test]
fn wiring_phone_reply_is_handed_to_memory_without_echo() {
    let dirs = TestDirs::new("reply-op");
    let (target, creds) = test_creds(18);
    let (local, bundle) = build_prod_pair(&dirs);
    let mailbox = FakeMailbox::default();
    let note = make_note("note-reply", (NOW_MS - DAY_MS) as u64, Review::None, vec![]);
    write_note_to_disk(&dirs.notes_dir, &note);
    mailbox.push_to_pc(
        &creds,
        &peer_info_env(1, &["task", "note", "note_comment"], true, Some(true)),
    );
    mailbox.push_to_pc(
        &creds,
        &SyncEnvelopeV11 {
            contract_version: 1,
            mutation_id: new_uuid_v4(),
            device_id: "phone-synth-1".into(),
            origin_role: OriginRole::Phone,
            entity_type: "note_comment".into(),
            entity_id: "reply-1".into(),
            base_version: 0,
            new_version: 1,
            updated_at: iso_utc(NOW_MS),
            payload: json!({
                "id": "reply-1",
                "note_id": "note-reply",
                "character_id": "user",
                "character_name": "Pessoa A",
                "author_kind": "user",
                "content": "Resposta sintética",
                "reply_to_id": null,
                "created_at": iso_utc(NOW_MS),
                "version": 1,
                "deleted_at": null
            }),
            chunk: None,
        },
    );

    let (_, dirty) = execute_sync_cycle_v11(
        &local,
        &bundle,
        &target,
        &creds,
        &mailbox,
        std::slice::from_ref(&note),
        NOW_MS,
    )
    .unwrap();
    match &dirty.note_ops[..] {
        [RemoteNoteOp::AddComment { note_id, comment }] => {
            assert_eq!(note_id, "note-reply");
            assert_eq!(comment.id, "reply-1");
            assert_eq!(comment.content, "Resposta sintética");
        }
        other => panic!("operações inesperadas: {other:?}"),
    }

    // A memória ainda não tem a resposta; o próximo ciclo não pode devolvê-la nem apagá-la.
    execute_sync_cycle_v11(
        &local,
        &bundle,
        &target,
        &creds,
        &mailbox,
        &[note],
        NOW_MS + 1000,
    )
    .unwrap();
    assert!(!mailbox
        .sent_to_phone_peek(&creds)
        .iter()
        .any(|e| e["entity_type"] == "note_comment"));
}

#[test]
fn wiring_no_deadlock_with_concurrent_local_edits_and_sync_cycles() {
    let dirs = TestDirs::new("no-deadlock");
    let (_target, creds) = test_creds(17);
    let (local, bundle) = build_prod_pair(&dirs);
    let local = Arc::new(local);
    let bundle = Arc::new(bundle);
    let mailbox = FakeMailbox::default();

    mailbox.push_to_pc(
        &creds,
        &peer_info_env(
            1,
            &["task", "preference", "persona", "note", "note_comment"],
            true,
            Some(true),
        ),
    );
    let start = Instant::now();

    let l1 = local.clone();
    let b1 = bundle.clone();
    let m1 = mailbox.clone();
    let (t1, c1) = test_creds(17);
    let sync_thread = thread::spawn(move || {
        for i in 0..8 {
            let note = make_note(
                &format!("conc-note-{i}"),
                NOW_MS as u64,
                Review::None,
                Vec::new(),
            );
            execute_sync_cycle_v11(&l1, &b1, &t1, &c1, &m1, &[note], NOW_MS + i * 1000).unwrap();
        }
    });

    let l2 = local.clone();
    let b2 = bundle.clone();
    let edit_thread = thread::spawn(move || {
        for i in 0..12 {
            let mut l = l2.lock().unwrap();
            let LocalState { sync, v11, .. } = &mut *l;
            let dev_id = sync.device_id_str().to_string();
            let mut pref = b2.pref_store.lock().unwrap();
            let _ = pref.enqueue_local_todo_shortcuts(
                v11,
                &dev_id,
                &TodoShortcutSettings {
                    enabled_date_shortcuts: vec![TodoDateShortcut::Today],
                    time_shortcuts_minutes: vec![540, 840, 1200 + (i % 5)],
                    default_alert_minutes: 10,
                },
                NOW_MS + i as i64 * 100,
            );
        }
    });

    let l3 = local.clone();
    let b3 = bundle.clone();
    let note_thread = thread::spawn(move || {
        for i in 0..12 {
            let note = make_note(
                &format!("thread-note-{i}"),
                NOW_MS as u64,
                Review::None,
                Vec::new(),
            );
            let mut l = l3.lock().unwrap();
            let LocalState { sync, v11, .. } = &mut *l;
            let dev_id = sync.device_id_str().to_string();
            let mut ns = b3.note_store.lock().unwrap();
            let _ = ns.enqueue_note_upsert(&note, v11, &dev_id, NOW_MS + i as i64 * 100);
        }
    });

    sync_thread.join().unwrap();
    edit_thread.join().unwrap();
    note_thread.join().unwrap();

    assert!(
        start.elapsed() < Duration::from_secs(15),
        "execução concorrente demorou demais (possível contenção/deadlock)"
    );
    let _ = mailbox.sent_to_phone_peek(&creds);
}

// ── Achados da auditoria da F12-06h ─────────────────────────────────────────

fn phone_shortcuts_env(default_alert_minutes: i64) -> SyncEnvelopeV11 {
    SyncEnvelopeV11 {
        contract_version: 1,
        mutation_id: new_uuid_v4(),
        device_id: "phone-synth-1".into(),
        origin_role: OriginRole::Phone,
        entity_type: "preference".into(),
        entity_id: TODO_SHORTCUTS_ID.into(),
        base_version: 0,
        new_version: 1,
        updated_at: iso_utc(NOW_MS),
        payload: json!({
            "id": TODO_SHORTCUTS_ID,
            "enabled_date_shortcuts": ["today"],
            "time_shortcuts_minutes": [480, 720, 1080],
            "default_alert_minutes": default_alert_minutes,
            "version": 1,
            "deleted_at": null
        }),
        chunk: None,
    }
}

#[test]
fn audit_received_changes_are_published_before_ack_and_without_locks() {
    let dirs = TestDirs::new("publish-before-ack");
    let (target, creds) = test_creds(31);
    let (local, bundle) = build_prod_pair(&dirs);
    let mailbox = FakeMailbox::default();
    mailbox.push_to_pc(&creds, &phone_shortcuts_env(25));

    let published = Mutex::new(0usize);
    crate::tasks::execute_sync_cycle_v11(
        &local,
        &bundle,
        &target,
        &creds,
        &mailbox,
        &[],
        NOW_MS,
        &|dirty| {
            assert!(dirty.shortcuts_changed);
            assert!(mailbox.state.lock().unwrap().acks.is_empty());
            // Os atalhos já valem na memória, sem reiniciar o app.
            let l = local.try_lock().expect("publicar sem trava presa");
            assert_eq!(l.store.shortcut_settings().default_alert_minutes, 25);
            *published.lock().unwrap() += 1;
        },
    )
    .unwrap();
    assert_eq!(*published.lock().unwrap(), 1);
    assert_eq!(mailbox.state.lock().unwrap().acks, vec![1]);
}

#[test]
fn audit_out_of_range_shortcuts_are_refused_without_blocking_the_queue() {
    let dirs = TestDirs::new("shortcuts-range");
    let (target, creds) = test_creds(32);
    let (local, bundle) = build_prod_pair(&dirs);
    let mailbox = FakeMailbox::default();
    mailbox.push_to_pc(&creds, &phone_shortcuts_env(i64::from(i32::MAX) + 1));
    mailbox.push_to_pc(
        &creds,
        &phone_persona_env("p-depois", "Depois", 1, true, NOW_MS),
    );
    execute_sync_cycle_v11(&local, &bundle, &target, &creds, &mailbox, &[], NOW_MS).unwrap();
    assert!(load_personas_in(&dirs.personas_dir)
        .iter()
        .any(|p| p.id == "p-depois"));
    assert_eq!(mailbox.state.lock().unwrap().acks, vec![2]);
}

#[test]
fn audit_concurrent_phone_edit_and_delete_survive_a_local_toggle() {
    let dirs = TestDirs::new("persona-concurrent");
    let (target, creds) = test_creds(33);
    let (local, bundle) = build_prod_pair(&dirs);
    let mailbox = FakeMailbox::default();
    mailbox.push_to_pc(
        &creds,
        &peer_info_env(1, &["task", "persona"], true, Some(true)),
    );
    for id in ["p-edit", "p-del"] {
        mailbox.push_to_pc(&creds, &phone_persona_env(id, "Antes", 1, true, NOW_MS));
    }
    execute_sync_cycle_v11(&local, &bundle, &target, &creds, &mailbox, &[], NOW_MS).unwrap();

    {
        let mut l = local.lock().unwrap();
        let mut ps = bundle.persona_store.lock().unwrap();
        for id in ["p-edit", "p-del"] {
            for (i, enabled) in [false, true, false].into_iter().enumerate() {
                ps.set_enabled_and_enqueue(
                    &mut l.v11,
                    "pc-1",
                    id,
                    enabled,
                    NOW_MS + 5000 + i as i64,
                )
                .unwrap()
                .unwrap();
            }
        }
    }

    // O celular ainda estava na versão 1 quando editou uma e apagou a outra.
    mailbox.push_to_pc(
        &creds,
        &phone_persona_env("p-edit", "Depois", 2, true, NOW_MS + 1000),
    );
    let mut deleted = phone_persona_env("p-del", "", 2, true, NOW_MS + 1000);
    deleted.payload = json!({ "id": "p-del", "version": 2, "deleted_at": iso_utc(NOW_MS + 1000) });
    mailbox.push_to_pc(&creds, &deleted);
    execute_sync_cycle_v11(
        &local,
        &bundle,
        &target,
        &creds,
        &mailbox,
        &[],
        NOW_MS + 9000,
    )
    .unwrap();

    let personas = load_personas_in(&dirs.personas_dir);
    let edited = personas.iter().find(|p| p.id == "p-edit").unwrap();
    assert_eq!(edited.name, "Depois");
    assert!(
        !edited.enabled,
        "a troca local, mais nova, continua valendo"
    );
    assert!(personas.iter().all(|p| p.id != "p-del"));
}

#[test]
fn audit_persona_from_a_previous_phone_is_not_sent_to_the_new_one() {
    let dirs = TestDirs::new("persona-other-phone");
    let (target, first) = test_creds(34);
    let (local, bundle) = build_prod_pair(&dirs);
    let announce = peer_info_env(1, &["task", "persona"], true, Some(true));
    let mailbox = FakeMailbox::default();
    mailbox.push_to_pc(&first, &announce);
    mailbox.push_to_pc(
        &first,
        &phone_persona_env("p-antiga", "Antiga", 1, true, NOW_MS),
    );
    execute_sync_cycle_v11(&local, &bundle, &target, &first, &mailbox, &[], NOW_MS).unwrap();

    let (_, second) = test_creds(44);
    let mailbox = FakeMailbox::default();
    mailbox.push_to_pc(&second, &announce);
    execute_sync_cycle_v11(&local, &bundle, &target, &second, &mailbox, &[], NOW_MS).unwrap();
    let mut l = local.lock().unwrap();
    let sent = bundle
        .persona_store
        .lock()
        .unwrap()
        .set_enabled_and_enqueue(&mut l.v11, "pc-1", "p-antiga", false, NOW_MS + 1)
        .unwrap();
    assert!(sent.is_none());
    let personas = load_personas_in(&dirs.personas_dir);
    assert!(
        !personas
            .iter()
            .find(|p| p.id == "p-antiga")
            .unwrap()
            .enabled
    );
}

fn queue_env(entity_type: &str, id: &str, payload: Value) -> SyncEnvelopeV11 {
    SyncEnvelopeV11 {
        contract_version: 1,
        mutation_id: new_uuid_v4(),
        device_id: "pc-1".into(),
        origin_role: OriginRole::Pc,
        entity_type: entity_type.into(),
        entity_id: id.into(),
        base_version: 0,
        new_version: 1,
        updated_at: iso_utc(NOW_MS),
        payload,
        chunk: None,
    }
}

#[test]
fn audit_oversized_message_does_not_block_the_ones_behind_it() {
    let dirs = TestDirs::new("oversized");
    let (target, creds) = test_creds(35);
    let (local, bundle) = build_prod_pair(&dirs);
    let mailbox = FakeMailbox::default();
    mailbox.push_to_pc(
        &creds,
        &peer_info_env(1, &["task", "persona", "note_comment"], true, Some(true)),
    );
    execute_sync_cycle_v11(&local, &bundle, &target, &creds, &mailbox, &[], NOW_MS).unwrap();
    mailbox.take_sent_to_phone(&creds);
    {
        let mut l = local.lock().unwrap();
        let huge = json!({ "id": "grande", "persona": "x".repeat(70_000) });
        l.v11
            .enqueue_mutation(queue_env("persona", "grande", huge), NOW_MS)
            .unwrap();
        l.v11
            .enqueue_mutation(
                queue_env("note_comment", "c1", json!({ "id": "c1" })),
                NOW_MS,
            )
            .unwrap();
    }
    execute_sync_cycle_v11(&local, &bundle, &target, &creds, &mailbox, &[], NOW_MS).unwrap();
    let sent = mailbox.take_sent_to_phone(&creds);
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0]["entity_id"], "c1");
    assert!(local.lock().unwrap().v11.outbox().is_empty());
}

#[test]
fn audit_expired_note_parts_are_requeued_together() {
    let dirs = TestDirs::new("expired-parts");
    let (target, creds) = test_creds(36);
    let (local, bundle) = build_prod_pair(&dirs);
    let mailbox = FakeMailbox::default();
    mailbox.push_to_pc(
        &creds,
        &peer_info_env(1, &["task", "note"], true, Some(true)),
    );
    // O /stats falha: as partes ficam em voo, sem confirmação.
    mailbox.state.lock().unwrap().fail_stats_once = true;
    let mut note = make_note("grande", NOW_MS as u64, Review::Kept, Vec::new());
    note.summary = Some("resumo sintético ".repeat(8_000));
    execute_sync_cycle_v11(&local, &bundle, &target, &creds, &mailbox, &[note], NOW_MS).unwrap();

    let mut l = local.lock().unwrap();
    let parts = |l: &LocalState| -> Vec<(String, u32)> {
        l.v11
            .outbox()
            .iter()
            .filter(|e| e.envelope.entity_type == "note")
            .map(|e| {
                (
                    e.envelope.mutation_id.clone(),
                    e.envelope.chunk.as_ref().unwrap().index,
                )
            })
            .collect()
    };
    assert!(parts(&l).is_empty());
    let old_id = l
        .v11
        .in_flight()
        .iter()
        .find(|e| e.envelope.entity_type == "note")
        .unwrap()
        .envelope
        .mutation_id
        .clone();
    l.v11.apply_stats(0, false, NOW_MS + 31 * DAY_MS).unwrap();
    let requeued = parts(&l);
    assert!(requeued.len() >= 3, "todas as partes voltam: {requeued:?}");
    assert!(requeued
        .iter()
        .enumerate()
        .all(|(i, (id, index))| *id == requeued[0].0 && *index as usize == i));
    assert_ne!(requeued[0].0, old_id);
}

#[test]
fn audit_sync_gate_waits_for_the_running_cycle_and_blocks_new_ones() {
    let gate = Arc::new(SyncGate::default());
    let running = gate.enter().unwrap();
    let paused = Arc::new(Mutex::new(false));
    let handle = {
        let (gate, paused) = (gate.clone(), paused.clone());
        thread::spawn(move || {
            gate.pause();
            *paused.lock().unwrap() = true;
        })
    };
    while !gate.is_paused() {
        thread::yield_now();
    }
    assert!(!*paused.lock().unwrap(), "pausar espera o ciclo em curso");
    drop(running);
    handle.join().unwrap();
    assert!(gate.enter().is_none());
    gate.resume();
    assert!(gate.enter().is_some());
}

#[test]
fn audit_expired_resend_never_beats_a_newer_edit() {
    let dirs = TestDirs::new("expired-old-edit");
    let (target, creds) = test_creds(37);
    let (local, bundle) = build_prod_pair(&dirs);
    let mailbox = FakeMailbox::default();
    mailbox.push_to_pc(
        &creds,
        &peer_info_env(1, &["task", "note_comment"], true, Some(true)),
    );
    // Duas edições da mesma entidade, enviadas em dias diferentes e nunca confirmadas.
    for (version, day) in [(1, 0), (2, 10)] {
        let mut env = queue_env("note_comment", "c1", json!({ "id": "c1", "v": version }));
        env.new_version = version;
        env.updated_at = iso_utc(NOW_MS + day * DAY_MS);
        local
            .lock()
            .unwrap()
            .v11
            .enqueue_mutation(env, NOW_MS)
            .unwrap();
        mailbox.state.lock().unwrap().fail_stats_once = true;
        let now = NOW_MS + day * DAY_MS;
        execute_sync_cycle_v11(&local, &bundle, &target, &creds, &mailbox, &[], now).unwrap();
    }
    let queued = |days: i64| -> Vec<(u32, String)> {
        let mut store = SyncV11Store::load_at(dirs.todo_dir.clone());
        store.apply_stats(0, false, NOW_MS + days * DAY_MS).unwrap();
        store
            .outbox()
            .iter()
            .filter(|e| e.envelope.entity_id == "c1")
            .map(|e| (e.envelope.new_version, e.envelope.updated_at.clone()))
            .collect()
    };
    let saved = fs::read(dirs.todo_dir.join("sync_v11.json")).unwrap();
    assert!(queued(31).is_empty(), "a mais nova já foi entregue");
    fs::write(dirs.todo_dir.join("sync_v11.json"), saved).unwrap();
    assert_eq!(queued(45), vec![(2, iso_utc(NOW_MS + 10 * DAY_MS))]);
}

fn phone_conversation_turn_env(
    id: &str,
    character_id: &str,
    content: &str,
    created_at_ms: i64,
) -> SyncEnvelopeV11 {
    let created_at = iso_utc(created_at_ms);
    SyncEnvelopeV11 {
        contract_version: 1,
        mutation_id: new_uuid_v4(),
        device_id: "phone-synth-1".into(),
        origin_role: OriginRole::Phone,
        entity_type: "conversation_turn".into(),
        entity_id: id.into(),
        base_version: 0,
        new_version: 1,
        updated_at: created_at.clone(),
        payload: json!({
            "id": id,
            "thread_id": format!("chat:{character_id}"),
            "character_id": character_id,
            "sender": "user",
            "message_type": "chat",
            "content": content,
            "created_at": created_at,
        }),
        chunk: None,
    }
}

fn phone_memory_entry_env(
    id: &str,
    character_id: Option<&str>,
    label: &str,
    content: &str,
    version: u32,
    updated_at_ms: i64,
) -> SyncEnvelopeV11 {
    let updated_at = iso_utc(updated_at_ms);
    SyncEnvelopeV11 {
        contract_version: 1,
        mutation_id: new_uuid_v4(),
        device_id: "phone-synth-1".into(),
        origin_role: OriginRole::Phone,
        entity_type: "memory_entry".into(),
        entity_id: id.into(),
        base_version: version.saturating_sub(1),
        new_version: version,
        updated_at: updated_at.clone(),
        payload: json!({
            "id": id,
            "character_id": character_id,
            "label": label,
            "content": content,
            "salience": 0.9,
            "created_at": updated_at,
            "updated_at": updated_at,
        }),
        chunk: None,
    }
}

#[test]
fn wiring_bundle_advertises_and_dispatches_conversation_and_memory() {
    let dirs = TestDirs::new("conv-mem-dispatch");
    let (target, creds) = test_creds(41);
    let (local, bundle) = build_prod_pair(&dirs);
    let mailbox = FakeMailbox::default();

    assert_eq!(bundle.config, crate::tasks::build_sync_v11_config());
    let announced = bundle.config.announced_entity_types();
    for expected in [
        "task",
        "preference",
        "persona",
        "note",
        "note_comment",
        "conversation_turn",
        "memory_entry",
    ] {
        assert!(
            announced.iter().any(|t| t == expected),
            "tipo {expected} deve estar anunciado em {announced:?}"
        );
    }

    mailbox.push_to_pc(
        &creds,
        &phone_conversation_turn_env(
            "11111111-1111-4111-8111-111111111111",
            "char_1",
            "Oi sintético do celular",
            NOW_MS,
        ),
    );
    mailbox.push_to_pc(
        &creds,
        &phone_memory_entry_env(
            "char_1:rotina",
            Some("char_1"),
            "Rotina",
            "Treina às 7h",
            1,
            NOW_MS + 1000,
        ),
    );

    let (outcome, dirty) =
        execute_sync_cycle_v11(&local, &bundle, &target, &creds, &mailbox, &[], NOW_MS).unwrap();

    assert_eq!(outcome.v11_applied, 2);
    assert!(dirty.conversations_changed);
    assert!(dirty.memory_changed);

    let sent = mailbox.take_sent_to_phone(&creds);
    let peer_info = sent
        .iter()
        .find(|v| v["entity_type"] == "peer_info")
        .expect("peer_info deve ser anunciado");
    let peer_types: Vec<&str> = peer_info["payload"]["entity_types"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(Value::as_str)
        .collect();
    assert!(peer_types.contains(&"conversation_turn"));
    assert!(peer_types.contains(&"memory_entry"));

    let turns = bundle
        .conversation_store
        .lock()
        .unwrap()
        .list_for_character("char_1");
    assert_eq!(turns.len(), 1);
    assert_eq!(turns[0].content, "Oi sintético do celular");

    let memories = bundle.memory_store.lock().unwrap().active_entries();
    assert_eq!(memories.len(), 1);
    assert_eq!(memories[0].id, "char_1:rotina");
    assert_eq!(memories[0].content, "Treina às 7h");

    assert!(dirs.todo_dir.join("sync_conversations_v11.json").is_file());
    assert!(dirs.todo_dir.join("sync_memory_v11.json").is_file());
}

#[test]
fn wiring_quarantine_replay_and_room_change_for_conversation_and_memory() {
    let dirs = TestDirs::new("conv-mem-quarantine-room");
    let (target, creds_a) = test_creds(42);
    let (_, creds_b) = test_creds(43);
    let (local, mut legacy_bundle) = build_prod_pair(&dirs);
    // Simula versão anterior em que `conversation_turn` e `memory_entry` não estavam habilitados.
    legacy_bundle.config = crate::tasks::sync_v11::SyncV11Config::default();

    let mailbox = FakeMailbox::default();
    mailbox.push_to_pc(
        &creds_a,
        &phone_conversation_turn_env(
            "22222222-2222-4222-8222-222222222222",
            "char_2",
            "Mensagem em quarentena",
            NOW_MS,
        ),
    );
    mailbox.push_to_pc(
        &creds_a,
        &phone_memory_entry_env(
            "user:cafe",
            None,
            "Café",
            "Prefere café sem açúcar",
            1,
            NOW_MS + 1000,
        ),
    );

    let (legacy_outcome, legacy_dirty) = execute_sync_cycle_v11(
        &local,
        &legacy_bundle,
        &target,
        &creds_a,
        &mailbox,
        &[],
        NOW_MS,
    )
    .unwrap();
    assert_eq!(legacy_outcome.v11_applied, 0);
    assert!(!legacy_dirty.conversations_changed);
    assert!(!legacy_dirty.memory_changed);
    assert!(legacy_bundle
        .conversation_store
        .lock()
        .unwrap()
        .list_for_character("char_2")
        .is_empty());
    assert!(legacy_bundle
        .memory_store
        .lock()
        .unwrap()
        .active_entries()
        .is_empty());

    // Ciclo após atualização com o SyncV11Bundle de produção: reaplica ambos da quarentena.
    let upgraded_bundle = SyncV11Bundle::load_at(
        dirs.todo_dir.clone(),
        dirs.todo_dir.clone(),
        dirs.personas_dir.clone(),
        dirs.notes_dir.clone(),
    );
    let (replayed_outcome, replayed_dirty) = execute_sync_cycle_v11(
        &local,
        &upgraded_bundle,
        &target,
        &creds_a,
        &mailbox,
        &[],
        NOW_MS + 2000,
    )
    .unwrap();
    assert_eq!(replayed_outcome.quarantine_replayed, 2);
    assert!(replayed_dirty.conversations_changed);
    assert!(replayed_dirty.memory_changed);
    assert_eq!(
        upgraded_bundle
            .conversation_store
            .lock()
            .unwrap()
            .list_for_character("char_2")
            .len(),
        1
    );
    assert_eq!(
        upgraded_bundle
            .memory_store
            .lock()
            .unwrap()
            .active_entries()
            .len(),
        1
    );

    // Troca de sala (novo pareamento) limpa ambos os stores.
    let mailbox_b = FakeMailbox::default();
    execute_sync_cycle_v11(
        &local,
        &upgraded_bundle,
        &target,
        &creds_b,
        &mailbox_b,
        &[],
        NOW_MS + 3000,
    )
    .unwrap();
    assert!(upgraded_bundle
        .conversation_store
        .lock()
        .unwrap()
        .list_for_character("char_2")
        .is_empty());
    assert!(upgraded_bundle
        .memory_store
        .lock()
        .unwrap()
        .active_entries()
        .is_empty());
}

#[test]
fn wiring_reload_from_disk_replaces_conversation_and_memory_stores() {
    let dirs = TestDirs::new("conv-mem-reload");
    let (target, creds) = test_creds(44);
    let (local, bundle) = build_prod_pair(&dirs);
    let mailbox = FakeMailbox::default();

    mailbox.push_to_pc(
        &creds,
        &phone_conversation_turn_env(
            "33333333-3333-4333-8333-333333333333",
            "char_3",
            "Turno do backup",
            NOW_MS,
        ),
    );
    mailbox.push_to_pc(
        &creds,
        &phone_memory_entry_env(
            "char_3:estilo",
            Some("char_3"),
            "Estilo",
            "Respostas curtas",
            1,
            NOW_MS + 1000,
        ),
    );
    execute_sync_cycle_v11(&local, &bundle, &target, &creds, &mailbox, &[], NOW_MS).unwrap();

    // Captura estado em disco como se fosse um backup.
    let conv_path = dirs.todo_dir.join("sync_conversations_v11.json");
    let mem_path = dirs.todo_dir.join("sync_memory_v11.json");
    let backup_conv = fs::read(&conv_path).unwrap();
    let backup_mem = fs::read(&mem_path).unwrap();

    // Avança o estado em memória e em disco com novos envelopes.
    mailbox.push_to_pc(
        &creds,
        &phone_conversation_turn_env(
            "44444444-4444-4444-8444-444444444444",
            "char_3",
            "Turno posterior ao backup",
            NOW_MS + 5000,
        ),
    );
    mailbox.push_to_pc(
        &creds,
        &phone_memory_entry_env(
            "char_3:estilo",
            Some("char_3"),
            "Estilo",
            "Respostas longas",
            2,
            NOW_MS + 6000,
        ),
    );
    execute_sync_cycle_v11(
        &local,
        &bundle,
        &target,
        &creds,
        &mailbox,
        &[],
        NOW_MS + 6000,
    )
    .unwrap();
    assert_eq!(
        bundle
            .conversation_store
            .lock()
            .unwrap()
            .list_for_character("char_3")
            .len(),
        2
    );
    assert_eq!(
        bundle.memory_store.lock().unwrap().active_entries()[0].content,
        "Respostas longas"
    );

    // Restaura arquivos de backup em disco e chama reload_from_disk().
    fs::write(&conv_path, backup_conv).unwrap();
    fs::write(&mem_path, backup_mem).unwrap();
    bundle.reload_from_disk();

    let turns = bundle
        .conversation_store
        .lock()
        .unwrap()
        .list_for_character("char_3");
    assert_eq!(turns.len(), 1);
    assert_eq!(turns[0].content, "Turno do backup");

    let memories = bundle.memory_store.lock().unwrap().active_entries();
    assert_eq!(memories.len(), 1);
    assert_eq!(memories[0].content, "Respostas curtas");
}

#[test]
fn regression_enqueue_50_notes_with_4_comments_triggers_at_most_3_state_writes() {
    let dirs = TestDirs::new("batch-50x4-regression");
    let (local, bundle) = build_prod_pair(&dirs);
    let old_ms = (NOW_MS - 60 * DAY_MS) as u64;

    let notes: Vec<Note> = (0..50)
        .map(|i| {
            let comments = (0..4)
                .map(|c| NoteComment {
                    id: format!("cmt-50x4-{i:02}-{c}"),
                    character_id: "user".to_string(),
                    character_name: "Dono".to_string(),
                    author_kind: "user".to_string(),
                    content: format!("Comentario {c}"),
                    reply_to_id: None,
                    created_at: old_ms + (i * 10 + c) as u64 * 1_000,
                })
                .collect();
            make_note(
                &format!("note-50x4-{i:02}"),
                old_ms + i as u64 * 1_000,
                Review::Kept,
                comments,
            )
        })
        .collect();

    let (enqueued, stats) = super::sync_store_common::measure_persists(|| {
        let mut l = local.lock().unwrap();
        let LocalState { sync, v11, .. } = &mut *l;
        let device_id = sync.device_id_str().to_string();
        let mut note_store = bundle.note_store.lock().unwrap();
        let mut comment_store = bundle.comment_store.lock().unwrap();
        super::enqueue_older_notes_and_comments_batch(
            v11,
            &mut note_store,
            &mut comment_store,
            &notes,
            &device_id,
            NOW_MS,
        )
        .unwrap()
    });

    assert_eq!(enqueued, 50);
    assert!(
        stats.total_writes <= 3,
        "esperado no máximo 3 gravações de estado para 50 notas x 4 comentários, obtido {}",
        stats.total_writes
    );
    assert_eq!(stats.writes_for("sync_v11.json"), 1);
    assert_eq!(stats.writes_for("sync_notes_v11.json"), 1);
    assert_eq!(stats.writes_for("sync_note_comments_v11.json"), 1);

    // Verifica no disco que todas as 50 notas e 200 comentários foram enfileirados.
    let v11_reloaded = SyncV11Store::load_at(dirs.todo_dir.clone());
    assert_eq!(v11_reloaded.outbox().len(), 250);
}

#[test]
fn benchmark_batched_vs_per_item_persistence_for_notes_comments_and_delivery() {
    use std::time::Instant;

    // 1) Enfileiramento de 100 notas com 5 comentários cada: batched vs per-item.
    let dirs_batched = TestDirs::new("bench-batched");
    let dirs_per_item = TestDirs::new("bench-per-item");
    let recent_ms = (NOW_MS - 2 * DAY_MS) as u64;

    let notes: Vec<Note> = (0..100)
        .map(|i| {
            let comments = (0..5)
                .map(|c| NoteComment {
                    id: format!("cmt-bench-{i:03}-{c}"),
                    character_id: "user".to_string(),
                    character_name: "Dono".to_string(),
                    author_kind: "user".to_string(),
                    content: format!("Comentario sintetico {c} na nota {i}"),
                    reply_to_id: None,
                    created_at: recent_ms + (i * 10 + c) as u64 * 1_000,
                })
                .collect();
            make_note(
                &format!("note-bench-{i:03}"),
                recent_ms + i as u64 * 1_000,
                Review::Kept,
                comments,
            )
        })
        .collect();

    let (local_b, bundle_b) = build_prod_pair(&dirs_batched);
    let t0 = Instant::now();
    let (_, batched_enqueue_stats) = super::sync_store_common::measure_persists(|| {
        let mut l = local_b.lock().unwrap();
        let LocalState { sync, v11, .. } = &mut *l;
        let device_id = sync.device_id_str().to_string();
        let mut note_store = bundle_b.note_store.lock().unwrap();
        let mut comment_store = bundle_b.comment_store.lock().unwrap();
        super::enqueue_older_notes_and_comments_batch(
            v11,
            &mut note_store,
            &mut comment_store,
            &notes,
            &device_id,
            NOW_MS,
        )
        .unwrap()
    });
    let batched_enqueue_elapsed = t0.elapsed();

    let (local_s, bundle_s) = build_prod_pair(&dirs_per_item);
    let t1 = Instant::now();
    let (_, per_item_enqueue_stats) = super::sync_store_common::measure_persists(|| {
        let mut l = local_s.lock().unwrap();
        let LocalState { sync, v11, .. } = &mut *l;
        let device_id = sync.device_id_str().to_string();
        let mut note_store = bundle_s.note_store.lock().unwrap();
        let mut comment_store = bundle_s.comment_store.lock().unwrap();
        for note in &notes {
            let _ = note_store
                .enqueue_note_upsert(note, v11, &device_id, NOW_MS)
                .unwrap();
            for comment in &note.comments {
                let _ = comment_store
                    .enqueue_comment_created(
                        &note.id,
                        comment,
                        &note_store,
                        v11,
                        &device_id,
                        NOW_MS,
                    )
                    .unwrap();
            }
        }
    });
    let per_item_enqueue_elapsed = t1.elapsed();

    assert_eq!(batched_enqueue_stats.total_writes, 3);
    assert!(
        per_item_enqueue_stats.total_writes >= 700,
        "baseline por item deveria gravar >= 700 vezes, gravou {}",
        per_item_enqueue_stats.total_writes
    );
    assert!(
        batched_enqueue_stats.total_bytes * 50 < per_item_enqueue_stats.total_bytes,
        "esperada redução >50x em bytes gravados (batched={} vs per_item={}, elapsed {:?} vs {:?})",
        batched_enqueue_stats.total_bytes,
        per_item_enqueue_stats.total_bytes,
        batched_enqueue_elapsed,
        per_item_enqueue_elapsed
    );

    // 2) Entrega de 150 envelopes v1.1 em Step 3: batched (<= 3 gravações) vs baseline (150).
    let (target, creds) = test_creds(65);
    let mailbox = FakeMailbox::default();
    mailbox.push_to_pc(
        &creds,
        &peer_info_env(1, &["task", "note", "note_comment"], true, Some(true)),
    );
    let dirs_del = TestDirs::new("bench-delivery-150");
    let (local_d, bundle_d) = build_prod_pair(&dirs_del);
    execute_sync_cycle_v11(&local_d, &bundle_d, &target, &creds, &mailbox, &[], NOW_MS).unwrap();
    mailbox.take_sent_to_phone(&creds);

    {
        let mut l = local_d.lock().unwrap();
        for i in 0..150usize {
            let env = queue_env(
                "note_comment",
                &format!("c-bench-{i:03}"),
                json!({ "id": format!("c-bench-{i:03}"), "v": 1 }),
            );
            l.v11.enqueue_entity_envelopes_in_memory(vec![env], NOW_MS);
        }
        l.v11.persist().unwrap();
    }
    mailbox.state.lock().unwrap().fail_stats_once = true;
    let t2 = Instant::now();
    let (out_d, delivery_stats) = super::sync_store_common::measure_persists(|| {
        execute_sync_cycle_v11(
            &local_d,
            &bundle_d,
            &target,
            &creds,
            &mailbox,
            &[],
            NOW_MS + 1_000,
        )
        .unwrap()
    });
    let _delivery_elapsed = t2.elapsed();

    assert_eq!(out_d.0.v11_sent, 150);
    assert!(
        delivery_stats.writes_for("sync_v11.json") <= 3,
        "esperado no máximo 3 gravações de sync_v11.json para 150 envelopes, obtido {}",
        delivery_stats.writes_for("sync_v11.json")
    );
    let single_v11_bytes = fs::metadata(dirs_del.todo_dir.join("sync_v11.json"))
        .unwrap()
        .len() as usize;
    let estimated_per_item_delivery_bytes = single_v11_bytes * 150;
    assert!(
        delivery_stats.total_bytes * 30 < estimated_per_item_delivery_bytes,
        "esperada redução >30x em bytes na entrega (batched={} vs estimado={})",
        delivery_stats.total_bytes,
        estimated_per_item_delivery_bytes
    );
}
