//! Speech model catalog and integrity helpers (AV1.1–AV1.3).
//!
//! Keeps explicit identity, format, origin, license, attribution and local
//! availability for every voice model, preserving the pre-existing Whisper
//! Large v3 Turbo ONNX int8 installation without ever relabeling it as GGML
//! or downloading anything automatically.

// Foundation types and pure helpers wired into UI/runtime in AV4/AV5.
#![allow(dead_code)]

use std::collections::HashSet;
use std::fmt;

use serde::{Deserialize, Serialize};

/// Canonical ID of the default model offered to new installations (AV1.2).
pub const DEFAULT_NEW_MODEL_ID: &str = "whisper-large-v3-turbo-ggml";

/// Canonical ID of the preserved legacy Whisper ONNX int8 installation (AV1.3).
pub const LEGACY_ONNX_MODEL_ID: &str = "whisper-large-v3-turbo-onnx";

/// Canonical ID of the optional fast Parakeet model (AV2.2).
pub const PARAKEET_MODEL_ID: &str = "parakeet-tdt-0.6b-v3-int8";

/// Binary format of a model's weights on disk.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ModelFormat {
    OnnxInt8,
    Ggml,
    SherpaOnnxInt8,
}

/// User-facing speed/quality tier for voice models.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ModelTier {
    Light,
    Balanced,
    Precise,
    Fast,
}

/// Local disk/validation state of a catalog model.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ModelStatus {
    NotInstalled,
    Installed,
    Partial,
    Corrupted,
    Incompatible,
}

/// Metadata and provenance of one speech recognition model.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelEntry {
    pub id: String,
    pub display_name: String,
    pub tier: ModelTier,
    pub format: ModelFormat,
    pub engine: String,
    pub revision: String,
    pub size_bytes: u64,
    pub min_free_bytes: u64,
    pub language: String,
    pub origin_url: String,
    pub license: String,
    pub attribution: String,
    pub sha256_expected: Option<String>,
    pub requires_vulkan_support: bool,
    pub installed_preserved_legacy: bool,
}

impl ModelEntry {
    /// Whether this model's runtime can use Vulkan acceleration when probed and requested.
    pub fn supports_vulkan(&self) -> bool {
        self.requires_vulkan_support && self.format == ModelFormat::Ggml
    }
}

/// Pair of a catalog entry and its observed local status.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogEntryState {
    pub entry: ModelEntry,
    pub status: ModelStatus,
}

/// Error returned when available disk space is below the model requirement.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskSpaceError {
    pub free_bytes: u64,
    pub required_bytes: u64,
    pub missing_bytes: u64,
}

impl fmt::Display for DiskSpaceError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "espaço em disco insuficiente: livre {} B, necessário {} B (faltam {} B)",
            self.free_bytes, self.required_bytes, self.missing_bytes
        )
    }
}

impl std::error::Error for DiskSpaceError {}

