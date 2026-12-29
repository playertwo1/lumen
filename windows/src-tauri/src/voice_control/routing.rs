//! Roteamento de voz, destinos explícitos e desambiguação de alvo (AV8.1–AV8.3).

use serde::{Deserialize, Serialize};

use crate::text_fold::normalize_utterance;

/// Destino explícito escolhido para a captura de voz (AV8.1).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VoiceDestination {
    Dictate,
    EditSelection,
    Notetaker,
    AskLumen,
    Navigate,
}

/// Fala recebida do reconhecedor com contexto mínimo de roteamento.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SpeechUtterance {
    pub text: String,
    pub is_final: bool,
    pub destination: VoiceDestination,
    pub has_selection: bool,
    pub command_mode_enabled: bool,
}

/// Comandos internos declarados e regras curtas preservadas (AV8.1–AV8.2).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum InternalCommandKind {
    OpenNotetaker,
    SearchNote { query: String },
    ListTasks { scope: String },
    QuickRule { rule_id: String, summary: String },
}

/// Motivo de ambiguidade antes de gravar ou agir (AV8.2).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AmbiguityReason {
    EmptyUtterance,
    MissingTime,
    MissingTarget,
}

/// Decisão de roteamento para uma fala.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "route", rename_all = "snake_case")]
pub enum RouteDecision {
    /// Transcrição parcial: exibe prévia e jamais aciona ferramentas.
    ProvisionalPreview { text: String },
    /// Texto literal sem disparo de ferramenta.
    LiteralDictation {
        text: String,
        preserves_command_mode_toggle: bool,
    },
    /// Modo Comando automático sobre seleção de texto (AV4.6 / AV8.1).
    EditSelection { instruction: String },
    /// Entrada ditada diretamente para o Anotador.
    NotetakerEntry { text: String },
    /// Comando interno ou regra curta declarada.
    InternalCommand(InternalCommandKind),
    /// Pedido ambíguo que exige esclarecimento antes de gravar.
    AmbiguousRequest {
        reason: AmbiguityReason,
        candidate_interpretation: String,
        clarification_prompt: String,
    },
    /// Plano curto para app externo ou navegador autorizado (AV8.3).
    ExternalAppPlan {
        app_hint: String,
        action_summary: String,
        steps: Vec<String>,
    },
    /// Pedido composto encaminhado ao chat PC do Lumen.
    CompositePcChat { prompt: String },
}

/// Janela candidata identificada por acessibilidade/SO (AV8.3).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WindowCandidate {
    pub window_id: String,
    pub title: String,
    pub app_name: String,
    pub monitor_id: Option<String>,
    pub is_focused: bool,
}

/// Resultado da resolução de janela alvo (AV8.3).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "status", content = "data", rename_all = "snake_case")]
pub enum TargetResolution {
    NotFound,
    Unique(WindowCandidate),
    Ambiguous(Vec<WindowCandidate>),
}

/// Regra inviolável (AV8.1 / AV8.4):
/// texto provisório (`!is_final`) ou destino `Dictate` NUNCA disparam ferramentas.
pub fn can_trigger_tool(utterance: &SpeechUtterance) -> bool {
    if !utterance.is_final {
        return false;
    }
    if utterance.destination == VoiceDestination::Dictate {
        return false;
    }
    if utterance.destination == VoiceDestination::EditSelection
        && (!utterance.has_selection || !utterance.command_mode_enabled)
    {
        return false;
    }
    !utterance.text.trim().is_empty()
}

/// Classifica o roteamento de uma fala conforme destino, estado final/parcial e regras.
pub fn classify_route(utterance: &SpeechUtterance) -> RouteDecision {
    if !utterance.is_final {
        return RouteDecision::ProvisionalPreview {
            text: utterance.text.clone(),
        };
    }

    match utterance.destination {
        VoiceDestination::Dictate => RouteDecision::LiteralDictation {
            text: utterance.text.clone(),
            preserves_command_mode_toggle: utterance.command_mode_enabled,
        },
        VoiceDestination::EditSelection => {
            if utterance.has_selection && utterance.command_mode_enabled {
                RouteDecision::EditSelection {
                    instruction: utterance.text.trim().to_string(),
                }
            } else {
                RouteDecision::LiteralDictation {
                    text: utterance.text.clone(),
                    preserves_command_mode_toggle: true,
                }
            }
        }
        VoiceDestination::Notetaker => {
            let trimmed = utterance.text.trim();
            if trimmed.is_empty() {
                RouteDecision::AmbiguousRequest {
                    reason: AmbiguityReason::EmptyUtterance,
                    candidate_interpretation: "Sem texto para registrar na nota.".to_string(),
                    clarification_prompt: "O que você quer registrar no Anotador?".to_string(),
                }
            } else {
                RouteDecision::NotetakerEntry {
                    text: trimmed.to_string(),
                }
            }
        }
        VoiceDestination::Navigate => classify_navigation_route(utterance.text.trim()),
        VoiceDestination::AskLumen => classify_ask_lumen_route(utterance.text.trim()),
    }
}

