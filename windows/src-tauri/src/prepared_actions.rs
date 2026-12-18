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
use std::sync::{LazyLock, Mutex, MutexGuard, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, WebviewWindow};

use crate::action_cards::{can_transition, random_hex, tokens_match, CardState};
use crate::mochi::sanitize::sanitize_external_text;

/// Prazo padrão de validade de um rascunho preparado: 24 horas (J2.5).
pub const DRAFT_TTL_MS: i64 = 24 * 60 * 60 * 1_000;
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
    ScheduledCheck,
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
        tool_id: String,
        arguments: serde_json::Value,
        risk: crate::mochi::registry::RiskLevel,
        summary: String,
        resumos: Vec<String>,
        remaining_steps: Vec<String>,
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
    /// Tarefa pré-preenchida (quando `kind == CreateTaskProposal`).
    pub task_draft: Option<TaskDraftPayload>,
    /// Detalhes higienizados do passo de rotina (quando `kind == RoutineStep`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub routine_step: Option<RoutineStepView>,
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
            Self::Internal => "Erro interno ao preparar a ação.",
        })
    }
}

struct Record {
    view: PreparedActionView,
    token: Option<String>,
    idempotency_key: String,
    payload: PreparedPayload,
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
        if to == CardState::Expired {
            self.view.quota_state = DraftQuotaState::Expired;
            self.view.draft_preview = None;
        }
        self.view.receipt = Some(PreparedReceipt {
            outcome: to,
            message,
            at_ms: now_ms,
            target_ref,
        });
    }
}

#[derive(Default)]
struct Inner {
    items: HashMap<String, Record>,
    order: Vec<String>,
    executed_keys: HashSet<String>,
    dismissed_keys: HashSet<String>,
}

/// Armazém em memória das ações preparadas (sem timer, sem gravação de rascunho em disco).
pub struct PreparedActionStore {
    inner: Mutex<Inner>,
}

impl Default for PreparedActionStore {
    fn default() -> Self {
        Self::new()
    }
}

fn clean_text(raw: &str, max: usize) -> String {
    sanitize_external_text(raw, max)
}

fn preview_from_payload(
    payload: &PreparedPayload,
) -> (
    Option<String>,
    Option<TaskDraftPayload>,
    Option<RoutineStepView>,
) {
    match payload {
        PreparedPayload::OpenMailDraft { draft, .. } => (
            draft
                .as_deref()
                .map(|d| clean_text(d, MAX_DRAFT_CHARS))
                .filter(|d| !d.is_empty()),
            None,
            None,
        ),
        PreparedPayload::CreateTaskProposal { task } => (None, Some(task.clone()), None),
        PreparedPayload::WhatsAppApprovalDraft { draft, .. }
        | PreparedPayload::FollowUpDraft { draft, .. } => (
            Some(clean_text(draft, MAX_DRAFT_CHARS)).filter(|d| !d.is_empty()),
            None,
            None,
        ),
        PreparedPayload::InspectTarget { target, .. } => (
            Some(clean_text(target, MAX_CONTEXT_CHARS)).filter(|d| !d.is_empty()),
            None,
            None,
        ),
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
            };
            (draft_preview, None, Some(view))
        }
    }
}

