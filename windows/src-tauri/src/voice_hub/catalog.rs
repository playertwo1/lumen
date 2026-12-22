//! Catálogo isolado de componentes de voz e automação (AV7.1, AV7.2, AV7.4).
//!
//! Este módulo é estritamente independente do atualizador oficial do Lumen (`update.rs`,
//! que acompanha releases `windows-vX.Y.Z` a cada 6 horas). Aqui são gerenciados apenas
//! manifestos do catálogo do Hub (dados, modelos e executáveis homologados), sem chaves de
//! assinatura inventadas e com bloqueio total de rede quando o canal estiver desligado.

use std::collections::HashSet;
use std::fmt;

use serde::{Deserialize, Serialize};

/// Intervalo padrão de consulta do catálogo do Hub (24 horas, independente das 6h do `update.rs`).
pub const CATALOG_CHECK_INTERVAL_MS: i64 = 24 * 60 * 60 * 1000;
/// Limite máximo de recuo exponencial em caso de falha consecutiva (24 horas).
const MAX_BACKOFF_MS: i64 = 24 * 60 * 60 * 1000;
/// Base inicial do recuo exponencial (5 minutos).
const BASE_BACKOFF_MS: i64 = 5 * 60 * 1000;

/// Categoria do componente no Hub (AV7.4: separar dados, modelos e executáveis).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ComponentKind {
    Data,
    Model,
    Executable,
}

/// Manifesto de um componente publicado no catálogo assinado do Hub.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ComponentManifest {
    pub id: String,
    pub kind: ComponentKind,
    pub version: String,
    pub arch: String,
    pub size_bytes: u64,
    pub origin_url: String,
    pub license: String,
    pub sha256: String,
    pub min_lumen_version: String,
    pub revoked: bool,
    pub signature_present: bool,
    pub publisher_signed: bool,
}

/// Índice de catálogo retornado pelo canal de componentes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CatalogIndex {
    pub catalog_version: u32,
    pub published_at_ms: i64,
    pub components: Vec<ComponentManifest>,
}

impl CatalogIndex {
    /// Filtra os componentes do catálogo por categoria (`Data`, `Model` ou `Executable`).
    pub fn components_by_kind(&self, kind: ComponentKind) -> Vec<&ComponentManifest> {
        self.components.iter().filter(|c| c.kind == kind).collect()
    }

    /// Busca um componente pelo identificador único.
    pub fn get(&self, id: &str) -> Option<&ComponentManifest> {
        self.components.iter().find(|c| c.id == id)
    }
}

/// Erros determinísticos de validação de catálogo (AV7.4).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CatalogError {
    DuplicateId {
        id: String,
    },
    RevokedManifest {
        id: String,
    },
    IncompatibleLumenVersion {
        id: String,
        min_version: String,
        current_version: String,
    },
    InvalidVersion {
        field: &'static str,
        value: String,
    },
    MissingCatalogSignature {
        id: String,
    },
    InvalidDigest {
        id: String,
    },
    InvalidOrigin {
        id: String,
    },
    EmptyField {
        id: String,
        field: &'static str,
    },
    ZeroSize {
        id: String,
    },
}

impl fmt::Display for CatalogError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::DuplicateId { id } => write!(f, "ID duplicado no catálogo: {id}"),
            Self::RevokedManifest { id } => write!(f, "Manifesto revogado recusado: {id}"),
            Self::IncompatibleLumenVersion {
                id,
                min_version,
                current_version,
            } => write!(
                f,
                "Componente {id} exige Lumen {min_version}, mas a versão atual é {current_version}"
            ),
            Self::InvalidVersion { field, value } => {
                write!(f, "Versão inválida em {field}: {value}")
            }
            Self::MissingCatalogSignature { id } => {
                write!(f, "Assinatura do catálogo ausente para o componente: {id}")
            }
            Self::InvalidDigest { id } => {
                write!(f, "SHA-256 inválido no manifesto do componente: {id}")
            }
            Self::InvalidOrigin { id } => {
                write!(f, "Origem não segura (exige HTTPS) para o componente: {id}")
            }
            Self::EmptyField { id, field } => {
                write!(f, "Campo obrigatório vazio ({field}) no componente: {id}")
            }
            Self::ZeroSize { id } => {
                write!(f, "Tamanho inválido (0 bytes) no componente: {id}")
            }
        }
    }
}

