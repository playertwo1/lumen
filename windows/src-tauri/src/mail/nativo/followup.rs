// E-mails pessoais aguardando resposta (L-DU10, D28): varre mensagens enviadas recentes nas
// contas pessoais conectadas (Gmail e Outlook.com via `/consumers/`) e compara com respostas
// posteriores na mesma conversa. Só leitura; nunca envia e nunca persiste corpo ou endereço
// pessoal em disco ou log.
//
// Roda sob demanda (resumo do dia ou atualização do Meu dia) com cache curto em memória (60 s)
// para evitar chamadas duplicadas, mantendo 0% de CPU ociosa.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, LazyLock, Mutex};

use serde_json::Value;
use tokio::sync::Semaphore;

use super::{
    chamar, contas, gmail, graph, id_composto, iso_para_ms, rascunho, url_rascunho_segura, Conta,
    Provedor, STORE,
};
use crate::mail::cartoes;
use crate::mail::classify;
use crate::mail::followup::{
    elapsed_followup_days, is_in_followup_window, FOLLOWUP_MAX_WINDOW_DAYS,
};
use crate::mail::mailcraft::{DraftRequest, DraftResult};
use crate::mail::triage::{self, Action, Facts, Settings};
use crate::sealed_store::hash_id;
use crate::tasks::model::now_utc_ms;
use crate::whatsapp::kanban::Column;

const DAY_MS: i64 = 24 * 3_600_000;
/// Janela de promessas em e-mails enviados (alinhada a `PROMISE_WINDOW_MS` no motor pró-ativo).
const SENT_PREVIEW_WINDOW_MS: i64 = 14 * DAY_MS;
/// Tamanho máximo em memória da prévia curta de um e-mail enviado.
const MAX_PREVIEW_CHARS: usize = 500;
/// Cache curto em memória para evitar chamadas repetidas no mesmo tick do resumo/pauta.
const CACHE_TTL_MS: i64 = 60_000;
const MAX_ENVIADAS_POR_CONTA: usize = 50;
const MAX_THREADS_GMAIL: usize = 30;
const THREADS_CONCORRENCIA: usize = 6;

const AUTOMATED_LOCAL_PARTS: &[&str] = &[
    "noreply",
    "no-reply",
    "no_reply",
    "donotreply",
    "do-not-reply",
    "do_not_reply",
    "mailer-daemon",
    "postmaster",
    "newsletter",
    "newsletters",
    "notifications",
    "notification",
    "bounce",
    "bounces",
    "automated",
    "auto-reply",
    "autoreply",
    "nao-responda",
    "naoresponda",
];

/// Um e-mail pessoal enviado pelo dono sem resposta dentro da janela de cobrança.
/// Fica só em memória; na `Pauta` e no disco entram apenas `id_opaco` (hash).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EmailFollowUp {
    /// Id opaco (`em-<16 hex>`): hash da conta e da conversa, nunca endereço nem id cru.
    pub id_opaco: String,
    /// Id composto da última mensagem enviada (`gm:<conta>:<id>` ou `ms:<conta>:<id>`), só em memória.
    pub entry_id: String,
    pub conta_id: String,
    pub provedor: Provedor,
    /// Nome de exibição do destinatário (ou parte local se não houver nome).
    pub recipient_name: String,
    /// Endereço do destinatário só em memória, para montar o rascunho de resposta.
    pub recipient_address: String,
    pub subject: String,
    pub sent_ms: i64,
    pub elapsed_days: i64,
}

/// Um e-mail pessoal enviado pelo dono nos últimos 14 dias (prévia curta só em memória, nunca
/// persistida em disco ou log) para detecção e reconciliação de promessas no motor pró-ativo.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SentEmailPreview {
    /// Id opaco da conversa (`em-<16 hex>`).
    pub thread_opaque_id: String,
    /// Id opaco da mensagem (`em-<16 hex>`).
    pub msg_opaque_id: String,
    /// Id composto da mensagem (`gm:<conta>:<id>` ou `ms:<conta>:<id>`), só em memória.
    pub entry_id: String,
    pub conta_id: String,
    pub provedor: Provedor,
    /// Nome de exibição do destinatário (ou parte local se não houver nome).
    pub recipient_name: String,
    /// Endereço do destinatário só em memória, para montar rascunho de resposta.
    pub recipient_address: String,
    pub subject: String,
    /// Prévia curta em texto puro (`snippet` do Gmail ou `bodyPreview` da Graph), só em memória.
    pub preview: String,
    pub sent_ms: i64,
    pub has_attachment: bool,
}

/// Snapshot em memória de e-mails pessoais (aguardando resposta + prévias curtas de enviados).
/// Nunca é gravado em disco nem enviado a logs.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct PersonalMailSnapshot {
    pub followups: Vec<EmailFollowUp>,
    pub sent: Vec<SentEmailPreview>,
}

/// Resumo mínimo de uma mensagem de conversa, com prévia curta só em memória, para a lógica pura.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ThreadMsg {
    pub id: String,
    pub from_me: bool,
    pub from_addr: String,
    pub to_name: String,
    pub to_addr: String,
    pub subject: String,
    pub preview: String,
    pub has_attachment: bool,
    pub ts_ms: i64,
    pub is_draft: bool,
    pub is_trash_or_spam: bool,
    pub is_promotional: bool,
    pub in_inbox: bool,
    pub has_list_unsubscribe: bool,
    pub auto_submitted: bool,
}

/// Filtros externos (conversas silenciadas, colunas Feito / Não vou fazer e regras do e-mail).
#[derive(Clone, Debug, Default)]
pub struct FollowUpFilters {
    pub muted_ids: HashSet<String>,
    pub done_or_wont_do_ids: HashSet<String>,
    pub mail_settings: Settings,
}

struct CacheEntry {
    at_ms: i64,
    threshold_days: i64,
    snapshot: Option<PersonalMailSnapshot>,
}

static CACHE: LazyLock<Mutex<Option<CacheEntry>>> = LazyLock::new(|| Mutex::new(None));

/// Id opaco estável de uma conversa de e-mail (`em-<16 hex>`).
pub fn thread_opaque_id(conta_id: &str, thread_id: &str) -> String {
    hash_id("em", &format!("{conta_id}/{thread_id}"))
}

/// Id opaco estável de uma mensagem de e-mail (`em-<16 hex>`).
pub fn msg_opaque_id(conta_id: &str, msg_id: &str) -> String {
    hash_id("em", &format!("{conta_id}/msg/{msg_id}"))
}

fn truncate_preview(raw: &str) -> String {
    raw.trim().chars().take(MAX_PREVIEW_CHARS).collect()
}

/// Id opaco estável de um contato de e-mail para silenciamento.
pub fn contact_opaque_id(address: &str) -> String {
    hash_id("ec", &address.trim().to_ascii_lowercase())
}

fn card_id_for_entry(entry_id: &str) -> String {
    let seed = format!("{STORE}/{entry_id}");
    let digest = ring::digest::digest(&ring::digest::SHA256, seed.as_bytes());
    let hex: String = digest.as_ref()[..8]
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    format!("{}{hex}", cartoes::ID_PREFIX)
}

fn same_address(a: &str, b: &str) -> bool {
    let a = a.trim();
    let b = b.trim();
    !a.is_empty() && a.eq_ignore_ascii_case(b)
}

/// Nome seguro para mostrar na tela/resumo: usa o nome de exibição ou, se vazio, a parte antes do `@`
/// para não expor o endereço completo.
pub fn display_recipient(name: &str, address: &str) -> String {
    let clean_name = name.split_whitespace().collect::<Vec<_>>().join(" ");
    if !clean_name.is_empty() && !clean_name.contains('@') {
        return clean_name;
    }
    let addr = address.trim();
    if let Some((local, _)) = addr.split_once('@') {
        let local = local.trim();
        if !local.is_empty() {
            return local.to_string();
        }
    }
    "E-mail".to_string()
}

