//! Motor Lumen Nativo (AV10.2).
//!
//! Padrão em instalação limpa, sem processos auxiliares extras além dos
//! componentes locais existentes. Resolve rotas na ordem estrita:
//! API interna -> navegador autorizado -> acessibilidade -> visão consentida.

use serde::{Deserialize, Serialize};

use super::contract::{
    build_clean_cancel_receipt, build_clean_shutdown_receipt, validate_step_request,
    AutomationEngine, CancelReceipt, ContractError, EngineCapabilities, EngineId,
    HomologationStatus, ShutdownReceipt, SimulationPlan, StepRequest, StepVerb, TargetBinding,
    ValidatedStep,
};

/// Ordem oficial de resolução de vias no motor nativo (AV10.2).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NativeRouteKind {
    InternalApi,
    AuthorizedBrowser,
    Accessibility,
    ConsentedVision,
}

impl NativeRouteKind {
    /// Prioridade canônica (menor número = maior preferência).
    pub const fn priority(self) -> u8 {
        match self {
            Self::InternalApi => 0,
            Self::AuthorizedBrowser => 1,
            Self::Accessibility => 2,
            Self::ConsentedVision => 3,
        }
    }

    pub const fn reason(self) -> &'static str {
        match self {
            Self::InternalApi => "API interna do Lumen disponível sem automação de tela",
            Self::AuthorizedBrowser => "aba de navegador autorizada com escopo restrito",
            Self::Accessibility => "acessibilidade nativa do Windows (UI Automation)",
            Self::ConsentedVision => "visão autorizada como último recurso com consentimento",
        }
    }
}

/// Contexto de disponibilidade da rota para um passo nativo.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct NativeRouteAvailability {
    pub internal_api_available: bool,
    pub authorized_browser_available: bool,
    pub accessibility_available: bool,
    pub vision_consented: bool,
}

/// Motor padrão do Lumen em instalação limpa (AV10.2).
#[derive(Debug, Clone)]
pub struct NativeEngine {
    version: String,
    active_session: Option<String>,
}

impl Default for NativeEngine {
    fn default() -> Self {
        Self::new(env!("CARGO_PKG_VERSION"))
    }
}

impl NativeEngine {
    pub fn new(version: impl Into<String>) -> Self {
        Self {
            version: version.into(),
            active_session: None,
        }
    }

    /// Quantidade de processos auxiliares extras exigidos em instalação limpa (sempre 0).
    pub const fn extra_processes_required(&self) -> u8 {
        0
    }

    /// Resolve a via nativa na ordem estrita definida em AV10.2:
    /// API interna -> navegador autorizado -> acessibilidade -> visão consentida.
    pub fn resolve_route(
        &self,
        verb: StepVerb,
        availability: NativeRouteAvailability,
    ) -> Result<NativeRouteKind, ContractError> {
        match verb {
            StepVerb::QueryInternalApi => {
                if availability.internal_api_available {
                    Ok(NativeRouteKind::InternalApi)
                } else {
                    Err(ContractError::CapabilityUnsupported {
                        engine: EngineId::Native,
                        capability: "api_internal".to_string(),
                    })
                }
            }
            StepVerb::NavigateAuthorizedTab => {
                if availability.internal_api_available {
                    Ok(NativeRouteKind::InternalApi)
                } else if availability.authorized_browser_available {
                    Ok(NativeRouteKind::AuthorizedBrowser)
                } else {
                    Err(ContractError::CapabilityUnsupported {
                        engine: EngineId::Native,
                        capability: "authorized_browser".to_string(),
                    })
                }
            }
            StepVerb::HighlightGuide => Err(ContractError::CapabilityUnsupported {
                engine: EngineId::Native,
                capability: "visual_guide".to_string(),
            }),
            StepVerb::SimulatePlan => Ok(NativeRouteKind::InternalApi),
            StepVerb::InspectAccessibility
            | StepVerb::FocusWindow
            | StepVerb::Click
            | StepVerb::TypeText
            | StepVerb::PressShortcut => {
                if availability.internal_api_available {
                    Ok(NativeRouteKind::InternalApi)
                } else if availability.authorized_browser_available {
                    Ok(NativeRouteKind::AuthorizedBrowser)
                } else if availability.accessibility_available {
                    Ok(NativeRouteKind::Accessibility)
                } else if availability.vision_consented {
                    Ok(NativeRouteKind::ConsentedVision)
                } else {
                    Err(ContractError::CapabilityUnsupported {
                        engine: EngineId::Native,
                        capability: "accessibility_or_consented_vision".to_string(),
                    })
                }
            }
        }
    }

