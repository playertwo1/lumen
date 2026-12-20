//! Central de Componentes de Voz e Automação (AV7.1–AV7.8).
//!
//! Módulo isolado responsável por:
//! - Catálogo assinado e canal de atualização independente do `update.rs` oficial (`catalog`).
//! - Avaliação local de compatibilidade sem transmissão de inventário (`compat`).
//! - Instalação controlada, validação de ZIP/SHA-256, consentimento, rollback e remoção (`install`).
//! - Diagnóstico isolado sem execução externa ou captura real (`diagnostic`).

pub mod catalog;
pub mod compat;
pub mod diagnostic;
pub mod install;

pub use catalog::{
    validate_catalog, CatalogError, CatalogIndex, CatalogStore, ChannelCacheReason,
    ChannelCheckPlan, ComponentKind, ComponentManifest, ReleaseChannelState,
    CATALOG_CHECK_INTERVAL_MS,
};
pub use compat::{
    check_catalog_compatibility, check_compatibility, check_compatibility_with_requirements,
    CompatIssue, CompatIssueKind, CompatReport, ComponentRequirements, FeatureCompat,
    FeatureCompatStatus, MachineSnapshot, OptionalFeatureSpec,
};
pub use diagnostic::{
    redact_reason_text, run_mock_diagnostic, CapabilityCheckResult, CapabilityStatus,
    IsolatedDiagnosticReport, MockDiagnosticRequest, MockDiagnosticScenario,
};
pub use install::{
    plan_rollback, remove_component, requires_explicit_download_click,
    requires_explicit_install_click, validate_zip_bytes, validate_zip_entry_path,
    validate_zip_entry_safety, verify_package_digest, verify_package_file, InstallError,
    InstallSession, InstallStage, InstalledVersionRecord, InstallerStatus, ManagedComponentState,
    RemovalOutcome, RollbackAction, RollbackPlan, RollbackRecord, NATIVE_EXECUTOR_ID,
};
