// Registro local de resultados e política adaptativa determinística (D26, A1, A3).
// Guarda apenas tipos de alerta (enum), alvos opacos (hash SHA-256), horários, resultados
// (`mostrou`, `clicou`, `dispensou`, `adiou`, `pulou`, `calou`) e contagens numéricas. **Nunca
// texto de conversa, assunto de e-mail ou instrução**. Sem rede, sem modelo, sem tarefa de fundo
// e sem relógio interno.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex, MutexGuard, PoisonError};

use serde::{Deserialize, Serialize};

use crate::cotas::{Clock, SystemClock};
use crate::sealed_store::hash_id;
use crate::tasks::model::{local_parts_at, TODO_TIME_ZONE};

fn day_string(ms: i64, zone: &str) -> String {
    let (y, m, d, _, _) = local_parts_at(ms, zone);
    format!("{y:04}-{m:02}-{d:02}")
}

const ZONE: &str = TODO_TIME_ZONE;
pub const DAY_MS: i64 = 24 * 3_600_000;
/// Duração padrão do adiamento ("Depois") na ilha e no Hub: 1 hora.
pub const DEFAULT_SNOOZE_MS: i64 = 60 * 60_000;
/// Limite mínimo de adiamento local: 5 minutos.
pub const MIN_SNOOZE_MS: i64 = 5 * 60_000;
/// Limite máximo de adiamento local: 24 horas.
pub const MAX_SNOOZE_MS: i64 = DAY_MS;
/// Limite de entradas mantidas no arquivo local (as mais antigas saem primeiro).
pub const MAX_LEDGER_ENTRIES: usize = 500;
/// Quantos dias locais são mantidos em `daily_rollups`.
pub const ROLLUP_RETENTION_DAYS: i64 = 14;
/// Quantos dias "Menos disso" ou "Não foi útil" (por tipo) cala um alerta.
pub const MUTE_DAYS: i64 = 7;
/// Quantos `dispensou` seguidos sem `clicou` ativam o recuo automático.
pub const BACKOFF_THRESHOLD: usize = 3;

pub fn clamp_snooze_ms(duration_ms: i64) -> i64 {
    duration_ms.clamp(MIN_SNOOZE_MS, MAX_SNOOZE_MS)
}

/// Todos os tipos de alerta proativo rastreados pelo registro local.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AlertType {
    BomDia,
    FecharDia,
    Instrucao,
    Compromisso,
    Conversa,
    Waiting,
    Promise,
    Suggestion,
    Quota,
    FollowUp,
    Vigia,
    Resumo,
    Antes,
    Depois,
    Mail,
    Integracao,
    BalancoSemanal,
}

impl AlertType {
    pub fn key(self) -> &'static str {
        match self {
            AlertType::BomDia => "bomDia",
            AlertType::FecharDia => "fecharDia",
            AlertType::Instrucao => "instrucao",
            AlertType::Compromisso => "compromisso",
            AlertType::Conversa => "conversa",
            AlertType::Waiting => "waiting",
            AlertType::Promise => "promise",
            AlertType::Suggestion => "suggestion",
            AlertType::Quota => "quota",
            AlertType::FollowUp => "followUp",
            AlertType::Vigia => "vigia",
            AlertType::Resumo => "resumo",
            AlertType::Antes => "antes",
            AlertType::Depois => "depois",
            AlertType::Mail => "mail",
            AlertType::Integracao => "integracao",
            AlertType::BalancoSemanal => "balancoSemanal",
        }
    }

    pub fn label_pt(self) -> &'static str {
        match self {
            AlertType::BomDia => "Bom dia",
            AlertType::FecharDia => "Fechar o dia",
            AlertType::Instrucao => "Checagens com IA",
            AlertType::Compromisso => "Compromisso daqui a pouco",
            AlertType::Conversa => "Conversa esperando (ilha)",
            AlertType::Waiting => "Conversa esperando (avisos)",
            AlertType::Promise => "Promessas do dia",
            AlertType::Suggestion => "Sugestões",
            AlertType::Quota => "Aviso de cota baixa",
            AlertType::FollowUp => "Cobrança de conversa",
            AlertType::Vigia => "Vigias",
            AlertType::Resumo => "Resumo do dia",
            AlertType::Antes => "Aviso antes do compromisso",
            AlertType::Depois => "Pós-reunião",
            AlertType::Mail => "E-mails",
            AlertType::Integracao => "Integrações",
            AlertType::BalancoSemanal => "Balanço da semana",
        }
    }
}

