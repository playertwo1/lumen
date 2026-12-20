//! Verificação local de compatibilidade do computador antes de qualquer download (AV7.5).
//!
//! Cruza sistema operacional, arquitetura, espaço livre em disco, RAM opcional e GPU Vulkan
//! opcional sem transmitir inventário pela rede.

use serde::{Deserialize, Serialize};

use super::catalog::{CatalogIndex, ComponentKind, ComponentManifest};

/// Retrato estritamente local das capacidades do computador.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MachineSnapshot {
    pub os: String,
    pub arch: String,
    pub free_bytes: u64,
    pub has_vulkan_gpu: bool,
    pub ram_bytes: u64,
}

impl MachineSnapshot {
    /// Captura um retrato local com OS e arquitetura da máquina atual, sem chamadas de rede.
    pub fn local_with_metrics(free_bytes: u64, has_vulkan_gpu: bool, ram_bytes: u64) -> Self {
        Self {
            os: std::env::consts::OS.to_string(),
            arch: std::env::consts::ARCH.to_string(),
            free_bytes,
            has_vulkan_gpu,
            ram_bytes,
        }
    }
}

/// Estado de um recurso individual do componente após checagem local.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FeatureCompatStatus {
    Available,
    Blocked,
}

/// Compatibilidade de um recurso específico (por exemplo, aceleração por GPU Vulkan).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FeatureCompat {
    pub feature_id: String,
    pub label: String,
    pub status: FeatureCompatStatus,
    pub reason: Option<String>,
}

/// Tipo de incompatibilidade detectada localmente antes do download.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CompatIssueKind {
    UnsupportedOs,
    IncompatibleArch,
    InsufficientDiskSpace,
    InsufficientRam,
    MissingRequiredGpu,
    MissingOptionalGpu,
    RevokedManifest,
}

/// Motivo legível associado a uma restrição de compatibilidade.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CompatIssue {
    pub kind: CompatIssueKind,
    pub blocking_download: bool,
    pub reason: String,
}

/// Definição de recurso opcional para avaliação granular em `check_compatibility_with_requirements`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OptionalFeatureSpec {
    pub feature_id: String,
    pub label: String,
    pub requires_vulkan_gpu: bool,
    pub min_ram_bytes: u64,
}

/// Requisitos adicionais opcionais de um componente ou adaptador.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct ComponentRequirements {
    pub required_vulkan_gpu: bool,
    pub min_ram_bytes: u64,
    pub optional_features: Vec<OptionalFeatureSpec>,
}

/// Relatório local de compatibilidade por componente (zero transmissão de inventário).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CompatReport {
    pub component_id: String,
    pub compatible: bool,
    pub download_allowed: bool,
    pub required_free_bytes: u64,
    pub missing_bytes: u64,
    pub summary_reason: String,
    pub issues: Vec<CompatIssue>,
    pub features: Vec<FeatureCompat>,
    pub evaluated_locally: bool,
    pub inventory_transmitted: bool,
}

impl CompatReport {
    /// Consulta se um recurso específico (ex.: `"aceleracao-vulkan"`) está disponível.
    pub fn is_feature_available(&self, feature_id: &str) -> bool {
        self.features
            .iter()
            .find(|f| f.feature_id == feature_id)
            .is_some_and(|f| f.status == FeatureCompatStatus::Available)
    }
}

fn normalize_os(os: &str) -> String {
    match os.trim().to_ascii_lowercase().as_str() {
        "win" | "win32" | "windows" => "windows".to_string(),
        "mac" | "macos" | "osx" | "darwin" => "macos".to_string(),
        "linux" => "linux".to_string(),
        other => other.to_string(),
    }
}

fn normalize_arch(arch: &str) -> String {
    match arch.trim().to_ascii_lowercase().as_str() {
        "x86_64" | "amd64" | "x64" | "win64" => "x86_64".to_string(),
        "aarch64" | "arm64" => "aarch64".to_string(),
        "x86" | "i686" | "i386" | "win32" => "x86".to_string(),
        "any" | "all" | "noarch" | "universal" => "any".to_string(),
        other => other.to_string(),
    }
}

