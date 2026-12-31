//! Sincronização de personas v1.1 (F12-06d; `CONTRATO-SYNC.md`, §6.3, §9.1, §9.3 e §9.5).
//!
//! O celular é a fonte de verdade. O Lumen só pode alterar `enabled` de personas sincronizadas.
//! O estado de sync fica em `sync_personas_v11.json` no diretório de sync, sem alterar o formato
//! de `personas.json`, e espelha os conjuntos `synced_ids`/`deleted_ids` em `.sync_guards.json`
//! no diretório de personas para proteger semente, restauração padrão e exclusão local.

use std::cmp::Ordering;
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};

use super::sync::new_uuid_v4;
use super::sync_store_common::{
    begin_room_change, load_json_state, persist_json_state, prune_tombstone_map,
};
use super::sync_v11::{EntityHandler, SyncV11Store};
use crate::notes::default_personas::default_color_for_id;
use crate::notes::personas::{
    agent_dir_in, backup_personas_pre_sync_in, derive_identity_and_rules_from_persona,
    load_personas_in, save_personas_in, save_sync_guards_in, PersonaProfile, PersonaSyncGuards,
};
use crate::sync_contract::{parse_entity, OriginRole, SyncEnvelopeV11, SyncPayload, SyncPersona};
use crate::whatsapp::gateway::{iso_utc, rfc3339_ms};

pub const PERSONAS_SYNC_SCHEMA_VERSION: u32 = 1;
pub const PERSONAS_SYNC_FILENAME: &str = "sync_personas_v11.json";

/// Callback opcional chamado quando uma persona local colide com um ID vindo do celular
/// e é renomeada para `pc-<uuid>` (recebe `(old_id, new_id)`).
pub type CollisionRenameCallback = Arc<dyn Fn(&str, &str) + Send + Sync>;

/// Metadados de sync por persona.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PersonaSyncMeta {
    pub id: String,
    pub version: u32,
    /// Última versão vinda do celular. `version` também sobe quando este PC troca `enabled`,
    /// e uma edição feita no celular ao mesmo tempo não pode parecer antiga por isso.
    #[serde(default)]
    pub phone_version: Option<u32>,
    pub enabled_updated_at: String,
    pub enabled_device_id: String,
    #[serde(default)]
    pub enabled_version: u32,
    #[serde(default)]
    pub synced_from_phone: bool,
}

impl PersonaSyncMeta {
    fn known_phone_version(&self) -> u32 {
        self.phone_version.unwrap_or(self.version)
    }
}

/// Marca de exclusão (tombstone) de persona (§9.3).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PersonaTombstone {
    pub id: String,
    pub version: u32,
    pub deleted_at: String,
}

/// Registro de renomeação por colisão de ID no primeiro encontro.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PersonaCollisionRename {
    pub old_id: String,
    pub new_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct PersonasSyncFileState {
    #[serde(default = "default_schema_version")]
    schema_version: u32,
    #[serde(default)]
    paired_room: Option<String>,
    #[serde(default)]
    pre_sync_backup_done: bool,
    #[serde(default)]
    entries: BTreeMap<String, PersonaSyncMeta>,
    #[serde(default)]
    synced_ids: BTreeSet<String>,
    #[serde(default)]
    local_only_ids: BTreeSet<String>,
    #[serde(default)]
    tombstones: BTreeMap<String, PersonaTombstone>,
    #[serde(default)]
    last_error: Option<String>,
}

fn default_schema_version() -> u32 {
    PERSONAS_SYNC_SCHEMA_VERSION
}

impl Default for PersonasSyncFileState {
    fn default() -> Self {
        Self {
            schema_version: PERSONAS_SYNC_SCHEMA_VERSION,
            paired_room: None,
            pre_sync_backup_done: false,
            entries: BTreeMap::new(),
            synced_ids: BTreeSet::new(),
            local_only_ids: BTreeSet::new(),
            tombstones: BTreeMap::new(),
            last_error: None,
        }
    }
}

pub struct PersonaSyncStore {
    sync_dir: PathBuf,
    personas_dir: PathBuf,
    state: PersonasSyncFileState,
}

impl PersonaSyncStore {
    pub fn load_at(sync_dir: PathBuf, personas_dir: PathBuf) -> Self {
        let state = load_json_state(
            &sync_dir,
            PERSONAS_SYNC_FILENAME,
            PERSONAS_SYNC_SCHEMA_VERSION,
            |s: &mut PersonasSyncFileState| &mut s.schema_version,
        );
        Self {
            sync_dir,
            personas_dir,
            state,
        }
    }

    pub fn reload_from_disk(&mut self) {
        *self = Self::load_at(self.sync_dir.clone(), self.personas_dir.clone());
    }

    pub fn persist(&self) -> Result<(), String> {
        persist_json_state(&self.sync_dir, PERSONAS_SYNC_FILENAME, &self.state)?;
        let guards = PersonaSyncGuards {
            synced_ids: self.state.synced_ids.iter().cloned().collect(),
            deleted_ids: self.state.tombstones.keys().cloned().collect(),
        };
        save_sync_guards_in(&self.personas_dir, &guards)
    }

    /// Detecta novo pareamento (§9.3): esquece versões e metadados anteriores,
    /// mas mantém dados locais e marcas de exclusão (tombstones >= 90d).
    pub fn ensure_room(&mut self, room: &str) -> Result<bool, String> {
        if !begin_room_change(
            &mut self.state.paired_room,
            &mut self.state.last_error,
            room,
        ) {
            return Ok(false);
        }
        self.state.entries.clear();
        self.state.pre_sync_backup_done = false;
        self.persist()?;
        Ok(true)
    }

