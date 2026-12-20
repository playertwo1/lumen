//! Escolha no Hub, seleção automática, troca segura e isolamento de processos (AV10.5–AV10.8).

use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::fmt;

use super::contract::{
    AutomationEngine, EngineCapabilities, EngineId, EnginePreference, ExecutionMode,
    HomologationStatus,
};
use super::deskdive::{DeskDiveEngine, DESKDIVE_LICENSE, DESKDIVE_REPO};
use super::freefall::{FreefallEngine, FREEFALL_LICENSE, FREEFALL_REPO};
use super::native::NativeEngine;

/// Destino declarado dos dados antes de iniciar qualquer execução (AV10.5–AV10.6).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DataDestination {
    LocalOnly,
    ConfiguredProvider,
}

/// Metadados e estado de elegibilidade de um motor no Hub (AV10.5).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EngineCandidate {
    pub id: EngineId,
    pub version: String,
    pub license: String,
    pub origin: String,
    pub size_bytes: Option<u64>,
    pub installed: bool,
    pub homologation_status: HomologationStatus,
    pub capabilities: EngineCapabilities,
    pub requires_external_provider: bool,
    pub privacy_safe: bool,
    pub extra_processes: u8,
}

/// Constrói o catálogo padrão em instalação limpa: apenas Lumen Nativo instalado e homologado.
pub fn default_clean_install_candidates() -> Vec<EngineCandidate> {
    let native = NativeEngine::default();
    let deskdive = DeskDiveEngine::default();
    let freefall = FreefallEngine::default();

    vec![
        EngineCandidate {
            id: native.id(),
            version: native.version().to_string(),
            license: "MIT".to_string(),
            origin: "lumen-builtin".to_string(),
            size_bytes: None,
            installed: true,
            homologation_status: native.homologation_status(),
            capabilities: native.capabilities(),
            requires_external_provider: false,
            privacy_safe: true,
            extra_processes: native.extra_processes_required(),
        },
        EngineCandidate {
            id: deskdive.id(),
            version: deskdive.version().to_string(),
            license: DESKDIVE_LICENSE.to_string(),
            origin: DESKDIVE_REPO.to_string(),
            size_bytes: None,
            installed: deskdive.is_installed(),
            homologation_status: deskdive.homologation_status(),
            capabilities: deskdive.capabilities(),
            requires_external_provider: false,
            privacy_safe: false,
            extra_processes: 1,
        },
        EngineCandidate {
            id: freefall.id(),
            version: freefall.version().to_string(),
            license: FREEFALL_LICENSE.to_string(),
            origin: FREEFALL_REPO.to_string(),
            size_bytes: None,
            installed: freefall.is_installed(),
            homologation_status: freefall.homologation_status(),
            capabilities: freefall.capabilities(),
            requires_external_provider: true,
            privacy_safe: false,
            extra_processes: 2,
        },
    ]
}

/// Pedido de seleção automática ou manual de motor (AV10.6).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SelectionRequest {
    pub preference: EnginePreference,
    pub mode: ExecutionMode,
    pub permission_granted: bool,
    pub requires_provider: bool,
    pub network_available: bool,
    pub privacy_local_only: bool,
}

/// Decisão transparente exibida antes de executar (AV10.6).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SelectionDecision {
    pub engine_id: EngineId,
    pub reason: String,
    pub data_destination: DataDestination,
    pub auto_download_triggered: bool,
    pub auto_service_enabled: bool,
}

/// Bloqueios de seleção — nunca baixam pacote nem trocam conta automaticamente.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SelectionError {
    PermissionDenied,
    ProviderUnavailableOffline {
        reason: String,
    },
    NotInstalled {
        engine: EngineId,
    },
    NotHomologated {
        engine: EngineId,
        status: HomologationStatus,
    },
    IncompatibleEngine {
        engine: EngineId,
        mode: ExecutionMode,
    },
    PrivacyBlocked {
        engine: EngineId,
    },
    NoCompatibleRoute {
        reason: String,
    },
}

impl fmt::Display for SelectionError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::PermissionDenied => {
                f.write_str("permissão de controle não concedida para o modo pedido")
            }
            Self::ProviderUnavailableOffline { reason } => write!(f, "{reason}"),
            Self::NotInstalled { engine } => {
                write!(
                    f,
                    "motor {engine} não está instalado; download exige clique"
                )
            }
            Self::NotHomologated { engine, status } => {
                write!(f, "motor {engine} bloqueado (estado {status:?})")
            }
            Self::IncompatibleEngine { engine, mode } => {
                write!(f, "motor {engine} não suporta o modo {mode:?}")
            }
            Self::PrivacyBlocked { engine } => {
                write!(f, "motor {engine} bloqueado pelas regras de privacidade")
            }
            Self::NoCompatibleRoute { reason } => write!(f, "{reason}"),
        }
    }
}

