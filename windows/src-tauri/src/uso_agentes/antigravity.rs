//! Controle de rodadas dos hooks do Antigravity: ele reenvia e atrasa eventos, e sem esse controle a
//! ilha mostraria o mesmo fim de turno duas vezes ou reabriria uma rodada já encerrada. Só guarda o
//! que decide "notificar o fim do turno" e "descartar reentrega ou atraso"; não guarda tarefas.

use std::collections::{BTreeSet, HashMap};
use std::sync::Mutex;

use ring::digest::{digest, SHA256};
use serde_json::Value;

const MAX_TRACKED_AGY_CONVS: usize = 128;
const MAX_FINALIZED_EXEC_NUMS: usize = 64;

/// Estado por conversa para distinguir rodadas e descartar reentregas e atrasos.
#[derive(Debug, Default)]
struct ConvState {
    last_terminal_task_id: Option<String>,
    highest_finalized_exec_num: Option<u64>,
    finalized_exec_nums: BTreeSet<u64>,
    turn_active: bool,
    turn_generation: u64,
    unnumbered_finalized_gen: Option<u64>,
    last_seen_ms: i64,
}

/// Classificação do evento de parada do Antigravity.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StopKind {
    Success,
    Failure,
    Interrupted,
    Background,
    Inconclusive,
}

/// Resultado da aplicação de um hook do Antigravity.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HookOutcome {
    pub stop_kind: Option<StopKind>,
    pub duplicate_or_stale: bool,
}

impl HookOutcome {
    fn plain() -> Self {
        Self {
            stop_kind: None,
            duplicate_or_stale: false,
        }
    }

    fn stale(stop_kind: Option<StopKind>) -> Self {
        Self {
            stop_kind,
            duplicate_or_stale: true,
        }
    }
}

fn is_stale_or_finalized_exec_num(conv: &ConvState, exec_num: Option<u64>) -> bool {
    let Some(n) = exec_num else {
        return false;
    };
    conv.finalized_exec_nums.contains(&n)
        || conv.highest_finalized_exec_num.is_some_and(|h| n < h)
        || (conv.turn_active && conv.highest_finalized_exec_num.is_some_and(|h| n <= h))
}

#[derive(Default)]
pub struct Tracker {
    convs: Mutex<HashMap<String, ConvState>>,
}