/// Canonical catalog of Whisper (GGML + preserved ONNX int8) and optional Parakeet models.
///
/// Unverified single-file revisions deliberately keep `sha256_expected: None`
/// rather than inventing placeholder digests. The legacy ONNX int8 entry's
/// per-file SHA-256 hashes live in `super::WHISPER`.
pub fn canonical_catalog() -> Vec<ModelEntry> {
    let legacy_onnx_bytes = super::WHISPER.total_size();
    vec![
        ModelEntry {
            id: "whisper-base-ggml".into(),
            display_name: "Leve (Whisper base)".into(),
            tier: ModelTier::Light,
            format: ModelFormat::Ggml,
            engine: "whisper.cpp".into(),
            revision: "unpinned".into(),
            size_bytes: 148_000_000,
            min_free_bytes: 212_000_000,
            language: "multilingual".into(),
            origin_url: "https://huggingface.co/ggerganov/whisper.cpp".into(),
            license: "Apache-2.0 / MIT".into(),
            attribution: "OpenAI / whisper.cpp".into(),
            sha256_expected: None,
            requires_vulkan_support: true,
            installed_preserved_legacy: false,
        },
        ModelEntry {
            id: "whisper-small-ggml".into(),
            display_name: "Equilibrado (Whisper small)".into(),
            tier: ModelTier::Balanced,
            format: ModelFormat::Ggml,
            engine: "whisper.cpp".into(),
            revision: "unpinned".into(),
            size_bytes: 488_000_000,
            min_free_bytes: 616_000_000,
            language: "multilingual".into(),
            origin_url: "https://huggingface.co/ggerganov/whisper.cpp".into(),
            license: "Apache-2.0 / MIT".into(),
            attribution: "OpenAI / whisper.cpp".into(),
            sha256_expected: None,
            requires_vulkan_support: true,
            installed_preserved_legacy: false,
        },
        ModelEntry {
            id: DEFAULT_NEW_MODEL_ID.into(),
            display_name: "Preciso (Whisper large-v3-turbo)".into(),
            tier: ModelTier::Precise,
            format: ModelFormat::Ggml,
            engine: "whisper.cpp".into(),
            revision: "unpinned".into(),
            size_bytes: 874_000_000,
            min_free_bytes: 1_002_000_000,
            language: "multilingual".into(),
            origin_url: "https://huggingface.co/ggerganov/whisper.cpp".into(),
            license: "Apache-2.0 / MIT".into(),
            attribution: "OpenAI / whisper.cpp".into(),
            sha256_expected: None,
            requires_vulkan_support: true,
            installed_preserved_legacy: false,
        },
        ModelEntry {
            id: LEGACY_ONNX_MODEL_ID.into(),
            display_name: "Whisper large-v3-turbo (ONNX int8 instalado)".into(),
            tier: ModelTier::Precise,
            format: ModelFormat::OnnxInt8,
            engine: "sherpa-onnx".into(),
            revision: "2ca6ff69fc878651b770880507669577ac41c2ff".into(),
            size_bytes: legacy_onnx_bytes,
            min_free_bytes: legacy_onnx_bytes + 128_000_000,
            language: "multilingual".into(),
            origin_url: "https://huggingface.co/csukuangfj/sherpa-onnx-whisper-turbo".into(),
            license: "Apache-2.0 / MIT".into(),
            attribution: "OpenAI / sherpa-onnx".into(),
            sha256_expected: None,
            requires_vulkan_support: false,
            installed_preserved_legacy: true,
        },
        ModelEntry {
            id: PARAKEET_MODEL_ID.into(),
            display_name: "Rápido (Parakeet TDT 0.6B v3 int8)".into(),
            tier: ModelTier::Fast,
            format: ModelFormat::SherpaOnnxInt8,
            engine: "sherpa-onnx".into(),
            revision: "unpinned".into(),
            size_bytes: 670_000_000,
            min_free_bytes: 798_000_000,
            language: "multilingual".into(),
            origin_url:
                "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8"
                    .into(),
            license: "CC-BY-4.0".into(),
            attribution: "NVIDIA".into(),
            sha256_expected: None,
            requires_vulkan_support: false,
            installed_preserved_legacy: false,
        },
    ]
}

/// Checks whether `free_bytes` satisfies `required_bytes`.
pub fn check_disk_space(free_bytes: u64, required_bytes: u64) -> Result<(), DiskSpaceError> {
    if free_bytes >= required_bytes {
        Ok(())
    } else {
        Err(DiskSpaceError {
            free_bytes,
            required_bytes,
            missing_bytes: required_bytes - free_bytes,
        })
    }
}

/// Computes lowercase hexadecimal SHA-256 of `bytes`.
pub fn sha256_hex(bytes: &[u8]) -> String {
    let digest = ring::digest::digest(&ring::digest::SHA256, bytes);
    digest.as_ref().iter().map(|b| format!("{b:02x}")).collect()
}

/// Verifies `bytes` against a 64-hex-digit SHA-256 digest (case-insensitive).
pub fn verify_sha256_hex(bytes: &[u8], expected_hex: &str) -> bool {
    let expected = expected_hex.trim();
    if expected.len() != 64 || !expected.bytes().all(|b| b.is_ascii_hexdigit()) {
        return false;
    }
    sha256_hex(bytes).eq_ignore_ascii_case(expected)
}

/// Returns true only when a model is completely installed and usable offline.
pub fn can_use_offline(status: ModelStatus) -> bool {
    status == ModelStatus::Installed
}