/// Resultado de um alerta proativo (nunca texto livre).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Outcome {
    Mostrou,
    Clicou,
    Dispensou,
    Adiou,
    Pulou,
    Calou,
}

/// Uma entrada opaca do registro local.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OutcomeEntry {
    pub alert_type: AlertType,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_hash: Option<String>,
    pub at_ms: i64,
    pub outcome: Outcome,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RuleKind {
    /// Silêncio explícito por 7 dias (por tipo) ou por conversa/sugestão.
    Mute,
    /// Recuo automático após dispensas seguidas sem clique.
    Backoff,
    /// Pausa automática global após 5 dias ativos sem cliques.
    AutoPause,
    /// Adiamento temporário ("Depois") com prazo limitado e alvo opaco.
    Snooze,
}

/// Tipo de bloqueio ativo para um candidato na hora de decidir a entrega.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BlockKind {
    None,
    /// Bloqueado apenas por um adiamento temporário (`RuleKind::Snooze`): volta quando vencer.
    Snoozed,
    /// Suprimido por silêncio explícito, recuo ou pausa automática.
    Suppressed,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Rule {
    pub id: String,
    pub kind: RuleKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alert_type: Option<AlertType>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_hash: Option<String>,
    pub created_at_ms: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub until_ms: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub level: Option<u32>,
}

/// Contadores numéricos locais por tipo de resultado (zero PII).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct OutcomeCounts {
    pub mostrou: u64,
    pub clicou: u64,
    pub dispensou: u64,
    pub adiou: u64,
    pub pulou: u64,
    pub calou: u64,
}

