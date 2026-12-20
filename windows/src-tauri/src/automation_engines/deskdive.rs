//! Registro honesto e guarda de isolamento do DeskDive (AV10.3).
//!
//! Referência auditada: `lymvista/DeskDive` revisão `b1b87d6` (`v0.4.1`, `MIT OR Apache-2.0`).
//! Enquanto o processo não provar isolamento em 1 passo por autorização sem
//! `DesktopClaim`, sem microfone próprio e sem servidor MCP/uplink, o executor
//! permanece bloqueado (sem bypass).

use serde::{Deserialize, Serialize};

use super::contract::{
    validate_step_request, AutomationEngine, CancelReceipt, ContractError, EngineCapabilities,
    EngineId, HomologationStatus, ShutdownReceipt, SimulationPlan, StepRequest, TargetBinding,
    ValidatedStep,
};

pub const DESKDIVE_REPO: &str = "lymvista/DeskDive";
pub const DESKDIVE_REVISION: &str = "b1b87d6e89bda2c56e8cc65ac1897bc49fd29f28";
pub const DESKDIVE_SHORT_REVISION: &str = "b1b87d6";
pub const DESKDIVE_VERSION: &str = "0.4.1";
pub const DESKDIVE_LICENSE: &str = "MIT OR Apache-2.0";
pub const DESKDIVE_AUTHENTICODE_SIGNED: bool = false;

/// Bloqueios objetivos observados na revisão `b1b87d6` do DeskDive.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DeskDiveBlocker {
    DesktopClaimSecondController,
    OwnMicrophoneCapture,
    McpAndUplinkServer,
    PlaintextCredentialsFile,
    UnsignedAuthenticodeBinary,
    PendingSingleStepIsolationProof,
}

impl DeskDiveBlocker {
    pub const fn code(self) -> &'static str {
        match self {
            Self::DesktopClaimSecondController => "desktop_claim_second_controller",
            Self::OwnMicrophoneCapture => "own_microphone_capture",
            Self::McpAndUplinkServer => "mcp_and_uplink_server",
            Self::PlaintextCredentialsFile => "plaintext_credentials_file",
            Self::UnsignedAuthenticodeBinary => "unsigned_authenticode_binary",
            Self::PendingSingleStepIsolationProof => "pending_single_step_isolation_proof",
        }
    }

    pub const fn summary(self) -> &'static str {
        match self {
            Self::DesktopClaimSecondController => {
                "DesktopClaim (runtime.lock) mantém daemon residente como segundo controlador"
            }
            Self::OwnMicrophoneCapture => {
                "src/audio (wasapi/cpal) abre captura própria concorrente ao microfone único do Lumen"
            }
            Self::McpAndUplinkServer => {
                "src/mcp.rs, src/daemon/uplink.rs e src/connect expõem controle remoto/MCP externo"
            }
            Self::PlaintextCredentialsFile => {
                "src/config/credentials.rs grava segredos em arquivo fora do Credential Manager"
            }
            Self::UnsignedAuthenticodeBinary => {
                "binário Windows v0.4.1 sem assinatura Authenticode nem catálogo assinado"
            }
            Self::PendingSingleStepIsolationProof => {
                "falta prova em janela descartável de 1 passo por autorização, troca de alvo, pausa física e cancelamento"
            }
        }
    }
}

/// Avaliação honesta por capacidade do DeskDive.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DeskDiveCapabilityAudit {
    pub capability: String,
    pub status: HomologationStatus,
    pub reason: String,
}

/// Adaptador do DeskDive em avaliação (AV10.3).
///
/// Sem prova de isolamento completa, `validate_step` e `simulate` recusam
/// cruzar para execução real sem nenhum fallback silencioso ou bypass.
#[derive(Debug, Clone)]
pub struct DeskDiveEngine {
    version: String,
    installed: bool,
    isolation_proven: bool,
}

impl Default for DeskDiveEngine {
    fn default() -> Self {
        Self::new(false)
    }
}

impl DeskDiveEngine {
    pub fn new(installed: bool) -> Self {
        Self {
            version: DESKDIVE_VERSION.to_string(),
            installed,
            isolation_proven: false,
        }
    }

    pub const fn is_installed(&self) -> bool {
        self.installed
    }