pub fn is_automated_address(address: &str) -> bool {
    let lower = address.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return true;
    }
    let local = lower.split('@').next().unwrap_or("");
    AUTOMATED_LOCAL_PARTS
        .iter()
        .any(|p| local == *p || local.starts_with(&format!("{p}+")) || local.contains(p))
}

fn is_excluded_by_triage(
    account_email: &str,
    recipient_name: &str,
    recipient_address: &str,
    subject: &str,
    settings: &Settings,
) -> bool {
    let facts = Facts {
        account: account_email.to_string(),
        sender_name: recipient_name.to_string(),
        address: recipient_address.to_string(),
        subject: subject.to_string(),
        text: None,
    };
    if let Some(decision) = triage::decide(&facts, settings) {
        if matches!(decision.action, Action::Junk) {
            return true;
        }
    }
    let (cat, _, _) = classify::guess(&facts);
    matches!(cat.as_str(), "spam" | "promocao" | "notificacao")
}

/// Avalia uma conversa (lista de mensagens em qualquer ordem) e devolve um `EmailFollowUp` se a
/// última mensagem não-rascunho foi enviada pelo dono dentro da janela de cobrança e não há
/// resposta posterior nem exclusão (arquivada, spam, newsletter, silenciada, Feito/Não vou fazer).
#[allow(clippy::too_many_arguments)]
pub fn detect_unanswered_thread(
    provedor: Provedor,
    conta_id: &str,
    account_email: &str,
    thread_id: &str,
    msgs: &[ThreadMsg],
    archived: bool,
    now_ms: i64,
    threshold_days: i64,
    filters: &FollowUpFilters,
) -> Option<EmailFollowUp> {
    if archived || thread_id.trim().is_empty() || msgs.is_empty() {
        return None;
    }

    let non_drafts: Vec<&ThreadMsg> = msgs.iter().filter(|m| !m.is_draft).collect();
    if non_drafts.is_empty() {
        return None;
    }

    // Se qualquer mensagem da conversa está em Spam/Lixeira ou é promoção/automática/newsletter, pula.
    if non_drafts.iter().any(|m| {
        m.is_trash_or_spam || m.is_promotional || m.has_list_unsubscribe || m.auto_submitted
    }) {
        return None;
    }

    // Conversa que teve mensagem recebida e foi arquivada no Gmail (sem INBOX em nenhuma mensagem).
    let had_incoming = non_drafts.iter().any(|m| !m.from_me);
    if provedor == Provedor::Gmail && had_incoming && !non_drafts.iter().any(|m| m.in_inbox) {
        return None;
    }

    // Última mensagem enviada pelo dono na conversa.
    let last_sent = non_drafts
        .iter()
        .filter(|m| m.from_me)
        .max_by_key(|m| m.ts_ms)?;

    // Se houve qualquer resposta recebida depois da última enviada, já foi respondida.
    let has_later_reply = non_drafts
        .iter()
        .any(|m| !m.from_me && m.ts_ms > last_sent.ts_ms);
    if has_later_reply {
        return None;
    }

    // Mesma janela de cobrança do WhatsApp (`threshold_days` até `threshold_days + 14`).
    if !is_in_followup_window(last_sent.ts_ms, now_ms, threshold_days) {
        return None;
    }

    // Ignora e-mail para si mesmo ou para endereço automático/no-reply.
    if same_address(&last_sent.to_addr, account_email) || is_automated_address(&last_sent.to_addr) {
        return None;
    }

    let id_opaco = thread_opaque_id(conta_id, thread_id);
    let contact_id = contact_opaque_id(&last_sent.to_addr);
    let entry_id = id_composto(provedor, conta_id, &last_sent.id);
    let mail_card_id = card_id_for_entry(&entry_id);

    if filters.muted_ids.contains(&id_opaco)
        || filters.muted_ids.contains(&contact_id)
        || filters.done_or_wont_do_ids.contains(&id_opaco)
        || filters.done_or_wont_do_ids.contains(&mail_card_id)
    {
        return None;
    }

    // Verifica se qualquer mensagem da conversa foi movida para Feito / Não vou fazer no quadro.
    for m in &non_drafts {
        let cid = card_id_for_entry(&id_composto(provedor, conta_id, &m.id));
        if filters.done_or_wont_do_ids.contains(&cid) {
            return None;
        }
    }

    if is_excluded_by_triage(
        account_email,
        &last_sent.to_name,
        &last_sent.to_addr,
        &last_sent.subject,
        &filters.mail_settings,
    ) {
        return None;
    }

    let recipient_name = display_recipient(&last_sent.to_name, &last_sent.to_addr);
    Some(EmailFollowUp {
        id_opaco,
        entry_id,
        conta_id: conta_id.to_string(),
        provedor,
        recipient_name,
        recipient_address: last_sent.to_addr.trim().to_string(),
        subject: last_sent.subject.trim().to_string(),
        sent_ms: last_sent.ts_ms,
        elapsed_days: elapsed_followup_days(last_sent.ts_ms, now_ms),
    })
}

/// Extrai prévias curtas de mensagens enviadas pelo dono nos últimos 14 dias em uma conversa,
/// aplicando filtros de spam/promoção/automação/silêncio. Mantido só em memória.
#[allow(clippy::too_many_arguments)]
pub fn extract_sent_previews(
    provedor: Provedor,
    conta_id: &str,
    account_email: &str,
    thread_id: &str,
    msgs: &[ThreadMsg],
    now_ms: i64,
    filters: &FollowUpFilters,
) -> Vec<SentEmailPreview> {
    if thread_id.trim().is_empty() || msgs.is_empty() {
        return Vec::new();
    }
    let thread_id_opaco = thread_opaque_id(conta_id, thread_id);
    if filters.muted_ids.contains(&thread_id_opaco) {
        return Vec::new();
    }
    let mut out = Vec::new();
    for m in msgs {
        if !m.from_me
            || m.is_draft
            || m.is_trash_or_spam
            || m.is_promotional
            || m.has_list_unsubscribe
            || m.auto_submitted
        {
            continue;
        }
        if m.ts_ms <= 0
            || m.ts_ms > now_ms
            || now_ms.saturating_sub(m.ts_ms) > SENT_PREVIEW_WINDOW_MS
        {
            continue;
        }
        if same_address(&m.to_addr, account_email) || is_automated_address(&m.to_addr) {
            continue;
        }
        let contact_id = contact_opaque_id(&m.to_addr);
        if filters.muted_ids.contains(&contact_id) {
            continue;
        }
        if is_excluded_by_triage(
            account_email,
            &m.to_name,
            &m.to_addr,
            &m.subject,
            &filters.mail_settings,
        ) {
            continue;
        }
        out.push(SentEmailPreview {
            thread_opaque_id: thread_id_opaco.clone(),
            msg_opaque_id: msg_opaque_id(conta_id, &m.id),
            entry_id: id_composto(provedor, conta_id, &m.id),
            conta_id: conta_id.to_string(),
            provedor,
            recipient_name: display_recipient(&m.to_name, &m.to_addr),
            recipient_address: m.to_addr.trim().to_string(),
            subject: m.subject.trim().to_string(),
            preview: truncate_preview(&m.preview),
            sent_ms: m.ts_ms,
            has_attachment: m.has_attachment,
        });
    }
    out.sort_by_key(|m| m.sent_ms);
    out
}

/// Extrai o primeiro destinatário diferente da própria conta de um cabeçalho `To` RFC 822.
fn first_recipient_from_header(raw_to: &str, account_email: &str) -> (String, String) {
    for part in raw_to.split(',') {
        let (name, addr) = gmail::remetente(part);
        if !addr.is_empty() && !same_address(&addr, account_email) {
            return (name, addr);
        }
    }
    gmail::remetente(raw_to)
}