    #[cfg(test)]
    pub fn is_synced_from_phone(&self, id: &str) -> bool {
        self.state.synced_ids.contains(id)
    }

    #[cfg(test)]
    pub fn is_local_only(&self, id: &str) -> bool {
        self.state.local_only_ids.contains(id)
    }

    #[cfg(test)]
    pub fn is_deleted(&self, id: &str) -> bool {
        self.state.tombstones.contains_key(id)
    }

    #[cfg(test)]
    pub fn pre_sync_backup_done(&self) -> bool {
        self.state.pre_sync_backup_done
    }

    /// Remove tombstones com mais de 90 dias (§9.3).
    pub fn prune_old_tombstones(&mut self, now_ms: i64) -> usize {
        prune_tombstone_map(&mut self.state.tombstones, now_ms, |tomb| &tomb.deleted_at)
    }

    fn ensure_pre_sync_backup(&mut self) -> Result<bool, String> {
        if self.state.pre_sync_backup_done {
            return Ok(false);
        }
        let created = backup_personas_pre_sync_in(&self.personas_dir)?;
        self.state.pre_sync_backup_done = true;
        Ok(created)
    }

    fn refresh_local_only_ids(&mut self, personas: &[PersonaProfile]) {
        self.state.local_only_ids.retain(|id| {
            !self.state.synced_ids.contains(id)
                && !self.state.tombstones.contains_key(id)
                && personas.iter().any(|p| p.id == *id)
        });
        for p in personas {
            if !self.state.synced_ids.contains(&p.id) && default_color_for_id(&p.id).is_none() {
                self.state.local_only_ids.insert(p.id.clone());
            }
        }
    }

    /// Aplica um envelope `persona` vindo do celular (ou tombstone curto).
    #[cfg(test)]
    pub fn apply_remote_envelope(
        &mut self,
        envelope: &SyncEnvelopeV11,
        now_ms: i64,
    ) -> Result<bool, String> {
        let (applied, _rename) = self.apply_remote_envelope_inner(envelope, now_ms, None)?;
        Ok(applied)
    }

    /// Variante que invoca `on_rename(old_id, new_id)` se uma persona local não padrão
    /// colidir com o ID vindo do celular e precisar ser renomeada para `pc-<uuid>`.
    #[cfg(test)]
    pub fn apply_remote_envelope_with_rename(
        &mut self,
        envelope: &SyncEnvelopeV11,
        now_ms: i64,
        on_rename: Option<&CollisionRenameCallback>,
    ) -> Result<(bool, Option<PersonaCollisionRename>), String> {
        self.apply_remote_envelope_inner(envelope, now_ms, on_rename)
    }

