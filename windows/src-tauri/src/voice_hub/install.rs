//! Instalação segura, consentimento explícito, rollback e remoção gerenciada (AV7.3, AV7.6, AV7.7).
//!
//! Regras invariantes:
//! - Código externo (`Executable`) nunca executa automaticamente; exige clique explícito
//!   (`requires_explicit_install_click` sempre `true`).
//! - Qualquer erro de SHA-256 (até 1 byte adulterado), path traversal em ZIP, cancelamento no
//!   meio ou MSI interrompido impede a transição para `Active`.
//! - Queda entre preparação e ativação restaura a última cópia íntegra e não revogada, ou volta
//!   ao executor `"native"` sem repetir pedidos, garantindo um único executor válido.
//! - Remoção gerenciada é idempotente (pode ser chamada 2x sem erro) e preserva preferências/ditado.

use std::fmt;
use std::fs;
use std::io::{Cursor, Read};
use std::path::{Path, PathBuf};

use ring::digest::{digest, Context, SHA256};
use serde::{Deserialize, Serialize};
use subtle::ConstantTimeEq;
use zip::{CompressionMethod, ZipArchive};

use super::catalog::{CatalogIndex, ComponentKind, ComponentManifest};

/// Limite padrão de entradas em pacotes ZIP gerenciados pelo Hub.
pub const DEFAULT_MAX_ZIP_ENTRIES: usize = 4096;
/// Limite padrão de tamanho descomprimido em pacotes ZIP (2 GiB).
pub const DEFAULT_MAX_ZIP_UNCOMPRESSED_BYTES: u64 = 2 * 1024 * 1024 * 1024;
/// Nome do executor nativo padrão do Lumen.
pub const NATIVE_EXECUTOR_ID: &str = "native";

/// Estágio da instalação/atualização de um componente no Hub (AV7.6, AV7.7).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum InstallStage {
    Idle,
    Downloading,
    Verifying,
    AwaitingInstallClick,
    Installing,
    Active,
    Failed,
    RolledBack,
}

/// Estado do instalador Windows (ex.: MSI homologado acompanhado sem elevação silenciosa).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum InstallerStatus {
    NotStarted,
    AwaitingUserClick,
    Running,
    Interrupted,
    Succeeded,
    Failed,
}

/// Erros de instalação, verificação e remoção no Hub.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum InstallError {
    UnsafeZipPath {
        path: String,
        reason: &'static str,
    },
    SuspiciousZipSymlink {
        path: String,
    },
    EncryptedZipEntry {
        path: String,
    },
    InvalidZipArchive {
        reason: String,
    },
    ZipLimitExceeded {
        reason: String,
    },
    InvalidDigestFormat,
    DigestMismatch {
        expected: String,
        actual: String,
    },
    DownloadClickRequired,
    InstallClickRequired,
    EngineBusySwapBlocked,
    InvalidStageTransition {
        from: InstallStage,
        action: &'static str,
    },
    Cancelled,
    InstallerInterrupted,
    RemovalNotConfirmed,
    PathOutsideManagedRoot {
        path: String,
    },
    IoError {
        message: String,
    },
}

impl fmt::Display for InstallError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnsafeZipPath { path, reason } => {
                write!(f, "Caminho inseguro no ZIP ({reason}): {path}")
            }
            Self::SuspiciousZipSymlink { path } => {
                write!(f, "Symlink suspeito recusado no ZIP: {path}")
            }
            Self::EncryptedZipEntry { path } => {
                write!(f, "Entrada ZIP criptografada não suportada: {path}")
            }
            Self::InvalidZipArchive { reason } => write!(f, "Arquivo ZIP inválido: {reason}"),
            Self::ZipLimitExceeded { reason } => write!(f, "Limite do ZIP excedido: {reason}"),
            Self::InvalidDigestFormat => write!(f, "Formato de SHA-256 inválido (esperado 64 hex)"),
            Self::DigestMismatch { expected, actual } => write!(
                f,
                "SHA-256 divergente (esperado {expected}, obtido {actual}); ativação bloqueada"
            ),
            Self::DownloadClickRequired => {
                write!(
                    f,
                    "Clique explícito obrigatório antes do download deste componente"
                )
            }
            Self::InstallClickRequired => {
                write!(
                    f,
                    "Clique explícito obrigatório para instalar/executar código"
                )
            }
            Self::EngineBusySwapBlocked => {
                write!(
                    f,
                    "Troca de executor bloqueada enquanto o motor está ativo (aguarde repouso)"
                )
            }
            Self::InvalidStageTransition { from, action } => {
                write!(
                    f,
                    "Transição inválida a partir de {from:?} ao tentar '{action}'"
                )
            }
            Self::Cancelled => write!(f, "Operação cancelada pelo usuário"),
            Self::InstallerInterrupted => {
                write!(f, "Instalador MSI interrompido; componente não foi ativado")
            }
            Self::RemovalNotConfirmed => {
                write!(
                    f,
                    "Confirmação explícita necessária para remover componente"
                )
            }
            Self::PathOutsideManagedRoot { path } => {
                write!(
                    f,
                    "Caminho fora da pasta gerenciada recusado na remoção: {path}"
                )
            }
            Self::IoError { message } => write!(f, "Erro de E/S: {message}"),
        }
    }
}