/// Converte o JSON de `/users/me/threads/{id}` do Gmail em `Vec<ThreadMsg>`.
pub fn parse_gmail_thread(v: &Value, account_email: &str) -> Vec<ThreadMsg> {
    let Some(arr) = v.get("messages").and_then(Value::as_array) else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|m| {
            let id = m.get("id").and_then(Value::as_str)?.to_string();
            let labels: Vec<&str> = m
                .get("labelIds")
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(Value::as_str).collect())
                .unwrap_or_default();
            let ts_ms = m
                .get("internalDate")
                .and_then(Value::as_str)
                .and_then(|s| s.parse::<i64>().ok())
                .unwrap_or(0);
            let from_raw = gmail::decodificar_cabecalho(gmail::cabecalho(m, "From").unwrap_or(""));
            let (_, from_addr) = gmail::remetente(&from_raw);
            let to_raw = gmail::decodificar_cabecalho(gmail::cabecalho(m, "To").unwrap_or(""));
            let (to_name, to_addr) = first_recipient_from_header(&to_raw, account_email);
            let subject =
                gmail::decodificar_cabecalho(gmail::cabecalho(m, "Subject").unwrap_or(""));
            let preview = truncate_preview(&gmail::decodificar_snippet(
                m.get("snippet").and_then(Value::as_str).unwrap_or(""),
            ));
            let payload_mime = m
                .pointer("/payload/mimeType")
                .and_then(Value::as_str)
                .unwrap_or("");
            let content_type = gmail::cabecalho(m, "Content-Type").unwrap_or("");
            let has_attachment = payload_mime.eq_ignore_ascii_case("multipart/mixed")
                || content_type
                    .to_ascii_lowercase()
                    .contains("multipart/mixed");
            let from_me = labels.contains(&"SENT") || same_address(&from_addr, account_email);
            let auto_submitted = gmail::cabecalho(m, "Auto-Submitted")
                .map(str::trim)
                .is_some_and(|v| !v.is_empty() && !v.eq_ignore_ascii_case("no"));
            Some(ThreadMsg {
                id,
                from_me,
                from_addr,
                to_name,
                to_addr,
                subject,
                preview,
                has_attachment,
                ts_ms,
                is_draft: labels.contains(&"DRAFT"),
                is_trash_or_spam: labels.contains(&"TRASH") || labels.contains(&"SPAM"),
                is_promotional: labels.contains(&"CATEGORY_PROMOTIONS")
                    || labels.contains(&"CATEGORY_UPDATES")
                    || labels.contains(&"CATEGORY_FORUMS"),
                in_inbox: labels.contains(&"INBOX"),
                has_list_unsubscribe: crate::mail::unsubscribe::has_list_unsubscribe(
                    gmail::cabecalho(m, "List-Unsubscribe"),
                ),
                auto_submitted,
            })
        })
        .collect()
}

/// Converte respostas da Microsoft Graph (`sentitems`, `inbox`, `archive`) em itens aguardando resposta.
#[allow(clippy::too_many_arguments, dead_code)]
pub fn detect_outlook_threads(
    conta_id: &str,
    account_email: &str,
    sent_json: &Value,
    inbox_json: &Value,
    archive_json: &Value,
    now_ms: i64,
    threshold_days: i64,
    filters: &FollowUpFilters,
) -> Vec<EmailFollowUp> {
    collect_outlook_snapshot(
        conta_id,
        account_email,
        sent_json,
        inbox_json,
        archive_json,
        now_ms,
        threshold_days,
        filters,
    )
    .followups
}

/// Converte respostas da Microsoft Graph (`sentitems`, `inbox`, `archive`) em `PersonalMailSnapshot`
/// (aguardando resposta + prévias curtas das mensagens enviadas nos últimos 14 dias).
#[allow(clippy::too_many_arguments)]
pub fn collect_outlook_snapshot(
    conta_id: &str,
    account_email: &str,
    sent_json: &Value,
    inbox_json: &Value,
    archive_json: &Value,
    now_ms: i64,
    threshold_days: i64,
    filters: &FollowUpFilters,
) -> PersonalMailSnapshot {
    let archived_convs: HashSet<String> = archive_json
        .get("value")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|m| m.get("conversationId").and_then(Value::as_str))
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();

    let mut by_conv: HashMap<String, Vec<ThreadMsg>> = HashMap::new();

    if let Some(arr) = sent_json.get("value").and_then(Value::as_array) {
        for m in arr {
            let Some(id) = m
                .get("id")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
            else {
                continue;
            };
            let Some(conv_id) = m
                .get("conversationId")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
            else {
                continue;
            };
            let ts_ms = m
                .get("sentDateTime")
                .or_else(|| m.get("receivedDateTime"))
                .and_then(Value::as_str)
                .and_then(iso_para_ms)
                .unwrap_or(0);
            let (to_name, to_addr) = m
                .get("toRecipients")
                .and_then(Value::as_array)
                .and_then(|recips| {
                    recips
                        .iter()
                        .filter_map(|r| {
                            let ea = r.get("emailAddress")?;
                            let addr = ea.get("address").and_then(Value::as_str).unwrap_or("");
                            let name = ea.get("name").and_then(Value::as_str).unwrap_or("");
                            (!addr.is_empty() && !same_address(addr, account_email))
                                .then(|| (name.to_string(), addr.to_string()))
                        })
                        .next()
                })
                .unwrap_or_default();
            let from_addr = m
                .pointer("/from/emailAddress/address")
                .and_then(Value::as_str)
                .unwrap_or(account_email)
                .to_string();
            let preview =
                truncate_preview(m.get("bodyPreview").and_then(Value::as_str).unwrap_or(""));
            let has_attachment = m
                .get("hasAttachments")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            by_conv
                .entry(conv_id.to_string())
                .or_default()
                .push(ThreadMsg {
                    id: id.to_string(),
                    from_me: true,
                    from_addr,
                    to_name,
                    to_addr,
                    subject: m
                        .get("subject")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string(),
                    preview,
                    has_attachment,
                    ts_ms,
                    is_draft: m.get("isDraft").and_then(Value::as_bool).unwrap_or(false),
                    is_trash_or_spam: false,
                    is_promotional: false,
                    in_inbox: false,
                    has_list_unsubscribe: crate::mail::unsubscribe::has_list_unsubscribe(
                        graph::cabecalho(m, "List-Unsubscribe"),
                    ),
                    auto_submitted: false,
                });
        }
    }

    if let Some(arr) = inbox_json.get("value").and_then(Value::as_array) {
        for m in arr {
            let Some(conv_id) = m
                .get("conversationId")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
            else {
                continue;
            };
            if !by_conv.contains_key(conv_id) {
                continue;
            }
            let Some(id) = m
                .get("id")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
            else {
                continue;
            };
            let ts_ms = m
                .get("receivedDateTime")
                .and_then(Value::as_str)
                .and_then(iso_para_ms)
                .unwrap_or(0);
            let from_addr = m
                .pointer("/from/emailAddress/address")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let from_me = same_address(&from_addr, account_email);
            by_conv
                .entry(conv_id.to_string())
                .or_default()
                .push(ThreadMsg {
                    id: id.to_string(),
                    from_me,
                    from_addr,
                    to_name: String::new(),
                    to_addr: String::new(),
                    subject: String::new(),
                    preview: String::new(),
                    has_attachment: false,
                    ts_ms,
                    is_draft: m.get("isDraft").and_then(Value::as_bool).unwrap_or(false),
                    is_trash_or_spam: false,
                    is_promotional: false,
                    in_inbox: true,
                    has_list_unsubscribe: crate::mail::unsubscribe::has_list_unsubscribe(
                        graph::cabecalho(m, "List-Unsubscribe"),
                    ),
                    auto_submitted: false,
                });
        }
    }

    let mut followups = Vec::new();
    let mut sent = Vec::new();
    for (conv_id, msgs) in by_conv {
        if let Some(item) = detect_unanswered_thread(
            Provedor::Outlook,
            conta_id,
            account_email,
            &conv_id,
            &msgs,
            archived_convs.contains(&conv_id),
            now_ms,
            threshold_days,
            filters,
        ) {
            followups.push(item);
        }
        sent.extend(extract_sent_previews(
            Provedor::Outlook,
            conta_id,
            account_email,
            &conv_id,
            &msgs,
            now_ms,
            filters,
        ));
    }
    followups.sort_by_key(|i| i.sent_ms);
    sent.sort_by_key(|m| m.sent_ms);
    PersonalMailSnapshot { followups, sent }
}