    fn apply_remote_envelope_inner(
        &mut self,
        envelope: &SyncEnvelopeV11,
        now_ms: i64,
        on_rename: Option<&CollisionRenameCallback>,
    ) -> Result<(bool, Option<PersonaCollisionRename>), String> {
        let parsed = match parse_entity(envelope) {
            Ok(p) => p,
            Err(err) => {
                self.state.last_error = Some(err.to_string());
                self.persist()?;
                return Ok((false, None));
            }
        };

        self.ensure_pre_sync_backup()?;
        self.prune_old_tombstones(now_ms);

        match parsed {
            SyncPayload::Tombstone(tomb) => {
                if let Some(prev_tomb) = self.state.tombstones.get(&tomb.id) {
                    if tomb.version <= prev_tomb.version {
                        return Ok((false, None));
                    }
                }
                if let Some(prev_meta) = self.state.entries.get(&tomb.id) {
                    if tomb.version <= prev_meta.known_phone_version() {
                        return Ok((false, None));
                    }
                }

                let mut personas = load_personas_in(&self.personas_dir);
                personas.retain(|p| p.id != tomb.id);

                self.state.synced_ids.remove(&tomb.id);
                self.state.local_only_ids.remove(&tomb.id);
                self.state.tombstones.insert(
                    tomb.id.clone(),
                    PersonaTombstone {
                        id: tomb.id.clone(),
                        version: tomb.version,
                        deleted_at: tomb.deleted_at.clone(),
                    },
                );
                self.state.entries.insert(
                    tomb.id.clone(),
                    PersonaSyncMeta {
                        id: tomb.id,
                        version: tomb.version,
                        phone_version: Some(tomb.version),
                        enabled_updated_at: tomb.deleted_at,
                        enabled_device_id: envelope.device_id.clone(),
                        enabled_version: tomb.version,
                        synced_from_phone: false,
                    },
                );
                self.state.last_error = None;
                self.refresh_local_only_ids(&personas);

                // Persiste guardas antes de salvar personas para que nenhuma semente recrie.
                self.persist()?;
                save_personas_in(&self.personas_dir, &personas)?;
                Ok((true, None))
            }
            SyncPayload::Persona(wire) => {
                let local_meta = self.state.entries.get(&wire.id).cloned();
                let is_first_encounter = local_meta.is_none();

                // §9.3: tombstone é definitiva, exceto persona viva enviada pelo celular no primeiro encontro.
                if !is_first_encounter && self.state.tombstones.contains_key(&wire.id) {
                    return Ok((false, None));
                }

                let enabled_wins = match &local_meta {
                    None => true,
                    Some(meta) => should_enabled_win(
                        &meta.enabled_updated_at,
                        &meta.enabled_device_id,
                        meta.enabled_version,
                        &envelope.updated_at,
                        &envelope.device_id,
                        envelope.new_version,
                    ),
                };
                let is_newer_version = match &local_meta {
                    None => true,
                    Some(meta) => envelope.new_version > meta.known_phone_version(),
                };

                if !is_newer_version && !enabled_wins {
                    return Ok((false, None));
                }

                let mut personas = load_personas_in(&self.personas_dir);
                let mut rename_info: Option<PersonaCollisionRename> = None;

                let existing_idx = personas.iter().position(|p| p.id == wire.id);
                let target_existing = if let Some(idx) = existing_idx {
                    let is_default = default_color_for_id(&wire.id).is_some();
                    let already_synced = self.state.synced_ids.contains(&wire.id);
                    if !is_default && !already_synced {
                        // Colisão de ID com persona local não padrão (§9.5 + D-097):
                        // renomeia a persona local para `pc-<uuid>` antes de gravar a do celular.
                        let old_id = personas[idx].id.clone();
                        let new_id = format!("pc-{}", new_uuid_v4());
                        personas[idx].id = new_id.clone();

                        // Move pasta de arquivos do agente se existir.
                        let old_dir = agent_dir_in(&self.personas_dir, &old_id);
                        let new_dir = agent_dir_in(&self.personas_dir, &new_id);
                        if old_dir.exists() && !new_dir.exists() {
                            let _ = fs::rename(&old_dir, &new_dir);
                        }

                        self.state.local_only_ids.remove(&old_id);
                        self.state.local_only_ids.insert(new_id.clone());

                        if let Some(cb) = on_rename {
                            cb(&old_id, &new_id);
                        }
                        rename_info = Some(PersonaCollisionRename { old_id, new_id });
                        None
                    } else {
                        Some(personas[idx].clone())
                    }
                } else {
                    None
                };

                let updated_profile = if is_newer_version {
                    build_profile_from_phone(&wire, target_existing.as_ref(), enabled_wins)
                } else if let Some(mut existing) = target_existing {
                    // Versão igual/antiga, mas `enabled` venceu no LWW §6.3.
                    existing.enabled = wire.enabled;
                    existing
                } else {
                    build_profile_from_phone(&wire, None, true)
                };

                if updated_profile.is_primary_companion {
                    for p in &mut personas {
                        if p.id != updated_profile.id {
                            p.is_primary_companion = false;
                        }
                    }
                }

                if let Some(idx) = personas.iter().position(|p| p.id == updated_profile.id) {
                    personas[idx] = updated_profile;
                } else {
                    personas.push(updated_profile);
                }

                // Se foi primeiro encontro sobre uma marca de exclusão antiga, limpa a marca (§9.3).
                if is_first_encounter {
                    self.state.tombstones.remove(&wire.id);
                }
                self.state.synced_ids.insert(wire.id.clone());
                self.state.local_only_ids.remove(&wire.id);
                self.refresh_local_only_ids(&personas);

                let new_meta = PersonaSyncMeta {
                    id: wire.id.clone(),
                    version: local_meta
                        .as_ref()
                        .map(|m| m.version.max(envelope.new_version))
                        .unwrap_or(envelope.new_version),
                    phone_version: Some(
                        local_meta
                            .as_ref()
                            .map(|m| m.known_phone_version().max(envelope.new_version))
                            .unwrap_or(envelope.new_version),
                    ),
                    enabled_updated_at: if enabled_wins {
                        envelope.updated_at.clone()
                    } else {
                        local_meta
                            .as_ref()
                            .map(|m| m.enabled_updated_at.clone())
                            .unwrap_or_else(|| envelope.updated_at.clone())
                    },
                    enabled_device_id: if enabled_wins {
                        envelope.device_id.clone()
                    } else {
                        local_meta
                            .as_ref()
                            .map(|m| m.enabled_device_id.clone())
                            .unwrap_or_else(|| envelope.device_id.clone())
                    },
                    enabled_version: if enabled_wins {
                        envelope.new_version
                    } else {
                        local_meta
                            .as_ref()
                            .map(|m| m.enabled_version)
                            .unwrap_or(envelope.new_version)
                    },
                    synced_from_phone: true,
                };
                self.state.entries.insert(wire.id, new_meta);
                self.state.last_error = None;

                save_personas_in(&self.personas_dir, &personas)?;
                self.persist()?;
                Ok((true, rename_info))
            }
            _ => {
                self.state.last_error = Some("payload incompatível com persona".into());
                self.persist()?;
                Ok((false, None))
            }
        }
    }

    /// Altera `enabled` localmente para uma persona sincronizada e enfileira a mudança
    /// somente após `v11.peer_initial_sync_done() == true` (§9.3 + §9.5).
    /// Personas `local_only` nunca são enviadas.
    pub fn set_enabled_and_enqueue(
        &mut self,
        v11: &mut SyncV11Store,
        device_id: &str,
        persona_id: &str,
        enabled: bool,
        now_ms: i64,
    ) -> Result<Option<SyncEnvelopeV11>, String> {
        let mut personas = load_personas_in(&self.personas_dir);
        let Some(pos) = personas.iter().position(|p| p.id == persona_id) else {
            return Err("Persona não encontrada.".into());
        };
        let unchanged = personas[pos].enabled == enabled;
        personas[pos].enabled = enabled;
        save_personas_in(&self.personas_dir, &personas)?;

        // Apenas personas sincronizadas do celular são enfileiradas (§9.5).
        if !self.state.synced_ids.contains(persona_id) {
            return Ok(None);
        }

        // Assim como em `preference`, não envia antes de `initial_sync_done: true` (§9.3).
        if !v11.peer_initial_sync_done() {
            return Ok(None);
        }

        // Sem registro neste pareamento, a persona veio de outro celular: o atual não a conhece.
        let Some(prev_meta) = self.state.entries.get(persona_id).cloned() else {
            return Ok(None);
        };
        // Repetir um valor que este PC já enviou não duplica. Se a troca foi feita antes do
        // envio inicial, o último registro ainda é do celular e a repetição precisa sair.
        if unchanged && prev_meta.enabled_device_id == device_id {
            return Ok(None);
        }
        let prev_version = prev_meta.version;
        let new_version = prev_version.saturating_add(1);
        let wire =
            SyncPersona::from_local(&personas[pos], new_version).map_err(|e| e.to_string())?;
        let payload = serde_json::to_value(&wire).map_err(|e| e.to_string())?;
        let updated_at = iso_utc(now_ms);
        let envelope = SyncEnvelopeV11 {
            contract_version: 1,
            mutation_id: new_uuid_v4(),
            device_id: device_id.to_string(),
            origin_role: OriginRole::Pc,
            entity_type: "persona".to_string(),
            entity_id: persona_id.to_string(),
            base_version: prev_version,
            new_version,
            updated_at: updated_at.clone(),
            payload,
            chunk: None,
        };

        self.state.entries.insert(
            persona_id.to_string(),
            PersonaSyncMeta {
                id: persona_id.to_string(),
                version: new_version,
                phone_version: Some(prev_meta.known_phone_version()),
                enabled_updated_at: updated_at,
                enabled_device_id: device_id.to_string(),
                enabled_version: new_version,
                synced_from_phone: true,
            },
        );
        self.state.last_error = None;
        self.persist()?;
        v11.enqueue_mutation(envelope.clone(), now_ms)?;
        Ok(Some(envelope))
    }
}