impl Tracker {
    /// Processa um hook do Antigravity (já normalizado pelo relay) com controle de rodada.
    /// `None` quando o evento não diz nada ao controle (sem sessão, evento desconhecido, ferramenta
    /// sem nome).
    pub fn apply_hook(&self, payload: &Value, event: &str, now_ms: i64) -> Option<HookOutcome> {
        let session_id = session_id(payload)?;
        let exec_num = execution_num(payload);
        let is_stop_family = matches!(
            event,
            "Stop" | "StopFailure" | "Interrupt" | "StopPending" | "StopInconclusive"
        );
        let stop_kind = if is_stop_family {
            Some(classify_event_stop(payload, event))
        } else {
            None
        };
        let task_id = hook_task_id(payload, event, stop_kind)?;

        let mut tracker = self
            .convs
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if !tracker.contains_key(session_id) && tracker.len() >= MAX_TRACKED_AGY_CONVS {
            if let Some(oldest_key) = tracker
                .iter()
                .min_by_key(|(_, st)| st.last_seen_ms)
                .map(|(k, _)| k.clone())
            {
                tracker.remove(&oldest_key);
            }
        }
        let conv = tracker.entry(session_id.to_string()).or_default();
        conv.last_seen_ms = conv.last_seen_ms.max(now_ms);

        match event {
            "UserPromptSubmit" | "PreToolUse" | "PostToolUse" => {
                if is_stale_or_finalized_exec_num(conv, exec_num) {
                    return Some(HookOutcome::stale(None));
                }
                conv.turn_active = true;
                conv.turn_generation = conv.turn_generation.saturating_add(1);
                conv.last_terminal_task_id = None;
                Some(HookOutcome::plain())
            }
            "PostToolUseFailure" => {
                if (!conv.turn_active && conv.last_terminal_task_id.is_some())
                    || is_stale_or_finalized_exec_num(conv, exec_num)
                {
                    return Some(HookOutcome::stale(None));
                }
                conv.turn_active = true;
                Some(HookOutcome::plain())
            }
            "Notification" => Some(HookOutcome::plain()),
            "SessionEnd" => {
                conv.turn_active = false;
                conv.last_terminal_task_id = None;
                Some(HookOutcome::plain())
            }
            _ if is_stop_family => {
                let kind = stop_kind.unwrap_or(StopKind::Inconclusive);
                if is_stale_or_finalized_exec_num(conv, exec_num) {
                    return Some(HookOutcome::stale(Some(kind)));
                }
                match kind {
                    StopKind::Background => {
                        conv.turn_active = true;
                        conv.last_terminal_task_id = None;
                        Some(HookOutcome {
                            stop_kind: Some(kind),
                            ..HookOutcome::plain()
                        })
                    }
                    StopKind::Inconclusive => {
                        conv.turn_active = false;
                        conv.last_terminal_task_id = None;
                        Some(HookOutcome {
                            stop_kind: Some(kind),
                            ..HookOutcome::plain()
                        })
                    }
                    StopKind::Success | StopKind::Failure | StopKind::Interrupted => {
                        let fully_idle = payload.get("fullyIdle").and_then(Value::as_bool);
                        if exec_num.is_none()
                            && kind == StopKind::Success
                            && !conv.turn_active
                            && conv.unnumbered_finalized_gen == Some(conv.turn_generation)
                        {
                            return Some(HookOutcome::stale(Some(kind)));
                        }
                        conv.turn_active = false;
                        if let Some(n) = exec_num {
                            if kind == StopKind::Success || fully_idle != Some(false) {
                                conv.finalized_exec_nums.insert(n);
                                while conv.finalized_exec_nums.len() > MAX_FINALIZED_EXEC_NUMS {
                                    if let Some(first) =
                                        conv.finalized_exec_nums.iter().next().copied()
                                    {
                                        conv.finalized_exec_nums.remove(&first);
                                    } else {
                                        break;
                                    }
                                }
                                conv.highest_finalized_exec_num =
                                    Some(conv.highest_finalized_exec_num.map_or(n, |h| h.max(n)));
                            }
                        } else if kind == StopKind::Success {
                            conv.unnumbered_finalized_gen = Some(conv.turn_generation);
                        }
                        conv.last_terminal_task_id = Some(task_id);
                        Some(HookOutcome {
                            stop_kind: Some(kind),
                            duplicate_or_stale: false,
                        })
                    }
                }
            }
            _ => None,
        }
    }
}

fn session_id(payload: &Value) -> Option<&str> {
    payload
        .get("session_id")
        .or_else(|| payload.get("conversationId"))
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
}

fn execution_num(payload: &Value) -> Option<u64> {
    payload.get("executionNum").and_then(|v| {
        v.as_u64()
            .or_else(|| v.as_i64().and_then(|n| u64::try_from(n).ok()))
    })
}

fn round_id(session_id: &str, execution_num: u64) -> String {
    sha256_hex(&format!("antigravity\0{session_id}\0{execution_num}"))[..24].to_string()
}

fn sha256_hex(input: &str) -> String {
    let d = digest(&SHA256, input.as_bytes());
    let mut out = String::with_capacity(64);
    for b in d.as_ref() {
        use std::fmt::Write;
        let _ = write!(&mut out, "{:02x}", b);
    }
    out
}

