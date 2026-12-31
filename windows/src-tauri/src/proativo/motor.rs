// O `tick` do pró-ativo (J6): lê a cópia cifrada e o estado, acha o que está devido, passa pela dose
// e devolve o que sai agora. Não faz E/S, não chama modelo e não escreve em log: quem chama (em
// `mod.rs`) guarda o estado e entrega. O relógio entra em `Env`, então os testes usam um falso.
//
// O que é devido é recalculado a cada ciclo; só o que **já saiu** fica no estado (a chave de cada
// aviso). Assim, reiniciar o Lumen ou fechar o silêncio nunca repete nem perde aviso.

use std::collections::HashMap;

use super::dose::{Doser, Due, Kind};
use super::estado::{hash_id, AState, Aviso, PState, Promise, PromiseChannel, State};
use super::politica;
use super::promessa::{self, When};
use super::sugestao::{self, ManualRun, Mine, SentEmail, TaskSample};
use crate::agenda::extrai::{self, Ctx};
use crate::mail::nativo::followup::{
    contact_opaque_id, EmailFollowUp, PersonalMailSnapshot, SentEmailPreview,
};
use crate::tasks::model::{civil_from_days, days_from_civil, local_parts_at, parse_date};
use crate::whatsapp::kanban::{self, Column};
use crate::whatsapp::model;
use crate::whatsapp::resposta::{self, Effective, Status};
use crate::whatsapp::store::{ChatCopy, Store};

const HOUR_MS: i64 = 3_600_000;
const DAY_MS: i64 = 24 * HOUR_MS;
/// Quantos dias além do limite de cobrança uma conversa ou e-mail sem resposta ainda conta como ativa.
pub const FOLLOWUP_MAX_WINDOW_DAYS: i64 = 14;
/// As sugestões são varridas no máximo a cada 30 min.
pub const SUGGEST_EVERY_MS: i64 = 30 * 60_000;
/// Só mensagens do dono das últimas 2 semanas viram promessa.
const PROMISE_WINDOW_MS: i64 = 14 * DAY_MS;
/// A leitura recua um pouco: uma mensagem pode entrar na cópia depois do instante em que foi enviada.
const SCAN_OVERLAP_MS: i64 = 10 * 60_000;

/// Sinal determinístico leve de conflito de agenda do dia (sem texto livre nem modelo).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CalendarConflictSignal {
    /// Identificador opaco estável do conflito de horários.
    pub id: String,
    pub start_ms: i64,
    pub end_ms: i64,
}

/// Sinal determinístico leve de tarefa derrapando (adiada 3 ou mais vezes, não recorrente).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SlippingTaskSignal {
    pub task_id: String,
    pub rollover_count: u32,
    pub due_date: Option<String>,
}

/// Limiar mínimo de adiamentos para sinalizar uma tarefa derrapando no motor proativo.
pub const SLIPPING_TASK_MIN_ROLLOVERS: u32 = 3;

pub struct Env<'a> {
    pub now_ms: i64,
    pub zone: &'a str,
    pub quota: Status,
    /// Os ids das propostas de evento da J4 ainda não tratadas; `Some` só quando é hora de varrer.
    pub proposals: Option<&'a [String]>,
    /// Pausa automática global vinda da autoridade única (`politica::is_auto_paused_now()`).
    pub auto_paused: bool,
    /// Snapshot em memória das contas pessoais de e-mail (aguardando resposta + prévias de enviados).
    pub email_snapshot: Option<&'a PersonalMailSnapshot>,
    /// Resumos leves em memória das tarefas locais para detecção de criação recorrente.
    pub tasks: &'a [TaskSample],
    /// Resumos leves em memória de execuções manuais de rotinas aprovadas sem horário.
    pub manual_runs: &'a [ManualRun],
    /// Sinais determinísticos leves de conflitos de agenda do dia (sem modelo).
    pub calendar_conflicts: &'a [CalendarConflictSignal],
    /// Sinais determinísticos leves de tarefas adiadas repetidamente (sem modelo).
    pub slipping_tasks: &'a [SlippingTaskSignal],
}

#[derive(Debug, Default)]
pub struct Released {
    pub urgent: Vec<Aviso>,
    pub group: Vec<Aviso>,
    /// Itens que a dose segurou (silêncio ou janela de 2 h), ainda não gravados no estado.
    pub held: Vec<Aviso>,
    /// Itens bloqueados por `politica` antes da dose (já gravados como `AState::Dismissed`).
    pub blocked: Vec<Aviso>,
    /// O estado mudou: vale gravar o arquivo.
    pub changed: bool,
}

impl Released {
    pub fn count(&self) -> usize {
        self.urgent.len() + self.group.len()
    }
}

pub fn wants_suggestions(state: &State, now_ms: i64) -> bool {
    now_ms.saturating_sub(state.suggest_ms) >= SUGGEST_EVERY_MS
}

/// `aaaa-mm-dd` do instante, no fuso do dono.
pub fn day_string(ms: i64, zone: &str) -> String {
    let (y, m, d, _, _) = local_parts_at(ms, zone);
    extrai::date_string((y, m, d))
}

fn day_before(day: &str) -> Option<String> {
    let (y, m, d) = parse_date(day)?;
    Some(extrai::date_string(civil_from_days(
        days_from_civil(y, m, d) - 1,
    )))
}

// ── J6.2: ler as promessas do dono ────────────────────────────────────────────

fn record_whatsapp_promise(
    state: &mut State,
    chat: &str,
    chat_id: &str,
    m: &crate::whatsapp::store::StoredMessage,
    zone: &str,
    yesterday: &str,
) -> bool {
    let id = hash_id("pr", &format!("{chat}/{}", m.id));
    if state.promises.iter().any(|p| p.id == id) {
        return false;
    }
    // "amanhã" vale em relação a quando o dono disse, não a quando se leu.
    let Some(when) = promessa::detect(&m.text, Ctx { now_ms: m.ts, zone }) else {
        return false;
    };
    let (date, why) = match when {
        When::Clear(date) if date.as_str() < yesterday => return false, // venceu há mais de um dia: velho demais para cobrar
        When::Clear(date) => (Some(date), None),
        When::Missing(why) => (None, Some(why.to_string())),
    };
    state.push_promise(Promise {
        id,
        channel: PromiseChannel::Whatsapp,
        chat_id: chat_id.to_string(),
        msg_id: m.id.clone(),
        date,
        why,
        state: PState::Open,
        at_ms: m.ts,
    });
    true
}

/// Avalia uma única mensagem `from_me` na janela `PROMISE_WINDOW_MS`, independente de
/// `SCAN_OVERLAP_MS` (usado após transcrição assíncrona de um áudio). Devolve `true` se gravou
/// uma promessa nova.
pub fn scan_single_promise(
    store: &Store,
    state: &mut State,
    chat: &str,
    msg_id: &str,
    now_ms: i64,
    zone: &str,
) -> bool {
    let Some(copy) = store.chat(chat) else {
        return false;
    };
    let Some(m) = copy.messages.iter().find(|m| m.id == msg_id) else {
        return false;
    };
    if !m.from_me || m.ts > now_ms || now_ms.saturating_sub(m.ts) > PROMISE_WINDOW_MS {
        return false;
    }
    let today = day_string(now_ms, zone);
    let yesterday = day_before(&today).unwrap_or_else(|| today.clone());
    let chat_id = kanban::card_id(chat);
    record_whatsapp_promise(state, chat, &chat_id, m, zone, &yesterday)
}

fn scan_promises(store: &Store, state: &mut State, env: &Env) {
    let from = state.scan_ms.saturating_sub(SCAN_OVERLAP_MS);
    let today = day_string(env.now_ms, env.zone);
    let yesterday = day_before(&today).unwrap_or_else(|| today.clone());
    for chat in store.chat_ids() {
        let Some(copy) = store.chat(&chat) else {
            continue;
        };
        let chat_id = kanban::card_id(&chat);
        for m in copy.messages.iter().filter(|m| {
            m.from_me && m.ts > from && m.ts <= env.now_ms && env.now_ms - m.ts <= PROMISE_WINDOW_MS
        }) {
            record_whatsapp_promise(state, &chat, &chat_id, m, env.zone, &yesterday);
        }
    }
    state.scan_ms = env.now_ms;
}

/// Varre as prévias curtas em memória dos e-mails pessoais enviados nos últimos 14 dias em busca
/// de compromissos em primeira pessoa, gravando no estado apenas hashes opacos (`em-<hash>`).
fn scan_email_promises(snapshot: &PersonalMailSnapshot, state: &mut State, env: &Env) {
    let today = day_string(env.now_ms, env.zone);
    let yesterday = day_before(&today).unwrap_or_else(|| today.clone());
    for m in &snapshot.sent {
        if m.sent_ms <= 0
            || m.sent_ms > env.now_ms
            || env.now_ms.saturating_sub(m.sent_ms) > PROMISE_WINDOW_MS
        {
            continue;
        }
        let id = hash_id(
            "pr",
            &format!("email:{}/{}", m.thread_opaque_id, m.msg_opaque_id),
        );
        if state.promises.iter().any(|p| p.id == id) {
            continue;
        }
        let Some(when) = promessa::detect_email(
            &m.preview,
            Ctx {
                now_ms: m.sent_ms,
                zone: env.zone,
            },
        ) else {
            continue;
        };
        let (date, why) = match when {
            When::Clear(date) if date < yesterday => continue,
            When::Clear(date) => (Some(date), None),
            When::Missing(why) => (None, Some(why.to_string())),
        };
        state.push_promise(Promise {
            id,
            channel: PromiseChannel::Email,
            chat_id: m.thread_opaque_id.clone(),
            msg_id: m.msg_opaque_id.clone(),
            date,
            why,
            state: PState::Open,
            at_ms: m.sent_ms,
        });
    }
}

/// O dono preenche a data de uma promessa sem data (ou a corrige). Só `aaaa-mm-dd` que existe e
/// não é de antes de hoje.
pub fn set_promise_date(
    state: &mut State,
    id: &str,
    date: &str,
    now_ms: i64,
    zone: &str,
) -> Result<(), &'static str> {
    parse_date(date).ok_or("data inválida")?;
    if date < day_string(now_ms, zone).as_str() {
        return Err("data no passado");
    }
    let promise = state.promise_mut(id).ok_or("promessa não encontrada")?;
    if !matches!(promise.state, PState::Open) {
        return Err("promessa já tratada");
    }
    promise.date = Some(date.to_string());
    promise.why = None;
    Ok(())
}

// ── Os devidos ────────────────────────────────────────────────────────────────

struct Pending {
    due: Due,
    chat_id: String,
    ref_id: String,
    /// Instante de origem do item (mais antigo primeiro no desempate determinístico).
    created_at_ms: i64,
}

fn pending(kind: Kind, key: String, chat_id: &str, ref_id: &str, created_at_ms: i64) -> Pending {
    Pending {
        due: Due { key, kind },
        chat_id: chat_id.to_string(),
        ref_id: ref_id.to_string(),
        created_at_ms,
    }
}

/// Confere se uma mensagem enviada em `last_ts` está dentro da janela de cobrança
/// (`threshold_days` até `threshold_days + FOLLOWUP_MAX_WINDOW_DAYS`), compartilhada por
/// WhatsApp e e-mail pessoal.
pub fn is_in_followup_window(last_ts: i64, now_ms: i64, threshold_days: i64) -> bool {
    if last_ts <= 0 || now_ms < last_ts {
        return false;
    }
    let limit_ms = super::estado::clamp_followup_days(threshold_days) * DAY_MS;
    let max_age_ms = limit_ms + FOLLOWUP_MAX_WINDOW_DAYS * DAY_MS;
    let age_ms = now_ms.saturating_sub(last_ts);
    age_ms >= limit_ms && age_ms <= max_age_ms
}

/// Quantos dias inteiros se passaram desde `last_ts` (no mínimo 1).
pub fn elapsed_followup_days(last_ts: i64, now_ms: i64) -> i64 {
    (now_ms.saturating_sub(last_ts) / DAY_MS).max(1)
}

/// L-DU10: a conversa em que o dono falou por último e espera resposta do outro além do limite.
/// Pula grupos, cartões já movidos para "Feito" ou "Não vou fazer", fechamentos triviais
/// ("ok", "obrigado", emoji, figurinha) e conversas antigas além da janela de cobrança.
pub fn is_waiting_other(store: &Store, chat: &str, now_ms: i64, threshold_days: i64) -> bool {
    if model::is_group(chat) {
        return false;
    }
    if matches!(
        kanban::column_of(store, chat),
        Some(Column::Done | Column::WontDo)
    ) {
        return false;
    }
    let Some(last) = store.chat(chat).and_then(|c| c.messages.last()) else {
        return false;
    };
    if !last.from_me || resposta::is_trivial_closing(&last.text) {
        return false;
    }
    is_in_followup_window(last.ts, now_ms, threshold_days)
}

/// Quantas conversas estão esperando resposta do outro além do limite (para o resumo do dia),
/// excluindo conversas silenciadas.
#[cfg(test)]
pub fn waiting_other_count(store: &Store, state: &State, now_ms: i64) -> usize {
    let threshold_days = state.followup_days();
    store
        .chat_ids()
        .iter()
        .filter(|chat| {
            !state.is_chat_muted(&kanban::card_id(chat))
                && is_waiting_other(store, chat, now_ms, threshold_days)
        })
        .count()
}

/// Conversas do WhatsApp aguardando resposta do outro (nome do contato e dias corridos; nunca texto
/// de mensagem), ordenadas da mais antiga para a mais recente, respeitando regras de silêncio em
/// `State` e `PolicyState`.
pub fn waiting_other_items(
    store: &Store,
    state: &State,
    policy: Option<&politica::PolicyState>,
    now_ms: i64,
) -> Vec<crate::vigia::resumo::WaitingOtherItem> {
    let threshold_days = state.followup_days();
    let mut rows: Vec<(i64, crate::vigia::resumo::WaitingOtherItem)> = store
        .chat_ids()
        .iter()
        .filter_map(|chat| {
            let card_id = kanban::card_id(chat);
            if state.is_chat_muted(&card_id)
                || policy.is_some_and(|p| p.is_chat_muted(&card_id, now_ms))
                || !is_waiting_other(store, chat, now_ms, threshold_days)
            {
                return None;
            }
            let copy = store.chat(chat)?;
            let last = copy.messages.last()?;
            let contact = copy.name.trim();
            let contact = if contact.is_empty() {
                "Conversa".to_string()
            } else {
                contact.to_string()
            };
            Some((
                last.ts,
                crate::vigia::resumo::WaitingOtherItem {
                    source: "WhatsApp",
                    target_id: card_id,
                    contact,
                    subject: String::new(),
                    elapsed_days: elapsed_followup_days(last.ts, now_ms),
                },
            ))
        })
        .collect();
    rows.sort_by_key(|(ts, _)| *ts);
    rows.into_iter().map(|(_, item)| item).collect()
}

/// Conversas do WhatsApp esperando sua resposta (id opaco do cartão e nome do contato; nunca texto
/// de mensagem), ordenadas da mais antiga para a mais recente, respeitando regras de silêncio.
pub fn waiting_reply_items(
    store: &Store,
    state: &State,
    policy: Option<&politica::PolicyState>,
    now_ms: i64,
) -> Vec<crate::vigia::resumo::WaitingReplyItem> {
    let mut rows: Vec<(i64, crate::vigia::resumo::WaitingReplyItem)> = store
        .chat_ids()
        .iter()
        .filter_map(|chat| {
            let card_id = kanban::card_id(chat);
            if state.is_chat_muted(&card_id)
                || policy.is_some_and(|p| p.is_chat_muted(&card_id, now_ms))
                || kanban::column_of(store, chat) != Some(Column::NeedsYou)
                || resposta::effective(store, chat) != Effective::Needs
            {
                return None;
            }
            let copy = store.chat(chat)?;
            let ts = copy.messages.last().map_or(0, |m| m.ts);
            let contact = copy.name.trim();
            let contact = if contact.is_empty() {
                "Conversa".to_string()
            } else {
                contact.to_string()
            };
            Some((
                ts,
                crate::vigia::resumo::WaitingReplyItem {
                    chat_id: card_id,
                    contact,
                },
            ))
        })
        .collect();
    rows.sort_by_key(|(ts, _)| *ts);
    rows.into_iter().map(|(_, item)| item).collect()
}