fn parse_target_os_and_arch(raw_arch: &str) -> (Option<String>, String, bool) {
    let lower = raw_arch.trim().to_ascii_lowercase();
    let vulkan_only = lower.contains("vulkan-only") || lower.ends_with("+vulkan");
    let cleaned = lower
        .replace("+vulkan-only", "")
        .replace("vulkan-only", "")
        .replace("+vulkan", "");
    let cleaned = cleaned.trim_matches(|c| c == '-' || c == '_');

    for prefix in [
        "windows-", "win32-", "linux-", "macos-", "darwin-", "android-",
    ] {
        if let Some(rest) = cleaned.strip_prefix(prefix) {
            let os = normalize_os(prefix.trim_end_matches('-'));
            return (Some(os), normalize_arch(rest), vulkan_only);
        }
    }

    (None, normalize_arch(cleaned), vulkan_only)
}

fn staging_overhead_bytes(manifest: &ComponentManifest) -> u64 {
    if manifest.size_bytes == 0 {
        return 0;
    }
    match manifest.kind {
        ComponentKind::Executable => (manifest.size_bytes / 2).clamp(1, 256 * 1024 * 1024),
        ComponentKind::Data | ComponentKind::Model => {
            (manifest.size_bytes / 10).clamp(1, 128 * 1024 * 1024)
        }
    }
}

fn format_missing_space(missing_bytes: u64) -> String {
    const MIB: u64 = 1024 * 1024;
    if missing_bytes >= MIB {
        let mb = missing_bytes.div_ceil(MIB);
        format!("Faltam {mb} MB para preparar a instalação")
    } else {
        format!("Faltam {missing_bytes} bytes para preparar a instalação")
    }
}

/// Avalia localmente a compatibilidade de um componente antes de iniciar qualquer download.
///
/// Regras (AV7.5):
/// - Arquitetura/OS incompatível bloqueia o download com motivo claro.
/// - Falta de espaço livre (incluindo margem de preparação temporária) bloqueia antes do download.
/// - Ausência de GPU Vulkan bloqueia apenas o recurso opcional de aceleração por GPU, mantendo o
///   componente utilizável em CPU (a menos que o pacote exija GPU obrigatoriamente).
/// - Zero transmissão de inventário pela rede.
pub fn check_compatibility(
    manifest: &ComponentManifest,
    machine: &MachineSnapshot,
) -> CompatReport {
    let default_features = match manifest.kind {
        ComponentKind::Model | ComponentKind::Executable => vec![OptionalFeatureSpec {
            feature_id: "aceleracao-vulkan".to_string(),
            label: "Aceleração por GPU Vulkan".to_string(),
            requires_vulkan_gpu: true,
            min_ram_bytes: 0,
        }],
        ComponentKind::Data => Vec::new(),
    };
    let reqs = ComponentRequirements {
        required_vulkan_gpu: manifest.id.to_ascii_lowercase().contains("vulkan-only"),
        min_ram_bytes: 0,
        optional_features: default_features,
    };
    check_compatibility_with_requirements(manifest, machine, &reqs)
}

