//! Contrato versionado dos motores de automação intercambiáveis (AV10.1).
//!
//! Separa o provedor de inteligência do executor local, define capacidades,
//! risco fixo por verbo e validação estrita na fronteira antes de qualquer
//! chamada a adaptadores nativos ou externos.

use serde::{Deserialize, Serialize};
use std::fmt;

/// Versão atual do contrato entre o Lumen e os motores de automação.
pub const CONTRACT_VERSION: u32 = 1;

/// Limite máximo de passos por aprovação explícita do dono (`motores.md`).
pub const MAX_STEPS_PER_APPROVAL: u8 = 8;

/// Prazo máximo aceito para um passo isolado (60 segundos).
pub const MAX_STEP_TIMEOUT_MS: u64 = 60_000;

/// Identificadores estáveis dos motores conhecidos pelo Lumen.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EngineId {
    Native,
    DeskDive,
    Freefall,
}

impl EngineId {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Native => "native",
            Self::DeskDive => "deskdive",
            Self::Freefall => "freefall",
        }
    }
}

impl fmt::Display for EngineId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// Preferência configurável no Hub para escolha do executor (AV10.5).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum EnginePreference {
    #[default]
    Automatic,
    Native,
    DeskDive,
    Freefall,
}

/// Modos de operação previstos na camada de voz e automação (`motores.md`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExecutionMode {
    ShowGuide,
    Simulate,
    Execute,
    Background,
    Automatic,
}

/// Estado honesto de homologação de um motor ou capacidade (AV10.1–AV10.4).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HomologationStatus {
    Homologated,
    PendingIsolationProof,
    Incompatible,
}

/// Risco fixo registrado no catálogo de ferramentas, nunca escolhido pelo modelo.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FixedRisk {
    Low,
    Medium,
    High,
}

/// Matriz booleana de capacidades declaradas por um motor (AV10.1).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct EngineCapabilities {
    pub api_internal: bool,
    pub authorized_browser: bool,
    pub accessibility: bool,
    pub background_no_focus: bool,
    pub visual_guide: bool,
    pub simulation_dry_run: bool,
    pub isolated_single_step: bool,
    pub central_cancel: bool,
    pub independent_verify: bool,
}

impl EngineCapabilities {
    /// Informa se a matriz cobre os requisitos mínimos do modo pedido.
    pub const fn supports_mode(&self, mode: ExecutionMode) -> bool {
        if !self.central_cancel || !self.independent_verify {
            return false;
        }
        match mode {
            ExecutionMode::ShowGuide => self.visual_guide,
            ExecutionMode::Simulate => self.simulation_dry_run,
            ExecutionMode::Execute => {
                self.isolated_single_step
                    && (self.api_internal || self.authorized_browser || self.accessibility)
            }
            ExecutionMode::Background => self.background_no_focus && self.isolated_single_step,
            ExecutionMode::Automatic => {
                self.api_internal || self.authorized_browser || self.accessibility
            }
        }
    }
}

/// Verbos canônicos aceitos pelo contrato. Verbos arbitrários ou shell são rejeitados.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StepVerb {
    QueryInternalApi,
    InspectAccessibility,
    NavigateAuthorizedTab,
    FocusWindow,
    Click,
    TypeText,
    PressShortcut,
    HighlightGuide,
    SimulatePlan,
}

