//! Modos de assistência, simulação sem escrita e guia visual sem entrada sintetizada (AV8.4–AV8.6).

use serde::{Deserialize, Serialize};

/// Modos de assistência após escolher Pedir ao Lumen ou Navegar (AV8.4).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AssistMode {
    Automatic,
    Guide,
    Simulate,
    Execute,
    Background,
}

/// Ordem de preferência de mecanismo de execução/observação (AV8.4).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExecutionMechanism {
    InternalApi,
    AuthorizedBrowser,
    Accessibility,
    ConsentedVision,
}

/// Capacidades disponíveis no alvo atual.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct TargetCapabilities {
    pub internal_api: bool,
    pub authorized_browser: bool,
    pub accessibility: bool,
    pub consented_vision: bool,
    pub supports_background_without_focus: bool,
}

/// Plano de transição entre modos de assistência (AV8.4 / AV8.5).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ModeTransitionPlan {
    pub from: AssistMode,
    pub to: AssistMode,
    pub requires_new_plan: bool,
    pub requires_risk_reassessment: bool,
    pub requires_fresh_observation: bool,
    pub reuses_previous_approval: bool,
    pub explanation: String,
}

/// Seleciona o mecanismo preferido na ordem estrita (AV8.4):
/// API interna → navegador autorizado → acessibilidade → visão consentida.
pub fn prefer_mechanism(
    _mode: AssistMode,
    capabilities: &TargetCapabilities,
) -> Option<ExecutionMechanism> {
    if capabilities.internal_api {
        Some(ExecutionMechanism::InternalApi)
    } else if capabilities.authorized_browser {
        Some(ExecutionMechanism::AuthorizedBrowser)
    } else if capabilities.accessibility {
        Some(ExecutionMechanism::Accessibility)
    } else if capabilities.consented_vision {
        Some(ExecutionMechanism::ConsentedVision)
    } else {
        None
    }
}

/// Indica se o modo `Background` precisa pausar e explicar por exigir foco no alvo.
pub fn background_requires_focus_pause(
    mode: AssistMode,
    mechanism: ExecutionMechanism,
    capabilities: &TargetCapabilities,
) -> bool {
    mode == AssistMode::Background
        && !matches!(mechanism, ExecutionMechanism::InternalApi)
        && !capabilities.supports_background_without_focus
}

/// Explica os efeitos do modo antes de gravar preferência (AV8.4).
pub fn explain_mode_effects(mode: AssistMode) -> &'static str {
    match mode {
        AssistMode::Automatic => {
            "Automático escolhe API interna, navegador autorizado, acessibilidade ou visão consentida, sem ampliar o escopo."
        }
        AssistMode::Guide => {
            "Mostrar destaca o controle na tela e narra os passos, sem clicar nem digitar por você."
        }
        AssistMode::Simulate => {
            "Simular apresenta a prévia com alvos, quantidades e riscos, mantendo toda via de escrita desligada."
        }
        AssistMode::Execute => {
            "Executar age no alvo confirmado, relê o estado e exige aprovação quando houver risco."
        }
        AssistMode::Background => {
            "Segundo plano preserva seu foco e digitação; se o alvo exigir foco, pausa e explica."
        }
    }
}

/// Avalia a transição entre modos de assistência (AV8.4).
/// Mudar de `Guide` ou `Simulate` para `Execute` sempre exige novo plano, nova observação
/// e nova avaliação de risco, nunca reaproveitando prévia como aprovação.
pub fn plan_mode_transition(from: AssistMode, to: AssistMode) -> ModeTransitionPlan {
    let leaving_preview_or_guide = matches!(from, AssistMode::Guide | AssistMode::Simulate)
        && matches!(
            to,
            AssistMode::Execute | AssistMode::Background | AssistMode::Automatic
        );
    let entering_execute = to == AssistMode::Execute && from != AssistMode::Execute;

    let requires_replan = leaving_preview_or_guide || entering_execute;

    ModeTransitionPlan {
        from,
        to,
        requires_new_plan: requires_replan,
        requires_risk_reassessment: requires_replan,
        requires_fresh_observation: requires_replan,
        reuses_previous_approval: false,
        explanation: if requires_replan {
            "A troca para execução exige gerar um novo plano, observar o estado atual e reavaliar o risco antes de agir."
                .to_string()
        } else {
            "Transição sem elevação para execução direta.".to_string()
        },
    }
}