impl PreparedActionStore {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(Inner::default()),
        }
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn expire_due(inner: &mut Inner, now_ms: i64) {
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
            }
        }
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
    /// estiver aguardando; se já foi executada nesta sessão, devolve o cartão existente ou erro.
    pub fn propose(
        &self,
        spec: PreparedActionSpec,
        now_ms: i64,
    ) -> Result<PreparedActionView, PreparedActionError> {
        let mut inner = self.lock();
        Self::expire_due(&mut inner, now_ms);

        if let Some(existing) = inner
            .items
            .values()
            .find(|r| r.idempotency_key == spec.idempotency_key && !r.view.state.is_terminal())
        {
            return Ok(existing.view.clone());
        }
        if inner.executed_keys.contains(&spec.idempotency_key)
            || inner.dismissed_keys.contains(&spec.idempotency_key)
        {
            return Err(PreparedActionError::AlreadyExecuted);
        }

        let id = format!(
            "pa_{}",
            random_hex(12).map_err(|_| PreparedActionError::Internal)?
        );
        let token = random_hex(16).map_err(|_| PreparedActionError::Internal)?;
        let (draft_preview, task_draft, routine_step) = preview_from_payload(&spec.payload);
        let expires_at_ms = spec.ttl_ms.map(|ttl| now_ms.saturating_add(ttl.max(1)));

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
                draft_preview,
                task_draft,
                routine_step,
                receipt: None,
            },
            token: Some(token.clone()),
            idempotency_key: spec.idempotency_key,
            payload: spec.payload,
        };
        rec.set_state(CardState::Awaiting);
        rec.view.decision_token = Some(token);
        let view = rec.view.clone();
        inner.items.insert(id.clone(), rec);
        inner.order.push(id);
        Self::trim(&mut inner);
        Ok(view)
    }

    /// Lista itens pendentes (mais recentes primeiro) e recibos recentes ainda abertos na sessão.
    pub fn list(&self, now_ms: i64) -> Vec<PreparedActionView> {
        let mut inner = self.lock();
        Self::expire_due(&mut inner, now_ms);
        let mut out: Vec<PreparedActionView> = inner
            .order
            .iter()
            .rev()
            .filter_map(|id| inner.items.get(id))
            .filter(|rec| {
                rec.view.state == CardState::Awaiting || rec.view.state == CardState::Confirmed
            })
            .map(|rec| rec.view.clone())
            .collect();
        out.sort_by_key(|v| {
            (
                v.state != CardState::Awaiting,
                std::cmp::Reverse(v.created_at_ms),
            )
        });
        out
    }

    /// Verifica estado, validade e token em tempo constante sob o mesmo lock, consumindo o token
    /// de uso único e transitando `Awaiting -> Allowed -> Executing`.
    pub fn claim_for_execution(
        &self,
        id: &str,
        token: &str,
        now_ms: i64,
    ) -> Result<PreparedPayload, PreparedActionError> {
        let mut inner = self.lock();
        Self::expire_due(&mut inner, now_ms);
        let rec = inner
            .items
            .get_mut(id)
            .ok_or(PreparedActionError::NotFound)?;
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
        let key = rec.idempotency_key.clone();
        let payload = rec.payload.clone();
        rec.set_state(CardState::Executing);
        if !inner.executed_keys.insert(key) {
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
        Ok(payload)
    }

    /// Fecha uma ação em `Executing` com recibo (`Confirmed` ou `Failed`).
    pub fn finish_execution(
        &self,
        id: &str,
        outcome: CardState,
        message: String,
        target_ref: Option<String>,
        now_ms: i64,
    ) -> Result<PreparedActionView, PreparedActionError> {
        let mut inner = self.lock();
        let rec = inner
            .items
            .get_mut(id)
            .ok_or(PreparedActionError::NotFound)?;
        rec.close(outcome, message, target_ref, now_ms);
        Ok(rec.view.clone())
    }

    /// Dispensa uma ação aguardando ou expirada (`Awaiting`/`Expired` -> `Denied`).
    /// Para ações aguardando não expiradas, valida o token em tempo constante.
    /// Para ações expiradas (`CardState::Expired` ou `DraftQuotaState::Expired`), permite dispensar
    /// para limpar a fila ativa sem retornar `PreparedActionError::Expired`.
    pub fn dismiss(
        &self,
        id: &str,
        token: &str,
        now_ms: i64,
    ) -> Result<PreparedActionView, PreparedActionError> {
        let mut inner = self.lock();
        Self::expire_due(&mut inner, now_ms);
        let rec = inner
            .items
            .get_mut(id)
            .ok_or(PreparedActionError::NotFound)?;
        let dismissed_key = rec.idempotency_key.clone();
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
                        Some(expected) if !token.is_empty() && tokens_match(expected, token) => {}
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
            CardState::Expired => {
                rec.view.state = CardState::Denied;
                rec.token = None;
                rec.view.decision_token = None;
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
        inner.dismissed_keys.insert(dismissed_key);
        Ok(view)
    }

    /// Obtém o `mail_card_id` de um cartão `OpenMailDraft` aguardando ou expirado para repreparar o rascunho.
    pub fn mail_card_id(&self, id: &str, now_ms: i64) -> Result<String, PreparedActionError> {
        let mut inner = self.lock();
        Self::expire_due(&mut inner, now_ms);
        let rec = inner.items.get(id).ok_or(PreparedActionError::NotFound)?;
        if !matches!(rec.view.state, CardState::Awaiting | CardState::Expired) {
            return Err(PreparedActionError::AlreadyDecided);
        }
        match &rec.payload {
            PreparedPayload::OpenMailDraft { mail_card_id, .. } => Ok(mail_card_id.clone()),
            _ => Err(PreparedActionError::Internal),
        }
    }

    /// Atualiza um cartão `OpenMailDraft` com o novo rascunho preparado, renovando validade de 24 h
    /// e emitindo um novo token de uso único no estado `Awaiting`.
    pub fn apply_reprepared_mail_draft(
        &self,
        id: &str,
        draft: Option<String>,
        quota_state: DraftQuotaState,
        expires_at_ms: Option<i64>,
        now_ms: i64,
    ) -> Result<PreparedActionView, PreparedActionError> {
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
                draft: stored_draft,
                ..
            } => {
                *stored_draft = draft.clone();
            }
            _ => return Err(PreparedActionError::Internal),
        }
        let token = random_hex(16).map_err(|_| PreparedActionError::Internal)?;
        let (draft_preview, _, _) = preview_from_payload(&rec.payload);
        let key = rec.idempotency_key.clone();
        rec.view.state = CardState::Awaiting;
        rec.view.quota_state = quota_state;
        rec.view.expires_at_ms = expires_at_ms;
        rec.view.action_label = if draft_preview.is_some() {
            "Abrir rascunho".to_string()
        } else {
            "Abrir resposta".to_string()
        };
        rec.view.draft_preview = draft_preview;
        rec.view.receipt = None;
        rec.view.decision_token = Some(token.clone());
        rec.token = Some(token);
        let view = rec.view.clone();
        inner.dismissed_keys.remove(&key);
        inner.executed_keys.remove(&key);
        let _ = now_ms;
        Ok(view)
    }

    /// Confirma uma proposta de tarefa de forma transacional: valida estado, tipo e token em tempo
    /// constante, executa `persist` e só consome o token e marca `Confirmed` quando a gravação
    /// tiver sucesso. Se `persist` falhar, o cartão continua `Awaiting` com o mesmo token válido.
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
        let mut inner = self.lock();
        Self::expire_due(&mut inner, now_ms);
        let key = {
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
            rec.idempotency_key.clone()
        };
        if inner.executed_keys.contains(&key) {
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
        inner.executed_keys.insert(key);
        Ok((view, saved))
    }
}

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

