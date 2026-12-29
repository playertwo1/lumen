// Registro local de resultados e política adaptativa determinística (D26, A1, A3).
// Guarda apenas tipos de alerta (enum), alvos opacos (hash SHA-256), horários, resultados
// (`mostrou`, `clicou`, `dispensou`, `adiou`, `pulou`, `calou`) e contagens numéricas. **Nunca
// texto de conversa, assunto de e-mail ou instrução**. Sem rede, sem modelo, sem tarefa de fundo
// e sem relógio interno.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex, MutexGuard, PoisonError};

use serde::{Deserialize, Serialize};

use super::dose::{Clock, Kind, SystemClock};
use super::estado::{self, hash_id};
use super::motor::day_string;
use crate::tasks::model::{local_parts_at, TODO_TIME_ZONE};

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
/// Janela padrão de consolidação local de resultados (últimos 7 dias locais).
pub const ROLLUP_WINDOW_DAYS: i64 = 7;
/// Janela móvel considerada no cálculo de `utility_score` (7 dias).
pub const UTILITY_WINDOW_MS: i64 = ROLLUP_WINDOW_DAYS * DAY_MS;
/// Quantos dias "Menos disso" ou "Não foi útil" (por tipo) cala um alerta.
pub const MUTE_DAYS: i64 = 7;
/// Quantos `dispensou` seguidos sem `clicou` ativam o recuo automático.
pub const BACKOFF_THRESHOLD: usize = 3;
/// Quantos dias ativos com avisos mostrados e zero cliques ativam a pausa automática (A3).
pub const AUTO_PAUSE_DAYS: usize = 5;
/// Identificador estável da regra global de pausa automática.
pub const AUTO_PAUSE_RULE_ID: &str = "auto-pause";
/// Limiar mínimo de utilidade local para sugerir permissão passiva em contexto de interrupção.
pub const INFERRED_ALLOW_THRESHOLD: i64 = 30;
/// Limiar negativo de utilidade local para sinalizar preferência contrária à interrupção.
pub const INFERRED_DENY_THRESHOLD: i64 = -20;

/// Alvo opaco (SHA-256) para silêncio de sugestões de agenda.
pub fn target_suggestion_agenda() -> String {
    hash_id("tg", "sug:agenda")
}

/// Alvo opaco (SHA-256) para silêncio de sugestões de rotina.
pub fn target_suggestion_rotina() -> String {
    hash_id("tg", "sug:rotina")
}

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
    Rotina,
}

impl AlertType {
    /// Todos os tipos de alerta rastreados pela política local.
    pub const ALL: &'static [AlertType] = &[
        AlertType::BomDia,
        AlertType::FecharDia,
        AlertType::Instrucao,
        AlertType::Compromisso,
        AlertType::Conversa,
        AlertType::Waiting,
        AlertType::Promise,
        AlertType::Suggestion,
        AlertType::Quota,
        AlertType::FollowUp,
        AlertType::Vigia,
        AlertType::Resumo,
        AlertType::Antes,
        AlertType::Depois,
        AlertType::Mail,
        AlertType::Integracao,
        AlertType::BalancoSemanal,
        AlertType::Rotina,
    ];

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
            AlertType::Depois => "depois",
            AlertType::Mail => "mail",
            AlertType::Integracao => "integracao",
            AlertType::BalancoSemanal => "balancoSemanal",
            AlertType::Rotina => "rotina",
        }
    }

    pub fn from_key(key: &str) -> Option<Self> {
        match key {
            "bomDia" => Some(AlertType::BomDia),
            "fecharDia" => Some(AlertType::FecharDia),
            "instrucao" => Some(AlertType::Instrucao),
            "compromisso" => Some(AlertType::Compromisso),
            "conversa" => Some(AlertType::Conversa),
            "waiting" => Some(AlertType::Waiting),
            "promise" => Some(AlertType::Promise),
            "suggestion" => Some(AlertType::Suggestion),
            "quota" => Some(AlertType::Quota),
            "followUp" => Some(AlertType::FollowUp),
            "vigia" => Some(AlertType::Vigia),
            "resumo" => Some(AlertType::Resumo),
            "antes" => Some(AlertType::Antes),
            "depois" => Some(AlertType::Depois),
            "mail" => Some(AlertType::Mail),
            "integracao" => Some(AlertType::Integracao),
            "balancoSemanal" => Some(AlertType::BalancoSemanal),
            "rotina" => Some(AlertType::Rotina),
            _ => None,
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
            AlertType::Rotina => "Rotinas",
        }
    }
}

/// Resultado de um alerta proativo (nunca texto livre).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Outcome {
    Mostrou,
    Clicou,
    Executou,
    Abriu,
    Repreparou,
    Falhou,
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
    /// `true` quando bloqueado por silêncio/supressão (ex.: "Menos disso" ou pausa), não só adiamento temporário.
    pub muted: bool,
}

