//! Sincronização de preferências v1.1 (F12-06c; `CONTRATO-SYNC.md`, §6.3, §9.1, §9.3 e §9.4).
//!
//! Chaves suportadas: `todo.shortcuts` e `comment.settings`.
//! Versões e `updated_at` ficam em `sync_preferences_v11.json` no diretório de sync,
//! preservando integralmente o formato de `shortcut_settings.json` e `comment_settings.json`.

#![allow(dead_code)]

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};

use super::model::{TodoDateShortcut, TodoShortcutSettings};
use super::store::TaskStore;
use super::sync::{new_uuid_v4, room_tag};
use super::sync_store_common::{load_json_state, persist_json_state};
use super::sync_v11::{EntityHandler, SyncV11Store};
use crate::notes::personas::{load_comment_settings_in, save_comment_settings_in, CommentSettings};
use crate::sync_contract::{
    parse_entity, CommentSettingsPreference, ContractError, OriginRole, SyncEnvelopeV11,
    SyncPayload, TodoShortcutsPreference, COMMENT_SETTINGS_ID, TODO_SHORTCUTS_ID,
};
use crate::whatsapp::gateway::{iso_utc, rfc3339_ms};

pub const PREFERENCES_SYNC_SCHEMA_VERSION: u32 = 1;
pub const PREFERENCES_SYNC_FILENAME: &str = "sync_preferences_v11.json";

pub const BLOCKED_SHORTCUTS_WARNING: &str =
    "Para sincronizar os atalhos do Todo, configure exatamente 3 horários distintos (00:00–23:59).";