impl std::error::Error for SelectionError {}

fn check_candidate(
    candidate: &EngineCandidate,
    req: &SelectionRequest,
) -> Result<(), SelectionError> {
    if !candidate.installed {
        return Err(SelectionError::NotInstalled {
            engine: candidate.id,
        });
    }
    if candidate.homologation_status != HomologationStatus::Homologated {
        return Err(SelectionError::NotHomologated {
            engine: candidate.id,
            status: candidate.homologation_status,
        });
    }
    if !candidate.privacy_safe {
        return Err(SelectionError::PrivacyBlocked {
            engine: candidate.id,
        });
    }
    if req.privacy_local_only && candidate.requires_external_provider {
        return Err(SelectionError::PrivacyBlocked {
            engine: candidate.id,
        });
    }
    if !candidate.capabilities.supports_mode(req.mode) {
        return Err(SelectionError::IncompatibleEngine {
            engine: candidate.id,
            mode: req.mode,
        });
    }
    Ok(())
}

/// Seleciona o motor respeitando permissão, disponibilidade offline, privacidade,
/// homologação e preferência manual, dando prioridade ao nativo quando equivalente.
pub fn select_engine(
    req: &SelectionRequest,
    candidates: &[EngineCandidate],
) -> Result<SelectionDecision, SelectionError> {
    if !req.permission_granted {
        return Err(SelectionError::PermissionDenied);
    }

    if req.requires_provider && !req.network_available {
        return Err(SelectionError::ProviderUnavailableOffline {
            reason: "rede indisponível para o provedor configurado; bloqueado sem trocar de conta nem habilitar serviço".to_string(),
        });
    }

    let data_destination = if req.requires_provider {
        DataDestination::ConfiguredProvider
    } else {
        DataDestination::LocalOnly
    };

    match req.preference {
        EnginePreference::Native => {
            select_specific(EngineId::Native, req, candidates, data_destination)
        }
        EnginePreference::DeskDive => {
            select_specific(EngineId::DeskDive, req, candidates, data_destination)
        }
        EnginePreference::Freefall => {
            select_specific(EngineId::Freefall, req, candidates, data_destination)
        }
        EnginePreference::Automatic => {
            let mut eligible: Vec<&EngineCandidate> = candidates
                .iter()
                .filter(|c| check_candidate(c, req).is_ok())
                .collect();

            // Preferência estrita ao nativo quando equivalente e menor número de processos extras.
            eligible.sort_by_key(|c| (c.id != EngineId::Native, c.extra_processes));

            let chosen = eligible.into_iter().next().ok_or_else(|| {
                SelectionError::NoCompatibleRoute {
                    reason: "nenhum motor instalado e homologado atende ao modo pedido; aguardando decisão sem baixar pacotes".to_string(),
                }
            })?;

            let reason = if chosen.id == EngineId::Native {
                "Lumen Nativo escolhido automaticamente por equivalência e zero processos extras"
                    .to_string()
            } else {
                format!(
                    "motor {} escolhido automaticamente por capacidade",
                    chosen.id
                )
            };

            Ok(SelectionDecision {
                engine_id: chosen.id,
                reason,
                data_destination,
                auto_download_triggered: false,
                auto_service_enabled: false,
            })
        }
    }
}

fn select_specific(
    target: EngineId,
    req: &SelectionRequest,
    candidates: &[EngineCandidate],
    data_destination: DataDestination,
) -> Result<SelectionDecision, SelectionError> {
    let candidate = candidates
        .iter()
        .find(|c| c.id == target)
        .ok_or(SelectionError::NotInstalled { engine: target })?;

    check_candidate(candidate, req)?;

    Ok(SelectionDecision {
        engine_id: candidate.id,
        reason: format!("escolha manual respeitada para o motor {}", candidate.id),
        data_destination,
        auto_download_triggered: false,
        auto_service_enabled: false,
    })
}

/// Estado do último efeito conhecido antes de uma troca de motor (AV10.7).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LastEffectState {
    Idle,
    Confirmed,
    TimedOutUnknown,
    Cancelled,
}

/// Resultado de uma troca concluída com sessão limpa e sem herança de aprovações.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SwitchReceipt {
    pub previous_engine: EngineId,
    pub new_engine: EngineId,
    pub new_session_id: String,
    pub approvals_transferred: bool,
    pub credentials_transferred: bool,
    pub screens_transferred: bool,
    pub redispatch_unknown_effect_allowed: bool,
}

/// Erros da guarda de troca segura (AV10.7).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SwitchError {
    EffectInFlight,
    PreviousEngineDidNotStop { both_blocked: bool },
    UnreconciledTimeoutEffect,
    BothEnginesLocked,
}

