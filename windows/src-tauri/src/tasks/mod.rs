//! Gerenciamento de Tarefas do Lumen (L4): loja local, captura por voz/texto com proposta
//! editável, scheduler de lembretes e integração com notificações nativas do Windows.

pub mod ferramentas;
pub mod model;
pub mod proposal;
pub mod store;
pub mod sync;
pub mod sync_conversations;
pub mod sync_memory;
pub mod sync_note_comments;
pub mod sync_notes;
pub mod sync_personas;
pub mod sync_preferences;
mod sync_store_common;
pub mod sync_v11;
#[cfg(test)]
mod sync_v11_chaos;
#[cfg(test)]
mod sync_v11_wiring_tests;

pub use self::model::now_utc_ms as now_utc_ms_pub;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use ring::digest;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};

#[cfg(test)]
use self::model::TODO_DEFAULT_ALERT_MINUTES;
use self::model::{
    alarm_timestamp_ms_for, now_utc_ms, parse_date, utc_ms_from_local, TodoItem, TodoPriority,
    TodoProposal, TodoRecurrence, TodoShortcutSettings, TodoSource, TODO_ALARM_SNOOZE_MINUTES,
};
use self::store::{
    BulkRescheduleEntry, CreateTaskInput, TaskStore, ToggleDoneOutcome, UndoCompleteOutcome,
    UpdateTaskInput,
};
use self::sync::{
    RelayMailboxTransport, SyncPauseReason, SyncStore, TaskSyncState, TaskSyncStatus,
};
use self::sync_conversations::{ConversationTurnSyncHandler, ConversationTurnSyncStore};
use self::sync_memory::{MemoryEntrySyncHandler, MemoryEntrySyncStore};
use self::sync_note_comments::{
    note_op_from_envelope, rename_persona_in_notes_on_disk, NoteCommentSyncHandler,
    NoteCommentSyncStore,
};
use self::sync_notes::{NoteSyncHandler, NoteSyncStore};
use self::sync_personas::{PersonaSyncHandler, PersonaSyncStore};
use self::sync_preferences::{PreferenceSyncHandler, PreferenceSyncStore, TodoShortcutsSyncStatus};
use self::sync_v11::{
    run_sync_cycle_v11, EntityHandler, SyncHandlerRegistry, SyncV11Config, SyncV11CycleOutcome,
    SyncV11Store,
};
use crate::notes::personas::{rename_persona_files_in, CommentSettings, NoteComment};
use crate::notes::{Note, RemoteNoteOp, Status as NoteStatus};
use crate::phone_link::relay_client::{Credentials, Target};
use crate::speech::{self, audio};
use crate::sync_contract::{SyncEnvelopeV11, TODO_SHORTCUTS_ID};

const MAX_VOICE_SAMPLES: usize = speech::SAMPLE_RATE as usize * 60;
const TRIGGER_GRACE_MS: i64 = 5 * 60_000;
/// Janela máxima de recuperação de lembretes perdidos durante sleep/hibernação (24 h).
const MAX_WAKE_RECOVERY_MS: i64 = 24 * 60 * 60_000;
/// Teto de espera quando há alarme futuro distante (WM_POWERBROADCAST acorda antes se dormir).
const MAX_ALARM_WAIT_MS: i64 = 60 * 60_000;
const SYNC_POLL_INTERVAL_SECS: u64 = 60;
const SYNC_BACKOFF_STEPS_SECS: [u64; 6] = [5, 15, 30, 60, 120, 300];

struct VoiceSession {
    capture: audio::Capture,
    samples: Arc<Mutex<Vec<f32>>>,
}

#[derive(Debug, Clone, Serialize)]
pub struct TaskReminderPayload {
    pub id: String,
    pub text: String,
    pub due_date: Option<String>,
    pub due_time: Option<String>,
    pub priority: TodoPriority,
    pub alert_minutes: i32,
}

#[derive(Debug, Clone, Serialize)]
pub struct TasksSnapshot {
    pub items: Vec<TodoItem>,
    pub shortcuts: TodoShortcutSettings,
    pub shortcuts_sync: TodoShortcutsSyncStatus,
    pub windows_notifications_available: bool,
    pub voice_ready: bool,
    pub recording: bool,
    pub quarantined_file: Option<String>,
    pub sync: TaskSyncStatus,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ConfirmProposalInput {
    pub text: String,
    #[serde(default)]
    pub due_date: Option<String>,
    #[serde(default)]
    pub due_time: Option<String>,
    #[serde(default)]
    pub time_zone: Option<String>,
    #[serde(default)]
    pub alert_minutes: Option<i32>,
    #[serde(default)]
    pub priority: Option<TodoPriority>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub subtasks: Vec<String>,
    #[serde(default)]
    pub recurrence: Option<TodoRecurrence>,
}

pub(crate) struct LocalState {
    store: TaskStore,
    sync: SyncStore,
    v11: SyncV11Store,
}

/// Sinalizadores acumulados durante a aplicação de envelopes v1.1 num ciclo.
/// Trava folha: nunca aninha nenhuma outra trava.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct SyncV11DirtyFlags {
    pub shortcuts_changed: bool,
    pub personas_changed: bool,
    pub conversations_changed: bool,
    pub memory_changed: bool,
    /// Mudanças de comentário já gravadas no `note.json`, a repetir na memória do `NoteTaker`
    /// depois do ciclo: a cópia em memória não pode sobrescrever o que chegou do celular.
    pub note_ops: Vec<RemoteNoteOp>,
}

struct NotifyingHandler<H> {
    inner: H,
    dirty: Arc<Mutex<SyncV11DirtyFlags>>,
}

impl<H: EntityHandler> EntityHandler for NotifyingHandler<H> {
    fn entity_type(&self) -> &'static str {
        self.inner.entity_type()
    }

    fn apply(
        &self,
        envelope: &SyncEnvelopeV11,
        seq: u64,
        now_ms: i64,
        store: &mut TaskStore,
    ) -> Result<bool, String> {
        let applied = self.inner.apply(envelope, seq, now_ms, store)?;
        if applied {
            let mut flags = self.dirty.lock().unwrap();
            match envelope.entity_type.as_str() {
                "preference" => {
                    if envelope.entity_id == TODO_SHORTCUTS_ID {
                        flags.shortcuts_changed = true;
                    } else {
                        flags.personas_changed = true;
                    }
                }
                "persona" => flags.personas_changed = true,
                "note_comment" => flags.note_ops.extend(note_op_from_envelope(envelope)),
                "conversation_turn" => flags.conversations_changed = true,
                "memory_entry" => flags.memory_changed = true,
                _ => {}
            }
        }
        Ok(applied)
    }

    fn on_room_changed(&self, room: &str) -> Result<(), String> {
        self.inner.on_room_changed(room)
    }

    fn on_peer_initial_sync_done(&self) -> Result<(), String> {
        self.inner.on_peer_initial_sync_done()
    }

    fn evicts_outbox_on_apply(&self) -> bool {
        self.inner.evicts_outbox_on_apply()
    }

    fn reload_from_disk(&self) {
        self.inner.reload_from_disk();
    }
}

/// Deriva a configuração v1.1 de produção a partir dos tipos registrados em `registry`.
pub(crate) fn build_sync_v11_config_for_registry(registry: &SyncHandlerRegistry) -> SyncV11Config {
    let mut config = SyncV11Config::default().with_chunks_supported(true);
    for handler in registry.handlers() {
        config = config.with_enabled_type(handler.entity_type());
    }
    config
}

/// Configuração canônica do sync v1.1 no Lumen (habilita todos os tipos suportados e partes).
#[allow(dead_code)]
pub(crate) fn build_sync_v11_config() -> SyncV11Config {
    SyncV11Config::default()
        .with_enabled_type("preference")
        .with_enabled_type("persona")
        .with_enabled_type("note")
        .with_enabled_type("note_comment")
        .with_enabled_type("conversation_turn")
        .with_enabled_type("memory_entry")
        .with_chunks_supported(true)
}

/// Conjunto completo de stores, config e handlers v1.1 — compartilhado entre produção e testes.
///
/// Ordem única de travas (sempre adquirir nesta ordem; nunca segurar trava durante rede nem
/// chamar `wake_*` / `emit*` com trava presa):
/// 1. `sync_gate`
/// 2. `local` (`TaskStore`, `SyncStore`, `SyncV11Store`)
/// 3. `pref_store` (`PreferenceSyncStore`)
/// 4. `persona_store` (`PersonaSyncStore`)
/// 5. `note_store` (`NoteSyncStore`)
/// 6. `comment_store` (`NoteCommentSyncStore`)
/// 7. `conversation_store` (`ConversationTurnSyncStore`)
/// 8. `memory_store` (`MemoryEntrySyncStore`)
/// 9. `sync_runtime` (`SyncRuntimeState`)
///
/// `dirty` é trava folha; `NoteTaker::notes` nunca é aninhado com travas de `TaskManager`.
pub(crate) struct SyncV11Bundle {
    pub pref_store: Arc<Mutex<PreferenceSyncStore>>,
    pub persona_store: Arc<Mutex<PersonaSyncStore>>,
    pub note_store: Arc<Mutex<NoteSyncStore>>,
    pub comment_store: Arc<Mutex<NoteCommentSyncStore>>,
    pub conversation_store: Arc<Mutex<ConversationTurnSyncStore>>,
    pub memory_store: Arc<Mutex<MemoryEntrySyncStore>>,
    pub config: SyncV11Config,
    pub registry: SyncHandlerRegistry,
    dirty: Arc<Mutex<SyncV11DirtyFlags>>,
    #[allow(dead_code)]
    sync_dir: PathBuf,
}

impl SyncV11Bundle {
    pub(crate) fn load_at(
        sync_dir: PathBuf,
        todo_dir: PathBuf,
        personas_dir: PathBuf,
        notes_dir: PathBuf,
    ) -> Self {
        let pref_store = Arc::new(Mutex::new(PreferenceSyncStore::load_at(
            sync_dir.clone(),
            todo_dir,
            personas_dir.clone(),
        )));
        let persona_store = Arc::new(Mutex::new(PersonaSyncStore::load_at(
            sync_dir.clone(),
            personas_dir.clone(),
        )));
        let note_store = Arc::new(Mutex::new(NoteSyncStore::load_at(sync_dir.clone())));
        let comment_store = Arc::new(Mutex::new(NoteCommentSyncStore::load_at(
            sync_dir.clone(),
            notes_dir.clone(),
        )));
        let conversation_store =
            Arc::new(Mutex::new(ConversationTurnSyncStore::load_at(&sync_dir)));
        let memory_store = Arc::new(Mutex::new(MemoryEntrySyncStore::load_at(&sync_dir)));
        let dirty = Arc::new(Mutex::new(SyncV11DirtyFlags::default()));

        let rename_notes_dir = notes_dir;
        let rename_personas_dir = personas_dir;
        let rename_dirty = dirty.clone();
        let on_rename = Arc::new(move |old_id: &str, new_id: &str| {
            rename_persona_in_notes_on_disk(&rename_notes_dir, old_id, new_id);
            let _ = rename_persona_files_in(&rename_personas_dir, old_id, new_id);
            let mut flags = rename_dirty.lock().unwrap();
            flags.personas_changed = true;
            flags.note_ops.push(RemoteNoteOp::RenamePersona {
                old_id: old_id.to_string(),
                new_id: new_id.to_string(),
            });
        });

        let mut registry = SyncHandlerRegistry::new();
        registry.register(NotifyingHandler {
            inner: PreferenceSyncHandler::new(pref_store.clone()),
            dirty: dirty.clone(),
        });
        registry.register(NotifyingHandler {
            inner: PersonaSyncHandler::new(persona_store.clone()).with_rename_callback(on_rename),
            dirty: dirty.clone(),
        });
        registry.register(NoteSyncHandler);
        registry.register(NotifyingHandler {
            inner: NoteCommentSyncHandler::new(comment_store.clone(), note_store.clone()),
            dirty: dirty.clone(),
        });
        registry.register(NotifyingHandler {
            inner: ConversationTurnSyncHandler::new(conversation_store.clone()),
            dirty: dirty.clone(),
        });
        registry.register(NotifyingHandler {
            inner: MemoryEntrySyncHandler::new(memory_store.clone()),
            dirty: dirty.clone(),
        });

        let config = build_sync_v11_config_for_registry(&registry);

        Self {
            pref_store,
            persona_store,
            note_store,
            comment_store,
            conversation_store,
            memory_store,
            config,
            registry,
            dirty,
            sync_dir,
        }
    }

    #[allow(dead_code)]
    pub(crate) fn reload_from_disk(&self) {
        *self.note_store.lock().unwrap() = NoteSyncStore::load_at(self.sync_dir.clone());
        for handler in self.registry.handlers() {
            handler.reload_from_disk();
        }
        *self.dirty.lock().unwrap() = SyncV11DirtyFlags::default();
    }

    pub(crate) fn take_dirty(&self) -> SyncV11DirtyFlags {
        std::mem::take(&mut *self.dirty.lock().unwrap())
    }
}

/// Porta de entrada dos ciclos de sync: um por vez, e nenhum durante a restauração de um backup.
#[derive(Default)]
pub(crate) struct SyncGate {
    exec: Mutex<()>,
    paused: AtomicBool,
}

impl SyncGate {
    /// Espera a vez; `None` se o sync estiver pausado.
    fn enter(&self) -> Option<std::sync::MutexGuard<'_, ()>> {
        let guard = self.exec.lock().unwrap();
        (!self.is_paused()).then_some(guard)
    }

    /// Barra novos ciclos e espera terminar o que estiver em curso.
    #[allow(dead_code)]
    fn pause(&self) {
        self.paused.store(true, Ordering::SeqCst);
        drop(self.exec.lock().unwrap());
    }

    #[allow(dead_code)]
    fn resume(&self) {
        self.paused.store(false, Ordering::SeqCst);
    }

    fn is_paused(&self) -> bool {
        self.paused.load(Ordering::SeqCst)
    }
}