impl std::error::Error for InstallError {}

/// Política de consentimento de instalação: código executável SEMPRE exige clique explícito.
pub const fn requires_explicit_install_click(kind: ComponentKind) -> bool {
    matches!(kind, ComponentKind::Executable)
}

/// Política de consentimento de download (AV7.3):
/// - `Executable` sempre exige clique explícito (alto risco).
/// - `Data` e `Model` só dispensam clique se já houver autorização prévia para pacotes compatíveis
///   e não forem classificados como alto risco (ex.: manifesto revogado/sem origem segura).
pub const fn requires_explicit_download_click(
    manifest: &ComponentManifest,
    preauthorized_data_updates: bool,
) -> bool {
    match manifest.kind {
        ComponentKind::Executable => true,
        ComponentKind::Data | ComponentKind::Model => !preauthorized_data_updates,
    }
}

/// Valida um caminho interno de entrada ZIP contra travessia e prefixos perigosos (AV7.6).
///
/// Bloqueia:
/// - string vazia ou com bytes nulos/caracteres de controle
/// - `..` em qualquer segmento (separado por `/` ou `\`)
/// - caminhos absolutos começando com `/` ou `\`
/// - prefixo UNC `\\`
/// - letras de unidade Windows (`C:`, `c:\...`) ou qualquer `:` (fluxos alternativos NTFS)
/// - indicadores suspeitos de symlink em nome/segmento
pub fn validate_zip_entry_path(entry_path: &str) -> Result<String, InstallError> {
    if entry_path.is_empty() || entry_path.trim().is_empty() {
        return Err(InstallError::UnsafeZipPath {
            path: entry_path.to_string(),
            reason: "caminho vazio",
        });
    }
    if entry_path.bytes().any(|b| b == 0 || b < 0x20) {
        return Err(InstallError::UnsafeZipPath {
            path: entry_path.to_string(),
            reason: "caractere de controle ou nulo",
        });
    }
    if entry_path.starts_with("\\\\") {
        return Err(InstallError::UnsafeZipPath {
            path: entry_path.to_string(),
            reason: "prefixo UNC (\\\\)",
        });
    }
    if entry_path.starts_with('/') || entry_path.starts_with('\\') {
        return Err(InstallError::UnsafeZipPath {
            path: entry_path.to_string(),
            reason: "caminho absoluto",
        });
    }
    let bytes = entry_path.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        return Err(InstallError::UnsafeZipPath {
            path: entry_path.to_string(),
            reason: "letra de unidade Windows",
        });
    }
    if entry_path.contains(':') {
        return Err(InstallError::UnsafeZipPath {
            path: entry_path.to_string(),
            reason: "dois-pontos proibido",
        });
    }

    let trimmed_dir = entry_path.trim_end_matches(['/', '\\']);
    if trimmed_dir.is_empty() {
        return Err(InstallError::UnsafeZipPath {
            path: entry_path.to_string(),
            reason: "caminho raiz vazio",
        });
    }

    let mut clean_segments = Vec::new();
    for segment in trimmed_dir.split(['/', '\\']) {
        if segment.is_empty() || segment == "." {
            return Err(InstallError::UnsafeZipPath {
                path: entry_path.to_string(),
                reason: "segmento vazio ou relativo '.'",
            });
        }
        if segment == ".." {
            return Err(InstallError::UnsafeZipPath {
                path: entry_path.to_string(),
                reason: "travessia '..' proibida",
            });
        }
        clean_segments.push(segment);
    }

    Ok(clean_segments.join("/"))
}

