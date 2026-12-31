//! Regras compartilhadas de acompanhamento por falta de resposta.

const DAY_MS: i64 = 24 * 60 * 60 * 1000;
pub const FOLLOWUP_MAX_WINDOW_DAYS: i64 = 14;
/// O limite de "esperando resposta do outro", em dias (L-DU10).
pub const DEFAULT_FOLLOWUP_DAYS: i64 = 3;
pub const MIN_FOLLOWUP_DAYS: i64 = 1;
pub const MAX_FOLLOWUP_DAYS: i64 = 30;

pub fn clamp_followup_days(days: i64) -> i64 {
    days.clamp(MIN_FOLLOWUP_DAYS, MAX_FOLLOWUP_DAYS)
}

pub fn is_in_followup_window(last_ts: i64, now_ms: i64, threshold_days: i64) -> bool {
    if last_ts <= 0 || now_ms < last_ts {
        return false;
    }
    let limit_ms = clamp_followup_days(threshold_days) * DAY_MS;
    let max_age_ms = limit_ms + FOLLOWUP_MAX_WINDOW_DAYS * DAY_MS;
    let age_ms = now_ms.saturating_sub(last_ts);
    age_ms >= limit_ms && age_ms <= max_age_ms
}

pub fn elapsed_followup_days(last_ts: i64, now_ms: i64) -> i64 {
    (now_ms.saturating_sub(last_ts) / DAY_MS).max(1)
}

/// Limite configurado de dias sem resposta para cobrança (WhatsApp e e-mail pessoal).
pub(crate) fn followup_days() -> i64 {
    DEFAULT_FOLLOWUP_DAYS
}

/// Sem regras do pró-ativo, nenhum id está silenciado por ele.
pub(crate) fn is_muted_id(_id: &str) -> bool {
    false
}