/// Mantém o sync pausado; ao sair de escopo, libera e acorda o ciclo.
#[allow(dead_code)]
pub(crate) struct SyncPause(Arc<TaskManager>);

impl Drop for SyncPause {
    fn drop(&mut self) {
        self.0.sync_gate.resume();
        let _ = self.0.sync_wake_tx.send(());
    }
}

#[allow(dead_code)]
pub(crate) async fn pause_sync_for_restore(app: &AppHandle) -> Option<SyncPause> {
    let mgr = get(app)?;
    let pause = SyncPause(mgr.clone());
    // O ciclo em curso pode estar na rede: espera fora do executor assíncrono.
    let _ = tokio::task::spawn_blocking(move || mgr.sync_gate.pause()).await;
    Some(pause)
}

/// Executa um ciclo completo de sync v1.1 usando a mesma montagem de config/registro/stores
/// da produção (testável sem `AppHandle`). `publish` recebe o que cada lote aplicou, sem trava
/// presa e antes do `ack`: a memória das notas não fica atrás do disco enquanto o ciclo usa a rede.
#[allow(clippy::too_many_arguments)]
pub(crate) fn execute_sync_cycle_v11(
    local_mutex: &Mutex<LocalState>,
    bundle: &SyncV11Bundle,
    target: &Target,
    creds: &Credentials,
    transport: &dyn sync::MailboxTransport,
    notes_snapshot: &[Note],
    now_ms: i64,
    publish: &(dyn Fn(SyncV11DirtyFlags) + Sync),
) -> Result<SyncV11CycleOutcome, String> {
    // 1) ensure_room de TODOS os stores v1.1 antes do pull e da reaplicação de quarentena.
    let _ = bundle.pref_store.lock().unwrap().ensure_room(&creds.room)?;
    let _ = bundle
        .persona_store
        .lock()
        .unwrap()
        .ensure_room(&creds.room)?;
    let note_room_changed = bundle.note_store.lock().unwrap().ensure_room(&creds.room)?;
    let _ = bundle
        .comment_store
        .lock()
        .unwrap()
        .ensure_room(&creds.room)?;
    bundle
        .conversation_store
        .lock()
        .unwrap()
        .on_room_changed(&creds.room)?;
    bundle
        .memory_store
        .lock()
        .unwrap()
        .on_room_changed(&creds.room)?;

    // 2) Prepara sala em `sync`/`v11`, envia notas iniciais (30d) e comentários das notas enviadas.
    // Ordem de travas: local (2) -> note_store (5) -> comment_store (6).
    {
        let mut local = local_mutex.lock().unwrap();
        let LocalState { store, sync, v11 } = &mut *local;
        let _ = sync.ensure_room(&creds.room, store.all_items(), now_ms)?;
        let device_id = sync.device_id_str().to_string();
        let _ = v11.ensure_room(&creds.room, &device_id, &bundle.config, now_ms)?;

        let mut note_store = bundle.note_store.lock().unwrap();
        let mut comment_store = bundle.comment_store.lock().unwrap();
        let (mut v11_dirty, notes_dirty) = if note_room_changed {
            let (_, v11_d, notes_d) =
                note_store.queue_initial_sync_in_memory(notes_snapshot, v11, &device_id, now_ms)?;
            (v11_d, notes_d)
        } else {
            let (_, v11_d, notes_d) = note_store.enqueue_unsynced_window_notes_in_memory(
                notes_snapshot,
                v11,
                &device_id,
                now_ms,
            )?;
            (v11_d, notes_d)
        };
        // Comentários existentes só de notas já enviadas, sempre depois da nota.
        let (_, comment_v11_dirty, comments_dirty) = comment_store
            .enqueue_existing_comments_for_notes_in_memory(
                notes_snapshot,
                &note_store,
                v11,
                &device_id,
                now_ms,
            )?;
        v11_dirty |= comment_v11_dirty;
        if v11_dirty {
            v11.persist()?;
        }
        if notes_dirty {
            note_store.persist()?;
        }
        if comments_dirty {
            comment_store.persist()?;
        }
    }

    // 3) Executa ciclo v1.1 (nenhuma trava presa durante rede).
    run_sync_cycle_v11(
        target,
        creds,
        transport,
        &bundle.config,
        &bundle.registry,
        now_ms,
        |op| {
            let (result, dirty) = {
                let mut local = local_mutex.lock().unwrap();
                let LocalState { store, sync, v11 } = &mut *local;
                let result = op(store, sync, v11);
                let dirty = bundle.take_dirty();
                (result, dirty)
            };
            // Mesmo com erro, o que já foi gravado vale.
            if dirty != SyncV11DirtyFlags::default() {
                publish(dirty);
            }
            result
        },
    )
}

impl LocalState {
    fn load_at(dir: PathBuf) -> Self {
        Self {
            store: TaskStore::load_at(dir.clone()),
            sync: SyncStore::load_at(dir.clone()),
            v11: SyncV11Store::load_at(dir),
        }
    }

    fn create_and_enqueue(
        &mut self,
        input: CreateTaskInput,
        now_ms: i64,
    ) -> Result<TodoItem, String> {
        let item = self.store.create(input, now_ms)?;
        self.sync.enqueue_local_mutation(&item, 0, now_ms)?;
        Ok(item)
    }

    fn update_and_enqueue(
        &mut self,
        input: UpdateTaskInput,
        now_ms: i64,
    ) -> Result<TodoItem, String> {
        let prev_version = self
            .store
            .find_any(&input.id)
            .map(|i| i.version)
            .unwrap_or(0);
        let clear_text_conflict = input.text.is_some();
        let item = self.store.update(input)?;
        if clear_text_conflict {
            let _ = self.sync.remove_conflict(&format!("{}:text", item.id));
        }
        self.sync
            .enqueue_local_mutation(&item, prev_version, now_ms)?;
        Ok(item)
    }

    /// J10.7: limpa as lápides de 90 dias ou mais e o estado do sync que só servia a elas.
    fn purge_old_tombstones(&mut self, now_ms: i64) -> Result<usize, String> {
        sync::purge_old_tombstones(&mut self.store, &mut self.sync, now_ms)
    }

    fn toggle_done_and_enqueue(
        &mut self,
        id: &str,
        force_done: Option<bool>,
        now_ms: i64,
    ) -> Result<(ToggleDoneOutcome, bool), String> {
        let prev_version = self.store.find_any(id).map(|i| i.version).unwrap_or(0);
        let outcome = self.store.toggle_done(id, force_done, now_ms)?;
        let changed = outcome.item.version != prev_version;
        if changed {
            self.sync
                .enqueue_local_mutation(&outcome.item, prev_version, now_ms)?;
        }
        if let Some(ref next) = outcome.next_occurrence {
            self.sync.enqueue_local_mutation(next, 0, now_ms)?;
        }
        Ok((outcome, changed))
    }

    fn snooze_and_enqueue(
        &mut self,
        id: &str,
        minutes: Option<i64>,
        now_ms: i64,
    ) -> Result<TodoItem, String> {
        let prev_version = self.store.find_any(id).map(|i| i.version).unwrap_or(0);
        let item = self.store.snooze(id, minutes, now_ms)?;
        self.sync
            .enqueue_local_mutation(&item, prev_version, now_ms)?;
        Ok(item)
    }

    fn delete_and_enqueue(&mut self, id: &str, now_ms: i64) -> Result<TodoItem, String> {
        let prev_version = self.store.find_any(id).map(|i| i.version).unwrap_or(0);
        let item = self.store.delete(id, now_ms)?;
        self.sync.clear_conflicts_for_entity(&item.id);
        self.sync
            .enqueue_local_mutation(&item, prev_version, now_ms)?;
        Ok(item)
    }

    fn restore_and_enqueue(&mut self, id: &str, now_ms: i64) -> Result<TodoItem, String> {
        let prev_version = self.store.find_any(id).map(|i| i.version).unwrap_or(0);
        let item = self.store.restore(id)?;
        self.sync
            .enqueue_local_mutation(&item, prev_version, now_ms)?;
        Ok(item)
    }

    fn bulk_reschedule_and_enqueue(
        &mut self,
        entries: Vec<BulkRescheduleEntry>,
        now_ms: i64,
    ) -> Result<Vec<TodoItem>, String> {
        let updated = self.store.bulk_reschedule(entries)?;
        self.sync.enqueue_local_mutations(&updated, now_ms)?;
        Ok(updated.into_iter().map(|(_, item)| item).collect())
    }

    fn bulk_delete_and_enqueue(
        &mut self,
        ids: &[String],
        now_ms: i64,
    ) -> Result<Vec<TodoItem>, String> {
        let deleted = self.store.bulk_delete(ids, now_ms)?;
        for (_, item) in &deleted {
            self.sync.clear_conflicts_for_entity(&item.id);
        }
        self.sync.enqueue_local_mutations(&deleted, now_ms)?;
        Ok(deleted.into_iter().map(|(_, item)| item).collect())
    }

    fn bulk_restore_and_enqueue(
        &mut self,
        ids: &[String],
        now_ms: i64,
    ) -> Result<Vec<TodoItem>, String> {
        let restored = self.store.bulk_restore(ids)?;
        self.sync.enqueue_local_mutations(&restored, now_ms)?;
        Ok(restored.into_iter().map(|(_, item)| item).collect())
    }

    fn undo_complete_and_enqueue(
        &mut self,
        id: &str,
        spawned_occurrence_id: Option<&str>,
        now_ms: i64,
    ) -> Result<UndoCompleteOutcome, String> {
        let undone = self
            .store
            .undo_complete(id, spawned_occurrence_id, now_ms)?;
        let mut mutations: Vec<(u32, TodoItem)> = Vec::new();
        if undone.item.version != undone.prev_version {
            mutations.push((undone.prev_version, undone.item.clone()));
        }
        let removed_occurrence = undone
            .removed_occurrence
            .map(|(next_prev_version, next_item)| {
                self.sync.clear_conflicts_for_entity(&next_item.id);
                mutations.push((next_prev_version, next_item.clone()));
                next_item
            });
        self.sync.enqueue_local_mutations(&mutations, now_ms)?;
        Ok(UndoCompleteOutcome {
            item: undone.item,
            removed_occurrence,
        })
    }

    fn add_subtask_and_enqueue(
        &mut self,
        task_id: &str,
        text: &str,
        now_ms: i64,
    ) -> Result<TodoItem, String> {
        let prev_version = self.store.find_any(task_id).map(|i| i.version).unwrap_or(0);
        let item = self.store.add_subtask(task_id, text)?;
        self.sync
            .enqueue_local_mutation(&item, prev_version, now_ms)?;
        Ok(item)
    }

    fn toggle_subtask_and_enqueue(
        &mut self,
        task_id: &str,
        subtask_id: &str,
        now_ms: i64,
    ) -> Result<TodoItem, String> {
        let prev_version = self.store.find_any(task_id).map(|i| i.version).unwrap_or(0);
        let item = self.store.toggle_subtask(task_id, subtask_id)?;
        self.sync
            .enqueue_local_mutation(&item, prev_version, now_ms)?;
        Ok(item)
    }

    fn remove_subtask_and_enqueue(
        &mut self,
        task_id: &str,
        subtask_id: &str,
        now_ms: i64,
    ) -> Result<TodoItem, String> {
        let prev_version = self.store.find_any(task_id).map(|i| i.version).unwrap_or(0);
        let item = self.store.remove_subtask(task_id, subtask_id)?;
        let _ = self
            .sync
            .remove_conflict(&format!("{task_id}:subtasks.{subtask_id}.text"));
        self.sync
            .enqueue_local_mutation(&item, prev_version, now_ms)?;
        Ok(item)
    }

    fn resolve_conflict(
        &mut self,
        conflict_id: &str,
        choice: &str,
        now_ms: i64,
    ) -> Result<bool, String> {
        let Some(conflict) = self.sync.conflict(conflict_id).cloned() else {
            return Err("Conflito não encontrado.".into());
        };
        let chosen_text = match choice {
            "local" => conflict.local_text,
            "remote" => conflict.remote_text,
            _ => return Err("Escolha inválida (use 'local' ou 'remote').".into()),
        };
        let updated =
            self.store
                .apply_conflict_choice(&conflict.entity_id, &conflict.field, &chosen_text)?;
        self.sync.remove_conflict(conflict_id)?;
        if let Some((prev_version, item)) = updated {
            self.sync
                .enqueue_local_mutation(&item, prev_version, now_ms)?;
            Ok(true)
        } else {
            Ok(false)
        }
    }
}

#[derive(Default)]
struct SyncRuntimeState {
    creds_fingerprint: Option<[u8; 32]>,
    paused_fatal_or_revoked: bool,
    backoff_secs: u64,
}

impl SyncRuntimeState {
    fn creds_fingerprint(
        target: &crate::phone_link::relay_client::Target,
        creds: &crate::phone_link::relay_client::Credentials,
    ) -> [u8; 32] {
        let mut ctx = digest::Context::new(&digest::SHA256);
        ctx.update(target.http_base_url().as_bytes());
        ctx.update(b"|");
        ctx.update(creds.room.as_bytes());
        ctx.update(b"|");
        ctx.update(creds.access.as_bytes());
        let d = ctx.finish();
        let mut out = [0u8; 32];
        out.copy_from_slice(d.as_ref());
        out
    }

