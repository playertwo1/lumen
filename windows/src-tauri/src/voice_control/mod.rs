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
