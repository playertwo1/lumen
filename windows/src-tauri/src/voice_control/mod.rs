//! Controle de Voz, Modos de Assistência e Conversação (AV8.1–AV8.10).
//!
//! Módulo isolado com contratos puros, máquina de estados em memória e regras de
//! segurança para roteamento, modos de assistência, simulação sem escrita, guia
//! visual sem entrada sintetizada, conversa com descarte de resposta tardia,
//! correção de intenção, interrupção por voz e retomada contextual.

pub mod assist;
pub mod convo;
pub mod resume;
pub mod routing;

pub use assist::{
    explain_mode_effects, plan_mode_transition, prefer_mechanism, validate_simulation_plan,
    AssistMode, ExecutionMechanism, GuideError, GuideOverlayState, GuideStep, LogicalRect,
    ModeTransitionPlan, SimulationError, SimulationPlan, SimulationTarget, TargetCapabilities,
};
pub use convo::{
    apply_correction, classify_correction, evaluate_voice_stop, merge_clarification_utterance,
    ConversationSession, ConversationTurn, CorrectionKind, IntentCorrection, LateResponseCheck,
    PendingClarification, PendingStep, StopAction, StopPhrase, TurnStatus, VoiceStopInput,
    VoiceStopSignal, DEFAULT_CLARIFICATION_TTL_MS,
};
pub use resume::{
    evaluate_resume, CheckpointState, CheckpointStore, ResumeDecision, ResumeEvaluation,
    WindowBinding,
};
pub use routing::{
    can_trigger_tool, classify_route, resolve_target_window, AmbiguityReason, InternalCommandKind,
    RouteDecision, SpeechUtterance, TargetResolution, VoiceDestination, WindowCandidate,
};

use unicode_normalization::UnicodeNormalization;

/// Normaliza uma fala para comparação determinística por regras:
/// remove diacríticos, converte para minúsculas e colapsa pontuação/espaços.
pub(crate) fn normalize_utterance(raw: &str) -> String {
    let mut cleaned = String::with_capacity(raw.len());
    let mut last_was_space = true;

    for ch in raw.nfd() {
        // Ignora marcas combinantes (acentos) após decomposição NFD.
        if ('\u{0300}'..='\u{036F}').contains(&ch) {
            continue;
        }
        if ch.is_alphanumeric() {
            for lower in ch.to_lowercase() {
                cleaned.push(lower);
            }
            last_was_space = false;
        } else if !last_was_space {
            cleaned.push(' ');
            last_was_space = true;
        }
    }

    if cleaned.ends_with(' ') {
        cleaned.pop();
    }
    cleaned
}
