//! Regras compartilhadas de acompanhamento por falta de resposta.
const DAY_MS: i64 = 24 * 60 * 60 * 1000;
pub const FOLLOWUP_MAX_WINDOW_DAYS: i64 = 14;

pub fn is_in_followup_window(last_ts: i64, now_ms: i64, threshold_days: i64) -> bool {
    if last_ts <= 0 || now_ms < last_ts {
        return false;
    }
    let limit_ms = crate::proativo::estado::clamp_followup_days(threshold_days) * DAY_MS;
    let max_age_ms = limit_ms + FOLLOWUP_MAX_WINDOW_DAYS * DAY_MS;
    let age_ms = now_ms.saturating_sub(last_ts);
    age_ms >= limit_ms && age_ms <= max_age_ms
}

pub fn elapsed_followup_days(last_ts: i64, now_ms: i64) -> i64 {
    (now_ms.saturating_sub(last_ts) / DAY_MS).max(1)
}

pub(crate) use crate::proativo::estado::clamp_followup_days;
pub(crate) use crate::proativo::{followup_days, is_muted_id};