/// Resolve uma janela alvo pelo título ou nome do aplicativo.
/// Múltiplas janelas compatíveis (ou com o mesmo título) retornam `TargetResolution::Ambiguous`.
pub fn resolve_target_window(query: &str, candidates: &[WindowCandidate]) -> TargetResolution {
    let norm_query = normalize_utterance(query);
    if norm_query.is_empty() {
        return if candidates.len() > 1 {
            TargetResolution::Ambiguous(candidates.to_vec())
        } else if let Some(single) = candidates.first() {
            TargetResolution::Unique(single.clone())
        } else {
            TargetResolution::NotFound
        };
    }

    let query_tokens: Vec<&str> = norm_query.split_whitespace().collect();
    let matched: Vec<WindowCandidate> = candidates
        .iter()
        .filter(|cand| {
            let title_norm = normalize_utterance(&cand.title);
            let app_norm = normalize_utterance(&cand.app_name);
            title_norm.contains(&norm_query)
                || app_norm.contains(&norm_query)
                || query_tokens
                    .iter()
                    .all(|tok| title_norm.contains(tok) || app_norm.contains(tok))
        })
        .cloned()
        .collect();

    match matched.len() {
        0 => TargetResolution::NotFound,
        1 => TargetResolution::Unique(matched.into_iter().next().expect("checked len == 1")),
        _ => TargetResolution::Ambiguous(matched),
    }
}

fn classify_navigation_route(raw: &str) -> RouteDecision {
    let norm = normalize_utterance(raw);
    if norm.is_empty() {
        return RouteDecision::AmbiguousRequest {
            reason: AmbiguityReason::MissingTarget,
            candidate_interpretation: "Navegação solicitada sem destino claro.".to_string(),
            clarification_prompt: "Qual página ou aplicativo autorizado você quer abrir?"
                .to_string(),
        };
    }
    if let Some(plan) = try_parse_external_app_plan(raw, &norm) {
        return plan;
    }
    RouteDecision::ExternalAppPlan {
        app_hint: "navegador_autorizado".to_string(),
        action_summary: raw.to_string(),
        steps: vec![
            "Confirmar aba ou janela autorizada".to_string(),
            format!("Executar navegação: {raw}"),
        ],
    }
}

fn classify_ask_lumen_route(raw: &str) -> RouteDecision {
    let norm = normalize_utterance(raw);
    if norm.is_empty() {
        return RouteDecision::AmbiguousRequest {
            reason: AmbiguityReason::EmptyUtterance,
            candidate_interpretation: "Pedido vazio.".to_string(),
            clarification_prompt: "Como posso ajudar?".to_string(),
        };
    }

    // 1. Comandos internos declarados (AV8.2)
    if let Some(cmd) = try_parse_internal_command(raw, &norm) {
        return RouteDecision::InternalCommand(cmd);
    }

    // 2. Pedidos ambíguos antes de gravar (AV8.2)
    if let Some(ambiguous) = try_detect_ambiguity(raw, &norm) {
        return ambiguous;
    }

    // 3. App externo autorizado (AV8.3)
    if let Some(plan) = try_parse_external_app_plan(raw, &norm) {
        return plan;
    }

    // 4. Pedido composto para o chat PC (AV8.1)
    RouteDecision::CompositePcChat {
        prompt: raw.to_string(),
    }
}

fn try_parse_internal_command(raw: &str, norm: &str) -> Option<InternalCommandKind> {
    if matches!(
        norm,
        "abra o anotador" | "abrir anotador" | "abrir o anotador" | "abre o anotador" | "anotador"
    ) {
        return Some(InternalCommandKind::OpenNotetaker);
    }

    for prefix in [
        "procure a nota ",
        "procurar a nota ",
        "procure nota ",
        "procurar nota ",
        "buscar nota ",
        "ache a nota ",
    ] {
        if let Some(rest) = norm.strip_prefix(prefix) {
            let query = extract_original_tail(raw, rest);
            if !query.is_empty() {
                return Some(InternalCommandKind::SearchNote { query });
            }
        }
    }

    if norm.contains("minhas tarefas") || norm.contains("listar tarefas") {
        let scope = if norm.contains("hoje") {
            "hoje"
        } else if norm.contains("amanha") {
            "amanha"
        } else {
            "todas"
        };
        return Some(InternalCommandKind::ListTasks {
            scope: scope.to_string(),
        });
    }

    // Regras curtas preservadas da M2b (AV8.1)
    if norm.starts_with("brilho ")
        || norm.contains("silenciar")
        || norm.contains("reativar som")
        || norm.contains("aumentar volume")
        || norm.contains("diminuir volume")
    {
        return Some(InternalCommandKind::QuickRule {
            rule_id: "quick_audio_or_display".to_string(),
            summary: raw.to_string(),
        });
    }

    None
}

