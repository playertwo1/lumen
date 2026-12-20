//! Registro honesto e avaliação por modo do Freefall Windows (AV10.4).
//!
//! Referência auditada: `walidboulanouar/freefall` revisão `67d3757` (`v0.3.0`, `MIT`),
//! cliente Windows headless (`clients/windows/`). Avalia `guide`, `dry-run` e
//! `background` separadamente sem presumir paridade com macOS e bloqueia execução
//! não mediada (Esc duplo, captura integral padrão e saída zero em cancelamento).

use serde::{Deserialize, Serialize};

use super::contract::{
    validate_step_request, AutomationEngine, CancelReceipt, ContractError, EngineCapabilities,
    EngineId, HomologationStatus, ShutdownReceipt, SimulationPlan, StepRequest, TargetBinding,
    ValidatedStep,
};

pub const FREEFALL_REPO: &str = "walidboulanouar/freefall";
pub const FREEFALL_REVISION: &str = "67d375713405aab12cea4bc5eadab121d822af71";
pub const FREEFALL_SHORT_REVISION: &str = "67d3757";
pub const FREEFALL_VERSION: &str = "0.3.0";
pub const FREEFALL_LICENSE: &str = "MIT";
pub const FREEFALL_AUTHENTICODE_SIGNED: bool = false;

/// Modos individuais avaliados no cliente Windows headless do Freefall.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FreefallModeKind {
    DryRun,
    Guide,
    Background,
    Drive,
}

/// Bloqueios explícitos encontrados na revisão `67d3757` do Freefall.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FreefallBlocker {
    DoubleEscKillSwitch,
    DefaultFullScreenCapture,
    ZeroExitCodeOnCancel,
    MissingWindowsGuideOverlay,
    HeadlessDriveRefused,
    UnsignedAuthenticodeBinary,
    PendingLoopbackIsolationProof,
}

impl FreefallBlocker {
    pub const fn code(self) -> &'static str {
        match self {
            Self::DoubleEscKillSwitch => "double_esc_kill_switch",
            Self::DefaultFullScreenCapture => "default_full_screen_capture",
            Self::ZeroExitCodeOnCancel => "zero_exit_code_on_cancel",
            Self::MissingWindowsGuideOverlay => "missing_windows_guide_overlay",
            Self::HeadlessDriveRefused => "headless_drive_refused",
            Self::UnsignedAuthenticodeBinary => "unsigned_authenticode_binary",
            Self::PendingLoopbackIsolationProof => "pending_loopback_isolation_proof",
        }
    }

    pub const fn summary(self) -> &'static str {
        match self {
            Self::DoubleEscKillSwitch => {
                "Freefall usa Esc duplo em 1 s; o Lumen exige Esc único imediato central"
            }
            Self::DefaultFullScreenCapture => {
                "sem --private APP o Freefall usa CaptureScope::FullScreen por padrão"
            }
            Self::ZeroExitCodeOnCancel => {
                "clients/core/src/runner.rs devolve exit code 0 em cancelamento por Esc"
            }
            Self::MissingWindowsGuideOverlay => {
                "cliente Windows headless 67d3757 não implementa overlay gráfico para --mode guide"
            }
            Self::HeadlessDriveRefused => {
                "cliente Windows headless 67d3757 recusa --mode drive por falta de UI de consentimento"
            }
            Self::UnsignedAuthenticodeBinary => {
                "binário Windows v0.3.0 sem assinatura Authenticode nem catálogo assinado"
            }
            Self::PendingLoopbackIsolationProof => {
                "aguarda prova no Windows com desktop falso, loopback autenticado e alvo privado"
            }
        }
    }
}

/// Resultado granular de cada modo avaliado no Freefall Windows.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FreefallModeEvaluation {
    pub mode: FreefallModeKind,
    pub status: HomologationStatus,
    pub macos_parity_assumed: bool,
    pub reason: String,
}

/// Adaptador do Freefall em avaliação (AV10.4).
#[derive(Debug, Clone)]
pub struct FreefallEngine {
    version: String,
    installed: bool,
    mediation_proven: bool,
}

impl Default for FreefallEngine {
    fn default() -> Self {
        Self::new(false)
    }
}

impl FreefallEngine {
    pub fn new(installed: bool) -> Self {
        Self {
            version: FREEFALL_VERSION.to_string(),
            installed,
            mediation_proven: false,
        }
    }