/// Contadores numéricos locais por tipo de resultado (zero PII).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct OutcomeCounts {
    pub mostrou: u64,
    pub clicou: u64,
    pub executou: u64,
    pub abriu: u64,
    pub repreparou: u64,
    pub falhou: u64,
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
            Outcome::Executou => self.executou = self.executou.saturating_add(1),
            Outcome::Abriu => self.abriu = self.abriu.saturating_add(1),
            Outcome::Repreparou => self.repreparou = self.repreparou.saturating_add(1),
            Outcome::Falhou => self.falhou = self.falhou.saturating_add(1),
            Outcome::Dispensou => self.dispensou = self.dispensou.saturating_add(1),
            Outcome::Adiou => self.adiou = self.adiou.saturating_add(1),
            Outcome::Pulou => self.pulou = self.pulou.saturating_add(1),
            Outcome::Calou => self.calou = self.calou.saturating_add(1),
        }
    }

    pub fn add_assign(&mut self, other: &OutcomeCounts) {
        self.mostrou = self.mostrou.saturating_add(other.mostrou);
        self.clicou = self.clicou.saturating_add(other.clicou);
        self.executou = self.executou.saturating_add(other.executou);
        self.abriu = self.abriu.saturating_add(other.abriu);
        self.repreparou = self.repreparou.saturating_add(other.repreparou);
        self.falhou = self.falhou.saturating_add(other.falhou);
        self.dispensou = self.dispensou.saturating_add(other.dispensou);
        self.adiou = self.adiou.saturating_add(other.adiou);
        self.pulou = self.pulou.saturating_add(other.pulou);
        self.calou = self.calou.saturating_add(other.calou);
    }
}

/// Resumo local dos últimos 7 dias por tipo de alerta (somente números, sem PII).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OutcomeSummary7d {
    pub from_day: String,
    pub to_day: String,
    pub totals: OutcomeCounts,
    pub by_type: BTreeMap<AlertType, OutcomeCounts>,
}

/// Formato suportado para exportação local do resumo de 7 dias (zero PII, zero rede).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OutcomeExportFormat {
    Json,
    Csv,
}

/// Conteúdo serializado localmente para download em Ajustes (somente datas, enums e números).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OutcomeSummaryExport {
    pub format: OutcomeExportFormat,
    pub filename: String,
    pub content: String,
}