impl std::error::Error for CatalogError {}

fn parse_numeric_version(raw: &str) -> Option<Vec<u64>> {
    let trimmed = raw.trim().strip_prefix('v').unwrap_or(raw.trim());
    if trimmed.is_empty() {
        return None;
    }
    let parts: Vec<&str> = trimmed.split('.').collect();
    if !(2..=4).contains(&parts.len()) {
        return None;
    }
    let mut nums = Vec::with_capacity(parts.len());
    for part in parts {
        if part.is_empty() || part.len() > 9 || !part.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        nums.push(part.parse::<u64>().ok()?);
    }
    Some(nums)
}

fn version_at_least(current: &[u64], minimum: &[u64]) -> bool {
    let len = current.len().max(minimum.len());
    for idx in 0..len {
        let cur = current.get(idx).copied().unwrap_or(0);
        let min = minimum.get(idx).copied().unwrap_or(0);
        if cur != min {
            return cur > min;
        }
    }
    true
}

fn is_valid_sha256_hex(digest: &str) -> bool {
    let trimmed = digest.trim();
    trimmed.len() == 64 && trimmed.bytes().all(|b| b.is_ascii_hexdigit())
}

/// Valida um `CatalogIndex` completo contra a versão atual do Lumen.
///
/// Recusa ID duplicado, manifesto revogado, manifesto sem assinatura de catálogo,
/// origem não HTTPS, hash inválido e versão mínima incompatível.
pub fn validate_catalog(
    index: &CatalogIndex,
    current_lumen_version: &str,
) -> Result<(), CatalogError> {
    let current_parsed = parse_numeric_version(current_lumen_version).ok_or_else(|| {
        CatalogError::InvalidVersion {
            field: "current_lumen_version",
            value: current_lumen_version.to_string(),
        }
    })?;

    let mut seen_ids = HashSet::with_capacity(index.components.len());

    for component in &index.components {
        let id = component.id.trim();
        if id.is_empty() || id.chars().any(char::is_whitespace) {
            return Err(CatalogError::EmptyField {
                id: component.id.clone(),
                field: "id",
            });
        }
        if !seen_ids.insert(id) {
            return Err(CatalogError::DuplicateId { id: id.to_string() });
        }
        if component.revoked {
            return Err(CatalogError::RevokedManifest { id: id.to_string() });
        }
        if !component.signature_present {
            return Err(CatalogError::MissingCatalogSignature { id: id.to_string() });
        }
        if component.version.trim().is_empty()
            || parse_numeric_version(&component.version).is_none()
        {
            return Err(CatalogError::InvalidVersion {
                field: "version",
                value: component.version.clone(),
            });
        }
        if component.arch.trim().is_empty() {
            return Err(CatalogError::EmptyField {
                id: id.to_string(),
                field: "arch",
            });
        }
        if component.license.trim().is_empty() {
            return Err(CatalogError::EmptyField {
                id: id.to_string(),
                field: "license",
            });
        }
        if component.size_bytes == 0 {
            return Err(CatalogError::ZeroSize { id: id.to_string() });
        }
        if !component.origin_url.trim().starts_with("https://") {
            return Err(CatalogError::InvalidOrigin { id: id.to_string() });
        }
        if !is_valid_sha256_hex(&component.sha256) {
            return Err(CatalogError::InvalidDigest { id: id.to_string() });
        }

        let min_parsed = parse_numeric_version(&component.min_lumen_version).ok_or_else(|| {
            CatalogError::InvalidVersion {
                field: "min_lumen_version",
                value: component.min_lumen_version.clone(),
            }
        })?;
        if !version_at_least(&current_parsed, &min_parsed) {
            return Err(CatalogError::IncompatibleLumenVersion {
                id: id.to_string(),
                min_version: component.min_lumen_version.clone(),
                current_version: current_lumen_version.to_string(),
            });
        }
    }

    Ok(())
}