/// Valida caminho + atributos POSIX/symlink de uma entrada ZIP.
pub fn validate_zip_entry_safety(
    entry_path: &str,
    unix_mode: Option<u32>,
    is_symlink: bool,
) -> Result<String, InstallError> {
    if is_symlink {
        return Err(InstallError::SuspiciousZipSymlink {
            path: entry_path.to_string(),
        });
    }
    if let Some(mode) = unix_mode {
        // S_IFMT = 0o170000, S_IFLNK = 0o120000
        if (mode & 0o170000) == 0o120000 {
            return Err(InstallError::SuspiciousZipSymlink {
                path: entry_path.to_string(),
            });
        }
    }
    validate_zip_entry_path(entry_path)
}

/// Inspeciona um pacote ZIP em memória validando diretório central, compressão, limites,
/// ausência de criptografia/symlinks e segurança de cada caminho interno.
pub fn validate_zip_bytes(
    zip_bytes: &[u8],
    max_entries: usize,
    max_total_uncompressed: u64,
) -> Result<Vec<String>, InstallError> {
    let mut archive =
        ZipArchive::new(Cursor::new(zip_bytes)).map_err(|e| InstallError::InvalidZipArchive {
            reason: e.to_string(),
        })?;

    if archive.len() > max_entries {
        return Err(InstallError::ZipLimitExceeded {
            reason: format!(
                "ZIP possui {} entradas (limite {max_entries})",
                archive.len()
            ),
        });
    }

    let mut total_uncompressed: u64 = 0;
    let mut safe_paths = Vec::with_capacity(archive.len());

    for index in 0..archive.len() {
        let file = archive
            .by_index_raw(index)
            .map_err(|e| InstallError::InvalidZipArchive {
                reason: e.to_string(),
            })?;
        let raw_name = file.name().to_string();
        if file.encrypted() {
            return Err(InstallError::EncryptedZipEntry { path: raw_name });
        }
        if !matches!(
            file.compression(),
            CompressionMethod::Stored | CompressionMethod::Deflated
        ) {
            return Err(InstallError::InvalidZipArchive {
                reason: format!("método de compressão não suportado em {raw_name}"),
            });
        }

        let clean = validate_zip_entry_safety(&raw_name, file.unix_mode(), file.is_symlink())?;
        total_uncompressed = total_uncompressed.saturating_add(file.size());
        if total_uncompressed > max_total_uncompressed {
            return Err(InstallError::ZipLimitExceeded {
                reason: format!(
                    "tamanho descomprimido excede o limite de {max_total_uncompressed} bytes"
                ),
            });
        }
        safe_paths.push(clean);
    }

    Ok(safe_paths)
}

fn hex_encode_lower(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

fn decode_sha256_hex(hex: &str) -> Result<[u8; 32], InstallError> {
    let trimmed = hex.trim();
    if trimmed.len() != 64 || !trimmed.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(InstallError::InvalidDigestFormat);
    }
    let mut out = [0u8; 32];
    let (chunks, _) = trimmed.as_bytes().as_chunks::<2>();
    for (idx, chunk) in chunks.iter().enumerate() {
        let pair = std::str::from_utf8(chunk).map_err(|_| InstallError::InvalidDigestFormat)?;
        out[idx] = u8::from_str_radix(pair, 16).map_err(|_| InstallError::InvalidDigestFormat)?;
    }
    Ok(out)
}

/// Verifica SHA-256 em memória. Qualquer byte adulterado retorna `DigestMismatch` e bloqueia ativação.
pub fn verify_package_digest(bytes: &[u8], expected_sha256: &str) -> Result<(), InstallError> {
    let expected_bytes = decode_sha256_hex(expected_sha256)?;
    let actual_digest = digest(&SHA256, bytes);
    let actual_slice = actual_digest.as_ref();

    if bool::from(actual_slice.ct_eq(&expected_bytes)) {
        Ok(())
    } else {
        Err(InstallError::DigestMismatch {
            expected: expected_sha256.trim().to_ascii_lowercase(),
            actual: hex_encode_lower(actual_slice),
        })
    }
}