fn current_filters() -> FollowUpFilters {
    let mut done_or_wont_do_ids = HashSet::new();
    let mail_settings = {
        let r = crate::mail::rt();
        for (id, (slug, _)) in &r.store.kanban.columns {
            if matches!(Column::from_slug(slug), Some(Column::Done | Column::WontDo)) {
                done_or_wont_do_ids.insert(id.clone());
            }
        }
        r.store.settings.clone()
    };
    FollowUpFilters {
        muted_ids: HashSet::new(),
        done_or_wont_do_ids,
        mail_settings,
    }
}

fn filter_muted_runtime_snapshot(snapshot: PersonalMailSnapshot) -> PersonalMailSnapshot {
    let followups = snapshot
        .followups
        .into_iter()
        .filter(|it| {
            !crate::mail::followup::is_muted_id(&it.id_opaco)
                && !crate::mail::followup::is_muted_id(&contact_opaque_id(&it.recipient_address))
        })
        .collect();
    let sent = snapshot
        .sent
        .into_iter()
        .filter(|it| {
            !crate::mail::followup::is_muted_id(&it.thread_opaque_id)
                && !crate::mail::followup::is_muted_id(&contact_opaque_id(&it.recipient_address))
        })
        .collect();
    PersonalMailSnapshot { followups, sent }
}

async fn scan_gmail_account(
    c: &Conta,
    now_ms: i64,
    threshold_days: i64,
    filters: &FollowUpFilters,
) -> Result<PersonalMailSnapshot, String> {
    let window_days =
        crate::mail::followup::clamp_followup_days(threshold_days) + FOLLOWUP_MAX_WINDOW_DAYS + 1;
    let since_sec = (now_ms - window_days * DAY_MS).max(0) / 1000;
    let listed = chamar(
        c,
        &gmail::listar_enviadas_ids(MAX_ENVIADAS_POR_CONTA, since_sec),
    )
    .await?;
    let threads: Vec<String> = gmail::thread_ids(&listed)
        .into_iter()
        .take(MAX_THREADS_GMAIL)
        .collect();
    if threads.is_empty() {
        return Ok(PersonalMailSnapshot::default());
    }
    let sem = Arc::new(Semaphore::new(THREADS_CONCORRENCIA));
    let mut tasks = tokio::task::JoinSet::new();
    for tid in threads {
        let sem = Arc::clone(&sem);
        let conta = c.clone();
        tasks.spawn(async move {
            let Ok(_permit) = sem.acquire_owned().await else {
                return None;
            };
            let v = chamar(&conta, &gmail::ler_conversa_cabecalhos(&tid))
                .await
                .ok()?;
            Some((tid, v))
        });
    }
    let mut followups = Vec::new();
    let mut sent = Vec::new();
    while let Some(res) = tasks.join_next().await {
        if let Ok(Some((tid, v))) = res {
            let msgs = parse_gmail_thread(&v, &c.email);
            if let Some(item) = detect_unanswered_thread(
                Provedor::Gmail,
                &c.id,
                &c.email,
                &tid,
                &msgs,
                false,
                now_ms,
                threshold_days,
                filters,
            ) {
                followups.push(item);
            }
            sent.extend(extract_sent_previews(
                Provedor::Gmail,
                &c.id,
                &c.email,
                &tid,
                &msgs,
                now_ms,
                filters,
            ));
        }
    }
    followups.sort_by_key(|i| i.sent_ms);
    sent.sort_by_key(|m| m.sent_ms);
    Ok(PersonalMailSnapshot { followups, sent })
}

async fn scan_outlook_account(
    c: &Conta,
    now_ms: i64,
    threshold_days: i64,
    filters: &FollowUpFilters,
) -> Result<PersonalMailSnapshot, String> {
    let window_days =
        crate::mail::followup::clamp_followup_days(threshold_days) + FOLLOWUP_MAX_WINDOW_DAYS + 1;
    let since_ms = (now_ms - window_days * DAY_MS).max(0);
    let desde = graph::desde_utc(since_ms);
    let sent_req = graph::listar_enviadas(MAX_ENVIADAS_POR_CONTA, &desde);
    let inbox_req = graph::listar_entrada_conversas(100, &desde);
    let archive_req = graph::listar_arquivadas_conversas(50, &desde);
    let sent_fut = chamar(c, &sent_req);
    let inbox_fut = chamar(c, &inbox_req);
    let archive_fut = chamar(c, &archive_req);
    let (sent_res, inbox_res, archive_res) = tokio::join!(sent_fut, inbox_fut, archive_fut);
    let sent = sent_res?;
    let inbox = inbox_res?;
    let archive = archive_res.unwrap_or_else(|_| serde_json::json!({ "value": [] }));
    Ok(collect_outlook_snapshot(
        &c.id,
        &c.email,
        &sent,
        &inbox,
        &archive,
        now_ms,
        threshold_days,
        filters,
    ))
}

/// Leitura síncrona do último snapshot em memória das contas pessoais conectadas (zero E/S).
pub fn cached_snapshot() -> Option<PersonalMailSnapshot> {
    let cache = CACHE.lock().unwrap_or_else(|e| e.into_inner());
    cache.as_ref().and_then(|e| e.snapshot.clone())
}

/// Atualiza o snapshot em memória de e-mails pessoais (aguardando resposta + prévias curtas de
/// enviados) durante ciclos ativos (`mail::poll`, resumo do dia ou Meu dia), com cache de 60 s.
pub async fn atualizar_snapshot(now_ms: i64) -> Option<PersonalMailSnapshot> {
    let threshold_days = crate::mail::followup::followup_days();
    {
        let cache = CACHE.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(entry) = cache.as_ref() {
            if entry.threshold_days == threshold_days
                && now_ms.saturating_sub(entry.at_ms) < CACHE_TTL_MS
            {
                return entry.snapshot.clone();
            }
        }
    }
    let result = coletar_snapshot_sem_cache(now_ms, threshold_days).await;
    {
        let mut cache = CACHE.lock().unwrap_or_else(|e| e.into_inner());
        *cache = Some(CacheEntry {
            at_ms: now_ms,
            threshold_days,
            snapshot: result.clone(),
        });
    }
    result
}

/// Coleta e-mails pessoais aguardando resposta nas contas pessoais conectadas (Gmail e Outlook.com).
/// Devolve `None` se nenhuma conta pessoal estiver conectada ou se todas as leituras falharem
/// (para que a pauta marque `"email"` como indisponível e o resumo diga `"sem leitura"`).
/// Usa cache curto em memória (60 s) e nunca roda em loop ocioso.
pub async fn coletar_aguardando(now_ms: i64) -> Option<Vec<EmailFollowUp>> {
    atualizar_snapshot(now_ms).await.map(|s| s.followups)
}