/// Motivo pelo qual o canal optou por manter apenas o cache local identificado.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChannelCacheReason {
    ChannelDisabled,
    Snoozed,
    BackoffActive,
    CacheFresh,
}

/// Plano de consulta retornado por `ReleaseChannelState::plan_check`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ChannelCheckPlan {
    /// Zero requisições externas: apenas leitura do cache identificado.
    UseCachedOnly {
        reason: ChannelCacheReason,
        requests_to_send: u8,
    },
    /// Canal habilitado e pronto para consulta condicional com ETag.
    Fetch { if_none_match: Option<String> },
}

/// Estado do canal de atualizações do catálogo de componentes (AV7.2, AV7.7).
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct ReleaseChannelState {
    pub enabled: bool,
    pub etag: Option<String>,
    pub last_check_ms: Option<i64>,
    pub snoozed_until_ms: Option<i64>,
    pub skipped_versions: Vec<String>,
    #[serde(default)]
    pub backoff_until_ms: Option<i64>,
    #[serde(default)]
    pub consecutive_failures: u32,
}

impl ReleaseChannelState {
    /// Cria um estado de canal desligado por padrão (zero requisições até clique explícito).
    pub fn new_disabled() -> Self {
        Self::default()
    }

    /// Ativa o canal após explicação de fonte, frequência e espaço.
    pub fn enable(&mut self) {
        self.enabled = true;
    }

    /// Desativa consultas remotas mantendo apenas o cache identificado.
    pub fn disable(&mut self) {
        self.enabled = false;
        self.backoff_until_ms = None;
        self.consecutive_failures = 0;
    }

    /// Decide se uma consulta de catálogo pode emitir requisição HTTP ou deve usar só o cache.
    ///
    /// Quando `enabled == false`, retorna sempre `UseCachedOnly` com `requests_to_send = 0`,
    /// inclusive em tentativa manual, garantindo zero requisições externas.
    pub fn plan_check(&self, now_ms: i64, manual_trigger: bool) -> ChannelCheckPlan {
        if !self.enabled {
            return ChannelCheckPlan::UseCachedOnly {
                reason: ChannelCacheReason::ChannelDisabled,
                requests_to_send: 0,
            };
        }

        if !manual_trigger {
            if let Some(until) = self.snoozed_until_ms {
                if now_ms < until {
                    return ChannelCheckPlan::UseCachedOnly {
                        reason: ChannelCacheReason::Snoozed,
                        requests_to_send: 0,
                    };
                }
            }
            if let Some(until) = self.backoff_until_ms {
                if now_ms < until {
                    return ChannelCheckPlan::UseCachedOnly {
                        reason: ChannelCacheReason::BackoffActive,
                        requests_to_send: 0,
                    };
                }
            }
            if let Some(last) = self.last_check_ms {
                if now_ms.saturating_sub(last) < CATALOG_CHECK_INTERVAL_MS {
                    return ChannelCheckPlan::UseCachedOnly {
                        reason: ChannelCacheReason::CacheFresh,
                        requests_to_send: 0,
                    };
                }
            }
        }

        ChannelCheckPlan::Fetch {
            if_none_match: self.etag.clone(),
        }
    }

    /// Registra resposta 200 com novo ETag.
    pub fn record_success(&mut self, now_ms: i64, new_etag: Option<String>) {
        self.last_check_ms = Some(now_ms);
        if new_etag.is_some() {
            self.etag = new_etag;
        }
        self.consecutive_failures = 0;
        self.backoff_until_ms = None;
    }

    /// Registra resposta 304 Not Modified preservando ETag existente.
    pub fn record_not_modified(&mut self, now_ms: i64) {
        self.last_check_ms = Some(now_ms);
        self.consecutive_failures = 0;
        self.backoff_until_ms = None;
    }

    /// Registra falha de rede/catálogo e aplica recuo exponencial limitado a 24h.
    pub fn record_failure(&mut self, now_ms: i64) {
        let shift = self.consecutive_failures.min(6);
        let delay = BASE_BACKOFF_MS
            .saturating_mul(1_i64 << shift)
            .min(MAX_BACKOFF_MS);
        self.consecutive_failures = self.consecutive_failures.saturating_add(1);
        self.backoff_until_ms = Some(now_ms.saturating_add(delay));
    }