/// Metadados de sync por chave de preferência (armazenados fora dos arquivos de configuração).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PreferenceSyncMeta {
    pub id: String,
    pub version: u32,
    pub updated_at: String,
    pub device_id: String,
    #[serde(default)]
    pub initial_encounter_done: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct TodoShortcutsSyncStatus {
    pub blocked: bool,
    pub warning: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct PreferencesSyncFileState {
    #[serde(default = "default_schema_version")]
    schema_version: u32,
    #[serde(default)]
    paired_room: Option<String>,
    #[serde(default)]
    entries: BTreeMap<String, PreferenceSyncMeta>,
    #[serde(default)]
    todo_shortcuts_blocked: bool,
    #[serde(default)]
    todo_shortcuts_warning: Option<String>,
    #[serde(default)]
    last_error: Option<String>,
}

fn default_schema_version() -> u32 {
    PREFERENCES_SYNC_SCHEMA_VERSION
}

impl Default for PreferencesSyncFileState {
    fn default() -> Self {
        Self {
            schema_version: PREFERENCES_SYNC_SCHEMA_VERSION,
            paired_room: None,
            entries: BTreeMap::new(),
            todo_shortcuts_blocked: false,
            todo_shortcuts_warning: None,
            last_error: None,
        }
    }
}

pub struct PreferenceSyncStore {
    sync_dir: PathBuf,
    todo_dir: PathBuf,
    personas_dir: PathBuf,
    state: PreferencesSyncFileState,
}

impl PreferenceSyncStore {
    pub fn load_at(sync_dir: PathBuf, todo_dir: PathBuf, personas_dir: PathBuf) -> Self {
        let state = load_json_state(
            &sync_dir,
            PREFERENCES_SYNC_FILENAME,
            PREFERENCES_SYNC_SCHEMA_VERSION,
            |s: &mut PreferencesSyncFileState| &mut s.schema_version,
        );
        Self {
            sync_dir,
            todo_dir,
            personas_dir,
            state,
        }
    }

    pub fn reload_from_disk(&mut self) {
        *self = Self::load_at(
            self.sync_dir.clone(),
            self.todo_dir.clone(),
            self.personas_dir.clone(),
        );
    }

    pub fn persist(&self) -> Result<(), String> {
        persist_json_state(&self.sync_dir, PREFERENCES_SYNC_FILENAME, &self.state)
    }

    #[allow(dead_code)]
    pub fn meta(&self, id: &str) -> Option<&PreferenceSyncMeta> {
        self.state.entries.get(id)
    }

    pub fn todo_shortcuts_status(&self) -> TodoShortcutsSyncStatus {
        TodoShortcutsSyncStatus {
            blocked: self.state.todo_shortcuts_blocked,
            warning: self.state.todo_shortcuts_warning.clone(),
        }
    }

    #[allow(dead_code)]
    pub fn last_error(&self) -> Option<&str> {
        self.state.last_error.as_deref()
    }

    /// Detecta novo pareamento (§9.3): esquece versões/timestamps anteriores e reinicia
    /// `initial_encounter_done`, preservando os arquivos locais do Lumen intactos.
    pub fn ensure_room(&mut self, room: &str) -> Result<bool, String> {
        let tag = room_tag(room);
        if self.state.paired_room.as_deref() == Some(tag.as_str()) {
            return Ok(false);
        }
        let was_paired = self.state.paired_room.is_some();
        self.state.paired_room = Some(tag);
        if was_paired {
            self.state.entries.clear();
            self.state.last_error = None;
        }
        self.persist()?;
        Ok(true)
    }

    /// Marca todas as entradas conhecidas como tendo concluído o primeiro encontro (§9.3)
    /// quando `peer_info(initial_sync_done: true)` chega do celular.
    pub fn mark_all_initial_encounter_done(&mut self) -> Result<bool, String> {
        let mut changed = false;
        for meta in self.state.entries.values_mut() {
            if !meta.initial_encounter_done {
                meta.initial_encounter_done = true;
                changed = true;
            }
        }
        if changed {
            self.persist()?;
        }
        Ok(changed)
    }

    fn set_shortcuts_blocked(&mut self, blocked: bool, warning: Option<String>) {
        self.state.todo_shortcuts_blocked = blocked;
        self.state.todo_shortcuts_warning = warning;
    }

    fn set_last_error(&mut self, msg: Option<String>) {
        self.state.last_error = msg;
    }

    fn record_meta(&mut self, meta: PreferenceSyncMeta) {
        self.state.entries.insert(meta.id.clone(), meta);
    }

    /// Aplica uma preferência recebida do par.
    /// Retorna `Ok(true)` quando o valor remoto venceu e foi gravado localmente;
    /// `Ok(false)` quando foi recusado por regra de §9.4 ou perdeu no desempate LWW/primeiro encontro.
    pub fn apply_remote_envelope(
        &mut self,
        envelope: &SyncEnvelopeV11,
        task_store: &mut TaskStore,
    ) -> Result<bool, String> {
        let parsed = match parse_entity(envelope) {
            Ok(p) => p,
            Err(ContractError::UnknownPreference) => {
                return Err("preference desconhecida deve ir para quarentena".into());
            }
            Err(err) => {
                self.set_last_error(Some(err.to_string()));
                self.persist()?;
                return Ok(false);
            }
        };

        let remote_is_phone = envelope.origin_role == OriginRole::Phone;
        let local_meta = self.state.entries.get(&envelope.entity_id).cloned();

        let should_apply = match &local_meta {
            None => true,
            Some(local) => should_remote_win(
                local,
                &envelope.updated_at,
                &envelope.device_id,
                envelope.new_version,
                remote_is_phone,
            ),
        };

        if !should_apply {
            return Ok(false);
        }

        match parsed {
            SyncPayload::TodoShortcuts(pref) => {
                // §9.4: com a lista local fora da regra, o Lumen não aplica nem envia `todo.shortcuts`.
                if let Err(err) = validate_local_time_shortcuts(task_store.shortcut_settings()) {
                    self.set_shortcuts_blocked(true, Some(BLOCKED_SHORTCUTS_WARNING.to_string()));
                    self.set_last_error(Some(err));
                    self.persist()?;
                    return Ok(false);
                }

                // §9.4: valor fora da regra é recusado e registrado, sem prender a fila.
                let new_settings = match todo_shortcuts_from_wire(&pref) {
                    Ok(settings) => settings,
                    Err(err) => {
                        self.set_last_error(Some(err));
                        self.persist()?;
                        return Ok(false);
                    }
                };
                task_store.set_shortcut_settings(new_settings)?;

                self.set_shortcuts_blocked(false, None);
                self.set_last_error(None);
                self.record_meta(PreferenceSyncMeta {
                    id: TODO_SHORTCUTS_ID.to_string(),
                    version: pref.version,
                    updated_at: envelope.updated_at.clone(),
                    device_id: envelope.device_id.clone(),
                    initial_encounter_done: true,
                });
                self.persist()?;
                Ok(true)
            }
            SyncPayload::CommentSettings(pref) => {
                let new_settings = comment_settings_from_wire(&pref);
                save_comment_settings_in(&self.personas_dir, &new_settings)?;

                self.set_last_error(None);
                self.record_meta(PreferenceSyncMeta {
                    id: COMMENT_SETTINGS_ID.to_string(),
                    version: pref.version,
                    updated_at: envelope.updated_at.clone(),
                    device_id: envelope.device_id.clone(),
                    initial_encounter_done: true,
                });
                self.persist()?;
                Ok(true)
            }
            _ => {
                self.set_last_error(Some("payload incompatível com preference".into()));
                self.persist()?;
                Ok(false)
            }
        }
    }

    /// Prepara e enfileira uma alteração local de `todo.shortcuts`.
    /// Se a lista local não tiver exatamente 3 horários distintos em 0..=1439, bloqueia o envio e expõe aviso.
    pub fn enqueue_local_todo_shortcuts(
        &mut self,
        v11: &mut SyncV11Store,
        device_id: &str,
        settings: &TodoShortcutSettings,
        now_ms: i64,
    ) -> Result<Option<SyncEnvelopeV11>, String> {
        let normalized_wire = match build_todo_shortcuts_wire(settings, 1) {
            Ok(w) => w,
            Err(err) => {
                self.set_shortcuts_blocked(true, Some(BLOCKED_SHORTCUTS_WARNING.to_string()));
                self.set_last_error(Some(err));
                self.persist()?;
                return Ok(None);
            }
        };

        self.set_shortcuts_blocked(false, None);
        self.set_last_error(None);

        let prev = self.state.entries.get(TODO_SHORTCUTS_ID);
        let prev_version = prev.map(|m| m.version).unwrap_or(0);
        let initial_encounter_done =
            prev.is_some_and(|m| m.initial_encounter_done) || v11.peer_initial_sync_done();
        let new_version = prev_version.saturating_add(1);
        let mut wire = normalized_wire;
        wire.version = new_version;

        let payload = serde_json::to_value(&wire).map_err(|e| e.to_string())?;
        let updated_at = iso_utc(now_ms);
        let envelope = SyncEnvelopeV11 {
            contract_version: 1,
            mutation_id: new_uuid_v4(),
            device_id: device_id.to_string(),
            origin_role: OriginRole::Pc,
            entity_type: "preference".to_string(),
            entity_id: TODO_SHORTCUTS_ID.to_string(),
            base_version: prev_version,
            new_version,
            updated_at: updated_at.clone(),
            payload,
            chunk: None,
        };

        self.record_meta(PreferenceSyncMeta {
            id: TODO_SHORTCUTS_ID.to_string(),
            version: new_version,
            updated_at,
            device_id: device_id.to_string(),
            initial_encounter_done,
        });
        self.persist()?;
        v11.enqueue_mutation(envelope.clone(), now_ms)?;
        Ok(Some(envelope))
    }

    /// Prepara e enfileira uma alteração local de `comment.settings`.
    pub fn enqueue_local_comment_settings(
        &mut self,
        v11: &mut SyncV11Store,
        device_id: &str,
        settings: &CommentSettings,
        now_ms: i64,
    ) -> Result<Option<SyncEnvelopeV11>, String> {
        let mut wire = match CommentSettingsPreference::from_local(settings, 1) {
            Ok(w) => w,
            Err(err) => {
                self.set_last_error(Some(err.to_string()));
                self.persist()?;
                return Ok(None);
            }
        };

        self.set_last_error(None);
        let prev = self.state.entries.get(COMMENT_SETTINGS_ID);
        let prev_version = prev.map(|m| m.version).unwrap_or(0);
        let initial_encounter_done =
            prev.is_some_and(|m| m.initial_encounter_done) || v11.peer_initial_sync_done();
        let new_version = prev_version.saturating_add(1);
        wire.version = new_version;

        let payload = serde_json::to_value(&wire).map_err(|e| e.to_string())?;
        let updated_at = iso_utc(now_ms);
        let envelope = SyncEnvelopeV11 {
            contract_version: 1,
            mutation_id: new_uuid_v4(),
            device_id: device_id.to_string(),
            origin_role: OriginRole::Pc,
            entity_type: "preference".to_string(),
            entity_id: COMMENT_SETTINGS_ID.to_string(),
            base_version: prev_version,
            new_version,
            updated_at: updated_at.clone(),
            payload,
            chunk: None,
        };

        self.record_meta(PreferenceSyncMeta {
            id: COMMENT_SETTINGS_ID.to_string(),
            version: new_version,
            updated_at,
            device_id: device_id.to_string(),
            initial_encounter_done,
        });
        self.persist()?;
        v11.enqueue_mutation(envelope.clone(), now_ms)?;
        Ok(Some(envelope))
    }

    #[allow(dead_code)]
    pub fn current_comment_settings(&self) -> CommentSettings {
        load_comment_settings_in(&self.personas_dir)
    }

    #[allow(dead_code)]
    pub fn current_todo_shortcuts(&self) -> TodoShortcutSettings {
        TaskStore::load_at(self.todo_dir.clone())
            .shortcut_settings()
            .clone()
    }
}

/// Handler de `entity_type = "preference"` para o motor comum (`SyncHandlerRegistry`).
pub struct PreferenceSyncHandler {
    store: Arc<Mutex<PreferenceSyncStore>>,
}

impl PreferenceSyncHandler {
    pub fn new(store: Arc<Mutex<PreferenceSyncStore>>) -> Self {
        Self { store }
    }
}

impl EntityHandler for PreferenceSyncHandler {
    fn entity_type(&self) -> &'static str {
        "preference"
    }

    fn apply(
        &self,
        envelope: &SyncEnvelopeV11,
        _seq: u64,
        _now_ms: i64,
        store: &mut TaskStore,
    ) -> Result<bool, String> {
        let mut guard = self
            .store
            .lock()
            .map_err(|_| "falha ao acessar estado de preferências".to_string())?;
        guard.apply_remote_envelope(envelope, store)
    }

    fn on_room_changed(&self, room: &str) -> Result<(), String> {
        let mut guard = self
            .store
            .lock()
            .map_err(|_| "falha ao acessar estado de preferências".to_string())?;
        guard.ensure_room(room)?;
        Ok(())
    }

    fn on_peer_initial_sync_done(&self) -> Result<(), String> {
        let mut guard = self
            .store
            .lock()
            .map_err(|_| "falha ao acessar estado de preferências".to_string())?;
        guard.mark_all_initial_encounter_done()?;
        Ok(())
    }

    fn evicts_outbox_on_apply(&self) -> bool {
        true
    }

    fn reload_from_disk(&self) {
        self.store.lock().unwrap().reload_from_disk();
    }
}