impl StepVerb {
    /// Converte o identificador textual do verbo para a variante canônica.
    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim() {
            "query_internal_api" => Some(Self::QueryInternalApi),
            "inspect_accessibility" => Some(Self::InspectAccessibility),
            "navigate_authorized_tab" => Some(Self::NavigateAuthorizedTab),
            "focus_window" => Some(Self::FocusWindow),
            "click" => Some(Self::Click),
            "type_text" => Some(Self::TypeText),
            "press_shortcut" => Some(Self::PressShortcut),
            "highlight_guide" => Some(Self::HighlightGuide),
            "simulate_plan" => Some(Self::SimulatePlan),
            _ => None,
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::QueryInternalApi => "query_internal_api",
            Self::InspectAccessibility => "inspect_accessibility",
            Self::NavigateAuthorizedTab => "navigate_authorized_tab",
            Self::FocusWindow => "focus_window",
            Self::Click => "click",
            Self::TypeText => "type_text",
            Self::PressShortcut => "press_shortcut",
            Self::HighlightGuide => "highlight_guide",
            Self::SimulatePlan => "simulate_plan",
        }
    }

    /// Risco mínimo fixo no registro para o verbo; o pedido nunca pode rebaixar este nível.
    pub const fn minimum_fixed_risk(self) -> FixedRisk {
        match self {
            Self::QueryInternalApi
            | Self::InspectAccessibility
            | Self::HighlightGuide
            | Self::SimulatePlan => FixedRisk::Low,
            Self::NavigateAuthorizedTab
            | Self::FocusWindow
            | Self::Click
            | Self::TypeText
            | Self::PressShortcut => FixedRisk::Medium,
        }
    }

    /// Indica se o verbo exige alvo de janela Windows válido (`pid > 0` e `hwnd > 0`).
    pub const fn requires_window_target(self) -> bool {
        !matches!(self, Self::QueryInternalApi | Self::SimulatePlan)
    }

    /// Indica se o verbo provoca mutação no desktop quando executado fora de simulação.
    pub const fn mutates_desktop(self) -> bool {
        matches!(
            self,
            Self::NavigateAuthorizedTab
                | Self::FocusWindow
                | Self::Click
                | Self::TypeText
                | Self::PressShortcut
        )
    }
}

/// Vínculo imutável de alvo associado ao turno atual.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TargetBinding {
    pub session_id: String,
    pub turn_id: String,
    pub target_pid: u32,
    pub target_hwnd: u64,
    pub process_start_time: u64,
}

/// Pedido estruturado de um único passo antes de cruzar a fronteira do adaptador.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StepRequest {
    pub contract_version: u32,
    pub session_id: String,
    pub turn_id: String,
    pub verb: String,
    pub target_pid: u32,
    pub target_hwnd: u64,
    pub timeout_ms: u64,
    pub fixed_risk: FixedRisk,
}

/// Pedido validado na fronteira, pronto para avaliação pelo adaptador.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ValidatedStep {
    pub contract_version: u32,
    pub session_id: String,
    pub turn_id: String,
    pub verb: StepVerb,
    pub target_pid: u32,
    pub target_hwnd: u64,
    pub timeout_ms: u64,
    pub fixed_risk: FixedRisk,
}

/// Resposta devolvida por um adaptador após simulação ou execução isolada.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AdapterResponse {
    pub observed_pid: u32,
    pub observed_hwnd: u64,
    pub actions_executed: u8,
    pub extra_actions_detected: bool,
    pub elapsed_ms: u64,
    pub post_condition_verified: bool,
    pub cancelled: bool,
}

/// Plano não mutável produzido por `simulate`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SimulationPlan {
    pub engine_id: EngineId,
    pub verb: StepVerb,
    pub mutates: bool,
    pub route_reason: String,
    pub estimated_risk: FixedRisk,
}

/// Comprovante de cancelamento centralizado.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CancelReceipt {
    pub engine_id: EngineId,
    pub session_id: String,
    pub stopped: bool,
    pub released_input: bool,
}

/// Comprovante de encerramento limpo sem processos auxiliares órfãos.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ShutdownReceipt {
    pub engine_id: EngineId,
    pub residual_processes: u32,
    pub clean: bool,
}

/// Erros explícitos da fronteira do contrato e do controle de homologação.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ContractError {
    UnsupportedVersion {
        expected: u32,
        actual: u32,
    },
    InvalidSessionId,
    InvalidTurnId,
    UnknownVerb {
        verb: String,
    },
    InvalidTimeout {
        timeout_ms: u64,
    },
    RiskDowngrade {
        required: FixedRisk,
        provided: FixedRisk,
    },
    TamperedTarget {
        reason: String,
    },
    ExtraActionBlocked {
        actions_executed: u8,
    },
    LateResponse {
        timeout_ms: u64,
        elapsed_ms: u64,
    },
    UnverifiedEffect,
    NotHomologated {
        engine: EngineId,
        status: HomologationStatus,
        blockers: Vec<String>,
    },
    CapabilityUnsupported {
        engine: EngineId,
        capability: String,
    },
}