/// Variante com requisitos explícitos por recurso opcional e mínimo de RAM.
pub fn check_compatibility_with_requirements(
    manifest: &ComponentManifest,
    machine: &MachineSnapshot,
    reqs: &ComponentRequirements,
) -> CompatReport {
    let mut issues = Vec::new();
    let mut features = Vec::new();

    if manifest.revoked {
        issues.push(CompatIssue {
            kind: CompatIssueKind::RevokedManifest,
            blocking_download: true,
            reason: "Manifesto revogado no catálogo; download bloqueado.".to_string(),
        });
    }

    let machine_os = normalize_os(&machine.os);
    let machine_arch = normalize_arch(&machine.arch);
    let (target_os, target_arch, arch_requires_vulkan) = parse_target_os_and_arch(&manifest.arch);

    if let Some(expected_os) = target_os {
        if expected_os != machine_os {
            issues.push(CompatIssue {
                kind: CompatIssueKind::UnsupportedOs,
                blocking_download: true,
                reason: format!(
                    "Sistema operacional incompatível: pacote exige {expected_os}, máquina usa {machine_os}."
                ),
            });
        }
    } else if manifest.kind == ComponentKind::Executable && machine_os != "windows" {
        issues.push(CompatIssue {
            kind: CompatIssueKind::UnsupportedOs,
            blocking_download: true,
            reason: format!(
                "Executável Windows incompatível com o sistema operacional atual ({machine_os})."
            ),
        });
    }

    if target_arch != "any" && target_arch != machine_arch {
        issues.push(CompatIssue {
            kind: CompatIssueKind::IncompatibleArch,
            blocking_download: true,
            reason: format!(
                "Arquitetura incompatível: pacote exige {target_arch}, computador usa {machine_arch}."
            ),
        });
    }

    let required_free_bytes = manifest
        .size_bytes
        .saturating_add(staging_overhead_bytes(manifest));
    let missing_bytes = required_free_bytes.saturating_sub(machine.free_bytes);
    if missing_bytes > 0 {
        issues.push(CompatIssue {
            kind: CompatIssueKind::InsufficientDiskSpace,
            blocking_download: true,
            reason: format!(
                "Sem espaço livre suficiente: {}.",
                format_missing_space(missing_bytes)
            ),
        });
    }

    if reqs.min_ram_bytes > 0 && machine.ram_bytes < reqs.min_ram_bytes {
        issues.push(CompatIssue {
            kind: CompatIssueKind::InsufficientRam,
            blocking_download: true,
            reason: format!(
                "Memória RAM insuficiente: exige {} bytes, disponível {} bytes.",
                reqs.min_ram_bytes, machine.ram_bytes
            ),
        });
    }

    if (reqs.required_vulkan_gpu || arch_requires_vulkan) && !machine.has_vulkan_gpu {
        issues.push(CompatIssue {
            kind: CompatIssueKind::MissingRequiredGpu,
            blocking_download: true,
            reason: "GPU Vulkan obrigatória ausente neste computador.".to_string(),
        });
    }

    for feat in &reqs.optional_features {
        if feat.requires_vulkan_gpu && !machine.has_vulkan_gpu {
            let msg = format!(
                "Recurso '{}' bloqueado: GPU Vulkan ausente (execução em CPU permanece liberada).",
                feat.label
            );
            issues.push(CompatIssue {
                kind: CompatIssueKind::MissingOptionalGpu,
                blocking_download: false,
                reason: msg.clone(),
            });
            features.push(FeatureCompat {
                feature_id: feat.feature_id.clone(),
                label: feat.label.clone(),
                status: FeatureCompatStatus::Blocked,
                reason: Some(msg),
            });
        } else if feat.min_ram_bytes > 0 && machine.ram_bytes < feat.min_ram_bytes {
            let msg = format!(
                "Recurso '{}' bloqueado: RAM insuficiente para o modo estendido.",
                feat.label
            );
            issues.push(CompatIssue {
                kind: CompatIssueKind::InsufficientRam,
                blocking_download: false,
                reason: msg.clone(),
            });
            features.push(FeatureCompat {
                feature_id: feat.feature_id.clone(),
                label: feat.label.clone(),
                status: FeatureCompatStatus::Blocked,
                reason: Some(msg),
            });
        } else {
            features.push(FeatureCompat {
                feature_id: feat.feature_id.clone(),
                label: feat.label.clone(),
                status: FeatureCompatStatus::Available,
                reason: None,
            });
        }
    }

    let has_blocking = issues.iter().any(|i| i.blocking_download);
    let summary_reason = if has_blocking {
        issues
            .iter()
            .filter(|i| i.blocking_download)
            .map(|i| i.reason.as_str())
            .collect::<Vec<_>>()
            .join(" ")
    } else if !issues.is_empty() {
        issues
            .iter()
            .map(|i| i.reason.as_str())
            .collect::<Vec<_>>()
            .join(" ")
    } else {
        "Compatível com este computador.".to_string()
    };

    CompatReport {
        component_id: manifest.id.clone(),
        compatible: !has_blocking,
        download_allowed: !has_blocking,
        required_free_bytes,
        missing_bytes,
        summary_reason,
        issues,
        features,
        evaluated_locally: true,
        inventory_transmitted: false,
    }
}