fn fallback_rank(entry: &ModelEntry) -> (u8, u8) {
    let legacy_rank = u8::from(!entry.installed_preserved_legacy);
    let tier_rank = match entry.tier {
        ModelTier::Precise => 0,
        ModelTier::Balanced => 1,
        ModelTier::Light => 2,
        ModelTier::Fast => 3,
    };
    (legacy_rank, tier_rank)
}

/// Selects the best intact offline fallback model (preferring a preserved legacy
/// ONNX installation when available, then highest precision installed model).
pub fn select_fallback_model(entries: &[CatalogEntryState]) -> Option<&ModelEntry> {
    entries
        .iter()
        .filter(|item| can_use_offline(item.status))
        .min_by_key(|item| fallback_rank(&item.entry))
        .map(|item| &item.entry)
}

/// Validates that a catalog has non-empty, unique model IDs.
pub fn validate_catalog_no_duplicate_ids(entries: &[ModelEntry]) -> Result<(), String> {
    let mut seen = HashSet::with_capacity(entries.len());
    for entry in entries {
        if entry.id.trim().is_empty() {
            return Err("entrada no catálogo com id vazio".into());
        }
        if !seen.insert(entry.id.as_str()) {
            return Err(format!("id duplicado no catálogo: {}", entry.id));
        }
    }
    Ok(())
}

/// Looks up a model entry by ID.
pub fn find_model<'a>(entries: &'a [ModelEntry], id: &str) -> Option<&'a ModelEntry> {
    entries.iter().find(|entry| entry.id == id)
}