/// L-DU10: conversa em que o dono falou por último e passou o limite sem resposta do outro,
/// uma vez por mensagem enviada. Também encerra avisos abertos quando o outro responde ou o cartão
/// vai para Feito / Não vou fazer.
fn followups(store: &Store, state: &mut State, env: &Env, out: &mut Vec<Pending>) {
    let threshold_days = state.followup_days();
    let mut still_open_keys: Vec<String> = Vec::new();
    for chat in store.chat_ids() {
        if !is_waiting_other(store, &chat, env.now_ms, threshold_days) {
            continue;
        }
        let Some(last) = store.chat(&chat).and_then(|c| c.messages.last()) else {
            continue;
        };
        let chat_id = kanban::card_id(&chat);
        if state.is_chat_muted(&chat_id) {
            continue;
        }
        let key = format!("cobrar:{chat_id}:{}", hash_id("m", &last.id));
        still_open_keys.push(key.clone());
        if !state.has_key(&key) {
            out.push(pending(Kind::FollowUp, key, &chat_id, &last.id, last.ts));
        }
    }
    for aviso in state.avisos.iter_mut().filter(|a| {
        a.kind == Kind::FollowUp && a.state == AState::New && !a.chat_id.starts_with("em-")
    }) {
        if !still_open_keys.iter().any(|k| k == &aviso.key) {
            aviso.state = AState::Dismissed;
        }
    }
}

fn email_followup_msg_ref(item: &EmailFollowUp) -> String {
    hash_id("em", &item.entry_id)
}

/// Chave opaca por mensagem enviada para cobranças de e-mail pessoal (`cobrar:{id_opaco}:{msg_ref}`).
pub fn email_followup_notice_key(item: &EmailFollowUp) -> String {
    format!("cobrar:{}:{}", item.id_opaco, email_followup_msg_ref(item))
}

/// E-mails pessoais enviados sem resposta dentro da janela de cobrança entram no mesmo fluxo de
/// política e dose (`Kind::FollowUp`), encerrando avisos abertos quando há resposta ou saída da janela.
fn email_followups(
    snapshot: &PersonalMailSnapshot,
    state: &mut State,
    env: &Env,
    out: &mut Vec<Pending>,
) {
    let threshold_days = state.followup_days();
    let mut still_open_keys: Vec<String> = Vec::new();
    for item in &snapshot.followups {
        if !is_in_followup_window(item.sent_ms, env.now_ms, threshold_days) {
            continue;
        }
        if state.is_chat_muted(&item.id_opaco) {
            continue;
        }
        let msg_ref = email_followup_msg_ref(item);
        let key = email_followup_notice_key(item);
        still_open_keys.push(key.clone());
        if !state.has_key(&key) {
            out.push(pending(
                Kind::FollowUp,
                key,
                &item.id_opaco,
                &msg_ref,
                item.sent_ms,
            ));
        }
    }
    for aviso in state.avisos.iter_mut().filter(|a| {
        a.kind == Kind::FollowUp && a.state == AState::New && a.chat_id.starts_with("em-")
    }) {
        if !still_open_keys.iter().any(|k| k == &aviso.key) {
            aviso.state = AState::Dismissed;
        }
    }
}

/// J6.1: a conversa que precisa de resposta (mesma regra do quadro) e está sem resposta há mais que
/// o limite, uma vez por mensagem. Também encerra avisos abertos quando o dono responde, move o
/// cartão para fora de "Precisa de você" ou silencia a conversa.
fn waiting(store: &Store, state: &mut State, env: &Env, out: &mut Vec<Pending>) {
    let mut still_open_keys: Vec<String> = Vec::new();
    for chat in store.chat_ids() {
        if kanban::column_of(store, &chat) != Some(Column::NeedsYou)
            || resposta::effective(store, &chat) != Effective::Needs
        {
            continue;
        }
        let Some(last) = store.chat(&chat).and_then(|c| c.messages.last()) else {
            continue;
        };
        let chat_id = kanban::card_id(&chat);
        if state.is_chat_muted(&chat_id) {
            continue;
        }
        let limit_ms = state.limit_hours(&chat_id) * HOUR_MS;
        if env.now_ms.saturating_sub(last.ts) < limit_ms {
            continue;
        }
        let key = format!("espera:{chat_id}:{}", hash_id("m", &last.id));
        still_open_keys.push(key.clone());
        if !state.has_key(&key) {
            out.push(pending(Kind::Waiting, key, &chat_id, &last.id, last.ts));
        }
    }
    for aviso in state
        .avisos
        .iter_mut()
        .filter(|a| a.kind == Kind::Waiting && a.state == AState::New)
    {
        if !still_open_keys.iter().any(|k| k == &aviso.key) {
            aviso.state = AState::Dismissed;
        }
    }
}

/// Fecha automaticamente promessas abertas ou já lembradas quando uma mensagem posterior do dono
/// na mesma conversa indica conclusão explícita ou (para verbos de envio) carrega mídia.
fn reconcile_promises(store: &Store, state: &mut State, env: &Env) {
    if !state
        .promises
        .iter()
        .any(|p| matches!(p.state, PState::Open | PState::Reminded))
    {
        return;
    }
    let chats: HashMap<String, &ChatCopy> = store
        .chat_ids()
        .into_iter()
        .filter_map(|chat| store.chat(&chat).map(|copy| (kanban::card_id(&chat), copy)))
        .collect();

    let mut done_ids: Vec<String> = Vec::new();
    for p in state.promises.iter_mut().filter(|p| {
        p.channel == PromiseChannel::Whatsapp && matches!(p.state, PState::Open | PState::Reminded)
    }) {
        let Some(copy) = chats.get(&p.chat_id) else {
            continue;
        };
        let is_send = copy
            .messages
            .iter()
            .find(|m| m.id == p.msg_id)
            .is_some_and(|m| promessa::is_send_promise(&m.text));
        let fulfilled = copy
            .messages
            .iter()
            .filter(|m| m.from_me && m.ts > p.at_ms && m.ts <= env.now_ms)
            .any(|m| promessa::is_completion(&m.text) || (is_send && !m.media.trim().is_empty()));
        if fulfilled {
            p.state = PState::Done;
            done_ids.push(p.id.clone());
        }
    }
    if !done_ids.is_empty() {
        for aviso in state.avisos.iter_mut() {
            if aviso.kind == Kind::Promise
                && aviso.state == AState::New
                && done_ids.contains(&aviso.ref_id)
            {
                aviso.state = AState::Dismissed;
            }
        }
    }
}

/// Fecha automaticamente promessas de e-mail pessoal quando uma mensagem posterior enviada pelo
/// dono na mesma conversa satisfaz `promessa::is_email_completion` ou traz anexo em promessa de envio.
fn reconcile_email_promises(snapshot: &PersonalMailSnapshot, state: &mut State, env: &Env) {
    if !state.promises.iter().any(|p| {
        p.channel == PromiseChannel::Email && matches!(p.state, PState::Open | PState::Reminded)
    }) {
        return;
    }
    let mut by_thread: HashMap<&str, Vec<&SentEmailPreview>> = HashMap::new();
    for m in &snapshot.sent {
        by_thread
            .entry(m.thread_opaque_id.as_str())
            .or_default()
            .push(m);
    }

    let mut done_ids: Vec<String> = Vec::new();
    for p in state.promises.iter_mut().filter(|p| {
        p.channel == PromiseChannel::Email && matches!(p.state, PState::Open | PState::Reminded)
    }) {
        let Some(thread_msgs) = by_thread.get(p.chat_id.as_str()) else {
            continue;
        };
        let is_send = thread_msgs
            .iter()
            .find(|m| m.msg_opaque_id == p.msg_id)
            .is_some_and(|m| promessa::is_email_send_promise(&m.preview));
        let fulfilled = thread_msgs
            .iter()
            .filter(|m| m.sent_ms > p.at_ms && m.sent_ms <= env.now_ms)
            .any(|m| promessa::is_email_completion(&m.preview) || (is_send && m.has_attachment));
        if fulfilled {
            p.state = PState::Done;
            done_ids.push(p.id.clone());
        }
    }
    if !done_ids.is_empty() {
        for aviso in state.avisos.iter_mut() {
            if aviso.kind == Kind::Promise
                && aviso.state == AState::New
                && done_ids.contains(&aviso.ref_id)
            {
                aviso.state = AState::Dismissed;
            }
        }
    }
}

fn promises_due(state: &State, env: &Env, out: &mut Vec<Pending>) {
    let today = day_string(env.now_ms, env.zone);
    for p in state.promises.iter().filter(|p| p.state == PState::Open) {
        if state.is_chat_muted(&p.chat_id) {
            continue;
        }
        let Some(date) = &p.date else { continue };
        let key = format!("promessa:{}", p.id);
        if date.as_str() <= today.as_str() && !state.has_key(&key) {
            out.push(pending(Kind::Promise, key, &p.chat_id, &p.id, p.at_ms));
        }
    }
}

/// Constrói as duas ações preparadas de uma promessa aberta ou lembrada:
/// 1) proposta de tarefa pré-preenchida (nunca salva sem clique; data ambígua fica `None`),
/// 2) rascunho de resposta: no WhatsApp (`WhatsAppApprovalDraft`) ou no e-mail pessoal (`OpenMailDraft`),
///    recebendo o assunto do e-mail (para `PromiseChannel::Email`).
pub fn promise_prepared_actions_with_subject(
    p: &Promise,
    contact_name: &str,
    subject: &str,
    said: &str,
) -> Vec<crate::prepared_actions::PreparedActionSpec> {
    use crate::prepared_actions::{
        ActionSource, DraftQuotaState, PreparedActionKind, PreparedActionSpec, PreparedPayload,
        TaskDraftPayload, DRAFT_TTL_MS,
    };
    if !matches!(p.state, PState::Open | PState::Reminded) {
        return Vec::new();
    }
    let contact = contact_name.trim();
    let subject_clean: String = subject
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(100)
        .collect();
    let said_clean: String = said
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(100)
        .collect();
    let task_title = if !contact.is_empty() && !said_clean.is_empty() {
        format!("{contact}: {said_clean}")
    } else if !said_clean.is_empty() {
        said_clean.clone()
    } else if !contact.is_empty() && !subject_clean.is_empty() {
        format!("{contact}: {subject_clean}")
    } else if !contact.is_empty() {
        format!("Cumprir promessa com {contact}")
    } else {
        "Cumprir promessa pendente".to_string()
    };
    let reply_draft = if !said_clean.is_empty() {
        format!("Olá! Passando para dar retorno sobre o que combinei (“{said_clean}”).")
    } else {
        "Olá! Passando para dar retorno sobre o que combinamos.".to_string()
    };
    let context = if let Some(d) = &p.date {
        if said_clean.is_empty() {
            if subject_clean.is_empty() {
                format!("Prazo: {d}")
            } else {
                format!("Prazo {d} — {subject_clean}")
            }
        } else {
            format!("Prazo {d} — “{said_clean}”")
        }
    } else if said_clean.is_empty() {
        if subject_clean.is_empty() {
            "Data ainda em aberto — escolha ao confirmar.".to_string()
        } else {
            format!("Sem data definida — {subject_clean}")
        }
    } else {
        format!("Sem data definida — “{said_clean}”")
    };
    let title_prefix = if contact.is_empty() {
        "Promessa pendente".to_string()
    } else {
        format!("Promessa para {contact}")
    };

    let reply_spec = match p.channel {
        PromiseChannel::Whatsapp => PreparedActionSpec {
            idempotency_key: format!("promise:reply:{}", p.id),
            source: ActionSource::Promise,
            kind: PreparedActionKind::WhatsAppApprovalDraft,
            title: title_prefix.clone(),
            context: context.clone(),
            action_label: "Preparar resposta".to_string(),
            quota_state: DraftQuotaState::Deterministic,
            ttl_ms: Some(DRAFT_TTL_MS),
            payload: PreparedPayload::WhatsAppApprovalDraft {
                chat_id: p.chat_id.clone(),
                contact: contact.to_string(),
                draft: reply_draft,
                promise_id: Some(p.id.clone()),
            },
            policy_target: None,
        },
        PromiseChannel::Email => {
            let reply_subject = if subject_clean.is_empty() {
                "Retomando nosso e-mail".to_string()
            } else if subject_clean.to_ascii_lowercase().starts_with("re:") {
                subject_clean
            } else {
                format!("Re: {subject_clean}")
            };
            PreparedActionSpec {
                idempotency_key: format!("promise:mail-reply:{}", p.id),
                source: ActionSource::Promise,
                kind: PreparedActionKind::OpenMailDraft,
                title: title_prefix.clone(),
                context: context.clone(),
                action_label: "Abrir rascunho".to_string(),
                quota_state: DraftQuotaState::Deterministic,
                ttl_ms: Some(DRAFT_TTL_MS),
                payload: PreparedPayload::OpenMailDraft {
                    mail_card_id: p.chat_id.clone(),
                    sender: if contact.is_empty() {
                        "E-mail".to_string()
                    } else {
                        contact.to_string()
                    },
                    subject: reply_subject,
                    draft: Some(reply_draft),
                },
                policy_target: None,
            }
        }
    };

    vec![
        PreparedActionSpec {
            idempotency_key: format!("promise:task:{}", p.id),
            source: ActionSource::Promise,
            kind: PreparedActionKind::CreateTaskProposal,
            title: title_prefix,
            context,
            action_label: "Criar tarefa".to_string(),
            quota_state: DraftQuotaState::Deterministic,
            ttl_ms: None,
            payload: PreparedPayload::CreateTaskProposal {
                task: TaskDraftPayload {
                    title: task_title,
                    // Regra: data ambígua nunca é adivinhada; fica `None` para o dono preencher.
                    due_date: p.date.clone(),
                    date_note: p.why.clone(),
                    note_id: None,
                    todo_id: None,
                },
            },
            policy_target: None,
        },
        reply_spec,
    ]
}

/// Constrói a ação preparada `OpenMailDraft` para um e-mail pessoal sem resposta no motor pró-ativo,
/// reaproveitando `montar_pedido_cobrar` (sempre rascunho em pt-BR, nunca envio automático).
pub fn email_followup_prepared_action(
    item: &EmailFollowUp,
) -> crate::prepared_actions::PreparedActionSpec {
    use crate::prepared_actions::{
        ActionSource, DraftQuotaState, PreparedActionKind, PreparedActionSpec, PreparedPayload,
        DRAFT_TTL_MS,
    };
    let req = crate::mail::nativo::followup::montar_pedido_cobrar(item);
    let recipient = item.recipient_name.trim();
    let recipient = if recipient.is_empty() {
        "E-mail"
    } else {
        recipient
    };
    let elapsed = if item.elapsed_days <= 1 {
        "há 1 dia".to_string()
    } else {
        format!("há {} dias", item.elapsed_days)
    };
    let subject = item.subject.trim();
    let context = if subject.is_empty() {
        format!("E-mail enviado {elapsed} sem resposta.")
    } else {
        format!("{subject} — enviado {elapsed} sem resposta")
    };
    let msg_ref = email_followup_msg_ref(item);
    PreparedActionSpec {
        idempotency_key: format!("proativo:email-followup:{}:{msg_ref}", item.id_opaco),
        source: ActionSource::Email,
        kind: PreparedActionKind::OpenMailDraft,
        title: format!("Cobrar resposta de {recipient}"),
        context,
        action_label: "Abrir rascunho".to_string(),
        quota_state: DraftQuotaState::Deterministic,
        ttl_ms: Some(DRAFT_TTL_MS),
        payload: PreparedPayload::OpenMailDraft {
            mail_card_id: item.id_opaco.clone(),
            sender: recipient.to_string(),
            subject: req.subject,
            draft: Some(req.body),
        },
        policy_target: None,
    }
}

