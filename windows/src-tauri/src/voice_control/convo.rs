//! Conversa durante a tarefa, correção de intenção e interrupção por voz (AV8.7–AV8.9).

use serde::{Deserialize, Serialize};

use super::routing::{AmbiguityReason, VoiceDestination};
use crate::text_fold::normalize_utterance;

/// Janela padrão de validade (30 s) para uma pergunta de esclarecimento pendente.
pub const DEFAULT_CLARIFICATION_TTL_MS: u64 = 30_000;

/// Estado efêmero de esclarecimento pendente na sessão de conversa.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PendingClarification {
    pub reason: AmbiguityReason,
    pub original_utterance: String,
    pub destination: VoiceDestination,
    pub candidate_interpretation: String,
    pub expires_at_ms: u64,
    pub retries_used: u8,
}

impl PendingClarification {
    pub fn is_expired(&self, now_ms: u64) -> bool {
        now_ms >= self.expires_at_ms
    }
}

/// Estado do turno conversacional efêmero na sessão (AV8.7).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TurnStatus {
    Provisional,
    Active,
    SuspendedByNewSpeech,
    Superseded,
    PausedOnSilenceOrMicError,
    Completed,
    Interrupted,
}

/// Turno de conversa com `turn_id` monotônico e proteção contra resposta tardia (AV8.7).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ConversationTurn {
    pub turn_id: u64,
    pub utterance_text: String,
    pub effective_intent: String,
    pub is_provisional: bool,
    pub status: TurnStatus,
    pub next_effect_suspended: bool,
    pub tool_execution_allowed: bool,
}

/// Resultado da checagem de uma resposta tardia de provedor (AV8.7).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LateResponseCheck {
    pub accepted: bool,
    pub response_turn_id: u64,
    pub active_turn_id: u64,
    pub reason: String,
}

/// Sessão efêmera de conversa durante tarefa (AV8.7).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ConversationSession {
    next_turn_id: u64,
    pub active_turn: Option<ConversationTurn>,
    pub partial_transcript: Option<String>,
    pub history: Vec<ConversationTurn>,
    pub pause_reason: Option<String>,
    #[serde(default)]
    pub pending_clarification: Option<PendingClarification>,
}

impl ConversationSession {
    pub fn new() -> Self {
        Self::default()
    }

    /// Recebe transcrição parcial: mantém separada do passo ativo, suspende o próximo
    /// efeito e cria apenas planejamento provisório sem disparo de ferramenta.
    pub fn on_partial_speech(&mut self, text: &str) -> ConversationTurn {
        self.partial_transcript = Some(text.to_string());
        if let Some(active) = self.active_turn.as_mut() {
            if matches!(active.status, TurnStatus::Active) {
                active.status = TurnStatus::SuspendedByNewSpeech;
                active.next_effect_suspended = true;
            }
        }
        self.next_turn_id += 1;
        ConversationTurn {
            turn_id: self.next_turn_id,
            utterance_text: text.to_string(),
            effective_intent: text.trim().to_string(),
            is_provisional: true,
            status: TurnStatus::Provisional,
            next_effect_suspended: true,
            tool_execution_allowed: false,
        }
    }

    /// Consolida um pedido final, substituindo o `turn_id` anterior e invalidando
    /// respostas tardias do plano antigo (AV8.7).
    pub fn submit_final_utterance(&mut self, text: &str) -> ConversationTurn {
        self.partial_transcript = None;
        self.pause_reason = None;
        self.pending_clarification = None;

        let previous_intent = if let Some(mut prev) = self.active_turn.take() {
            prev.status = TurnStatus::Superseded;
            prev.next_effect_suspended = true;
            prev.tool_execution_allowed = false;
            let prev_intent = prev.effective_intent.clone();
            self.history.push(prev);
            Some(prev_intent)
        } else {
            None
        };

        let effective_intent = combine_intent_if_refinement(previous_intent.as_deref(), text);
        self.next_turn_id += 1;

        let turn = ConversationTurn {
            turn_id: self.next_turn_id,
            utterance_text: text.trim().to_string(),
            effective_intent,
            is_provisional: false,
            status: TurnStatus::Active,
            next_effect_suspended: false,
            tool_execution_allowed: true,
        };
        self.active_turn = Some(turn.clone());
        turn
    }