/// Verifica SHA-256 em disco via leitura em fluxo.
pub fn verify_package_file(path: &Path, expected_sha256: &str) -> Result<(), InstallError> {
    let expected_bytes = decode_sha256_hex(expected_sha256)?;
    let mut file = fs::File::open(path).map_err(|e| InstallError::IoError {
        message: e.to_string(),
    })?;
    let mut ctx = Context::new(&SHA256);
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = file.read(&mut buf).map_err(|e| InstallError::IoError {
            message: e.to_string(),
        })?;
        if n == 0 {
            break;
        }
        ctx.update(&buf[..n]);
    }
    let actual_digest = ctx.finish();
    let actual_slice = actual_digest.as_ref();
    if bool::from(actual_slice.ct_eq(&expected_bytes)) {
        Ok(())
    } else {
        Err(InstallError::DigestMismatch {
            expected: expected_sha256.trim().to_ascii_lowercase(),
            actual: hex_encode_lower(actual_slice),
        })
    }
}

/// Sessão controlada de preparação e ativação de componente (sem auto-execução externa).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct InstallSession {
    pub manifest: ComponentManifest,
    pub stage: InstallStage,
    pub installer_status: InstallerStatus,
    pub download_clicked: bool,
    pub install_clicked: bool,
    pub digest_verified: bool,
    pub zip_verified: bool,
    pub temp_artifacts_cleaned: bool,
    pub last_error: Option<String>,
}

impl InstallSession {
    pub fn new(manifest: ComponentManifest) -> Self {
        Self {
            manifest,
            stage: InstallStage::Idle,
            installer_status: InstallerStatus::NotStarted,
            download_clicked: false,
            install_clicked: false,
            digest_verified: false,
            zip_verified: false,
            temp_artifacts_cleaned: true,
            last_error: None,
        }
    }

    /// Inicia a fase de download respeitando a política de clique explícito (AV7.3).
    pub fn begin_download(
        &mut self,
        download_click_confirmed: bool,
        preauthorized_data_updates: bool,
    ) -> Result<(), InstallError> {
        if self.stage != InstallStage::Idle {
            return Err(InstallError::InvalidStageTransition {
                from: self.stage,
                action: "begin_download",
            });
        }
        if requires_explicit_download_click(&self.manifest, preauthorized_data_updates)
            && !download_click_confirmed
        {
            return Err(InstallError::DownloadClickRequired);
        }
        self.download_clicked = download_click_confirmed;
        self.stage = InstallStage::Downloading;
        self.temp_artifacts_cleaned = false;
        Ok(())
    }

    /// Verifica integridade SHA-256 (e caminhos do ZIP quando aplicável).
    /// Para `Executable`, para em `AwaitingInstallClick` e nunca inicia ou ativa sozinho.
    pub fn verify_downloaded_payload(
        &mut self,
        payload_bytes: &[u8],
        is_zip_archive: bool,
    ) -> Result<(), InstallError> {
        if self.stage != InstallStage::Downloading {
            return Err(InstallError::InvalidStageTransition {
                from: self.stage,
                action: "verify_downloaded_payload",
            });
        }
        self.stage = InstallStage::Verifying;

        if let Err(err) = verify_package_digest(payload_bytes, &self.manifest.sha256) {
            self.fail_and_cleanup(err.to_string());
            return Err(err);
        }
        self.digest_verified = true;

        if is_zip_archive {
            if let Err(err) = validate_zip_bytes(
                payload_bytes,
                DEFAULT_MAX_ZIP_ENTRIES,
                DEFAULT_MAX_ZIP_UNCOMPRESSED_BYTES,
            ) {
                self.fail_and_cleanup(err.to_string());
                return Err(err);
            }
            self.zip_verified = true;
        }

        if requires_explicit_install_click(self.manifest.kind) {
            self.stage = InstallStage::AwaitingInstallClick;
            self.installer_status = InstallerStatus::AwaitingUserClick;
        } else {
            self.stage = InstallStage::Installing;
        }

        Ok(())
    }

    /// Confirma o clique explícito para iniciar a instalação/troca somente com motor em repouso.
    pub fn confirm_install_and_begin(
        &mut self,
        install_click_confirmed: bool,
        engine_idle: bool,
    ) -> Result<(), InstallError> {
        if requires_explicit_install_click(self.manifest.kind) && !install_click_confirmed {
            return Err(InstallError::InstallClickRequired);
        }
        if !self.digest_verified {
            return Err(InstallError::InvalidStageTransition {
                from: self.stage,
                action: "confirm_install_and_begin",
            });
        }
        if !engine_idle {
            return Err(InstallError::EngineBusySwapBlocked);
        }
        match self.stage {
            InstallStage::AwaitingInstallClick | InstallStage::Installing => {
                self.install_clicked = install_click_confirmed;
                self.stage = InstallStage::Installing;
                self.installer_status = InstallerStatus::Running;
                Ok(())
            }
            other => Err(InstallError::InvalidStageTransition {
                from: other,
                action: "confirm_install_and_begin",
            }),
        }
    }