    fn next_backoff_secs(current: u64) -> u64 {
        SYNC_BACKOFF_STEPS_SECS
            .iter()
            .copied()
            .find(|&step| step > current)
            .unwrap_or(*SYNC_BACKOFF_STEPS_SECS.last().unwrap())
    }

    fn sync_credentials(&mut self, fp: [u8; 32]) -> bool {
        if self.creds_fingerprint == Some(fp) {
            return false;
        }
        self.creds_fingerprint = Some(fp);
        self.paused_fatal_or_revoked = false;
        self.backoff_secs = 0;
        true
    }

    fn record_outcome(&mut self, pause: Option<SyncPauseReason>) -> Duration {
        match pause {
            None => {
                self.paused_fatal_or_revoked = false;
                self.backoff_secs = 0;
                Duration::from_secs(SYNC_POLL_INTERVAL_SECS)
            }
            Some(SyncPauseReason::Revoked | SyncPauseReason::Fatal) => {
                self.paused_fatal_or_revoked = true;
                self.backoff_secs = 0;
                Duration::from_secs(SYNC_POLL_INTERVAL_SECS)
            }
            Some(SyncPauseReason::Backoff) => {
                self.paused_fatal_or_revoked = false;
                self.backoff_secs = Self::next_backoff_secs(self.backoff_secs);
                Duration::from_secs(self.backoff_secs)
            }
        }
    }
}

pub struct TaskManager {
    local: Mutex<LocalState>,
    v11_bundle: SyncV11Bundle,
    voice: Mutex<Option<VoiceSession>>,
    fired: Mutex<HashMap<String, (u32, i64)>>,
    wake_tx: Sender<()>,
    sync_wake_tx: Sender<()>,
    sync_gate: SyncGate,
    sync_runtime: Mutex<SyncRuntimeState>,
    stop_flag: Arc<AtomicBool>,
    /// J10.7: a última limpeza de lápides (no máximo uma por dia, sem timer próprio).
    purged_at_ms: Mutex<Option<i64>>,
    /// Duração do último sleep reportado por `on_system_wake` (ms), consumida pelo scheduler.
    pending_wake_slept_ms: AtomicI64,
}

const PURGE_EVERY_MS: i64 = 86_400_000;

/// J10.7: limpa as lápides velhas se for a carga (`force`) ou se já passou um dia da última vez.
fn purge_tombstones_if_due(app: &AppHandle, mgr: &TaskManager, now_ms: i64, force: bool) {
    {
        let mut last = mgr.purged_at_ms.lock().unwrap();
        if !force && last.is_some_and(|t| now_ms.saturating_sub(t) < PURGE_EVERY_MS) {
            return;
        }
        *last = Some(now_ms);
    }
    let result = mgr.local.lock().unwrap().purge_old_tombstones(now_ms);
    match result {
        Ok(0) => {}
        Ok(_) => {
            crate::log::line("tarefas: lápides antigas limpas");
            emit_tasks_changed(app);
        }
        Err(_) => crate::log::line("tarefas: não foi possível limpar as lápides antigas"),
    }
}

pub fn folder() -> PathBuf {
    crate::settings::local_dir().join("Todo")
}

impl TaskManager {
    /// J9: as tarefas vivas (sem as apagadas), para o vigia "vence hoje" e o resumo. Só leitura.
    pub fn open_items(&self) -> Vec<TodoItem> {
        self.local.lock().unwrap().store.active_items()
    }
}

/// J10: o `AppHandle` para as ferramentas do chat, que não recebem o app.
static APP: OnceLock<AppHandle> = OnceLock::new();

fn app_manager() -> Option<(AppHandle, Arc<TaskManager>)> {
    let app = APP.get()?.clone();
    let mgr = get(&app)?;
    Some((app, mgr))
}

/// J10.1: todas as tarefas vivas (abertas e feitas), para `tarefas_buscar`. Só leitura.
pub fn all_open_and_done() -> Option<Vec<TodoItem>> {
    let (_, mgr) = app_manager()?;
    let items = mgr.local.lock().unwrap().store.active_items();
    Some(items)
}

/// Entradas ativas de memória sincronizada do celular (`sync_memory_v11.json`). Só leitura.
pub fn synced_memory_entries() -> Vec<sync_memory::SyncedMemoryEntry> {
    let Some((_, mgr)) = app_manager() else {
        return Vec::new();
    };
    let guard = mgr.v11_bundle.memory_store.lock().unwrap();
    guard.active_entries()
}

/// J10.3: a tarefa viva com esse id, relida da loja.
pub fn item_vivo(id: &str) -> Option<TodoItem> {
    let (app, _) = app_manager()?;
    get_item(&app, id)
}

/// J10.3: conclui pelo mesmo caminho do botão da lista (enfileira no sync e avisa a ilha).
/// Devolve a tarefa e se ela já estava concluída.
pub fn concluir_pela_ferramenta(id: &str) -> Result<(TodoItem, bool), String> {
    let (app, mgr) = app_manager().ok_or_else(|| "as tarefas não estão abertas".to_string())?;
    let ja_estava = get_item(&app, id)
        .ok_or_else(|| "Tarefa não encontrada.".to_string())?
        .done;
    let outcome = toggle_done_for(&app, &mgr, id, Some(true))?;
    Ok((outcome.item, ja_estava))
}

fn toggle_done_for(
    app: &AppHandle,
    mgr: &TaskManager,
    id: &str,
    done: Option<bool>,
) -> Result<ToggleDoneOutcome, String> {
    let (outcome, changed) =
        mgr.local
            .lock()
            .unwrap()
            .toggle_done_and_enqueue(id, done, now_utc_ms())?;
    dismiss_if_active(app, mgr, id);
    let _ = mgr.wake_tx.send(());
    if changed || outcome.next_occurrence.is_some() {
        let _ = mgr.sync_wake_tx.send(());
    }
    emit_tasks_changed(app);
    emit_task_sync_state(app, mgr);
    if outcome.item.done {
        let _ = app.emit_to(
            crate::island::WINDOW_LABEL,
            "task-completed",
            &outcome.item.id,
        );
    }
    Ok(outcome)
}

pub fn get(app: &AppHandle) -> Option<Arc<TaskManager>> {
    app.try_state::<Arc<TaskManager>>()
        .map(|s| s.inner().clone())
}

pub fn get_item(app: &AppHandle, id: &str) -> Option<TodoItem> {
    let mgr = get(app)?;
    let local = mgr.local.lock().unwrap();
    local
        .store
        .get(id)
        .filter(|item| !item.is_tombstoned())
        .cloned()
}

#[allow(dead_code)]
pub fn reload_from_disk(app: &AppHandle) {
    let Some(mgr) = get(app) else { return };
    let dir = folder();
    {
        let mut local = mgr.local.lock().unwrap();
        *local = LocalState::load_at(dir);
    }
    mgr.v11_bundle.reload_from_disk();
    crate::memoria::hub::invalidar_cache_recall();
    purge_tombstones_if_due(app, &mgr, now_utc_ms(), true);
    mgr.fired.lock().unwrap().clear();
    let _ = mgr.wake_tx.send(());
    let _ = mgr.sync_wake_tx.send(());
    emit_tasks_changed(app);
    emit_task_sync_state(app, &mgr);
}

pub fn setup(app: &AppHandle) {
    let (wake_tx, wake_rx) = mpsc::channel();
    let (sync_wake_tx, sync_wake_rx) = mpsc::channel();
    let stop_flag = Arc::new(AtomicBool::new(false));
    let dir = folder();
    let personas_dir = crate::notes::personas::store_dir();
    let notes_dir = crate::notes::folder();
    let _ = APP.set(app.clone());
    let v11_bundle = SyncV11Bundle::load_at(dir.clone(), dir.clone(), personas_dir, notes_dir);
    let manager = Arc::new(TaskManager {
        local: Mutex::new(LocalState::load_at(dir)),
        v11_bundle,
        voice: Mutex::new(None),
        fired: Mutex::new(HashMap::new()),
        wake_tx,
        sync_wake_tx,
        sync_gate: SyncGate::default(),
        sync_runtime: Mutex::new(SyncRuntimeState::default()),
        stop_flag: stop_flag.clone(),
        purged_at_ms: Mutex::new(None),
        pending_wake_slept_ms: AtomicI64::new(0),
    });
    app.manage(manager.clone());
    {
        let purge_app = app.clone();
        let purge_mgr = manager.clone();
        tauri::async_runtime::spawn_blocking(move || {
            purge_tombstones_if_due(&purge_app, &purge_mgr, now_utc_ms(), true);
        });
    }

    let handle = app.clone();
    let sched_mgr = manager.clone();
    let sched_stop = stop_flag.clone();
    std::thread::Builder::new()
        .name("lumen-task-scheduler".into())
        .spawn(move || scheduler_loop(handle, sched_mgr, wake_rx, sched_stop))
        .ok();

    let sync_handle = app.clone();
    std::thread::Builder::new()
        .name("lumen-task-sync".into())
        .spawn(move || sync_loop(sync_handle, manager, sync_wake_rx, stop_flag))
        .ok();
}

pub fn shutdown(app: &AppHandle) {
    let Some(mgr) = get(app) else { return };
    mgr.stop_flag.store(true, Ordering::Relaxed);
    if let Some(mut session) = mgr.voice.lock().unwrap().take() {
        session.capture.stop();
    }
    let _ = mgr.wake_tx.send(());
    let _ = mgr.sync_wake_tx.send(());
}

/// Acorda o agendador de lembretes (com janela de graça estendida para recuperar alarmes perdidos
/// durante o sleep) e o laço de sync após retorno de sleep/hibernação.
pub fn on_system_wake(app: &AppHandle, slept_ms: i64) {
    let Some(mgr) = get(app) else { return };
    if slept_ms > 0 {
        let _ = mgr
            .pending_wake_slept_ms
            .fetch_max(slept_ms, Ordering::AcqRel);
    }
    let _ = mgr.wake_tx.send(());
    let _ = mgr.sync_wake_tx.send(());
}

/// Acorda o laço de sync de tarefas (ao parear celular, ligar relay, despausar ou voltar rede).
pub fn wake_sync(app: &AppHandle) {
    let Some(mgr) = get(app) else { return };
    let _ = mgr.sync_wake_tx.send(());
}

/// Janela de graça efetiva: 5 min em operação normal, ou `slept_ms + 5 min` (até 24 h) após wake.
pub fn effective_grace_ms(slept_ms: Option<i64>) -> i64 {
    match slept_ms {
        Some(ms) if ms > 0 => ms
            .saturating_add(TRIGGER_GRACE_MS)
            .min(MAX_WAKE_RECOVERY_MS),
        _ => TRIGGER_GRACE_MS,
    }
}

/// Quanto tempo o agendador deve dormir até o próximo alarme, ou `None` quando não há nenhum
/// alarme pendente (estaciona sem acordar até alguma tarefa mudar).
pub fn next_scheduler_wait(soonest_ms: Option<i64>, now_ms: i64) -> Option<Duration> {
    soonest_ms.map(|target| {
        let delta_ms = (target - now_ms).clamp(500, MAX_ALARM_WAIT_MS) as u64;
        Duration::from_millis(delta_ms)
    })
}

fn scheduler_loop(
    app: AppHandle,
    mgr: Arc<TaskManager>,
    wake_rx: mpsc::Receiver<()>,
    stop_flag: Arc<AtomicBool>,
) {
    let mut last_wall_ms = now_utc_ms();
    while !stop_flag.load(Ordering::Relaxed) {
        let now = now_utc_ms();
        let reported_slept = mgr.pending_wake_slept_ms.swap(0, Ordering::AcqRel);
        let wall_jump = now.saturating_sub(last_wall_ms);
        let slept_ms = if reported_slept > 0 {
            Some(reported_slept.max(wall_jump))
        } else if wall_jump > TRIGGER_GRACE_MS {
            Some(wall_jump)
        } else {
            None
        };
        last_wall_ms = now;
        let grace_ms = effective_grace_ms(slept_ms);

        purge_tombstones_if_due(&app, &mgr, now, false);
        let paused = crate::integrations::PAUSED.load(Ordering::Relaxed);
        let quiet = crate::avisos::is_quiet_now();
        if !paused && !quiet {
            let due_list = collect_due_alarms(&mgr, now, grace_ms);
            for (item, trigger_ms) in due_list {
                if dispatch_reminder(&app, &item) {
                    let mut fired = mgr.fired.lock().unwrap();
                    fired.insert(item.id.clone(), (item.version, trigger_ms));
                }
            }
        }

        match next_wait_duration(&mgr, now_utc_ms()) {
            Some(wait) => match wake_rx.recv_timeout(wait) {
                Ok(()) => while wake_rx.try_recv().is_ok() {},
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => break,
            },
            // Zero alarmes pendentes: estaciona completamente sem acordar a cada 15 s (0% CPU).
            None => match wake_rx.recv() {
                Ok(()) => while wake_rx.try_recv().is_ok() {},
                Err(_) => break,
            },
        }
    }
}

fn dismiss_if_active(app: &AppHandle, mgr: &TaskManager, item_id: &str) {
    mgr.fired.lock().unwrap().remove(item_id);
    clear_task_toast(app, item_id);
    let _ = app.emit_to(
        crate::island::WINDOW_LABEL,
        "task-dismiss",
        item_id.to_string(),
    );
    let _ = app.emit_to(crate::HUB_LABEL, "task-dismiss", item_id.to_string());
}

