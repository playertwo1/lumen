//! O uso que o Lumen já lê dos agentes de código sem chamar ninguém: as cotas do Claude e do Codex
//! (para a delegação, os vigias e o resumo do WhatsApp) e o controle de rodadas dos hooks do
//! Antigravity (para a ilha não repetir o fim de um turno). Nenhuma porta, nenhum processo e nenhuma
//! rede: só estado em memória alimentado pelos hooks e pelos arquivos locais dos próprios agentes.

pub mod antigravity;
pub mod cota;
pub mod custo;

use std::sync::{Arc, Mutex, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use tauri::{AppHandle, Manager};

use self::cota::{ClaudeQuotaCache, CodexQuotaCache};

/// Estado gerenciado pelo Tauri (um só por app).
#[derive(Default)]
pub struct UsoAgentes {
    claude_quota: Mutex<ClaudeQuotaCache>,
    codex_quota: Mutex<CodexQuotaCache>,
    antigravity: antigravity::Tracker,
}

/// O que as cotas lidas dizem agora (percentual usado e minutos até zerar, por janela).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct TokensSnapshot {
    pub claude_session_pct: Option<f64>,
    pub claude_session_reset_min: Option<i64>,
    pub claude_week_pct: Option<f64>,
    pub claude_week_reset_min: Option<i64>,
    pub codex_session_pct: Option<f64>,
    pub codex_session_reset_min: Option<i64>,
    pub codex_week_pct: Option<f64>,
    pub codex_week_reset_min: Option<i64>,
    pub claude_stale: bool,
    pub codex_stale: bool,
    pub updated_at: u64,
}

/// Decisão ao processar um hook de agente (só o Antigravity tem controle de rodada).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AgentHookOutcome {
    /// Reentrega ou evento de uma rodada já encerrada: a ilha não repete.
    pub duplicate_or_stale: bool,
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Diretório padrão de sessões do Codex (`~/.codex/sessions`).
fn default_codex_sessions_dir() -> std::path::PathBuf {
    // Em teste, nunca varre os agentes reais do PC (lento sob carga e não determinístico).
    #[cfg(test)]
    return std::env::temp_dir().join("lumen-teste-sem-codex-sessions");
    #[cfg(not(test))]
    crate::platform::home_dir().join(".codex").join("sessions")
}

pub fn setup(app: &AppHandle) {
    app.manage(Arc::new(UsoAgentes::default()));
}

pub fn build_live_tokens_snapshot(uso: &UsoAgentes) -> TokensSnapshot {
    let now_sec = now_secs();
    let (c5, c5r, c7, c7r, c_stale) = uso.claude_quota.lock().unwrap().to_fields(now_sec);
    let codex = uso
        .codex_quota
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .read(&default_codex_sessions_dir(), now_sec);
    TokensSnapshot {
        claude_session_pct: c5,
        claude_session_reset_min: c5r,
        claude_week_pct: c7,
        claude_week_reset_min: c7r,
        claude_stale: c_stale,
        codex_session_pct: codex.session_pct,
        codex_session_reset_min: codex.session_reset_min,
        codex_week_pct: codex.week_pct,
        codex_week_reset_min: codex.week_reset_min,
        codex_stale: codex.stale,
        updated_at: now_sec,
    }
}

/// A cota que o app já leu, ou `None` se o estado ainda não existe.
pub fn live_tokens(app: &AppHandle) -> Option<TokensSnapshot> {
    app.try_state::<Arc<UsoAgentes>>()
        .map(|uso| build_live_tokens_snapshot(&uso))
}

/// Cópia do cache de cota do Claude (sem segurar lock após retornar).
pub fn claude_quota_snapshot(app: &AppHandle) -> Option<ClaudeQuotaCache> {
    app.try_state::<Arc<UsoAgentes>>().map(|uso| {
        uso.claude_quota
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    })
}

/// Leitura bruta da cota do Codex com `mtime_sec` para avaliação de frescor (MC09).
pub fn codex_quota_with_age(app: &AppHandle) -> Option<cota::CodexQuotaReading> {
    app.try_state::<Arc<UsoAgentes>>().map(|uso| {
        uso.codex_quota
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .read_with_age(&default_codex_sessions_dir())
    })
}