    /// Descarta respostas tardias cujo `turn_id` não corresponde ao turno ativo atual (AV8.7).
    pub fn accept_provider_response(&self, response_turn_id: u64) -> LateResponseCheck {
        let Some(active) = &self.active_turn else {
            return LateResponseCheck {
                accepted: false,
                response_turn_id,
                active_turn_id: 0,
                reason: "Nenhum turno ativo na sessão.".to_string(),
            };
        };

        if active.is_provisional {
            return LateResponseCheck {
                accepted: false,
                response_turn_id,
                active_turn_id: active.turn_id,
                reason: "Turno ativo ainda é provisório.".to_string(),
            };
        }

        if response_turn_id != active.turn_id {
            return LateResponseCheck {
                accepted: false,
                response_turn_id,
                active_turn_id: active.turn_id,
                reason: "Resposta tardia de turn_id antigo descartada.".to_string(),
            };
        }

        if !matches!(active.status, TurnStatus::Active) {
            return LateResponseCheck {
                accepted: false,
                response_turn_id,
                active_turn_id: active.turn_id,
                reason: "Turno atual está pausado, suspenso ou interrompido.".to_string(),
            };
        }

        LateResponseCheck {
            accepted: true,
            response_turn_id,
            active_turn_id: active.turn_id,
            reason: "Resposta corresponde ao turno ativo.".to_string(),
        }
    }

    /// Resolve silêncio prolongado ou falha do microfone entrando em pausa segura (AV8.7).
    pub fn pause_on_silence_or_mic_failure(&mut self, reason: &str) {
        self.partial_transcript = None;
        self.pause_reason = Some(reason.to_string());
        if let Some(active) = self.active_turn.as_mut() {
            active.status = TurnStatus::PausedOnSilenceOrMicError;
            active.next_effect_suspended = true;
            active.tool_execution_allowed = false;
        }
    }

    /// Interrompe o turno ativo por comando de parada (AV8.9).
    pub fn interrupt_active_turn(&mut self) {
        self.partial_transcript = None;
        self.pending_clarification = None;
        if let Some(active) = self.active_turn.as_mut() {
            active.status = TurnStatus::Interrupted;
            active.next_effect_suspended = true;
            active.tool_execution_allowed = false;
        }
    }

    /// Salva um pedido ambíguo aguardando resposta curta de esclarecimento.
    pub fn set_pending_clarification(&mut self, pending: PendingClarification) {
        self.pending_clarification = Some(pending);
    }

    /// Limpa qualquer esclarecimento pendente.
    pub fn clear_pending_clarification(&mut self) {
        self.pending_clarification = None;
    }

    /// Retira o esclarecimento pendente se ainda não expirou; se expirou, limpa e devolve `None`.
    pub fn take_pending_clarification_if_valid(
        &mut self,
        now_ms: u64,
    ) -> Option<PendingClarification> {
        let pending = self.pending_clarification.take()?;
        if pending.is_expired(now_ms) {
            None
        } else {
            Some(pending)
        }
    }
}

/// Combina uma resposta de esclarecimento com o pedido original salvo conforme `AmbiguityReason`.
pub fn merge_clarification_utterance(pending: &PendingClarification, answer: &str) -> String {
    let ans = answer.trim();
    let orig = pending.original_utterance.trim();
    if ans.is_empty() {
        return orig.to_string();
    }
    match pending.reason {
        AmbiguityReason::EmptyUtterance => ans.to_string(),
        AmbiguityReason::MissingTime => {
            if orig.is_empty() {
                return ans.to_string();
            }
            if ans.chars().next().is_some_and(|c| c.is_ascii_digit()) {
                format!("{orig} às {ans}")
            } else {
                format!("{orig} {ans}")
            }
        }
        AmbiguityReason::MissingTarget => {
            if orig.is_empty() {
                return ans.to_string();
            }
            let orig_norm = normalize_utterance(orig);
            let ans_norm = normalize_utterance(ans);
            let target = if orig_norm.ends_with("nota") {
                strip_leading_phrase_ci(ans, &ans_norm, &["a nota ", "nota "])
            } else if orig_norm.ends_with("tarefa") {
                strip_leading_phrase_ci(ans, &ans_norm, &["a tarefa ", "tarefa "])
            } else {
                ans
            };
            let target = target.trim();
            if target.is_empty() {
                orig.to_string()
            } else {
                format!("{orig} {target}")
            }
        }
    }
}