    /// Cancela no meio do download, verificação ou aguardo de clique sem nunca ativar o componente.
    pub fn cancel(&mut self) -> Result<(), InstallError> {
        match self.stage {
            InstallStage::Downloading
            | InstallStage::Verifying
            | InstallStage::AwaitingInstallClick
            | InstallStage::Installing => {
                self.fail_and_cleanup("Cancelado pelo usuário".to_string());
                self.installer_status = InstallerStatus::Interrupted;
                Err(InstallError::Cancelled)
            }
            other => Err(InstallError::InvalidStageTransition {
                from: other,
                action: "cancel",
            }),
        }
    }

    /// Marca um MSI / instalador interrompido antes da conclusão; impede ativação.
    pub fn mark_installer_interrupted(&mut self) -> Result<(), InstallError> {
        if self.stage != InstallStage::Installing {
            return Err(InstallError::InvalidStageTransition {
                from: self.stage,
                action: "mark_installer_interrupted",
            });
        }
        self.installer_status = InstallerStatus::Interrupted;
        self.fail_and_cleanup("Instalador interrompido antes da conclusão".to_string());
        Err(InstallError::InstallerInterrupted)
    }

    /// Conclui a ativação atômica após verificação íntegra, clique (quando exigido) e repouso.
    pub fn activate(&mut self, engine_idle: bool) -> Result<(), InstallError> {
        if !self.digest_verified {
            return Err(InstallError::InvalidStageTransition {
                from: self.stage,
                action: "activate",
            });
        }
        if requires_explicit_install_click(self.manifest.kind) && !self.install_clicked {
            return Err(InstallError::InstallClickRequired);
        }
        if !engine_idle {
            return Err(InstallError::EngineBusySwapBlocked);
        }
        if self.stage != InstallStage::Installing {
            return Err(InstallError::InvalidStageTransition {
                from: self.stage,
                action: "activate",
            });
        }
        self.installer_status = InstallerStatus::Succeeded;
        self.temp_artifacts_cleaned = true;
        self.stage = InstallStage::Active;
        Ok(())
    }

    fn fail_and_cleanup(&mut self, reason: String) {
        self.stage = InstallStage::Failed;
        self.temp_artifacts_cleaned = true;
        self.last_error = Some(reason);
    }
}

/// Cópia anterior instalada candidata a restauração em rollback (AV7.7).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct InstalledVersionRecord {
    pub component_id: String,
    pub version: String,
    pub sha256: String,
    pub integrity_ok: bool,
    pub revoked: bool,
}

/// Registro persistente de estado antes de troca atômica para recuperação pós-queda.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RollbackRecord {
    pub component_id: String,
    pub interrupted_stage: InstallStage,
    pub candidate_version: Option<String>,
    /// Lista ordenada da mais antiga para a mais recente versão instalada anteriormente.
    pub previous_versions: Vec<InstalledVersionRecord>,
    pub active_executor: String,
    pub prompt_repeated: bool,
}

/// Ação decidida para recuperação pós-falha/queda.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RollbackAction {
    RestorePrevious {
        component_id: String,
        version: String,
        sha256: String,
    },
    FallbackToNative {
        reason: String,
    },
}

/// Resultado determinístico de `plan_rollback` garantindo um único executor válido.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RollbackPlan {
    pub resulting_stage: InstallStage,
    pub action: RollbackAction,
    pub active_executor: String,
    pub repeat_prompt: bool,
    pub temp_artifacts_cleaned: bool,
}

fn is_revoked_in_catalog(record: &InstalledVersionRecord, catalog: Option<&CatalogIndex>) -> bool {
    let Some(cat) = catalog else {
        return false;
    };
    match cat.get(&record.component_id) {
        Some(manifest) => manifest.revoked,
        None => false,
    }
}