/// Regra de LWW inteiro (§9.4 + §6.3) com exceção do primeiro encontro (§9.3: celular sempre vence).
pub fn should_remote_win(
    local: &PreferenceSyncMeta,
    remote_updated_at: &str,
    remote_device_id: &str,
    remote_version: u32,
    remote_is_phone: bool,
) -> bool {
    if !local.initial_encounter_done && remote_is_phone {
        return true;
    }

    let local_ms = rfc3339_ms(Some(&local.updated_at)).unwrap_or(i64::MIN);
    let remote_ms = rfc3339_ms(Some(remote_updated_at)).unwrap_or(i64::MIN);

    match remote_ms.cmp(&local_ms) {
        std::cmp::Ordering::Greater => true,
        std::cmp::Ordering::Less => false,
        std::cmp::Ordering::Equal => match remote_device_id.cmp(&local.device_id) {
            std::cmp::Ordering::Greater => true,
            std::cmp::Ordering::Less => false,
            std::cmp::Ordering::Equal => remote_version > local.version,
        },
    }
}

fn validate_local_time_shortcuts(settings: &TodoShortcutSettings) -> Result<(), String> {
    if settings.default_alert_minutes < 0 {
        return Err("default_alert_minutes não pode ser negativo.".into());
    }
    let mut times = settings.time_shortcuts_minutes.clone();
    if times.len() != 3 {
        return Err("time_shortcuts_minutes precisa ter exatamente 3 valores distintos.".into());
    }
    times.sort_unstable();
    times.dedup();
    if times.len() != 3 || times.iter().any(|&m| m > 1439) {
        return Err(
            "time_shortcuts_minutes precisa ter exatamente 3 valores distintos em 0..=1439.".into(),
        );
    }
    Ok(())
}

fn build_todo_shortcuts_wire(
    settings: &TodoShortcutSettings,
    version: u32,
) -> Result<TodoShortcutsPreference, String> {
    validate_local_time_shortcuts(settings)?;
    let mut normalized = settings.clone();
    normalized.time_shortcuts_minutes.sort_unstable();
    normalized.time_shortcuts_minutes.dedup();
    TodoShortcutsPreference::from_local(&normalized, version).map_err(|e| e.to_string())
}

fn todo_shortcuts_from_wire(
    pref: &TodoShortcutsPreference,
) -> Result<TodoShortcutSettings, String> {
    let mut dates = Vec::new();
    for raw in &pref.enabled_date_shortcuts {
        let parsed = match raw.as_str() {
            "today" => TodoDateShortcut::Today,
            "tomorrow" => TodoDateShortcut::Tomorrow,
            "inThreeDays" => TodoDateShortcut::InThreeDays,
            "nextMonday" => TodoDateShortcut::NextMonday,
            _ => return Err("enabled_date_shortcuts inválido".into()),
        };
        if !dates.contains(&parsed) {
            dates.push(parsed);
        }
    }
    let default_alert_minutes = i32::try_from(pref.default_alert_minutes)
        .map_err(|_| "default_alert_minutes fora do limite".to_string())?;
    let settings = TodoShortcutSettings {
        enabled_date_shortcuts: dates,
        time_shortcuts_minutes: pref.time_shortcuts_minutes.clone(),
        default_alert_minutes,
    };
    validate_local_time_shortcuts(&settings)?;
    Ok(settings)
}

