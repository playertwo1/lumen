//! Retomada contextual em memória sem repetição de efeitos comprovados (AV8.10).

use serde::{Deserialize, Serialize};

/// Identidade da janela vinculada ao checkpoint em memória (AV8.10).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WindowBinding {
    pub window_id: String,
    pub title: String,
    pub app_name: String,
}

/// Estado efêmero guardado exclusivamente em memória durante pausa (AV8.10).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CheckpointState {
    pub last_verified_action_id: String,
    pub last_verified_summary: String,
    pub completed_action_ids: Vec<String>,
    pub next_goal: String,
    pub window_binding: WindowBinding,
    pub permissions_valid: bool,
    pub evidence_intact: bool,
    pub expires_at_ms: u64,
}

/// Decisão ao avaliar retomada após ouvir "continua" (AV8.10).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ResumeDecision {
    ResumeFromNextGoal,
    NeedsTargetReview,
    NeedsReapproval,
    NeedsManualReconciliation,
}

/// Resultado da avaliação de retomada contextual (AV8.10).
/// Invariante: `repeat_last_verified_action` é sempre `false` (nunca recria nota/tarefa já criada).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResumeEvaluation {
    pub decision: ResumeDecision,
    pub can_continue_automatically: bool,
    pub repeat_last_verified_action: bool,
    pub skipped_action_ids: Vec<String>,
    pub differences: Vec<String>,
    pub requires_click: bool,
}

impl ResumeEvaluation {
    /// Verdadeiro quando a retomada exige reconciliação ou revisão manual antes de prosseguir.
    pub fn requires_manual_review(&self) -> bool {
        !matches!(self.decision, ResumeDecision::ResumeFromNextGoal)
    }
}

/// Repositório exclusivamente em memória para checkpoints de retomada (esquecido ao encerrar).
#[derive(Debug, Clone, Default)]
pub struct CheckpointStore {
    current: Option<CheckpointState>,
}

impl CheckpointStore {
    pub fn new() -> Self {
        Self { current: None }
    }

    pub fn save(&mut self, checkpoint: CheckpointState) {
        self.current = Some(checkpoint);
    }

    pub fn current(&self) -> Option<&CheckpointState> {
        self.current.as_ref()
    }

    /// Esquece o estado em memória ao encerrar ou concluir (AV8.10).
    pub fn forget_on_shutdown(&mut self) {
        self.current = None;
    }
}

/// Avalia se a execução pausada pode retomar a partir do próximo objetivo ou exige
/// reconciliação/revisão manual (AV8.10).
/// Nunca repete `last_verified_action_id` (ex.: nunca recria uma nota ou tarefa já criada).
pub fn evaluate_resume(
    checkpoint: Option<&CheckpointState>,
    current_window: Option<&WindowBinding>,
    now_ms: u64,
    restarted: bool,
) -> ResumeEvaluation {
    if restarted {
        let skipped = checkpoint.map(collect_skipped_ids).unwrap_or_default();
        return ResumeEvaluation {
            decision: ResumeDecision::NeedsManualReconciliation,
            can_continue_automatically: false,
            repeat_last_verified_action: false,
            skipped_action_ids: skipped,
            differences: vec![
                "Aplicativo foi reiniciado; estado efêmero exige reconciliação manual antes de continuar."
                    .to_string(),
            ],
            requires_click: true,
        };
    }

    let Some(cp) = checkpoint else {
        return ResumeEvaluation {
            decision: ResumeDecision::NeedsManualReconciliation,
            can_continue_automatically: false,
            repeat_last_verified_action: false,
            skipped_action_ids: Vec::new(),
            differences: vec![
                "Nenhum checkpoint em memória disponível para retomada segura.".to_string(),
            ],
            requires_click: true,
        };
    };

    let skipped_action_ids = collect_skipped_ids(cp);
    let mut differences = Vec::new();

    if !cp.evidence_intact {
        differences.push(
            "Evidência do último passo foi perdida; é necessário reconciliar antes de continuar."
                .to_string(),
        );
    }

    let expired = now_ms >= cp.expires_at_ms;
    if expired {
        differences.push("Prazo de validade do checkpoint expirou durante a pausa.".to_string());
    }

    let window_changed = match current_window {
        Some(win) => win != &cp.window_binding,
        None => true,
    };
    if window_changed {
        let current_label = current_window
            .map(|w| w.title.as_str())
            .unwrap_or("nenhuma janela ativa");
        differences.push(format!(
            "A janela mudou durante a pausa (esperada: \"{}\", atual: \"{}\").",
            cp.window_binding.title, current_label
        ));
    }

    if !cp.permissions_valid {
        differences.push(
            "As permissões anteriores não são mais válidas; é necessário novo clique.".to_string(),
        );
    }

    let decision = if !cp.evidence_intact || expired {
        ResumeDecision::NeedsManualReconciliation
    } else if window_changed {
        ResumeDecision::NeedsTargetReview
    } else if !cp.permissions_valid {
        ResumeDecision::NeedsReapproval
    } else {
        ResumeDecision::ResumeFromNextGoal
    };

    let can_continue_automatically = decision == ResumeDecision::ResumeFromNextGoal;

    ResumeEvaluation {
        decision,
        can_continue_automatically,
        repeat_last_verified_action: false,
        skipped_action_ids,
        differences,
        requires_click: !can_continue_automatically,
    }
}

