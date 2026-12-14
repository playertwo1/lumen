// Registro local de resultados e política adaptativa determinística (D26, A1, A3).
// Guarda apenas tipos de alerta (enum), alvos opacos (hash SHA-256), horários e resultados
// (`mostrou`, `clicou`, `dispensou`, `pulou`, `calou`). **Nunca texto de conversa, assunto de
// e-mail ou instrução**. Sem rede, sem modelo, sem tarefa de fundo e sem relógio interno.

use std::collections::{BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex, MutexGuard, PoisonError};

use serde::{Deserialize, Serialize};

use super::dose::{Clock, Kind, SystemClock};
use super::estado::{self, hash_id};
use super::motor::day_string;
use crate::tasks::model::TODO_TIME_ZONE;

const ZONE: &str = TODO_TIME_ZONE;
pub const DAY_MS: i64 = 24 * 3_600_000;
/// Alvos opacos estáveis para subtipos de sugestão.
pub const TARGET_SUG_AGENDA: &str = "sug:agenda";
pub const TARGET_SUG_ROTINA: &str = "sug:rotina";
/// Limite de entradas mantidas no arquivo local (as mais antigas saem primeiro).
pub const MAX_LEDGER_ENTRIES: usize = 500;
/// Quantos dias "Menos disso" ou "Não foi útil" (por tipo) cala um alerta.
pub const MUTE_DAYS: i64 = 7;
/// Quantos `dispensou` seguidos sem `clicou` ativam o recuo automático.
pub const BACKOFF_THRESHOLD: usize = 3;
/// Quantos dias ativos com avisos mostrados e zero cliques ativam a pausa automática (A3).
pub const AUTO_PAUSE_DAYS: usize = 5;

/// Todos os tipos de alerta proativo rastreados pelo registro local.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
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
}

impl AlertType {
    pub fn from_kind(kind: Kind) -> Option<Self> {
        match kind {
            Kind::Waiting => Some(AlertType::Waiting),
            Kind::Promise => Some(AlertType::Promise),
            Kind::Suggestion => Some(AlertType::Suggestion),
            Kind::Quota => Some(AlertType::Quota),
            Kind::FollowUp => Some(AlertType::FollowUp),
            Kind::AutoPaused => None,
        }
    }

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
    /// Silêncio explícito por 7 dias (por tipo) ou por conversa.
    Mute,
    /// Recuo automático após dispensas seguidas sem clique.
    Backoff,
    /// Pausa automática global após 5 dias ativos sem cliques.
    AutoPause,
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

/// Projeção legível de uma regra ativa para a tela de Ajustes (uma frase simples, sem painel numérico).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuleView {
    pub id: String,
    pub kind: RuleKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub alert_type: Option<AlertType>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub until_ms: Option<i64>,
    pub description: String,
}

/// Resposta para a ilha antes de abrir uma fala.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeliveryDecision {
    pub allowed: bool,
    /// `true` uma única vez quando a pausa automática dispara e pede confirmação para religar.
    pub resume_notice: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PolicyState {
    pub entries: Vec<OutcomeEntry>,
    pub rules: Vec<Rule>,
    /// Último instante em que o dono clicou em "Religar" ou apagou a pausa automática.
    pub resumed_at_ms: i64,
    /// Garante que o aviso final de pausa automática saia apenas uma vez por ciclo de pausa.
    pub resume_notice_sent: bool,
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

pub fn suggestion_target(sub: &str) -> Option<&'static str> {
    match sub {
        "agenda" => Some(TARGET_SUG_AGENDA),
        "rotina" => Some(TARGET_SUG_ROTINA),
        _ => None,
    }
}

pub fn suggestion_target_for_key(key: &str) -> &'static str {
    if key.starts_with("sug:agenda:") {
        TARGET_SUG_AGENDA
    } else {
        TARGET_SUG_ROTINA
    }
}

pub fn suggestion_target_hash(target: &str) -> String {
    hash_id("tg", target)
}

pub fn is_conversation_alert(alert_type: AlertType) -> bool {
    matches!(
        alert_type,
        AlertType::Waiting | AlertType::FollowUp | AlertType::Promise
    )
}