impl fmt::Display for SwitchError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::EffectInFlight => {
                f.write_str("troca bloqueada no meio de um efeito ativo")
            }
            Self::PreviousEngineDidNotStop { .. } => f.write_str(
                "executor anterior não confirmou parada e liberação; ambos os motores foram bloqueados",
            ),
            Self::UnreconciledTimeoutEffect => f.write_str(
                "última operação deu timeout com resultado desconhecido; reconciliar antes de trocar",
            ),
            Self::BothEnginesLocked => {
                f.write_str("motores bloqueados após falha de parada; exige intervenção explícita")
            }
        }
    }
}

impl std::error::Error for SwitchError {}

/// Guarda de troca segura entre motores (AV10.7).
///
/// Garante que apenas um executor detenha controle, bloqueia troca durante efeito ativo,
/// exige cancelamento + liberação + reconciliação após timeout e nunca transfere
/// aprovações, credenciais, telas ou pedidos de efeito desconhecido.
#[derive(Debug, Clone)]
pub struct EngineSwitchGuard {
    active_engine: EngineId,
    active_session_id: String,
    session_seq: u64,
    in_flight_effect: bool,
    queue_suspended: bool,
    last_effect_state: LastEffectState,
    reconciled: bool,
    both_blocked: bool,
}

impl EngineSwitchGuard {
    pub fn new(initial_engine: EngineId, initial_session_id: impl Into<String>) -> Self {
        Self {
            active_engine: initial_engine,
            active_session_id: initial_session_id.into(),
            session_seq: 1,
            in_flight_effect: false,
            queue_suspended: false,
            last_effect_state: LastEffectState::Idle,
            reconciled: true,
            both_blocked: false,
        }
    }

    pub const fn active_engine(&self) -> EngineId {
        self.active_engine
    }

    pub fn active_session_id(&self) -> &str {
        &self.active_session_id
    }

    pub const fn both_blocked(&self) -> bool {
        self.both_blocked
    }

    pub const fn queue_suspended(&self) -> bool {
        self.queue_suspended
    }

    pub fn can_execute(&self) -> bool {
        !self.both_blocked
            && !self.in_flight_effect
            && !(self.last_effect_state == LastEffectState::TimedOutUnknown && !self.reconciled)
    }

    /// Nunca permite reenviar automaticamente um pedido cujo resultado deu timeout desconhecido.
    pub fn can_redispatch_last_effect(&self) -> bool {
        self.last_effect_state != LastEffectState::TimedOutUnknown
    }

    pub fn begin_effect(&mut self) -> Result<(), SwitchError> {
        if self.both_blocked {
            return Err(SwitchError::BothEnginesLocked);
        }
        if self.last_effect_state == LastEffectState::TimedOutUnknown && !self.reconciled {
            return Err(SwitchError::UnreconciledTimeoutEffect);
        }
        self.in_flight_effect = true;
        Ok(())
    }

    pub fn finish_effect(&mut self, state: LastEffectState) {
        self.in_flight_effect = false;
        self.last_effect_state = state;
        self.reconciled = state != LastEffectState::TimedOutUnknown;
        if state == LastEffectState::TimedOutUnknown {
            self.queue_suspended = true;
        }
    }

    /// Reconcilia o último resultado desconhecido após releitura do destino.
    pub fn reconcile_timeout(&mut self, _observed_already_applied: bool) {
        self.reconciled = true;
    }

    /// Executa a transição segura: suspende fila, exige parada + liberação do anterior,
    /// exige reconciliação de timeout e abre sessão nova sem herdar estado sensível.
    pub fn switch_engine(
        &mut self,
        next_engine: EngineId,
        previous_cancelled: bool,
        release_confirmed: bool,
    ) -> Result<SwitchReceipt, SwitchError> {
        if self.both_blocked {
            return Err(SwitchError::BothEnginesLocked);
        }
        if self.in_flight_effect {
            return Err(SwitchError::EffectInFlight);
        }

        self.queue_suspended = true;

        if !previous_cancelled || !release_confirmed {
            self.both_blocked = true;
            return Err(SwitchError::PreviousEngineDidNotStop { both_blocked: true });
        }

        if self.last_effect_state == LastEffectState::TimedOutUnknown && !self.reconciled {
            return Err(SwitchError::UnreconciledTimeoutEffect);
        }

        let previous_engine = self.active_engine;
        self.session_seq += 1;
        let new_session_id = format!("sess-{}-{}", next_engine.as_str(), self.session_seq);

        self.active_engine = next_engine;
        self.active_session_id = new_session_id.clone();
        self.queue_suspended = false;
        let redispatch_allowed = self.can_redispatch_last_effect();

        Ok(SwitchReceipt {
            previous_engine,
            new_engine: next_engine,
            new_session_id,
            approvals_transferred: false,
            credentials_transferred: false,
            screens_transferred: false,
            redispatch_unknown_effect_allowed: redispatch_allowed,
        })
    }
}