/// Classifica o payload de parada do Antigravity em sucesso, falha, interrupção, trabalho em
/// segundo plano ou inconclusivo.
pub fn classify_stop(payload: &Value) -> StopKind {
    let reason = payload
        .get("terminationReason")
        .and_then(Value::as_str)
        .map(|s| s.trim().to_ascii_lowercase());
    let fully_idle = payload.get("fullyIdle").and_then(Value::as_bool);
    let continuation_active = payload
        .get("continuationActive")
        .and_then(Value::as_bool)
        .unwrap_or(false)
        || payload
            .get("isContinuation")
            .and_then(Value::as_bool)
            .unwrap_or(false);
    let has_error_indicator = payload
        .get("status")
        .and_then(Value::as_str)
        .is_some_and(|s| {
            matches!(
                s.trim().to_ascii_lowercase().as_str(),
                "error" | "failed" | "failure"
            )
        })
        || payload.get("is_error").and_then(Value::as_bool) == Some(true)
        || payload.get("error").is_some_and(|e| {
            !e.is_null()
                && e != &Value::Bool(false)
                && e.as_str().map_or(true, |s| !s.trim().is_empty())
        });

    match reason.as_deref() {
        Some("user_canceled" | "user_cancelled") => {
            if has_error_indicator {
                StopKind::Failure
            } else {
                StopKind::Interrupted
            }
        }
        _ if has_error_indicator => StopKind::Failure,
        Some(
            "error"
            | "max_steps_exceeded"
            | "max_invocations"
            | "max_forced_invocations"
            | "max_token_budget_exceeded",
        ) => StopKind::Failure,
        _ if continuation_active => StopKind::Background,
        Some("no_tool_call" | "model_stop") => match fully_idle {
            Some(true) => StopKind::Success,
            Some(false) => StopKind::Background,
            None => StopKind::Inconclusive,
        },
        _ if fully_idle == Some(false) => StopKind::Background,
        _ => StopKind::Inconclusive,
    }
}

fn classify_event_stop(payload: &Value, event: &str) -> StopKind {
    match event {
        "StopFailure" => StopKind::Failure,
        "Interrupt" => StopKind::Interrupted,
        "StopPending" => StopKind::Background,
        "StopInconclusive" => StopKind::Inconclusive,
        _ => classify_stop(payload),
    }
}