fn try_detect_ambiguity(raw: &str, norm: &str) -> Option<RouteDecision> {
    if matches!(
        norm,
        "procure a nota" | "procurar nota" | "procure nota" | "apagar nota" | "apagar tarefa"
    ) {
        return Some(RouteDecision::AmbiguousRequest {
            reason: AmbiguityReason::MissingTarget,
            candidate_interpretation: format!("Ação solicitada: {raw}"),
            clarification_prompt: "Qual é o nome exato da nota ou tarefa?".to_string(),
        });
    }

    let mentions_task = norm.contains("tarefa") || norm.contains("lembrete");
    let mentions_create =
        norm.contains("crie") || norm.contains("criar") || norm.contains("agendar");
    let mentions_relative_day = norm.contains("amanha") || norm.contains("hoje");

    if mentions_task && mentions_create && mentions_relative_day && !has_explicit_time(norm) {
        return Some(RouteDecision::AmbiguousRequest {
            reason: AmbiguityReason::MissingTime,
            candidate_interpretation: format!("Criar tarefa ({raw}) sem horário definido"),
            clarification_prompt: "Para qual horário você quer agendar esta tarefa?".to_string(),
        });
    }

    None
}

fn try_parse_external_app_plan(raw: &str, norm: &str) -> Option<RouteDecision> {
    let known_apps = [
        ("bloco de notas", "Bloco de Notas"),
        ("notepad", "Bloco de Notas"),
        ("navegador", "Navegador"),
        ("chrome", "Chrome"),
        ("edge", "Edge"),
        ("firefox", "Firefox"),
        ("explorador", "Explorador de Arquivos"),
        ("configuracoes", "Configurações"),
        ("aplicativos padrao", "Aplicativos padrão"),
    ];

    for (needle, display) in known_apps {
        if norm.contains(needle) {
            let mut steps = vec![format!("Resolver janela de {display} por acessibilidade")];
            if let Some((_, after_e)) = raw.split_once(" e ") {
                let tail = after_e.trim();
                if !tail.is_empty() {
                    steps.push(format!("Executar ação: {tail}"));
                }
            } else {
                steps.push(format!("Executar no alvo: {raw}"));
            }
            return Some(RouteDecision::ExternalAppPlan {
                app_hint: display.to_string(),
                action_summary: raw.to_string(),
                steps,
            });
        }
    }

    None
}

fn has_explicit_time(norm: &str) -> bool {
    let tokens: Vec<&str> = norm.split_whitespace().collect();
    for (idx, token) in tokens.iter().enumerate() {
        // Exemplos: "14h", "14h30", "10h00", ou "as 10", "14 horas"
        if let Some(prefix) = token.strip_suffix('h') {
            if !prefix.is_empty() && prefix.chars().all(|c| c.is_ascii_digit()) {
                return true;
            }
        }
        if let Some((h, m)) = token.split_once('h') {
            if !h.is_empty()
                && !m.is_empty()
                && h.chars().all(|c| c.is_ascii_digit())
                && m.chars().all(|c| c.is_ascii_digit())
            {
                return true;
            }
        }
        if token.chars().all(|c| c.is_ascii_digit()) {
            let prev_is_as = idx > 0 && tokens[idx - 1] == "as";
            let next_is_hour = tokens
                .get(idx + 1)
                .is_some_and(|next| *next == "hora" || *next == "horas");
            if prev_is_as || next_is_hour {
                return true;
            }
        }
    }
    norm.contains("meio dia") || norm.contains("meia noite")
}