/// Variáveis mínimas permitidas ao iniciar um adaptador auxiliar em ambiente isolado (AV10.8).
pub const MIN_ENV_ALLOWLIST: &[&str] = &[
    "SYSTEMROOT",
    "WINDIR",
    "COMSPEC",
    "TEMP",
    "TMP",
    "LOCALAPPDATA",
    "APPDATA",
    "NUMBER_OF_PROCESSORS",
];

/// Erros de isolamento de processo e controle único (AV10.8).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum IsolationError {
    SecondControllerRefused { active: String, rejected: String },
    UnauthenticatedTransport,
    ForeignProcessProtected { pid: u32 },
}

impl fmt::Display for IsolationError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::SecondControllerRefused { active, rejected } => write!(
                f,
                "controlador simultâneo recusado ({rejected}); controlador ativo: {active}"
            ),
            Self::UnauthenticatedTransport => {
                f.write_str("transporte local exige token de autenticação não vazio")
            }
            Self::ForeignProcessProtected { pid } => {
                write!(f, "processo alheio PID {pid} não pode ser encerrado")
            }
        }
    }
}

impl std::error::Error for IsolationError {}

/// Relatório de saída limpa da política de isolamento (AV10.8).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct IsolationShutdownReport {
    pub terminated_owned_pids: Vec<u32>,
    pub residual_owned_processes: usize,
    pub residual_capture: bool,
    pub rest_cpu_target_percent: u8,
}

/// Política de isolamento de processos e transporte local autenticado (AV10.8).
#[derive(Debug, Clone, Default)]
pub struct ProcessIsolationPolicy {
    active_controller: Option<String>,
    transport_token: Option<String>,
    owned_pids: BTreeSet<u32>,
    capture_active: bool,
}

impl ProcessIsolationPolicy {
    pub fn new() -> Self {
        Self::default()
    }

    /// Filtra o ambiente para repassar apenas variáveis mínimas permitidas (sem segredos/tokens).
    pub fn sanitize_env<'a>(raw_env: &[(&'a str, &'a str)]) -> Vec<(String, String)> {
        raw_env
            .iter()
            .filter(|(k, _)| {
                let upper = k.to_ascii_uppercase();
                MIN_ENV_ALLOWLIST.iter().any(|allowed| *allowed == upper)
            })
            .map(|(k, v)| ((*k).to_string(), (*v).to_string()))
            .collect()
    }

    /// Ocupa o único papel de controlador com transporte local autenticado.
    pub fn claim_controller(
        &mut self,
        controller_id: &str,
        transport_token: &str,
    ) -> Result<(), IsolationError> {
        if transport_token.trim().len() < 8 {
            return Err(IsolationError::UnauthenticatedTransport);
        }
        if let Some(active) = &self.active_controller {
            if active != controller_id {
                return Err(IsolationError::SecondControllerRefused {
                    active: active.clone(),
                    rejected: controller_id.to_string(),
                });
            }
        }
        self.active_controller = Some(controller_id.to_string());
        self.transport_token = Some(transport_token.to_string());
        Ok(())
    }

    pub fn active_controller(&self) -> Option<&str> {
        self.active_controller.as_deref()
    }

    /// Registra apenas auxiliares iniciados pela sessão atual do Lumen.
    pub fn register_owned_pid(&mut self, pid: u32) {
        if pid > 0 {
            self.owned_pids.insert(pid);
        }
    }

    /// Recusa encerrar processos alheios ao ciclo de vida da sessão.
    pub fn terminate_pid(&mut self, pid: u32) -> Result<(), IsolationError> {
        if !self.owned_pids.remove(&pid) {
            return Err(IsolationError::ForeignProcessProtected { pid });
        }
        Ok(())
    }

    pub fn owned_pid_count(&self) -> usize {
        self.owned_pids.len()
    }

    /// Encerra todos os auxiliares próprios em falha ou saída sem tocar processos externos.
    pub fn shutdown_owned(&mut self) -> IsolationShutdownReport {
        let terminated_owned_pids: Vec<u32> = self.owned_pids.iter().copied().collect();
        self.owned_pids.clear();
        self.active_controller = None;
        self.transport_token = None;
        self.capture_active = false;

        IsolationShutdownReport {
            terminated_owned_pids,
            residual_owned_processes: 0,
            residual_capture: false,
            rest_cpu_target_percent: 0,
        }
    }

    pub fn is_idle_clean(&self) -> bool {
        self.active_controller.is_none() && self.owned_pids.is_empty() && !self.capture_active
    }
}