/// O id da tarefa que o evento abre ou fecha; `None` quando o evento não conta (PostInvocation chega
/// como PostToolUse sem ferramenta, e não pode reabrir uma rodada parada).
fn hook_task_id(payload: &Value, event: &str, stop_kind: Option<StopKind>) -> Option<String> {
    let session = session_id(payload)?;
    let exec_num = execution_num(payload);
    let mut task_id = sha256_hex(session);
    match event {
        "UserPromptSubmit" | "PostToolUseFailure" | "Notification" | "SessionEnd" => {}
        "PreToolUse" | "PostToolUse" => {
            payload
                .get("tool_name")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())?;
        }
        "Stop" | "StopFailure" | "Interrupt" | "StopPending" | "StopInconclusive" => {
            if matches!(
                stop_kind,
                Some(StopKind::Success | StopKind::Failure | StopKind::Interrupted)
            ) {
                if let Some(n) = exec_num {
                    task_id = round_id(session, n);
                }
            }
        }
        _ => return None,
    }
    Some(task_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn stop_fixtures_and_all_four_outcomes() {
        let now = 1_700_000_000_000;

        // 1. Sucesso confirmado
        let m = Tracker::default();
        m.apply_hook(
            &json!({"session_id": "conv-ok", "cwd": "C:/proj/lumen"}),
            "UserPromptSubmit",
            now,
        );
        let ok_payload = json!({
            "conversationId": "conv-ok", "executionNum": 1,
            "terminationReason": "NO_TOOL_CALL", "fullyIdle": true
        });
        let out_ok = m.apply_hook(&ok_payload, "Stop", now + 1000).unwrap();
        assert_eq!(out_ok.stop_kind, Some(StopKind::Success));

        // 2. Erro sem campo `status` -> falha (nunca sucesso)
        let m_err = Tracker::default();
        let fixture_a = json!({
            "conversationId": "fixture-a", "executionNum": 1,
            "terminationReason": "error", "fullyIdle": true
        });
        let out_a = m_err.apply_hook(&fixture_a, "Stop", now + 1000).unwrap();
        assert_eq!(out_a.stop_kind, Some(StopKind::Failure));
        for reason in [
            "max_steps_exceeded",
            "MAX_INVOCATIONS",
            "MAX_TOKEN_BUDGET_EXCEEDED",
        ] {
            let p = json!({"conversationId": "lim", "executionNum": 1, "terminationReason": reason, "fullyIdle": true});
            assert_eq!(classify_stop(&p), StopKind::Failure, "{reason}");
        }

        // 3. model_stop com fullyIdle: false -> segundo plano, sem notificar
        let m_bg = Tracker::default();
        let fixture_b = json!({
            "conversationId": "fixture-b", "executionNum": 2,
            "terminationReason": "model_stop", "fullyIdle": false
        });
        let out_b = m_bg.apply_hook(&fixture_b, "Stop", now).unwrap();
        assert_eq!(out_b.stop_kind, Some(StopKind::Background));
        // Se o mesmo executionNum chegar depois com fullyIdle: true, conclui normalmente.
        let out_b_fin = m_bg
            .apply_hook(
                &json!({"conversationId": "fixture-b", "executionNum": 2, "terminationReason": "model_stop", "fullyIdle": true}),
                "Stop",
                now + 20_000,
            )
            .unwrap();
        assert_eq!(out_b_fin.stop_kind, Some(StopKind::Success));

        // 4. Cancelamento explícito -> interrompido, sem notificar
        let m_int = Tracker::default();
        let out_int = m_int
            .apply_hook(
                &json!({"conversationId": "conv-int", "executionNum": 1, "terminationReason": "USER_CANCELED", "fullyIdle": true}),
                "Stop",
                now + 1000,
            )
            .unwrap();
        assert_eq!(out_int.stop_kind, Some(StopKind::Interrupted));

        // 5. Inconclusivo (terminador desconhecido ou campos críticos ausentes)
        for p in [
            json!({"conversationId": "inc-1", "executionNum": 1, "terminationReason": "TERMINAL_CUSTOM_HOOK", "fullyIdle": true}),
            json!({"conversationId": "inc-2", "executionNum": 1}),
            json!({"conversationId": "inc-3", "executionNum": 1, "terminationReason": "NO_TOOL_CALL"}),
        ] {
            let m_inc = Tracker::default();
            let out_inc = m_inc.apply_hook(&p, "Stop", now + 1000).unwrap();
            assert_eq!(out_inc.stop_kind, Some(StopKind::Inconclusive));
        }

        // 6. Erro de ferramenta no meio do turno e SessionEnd não notificam nada
        let m_mid = Tracker::default();
        m_mid.apply_hook(&json!({"session_id": "mid-1"}), "UserPromptSubmit", now);
        let mid_err = m_mid
            .apply_hook(
                &json!({"session_id": "mid-1", "tool_name": "run_command"}),
                "PostToolUseFailure",
                now + 500,
            )
            .unwrap();
        assert!(!mid_err.duplicate_or_stale);
        assert!(m_mid
            .apply_hook(&json!({"session_id": "mid-1"}), "SessionEnd", now + 1000)
            .is_some());
    }

    #[test]
    fn two_rounds_dedup_and_delayed_delivery() {
        let m = Tracker::default();
        let now = 1_700_000_000_000;

        m.apply_hook(&json!({"session_id": "same-conv"}), "UserPromptSubmit", now);
        let stop1 = json!({
            "conversationId": "same-conv", "executionNum": 1,
            "terminationReason": "NO_TOOL_CALL", "fullyIdle": true
        });
        let r1 = m.apply_hook(&stop1, "Stop", now + 1000).unwrap();
        assert_eq!(r1.stop_kind, Some(StopKind::Success));

        // Reentrega duplicada da rodada 1 não notifica de novo.
        let r1_dup = m.apply_hook(&stop1, "Stop", now + 1500).unwrap();
        assert!(r1_dup.duplicate_or_stale);

        // Rodada 2 na mesma conversa abre normalmente.
        let r2_pre = m
            .apply_hook(
                &json!({"session_id": "same-conv", "tool_name": "view_file"}),
                "PreToolUse",
                now + 2000,
            )
            .unwrap();
        assert!(!r2_pre.duplicate_or_stale);

        // Entrega atrasada da rodada 1 com a rodada 2 rodando não encerra a rodada 2.
        let delayed = m.apply_hook(&stop1, "Stop", now + 2500).unwrap();
        assert!(delayed.duplicate_or_stale);

        let stop2 = json!({
            "conversationId": "same-conv", "executionNum": 2,
            "terminationReason": "model_stop", "fullyIdle": true
        });
        let r2 = m.apply_hook(&stop2, "Stop", now + 3000).unwrap();
        assert_eq!(r2.stop_kind, Some(StopKind::Success));
        assert_ne!(
            hook_task_id(&stop1, "Stop", Some(StopKind::Success)),
            hook_task_id(&stop2, "Stop", Some(StopKind::Success))
        );
    }

    #[test]
    fn delayed_tool_from_finalized_round_is_ignored() {
        let m = Tracker::default();
        let now = 1_700_000_000_000;
        m.apply_hook(
            &json!({"conversationId": "conv-late", "executionNum": 1}),
            "UserPromptSubmit",
            now,
        );
        let stop1 = json!({
            "conversationId": "conv-late", "executionNum": 1,
            "terminationReason": "NO_TOOL_CALL", "fullyIdle": true
        });
        assert_eq!(
            m.apply_hook(&stop1, "Stop", now + 1000).unwrap().stop_kind,
            Some(StopKind::Success)
        );

        for event in ["PostToolUse", "PreToolUse", "PostToolUseFailure"] {
            let late = m
                .apply_hook(
                    &json!({
                        "conversationId": "conv-late", "executionNum": 1,
                        "tool_name": "run_command", "tool_input": { "command": "cargo test" }
                    }),
                    event,
                    now + 1500,
                )
                .unwrap();
            assert!(late.duplicate_or_stale, "{event}");
        }

        // Rodada 2 abre; uma ferramenta atrasada da rodada 1 continua descartada.
        let r2_pre = m
            .apply_hook(
                &json!({"conversationId": "conv-late", "executionNum": 2, "tool_name": "write_to_file"}),
                "PreToolUse",
                now + 2000,
            )
            .unwrap();
        assert!(!r2_pre.duplicate_or_stale);
        let late_r1 = m
            .apply_hook(
                &json!({"conversationId": "conv-late", "executionNum": 1, "tool_name": "view_file"}),
                "PostToolUse",
                now + 2500,
            )
            .unwrap();
        assert!(late_r1.duplicate_or_stale);
    }

    #[test]
    fn duplicate_failure_and_interrupt_mark_duplicate_or_stale() {
        let m = Tracker::default();
        let now = 1_700_000_000_000;

        let fail = json!({
            "conversationId": "conv-err", "executionNum": 1,
            "terminationReason": "error", "fullyIdle": true
        });
        let first_fail = m.apply_hook(&fail, "StopFailure", now).unwrap();
        assert!(!first_fail.duplicate_or_stale);
        let dup_fail = m.apply_hook(&fail, "StopFailure", now + 500).unwrap();
        assert!(dup_fail.duplicate_or_stale);

        let intr = json!({
            "conversationId": "conv-intr", "executionNum": 1,
            "terminationReason": "USER_CANCELED", "fullyIdle": true
        });
        let first_intr = m.apply_hook(&intr, "Interrupt", now).unwrap();
        assert!(!first_intr.duplicate_or_stale);
        let dup_intr = m.apply_hook(&intr, "Interrupt", now + 500).unwrap();
        assert!(dup_intr.duplicate_or_stale);
    }

    #[test]
    fn hook_without_session_or_tool_is_ignored() {
        let m = Tracker::default();
        assert!(m
            .apply_hook(&json!({"cwd":"C:/x"}), "PreToolUse", 1)
            .is_none());
        assert!(m
            .apply_hook(&json!({"session_id":"a"}), "Outro", 1)
            .is_none());
        // Abrir a sessão e o PostInvocation (PostToolUse sem ferramenta) não mudam nada.
        assert!(m
            .apply_hook(&json!({"session_id":"a"}), "SessionStart", 1)
            .is_none());
        assert!(m
            .apply_hook(&json!({"session_id":"a"}), "PostToolUse", 1)
            .is_none());
    }
}