    fn route_reason_for_verb(&self, verb: StepVerb) -> Result<NativeRouteKind, ContractError> {
        let default_availability = match verb {
            StepVerb::QueryInternalApi | StepVerb::SimulatePlan => NativeRouteAvailability {
                internal_api_available: true,
                ..Default::default()
            },
            StepVerb::NavigateAuthorizedTab => NativeRouteAvailability {
                authorized_browser_available: true,
                ..Default::default()
            },
            _ => NativeRouteAvailability {
                accessibility_available: true,
                ..Default::default()
            },
        };
        self.resolve_route(verb, default_availability)
    }
}

impl AutomationEngine for NativeEngine {
    fn id(&self) -> EngineId {
        EngineId::Native
    }

    fn version(&self) -> &str {
        &self.version
    }

    fn capabilities(&self) -> EngineCapabilities {
        EngineCapabilities {
            api_internal: true,
            authorized_browser: true,
            accessibility: true,
            // Padrões UIA Invoke/Value atuam sem mover ponteiro; guia visual ainda não existe no nativo.
            background_no_focus: true,
            visual_guide: false,
            simulation_dry_run: true,
            isolated_single_step: true,
            central_cancel: true,
            independent_verify: true,
        }
    }

    fn homologation_status(&self) -> HomologationStatus {
        HomologationStatus::Homologated
    }

    fn validate_step(
        &self,
        request: &StepRequest,
        binding: Option<&TargetBinding>,
    ) -> Result<ValidatedStep, ContractError> {
        let validated = validate_step_request(request, binding)?;
        let _route = self.route_reason_for_verb(validated.verb)?;
        Ok(validated)
    }

    fn simulate(
        &self,
        request: &StepRequest,
        binding: Option<&TargetBinding>,
    ) -> Result<SimulationPlan, ContractError> {
        let validated = self.validate_step(request, binding)?;
        let route = self.route_reason_for_verb(validated.verb)?;
        Ok(SimulationPlan {
            engine_id: EngineId::Native,
            verb: validated.verb,
            mutates: false,
            route_reason: route.reason().to_string(),
            estimated_risk: validated.fixed_risk,
        })
    }

    fn cancel(&mut self, session_id: &str) -> Result<CancelReceipt, ContractError> {
        let receipt = build_clean_cancel_receipt(EngineId::Native, session_id)?;
        self.active_session = None;
        Ok(receipt)
    }

    fn shutdown(&mut self) -> Result<ShutdownReceipt, ContractError> {
        self.active_session = None;
        Ok(build_clean_shutdown_receipt(EngineId::Native))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn native_cancel_preserves_active_session_on_blank_session_id() {
        let mut native = NativeEngine {
            active_session: Some("sess-active".to_string()),
            ..Default::default()
        };

        assert_eq!(native.cancel(""), Err(ContractError::InvalidSessionId));
        assert_eq!(native.active_session.as_deref(), Some("sess-active"));

        assert_eq!(native.cancel("   "), Err(ContractError::InvalidSessionId));
        assert_eq!(native.active_session.as_deref(), Some("sess-active"));

        let receipt = native.cancel("sess-active").unwrap();
        assert_eq!(receipt.engine_id, EngineId::Native);
        assert_eq!(receipt.session_id, "sess-active");
        assert!(receipt.stopped);
        assert!(receipt.released_input);
        assert_eq!(native.active_session, None);

        native.active_session = Some("sess-2".to_string());
        let shutdown = native.shutdown().unwrap();
        assert_eq!(shutdown.engine_id, EngineId::Native);
        assert_eq!(shutdown.residual_processes, 0);
        assert!(shutdown.clean);
        assert_eq!(native.active_session, None);
    }
}