fn backoff_duration_ms(level: u32) -> i64 {
    match level {
        0 | 1 => DAY_MS,
        2 => 3 * DAY_MS,
        _ => MUTE_DAYS * DAY_MS,
    }
}

fn format_day_br(ms: i64, zone: &str) -> String {
    let day = day_string(ms, zone);
    let mut parts = day.split('-');
    match (parts.next(), parts.next(), parts.next()) {
        (Some(_), Some(m), Some(d)) => format!("{d}/{m}"),
        _ => day,
    }
}

impl Rule {
    pub fn is_active(&self, now_ms: i64) -> bool {
        self.until_ms.is_none_or(|until| until > now_ms)
    }

    pub fn is_chat_mute(&self) -> bool {
        self.kind == RuleKind::Mute && self.alert_type.is_none() && self.target_hash.is_some()
    }

    pub fn suggestion_subtype(&self) -> Option<&'static str> {
        if self.kind != RuleKind::Mute || self.alert_type != Some(AlertType::Suggestion) {
            return None;
        }
        let target = self.target_hash.as_deref()?;
        if target == suggestion_target_hash(TARGET_SUG_AGENDA) {
            Some("agenda")
        } else if target == suggestion_target_hash(TARGET_SUG_ROTINA) {
            Some("rotina")
        } else {
            None
        }
    }

    pub fn matches(&self, alert_type: AlertType, target_hash: Option<&str>) -> bool {
        match self.kind {
            RuleKind::AutoPause => true,
            RuleKind::Mute if self.alert_type.is_none() => {
                if !is_conversation_alert(alert_type) {
                    return false;
                }
                match (&self.target_hash, target_hash) {
                    (Some(expected), Some(actual)) => expected == actual,
                    _ => false,
                }
            }
            RuleKind::Mute | RuleKind::Backoff => {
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

    #[cfg(test)]
    pub fn describe(&self, zone: &str) -> String {
        self.describe_with_names(zone, &HashMap::new())
    }

    pub fn describe_with_names(&self, zone: &str, chat_names: &HashMap<String, String>) -> String {
        match self.kind {
            RuleKind::AutoPause => {
                "Avisos proativos pausados porque nenhum foi aberto nos últimos dias.".to_string()
            }
            RuleKind::Mute => {
                if self.is_chat_mute() {
                    if let Some(name) = self
                        .target_hash
                        .as_deref()
                        .and_then(|id| chat_names.get(id))
                        .filter(|n| !n.trim().is_empty())
                    {
                        return format!("Não avisar mais sobre a conversa com {name}.");
                    }
                    return "Não avisar mais sobre esta conversa.".to_string();
                }
                if let Some(sub) = self.suggestion_subtype() {
                    return match sub {
                        "agenda" => "Não avisar mais sobre sugestões de agenda.".to_string(),
                        _ => "Não avisar mais sobre sugestões de rotina.".to_string(),
                    };
                }
                let label = self.alert_type.map_or("Avisos", AlertType::label_pt);
                if let Some(tg) = self.target_hash.as_deref() {
                    if let Some(until) = self.until_ms {
                        format!(
                            "{label} (item específico) silenciado até {}.",
                            format_day_br(until, zone)
                        )
                    } else if let Some(name) = chat_names.get(tg).filter(|n| !n.trim().is_empty()) {
                        format!("Sem avisos de {label} para a conversa com {name}.")
                    } else {
                        format!("Sem avisos de {label} para esta conversa.")
                    }
                } else if let Some(until) = self.until_ms {
                    format!("{label} silenciado até {}.", format_day_br(until, zone))
                } else {
                    format!("{label} silenciado.")
                }
            }
            RuleKind::Backoff => {
                let label = self.alert_type.map_or("Avisos", AlertType::label_pt);
                if let Some(until) = self.until_ms {
                    format!(
                        "{label} pausado após vários dispensados (até {}).",
                        format_day_br(until, zone)
                    )
                } else {
                    format!("{label} pausado após vários dispensados.")
                }
            }
        }
    }
}

pub fn is_blocked_in(
    rules: &[Rule],
    alert_type: AlertType,
    target_hash: Option<&str>,
    now_ms: i64,
) -> bool {
    let target = opaque_target(target_hash);
    rules
        .iter()
        .any(|r| r.is_active(now_ms) && r.matches(alert_type, target.as_deref()))
}

pub fn is_chat_muted_in(rules: &[Rule], chat_id: &str, now_ms: i64) -> bool {
    let Some(target) = opaque_target(Some(chat_id)) else {
        return false;
    };
    rules.iter().any(|r| {
        r.is_active(now_ms) && r.is_chat_mute() && r.target_hash.as_deref() == Some(&target)
    })
}

pub fn is_chat_muted_for(
    rules: &[Rule],
    alert_type: AlertType,
    chat_id: &str,
    now_ms: i64,
) -> bool {
    let Some(target) = opaque_target(Some(chat_id)) else {
        return false;
    };
    rules.iter().any(|r| {
        r.is_active(now_ms)
            && r.kind == RuleKind::Mute
            && (r.alert_type.is_none() || r.alert_type == Some(alert_type))
            && r.target_hash.as_deref() == Some(&target)
    })
}

pub fn is_suggestion_muted_in(rules: &[Rule], sub: &str, now_ms: i64) -> bool {
    let Some(raw_target) = suggestion_target(sub) else {
        return false;
    };
    let Some(target) = opaque_target(Some(raw_target)) else {
        return false;
    };
    rules.iter().any(|r| {
        r.is_active(now_ms)
            && r.kind == RuleKind::Mute
            && r.alert_type == Some(AlertType::Suggestion)
            && r.target_hash.as_deref() == Some(&target)
    })
}

pub fn rules_to_views(
    rules: &[Rule],
    zone: &str,
    chat_names: &HashMap<String, String>,
) -> Vec<RuleView> {
    rules
        .iter()
        .map(|r| RuleView {
            id: r.id.clone(),
            kind: r.kind,
            alert_type: r.alert_type,
            until_ms: r.until_ms,
            description: r.describe_with_names(zone, chat_names),
        })
        .collect()
}

impl PolicyState {
    pub fn prune_expired(&mut self, now_ms: i64) {
        self.rules.retain(|r| r.is_active(now_ms));
    }

    pub fn is_auto_paused(&self, now_ms: i64) -> bool {
        self.rules
            .iter()
            .any(|r| r.kind == RuleKind::AutoPause && r.is_active(now_ms))
    }

    pub fn is_blocked(
        &self,
        alert_type: AlertType,
        target_hash: Option<&str>,
        now_ms: i64,
    ) -> bool {
        let target = opaque_target(target_hash);
        self.rules
            .iter()
            .any(|r| r.is_active(now_ms) && r.matches(alert_type, target.as_deref()))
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
                Outcome::Mostrou | Outcome::Pulou | Outcome::Calou => {}
            }
        }
        count
    }

    /// Registra um resultado opaco e atualiza as regras determinísticas locais.
    pub fn record(
        &mut self,
        alert_type: AlertType,
        target_hash: Option<&str>,
        outcome: Outcome,
        now_ms: i64,
    ) {
        self.prune_expired(now_ms);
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
                // Um clique restaura o recuo daquele tipo e também encerra eventual pausa automática.
                self.rules.retain(|r| {
                    !(r.kind == RuleKind::Backoff && r.alert_type == Some(alert_type))
                        && r.kind != RuleKind::AutoPause
                });
                self.resume_notice_sent = false;
            }
            Outcome::Calou => {
                if let Some(tg) = target {
                    if is_conversation_alert(alert_type) {
                        let id = format!("mute:chat:{tg}");
                        self.upsert_rule(Rule {
                            id,
                            kind: RuleKind::Mute,
                            alert_type: None,
                            target_hash: Some(tg),
                            created_at_ms: now_ms,
                            until_ms: None,
                            level: None,
                        });
                    } else if alert_type == AlertType::Suggestion {
                        let id = format!("mute:{}:{tg}", alert_type.key());
                        self.upsert_rule(Rule {
                            id,
                            kind: RuleKind::Mute,
                            alert_type: Some(alert_type),
                            target_hash: Some(tg),
                            created_at_ms: now_ms,
                            until_ms: None,
                            level: None,
                        });
                    } else {
                        let id = format!("mute:{}:{tg}", alert_type.key());
                        self.upsert_rule(Rule {
                            id,
                            kind: RuleKind::Mute,
                            alert_type: Some(alert_type),
                            target_hash: Some(tg),
                            created_at_ms: now_ms,
                            until_ms: Some(now_ms + MUTE_DAYS * DAY_MS),
                            level: None,
                        });
                    }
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
            Outcome::Mostrou | Outcome::Pulou => {}
        }
    }

    /// Avalia a regra A3: após 5 dias ativos com avisos mostrados e zero cliques, ativa a pausa
    /// automática global e devolve `true` uma única vez para o Lumen mandar o aviso final de "Religar".
    pub fn evaluate_auto_pause(&mut self, now_ms: i64, zone: &str) -> bool {
        self.prune_expired(now_ms);
        if self.is_auto_paused(now_ms) {
            if !self.resume_notice_sent {
                self.resume_notice_sent = true;
                return true;
            }
            return false;
        }
        let last_click_ms = self
            .entries
            .iter()
            .filter(|e| e.outcome == Outcome::Clicou)
            .map(|e| e.at_ms)
            .max()
            .unwrap_or(i64::MIN);
        let since_ms = last_click_ms.max(self.resumed_at_ms);
        let mut active_days: BTreeSet<String> = BTreeSet::new();
        for entry in &self.entries {
            if entry.outcome == Outcome::Mostrou && entry.at_ms > since_ms {
                active_days.insert(day_string(entry.at_ms, zone));
            }
        }
        if active_days.len() >= AUTO_PAUSE_DAYS {
            self.upsert_rule(Rule {
                id: "auto-pause".to_string(),
                kind: RuleKind::AutoPause,
                alert_type: None,
                target_hash: None,
                created_at_ms: now_ms,
                until_ms: None,
                level: None,
            });
            self.resume_notice_sent = true;
            return true;
        }
        false
    }

    #[cfg(test)]
    pub fn active_rules(&mut self, now_ms: i64, zone: &str) -> Vec<RuleView> {
        self.prune_expired(now_ms);
        self.rules
            .iter()
            .map(|r| RuleView {
                id: r.id.clone(),
                kind: r.kind,
                alert_type: r.alert_type,
                until_ms: r.until_ms,
                description: r.describe(zone),
            })
            .collect()
    }

    #[cfg(test)]
    pub fn delete_rule(&mut self, id: &str, now_ms: i64) -> bool {
        let (removed, _) = self.delete_rule_with_status(id, now_ms);
        removed
    }

    pub fn delete_rule_with_status(&mut self, id: &str, now_ms: i64) -> (bool, bool) {
        let before = self.rules.len();
        let removed_auto_pause = self
            .rules
            .iter()
            .any(|r| r.id == id && r.kind == RuleKind::AutoPause);
        self.rules.retain(|r| r.id != id);
        if removed_auto_pause {
            self.resumed_at_ms = now_ms;
            self.resume_notice_sent = false;
        }
        (self.rules.len() != before, removed_auto_pause)
    }

    /// Migra regras legadas de `proativo.json` (`State.rules`) para `politica.json` com IDs determinísticos
    /// e idempotentes. Devolve `true` se o conjunto de regras foi alterado.
    pub fn migrate_legacy_rules(&mut self, legacy: &[estado::SuppressionRule]) -> bool {
        let before = self.rules.clone();
        for item in legacy {
            let rule = match item.kind {
                estado::RuleKind::MuteChat => {
                    let Some(tg) = opaque_target(Some(&item.chat_id)) else {
                        continue;
                    };
                    // Remove duplicatas legadas por tipo para a mesma conversa.
                    let old_wait = format!("mute:{}:{tg}", AlertType::Waiting.key());
                    let old_follow = format!("mute:{}:{tg}", AlertType::FollowUp.key());
                    self.rules
                        .retain(|r| r.id != old_wait && r.id != old_follow);
                    Rule {
                        id: format!("mute:chat:{tg}"),
                        kind: RuleKind::Mute,
                        alert_type: None,
                        target_hash: Some(tg),
                        created_at_ms: item.at_ms,
                        until_ms: None,
                        level: None,
                    }
                }
                estado::RuleKind::MuteSuggestionAgenda => {
                    let tg = suggestion_target_hash(TARGET_SUG_AGENDA);
                    Rule {
                        id: format!("mute:{}:{tg}", AlertType::Suggestion.key()),
                        kind: RuleKind::Mute,
                        alert_type: Some(AlertType::Suggestion),
                        target_hash: Some(tg),
                        created_at_ms: item.at_ms,
                        until_ms: None,
                        level: None,
                    }
                }
                estado::RuleKind::MuteSuggestionRotina => {
                    let tg = suggestion_target_hash(TARGET_SUG_ROTINA);
                    Rule {
                        id: format!("mute:{}:{tg}", AlertType::Suggestion.key()),
                        kind: RuleKind::Mute,
                        alert_type: Some(AlertType::Suggestion),
                        target_hash: Some(tg),
                        created_at_ms: item.at_ms,
                        until_ms: None,
                        level: None,
                    }
                }
            };
            if !self.rules.iter().any(|r| r.id == rule.id) {
                self.rules.push(rule);
            }
        }
        self.rules != before
    }

    pub fn resume_auto_pause(&mut self, now_ms: i64) -> bool {
        let had = self.is_auto_paused(now_ms);
        self.rules.retain(|r| r.kind != RuleKind::AutoPause);
        self.resumed_at_ms = now_ms;
        self.resume_notice_sent = false;
        had
    }

    pub fn check_delivery(
        &mut self,
        alert_type: AlertType,
        target_hash: Option<&str>,
        now_ms: i64,
        zone: &str,
    ) -> DeliveryDecision {
        let resume_notice = self.evaluate_auto_pause(now_ms, zone);
        let allowed = !self.is_blocked(alert_type, target_hash, now_ms);
        DeliveryDecision {
            allowed,
            resume_notice,
        }
    }
}