fn run_sync_once_for_app(
    app: &AppHandle,
    mgr: &TaskManager,
    manual: bool,
) -> Result<Option<(SyncV11CycleOutcome, Duration)>, String> {
    let Some((target, creds)) = crate::phone_link::mailbox_credentials(app) else {
        *mgr.sync_runtime.lock().unwrap() = SyncRuntimeState::default();
        return Ok(None);
    };
    let fp = SyncRuntimeState::creds_fingerprint(&target, &creds);
    let Some(_exec_guard) = mgr.sync_gate.enter() else {
        return Ok(None);
    };

    {
        let mut rt = mgr.sync_runtime.lock().unwrap();
        let changed = rt.sync_credentials(fp);
        if manual {
            rt.paused_fatal_or_revoked = false;
            rt.backoff_secs = 0;
        } else if !changed && rt.paused_fatal_or_revoked {
            return Ok(None);
        }
    }

    // Carrega notas fora das travas do TaskManager para evitar inversão com `NoteTaker::notes`.
    let notes_snapshot = crate::notes::snapshot_all_notes(app);
    let transport = RelayMailboxTransport;
    let now_ms = now_utc_ms();
    let outcome = execute_sync_cycle_v11(
        &mgr.local,
        &mgr.v11_bundle,
        &target,
        &creds,
        &transport,
        &notes_snapshot,
        now_ms,
        &|dirty| publish_dirty(app, dirty),
    )?;

    let next_wait = {
        let mut rt = mgr.sync_runtime.lock().unwrap();
        rt.sync_credentials(fp);
        rt.record_outcome(outcome.base.pause)
    };

    for id in &outcome.base.dismiss_ids {
        dismiss_if_active(app, mgr, id);
    }
    if outcome.base.changed_tasks {
        let _ = mgr.wake_tx.send(());
    }
    if outcome.base.changed_tasks
        || outcome.base.status_changed
        || outcome.v11_sent > 0
        || outcome.v11_confirmed > 0
    {
        emit_tasks_changed(app);
    }
    emit_task_sync_state(app, mgr);

    Ok(Some((outcome, next_wait)))
}

/// Leva à interface e à memória das notas o que o ciclo aplicou. Chamar sem trava presa.
fn publish_dirty(app: &AppHandle, dirty: SyncV11DirtyFlags) {
    if dirty.shortcuts_changed {
        emit_tasks_changed(app);
    }
    if dirty.personas_changed {
        let _ = app.emit_to(crate::HUB_LABEL, "personas-changed", ());
    }
    if dirty.conversations_changed {
        let _ = app.emit_to(crate::HUB_LABEL, "synced-conversations-changed", ());
    }
    if dirty.memory_changed {
        crate::memoria::hub::invalidar_cache_recall();
        let _ = app.emit_to(crate::HUB_LABEL, "synced-memory-changed", ());
    }
    if !dirty.note_ops.is_empty() {
        crate::notes::apply_remote_ops(app, &dirty.note_ops);
    }
}

fn sync_loop(
    app: AppHandle,
    mgr: Arc<TaskManager>,
    sync_wake_rx: mpsc::Receiver<()>,
    stop_flag: Arc<AtomicBool>,
) {
    while !stop_flag.load(Ordering::Relaxed) {
        if crate::integrations::PAUSED.load(Ordering::Relaxed) {
            // Pausado: estaciona sem acordar a cada 60 s (0% CPU).
            match sync_wake_rx.recv() {
                Ok(()) => while sync_wake_rx.try_recv().is_ok() {},
                Err(_) => break,
            }
            continue;
        }
        let wait = match run_sync_once_for_app(&app, &mgr, false) {
            Ok(Some((_, next_wait))) => Some(next_wait),
            // Sem celular pareado / credenciais de mailbox ou pausado por erro fatal: estaciona.
            Ok(None) => None,
            Err(_) => Some(Duration::from_secs(SYNC_POLL_INTERVAL_SECS)),
        };
        match wait {
            Some(wait) => match sync_wake_rx.recv_timeout(wait) {
                Ok(()) => while sync_wake_rx.try_recv().is_ok() {},
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => break,
            },
            None => match sync_wake_rx.recv() {
                Ok(()) => while sync_wake_rx.try_recv().is_ok() {},
                Err(_) => break,
            },
        }
    }
}

fn next_wait_duration(mgr: &TaskManager, now_ms: i64) -> Option<Duration> {
    let items = mgr.local.lock().unwrap().store.active_items();
    let mut soonest: Option<i64> = None;
    for item in &items {
        if item.done || item.is_tombstoned() {
            continue;
        }
        if let Some(at) = alarm_timestamp_ms_for(
            item.due_date.as_deref(),
            item.due_time.as_deref(),
            &item.time_zone,
            item.alert_minutes,
            item.snoozed_until.as_deref(),
            now_ms,
        ) {
            soonest = Some(soonest.map_or(at, |cur| cur.min(at)));
        }
    }
    next_scheduler_wait(soonest, now_ms)
}

fn collect_due_alarms(mgr: &TaskManager, now_ms: i64, grace_ms: i64) -> Vec<(TodoItem, i64)> {
    let items = mgr.local.lock().unwrap().store.active_items();
    let fired = mgr.fired.lock().unwrap();
    let mut out = Vec::new();
    for item in items {
        let already = fired.get(&item.id).copied();
        if let Some(trigger_ms) = due_trigger_with_grace(&item, now_ms, already, grace_ms) {
            out.push((item, trigger_ms));
        }
    }
    out
}

/// Calcula se a tarefa deve disparar aviso em `now_ms`, evitando duplicidade para o mesmo `trigger_ms`,
/// com janela de graça configurável (ex.: recuperação pós-sleep/hibernação).
pub fn due_trigger_with_grace(
    item: &TodoItem,
    now_ms: i64,
    last_fired: Option<(u32, i64)>,
    grace_ms: i64,
) -> Option<i64> {
    if item.done || item.is_tombstoned() || !item.has_alarm_time() {
        return None;
    }
    let trigger_ms = if let Some(snooze_ms) =
        crate::whatsapp::gateway::rfc3339_ms(item.snoozed_until.as_deref())
    {
        snooze_ms
    } else {
        let (y, m, d) = parse_date(item.due_date.as_deref()?)?;
        let (hh, mm) = model::parse_time(item.due_time.as_deref()?)?;
        let due_ms = utc_ms_from_local(y, m, d, hh, mm, &item.time_zone);
        let alert_ms = due_ms - (item.alert_minutes.max(0) as i64) * 60_000;
        let created_ms = crate::whatsapp::gateway::rfc3339_ms(Some(&item.created_at)).unwrap_or(0);
        if alert_ms + 1000 >= created_ms {
            alert_ms
        } else {
            due_ms
        }
    };

    if trigger_ms <= now_ms && (now_ms - trigger_ms) <= grace_ms.max(TRIGGER_GRACE_MS) {
        if last_fired.map(|(_, fired_ms)| fired_ms) == Some(trigger_ms) {
            return None;
        }
        return Some(trigger_ms);
    }
    None
}

fn format_reminder_subtitle(item: &TodoItem) -> String {
    let when = match (item.due_date.as_deref(), item.due_time.as_deref()) {
        (Some(d), Some(t)) => {
            if let Some((y, m, day)) = parse_date(d) {
                format!("{day:02}/{m:02}/{y:04} às {t}")
            } else {
                format!("{d} às {t}")
            }
        }
        (Some(d), None) => d.to_string(),
        _ => "Agora".into(),
    };
    if item.snoozed_until.is_some() {
        format!("Lembrete adiado · {when}")
    } else if item.alert_minutes > 0 {
        format!(
            "Vence às {} ({when})",
            item.due_time.as_deref().unwrap_or("")
        )
    } else {
        format!("Horário da tarefa · {when}")
    }
}

fn dispatch_reminder(app: &AppHandle, item: &TodoItem) -> bool {
    let Some(surface) = crate::avisos::direct_surface_for_app(app) else {
        return false;
    };

    let payload = TaskReminderPayload {
        id: item.id.clone(),
        text: item.text.clone(),
        due_date: item.due_date.clone(),
        due_time: item.due_time.clone(),
        priority: item.priority,
        alert_minutes: item.alert_minutes,
    };

    match surface {
        crate::avisos::Surface::Island => {
            let _ = app.emit_to(crate::island::WINDOW_LABEL, "task-reminder", &payload);
            let _ = app.emit_to(crate::HUB_LABEL, "task-reminder", &payload);
            true
        }
        crate::avisos::Surface::Toast => {
            let shown = if let Some(toasts) =
                app.try_state::<crate::permission_notifications::PermissionToasts>()
            {
                let subtitle = format_reminder_subtitle(item);
                crate::permission_notifications::show_task_reminder(
                    &toasts,
                    item.id.clone(),
                    item.text.clone(),
                    subtitle,
                );
                true
            } else {
                false
            };
            if shown {
                let _ = app.emit_to(crate::HUB_LABEL, "task-reminder", &payload);
            }
            shown
        }
        crate::avisos::Surface::SelfChat => false,
    }
}

fn clear_task_toast(app: &AppHandle, task_id: &str) {
    if let Some(toasts) = app.try_state::<crate::permission_notifications::PermissionToasts>() {
        crate::permission_notifications::clear_task_reminder(&toasts, task_id);
    }
}

pub fn handle_toast_action(
    app: &AppHandle,
    task_id: &str,
    action: crate::permission_notifications::TaskToastAction,
) {
    use crate::permission_notifications::TaskToastAction;
    let Some(mgr) = get(app) else { return };
    let now = now_utc_ms();
    match action {
        TaskToastAction::Snooze => {
            if let Ok(item) = mgr.local.lock().unwrap().snooze_and_enqueue(
                task_id,
                Some(TODO_ALARM_SNOOZE_MINUTES),
                now,
            ) {
                dismiss_if_active(app, &mgr, task_id);
                let _ = mgr.wake_tx.send(());
                let _ = mgr.sync_wake_tx.send(());
                emit_tasks_changed(app);
                emit_task_sync_state(app, &mgr);
                let _ = app.emit_to(crate::island::WINDOW_LABEL, "task-snoozed", &item.id);
            }
        }
        TaskToastAction::Complete => {
            if let Ok((outcome, changed)) =
                mgr.local
                    .lock()
                    .unwrap()
                    .toggle_done_and_enqueue(task_id, Some(true), now)
            {
                dismiss_if_active(app, &mgr, task_id);
                let _ = mgr.wake_tx.send(());
                if changed || outcome.next_occurrence.is_some() {
                    let _ = mgr.sync_wake_tx.send(());
                }
                emit_tasks_changed(app);
                emit_task_sync_state(app, &mgr);
                let _ = app.emit_to(
                    crate::island::WINDOW_LABEL,
                    "task-completed",
                    &outcome.item.id,
                );
            }
        }
        TaskToastAction::Open => {
            crate::show_hub(app, Some("tasks"));
            let _ = app.emit_to(crate::HUB_LABEL, "task-focus", task_id.to_string());
        }
    }
}

fn emit_tasks_changed(app: &AppHandle) {
    let _ = app.emit("tasks-changed", ());
}

fn emit_task_sync_state(app: &AppHandle, mgr: &TaskManager) {
    let creds = crate::phone_link::mailbox_credentials(app);
    let paired = creds.is_some();
    let status = {
        let local = mgr.local.lock().unwrap();
        local.sync.status(paired)
    };
    let payload = if status.paired
        && status.pending_outbox == 0
        && status.pending_peer == Some(0)
        && status.state == TaskSyncState::Synced
    {
        "synced"
    } else {
        "saved"
    };
    let _ = app.emit_to(crate::island::WINDOW_LABEL, "task-sync-state", payload);
    let _ = app.emit_to(crate::HUB_LABEL, "task-sync-state", payload);
}

/// Conta tarefas não concluídas (e não removidas) que estão atrasadas, vencem hoje ou são urgentes,
/// deduplicadas por id, em paridade com `computeSidebarCounts`.
pub(crate) fn count_pending_tasks(items: &[TodoItem], today_iso: &str) -> usize {
    let mut pending_ids = std::collections::HashSet::<&str>::new();
    for item in items {
        if item.done || item.is_tombstoned() {
            continue;
        }
        let due_overdue_or_today = item
            .due_date
            .as_deref()
            .is_some_and(|d| model::is_valid_date(d) && d <= today_iso);
        if due_overdue_or_today || item.priority == TodoPriority::Urgent {
            pending_ids.insert(item.id.as_str());
        }
    }
    pending_ids.len()
}

/// Contagem leve de tarefas pendentes para a barra lateral do Hub, sem `ensure_room`,
/// clonagem de atalhos ou consulta de voz/notificações.
pub(crate) fn sidebar_pending_count(app: &AppHandle, today_iso: &str) -> usize {
    let Some(mgr) = get(app) else {
        return 0;
    };
    let local = mgr.local.lock().unwrap();
    count_pending_tasks(local.store.all_items(), today_iso)
}