/// Alvo previsto dentro de uma simulação de tarefas (AV8.5).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SimulationTarget {
    pub label: String,
    pub item_count: usize,
    pub has_name_conflict: bool,
    pub predicted_effect: String,
}

/// Erros de validação ou reaproveitamento de uma simulação (AV8.5).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "error", rename_all = "snake_case")]
pub enum SimulationError {
    WritesForbiddenInSimulation,
    Expired { expires_at_ms: u64, now_ms: u64 },
    EmptyTargets,
}

/// Plano de simulação com via de escrita sempre desabilitada e prazo de validade (AV8.5).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SimulationPlan {
    pub plan_id: String,
    pub summary: String,
    pub targets: Vec<SimulationTarget>,
    pub total_items: usize,
    pub risk_level: String,
    pub uses_fictitious_data: bool,
    pub writes_enabled: bool,
    pub created_at_ms: u64,
    pub expires_at_ms: u64,
}

impl SimulationPlan {
    /// Cria um plano de simulação garantindo `writes_enabled = false`.
    pub fn new(
        plan_id: impl Into<String>,
        summary: impl Into<String>,
        targets: Vec<SimulationTarget>,
        risk_level: impl Into<String>,
        uses_fictitious_data: bool,
        created_at_ms: u64,
        ttl_ms: u64,
    ) -> Self {
        let total_items = targets.iter().map(|t| t.item_count).sum();
        Self {
            plan_id: plan_id.into(),
            summary: summary.into(),
            targets,
            total_items,
            risk_level: risk_level.into(),
            uses_fictitious_data,
            writes_enabled: false,
            created_at_ms,
            expires_at_ms: created_at_ms.saturating_add(ttl_ms),
        }
    }

    pub fn is_expired(&self, now_ms: u64) -> bool {
        now_ms >= self.expires_at_ms
    }
}

/// Valida um `SimulationPlan`: recusa escrita habilitada, alvos vazios ou plano vencido (AV8.5).
pub fn validate_simulation_plan(plan: &SimulationPlan, now_ms: u64) -> Result<(), SimulationError> {
    if plan.writes_enabled {
        return Err(SimulationError::WritesForbiddenInSimulation);
    }
    if plan.targets.is_empty() {
        return Err(SimulationError::EmptyTargets);
    }
    if plan.is_expired(now_ms) {
        return Err(SimulationError::Expired {
            expires_at_ms: plan.expires_at_ms,
            now_ms,
        });
    }
    Ok(())
}

/// Converte uma simulação válida em transição para `Execute` (exigindo novo plano e risco).
pub fn request_execution_from_simulation(
    plan: &SimulationPlan,
    now_ms: u64,
) -> Result<ModeTransitionPlan, SimulationError> {
    validate_simulation_plan(plan, now_ms)?;
    Ok(plan_mode_transition(
        AssistMode::Simulate,
        AssistMode::Execute,
    ))
}

/// Retângulo lógico na tela para cálculo de contorno fora da área clicável (AV8.6).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct LogicalRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// Passo do guia visual com instrução acessível e anúncio para o Narrador (AV8.6).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GuideStep {
    pub step_index: usize,
    pub target_control_id: String,
    pub instruction_text: String,
    pub narrator_announcement: String,
}

/// Erro emitido se houver qualquer tentativa de sintetizar entrada durante o guia visual.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum GuideError {
    SynthesizedInputForbidden,
}

/// Estado do guia visual (AV8.6).
/// `synthesized_input_allowed` é invariavelmente `false`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GuideOverlayState {
    pub active: bool,
    pub synthesized_input_allowed: bool,
    pub window_visible: bool,
    pub target_visible: bool,
    pub dpi_scale: f64,
    pub base_target_rect: LogicalRect,
    pub indicator_rect: Option<LogicalRect>,
    pub current_step: GuideStep,
    pub text_fallback_steps: Vec<String>,
    pub showing_text_fallback: bool,
}