    /// Adia notificações/consultas automáticas até `now_ms + duration_ms`.
    pub fn snooze(&mut self, now_ms: i64, duration_ms: i64) {
        self.snoozed_until_ms = Some(now_ms.saturating_add(duration_ms.max(0)));
    }

    /// Marca uma versão específica como ignorada sem desligar o canal.
    pub fn skip_version(&mut self, component_id: &str, version: &str) {
        let scoped = format!("{component_id}@{version}");
        if !self.skipped_versions.iter().any(|v| v == &scoped) {
            self.skipped_versions.push(scoped);
        }
    }

    /// Verifica se a versão foi marcada como ignorada (aceita `"id@versão"` ou `"versão"`).
    pub fn is_version_skipped(&self, component_id: &str, version: &str) -> bool {
        let scoped = format!("{component_id}@{version}");
        self.skipped_versions
            .iter()
            .any(|v| v == &scoped || v == version)
    }
}

/// Estado persistente do catálogo no Hub, preservando o último índice válido em falhas.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct CatalogStore {
    pub active_index: Option<CatalogIndex>,
    pub channel: ReleaseChannelState,
}

impl CatalogStore {
    pub fn new() -> Self {
        Self::default()
    }

    /// Tenta aplicar um novo índice candidato após validação estrita.
    /// Se falhar, mantém integralmente o `active_index` anterior válido.
    pub fn try_apply_index(
        &mut self,
        candidate: CatalogIndex,
        current_lumen_version: &str,
    ) -> Result<(), CatalogError> {
        validate_catalog(&candidate, current_lumen_version)?;
        self.active_index = Some(candidate);
        Ok(())
    }