fn build_snapshot(app: &AppHandle, mgr: &TaskManager) -> TasksSnapshot {
    let creds = crate::phone_link::mailbox_credentials(app);
    let paired = creds.is_some();
    let mut room_changed = false;
    let (items, shortcuts, shortcuts_sync, quarantined_file, sync) = {
        let mut local = mgr.local.lock().unwrap();
        // Na restauração, a memória ainda é a de antes e não pode entrar na sala nova.
        if let Some((_, ref c)) = creds.as_ref().filter(|_| !mgr.sync_gate.is_paused()) {
            let LocalState { store, sync, .. } = &mut *local;
            if let Ok(changed) = sync.ensure_room(&c.room, store.all_items(), now_utc_ms()) {
                room_changed = changed;
            }
        }
        let shortcuts_sync = mgr
            .v11_bundle
            .pref_store
            .lock()
            .unwrap()
            .todo_shortcuts_status();
        (
            local.store.active_items(),
            local.store.shortcut_settings().clone(),
            shortcuts_sync,
            local.store.quarantined_file().map(str::to_string),
            local.sync.status(paired),
        )
    };
    if let Some((ref target, ref c)) = creds {
        let fp = SyncRuntimeState::creds_fingerprint(target, c);
        let creds_changed = {
            let mut rt = mgr.sync_runtime.lock().unwrap();
            let changed = rt.sync_credentials(fp);
            if room_changed {
                rt.paused_fatal_or_revoked = false;
                rt.backoff_secs = 0;
            }
            changed
        };
        if room_changed || creds_changed {
            let _ = mgr.sync_wake_tx.send(());
        }
    } else {
        *mgr.sync_runtime.lock().unwrap() = SyncRuntimeState::default();
    }

    let recording = mgr.voice.lock().unwrap().is_some();
    let windows_notifications_available = app
        .try_state::<crate::permission_notifications::PermissionToasts>()
        .is_some_and(|t| t.is_available());

    TasksSnapshot {
        items,
        shortcuts,
        shortcuts_sync,
        windows_notifications_available,
        voice_ready: speech::is_ready(),
        recording,
        quarantined_file,
        sync,
    }
}

// ── Ganchos locais do sync v1.1 (F12-06h) ────────────────────────────────────

/// Enfileira alteração local de `comment.settings`. Falha de sync nunca impede salvar localmente.
pub fn sync_hook_comment_settings(app: &AppHandle, settings: &CommentSettings) {
    let Some(mgr) = get(app) else { return };
    let now_ms = now_utc_ms();
    let enqueued = {
        let mut local = mgr.local.lock().unwrap();
        let LocalState { sync, v11, .. } = &mut *local;
        let device_id = sync.device_id_str().to_string();
        // Nunca pareado: nada a enviar; no primeiro encontro vale o celular (§9.3).
        if !v11.has_room() {
            return;
        }
        let mut pref = mgr.v11_bundle.pref_store.lock().unwrap();
        match pref.enqueue_local_comment_settings(v11, &device_id, settings, now_ms) {
            Ok(Some(_)) => true,
            Ok(None) => false,
            Err(_) => {
                crate::log::line("sync v1.1: falha ao enfileirar comment.settings");
                false
            }
        }
    };
    if enqueued {
        let _ = mgr.sync_wake_tx.send(());
    }
}

/// Alterna `enabled` da persona localmente e enfileira se for sincronizada do celular.
/// Retorna `None` se `TaskManager` não estiver ativo (caller faz fallback local).
pub fn sync_hook_persona_toggle(
    app: &AppHandle,
    persona_id: &str,
    enabled: bool,
) -> Option<Result<(), String>> {
    let mgr = get(app)?;
    let now_ms = now_utc_ms();
    let (res, enqueued) = {
        let mut local = mgr.local.lock().unwrap();
        let LocalState { sync, v11, .. } = &mut *local;
        let device_id = sync.device_id_str().to_string();
        let mut persona_store = mgr.v11_bundle.persona_store.lock().unwrap();
        match persona_store.set_enabled_and_enqueue(v11, &device_id, persona_id, enabled, now_ms) {
            Ok(Some(_)) => (Ok(()), true),
            Ok(None) => (Ok(()), false),
            Err(err) => {
                // Só propaga erro de domínio ("Persona não encontrada."); falha de sync é registrada.
                if err.contains("não encontrada") {
                    (Err(err), false)
                } else {
                    crate::log::line("sync v1.1: falha ao enfileirar toggle de persona");
                    (Ok(()), false)
                }
            }
        }
    };
    if enqueued {
        let _ = mgr.sync_wake_tx.send(());
    }
    Some(res)
}

/// Enfileira nota pronta recém-criada ou editada (deduplicada por hash do payload).
pub fn sync_hook_note_upsert(app: &AppHandle, note: &Note) {
    if note.status != NoteStatus::Ready {
        return;
    }
    let Some(mgr) = get(app) else { return };
    let now_ms = now_utc_ms();
    let enqueued = {
        let mut local = mgr.local.lock().unwrap();
        let LocalState { sync, v11, .. } = &mut *local;
        let device_id = sync.device_id_str().to_string();
        // Nunca pareado: não acumula notas; o envio inicial leva o estado atual.
        if !v11.has_room() {
            return;
        }
        let mut note_store = mgr.v11_bundle.note_store.lock().unwrap();
        match note_store.enqueue_note_upsert(note, v11, &device_id, now_ms) {
            Ok(v) => v,
            Err(_) => {
                crate::log::line("sync v1.1: falha ao enfileirar nota");
                false
            }
        }
    };
    if enqueued {
        let _ = mgr.sync_wake_tx.send(());
    }
}

/// Núcleo testável do gancho de sync em lote para notas recém-importadas.
/// Adquire `local` e `note_store` uma única vez, ignora se não houver sala pareada
/// e envia um único sinal em `sync_wake_tx` quando pelo menos uma nota entra na outbox.
fn enqueue_imported_notes_batch_in(
    local_mutex: &Mutex<LocalState>,
    note_store_mutex: &Mutex<NoteSyncStore>,
    sync_wake_tx: &Sender<()>,
    notes: &[Note],
    now_ms: i64,
) -> usize {
    if notes.is_empty() || !notes.iter().any(|n| n.status == NoteStatus::Ready) {
        return 0;
    }
    let enqueued = {
        let mut local = local_mutex.lock().unwrap();
        let LocalState { sync, v11, .. } = &mut *local;
        // Nunca pareado: não acumula notas; o envio inicial leva o estado atual.
        if !v11.has_room() {
            return 0;
        }
        let device_id = sync.device_id_str().to_string();
        let mut note_store = note_store_mutex.lock().unwrap();
        match note_store.enqueue_imported_notes(notes, v11, &device_id, now_ms) {
            Ok(count) => count,
            Err(_) => {
                crate::log::line("sync v1.1: falha ao enfileirar notas importadas");
                0
            }
        }
    };
    if enqueued > 0 {
        let _ = sync_wake_tx.send(());
    }
    enqueued
}

/// Enfileira em lote notas prontas recém-importadas (inclusive com data de frontmatter
/// anterior a 30 dias), adquirindo as travas e acordando o worker de sync uma única vez.
pub fn sync_hook_notes_imported(app: &AppHandle, notes: &[Note]) {
    if notes.is_empty() || !notes.iter().any(|n| n.status == NoteStatus::Ready) {
        return;
    }
    let Some(mgr) = get(app) else { return };
    let now_ms = now_utc_ms();
    let _ = enqueue_imported_notes_batch_in(
        &mgr.local,
        &mgr.v11_bundle.note_store,
        &mgr.sync_wake_tx,
        notes,
        now_ms,
    );
}

/// Registra tombstone curto de nota apagada e limpa comentários locais associados sem gerar
/// mutação por comentário (§9.6 / §9.7).
pub fn sync_hook_note_deleted(app: &AppHandle, note_id: &str) {
    let Some(mgr) = get(app) else { return };
    let now_ms = now_utc_ms();
    let enqueued = {
        let mut local = mgr.local.lock().unwrap();
        let LocalState { sync, v11, .. } = &mut *local;
        let device_id = sync.device_id_str().to_string();
        let mut note_store = mgr.v11_bundle.note_store.lock().unwrap();
        let mut comment_store = mgr.v11_bundle.comment_store.lock().unwrap();
        let sent_note = match note_store.enqueue_note_delete(note_id, v11, &device_id, now_ms) {
            Ok(v) => v,
            Err(_) => {
                crate::log::line("sync v1.1: falha ao enfileirar exclusão de nota");
                false
            }
        };
        if comment_store
            .cleanup_for_deleted_note(note_id, v11)
            .is_err()
        {
            crate::log::line("sync v1.1: falha ao limpar comentários de nota excluída");
        }
        sent_note
    };
    if enqueued {
        let _ = mgr.sync_wake_tx.send(());
    }
}

/// Enfileira comentário recém-criado (de persona ou usuário) se a nota já foi sincronizada.
pub fn sync_hook_comment_created(app: &AppHandle, note_id: &str, comment: &NoteComment) {
    let Some(mgr) = get(app) else { return };
    let now_ms = now_utc_ms();
    let enqueued = {
        let mut local = mgr.local.lock().unwrap();
        let LocalState { sync, v11, .. } = &mut *local;
        let device_id = sync.device_id_str().to_string();
        let note_store = mgr.v11_bundle.note_store.lock().unwrap();
        let mut comment_store = mgr.v11_bundle.comment_store.lock().unwrap();
        match comment_store.enqueue_comment_created(
            note_id,
            comment,
            &note_store,
            v11,
            &device_id,
            now_ms,
        ) {
            Ok(v) => v,
            Err(_) => {
                crate::log::line("sync v1.1: falha ao enfileirar comentário");
                false
            }
        }
    };
    if enqueued {
        let _ = mgr.sync_wake_tx.send(());
    }
}

/// Enfileira tombstone curto de comentário apagado.
pub fn sync_hook_comment_deleted(app: &AppHandle, note_id: &str, comment_id: &str) {
    let Some(mgr) = get(app) else { return };
    let now_ms = now_utc_ms();
    let enqueued = {
        let mut local = mgr.local.lock().unwrap();
        let LocalState { sync, v11, .. } = &mut *local;
        let device_id = sync.device_id_str().to_string();
        let note_store = mgr.v11_bundle.note_store.lock().unwrap();
        let mut comment_store = mgr.v11_bundle.comment_store.lock().unwrap();
        match comment_store.enqueue_comment_delete(
            note_id,
            comment_id,
            &note_store,
            v11,
            &device_id,
            now_ms,
        ) {
            Ok(v) => v,
            Err(_) => {
                crate::log::line("sync v1.1: falha ao enfileirar exclusão de comentário");
                false
            }
        }
    };
    if enqueued {
        let _ = mgr.sync_wake_tx.send(());
    }
}

/// Informa se há celular pareado anunciando `note` e quantas notas prontas anteriores ainda não saíram.
pub fn notes_older_sync_status(app: &AppHandle, notes: &[Note]) -> (bool, usize) {
    let Some(mgr) = get(app) else {
        return (false, 0);
    };
    let paired = crate::phone_link::mailbox_credentials(app).is_some();
    if !paired {
        return (false, 0);
    }
    let peer_supports_note = mgr.local.lock().unwrap().v11.peer_supports("note", false);
    if !peer_supports_note {
        return (false, 0);
    }
    let older_count = mgr
        .v11_bundle
        .note_store
        .lock()
        .unwrap()
        .count_older_unsynced_notes(notes);
    (true, older_count)
}

/// Enfileira notas anteriores prontas e seus comentários em memória, persistindo
/// `v11`, `note_store` e `comment_store` no máximo uma vez cada (nessa ordem).
pub(crate) fn enqueue_older_notes_and_comments_batch(
    v11: &mut SyncV11Store,
    note_store: &mut NoteSyncStore,
    comment_store: &mut NoteCommentSyncStore,
    notes: &[Note],
    device_id: &str,
    now_ms: i64,
) -> Result<usize, String> {
    let (count, mut v11_dirty, notes_dirty) =
        note_store.enqueue_older_notes_in_memory(notes, v11, device_id, now_ms)?;
    let (_, comment_v11_dirty, comments_dirty) = comment_store
        .enqueue_existing_comments_for_notes_in_memory(notes, note_store, v11, device_id, now_ms)?;
    v11_dirty |= comment_v11_dirty;
    if v11_dirty {
        v11.persist()?;
    }
    if notes_dirty {
        note_store.persist()?;
    }
    if comments_dirty {
        comment_store.persist()?;
    }
    Ok(count)
}

/// Botão "Enviar notas anteriores ao celular" (D-097): enfileira notas anteriores prontas e seus
/// comentários (depois das notas).
pub fn enqueue_older_notes_for_sync(app: &AppHandle, notes: &[Note]) -> Result<usize, String> {
    let mgr = get(app).ok_or_else(|| "Gerenciador de tarefas indisponível.".to_string())?;
    let now_ms = now_utc_ms();
    let enqueued = {
        let mut local = mgr.local.lock().unwrap();
        let LocalState { sync, v11, .. } = &mut *local;
        let device_id = sync.device_id_str().to_string();
        let mut note_store = mgr.v11_bundle.note_store.lock().unwrap();
        let mut comment_store = mgr.v11_bundle.comment_store.lock().unwrap();
        enqueue_older_notes_and_comments_batch(
            v11,
            &mut note_store,
            &mut comment_store,
            notes,
            &device_id,
            now_ms,
        )?
    };
    if enqueued > 0 {
        let _ = mgr.sync_wake_tx.send(());
    }
    Ok(enqueued)
}

/// Tarefa só com o título: sem data, hora, prioridade, alarme nem subtarefas.
fn plain_task_input(text: String) -> CreateTaskInput {
    CreateTaskInput {
        text,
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
    }
}

/// Cria uma tarefa só com o título (ex.: "Virar tarefa" no Anotador), pelo mesmo caminho de `LocalState::create_and_enqueue`.
pub fn create_plain(app: &AppHandle, text: String) -> Result<TodoItem, String> {
    let mgr = get(app).ok_or_else(|| "Gerenciador de tarefas indisponível.".to_string())?;
    let item = mgr
        .local
        .lock()
        .unwrap()
        .create_and_enqueue(plain_task_input(text), now_utc_ms())?;
    let _ = mgr.wake_tx.send(());
    let _ = mgr.sync_wake_tx.send(());
    emit_tasks_changed(app);
    emit_task_sync_state(app, &mgr);
    Ok(item)
}