/// Constrói a ação preparada `WhatsAppApprovalDraft` para uma conversa esperando resposta com
/// rascunho vivo em memória (`resposta::live_draft`). Nunca envia sozinho.
pub fn waiting_prepared_action(
    aviso_key: &str,
    chat_id: &str,
    contact_name: &str,
    last_message: &str,
    draft: &str,
) -> crate::prepared_actions::PreparedActionSpec {
    use crate::prepared_actions::{
        ActionSource, DraftQuotaState, PreparedActionKind, PreparedActionSpec, PreparedPayload,
        DRAFT_TTL_MS,
    };
    let contact = contact_name.trim();
    let title = if contact.is_empty() {
        "Responder conversa".to_string()
    } else {
        format!("Responder {contact}")
    };
    let excerpt: String = last_message
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(120)
        .collect();
    let context = if excerpt.is_empty() {
        "Conversa esperando sua resposta no WhatsApp.".to_string()
    } else {
        format!("“{excerpt}”")
    };
    PreparedActionSpec {
        idempotency_key: format!("proativo:waiting:{aviso_key}"),
        source: ActionSource::DailyBriefing,
        kind: PreparedActionKind::WhatsAppApprovalDraft,
        title,
        context,
        action_label: "Preparar resposta".to_string(),
        quota_state: DraftQuotaState::Ready,
        ttl_ms: Some(DRAFT_TTL_MS),
        payload: PreparedPayload::WhatsAppApprovalDraft {
            chat_id: chat_id.to_string(),
            contact: contact.to_string(),
            draft: draft.trim().to_string(),
            promise_id: None,
        },
        policy_target: None,
    }
}

/// Constrói a ação preparada `FollowUpDraft` para uma cobrança proativa no WhatsApp pessoal
/// (`chat_id: Some(...)`), sempre para revisão no Approval Gate local.
pub fn whatsapp_followup_prepared_action(
    aviso_key: &str,
    chat_id: &str,
    contact_name: &str,
    context: &str,
    draft: &str,
) -> crate::prepared_actions::PreparedActionSpec {
    use crate::prepared_actions::{
        ActionSource, DraftQuotaState, PreparedActionKind, PreparedActionSpec, PreparedPayload,
        DRAFT_TTL_MS,
    };
    let contact = contact_name.trim();
    let title = if contact.is_empty() {
        "Cobrar resposta".to_string()
    } else {
        format!("Cobrar resposta de {contact}")
    };
    let ctx_clean: String = context
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(160)
        .collect();
    PreparedActionSpec {
        idempotency_key: format!("proativo:wa-followup:{aviso_key}"),
        source: ActionSource::DailyBriefing,
        kind: PreparedActionKind::FollowUpDraft,
        title,
        context: if ctx_clean.is_empty() {
            "Conversa sem resposta no WhatsApp.".to_string()
        } else {
            ctx_clean
        },
        action_label: "Cobrar".to_string(),
        quota_state: DraftQuotaState::Deterministic,
        ttl_ms: Some(DRAFT_TTL_MS),
        payload: PreparedPayload::FollowUpDraft {
            chat_id: Some(chat_id.to_string()),
            mail_card_id: None,
            contact: contact.to_string(),
            draft: draft.trim().to_string(),
        },
        policy_target: None,
    }
}

/// Formata `aaaa-mm-dd` em `dd/mm/aaaa` para exibição humana em pt-BR.
fn format_br_date(iso: &str) -> String {
    let mut parts = iso.split('-');
    match (parts.next(), parts.next(), parts.next(), parts.next()) {
        (Some(y), Some(m), Some(d), None) if y.len() == 4 && m.len() == 2 && d.len() == 2 => {
            format!("{d}/{m}/{y}")
        }
        _ => iso.to_string(),
    }
}

/// Constrói a ação preparada `AgendaProposal` para uma proposta pendente da Agenda associada a um
/// aviso `sug:agenda:*`. Nunca cria evento sozinho: exige clique e token de uso único em `agenda/criar.rs`.
pub fn agenda_proposal_prepared_action(
    proposal: &crate::agenda::proposta::Proposal,
) -> crate::prepared_actions::PreparedActionSpec {
    use crate::prepared_actions::{
        ActionSource, DraftQuotaState, PreparedActionKind, PreparedActionSpec, PreparedPayload,
    };
    let title_clean = proposal.title.trim();
    let title = if title_clean.is_empty() {
        "Proposta de compromisso".to_string()
    } else {
        title_clean.to_string()
    };
    let from = proposal.from.trim();
    let when = match (proposal.date.as_deref(), proposal.time.as_deref()) {
        (Some(d), Some(t)) => format!("{} às {t}", format_br_date(d)),
        (Some(d), None) => format!("{} · horário a confirmar", format_br_date(d)),
        (None, Some(t)) => format!("Data a confirmar · {t}"),
        (None, None) => "Data e horário a confirmar na Agenda".to_string(),
    };
    let context = if from.is_empty() {
        when
    } else {
        format!("De {from} · {when}")
    };
    let action_label = if proposal.complete && !title_clean.is_empty() {
        "Criar na Agenda".to_string()
    } else {
        "Revisar na Agenda".to_string()
    };
    PreparedActionSpec {
        idempotency_key: format!("proativo:agenda:{}", proposal.id),
        source: ActionSource::PreMeeting,
        kind: PreparedActionKind::AgendaProposal,
        title,
        context,
        action_label,
        quota_state: DraftQuotaState::Deterministic,
        ttl_ms: None,
        payload: PreparedPayload::AgendaProposal {
            proposal_id: proposal.id.clone(),
            proposal_token: proposal.token.clone(),
            title: title_clean.to_string(),
            date: proposal.date.clone(),
            time: proposal.time.clone(),
            duration_min: proposal.duration_min,
            zone: proposal.zone.as_ref().map(|z| z.name.clone()),
            zone_label: proposal.zone.as_ref().map(|z| z.label.clone()),
            date_note: proposal.date_note.map(str::to_string),
            time_note: proposal.time_note.map(str::to_string),
            complete: proposal.complete,
        },
        policy_target: None,
    }
}

/// J6.3: as sugestões, só na hora de varrer.
fn suggestions(
    store: Option<&Store>,
    state: &mut State,
    env: &Env,
    proposals: &[String],
    out: &mut Vec<Pending>,
) {
    for aviso in state
        .avisos
        .iter_mut()
        .filter(|a| a.kind == Kind::Suggestion && a.state == AState::New)
    {
        if let Some(id) = aviso.key.strip_prefix("sug:agenda:") {
            if !proposals.iter().any(|p| p == id) {
                aviso.state = AState::Dismissed;
            }
        }
    }
    if !state.is_suggestion_muted("agenda") {
        for id in proposals {
            let key = format!("sug:agenda:{id}");
            if !state.has_key(&key) {
                out.push(pending(Kind::Suggestion, key, "", id, env.now_ms));
            }
        }
    }
    if state.is_suggestion_muted("rotina") {
        return;
    }
    if let Some(store) = store {
        let mut mine: Vec<(String, String, i64, String)> = Vec::new();
        for chat in store.chat_ids() {
            let Some(copy) = store.chat(&chat) else {
                continue;
            };
            let chat_id = kanban::card_id(&chat);
            if state.is_chat_muted(&chat_id) {
                continue;
            }
            mine.extend(
                copy.messages
                    .iter()
                    .filter(|m| m.from_me)
                    .map(|m| (chat_id.clone(), m.id.clone(), m.ts, m.text.clone())),
            );
        }
        let views: Vec<Mine> = mine
            .iter()
            .map(|(c, id, ts, text)| Mine {
                chat_id: c,
                msg_id: id,
                ts: *ts,
                text,
            })
            .collect();
        for rep in sugestao::repeated(&views, env.now_ms) {
            let key = format!("sug:{}", rep.key);
            if !state.has_key(&key) {
                let ts = mine
                    .iter()
                    .find(|(c, id, _, _)| c == &rep.chat_id && id == &rep.msg_id)
                    .map_or(env.now_ms, |(_, _, ts, _)| *ts);
                out.push(pending(
                    Kind::Suggestion,
                    key,
                    &rep.chat_id,
                    &rep.msg_id,
                    ts,
                ));
            }
        }
    }
    if let Some(snapshot) = env.email_snapshot {
        let owned: Vec<(String, String, String, String, i64)> = snapshot
            .sent
            .iter()
            .filter_map(|m| {
                let recipient_hash = contact_opaque_id(&m.recipient_address);
                if state.is_chat_muted(&m.thread_opaque_id) || state.is_chat_muted(&recipient_hash)
                {
                    return None;
                }
                Some((
                    m.thread_opaque_id.clone(),
                    m.msg_opaque_id.clone(),
                    recipient_hash,
                    m.subject.clone(),
                    m.sent_ms,
                ))
            })
            .collect();
        let views: Vec<SentEmail> = owned
            .iter()
            .map(
                |(thread_id, msg_id, recipient_hash, subject, ts)| SentEmail {
                    thread_id,
                    msg_id,
                    recipient_hash,
                    subject,
                    ts: *ts,
                },
            )
            .collect();
        for rep in sugestao::repeated_emails(&views, env.now_ms) {
            let key = format!("sug:{}", rep.key);
            if !state.has_key(&key) {
                out.push(pending(
                    Kind::Suggestion,
                    key,
                    &rep.thread_id,
                    &rep.msg_id,
                    rep.ts,
                ));
            }
        }
    }
    if !env.tasks.is_empty() {
        for rep in sugestao::repeated_tasks(env.tasks, env.now_ms) {
            let key = format!("sug:{}", rep.key);
            if !state.has_key(&key) {
                out.push(pending(Kind::Suggestion, key, "", &rep.task_id, rep.ts));
            }
        }
    }
    if !env.manual_runs.is_empty() {
        for rep in sugestao::repeated_manual_runs(env.manual_runs, env.now_ms) {
            let key = format!("sug:{}", rep.key);
            if !state.has_key(&key) {
                let ref_id = format!("{}@{}:{:02}", rep.routine_id, rep.weekday, rep.hour);
                out.push(pending(Kind::Suggestion, key, "", &ref_id, env.now_ms));
            }
        }
    }
}

/// Libera na hora um item segurado pela dose (O3). Grava a chave no estado para que o próximo
/// ciclo do grupo não repita o aviso.
pub fn release_held(
    state: &mut State,
    held: &mut Vec<Aviso>,
    key: &str,
    now_ms: i64,
) -> Result<Aviso, &'static str> {
    let Some(pos) = held.iter().position(|a| a.key == key) else {
        return Err("aviso segurado não encontrado");
    };
    let mut aviso = held.remove(pos);
    aviso.at_ms = now_ms;
    aviso.state = AState::New;
    if !state.has_key(&aviso.key) {
        match aviso.kind {
            Kind::Promise => {
                if let Some(promise) = state.promise_mut(&aviso.ref_id) {
                    promise.state = PState::Reminded;
                }
            }
            Kind::Quota => state.quota_told = true,
            _ => {}
        }
        state.push_aviso(aviso.clone());
    }
    state.last_interaction_ms = Some(now_ms);
    Ok(aviso)
}

/// Limpa qualquer resquício legado de pausa automática no `State` ao religar (a autoridade única
/// mora em `politica::PolicyState`).
pub fn resume(state: &mut State, now_ms: i64) {
    state.auto_paused = false;
    state.last_interaction_ms = Some(now_ms);
    state.avisos.retain(|a| a.kind != Kind::AutoPaused);
}

/// Um ciclo. Lê a cópia, filtra candidatos bloqueados/adiados por `politica`, ordena os devidos
/// por pontuação local de utilidade antes da dose, atualiza o estado e devolve o que sai agora.
pub fn tick(store: &Store, state: &mut State, doser: &mut Doser, env: &Env) -> Released {
    politica::with_policy(|policy| tick_with_policy_state(store, state, doser, env, policy))
}

/// Ciclo de manutenção sem cópia do WhatsApp: avalia promessas devidas, propostas da J4 e cota
/// através do mesmo `Doser` e da mesma `politica`, sem varrer conversas.
pub fn tick_housekeeping(state: &mut State, doser: &mut Doser, env: &Env) -> Released {
    politica::with_policy(|policy| tick_housekeeping_with_policy_state(state, doser, env, policy))
}

/// Núcleo puro de `tick` que recebe `PolicyState` completo para avaliar bloqueios, adiamentos
/// (`RuleKind::Snooze`) e ordenação determinística por utilidade local nos testes e em produção.
pub fn tick_with_policy_state(
    store: &Store,
    state: &mut State,
    doser: &mut Doser,
    env: &Env,
    policy: &politica::PolicyState,
) -> Released {
    tick_with_policy_state_opt(Some(store), state, doser, env, policy)
}

/// Núcleo puro de `tick_housekeeping` (`store = None`) para testes determinísticos e uso em produção.
pub fn tick_housekeeping_with_policy_state(
    state: &mut State,
    doser: &mut Doser,
    env: &Env,
    policy: &politica::PolicyState,
) -> Released {
    tick_with_policy_state_opt(None, state, doser, env, policy)
}

fn tick_with_policy_state_opt(
    store: Option<&Store>,
    state: &mut State,
    doser: &mut Doser,
    env: &Env,
    policy: &politica::PolicyState,
) -> Released {
    tick_core(
        store,
        state,
        doser,
        env,
        |p, now_ms| {
            let Some(alert_type) = politica::AlertType::from_kind(p.due.kind) else {
                return politica::BlockKind::None;
            };
            if p.due.kind == Kind::Suggestion {
                let sub = if p.due.key.starts_with("sug:agenda:")
                    || p.due.key.starts_with("sug:conflito:")
                {
                    "agenda"
                } else {
                    "rotina"
                };
                if policy.is_suggestion_muted(sub, now_ms) {
                    return politica::BlockKind::Suppressed;
                }
            }
            let target = (!p.chat_id.is_empty()).then_some(p.chat_id.as_str());
            policy.block_kind(alert_type, target, now_ms)
        },
        |p| {
            let Some(alert_type) = politica::AlertType::from_kind(p.due.kind) else {
                return 0;
            };
            let target = (!p.chat_id.is_empty()).then_some(p.chat_id.as_str());
            policy.utility_score(alert_type, target, env.now_ms)
        },
    )
}

/// Núcleo puro de `tick` que recebe o predicado de bloqueio de `politica` para testes determinísticos.
#[cfg(test)]
pub fn tick_with_policy(
    store: &Store,
    state: &mut State,
    doser: &mut Doser,
    env: &Env,
    mut is_blocked: impl FnMut(politica::AlertType, Option<&str>, i64) -> bool,
) -> Released {
    tick_core(
        Some(store),
        state,
        doser,
        env,
        |p, now_ms| {
            let blocked = politica::AlertType::from_kind(p.due.kind).is_some_and(|alert_type| {
                let target = (!p.chat_id.is_empty()).then_some(p.chat_id.as_str());
                is_blocked(alert_type, target, now_ms)
            });
            if blocked {
                politica::BlockKind::Suppressed
            } else {
                politica::BlockKind::None
            }
        },
        |_| 0,
    )
}

/// Sinais determinísticos cruzados (sem modelo, sem E/S): conflitos de agenda do dia e tarefas
/// derrapando (>= 3 adiamentos). Respeitam silêncio de sugestões e deduplicação por chave opaca.
fn cross_channel_signals(state: &State, env: &Env, out: &mut Vec<Pending>) {
    let today = day_string(env.now_ms, env.zone);
    if !state.is_suggestion_muted("agenda") {
        for conflict in env.calendar_conflicts {
            let id = conflict.id.trim();
            if id.is_empty()
                || conflict.end_ms <= conflict.start_ms
                || conflict.end_ms <= env.now_ms
            {
                continue;
            }
            let key = format!("sug:conflito:{today}:{}", hash_id("cf", id));
            if !state.has_key(&key) {
                out.push(pending(
                    Kind::Suggestion,
                    key,
                    "",
                    id,
                    conflict.start_ms.min(env.now_ms),
                ));
            }
        }
    }
    if !state.is_suggestion_muted("rotina") {
        for task in env.slipping_tasks {
            let id = task.task_id.trim();
            if id.is_empty() || task.rollover_count < SLIPPING_TASK_MIN_ROLLOVERS {
                continue;
            }
            let key = format!("sug:derrapando:{today}:{}", hash_id("st", id));
            if !state.has_key(&key) {
                out.push(pending(Kind::Suggestion, key, "", id, env.now_ms));
            }
        }
    }
}