    pub const fn revision(&self) -> &'static str {
        DESKDIVE_SHORT_REVISION
    }

    pub const fn license(&self) -> &'static str {
        DESKDIVE_LICENSE
    }

    pub const fn authenticode_signed(&self) -> bool {
        DESKDIVE_AUTHENTICODE_SIGNED
    }

    /// Lista todos os bloqueios ativos que impedem a homologação atual.
    pub fn blockers(&self) -> Vec<DeskDiveBlocker> {
        let mut items = vec![
            DeskDiveBlocker::DesktopClaimSecondController,
            DeskDiveBlocker::OwnMicrophoneCapture,
            DeskDiveBlocker::McpAndUplinkServer,
            DeskDiveBlocker::PlaintextCredentialsFile,
            DeskDiveBlocker::UnsignedAuthenticodeBinary,
        ];
        if !self.isolation_proven {
            items.push(DeskDiveBlocker::PendingSingleStepIsolationProof);
        }
        items
    }

    /// Relatório granular por capacidade exigido pela AV10.3.
    pub fn capability_audit(&self) -> Vec<DeskDiveCapabilityAudit> {
        vec![
            DeskDiveCapabilityAudit {
                capability: "accessibility_win32_single_step".to_string(),
                status: HomologationStatus::PendingIsolationProof,
                reason: "aguarda prova em janela descartável de 1 passo por autorização e cancelamento antes do passo 2".to_string(),
            },
            DeskDiveCapabilityAudit {
                capability: "central_cancel_and_physical_takeover".to_string(),
                status: HomologationStatus::PendingIsolationProof,
                reason: "ReviewApproval e AwaitingPhysicalInput precisam provar parada imediata sem daemon residente".to_string(),
            },
            DeskDiveCapabilityAudit {
                capability: "independent_verify".to_string(),
                status: HomologationStatus::PendingIsolationProof,
                reason: "Verify::Os aguarda comparação equivalente contra verificação nativa do Lumen".to_string(),
            },
            DeskDiveCapabilityAudit {
                capability: "daemon_desktop_claim".to_string(),
                status: HomologationStatus::Incompatible,
                reason: DeskDiveBlocker::DesktopClaimSecondController.summary().to_string(),
            },
            DeskDiveCapabilityAudit {
                capability: "own_microphone_speech".to_string(),
                status: HomologationStatus::Incompatible,
                reason: DeskDiveBlocker::OwnMicrophoneCapture.summary().to_string(),
            },
            DeskDiveCapabilityAudit {
                capability: "mcp_server_and_uplink".to_string(),
                status: HomologationStatus::Incompatible,
                reason: DeskDiveBlocker::McpAndUplinkServer.summary().to_string(),
            },
            DeskDiveCapabilityAudit {
                capability: "credentials_storage".to_string(),
                status: HomologationStatus::Incompatible,
                reason: DeskDiveBlocker::PlaintextCredentialsFile.summary().to_string(),
            },
        ]
    }

    fn blocker_messages(&self) -> Vec<String> {
        self.blockers()
            .into_iter()
            .map(|b| format!("{}: {}", b.code(), b.summary()))
            .collect()
    }
}

impl AutomationEngine for DeskDiveEngine {
    fn id(&self) -> EngineId {
        EngineId::DeskDive
    }

    fn version(&self) -> &str {
        &self.version
    }

    fn capabilities(&self) -> EngineCapabilities {
        // Nenhuma capacidade executável fica liberada enquanto houver bloqueio de isolamento.
        EngineCapabilities {
            api_internal: false,
            authorized_browser: false,
            accessibility: false,
            background_no_focus: false,
            visual_guide: false,
            simulation_dry_run: false,
            isolated_single_step: false,
            central_cancel: false,
            independent_verify: false,
        }
    }

    fn homologation_status(&self) -> HomologationStatus {
        HomologationStatus::PendingIsolationProof
    }

    fn validate_step(
        &self,
        request: &StepRequest,
        binding: Option<&TargetBinding>,
    ) -> Result<ValidatedStep, ContractError> {
        // 1. Contrato de fronteira sempre roda primeiro para rejeitar versão/verbo/alvo inválido.
        let _validated = validate_step_request(request, binding)?;
        // 2. Bloqueio explícito enquanto o isolamento não estiver provado (zero bypass).
        Err(ContractError::NotHomologated {
            engine: EngineId::DeskDive,
            status: self.homologation_status(),
            blockers: self.blocker_messages(),
        })
    }

    fn simulate(
        &self,
        request: &StepRequest,
        binding: Option<&TargetBinding>,
    ) -> Result<SimulationPlan, ContractError> {
        let _validated = validate_step_request(request, binding)?;
        Err(ContractError::NotHomologated {
            engine: EngineId::DeskDive,
            status: self.homologation_status(),
            blockers: self.blocker_messages(),
        })
    }

    fn cancel(&mut self, session_id: &str) -> Result<CancelReceipt, ContractError> {
        if session_id.trim().is_empty() {
            return Err(ContractError::InvalidSessionId);
        }
        Ok(CancelReceipt {
            engine_id: EngineId::DeskDive,
            session_id: session_id.to_string(),
            stopped: true,
            released_input: true,
        })
    }

    fn shutdown(&mut self) -> Result<ShutdownReceipt, ContractError> {
        Ok(ShutdownReceipt {
            engine_id: EngineId::DeskDive,
            residual_processes: 0,
            clean: true,
        })
    }
}