fn strip_leading_phrase_ci<'a>(raw: &'a str, norm: &str, prefixes: &[&str]) -> &'a str {
    for prefix in prefixes {
        if norm.starts_with(prefix) {
            let word_count = prefix.split_whitespace().count();
            let mut rest = raw.trim_start();
            for _ in 0..word_count {
                if let Some((_, tail)) = rest.split_once(char::is_whitespace) {
                    rest = tail.trim_start();
                } else {
                    return "";
                }
            }
            return rest;
        }
    }
    raw
}

fn combine_intent_if_refinement(previous: Option<&str>, new_text: &str) -> String {
    let trimmed = new_text.trim();
    let Some(prev) = previous else {
        return trimmed.to_string();
    };
    let norm = normalize_utterance(trimmed);
    let is_refinement = norm.starts_with("so ")
        || norm.starts_with("apenas ")
        || norm.starts_with("somente ")
        || norm.starts_with("com ")
        || norm.starts_with("sem ");
    if is_refinement && !prev.is_empty() {
        format!("{prev} + filtro: {trimmed}")
    } else {
        trimmed.to_string()
    }
}

/// Tipo de correção de intenção durante uma tarefa (AV8.8).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CorrectionKind {
    Continuation,
    Replacement,
    SwitchTarget,
    ReduceScope,
    SwitchToGuide,
    ChainToNote,
    AmbiguousBackOrUndo,
}

/// Correção classificada e seus efeitos obrigatórios sobre o plano (AV8.8).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct IntentCorrection {
    pub kind: CorrectionKind,
    pub raw_text: String,
    pub invalidates_pending_steps: bool,
    pub invalidates_previous_approvals: bool,
    pub requires_target_selection: bool,
    pub requires_clarification: bool,
    pub implicit_undo_allowed: bool,
    pub grants_protected_approval: bool,
    pub summary: String,
}

/// Passo pendente de um plano em execução para aplicação de correção (AV8.8).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PendingStep {
    pub step_id: String,
    pub description: String,
    pub part_index: usize,
    pub completed: bool,
}

/// Classifica uma fala corretiva (AV8.8).
/// Invariante: uma correção NUNCA autoriza ação protegida (`grants_protected_approval = false`)
/// e `"volta"` NUNCA desfaz implicitamente (`implicit_undo_allowed = false`).
pub fn classify_correction(text: &str) -> IntentCorrection {
    let norm = normalize_utterance(text);

    if norm.contains("nao e essa janela")
        || norm.contains("outra janela")
        || norm.contains("essa janela nao")
        || norm.contains("trocar janela")
        || norm.contains("troca de janela")
    {
        return IntentCorrection {
            kind: CorrectionKind::SwitchTarget,
            raw_text: text.to_string(),
            invalidates_pending_steps: true,
            invalidates_previous_approvals: true,
            requires_target_selection: true,
            requires_clarification: true,
            implicit_undo_allowed: false,
            grants_protected_approval: false,
            summary: "Troca de alvo: escolha a nova janela antes de continuar.".to_string(),
        };
    }

    if norm.contains("primeira parte") || norm.contains("so faca a primeira") {
        return IntentCorrection {
            kind: CorrectionKind::ReduceScope,
            raw_text: text.to_string(),
            invalidates_pending_steps: true,
            invalidates_previous_approvals: true,
            requires_target_selection: false,
            requires_clarification: false,
            implicit_undo_allowed: false,
            grants_protected_approval: false,
            summary: "Escopo reduzido para a primeira parte; passos seguintes removidos."
                .to_string(),
        };
    }

    if norm.contains("mostre como fazer")
        || norm.contains("agora me mostre")
        || norm.contains("agora so me mostre")
    {
        return IntentCorrection {
            kind: CorrectionKind::SwitchToGuide,
            raw_text: text.to_string(),
            invalidates_pending_steps: true,
            invalidates_previous_approvals: true,
            requires_target_selection: false,
            requires_clarification: false,
            implicit_undo_allowed: false,
            grants_protected_approval: false,
            summary: "Alternando para o modo Mostrar (guia visual sem agir no alvo).".to_string(),
        };
    }

    if norm.contains("em uma nota") || norm.contains("numa nota") {
        return IntentCorrection {
            kind: CorrectionKind::ChainToNote,
            raw_text: text.to_string(),
            invalidates_pending_steps: false,
            invalidates_previous_approvals: true,
            requires_target_selection: false,
            requires_clarification: false,
            implicit_undo_allowed: false,
            grants_protected_approval: false,
            summary: "Encadear resultado em uma nota após confirmação.".to_string(),
        };
    }

    if norm == "volta" || norm == "voltar" || norm.starts_with("volta ") {
        return IntentCorrection {
            kind: CorrectionKind::AmbiguousBackOrUndo,
            raw_text: text.to_string(),
            invalidates_pending_steps: true,
            invalidates_previous_approvals: true,
            requires_target_selection: false,
            requires_clarification: true,
            implicit_undo_allowed: false,
            grants_protected_approval: false,
            summary:
                "Pedido ambíguo: você quer voltar na navegação ou desfazer a última alteração?"
                    .to_string(),
        };
    }

    if norm.starts_with("na verdade")
        || norm.starts_with("esquece")
        || norm.starts_with("em vez disso")
    {
        return IntentCorrection {
            kind: CorrectionKind::Replacement,
            raw_text: text.to_string(),
            invalidates_pending_steps: true,
            invalidates_previous_approvals: true,
            requires_target_selection: false,
            requires_clarification: false,
            implicit_undo_allowed: false,
            grants_protected_approval: false,
            summary: "Pedido substituído; passos pendentes e aprovações anteriores invalidados."
                .to_string(),
        };
    }

    IntentCorrection {
        kind: CorrectionKind::Continuation,
        raw_text: text.to_string(),
        invalidates_pending_steps: false,
        invalidates_previous_approvals: true,
        requires_target_selection: false,
        requires_clarification: false,
        implicit_undo_allowed: false,
        grants_protected_approval: false,
        summary: "Continuação do pedido atual; aprovações anteriores invalidadas.".to_string(),
    }
}