fn extract_original_tail(raw: &str, normalized_tail: &str) -> String {
    let count = normalized_tail.split_whitespace().count();
    if count == 0 {
        return String::new();
    }
    let words: Vec<&str> = raw.split_whitespace().collect();
    if words.len() >= count {
        words[words.len() - count..].join(" ")
    } else {
        normalized_tail.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn utterance(text: &str, is_final: bool, destination: VoiceDestination) -> SpeechUtterance {
        SpeechUtterance {
            text: text.to_string(),
            is_final,
            destination,
            has_selection: false,
            command_mode_enabled: true,
        }
    }

    #[test]
    fn provisional_text_never_triggers_tool() {
        let partial = utterance("abra o Anotador", false, VoiceDestination::AskLumen);
        assert!(!can_trigger_tool(&partial));
        assert!(matches!(
            classify_route(&partial),
            RouteDecision::ProvisionalPreview { .. }
        ));
    }

    #[test]
    fn dictate_is_always_literal_even_for_destructive_phrases() {
        let destructive = utterance("apague esta nota", true, VoiceDestination::Dictate);
        assert!(!can_trigger_tool(&destructive));
        assert!(matches!(
            classify_route(&destructive),
            RouteDecision::LiteralDictation { .. }
        ));

        let open_note = utterance("abra o Anotador", true, VoiceDestination::Dictate);
        assert!(!can_trigger_tool(&open_note));
        assert!(matches!(
            classify_route(&open_note),
            RouteDecision::LiteralDictation { .. }
        ));
    }

    #[test]
    fn edit_selection_respects_command_mode_toggle() {
        let with_mode = SpeechUtterance {
            text: "resuma em tópicos".to_string(),
            is_final: true,
            destination: VoiceDestination::EditSelection,
            has_selection: true,
            command_mode_enabled: true,
        };
        assert!(matches!(
            classify_route(&with_mode),
            RouteDecision::EditSelection { .. }
        ));

        let disabled_mode = SpeechUtterance {
            command_mode_enabled: false,
            ..with_mode
        };
        assert!(!can_trigger_tool(&disabled_mode));
        assert!(matches!(
            classify_route(&disabled_mode),
            RouteDecision::LiteralDictation { .. }
        ));
    }

    #[test]
    fn internal_commands_and_ambiguity_are_classified() {
        let open_cmd = utterance("abra o Anotador", true, VoiceDestination::AskLumen);
        assert!(can_trigger_tool(&open_cmd));
        assert_eq!(
            classify_route(&open_cmd),
            RouteDecision::InternalCommand(InternalCommandKind::OpenNotetaker)
        );

        let search_cmd = utterance("procure a nota Pauta", true, VoiceDestination::AskLumen);
        assert_eq!(
            classify_route(&search_cmd),
            RouteDecision::InternalCommand(InternalCommandKind::SearchNote {
                query: "Pauta".to_string()
            })
        );

        let tasks_cmd = utterance(
            "mostre minhas tarefas de hoje",
            true,
            VoiceDestination::AskLumen,
        );
        assert_eq!(
            classify_route(&tasks_cmd),
            RouteDecision::InternalCommand(InternalCommandKind::ListTasks {
                scope: "hoje".to_string()
            })
        );

        let ambiguous = utterance("crie uma tarefa amanhã", true, VoiceDestination::AskLumen);
        assert!(matches!(
            classify_route(&ambiguous),
            RouteDecision::AmbiguousRequest {
                reason: AmbiguityReason::MissingTime,
                ..
            }
        ));

        let with_time = utterance(
            "crie uma tarefa amanhã às 14h",
            true,
            VoiceDestination::AskLumen,
        );
        assert!(matches!(
            classify_route(&with_time),
            RouteDecision::CompositePcChat { .. }
        ));
    }

    #[test]
    fn external_app_and_duplicate_window_titles_return_ambiguous() {
        let ext = utterance(
            "abra o Bloco de Notas e escreva a pauta",
            true,
            VoiceDestination::AskLumen,
        );
        assert!(matches!(
            classify_route(&ext),
            RouteDecision::ExternalAppPlan { ref app_hint, .. } if app_hint == "Bloco de Notas"
        ));

        let windows = vec![
            WindowCandidate {
                window_id: "w1".to_string(),
                title: "Pauta.txt - Bloco de Notas".to_string(),
                app_name: "Bloco de Notas".to_string(),
                monitor_id: Some("mon-1".to_string()),
                is_focused: true,
            },
            WindowCandidate {
                window_id: "w2".to_string(),
                title: "Pauta.txt - Bloco de Notas".to_string(),
                app_name: "Bloco de Notas".to_string(),
                monitor_id: Some("mon-2".to_string()),
                is_focused: false,
            },
        ];

        match resolve_target_window("Bloco de Notas", &windows) {
            TargetResolution::Ambiguous(list) => assert_eq!(list.len(), 2),
            other => panic!("esperava Ambiguous, veio {other:?}"),
        }
    }
}