pub fn note_claude_statusline(app: &AppHandle, rate_limits: &serde_json::Value) {
    if let Some(uso) = app.try_state::<Arc<UsoAgentes>>() {
        uso.claude_quota
            .lock()
            .unwrap()
            .update_from_statusline(rate_limits, now_secs());
    }
}

pub fn note_claude_plan_usage(
    app: &AppHandle,
    five_hour: Option<(f64, u64)>,
    seven_day: Option<(f64, u64)>,
) {
    if five_hour.is_none() && seven_day.is_none() {
        return;
    }
    let Some(uso) = app.try_state::<Arc<UsoAgentes>>() else {
        return;
    };
    uso.claude_quota
        .lock()
        .unwrap()
        .update_from_plan(five_hour, seven_day, now_secs());
}

pub(crate) fn note_agent_hook_with(
    uso: Option<&UsoAgentes>,
    payload: &serde_json::Value,
    event: &str,
    now_ms: i64,
) -> AgentHookOutcome {
    let agent = payload
        .get("agent")
        .or_else(|| payload.get("coucou_agent"))
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    if !agent.eq_ignore_ascii_case("antigravity") {
        return AgentHookOutcome {
            duplicate_or_stale: false,
        };
    }
    let Some(out) = uso.and_then(|u| u.antigravity.apply_hook(payload, event, now_ms)) else {
        return AgentHookOutcome {
            duplicate_or_stale: false,
        };
    };
    AgentHookOutcome {
        duplicate_or_stale: out.duplicate_or_stale,
    }
}

/// Para o Antigravity, sinaliza `duplicate_or_stale` para reentregas ou eventos de rodadas antigas;
/// os demais agentes seguem inalterados.
pub fn note_agent_hook(
    app: &AppHandle,
    payload: &serde_json::Value,
    event: &str,
) -> AgentHookOutcome {
    let uso = app.try_state::<Arc<UsoAgentes>>();
    note_agent_hook_with(
        uso.as_deref().map(Arc::as_ref),
        payload,
        event,
        crate::tasks::now_utc_ms_pub(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn o_plano_lido_pelo_celular_preenche_a_cota_do_claude() {
        let uso = UsoAgentes::default();
        uso.claude_quota.lock().unwrap().update_from_plan(
            Some((130.0, 1_795_790_000_000)),
            Some((f64::NAN, 0)),
            1_795_788_000,
        );
        let q = uso.claude_quota.lock().unwrap();
        assert_eq!(q.session_pct, Some(100.0)); // limitado a 100
        assert_eq!(q.session_resets_at, Some(1_795_790_000)); // ms viram s
        assert_eq!(q.week_pct, None); // NaN e reset 0 são ignorados
        assert_eq!(q.updated_at, 1_795_788_000);
    }

    #[test]
    fn hooks_do_antigravity_repetidos_sao_descartados() {
        let uso = UsoAgentes::default();
        let now = 1_800_000_000_000;
        let stop = json!({
            "coucou_agent": "antigravity", "session_id": "conv-uso", "executionNum": 1,
            "terminationReason": "NO_TOOL_CALL", "fullyIdle": true
        });
        let first = note_agent_hook_with(Some(&uso), &stop, "Stop", now);
        assert!(!first.duplicate_or_stale);
        let dup = note_agent_hook_with(Some(&uso), &stop, "Stop", now + 500);
        assert!(dup.duplicate_or_stale);
    }

    #[test]
    fn claude_codex_e_cursor_seguem_sem_controle_de_rodada() {
        let uso = UsoAgentes::default();
        for agent in [None, Some("codex"), Some("cursor")] {
            let mut payload = json!({"session_id": "s", "executionNum": 1});
            if let Some(tag) = agent {
                payload["coucou_agent"] = json!(tag);
            }
            for event in ["Stop", "Stop", "StopFailure", "Interrupt"] {
                let o = note_agent_hook_with(Some(&uso), &payload, event, 1);
                assert!(!o.duplicate_or_stale, "{agent:?} {event}");
            }
        }
    }

    #[test]
    fn antigravity_sem_estado_nao_notifica() {
        let p = json!({"coucou_agent": "antigravity", "session_id": "x"});
        let o = note_agent_hook_with(None, &p, "Stop", 1);
        assert!(!o.duplicate_or_stale);
    }
}