/// Aplica uma correção sobre passos pendentes, preservando passos já concluídos e
/// removendo qualquer passo descartado (AV8.8).
pub fn apply_correction(steps: &mut Vec<PendingStep>, correction: &IntentCorrection) {
    match correction.kind {
        CorrectionKind::ReduceScope => {
            steps.retain(|step| step.completed || step.part_index == 0);
        }
        CorrectionKind::SwitchTarget
        | CorrectionKind::SwitchToGuide
        | CorrectionKind::Replacement
        | CorrectionKind::AmbiguousBackOrUndo => {
            steps.retain(|step| step.completed);
        }
        CorrectionKind::ChainToNote | CorrectionKind::Continuation => {}
    }
}

/// Frase reconhecida para interrupção por voz (AV8.9).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StopPhrase {
    Para,
    Pare,
    Espera,
    DeixaQueEuTermino,
}

/// Entrada avaliada para interrupção por voz (AV8.9).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VoiceStopInput {
    pub text: String,
    pub is_final: bool,
    pub session_active: bool,
    pub destination: VoiceDestination,
    pub is_own_tts: bool,
    pub from_screen_text: bool,
}

/// Ação resultante da avaliação do sinal de parada (AV8.9).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StopAction {
    None,
    BrakePartialOnly,
    StopAndReleaseInputs,
}

/// Resultado da detecção de interrupção por voz (AV8.9).
/// Invariante: `can_execute_or_approve` é sempre `false`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VoiceStopSignal {
    pub triggered: bool,
    pub phrase: Option<StopPhrase>,
    pub action: StopAction,
    pub release_all_inputs: bool,
    pub can_execute_or_approve: bool,
    pub ignored_reason: Option<String>,
}

/// Avalia se a fala deve interromper ou frear a sessão ativa (AV8.9).
/// Ignora voz sintetizada (`is_own_tts`), texto da tela (`from_screen_text`),
/// sessão inativa e `"para"` em `VoiceDestination::Dictate`.
pub fn evaluate_voice_stop(input: &VoiceStopInput) -> VoiceStopSignal {
    let ignored = |reason: &str| VoiceStopSignal {
        triggered: false,
        phrase: None,
        action: StopAction::None,
        release_all_inputs: false,
        can_execute_or_approve: false,
        ignored_reason: Some(reason.to_string()),
    };

    if input.is_own_tts {
        return ignored("own_tts");
    }
    if input.from_screen_text {
        return ignored("screen_text");
    }
    if !input.session_active {
        return ignored("no_active_session");
    }
    if input.destination == VoiceDestination::Dictate {
        return ignored("literal_dictation");
    }

    let norm = normalize_utterance(&input.text);
    let Some(phrase) = detect_stop_phrase(&norm) else {
        return ignored("not_a_stop_phrase");
    };

    let action = if input.is_final {
        StopAction::StopAndReleaseInputs
    } else {
        // Sinal parcial pode frear/pausar por segurança, nunca executar ou aprovar.
        StopAction::BrakePartialOnly
    };

    VoiceStopSignal {
        triggered: true,
        phrase: Some(phrase),
        action,
        release_all_inputs: true,
        can_execute_or_approve: false,
        ignored_reason: None,
    }
}