    pub fn active_index(&self) -> Option<&CatalogIndex> {
        self.active_index.as_ref()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn valid_sha() -> String {
        "a".repeat(64)
    }

    fn sample_manifest(id: &str, kind: ComponentKind) -> ComponentManifest {
        ComponentManifest {
            id: id.to_string(),
            kind,
            version: "1.2.0".to_string(),
            arch: "windows-x86_64".to_string(),
            size_bytes: 12_000_000,
            origin_url: "https://downloads.lumen.exemplo/componentes/pacote.zip".to_string(),
            license: "MIT".to_string(),
            sha256: valid_sha(),
            min_lumen_version: "0.9.0".to_string(),
            revoked: false,
            signature_present: true,
            publisher_signed: false,
        }
    }

    fn sample_valid_index() -> CatalogIndex {
        CatalogIndex {
            catalog_version: 1,
            published_at_ms: 1_700_000_000_000,
            components: vec![
                sample_manifest("arara-ptbr-data", ComponentKind::Data),
                sample_manifest("whisper-small-pt", ComponentKind::Model),
                sample_manifest("deskdive-win", ComponentKind::Executable),
            ],
        }
    }

    #[test]
    fn separates_data_model_and_executable_kinds() {
        let index = sample_valid_index();
        assert_eq!(index.components_by_kind(ComponentKind::Data).len(), 1);
        assert_eq!(index.components_by_kind(ComponentKind::Model).len(), 1);
        assert_eq!(index.components_by_kind(ComponentKind::Executable).len(), 1);
    }

    #[test]
    fn rejects_duplicate_id_and_preserves_previous_valid_index() {
        let mut store = CatalogStore::new();
        let valid = sample_valid_index();
        store.try_apply_index(valid.clone(), "0.9.0").unwrap();

        let mut dup = valid.clone();
        dup.catalog_version = 2;
        dup.components
            .push(sample_manifest("whisper-small-pt", ComponentKind::Model));

        let err = store.try_apply_index(dup, "0.9.0").unwrap_err();
        assert_eq!(
            err,
            CatalogError::DuplicateId {
                id: "whisper-small-pt".to_string()
            }
        );
        assert_eq!(store.active_index(), Some(&valid));
    }

    #[test]
    fn rejects_revoked_manifest_and_preserves_previous_valid_index() {
        let mut store = CatalogStore::new();
        let valid = sample_valid_index();
        store.try_apply_index(valid.clone(), "0.9.0").unwrap();

        let mut revoked = valid.clone();
        revoked.catalog_version = 3;
        revoked.components[2].revoked = true;

        let err = store.try_apply_index(revoked, "0.9.0").unwrap_err();
        assert_eq!(
            err,
            CatalogError::RevokedManifest {
                id: "deskdive-win".to_string()
            }
        );
        assert_eq!(store.active_index(), Some(&valid));
    }

    #[test]
    fn rejects_incompatible_min_lumen_version_and_preserves_valid_index() {
        let mut store = CatalogStore::new();
        let valid = sample_valid_index();
        store.try_apply_index(valid.clone(), "0.9.0").unwrap();

        let mut future = valid.clone();
        future.catalog_version = 4;
        future.components[0].min_lumen_version = "0.10.0".to_string();

        let err = store.try_apply_index(future, "0.9.5").unwrap_err();
        assert_eq!(
            err,
            CatalogError::IncompatibleLumenVersion {
                id: "arara-ptbr-data".to_string(),
                min_version: "0.10.0".to_string(),
                current_version: "0.9.5".to_string(),
            }
        );
        assert_eq!(store.active_index(), Some(&valid));
    }

    #[test]
    fn rejects_unsigned_catalog_manifest() {
        let mut idx = sample_valid_index();
        idx.components[1].signature_present = false;
        let err = validate_catalog(&idx, "0.9.0").unwrap_err();
        assert_eq!(
            err,
            CatalogError::MissingCatalogSignature {
                id: "whisper-small-pt".to_string()
            }
        );
    }

    #[test]
    fn disabled_channel_makes_zero_requests_even_on_manual_trigger() {
        let channel = ReleaseChannelState::new_disabled();
        assert_eq!(
            channel.plan_check(1_700_000_000_000, false),
            ChannelCheckPlan::UseCachedOnly {
                reason: ChannelCacheReason::ChannelDisabled,
                requests_to_send: 0,
            }
        );
        assert_eq!(
            channel.plan_check(1_700_000_000_000, true),
            ChannelCheckPlan::UseCachedOnly {
                reason: ChannelCacheReason::ChannelDisabled,
                requests_to_send: 0,
            }
        );
    }

    #[test]
    fn enabled_channel_uses_etag_respects_24h_snooze_backoff_and_skip() {
        let mut channel = ReleaseChannelState::new_disabled();
        channel.enable();
        let t0 = 1_700_000_000_000;

        assert_eq!(
            channel.plan_check(t0, false),
            ChannelCheckPlan::Fetch {
                if_none_match: None
            }
        );

        channel.record_success(t0, Some("\"etag-v1\"".to_string()));
        assert_eq!(
            channel.plan_check(t0 + 1_000, false),
            ChannelCheckPlan::UseCachedOnly {
                reason: ChannelCacheReason::CacheFresh,
                requests_to_send: 0,
            }
        );
        // Botão manual permite checar com ETag antes de completar 24h.
        assert_eq!(
            channel.plan_check(t0 + 1_000, true),
            ChannelCheckPlan::Fetch {
                if_none_match: Some("\"etag-v1\"".to_string())
            }
        );

        // Após 24h, volta a consultar automaticamente com ETag.
        assert_eq!(
            channel.plan_check(t0 + CATALOG_CHECK_INTERVAL_MS, false),
            ChannelCheckPlan::Fetch {
                if_none_match: Some("\"etag-v1\"".to_string())
            }
        );

        // Adiar e pular versão funcionam separadamente sem desligar o canal.
        channel.snooze(t0 + CATALOG_CHECK_INTERVAL_MS, 3_600_000);
        assert_eq!(
            channel.plan_check(t0 + CATALOG_CHECK_INTERVAL_MS + 1_000, false),
            ChannelCheckPlan::UseCachedOnly {
                reason: ChannelCacheReason::Snoozed,
                requests_to_send: 0,
            }
        );

        channel.skip_version("deskdive-win", "0.4.1");
        assert!(channel.is_version_skipped("deskdive-win", "0.4.1"));
        assert!(!channel.is_version_skipped("deskdive-win", "0.4.2"));
    }
}