impl GuideOverlayState {
    /// Margem lógica externa ao redor do controle para não cobrir a área clicável.
    const OUTLINE_PADDING_PX: f64 = 6.0;

    pub fn new(
        current_step: GuideStep,
        base_target_rect: LogicalRect,
        dpi_scale: f64,
        text_fallback_steps: Vec<String>,
    ) -> Self {
        let clamped_dpi = clamp_dpi(dpi_scale);
        let indicator_rect = Some(compute_indicator_rect(base_target_rect, clamped_dpi));
        Self {
            active: true,
            synthesized_input_allowed: false,
            window_visible: true,
            target_visible: true,
            dpi_scale: clamped_dpi,
            base_target_rect,
            indicator_rect,
            current_step,
            text_fallback_steps,
            showing_text_fallback: false,
        }
    }

    /// Garantia invariável: o guia visual jamais emite cliques ou teclas sintetizadas.
    pub fn attempt_synthesized_input(&self) -> Result<(), GuideError> {
        Err(GuideError::SynthesizedInputForbidden)
    }

    /// Reposiciona o contorno externo quando o DPI do monitor muda (AV8.6).
    pub fn reposition_for_dpi(&mut self, new_dpi_scale: f64) {
        self.dpi_scale = clamp_dpi(new_dpi_scale);
        self.refresh_indicator();
    }

    /// Oculta o destaque se a janela sair de vista e restaura ao voltar (AV8.6).
    pub fn on_window_visibility_changed(&mut self, visible: bool) {
        self.window_visible = visible;
        self.refresh_indicator();
    }

    /// Ativa passos em texto se o controle alvo desaparecer (AV8.6).
    pub fn on_target_lost(&mut self) {
        self.target_visible = false;
        self.indicator_rect = None;
        self.showing_text_fallback = true;
    }

    /// Restaura o destaque caso o controle volte a ficar visível.
    pub fn on_target_restored(&mut self, rect: LogicalRect) {
        self.base_target_rect = rect;
        self.target_visible = true;
        self.showing_text_fallback = false;
        self.refresh_indicator();
    }

    /// Avança apenas após observar ação humana real (AV8.6).
    pub fn advance_on_human_action(&mut self, next: Option<(GuideStep, LogicalRect)>) -> bool {
        match next {
            Some((step, rect)) => {
                self.current_step = step;
                self.base_target_rect = rect;
                self.target_visible = true;
                self.showing_text_fallback = false;
                self.refresh_indicator();
                true
            }
            None => {
                self.active = false;
                self.indicator_rect = None;
                true
            }
        }
    }

    fn refresh_indicator(&mut self) {
        if self.active && self.window_visible && self.target_visible {
            self.indicator_rect = Some(compute_indicator_rect(
                self.base_target_rect,
                self.dpi_scale,
            ));
        } else {
            self.indicator_rect = None;
        }
    }
}

fn clamp_dpi(dpi_scale: f64) -> f64 {
    if dpi_scale.is_finite() && dpi_scale >= 0.5 {
        dpi_scale
    } else {
        1.0
    }
}