async fn coletar_snapshot_sem_cache(
    now_ms: i64,
    threshold_days: i64,
) -> Option<PersonalMailSnapshot> {
    let lista = contas();
    if lista.is_empty() {
        return None;
    }
    let filters = current_filters();
    let mut ok_count = 0usize;
    let mut followups = Vec::new();
    let mut sent = Vec::new();
    for c in &lista {
        let res = match c.provedor {
            Provedor::Gmail => scan_gmail_account(c, now_ms, threshold_days, &filters).await,
            Provedor::Outlook => scan_outlook_account(c, now_ms, threshold_days, &filters).await,
        };
        if let Ok(snap) = res {
            ok_count += 1;
            followups.extend(snap.followups);
            sent.extend(snap.sent);
        }
    }
    if ok_count == 0 {
        return None;
    }
    let mut filtered = filter_muted_runtime_snapshot(PersonalMailSnapshot { followups, sent });
    filtered.followups.sort_by_key(|i| i.sent_ms);
    filtered.sent.sort_by_key(|m| m.sent_ms);
    Some(filtered)
}

/// Monta o pedido de rascunho de cobrança em pt-BR (sem IA e sem envio).
pub fn montar_pedido_cobrar(item: &EmailFollowUp) -> DraftRequest {
    let subject = if item.subject.trim().is_empty() {
        "Retomando nosso e-mail".to_string()
    } else if item.subject.trim().to_ascii_lowercase().starts_with("re:") {
        item.subject.trim().to_string()
    } else {
        format!("Re: {}", item.subject.trim())
    };
    let elapsed = if item.elapsed_days <= 1 {
        "há 1 dia".to_string()
    } else {
        format!("há {} dias", item.elapsed_days)
    };
    let body = format!(
        "Olá! Passando para retomar o e-mail que enviei {elapsed} e saber se conseguiu dar uma olhada."
    );
    DraftRequest {
        to: item.recipient_address.clone(),
        subject,
        body,
        reply_to_id: Some(item.entry_id.clone()),
    }
}

/// "Cobrar" de um e-mail pessoal na pauta: cria um rascunho de resposta na conta pessoal via
/// `mail::nativo::rascunho` e abre a URL segura do rascunho para revisão e envio explícito do dono.
pub async fn cobrar_rascunho(id_opaco: &str) -> Result<DraftResult, String> {
    cobrar_rascunho_com_texto(id_opaco, None).await
}

/// Variante de `cobrar_rascunho` que aceita um corpo de rascunho editado pelo dono na fila
/// "Esperando você" (continua apenas criando rascunho local/web sem enviar sozinho).
pub async fn cobrar_rascunho_com_texto(
    id_opaco: &str,
    body_override: Option<&str>,
) -> Result<DraftResult, String> {
    let id = id_opaco.trim();
    if id.is_empty() || id.len() > 64 {
        return Err("Item de e-mail inválido.".into());
    }
    let found = {
        let cache = CACHE.lock().unwrap_or_else(|e| e.into_inner());
        cache
            .as_ref()
            .and_then(|e| e.snapshot.as_ref())
            .and_then(|s| s.followups.iter().find(|i| i.id_opaco == id).cloned())
    };
    let item = match found {
        Some(it) => it,
        None => {
            let fresh = coletar_aguardando(now_utc_ms()).await.ok_or_else(|| {
                "Nenhuma conta de e-mail pessoal disponível para criar o rascunho.".to_string()
            })?;
            fresh
                .into_iter()
                .find(|i| i.id_opaco == id)
                .ok_or_else(|| {
                    "Este e-mail não está mais aguardando resposta (pode ter sido respondido ou arquivado)."
                        .to_string()
                })?
        }
    };
    let mut req = montar_pedido_cobrar(&item);
    if let Some(custom_body) = body_override.map(str::trim).filter(|s| !s.is_empty()) {
        req.body = custom_body.to_string();
    }
    let result = rascunho(&req).await?;
    if let Some(url) = result.web_url.as_deref().filter(|u| url_rascunho_segura(u)) {
        crate::platform::open_url(url);
    }
    Ok(result)
}

/// Abre um rascunho de resposta para uma conversa de e-mail pessoal (`em-<hash>`), usado tanto
/// para cobranças proativas (delegando a `cobrar_rascunho`) quanto para promessas em e-mail.
/// Nunca envia nada sozinho: apenas cria o rascunho na conta pessoal e abre a URL segura.
pub async fn abrir_rascunho_thread(
    id_opaco: &str,
    body_override: Option<&str>,
) -> Result<DraftResult, String> {
    let id = id_opaco.trim();
    if id.is_empty() || id.len() > 64 {
        return Err("Item de e-mail inválido.".into());
    }
    let clean_override = body_override.map(str::trim).filter(|s| !s.is_empty());
    let snap = match cached_snapshot() {
        Some(s)
            if s.followups.iter().any(|f| f.id_opaco == id)
                || s.sent.iter().any(|m| m.thread_opaque_id == id) =>
        {
            s
        }
        _ => atualizar_snapshot(now_utc_ms()).await.ok_or_else(|| {
            "Nenhuma conta de e-mail pessoal disponível para criar o rascunho.".to_string()
        })?,
    };
    if let Some(followup) = snap.followups.iter().find(|f| f.id_opaco == id) {
        let default_req = montar_pedido_cobrar(followup);
        if clean_override.is_none() || clean_override == Some(default_req.body.as_str()) {
            return cobrar_rascunho(id).await;
        }
    }
    let Some(sent) = snap
        .sent
        .iter()
        .filter(|m| m.thread_opaque_id == id)
        .max_by_key(|m| m.sent_ms)
    else {
        return cobrar_rascunho(id).await;
    };
    let subject = if sent.subject.trim().is_empty() {
        "Retomando nosso e-mail".to_string()
    } else if sent.subject.trim().to_ascii_lowercase().starts_with("re:") {
        sent.subject.trim().to_string()
    } else {
        format!("Re: {}", sent.subject.trim())
    };
    let body = clean_override
        .map(str::to_string)
        .unwrap_or_else(|| "Olá! Passando para dar retorno sobre o que combinamos.".to_string());
    let req = DraftRequest {
        to: sent.recipient_address.clone(),
        subject,
        body,
        reply_to_id: Some(sent.entry_id.clone()),
    };
    let result = rascunho(&req).await?;
    if let Some(url) = result.web_url.as_deref().filter(|u| url_rascunho_segura(u)) {
        crate::platform::open_url(url);
    }
    Ok(result)
}

/// Lógica pura de repreparo de rascunho determinístico para uma conversa de e-mail pessoal
/// (`em-<hash>`) a partir de um `PersonalMailSnapshot`. Nunca envia e-mail nem registra texto.
///
/// - Quando `require_followup` é `true` (cartão `ActionSource::Email`), exige correspondência em
///   `snap.followups` para que conversas já respondidas, arquivadas ou silenciadas não sejam
///   repreparadas mesmo quando ainda constam em `snap.sent`.
/// - Quando `require_followup` é `false` (ex.: resposta de promessa em e-mail), aceita
///   correspondência em `snap.followups` ou `snap.sent`, preservando o rascunho salvo quando
///   presente ou usando o texto determinístico padrão.
pub fn reprepare_draft_from_snapshot(
    snap: Option<&PersonalMailSnapshot>,
    id_opaco: &str,
    require_followup: bool,
    stored_draft: Option<&str>,
) -> Result<String, String> {
    let id = id_opaco.trim();
    if id.is_empty() || id.len() > 64 {
        return Err("Item de e-mail inválido.".into());
    }
    let snap = snap.ok_or_else(|| {
        "Nenhuma conta de e-mail pessoal disponível para repreparar o rascunho.".to_string()
    })?;
    if require_followup {
        let followup = snap
            .followups
            .iter()
            .find(|f| f.id_opaco == id)
            .ok_or_else(|| {
                "Este e-mail não está mais aguardando resposta (pode ter sido respondido ou arquivado)."
                    .to_string()
            })?;
        return Ok(montar_pedido_cobrar(followup).body);
    }
    let thread_exists = snap.followups.iter().any(|f| f.id_opaco == id)
        || snap.sent.iter().any(|m| m.thread_opaque_id == id);
    if !thread_exists {
        return Err("Esta conversa de e-mail não foi encontrada na conta pessoal.".to_string());
    }
    let body = stored_draft
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| "Olá! Passando para dar retorno sobre o que combinamos.".to_string());
    Ok(body)
}