/// Tarefa já criada com origem em (`session_id`, `item_id`), se houver .
pub fn find_by_source(app: &AppHandle, session_id: &str, item_id: &str) -> Option<String> {
    let mgr = get(app)?;
    let local = mgr.local.lock().unwrap();
    local
        .store
        .all_items()
        .iter()
        .find(|i| {
            i.source
                .as_ref()
                .is_some_and(|s| s.session_id == session_id && s.item_id == item_id)
        })
        .map(|i| i.id.clone())
}

/// Como `create_plain`, guardando de qual nota a tarefa veio.
pub fn create_from_note(
    app: &AppHandle,
    text: String,
    note_id: &str,
    item_id: &str,
    excerpt: &str,
) -> Result<TodoItem, String> {
    let mgr = get(app).ok_or_else(|| "Gerenciador de tarefas indisponível.".to_string())?;
    let mut input = plain_task_input(text);
    input.source = Some(TodoSource {
        session_id: note_id.to_string(),
        item_id: item_id.to_string(),
        excerpt: excerpt.to_string(),
        clock: None,
    });
    let item = mgr
        .local
        .lock()
        .unwrap()
        .create_and_enqueue(input, now_utc_ms())?;
    let _ = mgr.wake_tx.send(());
    let _ = mgr.sync_wake_tx.send(());
    emit_tasks_changed(app);
    emit_task_sync_state(app, &mgr);
    Ok(item)
}

// ── Comandos Tauri ───────────────────────────────────────────────────────────

#[tauri::command]
pub fn tasks_state(app: AppHandle, mgr: State<Arc<TaskManager>>) -> TasksSnapshot {
    build_snapshot(&app, &mgr)
}

/// Lista turnos de conversa sincronizados do celular para uma persona (somente leitura, restrito ao Hub).
#[tauri::command]
pub fn tasks_synced_conversations(
    window: tauri::WebviewWindow,
    mgr: State<Arc<TaskManager>>,
    character_id: String,
) -> Result<Vec<sync_conversations::SyncedConversationTurn>, String> {
    crate::window_guard::only_hub(&window)?;
    let trimmed = character_id.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    let guard = mgr.v11_bundle.conversation_store.lock().unwrap();
    Ok(guard.list_for_character(trimmed))
}

#[tauri::command]
pub async fn tasks_propose_from_text(app: AppHandle, text: String) -> Result<TodoProposal, String> {
    let trimmed = text.trim().to_string();
    if trimmed.is_empty() {
        return Err("Escreva ou dite a tarefa antes de gerar o cartão.".into());
    }
    let settings = app
        .try_state::<crate::Shared>()
        .map(|s| s.settings.lock().unwrap().clone());
    let now = now_utc_ms();
    let zone = model::TODO_TIME_ZONE;
    proposal::propose_with(&trimmed, now, zone, |sys, usr| async move {
        let Some(cfg) = settings else {
            return Err("Configurações indisponíveis".into());
        };
        crate::chat::complete_oneshot(&cfg, &sys, &usr, 256, Duration::from_secs(20)).await
    })
    .await
}

#[tauri::command]
pub fn tasks_voice_start(app: AppHandle, mgr: State<Arc<TaskManager>>) -> Result<(), String> {
    if !speech::is_ready() {
        return Err(
            "Baixe o modelo de voz em Configurações → Reconhecimento para ditar tarefas.".into(),
        );
    }
    let mut voice_slot = mgr.voice.lock().unwrap();
    if voice_slot.is_some() {
        return Ok(());
    }
    let mic = crate::flow::get(&app).and_then(|f| {
        let m = f.store.lock().unwrap().prefs.mic.clone();
        (!m.is_empty()).then_some(m)
    });
    let samples = Arc::new(Mutex::new(Vec::<f32>::new()));
    let sink_buf = samples.clone();
    let capture = audio::Capture::start(audio::Source::Mic(mic), move |chunk| {
        let mut buf = sink_buf.lock().unwrap();
        if buf.len() < MAX_VOICE_SAMPLES {
            let room = MAX_VOICE_SAMPLES - buf.len();
            buf.extend_from_slice(&chunk[..chunk.len().min(room)]);
        }
    })
    .map_err(|_| "Microfone indisponível ou sem permissão.".to_string())?;

    *voice_slot = Some(VoiceSession { capture, samples });
    let _ = app.emit("tasks-voice-state", true);
    Ok(())
}

#[tauri::command]
pub async fn tasks_voice_stop(
    app: AppHandle,
    mgr: State<'_, Arc<TaskManager>>,
) -> Result<Option<TodoProposal>, String> {
    let samples = {
        let mut voice_slot = mgr.voice.lock().unwrap();
        let Some(mut session) = voice_slot.take() else {
            return Ok(None);
        };
        session.capture.stop();
        let buf = std::mem::take(&mut *session.samples.lock().unwrap());
        buf
    };
    let _ = app.emit("tasks-voice-state", false);
    if samples.len() < (speech::SAMPLE_RATE as usize) / 4 {
        return Ok(None);
    }
    let transcript = tauri::async_runtime::spawn_blocking(move || speech::transcribe(&samples))
        .await
        .map_err(|e| e.to_string())?;
    let Some(t) = transcript else {
        return Ok(None);
    };
    let text = t.text.trim().to_string();
    if text.is_empty() {
        return Ok(None);
    }
    let prop = tasks_propose_from_text(app, text).await?;
    Ok(Some(prop))
}

#[tauri::command]
pub fn tasks_voice_cancel(app: AppHandle, mgr: State<Arc<TaskManager>>) {
    if let Some(mut session) = mgr.voice.lock().unwrap().take() {
        session.capture.stop();
    }
    let _ = app.emit("tasks-voice-state", false);
}

/// Persiste uma proposta de tarefa confirmada pelo usuário e notifica sync/UI.
pub fn confirm_proposal_with_manager(
    app: &AppHandle,
    mgr: &Arc<TaskManager>,
    input: ConfirmProposalInput,
) -> Result<TodoItem, String> {
    let text = input.text.trim().to_string();
    if text.is_empty() {
        return Err("Escreva o título da tarefa antes de confirmar.".into());
    }
    let item = mgr.local.lock().unwrap().create_and_enqueue(
        CreateTaskInput {
            text,
            due: None,
            due_date: input.due_date,
            due_time: input.due_time,
            time_zone: input.time_zone,
            alert_minutes: input.alert_minutes,
            priority: input.priority,
            tags: input.tags,
            subtasks: input.subtasks,
            recurrence: input.recurrence,
            source: None,
        },
        now_utc_ms(),
    )?;
    let _ = mgr.wake_tx.send(());
    let _ = mgr.sync_wake_tx.send(());
    emit_tasks_changed(app);
    emit_task_sync_state(app, mgr);
    Ok(item)
}

#[tauri::command]
pub fn tasks_confirm_proposal(
    app: AppHandle,
    mgr: State<Arc<TaskManager>>,
    input: ConfirmProposalInput,
) -> Result<TodoItem, String> {
    confirm_proposal_with_manager(&app, &mgr, input)
}

#[tauri::command]
pub fn tasks_update(
    app: AppHandle,
    mgr: State<Arc<TaskManager>>,
    input: UpdateTaskInput,
) -> Result<TodoItem, String> {
    let item = mgr
        .local
        .lock()
        .unwrap()
        .update_and_enqueue(input, now_utc_ms())?;
    dismiss_if_active(&app, &mgr, &item.id);
    let _ = mgr.wake_tx.send(());
    let _ = mgr.sync_wake_tx.send(());
    emit_tasks_changed(&app);
    emit_task_sync_state(&app, &mgr);
    Ok(item)
}

#[tauri::command]
pub fn tasks_toggle_done(
    app: AppHandle,
    mgr: State<Arc<TaskManager>>,
    id: String,
    done: Option<bool>,
) -> Result<ToggleDoneOutcome, String> {
    toggle_done_for(&app, &mgr, &id, done)
}

#[tauri::command]
pub fn tasks_snooze(
    app: AppHandle,
    mgr: State<Arc<TaskManager>>,
    id: String,
    minutes: Option<i64>,
) -> Result<TodoItem, String> {
    let item = mgr
        .local
        .lock()
        .unwrap()
        .snooze_and_enqueue(&id, minutes, now_utc_ms())?;
    dismiss_if_active(&app, &mgr, &id);
    let _ = mgr.wake_tx.send(());
    let _ = mgr.sync_wake_tx.send(());
    emit_tasks_changed(&app);
    emit_task_sync_state(&app, &mgr);
    let _ = app.emit_to(crate::island::WINDOW_LABEL, "task-snoozed", &item.id);
    Ok(item)
}

#[tauri::command]
pub fn tasks_delete(
    app: AppHandle,
    mgr: State<Arc<TaskManager>>,
    id: String,
) -> Result<TodoItem, String> {
    let item = mgr
        .local
        .lock()
        .unwrap()
        .delete_and_enqueue(&id, now_utc_ms())?;
    dismiss_if_active(&app, &mgr, &id);
    let _ = mgr.wake_tx.send(());
    let _ = mgr.sync_wake_tx.send(());
    emit_tasks_changed(&app);
    emit_task_sync_state(&app, &mgr);
    Ok(item)
}

#[tauri::command]
pub fn tasks_restore(
    app: AppHandle,
    mgr: State<Arc<TaskManager>>,
    id: String,
) -> Result<TodoItem, String> {
    let item = mgr
        .local
        .lock()
        .unwrap()
        .restore_and_enqueue(&id, now_utc_ms())?;
    let _ = mgr.wake_tx.send(());
    let _ = mgr.sync_wake_tx.send(());
    emit_tasks_changed(&app);
    emit_task_sync_state(&app, &mgr);
    Ok(item)
}

#[tauri::command]
pub fn tasks_bulk_reschedule(
    app: AppHandle,
    mgr: State<Arc<TaskManager>>,
    entries: Vec<BulkRescheduleEntry>,
) -> Result<Vec<TodoItem>, String> {
    let items = mgr
        .local
        .lock()
        .unwrap()
        .bulk_reschedule_and_enqueue(entries, now_utc_ms())?;
    for item in &items {
        dismiss_if_active(&app, &mgr, &item.id);
    }
    if !items.is_empty() {
        let _ = mgr.wake_tx.send(());
        let _ = mgr.sync_wake_tx.send(());
        emit_tasks_changed(&app);
        emit_task_sync_state(&app, &mgr);
    }
    Ok(items)
}

#[tauri::command]
pub fn tasks_bulk_delete(
    app: AppHandle,
    mgr: State<Arc<TaskManager>>,
    ids: Vec<String>,
) -> Result<Vec<TodoItem>, String> {
    let items = mgr
        .local
        .lock()
        .unwrap()
        .bulk_delete_and_enqueue(&ids, now_utc_ms())?;
    for item in &items {
        dismiss_if_active(&app, &mgr, &item.id);
    }
    if !items.is_empty() {
        let _ = mgr.wake_tx.send(());
        let _ = mgr.sync_wake_tx.send(());
        emit_tasks_changed(&app);
        emit_task_sync_state(&app, &mgr);
    }
    Ok(items)
}

#[tauri::command]
pub fn tasks_bulk_restore(
    app: AppHandle,
    mgr: State<Arc<TaskManager>>,
    ids: Vec<String>,
) -> Result<Vec<TodoItem>, String> {
    let items = mgr
        .local
        .lock()
        .unwrap()
        .bulk_restore_and_enqueue(&ids, now_utc_ms())?;
    if !items.is_empty() {
        let _ = mgr.wake_tx.send(());
        let _ = mgr.sync_wake_tx.send(());
        emit_tasks_changed(&app);
        emit_task_sync_state(&app, &mgr);
    }
    Ok(items)
}

#[tauri::command]
pub fn tasks_undo_complete(
    app: AppHandle,
    mgr: State<Arc<TaskManager>>,
    id: String,
    spawned_occurrence_id: Option<String>,
) -> Result<UndoCompleteOutcome, String> {
    let outcome = mgr.local.lock().unwrap().undo_complete_and_enqueue(
        &id,
        spawned_occurrence_id.as_deref(),
        now_utc_ms(),
    )?;
    dismiss_if_active(&app, &mgr, &outcome.item.id);
    if let Some(ref removed) = outcome.removed_occurrence {
        dismiss_if_active(&app, &mgr, &removed.id);
    }
    let _ = mgr.wake_tx.send(());
    let _ = mgr.sync_wake_tx.send(());
    emit_tasks_changed(&app);
    emit_task_sync_state(&app, &mgr);
    Ok(outcome)
}

#[tauri::command]
pub fn tasks_add_subtask(
    app: AppHandle,
    mgr: State<Arc<TaskManager>>,
    task_id: String,
    text: String,
) -> Result<TodoItem, String> {
    let item = mgr
        .local
        .lock()
        .unwrap()
        .add_subtask_and_enqueue(&task_id, &text, now_utc_ms())?;
    let _ = mgr.sync_wake_tx.send(());
    emit_tasks_changed(&app);
    emit_task_sync_state(&app, &mgr);
    Ok(item)
}

#[tauri::command]
pub fn tasks_toggle_subtask(
    app: AppHandle,
    mgr: State<Arc<TaskManager>>,
    task_id: String,
    subtask_id: String,
) -> Result<TodoItem, String> {
    let item = mgr.local.lock().unwrap().toggle_subtask_and_enqueue(
        &task_id,
        &subtask_id,
        now_utc_ms(),
    )?;
    let _ = mgr.sync_wake_tx.send(());
    emit_tasks_changed(&app);
    emit_task_sync_state(&app, &mgr);
    Ok(item)
}