fn compute_indicator_rect(target: LogicalRect, dpi_scale: f64) -> LogicalRect {
    let pad = GuideOverlayState::OUTLINE_PADDING_PX * dpi_scale;
    LogicalRect {
        x: (target.x * dpi_scale) - pad,
        y: (target.y * dpi_scale) - pad,
        width: (target.width * dpi_scale) + (pad * 2.0),
        height: (target.height * dpi_scale) + (pad * 2.0),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mechanism_preference_follows_strict_priority() {
        let all = TargetCapabilities {
            internal_api: true,
            authorized_browser: true,
            accessibility: true,
            consented_vision: true,
            supports_background_without_focus: true,
        };
        assert_eq!(
            prefer_mechanism(AssistMode::Automatic, &all),
            Some(ExecutionMechanism::InternalApi)
        );

        let browser = TargetCapabilities {
            internal_api: false,
            ..all
        };
        assert_eq!(
            prefer_mechanism(AssistMode::Automatic, &browser),
            Some(ExecutionMechanism::AuthorizedBrowser)
        );

        let uia = TargetCapabilities {
            authorized_browser: false,
            ..browser
        };
        assert_eq!(
            prefer_mechanism(AssistMode::Automatic, &uia),
            Some(ExecutionMechanism::Accessibility)
        );

        let vision = TargetCapabilities {
            accessibility: false,
            ..uia
        };
        assert_eq!(
            prefer_mechanism(AssistMode::Automatic, &vision),
            Some(ExecutionMechanism::ConsentedVision)
        );

        assert_eq!(
            prefer_mechanism(AssistMode::Automatic, &TargetCapabilities::default()),
            None
        );
    }

    #[test]
    fn guide_or_simulate_to_execute_requires_new_plan_and_risk_reassessment() {
        for from in [AssistMode::Guide, AssistMode::Simulate] {
            let transition = plan_mode_transition(from, AssistMode::Execute);
            assert!(transition.requires_new_plan);
            assert!(transition.requires_risk_reassessment);
            assert!(transition.requires_fresh_observation);
            assert!(!transition.reuses_previous_approval);
        }
    }

    #[test]
    fn simulation_never_enables_writes_and_rejects_expired_plans() {
        let mut plan = SimulationPlan::new(
            "sim-1",
            "Organizar Imagens (12 arquivos)",
            vec![SimulationTarget {
                label: "Imagens/2026".to_string(),
                item_count: 12,
                has_name_conflict: true,
                predicted_effect: "12 arquivos seriam movidos com sufixo em conflitos".to_string(),
            }],
            "medio",
            false,
            1_000,
            5_000,
        );
        assert!(!plan.writes_enabled);
        assert_eq!(plan.total_items, 12);
        assert_eq!(validate_simulation_plan(&plan, 2_000), Ok(()));
        assert_eq!(
            validate_simulation_plan(&plan, 6_000),
            Err(SimulationError::Expired {
                expires_at_ms: 6_000,
                now_ms: 6_000,
            })
        );
        assert!(matches!(
            request_execution_from_simulation(&plan, 6_000),
            Err(SimulationError::Expired { .. })
        ));

        // Mesmo se corrompido manualmente, escrita é recusada.
        plan.writes_enabled = true;
        assert_eq!(
            validate_simulation_plan(&plan, 2_000),
            Err(SimulationError::WritesForbiddenInSimulation)
        );
    }

    #[test]
    fn guide_overlay_forbids_synthesized_input_repositions_dpi_and_falls_back_to_text() {
        let step = GuideStep {
            step_index: 0,
            target_control_id: "default-pdf-btn".to_string(),
            instruction_text: "Selecione o leitor padrão indicado.".to_string(),
            narrator_announcement: "Selecione a opção indicada.".to_string(),
        };
        let rect = LogicalRect {
            x: 100.0,
            y: 200.0,
            width: 160.0,
            height: 40.0,
        };
        let mut guide = GuideOverlayState::new(
            step,
            rect,
            1.0,
            vec!["1. Abra Aplicativos padrão".to_string()],
        );
        assert!(!guide.synthesized_input_allowed);
        assert_eq!(
            guide.attempt_synthesized_input(),
            Err(GuideError::SynthesizedInputForbidden)
        );

        let r1 = guide.indicator_rect.expect("indicador inicial");
        assert!(r1.x < rect.x && r1.width > rect.width);

        guide.reposition_for_dpi(1.5);
        let r2 = guide.indicator_rect.expect("indicador em 150%");
        assert!(r2.width > r1.width);

        guide.on_window_visibility_changed(false);
        assert!(guide.indicator_rect.is_none());

        guide.on_window_visibility_changed(true);
        assert!(guide.indicator_rect.is_some());

        guide.on_target_lost();
        assert!(guide.indicator_rect.is_none());
        assert!(guide.showing_text_fallback);
        assert_eq!(guide.text_fallback_steps.len(), 1);
    }
}