static STORE: LazyLock<PreparedActionStore> = LazyLock::new(PreparedActionStore::new);

pub fn global_store() -> &'static PreparedActionStore {
    &STORE
}

/// Registra uma ação na fila global "Esperando você" (deduplicada por `idempotency_key`).
pub fn register(spec: PreparedActionSpec) -> Option<PreparedActionView> {
    global_store().propose(spec, now_ms()).ok()
}

pub fn emit_changed(app: &AppHandle) {
    let _ = app.emit_to(crate::HUB_LABEL, "prepared-actions-changed", ());
    let _ = app.emit_to(crate::island::WINDOW_LABEL, "prepared-actions-changed", ());
}

/// Sincroniza ações preparadas derivadas sob demanda (e-mails, promessas, vigias) sem disparar
/// chamadas ao modelo nem timers em segundo plano.
fn sync_live_sources(now: i64) {
    for spec in crate::mail::quadro::prepared_action_specs(now) {
        let _ = global_store().propose(spec, now);
    }
    for spec in crate::proativo::prepared_promise_specs(now) {
        let _ = global_store().propose(spec, now);
    }
    for spec in crate::vigia::prepared_watcher_specs() {
        let _ = global_store().propose(spec, now);
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecuteOutcome {
    pub card: PreparedActionView,
    /// Rota sugerida para a UI abrir a etapa de confirmação (ex.: `"kanban"`, `"tasks"`, `"vigia"`).
    pub next_route: Option<String>,
}

/// Lista a fila unificada "Esperando você" (Hub e ilha grande).
#[tauri::command]
pub fn prepared_actions_list(window: WebviewWindow) -> Result<Vec<PreparedActionView>, String> {
    crate::window_guard::only_any(&window, &[crate::HUB_LABEL, crate::island::WINDOW_LABEL])?;
    let now = now_ms();
    sync_live_sources(now);
    Ok(global_store().list(now))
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
) -> Result<ExecuteOutcome, String> {
    crate::window_guard::only_any(&window, &[crate::HUB_LABEL, crate::island::WINDOW_LABEL])?;
    if id.len() > 64 || token.len() > 128 {
        return Err("pedido inválido".into());
    }
    let now = now_ms();
    let payload = global_store()
        .claim_for_execution(&id, &token, now)
        .map_err(|e| e.to_string())?;

    let (outcome, message, target_ref, next_route) = match payload {
        PreparedPayload::OpenMailDraft {
            mail_card_id,
            draft,
            ..
        } => match crate::mail::quadro::open_reply_for_card(&mail_card_id, draft.as_deref()).await {
            Ok(()) => (
                CardState::Confirmed,
                "Rascunho aberto no seu cliente de e-mail para revisão. Nada foi enviado."
                    .to_string(),
                Some(mail_card_id),
                None,
            ),
            Err(err) => (CardState::Failed, err, Some(mail_card_id), None),
        },
        PreparedPayload::CreateTaskProposal { .. } => (
            CardState::Confirmed,
            "Proposta de tarefa pronta para confirmação.".to_string(),
            None,
            Some("tasks".to_string()),
        ),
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
            Ok(()) => (
                CardState::Confirmed,
                "Rascunho preparado no quadro. Revise e clique em Aprovar para abrir o Approval Gate."
                    .to_string(),
                Some(chat_id),
                Some("kanban".to_string()),
            ),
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
                    Ok(()) => (
                        CardState::Confirmed,
                        "Rascunho de cobrança preparado no quadro para o Approval Gate."
                            .to_string(),
                        Some(cid),
                        Some("kanban".to_string()),
                    ),
                    Err(err) => (CardState::Failed, err, Some(cid), None),
                }
            } else if let Some(mid) = mail_card_id {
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
            } else {
                (
                    CardState::Failed,
                    "Destino do rascunho não encontrado.".to_string(),
                    None,
                    None,
                )
            }
        }
        PreparedPayload::InspectTarget { target, route } => (
            CardState::Confirmed,
            "Aberto para revisão.".to_string(),
            Some(target),
            Some(route),
        ),
        PreparedPayload::RoutineStep {
            routine_id,
            routine_name,
            approved_fingerprint,
            step_index,
            tool_id,
            arguments,
            risk,
            remaining_steps,
            ..
        } => {
            crate::rotinas::executar_passo_preparado(
                &app,
                routine_id,
                routine_name,
                approved_fingerprint,
                step_index,
                tool_id,
                arguments,
                risk,
                remaining_steps,
            )
            .await
        }
    };

    let card = global_store()
        .finish_execution(&id, outcome, message, target_ref, now_ms())
        .map_err(|e| e.to_string())?;
    emit_changed(&app);
    Ok(ExecuteOutcome { card, next_route })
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
    let card = global_store()
        .dismiss(&id, &token, now_ms())
        .map_err(|e| e.to_string())?;
    emit_changed(&app);
    Ok(card)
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
    let mail_card_id = global_store()
        .mail_card_id(&id, now_ms())
        .map_err(|e| e.to_string())?;
    let prepared = crate::mail::quadro::prepare_draft_for_card(&app, &mail_card_id).await?;
    let quota_state = match prepared.status {
        "noQuota" => DraftQuotaState::NoQuota,
        "expired" => DraftQuotaState::Expired,
        _ => DraftQuotaState::Ready,
    };
    let now = now_ms();
    let expires_at_ms = prepared.draft_expires_at.or_else(|| {
        (quota_state == DraftQuotaState::Ready).then(|| now.saturating_add(DRAFT_TTL_MS))
    });
    let card = global_store()
        .apply_reprepared_mail_draft(&id, prepared.draft, quota_state, expires_at_ms, now)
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
    let (card, task) = global_store().confirm_task_with(
        &id,
        &token,
        now,
        || crate::tasks::confirm_proposal_with_manager(&app, &mgr, input),
        |item| Some(item.id.clone()),
    )?;
    emit_changed(&app);
    Ok(ConfirmTaskOutcome { card, task })
}

#[cfg(test)]
mod tests {
    use super::*;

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

        // 24h exatas: expirado.
        let t_exp = t0 + DRAFT_TTL_MS;
        assert_eq!(
            store.claim_for_execution(&view.id, &tok, t_exp),
            Err(PreparedActionError::Expired)
        );
        // Não volta na lista de pendentes.
        assert!(store.list(t_exp).is_empty());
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
                },
            },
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
                tool_id: "tarefas_concluir".to_string(),
                arguments: serde_json::json!({ "id": "segredo-interno-42" }),
                risk: crate::mochi::registry::RiskLevel::Medium,
                summary: "Marcar tarefa como concluída".to_string(),
                resumos: vec!["tarefas_buscar: 1 tarefa(s) (Pagar conta).".to_string()],
                remaining_steps: vec!["orbit_complete".to_string()],
            },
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
}