    pub const fn is_installed(&self) -> bool {
        self.installed
    }

    pub const fn revision(&self) -> &'static str {
        FREEFALL_SHORT_REVISION
    }

    pub const fn license(&self) -> &'static str {
        FREEFALL_LICENSE
    }

    pub const fn authenticode_signed(&self) -> bool {
        FREEFALL_AUTHENTICODE_SIGNED
    }

    /// Avalia `dry-run`, `guide`, `background` e `drive` separadamente, sem presumir paridade macOS.
    pub fn mode_evaluations(&self) -> Vec<FreefallModeEvaluation> {
        vec![
            FreefallModeEvaluation {
                mode: FreefallModeKind::DryRun,
                status: HomologationStatus::PendingIsolationProof,
                macos_parity_assumed: false,
                reason: "dry-run não muta o desktop no 67d3757, mas exige prova com loopback, alvo privado e verificação independente contra exit code 0".to_string(),
            },
            FreefallModeEvaluation {
                mode: FreefallModeKind::Guide,
                status: HomologationStatus::Incompatible,
                macos_parity_assumed: false,
                reason: FreefallBlocker::MissingWindowsGuideOverlay.summary().to_string(),
            },
            FreefallModeEvaluation {
                mode: FreefallModeKind::Background,
                status: HomologationStatus::PendingIsolationProof,
                macos_parity_assumed: false,
                reason: "background.rs usa UIA e WM_* apenas para TargetBinding privado e recusa modificadores; falta prova real no Windows com Esc único".to_string(),
            },
            FreefallModeEvaluation {
                mode: FreefallModeKind::Drive,
                status: HomologationStatus::Incompatible,
                macos_parity_assumed: false,
                reason: FreefallBlocker::HeadlessDriveRefused.summary().to_string(),
            },
        ]
    }

    /// Lista bloqueios ativos que impedem execução direta sem mediação.
    pub fn blockers(&self) -> Vec<FreefallBlocker> {
        let mut items = vec![
            FreefallBlocker::DoubleEscKillSwitch,
            FreefallBlocker::DefaultFullScreenCapture,
            FreefallBlocker::ZeroExitCodeOnCancel,
            FreefallBlocker::MissingWindowsGuideOverlay,
            FreefallBlocker::HeadlessDriveRefused,
            FreefallBlocker::UnsignedAuthenticodeBinary,
        ];
        if !self.mediation_proven {
            items.push(FreefallBlocker::PendingLoopbackIsolationProof);
        }
        items
    }

    /// Consulta o estado específico de um modo (`guide`, `dry-run`, `background`, `drive`).
    pub fn status_for_mode(&self, mode: FreefallModeKind) -> HomologationStatus {
        self.mode_evaluations()
            .into_iter()
            .find(|item| item.mode == mode)
            .map(|item| item.status)
            .unwrap_or(HomologationStatus::Incompatible)
    }

    fn blocker_messages(&self) -> Vec<String> {
        self.blockers()
            .into_iter()
            .map(|b| format!("{}: {}", b.code(), b.summary()))
            .collect()
    }
}

impl AutomationEngine for FreefallEngine {
    fn id(&self) -> EngineId {
        EngineId::Freefall
    }

    fn version(&self) -> &str {
        &self.version
    }

    fn capabilities(&self) -> EngineCapabilities {
        // Enquanto não houver mediação provada para Esc único, --private obrigatório
        // e distinção independente de cancelamento, nenhuma capacidade executa.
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
        let _validated = validate_step_request(request, binding)?;
        Err(ContractError::NotHomologated {
            engine: EngineId::Freefall,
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
            engine: EngineId::Freefall,
            status: self.homologation_status(),
            blockers: self.blocker_messages(),
        })
    }

    fn cancel(&mut self, session_id: &str) -> Result<CancelReceipt, ContractError> {
        if session_id.trim().is_empty() {
            return Err(ContractError::InvalidSessionId);
        }
        Ok(CancelReceipt {
            engine_id: EngineId::Freefall,
            session_id: session_id.to_string(),
            stopped: true,
            released_input: true,
        })
    }

    fn shutdown(&mut self) -> Result<ShutdownReceipt, ContractError> {
        Ok(ShutdownReceipt {
            engine_id: EngineId::Freefall,
            residual_processes: 0,
            clean: true,
        })
    }
}