/// Read-only inspection of the pre-existing Whisper ONNX int8 files on disk.
pub fn legacy_onnx_status() -> ModelStatus {
    if super::WHISPER.is_present() {
        return ModelStatus::Installed;
    }
    let dir = super::WHISPER.dir();
    let has_any = std::fs::read_dir(&dir)
        .ok()
        .and_then(|mut it| it.next())
        .is_some();
    if has_any {
        ModelStatus::Partial
    } else {
        ModelStatus::NotInstalled
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn canonical_catalog_has_unique_ids_and_preserves_onnx_vs_ggml_distinction() {
        let catalog = canonical_catalog();
        validate_catalog_no_duplicate_ids(&catalog).expect("catalog IDs must be unique");

        let onnx = find_model(&catalog, LEGACY_ONNX_MODEL_ID).expect("legacy ONNX entry");
        assert_eq!(onnx.format, ModelFormat::OnnxInt8);
        assert!(onnx.installed_preserved_legacy);
        assert!(!onnx.requires_vulkan_support);
        assert!(!onnx.supports_vulkan());
        assert!(!onnx.id.to_ascii_lowercase().contains("ggml"));
        assert!(!onnx.display_name.to_ascii_lowercase().contains("ggml"));
        assert!(!onnx.engine.to_ascii_lowercase().contains("ggml"));
        assert_eq!(onnx.size_bytes, super::super::WHISPER.total_size());

        let turbo_ggml = find_model(&catalog, DEFAULT_NEW_MODEL_ID).expect("default GGML entry");
        assert_eq!(turbo_ggml.format, ModelFormat::Ggml);
        assert_eq!(turbo_ggml.tier, ModelTier::Precise);
        assert!(!turbo_ggml.installed_preserved_legacy);
        assert!(turbo_ggml.requires_vulkan_support);
        assert!(turbo_ggml.supports_vulkan());
        assert!(!turbo_ggml.id.to_ascii_lowercase().contains("onnx"));
        assert!(!turbo_ggml
            .display_name
            .to_ascii_lowercase()
            .contains("onnx"));

        let base = find_model(&catalog, "whisper-base-ggml").expect("base GGML entry");
        assert_eq!(base.tier, ModelTier::Light);
        assert_eq!(base.format, ModelFormat::Ggml);
        assert!(base.size_bytes >= 140_000_000 && base.size_bytes <= 160_000_000);

        let small = find_model(&catalog, "whisper-small-ggml").expect("small GGML entry");
        assert_eq!(small.tier, ModelTier::Balanced);
        assert_eq!(small.format, ModelFormat::Ggml);
    }

    #[test]
    fn canonical_catalog_never_invents_unverified_sha256() {
        for entry in canonical_catalog() {
            assert_eq!(
                entry.sha256_expected, None,
                "model {} must not carry an unverified SHA-256",
                entry.id
            );
            assert!(entry.min_free_bytes >= entry.size_bytes);
        }
    }

    #[test]
    fn parakeet_has_nvidia_cc_by_4_attribution_and_never_promises_vulkan() {
        let catalog = canonical_catalog();
        let parakeet = find_model(&catalog, PARAKEET_MODEL_ID).expect("parakeet entry");
        assert_eq!(parakeet.tier, ModelTier::Fast);
        assert_eq!(parakeet.format, ModelFormat::SherpaOnnxInt8);
        assert_eq!(parakeet.engine, "sherpa-onnx");
        assert_eq!(parakeet.license, "CC-BY-4.0");
        assert!(parakeet.attribution.contains("NVIDIA"));
        assert!(!parakeet.requires_vulkan_support);
        assert!(!parakeet.supports_vulkan());
    }

    #[test]
    fn duplicate_ids_are_rejected() {
        let mut catalog = canonical_catalog();
        let dup = catalog[0].clone();
        catalog.push(dup);
        let err = validate_catalog_no_duplicate_ids(&catalog).unwrap_err();
        assert!(err.contains(&catalog[0].id));
    }

    #[test]
    fn disk_space_check_detects_full_disk() {
        assert!(check_disk_space(1_000_000, 1_000_000).is_ok());
        assert!(check_disk_space(2_000_000, 1_000_000).is_ok());
        let err = check_disk_space(500_000, 1_000_000).unwrap_err();
        assert_eq!(err.free_bytes, 500_000);
        assert_eq!(err.required_bytes, 1_000_000);
        assert_eq!(err.missing_bytes, 500_000);
    }

    #[test]
    fn sha256_verification_rejects_invalid_or_mismatched_hashes() {
        let payload = b"lumen-voz-teste-integridade";
        let valid_hex = sha256_hex(payload);
        assert!(verify_sha256_hex(payload, &valid_hex));
        assert!(verify_sha256_hex(payload, &valid_hex.to_ascii_uppercase()));

        // Wrong byte in digest
        let mut tampered = valid_hex.clone();
        let replacement = if tampered.starts_with('0') { "1" } else { "0" };
        tampered.replace_range(0..1, replacement);
        assert!(!verify_sha256_hex(payload, &tampered));

        // Malformed / wrong length digest
        assert!(!verify_sha256_hex(payload, "abc"));
        assert!(!verify_sha256_hex(payload, &"".repeat(64)));
        assert!(!verify_sha256_hex(payload, &"z".repeat(64)));
    }

    #[test]
    fn offline_availability_and_fallback_preserve_last_intact_model() {
        assert!(can_use_offline(ModelStatus::Installed));
        assert!(!can_use_offline(ModelStatus::NotInstalled));
        assert!(!can_use_offline(ModelStatus::Partial));
        assert!(!can_use_offline(ModelStatus::Corrupted));
        assert!(!can_use_offline(ModelStatus::Incompatible));

        let catalog = canonical_catalog();
        let states: Vec<CatalogEntryState> = catalog
            .iter()
            .map(|entry| {
                let status = match entry.id.as_str() {
                    DEFAULT_NEW_MODEL_ID => ModelStatus::Corrupted,
                    LEGACY_ONNX_MODEL_ID => ModelStatus::Installed,
                    "whisper-base-ggml" => ModelStatus::Installed,
                    "whisper-small-ggml" => ModelStatus::Partial,
                    _ => ModelStatus::NotInstalled,
                };
                CatalogEntryState {
                    entry: entry.clone(),
                    status,
                }
            })
            .collect();

        let fallback = select_fallback_model(&states).expect("intact fallback model");
        assert_eq!(fallback.id, LEGACY_ONNX_MODEL_ID);
        assert_eq!(fallback.format, ModelFormat::OnnxInt8);

        let none_installed: Vec<CatalogEntryState> = catalog
            .into_iter()
            .map(|entry| CatalogEntryState {
                entry,
                status: ModelStatus::Corrupted,
            })
            .collect();
        assert!(select_fallback_model(&none_installed).is_none());
    }
}