fn tick_core(
    store: Option<&Store>,
    state: &mut State,
    doser: &mut Doser,
    env: &Env,
    mut classify_block: impl FnMut(&Pending, i64) -> politica::BlockKind,
    mut score_of: impl FnMut(&Pending) -> i64,
) -> Released {
    let before = state.clone();
    let mut out = Released::default();
    if env.auto_paused {
        return out;
    }
    if let Some(store) = store {
        scan_promises(store, state, env);
        reconcile_promises(store, state, env);
    }
    if let Some(snapshot) = env.email_snapshot {
        scan_email_promises(snapshot, state, env);
        reconcile_email_promises(snapshot, state, env);
    }
    let mut devidos: Vec<Pending> = Vec::new();
    if let Some(store) = store {
        waiting(store, state, env, &mut devidos);
        followups(store, state, env, &mut devidos);
    }
    if let Some(snapshot) = env.email_snapshot {
        email_followups(snapshot, state, env, &mut devidos);
    }
    promises_due(state, env, &mut devidos);
    cross_channel_signals(state, env, &mut devidos);
    if let Some(list) = env.proposals {
        suggestions(store, state, env, list, &mut devidos);
        state.suggest_ms = env.now_ms;
    }
    // J6.5: sem cota nas duas assinaturas, o Lumen avisa uma vez e para de analisar (nenhuma análise
    // da J6 usa o modelo; se uma usar, ela só roda com `quota != NoQuota`).
    if env.quota == Status::NoQuota {
        if !state.quota_told {
            devidos.push(pending(Kind::Quota, "cota".into(), "", "", env.now_ms));
        }
    } else {
        state.quota_told = false;
    }

    // Filtra itens bloqueados ou adiados pela política ANTES da dose para que nunca consumam a
    // janela compartilhada de 2 h em `Doser::last_group_ms`. Itens apenas adiados (`Snoozed`) não
    // são gravados como `Dismissed` para poderem voltar no primeiro ciclo após o vencimento.
    let mut allowed: Vec<(Pending, i64)> = Vec::with_capacity(devidos.len());
    for p in devidos {
        match classify_block(&p, env.now_ms) {
            politica::BlockKind::Suppressed => {
                let aviso = Aviso {
                    key: p.due.key.clone(),
                    kind: p.due.kind,
                    chat_id: p.chat_id.clone(),
                    ref_id: p.ref_id.clone(),
                    at_ms: env.now_ms,
                    state: AState::Dismissed,
                };
                match p.due.kind {
                    Kind::Promise => {
                        if let Some(promise) = state.promise_mut(&p.ref_id) {
                            promise.state = PState::Reminded;
                        }
                    }
                    Kind::Quota => state.quota_told = true,
                    _ => {}
                }
                state.push_aviso(aviso.clone());
                out.blocked.push(aviso);
            }
            politica::BlockKind::Snoozed => {
                // Adiado temporariamente: permanece pendente sem gravar dispensa.
            }
            politica::BlockKind::None => {
                let score = score_of(&p);
                allowed.push((p, score));
            }
        }
    }

    // Ordena os candidatos elegíveis antes da dose: maior utilidade local primeiro; em empate,
    // o aviso mais antigo (`created_at_ms` menor) vence, com `key` como desempate final.
    allowed.sort_by(|(a, score_a), (b, score_b)| {
        score_b
            .cmp(score_a)
            .then_with(|| a.created_at_ms.cmp(&b.created_at_ms))
            .then_with(|| a.due.key.cmp(&b.due.key))
    });

    let release = doser.release_without_quiet(
        allowed.iter().map(|(p, _)| p.due.clone()).collect(),
        env.now_ms,
    );
    for (list, urgent) in [(&release.now, true), (&release.group, false)] {
        for due in list {
            let Some((p, _)) = allowed.iter().find(|(p, _)| p.due.key == due.key) else {
                continue;
            };
            let aviso = Aviso {
                key: due.key.clone(),
                kind: due.kind,
                chat_id: p.chat_id.clone(),
                ref_id: p.ref_id.clone(),
                at_ms: env.now_ms,
                state: AState::New,
            };
            match due.kind {
                Kind::Promise => {
                    if let Some(promise) = state.promise_mut(&p.ref_id) {
                        promise.state = PState::Reminded;
                    }
                }
                Kind::Quota => state.quota_told = true,
                _ => {}
            }
            state.push_aviso(aviso.clone());
            if urgent {
                out.urgent.push(aviso)
            } else {
                out.group.push(aviso)
            }
        }
    }
    for due in &release.held {
        let Some((p, _)) = allowed.iter().find(|(p, _)| p.due.key == due.key) else {
            continue;
        };
        out.held.push(Aviso {
            key: due.key.clone(),
            kind: due.kind,
            chat_id: p.chat_id.clone(),
            ref_id: p.ref_id.clone(),
            at_ms: env.now_ms,
            state: AState::New,
        });
    }
    out.changed = out.count() > 0 || !out.blocked.is_empty() || before != *state;
    out
}