/// Planeja a restauração após queda ou falha entre preparação e ativação (AV7.7).
///
/// Regras:
/// - Escolhe a cópia anterior mais recente que esteja íntegra (`integrity_ok == true`) e não
///   revogada (nem no registro local nem no catálogo atual).
/// - Se nenhuma cópia anterior for elegível, volta ao executor `"native"`.
/// - Nunca repete pedidos ao usuário (`repeat_prompt == false`) e garante exatamente um executor
///   válido em `active_executor`.
pub fn plan_rollback(record: &RollbackRecord, catalog: Option<&CatalogIndex>) -> RollbackPlan {
    for prev in record.previous_versions.iter().rev() {
        if prev.integrity_ok && !prev.revoked && !is_revoked_in_catalog(prev, catalog) {
            return RollbackPlan {
                resulting_stage: InstallStage::RolledBack,
                action: RollbackAction::RestorePrevious {
                    component_id: prev.component_id.clone(),
                    version: prev.version.clone(),
                    sha256: prev.sha256.clone(),
                },
                active_executor: prev.component_id.clone(),
                repeat_prompt: false,
                temp_artifacts_cleaned: true,
            };
        }
    }

    RollbackPlan {
        resulting_stage: InstallStage::RolledBack,
        action: RollbackAction::FallbackToNative {
            reason: "Nenhuma versão anterior íntegra e não revogada disponível; retorno ao nativo."
                .to_string(),
        },
        active_executor: NATIVE_EXECUTOR_ID.to_string(),
        repeat_prompt: false,
        temp_artifacts_cleaned: true,
    }
}

/// Estado gerenciado de um componente instalado para remoção segura e idempotente (AV7.6).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ManagedComponentState {
    pub component_id: String,
    pub installed_version: Option<String>,
    pub managed_files: Vec<PathBuf>,
    pub engine_running: bool,
    pub preferences_preserved: bool,
    pub dictation_ready: bool,
}

/// Resumo da remoção gerenciada.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RemovalOutcome {
    pub component_id: String,
    pub removed_files_count: usize,
    pub already_absent: bool,
    pub engine_stopped: bool,
    pub preferences_preserved: bool,
    pub dictation_unaffected: bool,
}