/// Serializa `OutcomeSummary7d` em JSON ou CSV determinístico, sem PII e sem I/O de rede.
pub fn export_outcome_summary_7d(
    summary: &OutcomeSummary7d,
    format: OutcomeExportFormat,
) -> Result<OutcomeSummaryExport, String> {
    let ext = match format {
        OutcomeExportFormat::Json => "json",
        OutcomeExportFormat::Csv => "csv",
    };
    let filename = format!(
        "lumen-proativo-7d-{}-a-{}.{ext}",
        summary.from_day, summary.to_day
    );
    let content = match format {
        OutcomeExportFormat::Json => {
            serde_json::to_string_pretty(summary).map_err(|e| e.to_string())?
        }
        OutcomeExportFormat::Csv => {
            use std::fmt::Write as _;
            let mut out = String::from(
                "from_day,to_day,alert_type,mostrou,clicou,executou,abriu,repreparou,falhou,dispensou,adiou,pulou,calou\n",
            );
            for (alert_type, c) in &summary.by_type {
                let _ = writeln!(
                    out,
                    "{},{},{},{},{},{},{},{},{},{},{},{},{}",
                    summary.from_day,
                    summary.to_day,
                    alert_type.key(),
                    c.mostrou,
                    c.clicou,
                    c.executou,
                    c.abriu,
                    c.repreparou,
                    c.falhou,
                    c.dispensou,
                    c.adiou,
                    c.pulou,
                    c.calou
                );
            }
            let t = &summary.totals;
            let _ = writeln!(
                out,
                "{},{},total,{},{},{},{},{},{},{},{},{},{}",
                summary.from_day,
                summary.to_day,
                t.mostrou,
                t.clicou,
                t.executou,
                t.abriu,
                t.repreparou,
                t.falhou,
                t.dispensou,
                t.adiou,
                t.pulou,
                t.calou
            );
            out
        }
    };
    Ok(OutcomeSummaryExport {
        format,
        filename,
        content,
    })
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

    pub fn describe(&self, zone: &str) -> String {
        match self.kind {
            RuleKind::AutoPause => {
                "Avisos proativos pausados porque nenhum foi aberto nos últimos dias.".to_string()
            }
            RuleKind::Mute => {
                if self.alert_type.is_none() && self.target_hash.is_some() {
                    return "Não avisar mais sobre esta conversa.".to_string();
                }
                if self.alert_type == Some(AlertType::Suggestion) {
                    if self.target_hash.as_deref() == Some(target_suggestion_agenda().as_str()) {
                        return "Não avisar mais sobre sugestões de agenda.".to_string();
                    }
                    if self.target_hash.as_deref() == Some(target_suggestion_rotina().as_str()) {
                        return "Não avisar mais sobre sugestões de rotina.".to_string();
                    }
                }
                let label = self.alert_type.map_or("Avisos", AlertType::label_pt);
                if self.target_hash.is_some() {
                    if let Some(until) = self.until_ms {
                        format!("{label} silenciado até {}.", format_day_br(until, zone))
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
            RuleKind::Snooze => {
                let label = self.alert_type.map_or("Avisos", AlertType::label_pt);
                if let Some(until) = self.until_ms {
                    let (_, _, _, hh, mm) = local_parts_at(until, zone);
                    format!("{label} adiado até {hh:02}:{mm:02}.")
                } else {
                    format!("{label} adiado.")
                }
            }
        }
    }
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

    pub fn is_chat_muted(&self, chat_id: &str, now_ms: i64) -> bool {
        let Some(tg) = opaque_target(Some(chat_id)) else {
            return false;
        };
        self.rules.iter().any(|r| {
            r.kind == RuleKind::Mute
                && r.alert_type.is_none()
                && r.target_hash.as_deref() == Some(tg.as_str())
                && r.is_active(now_ms)
        })
    }

    pub fn is_suggestion_muted(&self, sub: &str, now_ms: i64) -> bool {
        let target = match sub {
            "agenda" => target_suggestion_agenda(),
            "rotina" => target_suggestion_rotina(),
            _ => return false,
        };
        self.rules.iter().any(|r| {
            r.kind == RuleKind::Mute
                && r.alert_type == Some(AlertType::Suggestion)
                && r.target_hash.as_deref() == Some(target.as_str())
                && r.is_active(now_ms)
        })
    }

    /// Silencia uma conversa inteira (espera, cobrança, promessa e rotina) na fonte única `PolicyState`.
    pub fn mute_chat(&mut self, chat_id: &str, now_ms: i64) -> bool {
        let Some(tg) = opaque_target(Some(chat_id)) else {
            return false;
        };
        let id = format!("mute:chat:{tg}");
        let rule = Rule {
            id: id.clone(),
            kind: RuleKind::Mute,
            alert_type: None,
            target_hash: Some(tg),
            created_at_ms: now_ms,
            until_ms: None,
            level: None,
        };
        let changed = self.rules.iter().all(|r| r != &rule);
        self.upsert_rule(rule);
        changed
    }

    /// Silencia um subtipo de sugestão (`"agenda"` ou `"rotina"`) na fonte única `PolicyState`.
    pub fn mute_suggestion(&mut self, sub: &str, now_ms: i64) -> bool {
        let target = match sub {
            "agenda" => target_suggestion_agenda(),
            "rotina" => target_suggestion_rotina(),
            _ => return false,
        };
        let id = format!("mute:suggestion:{sub}");
        let rule = Rule {
            id,
            kind: RuleKind::Mute,
            alert_type: Some(AlertType::Suggestion),
            target_hash: Some(target),
            created_at_ms: now_ms,
            until_ms: None,
            level: None,
        };
        let changed = self.rules.iter().all(|r| r != &rule);
        self.upsert_rule(rule);
        changed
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
                Outcome::Clicou | Outcome::Executou | Outcome::Abriu => break,
                // `Adiou`, `Repreparou` e `Falhou` nunca contam como dispensa consecutiva.
                Outcome::Mostrou
                | Outcome::Pulou
                | Outcome::Calou
                | Outcome::Adiou
                | Outcome::Repreparou
                | Outcome::Falhou => {}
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

    /// Registra apenas a telemetria (`entries` e `daily_rollups`) de um resultado opaco sem sintetizar
    /// uma regra extra — usado por silêncios escopados (`mute_chat`, `mute_suggestion`) que já gravaram
    /// sua própria regra dedicada.
    pub fn record_outcome_only(
        &mut self,
        alert_type: AlertType,
        target_hash: Option<&str>,
        outcome: Outcome,
        now_ms: i64,
    ) {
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
            target_hash: target,
            at_ms: now_ms,
            outcome,
        });
        if self.entries.len() > MAX_LEDGER_ENTRIES {
            let drop = self.entries.len() - MAX_LEDGER_ENTRIES;
            self.entries.drain(..drop);
        }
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
            Outcome::Clicou | Outcome::Executou | Outcome::Abriu => {
                // Engajamento positivo restaura recuo e adiamento daquele tipo e encerra pausa automática.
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
            Outcome::Adiou
            | Outcome::Mostrou
            | Outcome::Pulou
            | Outcome::Repreparou
            | Outcome::Falhou => {}
        }
    }

    /// Pontuação local determinística de utilidade (pura, inteira, sem rede nem modelo).
    /// Combina o histórico recente de `OutcomeEntry` na janela móvel de 7 dias (peso 2x para o mesmo
    /// alvo opaco, 1x para o tipo) com o saldo limitado das contagens legadas `useful_count` /
    /// `not_useful_count` de `estado.rs`.
    pub fn utility_score(
        &self,
        alert_type: AlertType,
        target_hash: Option<&str>,
        now_ms: i64,
    ) -> i64 {
        let target = opaque_target(target_hash);
        let cutoff_ms = now_ms.saturating_sub(UTILITY_WINDOW_MS);
        let mut score: i64 = 0;
        for entry in &self.entries {
            if entry.alert_type != alert_type || entry.at_ms < cutoff_ms {
                continue;
            }
            let weight: i64 = match (&target, &entry.target_hash) {
                (Some(expected), Some(actual)) if expected == actual => 2,
                _ => 1,
            };
            let delta: i64 = match entry.outcome {
                Outcome::Clicou | Outcome::Executou => 30,
                Outcome::Abriu => 10,
                Outcome::Adiou => 5,
                Outcome::Mostrou | Outcome::Pulou => 0,
                Outcome::Repreparou => -5,
                Outcome::Falhou => -15,
                Outcome::Dispensou => -20,
                Outcome::Calou => -50,
            };
            score = score.saturating_add(delta * weight);
        }
        let legacy_useful = self.legacy_useful_count.min(100) as i64;
        let legacy_not_useful = self.legacy_not_useful_count.min(100) as i64;
        score.saturating_add((legacy_useful - legacy_not_useful) * 2)
    }

    /// Agrega os últimos 7 dias locais de `daily_rollups` por `AlertType` (zero PII).
    pub fn outcome_summary_7d(&self, now_ms: i64, zone: &str) -> OutcomeSummary7d {
        let to_day = day_string(now_ms, zone);
        let from_day = day_string(
            now_ms.saturating_sub((ROLLUP_WINDOW_DAYS - 1) * DAY_MS),
            zone,
        );
        let mut totals = OutcomeCounts::default();
        let mut by_type: BTreeMap<AlertType, OutcomeCounts> = BTreeMap::new();
        for (day, per_type) in &self.daily_rollups {
            if day.as_str() < from_day.as_str() || day.as_str() > to_day.as_str() {
                continue;
            }
            for (&alert_type, counts) in per_type {
                totals.add_assign(counts);
                by_type.entry(alert_type).or_default().add_assign(counts);
            }
        }
        OutcomeSummary7d {
            from_day,
            to_day,
            totals,
            by_type,
        }
    }

    /// Sinal de preferência inferida para a triagem em `silencio.rs`.
    /// Devolve `Some(true)` para tipos/alvos com utilidade local claramente positiva, `Some(false)`
    /// para histórico negativo e `None` quando não há sinal suficiente.
    pub fn inferred_preference(
        &self,
        alert_type: AlertType,
        target_hash: Option<&str>,
        now_ms: i64,
    ) -> Option<bool> {
        let cutoff_ms = now_ms.saturating_sub(UTILITY_WINDOW_MS);
        let has_signal = self.legacy_useful_count > 0
            || self.legacy_not_useful_count > 0
            || self.entries.iter().any(|e| {
                e.alert_type == alert_type
                    && e.at_ms >= cutoff_ms
                    && matches!(
                        e.outcome,
                        Outcome::Clicou
                            | Outcome::Executou
                            | Outcome::Abriu
                            | Outcome::Repreparou
                            | Outcome::Falhou
                            | Outcome::Dispensou
                            | Outcome::Adiou
                            | Outcome::Calou
                    )
            });
        if !has_signal {
            return None;
        }
        let score = self.utility_score(alert_type, target_hash, now_ms);
        if score >= INFERRED_ALLOW_THRESHOLD {
            Some(true)
        } else if score <= INFERRED_DENY_THRESHOLD {
            Some(false)
        } else {
            None
        }
    }

    /// Coleta preferências inferidas por categoria de alerta (sem `target_hash`, zero PII).
    pub fn inferred_alert_preferences(&self, now_ms: i64) -> Vec<(AlertType, bool)> {
        AlertType::ALL
            .iter()
            .filter_map(|&alert_type| {
                self.inferred_preference(alert_type, None, now_ms)
                    .map(|allow| (alert_type, allow))
            })
            .collect()
    }

    /// Avalia a regra A3: após 5 dias ativos com avisos mostrados e zero cliques/adiamentos, ativa a
    /// pausa automática global e devolve `true` uma única vez para o aviso final de "Religar".
    pub fn evaluate_auto_pause(&mut self, now_ms: i64, zone: &str) -> bool {
        self.prune_expired(now_ms);
        if self.is_auto_paused(now_ms) {
            if !self.resume_notice_sent {
                self.resume_notice_sent = true;
                return true;
            }
            return false;
        }
        // `Adiou` é interação ativa do dono e nunca conta como inatividade para `AutoPause`.
        let last_engagement_ms = self
            .entries
            .iter()
            .filter(|e| {
                matches!(
                    e.outcome,
                    Outcome::Clicou | Outcome::Executou | Outcome::Abriu | Outcome::Adiou
                )
            })
            .map(|e| e.at_ms)
            .max()
            .unwrap_or(i64::MIN);
        let since_ms = last_engagement_ms.max(self.resumed_at_ms);
        let mut active_days: BTreeSet<String> = BTreeSet::new();
        for entry in &self.entries {
            if entry.outcome == Outcome::Mostrou && entry.at_ms > since_ms {
                active_days.insert(day_string(entry.at_ms, zone));
            }
        }
        if active_days.len() >= AUTO_PAUSE_DAYS {
            self.upsert_rule(Rule {
                id: AUTO_PAUSE_RULE_ID.to_string(),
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

    /// Migra o campo legado `estado::State::auto_paused` para a regra única de `politica`.
    /// Devolve `true` se uma regra de pausa automática foi criada agora.
    pub fn adopt_legacy_auto_pause(&mut self, now_ms: i64) -> bool {
        self.prune_expired(now_ms);
        if self.is_auto_paused(now_ms) {
            return false;
        }
        self.upsert_rule(Rule {
            id: AUTO_PAUSE_RULE_ID.to_string(),
            kind: RuleKind::AutoPause,
            alert_type: None,
            target_hash: None,
            created_at_ms: now_ms,
            until_ms: None,
            level: None,
        });
        self.resume_notice_sent = true;
        true
    }

    /// Migra as contagens legadas `useful_count` e `not_useful_count` de `estado::State` uma única vez.
    pub fn adopt_legacy_feedback(&mut self, useful: u64, not_useful: u64) -> bool {
        if self.legacy_feedback_migrated || (useful == 0 && not_useful == 0) {
            return false;
        }
        self.legacy_useful_count = self.legacy_useful_count.saturating_add(useful);
        self.legacy_not_useful_count = self.legacy_not_useful_count.saturating_add(not_useful);
        self.legacy_feedback_migrated = true;
        true
    }

    /// Migra regras legadas `estado::SuppressionRule` de `proativo.json` para `PolicyState`.
    pub fn adopt_legacy_suppression_rules(
        &mut self,
        legacy: &[estado::SuppressionRule],
        now_ms: i64,
    ) -> bool {
        let mut changed = false;
        for rule in legacy {
            let at_ms = if rule.at_ms > 0 { rule.at_ms } else { now_ms };
            match rule.kind {
                estado::RuleKind::MuteChat => {
                    if !rule.chat_id.is_empty() && self.mute_chat(&rule.chat_id, at_ms) {
                        changed = true;
                    }
                }
                estado::RuleKind::MuteSuggestionAgenda => {
                    if self.mute_suggestion("agenda", at_ms) {
                        changed = true;
                    }
                }
                estado::RuleKind::MuteSuggestionRotina => {
                    if self.mute_suggestion("rotina", at_ms) {
                        changed = true;
                    }
                }
            }
        }
        changed
    }

    /// Migra entradas ativas de `settings.falaCaladas` para `PolicyState`.
    pub fn adopt_legacy_caladas(&mut self, caladas: &BTreeMap<String, i64>, now_ms: i64) -> bool {
        let mut changed = false;
        for (key, &until_ms) in caladas {
            if until_ms <= now_ms {
                continue;
            }
            if let Some(inst_id) = key.strip_prefix("instrucao:") {
                let Some(tg) = opaque_target(Some(inst_id)) else {
                    continue;
                };
                let id = format!("mute:instrucao:{tg}");
                let rule = Rule {
                    id,
                    kind: RuleKind::Mute,
                    alert_type: Some(AlertType::Instrucao),
                    target_hash: Some(tg),
                    created_at_ms: now_ms,
                    until_ms: Some(until_ms),
                    level: None,
                };
                if self.rules.iter().all(|r| r != &rule) {
                    self.upsert_rule(rule);
                    changed = true;
                }
            } else if let Some(alert_type) = AlertType::from_key(key) {
                let id = format!("mute:{}", alert_type.key());
                let rule = Rule {
                    id,
                    kind: RuleKind::Mute,
                    alert_type: Some(alert_type),
                    target_hash: None,
                    created_at_ms: now_ms,
                    until_ms: Some(until_ms),
                    level: None,
                };
                if self.rules.iter().all(|r| r != &rule) {
                    self.upsert_rule(rule);
                    changed = true;
                }
            }
        }
        changed
    }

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

    pub fn delete_rule(&mut self, id: &str, now_ms: i64) -> bool {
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
        self.rules.len() != before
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
        let block = self.block_kind(alert_type, target_hash, now_ms);
        let allowed = block == BlockKind::None;
        let muted = block == BlockKind::Suppressed;
        DeliveryDecision {
            allowed,
            resume_notice,
            muted,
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

pub fn record_outcome_only_now(alert_type: AlertType, target_hash: Option<&str>, outcome: Outcome) {
    let now = SystemClock.now_ms();
    let mut state = lock();
    state.record_outcome_only(alert_type, target_hash, outcome, now);
    persist(&state);
}

pub fn record_snooze_now(alert_type: AlertType, target_hash: Option<&str>, duration_ms: i64) {
    let now = SystemClock.now_ms();
    let mut state = lock();
    state.record_snooze(alert_type, target_hash, duration_ms, now);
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

pub fn is_auto_paused_now() -> bool {
    let now = SystemClock.now_ms();
    let state = lock();
    state.is_auto_paused(now)
}

/// Preferências inferidas por categoria de alerta no estado global da política (zero PII).
pub fn inferred_alert_preferences_now(now_ms: i64) -> Vec<(AlertType, bool)> {
    let state = lock();
    state.inferred_alert_preferences(now_ms)
}

pub fn active_rules_now() -> Vec<RuleView> {
    let now = SystemClock.now_ms();
    let mut state = lock();
    let before = state.clone();
    let list = state.active_rules(now, ZONE);
    if before != *state {
        persist(&state);
    }
    list
}

pub fn outcome_summary_7d_now() -> OutcomeSummary7d {
    let now = SystemClock.now_ms();
    let state = lock();
    state.outcome_summary_7d(now, ZONE)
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
    fn postponing_three_times_schedules_snooze_and_never_triggers_backoff_or_auto_pause() {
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

        // `Adiou` conta como interação ativa: 5 dias com `Mostrou` intercalados com `Adiou` não disparam AutoPause.
        let mut ap = PolicyState::default();
        let ap_clock = FakeClock::at(2026, 12, 1, 9, 0);
        for day in 0..6 {
            ap.record(AlertType::BomDia, None, Outcome::Mostrou, ap_clock.now_ms());
            if day == 3 {
                ap.record(
                    AlertType::BomDia,
                    None,
                    Outcome::Adiou,
                    ap_clock.now_ms() + 1_000,
                );
            }
            assert!(!ap.evaluate_auto_pause(ap_clock.now_ms() + 2_000, TZ));
            ap_clock.advance_min(24 * 60);
        }
        assert!(!ap.is_auto_paused(ap_clock.now_ms()));
    }

    #[test]
    fn utility_score_combines_outcomes_and_migrated_feedback_deterministically() {
        let clock = FakeClock::at(2026, 12, 10, 9, 0);
        let mut s = PolicyState::default();

        // Sem histórico: pontuação neutra e sem preferência inferida.
        let now = clock.now_ms();
        assert_eq!(s.utility_score(AlertType::Waiting, Some("chat-a"), now), 0);
        assert_eq!(
            s.inferred_preference(AlertType::Waiting, Some("chat-a"), now),
            None
        );

        // Cliques sobem utilidade; alvo específico pesa 2x.
        s.record(AlertType::Waiting, Some("chat-a"), Outcome::Clicou, now);
        s.record(AlertType::Promise, None, Outcome::Dispensou, now);
        assert!(
            s.utility_score(AlertType::Waiting, Some("chat-a"), now)
                > s.utility_score(AlertType::Waiting, Some("chat-b"), now)
        );
        assert!(
            s.utility_score(AlertType::Waiting, Some("chat-a"), now)
                > s.utility_score(AlertType::Promise, None, now)
        );
        assert_eq!(
            s.inferred_preference(AlertType::Waiting, Some("chat-a"), now),
            Some(true)
        );
        assert_eq!(
            s.inferred_preference(AlertType::Promise, None, now),
            Some(false)
        );

        // Contagens legadas migradas de estado.rs entram no cálculo uma única vez.
        let before = s.utility_score(AlertType::Suggestion, None, now);
        assert!(s.adopt_legacy_feedback(5, 1));
        assert!(!s.adopt_legacy_feedback(5, 1), "migração é idempotente");
        let after = s.utility_score(AlertType::Suggestion, None, now);
        assert_eq!(after - before, 8);
    }

    #[test]
    fn legacy_suppression_rules_and_fala_caladas_migrate_and_delete_cleanly() {
        let clock = FakeClock::at(2026, 12, 10, 10, 0);
        let now = clock.now_ms();
        let mut s = PolicyState::default();
        let chat_id = "0123456789abcdef";

        let legacy_rules = vec![
            estado::SuppressionRule {
                id: "rl-chat".into(),
                kind: estado::RuleKind::MuteChat,
                chat_id: chat_id.into(),
                at_ms: now - 1_000,
            },
            estado::SuppressionRule {
                id: "rl-agenda".into(),
                kind: estado::RuleKind::MuteSuggestionAgenda,
                chat_id: String::new(),
                at_ms: now - 1_000,
            },
            estado::SuppressionRule {
                id: "rl-rotina".into(),
                kind: estado::RuleKind::MuteSuggestionRotina,
                chat_id: String::new(),
                at_ms: now - 1_000,
            },
        ];
        assert!(s.adopt_legacy_suppression_rules(&legacy_rules, now));
        assert!(!s.adopt_legacy_suppression_rules(&legacy_rules, now));
        assert!(s.is_chat_muted(chat_id, now));
        assert!(s.is_suggestion_muted("agenda", now));
        assert!(s.is_suggestion_muted("rotina", now));
        assert!(s.is_blocked(AlertType::Waiting, Some(chat_id), now));
        assert!(s.is_blocked(AlertType::Promise, Some(chat_id), now));

        let mut caladas = BTreeMap::new();
        caladas.insert("bomDia".to_string(), now + DAY_MS);
        caladas.insert("instrucao:inst-1".to_string(), now + DAY_MS);
        caladas.insert("fecharDia".to_string(), now - 1); // expirada: ignorada
        assert!(s.adopt_legacy_caladas(&caladas, now));
        assert!(s.is_blocked(AlertType::BomDia, None, now));
        assert!(s.is_blocked(AlertType::Instrucao, Some("inst-1"), now));
        assert!(!s.is_blocked(AlertType::FecharDia, None, now));

        // Todas as regras aparecem em active_rules e podem ser apagadas por id.
        let rules = s.active_rules(now, TZ);
        assert_eq!(rules.len(), 5);
        for rule in rules {
            assert!(s.delete_rule(&rule.id, now));
        }
        assert!(s.active_rules(now, TZ).is_empty());
        assert!(!s.is_chat_muted(chat_id, now));
        assert!(!s.is_suggestion_muted("agenda", now));
        assert!(!s.is_blocked(AlertType::BomDia, None, now));
    }

    #[test]
    fn mail_alert_type_round_trips_key_label_and_policy_backoff() {
        let clock = FakeClock::at(2026, 12, 11, 9, 0);
        let now = clock.now_ms();
        assert_eq!(AlertType::Mail.key(), "mail");
        assert_eq!(AlertType::from_key("mail"), Some(AlertType::Mail));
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
        let rules = s.active_rules(now, TZ);
        assert_eq!(rules.len(), 1);
        assert!(rules[0].description.contains("E-mails"));
    }

    #[test]
    fn high_volume_pulou_never_evicts_engagement_or_breaks_five_day_auto_pause() {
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
            assert!(!s.evaluate_auto_pause(clock.now_ms(), TZ));
            clock.advance_min(24 * 60);
        }

        // Engagement ring has ONLY the 4 Mostrou entries; none were evicted by the 1,000 skips.
        assert_eq!(s.entries.len(), 4);
        assert!(s.entries.iter().all(|e| e.outcome == Outcome::Mostrou));
        assert_eq!(s.skip_counts.get(&AlertType::Vigia).copied(), Some(1_000));

        // 5th active day with Mostrou still triggers auto-pause accurately.
        s.record(AlertType::Mail, None, Outcome::Mostrou, clock.now_ms());
        assert!(s.evaluate_auto_pause(clock.now_ms(), TZ));
        assert!(s.is_auto_paused(clock.now_ms()));

        // Clicking once clears auto-pause and is never evicted by another 1,000 skips.
        s.record(AlertType::Mail, None, Outcome::Clicou, clock.now_ms());
        assert!(!s.is_auto_paused(clock.now_ms()));
        for _ in 0..1_000 {
            s.record(AlertType::Instrucao, None, Outcome::Pulou, clock.now_ms());
        }
        assert_eq!(s.entries.len(), 6);
        assert!(s.entries.iter().any(|e| e.outcome == Outcome::Clicou));
        assert_eq!(
            s.skip_counts.get(&AlertType::Instrucao).copied(),
            Some(1_000)
        );
    }

    #[test]
    fn daily_rollups_aggregate_all_six_outcomes_over_7d_prune_14d_and_contain_no_free_text() {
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

        // 7-day summary aggregates Dec 10 .. Dec 16 inclusive (7 days).
        let summary = s.outcome_summary_7d(clock.now_ms(), TZ);
        assert_eq!(summary.from_day, "2026-12-10");
        assert_eq!(summary.to_day, "2026-12-16");
        assert_eq!(summary.totals.mostrou, 7);
        assert_eq!(summary.totals.clicou, 7);
        assert_eq!(summary.totals.dispensou, 7);
        assert_eq!(summary.totals.adiou, 7);
        assert_eq!(summary.totals.pulou, 7);
        assert_eq!(summary.totals.calou, 7);
        assert_eq!(summary.by_type.get(&AlertType::Mail).unwrap().mostrou, 7);
        assert_eq!(summary.by_type.get(&AlertType::Mail).unwrap().clicou, 7);
        assert_eq!(
            summary.by_type.get(&AlertType::Promise).unwrap().dispensou,
            7
        );
        assert_eq!(summary.by_type.get(&AlertType::Vigia).unwrap().adiou, 7);
        assert_eq!(summary.by_type.get(&AlertType::Vigia).unwrap().pulou, 7);
        assert_eq!(summary.by_type.get(&AlertType::Resumo).unwrap().calou, 7);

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
    fn utility_score_scopes_to_7d_window_and_excludes_expired_entries() {
        let clock = FakeClock::at(2026, 12, 1, 9, 0);
        let mut s = PolicyState::default();

        // Day 1: positive click on Waiting.
        s.record(
            AlertType::Waiting,
            Some("chat-a"),
            Outcome::Clicou,
            clock.now_ms(),
        );
        assert_eq!(
            s.utility_score(AlertType::Waiting, Some("chat-a"), clock.now_ms()),
            60
        );
        assert_eq!(
            s.inferred_preference(AlertType::Waiting, Some("chat-a"), clock.now_ms()),
            Some(true)
        );

        // Day 7 (6d 23h later): still within 7-day window.
        clock.advance_min(7 * 24 * 60 - 60);
        assert_eq!(
            s.utility_score(AlertType::Waiting, Some("chat-a"), clock.now_ms()),
            60
        );

        // 2 hours later (7d 1h after Day 1): expired and excluded from utility_score and inferred_preference.
        clock.advance_min(120);
        assert_eq!(
            s.utility_score(AlertType::Waiting, Some("chat-a"), clock.now_ms()),
            0
        );
        assert_eq!(
            s.inferred_preference(AlertType::Waiting, Some("chat-a"), clock.now_ms()),
            None
        );

        // A fresh dismissal now drives the 7-day score alone.
        s.record(
            AlertType::Waiting,
            Some("chat-a"),
            Outcome::Dispensou,
            clock.now_ms(),
        );
        assert_eq!(
            s.utility_score(AlertType::Waiting, Some("chat-a"), clock.now_ms()),
            -40
        );
        assert_eq!(
            s.inferred_preference(AlertType::Waiting, Some("chat-a"), clock.now_ms()),
            Some(false)
        );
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
    fn check_delivery_respeita_snooze_e_mute_por_instrucao() {
        let mut s = PolicyState::default();
        let now = 1_800_000_000_000_i64;
        s.record_snooze(AlertType::Instrucao, Some("inst-1"), 3_600_000, now);

        let d1 = s.check_delivery(AlertType::Instrucao, Some("inst-1"), now + 1_000, ZONE);
        assert!(!d1.allowed);
        let d2 = s.check_delivery(AlertType::Instrucao, Some("inst-2"), now + 1_000, ZONE);
        assert!(d2.allowed);
        let d1_after =
            s.check_delivery(AlertType::Instrucao, Some("inst-1"), now + 3_600_001, ZONE);
        assert!(d1_after.allowed);

        s.record(
            AlertType::Instrucao,
            Some("inst-1"),
            Outcome::Calou,
            now + 4_000_000,
        );
        assert!(
            !s.check_delivery(AlertType::Instrucao, Some("inst-1"), now + 4_001_000, ZONE)
                .allowed
        );
        assert!(
            s.check_delivery(AlertType::Instrucao, Some("inst-2"), now + 4_001_000, ZONE)
                .allowed
        );
    }

    #[test]
    fn record_outcome_only_and_scoped_calou_do_not_trigger_category_wide_mute() {
        let mut s = PolicyState::default();
        let now = 1_700_000_000_000i64;
        // Scoped calou on int-1 must mute int-1 (muted=true) without blocking int-2 or category-level.
        s.record(AlertType::Integracao, Some("int-1"), Outcome::Calou, now);
        let d1 = s.check_delivery(AlertType::Integracao, Some("int-1"), now + 1_000, ZONE);
        assert!(!d1.allowed);
        assert!(d1.muted);
        let d2 = s.check_delivery(AlertType::Integracao, Some("int-2"), now + 1_000, ZONE);
        assert!(d2.allowed);
        assert!(!d2.muted);

        // record_outcome_only never sets a category-wide mute.
        s.record_outcome_only(AlertType::Instrucao, None, Outcome::Calou, now + 2_000);
        let d3 = s.check_delivery(AlertType::Instrucao, Some("inst-x"), now + 3_000, ZONE);
        assert!(d3.allowed);
        assert!(!d3.muted);
    }

    #[test]
    fn split_outcomes_deserialize_legacy_policy_state_and_calibrate_utility_scores() {
        // Legacy JSON with only the 6 original OutcomeCounts fields and legacy `clicou`.
        let legacy_json = r#"{
            "entries": [
                {"alertType": "mail", "atMs": 1700000000000, "outcome": "clicou"}
            ],
            "dailyRollups": {
                "2026-12-10": {
                    "mail": {"mostrou": 4, "clicou": 2, "dispensou": 1, "adiou": 0, "pulou": 1, "calou": 0}
                }
            }
        }"#;
        let loaded: PolicyState =
            serde_json::from_str(legacy_json).expect("legacy PolicyState must deserialize");
        assert_eq!(loaded.entries.len(), 1);
        assert_eq!(loaded.entries[0].outcome, Outcome::Clicou);
        let mail_counts = loaded
            .daily_rollups
            .get("2026-12-10")
            .and_then(|m| m.get(&AlertType::Mail))
            .expect("legacy mail rollup present");
        assert_eq!(mail_counts.clicou, 2);
        assert_eq!(mail_counts.executou, 0);
        assert_eq!(mail_counts.abriu, 0);
        assert_eq!(mail_counts.repreparou, 0);
        assert_eq!(mail_counts.falhou, 0);

        // Utility scoring: Executou (+30) > Abriu (+10), while Repreparou (-5) and Falhou (-15)
        // never inflate positive preference scores.
        let now = 1_700_000_000_000i64;
        let mut s = PolicyState::default();
        s.record(AlertType::Mail, None, Outcome::Executou, now);
        assert_eq!(s.utility_score(AlertType::Mail, None, now), 30);
        assert_eq!(
            s.inferred_preference(AlertType::Mail, None, now),
            Some(true)
        );

        s.record(AlertType::Mail, None, Outcome::Repreparou, now + 1_000);
        assert_eq!(s.utility_score(AlertType::Mail, None, now + 1_000), 25);

        s.record(AlertType::Mail, None, Outcome::Falhou, now + 2_000);
        assert_eq!(s.utility_score(AlertType::Mail, None, now + 2_000), 10);

        let mut passive = PolicyState::default();
        passive.record(AlertType::BomDia, None, Outcome::Abriu, now);
        assert_eq!(passive.utility_score(AlertType::BomDia, None, now), 10);
        assert_eq!(
            passive.inferred_preference(AlertType::BomDia, None, now),
            None
        );

        let mut failures = PolicyState::default();
        failures.record(AlertType::Rotina, None, Outcome::Falhou, now);
        failures.record(AlertType::Rotina, None, Outcome::Falhou, now + 1_000);
        assert_eq!(
            failures.utility_score(AlertType::Rotina, None, now + 1_000),
            -30
        );
        assert_eq!(
            failures.inferred_preference(AlertType::Rotina, None, now + 1_000),
            Some(false)
        );
    }

    #[test]
    fn rotina_alert_type_and_zero_pii_json_csv_export() {
        assert_eq!(AlertType::from_key("rotina"), Some(AlertType::Rotina));
        assert_eq!(AlertType::Rotina.key(), "rotina");
        assert!(AlertType::ALL.contains(&AlertType::Rotina));

        let clock = FakeClock::at(2026, 12, 16, 10, 0);
        let now = clock.now_ms();
        let mut s = PolicyState::default();
        s.record_outcome_only(
            AlertType::Rotina,
            Some("rotina-secreta-nome"),
            Outcome::Executou,
            now,
        );
        s.record_outcome_only(
            AlertType::Rotina,
            Some("rotina-secreta-nome"),
            Outcome::Falhou,
            now,
        );
        s.record(
            AlertType::Mail,
            Some("Assunto privado"),
            Outcome::Repreparou,
            now,
        );
        s.record(AlertType::BomDia, None, Outcome::Abriu, now);

        let summary = s.outcome_summary_7d(now, TZ);
        assert_eq!(summary.totals.executou, 1);
        assert_eq!(summary.totals.falhou, 1);
        assert_eq!(summary.totals.repreparou, 1);
        assert_eq!(summary.totals.abriu, 1);
        let rotina = summary
            .by_type
            .get(&AlertType::Rotina)
            .expect("rotina rollup");
        assert_eq!(rotina.executou, 1);
        assert_eq!(rotina.falhou, 1);

        let json_export =
            export_outcome_summary_7d(&summary, OutcomeExportFormat::Json).expect("json export");
        assert!(json_export.filename.ends_with(".json"));
        let parsed: serde_json::Value =
            serde_json::from_str(&json_export.content).expect("valid json");
        assert_eq!(parsed["totals"]["executou"], 1);
        assert_eq!(parsed["byType"]["rotina"]["falhou"], 1);
        assert!(!json_export.content.contains("rotina-secreta-nome"));
        assert!(!json_export.content.contains("Assunto privado"));

        let csv_export =
            export_outcome_summary_7d(&summary, OutcomeExportFormat::Csv).expect("csv export");
        assert!(csv_export.filename.ends_with(".csv"));
        let lines: Vec<&str> = csv_export.content.lines().collect();
        assert_eq!(
            lines[0],
            "from_day,to_day,alert_type,mostrou,clicou,executou,abriu,repreparou,falhou,dispensou,adiou,pulou,calou"
        );
        assert!(lines
            .iter()
            .any(|l| l.contains(",rotina,0,0,1,0,0,1,0,0,0,0")));
        assert!(lines.last().unwrap().contains(",total,0,0,1,1,1,1,0,0,0,0"));
        assert!(!csv_export.content.contains("rotina-secreta-nome"));
        assert!(!csv_export.content.contains("Assunto privado"));
    }
}
