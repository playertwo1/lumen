//! Envelope unificado de ações preparadas e fila "Esperando você" (L-DU3, L-DU10, L-DU11).
//!
//! Reaproveita:
//! - a máquina de estados (`CardState`, `can_transition`) e o token de uso único em tempo constante
//!   (`random_hex`, `tokens_match`) de `action_cards.rs`;
//! - a disciplina de proposta com datas ambíguas em branco (`date`, `date_note`) de `agenda/proposta.rs`.
//!
//! Regras de segurança e privacidade:
//! - Nada é enviado sozinho: e-mail abre rascunho local no MailCraft/Outlook; WhatsApp passa pelo
//!   Approval Gate local (`whatsapp/aprovar.rs`); tarefa só grava depois de confirmação explícita.
//! - Zero timers em segundo plano: 0 % de CPU com a ilha escondida.
//! - Conteúdo externo é dado (`sanitize_external_text`); nenhum corpo de e-mail, mensagem ou
//!   rascunho vai para log ou disco em texto puro.

use std::collections::{HashMap, HashSet};
use std::fmt;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex, MutexGuard, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

use crate::action_cards::{can_transition, random_hex, tokens_match, CardState};
use crate::mochi::sanitize::{sanitize_draft_text, sanitize_external_text};
use crate::proativo::estado::hash_id;
use crate::proativo::politica::{self, AlertType, Outcome};

/// Prazo padrão de validade de um rascunho preparado: 24 horas (J2.5).
pub const DRAFT_TTL_MS: i64 = 24 * 60 * 60 * 1_000;
/// Janela limitada em que recibos `CardState::Expired` continuam visíveis para o dono repreparar ou dispensar.
pub const EXPIRED_RECEIPT_WINDOW_MS: i64 = 7 * 24 * 60 * 60 * 1_000;
/// Janela de retenção em disco das chaves opacas executadas/dispensadas (30 dias).
pub const DECISION_KEY_TTL_MS: i64 = 30 * 24 * 60 * 60 * 1_000;
const STATE_FILE_NAME: &str = "prepared-actions-state.json";
const MAX_PERSISTED_KEYS: usize = 500;
const MAX_TITLE_CHARS: usize = 140;
const MAX_CONTEXT_CHARS: usize = 240;
const MAX_DRAFT_CHARS: usize = 1_500;
const MAX_ITEMS_KEPT: usize = 120;

/// De qual superfície proativa a ação preparada veio.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ActionSource {
    Email,
    Promise,
    Watcher,
    PreMeeting,
    PostMeeting,
    ScheduledCheck,
    DailyBriefing,
    Memory,
    Integration,
}

/// Tipo seguro (allowlist) da próxima ação preparada. Nenhuma ação executa envio automático.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PreparedActionKind {
    /// Abre rascunho de resposta no MailCraft ou Outlook clássico (nunca envia).
    OpenMailDraft,
    /// Abre formulário pré-preenchido de tarefa; só grava depois de confirmação explícita.
    CreateTaskProposal,
    /// Prepara rascunho do WhatsApp no quadro para aprovação no Approval Gate local.
    WhatsAppApprovalDraft,
    /// Prepara rascunho de cobrança ("Cobrar", L-DU10) para revisão e aprovação.
    FollowUpDraft,
    /// Ação local determinística de inspeção (ex.: abrir falha de CI ou conversa ligada).
    InspectTarget,
    /// Passo de rotina desacompanhada que exige confirmação explícita do dono antes de executar.
    RoutineStep,
    /// Recuperação opcional de rotina agendada (horário perdido ou falha transitória).
    RoutineRecovery,
    /// Preferência inferida recorrente aguardando confirmação explícita do dono no Hub.
    ConfirmMemory,
    /// Limpeza proativa de newsletters não lidas recorrentes (confirmação explícita, desfazível).
    NewsletterCleanup,
    /// Proposta de compromisso detectada em conversa ou e-mail; confirma via `agenda/criar.rs`.
    AgendaProposal,
}

/// Estado da geração de rascunho em relação à cota de 10 % (`LOW_QUOTA_PCT`) e ao TTL de 24 h.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DraftQuotaState {
    Ready,
    NoQuota,
    Expired,
    Deterministic,
}

/// Proposta de tarefa pré-preenchida. Datas ambíguas ficam `None` com `date_note` (regra de `agenda/proposta.rs`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskDraftPayload {
    pub title: String,
    /// `aaaa-mm-dd` apenas quando clara; `None` quando ambígua ou ausente.
    pub due_date: Option<String>,
    /// Motivo curto quando a data ficou em branco para o dono preencher.
    pub date_note: Option<String>,
    /// ID da nota de origem no Anotador (quando a proposta veio de `Note.todos`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note_id: Option<String>,
    /// ID do item em `Note.todos` para gravar `task_id` de volta após confirmação.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub todo_id: Option<String>,
}

/// Metadados higienizados de um passo de rotina aguardando confirmação (sem argumentos crus).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutineStepView {
    pub routine_name: String,
    pub step_number: usize,
    pub tool_id: String,
    pub risk: crate::mochi::registry::RiskLevel,
    pub summary: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub resumos: Vec<String>,
    pub remaining_count: usize,
    /// Ids das ferramentas dos passos seguintes; a tela mostra o nome amigável.
    pub remaining_tools: Vec<String>,
}

/// Metadados de uma preferência inferida aguardando confirmação explícita no Hub.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryProposalView {
    /// Id opaco da memória (`mem-…`), enviado para `proativo_memoria_{confirmar,corrigir,esquecer}`.
    pub memory_id: String,
    pub subject: String,
    pub value: String,
    pub category: String,
    pub distinct_days: u32,
}

/// Motivo de um cartão de recuperação de rotina em "Esperando você".
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RoutineRecoveryReason {
    Missed,
    TransientFailure,
}

/// Metadados higienizados de recuperação opcional de rotina em "Esperando você".
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutineRecoveryView {
    pub routine_id: String,
    pub routine_name: String,
    pub reason: RoutineRecoveryReason,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error_category: Option<String>,
}

/// Metadados higienizados de limpeza proativa de newsletters em "Esperando você".
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NewsletterCleanupView {
    pub sender_count: usize,
    pub capability_summary: String,
    pub top_senders: Vec<String>,
}

/// Metadados higienizados de uma proposta de compromisso em "Esperando você".
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgendaProposalView {
    pub proposal_id: String,
    pub title: String,
    pub date: Option<String>,
    pub time: Option<String>,
    pub duration_min: i64,
    pub complete: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub date_note: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub time_note: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub zone_label: Option<String>,
}

/// Recibo devolvido depois que o dono confirma, dispensa ou quando o rascunho expira.
/// Nunca contém texto de mensagem ou rascunho.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreparedReceipt {
    pub outcome: CardState,
    pub message: String,
    pub at_ms: i64,
    /// Referência opaca opcional (ex.: id de cartão no quadro ou página de destino).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_ref: Option<String>,
}

/// O payload congelado no momento em que a ação é preparada. Nunca muda após a criação.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum PreparedPayload {
    OpenMailDraft {
        mail_card_id: String,
        sender: String,
        subject: String,
        draft: Option<String>,
    },
    CreateTaskProposal {
        task: TaskDraftPayload,
    },
    WhatsAppApprovalDraft {
        chat_id: String,
        contact: String,
        draft: String,
        promise_id: Option<String>,
    },
    FollowUpDraft {
        chat_id: Option<String>,
        mail_card_id: Option<String>,
        contact: String,
        draft: String,
    },
    InspectTarget {
        target: String,
        route: String,
    },
    RoutineStep {
        routine_id: String,
        routine_name: String,
        approved_fingerprint: String,
        step_index: usize,
        escopo_gatilho: String,
        tool_id: String,
        arguments: serde_json::Value,
        risk: crate::mochi::registry::RiskLevel,
        summary: String,
        resumos: Vec<String>,
        remaining_steps: Vec<String>,
    },
    RoutineRecovery {
        routine_id: String,
        routine_name: String,
        approved_fingerprint: String,
        reason: RoutineRecoveryReason,
        label: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        error_category: Option<String>,
    },
    ConfirmMemory {
        memory_id: String,
        subject: String,
        value: String,
        category: String,
        distinct_days: u32,
    },
    NewsletterCleanup {
        addresses: Vec<String>,
        sender_count: usize,
        capability_summary: String,
        top_senders: Vec<String>,
    },
    AgendaProposal {
        proposal_id: String,
        proposal_token: String,
        title: String,
        date: Option<String>,
        time: Option<String>,
        duration_min: i64,
        zone: Option<String>,
        zone_label: Option<String>,
        date_note: Option<String>,
        time_note: Option<String>,
        complete: bool,
    },
}

/// Especificação usada pelas superfícies proativas para registrar uma ação na fila.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PreparedActionSpec {
    pub idempotency_key: String,
    pub source: ActionSource,
    pub kind: PreparedActionKind,
    pub title: String,
    pub context: String,
    pub action_label: String,
    pub quota_state: DraftQuotaState,
    /// `Some(ms)` para rascunhos com validade (24 h); `None` para ações locais determinísticas sem expiração.
    pub ttl_ms: Option<i64>,
    pub payload: PreparedPayload,
    /// Alvo explícito da política adaptativa (ex.: id do vigia); quando presente, é normalizado via `opaque_target`.
    pub policy_target: Option<String>,
}

/// Visão serializada enviada ao Hub e à ilha grande.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreparedActionView {
    pub id: String,
    pub source: ActionSource,
    pub kind: PreparedActionKind,
    pub title: String,
    pub context: String,
    pub action_label: String,
    pub state: CardState,
    pub quota_state: DraftQuotaState,
    pub created_at_ms: i64,
    pub expires_at_ms: Option<i64>,
    /// Token de uso único presente apenas enquanto `state == CardState::Awaiting`.
    pub decision_token: Option<String>,
    /// Prévia segura do rascunho ou proposta para o dono revisar antes do clique.
    pub draft_preview: Option<String>,
    /// Rascunho inteiro que o editor inline abre (o que será entregue). `None` quando não cabe no
    /// limite de edição: o cartão então não oferece editar, para não cortar o texto.
    pub draft_full: Option<String>,
    /// Tarefa pré-preenchida (quando `kind == CreateTaskProposal`).
    pub task_draft: Option<TaskDraftPayload>,
    /// Detalhes higienizados do passo de rotina (quando `kind == RoutineStep`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub routine_step: Option<RoutineStepView>,
    /// Detalhes higienizados da recuperação de rotina (quando `kind == RoutineRecovery`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub routine_recovery: Option<RoutineRecoveryView>,
    /// Detalhes da preferência inferida aguardando confirmação (quando `kind == ConfirmMemory`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub memory_proposal: Option<MemoryProposalView>,
    /// Detalhes higienizados de limpeza de newsletters (quando `kind == NewsletterCleanup`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub newsletter_cleanup: Option<NewsletterCleanupView>,
    /// Detalhes higienizados da proposta de compromisso (quando `kind == AgendaProposal`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agenda_proposal: Option<AgendaProposalView>,
    /// Chave opaca do aviso proativo de origem (para deduplicar cartões no Hub Avisos).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_notice_id: Option<String>,
    /// Indica se o cartão suporta repreparo de rascunho de e-mail quando expirado.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub can_reprepare_mail_draft: bool,
    /// Recibo após confirmação, dispensa ou expiração.
    pub receipt: Option<PreparedReceipt>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PreparedActionError {
    NotFound,
    TokenMismatch,
    AlreadyDecided,
    Expired,
    AlreadyExecuted,
    Blocked,
    TaskConfirmationRequired,
    Internal,
}

impl fmt::Display for PreparedActionError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::NotFound => "Ação preparada não encontrada.",
            Self::TokenMismatch => {
                "O token não pertence a esta ação (ou já foi usado). Nada foi feito."
            }
            Self::AlreadyDecided => "Esta ação já foi decidida. Nada foi feito de novo.",
            Self::Expired => {
                "Este rascunho expirou após 24 horas. Prepare um novo antes de continuar."
            }
            Self::AlreadyExecuted => "Esta ação já foi executada nesta sessão.",
            Self::Blocked => "Esta ação está silenciada pela política local no momento.",
            Self::TaskConfirmationRequired => {
                "Esta tarefa ainda precisa da sua confirmação. Nada foi gravado."
            }
            Self::Internal => "Erro interno ao preparar a ação.",
        })
    }
}

/// Alvo opaco da política adaptativa para uma ação preparada (sem texto livre).
#[derive(Clone, Debug, PartialEq, Eq)]
struct PolicyTarget {
    alert_type: AlertType,
    target_hash: String,
}

/// Mapeia origem e tipo de ação preparada para o `AlertType` da política adaptativa.
pub fn policy_alert_type(source: ActionSource, kind: PreparedActionKind) -> AlertType {
    match (source, kind) {
        (_, PreparedActionKind::FollowUpDraft) => AlertType::FollowUp,
        (_, PreparedActionKind::AgendaProposal) => AlertType::Suggestion,
        (ActionSource::DailyBriefing, PreparedActionKind::WhatsAppApprovalDraft) => {
            AlertType::Waiting
        }
        (ActionSource::Email, _) => AlertType::Mail,
        (ActionSource::Promise, _) => AlertType::Promise,
        (ActionSource::Watcher, _) => AlertType::Vigia,
        (ActionSource::PreMeeting, _) => AlertType::Antes,
        (ActionSource::PostMeeting, _) => AlertType::FollowUp,
        (ActionSource::ScheduledCheck, _) => AlertType::Instrucao,
        (ActionSource::DailyBriefing, _) => AlertType::Resumo,
        (ActionSource::Memory, _) => AlertType::Suggestion,
        (ActionSource::Integration, _) => AlertType::Integracao,
    }
}

/// Clique do dono num aviso: abre qualquer site público no navegador dele, dentro ou fora da lista.
/// A chave geral, a rede local e os bloqueios continuam valendo.
fn url_externa_para_abrir(
    target: &str,
    cfg: &crate::web::autorizacao::Config,
) -> Result<String, String> {
    use crate::web::radar::{decidir_acesso, ClasseFonte, Decisao};
    if !cfg.ligado {
        return Err("Navegação web desligada nos Ajustes. Nada foi aberto.".to_string());
    }
    let alvo = crate::web::autorizacao::analisar_url(target)
        .map_err(|r| format!("{}. Nada foi aberto.", r.explicacao()))?;
    match decidir_acesso(
        &alvo.url,
        ClasseFonte::Publica,
        false,
        &cfg.bloqueios,
        false,
        &[],
    ) {
        Decisao::Ler { .. } => Ok(alvo.url),
        Decisao::Adiar { motivo } | Decisao::Bloquear { motivo } => {
            Err(format!("{motivo}. Nada foi aberto."))
        }
    }
}

/// Deriva um `target_hash` SHA-256 opaco para a política adaptativa (nunca texto livre).
pub fn policy_target_hash(idempotency_key: &str, payload: &PreparedPayload) -> String {
    match payload {
        PreparedPayload::WhatsAppApprovalDraft { chat_id, .. } if !chat_id.trim().is_empty() => {
            politica::opaque_target(Some(chat_id)).unwrap_or_else(|| hash_id("tg", idempotency_key))
        }
        PreparedPayload::FollowUpDraft {
            chat_id: Some(chat_id),
            ..
        } if !chat_id.trim().is_empty() => {
            politica::opaque_target(Some(chat_id)).unwrap_or_else(|| hash_id("tg", idempotency_key))
        }
        PreparedPayload::FollowUpDraft {
            mail_card_id: Some(mail_id),
            ..
        } if !mail_id.trim().is_empty() => hash_id("tg", mail_id),
        PreparedPayload::OpenMailDraft { mail_card_id, .. } if !mail_card_id.trim().is_empty() => {
            hash_id("tg", mail_card_id)
        }
        PreparedPayload::AgendaProposal { proposal_id, .. } if !proposal_id.trim().is_empty() => {
            hash_id("tg", proposal_id)
        }
        PreparedPayload::InspectTarget { target, route }
            if matches!(route.as_str(), "integration" | "integrations")
                && !target.trim().is_empty() =>
        {
            politica::opaque_target(Some(target)).unwrap_or_else(|| hash_id("tg", idempotency_key))
        }
        PreparedPayload::InspectTarget { target, route } if !target.trim().is_empty() => {
            hash_id("tg", &format!("{route}:{target}"))
        }
        _ => hash_id("tg", idempotency_key),
    }
}

fn resolve_policy_target_hash(
    policy_target: Option<&str>,
    idempotency_key: &str,
    payload: &PreparedPayload,
) -> String {
    policy_target
        .and_then(|raw| politica::opaque_target(Some(raw)))
        .unwrap_or_else(|| policy_target_hash(idempotency_key, payload))
}

/// Deriva a chave opaca do aviso proativo correspondente a partir da `idempotency_key`, para o Hub
/// Avisos deduplicar avisos passivos já projetados em "Esperando você".
fn source_notice_id_from_key(idempotency_key: &str) -> Option<String> {
    if let Some(key) = idempotency_key.strip_prefix("proativo:waiting:") {
        return (!key.is_empty()).then(|| key.to_string());
    }
    if let Some(key) = idempotency_key.strip_prefix("proativo:wa-followup:") {
        return (!key.is_empty()).then(|| key.to_string());
    }
    if let Some(proposal_id) = idempotency_key.strip_prefix("proativo:agenda:") {
        return (!proposal_id.is_empty()).then(|| format!("sug:agenda:{proposal_id}"));
    }
    if let Some(rest) = idempotency_key.strip_prefix("proativo:email-followup:") {
        if let Some((mail_id, msg_ref)) = rest.split_once(':') {
            return (!mail_id.is_empty() && !msg_ref.is_empty() && !msg_ref.contains(':'))
                .then(|| format!("cobrar:{mail_id}:{msg_ref}"));
        }
        return (!rest.is_empty()).then(|| format!("cobrar:{rest}:"));
    }
    None
}

/// Resolve a chave exata (ou prefixo terminado em `:`) do aviso proativo de origem a ser
/// descartado silenciosamente quando a execução do cartão termina com sucesso.
fn origin_notice_key_for_execute(
    source_notice_id: Option<&str>,
    payload: &PreparedPayload,
) -> Option<String> {
    let key = source_notice_id?.trim();
    if key.is_empty() {
        return None;
    }
    match payload {
        PreparedPayload::OpenMailDraft { mail_card_id, .. } if mail_card_id.starts_with("em-") => {
            let expected_prefix = format!("cobrar:{mail_card_id}:");
            key.starts_with(&expected_prefix).then(|| key.to_string())
        }
        PreparedPayload::WhatsAppApprovalDraft { chat_id, .. } => {
            let expected_prefix = format!("espera:{chat_id}:");
            key.starts_with(&expected_prefix).then(|| key.to_string())
        }
        PreparedPayload::FollowUpDraft {
            chat_id: Some(chat_id),
            ..
        } => {
            let expected_prefix = format!("cobrar:{chat_id}:");
            key.starts_with(&expected_prefix).then(|| key.to_string())
        }
        _ => None,
    }
}

/// Efeitos colaterais seguros a propagar após dispensar um cartão (sem segurar o lock da fila).
pub struct DismissEffects {
    pub view: PreparedActionView,
    /// `(routine_id, step_index, escopo_gatilho)` apenas quando não há cartão `Awaiting` mais novo
    /// (ou do mesmo instante) para a mesma rotina e passo.
    pub routine_step: Option<(String, usize, String)>,
    /// `(proposal_id, proposal_token)` apenas quando não há outro cartão `Awaiting` com o mesmo `proposal_id`.
    pub agenda_proposal: Option<(String, String)>,
    /// Chave exata (ou prefixo terminado em `:`) do aviso proativo de origem, apenas quando não há
    /// outro cartão `Awaiting` com a mesma `idempotency_key`.
    pub origin_notice_key: Option<String>,
}

fn decision_key_hash(idempotency_key: &str) -> String {
    hash_id("pa", idempotency_key)
}

/// Diz se um aviso proativo corresponde a um cartão atualmente adiado no snapshot `snoozed_hashes`.
pub(crate) fn is_notice_snoozed_in(
    notice_key: &str,
    kind: crate::proativo::dose::Kind,
    chat_id: &str,
    snoozed_hashes: &HashSet<String>,
) -> bool {
    if snoozed_hashes.is_empty() {
        return false;
    }
    let idempotency_key = match kind {
        crate::proativo::dose::Kind::Waiting if !notice_key.is_empty() => {
            format!("proativo:waiting:{notice_key}")
        }
        crate::proativo::dose::Kind::FollowUp if chat_id.starts_with("em-") => {
            // A chave do cartão é por mensagem; a antiga, por conversa, ainda pode estar adiada.
            if snoozed_hashes.contains(&decision_key_hash(&format!(
                "proativo:email-followup:{chat_id}"
            ))) {
                return true;
            }
            let Some(rest) = notice_key.strip_prefix("cobrar:") else {
                return false;
            };
            format!("proativo:email-followup:{rest}")
        }
        crate::proativo::dose::Kind::FollowUp if !notice_key.is_empty() => {
            format!("proativo:wa-followup:{notice_key}")
        }
        crate::proativo::dose::Kind::Suggestion => {
            let Some(proposal_id) = notice_key
                .strip_prefix("sug:agenda:")
                .filter(|id| !id.is_empty())
            else {
                return false;
            };
            format!("proativo:agenda:{proposal_id}")
        }
        _ => return false,
    };
    snoozed_hashes.contains(&decision_key_hash(&idempotency_key))
}

/// Compara em memória a proposta de tarefa contra o que o dono confirmou (título e prazo).
pub fn task_draft_was_edited(
    proposed: &TaskDraftPayload,
    submitted_text: &str,
    submitted_due_date: Option<&str>,
) -> bool {
    let proposed_title = proposed.title.trim();
    let final_title = submitted_text.trim();
    let proposed_due = proposed
        .due_date
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let final_due = submitted_due_date.map(str::trim).filter(|s| !s.is_empty());
    proposed_title != final_title || proposed_due != final_due
}

/// Compara em memória o rascunho preparado contra o texto confirmado pelo dono.
/// Nunca grava nem registra o conteúdo do rascunho.
pub fn draft_was_edited(original: Option<&str>, submitted: Option<&str>) -> bool {
    let Some(final_text) = submitted.map(str::trim).filter(|s| !s.is_empty()) else {
        return false;
    };
    let original_text = original.map(str::trim).unwrap_or("");
    original_text != final_text
}

/// Estado opaco persistido em disco (`prepared-actions-state.json`).
/// Guarda apenas hashes SHA-256 das chaves decididas com timestamps e contadores agregados
/// de confirmação (editado vs. como proposto). Nunca grava texto, assunto, rascunho ou contato.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PersistedState {
    pub executed_keys: HashMap<String, i64>,
    pub dismissed_keys: HashMap<String, i64>,
    pub snoozed_keys: HashMap<String, i64>,
    pub task_confirmed_edited: u64,
    pub task_confirmed_as_is: u64,
    pub draft_confirmed_edited: u64,
    pub draft_confirmed_as_is: u64,
}

fn prune_key_map(map: &mut HashMap<String, i64>, now_ms: i64) -> bool {
    let before = map.len();
    let cutoff = now_ms.saturating_sub(DECISION_KEY_TTL_MS);
    map.retain(|_, &mut ts| ts >= cutoff);
    if map.len() > MAX_PERSISTED_KEYS {
        let mut entries: Vec<(String, i64)> = map.iter().map(|(k, &v)| (k.clone(), v)).collect();
        entries.sort_by_key(|(_, ts)| *ts);
        let drop = entries.len() - MAX_PERSISTED_KEYS;
        for (k, _) in entries.into_iter().take(drop) {
            map.remove(&k);
        }
    }
    map.len() != before
}

fn prune_snoozed_map(map: &mut HashMap<String, i64>, now_ms: i64) -> bool {
    let before = map.len();
    map.retain(|_, &mut until_ms| until_ms > now_ms);
    if map.len() > MAX_PERSISTED_KEYS {
        let mut entries: Vec<(String, i64)> = map.iter().map(|(k, &v)| (k.clone(), v)).collect();
        entries.sort_by_key(|(_, ts)| *ts);
        let drop = entries.len() - MAX_PERSISTED_KEYS;
        for (k, _) in entries.into_iter().take(drop) {
            map.remove(&k);
        }
    }
    map.len() != before
}

fn state_dir() -> PathBuf {
    crate::platform::config_dir()
}