impl OutcomeCounts {
    pub fn increment(&mut self, outcome: Outcome) {
        match outcome {
            Outcome::Mostrou => self.mostrou = self.mostrou.saturating_add(1),
            Outcome::Clicou => self.clicou = self.clicou.saturating_add(1),
            Outcome::Dispensou => self.dispensou = self.dispensou.saturating_add(1),
            Outcome::Adiou => self.adiou = self.adiou.saturating_add(1),
            Outcome::Pulou => self.pulou = self.pulou.saturating_add(1),
            Outcome::Calou => self.calou = self.calou.saturating_add(1),
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PolicyState {
    /// Anel de engajamento (`Mostrou`, `Clicou`, `Dispensou`, `Adiou`, `Calou`), limitado a 500 entradas.
    /// `Outcome::Pulou` nunca entra aqui para não expulsar o histórico de engajamento.
    pub entries: Vec<OutcomeEntry>,
    /// Contadores separados de `Outcome::Pulou` por tipo de alerta (sem texto livre).
    pub skip_counts: BTreeMap<AlertType, u64>,
    /// Consolidação diária local por data (`YYYY-MM-DD`) e `AlertType`, retendo os últimos 14 dias.
    pub daily_rollups: BTreeMap<String, BTreeMap<AlertType, OutcomeCounts>>,
    pub rules: Vec<Rule>,
    /// Último instante em que o dono clicou em "Religar" ou apagou a pausa automática.
    pub resumed_at_ms: i64,
    /// Garante que o aviso final de pausa automática saia apenas uma vez por ciclo de pausa.
    pub resume_notice_sent: bool,
    /// Contagens locais de feedback migradas de `estado::State` (nunca exibidas como painel).
    pub legacy_useful_count: u64,
    pub legacy_not_useful_count: u64,
    /// Marca que as contagens legadas de `proativo.json` já foram incorporadas uma vez.
    pub legacy_feedback_migrated: bool,
}

fn is_hex16(s: &str) -> bool {
    s.len() == 16
        && s.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// Converte qualquer identificador de alvo em um hash opaco. Nunca guarda texto livre.
pub fn opaque_target(raw: Option<&str>) -> Option<String> {
    let trimmed = raw?.trim();
    if trimmed.is_empty() {
        return None;
    }
    if is_hex16(trimmed) {
        return Some(trimmed.to_string());
    }
    if let Some(rest) = trimmed.strip_prefix("tg-") {
        if is_hex16(rest) {
            return Some(trimmed.to_string());
        }
    }
    Some(hash_id("tg", trimmed))
}

fn backoff_duration_ms(level: u32) -> i64 {
    match level {
        0 | 1 => DAY_MS,
        2 => 3 * DAY_MS,
        _ => MUTE_DAYS * DAY_MS,
    }
}

impl Rule {
    pub fn is_active(&self, now_ms: i64) -> bool {
        self.until_ms.is_none_or(|until| until > now_ms)
    }

    pub fn matches(&self, alert_type: AlertType, target_hash: Option<&str>) -> bool {
        match self.kind {
            RuleKind::AutoPause => true,
            RuleKind::Mute => {
                // Regra de silêncio por conversa (`alert_type == None`, `target_hash == Some(chat)`):
                // vale para espera, cobrança, promessa e sugestão daquela conversa.
                if self.alert_type.is_none() {
                    return matches!(
                        alert_type,
                        AlertType::Waiting
                            | AlertType::FollowUp
                            | AlertType::Promise
                            | AlertType::Suggestion
                    ) && match (&self.target_hash, target_hash) {
                        (Some(expected), Some(actual)) => expected == actual,
                        _ => false,
                    };
                }
                if self.alert_type != Some(alert_type) {
                    return false;
                }
                match (&self.target_hash, target_hash) {
                    (None, _) => true,
                    (Some(expected), Some(actual)) => expected == actual,
                    (Some(_), None) => false,
                }
            }
            RuleKind::Backoff | RuleKind::Snooze => {
                if self.alert_type != Some(alert_type) {
                    return false;
                }
                match (&self.target_hash, target_hash) {
                    (None, _) => true,
                    (Some(expected), Some(actual)) => expected == actual,
                    (Some(_), None) => false,
                }
            }
        }
    }
}

impl PolicyState {
    pub fn prune_expired(&mut self, now_ms: i64) {
        self.rules.retain(|r| r.is_active(now_ms));
    }

    pub fn block_kind(
        &self,
        alert_type: AlertType,
        target_hash: Option<&str>,
        now_ms: i64,
    ) -> BlockKind {
        let target = opaque_target(target_hash);
        let mut snoozed = false;
        for rule in &self.rules {
            if !rule.is_active(now_ms) || !rule.matches(alert_type, target.as_deref()) {
                continue;
            }
            if rule.kind == RuleKind::Snooze {
                snoozed = true;
            } else {
                return BlockKind::Suppressed;
            }
        }
        if snoozed {
            BlockKind::Snoozed
        } else {
            BlockKind::None
        }
    }

    pub fn is_blocked(
        &self,
        alert_type: AlertType,
        target_hash: Option<&str>,
        now_ms: i64,
    ) -> bool {
        self.block_kind(alert_type, target_hash, now_ms) != BlockKind::None
    }

    fn upsert_rule(&mut self, rule: Rule) {
        if let Some(existing) = self.rules.iter_mut().find(|r| r.id == rule.id) {
            *existing = rule;
        } else {
            self.rules.push(rule);
        }
    }

    fn consecutive_dismissals(&self, alert_type: AlertType) -> usize {
        let mut count = 0usize;
        for entry in self.entries.iter().rev() {
            if entry.alert_type != alert_type {
                continue;
            }
            match entry.outcome {
                Outcome::Dispensou => count += 1,
                Outcome::Clicou => break,
                // `Adiou` nunca conta como dispensa consecutiva e nunca ativa recuo multi-dia.
                Outcome::Mostrou | Outcome::Pulou | Outcome::Calou | Outcome::Adiou => {}
            }
        }
        count
    }

    fn upsert_snooze_rule(
        &mut self,
        alert_type: AlertType,
        target: Option<String>,
        duration_ms: i64,
        now_ms: i64,
    ) {
        let duration = clamp_snooze_ms(duration_ms);
        let id = match &target {
            Some(tg) => format!("snooze:{}:{tg}", alert_type.key()),
            None => format!("snooze:{}", alert_type.key()),
        };
        self.upsert_rule(Rule {
            id,
            kind: RuleKind::Snooze,
            alert_type: Some(alert_type),
            target_hash: target,
            created_at_ms: now_ms,
            until_ms: Some(now_ms.saturating_add(duration)),
            level: None,
        });
    }

    fn record_daily_rollup(&mut self, alert_type: AlertType, outcome: Outcome, now_ms: i64) {
        let day = day_string(now_ms, ZONE);
        self.daily_rollups
            .entry(day)
            .or_default()
            .entry(alert_type)
            .or_default()
            .increment(outcome);
        let cutoff_day = day_string(
            now_ms.saturating_sub((ROLLUP_RETENTION_DAYS - 1) * DAY_MS),
            ZONE,
        );
        self.daily_rollups
            .retain(|date, _| date.as_str() >= cutoff_day.as_str());
    }

    /// Registra `Outcome::Adiou` e agenda um adiamento local limitado (`RuleKind::Snooze`).
    pub fn record_snooze(
        &mut self,
        alert_type: AlertType,
        target_hash: Option<&str>,
        duration_ms: i64,
        now_ms: i64,
    ) {
        self.prune_expired(now_ms);
        self.record_daily_rollup(alert_type, Outcome::Adiou, now_ms);
        let target = opaque_target(target_hash);
        self.entries.push(OutcomeEntry {
            alert_type,
            target_hash: target.clone(),
            at_ms: now_ms,
            outcome: Outcome::Adiou,
        });
        if self.entries.len() > MAX_LEDGER_ENTRIES {
            let drop = self.entries.len() - MAX_LEDGER_ENTRIES;
            self.entries.drain(..drop);
        }
        self.upsert_snooze_rule(alert_type, target, duration_ms, now_ms);
    }

    /// Registra um resultado opaco e atualiza as regras determinísticas locais.
    pub fn record(
        &mut self,
        alert_type: AlertType,
        target_hash: Option<&str>,
        outcome: Outcome,
        now_ms: i64,
    ) {
        if outcome == Outcome::Adiou {
            self.record_snooze(alert_type, target_hash, DEFAULT_SNOOZE_MS, now_ms);
            return;
        }
        self.prune_expired(now_ms);
        self.record_daily_rollup(alert_type, outcome, now_ms);
        if outcome == Outcome::Pulou {
            let count = self.skip_counts.entry(alert_type).or_insert(0);
            *count = count.saturating_add(1);
            return;
        }
        let target = opaque_target(target_hash);
        self.entries.push(OutcomeEntry {
            alert_type,
            target_hash: target.clone(),
            at_ms: now_ms,
            outcome,
        });
        if self.entries.len() > MAX_LEDGER_ENTRIES {
            let drop = self.entries.len() - MAX_LEDGER_ENTRIES;
            self.entries.drain(..drop);
        }

        match outcome {
            Outcome::Clicou => {
                // Um clique restaura recuo e adiamento daquele tipo e também encerra eventual pausa automática.
                self.rules.retain(|r| {
                    !(matches!(r.kind, RuleKind::Backoff | RuleKind::Snooze)
                        && r.alert_type == Some(alert_type)
                        && (r.target_hash.is_none() || r.target_hash == target))
                        && r.kind != RuleKind::AutoPause
                });
                self.resume_notice_sent = false;
            }
            Outcome::Calou => {
                if let Some(tg) = target
                    .as_ref()
                    .filter(|_| matches!(alert_type, AlertType::Waiting | AlertType::FollowUp))
                {
                    let id = format!("mute:{}:{tg}", alert_type.key());
                    self.upsert_rule(Rule {
                        id,
                        kind: RuleKind::Mute,
                        alert_type: Some(alert_type),
                        target_hash: Some(tg.clone()),
                        created_at_ms: now_ms,
                        until_ms: None,
                        level: None,
                    });
                } else if let Some(tg) = target.as_ref().filter(|_| {
                    matches!(
                        alert_type,
                        AlertType::Instrucao
                            | AlertType::Integracao
                            | AlertType::Promise
                            | AlertType::Suggestion
                    )
                }) {
                    let id = format!("mute:{}:{tg}", alert_type.key());
                    self.upsert_rule(Rule {
                        id,
                        kind: RuleKind::Mute,
                        alert_type: Some(alert_type),
                        target_hash: Some(tg.clone()),
                        created_at_ms: now_ms,
                        until_ms: Some(now_ms + MUTE_DAYS * DAY_MS),
                        level: None,
                    });
                } else {
                    let id = format!("mute:{}", alert_type.key());
                    self.upsert_rule(Rule {
                        id,
                        kind: RuleKind::Mute,
                        alert_type: Some(alert_type),
                        target_hash: None,
                        created_at_ms: now_ms,
                        until_ms: Some(now_ms + MUTE_DAYS * DAY_MS),
                        level: None,
                    });
                }
            }
            Outcome::Dispensou => {
                let streak = self.consecutive_dismissals(alert_type);
                if streak >= BACKOFF_THRESHOLD {
                    let level = (streak - BACKOFF_THRESHOLD + 1) as u32;
                    let until_ms = now_ms + backoff_duration_ms(level);
                    let id = format!("backoff:{}", alert_type.key());
                    self.upsert_rule(Rule {
                        id,
                        kind: RuleKind::Backoff,
                        alert_type: Some(alert_type),
                        target_hash: None,
                        created_at_ms: now_ms,
                        until_ms: Some(until_ms),
                        level: Some(level),
                    });
                }
            }
            Outcome::Adiou | Outcome::Mostrou | Outcome::Pulou => {}
        }
    }
}

// ── Persistência atômica ──────────────────────────────────────────────────────

pub fn dir() -> PathBuf {
    crate::cotas::dir()
}

pub fn load_from(dir: &Path) -> PolicyState {
    std::fs::read(dir.join("politica.json"))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

pub fn save_to(dir: &Path, state: &PolicyState) -> bool {
    serde_json::to_vec(state)
        .map_err(|e| e.to_string())
        .and_then(|bytes| crate::tasks::store::write_atomic(&dir.join("politica.json"), &bytes))
        .is_ok()
}

// ── Runtime global (trava folha: nunca pega outra trava enquanto segura) ─────

static POLICY: LazyLock<Mutex<PolicyState>> = LazyLock::new(|| Mutex::new(load_from(&dir())));

fn lock() -> MutexGuard<'static, PolicyState> {
    POLICY.lock().unwrap_or_else(PoisonError::into_inner)
}

fn persist(state: &PolicyState) {
    if !save_to(&dir(), state) {
        crate::log::line("proativo: não foi possível gravar a política");
    }
}

pub fn with_policy<R>(f: impl FnOnce(&PolicyState) -> R) -> R {
    let state = lock();
    f(&state)
}

pub fn record_now(alert_type: AlertType, target_hash: Option<&str>, outcome: Outcome) {
    let now = SystemClock.now_ms();
    let mut state = lock();
    state.record(alert_type, target_hash, outcome, now);
    persist(&state);
}

pub fn record_snooze_now(alert_type: AlertType, target_hash: Option<&str>, duration_ms: i64) {
    let now = SystemClock.now_ms();
    let mut state = lock();
    state.record_snooze(alert_type, target_hash, duration_ms, now);
    persist(&state);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cotas::tests::FakeClock;

    #[test]
    fn outcomes_persist_atomically_and_cap_total_entries() {
        let clock = FakeClock::at(2026, 12, 1, 9, 0);
        let dir = std::env::temp_dir().join(format!("lumen-politica-cap-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);

        let mut s = PolicyState::default();
        for i in 0..(MAX_LEDGER_ENTRIES + 25) {
            let outcome = match i % 5 {
                0 => Outcome::Mostrou,
                1 => Outcome::Clicou,
                2 => Outcome::Dispensou,
                3 => Outcome::Adiou,
                _ => Outcome::Calou,
            };
            s.record(AlertType::BomDia, None, outcome, clock.now_ms());
            clock.advance_min(1);
        }
        assert_eq!(s.entries.len(), MAX_LEDGER_ENTRIES);
        assert!(save_to(&dir, &s));
        let loaded = load_from(&dir);
        assert_eq!(loaded.entries.len(), MAX_LEDGER_ENTRIES);
        assert_eq!(loaded, s);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn saved_ledger_and_rules_never_contain_free_text() {
        let clock = FakeClock::at(2026, 12, 2, 10, 0);
        let dir = std::env::temp_dir().join(format!("lumen-politica-priv-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);

        let mut s = PolicyState::default();
        s.record(
            AlertType::Waiting,
            Some("Ana Sintetica: Pode mandar o contrato secreto hoje?"),
            Outcome::Calou,
            clock.now_ms(),
        );
        s.record(
            AlertType::Instrucao,
            Some("Me avise sobre fatura do banco xyz"),
            Outcome::Mostrou,
            clock.now_ms(),
        );
        s.record(
            AlertType::Vigia,
            Some("Assunto confidencial de email"),
            Outcome::Pulou,
            clock.now_ms(),
        );
        assert!(save_to(&dir, &s));
        let raw = std::fs::read_to_string(dir.join("politica.json")).unwrap();
        for forbidden in [
            "Ana",
            "contrato",
            "secreto",
            "fatura",
            "banco",
            "Assunto",
            "confidencial",
        ] {
            assert!(
                !raw.contains(forbidden),
                "arquivo vazou texto livre: {forbidden}"
            );
        }
        assert!(raw.contains("tg-"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn explicit_mute_blocks_7_days_or_per_conversation_and_delete_restores() {
        let clock = FakeClock::at(2026, 12, 3, 8, 0);
        let mut s = PolicyState::default();

        // 7-day mute on bomDia
        s.record(AlertType::BomDia, None, Outcome::Calou, clock.now_ms());
        assert!(s.is_blocked(AlertType::BomDia, None, clock.now_ms()));
        assert!(!s.is_blocked(AlertType::FecharDia, None, clock.now_ms()));

        // Still blocked at 6 days 23h
        clock.advance_min(7 * 24 * 60 - 1);
        assert!(s.is_blocked(AlertType::BomDia, None, clock.now_ms()));
        // Expires at exactly 7 days
        clock.advance_min(1);
        assert!(!s.is_blocked(AlertType::BomDia, None, clock.now_ms()));

        // Per-conversation mute on Waiting
        let chat_a = "0123456789abcdef";
        let chat_b = "fedcba9876543210";
        s.record(
            AlertType::Waiting,
            Some(chat_a),
            Outcome::Calou,
            clock.now_ms(),
        );
        assert!(s.is_blocked(AlertType::Waiting, Some(chat_a), clock.now_ms()));
        assert!(!s.is_blocked(AlertType::Waiting, Some(chat_b), clock.now_ms()));

        // Removing the mute rule restores immediately
        s.prune_expired(clock.now_ms());
        assert_eq!(s.rules.len(), 1);
        s.rules.clear();
        assert!(!s.is_blocked(AlertType::Waiting, Some(chat_a), clock.now_ms()));
    }

    #[test]
    fn repeated_dismissals_trigger_backoff_and_click_restores() {
        let clock = FakeClock::at(2026, 12, 4, 9, 0);
        let mut s = PolicyState::default();

        s.record(
            AlertType::FecharDia,
            None,
            Outcome::Dispensou,
            clock.now_ms(),
        );
        s.record(
            AlertType::FecharDia,
            None,
            Outcome::Dispensou,
            clock.now_ms(),
        );
        assert!(!s.is_blocked(AlertType::FecharDia, None, clock.now_ms()));

        // 3rd consecutive dismissal triggers level-1 backoff (24h)
        s.record(
            AlertType::FecharDia,
            None,
            Outcome::Dispensou,
            clock.now_ms(),
        );
        assert!(s.is_blocked(AlertType::FecharDia, None, clock.now_ms()));
        assert_eq!(s.rules.len(), 1);
        assert_eq!(s.rules[0].kind, RuleKind::Backoff);

        // Expires after 24h
        clock.advance_min(24 * 60);
        assert!(!s.is_blocked(AlertType::FecharDia, None, clock.now_ms()));

        // 4th dismissal without click escalates to 72h
        s.record(
            AlertType::FecharDia,
            None,
            Outcome::Dispensou,
            clock.now_ms(),
        );
        assert!(s.is_blocked(AlertType::FecharDia, None, clock.now_ms()));
        clock.advance_min(24 * 60);
        assert!(s.is_blocked(AlertType::FecharDia, None, clock.now_ms()));

        // Click resets backoff immediately
        s.record(AlertType::FecharDia, None, Outcome::Clicou, clock.now_ms());
        assert!(!s.is_blocked(AlertType::FecharDia, None, clock.now_ms()));
    }

    #[test]
    fn postponing_three_times_schedules_snooze_and_never_triggers_backoff() {
        let clock = FakeClock::at(2026, 12, 10, 9, 0);
        let mut s = PolicyState::default();

        for _ in 0..3 {
            s.record(AlertType::BomDia, None, Outcome::Adiou, clock.now_ms());
            clock.advance_min(10);
        }

        assert_eq!(s.consecutive_dismissals(AlertType::BomDia), 0);
        assert!(
            s.rules.iter().all(|r| r.kind != RuleKind::Backoff),
            "adiar nunca deve criar RuleKind::Backoff"
        );
        let snoozes: Vec<_> = s
            .rules
            .iter()
            .filter(|r| r.kind == RuleKind::Snooze)
            .collect();
        assert_eq!(snoozes.len(), 1);
        assert_eq!(
            s.block_kind(AlertType::BomDia, None, clock.now_ms()),
            BlockKind::Snoozed
        );

        // Quando o adiamento vence, libera na hora.
        clock.advance_min(60);
        assert_eq!(
            s.block_kind(AlertType::BomDia, None, clock.now_ms()),
            BlockKind::None
        );
    }

    #[test]
    fn mail_alert_type_round_trips_key_label_and_policy_backoff() {
        let clock = FakeClock::at(2026, 12, 11, 9, 0);
        let now = clock.now_ms();
        assert_eq!(AlertType::Mail.key(), "mail");
        assert_eq!(AlertType::Mail.label_pt(), "E-mails");
        let json = serde_json::to_string(&AlertType::Mail).unwrap();
        assert_eq!(json, "\"mail\"");
        let parsed: AlertType = serde_json::from_str(&json).unwrap();
        assert_eq!(parsed, AlertType::Mail);

        let mut s = PolicyState::default();
        for _ in 0..BACKOFF_THRESHOLD {
            s.record(AlertType::Mail, Some("mail-1"), Outcome::Dispensou, now);
        }
        assert!(s.is_blocked(AlertType::Mail, Some("mail-1"), now));
        assert_eq!(s.rules.len(), 1);
        assert_eq!(s.rules[0].kind, RuleKind::Backoff);
    }

    #[test]
    fn high_volume_pulou_never_evicts_engagement() {
        let clock = FakeClock::at(2026, 12, 1, 9, 0);
        let mut s = PolicyState::default();

        // 4 active days with Mostrou + 250 Pulou skips each day (1,000 total skips).
        for _day in 0..4 {
            s.record(AlertType::Mail, None, Outcome::Mostrou, clock.now_ms());
            for _ in 0..250 {
                s.record(
                    AlertType::Vigia,
                    Some("vg-1"),
                    Outcome::Pulou,
                    clock.now_ms(),
                );
            }
            clock.advance_min(24 * 60);
        }

        // Engagement ring has ONLY the 4 Mostrou entries; none were evicted by the 1,000 skips.
        assert_eq!(s.entries.len(), 4);
        assert!(s.entries.iter().all(|e| e.outcome == Outcome::Mostrou));
        assert_eq!(s.skip_counts.get(&AlertType::Vigia).copied(), Some(1_000));

        // Clicking once is never evicted by another 1,000 skips.
        s.record(AlertType::Mail, None, Outcome::Clicou, clock.now_ms());
        for _ in 0..1_000 {
            s.record(AlertType::Instrucao, None, Outcome::Pulou, clock.now_ms());
        }
        assert_eq!(s.entries.len(), 5);
        assert!(s.entries.iter().any(|e| e.outcome == Outcome::Clicou));
        assert_eq!(
            s.skip_counts.get(&AlertType::Instrucao).copied(),
            Some(1_000)
        );
    }

    #[test]
    fn daily_rollups_prune_14d_and_contain_no_free_text() {
        let clock = FakeClock::at(2026, 12, 1, 10, 0);
        let dir =
            std::env::temp_dir().join(format!("lumen-politica-rollup-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let mut s = PolicyState::default();

        // Record across 16 consecutive local days (Dec 1 .. Dec 16).
        for day_idx in 0..16 {
            let now = clock.now_ms();
            s.record(
                AlertType::Mail,
                Some("Assunto confidencial do cliente"),
                Outcome::Mostrou,
                now,
            );
            if day_idx >= 9 {
                // Within the last 7 days (Dec 10 .. Dec 16).
                s.record(AlertType::Mail, None, Outcome::Clicou, now);
                s.record(
                    AlertType::Promise,
                    Some("Promessa secreta"),
                    Outcome::Dispensou,
                    now,
                );
                s.record_snooze(
                    AlertType::Vigia,
                    Some("Vigia privado"),
                    DEFAULT_SNOOZE_MS,
                    now,
                );
                s.record(AlertType::Vigia, None, Outcome::Pulou, now);
                s.record(AlertType::Resumo, None, Outcome::Calou, now);
            }
            if day_idx < 15 {
                clock.advance_min(24 * 60);
            }
        }

        // Only latest 14 days retained (Dec 3 .. Dec 16); Dec 1 and Dec 2 were pruned.
        assert_eq!(s.daily_rollups.len(), 14);
        assert!(!s.daily_rollups.contains_key("2026-12-01"));
        assert!(!s.daily_rollups.contains_key("2026-12-02"));
        assert!(s.daily_rollups.contains_key("2026-12-03"));
        assert!(s.daily_rollups.contains_key("2026-12-16"));

        // Persisted politica.json never contains free text.
        assert!(save_to(&dir, &s));
        let raw = std::fs::read_to_string(dir.join("politica.json")).unwrap();
        for forbidden in ["confidencial", "cliente", "Promessa", "secreta", "privado"] {
            assert!(
                !raw.contains(forbidden),
                "politica.json vazou texto: {forbidden}"
            );
        }
        let loaded = load_from(&dir);
        assert_eq!(loaded, s);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn legacy_politica_json_without_rollups_or_skip_counts_deserializes_cleanly() {
        let legacy_json = r#"{
            "entries": [],
            "rules": [],
            "resumedAtMs": 0,
            "resumeNoticeSent": false,
            "legacyUsefulCount": 3,
            "legacyNotUsefulCount": 1,
            "legacyFeedbackMigrated": true
        }"#;
        let parsed: PolicyState = serde_json::from_str(legacy_json).unwrap();
        assert!(parsed.skip_counts.is_empty());
        assert!(parsed.daily_rollups.is_empty());
        assert_eq!(parsed.legacy_useful_count, 3);
        assert_eq!(parsed.legacy_not_useful_count, 1);
    }

    #[test]
    fn calou_em_instrucao_com_alvo_silencia_so_essa_instrucao_por_7_dias() {
        let mut s = PolicyState::default();
        let now = 1_800_000_000_000_i64;
        s.record(AlertType::Instrucao, Some("inst-1"), Outcome::Calou, now);

        let expected_tg = opaque_target(Some("inst-1")).unwrap();
        let rule = s
            .rules
            .iter()
            .find(|r| r.id == format!("mute:instrucao:{expected_tg}"))
            .expect("regra mute:instrucao:{tg} deve existir");
        assert_eq!(rule.target_hash.as_deref(), Some(expected_tg.as_str()));
        assert_eq!(rule.until_ms, Some(now + MUTE_DAYS * DAY_MS));

        assert!(s.is_blocked(AlertType::Instrucao, Some("inst-1"), now + 1_000));
        assert!(!s.is_blocked(AlertType::Instrucao, Some("inst-2"), now + 1_000));
        assert!(!s.is_blocked(
            AlertType::Instrucao,
            Some("inst-1"),
            now + MUTE_DAYS * DAY_MS + 1
        ));
    }

    #[test]
    fn block_kind_respeita_snooze_e_mute_por_instrucao() {
        let mut s = PolicyState::default();
        let now = 1_800_000_000_000_i64;
        s.record_snooze(AlertType::Instrucao, Some("inst-1"), 3_600_000, now);

        assert_eq!(
            s.block_kind(AlertType::Instrucao, Some("inst-1"), now + 1_000),
            BlockKind::Snoozed
        );
        assert_eq!(
            s.block_kind(AlertType::Instrucao, Some("inst-2"), now + 1_000),
            BlockKind::None
        );
        assert_eq!(
            s.block_kind(AlertType::Instrucao, Some("inst-1"), now + 3_600_001),
            BlockKind::None
        );

        s.record(
            AlertType::Instrucao,
            Some("inst-1"),
            Outcome::Calou,
            now + 4_000_000,
        );
        assert_eq!(
            s.block_kind(AlertType::Instrucao, Some("inst-1"), now + 4_001_000),
            BlockKind::Suppressed
        );
        assert_eq!(
            s.block_kind(AlertType::Instrucao, Some("inst-2"), now + 4_001_000),
            BlockKind::None
        );
    }

    #[test]
    fn scoped_calou_does_not_trigger_category_wide_mute() {
        let mut s = PolicyState::default();
        let now = 1_700_000_000_000i64;
        // Scoped calou on int-1 must mute int-1 (Suppressed) without blocking int-2.
        s.record(AlertType::Integracao, Some("int-1"), Outcome::Calou, now);
        assert_eq!(
            s.block_kind(AlertType::Integracao, Some("int-1"), now + 1_000),
            BlockKind::Suppressed
        );
        assert_eq!(
            s.block_kind(AlertType::Integracao, Some("int-2"), now + 1_000),
            BlockKind::None
        );
    }
}
