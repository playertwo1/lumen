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

fn preview_from_payload(payload: &PreparedPayload) -> (Option<String>, Option<TaskDraftPayload>) {
    match payload {
        PreparedPayload::OpenMailDraft { draft, .. } => (
            draft
                .as_deref()
                .map(|d| clean_text(d, MAX_DRAFT_CHARS))
                .filter(|d| !d.is_empty()),
            None,
        ),
        PreparedPayload::CreateTaskProposal { task } => (None, Some(task.clone())),
        PreparedPayload::WhatsAppApprovalDraft { draft, .. }
        | PreparedPayload::FollowUpDraft { draft, .. } => (
            Some(clean_text(draft, MAX_DRAFT_CHARS)).filter(|d| !d.is_empty()),
            None,
        ),
        PreparedPayload::InspectTarget { target, .. } => (
            Some(clean_text(target, MAX_CONTEXT_CHARS)).filter(|d| !d.is_empty()),
            None,
        ),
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
        if inner.executed_keys.contains(&spec.idempotency_key) {
            return Err(PreparedActionError::AlreadyExecuted);
        }

        let id = format!(
            "pa_{}",
            random_hex(12).map_err(|_| PreparedActionError::Internal)?
        );
        let token = random_hex(16).map_err(|_| PreparedActionError::Internal)?;
        let (draft_preview, task_draft) = preview_from_payload(&spec.payload);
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

    /// Dispensa uma ação aguardando (`Awaiting -> Denied`), validando o token em tempo constante.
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
        match rec.view.state {
            CardState::Awaiting => {}
            CardState::Expired => return Err(PreparedActionError::Expired),
            _ => return Err(PreparedActionError::AlreadyDecided),
        }
        match rec.token.as_deref() {
            Some(expected) if !token.is_empty() && tokens_match(expected, token) => {}
            _ => return Err(PreparedActionError::TokenMismatch),
        }
        rec.close(
            CardState::Denied,
            "Dispensado. Nada foi executado.".to_string(),
            None,
            now_ms,
        );
        Ok(rec.view.clone())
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
    };

    let card = global_store()
        .finish_execution(&id, outcome, message, target_ref, now_ms())
        .map_err(|e| e.to_string())?;
    emit_changed(&app);
    Ok(ExecuteOutcome { card, next_route })
}

/// Dispensa uma ação preparada da fila "Esperando você" usando o token de uso único.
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
}