impl fmt::Display for ContractError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnsupportedVersion { expected, actual } => {
                write!(
                    f,
                    "versão de contrato incompatível (esperada {expected}, recebida {actual})"
                )
            }
            Self::InvalidSessionId => f.write_str("identificador de sessão vazio ou inválido"),
            Self::InvalidTurnId => f.write_str("identificador de turno vazio ou inválido"),
            Self::UnknownVerb { verb } => {
                write!(f, "verbo desconhecido ou não declarado: {verb}")
            }
            Self::InvalidTimeout { timeout_ms } => {
                write!(f, "prazo de execução inválido: {timeout_ms} ms")
            }
            Self::RiskDowngrade { required, provided } => {
                write!(
                    f,
                    "risco fixo adulterado: mínimo {required:?}, informado {provided:?}"
                )
            }
            Self::TamperedTarget { reason } => write!(f, "alvo adulterado: {reason}"),
            Self::ExtraActionBlocked { actions_executed } => {
                write!(
                    f,
                    "ação extra bloqueada pelo contrato ({actions_executed} ações reportadas)"
                )
            }
            Self::LateResponse {
                timeout_ms,
                elapsed_ms,
            } => write!(
                f,
                "resposta tardia descartada ({elapsed_ms} ms > limite {timeout_ms} ms)"
            ),
            Self::UnverifiedEffect => {
                f.write_str("efeito não confirmado por verificação independente")
            }
            Self::NotHomologated {
                engine,
                status,
                blockers,
            } => write!(
                f,
                "motor {engine} não homologado ({status:?}): {}",
                blockers.join("; ")
            ),
            Self::CapabilityUnsupported { engine, capability } => {
                write!(f, "motor {engine} não suporta a capacidade {capability}")
            }
        }
    }
}

impl std::error::Error for ContractError {}

fn is_safe_identifier(value: &str) -> bool {
    let trimmed = value.trim();
    !trimmed.is_empty()
        && trimmed.len() <= 128
        && trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b':'))
}

/// Valida o `StepRequest` na fronteira antes de qualquer envio ao adaptador (AV10.1).
///
/// Rejeita versão desconhecida, sessão/turno inválidos, verbo desconhecido,
/// prazo inválido, rebaixamento do risco fixo e alvo ausente ou adulterado.
pub fn validate_step_request(
    req: &StepRequest,
    binding: Option<&TargetBinding>,
) -> Result<ValidatedStep, ContractError> {
    if req.contract_version != CONTRACT_VERSION {
        return Err(ContractError::UnsupportedVersion {
            expected: CONTRACT_VERSION,
            actual: req.contract_version,
        });
    }
    if !is_safe_identifier(&req.session_id) {
        return Err(ContractError::InvalidSessionId);
    }
    if !is_safe_identifier(&req.turn_id) {
        return Err(ContractError::InvalidTurnId);
    }

    let verb = StepVerb::parse(&req.verb).ok_or_else(|| ContractError::UnknownVerb {
        verb: req.verb.clone(),
    })?;

    if req.timeout_ms == 0 || req.timeout_ms > MAX_STEP_TIMEOUT_MS {
        return Err(ContractError::InvalidTimeout {
            timeout_ms: req.timeout_ms,
        });
    }

    let min_risk = verb.minimum_fixed_risk();
    if req.fixed_risk < min_risk {
        return Err(ContractError::RiskDowngrade {
            required: min_risk,
            provided: req.fixed_risk,
        });
    }

    if verb.requires_window_target() && (req.target_pid == 0 || req.target_hwnd == 0) {
        return Err(ContractError::TamperedTarget {
            reason: "verbo de janela exige target_pid e target_hwnd válidos".to_string(),
        });
    }

    if let Some(expected) = binding {
        if req.session_id != expected.session_id || req.turn_id != expected.turn_id {
            return Err(ContractError::TamperedTarget {
                reason: "sessão ou turno diverge do vínculo do alvo".to_string(),
            });
        }
        if req.target_pid != expected.target_pid || req.target_hwnd != expected.target_hwnd {
            return Err(ContractError::TamperedTarget {
                reason: "PID ou HWND diverge do alvo vinculado ao turno".to_string(),
            });
        }
    }

    Ok(ValidatedStep {
        contract_version: req.contract_version,
        session_id: req.session_id.clone(),
        turn_id: req.turn_id.clone(),
        verb,
        target_pid: req.target_pid,
        target_hwnd: req.target_hwnd,
        timeout_ms: req.timeout_ms,
        fixed_risk: req.fixed_risk,
    })
}