/// Constrói `PersonaProfile` a partir do celular, recalculando `identity` e `rules`
/// a partir de `persona` e preservando `role`, `user_profile` e `color` locais (§9.5).
fn build_profile_from_phone(
    wire: &SyncPersona,
    existing: Option<&PersonaProfile>,
    apply_enabled: bool,
) -> PersonaProfile {
    let (identity, rules) = derive_identity_and_rules_from_persona(&wire.persona);
    let role = existing.and_then(|e| e.role.clone());
    let user_profile = existing.map(|e| e.user_profile.clone()).unwrap_or_default();
    let color = existing
        .map(|e| e.color.trim().to_string())
        .filter(|c| !c.is_empty())
        .unwrap_or_else(|| {
            default_color_for_id(&wire.id)
                .unwrap_or("#6C5CE7")
                .to_string()
        });
    let enabled = if apply_enabled {
        wire.enabled
    } else {
        existing.map(|e| e.enabled).unwrap_or(wire.enabled)
    };

    PersonaProfile {
        id: wire.id.clone(),
        name: wire.name.clone(),
        role,
        identity,
        user_profile,
        rules,
        persona: wire.persona.clone(),
        system_prompt_override: wire.system_prompt_override.clone(),
        post_history_instructions: wire.post_history_instructions.clone(),
        mes_example: wire.mes_example.clone(),
        tags: wire.tags.clone(),
        interest_filter: wire.interest_filter.clone(),
        avatar: wire.avatar.clone(),
        first_message: wire.first_message.clone(),
        is_primary_companion: wire.is_primary_companion,
        enabled,
        color,
    }
}

/// Desempate LWW §6.3 para o campo `enabled`.
pub fn should_enabled_win(
    local_updated_at: &str,
    local_device_id: &str,
    local_version: u32,
    remote_updated_at: &str,
    remote_device_id: &str,
    remote_version: u32,
) -> bool {
    let local_ms = rfc3339_ms(Some(local_updated_at)).unwrap_or(i64::MIN);
    let remote_ms = rfc3339_ms(Some(remote_updated_at)).unwrap_or(i64::MIN);
    match remote_ms.cmp(&local_ms) {
        Ordering::Greater => true,
        Ordering::Less => false,
        Ordering::Equal => match remote_device_id.cmp(local_device_id) {
            Ordering::Greater => true,
            Ordering::Less => false,
            Ordering::Equal => remote_version > local_version,
        },
    }
}

/// Handler de `entity_type = "persona"` para o motor comum (`SyncHandlerRegistry`).
pub struct PersonaSyncHandler {
    store: Arc<Mutex<PersonaSyncStore>>,
    on_rename: Option<CollisionRenameCallback>,
}

impl PersonaSyncHandler {
    pub fn new(store: Arc<Mutex<PersonaSyncStore>>) -> Self {
        Self {
            store,
            on_rename: None,
        }
    }

    pub fn with_rename_callback(mut self, callback: CollisionRenameCallback) -> Self {
        self.on_rename = Some(callback);
        self
    }
}