/// Avalia localmente todos os componentes de um catálogo antes do download.
pub fn check_catalog_compatibility(
    index: &CatalogIndex,
    machine: &MachineSnapshot,
) -> Vec<CompatReport> {
    index
        .components
        .iter()
        .map(|manifest| check_compatibility(manifest, machine))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_component(id: &str, kind: ComponentKind, size_bytes: u64) -> ComponentManifest {
        ComponentManifest {
            id: id.to_string(),
            kind,
            version: "1.0.0".to_string(),
            arch: "windows-x86_64".to_string(),
            size_bytes,
            origin_url: "https://downloads.lumen.exemplo/pacote.zip".to_string(),
            license: "MIT".to_string(),
            sha256: "b".repeat(64),
            min_lumen_version: "0.9.0".to_string(),
            revoked: false,
            signature_present: true,
            publisher_signed: false,
        }
    }

    fn healthy_machine() -> MachineSnapshot {
        MachineSnapshot {
            os: "windows".to_string(),
            arch: "x86_64".to_string(),
            free_bytes: 5_000_000_000,
            has_vulkan_gpu: true,
            ram_bytes: 16_000_000_000,
        }
    }

    #[test]
    fn blocks_incompatible_architecture_before_download() {
        let mut manifest = sample_component("deskdive-win", ComponentKind::Executable, 50_000_000);
        manifest.arch = "windows-aarch64".to_string();
        let machine = healthy_machine();

        let report = check_compatibility(&manifest, &machine);
        assert!(!report.compatible);
        assert!(!report.download_allowed);
        assert!(report.evaluated_locally);
        assert!(!report.inventory_transmitted);
        assert!(report
            .issues
            .iter()
            .any(|i| i.kind == CompatIssueKind::IncompatibleArch && i.blocking_download));
    }

    #[test]
    fn blocks_full_disk_with_missing_space_reason_before_download() {
        let manifest = sample_component("whisper-medium", ComponentKind::Model, 500_000_000);
        let mut machine = healthy_machine();
        machine.free_bytes = 200_000_000;

        let report = check_compatibility(&manifest, &machine);
        assert!(!report.compatible);
        assert!(!report.download_allowed);
        assert!(report.missing_bytes > 300_000_000);
        assert!(report.summary_reason.contains("Faltam"));
        assert!(report
            .issues
            .iter()
            .any(|i| i.kind == CompatIssueKind::InsufficientDiskSpace && i.blocking_download));
    }

    #[test]
    fn missing_optional_gpu_blocks_only_affected_feature_not_component() {
        let manifest = sample_component("whisper-small-pt", ComponentKind::Model, 200_000_000);
        let mut machine = healthy_machine();
        machine.has_vulkan_gpu = false;

        let report = check_compatibility(&manifest, &machine);
        assert!(report.compatible);
        assert!(report.download_allowed);
        assert!(!report.is_feature_available("aceleracao-vulkan"));
        assert!(report
            .issues
            .iter()
            .any(|i| i.kind == CompatIssueKind::MissingOptionalGpu && !i.blocking_download));
        assert!(!report.inventory_transmitted);
    }

    #[test]
    fn compatible_machine_allows_download_and_optional_gpu_feature() {
        let manifest = sample_component("whisper-small-pt", ComponentKind::Model, 200_000_000);
        let machine = healthy_machine();

        let report = check_compatibility(&manifest, &machine);
        assert!(report.compatible);
        assert!(report.download_allowed);
        assert!(report.is_feature_available("aceleracao-vulkan"));
        assert!(report.issues.is_empty());
        assert!(report.evaluated_locally);
        assert!(!report.inventory_transmitted);
    }
}