fn comment_settings_from_wire(pref: &CommentSettingsPreference) -> CommentSettings {
    CommentSettings {
        enable_character_comment: pref.enable_character_comment,
        max_comment_characters: pref.max_comment_characters as usize,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::phone_link::relay_client::{
        Credentials, MailboxAckResponse, MailboxEnvelopeItem, MailboxHttpError,
        MailboxListResponse, MailboxPostOutcome, MailboxStatsResponse, Target,
    };
    use crate::phone_link::relay_crypto::{
        base64url_encode, k_mailbox, open_mailbox, seal_mailbox, MailboxRole, PairingKey,
    };
    use crate::sync_contract::PeerInfo;
    use crate::tasks::sync::{MailboxTransport, SyncStore};
    use crate::tasks::sync_v11::{
        run_sync_cycle_v11, SyncHandlerRegistry, SyncV11Config, SyncV11CycleOutcome,
    };
    use serde_json::{json, Value};
    use std::fs;

    struct TestDirs {
        root: PathBuf,
        todo_dir: PathBuf,
        personas_dir: PathBuf,
    }

    impl TestDirs {
        fn new(name: &str) -> Self {
            let root = std::env::temp_dir().join(format!(
                "lumen-sync-pref-test-{name}-{}-{}",
                std::process::id(),
                new_uuid_v4()
            ));
            let todo_dir = root.join("Todo");
            let personas_dir = root.join("Personas");
            let _ = fs::remove_dir_all(&root);
            fs::create_dir_all(&todo_dir).unwrap();
            fs::create_dir_all(&personas_dir).unwrap();
            Self {
                root,
                todo_dir,
                personas_dir,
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

    struct MemMailbox {
        to_pc: Mutex<Vec<MailboxEnvelopeItem>>,
        to_phone: Mutex<Vec<(String, Vec<u8>)>>,
        next_seq: Mutex<u64>,
    }

    impl Default for MemMailbox {
        fn default() -> Self {
            Self {
                to_pc: Mutex::new(Vec::new()),
                to_phone: Mutex::new(Vec::new()),
                next_seq: Mutex::new(1),
            }
        }
    }

    impl MemMailbox {
        fn push_for_pc(&self, creds: &Credentials, env: &SyncEnvelopeV11) -> u64 {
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

        fn decode_sent(&self, creds: &Credentials) -> Vec<SyncEnvelopeV11> {
            let km = k_mailbox(&creds.key);
            self.to_phone
                .lock()
                .unwrap()
                .iter()
                .map(|(_, bytes)| {
                    let json = open_mailbox(&km, &creds.room, MailboxRole::Phone, bytes).unwrap();
                    serde_json::from_str::<SyncEnvelopeV11>(&json).unwrap()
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
            self.to_phone
                .lock()
                .unwrap()
                .push((msg_id.to_string(), body.to_vec()));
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
            self.to_pc.lock().unwrap().retain(|m| m.seq > upto_seq);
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

    fn peer_info_env(version: u32, initial_sync_done: Option<bool>) -> SyncEnvelopeV11 {
        let info = PeerInfo {
            id: "dev-phone-01".into(),
            app: "segundamente".into(),
            app_version: "1.0.0".into(),
            entity_types: vec!["task".into(), "preference".into()],
            chunks: true,
            initial_sync_done,
            version,
            deleted_at: None,
            extra: serde_json::Map::new(),
        };
        SyncEnvelopeV11 {
            contract_version: 1,
            mutation_id: format!("mut-peer-pref-{version:03}"),
            device_id: "dev-phone-01".into(),
            origin_role: OriginRole::Phone,
            entity_type: "peer_info".into(),
            entity_id: "dev-phone-01".into(),
            base_version: version.saturating_sub(1),
            new_version: version,
            updated_at: "2026-12-25T10:00:00Z".into(),
            payload: serde_json::to_value(info).unwrap(),
            chunk: None,
        }
    }

    fn phone_todo_shortcuts_env(
        mutation_id: &str,
        version: u32,
        updated_at: &str,
        dates: Vec<&str>,
        times: Vec<u16>,
        default_alert: i64,
    ) -> SyncEnvelopeV11 {
        SyncEnvelopeV11 {
            contract_version: 1,
            mutation_id: mutation_id.into(),
            device_id: "dev-phone-01".into(),
            origin_role: OriginRole::Phone,
            entity_type: "preference".into(),
            entity_id: TODO_SHORTCUTS_ID.into(),
            base_version: version.saturating_sub(1),
            new_version: version,
            updated_at: updated_at.into(),
            payload: json!({
                "id": TODO_SHORTCUTS_ID,
                "enabled_date_shortcuts": dates,
                "time_shortcuts_minutes": times,
                "default_alert_minutes": default_alert,
                "version": version,
                "deleted_at": null
            }),
            chunk: None,
        }
    }

    fn phone_comment_settings_env(
        mutation_id: &str,
        version: u32,
        updated_at: &str,
        enabled: bool,
        max_chars: i64,
    ) -> SyncEnvelopeV11 {
        SyncEnvelopeV11 {
            contract_version: 1,
            mutation_id: mutation_id.into(),
            device_id: "dev-phone-01".into(),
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

    #[allow(clippy::too_many_arguments)]
    fn run_cycle(
        store: &mut TaskStore,
        sync: &mut SyncStore,
        v11: &mut SyncV11Store,
        target: &Target,
        creds: &Credentials,
        transport: &dyn MailboxTransport,
        registry: &SyncHandlerRegistry,
        now_ms: i64,
    ) -> SyncV11CycleOutcome {
        let config = SyncV11Config::default().with_enabled_type("preference");
        let cell = Mutex::new((store, sync, v11));
        run_sync_cycle_v11(
            target,
            creds,
            transport,
            &config,
            registry,
            now_ms,
            |f: &mut dyn FnMut(
                &mut TaskStore,
                &mut SyncStore,
                &mut SyncV11Store,
            ) -> Result<(), String>| {
                let mut g = cell.lock().unwrap();
                let (ref mut st, ref mut sy, ref mut sv) = *g;
                f(st, sy, sv)
            },
        )
        .unwrap()
    }

    #[test]
    fn round_trip_todo_shortcuts_and_comment_settings_after_initial_sync_done() {
        let dirs = TestDirs::new("roundtrip");
        let now = 1_798_000_000_000;
        let (target, creds) = test_creds(71);
        let mailbox = MemMailbox::default();

        let pref_store = Arc::new(Mutex::new(PreferenceSyncStore::load_at(
            dirs.todo_dir.clone(),
            dirs.todo_dir.clone(),
            dirs.personas_dir.clone(),
        )));
        let mut registry = SyncHandlerRegistry::new();
        registry.register(PreferenceSyncHandler::new(pref_store.clone()));

        let mut task_store = TaskStore::load_at(dirs.todo_dir.clone());
        let mut sync_store = SyncStore::load_at(dirs.todo_dir.clone());
        let mut v11_store = SyncV11Store::load_at(dirs.todo_dir.clone());

        pref_store.lock().unwrap().ensure_room(&creds.room).unwrap();

        // Celular envia as duas preferências e peer_info(initial_sync_done: true).
        mailbox.push_for_pc(
            &creds,
            &phone_todo_shortcuts_env(
                "mut-pref-ts-01",
                1,
                "2026-12-25T10:00:00Z",
                vec!["today", "nextMonday"],
                vec![480, 780, 1140],
                15,
            ),
        );
        mailbox.push_for_pc(
            &creds,
            &phone_comment_settings_env("mut-pref-cs-01", 1, "2026-12-25T10:00:00Z", false, 4),
        );
        mailbox.push_for_pc(&creds, &peer_info_env(1, Some(true)));

        let out = run_cycle(
            &mut task_store,
            &mut sync_store,
            &mut v11_store,
            &target,
            &creds,
            &mailbox,
            &registry,
            now,
        );
        assert_eq!(out.v11_applied, 2);
        assert!(v11_store.peer_initial_sync_done());

        // Verifica diretamente no TaskStore vivo (sem recarregar do disco).
        assert_eq!(
            task_store.shortcut_settings().enabled_date_shortcuts,
            vec![TodoDateShortcut::Today, TodoDateShortcut::NextMonday]
        );
        assert_eq!(
            task_store.shortcut_settings().time_shortcuts_minutes,
            vec![480, 780, 1140]
        );
        assert_eq!(task_store.shortcut_settings().default_alert_minutes, 15);
        // Nova tarefa criada no TaskStore vivo usa imediatamente o novo default_alert_minutes.
        let created = task_store
            .create(
                crate::tasks::store::CreateTaskInput {
                    text: "Tarefa com novo alerta".into(),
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
        assert_eq!(created.alert_minutes, 15);

        let reloaded_comments = load_comment_settings_in(&dirs.personas_dir);
        assert!(!reloaded_comments.enable_character_comment);
        assert_eq!(reloaded_comments.max_comment_characters, 4);

        // Estado separado existe sem alterar formato dos arquivos originais.
        assert!(dirs.todo_dir.join(PREFERENCES_SYNC_FILENAME).exists());
        assert!(dirs.todo_dir.join("shortcut_settings.json").exists());
        assert!(dirs.personas_dir.join("comment_settings.json").exists());

        // Agora o Lumen edita os dois valores e envia para o celular.
        let new_shortcuts = TodoShortcutSettings {
            enabled_date_shortcuts: vec![TodoDateShortcut::Tomorrow],
            time_shortcuts_minutes: vec![600, 900, 1260],
            default_alert_minutes: 30,
        };
        let new_comments = CommentSettings {
            enable_character_comment: true,
            max_comment_characters: 7,
        };
        let dev_id = sync_store.device_id_str().to_string();
        pref_store
            .lock()
            .unwrap()
            .enqueue_local_todo_shortcuts(&mut v11_store, &dev_id, &new_shortcuts, now + 10_000)
            .unwrap()
            .unwrap();
        pref_store
            .lock()
            .unwrap()
            .enqueue_local_comment_settings(&mut v11_store, &dev_id, &new_comments, now + 10_000)
            .unwrap()
            .unwrap();

        let out2 = run_cycle(
            &mut task_store,
            &mut sync_store,
            &mut v11_store,
            &target,
            &creds,
            &mailbox,
            &registry,
            now + 10_000,
        );
        assert_eq!(out2.v11_sent, 2);

        let sent = mailbox.decode_sent(&creds);
        let sent_prefs: Vec<&SyncEnvelopeV11> = sent
            .iter()
            .filter(|e| e.entity_type == "preference")
            .collect();
        assert_eq!(sent_prefs.len(), 2);
        assert!(sent_prefs
            .iter()
            .any(|e| e.entity_id == TODO_SHORTCUTS_ID && e.new_version == 2));
        assert!(sent_prefs
            .iter()
            .any(|e| e.entity_id == COMMENT_SETTINGS_ID && e.new_version == 2));
    }

    #[test]
    fn first_encounter_phone_wins_even_with_older_timestamp_and_lumen_waits_for_initial_sync_done()
    {
        let dirs = TestDirs::new("first-encounter");
        let now = 1_798_000_000_000;
        let (target, creds) = test_creds(72);
        let mailbox = MemMailbox::default();

        let pref_store = Arc::new(Mutex::new(PreferenceSyncStore::load_at(
            dirs.todo_dir.clone(),
            dirs.todo_dir.clone(),
            dirs.personas_dir.clone(),
        )));
        let mut registry = SyncHandlerRegistry::new();
        registry.register(PreferenceSyncHandler::new(pref_store.clone()));

        let mut task_store = TaskStore::load_at(dirs.todo_dir.clone());
        let mut sync_store = SyncStore::load_at(dirs.todo_dir.clone());
        let mut v11_store = SyncV11Store::load_at(dirs.todo_dir.clone());
        pref_store.lock().unwrap().ensure_room(&creds.room).unwrap();

        // Celular envia peer_info com initial_sync_done: false.
        mailbox.push_for_pc(&creds, &peer_info_env(1, Some(false)));

        // Lumen edita comment.settings localmente com timestamp MAIS RECENTE (2026-12-25T15:00:00Z).
        let dev_id = sync_store.device_id_str().to_string();
        let local_comments = CommentSettings {
            enable_character_comment: false,
            max_comment_characters: 12,
        };
        save_comment_settings_in(&dirs.personas_dir, &local_comments).unwrap();
        let t_newer = rfc3339_ms(Some("2026-12-25T15:00:00Z")).unwrap();
        pref_store
            .lock()
            .unwrap()
            .enqueue_local_comment_settings(&mut v11_store, &dev_id, &local_comments, t_newer)
            .unwrap()
            .unwrap();

        // Ciclo 1: antes de initial_sync_done: true, Lumen NÃO envia preference!
        let out1 = run_cycle(
            &mut task_store,
            &mut sync_store,
            &mut v11_store,
            &target,
            &creds,
            &mailbox,
            &registry,
            now,
        );
        assert_eq!(out1.v11_sent, 1); // apenas peer_info do Lumen
        let sent_types: Vec<String> = mailbox
            .decode_sent(&creds)
            .into_iter()
            .map(|e| e.entity_type)
            .collect();
        assert_eq!(sent_types, vec!["peer_info"]);
        assert_eq!(v11_store.outbox().len(), 1);

        // Agora celular envia comment.settings com timestamp MAIS ANTIGO (2026-12-25T09:00:00Z)
        // seguido de peer_info(initial_sync_done: true).
        mailbox.push_for_pc(
            &creds,
            &phone_comment_settings_env("mut-pref-fe-01", 3, "2026-12-25T09:00:00Z", true, 5),
        );
        mailbox.push_for_pc(&creds, &peer_info_env(2, Some(true)));

        let out2 = run_cycle(
            &mut task_store,
            &mut sync_store,
            &mut v11_store,
            &target,
            &creds,
            &mailbox,
            &registry,
            now + 5_000,
        );
        assert_eq!(out2.v11_applied, 1);
        // Celular vence mesmo sendo mais antigo!
        let loaded = load_comment_settings_in(&dirs.personas_dir);
        assert!(loaded.enable_character_comment);
        assert_eq!(loaded.max_comment_characters, 5);
        // Versão do celular virou base dos dois!
        let meta = pref_store
            .lock()
            .unwrap()
            .meta(COMMENT_SETTINGS_ID)
            .unwrap()
            .clone();
        assert_eq!(meta.version, 3);
        assert!(meta.initial_encounter_done);
        // A entrada antiga enfileirada pelo Lumen foi descartada e não sobrescreveu o celular.
        assert!(v11_store.outbox().is_empty());
        assert!(mailbox
            .decode_sent(&creds)
            .iter()
            .all(|e| e.entity_type != "preference"));
    }

    #[test]
    fn concurrent_offline_edits_converge_to_winner_by_updated_at_and_device_id() {
        let dirs = TestDirs::new("lww-concurrent");
        let pref_store = Arc::new(Mutex::new(PreferenceSyncStore::load_at(
            dirs.todo_dir.clone(),
            dirs.todo_dir.clone(),
            dirs.personas_dir.clone(),
        )));
        let mut task_store = TaskStore::load_at(dirs.todo_dir.clone());
        let mut v11_store = SyncV11Store::load_at(dirs.todo_dir.clone());

        // Primeiro encontro concluído com celular v1.
        let initial =
            phone_comment_settings_env("mut-lww-init1", 1, "2026-12-25T10:00:00Z", true, 3);
        assert!(pref_store
            .lock()
            .unwrap()
            .apply_remote_envelope(&initial, &mut task_store)
            .unwrap());

        // Edição offline no Lumen às 11:00 (max=6, enabled=false).
        let t_11 = rfc3339_ms(Some("2026-12-25T11:00:00Z")).unwrap();
        let lumen_edit = CommentSettings {
            enable_character_comment: false,
            max_comment_characters: 6,
        };
        save_comment_settings_in(&dirs.personas_dir, &lumen_edit).unwrap();
        pref_store
            .lock()
            .unwrap()
            .enqueue_local_comment_settings(&mut v11_store, "dev-pc-a", &lumen_edit, t_11)
            .unwrap()
            .unwrap();

        // Edição concorrente do celular às 12:00 (max=9, enabled=true) -> vence inteira!
        let phone_newer =
            phone_comment_settings_env("mut-lww-new1", 2, "2026-12-25T12:00:00Z", true, 9);
        assert!(pref_store
            .lock()
            .unwrap()
            .apply_remote_envelope(&phone_newer, &mut task_store)
            .unwrap());
        let after = load_comment_settings_in(&dirs.personas_dir);
        assert!(after.enable_character_comment);
        assert_eq!(after.max_comment_characters, 9);

        // Empate de timestamp: maior device_id em ordem lexicográfica vence.
        let tie_loser = SyncEnvelopeV11 {
            device_id: "dev-aaa".into(),
            ..phone_comment_settings_env("mut-lww-tie1", 3, "2026-12-25T12:00:00Z", false, 2)
        };
        assert!(!pref_store
            .lock()
            .unwrap()
            .apply_remote_envelope(&tie_loser, &mut task_store)
            .unwrap());
        assert_eq!(
            load_comment_settings_in(&dirs.personas_dir).max_comment_characters,
            9
        );

        let tie_winner = SyncEnvelopeV11 {
            device_id: "dev-zzz".into(),
            ..phone_comment_settings_env("mut-lww-tie2", 3, "2026-12-25T12:00:00Z", false, 11)
        };
        assert!(pref_store
            .lock()
            .unwrap()
            .apply_remote_envelope(&tie_winner, &mut task_store)
            .unwrap());
        let after_tie = load_comment_settings_in(&dirs.personas_dir);
        assert!(!after_tie.enable_character_comment);
        assert_eq!(after_tie.max_comment_characters, 11);
    }

    #[test]
    fn stale_value_replayed_does_not_overwrite_newer() {
        let dirs = TestDirs::new("stale-replay");
        let mut pref_store = PreferenceSyncStore::load_at(
            dirs.todo_dir.clone(),
            dirs.todo_dir.clone(),
            dirs.personas_dir.clone(),
        );
        let mut task_store = TaskStore::load_at(dirs.todo_dir.clone());

        let newest = phone_comment_settings_env("mut-stale-02", 5, "2026-12-25T14:00:00Z", true, 8);
        assert!(pref_store
            .apply_remote_envelope(&newest, &mut task_store)
            .unwrap());

        // Timestamp menor -> recusado.
        let older_ts =
            phone_comment_settings_env("mut-stale-01", 6, "2026-12-25T13:00:00Z", false, 2);
        assert!(!pref_store
            .apply_remote_envelope(&older_ts, &mut task_store)
            .unwrap());

        // Mesmo timestamp e mesmo device_id, versão menor -> recusado.
        let older_ver =
            phone_comment_settings_env("mut-stale-00", 4, "2026-12-25T14:00:00Z", false, 1);
        assert!(!pref_store
            .apply_remote_envelope(&older_ver, &mut task_store)
            .unwrap());

        let current = load_comment_settings_in(&dirs.personas_dir);
        assert!(current.enable_character_comment);
        assert_eq!(current.max_comment_characters, 8);
    }

    #[test]
    fn invalid_values_are_rejected_whole_and_unknown_preference_goes_to_quarantine() {
        let dirs = TestDirs::new("validation");
        let now = 1_798_000_000_000;
        let (target, creds) = test_creds(75);
        let mailbox = MemMailbox::default();

        let pref_store = Arc::new(Mutex::new(PreferenceSyncStore::load_at(
            dirs.todo_dir.clone(),
            dirs.todo_dir.clone(),
            dirs.personas_dir.clone(),
        )));
        let mut registry = SyncHandlerRegistry::new();
        registry.register(PreferenceSyncHandler::new(pref_store.clone()));

        let mut task_store = TaskStore::load_at(dirs.todo_dir.clone());
        let mut sync_store = SyncStore::load_at(dirs.todo_dir.clone());
        let mut v11_store = SyncV11Store::load_at(dirs.todo_dir.clone());
        pref_store.lock().unwrap().ensure_room(&creds.room).unwrap();

        // Grava valores locais válidos iniciais.
        let initial_comments = CommentSettings {
            enable_character_comment: true,
            max_comment_characters: 5,
        };
        save_comment_settings_in(&dirs.personas_dir, &initial_comments).unwrap();

        // Valores inválidos de comment.settings e todo.shortcuts são recusados por inteiro.
        for bad in [
            phone_comment_settings_env("mut-bad-cs-0", 1, "2026-12-25T10:00:00Z", false, 0),
            phone_comment_settings_env("mut-bad-cs-16", 1, "2026-12-25T10:00:00Z", false, 16),
            phone_todo_shortcuts_env(
                "mut-bad-ts-2",
                1,
                "2026-12-25T10:00:00Z",
                vec!["today"],
                vec![540, 840],
                10,
            ),
            phone_todo_shortcuts_env(
                "mut-bad-ts-4",
                1,
                "2026-12-25T10:00:00Z",
                vec!["today"],
                vec![480, 600, 900, 1200],
                10,
            ),
            phone_todo_shortcuts_env(
                "mut-bad-ts-dup",
                1,
                "2026-12-25T10:00:00Z",
                vec!["today"],
                vec![540, 540, 840],
                10,
            ),
            phone_todo_shortcuts_env(
                "mut-bad-ts-neg",
                1,
                "2026-12-25T10:00:00Z",
                vec!["today"],
                vec![540, 840, 1200],
                -1,
            ),
        ] {
            assert!(!pref_store
                .lock()
                .unwrap()
                .apply_remote_envelope(&bad, &mut task_store)
                .unwrap());
        }
        assert_eq!(
            load_comment_settings_in(&dirs.personas_dir),
            initial_comments
        );
        assert_eq!(
            task_store.shortcut_settings().time_shortcuts_minutes,
            vec![540, 840, 1200]
        );

        // Lista local inválida (2 horários) bloqueia envio e aplicação de todo.shortcuts com aviso.
        let bad_local = TodoShortcutSettings {
            enabled_date_shortcuts: vec![TodoDateShortcut::Today],
            time_shortcuts_minutes: vec![540, 840],
            default_alert_minutes: 15,
        };
        task_store.set_shortcut_settings(bad_local.clone()).unwrap();
        let enqueued = pref_store
            .lock()
            .unwrap()
            .enqueue_local_todo_shortcuts(&mut v11_store, "dev-pc", &bad_local, now)
            .unwrap();
        assert!(enqueued.is_none());
        let status = pref_store.lock().unwrap().todo_shortcuts_status();
        assert!(status.blocked);
        assert!(status.warning.is_some());

        let valid_remote_ts = phone_todo_shortcuts_env(
            "mut-good-ts-01",
            2,
            "2026-12-25T12:00:00Z",
            vec!["tomorrow"],
            vec![480, 780, 1140],
            20,
        );
        assert!(!pref_store
            .lock()
            .unwrap()
            .apply_remote_envelope(&valid_remote_ts, &mut task_store)
            .unwrap());
        assert_eq!(
            task_store.shortcut_settings().time_shortcuts_minutes,
            vec![540, 840]
        );

        // preference com `id` desconhecido vai para quarentena e NÃO entra em applied_mutations.
        let unknown_env = SyncEnvelopeV11 {
            contract_version: 1,
            mutation_id: "mut-pref-unk01".into(),
            device_id: "dev-phone-01".into(),
            origin_role: OriginRole::Phone,
            entity_type: "preference".into(),
            entity_id: "future.setting".into(),
            base_version: 0,
            new_version: 1,
            updated_at: "2026-12-25T12:00:00Z".into(),
            payload: json!({
                "id": "future.setting",
                "value": 42,
                "version": 1,
                "deleted_at": null
            }),
            chunk: None,
        };
        mailbox.push_for_pc(&creds, &unknown_env);

        run_cycle(
            &mut task_store,
            &mut sync_store,
            &mut v11_store,
            &target,
            &creds,
            &mailbox,
            &registry,
            now,
        );
        assert_eq!(sync_store.quarantined().len(), 1);
        assert_eq!(
            sync_store.quarantined()[0]
                .raw
                .get("payload")
                .and_then(|p| p.get("id"))
                .and_then(Value::as_str),
            Some("future.setting")
        );
        assert!(!v11_store.has_applied("mut-pref-unk01"));
    }

    #[test]
    fn local_edit_after_peer_initial_sync_done_rejects_older_phone_envelope() {
        let dirs = TestDirs::new("local-after-init-done");
        let now = 1_798_000_000_000;
        let (target, creds) = test_creds(76);
        let mailbox = MemMailbox::default();

        let pref_store = Arc::new(Mutex::new(PreferenceSyncStore::load_at(
            dirs.todo_dir.clone(),
            dirs.todo_dir.clone(),
            dirs.personas_dir.clone(),
        )));
        let mut registry = SyncHandlerRegistry::new();
        registry.register(PreferenceSyncHandler::new(pref_store.clone()));

        let mut task_store = TaskStore::load_at(dirs.todo_dir.clone());
        let mut sync_store = SyncStore::load_at(dirs.todo_dir.clone());
        let mut v11_store = SyncV11Store::load_at(dirs.todo_dir.clone());

        // Celular conclui sync inicial sem ter enviado preferências antes.
        mailbox.push_for_pc(&creds, &peer_info_env(1, Some(true)));
        run_cycle(
            &mut task_store,
            &mut sync_store,
            &mut v11_store,
            &target,
            &creds,
            &mailbox,
            &registry,
            now,
        );
        assert!(v11_store.peer_initial_sync_done());

        // Desktop edita ambas as preferências às 15:00 -> initial_encounter_done já nasce true!
        let dev_id = sync_store.device_id_str().to_string();
        let t_15 = rfc3339_ms(Some("2026-12-25T15:00:00Z")).unwrap();
        let desktop_shortcuts = TodoShortcutSettings {
            enabled_date_shortcuts: vec![TodoDateShortcut::Today],
            time_shortcuts_minutes: vec![480, 780, 1140],
            default_alert_minutes: 25,
        };
        task_store
            .set_shortcut_settings(desktop_shortcuts.clone())
            .unwrap();
        pref_store
            .lock()
            .unwrap()
            .enqueue_local_todo_shortcuts(&mut v11_store, &dev_id, &desktop_shortcuts, t_15)
            .unwrap()
            .unwrap();

        let desktop_comments = CommentSettings {
            enable_character_comment: false,
            max_comment_characters: 2,
        };
        save_comment_settings_in(&dirs.personas_dir, &desktop_comments).unwrap();
        pref_store
            .lock()
            .unwrap()
            .enqueue_local_comment_settings(&mut v11_store, &dev_id, &desktop_comments, t_15)
            .unwrap()
            .unwrap();

        assert!(
            pref_store
                .lock()
                .unwrap()
                .meta(TODO_SHORTCUTS_ID)
                .unwrap()
                .initial_encounter_done
        );
        assert!(
            pref_store
                .lock()
                .unwrap()
                .meta(COMMENT_SETTINGS_ID)
                .unwrap()
                .initial_encounter_done
        );

        // Envelopes mais antigos do celular (10:00) perdem no LWW e não sobrescrevem o desktop.
        mailbox.push_for_pc(
            &creds,
            &phone_todo_shortcuts_env(
                "mut-old-ts-01",
                1,
                "2026-12-25T10:00:00Z",
                vec!["tomorrow"],
                vec![540, 840, 1200],
                5,
            ),
        );
        mailbox.push_for_pc(
            &creds,
            &phone_comment_settings_env("mut-old-cs-01", 1, "2026-12-25T10:00:00Z", true, 9),
        );

        let out = run_cycle(
            &mut task_store,
            &mut sync_store,
            &mut v11_store,
            &target,
            &creds,
            &mailbox,
            &registry,
            now + 5_000,
        );
        // Nenhum envelope remoto foi aplicado (ambos retornaram Ok(false)).
        assert_eq!(out.v11_applied, 0);
        assert!(out.applied_entities.is_empty());
        assert_eq!(task_store.shortcut_settings().default_alert_minutes, 25);
        assert!(!load_comment_settings_in(&dirs.personas_dir).enable_character_comment);
        assert_eq!(
            load_comment_settings_in(&dirs.personas_dir).max_comment_characters,
            2
        );
    }

    #[test]
    fn local_edit_before_peer_initial_sync_done_transitions_when_peer_info_arrives() {
        let dirs = TestDirs::new("transition-on-peer-info");
        let now = 1_798_000_000_000;
        let (target, creds) = test_creds(77);
        let mailbox = MemMailbox::default();

        let pref_store = Arc::new(Mutex::new(PreferenceSyncStore::load_at(
            dirs.todo_dir.clone(),
            dirs.todo_dir.clone(),
            dirs.personas_dir.clone(),
        )));
        let mut registry = SyncHandlerRegistry::new();
        registry.register(PreferenceSyncHandler::new(pref_store.clone()));

        let mut task_store = TaskStore::load_at(dirs.todo_dir.clone());
        let mut sync_store = SyncStore::load_at(dirs.todo_dir.clone());
        let mut v11_store = SyncV11Store::load_at(dirs.todo_dir.clone());

        // Antes de peer_initial_sync_done, desktop edita comment.settings às 15:00.
        let dev_id = sync_store.device_id_str().to_string();
        let t_15 = rfc3339_ms(Some("2026-12-25T15:00:00Z")).unwrap();
        let desktop_comments = CommentSettings {
            enable_character_comment: false,
            max_comment_characters: 3,
        };
        save_comment_settings_in(&dirs.personas_dir, &desktop_comments).unwrap();
        pref_store
            .lock()
            .unwrap()
            .enqueue_local_comment_settings(&mut v11_store, &dev_id, &desktop_comments, t_15)
            .unwrap()
            .unwrap();
        assert!(
            !pref_store
                .lock()
                .unwrap()
                .meta(COMMENT_SETTINGS_ID)
                .unwrap()
                .initial_encounter_done
        );

        // Celular envia peer_info(initial_sync_done: true) sem preferência para essa chave.
        mailbox.push_for_pc(&creds, &peer_info_env(1, Some(true)));
        run_cycle(
            &mut task_store,
            &mut sync_store,
            &mut v11_store,
            &target,
            &creds,
            &mailbox,
            &registry,
            now,
        );
        assert!(
            pref_store
                .lock()
                .unwrap()
                .meta(COMMENT_SETTINGS_ID)
                .unwrap()
                .initial_encounter_done
        );

        // Um envelope mais antigo do celular que chega depois não sobrescreve o desktop.
        mailbox.push_for_pc(
            &creds,
            &phone_comment_settings_env("mut-late-old-01", 1, "2026-12-25T09:00:00Z", true, 10),
        );
        let out2 = run_cycle(
            &mut task_store,
            &mut sync_store,
            &mut v11_store,
            &target,
            &creds,
            &mailbox,
            &registry,
            now + 5_000,
        );
        assert_eq!(out2.v11_applied, 0);
        assert!(!load_comment_settings_in(&dirs.personas_dir).enable_character_comment);
        assert_eq!(
            load_comment_settings_in(&dirs.personas_dir).max_comment_characters,
            3
        );
    }

    #[test]
    fn quarantine_replay_evicts_superseded_outbox_and_sends_zero_stale_preferences() {
        let dirs = TestDirs::new("quarantine-evict");
        let now = 1_798_000_000_000;
        let (target, creds) = test_creds(78);
        let mailbox = MemMailbox::default();

        let pref_store = Arc::new(Mutex::new(PreferenceSyncStore::load_at(
            dirs.todo_dir.clone(),
            dirs.todo_dir.clone(),
            dirs.personas_dir.clone(),
        )));
        let mut task_store = TaskStore::load_at(dirs.todo_dir.clone());
        let mut sync_store = SyncStore::load_at(dirs.todo_dir.clone());
        let mut v11_store = SyncV11Store::load_at(dirs.todo_dir.clone());

        // Ciclo 1: preference ainda desabilitada -> envelope do celular vai para quarentena.
        mailbox.push_for_pc(
            &creds,
            &phone_comment_settings_env("mut-q-phone-01", 2, "2026-12-25T12:00:00Z", true, 6),
        );
        mailbox.push_for_pc(&creds, &peer_info_env(1, Some(true)));
        let config_off = SyncV11Config::default();
        let empty_reg = SyncHandlerRegistry::new();
        let cell = Mutex::new((&mut task_store, &mut sync_store, &mut v11_store));
        run_sync_cycle_v11(
            &target,
            &creds,
            &mailbox,
            &config_off,
            &empty_reg,
            now,
            |f: &mut dyn FnMut(
                &mut TaskStore,
                &mut SyncStore,
                &mut SyncV11Store,
            ) -> Result<(), String>| {
                let mut g = cell.lock().unwrap();
                let (ref mut st, ref mut sy, ref mut sv) = *g;
                f(st, sy, sv)
            },
        )
        .unwrap();
        assert_eq!(sync_store.quarantined().len(), 1);
        assert!(v11_store.peer_initial_sync_done());

        // Enquanto o envelope do celular estava em quarentena, desktop enfileirou edição mais antiga (11:00).
        let dev_id = sync_store.device_id_str().to_string();
        let t_11 = rfc3339_ms(Some("2026-12-25T11:00:00Z")).unwrap();
        let older_local = CommentSettings {
            enable_character_comment: false,
            max_comment_characters: 2,
        };
        save_comment_settings_in(&dirs.personas_dir, &older_local).unwrap();
        pref_store
            .lock()
            .unwrap()
            .enqueue_local_comment_settings(&mut v11_store, &dev_id, &older_local, t_11)
            .unwrap()
            .unwrap();
        assert_eq!(v11_store.outbox().len(), 1);

        // Ciclo 2: desktop ativa preference -> quarentena reaplica envelope vencedor do celular,
        // remove entrada suplantada da outbox e passo 3 não envia nenhuma preference obsoleta.
        let mut registry = SyncHandlerRegistry::new();
        registry.register(PreferenceSyncHandler::new(pref_store.clone()));
        let out = run_cycle(
            &mut task_store,
            &mut sync_store,
            &mut v11_store,
            &target,
            &creds,
            &mailbox,
            &registry,
            now + 5_000,
        );
        assert_eq!(out.quarantine_replayed, 1);
        assert!(out
            .applied_entities
            .contains(&("preference".to_string(), COMMENT_SETTINGS_ID.to_string())));
        assert!(sync_store.quarantined().is_empty());
        assert!(v11_store.outbox().is_empty());
        assert!(mailbox
            .decode_sent(&creds)
            .iter()
            .all(|e| e.entity_type != "preference"));
        let loaded = load_comment_settings_in(&dirs.personas_dir);
        assert!(loaded.enable_character_comment);
        assert_eq!(loaded.max_comment_characters, 6);
    }

    #[test]
    fn repairing_with_new_room_resets_preference_metadata_and_preserves_local_files() {
        let dirs = TestDirs::new("repair-room-reset");
        let now = 1_798_000_000_000;
        let (target1, creds1) = test_creds(79);
        let (target2, creds2) = test_creds(80);
        let mailbox = MemMailbox::default();

        let pref_store = Arc::new(Mutex::new(PreferenceSyncStore::load_at(
            dirs.todo_dir.clone(),
            dirs.todo_dir.clone(),
            dirs.personas_dir.clone(),
        )));
        let mut registry = SyncHandlerRegistry::new();
        registry.register(PreferenceSyncHandler::new(pref_store.clone()));

        let mut task_store = TaskStore::load_at(dirs.todo_dir.clone());
        let mut sync_store = SyncStore::load_at(dirs.todo_dir.clone());
        let mut v11_store = SyncV11Store::load_at(dirs.todo_dir.clone());

        // Sala 1: primeiro encontro concluído com timestamp recente (18:00).
        mailbox.push_for_pc(
            &creds1,
            &phone_comment_settings_env("mut-room1-cs", 4, "2026-12-25T18:00:00Z", false, 3),
        );
        mailbox.push_for_pc(&creds1, &peer_info_env(1, Some(true)));
        run_cycle(
            &mut task_store,
            &mut sync_store,
            &mut v11_store,
            &target1,
            &creds1,
            &mailbox,
            &registry,
            now,
        );
        assert!(pref_store
            .lock()
            .unwrap()
            .meta(COMMENT_SETTINGS_ID)
            .is_some());
        assert_eq!(
            load_comment_settings_in(&dirs.personas_dir).max_comment_characters,
            3
        );

        // Repareamento na Sala 2: on_room_changed limpa metadados sem apagar comment_settings.json.
        run_cycle(
            &mut task_store,
            &mut sync_store,
            &mut v11_store,
            &target2,
            &creds2,
            &mailbox,
            &registry,
            now + 5_000,
        );
        assert!(pref_store
            .lock()
            .unwrap()
            .meta(COMMENT_SETTINGS_ID)
            .is_none());
        // Arquivo local preservado intacto!
        assert_eq!(
            load_comment_settings_in(&dirs.personas_dir).max_comment_characters,
            3
        );

        // Novo celular na Sala 2 vence o primeiro encontro mesmo com timestamp mais antigo (09:00).
        mailbox.push_for_pc(
            &creds2,
            &phone_comment_settings_env("mut-room2-cs", 1, "2026-12-25T09:00:00Z", true, 9),
        );
        let out2 = run_cycle(
            &mut task_store,
            &mut sync_store,
            &mut v11_store,
            &target2,
            &creds2,
            &mailbox,
            &registry,
            now + 10_000,
        );
        assert_eq!(out2.v11_applied, 1);
        let loaded = load_comment_settings_in(&dirs.personas_dir);
        assert!(loaded.enable_character_comment);
        assert_eq!(loaded.max_comment_characters, 9);
    }
}