impl EntityHandler for PersonaSyncHandler {
    fn entity_type(&self) -> &'static str {
        "persona"
    }

    fn apply(
        &self,
        envelope: &SyncEnvelopeV11,
        _seq: u64,
        now_ms: i64,
        _store: &mut super::store::TaskStore,
    ) -> Result<bool, String> {
        let mut guard = self
            .store
            .lock()
            .map_err(|_| "falha ao acessar estado de personas".to_string())?;
        let (applied, _) =
            guard.apply_remote_envelope_inner(envelope, now_ms, self.on_rename.as_ref())?;
        Ok(applied)
    }

    fn reload_from_disk(&self) {
        self.store.lock().unwrap().reload_from_disk();
    }

    fn evicts_outbox_on_apply(&self) -> bool {
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::notes::personas::{
        ensure_default_personas_seeded, load_persona_living_docs_in, reset_default_personas_in,
    };
    use crate::sync_contract::PeerInfo;
    use serde_json::json;

    struct TestDirs {
        root: PathBuf,
        sync_dir: PathBuf,
        personas_dir: PathBuf,
    }

    impl TestDirs {
        fn new(name: &str) -> Self {
            let root = std::env::temp_dir().join(format!(
                "lumen-sync-personas-test-{name}-{}-{}",
                std::process::id(),
                new_uuid_v4()
            ));
            let sync_dir = root.join("Todo");
            let personas_dir = root.join("Personas");
            let _ = fs::remove_dir_all(&root);
            fs::create_dir_all(&sync_dir).unwrap();
            fs::create_dir_all(&personas_dir).unwrap();
            Self {
                root,
                sync_dir,
                personas_dir,
            }
        }
    }

    impl Drop for TestDirs {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn phone_persona_env(
        mutation_id: &str,
        id: &str,
        name: &str,
        persona_text: &str,
        enabled: bool,
        is_primary: bool,
        version: u32,
        updated_at: &str,
    ) -> SyncEnvelopeV11 {
        SyncEnvelopeV11 {
            contract_version: 1,
            mutation_id: mutation_id.into(),
            device_id: "dev-phone-01".into(),
            origin_role: OriginRole::Phone,
            entity_type: "persona".into(),
            entity_id: id.into(),
            base_version: version.saturating_sub(1),
            new_version: version,
            updated_at: updated_at.into(),
            payload: json!({
                "id": id,
                "name": name,
                "persona": persona_text,
                "tags": ["sync", "teste"],
                "enabled": enabled,
                "avatar": null,
                "is_primary_companion": is_primary,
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

    fn phone_tombstone_env(
        mutation_id: &str,
        id: &str,
        version: u32,
        deleted_at: &str,
    ) -> SyncEnvelopeV11 {
        SyncEnvelopeV11 {
            contract_version: 1,
            mutation_id: mutation_id.into(),
            device_id: "dev-phone-01".into(),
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

    fn set_peer_initial_sync_done(v11: &mut SyncV11Store, done: bool) {
        v11.receive_peer_info(PeerInfo {
            id: "dev-phone-01".into(),
            app: "segundamente".into(),
            app_version: "1.0.0".into(),
            entity_types: vec!["task".into(), "persona".into()],
            chunks: true,
            initial_sync_done: Some(done),
            version: if done { 2 } else { 1 },
            deleted_at: None,
            extra: serde_json::Map::new(),
        });
    }

    #[test]
    fn first_encounter_creates_backup_keeps_15_defaults_and_phone_wins_enabled() {
        let dirs = TestDirs::new("first-encounter");
        let initial = load_personas_in(&dirs.personas_dir);
        assert_eq!(initial.len(), 15);
        assert!(
            initial
                .iter()
                .find(|p| p.id == "socio_tecnico")
                .unwrap()
                .enabled
        );

        let mut store = PersonaSyncStore::load_at(dirs.sync_dir.clone(), dirs.personas_dir.clone());
        store.ensure_room("room-test-1").unwrap();

        let env = phone_persona_env(
            "mut-persona-01",
            "socio_tecnico",
            "Sócio técnico (celular)",
            "Direto ao ponto.\n\n## Política de comentários\nComente decisões.",
            false, // celular desliga enabled
            true,
            1,
            "2026-12-25T10:00:00Z",
        );
        let applied = store
            .apply_remote_envelope(&env, 1_798_000_000_000)
            .unwrap();
        assert!(applied);

        // Backup pré-sync criado e não é sobrescrito em chamadas seguintes.
        let bak_path = dirs.personas_dir.join("personas.json.bak-pre-sync");
        assert!(bak_path.exists());
        let bak_content = fs::read_to_string(&bak_path).unwrap();
        assert!(bak_content.contains("\"enabled\": true"));

        let after = load_personas_in(&dirs.personas_dir);
        assert_eq!(after.len(), 15, "não deve duplicar personas padrão");
        let socio = after.iter().find(|p| p.id == "socio_tecnico").unwrap();
        assert!(!socio.enabled, "celular vence inclusive enabled");
        assert_eq!(socio.name, "Sócio técnico (celular)");
        assert!(store.is_synced_from_phone("socio_tecnico"));
        assert!(store.pre_sync_backup_done());
    }

    #[test]
    fn editing_persona_recomputes_identity_and_rules_preserving_local_fields() {
        let dirs = TestDirs::new("recompute-prompt");
        let mut personas = load_personas_in(&dirs.personas_dir);
        let socio = personas
            .iter_mut()
            .find(|p| p.id == "socio_tecnico")
            .unwrap();
        socio.role = Some("Conselheiro principal".into());
        socio.user_profile = "Prefere respostas objetivas.".into();
        socio.color = "#123456".into();
        save_personas_in(&dirs.personas_dir, &personas).unwrap();

        let mut store = PersonaSyncStore::load_at(dirs.sync_dir.clone(), dirs.personas_dir.clone());
        store.ensure_room("room-test-2").unwrap();

        let new_text = "Agora foca em arquitetura enxuta.\n\n## Política de comentários\nResponda apenas sobre arquitetura.";
        let env = phone_persona_env(
            "mut-persona-02",
            "socio_tecnico",
            "Sócio técnico",
            new_text,
            true,
            true,
            2,
            "2026-12-25T11:00:00Z",
        );
        assert!(store
            .apply_remote_envelope(&env, 1_798_000_100_000)
            .unwrap());

        let updated = load_personas_in(&dirs.personas_dir);
        let socio = updated.iter().find(|p| p.id == "socio_tecnico").unwrap();
        assert_eq!(socio.identity, "Agora foca em arquitetura enxuta.");
        assert_eq!(socio.rules, "Responda apenas sobre arquitetura.");
        assert_eq!(socio.role.as_deref(), Some("Conselheiro principal"));
        assert_eq!(socio.user_profile, "Prefere respostas objetivas.");
        assert_eq!(socio.color, "#123456");

        let (agents_md, _) = load_persona_living_docs_in(&dirs.personas_dir, socio);
        assert!(agents_md.contains("Agora foca em arquitetura enxuta."));
        assert!(agents_md.contains("Responda apenas sobre arquitetura."));
    }

    #[test]
    fn tombstone_removes_persona_prevents_reseed_and_synced_survives_reset() {
        let dirs = TestDirs::new("tombstone-and-reset");
        let _ = load_personas_in(&dirs.personas_dir);
        let mut store = PersonaSyncStore::load_at(dirs.sync_dir.clone(), dirs.personas_dir.clone());
        store.ensure_room("room-test-3").unwrap();

        // Sincroniza `socio_tecnico` com nome customizado do celular e `revisor_chato` também.
        store
            .apply_remote_envelope(
                &phone_persona_env(
                    "mut-p-s1",
                    "socio_tecnico",
                    "Sócio do Celular",
                    "Voz do celular.",
                    false,
                    true,
                    1,
                    "2026-12-25T10:00:00Z",
                ),
                1_798_000_000_000,
            )
            .unwrap();
        store
            .apply_remote_envelope(
                &phone_persona_env(
                    "mut-p-r1",
                    "revisor_chato",
                    "Revisor Chato",
                    "Revisa tudo.",
                    true,
                    false,
                    1,
                    "2026-12-25T10:00:00Z",
                ),
                1_798_000_000_000,
            )
            .unwrap();

        // Apaga `revisor_chato` via tombstone.
        assert!(store
            .apply_remote_envelope(
                &phone_tombstone_env("mut-p-r2", "revisor_chato", 2, "2026-12-25T10:05:00Z"),
                1_798_000_300_000,
            )
            .unwrap());

        assert!(store.is_deleted("revisor_chato"));
        let after_del = load_personas_in(&dirs.personas_dir);
        assert!(after_del.iter().all(|p| p.id != "revisor_chato"));

        // Força nova semente (versão antiga) e verifica que `revisor_chato` não volta.
        fs::write(dirs.personas_dir.join(".characters_seed_version"), "1").unwrap();
        let after_reseed = ensure_default_personas_seeded(&dirs.personas_dir);
        assert!(after_reseed.iter().all(|p| p.id != "revisor_chato"));

        // "Restaurar padrão" também não recria `revisor_chato` nem altera `socio_tecnico`.
        let reset = reset_default_personas_in(&dirs.personas_dir).unwrap();
        assert!(reset.personas.iter().all(|p| p.id != "revisor_chato"));
        let socio = reset
            .personas
            .iter()
            .find(|p| p.id == "socio_tecnico")
            .unwrap();
        assert_eq!(socio.name, "Sócio do Celular");
        assert!(!socio.enabled);
    }

    #[test]
    fn toggle_enabled_enqueues_only_after_initial_sync_done_and_lww_resolves_concurrency() {
        let dirs = TestDirs::new("enabled-lww");
        let _ = load_personas_in(&dirs.personas_dir);
        let mut store = PersonaSyncStore::load_at(dirs.sync_dir.clone(), dirs.personas_dir.clone());
        let mut v11 = SyncV11Store::load_at(dirs.sync_dir.clone());
        store.ensure_room("room-test-4").unwrap();

        // Primeiro encontro com `socio_tecnico` em t=10:00Z, enabled=true.
        store
            .apply_remote_envelope(
                &phone_persona_env(
                    "mut-p-lww1",
                    "socio_tecnico",
                    "Sócio técnico",
                    "Voz base.",
                    true,
                    true,
                    1,
                    "2026-12-25T10:00:00Z",
                ),
                1_798_000_000_000,
            )
            .unwrap();

        // Antes de `initial_sync_done: true`, não enfileira.
        set_peer_initial_sync_done(&mut v11, false);
        let enq_before = store
            .set_enabled_and_enqueue(
                &mut v11,
                "dev-pc-01",
                "socio_tecnico",
                false,
                1_798_000_060_000,
            )
            .unwrap();
        assert!(enq_before.is_none());
        assert!(v11.outbox().is_empty());

        // Após `initial_sync_done: true`, enfileira.
        set_peer_initial_sync_done(&mut v11, true);
        let pc_ts_ms = rfc3339_ms(Some("2026-12-25T10:10:00Z")).unwrap();
        let enq_after = store
            .set_enabled_and_enqueue(&mut v11, "dev-pc-01", "socio_tecnico", false, pc_ts_ms)
            .unwrap();
        assert!(enq_after.is_some());
        assert_eq!(v11.outbox().len(), 1);
        assert_eq!(v11.outbox()[0].envelope.entity_type, "persona");

        // Remoto mais antigo (10:05Z) perde LWW para enabled do PC (10:10Z).
        let stale = phone_persona_env(
            "mut-p-lww-stale",
            "socio_tecnico",
            "Sócio técnico",
            "Voz base.",
            true,
            true,
            1,
            "2026-12-25T10:05:00Z",
        );
        assert!(!store
            .apply_remote_envelope(&stale, pc_ts_ms + 1000)
            .unwrap());
        let after_stale = load_personas_in(&dirs.personas_dir);
        assert!(
            !after_stale
                .iter()
                .find(|p| p.id == "socio_tecnico")
                .unwrap()
                .enabled
        );

        // Remoto mais novo (10:15Z) vence LWW e religa `enabled`.
        let newer = phone_persona_env(
            "mut-p-lww-new",
            "socio_tecnico",
            "Sócio técnico",
            "Voz base.",
            true,
            true,
            2,
            "2026-12-25T10:15:00Z",
        );
        assert!(store
            .apply_remote_envelope(&newer, pc_ts_ms + 2000)
            .unwrap());
        let after_new = load_personas_in(&dirs.personas_dir);
        assert!(
            after_new
                .iter()
                .find(|p| p.id == "socio_tecnico")
                .unwrap()
                .enabled
        );
    }

    #[test]
    fn local_only_persona_never_sent_and_renames_on_id_collision_with_phone() {
        let dirs = TestDirs::new("collision-local-only");
        let mut personas = load_personas_in(&dirs.personas_dir);
        // Cria uma persona local customizada com ID "6" (não padrão).
        personas.push(PersonaProfile {
            id: "6".into(),
            name: "Local Seis".into(),
            role: None,
            identity: "Identidade local.".into(),
            user_profile: String::new(),
            rules: String::new(),
            persona: "Identidade local.".into(),
            system_prompt_override: None,
            post_history_instructions: None,
            mes_example: None,
            tags: vec![],
            interest_filter: None,
            avatar: None,
            first_message: None,
            is_primary_companion: false,
            enabled: true,
            color: "#00B894".into(),
        });
        save_personas_in(&dirs.personas_dir, &personas).unwrap();

        let mut store = PersonaSyncStore::load_at(dirs.sync_dir.clone(), dirs.personas_dir.clone());
        let mut v11 = SyncV11Store::load_at(dirs.sync_dir.clone());
        store.ensure_room("room-test-5").unwrap();
        set_peer_initial_sync_done(&mut v11, true);

        // Alterar `enabled` de persona local_only não enfileira nada.
        let local_enq = store
            .set_enabled_and_enqueue(&mut v11, "dev-pc-01", "6", false, 1_798_000_000_000)
            .unwrap();
        assert!(local_enq.is_none());
        assert!(v11.outbox().is_empty());

        // Celular envia uma persona nova com o mesmo ID "6".
        let renamed_pairs: Arc<Mutex<Vec<(String, String)>>> = Arc::new(Mutex::new(Vec::new()));
        let pairs_cb = renamed_pairs.clone();
        let cb: CollisionRenameCallback = Arc::new(move |old_id, new_id| {
            pairs_cb
                .lock()
                .unwrap()
                .push((old_id.to_string(), new_id.to_string()));
        });

        let phone_env = phone_persona_env(
            "mut-p-col-6",
            "6",
            "Celular Seis",
            "Persona vinda do celular.",
            true,
            false,
            1,
            "2026-12-25T10:00:00Z",
        );
        let (applied, rename) = store
            .apply_remote_envelope_with_rename(&phone_env, 1_798_000_010_000, Some(&cb))
            .unwrap();
        assert!(applied);
        let rename = rename.expect("deve renomear persona local em colisão");
        assert_eq!(rename.old_id, "6");
        assert!(rename.new_id.starts_with("pc-"));

        let cb_calls = renamed_pairs.lock().unwrap();
        assert_eq!(cb_calls.len(), 1);
        assert_eq!(cb_calls[0].0, "6");
        assert_eq!(cb_calls[0].1, rename.new_id);

        let after = load_personas_in(&dirs.personas_dir);
        let phone_six = after.iter().find(|p| p.id == "6").unwrap();
        assert_eq!(phone_six.name, "Celular Seis");
        assert!(store.is_synced_from_phone("6"));
        assert!(!store.is_local_only("6"));

        let local_renamed = after.iter().find(|p| p.id == rename.new_id).unwrap();
        assert_eq!(local_renamed.name, "Local Seis");
        assert!(store.is_local_only(&rename.new_id));
        assert!(!store.is_synced_from_phone(&rename.new_id));
    }

    #[test]
    fn winning_remote_update_evicts_outbox_while_losing_update_preserves_it() {
        use super::super::store::TaskStore;
        use super::super::sync::SyncStore;
        use super::super::sync_v11::{
            replay_quarantine_for_handlers, SyncHandlerRegistry, SyncV11Config,
        };

        let dirs = TestDirs::new("evict-outbox-update");
        let _ = load_personas_in(&dirs.personas_dir);
        let persona_store = Arc::new(Mutex::new(PersonaSyncStore::load_at(
            dirs.sync_dir.clone(),
            dirs.personas_dir.clone(),
        )));
        persona_store
            .lock()
            .unwrap()
            .ensure_room("room-test-evict-update")
            .unwrap();

        let mut task_store = TaskStore::load_at(dirs.sync_dir.clone());
        let mut sync_store = SyncStore::load_at(dirs.sync_dir.clone());
        let mut v11 = SyncV11Store::load_at(dirs.sync_dir.clone());
        let mut registry = SyncHandlerRegistry::new();
        registry.register(PersonaSyncHandler::new(persona_store.clone()));
        let config = SyncV11Config::default().with_enabled_type("persona");

        assert!(registry
            .get("persona")
            .expect("handler de persona registrado")
            .evicts_outbox_on_apply());

        // Primeiro encontro com `socio_tecnico` em t=10:00Z, enabled=true, versão 1.
        persona_store
            .lock()
            .unwrap()
            .apply_remote_envelope(
                &phone_persona_env(
                    "mut-p-evict-init",
                    "socio_tecnico",
                    "Sócio técnico",
                    "Voz base.",
                    true,
                    true,
                    1,
                    "2026-12-25T10:00:00Z",
                ),
                1_798_000_000_000,
            )
            .unwrap();

        // Após `initial_sync_done: true`, toggle local entra na outbox v1.1.
        set_peer_initial_sync_done(&mut v11, true);
        let pc_ts_ms = rfc3339_ms(Some("2026-12-25T10:10:00Z")).unwrap();
        let queued = persona_store
            .lock()
            .unwrap()
            .set_enabled_and_enqueue(&mut v11, "dev-pc-01", "socio_tecnico", false, pc_ts_ms)
            .unwrap()
            .expect("toggle local deve enfileirar envelope na outbox");
        assert_eq!(v11.outbox().len(), 1);
        assert_eq!(v11.outbox()[0].envelope.mutation_id, queued.mutation_id);

        // Envelope remoto perdedor (mesma versão do celular e timestamp mais antigo) retorna
        // `applied == false` e mantém a entrada local pendente na outbox.
        let losing_env = phone_persona_env(
            "mut-p-evict-stale",
            "socio_tecnico",
            "Sócio técnico",
            "Voz base.",
            true,
            true,
            1,
            "2026-12-25T10:05:00Z",
        );
        sync_store.push_quarantine_without_applied(
            1,
            Some(&losing_env.mutation_id),
            serde_json::to_value(&losing_env).unwrap(),
            pc_ts_ms + 1_000,
        );
        let losing_outcome = replay_quarantine_for_handlers(
            &mut task_store,
            &mut sync_store,
            &mut v11,
            &config,
            &registry,
            pc_ts_ms + 1_000,
        )
        .unwrap();
        assert!(losing_outcome.applied_entities.is_empty());
        assert_eq!(v11.outbox().len(), 1);
        assert_eq!(v11.outbox()[0].envelope.mutation_id, queued.mutation_id);
        assert_eq!(v11.outbox()[0].envelope.entity_id, "socio_tecnico");

        // Envelope remoto vencedor (versão 2, timestamp mais recente) retorna `applied == true`
        // em `apply_v11_handler_envelope` e remove a entrada local suplantada da outbox.
        let winning_env = phone_persona_env(
            "mut-p-evict-win",
            "socio_tecnico",
            "Sócio técnico (celular)",
            "Voz atualizada no celular.",
            true,
            true,
            2,
            "2026-12-25T10:15:00Z",
        );
        sync_store.push_quarantine_without_applied(
            2,
            Some(&winning_env.mutation_id),
            serde_json::to_value(&winning_env).unwrap(),
            pc_ts_ms + 2_000,
        );
        let winning_outcome = replay_quarantine_for_handlers(
            &mut task_store,
            &mut sync_store,
            &mut v11,
            &config,
            &registry,
            pc_ts_ms + 2_000,
        )
        .unwrap();
        assert_eq!(
            winning_outcome.applied_entities,
            vec![("persona".to_string(), "socio_tecnico".to_string())]
        );
        assert!(v11.outbox().is_empty());

        let after = load_personas_in(&dirs.personas_dir);
        let socio = after.iter().find(|p| p.id == "socio_tecnico").unwrap();
        assert!(socio.enabled);
        assert_eq!(socio.name, "Sócio técnico (celular)");
    }

    #[test]
    fn winning_remote_tombstone_evicts_outbox_through_notifying_handler() {
        use super::super::store::TaskStore;
        use super::super::sync::SyncStore;
        use super::super::sync_v11::replay_quarantine_for_handlers;
        use super::super::SyncV11Bundle;

        let dirs = TestDirs::new("evict-outbox-tombstone");
        let notes_dir = dirs.root.join("Notes");
        fs::create_dir_all(&notes_dir).unwrap();
        let _ = load_personas_in(&dirs.personas_dir);

        let bundle = SyncV11Bundle::load_at(
            dirs.sync_dir.clone(),
            dirs.sync_dir.clone(),
            dirs.personas_dir.clone(),
            notes_dir,
        );
        bundle
            .persona_store
            .lock()
            .unwrap()
            .ensure_room("room-test-evict-tombstone")
            .unwrap();

        // Em produção, `NotifyingHandler` envolve `PersonaSyncHandler` e deve repassar `true`.
        assert!(bundle
            .registry
            .get("persona")
            .expect("persona handler registrado no bundle")
            .evicts_outbox_on_apply());

        let mut task_store = TaskStore::load_at(dirs.sync_dir.clone());
        let mut sync_store = SyncStore::load_at(dirs.sync_dir.clone());
        let mut v11 = SyncV11Store::load_at(dirs.sync_dir.clone());

        bundle
            .persona_store
            .lock()
            .unwrap()
            .apply_remote_envelope(
                &phone_persona_env(
                    "mut-p-tomb-init",
                    "revisor_chato",
                    "Revisor Chato",
                    "Revisa tudo.",
                    true,
                    false,
                    1,
                    "2026-12-25T10:00:00Z",
                ),
                1_798_000_000_000,
            )
            .unwrap();

        set_peer_initial_sync_done(&mut v11, true);
        let pc_ts_ms = rfc3339_ms(Some("2026-12-25T10:10:00Z")).unwrap();
        bundle
            .persona_store
            .lock()
            .unwrap()
            .set_enabled_and_enqueue(&mut v11, "dev-pc-01", "revisor_chato", false, pc_ts_ms)
            .unwrap()
            .expect("toggle local deve enfileirar envelope na outbox");
        assert_eq!(v11.outbox().len(), 1);

        // Tombstone remoto vencedor aplicado via `NotifyingHandler` + `apply_v11_handler_envelope`
        // deve remover o toggle local obsoleto da outbox.
        let tombstone_env =
            phone_tombstone_env("mut-p-tomb-win", "revisor_chato", 2, "2026-12-25T10:15:00Z");
        sync_store.push_quarantine_without_applied(
            1,
            Some(&tombstone_env.mutation_id),
            serde_json::to_value(&tombstone_env).unwrap(),
            pc_ts_ms + 2_000,
        );
        let outcome = replay_quarantine_for_handlers(
            &mut task_store,
            &mut sync_store,
            &mut v11,
            &bundle.config,
            &bundle.registry,
            pc_ts_ms + 2_000,
        )
        .unwrap();
        assert_eq!(
            outcome.applied_entities,
            vec![("persona".to_string(), "revisor_chato".to_string())]
        );
        assert!(v11.outbox().is_empty());
        assert!(bundle
            .persona_store
            .lock()
            .unwrap()
            .is_deleted("revisor_chato"));
    }
}