// ── Persistência atômica ──────────────────────────────────────────────────────

pub fn dir() -> PathBuf {
    super::estado::dir()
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

pub fn with_policy_mut<R>(f: impl FnOnce(&mut PolicyState) -> R) -> R {
    let mut state = lock();
    let before = state.clone();
    let res = f(&mut state);
    if before != *state {
        persist(&state);
    }
    res
}

pub fn record_now(alert_type: AlertType, target_hash: Option<&str>, outcome: Outcome) {
    let now = SystemClock.now_ms();
    let mut state = lock();
    state.record(alert_type, target_hash, outcome, now);
    persist(&state);
}

pub fn check_delivery_now(alert_type: AlertType, target_hash: Option<&str>) -> DeliveryDecision {
    let now = SystemClock.now_ms();
    let mut state = lock();
    let before = state.clone();
    let decision = state.check_delivery(alert_type, target_hash, now, ZONE);
    if before != *state {
        persist(&state);
    }
    decision
}

pub fn evaluate_auto_pause_now(now_ms: i64) -> bool {
    let mut state = lock();
    let before = state.clone();
    let emit_notice = state.evaluate_auto_pause(now_ms, ZONE);
    if before != *state {
        persist(&state);
    }
    emit_notice
}

/// Migra regras legadas em disco (`proativo.json` → `politica.json`) de forma atômica e idempotente.
#[cfg(test)]
pub fn migrate_dir(dir: &Path) -> bool {
    let mut state = estado::load_from(dir);
    if state.rules.is_empty() {
        return false;
    }
    let mut policy = load_from(dir);
    policy.migrate_legacy_rules(&state.rules);
    if !save_to(dir, &policy) {
        return false;
    }
    state.rules.clear();
    estado::save_to(dir, &state)
}

pub fn migrate_legacy_rules_now(legacy: &[estado::SuppressionRule]) -> bool {
    if legacy.is_empty() {
        return true;
    }
    let mut state = lock();
    let changed = state.migrate_legacy_rules(legacy);
    if changed && !save_to(&dir(), &state) {
        crate::log::line("proativo: não foi possível gravar a política");
        return false;
    }
    true
}

pub fn active_rules_snapshot(now_ms: i64) -> Vec<Rule> {
    let mut state = lock();
    let before = state.rules.len();
    state.prune_expired(now_ms);
    if state.rules.len() != before {
        persist(&state);
    }
    state.rules.clone()
}

pub fn delete_rule_now(id: &str) -> (bool, bool) {
    let now = SystemClock.now_ms();
    let mut state = lock();
    let (removed, removed_auto_pause) = state.delete_rule_with_status(id, now);
    if removed {
        persist(&state);
    }
    (removed, removed_auto_pause)
}

pub fn resume_auto_pause_now() -> bool {
    let now = SystemClock.now_ms();
    let mut state = lock();
    let changed = state.resume_auto_pause(now);
    persist(&state);
    changed
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::proativo::dose::tests::{FakeClock, ZONE as TZ};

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
                3 => Outcome::Pulou,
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

        // Deleting rule restores immediately
        let rules = s.active_rules(clock.now_ms(), TZ);
        assert_eq!(rules.len(), 1);
        assert!(s.delete_rule(&rules[0].id, clock.now_ms()));
        assert!(!s.is_blocked(AlertType::Waiting, Some(chat_a), clock.now_ms()));
    }

    #[test]
    fn repeated_dismissals_trigger_backoff_and_click_or_delete_restores() {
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
        let rules = s.active_rules(clock.now_ms(), TZ);
        assert_eq!(rules.len(), 1);
        assert_eq!(rules[0].kind, RuleKind::Backoff);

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
    fn five_active_ignored_days_trigger_auto_pause_once_and_resume_restores() {
        let clock = FakeClock::at(2026, 12, 1, 9, 0);
        let mut s = PolicyState::default();

        for day in 0..4 {
            s.record(AlertType::BomDia, None, Outcome::Mostrou, clock.now_ms());
            assert!(
                !s.evaluate_auto_pause(clock.now_ms(), TZ),
                "day {day} should not auto-pause yet"
            );
            assert!(!s.is_auto_paused(clock.now_ms()));
            clock.advance_min(24 * 60);
        }

        // Day 5 with shown alert and zero clicks triggers auto-pause and ONE resume notice
        s.record(AlertType::BomDia, None, Outcome::Mostrou, clock.now_ms());
        let decision = s.check_delivery(AlertType::BomDia, None, clock.now_ms(), TZ);
        assert!(!decision.allowed);
        assert!(decision.resume_notice);
        assert!(s.is_auto_paused(clock.now_ms()));

        // Subsequent checks stay paused and do NOT re-emit the resume notice
        let second = s.check_delivery(AlertType::Waiting, None, clock.now_ms(), TZ);
        assert!(!second.allowed);
        assert!(!second.resume_notice);

        // Deleting the auto-pause rule (or clicking Religar) restores delivery immediately
        let rules = s.active_rules(clock.now_ms(), TZ);
        assert!(rules.iter().any(|r| r.kind == RuleKind::AutoPause));
        assert!(s.delete_rule("auto-pause", clock.now_ms()));
        assert!(!s.is_auto_paused(clock.now_ms()));
        let after = s.check_delivery(AlertType::BomDia, None, clock.now_ms(), TZ);
        assert!(after.allowed);
        assert!(!after.resume_notice);
    }

    #[test]
    fn promise_chat_mute_scopes_only_that_chat_across_conversation_alerts() {
        let clock = FakeClock::at(2026, 12, 5, 10, 0);
        let mut s = PolicyState::default();
        let chat_a = "0123456789abcdef";
        let chat_b = "fedcba9876543210";

        s.record(
            AlertType::Promise,
            Some(chat_a),
            Outcome::Calou,
            clock.now_ms(),
        );
        assert_eq!(s.rules.len(), 1);
        assert_eq!(s.rules[0].id, format!("mute:chat:{chat_a}"));
        assert_eq!(s.rules[0].alert_type, None);
        assert_eq!(s.rules[0].until_ms, None);

        // Chat A is blocked across Promise, Waiting, and FollowUp.
        assert!(s.is_blocked(AlertType::Promise, Some(chat_a), clock.now_ms()));
        assert!(s.is_blocked(AlertType::Waiting, Some(chat_a), clock.now_ms()));
        assert!(s.is_blocked(AlertType::FollowUp, Some(chat_a), clock.now_ms()));

        // Chat B is unaffected across all conversation alert types.
        assert!(!s.is_blocked(AlertType::Promise, Some(chat_b), clock.now_ms()));
        assert!(!s.is_blocked(AlertType::Waiting, Some(chat_b), clock.now_ms()));
        assert!(!s.is_blocked(AlertType::FollowUp, Some(chat_b), clock.now_ms()));
        assert!(!s.is_blocked(AlertType::Promise, None, clock.now_ms()));

        // Resolving display names in memory never leaks into politica.json.
        let mut names = HashMap::new();
        names.insert(chat_a.to_string(), "Ana Sintetica".to_string());
        let views = rules_to_views(&s.rules, TZ, &names);
        assert_eq!(
            views[0].description,
            "Não avisar mais sobre a conversa com Ana Sintetica."
        );
        let raw = serde_json::to_string(&s).unwrap();
        assert!(!raw.contains("Ana Sintetica"));
    }

    #[test]
    fn suggestion_subtypes_and_ai_instructions_mute_independently() {
        let clock = FakeClock::at(2026, 12, 6, 9, 0);
        let mut s = PolicyState::default();

        // Mute only agenda suggestions.
        s.record(
            AlertType::Suggestion,
            Some(TARGET_SUG_AGENDA),
            Outcome::Calou,
            clock.now_ms(),
        );
        assert!(s.is_blocked(
            AlertType::Suggestion,
            Some(TARGET_SUG_AGENDA),
            clock.now_ms()
        ));
        assert!(!s.is_blocked(
            AlertType::Suggestion,
            Some(TARGET_SUG_ROTINA),
            clock.now_ms()
        ));

        // Mute only instruction "inst-a" for 7 days; "inst-b" remains allowed.
        s.record(
            AlertType::Instrucao,
            Some("inst-a"),
            Outcome::Calou,
            clock.now_ms(),
        );
        let dec_a = s.check_delivery(AlertType::Instrucao, Some("inst-a"), clock.now_ms(), TZ);
        let dec_b = s.check_delivery(AlertType::Instrucao, Some("inst-b"), clock.now_ms(), TZ);
        assert!(!dec_a.allowed);
        assert!(dec_b.allowed);

        // Expires after 7 days.
        clock.advance_min(7 * 24 * 60);
        let dec_a_after =
            s.check_delivery(AlertType::Instrucao, Some("inst-a"), clock.now_ms(), TZ);
        assert!(dec_a_after.allowed);
    }

    #[test]
    fn legacy_proativo_rules_migrate_once_idempotently_without_plaintext() {
        let dir =
            std::env::temp_dir().join(format!("lumen-politica-migrate-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);

        let chat_a = "0123456789abcdef";
        let mut legacy_state = estado::State::default();
        legacy_state.push_rule(estado::SuppressionRule {
            id: hash_id("rl", &format!("mute-chat:{chat_a}")),
            kind: estado::RuleKind::MuteChat,
            chat_id: chat_a.into(),
            at_ms: 100,
        });
        legacy_state.push_rule(estado::SuppressionRule {
            id: hash_id("rl", "mute-sug:agenda"),
            kind: estado::RuleKind::MuteSuggestionAgenda,
            chat_id: String::new(),
            at_ms: 200,
        });
        legacy_state.push_rule(estado::SuppressionRule {
            id: hash_id("rl", "mute-sug:rotina"),
            kind: estado::RuleKind::MuteSuggestionRotina,
            chat_id: String::new(),
            at_ms: 300,
        });
        assert!(estado::save_to(&dir, &legacy_state));

        // First startup migrates all 3 rules and clears proativo.json rules.
        assert!(migrate_dir(&dir));
        let after_state = estado::load_from(&dir);
        assert!(after_state.rules.is_empty());
        let after_policy = load_from(&dir);
        assert_eq!(after_policy.rules.len(), 3);
        assert!(is_chat_muted_in(&after_policy.rules, chat_a, 500));
        assert!(is_suggestion_muted_in(&after_policy.rules, "agenda", 500));
        assert!(is_suggestion_muted_in(&after_policy.rules, "rotina", 500));

        // Second startup is a no-op and creates no duplicates.
        assert!(!migrate_dir(&dir));
        let second_policy = load_from(&dir);
        assert_eq!(second_policy.rules.len(), 3);

        // Neither file contains plaintext.
        let raw_state = std::fs::read_to_string(dir.join("proativo.json")).unwrap();
        let raw_policy = std::fs::read_to_string(dir.join("politica.json")).unwrap();
        assert!(!raw_state.contains("Ana") && !raw_policy.contains("Ana"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