fn collect_skipped_ids(cp: &CheckpointState) -> Vec<String> {
    let mut ids = Vec::with_capacity(cp.completed_action_ids.len() + 1);
    if !cp.last_verified_action_id.is_empty() {
        ids.push(cp.last_verified_action_id.clone());
    }
    for id in &cp.completed_action_ids {
        if !id.is_empty() && !ids.contains(id) {
            ids.push(id.clone());
        }
    }
    ids
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_window(id: &str, title: &str) -> WindowBinding {
        WindowBinding {
            window_id: id.to_string(),
            title: title.to_string(),
            app_name: "Anotador".to_string(),
        }
    }

    fn sample_checkpoint() -> CheckpointState {
        CheckpointState {
            last_verified_action_id: "note-create-42".to_string(),
            last_verified_summary: "Nota criada no ambiente de teste".to_string(),
            completed_action_ids: vec!["note-create-42".to_string()],
            next_goal: "Anexar resumo na nota criada".to_string(),
            window_binding: sample_window("win-1", "Nota: Pauta"),
            permissions_valid: true,
            evidence_intact: true,
            expires_at_ms: 10_000,
        }
    }

    #[test]
    fn resume_after_window_change_requires_target_review_and_never_recreates_note() {
        let cp = sample_checkpoint();
        let changed = sample_window("win-2", "Outro Aplicativo");
        let eval = evaluate_resume(Some(&cp), Some(&changed), 5_000, false);

        assert_eq!(eval.decision, ResumeDecision::NeedsTargetReview);
        assert!(eval.requires_manual_review());
        assert!(!eval.can_continue_automatically);
        assert!(!eval.repeat_last_verified_action);
        assert!(eval
            .skipped_action_ids
            .contains(&"note-create-42".to_string()));
        assert!(eval.requires_click);
        assert!(!eval.differences.is_empty());
    }

    #[test]
    fn resume_after_restart_or_expiration_requires_manual_reconciliation() {
        let cp = sample_checkpoint();
        let same_window = sample_window("win-1", "Nota: Pauta");

        let after_restart = evaluate_resume(Some(&cp), Some(&same_window), 5_000, true);
        assert_eq!(
            after_restart.decision,
            ResumeDecision::NeedsManualReconciliation
        );
        assert!(!after_restart.repeat_last_verified_action);
        assert!(after_restart.requires_manual_review());

        let after_expiry = evaluate_resume(Some(&cp), Some(&same_window), 10_000, false);
        assert_eq!(
            after_expiry.decision,
            ResumeDecision::NeedsManualReconciliation
        );
        assert!(!after_expiry.repeat_last_verified_action);
        assert!(after_expiry.requires_manual_review());
    }

    #[test]
    fn resume_with_intact_context_continues_from_next_goal_without_repeating_note() {
        let mut store = CheckpointStore::new();
        store.save(sample_checkpoint());
        let same_window = sample_window("win-1", "Nota: Pauta");

        let eval = evaluate_resume(store.current(), Some(&same_window), 5_000, false);
        assert_eq!(eval.decision, ResumeDecision::ResumeFromNextGoal);
        assert!(eval.can_continue_automatically);
        assert!(!eval.repeat_last_verified_action);
        assert!(!eval.requires_click);

        store.forget_on_shutdown();
        assert!(store.current().is_none());
    }
}