#[tauri::command]
pub fn tasks_remove_subtask(
    app: AppHandle,
    mgr: State<Arc<TaskManager>>,
    task_id: String,
    subtask_id: String,
) -> Result<TodoItem, String> {
    let item = mgr.local.lock().unwrap().remove_subtask_and_enqueue(
        &task_id,
        &subtask_id,
        now_utc_ms(),
    )?;
    let _ = mgr.sync_wake_tx.send(());
    emit_tasks_changed(&app);
    emit_task_sync_state(&app, &mgr);
    Ok(item)
}

#[tauri::command]
pub fn tasks_save_shortcut_settings(
    app: AppHandle,
    mgr: State<Arc<TaskManager>>,
    settings: TodoShortcutSettings,
) -> Result<TodoShortcutSettings, String> {
    let now_ms = now_utc_ms();
    let (saved, enqueued) = {
        let mut local = mgr.local.lock().unwrap();
        local.store.set_shortcut_settings(settings)?;
        let saved = local.store.shortcut_settings().clone();
        let LocalState { sync, v11, .. } = &mut *local;
        let device_id = sync.device_id_str().to_string();
        let mut pref = mgr.v11_bundle.pref_store.lock().unwrap();
        // Chama sempre (atualiza o aviso de horários), mas só fica na fila com sala conhecida.
        let has_room = v11.has_room();
        let enqueued = match pref.enqueue_local_todo_shortcuts(v11, &device_id, &saved, now_ms) {
            Ok(Some(_)) if !has_room => {
                v11.remove_outbox_entity("preference", TODO_SHORTCUTS_ID);
                if v11.persist().is_err() {
                    crate::log::line("sync v1.1: falha ao gravar a fila");
                }
                false
            }
            Ok(Some(_)) => true,
            Ok(None) => false,
            Err(_) => {
                crate::log::line("sync v1.1: falha ao enfileirar todo.shortcuts");
                false
            }
        };
        (saved, enqueued)
    };
    if enqueued {
        let _ = mgr.sync_wake_tx.send(());
    }
    emit_tasks_changed(&app);
    emit_task_sync_state(&app, &mgr);
    Ok(saved)
}

#[tauri::command]
pub fn tasks_open_page(app: AppHandle, task_id: Option<String>) {
    crate::show_hub(&app, Some("tasks"));
    if let Some(id) = task_id {
        let _ = app.emit_to(crate::HUB_LABEL, "task-focus", id);
    }
}

/// Dispara manualmente o aviso (Windows + Ilha) de uma tarefa específica para conferência.
#[tauri::command]
pub fn tasks_preview_reminder(
    app: AppHandle,
    mgr: State<Arc<TaskManager>>,
    id: String,
) -> Result<(), String> {
    let item = mgr
        .local
        .lock()
        .unwrap()
        .store
        .get(&id)
        .cloned()
        .ok_or_else(|| "Tarefa não encontrada.".to_string())?;
    dispatch_reminder(&app, &item);
    Ok(())
}