/// O silêncio de hoje, para a tela mostrar "agora é silêncio" (fonte única: `Silencio`).
pub fn is_quiet(_state: &State, now_ms: i64, zone: &str) -> bool {
    super::silencio::em_silencio_agora(now_ms, zone)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::proativo::dose::tests::{FakeClock, ZONE};
    use crate::proativo::dose::Clock;
    use crate::whatsapp::resposta::KIND_COLUMN;
    use crate::whatsapp::store::StoredMessage;
    use std::sync::atomic::{AtomicUsize, Ordering};

    const A: &str = "5500000000001@s.whatsapp.net";
    const B: &str = "5500000000002@s.whatsapp.net";

    fn msg(id: &str, from_me: bool, text: &str, ts: i64) -> StoredMessage {
        StoredMessage {
            id: id.into(),
            sender: if from_me { "me".into() } else { "x".into() },
            sender_name: String::new(),
            text: text.into(),
            ts,
            from_me,
            media: String::new(),
        }
    }

    fn store() -> Store {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let dir = std::env::temp_dir().join(format!(
            "lumen-proativo-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::SeqCst)
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Store::open(&dir.join("pessoal.lumen"), [9u8; 32]).unwrap()
    }

    struct Rig {
        store: Store,
        state: State,
        doser: Doser,
        clock: FakeClock,
        quota: Status,
        auto_paused: bool,
    }

    impl Rig {
        fn new(clock: FakeClock) -> Rig {
            Rig {
                store: store(),
                state: State::default(),
                doser: Doser::default(),
                clock,
                quota: Status::Ok,
                auto_paused: false,
            }
        }
        fn tick(&mut self) -> Released {
            self.tick_with(None)
        }
        fn tick_with(&mut self, proposals: Option<&[String]>) -> Released {
            let env = Env {
                now_ms: self.clock.now_ms(),
                zone: ZONE,
                quota: self.quota,
                proposals,
                auto_paused: self.auto_paused,
                email_snapshot: None,
                tasks: &[],
                manual_runs: &[],
                calendar_conflicts: &[],
                slipping_tasks: &[],
            };
            tick_with_policy(
                &self.store,
                &mut self.state,
                &mut self.doser,
                &env,
                |_, _, _| false,
            )
        }
        fn tick_with_policy_state(
            &mut self,
            proposals: Option<&[String]>,
            policy: &politica::PolicyState,
        ) -> Released {
            let now = self.clock.now_ms();
            let env = Env {
                now_ms: now,
                zone: ZONE,
                quota: self.quota,
                proposals,
                auto_paused: policy.is_auto_paused(now),
                email_snapshot: None,
                tasks: &[],
                manual_runs: &[],
                calendar_conflicts: &[],
                slipping_tasks: &[],
            };
            tick_with_policy_state(&self.store, &mut self.state, &mut self.doser, &env, policy)
        }
    }

    #[test]
    fn the_waiting_notice_leaves_at_4_hours_and_only_once_per_message() {
        let mut rig = Rig::new(FakeClock::at(2026, 12, 7, 9, 0));
        let sent = rig.clock.now_ms();
        rig.store.upsert(
            A,
            "Ana Sintetica",
            vec![msg("a1", false, "Pode mandar o contrato até sexta?", sent)],
        );
        rig.clock.advance_min(239);
        assert_eq!(rig.tick().count(), 0, "3h59 ainda não");
        rig.clock.advance_min(1);
        let out = rig.tick();
        assert_eq!(
            (out.urgent.len(), out.group.len()),
            (1, 0),
            "4h: passa na hora"
        );
        assert_eq!(out.urgent[0].kind, Kind::Waiting);
        rig.clock.advance_min(30);
        assert_eq!(rig.tick().count(), 0, "a mesma mensagem não avisa de novo");
        // Mensagem nova da outra pessoa: um aviso novo depois de mais 4 h.
        let second = rig.clock.now_ms();
        rig.store
            .upsert(A, "", vec![msg("a2", false, "E então?", second)]);
        rig.clock.advance_min(239);
        assert_eq!(rig.tick().count(), 0);
        rig.clock.advance_min(1);
        assert_eq!(rig.tick().urgent.len(), 1);
    }

    #[test]
    fn the_limit_can_be_changed_per_conversation_and_a_moved_card_does_not_warn() {
        let mut rig = Rig::new(FakeClock::at(2026, 12, 7, 9, 0));
        let sent = rig.clock.now_ms();
        rig.store.upsert(
            A,
            "Ana Sintetica",
            vec![msg("a1", false, "Preciso do orçamento hoje", sent)],
        );
        rig.store.upsert(
            B,
            "Bruno Sintetico",
            vec![msg("b1", false, "Preciso da nota fiscal hoje", sent)],
        );
        rig.state.limits.insert(kanban::card_id(A), 2);
        rig.clock.advance_min(120);
        let out = rig.tick();
        assert_eq!(out.urgent.len(), 1, "só a de limite 2 h");
        // O dono move o cartão do Bruno para "Feito": nunca avisa.
        resposta::put(
            &mut rig.store,
            KIND_COLUMN,
            B,
            "feito".into(),
            rig.clock.now_ms(),
        );
        rig.clock.advance_min(300);
        assert_eq!(rig.tick().count(), 0);
    }

    #[test]
    fn a_conversation_the_owner_answered_or_that_needs_no_reply_never_warns() {
        let mut rig = Rig::new(FakeClock::at(2026, 12, 7, 9, 0));
        let sent = rig.clock.now_ms();
        rig.store.upsert(
            A,
            "Ana",
            vec![
                msg("a1", false, "Pode mandar?", sent),
                msg("a2", true, "Mando já", sent + 1000),
            ],
        );
        rig.store
            .upsert(B, "Bruno", vec![msg("b1", false, "obrigado", sent)]);
        rig.clock.advance_min(600);
        assert_eq!(rig.tick().count(), 0);
    }

    #[test]
    fn single_gate_delivery_uses_silencio_and_motor_does_not_double_gate() {
        let mut rig = Rig::new(FakeClock::at(2026, 12, 7, 20, 0));
        let sent = rig.clock.now_ms();
        rig.store.upsert(
            A,
            "Ana",
            vec![msg("a1", false, "Pode mandar o contrato?", sent)],
        );
        // 4h depois = 00:00. Mesmo com campos legados em State, motor::tick não aplica portão duplicado.
        rig.state.quiet_start = Some(22);
        rig.state.quiet_end = Some(7);
        rig.clock.advance_min(4 * 60);
        let at_midnight = rig.tick();
        assert_eq!(
            at_midnight.urgent.len(),
            1,
            "motor::tick não bloqueia por State.quiet_start/end"
        );

        // O portão único em Silencio segura às 00:00 quando ligado e libera quando desligado.
        let mut modos = super::super::silencio::Modos {
            silencio_inicio_min: Some(22 * 60),
            silencio_fim_min: Some(7 * 60),
            ..Default::default()
        };
        assert!(super::super::silencio::esta_em_horario_de_silencio(
            &modos,
            rig.clock.now_ms(),
            ZONE
        ));
        let triado_ligado = super::super::silencio::triar(
            at_midnight.urgent.clone(),
            super::super::silencio::Contexto::Normal,
            &modos,
            rig.clock.now_ms(),
            0,
            |a| super::super::silencio::Aviso {
                id: format!("pro:{}", a.key),
                assunto: super::super::silencio::id_do_assunto(&a.chat_id),
                prioridade: super::super::silencio::Prioridade::Alta,
                e_pedido_de_aprovacao: false,
                vence_ms: None,
                resolvido: false,
                criado_ms: a.at_ms,
                tipo_alerta: None,
                alvo_opaco: None,
            },
            |_| None,
        );
        assert!(triado_ligado.entregar.is_empty());
        assert_eq!(triado_ligado.retidos.len(), 1);

        // Desligando o horário em Silencio, is_quiet e a triagem liberam imediatamente.
        modos.silencio_inicio_min = None;
        modos.silencio_fim_min = None;
        assert!(!super::super::silencio::esta_em_horario_de_silencio(
            &modos,
            rig.clock.now_ms(),
            ZONE
        ));
        let triado_desligado = super::super::silencio::triar(
            at_midnight.urgent,
            super::super::silencio::Contexto::Normal,
            &modos,
            rig.clock.now_ms(),
            0,
            |a| super::super::silencio::Aviso {
                id: format!("pro:{}", a.key),
                assunto: super::super::silencio::id_do_assunto(&a.chat_id),
                prioridade: super::super::silencio::Prioridade::Alta,
                e_pedido_de_aprovacao: false,
                vence_ms: None,
                resolvido: false,
                criado_ms: a.at_ms,
                tipo_alerta: None,
                alvo_opaco: None,
            },
            |_| None,
        );
        assert_eq!(triado_desligado.entregar.len(), 1);
        assert!(triado_desligado.retidos.is_empty());
    }

    #[test]
    fn a_promise_is_remembered_on_the_right_day_and_only_once() {
        let mut rig = Rig::new(FakeClock::at(2026, 12, 2, 10, 0)); // quarta
        let said = rig.clock.now_ms();
        rig.store.upsert(
            A,
            "Ana Sintetica",
            vec![
                msg("a1", false, "Consegue o contrato?", said - 60_000),
                msg("a2", true, "te envio o contrato dia 4", said),
            ],
        );
        let first = rig.tick();
        assert_eq!(first.count(), 0, "a promessa vira cartão, não aviso");
        assert_eq!(rig.state.promises.len(), 1);
        assert_eq!(rig.state.promises[0].date.as_deref(), Some("2026-12-04"));
        rig.clock.advance_min(24 * 60); // quinta
        assert_eq!(rig.tick().count(), 0, "o dia ainda não chegou");
        rig.clock.advance_min(24 * 60 - 3 * 60 + 5); // sexta 07h05
        let day = rig.tick();
        assert_eq!(day.count(), 1, "sexta: lembrete");
        assert_eq!(day.group[0].kind, Kind::Promise);
        assert_eq!(rig.state.promises[0].state, PState::Reminded);
        rig.clock.advance_min(600);
        assert_eq!(rig.tick().count(), 0, "lembrou uma vez só");
    }

    #[test]
    fn an_ambiguous_promise_waits_for_the_owner_to_fill_the_date() {
        let mut rig = Rig::new(FakeClock::at(2026, 12, 2, 10, 0));
        let said = rig.clock.now_ms();
        rig.store
            .upsert(A, "Ana", vec![msg("a1", true, "te mando sexta", said)]);
        rig.tick();
        let p = rig.state.promises[0].clone();
        assert!(p.date.is_none() && p.why.is_some());
        rig.clock.advance_min(7 * 24 * 60);
        let after_week = rig.tick();
        assert!(
            after_week.group.iter().all(|a| a.kind != Kind::Promise),
            "sem data nunca lembra a promessa"
        );
        let now = rig.clock.now_ms();
        assert!(set_promise_date(&mut rig.state, &p.id, "2020-01-01", now, ZONE).is_err());
        assert!(set_promise_date(&mut rig.state, &p.id, "amanhã", now, ZONE).is_err());
        assert!(set_promise_date(&mut rig.state, &p.id, "2026-12-09", now, ZONE).is_ok());
        // Passa a janela de 2 h do grupo (o FollowUp da mensagem saiu no ciclo anterior).
        rig.clock.advance_min(120);
        let out = rig.tick();
        assert_eq!(out.count(), 1, "preenchida, é lembrada no dia");
        assert_eq!(out.group[0].kind, Kind::Promise);
    }

    #[test]
    fn an_old_promise_and_other_peoples_words_are_not_collected() {
        let mut rig = Rig::new(FakeClock::at(2026, 12, 20, 10, 0));
        let now = rig.clock.now_ms();
        rig.store.upsert(
            A,
            "Ana",
            vec![
                msg("a1", true, "te mando amanhã", now - 5 * 24 * 3_600_000), // venceu há 4 dias
                msg("a2", false, "te mando amanhã", now - 60_000),            // é da outra pessoa
            ],
        );
        rig.tick();
        assert!(rig.state.promises.is_empty());
    }

    #[test]
    fn low_quota_warns_once_and_again_only_after_the_quota_came_back() {
        let mut rig = Rig::new(FakeClock::at(2026, 12, 7, 9, 0));
        rig.quota = Status::NoQuota;
        assert_eq!(rig.tick().group.len(), 1);
        rig.clock.advance_min(240);
        assert_eq!(rig.tick().count(), 0, "avisa uma vez");
        rig.quota = Status::Ok;
        rig.clock.advance_min(240);
        rig.tick();
        rig.quota = Status::NoQuota;
        rig.clock.advance_min(240);
        let again = rig.tick();
        assert_eq!(again.group.len(), 1);
        assert_eq!(again.group[0].kind, Kind::Quota);
    }

    #[test]
    fn suggestions_become_cards_once_and_a_repeated_answer_is_found() {
        let mut rig = Rig::new(FakeClock::at(2026, 12, 7, 9, 0));
        let week = 7 * 24 * 3_600_000;
        let now = rig.clock.now_ms();
        let same = "Bom dia! Segue o link da reunião semanal.";
        rig.store.upsert(
            A,
            "Ana",
            vec![
                msg("r1", true, same, now - 3 * week),
                msg("r2", true, same, now - 2 * week),
                msg("r3", true, same, now - week),
            ],
        );
        let proposals = vec!["ev-0123".to_string()];
        assert!(wants_suggestions(&rig.state, now));
        let out = rig.tick_with(Some(&proposals));
        let sug_count = out
            .group
            .iter()
            .filter(|a| a.kind == Kind::Suggestion)
            .count();
        assert_eq!(
            sug_count, 2,
            "uma de agenda e uma de repetição, num só grupo"
        );
        assert!(!wants_suggestions(&rig.state, now + 60_000));
        rig.clock.advance_min(31);
        assert!(wants_suggestions(&rig.state, rig.clock.now_ms()));
        assert_eq!(
            rig.tick_with(Some(&proposals)).count(),
            0,
            "cada sugestão vira cartão uma vez"
        );
    }

    #[test]
    fn a_sync_in_the_middle_does_not_repeat_what_already_left_after_a_restart() {
        let mut rig = Rig::new(FakeClock::at(2026, 12, 7, 9, 0));
        let sent = rig.clock.now_ms();
        rig.store.upsert(
            A,
            "Ana",
            vec![msg("a1", false, "Pode mandar o contrato?", sent)],
        );
        rig.clock.advance_min(240);
        assert_eq!(rig.tick().count(), 1);
        // Reinício: o estado volta do arquivo, o dosador começa do zero.
        let dir =
            std::env::temp_dir().join(format!("lumen-proativo-restart-{}", std::process::id()));
        assert!(crate::proativo::estado::save_to(&dir, &rig.state));
        rig.state = crate::proativo::estado::load_from(&dir);
        rig.doser = Doser::default();
        let _ = std::fs::remove_dir_all(&dir);
        rig.clock.advance_min(60);
        assert_eq!(rig.tick().count(), 0);
    }

    fn media_msg(id: &str, from_me: bool, text: &str, media: &str, ts: i64) -> StoredMessage {
        StoredMessage {
            id: id.into(),
            sender: if from_me { "me".into() } else { "x".into() },
            sender_name: String::new(),
            text: text.into(),
            ts,
            from_me,
            media: media.into(),
        }
    }

    #[test]
    fn promise_followed_by_completion_phrase_closes_before_due_date() {
        let mut rig = Rig::new(FakeClock::at(2026, 12, 2, 10, 0)); // quarta
        let said = rig.clock.now_ms();
        rig.store.upsert(
            A,
            "Ana Sintetica",
            vec![msg("a1", true, "te envio o contrato dia 4", said)],
        );
        rig.tick();
        assert_eq!(rig.state.promises.len(), 1);
        assert_eq!(rig.state.promises[0].state, PState::Open);

        // Quinta: dono envia mensagem de conclusão.
        rig.clock.advance_min(24 * 60);
        let done_ts = rig.clock.now_ms();
        rig.store.upsert(
            A,
            "",
            vec![msg("a2", true, "Segue o contrato assinado!", done_ts)],
        );
        let thu = rig.tick();
        assert!(thu.changed, "fechar a promessa marca estado alterado");
        assert_eq!(thu.count(), 0);
        assert_eq!(rig.state.promises[0].state, PState::Done);

        // Sexta (dia do vencimento): nenhum lembrete sai.
        rig.clock.advance_min(24 * 60);
        let fri = rig.tick();
        assert_eq!(fri.count(), 0);
        assert!(rig.state.avisos.iter().all(|a| a.kind != Kind::Promise));
    }

    #[test]
    fn send_verb_promise_followed_by_outbound_media_closes_and_non_send_does_not() {
        let mut rig = Rig::new(FakeClock::at(2026, 12, 2, 10, 0)); // quarta
        let said = rig.clock.now_ms();
        rig.store.upsert(
            A,
            "Ana Sintetica",
            vec![msg("a1", true, "te envio o contrato dia 4", said)],
        );
        rig.store.upsert(
            B,
            "Bruno Sintetico",
            vec![msg("b1", true, "te ligo dia 4", said)],
        );
        rig.tick();
        assert_eq!(rig.state.promises.len(), 2);

        // Quinta: dono envia mídia nas duas conversas.
        rig.clock.advance_min(24 * 60);
        let sent_ts = rig.clock.now_ms();
        rig.store.upsert(
            A,
            "",
            vec![media_msg("a2", true, "[documento]", "document", sent_ts)],
        );
        rig.store.upsert(
            B,
            "",
            vec![media_msg("b2", true, "[imagem]", "image", sent_ts)],
        );
        rig.tick();

        let p_a = rig
            .state
            .promises
            .iter()
            .find(|p| p.chat_id == kanban::card_id(A))
            .unwrap();
        let p_b = rig
            .state
            .promises
            .iter()
            .find(|p| p.chat_id == kanban::card_id(B))
            .unwrap();
        assert_eq!(p_a.state, PState::Done, "verbo de envio fecha com mídia");
        assert_eq!(
            p_b.state,
            PState::Open,
            "verbo que não é de envio não fecha só com mídia"
        );

        // Sexta: só a promessa de ligar (B) gera lembrete.
        rig.clock.advance_min(24 * 60);
        let fri = rig.tick();
        assert_eq!(fri.group.len(), 1);
        assert_eq!(fri.group[0].kind, Kind::Promise);
        assert_eq!(fri.group[0].chat_id, kanban::card_id(B));
    }

    #[test]
    fn unrelated_outbound_small_talk_or_inbound_messages_do_not_close_promise() {
        let mut rig = Rig::new(FakeClock::at(2026, 12, 2, 10, 0)); // quarta
        let said = rig.clock.now_ms();
        rig.store.upsert(
            A,
            "Ana Sintetica",
            vec![msg("a1", true, "te mando a proposta dia 4", said)],
        );
        rig.tick();
        assert_eq!(rig.state.promises[0].state, PState::Open);

        // Quinta: conversa fiada do dono, negação de conclusão e mídia da outra pessoa.
        rig.clock.advance_min(24 * 60);
        let t = rig.clock.now_ms();
        rig.store.upsert(
            A,
            "",
            vec![
                msg("a2", true, "bom dia, tudo bem?", t - 3_000),
                msg("a3", true, "ainda não enviei, já te passo", t - 2_000),
                msg("a4", false, "pronto, resolvido!", t - 1_000),
                media_msg("a5", false, "[imagem]", "image", t),
            ],
        );
        rig.tick();
        assert_eq!(
            rig.state.promises[0].state,
            PState::Open,
            "conversa fiada, negação e mensagens da outra pessoa não fecham a promessa"
        );

        // Sexta: lembrete sai normalmente.
        rig.clock.advance_min(24 * 60);
        let fri = rig.tick();
        assert_eq!(fri.group.len(), 1);
        assert_eq!(fri.group[0].kind, Kind::Promise);
    }

    #[test]
    fn reminded_promise_fulfilled_later_transitions_to_done_and_dismisses_aviso() {
        let mut rig = Rig::new(FakeClock::at(2026, 12, 2, 10, 0)); // quarta
        let said = rig.clock.now_ms();
        rig.store.upsert(
            A,
            "Ana Sintetica",
            vec![msg("a1", true, "te envio o contrato dia 4", said)],
        );
        rig.tick();

        // Sexta: lembrete sai, promessa fica Reminded e aviso fica New.
        rig.clock.advance_min(48 * 60);
        let fri = rig.tick();
        assert_eq!(fri.group.len(), 1);
        assert_eq!(rig.state.promises[0].state, PState::Reminded);
        assert_eq!(rig.state.avisos[0].state, AState::New);

        // Mais tarde na sexta: dono cumpre a promessa.
        rig.clock.advance_min(30);
        let done_ts = rig.clock.now_ms();
        rig.store.upsert(
            A,
            "",
            vec![msg("a2", true, "enviei agora no seu e-mail", done_ts)],
        );
        let after = rig.tick();
        assert!(after.changed);
        assert_eq!(after.count(), 0);
        assert_eq!(rig.state.promises[0].state, PState::Done);
        assert_eq!(rig.state.avisos[0].state, AState::Dismissed);
    }

    #[test]
    fn an_unanswered_outbound_thread_emits_one_followup_after_3_days() {
        let mut rig = Rig::new(FakeClock::at(2026, 12, 7, 9, 0));
        let sent = rig.clock.now_ms();
        rig.store.upsert(
            A,
            "Ana Sintetica",
            vec![msg("o1", true, "Conseguiu revisar o orçamento?", sent)],
        );
        // 2 dias e 23h59m: ainda não.
        rig.clock.advance_min(3 * 24 * 60 - 1);
        assert_eq!(rig.tick().count(), 0, "antes de 3 dias não cobra");
        assert_eq!(
            waiting_other_count(&rig.store, &rig.state, rig.clock.now_ms()),
            0
        );
        // Completa 3 dias: sai como não urgente (no grupo).
        rig.clock.advance_min(1);
        assert_eq!(
            waiting_other_count(&rig.store, &rig.state, rig.clock.now_ms()),
            1
        );
        let out = rig.tick();
        assert_eq!((out.urgent.len(), out.group.len()), (0, 1));
        assert_eq!(out.group[0].kind, Kind::FollowUp);
        assert!(out.group[0]
            .key
            .starts_with(&format!("cobrar:{}:", kanban::card_id(A))));
        // Deduplicado por hash da mensagem enviada: não repete mesmo depois de 2 h.
        rig.clock.advance_min(180);
        assert_eq!(rig.tick().count(), 0, "mesma mensagem não cobra de novo");
        // Nova mensagem enviada pelo dono: depois de 3 dias, novo aviso.
        let second = rig.clock.now_ms();
        rig.store.upsert(
            A,
            "",
            vec![msg("o2", true, "Oi Ana, só confirmando.", second)],
        );
        rig.clock.advance_min(3 * 24 * 60);
        let again = rig.tick();
        assert_eq!(again.group.len(), 1);
        assert_eq!(again.group[0].kind, Kind::FollowUp);
    }

    #[test]
    fn a_reply_or_moving_to_done_or_wontdo_prevents_and_stops_followup_notices() {
        let mut rig = Rig::new(FakeClock::at(2026, 12, 7, 9, 0));
        let sent = rig.clock.now_ms();
        rig.store.upsert(
            A,
            "Ana Sintetica",
            vec![msg("o1", true, "Mandei a proposta", sent)],
        );
        rig.store.upsert(
            B,
            "Bruno Sintetico",
            vec![msg("b1", true, "Mandei o link", sent)],
        );
        // Bruno é movido para Feito antes dos 3 dias: nunca gera aviso.
        resposta::put(
            &mut rig.store,
            KIND_COLUMN,
            B,
            "feito".into(),
            rig.clock.now_ms(),
        );
        // Ana recebe resposta antes dos 3 dias: também nunca gera aviso.
        rig.clock.advance_min(24 * 60);
        rig.store.upsert(
            A,
            "",
            vec![msg("a2", false, "Recebi, obrigada!", rig.clock.now_ms())],
        );
        rig.clock.advance_min(3 * 24 * 60);
        assert_eq!(rig.tick().count(), 0);
        assert_eq!(
            waiting_other_count(&rig.store, &rig.state, rig.clock.now_ms()),
            0
        );

        // Agora o dono manda outra mensagem para Ana, passa 3 dias e sai o aviso.
        let sent2 = rig.clock.now_ms();
        rig.store
            .upsert(A, "", vec![msg("o3", true, "Podemos fechar hoje?", sent2)]);
        rig.clock.advance_min(3 * 24 * 60);
        let out = rig.tick();
        assert_eq!(out.group.len(), 1);
        assert_eq!(out.group[0].kind, Kind::FollowUp);
        assert_eq!(
            rig.state
                .avisos
                .iter()
                .filter(|a| a.kind == Kind::FollowUp && a.state == AState::New)
                .count(),
            1
        );
        // Se o dono move para Não vou fazer (ou o outro responde), o aviso aberto é encerrado.
        resposta::put(
            &mut rig.store,
            KIND_COLUMN,
            A,
            "nao".into(),
            rig.clock.now_ms(),
        );
        rig.clock.advance_min(10);
        let stopped = rig.tick();
        assert_eq!(stopped.count(), 0);
        assert_eq!(
            rig.state
                .avisos
                .iter()
                .filter(|a| a.kind == Kind::FollowUp && a.state == AState::New)
                .count(),
            0,
            "mover para Não vou fazer encerra o aviso de cobrança"
        );
    }

    #[test]
    fn followup_respects_the_2_hour_group_window() {
        let mut rig = Rig::new(FakeClock::at(2026, 12, 7, 9, 0));
        let sent = rig.clock.now_ms();
        rig.store.upsert(
            A,
            "Ana Sintetica",
            vec![msg("o1", true, "Ficou bom?", sent)],
        );
        // 3 dias depois: sai no grupo.
        rig.clock.advance_min(3 * 24 * 60);
        let first = rig.tick();
        assert_eq!((first.urgent.len(), first.group.len()), (0, 1));
        assert_eq!(first.group[0].kind, Kind::FollowUp);

        // Segunda conversa vence 30 min depois: espera a janela de 2 h do grupo.
        rig.store.upsert(
            B,
            "Bruno Sintetico",
            vec![msg(
                "b1",
                true,
                "Tudo certo?",
                rig.clock.now_ms() - 3 * DAY_MS,
            )],
        );
        rig.clock.advance_min(30);
        assert_eq!(rig.tick().count(), 0, "aguarda janela de 2 h");
        rig.clock.advance_min(90);
        let next = rig.tick();
        assert_eq!((next.urgent.len(), next.group.len()), (0, 1));
        assert_eq!(next.group[0].kind, Kind::FollowUp);
    }

    #[test]
    fn releasing_a_held_item_records_its_key_and_prevents_duplicate_in_next_group() {
        let mut rig = Rig::new(FakeClock::at(2026, 12, 7, 9, 0));
        // Primeiro grupo sai às 9h00 e inicia a janela de 2 h.
        let p1 = vec!["ev-1".to_string()];
        let first = rig.tick_with(Some(&p1));
        assert_eq!(first.group.len(), 1);
        assert!(first.held.is_empty());

        // 30 min depois chega outra sugestão: fica em `held`.
        rig.clock.advance_min(30);
        let p2 = vec!["ev-1".to_string(), "ev-2".to_string()];
        let mid = rig.tick_with(Some(&p2));
        assert_eq!(mid.count(), 0);
        assert_eq!(mid.held.len(), 1);
        assert_eq!(mid.held[0].key, "sug:agenda:ev-2");

        // O dono clica "Avisar agora": sai na hora e a chave entra no estado.
        let mut held = mid.held;
        let released = release_held(
            &mut rig.state,
            &mut held,
            "sug:agenda:ev-2",
            rig.clock.now_ms(),
        )
        .unwrap();
        assert_eq!(released.key, "sug:agenda:ev-2");
        assert!(held.is_empty());
        assert!(rig.state.has_key("sug:agenda:ev-2"));

        // Quando a janela de 2 h abre (11h00), o item já liberado não sai de novo.
        rig.clock.advance_min(90);
        let next = rig.tick_with(Some(&p2));
        assert_eq!(next.count(), 0, "não repete no próximo grupo");
        assert!(next.held.is_empty());
    }

    #[test]
    fn motor_defers_auto_pause_to_politica_env_and_resumes_cleanly() {
        let mut rig = Rig::new(FakeClock::at(2026, 12, 1, 9, 0));
        let sent = rig.clock.now_ms();
        rig.store.upsert(
            A,
            "Ana Sintetica",
            vec![msg("a1", false, "Pode mandar o contrato?", sent)],
        );
        // Dia 0, 13h00: primeiro aviso sai.
        rig.clock.advance_min(240);
        assert_eq!(rig.tick().urgent.len(), 1);

        // Mesmo depois de 6 dias sem clique, o motor sozinho NÃO cria pausa automática:
        // a autoridade única é `politica::PolicyState` via `env.auto_paused`.
        rig.clock.advance_min(6 * 24 * 60);
        let msg_day6 = rig.clock.now_ms() - 5 * 60 * 60_000;
        rig.store.upsert(
            B,
            "Bruno Sintetico",
            vec![msg("b1", false, "Tudo bem?", msg_day6)],
        );
        let day6 = rig.tick();
        assert_eq!(day6.urgent.len(), 1);
        assert!(!rig.state.auto_paused);

        // Quando `politica` sinaliza `env.auto_paused = true`, o motor não solta nem segura itens.
        rig.auto_paused = true;
        rig.clock.advance_min(240);
        let while_paused = rig.tick_with(Some(&["ev-paused".to_string()]));
        assert_eq!(while_paused.count(), 0);
        assert!(while_paused.held.is_empty());

        // `resume` limpa qualquer flag legada `state.auto_paused` e avisos `Kind::AutoPaused`.
        rig.state.auto_paused = true;
        rig.state.push_aviso(Aviso {
            key: "pausa-auto".into(),
            kind: Kind::AutoPaused,
            chat_id: String::new(),
            ref_id: String::new(),
            at_ms: rig.clock.now_ms(),
            state: AState::New,
        });
        resume(&mut rig.state, rig.clock.now_ms());
        assert!(!rig.state.auto_paused);
        assert!(rig.state.avisos.iter().all(|a| a.kind != Kind::AutoPaused));

        // Com `env.auto_paused = false`, avisos voltam a sair imediatamente.
        rig.auto_paused = false;
        let after_resume = rig.tick_with(Some(&["ev-paused".to_string()]));
        assert_eq!(after_resume.group.len(), 1);
        assert_eq!(after_resume.group[0].kind, Kind::Suggestion);
    }

    #[test]
    fn blocked_non_urgent_item_is_filtered_before_doser_without_starting_cooldown() {
        let mut rig = Rig::new(FakeClock::at(2026, 12, 7, 9, 0));
        let sent = rig.clock.now_ms();
        rig.store.upsert(
            A,
            "Ana Sintetica",
            vec![msg("o1", true, "Conseguiu ver a proposta?", sent)],
        );
        // Avança 3 dias para vencer o FollowUp (não urgente).
        rig.clock.advance_min(3 * 24 * 60);
        let now = rig.clock.now_ms();

        // Política silencia FollowUp.
        let mut policy = politica::PolicyState::default();
        policy.record(
            politica::AlertType::FollowUp,
            None,
            politica::Outcome::Calou,
            now,
        );

        let blocked_out = rig.tick_with_policy_state(None, &policy);
        assert_eq!(blocked_out.count(), 0, "item bloqueado não sai");
        assert!(blocked_out.held.is_empty());
        assert_eq!(blocked_out.blocked.len(), 1);
        assert_eq!(blocked_out.blocked[0].kind, Kind::FollowUp);
        assert_eq!(blocked_out.blocked[0].state, AState::Dismissed);
        assert!(blocked_out.changed);
        assert!(rig
            .state
            .avisos
            .iter()
            .any(|a| a.key == blocked_out.blocked[0].key && a.state == AState::Dismissed));

        // 5 minutos depois chega uma sugestão NÃO bloqueada: deve sair imediatamente sem esperar 2 h!
        rig.clock.advance_min(5);
        let unblocked = rig.tick_with_policy_state(Some(&["ev-unblocked".to_string()]), &policy);
        assert_eq!(
            unblocked.group.len(),
            1,
            "item bloqueado não iniciou cooldown de 2 h no Doser"
        );
        assert_eq!(unblocked.group[0].kind, Kind::Suggestion);
        assert!(unblocked.blocked.is_empty());
    }

    #[test]
    fn muted_chat_suppresses_waiting_and_promises_until_rule_is_deleted() {
        use crate::proativo::estado::{RuleKind, SuppressionRule};

        let mut rig = Rig::new(FakeClock::at(2026, 12, 2, 10, 0));
        let now = rig.clock.now_ms();
        rig.store.upsert(
            A,
            "Ana Sintetica",
            vec![
                msg("a1", true, "te envio o contrato dia 4", now),
                msg("a2", false, "Pode mandar o contrato hoje?", now + 1_000),
            ],
        );
        // Coleta a promessa no dia 2.
        rig.tick();
        assert_eq!(rig.state.promises.len(), 1);

        let chat_id = kanban::card_id(A);
        let rule_id = hash_id("rl", &format!("mute-chat:{chat_id}"));
        rig.state.push_rule(SuppressionRule {
            id: rule_id.clone(),
            kind: RuleKind::MuteChat,
            chat_id: chat_id.clone(),
            at_ms: now,
        });

        // Passam 5 horas e depois chega o dia 4: nada sai enquanto a conversa está silenciada.
        rig.clock.advance_min(5 * 60);
        assert_eq!(rig.tick().count(), 0, "espera silenciada");
        rig.clock.advance_min(48 * 60);
        assert_eq!(rig.tick().count(), 0, "promessa e espera silenciadas");

        // Apagando a regra, o próximo ciclo volta a avisar normalmente.
        assert!(rig.state.remove_rule(&rule_id));
        let out = rig.tick();
        assert_eq!(out.urgent.len(), 1, "conversa esperando voltou a avisar");
        assert_eq!(out.group.len(), 1, "promessa voltou a avisar");
    }

    #[test]
    fn muted_suggestion_subtypes_suppress_only_the_chosen_kind_until_deleted() {
        use crate::proativo::estado::{RuleKind, SuppressionRule};

        let mut rig = Rig::new(FakeClock::at(2026, 12, 7, 9, 0));
        let week = 7 * 24 * 3_600_000;
        let now = rig.clock.now_ms();
        let same = "Bom dia! Segue o link da reunião semanal.";
        rig.store.upsert(
            A,
            "Ana",
            vec![
                msg("r1", true, same, now - 3 * week),
                msg("r2", true, same, now - 2 * week),
                msg("r3", true, same, now - week),
            ],
        );
        let proposals = vec!["ev-0123".to_string()];

        // Silencia apenas "agenda": só a sugestão de rotina passa.
        let agenda_id = hash_id("rl", "mute-sug:agenda");
        rig.state.push_rule(SuppressionRule {
            id: agenda_id.clone(),
            kind: RuleKind::MuteSuggestionAgenda,
            chat_id: String::new(),
            at_ms: now,
        });
        let first = rig.tick_with(Some(&proposals));
        let first_sugs: Vec<&Aviso> = first
            .group
            .iter()
            .filter(|a| a.kind == Kind::Suggestion)
            .collect();
        assert_eq!(first_sugs.len(), 1);
        assert!(!first_sugs[0].key.starts_with("sug:agenda:"));

        // Apaga a regra de agenda e silencia rotina: agora a agenda passa.
        assert!(rig.state.remove_rule(&agenda_id));
        let rotina_id = hash_id("rl", "mute-sug:rotina");
        rig.state.push_rule(SuppressionRule {
            id: rotina_id.clone(),
            kind: RuleKind::MuteSuggestionRotina,
            chat_id: String::new(),
            at_ms: now,
        });
        rig.clock.advance_min(130);
        let second = rig.tick_with(Some(&proposals));
        let second_sugs: Vec<&Aviso> = second
            .group
            .iter()
            .filter(|a| a.kind == Kind::Suggestion)
            .collect();
        assert_eq!(second_sugs.len(), 1);
        assert!(second_sugs[0].key.starts_with("sug:agenda:"));
    }

    #[test]
    fn waiting_notice_auto_dismisses_on_reply_card_move_or_mute_and_never_triggers_auto_pause() {
        use crate::proativo::estado::{RuleKind, SuppressionRule};

        // Caso 1: dono responde no WhatsApp -> aviso fecha no próximo ciclo e não dispara pausa aos 5 dias.
        let mut rig = Rig::new(FakeClock::at(2026, 12, 1, 9, 0));
        let sent = rig.clock.now_ms();
        rig.store.upsert(
            A,
            "Ana Sintetica",
            vec![msg("a1", false, "Pode mandar o contrato?", sent)],
        );
        rig.clock.advance_min(240);
        assert_eq!(rig.tick().urgent.len(), 1);
        assert_eq!(rig.state.avisos[0].state, AState::New);

        // Dono responde depois de 5 dias (sem ter clicado no Hub antes).
        rig.clock.advance_min(5 * 24 * 60);
        rig.store.upsert(
            A,
            "",
            vec![msg(
                "a2",
                true,
                "Mandei agora por e-mail.",
                rig.clock.now_ms(),
            )],
        );
        let after_reply = rig.tick();
        assert!(after_reply.changed);
        assert_eq!(after_reply.count(), 0);
        assert!(
            !rig.state.auto_paused,
            "aviso resolvido não dispara pausa automática"
        );
        assert_eq!(rig.state.avisos[0].state, AState::Dismissed);

        // Caso 2: cartão movido para fora de Column::NeedsYou (Feito) fecha o aviso.
        let mut rig2 = Rig::new(FakeClock::at(2026, 12, 1, 9, 0));
        rig2.store.upsert(
            A,
            "Ana Sintetica",
            vec![msg(
                "a1",
                false,
                "Consegue revisar hoje?",
                rig2.clock.now_ms(),
            )],
        );
        rig2.clock.advance_min(240);
        assert_eq!(rig2.tick().urgent.len(), 1);
        resposta::put(
            &mut rig2.store,
            KIND_COLUMN,
            A,
            "feito".into(),
            rig2.clock.now_ms(),
        );
        rig2.clock.advance_min(10);
        let after_move = rig2.tick();
        assert!(after_move.changed);
        assert_eq!(rig2.state.avisos[0].state, AState::Dismissed);

        // Caso 3: regra MuteChat fecha o aviso aberto de espera.
        let mut rig3 = Rig::new(FakeClock::at(2026, 12, 1, 9, 0));
        rig3.store.upsert(
            A,
            "Ana Sintetica",
            vec![msg("a1", false, "Tudo certo por aí?", rig3.clock.now_ms())],
        );
        rig3.clock.advance_min(240);
        assert_eq!(rig3.tick().urgent.len(), 1);
        let chat_id = kanban::card_id(A);
        rig3.state.push_rule(SuppressionRule {
            id: hash_id("rl", &format!("mute-chat:{chat_id}")),
            kind: RuleKind::MuteChat,
            chat_id,
            at_ms: rig3.clock.now_ms(),
        });
        rig3.clock.advance_min(10);
        let after_mute = rig3.tick();
        assert!(after_mute.changed);
        assert_eq!(rig3.state.avisos[0].state, AState::Dismissed);
    }

    #[test]
    fn resolved_followup_and_promise_notices_do_not_trigger_auto_pause() {
        let mut rig = Rig::new(FakeClock::at(2026, 12, 1, 9, 0));
        let sent = rig.clock.now_ms();
        rig.store.upsert(
            A,
            "Ana Sintetica",
            vec![msg("o1", true, "Conseguiu revisar a proposta?", sent)],
        );
        rig.store.upsert(
            B,
            "Bruno Sintetico",
            vec![
                msg("b1", true, "te envio o contrato dia 4", sent),
                msg("b1r", false, "Combinado!", sent + 1_000),
            ],
        );
        rig.tick();
        // Dia 4: saem cobrança (3 dias) e promessa (dia 4).
        rig.clock.advance_min(3 * 24 * 60);
        let out = rig.tick();
        assert_eq!(out.group.len(), 2);

        // 5 dias depois, ambos já foram resolvidos no WhatsApp antes do tick.
        rig.clock.advance_min(5 * 24 * 60);
        let now = rig.clock.now_ms();
        rig.store
            .upsert(A, "", vec![msg("o2", false, "Revisei sim!", now)]);
        rig.store
            .upsert(B, "", vec![msg("b2", true, "Pronto, enviei!", now)]);
        let after = rig.tick();
        assert!(!rig.state.auto_paused, "avisos já resolvidos não pausam");
        assert!(after.group.iter().all(|a| a.kind != Kind::AutoPaused));
        assert!(rig
            .state
            .avisos
            .iter()
            .all(|a| a.state == AState::Dismissed));
    }

    #[test]
    fn is_waiting_other_skips_groups_trivial_closings_and_stale_threads() {
        let group = "120363000000000001@g.us";
        let clock = FakeClock::at(2026, 12, 20, 10, 0);
        let now = clock.now_ms();
        let mut s = store();

        // Grupo nunca entra.
        s.upsert(
            group,
            "Grupo Sintetico",
            vec![msg("g1", true, "Alguém viu o documento?", now - 4 * DAY_MS)],
        );
        assert!(!is_waiting_other(&s, group, now, 3));

        // Fechamentos triviais nunca entram.
        for (i, text) in ["ok", "obrigado", "👍", "[figurinha]"].iter().enumerate() {
            let jid = format!("550000000010{i}@s.whatsapp.net");
            s.upsert(
                &jid,
                "Contato",
                vec![msg("m1", true, text, now - 4 * DAY_MS)],
            );
            assert!(
                !is_waiting_other(&s, &jid, now, 3),
                "fechamento trivial não deve cobrar: {text}"
            );
        }

        // Limite superior: threshold_days + 14 dias ainda conta; 1 ms acima não conta.
        let boundary_chat = "5500000000201@s.whatsapp.net";
        let exact_max_ts = now - (3 + 14) * DAY_MS;
        s.upsert(
            boundary_chat,
            "Limite",
            vec![msg(
                "m1",
                true,
                "Conseguiu revisar o contrato?",
                exact_max_ts,
            )],
        );
        assert!(is_waiting_other(&s, boundary_chat, now, 3));
        assert!(!is_waiting_other(&s, boundary_chat, now + 1, 3));
    }

    #[test]
    fn waiting_other_count_excludes_muted_chats() {
        use crate::proativo::estado::{RuleKind, SuppressionRule};

        let clock = FakeClock::at(2026, 12, 10, 10, 0);
        let now = clock.now_ms();
        let mut s = store();
        s.upsert(
            A,
            "Ana Sintetica",
            vec![msg(
                "a1",
                true,
                "Conseguiu revisar o orçamento?",
                now - 4 * DAY_MS,
            )],
        );
        s.upsert(
            B,
            "Bruno Sintetico",
            vec![msg("b1", true, "Podemos alinhar hoje?", now - 4 * DAY_MS)],
        );
        let mut state = State::default();
        assert_eq!(waiting_other_count(&s, &state, now), 2);

        let muted_id = kanban::card_id(A);
        state.push_rule(SuppressionRule {
            id: hash_id("rl", &format!("mute-chat:{muted_id}")),
            kind: RuleKind::MuteChat,
            chat_id: muted_id,
            at_ms: now,
        });
        assert_eq!(waiting_other_count(&s, &state, now), 1);
    }

    #[test]
    fn expired_snooze_redelivers_on_next_tick_and_drops_if_resolved() {
        let mut rig = Rig::new(FakeClock::at(2026, 12, 7, 9, 0));
        let sent = rig.clock.now_ms();
        rig.store.upsert(
            A,
            "Ana Sintetica",
            vec![msg("a1", false, "Pode mandar o contrato?", sent)],
        );
        rig.store.upsert(
            B,
            "Bruno Sintetico",
            vec![msg("b1", false, "Pode mandar o orçamento?", sent)],
        );
        rig.clock.advance_min(240); // 13:00 — ambos vencem 4 h

        let mut policy = politica::PolicyState::default();
        let chat_a = kanban::card_id(A);
        let chat_b = kanban::card_id(B);
        policy.record_snooze(
            politica::AlertType::Waiting,
            Some(&chat_a),
            30 * 60_000,
            rig.clock.now_ms(),
        );
        policy.record_snooze(
            politica::AlertType::Waiting,
            Some(&chat_b),
            30 * 60_000,
            rig.clock.now_ms(),
        );

        // Durante o adiamento: nenhum sai e nenhum é gravado como `Dismissed`.
        let during = rig.tick_with_policy_state(None, &policy);
        assert_eq!(during.count(), 0);
        assert!(during.blocked.is_empty());
        assert!(rig.state.avisos.is_empty());

        // Bruno é respondido antes do vencimento do adiamento (item resolvido).
        rig.clock.advance_min(15);
        rig.store.upsert(
            B,
            "Bruno Sintetico",
            vec![msg("b2", true, "Mandei agora!", rig.clock.now_ms())],
        );

        // Adiamento expira aos 30 min: Ana volta a sair; Bruno é descartado automaticamente.
        rig.clock.advance_min(15);
        policy.prune_expired(rig.clock.now_ms());
        assert!(policy.rules.is_empty());
        let after = rig.tick_with_policy_state(None, &policy);
        assert_eq!(after.urgent.len(), 1);
        assert_eq!(after.urgent[0].chat_id, chat_a);
    }

    #[test]
    fn due_nudges_sort_by_local_utility_score_then_age_before_dosing() {
        let mut rig = Rig::new(FakeClock::at(2026, 12, 7, 9, 0));
        let t0 = rig.clock.now_ms();
        // Conversa A chegou antes (mais antiga), mas foi dispensada várias vezes.
        rig.store.upsert(
            A,
            "Ana Sintetica",
            vec![msg("a1", false, "Pode ver isso?", t0)],
        );
        // Conversa B chegou 30 min depois (mais nova), mas tem histórico de cliques.
        rig.store.upsert(
            B,
            "Bruno Sintetico",
            vec![msg("b1", false, "Preciso do contrato", t0 + 30 * 60_000)],
        );
        rig.clock.advance_min(300); // 14:00 — ambas devidas

        let chat_a = kanban::card_id(A);
        let chat_b = kanban::card_id(B);
        let mut policy = politica::PolicyState::default();
        policy.record(
            politica::AlertType::Waiting,
            Some(&chat_a),
            politica::Outcome::Dispensou,
            t0,
        );
        policy.record(
            politica::AlertType::Waiting,
            Some(&chat_b),
            politica::Outcome::Clicou,
            t0,
        );

        let out = rig.tick_with_policy_state(None, &policy);
        assert_eq!(out.urgent.len(), 2);
        assert_eq!(
            out.urgent[0].chat_id, chat_b,
            "alerta com maior utilidade local deve sair primeiro"
        );
        assert_eq!(out.urgent[1].chat_id, chat_a);

        // Em empate de utilidade, o aviso mais antigo vence de forma determinística.
        let mut rig_tie = Rig::new(FakeClock::at(2026, 12, 7, 9, 0));
        rig_tie.store.upsert(
            A,
            "Ana Sintetica",
            vec![msg("a1", false, "Mais antiga", t0)],
        );
        rig_tie.store.upsert(
            B,
            "Bruno Sintetico",
            vec![msg("b1", false, "Mais nova", t0 + 10 * 60_000)],
        );
        rig_tie.clock.advance_min(300);
        let neutral = politica::PolicyState::default();
        let tied = rig_tie.tick_with_policy_state(None, &neutral);
        assert_eq!(tied.urgent.len(), 2);
        assert_eq!(tied.urgent[0].chat_id, chat_a);
        assert_eq!(tied.urgent[1].chat_id, chat_b);
    }

    #[test]
    fn tick_housekeeping_without_store_emits_due_promises_j4_proposals_and_quota() {
        let clock = FakeClock::at(2026, 12, 11, 10, 0);
        let now = clock.now_ms();
        let mut state = State::default();
        state.promises.push(Promise {
            id: "pr-due".into(),
            channel: PromiseChannel::Whatsapp,
            chat_id: kanban::card_id(A),
            msg_id: "m1".into(),
            date: Some("2026-12-11".into()),
            why: None,
            state: PState::Open,
            at_ms: now - 3_600_000,
        });
        let mut doser = Doser::default();
        let policy = politica::PolicyState::default();
        let proposals = vec!["ev-j4-1".to_string()];
        let env = Env {
            now_ms: now,
            zone: ZONE,
            quota: Status::NoQuota,
            proposals: Some(&proposals),
            auto_paused: false,
            email_snapshot: None,
            tasks: &[],
            manual_runs: &[],
            calendar_conflicts: &[],
            slipping_tasks: &[],
        };

        let out = tick_housekeeping_with_policy_state(&mut state, &mut doser, &env, &policy);
        assert!(out.changed);
        let kinds: Vec<Kind> = out
            .urgent
            .iter()
            .chain(out.group.iter())
            .map(|a| a.kind)
            .collect();
        assert!(
            kinds.contains(&Kind::Promise),
            "promessa devida deve sair sem WhatsApp: {kinds:?}"
        );
        assert!(
            kinds.contains(&Kind::Suggestion),
            "proposta J4 da agenda deve sair sem WhatsApp: {kinds:?}"
        );
        assert!(
            kinds.contains(&Kind::Quota),
            "aviso de cota deve sair sem WhatsApp: {kinds:?}"
        );
        assert!(
            !kinds.contains(&Kind::Waiting) && !kinds.contains(&Kind::FollowUp),
            "sem Store não deve gerar avisos exclusivos de WhatsApp"
        );
        assert_eq!(state.promise_mut("pr-due").unwrap().state, PState::Reminded);
        assert!(state.quota_told);
        assert_eq!(state.suggest_ms, now);
    }

    #[test]
    fn tick_housekeeping_without_store_respects_auto_paused() {
        let clock = FakeClock::at(2026, 12, 11, 10, 0);
        let now = clock.now_ms();
        let mut state = State::default();
        let mut doser = Doser::default();
        let policy = politica::PolicyState::default();
        let proposals = vec!["ev-j4-paused".to_string()];
        let env = Env {
            now_ms: now,
            zone: ZONE,
            quota: Status::NoQuota,
            proposals: Some(&proposals),
            auto_paused: true,
            email_snapshot: None,
            tasks: &[],
            manual_runs: &[],
            calendar_conflicts: &[],
            slipping_tasks: &[],
        };

        let out = tick_housekeeping_with_policy_state(&mut state, &mut doser, &env, &policy);
        assert_eq!(out.count(), 0);
        assert!(!out.changed);
        assert!(!state.quota_told);
    }

    #[test]
    fn email_promises_and_followups_flow_through_policy_doser_reconciliation_and_prepared_actions()
    {
        use crate::mail::nativo::followup::{
            EmailFollowUp, PersonalMailSnapshot, SentEmailPreview,
        };
        use crate::mail::nativo::Provedor;
        use crate::prepared_actions::{PreparedActionKind, PreparedPayload};

        // 1) Primeiro tick (sexta 11/12 10h): e-mail enviado ontem com compromisso para hoje (11/12)
        //    e outro fio sem resposta há 4 dias. Ambos passam por politica + Doser.
        let clock = FakeClock::at(2026, 12, 11, 10, 0);
        let now = clock.now_ms();
        let store = store();
        let mut state = State::default();
        let mut doser = Doser::default();
        let mut policy = politica::PolicyState::default();

        let snap = PersonalMailSnapshot {
            followups: vec![EmailFollowUp {
                id_opaco: "em-follow00000001".into(),
                entry_id: "gm:acct1:m-f1".into(),
                conta_id: "acct1".into(),
                provedor: Provedor::Gmail,
                recipient_name: "Carla Sintética".into(),
                recipient_address: "carla@sintetico.test".into(),
                subject: "Aprovação do orçamento".into(),
                sent_ms: now - 4 * 86_400_000,
                elapsed_days: 4,
            }],
            sent: vec![SentEmailPreview {
                thread_opaque_id: "em-prom0000000001".into(),
                msg_opaque_id: "em-msg00000000001".into(),
                entry_id: "gm:acct1:m-p1".into(),
                conta_id: "acct1".into(),
                provedor: Provedor::Gmail,
                recipient_name: "Bruno Sintético".into(),
                recipient_address: "bruno@sintetico.test".into(),
                subject: "Contrato Q4".into(),
                preview: "Encaminho o contrato assinado dia 11.\n\n--\nAssinatura".into(),
                sent_ms: now - 86_400_000,
                has_attachment: false,
            }],
        };

        let env = Env {
            now_ms: now,
            zone: ZONE,
            quota: Status::Ok,
            proposals: None,
            auto_paused: false,
            email_snapshot: Some(&snap),
            tasks: &[],
            manual_runs: &[],
            calendar_conflicts: &[],
            slipping_tasks: &[],
        };
        let out = tick_with_policy_state(&store, &mut state, &mut doser, &env, &policy);
        assert!(out.changed);
        assert_eq!(state.promises.len(), 1);
        assert_eq!(state.promises[0].channel, PromiseChannel::Email);
        assert_eq!(state.promises[0].chat_id, "em-prom0000000001");
        assert_eq!(state.promises[0].msg_id, "em-msg00000000001");
        assert_eq!(state.promises[0].state, PState::Reminded);

        let delivered: Vec<Kind> = out
            .urgent
            .iter()
            .chain(out.group.iter())
            .map(|a| a.kind)
            .collect();
        assert!(delivered.contains(&Kind::Promise));
        assert!(delivered.contains(&Kind::FollowUp));

        // Ações preparadas: promessa de e-mail -> CreateTaskProposal + OpenMailDraft;
        // cobrança de e-mail -> OpenMailDraft sem enviar.
        let p_specs = promise_prepared_actions_with_subject(
            &state.promises[0],
            "Bruno Sintético",
            "Contrato Q4",
            "Encaminho o contrato assinado dia 11.",
        );
        assert_eq!(p_specs.len(), 2);
        assert_eq!(p_specs[0].kind, PreparedActionKind::CreateTaskProposal);
        assert_eq!(p_specs[1].kind, PreparedActionKind::OpenMailDraft);
        match &p_specs[1].payload {
            PreparedPayload::OpenMailDraft {
                mail_card_id,
                sender,
                subject,
                draft,
            } => {
                assert_eq!(mail_card_id, "em-prom0000000001");
                assert_eq!(sender, "Bruno Sintético");
                assert_eq!(subject, "Re: Contrato Q4");
                assert!(draft
                    .as_deref()
                    .unwrap_or("")
                    .contains("Encaminho o contrato assinado dia 11."));
            }
            other => panic!("esperava OpenMailDraft, veio {other:?}"),
        }

        let f_spec = email_followup_prepared_action(&snap.followups[0]);
        let expected_msg_ref = hash_id("em", &snap.followups[0].entry_id);
        assert_eq!(
            email_followup_notice_key(&snap.followups[0]),
            format!("cobrar:em-follow00000001:{expected_msg_ref}")
        );
        assert_eq!(
            f_spec.idempotency_key,
            format!("proativo:email-followup:em-follow00000001:{expected_msg_ref}")
        );
        assert_eq!(f_spec.kind, PreparedActionKind::OpenMailDraft);
        match &f_spec.payload {
            PreparedPayload::OpenMailDraft {
                mail_card_id,
                draft,
                ..
            } => {
                assert_eq!(mail_card_id, "em-follow00000001");
                assert!(draft.as_deref().unwrap_or("").contains("há 4 dias"));
            }
            other => panic!("esperava OpenMailDraft, veio {other:?}"),
        }

        // 2) Segundo tick via housekeeping (sem Store):
        //    - envia anexo na mesma thread da promessa -> reconcilia e fecha como Done, dispensando aviso;
        //    - fio de follow-up foi respondido (sumiu do snapshot) -> dispensa aviso de FollowUp.
        let later = now + 3_600_000;
        let snap_after = PersonalMailSnapshot {
            followups: vec![],
            sent: vec![
                snap.sent[0].clone(),
                SentEmailPreview {
                    thread_opaque_id: "em-prom0000000001".into(),
                    msg_opaque_id: "em-msg00000000002".into(),
                    entry_id: "gm:acct1:m-p2".into(),
                    conta_id: "acct1".into(),
                    provedor: Provedor::Gmail,
                    recipient_name: "Bruno Sintético".into(),
                    recipient_address: "bruno@sintetico.test".into(),
                    subject: "Re: Contrato Q4".into(),
                    preview: "Conforme combinado.".into(),
                    sent_ms: now + 1_800_000,
                    has_attachment: true,
                },
            ],
        };
        let env2 = Env {
            now_ms: later,
            zone: ZONE,
            quota: Status::Ok,
            proposals: None,
            auto_paused: false,
            email_snapshot: Some(&snap_after),
            tasks: &[],
            manual_runs: &[],
            calendar_conflicts: &[],
            slipping_tasks: &[],
        };
        let _ = tick_housekeeping_with_policy_state(&mut state, &mut doser, &env2, &policy);
        assert_eq!(state.promises[0].state, PState::Done);
        assert!(
            state.avisos.iter().all(|a| a.state == AState::Dismissed),
            "avisos de promessa concluída e follow-up respondido devem ser dispensados"
        );

        // 3) Supressão da política bloqueia novo follow-up do mesmo alvo opaco.
        policy.mute_chat("em-follow00000002", later);
        let snap_muted = PersonalMailSnapshot {
            followups: vec![EmailFollowUp {
                id_opaco: "em-follow00000002".into(),
                entry_id: "gm:acct1:m-f2".into(),
                conta_id: "acct1".into(),
                provedor: Provedor::Gmail,
                recipient_name: "Daniela Sintética".into(),
                recipient_address: "daniela@sintetico.test".into(),
                subject: "Revisão".into(),
                sent_ms: now - 5 * 86_400_000,
                elapsed_days: 5,
            }],
            sent: vec![],
        };
        let env3 = Env {
            now_ms: later + 7_200_000,
            zone: ZONE,
            quota: Status::Ok,
            proposals: None,
            auto_paused: false,
            email_snapshot: Some(&snap_muted),
            tasks: &[],
            manual_runs: &[],
            calendar_conflicts: &[],
            slipping_tasks: &[],
        };
        let out3 = tick_housekeeping_with_policy_state(&mut state, &mut doser, &env3, &policy);
        assert_eq!(out3.count(), 0);
        assert_eq!(out3.blocked.len(), 1);
    }

    #[test]
    fn housekeeping_detects_email_task_and_manual_routines_and_policy_mute_suppresses_all_four() {
        use crate::mail::nativo::followup::{PersonalMailSnapshot, SentEmailPreview};
        use crate::mail::nativo::Provedor;

        let clock = FakeClock::at(2026, 12, 21, 10, 0);
        let now = clock.now_ms();
        let week = 7 * DAY_MS;
        let this_week = sugestao::week_of(now);

        let mail_snap = PersonalMailSnapshot {
            followups: Vec::new(),
            sent: vec![
                SentEmailPreview {
                    thread_opaque_id: "em-th1".into(),
                    msg_opaque_id: "em-m1".into(),
                    entry_id: "gm:acct1:m1".into(),
                    conta_id: "acct1".into(),
                    provedor: Provedor::Gmail,
                    recipient_name: "Ana Sintética".into(),
                    recipient_address: "ana@sintetico.test".into(),
                    subject: "Resumo semanal 01/12".into(),
                    preview: "Segue resumo.".into(),
                    sent_ms: now - 3 * week,
                    has_attachment: false,
                },
                SentEmailPreview {
                    thread_opaque_id: "em-th2".into(),
                    msg_opaque_id: "em-m2".into(),
                    entry_id: "gm:acct1:m2".into(),
                    conta_id: "acct1".into(),
                    provedor: Provedor::Gmail,
                    recipient_name: "Ana Sintética".into(),
                    recipient_address: "ana@sintetico.test".into(),
                    subject: "Resumo semanal 08/12".into(),
                    preview: "Segue resumo.".into(),
                    sent_ms: now - 2 * week,
                    has_attachment: false,
                },
                SentEmailPreview {
                    thread_opaque_id: "em-th3".into(),
                    msg_opaque_id: "em-m3".into(),
                    entry_id: "gm:acct1:m3".into(),
                    conta_id: "acct1".into(),
                    provedor: Provedor::Gmail,
                    recipient_name: "Ana Sintética".into(),
                    recipient_address: "ana@sintetico.test".into(),
                    subject: "Resumo semanal 15/12".into(),
                    preview: "Segue resumo.".into(),
                    sent_ms: now - week,
                    has_attachment: false,
                },
            ],
        };
        let tasks = vec![
            TaskSample {
                task_id: "tk-1".into(),
                title: "Revisar faturas da semana 01/12".into(),
                ts: now - 3 * week,
                has_recurrence: false,
            },
            TaskSample {
                task_id: "tk-2".into(),
                title: "Revisar faturas da semana 08/12".into(),
                ts: now - 2 * week,
                has_recurrence: false,
            },
            TaskSample {
                task_id: "tk-3".into(),
                title: "Revisar faturas da semana 15/12".into(),
                ts: now - week,
                has_recurrence: false,
            },
        ];
        let manual_runs = vec![
            ManualRun {
                routine_id: "rt-1".into(),
                week: this_week - 3,
                weekday: 0,
                hour: 9,
            },
            ManualRun {
                routine_id: "rt-1".into(),
                week: this_week - 2,
                weekday: 0,
                hour: 9,
            },
            ManualRun {
                routine_id: "rt-1".into(),
                week: this_week - 1,
                weekday: 0,
                hour: 10,
            },
        ];

        let mut state = State::default();
        let mut doser = Doser::default();
        let policy = politica::PolicyState::default();
        let proposals: Vec<String> = Vec::new();
        let env = Env {
            now_ms: now,
            zone: ZONE,
            quota: Status::Ok,
            proposals: Some(&proposals),
            auto_paused: false,
            email_snapshot: Some(&mail_snap),
            tasks: &tasks,
            manual_runs: &manual_runs,
            calendar_conflicts: &[],
            slipping_tasks: &[],
        };
        let out = tick_housekeeping_with_policy_state(&mut state, &mut doser, &env, &policy);
        let keys: Vec<&str> = out.group.iter().map(|a| a.key.as_str()).collect();
        assert!(
            keys.iter().any(|k| k.starts_with("sug:rot-mail:")),
            "esperava sugestão de e-mail em housekeeping: {keys:?}"
        );
        assert!(
            keys.iter().any(|k| k.starts_with("sug:rot-task:")),
            "esperava sugestão de tarefa em housekeeping: {keys:?}"
        );
        assert!(
            keys.iter().any(|k| k.starts_with("sug:rot-manual:")),
            "esperava sugestão de rotina manual em housekeeping: {keys:?}"
        );
        let manual_aviso = out
            .group
            .iter()
            .find(|a| a.key.starts_with("sug:rot-manual:"))
            .unwrap();
        assert!(manual_aviso.ref_id.starts_with("rt-1@0:"));

        // Silenciar "rotina" na PolicyState suprime todas as quatro fontes (inclusive WhatsApp).
        let mut store = store();
        store.upsert(
            A,
            "Ana",
            vec![
                msg(
                    "w1",
                    true,
                    "Bom dia! Segue o link da reunião de 01/12: https://meet.google.com/a",
                    now - 3 * week,
                ),
                msg(
                    "w2",
                    true,
                    "Olá! Segue o link da reunião de 08/12: https://meet.google.com/b",
                    now - 2 * week,
                ),
                msg(
                    "w3",
                    true,
                    "Boa tarde! Segue o link da reunião de 15/12: https://meet.google.com/c",
                    now - week,
                ),
            ],
        );
        let mut state_muted = State::default();
        let mut doser_muted = Doser::default();
        let mut policy_muted = politica::PolicyState::default();
        policy_muted.mute_suggestion("rotina", now);
        let out_muted = tick_with_policy_state(
            &store,
            &mut state_muted,
            &mut doser_muted,
            &env,
            &policy_muted,
        );
        // A última mensagem é do dono e ficou sem resposta: a cobrança sai, e não é sugestão de rotina.
        let liberados: Vec<Kind> = out_muted
            .urgent
            .iter()
            .chain(&out_muted.group)
            .map(|a| a.kind)
            .collect();
        assert_eq!(
            liberados,
            vec![Kind::FollowUp],
            "silenciar 'rotina' deve suprimir todas as quatro fontes"
        );
        assert_eq!(
            out_muted.blocked.len(),
            4,
            "todas as quatro fontes devem ser bloqueadas pela política: {:?}",
            out_muted.blocked
        );
    }

    #[test]
    fn waiting_wa_followup_and_agenda_specs_project_expected_payloads() {
        use crate::agenda::proposta::{Proposal, ZoneView, ORIGIN_WHATSAPP};
        use crate::prepared_actions::{PreparedActionKind, PreparedPayload};

        let w = waiting_prepared_action(
            "espera:c1:m1",
            "c1",
            "Ana Sintética",
            "Pode enviar o documento?",
            "Envio ainda hoje!",
        );
        assert_eq!(w.idempotency_key, "proativo:waiting:espera:c1:m1");
        assert_eq!(w.kind, PreparedActionKind::WhatsAppApprovalDraft);
        match w.payload {
            PreparedPayload::WhatsAppApprovalDraft {
                chat_id,
                draft,
                promise_id,
                ..
            } => {
                assert_eq!(chat_id, "c1");
                assert_eq!(draft, "Envio ainda hoje!");
                assert_eq!(promise_id, None);
            }
            other => panic!("esperava WhatsAppApprovalDraft, veio {other:?}"),
        }

        let fu = whatsapp_followup_prepared_action(
            "cobrar:c2:m2",
            "c2",
            "Bruno Sintético",
            "Sem resposta há 3 dias",
            "Olá! Passando para saber se conseguiu ver.",
        );
        assert_eq!(fu.idempotency_key, "proativo:wa-followup:cobrar:c2:m2");
        assert_eq!(fu.kind, PreparedActionKind::FollowUpDraft);
        match fu.payload {
            PreparedPayload::FollowUpDraft {
                chat_id,
                mail_card_id,
                ..
            } => {
                assert_eq!(chat_id.as_deref(), Some("c2"));
                assert_eq!(mail_card_id, None);
            }
            other => panic!("esperava FollowUpDraft, veio {other:?}"),
        }

        let clear_prop = Proposal {
            id: "ev-aabbccdd11223344".into(),
            token: "tok-clear".into(),
            origin: ORIGIN_WHATSAPP,
            from: "Carla Sintética".into(),
            excerpt: "Reunião terça 15h".into(),
            title: "Reunião terça".into(),
            date: Some("2026-12-08".into()),
            time: Some("15:00".into()),
            date_note: None,
            time_note: None,
            duration_min: 60,
            zone: Some(ZoneView {
                name: "America/Sao_Paulo".into(),
                label: "Brasília".into(),
            }),
            start_ms: Some(1_796_752_800_000),
            complete: true,
            ts: 1_796_493_600_000,
        };
        let clear_spec = agenda_proposal_prepared_action(&clear_prop);
        assert_eq!(clear_spec.kind, PreparedActionKind::AgendaProposal);
        assert_eq!(clear_spec.action_label, "Criar na Agenda");
        assert_eq!(
            clear_spec.idempotency_key,
            "proativo:agenda:ev-aabbccdd11223344"
        );

        let ambig_prop = Proposal {
            date: None,
            date_note: Some("semana"),
            complete: false,
            ..clear_prop
        };
        let ambig_spec = agenda_proposal_prepared_action(&ambig_prop);
        assert_eq!(ambig_spec.action_label, "Revisar na Agenda");
    }

    #[test]
    fn scan_single_promise_detects_late_transcribed_outgoing_audio_without_duplicates() {
        let now = FakeClock::at(2026, 12, 10, 11, 0).now_ms();
        let msg_ts = now - 30 * 60_000; // 30 min atrás: fora de SCAN_OVERLAP_MS (10 min), dentro de PROMISE_WINDOW_MS (14 d)
        let mut store = store();
        store.upsert(
            A,
            "Ana",
            vec![
                msg("v1", true, "[áudio] te mando o documento amanhã", msg_ts),
                msg("v2", false, "[áudio] te mando o documento amanhã", msg_ts),
                msg(
                    "v3",
                    true,
                    "[áudio] te mando o documento amanhã",
                    now - PROMISE_WINDOW_MS - 60_000,
                ),
            ],
        );

        let mut state = State {
            scan_ms: now - 60_000,
            ..State::default()
        };

        assert!(scan_single_promise(&store, &mut state, A, "v1", now, ZONE));
        assert_eq!(state.promises.len(), 1);
        assert_eq!(state.promises[0].msg_id, "v1");
        assert_eq!(state.promises[0].date.as_deref(), Some("2026-12-11"));

        // Repetir a varredura pontual não duplica a promessa.
        assert!(!scan_single_promise(&store, &mut state, A, "v1", now, ZONE));
        assert_eq!(state.promises.len(), 1);

        // Mensagem recebida (`from_me = false`) e mensagem fora de `PROMISE_WINDOW_MS` são ignoradas.
        assert!(!scan_single_promise(&store, &mut state, A, "v2", now, ZONE));
        assert!(!scan_single_promise(&store, &mut state, A, "v3", now, ZONE));
        assert_eq!(state.promises.len(), 1);
    }

    #[test]
    fn suggestions_reconciles_removed_agenda_notices_and_preserves_active_and_other_suggestions() {
        use crate::proativo::estado::{RuleKind, SuppressionRule};

        let mut rig = Rig::new(FakeClock::at(2026, 12, 10, 10, 0));
        let now = rig.clock.now_ms();
        rig.state.scan_ms = now;
        rig.state.suggest_ms = now;
        rig.state.push_aviso(Aviso {
            key: "sug:agenda:ev-keep".into(),
            kind: Kind::Suggestion,
            chat_id: String::new(),
            ref_id: "ev-keep".into(),
            at_ms: now - HOUR_MS,
            state: AState::New,
        });
        rig.state.push_aviso(Aviso {
            key: "sug:agenda:ev-gone".into(),
            kind: Kind::Suggestion,
            chat_id: String::new(),
            ref_id: "ev-gone".into(),
            at_ms: now - HOUR_MS,
            state: AState::New,
        });
        rig.state.push_aviso(Aviso {
            key: "sug:rotina:r-keep".into(),
            kind: Kind::Suggestion,
            chat_id: String::new(),
            ref_id: "r-keep".into(),
            at_ms: now - HOUR_MS,
            state: AState::New,
        });

        // Ciclo sem lista de propostas (`None`) nunca descarta avisos `sug:agenda:*` ativos.
        let skipped = rig.tick_with(None);
        assert!(!skipped.changed);
        assert_eq!(
            rig.state
                .avisos
                .iter()
                .find(|a| a.key == "sug:agenda:ev-gone")
                .unwrap()
                .state,
            AState::New
        );

        // Quando a varredura de propostas roda, propostas ausentes viram `Dismissed`,
        // enquanto propostas ativas e sugestões de rotina continuam `New`.
        let active = vec!["ev-keep".to_string()];
        let reconciled = rig.tick_with(Some(&active));
        assert!(reconciled.changed);
        assert_eq!(
            rig.state
                .avisos
                .iter()
                .find(|a| a.key == "sug:agenda:ev-keep")
                .unwrap()
                .state,
            AState::New
        );
        assert_eq!(
            rig.state
                .avisos
                .iter()
                .find(|a| a.key == "sug:agenda:ev-gone")
                .unwrap()
                .state,
            AState::Dismissed
        );
        assert_eq!(
            rig.state
                .avisos
                .iter()
                .find(|a| a.key == "sug:rotina:r-keep")
                .unwrap()
                .state,
            AState::New
        );

        // Mesmo com sugestões de agenda silenciadas, avisos obsoletos ainda são reconciliados
        // e nenhuma nova sugestão de agenda é criada.
        rig.state.push_rule(SuppressionRule {
            id: "r-mute-agenda".into(),
            kind: RuleKind::MuteSuggestionAgenda,
            chat_id: String::new(),
            at_ms: now,
        });
        let next = vec!["ev-new".to_string()];
        let muted_out = rig.tick_with(Some(&next));
        assert!(muted_out.changed);
        assert_eq!(
            rig.state
                .avisos
                .iter()
                .find(|a| a.key == "sug:agenda:ev-keep")
                .unwrap()
                .state,
            AState::Dismissed
        );
        assert!(!rig.state.has_key("sug:agenda:ev-new"));
    }

    #[test]
    fn tick_core_emits_deterministic_calendar_conflict_and_slipping_task_signals_with_dedup_and_mute(
    ) {
        use crate::proativo::estado::{RuleKind, SuppressionRule};

        let clock = FakeClock::at(2026, 12, 10, 9, 0);
        let now = clock.now_ms();
        let mut state = State::default();
        let mut doser = Doser::default();
        let policy = politica::PolicyState::default();

        let conflicts = vec![
            CalendarConflictSignal {
                id: "cf-1030".into(),
                start_ms: now + 90 * 60_000,
                end_ms: now + 120 * 60_000,
            },
            // Conflito já encerrado é ignorado.
            CalendarConflictSignal {
                id: "cf-past".into(),
                start_ms: now - 120 * 60_000,
                end_ms: now - 60 * 60_000,
            },
        ];
        let slipping = vec![
            SlippingTaskSignal {
                task_id: "t-slip".into(),
                rollover_count: 3,
                due_date: Some("2026-12-10".into()),
            },
            // Abaixo do limiar de 3 adiamentos é ignorada.
            SlippingTaskSignal {
                task_id: "t-ok".into(),
                rollover_count: 2,
                due_date: Some("2026-12-10".into()),
            },
        ];
        let env = Env {
            now_ms: now,
            zone: ZONE,
            quota: Status::Ok,
            proposals: None,
            auto_paused: false,
            email_snapshot: None,
            tasks: &[],
            manual_runs: &[],
            calendar_conflicts: &conflicts,
            slipping_tasks: &slipping,
        };
        let out = tick_housekeeping_with_policy_state(&mut state, &mut doser, &env, &policy);
        assert!(out.urgent.is_empty(), "sinais cruzados nunca são urgentes");
        assert_eq!(out.group.len(), 2);
        assert!(out.group.iter().any(|a| a.key.starts_with("sug:conflito:")));
        assert!(out
            .group
            .iter()
            .any(|a| a.key.starts_with("sug:derrapando:")));

        // Segundo ciclo com os mesmos sinais é deduplicado.
        let out2 = tick_housekeeping_with_policy_state(&mut state, &mut doser, &env, &policy);
        assert_eq!(out2.count(), 0);

        // Silenciar agenda/rotina bloqueia novos sinais de conflito/tarefa derrapando.
        state.push_rule(SuppressionRule {
            id: "r-mute-ag".into(),
            kind: RuleKind::MuteSuggestionAgenda,
            chat_id: String::new(),
            at_ms: now,
        });
        state.push_rule(SuppressionRule {
            id: "r-mute-rot".into(),
            kind: RuleKind::MuteSuggestionRotina,
            chat_id: String::new(),
            at_ms: now,
        });
        let more_conflicts = vec![CalendarConflictSignal {
            id: "cf-1400".into(),
            start_ms: now + 300 * 60_000,
            end_ms: now + 330 * 60_000,
        }];
        let more_slipping = vec![SlippingTaskSignal {
            task_id: "t-slip-2".into(),
            rollover_count: 4,
            due_date: None,
        }];
        let env_muted = Env {
            now_ms: now + 3 * HOUR_MS,
            zone: ZONE,
            quota: Status::Ok,
            proposals: None,
            auto_paused: false,
            email_snapshot: None,
            tasks: &[],
            manual_runs: &[],
            calendar_conflicts: &more_conflicts,
            slipping_tasks: &more_slipping,
        };
        let out3 = tick_housekeeping_with_policy_state(&mut state, &mut doser, &env_muted, &policy);
        assert_eq!(out3.count(), 0);
    }
}