/// Atualiza o snapshot de e-mails pessoais e reprepara o texto determinístico de rascunho para
/// uma conversa (`em-<hash>`). Nunca envia e-mail nem grava/loga o conteúdo do rascunho.
pub async fn repreparar_rascunho_thread(
    id_opaco: &str,
    require_followup: bool,
    stored_draft: Option<&str>,
) -> Result<String, String> {
    let id = id_opaco.trim();
    if id.is_empty() || id.len() > 64 {
        return Err("Item de e-mail inválido.".into());
    }
    let snap = atualizar_snapshot(now_utc_ms()).await;
    reprepare_draft_from_snapshot(snap.as_ref(), id, require_followup, stored_draft)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const NOW: i64 = 1_797_300_000_000; // data sintética fixa
    const CONTA: &str = "0123456789abcdef";
    const EU: &str = "eu@sintetico.test";

    fn days_ago(d: i64) -> i64 {
        NOW - d * DAY_MS
    }

    #[test]
    fn gmail_sent_thread_without_reply_after_threshold_is_detected() {
        let thread = json!({
            "id": "th-1",
            "messages": [
                {
                    "id": "m-sent-1",
                    "threadId": "th-1",
                    "labelIds": ["SENT"],
                    "internalDate": days_ago(4).to_string(),
                    "payload": { "headers": [
                        { "name": "From", "value": "Eu <eu@sintetico.test>" },
                        { "name": "To", "value": "\"Ana Sintética\" <ana@sintetico.test>" },
                        { "name": "Subject", "value": "Proposta revisada" }
                    ]}
                }
            ]
        });
        let msgs = parse_gmail_thread(&thread, EU);
        let got = detect_unanswered_thread(
            Provedor::Gmail,
            CONTA,
            EU,
            "th-1",
            &msgs,
            false,
            NOW,
            3,
            &FollowUpFilters::default(),
        )
        .expect("deve detectar e-mail enviado sem resposta há 4 dias");
        assert!(got.id_opaco.starts_with("em-"));
        assert!(!got.id_opaco.contains("ana"));
        assert!(!got.id_opaco.contains("th-1"));
        assert_eq!(got.entry_id, format!("gm:{CONTA}:m-sent-1"));
        assert_eq!(got.recipient_name, "Ana Sintética");
        assert_eq!(got.subject, "Proposta revisada");
        assert_eq!(got.elapsed_days, 4);
    }

    #[test]
    fn gmail_thread_replied_or_archived_is_excluded() {
        let replied = json!({
            "id": "th-2",
            "messages": [
                {
                    "id": "m1",
                    "threadId": "th-2",
                    "labelIds": ["SENT"],
                    "internalDate": days_ago(5).to_string(),
                    "payload": { "headers": [
                        { "name": "From", "value": "eu@sintetico.test" },
                        { "name": "To", "value": "Bruno Sintético <bruno@sintetico.test>" },
                        { "name": "Subject", "value": "Contrato" }
                    ]}
                },
                {
                    "id": "m2",
                    "threadId": "th-2",
                    "labelIds": ["INBOX"],
                    "internalDate": days_ago(2).to_string(),
                    "payload": { "headers": [
                        { "name": "From", "value": "Bruno Sintético <bruno@sintetico.test>" },
                        { "name": "To", "value": "eu@sintetico.test" },
                        { "name": "Subject", "value": "Re: Contrato" }
                    ]}
                }
            ]
        });
        let msgs = parse_gmail_thread(&replied, EU);
        assert!(
            detect_unanswered_thread(
                Provedor::Gmail,
                CONTA,
                EU,
                "th-2",
                &msgs,
                false,
                NOW,
                3,
                &FollowUpFilters::default(),
            )
            .is_none(),
            "conversa respondida não entra"
        );

        // Conversa que tinha mensagem recebida e foi arquivada (sem INBOX em nenhuma mensagem).
        let archived = json!({
            "id": "th-3",
            "messages": [
                {
                    "id": "m1",
                    "threadId": "th-3",
                    "labelIds": [],
                    "internalDate": days_ago(6).to_string(),
                    "payload": { "headers": [
                        { "name": "From", "value": "Ana Sintética <ana@sintetico.test>" },
                        { "name": "To", "value": "eu@sintetico.test" },
                        { "name": "Subject", "value": "Orçamento" }
                    ]}
                },
                {
                    "id": "m2",
                    "threadId": "th-3",
                    "labelIds": ["SENT"],
                    "internalDate": days_ago(4).to_string(),
                    "payload": { "headers": [
                        { "name": "From", "value": "eu@sintetico.test" },
                        { "name": "To", "value": "Ana Sintética <ana@sintetico.test>" },
                        { "name": "Subject", "value": "Re: Orçamento" }
                    ]}
                }
            ]
        });
        let msgs_arch = parse_gmail_thread(&archived, EU);
        assert!(
            detect_unanswered_thread(
                Provedor::Gmail,
                CONTA,
                EU,
                "th-3",
                &msgs_arch,
                false,
                NOW,
                3,
                &FollowUpFilters::default(),
            )
            .is_none(),
            "conversa arquivada no Gmail não entra"
        );
    }

    #[test]
    fn outlook_sent_thread_matching_handles_replies_and_archives() {
        let sent_iso = graph::desde_utc(days_ago(4));
        let reply_iso = graph::desde_utc(days_ago(1));
        let sent_json = json!({
            "value": [
                {
                    "id": "ms-1",
                    "conversationId": "conv-open",
                    "subject": "Alinhamento semanal",
                    "sentDateTime": sent_iso,
                    "isDraft": false,
                    "from": { "emailAddress": { "name": "Eu", "address": EU } },
                    "toRecipients": [
                        { "emailAddress": { "name": "Carla Sintética", "address": "carla@sintetico.test" } }
                    ]
                },
                {
                    "id": "ms-2",
                    "conversationId": "conv-replied",
                    "subject": "Documento",
                    "sentDateTime": sent_iso,
                    "isDraft": false,
                    "from": { "emailAddress": { "name": "Eu", "address": EU } },
                    "toRecipients": [
                        { "emailAddress": { "name": "Diego Sintético", "address": "diego@sintetico.test" } }
                    ]
                },
                {
                    "id": "ms-3",
                    "conversationId": "conv-archived",
                    "subject": "Arquivo",
                    "sentDateTime": sent_iso,
                    "isDraft": false,
                    "from": { "emailAddress": { "name": "Eu", "address": EU } },
                    "toRecipients": [
                        { "emailAddress": { "name": "Eva Sintética", "address": "eva@sintetico.test" } }
                    ]
                }
            ]
        });
        let inbox_json = json!({
            "value": [
                {
                    "id": "ms-reply-2",
                    "conversationId": "conv-replied",
                    "receivedDateTime": reply_iso,
                    "isDraft": false,
                    "from": { "emailAddress": { "name": "Diego Sintético", "address": "diego@sintetico.test" } }
                }
            ]
        });
        let archive_json = json!({
            "value": [
                {
                    "id": "ms-arch-3",
                    "conversationId": "conv-archived",
                    "receivedDateTime": sent_iso
                }
            ]
        });

        let found = detect_outlook_threads(
            CONTA,
            EU,
            &sent_json,
            &inbox_json,
            &archive_json,
            NOW,
            3,
            &FollowUpFilters::default(),
        );
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].recipient_name, "Carla Sintética");
        assert_eq!(found[0].subject, "Alinhamento semanal");
        assert_eq!(found[0].entry_id, format!("ms:{CONTA}:ms-1"));
    }

    #[test]
    fn window_bounds_muted_newsletters_spam_and_done_are_excluded() {
        let base_msg = |ts: i64, to: &str, subj: &str| ThreadMsg {
            id: "m1".into(),
            from_me: true,
            from_addr: EU.into(),
            to_name: "Ana Sintética".into(),
            to_addr: to.into(),
            subject: subj.into(),
            preview: String::new(),
            has_attachment: false,
            ts_ms: ts,
            is_draft: false,
            is_trash_or_spam: false,
            is_promotional: false,
            in_inbox: false,
            has_list_unsubscribe: false,
            auto_submitted: false,
        };

        // Antes do limite (2 dias com limite 3): fora.
        assert!(detect_unanswered_thread(
            Provedor::Gmail,
            CONTA,
            EU,
            "t-young",
            &[base_msg(days_ago(2), "ana@sintetico.test", "Oi")],
            false,
            NOW,
            3,
            &FollowUpFilters::default(),
        )
        .is_none());

        // Exatamente no limite máximo (3 + 14 = 17 dias): dentro; 18 dias: fora.
        assert!(detect_unanswered_thread(
            Provedor::Gmail,
            CONTA,
            EU,
            "t-max",
            &[base_msg(days_ago(17), "ana@sintetico.test", "Oi")],
            false,
            NOW,
            3,
            &FollowUpFilters::default(),
        )
        .is_some());
        assert!(detect_unanswered_thread(
            Provedor::Gmail,
            CONTA,
            EU,
            "t-stale",
            &[base_msg(days_ago(18), "ana@sintetico.test", "Oi")],
            false,
            NOW,
            3,
            &FollowUpFilters::default(),
        )
        .is_none());

        // No-reply / newsletter / spam: fora.
        assert!(detect_unanswered_thread(
            Provedor::Gmail,
            CONTA,
            EU,
            "t-noreply",
            &[base_msg(days_ago(4), "no-reply@sintetico.test", "Aviso")],
            false,
            NOW,
            3,
            &FollowUpFilters::default(),
        )
        .is_none());

        let mut newsletter = base_msg(days_ago(4), "ana@sintetico.test", "Resumo semanal");
        newsletter.has_list_unsubscribe = true;
        assert!(detect_unanswered_thread(
            Provedor::Gmail,
            CONTA,
            EU,
            "t-news",
            &[newsletter],
            false,
            NOW,
            3,
            &FollowUpFilters::default(),
        )
        .is_none());

        // Contato silenciado: fora.
        let mut muted = FollowUpFilters::default();
        muted
            .muted_ids
            .insert(contact_opaque_id("ana@sintetico.test"));
        assert!(detect_unanswered_thread(
            Provedor::Gmail,
            CONTA,
            EU,
            "t-muted",
            &[base_msg(days_ago(4), "ana@sintetico.test", "Proposta")],
            false,
            NOW,
            3,
            &muted,
        )
        .is_none());

        // Movido para Feito / Não vou fazer: fora.
        let mut done = FollowUpFilters::default();
        done.done_or_wont_do_ids
            .insert(card_id_for_entry(&id_composto(
                Provedor::Gmail,
                CONTA,
                "m1",
            )));
        assert!(detect_unanswered_thread(
            Provedor::Gmail,
            CONTA,
            EU,
            "t-done",
            &[base_msg(days_ago(4), "ana@sintetico.test", "Proposta")],
            false,
            NOW,
            3,
            &done,
        )
        .is_none());
    }

    #[test]
    fn montar_pedido_cobrar_gera_rascunho_em_pt_br_sem_duplicar_re() {
        let item = EmailFollowUp {
            id_opaco: "em-0123456789abcdef".into(),
            entry_id: format!("gm:{CONTA}:m1"),
            conta_id: CONTA.into(),
            provedor: Provedor::Gmail,
            recipient_name: "Ana Sintética".into(),
            recipient_address: "ana@sintetico.test".into(),
            subject: "Proposta revisada".into(),
            sent_ms: days_ago(4),
            elapsed_days: 4,
        };
        let req = montar_pedido_cobrar(&item);
        assert_eq!(req.to, "ana@sintetico.test");
        assert_eq!(req.subject, "Re: Proposta revisada");
        assert_eq!(req.reply_to_id.as_deref(), Some("gm:0123456789abcdef:m1"));
        assert!(req.body.contains("há 4 dias"));
    }

    #[test]
    fn gmail_and_outlook_snapshots_capture_sent_previews_and_attachments_without_noise() {
        let gmail_thread = serde_json::json!({
            "messages": [
                {
                    "id": "gm-1",
                    "internalDate": days_ago(2).to_string(),
                    "labelIds": ["SENT"],
                    "snippet": "Encaminho a proposta revisada até amanhã &amp; confirmo &#39;ok&#39;.",
                    "payload": {
                        "headers": [
                            { "name": "From", "value": format!("Eu <{EU}>") },
                            { "name": "To", "value": "Ana Sintética <ana@sintetico.test>" },
                            { "name": "Subject", "value": "Proposta Q4" },
                            { "name": "Content-Type", "value": "text/plain; charset=UTF-8" }
                        ]
                    }
                },
                {
                    "id": "gm-2",
                    "internalDate": days_ago(1).to_string(),
                    "labelIds": ["SENT"],
                    "snippet": "Segue em anexo o arquivo final.",
                    "payload": {
                        "headers": [
                            { "name": "From", "value": format!("Eu <{EU}>") },
                            { "name": "To", "value": "Ana Sintética <ana@sintetico.test>" },
                            { "name": "Subject", "value": "Re: Proposta Q4" },
                            { "name": "Content-Type", "value": "multipart/mixed; boundary=abc" }
                        ]
                    }
                },
                {
                    "id": "gm-draft",
                    "internalDate": days_ago(1).to_string(),
                    "labelIds": ["DRAFT"],
                    "snippet": "Rascunho que não foi enviado.",
                    "payload": {
                        "headers": [
                            { "name": "From", "value": format!("Eu <{EU}>") },
                            { "name": "To", "value": "Ana Sintética <ana@sintetico.test>" },
                            { "name": "Subject", "value": "Re: Proposta Q4" }
                        ]
                    }
                }
            ]
        });

        let parsed = parse_gmail_thread(&gmail_thread, EU);
        let previews = extract_sent_previews(
            Provedor::Gmail,
            CONTA,
            EU,
            "t-gmail-1",
            &parsed,
            NOW,
            &FollowUpFilters::default(),
        );
        assert_eq!(
            previews.len(),
            2,
            "rascunho não deve entrar nas prévias enviadas"
        );
        assert!(previews[0].thread_opaque_id.starts_with("em-"));
        assert!(previews[0].msg_opaque_id.starts_with("em-"));
        assert_eq!(previews[0].thread_opaque_id, previews[1].thread_opaque_id);
        assert_ne!(previews[0].msg_opaque_id, previews[1].msg_opaque_id);
        assert!(previews[0].preview.contains("até amanhã & confirmo 'ok'"));
        assert!(!previews[0].has_attachment);
        assert!(previews[1].has_attachment);

        let outlook_sent = serde_json::json!({
            "value": [
                {
                    "id": "ol-1",
                    "conversationId": "conv-ol-1",
                    "subject": "Contrato anual",
                    "sentDateTime": "2026-12-06T12:00:00Z",
                    "bodyPreview": "Envio o contrato assinado até sexta-feira.",
                    "hasAttachments": false,
                    "isDraft": false,
                    "from": { "emailAddress": { "name": "Eu", "address": EU } },
                    "toRecipients": [
                        { "emailAddress": { "name": "Bruno Sintético", "address": "bruno@sintetico.test" } }
                    ]
                },
                {
                    "id": "ol-old",
                    "conversationId": "conv-ol-old",
                    "subject": "Muito antigo",
                    "sentDateTime": "2026-11-01T12:00:00Z",
                    "bodyPreview": "Mando amanhã.",
                    "hasAttachments": false,
                    "isDraft": false,
                    "from": { "emailAddress": { "name": "Eu", "address": EU } },
                    "toRecipients": [
                        { "emailAddress": { "name": "Bruno Sintético", "address": "bruno@sintetico.test" } }
                    ]
                }
            ]
        });
        let empty = serde_json::json!({ "value": [] });
        let snap = collect_outlook_snapshot(
            CONTA,
            EU,
            &outlook_sent,
            &empty,
            &empty,
            NOW,
            3,
            &FollowUpFilters::default(),
        );
        assert_eq!(snap.followups.len(), 1);
        assert_eq!(snap.sent.len(), 1, "e-mail > 14 dias deve ficar fora");
        assert!(snap.sent[0].thread_opaque_id.starts_with("em-"));
        assert_eq!(snap.sent[0].thread_opaque_id, snap.followups[0].id_opaco);
        assert_eq!(snap.sent[0].recipient_name, "Bruno Sintético");
        assert_eq!(snap.sent[0].subject, "Contrato anual");
        assert!(snap.sent[0].preview.contains("sexta-feira"));
        assert!(!snap.sent[0].has_attachment);
    }

    #[test]
    fn outlook_com_list_unsubscribe_e_excluido_de_followup() {
        let sent = serde_json::json!({
            "value": [{
                "id": "s1",
                "conversationId": "c-news",
                "subject": "Assinatura",
                "sentDateTime": "2026-12-10T10:00:00Z",
                "from": { "emailAddress": { "address": "eu@sintetico.test" } },
                "toRecipients": [{ "emailAddress": { "name": "Boletim", "address": "contato@news.example.com" } }],
                "isDraft": false
            }]
        });
        let inbox = serde_json::json!({
            "value": [{
                "id": "i1",
                "conversationId": "c-news",
                "receivedDateTime": "2026-12-09T10:00:00Z",
                "from": { "emailAddress": { "address": "contato@news.example.com" } },
                "isDraft": false,
                "internetMessageHeaders": [
                    { "name": "List-Unsubscribe", "value": "<https://news.example.com/unsub>" }
                ]
            }]
        });
        let archive = serde_json::json!({ "value": [] });
        let found = detect_outlook_threads(
            CONTA,
            "eu@sintetico.test",
            &sent,
            &inbox,
            &archive,
            NOW,
            3,
            &FollowUpFilters::default(),
        );
        assert!(
            found.is_empty(),
            "conversa Outlook com List-Unsubscribe não deve gerar cobrança"
        );
    }

    fn sample_followup(id_opaco: &str, elapsed_days: i64) -> EmailFollowUp {
        EmailFollowUp {
            id_opaco: id_opaco.to_string(),
            entry_id: "gm:acc:msg-1".to_string(),
            conta_id: CONTA.to_string(),
            provedor: Provedor::Gmail,
            recipient_name: "Ana Sintética".to_string(),
            recipient_address: "ana@sintetico.test".to_string(),
            subject: "Proposta trimestral".to_string(),
            sent_ms: days_ago(elapsed_days),
            elapsed_days,
        }
    }

    fn sample_sent_preview(thread_opaque_id: &str) -> SentEmailPreview {
        SentEmailPreview {
            thread_opaque_id: thread_opaque_id.to_string(),
            msg_opaque_id: msg_opaque_id(CONTA, "m-sent-1"),
            entry_id: "gm:acc:msg-1".to_string(),
            conta_id: CONTA.to_string(),
            provedor: Provedor::Gmail,
            recipient_name: "Ana Sintética".to_string(),
            recipient_address: "ana@sintetico.test".to_string(),
            subject: "Proposta trimestral".to_string(),
            preview: "Te envio o documento revisado amanhã.".to_string(),
            sent_ms: days_ago(4),
            has_attachment: false,
        }
    }

    #[test]
    fn reprepare_draft_from_snapshot_rebuilds_active_followup_with_updated_elapsed_days() {
        let id = thread_opaque_id(CONTA, "t-active");
        let snap = PersonalMailSnapshot {
            followups: vec![sample_followup(&id, 5)],
            sent: vec![sample_sent_preview(&id)],
        };
        let draft = reprepare_draft_from_snapshot(
            Some(&snap),
            &id,
            true,
            Some("Olá! Passando para retomar o e-mail que enviei há 3 dias e saber se conseguiu dar uma olhada."),
        )
        .expect("reprepare active followup");
        assert!(draft.contains("há 5 dias"));
        assert!(!draft.contains("há 3 dias"));
    }

    #[test]
    fn reprepare_draft_from_snapshot_rejects_answered_or_archived_followup_even_if_in_sent() {
        let id = thread_opaque_id(CONTA, "t-answered");
        let snap = PersonalMailSnapshot {
            followups: vec![],
            sent: vec![sample_sent_preview(&id)],
        };
        let err = reprepare_draft_from_snapshot(Some(&snap), &id, true, Some("Rascunho antigo."))
            .expect_err("answered/archived followup must fail");
        assert_eq!(
            err,
            "Este e-mail não está mais aguardando resposta (pode ter sido respondido ou arquivado)."
        );
    }

    #[test]
    fn reprepare_draft_from_snapshot_preserves_promise_draft_or_uses_deterministic_fallback() {
        let id_sent = thread_opaque_id(CONTA, "t-promise-sent");
        let id_fu = thread_opaque_id(CONTA, "t-promise-fu");
        let snap = PersonalMailSnapshot {
            followups: vec![sample_followup(&id_fu, 4)],
            sent: vec![sample_sent_preview(&id_sent)],
        };

        let kept = reprepare_draft_from_snapshot(
            Some(&snap),
            &id_sent,
            false,
            Some("  Segue o documento combinado.  "),
        )
        .expect("promise reply in sent with stored draft");
        assert_eq!(kept, "Segue o documento combinado.");

        let fallback = reprepare_draft_from_snapshot(Some(&snap), &id_fu, false, Some("   "))
            .expect("promise reply in followups with blank draft");
        assert_eq!(
            fallback,
            "Olá! Passando para dar retorno sobre o que combinamos."
        );

        let missing = reprepare_draft_from_snapshot(
            Some(&snap),
            &thread_opaque_id(CONTA, "t-missing"),
            false,
            Some("Qualquer texto."),
        )
        .expect_err("missing promise thread must fail");
        assert_eq!(
            missing,
            "Esta conversa de e-mail não foi encontrada na conta pessoal."
        );
    }

    #[test]
    fn reprepare_draft_from_snapshot_returns_error_when_snapshot_is_missing_or_id_invalid() {
        let id = thread_opaque_id(CONTA, "t-offline");
        let err = reprepare_draft_from_snapshot(None, &id, true, None)
            .expect_err("missing snapshot must fail");
        assert_eq!(
            err,
            "Nenhuma conta de e-mail pessoal disponível para repreparar o rascunho."
        );

        let invalid_empty =
            reprepare_draft_from_snapshot(None, "   ", true, None).expect_err("empty id must fail");
        assert_eq!(invalid_empty, "Item de e-mail inválido.");

        let long_id = format!("em-{}", "a".repeat(64));
        let invalid_long = reprepare_draft_from_snapshot(None, &long_id, false, None)
            .expect_err("overlong id must fail");
        assert_eq!(invalid_long, "Item de e-mail inválido.");
    }
}
