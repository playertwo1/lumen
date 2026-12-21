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
use crate::mail::mailcraft::{DraftRequest, DraftResult};
use crate::mail::triage::{self, Action, Facts, Settings};
use crate::proativo::estado::hash_id;
use crate::proativo::motor::{
    elapsed_followup_days, is_in_followup_window, FOLLOWUP_MAX_WINDOW_DAYS,
};
use crate::tasks::model::now_utc_ms;
use crate::whatsapp::kanban::Column;

const DAY_MS: i64 = 24 * 3_600_000;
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

/// Resumo mínimo de uma mensagem de conversa, sem corpo, para a lógica pura de detecção.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ThreadMsg {
    pub id: String,
    pub from_me: bool,
    pub from_addr: String,
    pub to_name: String,
    pub to_addr: String,
    pub subject: String,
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
    items: Option<Vec<EmailFollowUp>>,
}

static CACHE: LazyLock<Mutex<Option<CacheEntry>>> = LazyLock::new(|| Mutex::new(None));

/// Id opaco estável de uma conversa de e-mail (`em-<16 hex>`).
pub fn thread_opaque_id(conta_id: &str, thread_id: &str) -> String {
    hash_id("em", &format!("{conta_id}/{thread_id}"))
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
#[allow(clippy::too_many_arguments)]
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

    let mut out: Vec<EmailFollowUp> = by_conv
        .into_iter()
        .filter_map(|(conv_id, msgs)| {
            detect_unanswered_thread(
                Provedor::Outlook,
                conta_id,
                account_email,
                &conv_id,
                &msgs,
                archived_convs.contains(&conv_id),
                now_ms,
                threshold_days,
                filters,
            )
        })
        .collect();
    out.sort_by_key(|i| i.sent_ms);
    out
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

fn filter_muted_runtime(items: Vec<EmailFollowUp>) -> Vec<EmailFollowUp> {
    items
        .into_iter()
        .filter(|it| {
            !crate::proativo::is_muted_id(&it.id_opaco)
                && !crate::proativo::is_muted_id(&contact_opaque_id(&it.recipient_address))
        })
        .collect()
}

async fn scan_gmail_account(
    c: &Conta,
    now_ms: i64,
    threshold_days: i64,
    filters: &FollowUpFilters,
) -> Result<Vec<EmailFollowUp>, String> {
    let window_days =
        crate::proativo::estado::clamp_followup_days(threshold_days) + FOLLOWUP_MAX_WINDOW_DAYS + 1;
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
        return Ok(Vec::new());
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
    let mut out = Vec::new();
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
                out.push(item);
            }
        }
    }
    out.sort_by_key(|i| i.sent_ms);
    Ok(out)
}

async fn scan_outlook_account(
    c: &Conta,
    now_ms: i64,
    threshold_days: i64,
    filters: &FollowUpFilters,
) -> Result<Vec<EmailFollowUp>, String> {
    let window_days =
        crate::proativo::estado::clamp_followup_days(threshold_days) + FOLLOWUP_MAX_WINDOW_DAYS + 1;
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
    Ok(detect_outlook_threads(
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

/// Coleta e-mails pessoais aguardando resposta nas contas pessoais conectadas (Gmail e Outlook.com).
/// Devolve `None` se nenhuma conta pessoal estiver conectada ou se todas as leituras falharem
/// (para que a pauta marque `"email"` como indisponível e o resumo diga `"sem leitura"`).
/// Usa cache curto em memória (60 s) e nunca roda em loop ocioso.
pub async fn coletar_aguardando(now_ms: i64) -> Option<Vec<EmailFollowUp>> {
    let threshold_days = crate::proativo::followup_days();
    {
        let cache = CACHE.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(entry) = cache.as_ref() {
            if entry.threshold_days == threshold_days
                && now_ms.saturating_sub(entry.at_ms) < CACHE_TTL_MS
            {
                return entry.items.clone();
            }
        }
    }
    let result = coletar_sem_cache(now_ms, threshold_days).await;
    {
        let mut cache = CACHE.lock().unwrap_or_else(|e| e.into_inner());
        *cache = Some(CacheEntry {
            at_ms: now_ms,
            threshold_days,
            items: result.clone(),
        });
    }
    result
}

async fn coletar_sem_cache(now_ms: i64, threshold_days: i64) -> Option<Vec<EmailFollowUp>> {
    let lista = contas();
    if lista.is_empty() {
        return None;
    }
    let filters = current_filters();
    let mut ok_count = 0usize;
    let mut all = Vec::new();
    for c in &lista {
        let res = match c.provedor {
            Provedor::Gmail => scan_gmail_account(c, now_ms, threshold_days, &filters).await,
            Provedor::Outlook => scan_outlook_account(c, now_ms, threshold_days, &filters).await,
        };
        if let Ok(items) = res {
            ok_count += 1;
            all.extend(items);
        }
    }
    if ok_count == 0 {
        return None;
    }
    let mut filtered = filter_muted_runtime(all);
    filtered.sort_by_key(|i| i.sent_ms);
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
    let id = id_opaco.trim();
    if id.is_empty() || id.len() > 64 {
        return Err("Item de e-mail inválido.".into());
    }
    let found = {
        let cache = CACHE.lock().unwrap_or_else(|e| e.into_inner());
        cache
            .as_ref()
            .and_then(|e| e.items.as_ref())
            .and_then(|items| items.iter().find(|i| i.id_opaco == id).cloned())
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
    let req = montar_pedido_cobrar(&item);
    let result = rascunho(&req).await?;
    if let Some(url) = result.web_url.as_deref().filter(|u| url_rascunho_segura(u)) {
        crate::platform::open_url(url);
    }
    Ok(result)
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
}