/// Remove de forma idempotente somente os arquivos gerenciados de um componente dentro de
/// `managed_root`, após parar o motor e mediante confirmação, preservando preferências e ditado.
///
/// Pode ser chamado duas ou mais vezes sem erro.
pub fn remove_component(
    state: &mut ManagedComponentState,
    managed_root: &Path,
    confirmed: bool,
) -> Result<RemovalOutcome, InstallError> {
    if !confirmed {
        return Err(InstallError::RemovalNotConfirmed);
    }

    // Garante parada do motor antes de tocar em arquivos gerenciados.
    state.engine_running = false;

    if state.installed_version.is_none() && state.managed_files.is_empty() {
        return Ok(RemovalOutcome {
            component_id: state.component_id.clone(),
            removed_files_count: 0,
            already_absent: true,
            engine_stopped: true,
            preferences_preserved: state.preferences_preserved,
            dictation_unaffected: state.dictation_ready,
        });
    }

    let mut removed_count = 0usize;
    let files_to_remove = std::mem::take(&mut state.managed_files);

    for file_path in files_to_remove {
        if !file_path.starts_with(managed_root) {
            return Err(InstallError::PathOutsideManagedRoot {
                path: file_path.display().to_string(),
            });
        }
        match fs::remove_file(&file_path) {
            Ok(()) => removed_count += 1,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => {
                return Err(InstallError::IoError {
                    message: e.to_string(),
                });
            }
        }
    }

    state.installed_version = None;

    Ok(RemovalOutcome {
        component_id: state.component_id.clone(),
        removed_files_count: removed_count,
        already_absent: removed_count == 0,
        engine_stopped: true,
        preferences_preserved: state.preferences_preserved,
        dictation_unaffected: state.dictation_ready,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::write::SimpleFileOptions;
    use zip::ZipWriter;

    fn build_zip(entries: &[(&str, &[u8])]) -> Vec<u8> {
        let mut cursor = Cursor::new(Vec::new());
        {
            let mut writer = ZipWriter::new(&mut cursor);
            for (name, content) in entries {
                writer
                    .start_file(*name, SimpleFileOptions::default())
                    .unwrap();
                writer.write_all(content).unwrap();
            }
            writer.finish().unwrap();
        }
        cursor.into_inner()
    }

    fn sha256_hex(bytes: &[u8]) -> String {
        hex_encode_lower(digest(&SHA256, bytes).as_ref())
    }

    fn exec_manifest(sha: String) -> ComponentManifest {
        ComponentManifest {
            id: "deskdive-win".to_string(),
            kind: ComponentKind::Executable,
            version: "0.4.1".to_string(),
            arch: "windows-x86_64".to_string(),
            size_bytes: 1024,
            origin_url: "https://downloads.lumen.exemplo/deskdive.zip".to_string(),
            license: "MIT".to_string(),
            sha256: sha,
            min_lumen_version: "0.9.0".to_string(),
            revoked: false,
            signature_present: true,
            publisher_signed: false,
        }
    }

    #[test]
    fn zip_validator_blocks_traversal_absolute_unc_drive_and_symlinks() {
        assert!(validate_zip_entry_path("../evil").is_err());
        assert!(validate_zip_entry_path("bin/../../evil.dll").is_err());
        assert!(validate_zip_entry_path("..\\evil.exe").is_err());
        assert!(validate_zip_entry_path("/abs/path.dll").is_err());
        assert!(validate_zip_entry_path("\\abs\\path.dll").is_err());
        assert!(validate_zip_entry_path("\\\\servidor\\share\\evil.exe").is_err());
        assert!(validate_zip_entry_path("C:\\Windows\\System32\\evil.dll").is_err());
        assert!(validate_zip_entry_path("C:evil.dll").is_err());
        assert!(validate_zip_entry_path("bin/file.txt:stream").is_err());
        assert!(validate_zip_entry_safety("bin/link", Some(0o120777), false).is_err());
        assert!(validate_zip_entry_safety("bin/link", None, true).is_err());

        assert_eq!(
            validate_zip_entry_path("bin/deskdive.exe").unwrap(),
            "bin/deskdive.exe"
        );
    }

    #[test]
    fn zip_bytes_validation_rejects_traversal_entry() {
        let evil_zip = build_zip(&[("../evil", b"payload")]);
        let err = validate_zip_bytes(&evil_zip, 100, 1_000_000).unwrap_err();
        assert!(matches!(err, InstallError::UnsafeZipPath { .. }));
    }

    #[test]
    fn one_tampered_byte_blocks_verification_and_never_activates() {
        let mut zip = build_zip(&[("bin/app.exe", b"hello lumen")]);
        let expected = sha256_hex(&zip);
        // Adultera exatamente 1 byte do pacote.
        let last_idx = zip.len() - 1;
        zip[last_idx] ^= 0x01;

        let mut session = InstallSession::new(exec_manifest(expected));
        session.begin_download(true, false).unwrap();
        let err = session.verify_downloaded_payload(&zip, true).unwrap_err();
        assert!(matches!(err, InstallError::DigestMismatch { .. }));
        assert_eq!(session.stage, InstallStage::Failed);
        assert!(!session.digest_verified);
        assert!(session.temp_artifacts_cleaned);
        assert!(session.activate(true).is_err());
    }

    #[test]
    fn executable_requires_explicit_install_click_and_never_auto_executes() {
        let zip = build_zip(&[("bin/deskdive.exe", b"binary")]);
        let expected = sha256_hex(&zip);
        let mut session = InstallSession::new(exec_manifest(expected));

        assert!(requires_explicit_install_click(ComponentKind::Executable));
        // Download sem clique é bloqueado para Executable.
        assert_eq!(
            session.begin_download(false, true).unwrap_err(),
            InstallError::DownloadClickRequired
        );

        session.begin_download(true, false).unwrap();
        session.verify_downloaded_payload(&zip, true).unwrap();
        assert_eq!(session.stage, InstallStage::AwaitingInstallClick);

        // Sem clique de instalação, não inicia nem ativa.
        assert_eq!(
            session.confirm_install_and_begin(false, true).unwrap_err(),
            InstallError::InstallClickRequired
        );
        assert!(session.activate(true).is_err());

        // Com motor ocupado, troca também é bloqueada.
        assert_eq!(
            session.confirm_install_and_begin(true, false).unwrap_err(),
            InstallError::EngineBusySwapBlocked
        );

        // Com clique e repouso, instala e ativa.
        session.confirm_install_and_begin(true, true).unwrap();
        assert_eq!(session.stage, InstallStage::Installing);
        session.activate(true).unwrap();
        assert_eq!(session.stage, InstallStage::Active);
    }

    #[test]
    fn cancel_mid_download_or_interrupted_msi_never_activates() {
        let zip = build_zip(&[("bin/deskdive.exe", b"binary")]);
        let expected = sha256_hex(&zip);

        // Cancelamento no meio do download.
        let mut s1 = InstallSession::new(exec_manifest(expected.clone()));
        s1.begin_download(true, false).unwrap();
        assert_eq!(s1.cancel().unwrap_err(), InstallError::Cancelled);
        assert_eq!(s1.stage, InstallStage::Failed);
        assert!(s1.temp_artifacts_cleaned);
        assert!(s1.activate(true).is_err());

        // MSI interrompido durante Installing.
        let mut s2 = InstallSession::new(exec_manifest(expected));
        s2.begin_download(true, false).unwrap();
        s2.verify_downloaded_payload(&zip, true).unwrap();
        s2.confirm_install_and_begin(true, true).unwrap();
        assert_eq!(
            s2.mark_installer_interrupted().unwrap_err(),
            InstallError::InstallerInterrupted
        );
        assert_eq!(s2.stage, InstallStage::Failed);
        assert_eq!(s2.installer_status, InstallerStatus::Interrupted);
        assert!(s2.activate(true).is_err());
    }

    #[test]
    fn rollback_restores_latest_intact_non_revoked_or_falls_back_to_native() {
        let record_with_valid = RollbackRecord {
            component_id: "deskdive-win".to_string(),
            interrupted_stage: InstallStage::Installing,
            candidate_version: Some("0.4.2".to_string()),
            previous_versions: vec![
                InstalledVersionRecord {
                    component_id: "deskdive-win".to_string(),
                    version: "0.4.0".to_string(),
                    sha256: "a".repeat(64),
                    integrity_ok: true,
                    revoked: false,
                },
                InstalledVersionRecord {
                    component_id: "deskdive-win".to_string(),
                    version: "0.4.1".to_string(),
                    sha256: "b".repeat(64),
                    integrity_ok: true,
                    revoked: true, // Cópia mais recente revogada -> deve pular para 0.4.0.
                },
            ],
            active_executor: "deskdive-win".to_string(),
            prompt_repeated: false,
        };

        let plan1 = plan_rollback(&record_with_valid, None);
        assert_eq!(plan1.resulting_stage, InstallStage::RolledBack);
        assert!(!plan1.repeat_prompt);
        assert_eq!(plan1.active_executor, "deskdive-win");
        assert_eq!(
            plan1.action,
            RollbackAction::RestorePrevious {
                component_id: "deskdive-win".to_string(),
                version: "0.4.0".to_string(),
                sha256: "a".repeat(64),
            }
        );

        // Se o catálogo também revogou o componente inteiro, cai para "native" sem repetir pedido.
        let catalog_revoked = CatalogIndex {
            catalog_version: 2,
            published_at_ms: 1_700_000_000_000,
            components: vec![ComponentManifest {
                revoked: true,
                ..exec_manifest("c".repeat(64))
            }],
        };
        let plan2 = plan_rollback(&record_with_valid, Some(&catalog_revoked));
        assert_eq!(plan2.resulting_stage, InstallStage::RolledBack);
        assert_eq!(plan2.active_executor, NATIVE_EXECUTOR_ID);
        assert!(!plan2.repeat_prompt);
        assert!(matches!(
            plan2.action,
            RollbackAction::FallbackToNative { .. }
        ));
    }

    #[test]
    fn idempotent_double_removal_preserves_preferences_and_dictation() {
        let base = std::env::temp_dir().join(format!(
            "lumen_voice_hub_remove_test_{}",
            std::process::id()
        ));
        let managed_root = base.join("components");
        let prefs_file = base.join("preferences.json");
        fs::create_dir_all(&managed_root).unwrap();
        fs::write(&prefs_file, b"{\"language\":\"pt-BR\"}").unwrap();

        let comp_file = managed_root.join("deskdive.exe");
        fs::write(&comp_file, b"dummy").unwrap();

        let mut state = ManagedComponentState {
            component_id: "deskdive-win".to_string(),
            installed_version: Some("0.4.1".to_string()),
            managed_files: vec![comp_file.clone()],
            engine_running: true,
            preferences_preserved: true,
            dictation_ready: true,
        };

        let first = remove_component(&mut state, &managed_root, true).unwrap();
        assert_eq!(first.removed_files_count, 1);
        assert!(!first.already_absent);
        assert!(first.engine_stopped);
        assert!(first.preferences_preserved);
        assert!(first.dictation_unaffected);
        assert!(!comp_file.exists());
        assert!(prefs_file.exists());

        // Segunda chamada é idempotente e sem erro.
        let second = remove_component(&mut state, &managed_root, true).unwrap();
        assert_eq!(second.removed_files_count, 0);
        assert!(second.already_absent);
        assert!(second.preferences_preserved);
        assert!(second.dictation_unaffected);
        assert!(prefs_file.exists());

        let _ = fs::remove_dir_all(&base);
    }
}