#[tauri::command]
pub async fn tasks_sync_now(app: AppHandle) -> Result<TasksSnapshot, String> {
    let mgr = get(&app).ok_or_else(|| "Gerenciador de tarefas indisponível.".to_string())?;
    let app_clone = app.clone();
    let mgr_clone = mgr.clone();
    tauri::async_runtime::spawn_blocking(move || {
        run_sync_once_for_app(&app_clone, &mgr_clone, true).map(|_| ())
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(build_snapshot(&app, &mgr))
}

#[tauri::command]
pub fn tasks_resolve_conflict(
    app: AppHandle,
    conflict_id: String,
    choice: String,
) -> Result<TasksSnapshot, String> {
    let mgr = get(&app).ok_or_else(|| "Gerenciador de tarefas indisponível.".to_string())?;
    let now = now_utc_ms();
    let changed = mgr
        .local
        .lock()
        .unwrap()
        .resolve_conflict(&conflict_id, &choice, now)?;
    if changed {
        let _ = mgr.sync_wake_tx.send(());
    }
    emit_tasks_changed(&app);
    emit_task_sync_state(&app, &mgr);
    Ok(build_snapshot(&app, &mgr))
}

#[cfg(test)]
mod tests {
    use self::sync::{run_sync_cycle, MailboxTransport, SyncEnvelope};
    use super::*;
    use crate::phone_link::relay_client::{
        Credentials, MailboxAckResponse, MailboxEnvelopeItem, MailboxHttpError,
        MailboxListResponse, MailboxPostOutcome, MailboxStatsResponse, Target,
    };
    use crate::phone_link::relay_crypto::{
        base64url_encode, k_mailbox, seal_mailbox, MailboxRole, PairingKey,
    };
    use model::{TodoRecurrence, TodoRepeatFrequency, TODO_TIME_ZONE};

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "lumen-tasks-mod-{name}-{}-{}",
            std::process::id(),
            sync::new_uuid_v4()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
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

    fn sample_item(
        created_at: &str,
        due_date: &str,
        due_time: &str,
        alert_minutes: i32,
    ) -> TodoItem {
        TodoItem {
            id: "task-1".into(),
            text: "Enviar orçamento".into(),
            due: "".into(),
            due_date: Some(due_date.into()),
            due_time: Some(due_time.into()),
            time_zone: TODO_TIME_ZONE.into(),
            alert_minutes,
            priority: TodoPriority::Normal,
            tags: Vec::new(),
            subtasks: Vec::new(),
            recurrence: None,
            series_id: None,
            done: false,
            created_at: created_at.into(),
            done_at: None,
            snoozed_until: None,
            source: None,
            source_stale: false,
            original_due_date: None,
            rollover_count: 0,
            last_rollover_at: None,
            version: 1,
            deleted_at: None,
        }
    }

    #[test]
    fn scheduler_triggers_once_per_version_and_respects_due_fallback() {
        // Criada às 13:00 local (16:00Z), vence 14:30 local com alerta 20m -> dispara 14:10 local.
        let item = sample_item(
            "2026-11-14T16:00:00Z",
            "2026-11-14",
            "14:30",
            TODO_DEFAULT_ALERT_MINUTES,
        );
        let at_14_09 = utc_ms_from_local(2026, 11, 14, 14, 9, TODO_TIME_ZONE);
        let at_14_10_05 = utc_ms_from_local(2026, 11, 14, 14, 10, TODO_TIME_ZONE) + 5000;
        assert_eq!(
            due_trigger_with_grace(&item, at_14_09, None, TRIGGER_GRACE_MS),
            None
        );
        let trigger = due_trigger_with_grace(&item, at_14_10_05, None, TRIGGER_GRACE_MS)
            .expect("dispara às 14:10");
        assert_eq!(
            due_trigger_with_grace(
                &item,
                at_14_10_05 + 10_000,
                Some((1, trigger)),
                TRIGGER_GRACE_MS
            ),
            None
        );

        // Criada às 14:15 local com vencimento 14:30 e alerta 20m (alerta 14:10 já passou): dispara às 14:30.
        let late_item = sample_item("2026-11-14T17:15:00Z", "2026-11-14", "14:30", 20);
        let at_14_20 = utc_ms_from_local(2026, 11, 14, 14, 20, TODO_TIME_ZONE);
        let at_14_30 = utc_ms_from_local(2026, 11, 14, 14, 30, TODO_TIME_ZONE);
        assert_eq!(
            due_trigger_with_grace(&late_item, at_14_20, None, TRIGGER_GRACE_MS),
            None
        );
        assert_eq!(
            due_trigger_with_grace(&late_item, at_14_30, None, TRIGGER_GRACE_MS),
            Some(at_14_30)
        );
    }

    #[test]
    fn snoozed_task_fires_at_snoozed_until() {
        let mut item = sample_item("2026-11-14T16:00:00Z", "2026-11-14", "14:30", 20);
        item.version = 2;
        item.snoozed_until = Some("2026-11-14T17:25:00Z".into()); // 14:25 local
        let at_14_24 = utc_ms_from_local(2026, 11, 14, 14, 24, TODO_TIME_ZONE);
        let at_14_25 = utc_ms_from_local(2026, 11, 14, 14, 25, TODO_TIME_ZONE);
        assert_eq!(
            due_trigger_with_grace(&item, at_14_24, None, TRIGGER_GRACE_MS),
            None
        );
        assert_eq!(
            due_trigger_with_grace(&item, at_14_25, None, TRIGGER_GRACE_MS),
            Some(at_14_25)
        );
    }

    #[test]
    fn wake_recovery_fires_reminders_missed_during_long_sleep_and_parks_without_alarms() {
        let item = sample_item("2026-11-14T16:00:00Z", "2026-11-14", "14:30", 20);
        let trigger_14_10 = utc_ms_from_local(2026, 11, 14, 14, 10, TODO_TIME_ZONE);
        // Acordou 45 min após o alarme (fora dos 5 min normais): sem wake é ignorado,
        // com recuperação pós-sleep de 60 min dispara uma única vez.
        let woke_at_14_55 = trigger_14_10 + 45 * 60_000;
        assert_eq!(
            due_trigger_with_grace(&item, woke_at_14_55, None, TRIGGER_GRACE_MS),
            None
        );
        let grace = effective_grace_ms(Some(60 * 60_000));
        assert_eq!(
            due_trigger_with_grace(&item, woke_at_14_55, None, grace),
            Some(trigger_14_10)
        );
        assert_eq!(
            due_trigger_with_grace(&item, woke_at_14_55, Some((1, trigger_14_10)), grace),
            None
        );
        // Janela máxima de recuperação limitada a 24 h.
        assert_eq!(
            effective_grace_ms(Some(72 * 60 * 60_000)),
            MAX_WAKE_RECOVERY_MS
        );
        // Zero alarmes pendentes -> None (estaciona sem acordar a cada 15 s).
        assert_eq!(next_scheduler_wait(None, woke_at_14_55), None);
        assert_eq!(
            next_scheduler_wait(Some(woke_at_14_55 + 20 * 60_000), woke_at_14_55),
            Some(Duration::from_secs(20 * 60))
        );
    }

    #[test]
    fn remote_text_or_priority_edit_does_not_refire_but_new_schedule_or_cleared_fired_does() {
        // Criada às 13:00 local (16:00Z), vence 14:30 local com alerta 20m -> dispara 14:10 local.
        let mut item = sample_item("2026-11-14T16:00:00Z", "2026-11-14", "14:30", 20);
        let trigger_14_10 = utc_ms_from_local(2026, 11, 14, 14, 10, TODO_TIME_ZONE);
        let at_14_10_05 = trigger_14_10 + 5_000;
        let at_14_12 = trigger_14_10 + 120_000; // ainda dentro de TRIGGER_GRACE_MS (5m)

        assert_eq!(
            due_trigger_with_grace(&item, at_14_10_05, None, TRIGGER_GRACE_MS),
            Some(trigger_14_10)
        );

        // Edição remota só de texto/prioridade/subtarefa muda `version`, mantendo o mesmo `trigger_ms`.
        item.text = "Enviar orçamento revisado".into();
        item.priority = TodoPriority::Urgent;
        item.subtasks.push(model::TodoSubtask {
            id: "sub-1".into(),
            text: "Anexar planilha".into(),
            done: false,
        });
        item.version = 2;
        assert_eq!(
            due_trigger_with_grace(&item, at_14_12, Some((1, trigger_14_10)), TRIGGER_GRACE_MS),
            None,
            "mesmo trigger_ms não deve re-disparar quando só a versão mudou"
        );

        // Se `fired` tiver sido limpo explicitamente, volta a disparar dentro da janela de tolerância.
        assert_eq!(
            due_trigger_with_grace(&item, at_14_12, None, TRIGGER_GRACE_MS),
            Some(trigger_14_10)
        );

        // Novo `snoozed_until` muda `trigger_ms`: cancela o anterior e dispara no novo horário.
        let trigger_14_25 = utc_ms_from_local(2026, 11, 14, 14, 25, TODO_TIME_ZONE);
        item.snoozed_until = Some("2026-11-14T17:25:00Z".into());
        item.version = 3;
        assert_eq!(
            due_trigger_with_grace(&item, at_14_12, Some((1, trigger_14_10)), TRIGGER_GRACE_MS),
            None
        );
        assert_eq!(
            due_trigger_with_grace(
                &item,
                trigger_14_25 + 5_000,
                Some((1, trigger_14_10)),
                TRIGGER_GRACE_MS
            ),
            Some(trigger_14_25)
        );
        assert_eq!(
            due_trigger_with_grace(&item, trigger_14_25 + 5_000, None, TRIGGER_GRACE_MS),
            Some(trigger_14_25)
        );

        // Nova edição de texto após disparo do snooze também não re-dispara.
        item.text = "Enviar orçamento final".into();
        item.version = 4;
        assert_eq!(
            due_trigger_with_grace(
                &item,
                trigger_14_25 + 60_000,
                Some((3, trigger_14_25)),
                TRIGGER_GRACE_MS
            ),
            None
        );

        // Alterar `due_time` (limpando `snoozed_until`) produz novo `trigger_ms` e volta a disparar.
        item.snoozed_until = None;
        item.due_time = Some("15:00".into()); // alerta 20m -> 14:40 local
        item.version = 5;
        let trigger_14_40 = utc_ms_from_local(2026, 11, 14, 14, 40, TODO_TIME_ZONE);
        assert_eq!(
            due_trigger_with_grace(
                &item,
                trigger_14_40 + 5_000,
                Some((3, trigger_14_25)),
                TRIGGER_GRACE_MS
            ),
            Some(trigger_14_40)
        );
    }

    #[test]
    fn local_state_enqueues_all_mutations_and_recurrence_two_entries() {
        let dir = temp_dir("mutations");
        let mut local = LocalState::load_at(dir.clone());
        let t0 = 1_763_120_000_000i64;
        let created = local
            .create_and_enqueue(
                CreateTaskInput {
                    text: "Revisar contrato".into(),
                    due: None,
                    due_date: Some("2026-11-20".into()),
                    due_time: Some("10:00".into()),
                    time_zone: None,
                    alert_minutes: Some(15),
                    priority: None,
                    tags: Vec::new(),
                    subtasks: Vec::new(),
                    recurrence: Some(TodoRecurrence {
                        frequency: TodoRepeatFrequency::Daily,
                        weekdays: Vec::new(),
                        day_of_month: None,
                    }),
                    source: None,
                },
                t0,
            )
            .unwrap();
        assert_eq!(local.sync.outbox().len(), 1);
        assert_eq!(local.sync.outbox()[0].envelope.base_version, 0);
        assert_eq!(local.sync.outbox()[0].envelope.new_version, 1);

        let updated = local
            .update_and_enqueue(
                UpdateTaskInput {
                    id: created.id.clone(),
                    text: Some("Revisar contrato anual".into()),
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
                },
                t0 + 1000,
            )
            .unwrap();
        assert_eq!(updated.version, 2);
        // Coalescida mantendo base_version = 0 e new_version = 2
        assert_eq!(local.sync.outbox().len(), 1);
        assert_eq!(local.sync.outbox()[0].envelope.base_version, 0);
        assert_eq!(local.sync.outbox()[0].envelope.new_version, 2);

        let with_sub = local
            .add_subtask_and_enqueue(&created.id, "Checar anexo", t0 + 2000)
            .unwrap();
        let sub_id = with_sub.subtasks[0].id.clone();
        local
            .toggle_subtask_and_enqueue(&created.id, &sub_id, t0 + 3000)
            .unwrap();
        local
            .snooze_and_enqueue(&created.id, Some(10), t0 + 4000)
            .unwrap();
        local
            .remove_subtask_and_enqueue(&created.id, &sub_id, t0 + 5000)
            .unwrap();

        // Toggle done em tarefa recorrente gera 2 entradas distintas na outbox (concluída + next_occurrence)
        let (outcome, changed) = local
            .toggle_done_and_enqueue(&created.id, Some(true), t0 + 6000)
            .unwrap();
        assert!(changed);
        let next = outcome.next_occurrence.expect("gera próxima ocorrência");
        assert_eq!(local.sync.outbox().len(), 2);
        assert_eq!(local.sync.outbox()[0].envelope.entity_id, created.id);
        assert_eq!(local.sync.outbox()[1].envelope.entity_id, next.id);
        assert_eq!(local.sync.outbox()[1].envelope.base_version, 0);
        assert_eq!(local.sync.outbox()[1].envelope.new_version, 1);

        // Toggle redundante (já done = true) não cria mutação extra
        let (_, noop_changed) = local
            .toggle_done_and_enqueue(&created.id, Some(true), t0 + 7000)
            .unwrap();
        assert!(!noop_changed);
        assert_eq!(local.sync.outbox().len(), 2);

        // Delete + restore mantêm entidade tombstonada/restaurada na outbox
        local.delete_and_enqueue(&next.id, t0 + 8000).unwrap();
        let deleted = local.store.find_any(&next.id).unwrap().clone();
        assert!(deleted.is_tombstoned());
        local.restore_and_enqueue(&next.id, t0 + 9000).unwrap();
        let restored = local.store.find_any(&next.id).unwrap().clone();
        assert!(!restored.is_tombstoned());

        let _ = std::fs::remove_dir_all(&dir);
    }

    struct OneShotMailbox {
        to_pc: Mutex<Vec<MailboxEnvelopeItem>>,
        acked: Mutex<u64>,
        posted: Mutex<usize>,
    }

    impl MailboxTransport for OneShotMailbox {
        fn post(
            &self,
            _target: &Target,
            _creds: &Credentials,
            _to: MailboxRole,
            _msg_id: &str,
            _body: &[u8],
        ) -> Result<MailboxPostOutcome, MailboxHttpError> {
            *self.posted.lock().unwrap() += 1;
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
            let messages: Vec<_> = self
                .to_pc
                .lock()
                .unwrap()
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
            let mut acked = self.acked.lock().unwrap();
            *acked = (*acked).max(upto_seq);
            Ok(MailboxAckResponse)
        }

        fn stats(
            &self,
            _target: &Target,
            _creds: &Credentials,
        ) -> Result<MailboxStatsResponse, MailboxHttpError> {
            Ok(MailboxStatsResponse {
                pending_phone: 0,
                revoked: false,
            })
        }
    }

    #[test]
    fn local_state_resolve_conflict_updates_item_and_clears_conflict() {
        let dir = temp_dir("conflict");
        let (target, creds) = test_creds(9);
        let mut local = LocalState::load_at(dir.clone());
        let t0 = 1_763_120_000_000i64;
        let created = local
            .create_and_enqueue(
                CreateTaskInput {
                    text: "Texto base".into(),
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
                t0,
            )
            .unwrap();

        // Sincroniza v1 inicialmente para estabelecer base_copy
        let empty_transport = OneShotMailbox {
            to_pc: Mutex::new(Vec::new()),
            acked: Mutex::new(0),
            posted: Mutex::new(0),
        };
        run_sync_cycle(&target, &creds, &empty_transport, t0 + 1000, |op| {
            let LocalState { store, sync, .. } = &mut local;
            op(store, sync)
        })
        .unwrap();

        // Edição local concorda em conflito com edição remota
        local
            .update_and_enqueue(
                UpdateTaskInput {
                    id: created.id.clone(),
                    text: Some("Título do PC".into()),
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
                },
                t0 + 2000,
            )
            .unwrap();

        let mut remote = local.store.find_any(&created.id).unwrap().clone();
        remote.text = "Título do Celular".into();
        remote.version = 2;
        let remote_env = SyncEnvelope {
            contract_version: 1,
            mutation_id: "mut-remote-conflict".into(),
            device_id: "phone-1".into(),
            origin_role: "phone".into(),
            entity_type: "task".into(),
            entity_id: remote.id.clone(),
            base_version: 1,
            new_version: 2,
            updated_at: "2026-11-14T23:59:59Z".into(),
            payload: serde_json::to_value(&remote).unwrap(),
        };
        let km = k_mailbox(&creds.key);
        let sealed = seal_mailbox(
            &km,
            &creds.room,
            MailboxRole::Pc,
            &serde_json::to_string(&remote_env).unwrap(),
        )
        .unwrap();
        let conflict_transport = OneShotMailbox {
            to_pc: Mutex::new(vec![MailboxEnvelopeItem {
                seq: 1,
                payload: sealed,
            }]),
            acked: Mutex::new(0),
            posted: Mutex::new(0),
        };
        run_sync_cycle(&target, &creds, &conflict_transport, t0 + 3000, |op| {
            let LocalState { store, sync, .. } = &mut local;
            op(store, sync)
        })
        .unwrap();

        let conflict_id = format!("{}:text", created.id);
        assert!(local.sync.conflict(&conflict_id).is_some());
        assert!(local
            .resolve_conflict(&conflict_id, "invalida", t0 + 4000)
            .is_err());

        let applied = local
            .resolve_conflict(&conflict_id, "local", t0 + 5000)
            .unwrap();
        assert!(applied);
        assert!(local.sync.conflict(&conflict_id).is_none());
        assert_eq!(
            local.store.find_any(&created.id).unwrap().text,
            "Título do PC"
        );
        assert_eq!(local.sync.outbox().len(), 1);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn sync_runtime_state_backoff_and_credential_reset() {
        let mut rt = SyncRuntimeState::default();
        let (target1, creds1) = test_creds(1);
        let (target2, creds2) = test_creds(2);
        let fp1 = SyncRuntimeState::creds_fingerprint(&target1, &creds1);
        let fp2 = SyncRuntimeState::creds_fingerprint(&target2, &creds2);

        assert!(rt.sync_credentials(fp1));
        assert!(!rt.sync_credentials(fp1));

        let expected = [5, 15, 30, 60, 120, 300, 300];
        for secs in expected {
            assert_eq!(
                rt.record_outcome(Some(SyncPauseReason::Backoff)),
                Duration::from_secs(secs)
            );
            assert!(!rt.paused_fatal_or_revoked);
        }

        rt.record_outcome(Some(SyncPauseReason::Revoked));
        assert!(rt.paused_fatal_or_revoked);
        assert_eq!(rt.backoff_secs, 0);

        // Novas credenciais limpam pausa fatal/revogada e backoff
        assert!(rt.sync_credentials(fp2));
        assert!(!rt.paused_fatal_or_revoked);
        assert_eq!(rt.backoff_secs, 0);
    }

    #[test]
    fn plain_task_from_note_has_no_schedule_and_is_enqueued() {
        let dir = temp_dir("plain");
        let mut local = LocalState::load_at(dir.clone());
        let item = local
            .create_and_enqueue(
                plain_task_input("Enviar proposta".into()),
                1_763_120_000_000,
            )
            .unwrap();
        assert_eq!(item.text, "Enviar proposta");
        assert_eq!(item.due_date, None);
        assert_eq!(item.due_time, None);
        assert_eq!(item.priority, TodoPriority::Normal);
        assert!(item.recurrence.is_none() && item.source.is_none() && item.subtasks.is_empty());
        assert_eq!(local.store.active_items().len(), 1);
        assert_eq!(local.sync.outbox().len(), 1);
        assert_eq!(local.sync.outbox()[0].envelope.entity_id, item.id);
        assert_eq!(local.sync.outbox()[0].envelope.base_version, 0);
        assert_eq!(local.sync.outbox()[0].envelope.new_version, 1);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn sync_hook_notes_imported_skips_unpaired_and_wakes_once_per_paired_batch() {
        let dir = temp_dir("imported-hook");
        let now_ms = 1_766_000_000_000i64;
        let recent_start = (now_ms - 86_400 * 1000) as u64;
        let historical_start = (now_ms - 180 * 86_400 * 1000) as u64;

        let make_imported = |id: &str, title: &str, start: u64| Note {
            id: id.to_string(),
            title: title.to_string(),
            title_edited: false,
            start,
            end: Some(start),
            app: Some("Importado de arquivo.md".to_string()),
            status: NoteStatus::Ready,
            speakers: vec![crate::notes::builder::Speaker {
                id: "me".to_string(),
                name: "Eu".to_string(),
                color: 0,
                is_me: true,
            }],
            lines: vec![crate::notes::builder::Line {
                id: "l1".to_string(),
                speaker: "me".to_string(),
                start: 0.0,
                end: 0.0,
                text: "Conteúdo importado.".to_string(),
            }],
            summary: None,
            key_points: Vec::new(),
            todos: Vec::new(),
            error: None,
            start_local: "2026-06-01 09:00".to_string(),
            comments: Vec::new(),
            comment_hash: None,
            review: crate::notes::Review::Pending,
            origin: Some("import".to_string()),
            tags: Vec::new(),
            task_id: None,
            summary_edited: false,
            template_id: None,
            audio_notice: None,
            linked_note_ids: Vec::new(),
            deleted_at: None,
        };

        let batch = vec![
            make_imported("imp-1", "Recente", recent_start),
            make_imported("imp-2", "Histórica", historical_start),
        ];

        let local_mutex = Mutex::new(LocalState::load_at(dir.clone()));
        let note_store_mutex = Mutex::new(NoteSyncStore::load_at(dir.clone()));
        let (wake_tx, wake_rx) = mpsc::channel();

        // 1) Sem sala pareada (`!v11.has_room()`): não enfileira nada e não acorda o worker.
        let unpaired = enqueue_imported_notes_batch_in(
            &local_mutex,
            &note_store_mutex,
            &wake_tx,
            &batch,
            now_ms,
        );
        assert_eq!(unpaired, 0);
        assert!(local_mutex.lock().unwrap().v11.outbox().is_empty());
        assert!(!note_store_mutex.lock().unwrap().is_synced("imp-1"));
        assert!(wake_rx.try_recv().is_err());

        // 2) Com sala pareada: enfileira todo o lote (incluindo histórica) e acorda uma única vez.
        {
            let mut local = local_mutex.lock().unwrap();
            let device_id = local.sync.device_id_str().to_string();
            let config = SyncV11Config::default().with_enabled_type("note");
            local
                .v11
                .ensure_room("room-import-test", &device_id, &config, now_ms)
                .unwrap();
        }
        let paired = enqueue_imported_notes_batch_in(
            &local_mutex,
            &note_store_mutex,
            &wake_tx,
            &batch,
            now_ms,
        );
        assert_eq!(paired, 2);
        assert!(wake_rx.try_recv().is_ok());
        assert!(wake_rx.try_recv().is_err());
        {
            let note_store = note_store_mutex.lock().unwrap();
            assert!(note_store.is_synced("imp-1"));
            assert!(note_store.is_synced("imp-2"));
        }
        {
            let local = local_mutex.lock().unwrap();
            let note_envelopes = local
                .v11
                .outbox()
                .iter()
                .filter(|e| e.envelope.entity_type == "note")
                .count();
            assert_eq!(note_envelopes, 2);
        }

        // 3) Lote vazio ou já deduplicado não dispara novo sinal de wake.
        assert_eq!(
            enqueue_imported_notes_batch_in(&local_mutex, &note_store_mutex, &wake_tx, &[], now_ms),
            0
        );
        assert_eq!(
            enqueue_imported_notes_batch_in(
                &local_mutex,
                &note_store_mutex,
                &wake_tx,
                &batch,
                now_ms
            ),
            0
        );
        assert!(wake_rx.try_recv().is_err());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