/// Valida a resposta de um adaptador contra o passo aprovado (AV10.1).
///
/// Rejeita alvo adulterado na resposta, ação extra além de 1 passo,
/// resposta fora do prazo e ausência de verificação pós-condição.
pub fn validate_adapter_response(
    step: &ValidatedStep,
    response: &AdapterResponse,
) -> Result<(), ContractError> {
    if response.elapsed_ms > step.timeout_ms {
        return Err(ContractError::LateResponse {
            timeout_ms: step.timeout_ms,
            elapsed_ms: response.elapsed_ms,
        });
    }
    if response.extra_actions_detected || response.actions_executed > 1 {
        return Err(ContractError::ExtraActionBlocked {
            actions_executed: response.actions_executed,
        });
    }
    if step.verb.requires_window_target()
        && (response.observed_pid != step.target_pid || response.observed_hwnd != step.target_hwnd)
    {
        return Err(ContractError::TamperedTarget {
            reason: "executor respondeu sobre PID ou HWND diferente do vinculado".to_string(),
        });
    }
    if !response.cancelled && !response.post_condition_verified {
        return Err(ContractError::UnverifiedEffect);
    }
    Ok(())
}

/// Formata pares `(código, resumo)` de bloqueios no formato padronizado `"{code}: {summary}"`.
pub(super) fn format_blocker_messages<'a>(
    blockers: impl IntoIterator<Item = (&'a str, &'a str)>,
) -> Vec<String> {
    blockers
        .into_iter()
        .map(|(code, summary)| format!("{code}: {summary}"))
        .collect()
}

/// Valida o pedido na fronteira e recusa execução para motores ainda não homologados.
pub(super) fn reject_unhomologated_request<T>(
    engine: EngineId,
    status: HomologationStatus,
    blockers: Vec<String>,
    request: &StepRequest,
    binding: Option<&TargetBinding>,
) -> Result<T, ContractError> {
    // 1. Contrato de fronteira sempre roda primeiro para rejeitar versão/verbo/alvo inválido.
    let _validated = validate_step_request(request, binding)?;
    // 2. Bloqueio explícito enquanto o isolamento não estiver provado (zero bypass).
    Err(ContractError::NotHomologated {
        engine,
        status,
        blockers,
    })
}

/// Valida `session_id` não vazio e constrói um `CancelReceipt` limpo.
pub(super) fn build_clean_cancel_receipt(
    engine_id: EngineId,
    session_id: &str,
) -> Result<CancelReceipt, ContractError> {
    if session_id.trim().is_empty() {
        return Err(ContractError::InvalidSessionId);
    }
    Ok(CancelReceipt {
        engine_id,
        session_id: session_id.to_string(),
        stopped: true,
        released_input: true,
    })
}

/// Constrói um `ShutdownReceipt` limpo sem processos auxiliares residuais.
pub(super) fn build_clean_shutdown_receipt(engine_id: EngineId) -> ShutdownReceipt {
    ShutdownReceipt {
        engine_id,
        residual_processes: 0,
        clean: true,
    }
}

/// Contrato único que todo motor de automação (nativo ou externo) deve implementar.
pub trait AutomationEngine {
    fn id(&self) -> EngineId;
    fn version(&self) -> &str;
    fn capabilities(&self) -> EngineCapabilities;
    fn homologation_status(&self) -> HomologationStatus;
    fn validate_step(
        &self,
        request: &StepRequest,
        binding: Option<&TargetBinding>,
    ) -> Result<ValidatedStep, ContractError>;
    fn simulate(
        &self,
        request: &StepRequest,
        binding: Option<&TargetBinding>,
    ) -> Result<SimulationPlan, ContractError>;
    fn cancel(&mut self, session_id: &str) -> Result<CancelReceipt, ContractError>;
    fn shutdown(&mut self) -> Result<ShutdownReceipt, ContractError>;
}