fn load_state_from(dir: &Path) -> PersistedState {
    std::fs::read(dir.join(STATE_FILE_NAME))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn save_state_to(dir: &Path, state: &PersistedState) -> bool {
    serde_json::to_vec(state)
        .map_err(|e| e.to_string())
        .and_then(|bytes| crate::tasks::store::write_atomic(&dir.join(STATE_FILE_NAME), &bytes))
        .is_ok()
}

fn state_sort_rank(state: CardState) -> u8 {
    match state {
        CardState::Awaiting => 0,
        CardState::Expired => 1,
        CardState::Confirmed => 2,
        _ => 3,
    }
}

fn is_within_expired_window(view: &PreparedActionView, now_ms: i64) -> bool {
    let expired_at = view
        .receipt
        .as_ref()
        .map(|r| r.at_ms)
        .or(view.expires_at_ms)
        .unwrap_or(view.created_at_ms);
    now_ms.saturating_sub(expired_at) < EXPIRED_RECEIPT_WINDOW_MS
}

struct Record {
    view: PreparedActionView,
    token: Option<String>,
    idempotency_key: String,
    payload: PreparedPayload,
    policy_target: Option<String>,
    shown_recorded: bool,
    blocked_skip_recorded: bool,
}

impl Record {
    fn set_state(&mut self, to: CardState) {
        debug_assert!(
            can_transition(self.view.state, to),
            "transição ilegal em prepared_actions: {:?} -> {:?}",
            self.view.state,
            to
        );
        self.view.state = to;
    }

    fn close(&mut self, to: CardState, message: String, target_ref: Option<String>, now_ms: i64) {
        self.set_state(to);
        self.token = None;
        self.view.decision_token = None;
        self.view.draft_full = None;
        if to == CardState::Expired {
            self.view.quota_state = DraftQuotaState::Expired;
            self.view.draft_preview = None;
        } else {
            self.view.expires_at_ms = None;
        }
        self.view.receipt = Some(PreparedReceipt {
            outcome: to,
            message,
            at_ms: now_ms,
            target_ref,
        });
    }
    fn policy_target(&self) -> PolicyTarget {
        PolicyTarget {
            alert_type: policy_alert_type(self.view.source, self.view.kind),
            target_hash: resolve_policy_target_hash(
                self.policy_target.as_deref(),
                &self.idempotency_key,
                &self.payload,
            ),
        }
    }
}

#[derive(Default)]
struct Inner {
    items: HashMap<String, Record>,
    order: Vec<String>,
    persisted: PersistedState,
}

impl Inner {
    fn prune_decisions(&mut self, now_ms: i64) -> bool {
        let a = prune_key_map(&mut self.persisted.executed_keys, now_ms);
        let b = prune_key_map(&mut self.persisted.dismissed_keys, now_ms);
        let c = prune_snoozed_map(&mut self.persisted.snoozed_keys, now_ms);
        a || b || c
    }
}

enum PolicyBackend {
    Global,
    #[cfg(test)]
    Local(std::sync::Arc<Mutex<politica::PolicyState>>),
}

impl PolicyBackend {
    fn is_blocked(&self, alert_type: AlertType, target_hash: &str, now_ms: i64) -> bool {
        match self {
            Self::Global => {
                politica::with_policy(|p| p.is_blocked(alert_type, Some(target_hash), now_ms))
            }
            #[cfg(test)]
            Self::Local(state) => {
                let guard = state.lock().unwrap_or_else(PoisonError::into_inner);
                guard.is_blocked(alert_type, Some(target_hash), now_ms)
            }
        }
    }

    fn record(&self, target: &PolicyTarget, outcome: Outcome, now_ms: i64) {
        match self {
            Self::Global => {
                let _ = now_ms;
                politica::record_now(target.alert_type, Some(&target.target_hash), outcome);
            }
            #[cfg(test)]
            Self::Local(state) => {
                let mut guard = state.lock().unwrap_or_else(PoisonError::into_inner);
                guard.record(
                    target.alert_type,
                    Some(&target.target_hash),
                    outcome,
                    now_ms,
                );
            }
        }
    }

    fn record_snooze(&self, target: &PolicyTarget, duration_ms: i64, now_ms: i64) {
        match self {
            Self::Global => {
                let _ = now_ms;
                politica::record_snooze_now(
                    target.alert_type,
                    Some(&target.target_hash),
                    duration_ms,
                );
            }
            #[cfg(test)]
            Self::Local(state) => {
                let mut guard = state.lock().unwrap_or_else(PoisonError::into_inner);
                guard.record_snooze(
                    target.alert_type,
                    Some(&target.target_hash),
                    duration_ms,
                    now_ms,
                );
            }
        }
    }
}

/// Armazém das ações preparadas (sem timer, sem gravação de rascunho em disco; apenas chaves
/// decididas em SHA-256 e contadores agregados opacos são persistidos).
pub struct PreparedActionStore {
    inner: Mutex<Inner>,
    state_dir: Option<PathBuf>,
    policy: PolicyBackend,
}

impl Default for PreparedActionStore {
    fn default() -> Self {
        Self::new()
    }
}

fn clean_text(raw: &str, max: usize) -> String {
    sanitize_external_text(raw, max)
}

/// Indica se o payload corresponde a um rascunho de e-mail que pode ser repreparado ao expirar.
fn can_reprepare_mail_draft(payload: &PreparedPayload) -> bool {
    match payload {
        PreparedPayload::OpenMailDraft { mail_card_id, .. } => !mail_card_id.trim().is_empty(),
        PreparedPayload::FollowUpDraft {
            chat_id: None,
            mail_card_id: Some(mail_card_id),
            ..
        } => !mail_card_id.trim().is_empty(),
        _ => false,
    }
}

/// Rascunho que o editor inline abre: o texto inteiro que será entregue, só quando cabe no limite
/// de edição. Acima disso devolve `None`, e o cartão não oferece editar.
fn draft_full_for_editor(payload: &PreparedPayload) -> Option<String> {
    let raw = match payload {
        PreparedPayload::OpenMailDraft { draft, .. } => draft.as_deref()?,
        PreparedPayload::WhatsAppApprovalDraft { draft, .. }
        | PreparedPayload::FollowUpDraft { draft, .. } => draft.as_str(),
        _ => return None,
    };
    if raw.chars().count() > MAX_DRAFT_CHARS {
        return None;
    }
    let text = sanitize_draft_text(raw, MAX_DRAFT_CHARS);
    (!text.is_empty()).then_some(text)
}

/// Qual "Cobrar" de e-mail pessoal usar: sem edição, o da main (corpo gerado no envio); com texto
/// editado pelo dono, o texto do cartão.
#[derive(Debug, PartialEq, Eq)]
enum CobrancaEmail {
    Padrao,
    TextoEditado,
}

fn cobranca_email(editado: bool) -> CobrancaEmail {
    if editado {
        CobrancaEmail::TextoEditado
    } else {
        CobrancaEmail::Padrao
    }
}

/// Campos de pré-visualização de um cartão: rascunho, tarefa, passo, memória, recuperação,
/// newsletters e proposta de agenda.
#[derive(Default)]
struct PayloadPreviews {
    draft_preview: Option<String>,
    task_draft: Option<TaskDraftPayload>,
    routine_step: Option<RoutineStepView>,
    memory_proposal: Option<MemoryProposalView>,
    routine_recovery: Option<RoutineRecoveryView>,
    newsletter_cleanup: Option<NewsletterCleanupView>,
    agenda_proposal: Option<AgendaProposalView>,
}

fn format_proposal_date_br(iso: &str) -> String {
    let mut parts = iso.split('-');
    match (parts.next(), parts.next(), parts.next(), parts.next()) {
        (Some(y), Some(m), Some(d), None) if y.len() == 4 && m.len() == 2 && d.len() == 2 => {
            format!("{d}/{m}/{y}")
        }
        _ => iso.to_string(),
    }
}

fn preview_from_payload(payload: &PreparedPayload) -> PayloadPreviews {
    match payload {
        PreparedPayload::OpenMailDraft { draft, .. } => PayloadPreviews {
            draft_preview: draft
                .as_deref()
                .map(|d| clean_text(d, MAX_DRAFT_CHARS))
                .filter(|d| !d.is_empty()),
            ..PayloadPreviews::default()
        },
        PreparedPayload::CreateTaskProposal { task } => PayloadPreviews {
            task_draft: Some(task.clone()),
            ..PayloadPreviews::default()
        },
        PreparedPayload::WhatsAppApprovalDraft { draft, .. }
        | PreparedPayload::FollowUpDraft { draft, .. } => PayloadPreviews {
            draft_preview: Some(clean_text(draft, MAX_DRAFT_CHARS)).filter(|d| !d.is_empty()),
            ..PayloadPreviews::default()
        },
        PreparedPayload::InspectTarget { target, .. } => PayloadPreviews {
            draft_preview: Some(clean_text(target, MAX_CONTEXT_CHARS)).filter(|d| !d.is_empty()),
            ..PayloadPreviews::default()
        },
        PreparedPayload::RoutineStep {
            routine_name,
            step_index,
            tool_id,
            risk,
            summary,
            resumos,
            remaining_steps,
            ..
        } => {
            let clean_summary = clean_text(summary, MAX_CONTEXT_CHARS);
            let clean_resumos: Vec<String> = resumos
                .iter()
                .map(|r| clean_text(r, MAX_CONTEXT_CHARS))
                .filter(|r| !r.is_empty())
                .collect();
            let mut preview_parts: Vec<String> = Vec::new();
            if !clean_summary.is_empty() {
                preview_parts.push(clean_summary.clone());
            }
            preview_parts.extend(clean_resumos.iter().cloned());
            let draft_preview = if preview_parts.is_empty() {
                None
            } else {
                Some(clean_text(&preview_parts.join("\n"), MAX_DRAFT_CHARS))
                    .filter(|d| !d.is_empty())
            };
            let view = RoutineStepView {
                routine_name: clean_text(routine_name, MAX_TITLE_CHARS),
                step_number: step_index.saturating_add(1),
                tool_id: clean_text(tool_id, 64),
                risk: *risk,
                summary: clean_summary,
                resumos: clean_resumos,
                remaining_count: remaining_steps.len(),
                remaining_tools: remaining_steps
                    .iter()
                    .map(|t| clean_text(t, 64))
                    .filter(|t| !t.is_empty())
                    .collect(),
            };
            PayloadPreviews {
                draft_preview,
                routine_step: Some(view),
                ..PayloadPreviews::default()
            }
        }
        PreparedPayload::ConfirmMemory {
            memory_id,
            subject,
            value,
            category,
            distinct_days,
        } => PayloadPreviews {
            memory_proposal: Some(MemoryProposalView {
                memory_id: clean_text(memory_id, 64),
                subject: clean_text(subject, MAX_TITLE_CHARS),
                value: clean_text(value, MAX_CONTEXT_CHARS),
                category: clean_text(category, 64),
                distinct_days: *distinct_days,
            }),
            ..PayloadPreviews::default()
        },
        PreparedPayload::RoutineRecovery {
            routine_id,
            routine_name,
            reason,
            label,
            error_category,
            ..
        } => PayloadPreviews {
            routine_recovery: Some(RoutineRecoveryView {
                routine_id: clean_text(routine_id, 64),
                routine_name: clean_text(routine_name, MAX_TITLE_CHARS),
                reason: *reason,
                label: clean_text(label, MAX_CONTEXT_CHARS),
                error_category: error_category
                    .as_deref()
                    .map(|c| clean_text(c, 48))
                    .filter(|c| !c.is_empty()),
            }),
            ..PayloadPreviews::default()
        },
        PreparedPayload::NewsletterCleanup {
            sender_count,
            capability_summary,
            top_senders,
            ..
        } => PayloadPreviews {
            newsletter_cleanup: Some(NewsletterCleanupView {
                sender_count: *sender_count,
                capability_summary: clean_text(capability_summary, MAX_CONTEXT_CHARS),
                top_senders: top_senders
                    .iter()
                    .take(5)
                    .map(|s| clean_text(s, 64))
                    .filter(|s| !s.is_empty())
                    .collect(),
            }),
            ..PayloadPreviews::default()
        },
        PreparedPayload::AgendaProposal {
            proposal_id,
            title,
            date,
            time,
            duration_min,
            zone_label,
            date_note,
            time_note,
            complete,
            ..
        } => {
            let clean_title = clean_text(title, MAX_TITLE_CHARS);
            let clean_date = date
                .as_deref()
                .map(|d| clean_text(d, 16))
                .filter(|d| !d.is_empty());
            let clean_time = time
                .as_deref()
                .map(|t| clean_text(t, 16))
                .filter(|t| !t.is_empty());
            let when_text = match (clean_date.as_deref(), clean_time.as_deref()) {
                (Some(d), Some(t)) => format!("{} às {t}", format_proposal_date_br(d)),
                (Some(d), None) => format!("{} · horário pendente", format_proposal_date_br(d)),
                (None, Some(t)) => format!("Data pendente · {t}"),
                (None, None) => "Data e horário pendentes na Agenda".to_string(),
            };
            let preview_line = if clean_title.is_empty() {
                when_text
            } else {
                format!("{clean_title} · {when_text}")
            };
            PayloadPreviews {
                draft_preview: Some(clean_text(&preview_line, MAX_CONTEXT_CHARS))
                    .filter(|d| !d.is_empty()),
                agenda_proposal: Some(AgendaProposalView {
                    proposal_id: clean_text(proposal_id, 64),
                    title: clean_title,
                    date: clean_date,
                    time: clean_time,
                    duration_min: *duration_min,
                    complete: *complete,
                    date_note: date_note
                        .as_deref()
                        .map(|n| clean_text(n, 64))
                        .filter(|n| !n.is_empty()),
                    time_note: time_note
                        .as_deref()
                        .map(|n| clean_text(n, 64))
                        .filter(|n| !n.is_empty()),
                    zone_label: zone_label
                        .as_deref()
                        .map(|z| clean_text(z, 64))
                        .filter(|z| !z.is_empty()),
                }),
                ..PayloadPreviews::default()
            }
        }
    }
}

impl PreparedActionStore {
    pub fn new() -> Self {
        #[cfg(test)]
        let policy = PolicyBackend::Local(std::sync::Arc::new(Mutex::new(
            politica::PolicyState::default(),
        )));
        #[cfg(not(test))]
        let policy = PolicyBackend::Global;
        Self {
            inner: Mutex::new(Inner::default()),
            state_dir: None,
            policy,
        }
    }

    /// Armazém de teste com persistência em `dir` e política própria: não lê nem grava a política real do app.
    #[cfg(test)]
    pub fn with_test_dir(dir: PathBuf) -> Self {
        let mut store = Self::with_dir(dir);
        store.policy = PolicyBackend::Local(std::sync::Arc::new(Mutex::new(
            politica::PolicyState::default(),
        )));
        store
    }

    /// Cria o armazém carregando as chaves opacas persistidas em `dir/prepared-actions-state.json`.
    pub fn with_dir(dir: PathBuf) -> Self {
        let persisted = load_state_from(&dir);
        Self {
            inner: Mutex::new(Inner {
                persisted,
                ..Inner::default()
            }),
            state_dir: Some(dir),
            policy: PolicyBackend::Global,
        }
    }

    #[cfg(test)]
    fn with_test_policy(
        dir: Option<PathBuf>,
        policy: std::sync::Arc<Mutex<politica::PolicyState>>,
    ) -> Self {
        let persisted = dir.as_deref().map(load_state_from).unwrap_or_default();
        Self {
            inner: Mutex::new(Inner {
                persisted,
                ..Inner::default()
            }),
            state_dir: dir,
            policy: PolicyBackend::Local(policy),
        }
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn persist_locked(&self, inner: &Inner) {
        if let Some(dir) = &self.state_dir {
            let _ = save_state_to(dir, &inner.persisted);
        }
    }

    fn record_expired_outcomes(&self, expired: &[PolicyTarget], now_ms: i64) {
        for target in expired {
            self.policy.record(target, Outcome::Pulou, now_ms);
        }
    }

    /// Transiciona cartões `Awaiting` vencidos para `CardState::Expired` e devolve os alvos opacos
    /// recém-expirados para registro de `Outcome::Pulou` fora do lock de `STORE`.
    fn expire_due(inner: &mut Inner, now_ms: i64) -> Vec<PolicyTarget> {
        let mut expired = Vec::new();
        for rec in inner.items.values_mut() {
            if rec.view.state == CardState::Awaiting
                && rec.view.expires_at_ms.is_some_and(|exp| now_ms >= exp)
            {
                rec.close(
                    CardState::Expired,
                    "Rascunho expirado após 24 horas. Nada foi enviado.".to_string(),
                    None,
                    now_ms,
                );
                expired.push(rec.policy_target());
            }
        }
        expired
    }

    fn trim(inner: &mut Inner) {
        while inner.order.len() > MAX_ITEMS_KEPT {
            let Some(pos) = inner.order.iter().position(|id| {
                inner
                    .items
                    .get(id)
                    .is_none_or(|r| r.view.state.is_terminal())
            }) else {
                break;
            };
            let id = inner.order.remove(pos);
            inner.items.remove(&id);
        }
    }

    /// Registra uma ação preparada (`Proposed -> Awaiting`). Dedup por `idempotency_key` enquanto
    /// estiver aguardando ou com recibo expirado ativo; bloqueia se já decidida ou silenciada na
    /// política local.
    pub fn propose(
        &self,
        spec: PreparedActionSpec,
        now_ms: i64,
    ) -> Result<PreparedActionView, PreparedActionError> {
        let alert_type = policy_alert_type(spec.source, spec.kind);
        let target_hash = resolve_policy_target_hash(
            spec.policy_target.as_deref(),
            &spec.idempotency_key,
            &spec.payload,
        );
        if self.policy.is_blocked(alert_type, &target_hash, now_ms) {
            let target = PolicyTarget {
                alert_type,
                target_hash,
            };
            self.policy.record(&target, Outcome::Pulou, now_ms);
            return Err(PreparedActionError::Blocked);
        }

        let (result, expired) = {
            let mut inner = self.lock();
            let expired = Self::expire_due(&mut inner, now_ms);
            if inner.prune_decisions(now_ms) {
                self.persist_locked(&inner);
            }

            if let Some(existing) = inner.items.values_mut().find(|r| {
                r.idempotency_key == spec.idempotency_key
                    && (!r.view.state.is_terminal()
                        || (r.view.state == CardState::Expired
                            && is_within_expired_window(&r.view, now_ms)))
            }) {
                // Mantém o token de uso único da proposta de agenda sincronizado enquanto aguarda.
                // Se os campos exibidos mudaram, atualiza conteúdo/prévia e rotaciona o decision_token
                // para recusar cliques sobre a visualização anterior.
                let mut token_gen_err = false;
                if existing.view.state == CardState::Awaiting {
                    let agenda_update = match (&existing.payload, &spec.payload) {
                        (
                            PreparedPayload::AgendaProposal {
                                proposal_token: stored_tok,
                                title: stored_title,
                                date: stored_date,
                                time: stored_time,
                                duration_min: stored_dur,
                                zone: stored_zone,
                                complete: stored_complete,
                                ..
                            },
                            PreparedPayload::AgendaProposal {
                                proposal_token: fresh_tok,
                                title: fresh_title,
                                date: fresh_date,
                                time: fresh_time,
                                duration_min: fresh_dur,
                                zone: fresh_zone,
                                complete: fresh_complete,
                                ..
                            },
                        ) => {
                            let same_fields = stored_title == fresh_title
                                && stored_date == fresh_date
                                && stored_time == fresh_time
                                && stored_dur == fresh_dur
                                && stored_zone == fresh_zone
                                && stored_complete == fresh_complete;
                            if same_fields {
                                if !fresh_tok.is_empty() && stored_tok != fresh_tok {
                                    Some(false)
                                } else {
                                    None
                                }
                            } else {
                                Some(true)
                            }
                        }
                        _ => None,
                    };
                    match agenda_update {
                        Some(false) => {
                            if let (
                                PreparedPayload::AgendaProposal {
                                    proposal_token: stored_tok,
                                    ..
                                },
                                PreparedPayload::AgendaProposal {
                                    proposal_token: fresh_tok,
                                    ..
                                },
                            ) = (&mut existing.payload, &spec.payload)
                            {
                                *stored_tok = fresh_tok.clone();
                            }
                        }
                        Some(true) => {
                            if let Ok(new_decision_tok) = random_hex(16) {
                                let mut next_payload = spec.payload.clone();
                                if let (
                                    PreparedPayload::AgendaProposal {
                                        proposal_token: stored_tok,
                                        ..
                                    },
                                    PreparedPayload::AgendaProposal {
                                        proposal_token: fresh_tok,
                                        ..
                                    },
                                ) = (&existing.payload, &mut next_payload)
                                {
                                    if fresh_tok.is_empty() {
                                        *fresh_tok = stored_tok.clone();
                                    }
                                }
                                let previews = preview_from_payload(&next_payload);
                                existing.payload = next_payload;
                                if spec.policy_target.is_some() {
                                    existing.policy_target = spec.policy_target.clone();
                                }
                                existing.view.title = clean_text(&spec.title, MAX_TITLE_CHARS);
                                existing.view.context =
                                    clean_text(&spec.context, MAX_CONTEXT_CHARS);
                                existing.view.action_label = clean_text(&spec.action_label, 48);
                                existing.view.draft_preview = previews.draft_preview;
                                existing.view.agenda_proposal = previews.agenda_proposal;
                                existing.token = Some(new_decision_tok.clone());
                                existing.view.decision_token = Some(new_decision_tok);
                            } else {
                                token_gen_err = true;
                            }
                        }
                        None => {}
                    }
                }
                if token_gen_err {
                    (Err(PreparedActionError::Internal), expired)
                } else {
                    (Ok(existing.view.clone()), expired)
                }
            } else {
                let kh = decision_key_hash(&spec.idempotency_key);
                if inner.persisted.executed_keys.contains_key(&kh)
                    || inner.persisted.dismissed_keys.contains_key(&kh)
                {
                    (Err(PreparedActionError::AlreadyExecuted), expired)
                } else {
                    let res = (|| {
                        let id = format!(
                            "pa_{}",
                            random_hex(12).map_err(|_| PreparedActionError::Internal)?
                        );
                        let token = random_hex(16).map_err(|_| PreparedActionError::Internal)?;
                        let previews = preview_from_payload(&spec.payload);
                        let expires_at_ms =
                            spec.ttl_ms.map(|ttl| now_ms.saturating_add(ttl.max(1)));
                        let source_notice_id = source_notice_id_from_key(&spec.idempotency_key);

                        let mut rec = Record {
                            view: PreparedActionView {
                                id: id.clone(),
                                source: spec.source,
                                kind: spec.kind,
                                title: clean_text(&spec.title, MAX_TITLE_CHARS),
                                context: clean_text(&spec.context, MAX_CONTEXT_CHARS),
                                action_label: clean_text(&spec.action_label, 48),
                                state: CardState::Proposed,
                                quota_state: spec.quota_state,
                                created_at_ms: now_ms,
                                expires_at_ms,
                                decision_token: None,
                                draft_preview: previews.draft_preview,
                                draft_full: draft_full_for_editor(&spec.payload),
                                task_draft: previews.task_draft,
                                routine_step: previews.routine_step,
                                memory_proposal: previews.memory_proposal,
                                routine_recovery: previews.routine_recovery,
                                newsletter_cleanup: previews.newsletter_cleanup,
                                agenda_proposal: previews.agenda_proposal,
                                source_notice_id,
                                can_reprepare_mail_draft: can_reprepare_mail_draft(&spec.payload),
                                receipt: None,
                            },
                            token: Some(token.clone()),
                            idempotency_key: spec.idempotency_key,
                            payload: spec.payload,
                            policy_target: spec.policy_target,
                            shown_recorded: false,
                            blocked_skip_recorded: false,
                        };
                        rec.set_state(CardState::Awaiting);
                        rec.view.decision_token = Some(token);
                        let view = rec.view.clone();
                        // Remove cartão Failed anterior da mesma chave para evitar que "Dispensar"
                        // antigo cancele a nova proposta ativa.
                        let stale_failed_ids: Vec<String> = inner
                            .items
                            .iter()
                            .filter(|(_, r)| {
                                r.idempotency_key == rec.idempotency_key
                                    && r.view.state == CardState::Failed
                            })
                            .map(|(existing_id, _)| existing_id.clone())
                            .collect();
                        for stale_id in stale_failed_ids {
                            inner.items.remove(&stale_id);
                            inner.order.retain(|existing_id| existing_id != &stale_id);
                        }
                        inner.items.insert(id.clone(), rec);
                        inner.order.push(id);
                        Self::trim(&mut inner);
                        Ok(view)
                    })();
                    (res, expired)
                }
            }
        };

        self.record_expired_outcomes(&expired, now_ms);
        result
    }

    /// Lista itens pendentes (`Awaiting`), recibos expirados dentro da janela (`Expired`) e
    /// recibos confirmados (`Confirmed`), filtrando itens `Awaiting` adiados ou bloqueados pela política.
    pub fn list(&self, now_ms: i64) -> Vec<PreparedActionView> {
        let (candidates, expired) = {
            let mut inner = self.lock();
            let expired = Self::expire_due(&mut inner, now_ms);
            if inner.prune_decisions(now_ms) {
                self.persist_locked(&inner);
            }
            let list: Vec<(PreparedActionView, PolicyTarget)> = inner
                .order
                .iter()
                .rev()
                .filter_map(|id| inner.items.get(id))
                .filter(|rec| match rec.view.state {
                    CardState::Awaiting => {
                        let kh = decision_key_hash(&rec.idempotency_key);
                        !inner
                            .persisted
                            .snoozed_keys
                            .get(&kh)
                            .is_some_and(|&until_ms| until_ms > now_ms)
                    }
                    CardState::Confirmed => true,
                    CardState::Expired | CardState::Failed => {
                        is_within_expired_window(&rec.view, now_ms)
                    }
                    _ => false,
                })
                .map(|rec| (rec.view.clone(), rec.policy_target()))
                .collect();
            (list, expired)
        };

        self.record_expired_outcomes(&expired, now_ms);

        let mut out: Vec<PreparedActionView> = Vec::with_capacity(candidates.len());
        let mut unblocked_awaiting: Vec<(String, PolicyTarget)> = Vec::new();
        let mut blocked_awaiting: Vec<(String, PolicyTarget)> = Vec::new();
        for (view, target) in candidates {
            if view.state == CardState::Awaiting {
                if self
                    .policy
                    .is_blocked(target.alert_type, &target.target_hash, now_ms)
                {
                    blocked_awaiting.push((view.id, target));
                } else {
                    unblocked_awaiting.push((view.id.clone(), target));
                    out.push(view);
                }
            } else {
                out.push(view);
            }
        }

        if !unblocked_awaiting.is_empty() || !blocked_awaiting.is_empty() {
            let (to_record_shown, to_record_blocked) = {
                let mut inner = self.lock();
                let mut to_record_shown: Vec<PolicyTarget> = Vec::new();
                let mut to_record_blocked: Vec<PolicyTarget> = Vec::new();
                for (id, target) in unblocked_awaiting {
                    if let Some(rec) = inner.items.get_mut(&id) {
                        rec.blocked_skip_recorded = false;
                        if rec.view.state == CardState::Awaiting && !rec.shown_recorded {
                            rec.shown_recorded = true;
                            to_record_shown.push(target);
                        }
                    }
                }
                for (id, target) in blocked_awaiting {
                    if let Some(rec) = inner.items.get_mut(&id) {
                        if rec.view.state == CardState::Awaiting && !rec.blocked_skip_recorded {
                            rec.blocked_skip_recorded = true;
                            to_record_blocked.push(target);
                        }
                    }
                }
                (to_record_shown, to_record_blocked)
            };
            for target in &to_record_shown {
                self.policy.record(target, Outcome::Mostrou, now_ms);
            }
            for target in &to_record_blocked {
                self.policy.record(target, Outcome::Pulou, now_ms);
            }
        }

        out.sort_by_key(|v| (state_sort_rank(v.state), std::cmp::Reverse(v.created_at_ms)));
        out
    }

    /// Verifica estado, validade e token em tempo constante sob o mesmo lock, consumindo o token
    /// de uso único e transitando `Awaiting -> Allowed -> Executing`.
    #[cfg(test)]
    pub fn claim_for_execution(
        &self,
        id: &str,
        token: &str,
        now_ms: i64,
    ) -> Result<PreparedPayload, PreparedActionError> {
        self.claim_for_execution_with_draft(id, token, None, now_ms)
    }

    /// Variante de `claim_for_execution` que aceita um `draft_override` opcional (higienizado e
    /// limitado a `MAX_DRAFT_CHARS`), comparando-o em memória com o rascunho original para
    /// incrementar `draft_confirmed_edited` ou `draft_confirmed_as_is` sem gravar texto em disco.
    pub fn claim_for_execution_with_draft(
        &self,
        id: &str,
        token: &str,
        draft_override: Option<&str>,
        now_ms: i64,
    ) -> Result<PreparedPayload, PreparedActionError> {
        let sanitized_override = draft_override
            .map(|raw| sanitize_draft_text(raw, MAX_DRAFT_CHARS))
            .filter(|s| !s.is_empty());
        let (result, expired) = {
            let mut inner = self.lock();
            let expired = Self::expire_due(&mut inner, now_ms);
            inner.prune_decisions(now_ms);
            let res = (|| {
                let rec = inner
                    .items
                    .get_mut(id)
                    .ok_or(PreparedActionError::NotFound)?;
                if rec.view.kind == PreparedActionKind::CreateTaskProposal
                    || matches!(rec.payload, PreparedPayload::CreateTaskProposal { .. })
                {
                    return Err(PreparedActionError::TaskConfirmationRequired);
                }
                match rec.view.state {
                    CardState::Awaiting => {}
                    CardState::Expired => return Err(PreparedActionError::Expired),
                    _ => return Err(PreparedActionError::AlreadyDecided),
                }
                match rec.token.as_deref() {
                    Some(expected) if !token.is_empty() && tokens_match(expected, token) => {}
                    _ => return Err(PreparedActionError::TokenMismatch),
                }
                // Token de uso único gasto imediatamente antes de qualquer transição.
                rec.token = None;
                rec.view.decision_token = None;
                rec.set_state(CardState::Allowed);
                let kh = decision_key_hash(&rec.idempotency_key);
                let mut payload = rec.payload.clone();
                let draft_outcome = match &mut payload {
                    PreparedPayload::OpenMailDraft { draft, .. } => {
                        let had_draft = draft.as_deref().is_some_and(|d| !d.trim().is_empty());
                        if had_draft || sanitized_override.is_some() {
                            let edited =
                                draft_was_edited(draft.as_deref(), sanitized_override.as_deref());
                            if let Some(next) = sanitized_override.as_ref() {
                                *draft = Some(next.clone());
                            }
                            Some(edited)
                        } else {
                            None
                        }
                    }
                    PreparedPayload::WhatsAppApprovalDraft { draft, .. }
                    | PreparedPayload::FollowUpDraft { draft, .. } => {
                        let edited =
                            draft_was_edited(Some(draft.as_str()), sanitized_override.as_deref());
                        if let Some(next) = sanitized_override.as_ref() {
                            *draft = next.clone();
                        }
                        Some(edited)
                    }
                    _ => None,
                };
                rec.set_state(CardState::Executing);
                if inner.persisted.executed_keys.contains_key(&kh) {
                    let rec = inner
                        .items
                        .get_mut(id)
                        .ok_or(PreparedActionError::NotFound)?;
                    rec.close(
                        CardState::Failed,
                        "Esta ação já foi executada. Nada foi feito de novo.".to_string(),
                        None,
                        now_ms,
                    );
                    return Err(PreparedActionError::AlreadyExecuted);
                }
                inner.persisted.snoozed_keys.remove(&kh);
                inner.persisted.executed_keys.insert(kh, now_ms);
                match draft_outcome {
                    Some(true) => {
                        inner.persisted.draft_confirmed_edited =
                            inner.persisted.draft_confirmed_edited.saturating_add(1);
                    }
                    Some(false) => {
                        inner.persisted.draft_confirmed_as_is =
                            inner.persisted.draft_confirmed_as_is.saturating_add(1);
                    }
                    None => {}
                }
                inner.prune_decisions(now_ms);
                self.persist_locked(&inner);
                Ok(payload)
            })();
            (res, expired)
        };
        self.record_expired_outcomes(&expired, now_ms);
        result
    }

    /// Fecha uma ação em `Executing` com recibo (`Confirmed` ou `Failed`) e registra `Outcome::Clicou`
    /// apenas quando a execução é confirmada (`CardState::Confirmed`).
    #[cfg(test)]
    pub fn finish_execution(
        &self,
        id: &str,
        outcome: CardState,
        message: String,
        target_ref: Option<String>,
        now_ms: i64,
    ) -> Result<PreparedActionView, PreparedActionError> {
        self.finish_execution_with_rollback(id, outcome, message, target_ref, false, now_ms)
    }

    /// Variante de `finish_execution` que, em falha transitória (`outcome == CardState::Failed` e
    /// `transient_failure == true`), remove a chave de idempotência de `executed_keys` para permitir
    /// nova proposta e retentativa explícita sem bloquear por 30 dias.
    pub fn finish_execution_with_rollback(
        &self,
        id: &str,
        outcome: CardState,
        message: String,
        target_ref: Option<String>,
        transient_failure: bool,
        now_ms: i64,
    ) -> Result<PreparedActionView, PreparedActionError> {
        let (view, target) = {
            let mut inner = self.lock();
            let rec = inner
                .items
                .get_mut(id)
                .ok_or(PreparedActionError::NotFound)?;
            let kh = decision_key_hash(&rec.idempotency_key);
            rec.close(outcome, message, target_ref, now_ms);
            let view = rec.view.clone();
            let target = rec.policy_target();
            if outcome == CardState::Failed
                && transient_failure
                && inner.persisted.executed_keys.remove(&kh).is_some()
            {
                self.persist_locked(&inner);
            }
            (view, target)
        };
        if outcome == CardState::Confirmed {
            self.policy.record(&target, Outcome::Clicou, now_ms);
        }
        Ok(view)
    }

    /// Registra uma ação de integração respeitando um limite máximo de cartões ativos de integração
    /// para evitar enchente na fila "Esperando você".
    pub fn propose_integration_capped(
        &self,
        spec: PreparedActionSpec,
        max_active_total: usize,
        now_ms: i64,
    ) -> Result<PreparedActionView, PreparedActionError> {
        {
            let inner = self.lock();
            if inner
                .items
                .values()
                .any(|r| r.idempotency_key == spec.idempotency_key)
            {
                // Já existe item para este incidente: deixa `propose` devolver o existente.
            } else {
                let active_count = inner
                    .items
                    .values()
                    .filter(|r| {
                        r.view.source == ActionSource::Integration
                            && r.view.state == CardState::Awaiting
                    })
                    .count();
                if active_count >= max_active_total {
                    return Err(PreparedActionError::AlreadyDecided);
                }
            }
        }
        self.propose(spec, now_ms)
    }

    /// Dispensa uma ação aguardando ou expirada (`Awaiting`/`Expired` -> `Denied`), persiste a
    /// chave opaca em SHA-256 e registra `Outcome::Dispensou`.
    #[cfg(test)]
    pub fn dismiss(
        &self,
        id: &str,
        token: &str,
        now_ms: i64,
    ) -> Result<PreparedActionView, PreparedActionError> {
        self.dismiss_with_routine_info(id, token, now_ms)
            .map(|(view, _)| view)
    }

    /// Dispensa uma ação e devolve também `(routine_id, step_index)` quando for `RoutineStep`,
    /// para limpar o checkpoint persistido em `rotinas.json`.
    #[cfg(test)]
    pub fn dismiss_with_routine_info(
        &self,
        id: &str,
        token: &str,
        now_ms: i64,
    ) -> Result<(PreparedActionView, Option<(String, usize)>), PreparedActionError> {
        self.dismiss_with_effects(id, token, now_ms)
            .map(|e| (e.view, e.routine_step.map(|(rid, idx, _)| (rid, idx))))
    }

    /// Dispensa uma ação e devolve os efeitos colaterais seguros a propagar para `rotinas` e
    /// `agenda`, verificando sob o mesmo lock se há outro cartão `Awaiting` mais novo/ativo.
    pub fn dismiss_with_effects(
        &self,
        id: &str,
        token: &str,
        now_ms: i64,
    ) -> Result<DismissEffects, PreparedActionError> {
        let (result, expired) = {
            let mut inner = self.lock();
            let expired = Self::expire_due(&mut inner, now_ms);
            let res = (|| {
                let (dismissed_hash, rec_created_at_ms, routine_raw, agenda_raw, idempotency_key) = {
                    let rec = inner.items.get(id).ok_or(PreparedActionError::NotFound)?;
                    let routine_raw = match &rec.payload {
                        PreparedPayload::RoutineStep {
                            routine_id,
                            step_index,
                            escopo_gatilho,
                            ..
                        } => Some((routine_id.clone(), *step_index, escopo_gatilho.clone())),
                        _ => None,
                    };
                    let agenda_raw = match &rec.payload {
                        PreparedPayload::AgendaProposal {
                            proposal_id,
                            proposal_token,
                            ..
                        } => Some((proposal_id.clone(), proposal_token.clone())),
                        _ => None,
                    };
                    (
                        decision_key_hash(&rec.idempotency_key),
                        rec.view.created_at_ms,
                        routine_raw,
                        agenda_raw,
                        rec.idempotency_key.clone(),
                    )
                };

                let has_newer_awaiting_routine =
                    routine_raw.as_ref().is_some_and(|(rid, idx, _)| {
                        inner.items.iter().any(|(other_id, other)| {
                            other_id != id
                                && other.view.state == CardState::Awaiting
                                && other.view.created_at_ms >= rec_created_at_ms
                                && matches!(
                                    &other.payload,
                                    PreparedPayload::RoutineStep {
                                        routine_id,
                                        step_index,
                                        ..
                                    } if routine_id == rid && step_index == idx
                                )
                        })
                    });
                let has_other_awaiting_agenda = agenda_raw.as_ref().is_some_and(|(pid, _)| {
                    inner.items.iter().any(|(other_id, other)| {
                        other_id != id
                            && other.view.state == CardState::Awaiting
                            && matches!(
                                &other.payload,
                                PreparedPayload::AgendaProposal {
                                    proposal_id,
                                    ..
                                } if proposal_id == pid
                            )
                    })
                });
                let has_other_awaiting_same_key = inner.items.iter().any(|(other_id, other)| {
                    other_id != id
                        && other.view.state == CardState::Awaiting
                        && other.idempotency_key == idempotency_key
                });

                let rec = inner
                    .items
                    .get_mut(id)
                    .ok_or(PreparedActionError::NotFound)?;
                let target = rec.policy_target();
                match rec.view.state {
                    CardState::Awaiting => {
                        let is_quota_expired = rec.view.quota_state == DraftQuotaState::Expired;
                        if is_quota_expired {
                            // Se o cliente enviou um token, ainda confere; se veio vazio, permite dispensar o expirado.
                            if !token.is_empty() {
                                match rec.token.as_deref() {
                                    Some(expected) if tokens_match(expected, token) => {}
                                    _ => return Err(PreparedActionError::TokenMismatch),
                                }
                            }
                        } else {
                            match rec.token.as_deref() {
                                Some(expected)
                                    if !token.is_empty() && tokens_match(expected, token) => {}
                                _ => return Err(PreparedActionError::TokenMismatch),
                            }
                        }
                        rec.close(
                            CardState::Denied,
                            "Dispensado. Nada foi executado.".to_string(),
                            None,
                            now_ms,
                        );
                    }
                    CardState::Expired | CardState::Failed => {
                        rec.view.state = CardState::Denied;
                        rec.token = None;
                        rec.view.decision_token = None;
                        rec.view.expires_at_ms = None;
                        rec.view.receipt = Some(PreparedReceipt {
                            outcome: CardState::Denied,
                            message: "Dispensado. Nada foi executado.".to_string(),
                            at_ms: now_ms,
                            target_ref: None,
                        });
                    }
                    _ => return Err(PreparedActionError::AlreadyDecided),
                }
                let view = rec.view.clone();
                if !has_other_awaiting_same_key {
                    inner.persisted.snoozed_keys.remove(&dismissed_hash);
                    inner
                        .persisted
                        .dismissed_keys
                        .insert(dismissed_hash, now_ms);
                    inner.prune_decisions(now_ms);
                    self.persist_locked(&inner);
                }
                let routine_step = if has_newer_awaiting_routine {
                    None
                } else {
                    routine_raw
                };
                let agenda_proposal = if has_other_awaiting_agenda {
                    None
                } else {
                    agenda_raw
                };
                let origin_notice_key = if has_other_awaiting_same_key {
                    None
                } else {
                    view.source_notice_id.clone()
                };
                Ok((
                    view,
                    target,
                    routine_step,
                    agenda_proposal,
                    origin_notice_key,
                ))
            })();
            (res, expired)
        };

        self.record_expired_outcomes(&expired, now_ms);
        let (view, target, routine_step, agenda_proposal, origin_notice_key) = result?;
        self.policy.record(&target, Outcome::Dispensou, now_ms);
        Ok(DismissEffects {
            view,
            routine_step,
            agenda_proposal,
            origin_notice_key,
        })
    }

    /// Adia temporariamente uma ação em `CardState::Awaiting` ("Depois"), mantendo o cartão e o
    /// rascunho intactos, persistindo apenas o hash opaco + `snoozed_until_ms` e registrando
    /// `Outcome::Adiou` na política local (nunca gera dispensa de 30 dias).
    pub fn snooze(
        &self,
        id: &str,
        token: &str,
        duration_ms: i64,
        now_ms: i64,
    ) -> Result<PreparedActionView, PreparedActionError> {
        let bounded = politica::clamp_snooze_ms(duration_ms);
        let snoozed_until_ms = now_ms.saturating_add(bounded);
        let (result, expired) = {
            let mut inner = self.lock();
            let expired = Self::expire_due(&mut inner, now_ms);
            let res = (|| {
                let rec = inner.items.get(id).ok_or(PreparedActionError::NotFound)?;
                match rec.view.state {
                    CardState::Awaiting => {
                        if rec.view.quota_state == DraftQuotaState::Expired {
                            return Err(PreparedActionError::Expired);
                        }
                    }
                    CardState::Expired => return Err(PreparedActionError::Expired),
                    _ => return Err(PreparedActionError::AlreadyDecided),
                }
                match rec.token.as_deref() {
                    Some(expected) if !token.is_empty() && tokens_match(expected, token) => {}
                    _ => return Err(PreparedActionError::TokenMismatch),
                }
                let snoozed_hash = decision_key_hash(&rec.idempotency_key);
                let target = rec.policy_target();
                let view = rec.view.clone();
                inner
                    .persisted
                    .snoozed_keys
                    .insert(snoozed_hash, snoozed_until_ms);
                inner.prune_decisions(now_ms);
                self.persist_locked(&inner);
                Ok((view, target))
            })();
            (res, expired)
        };

        self.record_expired_outcomes(&expired, now_ms);
        let (view, target) = result?;
        self.policy.record_snooze(&target, bounded, now_ms);
        Ok(view)
    }

    /// Retorna um snapshot das chaves opacas atualmente adiadas (`until_ms > now_ms`).
    pub fn active_snoozed_hashes(&self, now_ms: i64) -> HashSet<String> {
        let inner = self.lock();
        inner
            .persisted
            .snoozed_keys
            .iter()
            .filter(|(_, &until_ms)| until_ms > now_ms)
            .map(|(k, _)| k.clone())
            .collect()
    }

    /// Diz se o cartão é de rotina (passo ou recuperação): a confirmação em pausa ou durante
    /// resposta do chat em andamento é recusada antes do claim.
    pub fn e_passo_de_rotina(&self, id: &str) -> bool {
        self.lock().items.get(id).is_some_and(|r| {
            matches!(
                r.payload,
                PreparedPayload::RoutineStep { .. } | PreparedPayload::RoutineRecovery { .. }
            )
        })
    }

    /// Metadados necessários para repreparar o rascunho de um cartão de e-mail (`OpenMailDraft`
    /// ou `FollowUpDraft` vinculado a e-mail).
    pub fn mail_reprepare_target(
        &self,
        id: &str,
        now_ms: i64,
    ) -> Result<MailReprepareTarget, PreparedActionError> {
        let (result, expired) = {
            let mut inner = self.lock();
            let expired = Self::expire_due(&mut inner, now_ms);
            let res = (|| {
                let rec = inner.items.get(id).ok_or(PreparedActionError::NotFound)?;
                if !matches!(rec.view.state, CardState::Awaiting | CardState::Expired) {
                    return Err(PreparedActionError::AlreadyDecided);
                }
                match &rec.payload {
                    PreparedPayload::OpenMailDraft {
                        mail_card_id,
                        draft,
                        ..
                    } if !mail_card_id.trim().is_empty() => Ok(MailReprepareTarget {
                        mail_card_id: mail_card_id.trim().to_string(),
                        source: rec.view.source,
                        kind: rec.view.kind,
                        draft: draft.clone(),
                    }),
                    PreparedPayload::FollowUpDraft {
                        chat_id: None,
                        mail_card_id: Some(mail_card_id),
                        draft,
                        ..
                    } if !mail_card_id.trim().is_empty() => Ok(MailReprepareTarget {
                        mail_card_id: mail_card_id.trim().to_string(),
                        source: rec.view.source,
                        kind: rec.view.kind,
                        draft: (!draft.trim().is_empty()).then(|| draft.clone()),
                    }),
                    _ => Err(PreparedActionError::Internal),
                }
            })();
            (res, expired)
        };
        self.record_expired_outcomes(&expired, now_ms);
        result
    }

    /// Obtém o `mail_card_id` de um cartão de e-mail aguardando ou expirado para repreparar o rascunho.
    #[cfg(test)]
    pub fn mail_card_id(&self, id: &str, now_ms: i64) -> Result<String, PreparedActionError> {
        self.mail_reprepare_target(id, now_ms)
            .map(|target| target.mail_card_id)
    }

    /// Atualiza um cartão de e-mail (`OpenMailDraft` ou `FollowUpDraft` vinculado a e-mail) com o
    /// novo rascunho preparado, renovando validade de 24 h, emitindo um novo token de uso único no
    /// estado `Awaiting` e registrando `Outcome::Clicou`.
    pub fn apply_reprepared_mail_draft(
        &self,
        id: &str,
        draft: Option<String>,
        quota_state: DraftQuotaState,
        expires_at_ms: Option<i64>,
        now_ms: i64,
    ) -> Result<PreparedActionView, PreparedActionError> {
        let (view, target) = {
            let mut inner = self.lock();
            let rec = inner
                .items
                .get_mut(id)
                .ok_or(PreparedActionError::NotFound)?;
            if !matches!(rec.view.state, CardState::Awaiting | CardState::Expired) {
                return Err(PreparedActionError::AlreadyDecided);
            }
            match &mut rec.payload {
                PreparedPayload::OpenMailDraft {
                    mail_card_id,
                    draft: stored_draft,
                    ..
                } if !mail_card_id.trim().is_empty() => {
                    *stored_draft = draft.clone();
                }
                PreparedPayload::FollowUpDraft {
                    chat_id: None,
                    mail_card_id: Some(mail_card_id),
                    draft: stored_draft,
                    ..
                } if !mail_card_id.trim().is_empty() => {
                    *stored_draft = draft.clone().unwrap_or_default();
                }
                _ => return Err(PreparedActionError::Internal),
            }
            let token = random_hex(16).map_err(|_| PreparedActionError::Internal)?;
            let draft_preview = preview_from_payload(&rec.payload).draft_preview;
            let kh = decision_key_hash(&rec.idempotency_key);
            let target = rec.policy_target();
            rec.view.state = CardState::Awaiting;
            rec.view.quota_state = quota_state;
            rec.view.expires_at_ms = expires_at_ms;
            rec.view.action_label = if draft_preview.is_some() {
                "Abrir rascunho".to_string()
            } else {
                "Abrir resposta".to_string()
            };
            rec.view.draft_preview = draft_preview;
            rec.view.draft_full = draft_full_for_editor(&rec.payload);
            rec.view.receipt = None;
            rec.view.decision_token = Some(token.clone());
            rec.token = Some(token);
            let view = rec.view.clone();
            let removed_dismissed = inner.persisted.dismissed_keys.remove(&kh).is_some();
            let removed_executed = inner.persisted.executed_keys.remove(&kh).is_some();
            let removed_snoozed = inner.persisted.snoozed_keys.remove(&kh).is_some();
            if removed_dismissed || removed_executed || removed_snoozed {
                self.persist_locked(&inner);
            }
            (view, target)
        };
        self.policy.record(&target, Outcome::Clicou, now_ms);
        Ok(view)
    }

    /// Confirma uma proposta de tarefa de forma transacional: valida estado, tipo e token em tempo
    /// constante, executa `persist` e só consome o token e marca `Confirmed` quando a gravação
    /// tiver sucesso. Se `persist` falhar, o cartão continua `Awaiting` com o mesmo token válido.
    #[cfg(test)]
    pub fn confirm_task_with<T, F, G>(
        &self,
        id: &str,
        token: &str,
        now_ms: i64,
        persist: F,
        target_ref_of: G,
    ) -> Result<(PreparedActionView, T), String>
    where
        F: FnOnce() -> Result<T, String>,
        G: FnOnce(&T) -> Option<String>,
    {
        self.confirm_task_with_diff(id, token, now_ms, None, persist, target_ref_of)
    }

    /// Remove cartões `ConfirmMemory` em `Awaiting` cujas memórias já foram confirmadas, corrigidas
    /// ou esquecidas no cofre.
    pub fn reconcile_memory_confirmations(
        &self,
        pending_memory_ids: &std::collections::HashSet<String>,
    ) {
        let mut inner = self.lock();
        let stale_ids: Vec<String> = inner
            .items
            .iter()
            .filter_map(|(id, rec)| match &rec.payload {
                PreparedPayload::ConfirmMemory { memory_id, .. }
                    if rec.view.state == CardState::Awaiting
                        && !pending_memory_ids.contains(memory_id) =>
                {
                    Some(id.clone())
                }
                _ => None,
            })
            .collect();
        for id in stale_ids {
            inner.items.remove(&id);
            inner.order.retain(|existing| existing != &id);
        }
    }

    /// Remove cartões `RoutineStep` em `Awaiting` cujos checkpoints não estão mais ativos em
    /// `rotinas.json`. Não altera cartões `RoutineRecovery` nem cartões já encerrados.
    pub fn reconcile_routine_steps(
        &self,
        active_idempotency_keys: &std::collections::HashSet<String>,
    ) -> usize {
        let mut inner = self.lock();
        let stale_ids: Vec<String> = inner
            .items
            .iter()
            .filter_map(|(id, rec)| match &rec.payload {
                PreparedPayload::RoutineStep { .. }
                    if rec.view.state == CardState::Awaiting
                        && !active_idempotency_keys.contains(&rec.idempotency_key) =>
                {
                    Some(id.clone())
                }
                _ => None,
            })
            .collect();
        let removed = stale_ids.len();
        for id in stale_ids {
            inner.items.remove(&id);
            inner.order.retain(|existing| existing != &id);
        }
        removed
    }

    /// Remove cartões `Awaiting` cuja `idempotency_key` começa com `prefix` mas não está mais no
    /// conjunto ativo (ex.: aviso dispensado, conversa respondida ou proposta da Agenda concluída).
    pub fn reconcile_live_prefix(
        &self,
        prefix: &str,
        active_keys: &std::collections::HashSet<String>,
    ) {
        let mut inner = self.lock();
        let stale_ids: Vec<String> = inner
            .items
            .iter()
            .filter_map(|(id, rec)| {
                if rec.view.state == CardState::Awaiting
                    && rec.idempotency_key.starts_with(prefix)
                    && !active_keys.contains(&rec.idempotency_key)
                {
                    Some(id.clone())
                } else {
                    None
                }
            })
            .collect();
        for id in stale_ids {
            inner.items.remove(&id);
            inner.order.retain(|existing| existing != &id);
        }
    }

    /// Atualiza o token de uso único da proposta de agenda após falha transitória com rollback.
    pub fn refresh_agenda_proposal_token(&self, id: &str, new_token: String) {
        if new_token.is_empty() {
            return;
        }
        let mut inner = self.lock();
        if let Some(rec) = inner.items.get_mut(id) {
            if let PreparedPayload::AgendaProposal { proposal_token, .. } = &mut rec.payload {
                *proposal_token = new_token;
            }
        }
    }

    /// Retorna a chave opaca do aviso proativo de origem (`source_notice_id`) do cartão, se houver.
    pub fn source_notice_id(&self, id: &str) -> Option<String> {
        self.lock()
            .items
            .get(id)
            .and_then(|rec| rec.view.source_notice_id.clone())
    }

    /// Retorna `(proposal_id, proposal_token)` quando o cartão é uma proposta de agenda.
    #[cfg(test)]
    pub fn agenda_proposal_ref(&self, id: &str) -> Option<(String, String)> {
        let inner = self.lock();
        inner.items.get(id).and_then(|rec| match &rec.payload {
            PreparedPayload::AgendaProposal {
                proposal_id,
                proposal_token,
                ..
            } => Some((proposal_id.clone(), proposal_token.clone())),
            _ => None,
        })
    }

    /// Confirma uma proposta de tarefa comparando opcionalmente `(text, due_date)` contra o
    /// `TaskDraftPayload` em memória para contabilizar edição vs. aceite direto sem gravar texto,
    /// e registra `Outcome::Clicou` na política local fora do lock de `STORE`.
    #[cfg(test)]
    pub fn confirm_task_with_diff<T, F, G>(
        &self,
        id: &str,
        token: &str,
        now_ms: i64,
        submitted: Option<(&str, Option<&str>)>,
        persist: F,
        target_ref_of: G,
    ) -> Result<(PreparedActionView, T), String>
    where
        F: FnOnce() -> Result<T, String>,
        G: FnOnce(&T) -> Option<String>,
    {
        let (view, saved, _) =
            self.confirm_task_with_diff_flag(id, token, now_ms, submitted, persist, target_ref_of)?;
        Ok((view, saved))
    }

    /// Variante interna que também devolve o sinal estrutural `was_edited` (sem texto da tarefa).
    pub fn confirm_task_with_diff_flag<T, F, G>(
        &self,
        id: &str,
        token: &str,
        now_ms: i64,
        submitted: Option<(&str, Option<&str>)>,
        persist: F,
        target_ref_of: G,
    ) -> Result<(PreparedActionView, T, bool), String>
    where
        F: FnOnce() -> Result<T, String>,
        G: FnOnce(&T) -> Option<String>,
    {
        let (result, expired) = {
            let mut inner = self.lock();
            let expired = Self::expire_due(&mut inner, now_ms);
            inner.prune_decisions(now_ms);
            let res = (|| {
                let (kh, was_edited, target) = {
                    let rec = inner
                        .items
                        .get(id)
                        .ok_or_else(|| PreparedActionError::NotFound.to_string())?;
                    match rec.view.state {
                        CardState::Awaiting => {}
                        CardState::Expired => return Err(PreparedActionError::Expired.to_string()),
                        _ => return Err(PreparedActionError::AlreadyDecided.to_string()),
                    }
                    if rec.view.kind != PreparedActionKind::CreateTaskProposal {
                        return Err(PreparedActionError::Internal.to_string());
                    }
                    match rec.token.as_deref() {
                        Some(expected) if !token.is_empty() && tokens_match(expected, token) => {}
                        _ => return Err(PreparedActionError::TokenMismatch.to_string()),
                    }
                    let edited = match (&rec.payload, submitted) {
                        (PreparedPayload::CreateTaskProposal { task }, Some((text, due_date))) => {
                            task_draft_was_edited(task, text, due_date)
                        }
                        _ => false,
                    };
                    (
                        decision_key_hash(&rec.idempotency_key),
                        edited,
                        rec.policy_target(),
                    )
                };
                if inner.persisted.executed_keys.contains_key(&kh) {
                    return Err(PreparedActionError::AlreadyExecuted.to_string());
                }

                // Grava antes de consumir o token: falha preserva o cartão em Awaiting para nova tentativa.
                let saved = persist()?;
                let target_ref = target_ref_of(&saved);

                let rec = inner
                    .items
                    .get_mut(id)
                    .ok_or_else(|| PreparedActionError::NotFound.to_string())?;
                rec.token = None;
                rec.view.decision_token = None;
                rec.set_state(CardState::Allowed);
                rec.set_state(CardState::Executing);
                rec.close(
                    CardState::Confirmed,
                    "Tarefa salva após sua confirmação.".to_string(),
                    target_ref,
                    now_ms,
                );
                let view = rec.view.clone();
                inner.persisted.snoozed_keys.remove(&kh);
                inner.persisted.executed_keys.insert(kh, now_ms);
                if was_edited {
                    inner.persisted.task_confirmed_edited =
                        inner.persisted.task_confirmed_edited.saturating_add(1);
                } else {
                    inner.persisted.task_confirmed_as_is =
                        inner.persisted.task_confirmed_as_is.saturating_add(1);
                }
                inner.prune_decisions(now_ms);
                self.persist_locked(&inner);
                Ok((view, saved, target, was_edited))
            })();
            (res, expired)
        };

        self.record_expired_outcomes(&expired, now_ms);
        let (view, saved, target, was_edited) = result?;
        self.policy.record(&target, Outcome::Clicou, now_ms);
        Ok((view, saved, was_edited))
    }

    /// Invalida cartões pendentes (`Awaiting`) ligados à rotina alterada ou apagada, removendo o
    /// token de uso único para impedir execução desatualizada.
    pub fn invalidate_routine_cards(&self, routine_id: &str, now_ms: i64) -> usize {
        let mut inner = self.lock();
        let mut invalidated = 0;
        for rec in inner.items.values_mut() {
            if rec.view.state != CardState::Awaiting {
                continue;
            }
            let matches_routine = match &rec.payload {
                PreparedPayload::RoutineStep {
                    routine_id: rid, ..
                }
                | PreparedPayload::RoutineRecovery {
                    routine_id: rid, ..
                } => rid == routine_id,
                _ => false,
            };
            if matches_routine {
                rec.close(
                    CardState::Expired,
                    "A rotina foi alterada. Este cartão foi invalidado e nada foi executado."
                        .to_string(),
                    Some(routine_id.to_string()),
                    now_ms,
                );
                invalidated += 1;
            }
        }
        invalidated
    }

    /// Remove cartões `RoutineStep` em `Awaiting` de uma rotina cujo checkpoint foi limpo ou
    /// substituído por uma execução manual ou desacompanhada. Mantém cartões `RoutineRecovery`
    /// intactos.
    pub fn invalidate_routine_step_cards(&self, routine_id: &str) -> usize {
        let mut inner = self.lock();
        let stale_ids: Vec<String> = inner
            .items
            .iter()
            .filter_map(|(id, rec)| match &rec.payload {
                PreparedPayload::RoutineStep {
                    routine_id: rid, ..
                } if rec.view.state == CardState::Awaiting && rid == routine_id => Some(id.clone()),
                _ => None,
            })
            .collect();
        let removed = stale_ids.len();
        for id in stale_ids {
            inner.items.remove(&id);
            inner.order.retain(|existing| existing != &id);
        }
        removed
    }

    #[cfg(test)]
    fn task_confirm_counts(&self) -> (u64, u64) {
        let inner = self.lock();
        (
            inner.persisted.task_confirmed_edited,
            inner.persisted.task_confirmed_as_is,
        )
    }

    #[cfg(test)]
    fn draft_confirm_counts(&self) -> (u64, u64) {
        let inner = self.lock();
        (
            inner.persisted.draft_confirmed_edited,
            inner.persisted.draft_confirmed_as_is,
        )
    }
}

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

static STORE: LazyLock<PreparedActionStore> =
    LazyLock::new(|| PreparedActionStore::with_dir(state_dir()));

pub fn global_store() -> &'static PreparedActionStore {
    &STORE
}

/// Snapshot das chaves opacas atualmente adiadas na fila global "Esperando você".
pub(crate) fn active_snoozed_hashes(now_ms: i64) -> HashSet<String> {
    global_store().active_snoozed_hashes(now_ms)
}

/// Registra uma ação na fila global "Esperando você" (deduplicada por `idempotency_key`).
pub fn register(spec: PreparedActionSpec) -> Option<PreparedActionView> {
    global_store().propose(spec, now_ms()).ok()
}

/// Invalida cartões pendentes de uma rotina alterada ou apagada.
pub fn invalidate_routine_cards(routine_id: &str) -> usize {
    global_store().invalidate_routine_cards(routine_id, now_ms())
}

pub fn emit_changed(app: &AppHandle) {
    let _ = app.emit_to(crate::HUB_LABEL, "prepared-actions-changed", ());
    let _ = app.emit_to(crate::island::WINDOW_LABEL, "prepared-actions-changed", ());
}

/// Sincroniza ações preparadas derivadas sob demanda (e-mails, promessas, conversas esperando,
/// cobranças, propostas da Agenda e vigias) sem disparar chamadas ao modelo nem timers em segundo plano.
fn sync_live_sources(now: i64) {
    let email_specs = crate::mail::quadro::prepared_action_specs(now);
    let active_email_reply_keys: std::collections::HashSet<String> = email_specs
        .iter()
        .filter(|s| s.idempotency_key.starts_with("email:reply:"))
        .map(|s| s.idempotency_key.clone())
        .collect();
    global_store().reconcile_live_prefix("email:reply:", &active_email_reply_keys);
    for spec in email_specs {
        let _ = global_store().propose(spec, now);
    }
    let promise_specs = crate::proativo::prepared_promise_specs(now);
    let active_promise_keys: std::collections::HashSet<String> = promise_specs
        .iter()
        .filter(|s| s.idempotency_key.starts_with("promise:"))
        .map(|s| s.idempotency_key.clone())
        .collect();
    global_store().reconcile_live_prefix("promise:", &active_promise_keys);
    for spec in promise_specs {
        let _ = global_store().propose(spec, now);
    }
    let waiting_specs = crate::proativo::prepared_waiting_specs(now);
    let active_waiting_keys: std::collections::HashSet<String> = waiting_specs
        .iter()
        .map(|s| s.idempotency_key.clone())
        .collect();
    global_store().reconcile_live_prefix("proativo:waiting:", &active_waiting_keys);
    for spec in waiting_specs {
        let _ = global_store().propose(spec, now);
    }
    let email_followup_specs = crate::proativo::prepared_email_followup_specs(now);
    let active_email_followup_keys: std::collections::HashSet<String> = email_followup_specs
        .iter()
        .map(|s| s.idempotency_key.clone())
        .collect();
    global_store().reconcile_live_prefix("proativo:email-followup:", &active_email_followup_keys);
    for spec in email_followup_specs {
        let _ = global_store().propose(spec, now);
    }
    let wa_followup_specs = crate::proativo::prepared_whatsapp_followup_specs(now);
    let active_wa_followup_keys: std::collections::HashSet<String> = wa_followup_specs
        .iter()
        .map(|s| s.idempotency_key.clone())
        .collect();
    global_store().reconcile_live_prefix("proativo:wa-followup:", &active_wa_followup_keys);
    for spec in wa_followup_specs {
        let _ = global_store().propose(spec, now);
    }
    let agenda_specs = crate::proativo::prepared_agenda_proposal_specs(now);
    let active_agenda_keys: std::collections::HashSet<String> = agenda_specs
        .iter()
        .map(|s| s.idempotency_key.clone())
        .collect();
    global_store().reconcile_live_prefix("proativo:agenda:", &active_agenda_keys);
    for spec in agenda_specs {
        let _ = global_store().propose(spec, now);
    }
    for spec in crate::vigia::prepared_watcher_specs() {
        let _ = global_store().propose(spec, now);
    }
    let routine_step_specs = crate::rotinas::prepared_routine_step_specs(now);
    let active_routine_step_keys: std::collections::HashSet<String> = routine_step_specs
        .iter()
        .map(|spec| spec.idempotency_key.clone())
        .collect();
    global_store().reconcile_routine_steps(&active_routine_step_keys);
    for spec in routine_step_specs {
        let _ = global_store().propose(spec, now);
    }
    let memory_specs = crate::proativo::memoria_hub::prepared_memory_confirmation_specs(now);
    let pending_memory_ids: std::collections::HashSet<String> = memory_specs
        .iter()
        .filter_map(|spec| match &spec.payload {
            PreparedPayload::ConfirmMemory { memory_id, .. } => Some(memory_id.clone()),
            _ => None,
        })
        .collect();
    global_store().reconcile_memory_confirmations(&pending_memory_ids);
    for spec in memory_specs {
        let _ = global_store().propose(spec, now);
    }
    for spec in crate::rotinas::sync_missed_routines_for_queue(now) {
        let _ = global_store().propose(spec, now);
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecuteOutcome {
    pub card: PreparedActionView,
    /// Rota sugerida para a UI abrir a etapa de confirmação (ex.: `"kanban"`, `"vigia"`).
    pub next_route: Option<String>,
}

/// Lista a fila unificada "Esperando você" (Hub e ilha grande).
#[tauri::command]
pub fn prepared_actions_list(window: WebviewWindow) -> Result<Vec<PreparedActionView>, String> {
    crate::window_guard::only_any(&window, &[crate::HUB_LABEL, crate::island::WINDOW_LABEL])?;
    let now = now_ms();
    sync_live_sources(now);
    let items = global_store().list(now);
    if window.label() == crate::HUB_LABEL {
        Ok(items)
    } else {
        Ok(items
            .into_iter()
            .filter(|item| item.kind != PreparedActionKind::ConfirmMemory)
            .collect())
    }
}

/// Executa o passo seguro de confirmação de uma ação preparada após validar o token de uso único.
/// Nunca envia e-mail ou WhatsApp sozinho; abre o cliente local, prepara rascunho para o Approval
/// Gate ou devolve a proposta de tarefa para confirmação explícita.
#[tauri::command]
pub async fn prepared_actions_execute(
    app: AppHandle,
    window: WebviewWindow,
    id: String,
    token: String,
    draft_override: Option<String>,
) -> Result<ExecuteOutcome, String> {
    crate::window_guard::only_any(&window, &[crate::HUB_LABEL, crate::island::WINDOW_LABEL])?;
    if id.len() > 64 || token.len() > 128 {
        return Err("pedido inválido".into());
    }
    let validated_override = match draft_override {
        Some(raw) => {
            if raw.chars().count() > MAX_DRAFT_CHARS {
                return Err("O rascunho ultrapassa o limite permitido.".into());
            }
            let cleaned = sanitize_draft_text(&raw, MAX_DRAFT_CHARS);
            if cleaned.is_empty() {
                return Err("Escreva o texto do rascunho antes de confirmar.".into());
            }
            Some(cleaned)
        }
        None => None,
    };
    let editado = validated_override.is_some();
    let now = now_ms();
    // Pausa global: o passo de rotina não gasta o token nem a chave, e o cartão segue em "Esperando você".
    if crate::proativo::pausa_global_ativa() && global_store().e_passo_de_rotina(&id) {
        return Err("O Lumen está em pausa. Nada foi executado.".into());
    }
    // Cartões de rotina (passo ou recuperação) chamam `begin_run` e cancelariam a resposta do chat
    // em andamento. Recusa antes do claim, como o agendador faz; o cartão segue em "Esperando você".
    if global_store().e_passo_de_rotina(&id)
        && app
            .try_state::<crate::mochi::MochiRuntime>()
            .is_some_and(|rt| rt.has_active_run())
    {
        return Err(
            "Há uma resposta do chat em andamento. Tente de novo quando ela terminar.".into(),
        );
    }
    let payload = global_store()
        .claim_for_execution_with_draft(&id, &token, validated_override.as_deref(), now)
        .map_err(|e| e.to_string())?;
    let source_notice_id = global_store().source_notice_id(&id);
    let origin_notice_key = origin_notice_key_for_execute(source_notice_id.as_deref(), &payload);

    let (outcome, message, target_ref, next_route) = match payload {
        PreparedPayload::OpenMailDraft {
            mail_card_id,
            draft,
            ..
        } => {
            if mail_card_id.starts_with("em-") {
                match crate::mail::nativo::followup::abrir_rascunho_thread(
                    &mail_card_id,
                    draft.as_deref(),
                )
                .await
                {
                    Ok(res) => {
                        if let Some(key) = origin_notice_key.as_deref() {
                            if crate::proativo::dismiss_notice_silently(key) {
                                let _ = app.emit_to(crate::HUB_LABEL, "proativo-changed", ());
                            }
                        }
                        (
                            CardState::Confirmed,
                            if res.note.trim().is_empty() {
                                "Rascunho salvo na sua conta pessoal para revisão. Nada foi enviado."
                                    .to_string()
                            } else {
                                res.note
                            },
                            Some(mail_card_id),
                            None,
                        )
                    }
                    Err(err) => (CardState::Failed, err, Some(mail_card_id), None),
                }
            } else {
                match crate::mail::quadro::open_reply_for_card(&mail_card_id, draft.as_deref())
                    .await
                {
                    Ok(()) => (
                        CardState::Confirmed,
                        "Rascunho aberto no seu cliente de e-mail para revisão. Nada foi enviado."
                            .to_string(),
                        Some(mail_card_id),
                        None,
                    ),
                    Err(err) => (CardState::Failed, err, Some(mail_card_id), None),
                }
            }
        }
        PreparedPayload::CreateTaskProposal { .. } => {
            return Err(PreparedActionError::TaskConfirmationRequired.to_string());
        }
        PreparedPayload::WhatsAppApprovalDraft {
            chat_id,
            draft,
            promise_id,
            ..
        } => match crate::proativo::stage_whatsapp_draft_for_approval(
            &chat_id,
            &draft,
            promise_id.as_deref(),
            now,
        ) {
            Ok(()) => {
                if let Some(key) = origin_notice_key.as_deref() {
                    if crate::proativo::dismiss_notice_silently(key) {
                        let _ = app.emit_to(crate::HUB_LABEL, "proativo-changed", ());
                    }
                }
                let _ = app.emit_to(crate::HUB_LABEL, "whatsapp-pessoal", ());
                let _ = app.emit_to(crate::island::WINDOW_LABEL, "whatsapp-pessoal", ());
                (
                    CardState::Confirmed,
                    "Rascunho preparado no quadro. Revise e clique em Aprovar para abrir o Approval Gate."
                        .to_string(),
                    Some(chat_id),
                    Some("kanban".to_string()),
                )
            }
            Err(err) => (CardState::Failed, err, Some(chat_id), None),
        },
        PreparedPayload::FollowUpDraft {
            chat_id,
            mail_card_id,
            draft,
            ..
        } => {
            if let Some(cid) = chat_id {
                match crate::proativo::stage_whatsapp_draft_for_approval(&cid, &draft, None, now) {
                    Ok(()) => {
                        if let Some(key) = origin_notice_key.as_deref() {
                            if crate::proativo::dismiss_notice_silently(key) {
                                let _ = app.emit_to(crate::HUB_LABEL, "proativo-changed", ());
                            }
                        }
                        let _ = app.emit_to(crate::HUB_LABEL, "whatsapp-pessoal", ());
                        let _ = app.emit_to(crate::island::WINDOW_LABEL, "whatsapp-pessoal", ());
                        (
                            CardState::Confirmed,
                            "Rascunho de cobrança preparado no quadro para o Approval Gate."
                                .to_string(),
                            Some(cid),
                            Some("kanban".to_string()),
                        )
                    }
                    Err(err) => (CardState::Failed, err, Some(cid), None),
                }
            } else if let Some(mid) = mail_card_id {
                if mid.starts_with("em-") {
                    let cobranca = match cobranca_email(editado) {
                        CobrancaEmail::Padrao => {
                            crate::mail::nativo::followup::cobrar_rascunho(&mid).await
                        }
                        CobrancaEmail::TextoEditado => {
                            crate::mail::nativo::followup::cobrar_rascunho_com_texto(
                                &mid,
                                Some(&draft),
                            )
                            .await
                        }
                    };
                    match cobranca {
                        Ok(res) => (
                            CardState::Confirmed,
                            if res.note.trim().is_empty() {
                                "Rascunho de cobrança salvo na conta pessoal para revisão. Nada foi enviado."
                                    .to_string()
                            } else {
                                res.note
                            },
                            Some(mid),
                            None,
                        ),
                        Err(err) => (CardState::Failed, err, Some(mid), None),
                    }
                } else {
                    match crate::mail::quadro::open_reply_for_card(&mid, Some(&draft)).await {
                        Ok(()) => (
                            CardState::Confirmed,
                            "Rascunho de cobrança aberto no cliente de e-mail. Nada foi enviado."
                                .to_string(),
                            Some(mid),
                            None,
                        ),
                        Err(err) => (CardState::Failed, err, Some(mid), None),
                    }
                }
            } else {
                (
                    CardState::Failed,
                    "Destino do rascunho não encontrado.".to_string(),
                    None,
                    None,
                )
            }
        }
        PreparedPayload::InspectTarget { target, route } => {
            if route == "external_url" {
                let cfg = crate::web::autorizacao::carregar_de(&crate::web::autorizacao::arquivo());
                match url_externa_para_abrir(&target, &cfg) {
                    Ok(url) => {
                        crate::platform::open_url(&url);
                        (
                            CardState::Confirmed,
                            "Fonte aberta no navegador.".to_string(),
                            Some(url),
                            None,
                        )
                    }
                    Err(motivo) => (CardState::Failed, motivo, None, None),
                }
            } else {
                (
                    CardState::Confirmed,
                    "Aberto para revisão.".to_string(),
                    Some(target),
                    Some(route),
                )
            }
        }
        PreparedPayload::RoutineStep {
            routine_id,
            routine_name,
            approved_fingerprint,
            step_index,
            escopo_gatilho,
            tool_id,
            arguments,
            ..
        } => {
            crate::rotinas::executar_passo_preparado(
                &app,
                routine_id,
                routine_name,
                approved_fingerprint,
                step_index,
                escopo_gatilho,
                tool_id,
                arguments,
            )
            .await
        }
        PreparedPayload::RoutineRecovery {
            routine_id,
            routine_name,
            approved_fingerprint,
            reason,
            ..
        } => {
            crate::rotinas::executar_recuperacao_rotina(
                &app,
                routine_id,
                routine_name,
                approved_fingerprint,
                reason,
            )
            .await
        }
        PreparedPayload::ConfirmMemory { memory_id, .. } => {
            match crate::proativo::memoria_hub::confirmar_no_app(&memory_id) {
                Ok(_) => (
                    CardState::Confirmed,
                    "Memória confirmada.".to_string(),
                    Some(memory_id),
                    None,
                ),
                Err(err) => (CardState::Failed, err, Some(memory_id), None),
            }
        }
        PreparedPayload::NewsletterCleanup { addresses, .. } => {
            match crate::mail::mail_unsubscribe_bulk(
                app.clone(),
                crate::mail::BulkUnsubscribeRequest {
                    addresses,
                    archive_messages: true,
                    mode: None,
                },
            )
            .await
            {
                Ok(res) => {
                    let msg = if res.archived_count > 0 {
                        format!(
                            "Limpeza concluída: {} remetente(s) processado(s) e {} mensagem(ns) arquivada(s). Você pode desfazer em E-mail → Newsletters.",
                            res.outcomes.len(),
                            res.archived_count
                        )
                    } else {
                        format!(
                            "Limpeza concluída para {} remetente(s). Você pode revisar ou desfazer em E-mail → Newsletters.",
                            res.outcomes.len()
                        )
                    };
                    (CardState::Confirmed, msg, res.undo_batch, None)
                }
                Err(err) => (CardState::Failed, err, None, None),
            }
        }
        PreparedPayload::AgendaProposal {
            proposal_id,
            proposal_token,
            title,
            date,
            time,
            duration_min,
            zone,
            complete,
            ..
        } => {
            if complete && !title.trim().is_empty() {
                if let (Some(date), Some(time)) = (date, time) {
                    let outcome = crate::agenda::confirm_proposal_from_queue(
                        &app,
                        crate::agenda::criar::CreateInput {
                            id: proposal_id.clone(),
                            token: proposal_token,
                            title,
                            date,
                            time,
                            duration_min,
                            zone,
                            guests: Vec::new(),
                            confirmed: true,
                            guests_confirmed: false,
                        },
                    )
                    .await;
                    if outcome.created.is_some() {
                        crate::proativo::dismiss_notice_silently(&format!(
                            "sug:agenda:{proposal_id}"
                        ));
                        let _ = app.emit_to(crate::HUB_LABEL, "proativo-changed", ());
                        (
                            CardState::Confirmed,
                            "Evento criado no Google Agenda após sua confirmação.".to_string(),
                            Some(proposal_id),
                            None,
                        )
                    } else {
                        if let Some(fresh_tok) = outcome.token {
                            global_store().refresh_agenda_proposal_token(&id, fresh_tok);
                        }
                        let err = outcome.error.unwrap_or_else(|| {
                            "Não foi possível criar o evento agora.".to_string()
                        });
                        (CardState::Failed, err, Some(proposal_id), None)
                    }
                } else {
                    if crate::proativo::dismiss_notice_silently(&format!(
                        "sug:agenda:{proposal_id}"
                    )) {
                        let _ = app.emit_to(crate::HUB_LABEL, "proativo-changed", ());
                    }
                    (
                        CardState::Confirmed,
                        "Abrindo proposta na Agenda para você completar.".to_string(),
                        Some(proposal_id),
                        Some("agenda".to_string()),
                    )
                }
            } else {
                if crate::proativo::dismiss_notice_silently(&format!("sug:agenda:{proposal_id}")) {
                    let _ = app.emit_to(crate::HUB_LABEL, "proativo-changed", ());
                }
                (
                    CardState::Confirmed,
                    "Abrindo proposta na Agenda para você completar.".to_string(),
                    Some(proposal_id),
                    Some("agenda".to_string()),
                )
            }
        }
    };

    let transient_failure = outcome == CardState::Failed
        && !message.contains("Nada foi aberto")
        && !message.contains("já foi executada")
        && !message.contains("Destino do rascunho não encontrado");
    let card = global_store()
        .finish_execution_with_rollback(
            &id,
            outcome,
            message,
            target_ref,
            transient_failure,
            now_ms(),
        )
        .map_err(|e| e.to_string())?;
    emit_changed(&app);
    Ok(ExecuteOutcome { card, next_route })
}

/// Registra uma ação preparada de integração na fila global respeitando o teto ativo e avisa a UI.
pub fn register_integration_action(app: &AppHandle, spec: PreparedActionSpec) -> bool {
    const MAX_ACTIVE_INTEGRATION_ACTIONS: usize = 8;
    match global_store().propose_integration_capped(spec, MAX_ACTIVE_INTEGRATION_ACTIONS, now_ms())
    {
        Ok(_) => {
            emit_changed(app);
            true
        }
        Err(_) => false,
    }
}

/// Dispensa uma ação preparada da fila "Esperando você" usando o token de uso único (ou diretamente se expirada).
#[tauri::command]
pub fn prepared_actions_dismiss(
    app: AppHandle,
    window: WebviewWindow,
    id: String,
    token: String,
) -> Result<PreparedActionView, String> {
    crate::window_guard::only_any(&window, &[crate::HUB_LABEL, crate::island::WINDOW_LABEL])?;
    if id.len() > 64 || token.len() > 128 {
        return Err("pedido inválido".into());
    }
    let now = now_ms();
    let effects = global_store()
        .dismiss_with_effects(&id, &token, now)
        .map_err(|e| e.to_string())?;
    if let Some((routine_id, step_index, escopo_gatilho)) = effects.routine_step {
        let escopo = (!escopo_gatilho.is_empty()).then_some(escopo_gatilho.as_str());
        crate::rotinas::dispensar_passo_pendente(&routine_id, step_index, escopo, now);
    }
    if let Some((proposal_id, proposal_token)) = effects.agenda_proposal {
        let _ = crate::agenda::dismiss_proposal_from_queue(&proposal_id, &proposal_token);
    }
    if let Some(origin_notice_key) = effects.origin_notice_key.as_deref() {
        if crate::proativo::dismiss_notice_silently(origin_notice_key) {
            let _ = app.emit_to(crate::HUB_LABEL, "proativo-changed", ());
        }
    }
    emit_changed(&app);
    Ok(effects.view)
}

/// Adia temporariamente uma ação preparada da fila "Esperando você" ("Depois") usando o token de
/// uso único. Mantém o cartão em `Awaiting`, persiste apenas hash opaco + prazo e registra `Adiou`.
#[tauri::command]
pub fn prepared_actions_snooze(
    app: AppHandle,
    window: WebviewWindow,
    id: String,
    token: String,
    duration_ms: Option<i64>,
) -> Result<PreparedActionView, String> {
    crate::window_guard::only_any(&window, &[crate::HUB_LABEL, crate::island::WINDOW_LABEL])?;
    if id.len() > 64 || token.len() > 128 {
        return Err("pedido inválido".into());
    }
    let now = now_ms();
    let duration = duration_ms.unwrap_or(politica::DEFAULT_SNOOZE_MS);
    let card = global_store()
        .snooze(&id, &token, duration, now)
        .map_err(|e| e.to_string())?;
    let sinal = crate::proativo::memoria_hub::sinal_adiamento(duration, now);
    let _ = crate::proativo::memoria_hub::registrar_inferencia_no_app(sinal, now);
    if card.source_notice_id.is_some() {
        let _ = app.emit_to(crate::HUB_LABEL, "proativo-changed", ());
    }
    emit_changed(&app);
    Ok(card)
}

/// Metadados de um cartão de e-mail aguardando ou expirado para repreparo de rascunho.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MailReprepareTarget {
    pub mail_card_id: String,
    pub source: ActionSource,
    pub kind: PreparedActionKind,
    pub draft: Option<String>,
}

fn requires_active_followup(target: &MailReprepareTarget) -> bool {
    target.source == ActionSource::Email || target.kind == PreparedActionKind::FollowUpDraft
}

/// Reprepara um rascunho de e-mail expirado na fila "Esperando você", renovando a validade de 24 h
/// e o token de uso único. Nunca envia e-mail automaticamente.
#[tauri::command]
pub async fn prepared_actions_reprepare(
    app: AppHandle,
    window: WebviewWindow,
    id: String,
) -> Result<PreparedActionView, String> {
    crate::window_guard::only_any(&window, &[crate::HUB_LABEL, crate::island::WINDOW_LABEL])?;
    if id.len() > 64 {
        return Err("pedido inválido".into());
    }
    let target = global_store()
        .mail_reprepare_target(&id, now_ms())
        .map_err(|e| e.to_string())?;
    let (draft, quota_state, expires_at_ms, now) = if target.mail_card_id.starts_with("em-") {
        let require_followup = requires_active_followup(&target);
        let refreshed = crate::mail::nativo::followup::repreparar_rascunho_thread(
            &target.mail_card_id,
            require_followup,
            target.draft.as_deref(),
        )
        .await?;
        let now = now_ms();
        (
            Some(refreshed),
            DraftQuotaState::Deterministic,
            Some(now.saturating_add(DRAFT_TTL_MS)),
            now,
        )
    } else {
        let prepared =
            crate::mail::quadro::prepare_draft_for_card(&app, &target.mail_card_id).await?;
        let quota_state = match prepared.status {
            "noQuota" => DraftQuotaState::NoQuota,
            "expired" => DraftQuotaState::Expired,
            _ => DraftQuotaState::Ready,
        };
        let now = now_ms();
        let expires_at_ms = prepared.draft_expires_at.or_else(|| {
            (quota_state == DraftQuotaState::Ready).then(|| now.saturating_add(DRAFT_TTL_MS))
        });
        (prepared.draft, quota_state, expires_at_ms, now)
    };
    let card = global_store()
        .apply_reprepared_mail_draft(&id, draft, quota_state, expires_at_ms, now)
        .map_err(|e| e.to_string())?;
    emit_changed(&app);
    Ok(card)
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfirmTaskOutcome {
    pub card: PreparedActionView,
    pub task: crate::tasks::model::TodoItem,
}

/// Valida o token de uso único, grava a tarefa proposta e só marca o cartão como `Confirmed`
/// quando a gravação tem sucesso. Em caso de falha, o token permanece válido para nova tentativa.
#[tauri::command]
pub fn prepared_actions_confirm_task(
    app: AppHandle,
    window: WebviewWindow,
    mgr: tauri::State<std::sync::Arc<crate::tasks::TaskManager>>,
    id: String,
    token: String,
    input: crate::tasks::ConfirmProposalInput,
) -> Result<ConfirmTaskOutcome, String> {
    crate::window_guard::only_any(&window, &[crate::HUB_LABEL, crate::island::WINDOW_LABEL])?;
    if id.len() > 64 || token.len() > 128 {
        return Err("pedido inválido".into());
    }
    let now = now_ms();
    let submitted_text = input.text.clone();
    let submitted_due_date = input.due_date.clone();
    let (card, task, was_edited) = global_store().confirm_task_with_diff_flag(
        &id,
        &token,
        now,
        Some((&submitted_text, submitted_due_date.as_deref())),
        || crate::tasks::confirm_proposal_with_manager(&app, &mgr, input),
        |item| Some(item.id.clone()),
    )?;
    let sinal = crate::proativo::memoria_hub::sinal_edicao_tarefa(was_edited, now);
    let _ = crate::proativo::memoria_hub::registrar_inferencia_no_app(sinal, now);
    if let Some(task_draft) = card.task_draft.as_ref() {
        if let (Some(note_id), Some(todo_id)) =
            (task_draft.note_id.as_deref(), task_draft.todo_id.as_deref())
        {
            let _ = crate::notes::link_todo_to_task(&app, note_id, todo_id, &task.id);
        }
    }
    emit_changed(&app);
    Ok(ConfirmTaskOutcome { card, task })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn url_externa_abre_site_publico_e_recusa_rede_local_bloqueio_e_endereco_invalido() {
        let cfg = crate::web::autorizacao::Config {
            ligado: true,
            dominios: vec!["lista.test".to_string()],
            bloqueios: vec!["bloqueado.test".to_string()],
            ..Default::default()
        };
        // Fora da lista e na lista abrem: o clique do dono vale para qualquer site público.
        assert!(url_externa_para_abrir("https://fora.test/pagina", &cfg).is_ok());
        assert!(url_externa_para_abrir("https://lista.test/", &cfg).is_ok());

        // Chave geral desligada recusa até um site da lista.
        let desligado = crate::web::autorizacao::Config {
            ligado: false,
            dominios: vec!["lista.test".to_string()],
            ..Default::default()
        };
        let motivo = url_externa_para_abrir("https://lista.test/", &desligado)
            .expect_err("com a chave geral desligada nada abre");
        assert!(motivo.contains("Nada foi aberto"));

        let recusados = [
            "https://127.0.0.1/",
            "http://192.168.0.10/",
            "https://localhost/",
            "https://bloqueado.test/",
            "https://sub.bloqueado.test/",
            "file:///C:/x",
            "javascript:alert(1)",
            "https://u:s@exemplo.test/",
        ];
        for alvo in recusados {
            let motivo =
                url_externa_para_abrir(alvo, &cfg).expect_err("endereço recusado não deve abrir");
            assert!(
                motivo.contains("Nada foi aberto"),
                "recusa sem 'Nada foi aberto' para {alvo}: {motivo}"
            );
        }
    }

    #[test]
    fn draft_full_keeps_line_breaks_and_only_exists_when_it_fits_the_edit_limit() {
        let store = PreparedActionStore::new();
        let now = 1_700_000_000_000;
        let mut spec = sample_spec("draft-full-1", Some(DRAFT_TTL_MS));
        spec.payload = PreparedPayload::OpenMailDraft {
            mail_card_id: "mail-1111222233334444".to_string(),
            sender: "Ana Sintética".to_string(),
            subject: "Orçamento".to_string(),
            draft: Some("Olá Ana,\n\nSegue o orçamento <anexo>.".to_string()),
        };
        let view = store.propose(spec, now).expect("propose");
        assert_eq!(
            view.draft_full.as_deref(),
            Some("Olá Ana,\n\nSegue o orçamento <anexo>.")
        );

        let mut longo = sample_spec("draft-full-2", Some(DRAFT_TTL_MS));
        longo.payload = PreparedPayload::OpenMailDraft {
            mail_card_id: "mail-1111222233334445".to_string(),
            sender: "Ana Sintética".to_string(),
            subject: "Orçamento".to_string(),
            draft: Some("a".repeat(MAX_DRAFT_CHARS + 1)),
        };
        let cortado = store.propose(longo, now).expect("propose longo");
        assert_eq!(cortado.draft_full, None);
        assert!(cortado.draft_preview.is_some());
    }

    #[test]
    fn edited_draft_is_delivered_with_line_breaks_and_angle_brackets_intact() {
        let store = PreparedActionStore::new();
        let now = 1_700_000_000_000;
        let view = store
            .propose(sample_spec("draft-edit-nl", Some(DRAFT_TTL_MS)), now)
            .expect("propose");
        let tok = view.decision_token.clone().expect("token");
        let payload = store
            .claim_for_execution_with_draft(
                &view.id,
                &tok,
                Some("Oi Ana,\r\n\r\nvalor < 5 > 3\u{0000}"),
                now + 10,
            )
            .expect("claim");
        match payload {
            PreparedPayload::OpenMailDraft { draft, .. } => {
                assert_eq!(draft.as_deref(), Some("Oi Ana,\n\nvalor < 5 > 3"));
            }
            other => panic!("unexpected payload: {other:?}"),
        }
    }

    #[test]
    fn cobranca_de_email_so_usa_o_texto_do_cartao_quando_houve_edicao() {
        assert_eq!(cobranca_email(false), CobrancaEmail::Padrao);
        assert_eq!(cobranca_email(true), CobrancaEmail::TextoEditado);
    }

    fn sample_spec(key: &str, ttl: Option<i64>) -> PreparedActionSpec {
        PreparedActionSpec {
            idempotency_key: key.to_string(),
            source: ActionSource::Email,
            kind: PreparedActionKind::OpenMailDraft,
            title: "Responder Ana Sintética".to_string(),
            context: "Assunto: Orçamento".to_string(),
            action_label: "Abrir rascunho".to_string(),
            quota_state: DraftQuotaState::Ready,
            ttl_ms: ttl,
            payload: PreparedPayload::OpenMailDraft {
                mail_card_id: "mail-1111222233334444".to_string(),
                sender: "Ana Sintética".to_string(),
                subject: "Orçamento".to_string(),
                draft: Some("Olá Ana, confirmo o recebimento.".to_string()),
            },
            policy_target: None,
        }
    }

    #[test]
    fn one_time_token_rejects_double_click_replay_and_mismatch() {
        let store = PreparedActionStore::new();
        let now = 1_700_000_000_000;
        let view = store
            .propose(sample_spec("mail:1", Some(DRAFT_TTL_MS)), now)
            .expect("propose");
        let tok = view.decision_token.clone().expect("token");

        // Token errado ou vazio não consome o cartão.
        assert_eq!(
            store.claim_for_execution(&view.id, "wrong-token", now),
            Err(PreparedActionError::TokenMismatch)
        );
        assert_eq!(
            store.claim_for_execution(&view.id, "", now),
            Err(PreparedActionError::TokenMismatch)
        );

        // Primeiro clique válido passa e gasta o token.
        assert!(store.claim_for_execution(&view.id, &tok, now).is_ok());

        // Segundo clique / replay com o mesmo token falha.
        assert_eq!(
            store.claim_for_execution(&view.id, &tok, now),
            Err(PreparedActionError::AlreadyDecided)
        );

        let closed = store
            .finish_execution(&view.id, CardState::Confirmed, "ok".into(), None, now + 5)
            .expect("finish");
        assert_eq!(closed.state, CardState::Confirmed);
        assert!(closed.decision_token.is_none());
        assert!(closed.receipt.is_some());
    }

    #[test]
    fn drafts_expire_after_24_hours_and_cannot_execute() {
        let store = PreparedActionStore::new();
        let t0 = 1_700_000_000_000;
        let view = store
            .propose(sample_spec("mail:ttl", Some(DRAFT_TTL_MS)), t0)
            .expect("propose");
        let tok = view.decision_token.clone().expect("token");
        assert_eq!(view.expires_at_ms, Some(t0 + DRAFT_TTL_MS));

        // 24h exatas: expirado e não pode executar, mas mantém o recibo expirado na lista
        // para o dono poder clicar em "Preparar novo rascunho" ou "Dispensar".
        let t_exp = t0 + DRAFT_TTL_MS;
        assert_eq!(
            store.claim_for_execution(&view.id, &tok, t_exp),
            Err(PreparedActionError::Expired)
        );
        let listed = store.list(t_exp);
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].state, CardState::Expired);
        assert_eq!(listed[0].quota_state, DraftQuotaState::Expired);
        assert!(listed[0].decision_token.is_none());
        assert!(listed[0].draft_preview.is_none());
        assert!(listed[0].receipt.is_some());
    }

    #[test]
    fn dismiss_consumes_token_and_prevents_subsequent_execution() {
        let store = PreparedActionStore::new();
        let now = 1_700_000_000_000;
        let view = store
            .propose(sample_spec("mail:dismiss", Some(DRAFT_TTL_MS)), now)
            .expect("propose");
        let tok = view.decision_token.clone().expect("token");

        let denied = store.dismiss(&view.id, &tok, now + 10).expect("dismiss");
        assert_eq!(denied.state, CardState::Denied);
        assert!(denied.decision_token.is_none());
        assert_eq!(
            store.claim_for_execution(&view.id, &tok, now + 20),
            Err(PreparedActionError::AlreadyDecided)
        );
    }

    #[test]
    fn dismiss_allows_expired_records_both_card_state_and_quota_state() {
        let store = PreparedActionStore::new();
        let t0 = 1_700_000_000_000;

        // Caso 1: cartão que expirou por TTL (CardState::Expired, sem token).
        let view1 = store
            .propose(sample_spec("mail:exp1", Some(DRAFT_TTL_MS)), t0)
            .expect("propose");
        let t_exp = t0 + DRAFT_TTL_MS;
        let denied1 = store
            .dismiss(&view1.id, "", t_exp)
            .expect("dismiss expired");
        assert_eq!(denied1.state, CardState::Denied);
        assert!(denied1.receipt.is_some());
        assert!(store.list(t_exp).is_empty());

        // Caso 2: cartão emitido já com DraftQuotaState::Expired e ttl_ms: None.
        let mut exp_spec = sample_spec("mail:exp2", None);
        exp_spec.quota_state = DraftQuotaState::Expired;
        let view2 = store.propose(exp_spec, t0).expect("propose quota expired");
        let tok2 = view2.decision_token.clone().expect("token");
        let denied2 = store
            .dismiss(&view2.id, &tok2, t0 + 10)
            .expect("dismiss quota expired");
        assert_eq!(denied2.state, CardState::Denied);
        assert!(store.list(t0 + 20).is_empty());

        // Não ressuscita no próximo propose da mesma chave na sessão.
        assert_eq!(
            store.propose(sample_spec("mail:exp2", None), t0 + 30),
            Err(PreparedActionError::AlreadyExecuted)
        );
    }

    #[test]
    fn reprepare_restores_expired_mail_draft_to_awaiting_with_fresh_token_and_ttl() {
        let store = PreparedActionStore::new();
        let t0 = 1_700_000_000_000;
        let view = store
            .propose(sample_spec("mail:reprep", Some(DRAFT_TTL_MS)), t0)
            .expect("propose");
        let old_token = view.decision_token.clone().expect("old token");

        let t_exp = t0 + DRAFT_TTL_MS;
        let mail_id = store
            .mail_card_id(&view.id, t_exp)
            .expect("mail_card_id on expired");
        assert_eq!(mail_id, "mail-1111222233334444");

        let refreshed = store
            .apply_reprepared_mail_draft(
                &view.id,
                Some("Novo rascunho atualizado.".to_string()),
                DraftQuotaState::Ready,
                Some(t_exp + DRAFT_TTL_MS),
                t_exp,
            )
            .expect("apply_reprepared");
        assert_eq!(refreshed.state, CardState::Awaiting);
        assert_eq!(refreshed.quota_state, DraftQuotaState::Ready);
        assert_eq!(refreshed.expires_at_ms, Some(t_exp + DRAFT_TTL_MS));
        assert_eq!(
            refreshed.draft_preview.as_deref(),
            Some("Novo rascunho atualizado.")
        );
        assert!(refreshed.receipt.is_none());
        let new_token = refreshed.decision_token.clone().expect("new token");
        assert_ne!(new_token, old_token);

        // Novo token funciona para executar.
        assert!(store
            .claim_for_execution(&view.id, &new_token, t_exp + 1_000)
            .is_ok());
    }

    #[test]
    fn confirm_task_preserves_token_on_persistence_failure_and_succeeds_on_retry() {
        let store = PreparedActionStore::new();
        let now = 1_700_000_000_000;
        let spec = PreparedActionSpec {
            idempotency_key: "promise:task:1".to_string(),
            source: ActionSource::Promise,
            kind: PreparedActionKind::CreateTaskProposal,
            title: "Enviar contrato".to_string(),
            context: "Promessa para Ana".to_string(),
            action_label: "Criar tarefa".to_string(),
            quota_state: DraftQuotaState::Deterministic,
            ttl_ms: None,
            payload: PreparedPayload::CreateTaskProposal {
                task: TaskDraftPayload {
                    title: "Enviar contrato".to_string(),
                    due_date: Some("2026-12-20".to_string()),
                    date_note: None,
                    note_id: Some("nota-1".to_string()),
                    todo_id: Some("todo-1".to_string()),
                },
            },
            policy_target: None,
        };
        let view = store.propose(spec, now).expect("propose");
        let tok = view.decision_token.clone().expect("token");

        // Primeira tentativa falha na persistência: cartão continua Awaiting e token continua válido.
        let err = store.confirm_task_with(
            &view.id,
            &tok,
            now + 5,
            || Err::<String, String>("disco cheio".to_string()),
            |_| None,
        );
        assert_eq!(err, Err("disco cheio".to_string()));
        let listed = store.list(now + 6);
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].state, CardState::Awaiting);
        assert_eq!(listed[0].decision_token.as_deref(), Some(tok.as_str()));

        // Segunda tentativa com o mesmo token tem sucesso e consome o token.
        let (confirmed, saved_id) = store
            .confirm_task_with(
                &view.id,
                &tok,
                now + 10,
                || Ok::<String, String>("task-42".to_string()),
                |id| Some(id.clone()),
            )
            .expect("retry succeeds");
        assert_eq!(saved_id, "task-42");
        assert_eq!(confirmed.state, CardState::Confirmed);
        assert!(confirmed.decision_token.is_none());
        assert_eq!(
            confirmed
                .receipt
                .as_ref()
                .and_then(|r| r.target_ref.as_deref()),
            Some("task-42")
        );

        // Terceira tentativa com o mesmo token falha como já decidida.
        assert!(store
            .confirm_task_with(
                &view.id,
                &tok,
                now + 15,
                || Ok::<String, String>("task-43".to_string()),
                |id| Some(id.clone()),
            )
            .is_err());
    }

    fn temp_state_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "lumen-pa-{tag}-{}-{}",
            std::process::id(),
            random_hex(4).unwrap_or_else(|_| "0000".to_string())
        ));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    fn sample_promise_whatsapp_spec(key: &str, chat_id: &str) -> PreparedActionSpec {
        PreparedActionSpec {
            idempotency_key: key.to_string(),
            source: ActionSource::Promise,
            kind: PreparedActionKind::WhatsAppApprovalDraft,
            title: "Promessa para Bruno Sintético".to_string(),
            context: "Enviar relatório confidencial".to_string(),
            action_label: "Preparar resposta".to_string(),
            quota_state: DraftQuotaState::Deterministic,
            ttl_ms: Some(DRAFT_TTL_MS),
            payload: PreparedPayload::WhatsAppApprovalDraft {
                chat_id: chat_id.to_string(),
                contact: "Bruno Sintético".to_string(),
                draft: "Olá Bruno, segue o relatório.".to_string(),
                promise_id: Some("pr-1".to_string()),
            },
            policy_target: None,
        }
    }

    #[test]
    fn persisted_decision_keys_survive_reload_prune_by_ttl_and_contain_no_plaintext() {
        let dir = temp_state_dir("persist");
        let policy = std::sync::Arc::new(Mutex::new(politica::PolicyState::default()));
        let t0 = 1_700_000_000_000;

        {
            let store = PreparedActionStore::with_test_policy(Some(dir.clone()), policy.clone());
            let mail_view = store
                .propose(
                    sample_spec("email:reply:segredo-orcamento", Some(DRAFT_TTL_MS)),
                    t0,
                )
                .expect("propose mail");
            let mail_tok = mail_view.decision_token.clone().expect("mail tok");
            store
                .dismiss(&mail_view.id, &mail_tok, t0 + 10)
                .expect("dismiss mail");

            let prom_view = store
                .propose(
                    sample_promise_whatsapp_spec(
                        "promise:reply:segredo-contrato",
                        "0123456789abcdef",
                    ),
                    t0,
                )
                .expect("propose promise");
            let prom_tok = prom_view.decision_token.clone().expect("prom tok");
            store
                .claim_for_execution(&prom_view.id, &prom_tok, t0 + 20)
                .expect("claim promise");
            store
                .finish_execution(
                    &prom_view.id,
                    CardState::Confirmed,
                    "ok".into(),
                    None,
                    t0 + 30,
                )
                .expect("finish promise");
        }

        // Arquivo em disco contém apenas hashes opacos, nunca texto livre nem chave bruta.
        let raw = std::fs::read_to_string(dir.join(STATE_FILE_NAME)).expect("state file");
        for forbidden in [
            "Ana",
            "Bruno",
            "Orçamento",
            "segredo",
            "orcamento",
            "contrato",
            "relatório",
            "email:reply:",
            "promise:reply:",
        ] {
            assert!(
                !raw.contains(forbidden),
                "prepared-actions-state.json vazou texto livre: {forbidden}"
            );
        }
        assert!(raw.contains("pa-"));

        // Novo store (simulando reinício + sync_live_sources) bloqueia re-proposta de ambos.
        let reloaded = PreparedActionStore::with_test_policy(Some(dir.clone()), policy.clone());
        assert_eq!(
            reloaded.propose(
                sample_spec("email:reply:segredo-orcamento", Some(DRAFT_TTL_MS)),
                t0 + 1_000
            ),
            Err(PreparedActionError::AlreadyExecuted)
        );
        assert_eq!(
            reloaded.propose(
                sample_promise_whatsapp_spec("promise:reply:segredo-contrato", "0123456789abcdef"),
                t0 + 1_000
            ),
            Err(PreparedActionError::AlreadyExecuted)
        );
        assert!(reloaded.list(t0 + 1_000).is_empty());

        // Após a janela de TTL de 30 dias, as chaves antigas são podadas.
        let after_ttl = t0 + DECISION_KEY_TTL_MS + 1_000;
        assert!(reloaded
            .propose(
                sample_spec("email:reply:segredo-orcamento", Some(DRAFT_TTL_MS)),
                after_ttl
            )
            .is_ok());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn expire_due_records_pulou_and_keeps_expired_receipts_ordered_until_dismissed_or_reprepared() {
        let policy = std::sync::Arc::new(Mutex::new(politica::PolicyState::default()));
        let store = PreparedActionStore::with_test_policy(None, policy.clone());
        let t0 = 1_700_000_000_000;

        // 1) Cartão confirmado (mais antigo).
        let confirmed_view = store
            .propose(sample_spec("mail:confirmed", None), t0)
            .expect("propose confirmed");
        let confirmed_tok = confirmed_view.decision_token.clone().expect("tok");
        store
            .claim_for_execution(&confirmed_view.id, &confirmed_tok, t0 + 5)
            .expect("claim");
        store
            .finish_execution(
                &confirmed_view.id,
                CardState::Confirmed,
                "ok".into(),
                None,
                t0 + 10,
            )
            .expect("finish");

        // 2) Cartão que vai expirar em 24h.
        let exp_view = store
            .propose(sample_spec("mail:expiring", Some(DRAFT_TTL_MS)), t0 + 100)
            .expect("propose expiring");

        // 3) Cartão ainda aguardando (sem TTL).
        let awaiting_view = store
            .propose(sample_spec("mail:awaiting", None), t0 + 200)
            .expect("propose awaiting");

        // Em t_exp, exp_view vira Expired, registra Outcome::Pulou e aparece entre Awaiting e Confirmed.
        let t_exp = t0 + 100 + DRAFT_TTL_MS;
        let listed = store.list(t_exp);
        assert_eq!(listed.len(), 3);
        assert_eq!(listed[0].id, awaiting_view.id);
        assert_eq!(listed[0].state, CardState::Awaiting);
        assert_eq!(listed[1].id, exp_view.id);
        assert_eq!(listed[1].state, CardState::Expired);
        assert!(listed[1].decision_token.is_none());
        assert!(listed[1].draft_preview.is_none());
        assert_eq!(listed[2].id, confirmed_view.id);
        assert_eq!(listed[2].state, CardState::Confirmed);

        {
            let p = policy.lock().unwrap();
            assert!(
                p.entries.iter().all(|e| e.outcome != Outcome::Pulou),
                "Outcome::Pulou não entra no anel de engajamento"
            );
            assert_eq!(p.skip_counts.get(&AlertType::Mail).copied(), Some(1));
            let summary = p.outcome_summary_7d(t_exp, "America/Sao_Paulo");
            assert_eq!(
                summary.by_type.get(&AlertType::Mail).map(|c| c.pulou),
                Some(1)
            );
        }

        // Re-propor a mesma chave (sync_live_sources) não duplica o recibo expirado.
        let dedup = store
            .propose(sample_spec("mail:expiring", Some(DRAFT_TTL_MS)), t_exp + 10)
            .expect("dedup expired");
        assert_eq!(dedup.id, exp_view.id);
        assert_eq!(dedup.state, CardState::Expired);
        assert_eq!(store.list(t_exp + 10).len(), 3);

        // Após a janela limitada de recibo expirado, sai da listagem.
        let after_window = t_exp + EXPIRED_RECEIPT_WINDOW_MS;
        let listed_after = store.list(after_window);
        assert_eq!(listed_after.len(), 2);
        assert!(listed_after.iter().all(|c| c.id != exp_view.id));

        // Repreparar restaura para Awaiting com novo token.
        let refreshed = store
            .apply_reprepared_mail_draft(
                &exp_view.id,
                Some("Rascunho renovado".to_string()),
                DraftQuotaState::Ready,
                Some(t_exp + 20 + DRAFT_TTL_MS),
                t_exp + 20,
            )
            .expect("reprepare");
        assert_eq!(refreshed.state, CardState::Awaiting);
        assert!(refreshed.decision_token.is_some());
    }

    #[test]
    fn actions_record_expected_policy_alert_type_target_hash_and_outcomes() {
        let policy = std::sync::Arc::new(Mutex::new(politica::PolicyState::default()));
        let store = PreparedActionStore::with_test_policy(None, policy.clone());
        let now = 1_700_000_000_000;

        // 1) Execute (Email -> AlertType::Mail, Outcome::Clicou)
        let mail = store
            .propose(sample_spec("mail:exec", Some(DRAFT_TTL_MS)), now)
            .expect("propose mail");
        let mail_tok = mail.decision_token.clone().expect("tok");
        store
            .claim_for_execution(&mail.id, &mail_tok, now + 1)
            .expect("claim");
        store
            .finish_execution(&mail.id, CardState::Confirmed, "ok".into(), None, now + 2)
            .expect("finish");

        // 2) Dismiss (PreMeeting + FollowUpDraft -> AlertType::FollowUp, Outcome::Dispensou)
        let chat_hex = "abcdef0123456789";
        let fu_spec = PreparedActionSpec {
            idempotency_key: "before:wa-cobrar:sync:1".to_string(),
            source: ActionSource::PreMeeting,
            kind: PreparedActionKind::FollowUpDraft,
            title: "Cobrar antes da reunião".to_string(),
            context: "Sem retorno".to_string(),
            action_label: "Cobrar".to_string(),
            quota_state: DraftQuotaState::Deterministic,
            ttl_ms: Some(DRAFT_TTL_MS),
            payload: PreparedPayload::FollowUpDraft {
                chat_id: Some(chat_hex.to_string()),
                mail_card_id: None,
                contact: "Carlos Sintético".to_string(),
                draft: "Tudo certo?".to_string(),
            },
            policy_target: None,
        };
        let fu = store.propose(fu_spec, now + 3).expect("propose fu");
        let fu_tok = fu.decision_token.clone().expect("tok");
        store.dismiss(&fu.id, &fu_tok, now + 4).expect("dismiss fu");

        // 3) Reprepare (Email -> AlertType::Mail, Outcome::Clicou)
        let rep = store
            .propose(sample_spec("mail:rep", Some(DRAFT_TTL_MS)), now + 5)
            .expect("propose rep");
        store
            .apply_reprepared_mail_draft(
                &rep.id,
                Some("Novo texto".into()),
                DraftQuotaState::Ready,
                Some(now + 6 + DRAFT_TTL_MS),
                now + 6,
            )
            .expect("reprepare");

        // 4) Confirm task (ScheduledCheck -> AlertType::Instrucao, Outcome::Clicou)
        let task_spec = PreparedActionSpec {
            idempotency_key: "check:inst-1:abc".to_string(),
            source: ActionSource::ScheduledCheck,
            kind: PreparedActionKind::CreateTaskProposal,
            title: "Revisar relatório".to_string(),
            context: "Checagem agendada".to_string(),
            action_label: "Criar tarefa".to_string(),
            quota_state: DraftQuotaState::Ready,
            ttl_ms: None,
            payload: PreparedPayload::CreateTaskProposal {
                task: TaskDraftPayload {
                    title: "Revisar relatório".to_string(),
                    due_date: None,
                    date_note: None,
                    note_id: None,
                    todo_id: None,
                },
            },
            policy_target: None,
        };
        let task_card = store.propose(task_spec, now + 7).expect("propose task");
        let task_tok = task_card.decision_token.clone().expect("tok");
        store
            .confirm_task_with_diff(
                &task_card.id,
                &task_tok,
                now + 8,
                Some(("Revisar relatório", None)),
                || Ok::<String, String>("t-1".into()),
                |id| Some(id.clone()),
            )
            .expect("confirm task");

        let p = policy.lock().unwrap();
        assert_eq!(p.entries.len(), 4);
        assert_eq!(p.entries[0].alert_type, AlertType::Mail);
        assert_eq!(p.entries[0].outcome, Outcome::Clicou);
        assert_eq!(
            p.entries[0].target_hash.as_deref(),
            Some(hash_id("tg", "mail-1111222233334444").as_str())
        );

        assert_eq!(p.entries[1].alert_type, AlertType::FollowUp);
        assert_eq!(p.entries[1].outcome, Outcome::Dispensou);
        assert_eq!(p.entries[1].target_hash.as_deref(), Some(chat_hex));

        assert_eq!(p.entries[2].alert_type, AlertType::Mail);
        assert_eq!(p.entries[2].outcome, Outcome::Clicou);

        assert_eq!(p.entries[3].alert_type, AlertType::Instrucao);
        assert_eq!(p.entries[3].outcome, Outcome::Clicou);
        assert_eq!(
            p.entries[3].target_hash.as_deref(),
            Some(hash_id("tg", "check:inst-1:abc").as_str())
        );
    }

    #[test]
    fn propose_and_list_suppress_cards_blocked_by_policy_mute_or_backoff() {
        let policy = std::sync::Arc::new(Mutex::new(politica::PolicyState::default()));
        let store = PreparedActionStore::with_test_policy(None, policy.clone());
        let now = 1_700_000_000_000;
        let muted_chat = "0123456789abcdef";

        // Cartão proposto antes do silêncio aparece na lista; ao silenciar a conversa, some da lista.
        let card = store
            .propose(
                sample_promise_whatsapp_spec("promise:chat:1", muted_chat),
                now,
            )
            .expect("propose before mute");
        assert_eq!(store.list(now).len(), 1);

        policy.lock().unwrap().mute_chat(muted_chat, now + 1);
        assert!(store.list(now + 2).is_empty());
        assert_eq!(
            store.propose(
                sample_promise_whatsapp_spec("promise:chat:2", muted_chat),
                now + 2
            ),
            Err(PreparedActionError::Blocked)
        );

        // Remover a regra libera novamente a visualização na lista.
        let rule_id = policy
            .lock()
            .unwrap()
            .rules
            .first()
            .map(|r| r.id.clone())
            .expect("mute rule");
        policy.lock().unwrap().delete_rule(&rule_id, now + 3);
        let listed = store.list(now + 4);
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, card.id);

        // 3 dispensas seguidas em Email ativam backoff e bloqueiam novas propostas de e-mail.
        for i in 0..politica::BACKOFF_THRESHOLD {
            let v = store
                .propose(
                    sample_spec(&format!("mail:bk:{i}"), Some(DRAFT_TTL_MS)),
                    now + 10 + i as i64,
                )
                .expect("propose mail for backoff");
            let tok = v.decision_token.clone().expect("tok");
            store
                .dismiss(&v.id, &tok, now + 20 + i as i64)
                .expect("dismiss mail");
        }
        assert_eq!(
            store.propose(
                sample_spec("mail:bk:blocked", Some(DRAFT_TTL_MS)),
                now + 100
            ),
            Err(PreparedActionError::Blocked)
        );
    }

    #[test]
    fn confirm_task_tracks_edits_vs_as_is_without_persisting_plaintext() {
        let dir = temp_state_dir("task-edits");
        let policy = std::sync::Arc::new(Mutex::new(politica::PolicyState::default()));
        let now = 1_700_000_000_000;

        let make_task_spec = |key: &str, title: &str, due: Option<&str>| PreparedActionSpec {
            idempotency_key: key.to_string(),
            source: ActionSource::Promise,
            kind: PreparedActionKind::CreateTaskProposal,
            title: title.to_string(),
            context: "Promessa sintética".to_string(),
            action_label: "Criar tarefa".to_string(),
            quota_state: DraftQuotaState::Deterministic,
            ttl_ms: None,
            payload: PreparedPayload::CreateTaskProposal {
                task: TaskDraftPayload {
                    title: title.to_string(),
                    due_date: due.map(str::to_string),
                    date_note: None,
                    note_id: None,
                    todo_id: None,
                },
            },
            policy_target: None,
        };

        {
            let store = PreparedActionStore::with_test_policy(Some(dir.clone()), policy.clone());

            // 1) Confirmada como proposta (mesmo título/data com espaços extras).
            let c1 = store
                .propose(
                    make_task_spec(
                        "promise:task:as-is",
                        "Enviar proposta secreta",
                        Some("2026-12-20"),
                    ),
                    now,
                )
                .expect("propose c1");
            let t1 = c1.decision_token.clone().expect("t1");
            store
                .confirm_task_with_diff(
                    &c1.id,
                    &t1,
                    now + 1,
                    Some(("  Enviar proposta secreta ", Some("2026-12-20"))),
                    || Ok::<String, String>("task-1".into()),
                    |id| Some(id.clone()),
                )
                .expect("confirm as-is");
            assert_eq!(store.task_confirm_counts(), (0, 1));

            // 2) Confirmada com edição de título/data.
            let c2 = store
                .propose(
                    make_task_spec(
                        "promise:task:edited",
                        "Ligar para cliente confidencial",
                        None,
                    ),
                    now + 2,
                )
                .expect("propose c2");
            let t2 = c2.decision_token.clone().expect("t2");
            store
                .confirm_task_with_diff(
                    &c2.id,
                    &t2,
                    now + 3,
                    Some((
                        "Ligar para cliente confidencial revisado",
                        Some("2026-12-22"),
                    )),
                    || Ok::<String, String>("task-2".into()),
                    |id| Some(id.clone()),
                )
                .expect("confirm edited");
            assert_eq!(store.task_confirm_counts(), (1, 1));
        }

        // Nenhum texto da tarefa aparece no arquivo persistido.
        let raw = std::fs::read_to_string(dir.join(STATE_FILE_NAME)).expect("state file");
        for forbidden in [
            "proposta",
            "secreta",
            "cliente",
            "confidencial",
            "2026-12-20",
            "2026-12-22",
        ] {
            assert!(
                !raw.contains(forbidden),
                "prepared-actions-state.json vazou texto de tarefa: {forbidden}"
            );
        }

        // Contadores sobrevivem ao recarregamento.
        let reloaded = PreparedActionStore::with_test_policy(Some(dir.clone()), policy);
        assert_eq!(reloaded.task_confirm_counts(), (1, 1));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn daily_briefing_source_serializes_as_snake_case() {
        let serialized = serde_json::to_string(&ActionSource::DailyBriefing).unwrap();
        assert_eq!(serialized, "\"daily_briefing\"");
        let parsed: ActionSource = serde_json::from_str(&serialized).unwrap();
        assert_eq!(parsed, ActionSource::DailyBriefing);
    }

    #[test]
    fn this_file_never_logs_bodies_or_drafts_and_never_auto_sends() {
        let code = include_str!("prepared_actions.rs")
            .split("#[cfg(test)]")
            .next()
            .unwrap();
        for forbidden in [
            "log::line",
            "println!",
            "eprintln!",
            "dbg!",
            "send_script",
            "compose.send",
            "mail.send",
            ".Send(",
        ] {
            assert!(
                !code.contains(forbidden),
                "forbidden token found: {forbidden}"
            );
        }
    }

    fn spec_passo_de_rotina(chave: &str, escopo: &str) -> PreparedActionSpec {
        PreparedActionSpec {
            idempotency_key: chave.to_string(),
            source: ActionSource::ScheduledCheck,
            kind: PreparedActionKind::RoutineStep,
            title: "Rotina sintética — passo 2".to_string(),
            context: "t_medio: Ação de teste".to_string(),
            action_label: "Confirmar passo".to_string(),
            quota_state: DraftQuotaState::Deterministic,
            ttl_ms: Some(DRAFT_TTL_MS),
            payload: PreparedPayload::RoutineStep {
                routine_id: "rt-r".to_string(),
                routine_name: "Rotina sintética".to_string(),
                approved_fingerprint: "fp-r".to_string(),
                step_index: 1,
                escopo_gatilho: escopo.to_string(),
                tool_id: "t_medio".to_string(),
                arguments: serde_json::json!({ "etiqueta": "s" }),
                risk: crate::mochi::registry::RiskLevel::Medium,
                summary: "Ação de teste".to_string(),
                resumos: Vec::new(),
                remaining_steps: Vec::new(),
            },
            policy_target: None,
        }
    }

    #[test]
    fn passo_de_rotina_confirmado_nao_repete_depois_de_reabrir() {
        let dir = std::env::temp_dir().join(format!(
            "lumen-pa-rotina-reabrir-{}",
            random_hex(6).expect("random")
        ));
        let _ = std::fs::create_dir_all(&dir);
        let t0 = 1_700_000_000_000;
        let chave = "routine_step:rt-r:2026-12-18:1";
        let store = PreparedActionStore::with_test_dir(dir.clone());
        let view = store
            .propose(spec_passo_de_rotina(chave, "2026-12-18"), t0)
            .expect("propose");
        let tok = view.decision_token.clone().expect("token");
        store
            .claim_for_execution(&view.id, &tok, t0 + 1_000)
            .expect("claim grava a chave antes do passo");
        drop(store);

        // App reiniciado com o ponto de retomada ainda em rotinas.json: o cartão não volta.
        let reaberto = PreparedActionStore::with_test_dir(dir.clone());
        assert_eq!(
            reaberto
                .propose(spec_passo_de_rotina(chave, "2026-12-18"), t0 + 2_000)
                .err(),
            Some(PreparedActionError::AlreadyExecuted)
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn passo_de_rotina_em_pausa_fica_em_esperando_sem_gastar_token() {
        let dir = std::env::temp_dir().join(format!(
            "lumen-pa-rotina-pausa-{}",
            random_hex(6).expect("random")
        ));
        let _ = std::fs::create_dir_all(&dir);
        let t0 = 1_700_000_000_000;
        let store = PreparedActionStore::with_test_dir(dir.clone());
        let view = store
            .propose(
                spec_passo_de_rotina("routine_step:rt-r:2026-12-18:1", "2026-12-18"),
                t0,
            )
            .expect("propose");
        assert!(store.e_passo_de_rotina(&view.id));
        assert!(!store.e_passo_de_rotina("pa_inexistente"));
        // A recusa em pausa não chama claim: o token segue valendo depois de religar.
        let tok = view.decision_token.clone().expect("token");
        assert!(store
            .claim_for_execution(&view.id, &tok, t0 + 1_000)
            .is_ok());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn routine_step_deduplicates_expires_in_24h_and_sanitizes_without_exposing_raw_args() {
        let store = PreparedActionStore::new();
        let t0 = 1_700_000_000_000;
        let spec = PreparedActionSpec {
            idempotency_key: "routine_step:rt-abc:2026-12-18:1".to_string(),
            source: ActionSource::ScheduledCheck,
            kind: PreparedActionKind::RoutineStep,
            title: "Revisão <script>\nmatinal — passo 2".to_string(),
            context: "Concluir tarefa pendente".to_string(),
            action_label: "Confirmar passo".to_string(),
            quota_state: DraftQuotaState::Deterministic,
            ttl_ms: Some(DRAFT_TTL_MS),
            payload: PreparedPayload::RoutineStep {
                routine_id: "rt-abc".to_string(),
                routine_name: "Revisão <script>\nmatinal".to_string(),
                approved_fingerprint: "fp-123".to_string(),
                step_index: 1,
                escopo_gatilho: "2026-12-18".to_string(),
                tool_id: "tarefas_concluir".to_string(),
                arguments: serde_json::json!({ "id": "segredo-interno-42" }),
                risk: crate::mochi::registry::RiskLevel::Medium,
                summary: "Marcar tarefa como concluída".to_string(),
                resumos: vec!["tarefas_buscar: 1 tarefa(s) (Pagar conta).".to_string()],
                remaining_steps: vec!["orbit_complete".to_string()],
            },
            policy_target: None,
        };

        let first = store.propose(spec.clone(), t0).expect("propose first");
        let dup = store.propose(spec, t0 + 1_000).expect("propose dedup");
        assert_eq!(first.id, dup.id);
        assert_eq!(first.kind, PreparedActionKind::RoutineStep);
        assert_eq!(first.expires_at_ms, Some(t0 + DRAFT_TTL_MS));
        let rs = first.routine_step.as_ref().expect("routine_step view");
        assert_eq!(rs.step_number, 2);
        assert_eq!(rs.tool_id, "tarefas_concluir");
        assert_eq!(rs.risk, crate::mochi::registry::RiskLevel::Medium);
        assert_eq!(rs.remaining_count, 1);
        assert!(!rs.routine_name.contains('\n'));
        assert!(!rs.routine_name.contains("<script>"));
        let serialized = serde_json::to_string(&first).expect("serialize view");
        assert!(!serialized.contains("segredo-interno-42"));

        // Expiração após 24h impede execução.
        let tok = first.decision_token.clone().expect("token");
        assert_eq!(
            store.claim_for_execution(&first.id, &tok, t0 + DRAFT_TTL_MS),
            Err(PreparedActionError::Expired)
        );
    }

    #[test]
    fn routine_recovery_deduplicates_sanitizes_and_invalidates_on_routine_edit() {
        let store = PreparedActionStore::new();
        let t0 = 1_700_000_000_000;
        let spec = PreparedActionSpec {
            idempotency_key: "routine_recovery:rt-manha:2026-12-20:missed".to_string(),
            source: ActionSource::ScheduledCheck,
            kind: PreparedActionKind::RoutineRecovery,
            title: "Rotina \"Manhã\" perdeu o horário".to_string(),
            context: "O horário agendado passou enquanto o computador estava indisponível."
                .to_string(),
            action_label: "Executar agora".to_string(),
            quota_state: DraftQuotaState::Deterministic,
            ttl_ms: Some(DRAFT_TTL_MS),
            payload: PreparedPayload::RoutineRecovery {
                routine_id: "rt-manha".to_string(),
                routine_name: "Manhã <script>\nsegura".to_string(),
                approved_fingerprint: "fp-orig".to_string(),
                reason: RoutineRecoveryReason::Missed,
                label: "Horário perdido hoje — executar sob demanda".to_string(),
                error_category: None,
            },
            policy_target: None,
        };

        let first = store.propose(spec.clone(), t0).expect("propose recovery");
        let dup = store.propose(spec, t0 + 1_000).expect("dedup recovery");
        assert_eq!(first.id, dup.id);
        assert_eq!(first.kind, PreparedActionKind::RoutineRecovery);
        let rr = first
            .routine_recovery
            .as_ref()
            .expect("routine_recovery view");
        assert_eq!(rr.routine_id, "rt-manha");
        assert_eq!(rr.reason, RoutineRecoveryReason::Missed);
        assert!(!rr.routine_name.contains("<script>"));
        assert!(!rr.routine_name.contains('\n'));
        assert!(first.decision_token.is_some());

        // Editar a rotina invalida o cartão pendente e remove o token.
        let tok = first.decision_token.clone().expect("token");
        assert_eq!(store.invalidate_routine_cards("rt-manha", t0 + 5_000), 1);
        assert_eq!(
            store.claim_for_execution(&first.id, &tok, t0 + 6_000),
            Err(PreparedActionError::Expired)
        );
    }

    #[test]
    fn dismiss_with_routine_info_returns_routine_id_and_step_index() {
        let store = PreparedActionStore::new();
        let t0 = 1_700_000_000_000;
        let spec = PreparedActionSpec {
            idempotency_key: "routine_step:rt-xyz:2026-12-20:2".to_string(),
            source: ActionSource::ScheduledCheck,
            kind: PreparedActionKind::RoutineStep,
            title: "Rotina — passo 3".to_string(),
            context: "t_medio: Ação".to_string(),
            action_label: "Confirmar passo".to_string(),
            quota_state: DraftQuotaState::Deterministic,
            ttl_ms: Some(DRAFT_TTL_MS),
            payload: PreparedPayload::RoutineStep {
                routine_id: "rt-xyz".to_string(),
                routine_name: "Rotina".to_string(),
                approved_fingerprint: "fp-xyz".to_string(),
                step_index: 2,
                escopo_gatilho: "2026-12-20".to_string(),
                tool_id: "t_medio".to_string(),
                arguments: serde_json::json!({ "etiqueta": "a" }),
                risk: crate::mochi::registry::RiskLevel::Medium,
                summary: "Ação".to_string(),
                resumos: Vec::new(),
                remaining_steps: Vec::new(),
            },
            policy_target: None,
        };
        let card = store.propose(spec, t0).expect("propose");
        let tok = card.decision_token.clone().expect("token");
        let (dismissed, info) = store
            .dismiss_with_routine_info(&card.id, &tok, t0 + 100)
            .expect("dismiss");
        assert_eq!(dismissed.state, CardState::Denied);
        assert_eq!(info, Some(("rt-xyz".to_string(), 2)));

        // Ação que não é RoutineStep devolve None.
        let mail = store
            .propose(sample_spec("mail:non-routine", Some(DRAFT_TTL_MS)), t0)
            .expect("propose mail");
        let mtok = mail.decision_token.clone().expect("mail token");
        let (_, mail_info) = store
            .dismiss_with_routine_info(&mail.id, &mtok, t0 + 200)
            .expect("dismiss mail");
        assert_eq!(mail_info, None);
    }

    #[test]
    fn draft_override_delivers_sanitized_text_consumes_token_and_tracks_counters() {
        let dir = std::env::temp_dir().join(format!(
            "lumen-pa-draft-override-{}",
            random_hex(6).unwrap()
        ));
        let _ = std::fs::create_dir_all(&dir);
        let store = PreparedActionStore::with_test_dir(dir.clone());
        let now = 1_700_000_000_000;

        // 1) E-mail editado inline: aplica override higienizado, gasta token e soma draft_confirmed_edited.
        let mail = store
            .propose(
                sample_spec(
                    &format!("mail:edit:{}", random_hex(6).expect("random")),
                    Some(DRAFT_TTL_MS),
                ),
                now,
            )
            .expect("propose mail");
        let mail_tok = mail.decision_token.clone().expect("token");
        let edited_text = "Olá Maria, confirmei a fatura.\x00";
        let payload = store
            .claim_for_execution_with_draft(&mail.id, &mail_tok, Some(edited_text), now + 10)
            .expect("claim edited mail");
        match payload {
            PreparedPayload::OpenMailDraft { draft, .. } => {
                assert_eq!(draft.as_deref(), Some("Olá Maria, confirmei a fatura."));
            }
            other => panic!("unexpected payload: {other:?}"),
        }
        // Replay com o mesmo token falha após o consumo.
        assert_eq!(
            store.claim_for_execution_with_draft(&mail.id, &mail_tok, Some("Outro"), now + 20),
            Err(PreparedActionError::AlreadyDecided)
        );
        assert_eq!(store.draft_confirm_counts(), (1, 0));

        // 2) WhatsApp confirmado sem edição: soma draft_confirmed_as_is e mantém edited em 1.
        let wa_spec = PreparedActionSpec {
            idempotency_key: "wa:asis:1".to_string(),
            source: ActionSource::Promise,
            kind: PreparedActionKind::WhatsAppApprovalDraft,
            title: "Responder Ana".to_string(),
            context: "Promessa".to_string(),
            action_label: "Preparar resposta".to_string(),
            quota_state: DraftQuotaState::Ready,
            ttl_ms: Some(DRAFT_TTL_MS),
            payload: PreparedPayload::WhatsAppApprovalDraft {
                chat_id: "chat-sintetico-1".to_string(),
                contact: "Ana Sintética".to_string(),
                draft: "Oi Ana, envio hoje.".to_string(),
                promise_id: None,
            },
            policy_target: None,
        };
        let wa = store.propose(wa_spec, now + 30).expect("propose wa");
        let wa_tok = wa.decision_token.clone().expect("wa token");
        let wa_payload = store
            .claim_for_execution_with_draft(&wa.id, &wa_tok, None, now + 40)
            .expect("claim wa as-is");
        match wa_payload {
            PreparedPayload::WhatsAppApprovalDraft { draft, .. } => {
                assert_eq!(draft, "Oi Ana, envio hoje.");
            }
            other => panic!("unexpected payload: {other:?}"),
        }
        assert_eq!(store.draft_confirm_counts(), (1, 1));

        // 3) Follow-up confirmado com texto idêntico (apenas espaços nas pontas) conta como as-is.
        let fu_spec = PreparedActionSpec {
            idempotency_key: "fu:same:1".to_string(),
            source: ActionSource::DailyBriefing,
            kind: PreparedActionKind::FollowUpDraft,
            title: "Cobrar Bruno".to_string(),
            context: "Sem retorno há 3 dias".to_string(),
            action_label: "Cobrar".to_string(),
            quota_state: DraftQuotaState::Ready,
            ttl_ms: Some(DRAFT_TTL_MS),
            payload: PreparedPayload::FollowUpDraft {
                chat_id: Some("chat-sintetico-2".to_string()),
                mail_card_id: None,
                contact: "Bruno Sintético".to_string(),
                draft: "Oi Bruno, conseguiu ver?".to_string(),
            },
            policy_target: None,
        };
        let fu = store.propose(fu_spec, now + 50).expect("propose fu");
        let fu_tok = fu.decision_token.clone().expect("fu token");
        store
            .claim_for_execution_with_draft(
                &fu.id,
                &fu_tok,
                Some("  Oi Bruno, conseguiu ver?  "),
                now + 60,
            )
            .expect("claim fu same text");
        assert_eq!(store.draft_confirm_counts(), (1, 2));

        // 4) Disco persiste apenas contadores agregados e hashes opacos — nunca texto do rascunho.
        let raw_disk = std::fs::read_to_string(dir.join(STATE_FILE_NAME)).expect("state file");
        assert!(!raw_disk.contains("Olá Maria"));
        assert!(!raw_disk.contains("Oi Ana"));
        assert!(!raw_disk.contains("Oi Bruno"));
        let reloaded: PersistedState = serde_json::from_str(&raw_disk).expect("parse state");
        assert_eq!(reloaded.draft_confirmed_edited, 1);
        assert_eq!(reloaded.draft_confirmed_as_is, 2);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn claim_for_execution_rejects_create_task_proposal_without_consuming_token() {
        let store = PreparedActionStore::new();
        let t0 = 1_700_000_000_000;
        let spec = PreparedActionSpec {
            idempotency_key: "daily_briefing:task:2026-12-18:1".to_string(),
            source: ActionSource::DailyBriefing,
            kind: PreparedActionKind::CreateTaskProposal,
            title: "Enviar contrato".to_string(),
            context: "Pendência do resumo do dia.".to_string(),
            action_label: "Criar tarefa".to_string(),
            quota_state: DraftQuotaState::Deterministic,
            ttl_ms: Some(DRAFT_TTL_MS),
            payload: PreparedPayload::CreateTaskProposal {
                task: TaskDraftPayload {
                    title: "Enviar contrato".to_string(),
                    due_date: Some("2026-12-18".to_string()),
                    date_note: None,
                    note_id: None,
                    todo_id: None,
                },
            },
            policy_target: None,
        };

        let view = store.propose(spec, t0).expect("propose task");
        let tok = view.decision_token.clone().expect("token");

        let err = store
            .claim_for_execution(&view.id, &tok, t0 + 10)
            .expect_err("CreateTaskProposal must be rejected by claim_for_execution");
        assert_eq!(err, PreparedActionError::TaskConfirmationRequired);
        assert!(err.to_string().contains("Nada foi gravado"));
        assert!(!err.to_string().contains("prepared_actions"));

        // Cartão continua Awaiting com o mesmo token intacto.
        let listed = store.list(t0 + 20);
        let still_pending = listed
            .iter()
            .find(|item| item.id == view.id)
            .expect("card still listed");
        assert_eq!(still_pending.state, CardState::Awaiting);
        assert_eq!(still_pending.decision_token.as_deref(), Some(tok.as_str()));

        // Confirmação via confirm_task_with ainda funciona com o mesmo token.
        let (confirmed, task_id) = store
            .confirm_task_with(
                &view.id,
                &tok,
                t0 + 30,
                || Ok::<String, String>("task-42".to_string()),
                |id| Some(id.clone()),
            )
            .expect("confirm_task_with succeeds after rejected execute");
        assert_eq!(task_id, "task-42");
        assert_eq!(confirmed.state, CardState::Confirmed);
        assert_eq!(confirmed.decision_token, None);
    }

    #[test]
    fn confirmed_close_clears_expires_at_ms() {
        let store = PreparedActionStore::new();
        let t0 = 1_700_000_000_000;
        let spec = sample_spec("confirm-clears-expiry", Some(DRAFT_TTL_MS));

        let proposed = store.propose(spec, t0).expect("propose");
        assert_eq!(proposed.expires_at_ms, Some(t0 + DRAFT_TTL_MS));

        let tok = proposed.decision_token.clone().expect("token");
        store
            .claim_for_execution(&proposed.id, &tok, t0 + 1_000)
            .expect("claim");
        let confirmed = store
            .finish_execution(
                &proposed.id,
                CardState::Confirmed,
                "Rascunho aberto.".to_string(),
                None,
                t0 + 2_000,
            )
            .expect("finish");

        assert_eq!(confirmed.state, CardState::Confirmed);
        assert_eq!(confirmed.expires_at_ms, None);
    }

    #[test]
    fn snooze_persists_opaque_hash_records_adiou_hides_until_due_and_resurfaces() {
        let dir = std::env::temp_dir().join(format!(
            "lumen-pa-snooze-{}",
            random_hex(6).expect("random")
        ));
        let _ = std::fs::create_dir_all(&dir);
        let policy = std::sync::Arc::new(Mutex::new(politica::PolicyState::default()));
        let store = PreparedActionStore::with_test_policy(Some(dir.clone()), policy.clone());
        let t0 = 1_765_500_000_000;
        let hour = 60 * 60_000;

        let spec = PreparedActionSpec {
            idempotency_key: "mail:snooze-secret-thread-99".to_string(),
            source: ActionSource::Email,
            kind: PreparedActionKind::OpenMailDraft,
            title: "Responder proposta confidencial".to_string(),
            context: "Assunto privado do cliente".to_string(),
            action_label: "Abrir rascunho".to_string(),
            quota_state: DraftQuotaState::Ready,
            ttl_ms: Some(DRAFT_TTL_MS),
            payload: PreparedPayload::OpenMailDraft {
                mail_card_id: "mc-99".to_string(),
                sender: "cliente@example.com".to_string(),
                subject: "Assunto privado do cliente".to_string(),
                draft: Some("Corpo confidencial do rascunho".to_string()),
            },
            policy_target: None,
        };

        let card = store.propose(spec.clone(), t0).expect("propose");
        let token = card.decision_token.clone().expect("decision token");

        // Token errado é rejeitado.
        assert_eq!(
            store.snooze(&card.id, "wrong-token", hour, t0 + 1_000),
            Err(PreparedActionError::TokenMismatch)
        );

        // Adiamento válido mantém CardState::Awaiting e token intactos.
        let snoozed = store
            .snooze(&card.id, &token, hour, t0 + 1_000)
            .expect("snooze");
        assert_eq!(snoozed.state, CardState::Awaiting);
        assert_eq!(snoozed.decision_token.as_deref(), Some(token.as_str()));

        // Política registrou Outcome::Adiou (nunca Dispensou) e inseriu RuleKind::Snooze.
        {
            let guard = policy.lock().unwrap();
            assert_eq!(
                guard
                    .entries
                    .iter()
                    .filter(|e| e.outcome == Outcome::Adiou)
                    .count(),
                1
            );
            assert_eq!(
                guard
                    .entries
                    .iter()
                    .filter(|e| e.outcome == Outcome::Dispensou)
                    .count(),
                0
            );
        }

        // Persistência em disco guarda apenas snoozedKeys com hash opaco e sem dismissedKeys nem texto pessoal.
        let raw = std::fs::read_to_string(dir.join(STATE_FILE_NAME)).expect("state file");
        let parsed: PersistedState = serde_json::from_str(&raw).expect("parse persisted state");
        let kh = decision_key_hash(&spec.idempotency_key);
        assert_eq!(parsed.snoozed_keys.get(&kh), Some(&(t0 + 1_000 + hour)));
        assert!(parsed.dismissed_keys.is_empty());
        for forbidden in [
            "snooze-secret-thread-99",
            "proposta confidencial",
            "Assunto privado",
            "Corpo confidencial",
        ] {
            assert!(
                !raw.contains(forbidden),
                "prepared-actions-state.json vazou texto pessoal: {forbidden}"
            );
        }

        // Enquanto adiado, list() oculta o cartão.
        assert!(store.list(t0 + 30 * 60_000).is_empty());

        // Ao vencer o prazo, list() revela automaticamente o mesmo cartão com rascunho e token intactos.
        let resurfaced = store.list(t0 + 1_000 + hour);
        assert_eq!(resurfaced.len(), 1);
        assert_eq!(resurfaced[0].id, card.id);
        assert_eq!(resurfaced[0].state, CardState::Awaiting);
        assert_eq!(
            resurfaced[0].draft_preview.as_deref(),
            Some("Corpo confidencial do rascunho")
        );
        assert_eq!(
            resurfaced[0].decision_token.as_deref(),
            Some(token.as_str())
        );

        // Após reinício simulado (recarregamento do disco) com snooze ainda ativo, snoozed_keys mantém oculto
        // até o prazo vencer mesmo sem política prévia.
        let t1 = t0 + 2 * hour;
        store
            .snooze(&card.id, &token, hour, t1)
            .expect("second snooze");
        let fresh_policy = std::sync::Arc::new(Mutex::new(politica::PolicyState::default()));
        let reloaded = PreparedActionStore::with_test_policy(Some(dir.clone()), fresh_policy);
        reloaded
            .propose(spec, t1 + 1_000)
            .expect("propose on reloaded store");
        assert!(reloaded.list(t1 + 30 * 60_000).is_empty());
        assert_eq!(reloaded.list(t1 + hour).len(), 1);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn draft_override_bounds_text_to_max_draft_chars() {
        let store = PreparedActionStore::new();
        let now = 1_700_000_000_000;
        let mail = store
            .propose(sample_spec("mail:bound:1", Some(DRAFT_TTL_MS)), now)
            .expect("propose");
        let tok = mail.decision_token.clone().expect("token");
        let huge = "a".repeat(MAX_DRAFT_CHARS + 500);
        let payload = store
            .claim_for_execution_with_draft(&mail.id, &tok, Some(&huge), now + 10)
            .expect("claim bounded");
        match payload {
            PreparedPayload::OpenMailDraft { draft, .. } => {
                let d = draft.expect("draft present");
                assert!(d.chars().count() <= MAX_DRAFT_CHARS);
            }
            other => panic!("unexpected payload: {other:?}"),
        }
        assert_eq!(store.draft_confirm_counts(), (1, 0));
    }

    #[test]
    fn finish_execution_records_clicou_only_for_confirmed_and_never_for_failed() {
        let policy = std::sync::Arc::new(Mutex::new(politica::PolicyState::default()));
        let store = PreparedActionStore::with_test_policy(None, policy.clone());
        let t0 = 1_700_000_000_000;

        // 1) Execução com falha: fecha como Failed e não grava Outcome::Clicou na política.
        let failed_view = store
            .propose(sample_spec("check:falha:1", Some(DRAFT_TTL_MS)), t0)
            .expect("propose failed");
        let failed_tok = failed_view.decision_token.clone().expect("failed token");
        store
            .claim_for_execution(&failed_view.id, &failed_tok, t0 + 10)
            .expect("claim failed");
        let closed_failed = store
            .finish_execution(
                &failed_view.id,
                CardState::Failed,
                "Cartão não encontrado.".into(),
                Some("mail-0123456789abcdef".into()),
                t0 + 20,
            )
            .expect("finish failed");
        assert_eq!(closed_failed.state, CardState::Failed);
        assert!(
            policy.lock().unwrap().entries.is_empty(),
            "execução com falha não deve registrar Outcome::Clicou"
        );

        // 2) Execução confirmada: fecha como Confirmed e grava exatamente um Outcome::Clicou.
        let ok_view = store
            .propose(sample_spec("check:sucesso:2", Some(DRAFT_TTL_MS)), t0 + 30)
            .expect("propose confirmed");
        let ok_tok = ok_view.decision_token.clone().expect("ok token");
        store
            .claim_for_execution(&ok_view.id, &ok_tok, t0 + 40)
            .expect("claim confirmed");
        let closed_ok = store
            .finish_execution(
                &ok_view.id,
                CardState::Confirmed,
                "Rascunho aberto.".into(),
                Some("mail-0123456789abcdef".into()),
                t0 + 50,
            )
            .expect("finish confirmed");
        assert_eq!(closed_ok.state, CardState::Confirmed);
        let p = policy.lock().unwrap();
        assert_eq!(p.entries.len(), 1);
        assert_eq!(p.entries[0].outcome, Outcome::Clicou);
    }

    #[test]
    fn email_promise_and_followup_specs_propose_task_and_mail_draft_without_sending() {
        use crate::mail::nativo::followup::EmailFollowUp;
        use crate::mail::nativo::Provedor;
        use crate::proativo::estado::{PState, Promise, PromiseChannel};
        use crate::proativo::motor::{
            email_followup_prepared_action, promise_prepared_actions_with_subject,
        };

        let policy = std::sync::Arc::new(Mutex::new(politica::PolicyState::default()));
        let store = PreparedActionStore::with_test_policy(None, policy);
        let t0 = 1_700_000_000_000;

        let promise = Promise {
            id: "pr-email-1".into(),
            chat_id: "em-prom0000000010".into(),
            msg_id: "em-msg00000000010".into(),
            channel: PromiseChannel::Email,
            date: Some("2026-12-12".into()),
            why: None,
            state: PState::Reminded,
            at_ms: t0 - 3_600_000,
        };
        for spec in promise_prepared_actions_with_subject(
            &promise,
            "Bruno Sintético",
            "Contrato Q4",
            "Encaminho o contrato assinado até amanhã.",
        ) {
            store.propose(spec, t0).expect("propose email promise spec");
        }

        let followup = EmailFollowUp {
            id_opaco: "em-follow00000010".into(),
            entry_id: "gm:acct1:mf10".into(),
            conta_id: "acct1".into(),
            provedor: Provedor::Gmail,
            recipient_name: "Carla Sintética".into(),
            recipient_address: "carla@sintetico.test".into(),
            subject: "Aprovação do orçamento".into(),
            sent_ms: t0 - 4 * 86_400_000,
            elapsed_days: 4,
        };
        store
            .propose(email_followup_prepared_action(&followup), t0 + 10)
            .expect("propose email followup spec");

        let listed = store.list(t0 + 20);
        assert_eq!(listed.len(), 3);
        let kinds: Vec<PreparedActionKind> = listed.iter().map(|c| c.kind).collect();
        assert_eq!(
            kinds
                .iter()
                .filter(|&&k| k == PreparedActionKind::CreateTaskProposal)
                .count(),
            1
        );
        assert_eq!(
            kinds
                .iter()
                .filter(|&&k| k == PreparedActionKind::OpenMailDraft)
                .count(),
            2
        );
        assert!(listed.iter().all(|c| c.state == CardState::Awaiting));
        assert!(listed.iter().all(|c| c.decision_token.is_some()));
    }

    #[test]
    fn finish_execution_failed_skips_clicou_and_preserves_backoff_and_auto_pause() {
        let policy = std::sync::Arc::new(Mutex::new(politica::PolicyState::default()));
        let store = PreparedActionStore::with_test_policy(None, policy.clone());
        let t0 = 1_700_000_000_000;

        let view = store
            .propose(sample_spec("mail:fail-preserves-rules", None), t0)
            .expect("propose");
        let tok = view.decision_token.clone().expect("token");
        store
            .claim_for_execution(&view.id, &tok, t0 + 10)
            .expect("claim");

        // Ativa regras de backoff e pausa automática antes do término com falha.
        {
            let mut p = policy.lock().unwrap();
            for i in 0..politica::BACKOFF_THRESHOLD {
                p.record(
                    AlertType::Mail,
                    None,
                    Outcome::Dispensou,
                    t0 + 20 + i as i64,
                );
            }
            p.rules.push(politica::Rule {
                id: politica::AUTO_PAUSE_RULE_ID.to_string(),
                kind: politica::RuleKind::AutoPause,
                alert_type: None,
                target_hash: None,
                created_at_ms: t0 + 30,
                until_ms: None,
                level: None,
            });
            assert!(p
                .rules
                .iter()
                .any(|r| r.kind == politica::RuleKind::Backoff
                    && r.alert_type == Some(AlertType::Mail)));
            assert!(p.is_auto_paused(t0 + 40));
        }

        let failed = store
            .finish_execution(
                &view.id,
                CardState::Failed,
                "Cliente de e-mail indisponível.".to_string(),
                None,
                t0 + 50,
            )
            .expect("finish failed");
        assert_eq!(failed.state, CardState::Failed);

        {
            let p = policy.lock().unwrap();
            assert!(
                p.entries.iter().all(|e| e.outcome != Outcome::Clicou),
                "CardState::Failed não deve registrar Outcome::Clicou"
            );
            assert!(
                p.rules.iter().any(|r| r.kind == politica::RuleKind::Backoff
                    && r.alert_type == Some(AlertType::Mail)),
                "CardState::Failed não deve limpar RuleKind::Backoff ativo"
            );
            assert!(
                p.is_auto_paused(t0 + 60),
                "CardState::Failed não deve limpar RuleKind::AutoPause ativo"
            );
        }
    }

    #[test]
    fn propose_and_list_record_pulou_once_when_blocked_and_mostrou_once_on_first_display() {
        let policy = std::sync::Arc::new(Mutex::new(politica::PolicyState::default()));
        let store = PreparedActionStore::with_test_policy(None, policy.clone());
        let t0 = 1_700_000_000_000;

        // 1) Cartão desbloqueado: list registra Outcome::Mostrou exatamente uma vez entre chamadas repetidas.
        let awaiting = store
            .propose(sample_spec("mail:unblocked-shown", None), t0)
            .expect("propose awaiting");
        assert_eq!(store.list(t0 + 10).len(), 1);
        assert_eq!(store.list(t0 + 20).len(), 1);
        assert_eq!(store.list(t0 + 30).len(), 1);
        {
            let p = policy.lock().unwrap();
            let shown_count = p
                .entries
                .iter()
                .filter(|e| e.alert_type == AlertType::Mail && e.outcome == Outcome::Mostrou)
                .count();
            assert_eq!(
                shown_count, 1,
                "Mostrou deve ser gravado exatamente uma vez"
            );
            assert_eq!(p.skip_counts.get(&AlertType::Mail).copied().unwrap_or(0), 0);
        }

        // 2) Cartão Awaiting existente passa a ficar bloqueado pela política:
        //    list filtra e registra Outcome::Pulou apenas uma vez entre chamadas repetidas.
        {
            let mut p = policy.lock().unwrap();
            p.record(AlertType::Mail, None, Outcome::Calou, t0 + 40);
        }
        assert!(store.list(t0 + 50).is_empty());
        assert!(store.list(t0 + 60).is_empty());
        assert!(store.list(t0 + 70).is_empty());
        {
            let p = policy.lock().unwrap();
            assert_eq!(
                p.skip_counts.get(&AlertType::Mail).copied(),
                Some(1),
                "list repetido não deve inflar Pulou para o mesmo cartão bloqueado"
            );
        }

        // 3) Novo cartão rejeitado em propose por bloqueio da política registra Outcome::Pulou.
        assert_eq!(
            store.propose(sample_spec("mail:blocked-at-propose", None), t0 + 80),
            Err(PreparedActionError::Blocked)
        );
        {
            let p = policy.lock().unwrap();
            assert_eq!(
                p.skip_counts.get(&AlertType::Mail).copied(),
                Some(2),
                "propose bloqueado deve registrar Outcome::Pulou"
            );
            let summary = p.outcome_summary_7d(t0 + 80, "America/Sao_Paulo");
            let mail_counts = summary.by_type.get(&AlertType::Mail).expect("mail summary");
            assert_eq!(mail_counts.mostrou, 1);
            assert_eq!(mail_counts.pulou, 2);
            assert_eq!(mail_counts.calou, 1);
        }

        // 4) Cartão que já foi mostrado não duplica Mostrou se a regra for removida depois.
        {
            let mut p = policy.lock().unwrap();
            p.delete_rule("mute:mail", t0 + 90);
        }
        let restored = store.list(t0 + 100);
        assert_eq!(restored.len(), 1);
        assert_eq!(restored[0].id, awaiting.id);
        {
            let p = policy.lock().unwrap();
            let shown_count = p
                .entries
                .iter()
                .filter(|e| e.alert_type == AlertType::Mail && e.outcome == Outcome::Mostrou)
                .count();
            assert_eq!(shown_count, 1);
        }
    }

    #[test]
    fn ignored_prepared_actions_across_five_local_days_trigger_auto_pause() {
        let policy = std::sync::Arc::new(Mutex::new(politica::PolicyState::default()));
        let store = PreparedActionStore::with_test_policy(None, policy.clone());
        let base_day_ms = 1_700_050_000_000; // 2023-11-15 (horário estável no meio do dia)

        for day in 0..politica::AUTO_PAUSE_DAYS {
            let ts = base_day_ms + (day as i64) * politica::DAY_MS;
            store
                .propose(sample_spec(&format!("mail:ignored-day-{day}"), None), ts)
                .expect("propose");
            let listed = store.list(ts + 1_000);
            assert!(!listed.is_empty());

            let mut p = policy.lock().unwrap();
            let triggered = p.evaluate_auto_pause(ts + 2_000, "America/Sao_Paulo");
            if day + 1 < politica::AUTO_PAUSE_DAYS {
                assert!(
                    !triggered,
                    "pausa automática não deve disparar antes de 5 dias ativos (dia {})",
                    day + 1
                );
            } else {
                assert!(
                    triggered,
                    "pausa automática deve disparar após 5 dias ativos com ações preparadas ignoradas"
                );
                assert!(p.is_auto_paused(ts + 2_000));
            }
        }
    }

    #[test]
    fn confirm_memory_card_serializes_proposal_and_reconciles_when_resolved() {
        let store = PreparedActionStore::new();
        let t0 = 1_700_050_000_000;
        let spec = PreparedActionSpec {
            idempotency_key: "mem-confirm:mem-1111222233334444".to_string(),
            source: ActionSource::Memory,
            kind: PreparedActionKind::ConfirmMemory,
            title: "Confirmar preferência: Horário de foco".to_string(),
            context: "costuma ativar foco pela manhã · Padrão observado em 3 dias distintos"
                .to_string(),
            action_label: "Confirmar".to_string(),
            quota_state: DraftQuotaState::Deterministic,
            ttl_ms: None,
            payload: PreparedPayload::ConfirmMemory {
                memory_id: "mem-1111222233334444".to_string(),
                subject: "Horário de foco".to_string(),
                value: "costuma ativar foco pela manhã".to_string(),
                category: "rotina".to_string(),
                distinct_days: 3,
            },
            policy_target: None,
        };
        let card = store.propose(spec, t0).expect("propose ConfirmMemory");
        assert_eq!(card.source, ActionSource::Memory);
        assert_eq!(card.kind, PreparedActionKind::ConfirmMemory);
        let proposal = card.memory_proposal.expect("memory_proposal presente");
        assert_eq!(proposal.memory_id, "mem-1111222233334444");
        assert_eq!(proposal.distinct_days, 3);
        assert_eq!(store.list(t0 + 1_000).len(), 1);

        // Enquanto o memory_id continuar pendente, reconciliar mantém o cartão.
        let mut pending = std::collections::HashSet::new();
        pending.insert("mem-1111222233334444".to_string());
        store.reconcile_memory_confirmations(&pending);
        assert_eq!(store.list(t0 + 2_000).len(), 1);

        // Quando confirmado/corrigido/esquecido no cofre, reconciliar remove o cartão da fila.
        pending.clear();
        store.reconcile_memory_confirmations(&pending);
        assert!(store.list(t0 + 3_000).is_empty());
    }

    #[test]
    fn confirm_memory_execute_persiste_em_memoria_hub_sem_noop() {
        let codigo = include_str!("prepared_actions.rs");
        let prod = codigo.split("mod tests {").next().unwrap_or(codigo);
        assert!(
            !prod.contains("Preferência pronta para confirmação no Hub."),
            "fallback no-op antigo não pode existir em produção"
        );
        let execute_fn = prod
            .split("pub async fn prepared_actions_execute(")
            .nth(1)
            .expect("prepared_actions_execute presente");
        let trecho = execute_fn
            .split("PreparedPayload::ConfirmMemory { memory_id, .. } =>")
            .nth(1)
            .expect("ramo ConfirmMemory presente em prepared_actions_execute");
        let ramo = trecho
            .split("let card = global_store()")
            .next()
            .unwrap_or(trecho);
        assert!(
            ramo.contains("crate::proativo::memoria_hub::confirmar_no_app(&memory_id)"),
            "ConfirmMemory deve persistir confirmação em memoria_hub"
        );
    }

    #[test]
    fn cartao_de_recuperacao_e_tratado_como_rotina_na_pausa_e_no_chat() {
        let store = PreparedActionStore::new();
        let t0 = 1_700_000_000_000;
        let recovery_spec = PreparedActionSpec {
            idempotency_key: "routine_recovery:rt-x:2026-12-20:missed".to_string(),
            source: ActionSource::ScheduledCheck,
            kind: PreparedActionKind::RoutineRecovery,
            title: "Rotina perdeu o horário".to_string(),
            context: "Nada rodou sozinho.".to_string(),
            action_label: "Executar agora".to_string(),
            quota_state: DraftQuotaState::Deterministic,
            ttl_ms: Some(DRAFT_TTL_MS),
            payload: PreparedPayload::RoutineRecovery {
                routine_id: "rt-x".to_string(),
                routine_name: "Manhã".to_string(),
                approved_fingerprint: "fp".to_string(),
                reason: RoutineRecoveryReason::Missed,
                label: "Horário perdido hoje — executar sob demanda".to_string(),
                error_category: None,
            },
            policy_target: None,
        };
        let recovery_view = store.propose(recovery_spec, t0).expect("propose recovery");
        assert!(store.e_passo_de_rotina(&recovery_view.id));

        let step_view = store
            .propose(
                spec_passo_de_rotina("routine_step:rt-x:2026-12-20:1", "2026-12-20"),
                t0 + 1_000,
            )
            .expect("propose step");
        assert!(store.e_passo_de_rotina(&step_view.id));

        let memory_spec = PreparedActionSpec {
            idempotency_key: "confirm_memory:mem-1".to_string(),
            source: ActionSource::Memory,
            kind: PreparedActionKind::ConfirmMemory,
            title: "Confirmar preferência".to_string(),
            context: "Lembrar preferência.".to_string(),
            action_label: "Confirmar".to_string(),
            quota_state: DraftQuotaState::Deterministic,
            ttl_ms: None,
            payload: PreparedPayload::ConfirmMemory {
                memory_id: "mem-1".to_string(),
                subject: "Resumo".to_string(),
                value: "Prefere resumo curto".to_string(),
                category: "preferencia".to_string(),
                distinct_days: 3,
            },
            policy_target: None,
        };
        let memory_view = store
            .propose(memory_spec, t0 + 2_000)
            .expect("propose memory");
        assert!(!store.e_passo_de_rotina(&memory_view.id));
    }

    #[test]
    fn cartao_de_rotina_bloqueia_execucao_durante_chat_ativo_antes_do_claim() {
        let codigo = include_str!("prepared_actions.rs");
        let prod = codigo.split("mod tests {").next().unwrap_or(codigo);
        assert!(
            !prod.contains("e_recuperacao_de_rotina"),
            "helper estreito e_recuperacao_de_rotina não deve mais existir em produção"
        );
        let execute_fn = prod
            .split("pub async fn prepared_actions_execute(")
            .nth(1)
            .expect("prepared_actions_execute presente");
        let antes_do_claim = execute_fn
            .split(".claim_for_execution_with_draft(")
            .next()
            .expect("claim_for_execution_with_draft presente em prepared_actions_execute");
        let guarda_chat = antes_do_claim
            .split("pausa_global_ativa()")
            .nth(1)
            .expect("guarda de pausa presente antes do claim");
        assert!(
            guarda_chat.contains("global_store().e_passo_de_rotina(&id)")
                && guarda_chat.contains("has_active_run()"),
            "prepared_actions_execute deve proteger has_active_run() com e_passo_de_rotina(&id) antes do claim"
        );
    }

    #[test]
    fn transient_failure_rolls_back_idempotency_and_keeps_failed_card_dismissible() {
        let store = PreparedActionStore::new();
        let spec = PreparedActionSpec {
            idempotency_key: "routine:step:transient".to_string(),
            source: ActionSource::ScheduledCheck,
            kind: PreparedActionKind::RoutineRecovery,
            title: "Rotina atrasada".to_string(),
            context: "Falhou por rede.".to_string(),
            action_label: "Executar agora".to_string(),
            quota_state: DraftQuotaState::Deterministic,
            ttl_ms: Some(DRAFT_TTL_MS),
            payload: PreparedPayload::RoutineRecovery {
                routine_id: "rt-1".to_string(),
                routine_name: "Manhã".to_string(),
                approved_fingerprint: "fp-1".to_string(),
                reason: RoutineRecoveryReason::Missed,
                label: "Executar sob demanda".to_string(),
                error_category: None,
            },
            policy_target: None,
        };
        let view = store.propose(spec.clone(), 1_700_000_000_000).unwrap();
        let token = view.decision_token.clone().expect("decision token");
        store
            .claim_for_execution(&view.id, &token, 1_700_000_001_000)
            .expect("claim_for_execution");
        let failed = store
            .finish_execution_with_rollback(
                &view.id,
                CardState::Failed,
                "Falha de rede temporária".to_string(),
                None,
                true,
                1_700_000_002_000,
            )
            .expect("finish_execution_with_rollback");
        assert_eq!(failed.state, CardState::Failed);
        let active = store.list(1_700_000_003_000);
        assert_eq!(active.len(), 1);
        assert_eq!(active[0].state, CardState::Failed);
        // Transient rollback removes idempotency_key from executed_keys so a new proposal is not blocked
        assert!(store.lock().persisted.executed_keys.is_empty());
        assert!(store.dismiss(&view.id, &token, 1_700_000_004_000).is_ok());
        assert!(store.list(1_700_000_005_000).is_empty());
    }

    #[test]
    fn propose_integration_capped_enforces_cap() {
        let store = PreparedActionStore::new();
        for i in 0..5 {
            let spec = PreparedActionSpec {
                idempotency_key: format!("integ:test:{i}"),
                source: ActionSource::Integration,
                kind: PreparedActionKind::InspectTarget,
                title: format!("Integração {i}"),
                context: "Falha de conexão".to_string(),
                action_label: "Reconectar".to_string(),
                quota_state: DraftQuotaState::Deterministic,
                ttl_ms: Some(DRAFT_TTL_MS),
                payload: PreparedPayload::InspectTarget {
                    target: format!("int-{i}"),
                    route: "integrations".to_string(),
                },
                policy_target: None,
            };
            let res = store.propose_integration_capped(spec, 3, 1_700_000_000_000 + i as i64);
            if i < 3 {
                assert!(res.is_ok(), "card {i} should be accepted");
            } else {
                assert!(res.is_err(), "card {i} should hit cap");
            }
        }
    }

    #[test]
    fn reconcile_routine_steps_removes_orphaned_awaiting_steps_and_preserves_recovery_and_active() {
        let store = PreparedActionStore::new();
        let t0 = 1_700_060_000_000;

        let active_key = "routine_step:rt-r:2026-12-25:1";
        let orphan_key = "routine_step:rt-r:2026-12-24:1";
        let active_card = store
            .propose(spec_passo_de_rotina(active_key, "2026-12-25"), t0)
            .expect("propose active step");
        let orphan_card = store
            .propose(spec_passo_de_rotina(orphan_key, "2026-12-24"), t0 + 1_000)
            .expect("propose orphan step");
        let recovery_spec = PreparedActionSpec {
            idempotency_key: "routine_recovery:rt-r:2026-12-25:missed".to_string(),
            source: ActionSource::ScheduledCheck,
            kind: PreparedActionKind::RoutineRecovery,
            title: "Rotina atrasada".to_string(),
            context: "Não rodou no horário.".to_string(),
            action_label: "Executar agora".to_string(),
            quota_state: DraftQuotaState::Deterministic,
            ttl_ms: Some(DRAFT_TTL_MS),
            payload: PreparedPayload::RoutineRecovery {
                routine_id: "rt-r".to_string(),
                routine_name: "Rotina sintética".to_string(),
                approved_fingerprint: "fp-1".to_string(),
                reason: RoutineRecoveryReason::Missed,
                label: "09:00".to_string(),
                error_category: None,
            },
            policy_target: None,
        };
        let recovery_card = store
            .propose(recovery_spec, t0 + 2_000)
            .expect("propose recovery");

        let mut active_keys = std::collections::HashSet::new();
        active_keys.insert(active_key.to_string());
        assert_eq!(store.reconcile_routine_steps(&active_keys), 1);

        let listed = store.list(t0 + 3_000);
        let listed_ids: Vec<&str> = listed.iter().map(|c| c.id.as_str()).collect();
        assert!(listed_ids.contains(&active_card.id.as_str()));
        assert!(listed_ids.contains(&recovery_card.id.as_str()));
        assert!(!listed_ids.contains(&orphan_card.id.as_str()));

        let orphan_tok = orphan_card.decision_token.expect("orphan token");
        assert_eq!(
            store.claim_for_execution(&orphan_card.id, &orphan_tok, t0 + 4_000),
            Err(PreparedActionError::NotFound)
        );
    }

    #[test]
    fn invalidate_routine_step_cards_clears_only_target_routine_steps_and_allows_reregistration() {
        let store = PreparedActionStore::new();
        let t0 = 1_700_070_000_000;

        let target_step = store
            .propose(
                spec_passo_de_rotina("routine_step:rt-r:2026-12-25:1", "2026-12-25"),
                t0,
            )
            .expect("propose target step");
        let mut other_spec =
            spec_passo_de_rotina("routine_step:rt-other:2026-12-25:1", "2026-12-25");
        if let PreparedPayload::RoutineStep {
            ref mut routine_id, ..
        } = other_spec.payload
        {
            *routine_id = "rt-other".to_string();
        }
        let other_step = store
            .propose(other_spec, t0 + 1_000)
            .expect("propose other step");
        let recovery_spec = PreparedActionSpec {
            idempotency_key: "routine_recovery:rt-r:2026-12-25:missed".to_string(),
            source: ActionSource::ScheduledCheck,
            kind: PreparedActionKind::RoutineRecovery,
            title: "Rotina atrasada".to_string(),
            context: "Não rodou no horário.".to_string(),
            action_label: "Executar agora".to_string(),
            quota_state: DraftQuotaState::Deterministic,
            ttl_ms: Some(DRAFT_TTL_MS),
            payload: PreparedPayload::RoutineRecovery {
                routine_id: "rt-r".to_string(),
                routine_name: "Rotina sintética".to_string(),
                approved_fingerprint: "fp-1".to_string(),
                reason: RoutineRecoveryReason::Missed,
                label: "09:00".to_string(),
                error_category: None,
            },
            policy_target: None,
        };
        let recovery_card = store
            .propose(recovery_spec, t0 + 2_000)
            .expect("propose recovery");

        assert_eq!(store.invalidate_routine_step_cards("rt-r"), 1);
        assert_eq!(store.invalidate_routine_step_cards("rt-r"), 0);

        let listed = store.list(t0 + 3_000);
        let listed_ids: Vec<&str> = listed.iter().map(|c| c.id.as_str()).collect();
        assert!(!listed_ids.contains(&target_step.id.as_str()));
        assert!(listed_ids.contains(&other_step.id.as_str()));
        assert!(listed_ids.contains(&recovery_card.id.as_str()));

        // Re-proposing with the same idempotency key after invalidation creates a fresh Awaiting card.
        let reregistered = store
            .propose(
                spec_passo_de_rotina("routine_step:rt-r:2026-12-25:1", "2026-12-25"),
                t0 + 4_000,
            )
            .expect("re-propose target step");
        assert_eq!(reregistered.state, CardState::Awaiting);
        assert_ne!(reregistered.id, target_step.id);
    }

    #[test]
    fn sync_live_sources_reconciles_routine_steps_before_proposing() {
        let codigo = include_str!("prepared_actions.rs");
        let prod = codigo.split("mod tests {").next().unwrap_or(codigo);
        let sync_fn = prod
            .split("fn sync_live_sources(")
            .nth(1)
            .expect("sync_live_sources presente");
        let body = sync_fn
            .split("pub struct ExecuteOutcome")
            .next()
            .unwrap_or(sync_fn);
        let reconcile_pos = body
            .find("reconcile_routine_steps(")
            .expect("sync_live_sources deve reconciliar cartões RoutineStep");
        let specs_pos = body
            .find("prepared_routine_step_specs(")
            .expect("sync_live_sources deve consultar prepared_routine_step_specs");
        assert!(
            specs_pos < reconcile_pos,
            "prepared_routine_step_specs deve alimentar reconcile_routine_steps"
        );
    }

    #[test]
    fn policy_target_hash_matches_for_legacy_and_plural_integration_routes() {
        let legacy = PreparedPayload::InspectTarget {
            target: "integration_github".to_string(),
            route: "integration".to_string(),
        };
        let plural = PreparedPayload::InspectTarget {
            target: "integration_github".to_string(),
            route: "integrations".to_string(),
        };
        let legacy_hash = policy_target_hash("integration:integration_github:inc-1", &legacy);
        let plural_hash = policy_target_hash("integration:integration_github:inc-1", &plural);
        assert_eq!(legacy_hash, plural_hash);
        assert_eq!(
            plural_hash,
            politica::opaque_target(Some("integration_github")).unwrap()
        );
    }

    #[test]
    fn agenda_proposal_serializes_preview_source_notice_id_and_reconciles() {
        let store = PreparedActionStore::new();
        let now = 1_700_000_000_000;
        let spec = PreparedActionSpec {
            idempotency_key: "proativo:agenda:ev-1234567890abcdef".to_string(),
            source: ActionSource::PreMeeting,
            kind: PreparedActionKind::AgendaProposal,
            title: "Reunião de alinhamento".to_string(),
            context: "De Ana Sintética · 08/12/2026 às 15:00".to_string(),
            action_label: "Criar na Agenda".to_string(),
            quota_state: DraftQuotaState::Deterministic,
            ttl_ms: None,
            payload: PreparedPayload::AgendaProposal {
                proposal_id: "ev-1234567890abcdef".to_string(),
                proposal_token: "tok-prop-1".to_string(),
                title: "Reunião de alinhamento".to_string(),
                date: Some("2026-12-08".to_string()),
                time: Some("15:00".to_string()),
                duration_min: 60,
                zone: Some("America/Sao_Paulo".to_string()),
                zone_label: Some("Brasília".to_string()),
                date_note: None,
                time_note: None,
                complete: true,
            },
            policy_target: None,
        };
        let card = store.propose(spec.clone(), now).expect("propose agenda");
        assert_eq!(card.kind, PreparedActionKind::AgendaProposal);
        assert_eq!(
            card.source_notice_id.as_deref(),
            Some("sug:agenda:ev-1234567890abcdef")
        );
        let proposal_view = card
            .agenda_proposal
            .as_ref()
            .expect("agenda_proposal metadata");
        assert_eq!(proposal_view.proposal_id, "ev-1234567890abcdef");
        assert_eq!(proposal_view.date.as_deref(), Some("2026-12-08"));
        assert_eq!(proposal_view.time.as_deref(), Some("15:00"));
        assert!(proposal_view.complete);
        assert_eq!(
            card.draft_preview.as_deref(),
            Some("Reunião de alinhamento · 08/12/2026 às 15:00")
        );

        // Token atualizado em nova sincronização enquanto Awaiting.
        let mut refreshed = spec;
        if let PreparedPayload::AgendaProposal {
            ref mut proposal_token,
            ..
        } = refreshed.payload
        {
            *proposal_token = "tok-prop-2".to_string();
        }
        let _ = store.propose(refreshed, now + 100).expect("refresh token");
        assert_eq!(
            store.agenda_proposal_ref(&card.id),
            Some(("ev-1234567890abcdef".to_string(), "tok-prop-2".to_string()))
        );

        // Reconciliação remove o cartão quando a proposta deixa de estar pendente.
        let empty = std::collections::HashSet::new();
        store.reconcile_live_prefix("proativo:agenda:", &empty);
        assert!(store.list(now + 200).is_empty());
    }

    #[test]
    fn reconcile_live_prefix_only_removes_stale_awaiting_matching_prefix() {
        let store = PreparedActionStore::new();
        let now = 1_700_000_000_000;
        let waiting = crate::proativo::motor::waiting_prepared_action(
            "espera:c1:m1",
            "c1",
            "Ana Sintética",
            "Consegue me responder?",
            "Consigo sim, te mando hoje.",
        );
        let wa_followup = crate::proativo::motor::whatsapp_followup_prepared_action(
            "cobrar:c2:m2",
            "c2",
            "Bruno Sintético",
            "Sem resposta há 2 dias",
            "Olá! Passando para retomar nossa conversa.",
        );
        let w_card = store.propose(waiting, now).expect("waiting");
        let f_card = store.propose(wa_followup, now).expect("wa followup");
        assert_eq!(w_card.source_notice_id.as_deref(), Some("espera:c1:m1"));
        assert_eq!(f_card.source_notice_id.as_deref(), Some("cobrar:c2:m2"));
        assert_eq!(store.list(now + 10).len(), 2);

        // Reconciliar waiting com conjunto vazio remove só o cartão waiting e mantém wa-followup.
        store.reconcile_live_prefix("proativo:waiting:", &std::collections::HashSet::new());
        let remaining = store.list(now + 20);
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].id, f_card.id);
    }

    #[test]
    fn origin_notice_key_for_execute_matches_expected_proativo_keys() {
        let mail_payload = PreparedPayload::OpenMailDraft {
            mail_card_id: "em-abc123".to_string(),
            sender: "Ana".to_string(),
            subject: "Proposta".to_string(),
            draft: Some("Olá".to_string()),
        };
        assert_eq!(
            origin_notice_key_for_execute(Some("cobrar:em-abc123:em-msg001"), &mail_payload)
                .as_deref(),
            Some("cobrar:em-abc123:em-msg001")
        );
        assert_eq!(
            origin_notice_key_for_execute(Some("cobrar:em-abc123:"), &mail_payload).as_deref(),
            Some("cobrar:em-abc123:")
        );
        assert_eq!(
            origin_notice_key_for_execute(Some("cobrar:em-abc1230:em-msg001"), &mail_payload),
            None
        );
        assert_eq!(
            origin_notice_key_for_execute(Some("cobrar:em-outro:"), &mail_payload),
            None
        );

        assert_eq!(
            source_notice_id_from_key("proativo:email-followup:em-abc123:em-msg001").as_deref(),
            Some("cobrar:em-abc123:em-msg001")
        );
        assert_eq!(
            source_notice_id_from_key("proativo:email-followup:em-abc123").as_deref(),
            Some("cobrar:em-abc123:")
        );
        assert_eq!(source_notice_id_from_key("proativo:email-followup:"), None);
        assert_eq!(
            source_notice_id_from_key("proativo:email-followup::em-msg001"),
            None
        );
        assert_eq!(
            source_notice_id_from_key("proativo:email-followup:em-abc123:"),
            None
        );
        assert_eq!(
            source_notice_id_from_key("proativo:email-followup:em-abc123::"),
            None
        );

        let mail_legacy = PreparedPayload::OpenMailDraft {
            mail_card_id: "mail-legacy-1".to_string(),
            sender: "Ana".to_string(),
            subject: "Proposta".to_string(),
            draft: Some("Olá".to_string()),
        };
        assert_eq!(
            origin_notice_key_for_execute(Some("cobrar:mail-legacy-1:"), &mail_legacy),
            None
        );

        let waiting_payload = PreparedPayload::WhatsAppApprovalDraft {
            chat_id: "c1".to_string(),
            contact: "Ana".to_string(),
            draft: "Olá".to_string(),
            promise_id: None,
        };
        assert_eq!(
            origin_notice_key_for_execute(Some("espera:c1:m1"), &waiting_payload).as_deref(),
            Some("espera:c1:m1")
        );
        assert_eq!(
            origin_notice_key_for_execute(Some("espera:c2:m1"), &waiting_payload),
            None
        );

        let followup_payload = PreparedPayload::FollowUpDraft {
            chat_id: Some("c2".to_string()),
            mail_card_id: None,
            contact: "Bruno".to_string(),
            draft: "Olá".to_string(),
        };
        assert_eq!(
            origin_notice_key_for_execute(Some("cobrar:c2:m2"), &followup_payload).as_deref(),
            Some("cobrar:c2:m2")
        );
        assert_eq!(
            origin_notice_key_for_execute(Some("cobrar:c20:m2"), &followup_payload),
            None
        );
    }

    #[test]
    fn agenda_proposal_removes_prior_failed_card_and_blocks_stale_dismiss_propagation() {
        let store = PreparedActionStore::new();
        let now = 1_700_000_000_000;
        let spec = PreparedActionSpec {
            idempotency_key: "proativo:agenda:ev-transient".to_string(),
            source: ActionSource::PreMeeting,
            kind: PreparedActionKind::AgendaProposal,
            title: "Alinhamento".to_string(),
            context: "De Ana · 08/12/2026 às 15:00".to_string(),
            action_label: "Criar na Agenda".to_string(),
            quota_state: DraftQuotaState::Deterministic,
            ttl_ms: None,
            payload: PreparedPayload::AgendaProposal {
                proposal_id: "ev-transient".to_string(),
                proposal_token: "tok-1".to_string(),
                title: "Alinhamento".to_string(),
                date: Some("2026-12-08".to_string()),
                time: Some("15:00".to_string()),
                duration_min: 60,
                zone: Some("America/Sao_Paulo".to_string()),
                zone_label: Some("Brasília".to_string()),
                date_note: None,
                time_note: None,
                complete: true,
            },
            policy_target: None,
        };
        let first = store.propose(spec.clone(), now).expect("first propose");
        let tok1 = first.decision_token.clone().expect("token 1");
        store
            .claim_for_execution(&first.id, &tok1, now + 10)
            .expect("claim");
        store
            .finish_execution_with_rollback(
                &first.id,
                CardState::Failed,
                "Falha transitória".to_string(),
                Some("ev-transient".to_string()),
                true,
                now + 20,
            )
            .expect("fail");

        // Novo sync com a mesma idempotency_key cria novo Awaiting e remove o Failed anterior.
        let mut retry_spec = spec.clone();
        if let PreparedPayload::AgendaProposal {
            ref mut proposal_token,
            ..
        } = retry_spec.payload
        {
            *proposal_token = "tok-2".to_string();
        }
        let second = store.propose(retry_spec, now + 30).expect("retry propose");
        assert_ne!(second.id, first.id);
        let active = store.list(now + 40);
        assert_eq!(active.len(), 1);
        assert_eq!(active[0].id, second.id);
        assert_eq!(active[0].state, CardState::Awaiting);

        // Mesmo se existir outro Failed antigo (ex.: outra chave) com o mesmo proposal_id,
        // dispensá-lo não propaga descarte para a agenda enquanto houver Awaiting ativo.
        let mut other_failed_spec = spec;
        other_failed_spec.idempotency_key = "proativo:agenda:ev-transient-alt".to_string();
        let alt = store.propose(other_failed_spec, now + 50).expect("alt");
        let alt_tok = alt.decision_token.clone().expect("alt tok");
        store
            .claim_for_execution(&alt.id, &alt_tok, now + 60)
            .expect("alt claim");
        store
            .finish_execution_with_rollback(
                &alt.id,
                CardState::Failed,
                "Falha transitória".to_string(),
                Some("ev-transient".to_string()),
                true,
                now + 70,
            )
            .expect("alt fail");
        let effects = store
            .dismiss_with_effects(&alt.id, "", now + 80)
            .expect("dismiss alt failed");
        assert_eq!(effects.view.state, CardState::Denied);
        assert!(effects.agenda_proposal.is_none());
    }

    #[test]
    fn agenda_proposal_rotates_decision_token_and_preview_when_displayed_fields_change() {
        let store = PreparedActionStore::new();
        let now = 1_700_000_000_000;
        let spec = PreparedActionSpec {
            idempotency_key: "proativo:agenda:ev-changed".to_string(),
            source: ActionSource::PreMeeting,
            kind: PreparedActionKind::AgendaProposal,
            title: "Café rápido".to_string(),
            context: "De Ana · 08/12/2026 às 10:00".to_string(),
            action_label: "Criar na Agenda".to_string(),
            quota_state: DraftQuotaState::Deterministic,
            ttl_ms: None,
            payload: PreparedPayload::AgendaProposal {
                proposal_id: "ev-changed".to_string(),
                proposal_token: "tok-prop-1".to_string(),
                title: "Café rápido".to_string(),
                date: Some("2026-12-08".to_string()),
                time: Some("10:00".to_string()),
                duration_min: 30,
                zone: Some("America/Sao_Paulo".to_string()),
                zone_label: Some("Brasília".to_string()),
                date_note: None,
                time_note: None,
                complete: true,
            },
            policy_target: None,
        };
        let card = store.propose(spec.clone(), now).expect("propose");
        let old_decision_tok = card.decision_token.clone().expect("old decision token");

        // Apenas proposal_token mudou: mantém decision_token.
        let mut same_fields = spec.clone();
        if let PreparedPayload::AgendaProposal {
            ref mut proposal_token,
            ..
        } = same_fields.payload
        {
            *proposal_token = "tok-prop-2".to_string();
        }
        let unchanged = store.propose(same_fields, now + 10).expect("same fields");
        assert_eq!(
            unchanged.decision_token.as_deref(),
            Some(old_decision_tok.as_str())
        );

        // Campo exibido mudou (horário): atualiza conteúdo, prévia e gira decision_token.
        let mut changed = spec;
        changed.context = "De Ana · 08/12/2026 às 16:00".to_string();
        if let PreparedPayload::AgendaProposal {
            ref mut proposal_token,
            ref mut time,
            ..
        } = changed.payload
        {
            *proposal_token = "tok-prop-3".to_string();
            *time = Some("16:00".to_string());
        }
        let updated = store.propose(changed, now + 20).expect("changed fields");
        let new_decision_tok = updated.decision_token.clone().expect("new decision token");
        assert_ne!(new_decision_tok, old_decision_tok);
        assert_eq!(
            updated.draft_preview.as_deref(),
            Some("Café rápido · 08/12/2026 às 16:00")
        );
        assert_eq!(
            updated
                .agenda_proposal
                .as_ref()
                .and_then(|p| p.time.as_deref()),
            Some("16:00")
        );
        // Clique sobre o conteúdo antigo é recusado.
        assert_eq!(
            store.claim_for_execution(&card.id, &old_decision_tok, now + 30),
            Err(PreparedActionError::TokenMismatch)
        );
        assert_eq!(
            store.agenda_proposal_ref(&card.id),
            Some(("ev-changed".to_string(), "tok-prop-3".to_string()))
        );
    }

    #[test]
    fn dismiss_failed_routine_step_skips_propagation_when_newer_awaiting_exists() {
        let store = PreparedActionStore::new();
        let t0 = 1_700_000_000_000;
        let old_card = store
            .propose(
                spec_passo_de_rotina("routine_step:rt-dup:2026-12-19:1", "2026-12-19"),
                t0,
            )
            .expect("old propose");
        let old_tok = old_card.decision_token.clone().expect("old token");
        store
            .claim_for_execution(&old_card.id, &old_tok, t0 + 10)
            .expect("old claim");
        store
            .finish_execution_with_rollback(
                &old_card.id,
                CardState::Failed,
                "Falha transitória".to_string(),
                None,
                true,
                t0 + 20,
            )
            .expect("old fail");

        let _new_card = store
            .propose(
                spec_passo_de_rotina("routine_step:rt-dup:2026-12-20:1", "2026-12-20"),
                t0 + 1_000,
            )
            .expect("new propose");

        let effects = store
            .dismiss_with_effects(&old_card.id, "", t0 + 1_050)
            .expect("dismiss old failed");
        assert_eq!(effects.view.state, CardState::Denied);
        assert!(effects.routine_step.is_none());
    }

    fn notice_backed_spec_for_test(idempotency_key: &str) -> PreparedActionSpec {
        if idempotency_key.starts_with("proativo:waiting:") {
            PreparedActionSpec {
                idempotency_key: idempotency_key.to_string(),
                source: ActionSource::Promise,
                kind: PreparedActionKind::WhatsAppApprovalDraft,
                title: "Responder Ana Sintetica".to_string(),
                context: "Conversa esperando".to_string(),
                action_label: "Preparar no quadro".to_string(),
                quota_state: DraftQuotaState::Ready,
                ttl_ms: Some(DRAFT_TTL_MS),
                policy_target: None,
                payload: PreparedPayload::WhatsAppApprovalDraft {
                    chat_id: "c1".to_string(),
                    contact: "Ana Sintetica".to_string(),
                    draft: "Oi, já retorno.".to_string(),
                    promise_id: None,
                },
            }
        } else if idempotency_key.starts_with("proativo:wa-followup:") {
            PreparedActionSpec {
                idempotency_key: idempotency_key.to_string(),
                source: ActionSource::Promise,
                kind: PreparedActionKind::FollowUpDraft,
                title: "Cobrar retorno de Ana Sintetica".to_string(),
                context: "Sem resposta no WhatsApp".to_string(),
                action_label: "Preparar no quadro".to_string(),
                quota_state: DraftQuotaState::Deterministic,
                ttl_ms: Some(DRAFT_TTL_MS),
                policy_target: None,
                payload: PreparedPayload::FollowUpDraft {
                    chat_id: Some("c2".to_string()),
                    mail_card_id: None,
                    contact: "Ana Sintetica".to_string(),
                    draft: "Oi, passando para saber se deu certo.".to_string(),
                },
            }
        } else if let Some(mail_id) = idempotency_key.strip_prefix("proativo:email-followup:") {
            PreparedActionSpec {
                idempotency_key: idempotency_key.to_string(),
                source: ActionSource::Email,
                kind: PreparedActionKind::OpenMailDraft,
                title: "Cobrar e-mail".to_string(),
                context: "Sem resposta por e-mail".to_string(),
                action_label: "Abrir rascunho".to_string(),
                quota_state: DraftQuotaState::Deterministic,
                ttl_ms: Some(DRAFT_TTL_MS),
                policy_target: None,
                payload: PreparedPayload::OpenMailDraft {
                    mail_card_id: mail_id.to_string(),
                    sender: "contato@example.com".to_string(),
                    subject: "Retorno pendente".to_string(),
                    draft: Some("Olá, passando para acompanhar.".to_string()),
                },
            }
        } else {
            let proposal_id = idempotency_key
                .strip_prefix("proativo:agenda:")
                .unwrap_or("ev-1");
            PreparedActionSpec {
                idempotency_key: idempotency_key.to_string(),
                source: ActionSource::PreMeeting,
                kind: PreparedActionKind::AgendaProposal,
                title: "Alinhamento".to_string(),
                context: "Proposta de agenda".to_string(),
                action_label: "Criar na Agenda".to_string(),
                quota_state: DraftQuotaState::Deterministic,
                ttl_ms: None,
                policy_target: None,
                payload: PreparedPayload::AgendaProposal {
                    proposal_id: proposal_id.to_string(),
                    proposal_token: "tok-prop-1".to_string(),
                    title: "Alinhamento".to_string(),
                    date: Some("2026-12-26".to_string()),
                    time: Some("10:00".to_string()),
                    duration_min: 30,
                    zone: Some("America/Sao_Paulo".to_string()),
                    zone_label: Some("Brasília".to_string()),
                    date_note: None,
                    time_note: None,
                    complete: true,
                },
            }
        }
    }

    #[test]
    fn dismiss_with_effects_propagates_origin_notice_key_for_all_four_kinds_and_guards_concurrent_awaiting(
    ) {
        let store = PreparedActionStore::new();
        let t0 = 1_700_000_000_000;
        for (i, (key, expected_origin)) in [
            ("proativo:waiting:espera:c1:m1", "espera:c1:m1"),
            ("proativo:wa-followup:cobrar:c2:m2", "cobrar:c2:m2"),
            ("proativo:email-followup:em-abc123", "cobrar:em-abc123:"),
            ("proativo:agenda:ev-1234", "sug:agenda:ev-1234"),
        ]
        .into_iter()
        .enumerate()
        {
            let now = t0 + (i as i64) * 1_000;
            let card = store
                .propose(notice_backed_spec_for_test(key), now)
                .expect("propose notice-backed card");
            let tok = card.decision_token.clone().expect("decision token");
            let effects = store
                .dismiss_with_effects(&card.id, &tok, now + 10)
                .expect("dismiss notice-backed card");
            assert_eq!(effects.view.state, CardState::Denied);
            assert_eq!(effects.origin_notice_key.as_deref(), Some(expected_origin));
        }

        // Cartão sem aviso proativo de origem devolve origin_notice_key = None.
        let plain = store
            .propose(
                sample_spec("mail:plain-dismiss:1", Some(DRAFT_TTL_MS)),
                t0 + 10_000,
            )
            .expect("propose plain mail");
        let plain_tok = plain.decision_token.clone().expect("plain token");
        let plain_effects = store
            .dismiss_with_effects(&plain.id, &plain_tok, t0 + 10_010)
            .expect("dismiss plain");
        assert!(plain_effects.origin_notice_key.is_none());

        // Se existir outro cartão Awaiting com a mesma idempotency_key (ex.: cartão Failed antigo
        // e novo Awaiting concorrente), dispensar o antigo não descarta o aviso proativo de origem.
        let concurrent_key = "proativo:waiting:espera:c9:m9";
        let first = store
            .propose(notice_backed_spec_for_test(concurrent_key), t0 + 20_000)
            .expect("propose first");
        let first_tok = first.decision_token.clone().expect("first tok");
        store
            .claim_for_execution(&first.id, &first_tok, t0 + 20_010)
            .expect("claim first");
        store
            .finish_execution_with_rollback(
                &first.id,
                CardState::Failed,
                "Falha transitória".to_string(),
                None,
                true,
                t0 + 20_020,
            )
            .expect("fail first");
        // Inserir um segundo Awaiting com a mesma idempotency_key simulando concorrência.
        let second = store
            .propose(notice_backed_spec_for_test(concurrent_key), t0 + 20_030)
            .expect("propose second");
        // Reintroduz o cartão antigo Failed no mapa interno para testar o guard has_other_awaiting_same_key.
        {
            let mut inner = store.lock();
            let base = inner.items.get(&second.id).expect("second exists");
            let mut stale_view = base.view.clone();
            stale_view.id = "pa-stale-failed".to_string();
            stale_view.state = CardState::Failed;
            stale_view.decision_token = None;
            let stale = Record {
                view: stale_view,
                token: None,
                idempotency_key: base.idempotency_key.clone(),
                policy_target: base.policy_target.clone(),
                payload: base.payload.clone(),
                shown_recorded: false,
                blocked_skip_recorded: false,
            };
            inner.order.push(stale.view.id.clone());
            inner.items.insert(stale.view.id.clone(), stale);
        }
        let stale_effects = store
            .dismiss_with_effects("pa-stale-failed", "", t0 + 20_040)
            .expect("dismiss stale failed");
        assert_eq!(stale_effects.view.state, CardState::Denied);
        assert!(
            stale_effects.origin_notice_key.is_none(),
            "não deve descartar aviso proativo enquanto houver outro cartão Awaiting com a mesma chave"
        );
    }

    #[test]
    fn active_snoozed_hashes_and_is_notice_snoozed_in_cover_all_four_kinds_reload_and_expiry() {
        let dir = std::env::temp_dir().join(format!(
            "lumen-prepared-actions-snooze-sync-{}",
            random_hex(6).expect("random")
        ));
        let policy = std::sync::Arc::new(Mutex::new(politica::PolicyState::default()));
        let store = PreparedActionStore::with_test_policy(Some(dir.clone()), policy);
        let t0 = 1_700_000_000_000;
        let hour = 60 * 60 * 1_000;

        let cases = [
            (
                "proativo:waiting:espera:c1:m1",
                "espera:c1:m1",
                crate::proativo::dose::Kind::Waiting,
                "c1",
            ),
            (
                "proativo:wa-followup:cobrar:c2:m2",
                "cobrar:c2:m2",
                crate::proativo::dose::Kind::FollowUp,
                "c2",
            ),
            (
                "proativo:email-followup:em-abc123:em-msg1",
                "cobrar:em-abc123:em-msg1",
                crate::proativo::dose::Kind::FollowUp,
                "em-abc123",
            ),
            (
                "proativo:agenda:ev-1234",
                "sug:agenda:ev-1234",
                crate::proativo::dose::Kind::Suggestion,
                "",
            ),
        ];

        for (i, (key, _, _, _)) in cases.iter().enumerate() {
            let now = t0 + (i as i64) * 100;
            let card = store
                .propose(notice_backed_spec_for_test(key), now)
                .expect("propose");
            let tok = card.decision_token.clone().expect("token");
            store
                .snooze(&card.id, &tok, hour, t0 + 1_000)
                .expect("snooze");
        }

        // Durante a janela de adiamento, todos os quatro avisos correspondem ao snapshot.
        let active = store.active_snoozed_hashes(t0 + 30 * 60_000);
        assert_eq!(active.len(), 4);
        for (_, notice_key, kind, chat_id) in &cases {
            assert!(
                is_notice_snoozed_in(notice_key, *kind, chat_id, &active),
                "aviso {notice_key} deveria constar como adiado"
            );
        }
        // Outra mensagem da mesma conversa de e-mail é outra cobrança: não herda o adiamento.
        assert!(!is_notice_snoozed_in(
            "cobrar:em-abc123:em-msg2",
            crate::proativo::dose::Kind::FollowUp,
            "em-abc123",
            &active
        ));
        // Aviso não relacionado ou tipo sem cartão preparado não casa.
        assert!(!is_notice_snoozed_in(
            "espera:c9:m9",
            crate::proativo::dose::Kind::Waiting,
            "c9",
            &active
        ));
        assert!(!is_notice_snoozed_in(
            "sug:rotina:r1",
            crate::proativo::dose::Kind::Suggestion,
            "",
            &active
        ));
        assert!(!is_notice_snoozed_in(
            "promessa:p1",
            crate::proativo::dose::Kind::Promise,
            "c1",
            &active
        ));

        // Após recarregar do disco, snoozed_keys persiste oculto até vencer e libera após o prazo.
        let fresh_policy = std::sync::Arc::new(Mutex::new(politica::PolicyState::default()));
        let reloaded = PreparedActionStore::with_test_policy(Some(dir.clone()), fresh_policy);
        let reloaded_active = reloaded.active_snoozed_hashes(t0 + 30 * 60_000);
        assert_eq!(reloaded_active.len(), 4);
        for (_, notice_key, kind, chat_id) in &cases {
            assert!(is_notice_snoozed_in(
                notice_key,
                *kind,
                chat_id,
                &reloaded_active
            ));
        }

        let after_expiry = reloaded.active_snoozed_hashes(t0 + 1_000 + hour);
        assert!(after_expiry.is_empty());
        for (_, notice_key, kind, chat_id) in &cases {
            assert!(!is_notice_snoozed_in(
                notice_key,
                *kind,
                chat_id,
                &after_expiry
            ));
        }

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn dismiss_and_snooze_commands_sync_proativo_before_emit_changed() {
        let codigo = include_str!("prepared_actions.rs");
        let prod = codigo.split("mod tests {").next().unwrap_or(codigo);

        let dismiss_fn = prod
            .split("pub fn prepared_actions_dismiss(")
            .nth(1)
            .and_then(|s| s.split("pub fn prepared_actions_snooze(").next())
            .expect("prepared_actions_dismiss presente");
        let dismiss_silent_pos = dismiss_fn
            .find("crate::proativo::dismiss_notice_silently(")
            .expect("prepared_actions_dismiss deve chamar dismiss_notice_silently");
        let dismiss_proativo_emit_pos = dismiss_fn
            .find("app.emit_to(crate::HUB_LABEL, \"proativo-changed\", ())")
            .expect("prepared_actions_dismiss deve emitir proativo-changed");
        let dismiss_emit_changed_pos = dismiss_fn
            .find("emit_changed(&app)")
            .expect("prepared_actions_dismiss deve chamar emit_changed");
        assert!(dismiss_silent_pos < dismiss_proativo_emit_pos);
        assert!(dismiss_proativo_emit_pos < dismiss_emit_changed_pos);

        let snooze_fn = prod
            .split("pub fn prepared_actions_snooze(")
            .nth(1)
            .and_then(|s| s.split("pub async fn prepared_actions_reprepare(").next())
            .expect("prepared_actions_snooze presente");
        let snooze_guard_pos = snooze_fn
            .find("card.source_notice_id.is_some()")
            .expect("prepared_actions_snooze deve checar source_notice_id");
        let snooze_proativo_emit_pos = snooze_fn
            .find("app.emit_to(crate::HUB_LABEL, \"proativo-changed\", ())")
            .expect("prepared_actions_snooze deve emitir proativo-changed");
        let snooze_emit_changed_pos = snooze_fn
            .find("emit_changed(&app)")
            .expect("prepared_actions_snooze deve chamar emit_changed");
        assert!(snooze_guard_pos < snooze_proativo_emit_pos);
        assert!(snooze_proativo_emit_pos < snooze_emit_changed_pos);
    }

    #[test]
    fn reprepare_personal_email_followup_restores_expired_card_with_deterministic_quota_and_ttl() {
        let store = PreparedActionStore::new();
        let t0 = 1_700_000_000_000;
        let spec = PreparedActionSpec {
            idempotency_key: "proativo:email-followup:em-1111222233334444:em-aaaa1111bbbb2222"
                .to_string(),
            source: ActionSource::Email,
            kind: PreparedActionKind::OpenMailDraft,
            title: "Cobrar resposta de Ana Sintética".to_string(),
            context: "Proposta — enviado há 3 dias sem resposta".to_string(),
            action_label: "Abrir rascunho".to_string(),
            quota_state: DraftQuotaState::Deterministic,
            ttl_ms: Some(DRAFT_TTL_MS),
            payload: PreparedPayload::OpenMailDraft {
                mail_card_id: "em-1111222233334444".to_string(),
                sender: "Ana Sintética".to_string(),
                subject: "Re: Proposta".to_string(),
                draft: Some(
                    "Olá! Passando para retomar o e-mail que enviei há 3 dias e saber se conseguiu dar uma olhada."
                        .to_string(),
                ),
            },
            policy_target: None,
        };
        let view = store.propose(spec, t0).expect("propose followup");
        assert_eq!(
            view.source_notice_id.as_deref(),
            Some("cobrar:em-1111222233334444:em-aaaa1111bbbb2222")
        );
        let old_token = view.decision_token.clone().expect("old token");

        let t_exp = t0 + DRAFT_TTL_MS;
        let target = store
            .mail_reprepare_target(&view.id, t_exp)
            .expect("mail_reprepare_target on expired em- card");
        assert_eq!(target.mail_card_id, "em-1111222233334444");
        assert_eq!(target.source, ActionSource::Email);
        assert!(target
            .draft
            .as_deref()
            .is_some_and(|d| d.contains("há 3 dias")));

        let refreshed_draft =
            "Olá! Passando para retomar o e-mail que enviei há 4 dias e saber se conseguiu dar uma olhada.";
        let refreshed = store
            .apply_reprepared_mail_draft(
                &view.id,
                Some(refreshed_draft.to_string()),
                DraftQuotaState::Deterministic,
                Some(t_exp + DRAFT_TTL_MS),
                t_exp,
            )
            .expect("apply_reprepared for em- card");
        assert_eq!(refreshed.state, CardState::Awaiting);
        assert_eq!(refreshed.quota_state, DraftQuotaState::Deterministic);
        assert_eq!(refreshed.expires_at_ms, Some(t_exp + DRAFT_TTL_MS));
        assert_eq!(refreshed.action_label, "Abrir rascunho");
        assert_eq!(refreshed.draft_full.as_deref(), Some(refreshed_draft));
        assert_eq!(
            refreshed.source_notice_id.as_deref(),
            Some("cobrar:em-1111222233334444:em-aaaa1111bbbb2222")
        );
        assert!(refreshed.receipt.is_none());
        let new_token = refreshed.decision_token.clone().expect("new token");
        assert_ne!(new_token, old_token);

        // Novo token funciona para executar após repreparo.
        assert!(store
            .claim_for_execution(&view.id, &new_token, t_exp + 1_000)
            .is_ok());

        // Compatibilidade com cartões legados sem hash de mensagem na chave.
        let legacy_spec = PreparedActionSpec {
            idempotency_key: "proativo:email-followup:em-5555666677778888".to_string(),
            policy_target: None,
            source: ActionSource::Email,
            kind: PreparedActionKind::OpenMailDraft,
            title: "Cobrar resposta de Ana Sintética".to_string(),
            context: "Proposta legada — enviado há 3 dias sem resposta".to_string(),
            action_label: "Abrir rascunho".to_string(),
            quota_state: DraftQuotaState::Deterministic,
            ttl_ms: Some(DRAFT_TTL_MS),
            payload: PreparedPayload::OpenMailDraft {
                mail_card_id: "em-5555666677778888".to_string(),
                sender: "Ana Sintética".to_string(),
                subject: "Re: Proposta legada".to_string(),
                draft: Some("Olá! Retomando o e-mail enviado há 3 dias.".to_string()),
            },
        };
        let legacy_view = store
            .propose(legacy_spec, t0)
            .expect("propose legacy followup");
        assert_eq!(
            legacy_view.source_notice_id.as_deref(),
            Some("cobrar:em-5555666677778888:")
        );
        let legacy_target = store
            .mail_reprepare_target(&legacy_view.id, t_exp)
            .expect("mail_reprepare_target on legacy expired em- card");
        assert_eq!(legacy_target.mail_card_id, "em-5555666677778888");
    }

    #[test]
    fn email_followup_new_message_on_same_thread_proposes_after_confirm_or_dismiss() {
        use crate::mail::nativo::followup::EmailFollowUp;
        use crate::mail::nativo::Provedor;
        use crate::proativo::motor::{email_followup_notice_key, email_followup_prepared_action};

        let store = PreparedActionStore::new();
        let t0 = 1_700_000_000_000;
        let thread_id = "em-thread00000042";

        let msg1 = EmailFollowUp {
            id_opaco: thread_id.into(),
            entry_id: "gm:acct1:msg-1".into(),
            conta_id: "acct1".into(),
            provedor: Provedor::Gmail,
            recipient_name: "Carla Sintética".into(),
            recipient_address: "carla@sintetico.test".into(),
            subject: "Aprovação do orçamento".into(),
            sent_ms: t0 - 4 * 86_400_000,
            elapsed_days: 4,
        };
        let card1 = store
            .propose(email_followup_prepared_action(&msg1), t0)
            .expect("propose first followup");
        assert_eq!(
            card1.source_notice_id.as_deref(),
            Some(email_followup_notice_key(&msg1).as_str())
        );

        // Confirmar (executar) a cobrança da mensagem 1 registra apenas a chave da mensagem 1.
        let tok1 = card1.decision_token.clone().expect("token 1");
        store
            .claim_for_execution(&card1.id, &tok1, t0 + 1_000)
            .expect("claim first followup");
        store
            .finish_execution(
                &card1.id,
                CardState::Confirmed,
                "Rascunho aberto.".to_string(),
                None,
                t0 + 2_000,
            )
            .expect("finish first followup");
        assert_eq!(
            store.propose(email_followup_prepared_action(&msg1), t0 + 3_000),
            Err(PreparedActionError::AlreadyExecuted)
        );

        // Segunda mensagem sem resposta na mesma thread deve gerar novo cartão com source_notice_id exato.
        let msg2 = EmailFollowUp {
            entry_id: "gm:acct1:msg-2".into(),
            sent_ms: t0 - 3 * 86_400_000,
            elapsed_days: 3,
            ..msg1.clone()
        };
        let card2 = store
            .propose(email_followup_prepared_action(&msg2), t0 + 4_000)
            .expect("propose second followup on same thread after confirm");
        assert_eq!(card2.state, CardState::Awaiting);
        assert_eq!(
            card2.source_notice_id.as_deref(),
            Some(email_followup_notice_key(&msg2).as_str())
        );
        assert_ne!(card2.source_notice_id, card1.source_notice_id);

        // Dispensar a cobrança da mensagem 2 também não deve bloquear uma terceira mensagem na mesma thread.
        let tok2 = card2.decision_token.clone().expect("token 2");
        store
            .dismiss_with_effects(&card2.id, &tok2, t0 + 5_000)
            .expect("dismiss second followup");
        assert_eq!(
            store.propose(email_followup_prepared_action(&msg2), t0 + 6_000),
            Err(PreparedActionError::AlreadyExecuted)
        );

        let msg3 = EmailFollowUp {
            entry_id: "gm:acct1:msg-3".into(),
            sent_ms: t0 - 2 * 86_400_000,
            elapsed_days: 2,
            ..msg1
        };
        let card3 = store
            .propose(email_followup_prepared_action(&msg3), t0 + 7_000)
            .expect("propose third followup on same thread after dismiss");
        assert_eq!(card3.state, CardState::Awaiting);
        assert_eq!(
            card3.source_notice_id.as_deref(),
            Some(email_followup_notice_key(&msg3).as_str())
        );
        assert_ne!(card3.source_notice_id, card2.source_notice_id);
    }

    #[test]
    fn prepared_actions_reprepare_branches_on_em_prefix_before_quadro() {
        let codigo = include_str!("prepared_actions.rs");
        let prod = codigo.split("mod tests {").next().unwrap_or(codigo);
        let reprep_fn = prod
            .split("pub async fn prepared_actions_reprepare(")
            .nth(1)
            .expect("prepared_actions_reprepare presente");
        let body = reprep_fn
            .split("pub struct ConfirmTaskOutcome")
            .next()
            .unwrap_or(reprep_fn);
        let em_branch_pos = body
            .find("starts_with(\"em-\")")
            .expect("prepared_actions_reprepare deve checar prefixo em-");
        let followup_pos = body
            .find("crate::mail::nativo::followup::repreparar_rascunho_thread")
            .expect("prepared_actions_reprepare deve rotear em- para repreparar_rascunho_thread");
        let quadro_pos = body
            .find("crate::mail::quadro::prepare_draft_for_card")
            .expect("prepared_actions_reprepare deve manter caminho do quadro para mail-");
        assert!(
            em_branch_pos < followup_pos && followup_pos < quadro_pos,
            "ramo em- deve rodar antes de crate::mail::quadro::prepare_draft_for_card"
        );
    }

    #[test]
    fn watcher_and_radar_snooze_and_feedback_use_canonical_watcher_hash() {
        let policy = std::sync::Arc::new(Mutex::new(politica::PolicyState::default()));
        let store = PreparedActionStore::with_test_policy(None, policy.clone());
        let now = 1_796_000_000_000;
        let radar_watcher_id = "vg-radar-noisy-1";
        let other_watcher_id = "vg-radar-other-2";
        let expected_hash = politica::opaque_target(Some(radar_watcher_id)).expect("canonical tg-");

        let specs = crate::vigia::resumo::prepared_actions_for_alerts_with_targets(
            &[(
                Some(radar_watcher_id.to_string()),
                crate::vigia::resumo::AlertLine::Radar {
                    tema: "Release".to_string(),
                    source_url: Some("https://docs.example.test/releases".to_string()),
                    excerpt: Some("v2.0 disponível".to_string()),
                },
            )],
            now,
        );
        assert_eq!(specs.len(), 2);
        assert_eq!(
            specs[0].policy_target.as_deref(),
            Some(expected_hash.as_str())
        );
        assert_eq!(
            specs[1].policy_target.as_deref(),
            Some(expected_hash.as_str())
        );

        let task_view = store
            .propose(specs[0].clone(), now)
            .expect("propose radar task");
        let task_tok = task_view.decision_token.clone().expect("task token");

        // 1) Snooze grava RuleKind::Snooze sob o hash canônico do vigia e bloqueia o broker para este vigia.
        store
            .snooze(&task_view.id, &task_tok, 60 * 60 * 1_000, now + 1_000)
            .expect("snooze radar card");
        {
            let pol = policy.lock().unwrap();
            let snooze_rule = pol
                .rules
                .iter()
                .find(|r| r.kind == politica::RuleKind::Snooze)
                .expect("snooze rule recorded");
            assert_eq!(snooze_rule.alert_type, Some(AlertType::Vigia));
            assert_eq!(
                snooze_rule.target_hash.as_deref(),
                Some(expected_hash.as_str())
            );
            assert!(
                pol.is_blocked(AlertType::Vigia, Some(radar_watcher_id), now + 2_000),
                "broker deve bloquear o vigia adiado durante a janela de snooze"
            );
            assert!(
                !pol.is_blocked(AlertType::Vigia, Some(other_watcher_id), now + 2_000),
                "outro vigia não deve ser bloqueado pelo snooze do primeiro"
            );
        }

        // Uma nova proposta para o mesmo vigia durante o snooze também é bloqueada mesmo com outra idempotency_key.
        let later_specs = crate::vigia::resumo::prepared_actions_for_alerts_with_targets(
            &[(
                Some(radar_watcher_id.to_string()),
                crate::vigia::resumo::AlertLine::Radar {
                    tema: "Release".to_string(),
                    source_url: None,
                    excerpt: Some("v2.1 disponível".to_string()),
                },
            )],
            now + 3_000,
        );
        assert_eq!(
            store.propose(later_specs[0].clone(), now + 3_000),
            Err(PreparedActionError::Blocked)
        );

        // 2) Após expirar o snooze, dispensas repetidas reduzem utility_score com peso 2x (-40 por dispensa).
        let after_snooze = now + 2 * 60 * 60 * 1_000;
        let baseline_target = policy.lock().unwrap().utility_score(
            AlertType::Vigia,
            Some(radar_watcher_id),
            after_snooze,
        );
        let baseline_other = policy.lock().unwrap().utility_score(
            AlertType::Vigia,
            Some(other_watcher_id),
            after_snooze,
        );

        for i in 0..3 {
            let t = after_snooze + i * 1_000;
            let batch = crate::vigia::resumo::prepared_actions_for_alerts_with_targets(
                &[(
                    Some(radar_watcher_id.to_string()),
                    crate::vigia::resumo::AlertLine::Radar {
                        tema: "Release".to_string(),
                        source_url: None,
                        excerpt: Some(format!("v2.{i}")),
                    },
                )],
                t,
            );
            let card = store
                .propose(batch[0].clone(), t)
                .expect("propose after snooze");
            let tok = card.decision_token.clone().expect("tok");
            store
                .dismiss_with_effects(&card.id, &tok, t + 100)
                .expect("dismiss radar card");
        }

        let pol = policy.lock().unwrap();
        let after_target = pol.utility_score(
            AlertType::Vigia,
            Some(radar_watcher_id),
            after_snooze + 5_000,
        );
        let after_other = pol.utility_score(
            AlertType::Vigia,
            Some(other_watcher_id),
            after_snooze + 5_000,
        );
        // 3 dispensas: peso 2x (-40 * 3 = -120) para o mesmo vigia vs peso 1x (-20 * 3 = -60) para outro vigia.
        assert_eq!(after_target - baseline_target, -120);
        assert_eq!(after_other - baseline_other, -60);
        assert_eq!(
            pol.inferred_preference(
                AlertType::Vigia,
                Some(radar_watcher_id),
                after_snooze + 5_000
            ),
            Some(false)
        );
    }

    #[test]
    fn watcher_confirm_updates_utility_score_with_2x_target_weight() {
        let policy = std::sync::Arc::new(Mutex::new(politica::PolicyState::default()));
        let store = PreparedActionStore::with_test_policy(None, policy.clone());
        let now = 1_796_000_000_000;
        let ci_watcher_id = "vg-ci-main";
        let other_watcher_id = "vg-ci-other";

        let specs = crate::vigia::resumo::prepared_actions_for_alerts_with_targets(
            &[(
                Some(ci_watcher_id.to_string()),
                crate::vigia::resumo::AlertLine::Ci {
                    repo: "owner/repo".to_string(),
                    sha: "deadbeef".to_string(),
                    workflow: "CI".to_string(),
                },
            )],
            now,
        );
        let inspect = store
            .propose(specs[0].clone(), now)
            .expect("propose ci inspect");
        let tok = inspect.decision_token.clone().expect("tok");
        store
            .claim_for_execution(&inspect.id, &tok, now + 100)
            .expect("claim");
        store
            .finish_execution(
                &inspect.id,
                CardState::Confirmed,
                "Aberto".to_string(),
                None,
                now + 200,
            )
            .expect("complete");

        let pol = policy.lock().unwrap();
        // Outcome::Clicou vale +30; com peso 2x no alvo canônico = +60 vs +30 em outro vigia.
        assert_eq!(
            pol.utility_score(AlertType::Vigia, Some(ci_watcher_id), now + 300),
            60
        );
        assert_eq!(
            pol.utility_score(AlertType::Vigia, Some(other_watcher_id), now + 300),
            30
        );
    }

    #[test]
    fn expired_email_followup_draft_supports_reprepare_and_serializes_capability() {
        let store = PreparedActionStore::new();
        let t0 = 5_000_000_000;
        let spec = PreparedActionSpec {
            idempotency_key: "briefing:2026-12-28:mail-followup:em-aaaa1111bbbb2222".to_string(),
            policy_target: None,
            source: ActionSource::DailyBriefing,
            kind: PreparedActionKind::FollowUpDraft,
            title: "Cobrar e-mail de Alice".to_string(),
            context: "Proposta trimestral (há 3 dias).".to_string(),
            action_label: "Abrir rascunho".to_string(),
            quota_state: DraftQuotaState::Deterministic,
            ttl_ms: Some(DRAFT_TTL_MS),
            payload: PreparedPayload::FollowUpDraft {
                chat_id: None,
                mail_card_id: Some("em-aaaa1111bbbb2222".to_string()),
                contact: "Alice".to_string(),
                draft: "Olá, Alice,\n\nPassando para retomar o assunto.".to_string(),
            },
        };
        let view = store.propose(spec, t0).expect("propose email followup");
        assert!(view.can_reprepare_mail_draft);
        let serialized = serde_json::to_value(&view).expect("serialize PreparedActionView");
        assert_eq!(serialized["canReprepareMailDraft"], serde_json::json!(true));
        let old_token = view.decision_token.clone().expect("old token");

        let t_exp = t0 + DRAFT_TTL_MS;
        let target = store
            .mail_reprepare_target(&view.id, t_exp)
            .expect("mail_reprepare_target on expired email FollowUpDraft");
        assert_eq!(target.mail_card_id, "em-aaaa1111bbbb2222");
        assert_eq!(target.source, ActionSource::DailyBriefing);
        assert_eq!(target.kind, PreparedActionKind::FollowUpDraft);
        assert!(requires_active_followup(&target));
        assert!(target
            .draft
            .as_deref()
            .is_some_and(|d| d.contains("retomar o assunto")));

        let refreshed_draft = "Olá, Alice! Passando para cobrar retorno sobre a proposta.";
        let refreshed = store
            .apply_reprepared_mail_draft(
                &view.id,
                Some(refreshed_draft.to_string()),
                DraftQuotaState::Deterministic,
                Some(t_exp + DRAFT_TTL_MS),
                t_exp,
            )
            .expect("apply_reprepared on email FollowUpDraft");
        assert_eq!(refreshed.state, CardState::Awaiting);
        assert!(refreshed.can_reprepare_mail_draft);
        assert_eq!(refreshed.quota_state, DraftQuotaState::Deterministic);
        assert_eq!(refreshed.expires_at_ms, Some(t_exp + DRAFT_TTL_MS));
        assert_eq!(refreshed.action_label, "Abrir rascunho");
        assert_eq!(refreshed.draft_full.as_deref(), Some(refreshed_draft));
        assert!(refreshed.receipt.is_none());
        let new_token = refreshed.decision_token.clone().expect("new token");
        assert_ne!(new_token, old_token);

        assert!(store
            .claim_for_execution(&view.id, &new_token, t_exp + 1_000)
            .is_ok());
    }

    #[test]
    fn whatsapp_and_blank_mail_followup_drafts_reject_reprepare_and_omit_flag() {
        let store = PreparedActionStore::new();
        let t0 = 6_000_000_000;
        let wa_spec = PreparedActionSpec {
            idempotency_key: "briefing:2026-12-28:wa-followup:5500999990000".to_string(),
            policy_target: None,
            source: ActionSource::DailyBriefing,
            kind: PreparedActionKind::FollowUpDraft,
            title: "Cobrar WhatsApp de Alice".to_string(),
            context: "Conversa sem resposta.".to_string(),
            action_label: "Cobrar".to_string(),
            quota_state: DraftQuotaState::Deterministic,
            ttl_ms: Some(DRAFT_TTL_MS),
            payload: PreparedPayload::FollowUpDraft {
                chat_id: Some("5500999990000@s.whatsapp.net".to_string()),
                mail_card_id: None,
                contact: "Alice".to_string(),
                draft: "Oi, conseguiu ver?".to_string(),
            },
        };
        let blank_mail_spec = PreparedActionSpec {
            idempotency_key: "briefing:2026-12-28:mail-followup:blank".to_string(),
            policy_target: None,
            source: ActionSource::DailyBriefing,
            kind: PreparedActionKind::FollowUpDraft,
            title: "Cobrar e-mail sem id".to_string(),
            context: "Sem id válido.".to_string(),
            action_label: "Abrir rascunho".to_string(),
            quota_state: DraftQuotaState::Deterministic,
            ttl_ms: Some(DRAFT_TTL_MS),
            payload: PreparedPayload::FollowUpDraft {
                chat_id: None,
                mail_card_id: Some("   ".to_string()),
                contact: "Alice".to_string(),
                draft: "Olá!".to_string(),
            },
        };

        for spec in [wa_spec, blank_mail_spec] {
            let view = store.propose(spec, t0).expect("propose");
            assert!(!view.can_reprepare_mail_draft);
            let serialized = serde_json::to_value(&view).expect("serialize");
            assert!(
                serialized.get("canReprepareMailDraft").is_none(),
                "canReprepareMailDraft deve ser omitido quando false"
            );
            let t_exp = t0 + DRAFT_TTL_MS;
            assert_eq!(
                store.mail_reprepare_target(&view.id, t_exp),
                Err(PreparedActionError::Internal)
            );
            assert_eq!(
                store.apply_reprepared_mail_draft(
                    &view.id,
                    Some("novo texto".to_string()),
                    DraftQuotaState::Deterministic,
                    Some(t_exp + DRAFT_TTL_MS),
                    t_exp,
                ),
                Err(PreparedActionError::Internal)
            );
        }
    }

    #[test]
    fn requires_active_followup_enforces_email_and_followup_draft_only() {
        let email_open = MailReprepareTarget {
            mail_card_id: "em-1111".to_string(),
            source: ActionSource::Email,
            kind: PreparedActionKind::OpenMailDraft,
            draft: None,
        };
        let briefing_followup = MailReprepareTarget {
            mail_card_id: "em-2222".to_string(),
            source: ActionSource::DailyBriefing,
            kind: PreparedActionKind::FollowUpDraft,
            draft: None,
        };
        let promise_open = MailReprepareTarget {
            mail_card_id: "em-3333".to_string(),
            source: ActionSource::Promise,
            kind: PreparedActionKind::OpenMailDraft,
            draft: None,
        };
        assert!(requires_active_followup(&email_open));
        assert!(requires_active_followup(&briefing_followup));
        assert!(!requires_active_followup(&promise_open));
    }

    #[test]
    fn reconcile_email_reply_removes_stale_awaiting_and_preserves_newsletter_and_terminal() {
        let store = PreparedActionStore::new();
        let now = 1_700_000_000_000;

        let make_email_reply = |id: &str, ttl_ms: Option<i64>| PreparedActionSpec {
            idempotency_key: format!("email:reply:{id}"),
            source: ActionSource::Email,
            kind: PreparedActionKind::OpenMailDraft,
            title: format!("E-mail de Ana ({id})"),
            context: "Assunto sintético".to_string(),
            action_label: "Abrir rascunho".to_string(),
            quota_state: DraftQuotaState::Deterministic,
            ttl_ms,
            payload: PreparedPayload::OpenMailDraft {
                mail_card_id: id.to_string(),
                sender: "Ana Sintética".to_string(),
                subject: "Assunto sintético".to_string(),
                draft: Some("Olá, confirmo o recebimento.".to_string()),
            },
            policy_target: None,
        };

        let stale_reply = store
            .propose(make_email_reply("mail-stale", None), now)
            .expect("stale email reply");
        let active_reply = store
            .propose(make_email_reply("mail-active", Some(DRAFT_TTL_MS)), now + 1)
            .expect("active email reply");
        let confirmed_reply = store
            .propose(
                make_email_reply("mail-confirmed", Some(DRAFT_TTL_MS)),
                now + 2,
            )
            .expect("confirmed email reply");
        let denied_reply = store
            .propose(make_email_reply("mail-denied", Some(DRAFT_TTL_MS)), now + 3)
            .expect("denied email reply");
        let expired_reply = store
            .propose(make_email_reply("mail-expired", Some(100)), now + 4)
            .expect("expired email reply");

        let newsletter = store
            .propose(
                PreparedActionSpec {
                    idempotency_key: "email:newsletter:nl-sintetico-1".to_string(),
                    source: ActionSource::Email,
                    kind: PreparedActionKind::NewsletterCleanup,
                    title: "Limpar newsletter de Boletim".to_string(),
                    context: "Boletim · Regra local".to_string(),
                    action_label: "Limpar newsletters".to_string(),
                    quota_state: DraftQuotaState::Deterministic,
                    ttl_ms: None,
                    payload: PreparedPayload::NewsletterCleanup {
                        addresses: vec!["boletim@sintetico.test".to_string()],
                        sender_count: 1,
                        capability_summary: "Regra local de auto-arquivamento (desfazível)"
                            .to_string(),
                        top_senders: vec!["Boletim".to_string()],
                    },
                    policy_target: None,
                },
                now + 5,
            )
            .expect("newsletter card");

        let confirmed_token = confirmed_reply
            .decision_token
            .clone()
            .expect("confirmed token");
        store
            .claim_for_execution(&confirmed_reply.id, &confirmed_token, now + 10)
            .expect("claim confirmed reply");
        store
            .finish_execution(
                &confirmed_reply.id,
                CardState::Confirmed,
                "Rascunho aberto.".to_string(),
                None,
                now + 11,
            )
            .expect("finish confirmed reply");

        let denied_token = denied_reply.decision_token.clone().expect("denied token");
        store
            .dismiss(&denied_reply.id, &denied_token, now + 12)
            .expect("dismiss reply");

        // Avança o relógio para expirar `expired_reply` antes de reconciliar.
        let listed_before = store.list(now + 200);
        assert!(listed_before
            .iter()
            .any(|c| c.id == expired_reply.id && c.state == CardState::Expired));

        let active_keys: std::collections::HashSet<String> =
            ["email:reply:mail-active".to_string()]
                .into_iter()
                .collect();
        store.reconcile_live_prefix("email:reply:", &active_keys);

        let remaining = store.list(now + 210);
        assert!(
            !remaining.iter().any(|c| c.id == stale_reply.id),
            "cartão Awaiting obsoleto de email:reply: deve ser removido"
        );
        assert!(
            remaining
                .iter()
                .any(|c| c.id == active_reply.id && c.state == CardState::Awaiting),
            "cartão ativo de email:reply: deve permanecer"
        );
        assert!(
            remaining
                .iter()
                .any(|c| c.id == newsletter.id && c.state == CardState::Awaiting),
            "cartão email:newsletter:* deve permanecer intacto"
        );
        assert!(
            remaining
                .iter()
                .any(|c| c.id == confirmed_reply.id && c.state == CardState::Confirmed),
            "histórico Confirmed deve permanecer"
        );
        assert!(
            store
                .lock()
                .items
                .get(&denied_reply.id)
                .is_some_and(|rec| rec.view.state == CardState::Denied),
            "histórico Denied deve permanecer no store"
        );
        assert!(
            remaining
                .iter()
                .any(|c| c.id == expired_reply.id && c.state == CardState::Expired),
            "histórico Expired deve permanecer"
        );
    }

    #[test]
    fn reconcile_promise_prefix_removes_stale_task_reply_and_mail_reply_and_preserves_active_and_terminal(
    ) {
        use crate::proativo::estado::{PState, Promise, PromiseChannel};
        use crate::proativo::motor::promise_prepared_actions_with_subject;

        let store = PreparedActionStore::new();
        let now = 1_700_000_000_000;

        let wa_stale = Promise {
            id: "pr-wa-stale".into(),
            chat_id: "wa-chat-1".into(),
            msg_id: "wa-msg-1".into(),
            channel: PromiseChannel::Whatsapp,
            date: Some("2026-12-20".into()),
            why: None,
            state: PState::Open,
            at_ms: now - 10_000,
        };
        let mail_stale = Promise {
            id: "pr-mail-stale".into(),
            chat_id: "em-thread-1".into(),
            msg_id: "em-msg-1".into(),
            channel: PromiseChannel::Email,
            date: None,
            why: Some("data a confirmar".into()),
            state: PState::Reminded,
            at_ms: now - 9_000,
        };
        let active_promise = Promise {
            id: "pr-wa-active".into(),
            chat_id: "wa-chat-2".into(),
            msg_id: "wa-msg-2".into(),
            channel: PromiseChannel::Whatsapp,
            date: Some("2026-12-21".into()),
            why: None,
            state: PState::Open,
            at_ms: now - 8_000,
        };
        let terminal_promise = Promise {
            id: "pr-wa-terminal".into(),
            chat_id: "wa-chat-3".into(),
            msg_id: "wa-msg-3".into(),
            channel: PromiseChannel::Whatsapp,
            date: None,
            why: None,
            state: PState::Open,
            at_ms: now - 7_000,
        };

        let mut stale_ids = Vec::new();
        for spec in promise_prepared_actions_with_subject(
            &wa_stale,
            "Ana Sintética",
            "",
            "Envio o arquivo hoje.",
        ) {
            stale_ids.push(store.propose(spec, now).expect("wa stale").id);
        }
        for spec in promise_prepared_actions_with_subject(
            &mail_stale,
            "Bruno Sintético",
            "Proposta comercial",
            "Mando a revisão por e-mail.",
        ) {
            stale_ids.push(store.propose(spec, now + 1).expect("mail stale").id);
        }
        assert_eq!(stale_ids.len(), 4);

        let active_specs = promise_prepared_actions_with_subject(
            &active_promise,
            "Carla Sintética",
            "",
            "Confirmo amanhã cedo.",
        );
        let active_keys: std::collections::HashSet<String> = active_specs
            .iter()
            .map(|s| s.idempotency_key.clone())
            .collect();
        let mut active_ids = Vec::new();
        for spec in active_specs {
            active_ids.push(store.propose(spec, now + 2).expect("active promise").id);
        }

        let terminal_views: Vec<PreparedActionView> = promise_prepared_actions_with_subject(
            &terminal_promise,
            "Diego Sintético",
            "",
            "Te retorno depois.",
        )
        .into_iter()
        .map(|spec| store.propose(spec, now + 3).expect("terminal promise"))
        .collect();
        let dismissed_task = &terminal_views[0];
        let confirmed_reply = &terminal_views[1];
        store
            .dismiss(
                &dismissed_task.id,
                dismissed_task
                    .decision_token
                    .as_deref()
                    .expect("task token"),
                now + 10,
            )
            .expect("dismiss task");
        store
            .claim_for_execution(
                &confirmed_reply.id,
                confirmed_reply
                    .decision_token
                    .as_deref()
                    .expect("reply token"),
                now + 11,
            )
            .expect("claim reply");
        store
            .finish_execution(
                &confirmed_reply.id,
                CardState::Confirmed,
                "Rascunho preparado.".to_string(),
                None,
                now + 12,
            )
            .expect("confirm reply");

        store.reconcile_live_prefix("promise:", &active_keys);

        let remaining = store.list(now + 20);
        for stale_id in &stale_ids {
            assert!(
                !remaining.iter().any(|c| &c.id == stale_id),
                "cartão Awaiting obsoleto {stale_id} de promise:* deve ser removido"
            );
        }
        for active_id in &active_ids {
            assert!(
                remaining
                    .iter()
                    .any(|c| &c.id == active_id && c.state == CardState::Awaiting),
                "cartão ativo {active_id} de promise:* deve permanecer"
            );
        }
        assert!(
            store
                .lock()
                .items
                .get(&dismissed_task.id)
                .is_some_and(|rec| rec.view.state == CardState::Denied),
            "cartão Denied de promise:task: deve permanecer no histórico do store"
        );
        assert!(
            remaining
                .iter()
                .any(|c| c.id == confirmed_reply.id && c.state == CardState::Confirmed),
            "cartão Confirmed de promise:reply: deve permanecer no histórico"
        );
    }

    #[test]
    fn sync_live_sources_reconciles_email_reply_and_promise_before_propose() {
        let codigo = include_str!("prepared_actions.rs");
        let prod = codigo.split("mod tests {").next().unwrap_or(codigo);
        let sync_fn = prod
            .split("fn sync_live_sources(now: i64) {")
            .nth(1)
            .expect("sync_live_sources presente");
        let body = sync_fn
            .split("pub struct ExecuteOutcome")
            .next()
            .unwrap_or(sync_fn);

        let email_reconcile = body
            .find("reconcile_live_prefix(\"email:reply:\"")
            .expect("sync_live_sources deve reconciliar email:reply:");
        let email_propose = body
            .find("for spec in email_specs")
            .expect("sync_live_sources deve propor email_specs");
        assert!(
            email_reconcile < email_propose,
            "reconciliação de email:reply: deve ocorrer antes de propor email_specs"
        );

        let promise_reconcile = body
            .find("reconcile_live_prefix(\"promise:\"")
            .expect("sync_live_sources deve reconciliar promise:");
        let promise_propose = body
            .find("for spec in promise_specs")
            .expect("sync_live_sources deve propor promise_specs");
        assert!(
            promise_reconcile < promise_propose,
            "reconciliação de promise: deve ocorrer antes de propor promise_specs"
        );
    }
}