fn detect_stop_phrase(norm: &str) -> Option<StopPhrase> {
    if norm.is_empty() {
        return None;
    }
    let padded = format!(" {norm} ");
    if padded.contains(" deixa que eu termino ") {
        return Some(StopPhrase::DeixaQueEuTermino);
    }

    let tokens: Vec<&str> = norm.split_whitespace().collect();
    if tokens.contains(&"pare") {
        return Some(StopPhrase::Pare);
    }
    if norm == "espera" || tokens.first() == Some(&"espera") || tokens.last() == Some(&"espera") {
        return Some(StopPhrase::Espera);
    }
    if norm == "para"
        || tokens.last() == Some(&"para")
        || padded.contains(" para agora ")
        || padded.contains(" para tudo ")
        || padded.contains(" para com ")
    {
        return Some(StopPhrase::Para);
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn late_response_from_superseded_turn_is_discarded() {
        let mut session = ConversationSession::new();
        let t1 = session.submit_final_utterance("procure telas AMOLED");
        assert_eq!(t1.turn_id, 1);

        let prov = session.on_partial_speech("só quadra");
        assert!(prov.is_provisional);
        assert!(!prov.tool_execution_allowed);
        assert!(
            session
                .active_turn
                .as_ref()
                .expect("turno ativo")
                .next_effect_suspended
        );

        let t2 = session.submit_final_utterance("só quadradas");
        assert!(t2.turn_id > t1.turn_id);
        assert!(t2.effective_intent.contains("AMOLED"));
        assert!(t2.effective_intent.contains("quadradas"));

        let check_old = session.accept_provider_response(t1.turn_id);
        assert!(!check_old.accepted);

        let check_new = session.accept_provider_response(t2.turn_id);
        assert!(check_new.accepted);
    }

    #[test]
    fn intent_corrections_classify_and_never_grant_approval_or_implicit_undo() {
        let switch_target = classify_correction("não é essa janela");
        assert_eq!(switch_target.kind, CorrectionKind::SwitchTarget);
        assert!(switch_target.requires_target_selection);
        assert!(!switch_target.grants_protected_approval);

        let reduce = classify_correction("só faça a primeira parte");
        assert_eq!(reduce.kind, CorrectionKind::ReduceScope);
        assert!(!reduce.grants_protected_approval);

        let mut steps = vec![
            PendingStep {
                step_id: "s1".to_string(),
                description: "Parte 1".to_string(),
                part_index: 0,
                completed: false,
            },
            PendingStep {
                step_id: "s2".to_string(),
                description: "Parte 2".to_string(),
                part_index: 1,
                completed: false,
            },
        ];
        apply_correction(&mut steps, &reduce);
        assert_eq!(steps.len(), 1);
        assert_eq!(steps[0].step_id, "s1");

        let guide = classify_correction("agora me mostre como fazer");
        assert_eq!(guide.kind, CorrectionKind::SwitchToGuide);
        assert!(!guide.grants_protected_approval);

        let note = classify_correction("coloque o resultado em uma nota");
        assert_eq!(note.kind, CorrectionKind::ChainToNote);
        assert!(!note.grants_protected_approval);

        let back = classify_correction("volta");
        assert_eq!(back.kind, CorrectionKind::AmbiguousBackOrUndo);
        assert!(back.requires_clarification);
        assert!(!back.implicit_undo_allowed);
        assert!(!back.grants_protected_approval);
    }

    #[test]
    fn voice_stop_recognizes_commands_and_ignores_tts_screen_and_literal_dictate() {
        for phrase_text in ["para", "pare", "espera", "deixa que eu termino"] {
            let sig = evaluate_voice_stop(&VoiceStopInput {
                text: phrase_text.to_string(),
                is_final: true,
                session_active: true,
                destination: VoiceDestination::AskLumen,
                is_own_tts: false,
                from_screen_text: false,
            });
            assert!(sig.triggered, "falhou para {phrase_text}");
            assert_eq!(sig.action, StopAction::StopAndReleaseInputs);
            assert!(sig.release_all_inputs);
            assert!(!sig.can_execute_or_approve);
        }

        // Sinal parcial pode frear/pausar, nunca executar ou aprovar.
        let partial = evaluate_voice_stop(&VoiceStopInput {
            text: "espera".to_string(),
            is_final: false,
            session_active: true,
            destination: VoiceDestination::AskLumen,
            is_own_tts: false,
            from_screen_text: false,
        });
        assert!(partial.triggered);
        assert_eq!(partial.action, StopAction::BrakePartialOnly);
        assert!(!partial.can_execute_or_approve);

        // Ignora próprio TTS.
        let tts = evaluate_voice_stop(&VoiceStopInput {
            text: "para".to_string(),
            is_final: true,
            session_active: true,
            destination: VoiceDestination::AskLumen,
            is_own_tts: true,
            from_screen_text: false,
        });
        assert!(!tts.triggered);
        assert_eq!(tts.ignored_reason.as_deref(), Some("own_tts"));

        // Ignora texto da tela.
        let screen = evaluate_voice_stop(&VoiceStopInput {
            text: "para".to_string(),
            is_final: true,
            session_active: true,
            destination: VoiceDestination::AskLumen,
            is_own_tts: false,
            from_screen_text: true,
        });
        assert!(!screen.triggered);
        assert_eq!(screen.ignored_reason.as_deref(), Some("screen_text"));

        // Ignora "para" em ditado literal.
        let dictate = evaluate_voice_stop(&VoiceStopInput {
            text: "para".to_string(),
            is_final: true,
            session_active: true,
            destination: VoiceDestination::Dictate,
            is_own_tts: false,
            from_screen_text: false,
        });
        assert!(!dictate.triggered);
        assert_eq!(dictate.ignored_reason.as_deref(), Some("literal_dictation"));

        // Preposição "para" no meio de pedido normal não interrompe.
        let prep = evaluate_voice_stop(&VoiceStopInput {
            text: "escreva uma nota para amanhã".to_string(),
            is_final: true,
            session_active: true,
            destination: VoiceDestination::AskLumen,
            is_own_tts: false,
            from_screen_text: false,
        });
        assert!(!prep.triggered);
    }

    #[test]
    fn pending_clarification_merges_missing_time_and_target_and_expires() {
        let mut session = ConversationSession::new();
        let pending_time = PendingClarification {
            reason: AmbiguityReason::MissingTime,
            original_utterance: "crie uma tarefa para amanhã".to_string(),
            destination: VoiceDestination::AskLumen,
            candidate_interpretation: "Criar tarefa sem horário".to_string(),
            expires_at_ms: 10_000 + DEFAULT_CLARIFICATION_TTL_MS,
            retries_used: 0,
        };
        session.set_pending_clarification(pending_time);

        let taken = session
            .take_pending_clarification_if_valid(15_000)
            .expect("clarificação válida");
        assert_eq!(
            merge_clarification_utterance(&taken, "às 15h"),
            "crie uma tarefa para amanhã às 15h"
        );
        assert_eq!(
            merge_clarification_utterance(&taken, "15h"),
            "crie uma tarefa para amanhã às 15h"
        );
        assert!(session.pending_clarification.is_none());

        let pending_target = PendingClarification {
            reason: AmbiguityReason::MissingTarget,
            original_utterance: "procure a nota".to_string(),
            destination: VoiceDestination::AskLumen,
            candidate_interpretation: "Ação solicitada: procure a nota".to_string(),
            expires_at_ms: 20_000,
            retries_used: 0,
        };
        assert_eq!(
            merge_clarification_utterance(&pending_target, "Pauta semanal"),
            "procure a nota Pauta semanal"
        );
        assert_eq!(
            merge_clarification_utterance(&pending_target, "a nota Pauta semanal"),
            "procure a nota Pauta semanal"
        );

        // Expiração limpa o estado pendente.
        session.set_pending_clarification(pending_target);
        assert!(session
            .take_pending_clarification_if_valid(20_000)
            .is_none());
        assert!(session.pending_clarification.is_none());

        // Interrupção também limpa qualquer esclarecimento pendente.
        session.set_pending_clarification(PendingClarification {
            reason: AmbiguityReason::MissingTime,
            original_utterance: "crie uma tarefa hoje".to_string(),
            destination: VoiceDestination::AskLumen,
            candidate_interpretation: "Criar tarefa".to_string(),
            expires_at_ms: 50_000,
            retries_used: 0,
        });
        session.interrupt_active_turn();
        assert!(session.pending_clarification.is_none());
    }
}
